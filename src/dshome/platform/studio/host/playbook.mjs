import { playbookStatus } from './playbook-status.mjs';
import { randomUUID } from 'node:crypto';
import { EXECUTION_LIMITS } from '../execution/contract.mjs';
import { requestDigest } from '../execution/identity.mjs';
import { executeTaskBatch, batchOutcomeFor, formatBatchMessage, pickBatchProposals } from './task-batch.mjs';
import {
  chainStepCap, definitionDigest, loopVisitKey, stageTaskTitle, belongsToStage, stageSummaryFor,
  currentPending, needsReconciliation, selectedPins, resolveStageInputs, resolvePlaybookTransition, stageDefinitionsFor,
} from './playbook-graph.mjs';

const ACTIVE_TASK = new Set(['queued', 'running']);
const REVIEWABLE_TASK = new Set(['awaiting_review', 'completed', 'paused']);
const NO_PROGRESS_LIMIT = 3;
const MAX_PUMP_ITERATIONS = 64;

function fail(code, message) {
  throw Object.assign(new Error(message), { code, publicMessage: message });
}

function reqToken(prefix, ...parts) {
  return prefix + requestDigest(parts);
}

export function createPlaybookRunner(deps, options = {}) {
  const { store, tasks } = deps;
  const lifeSignal = deps.lifeSignal ?? null;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const idFactory = typeof deps.idFactory === 'function' ? deps.idFactory : randomUUID;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 100 ? options.pollMs : 2500;
  const pumpThrottleMs = Number.isFinite(options.pumpThrottleMs) && options.pumpThrottleMs >= 0 ? options.pumpThrottleMs : 700;
  const useTimer = options.timer !== false;

  const boards = new Map();
  let disposed = false;
  let timer = null;

  function available() {
    return Boolean(tasks && Array.isArray(tasks.actions) && tasks.actions.includes('taskStart') && tasks.actions.includes('taskDecide'));
  }

  function stepCapFor(stages) {
    return Number.isSafeInteger(options.maxStepsThisRun) && options.maxStepsThisRun >= 1 ? options.maxStepsThisRun : chainStepCap(stages);
  }

  function throttleMs() {
    return pumpThrottleMs === 0 ? 0 : Math.max(500, pumpThrottleMs);
  }

  function ensureState(boardId) {
    let st = boards.get(boardId);
    if (!st) {
      st = {
        boardId, mode: 'step', pipeline: null, approval: null,
        activeStageKey: null, route: null, stageTasks: new Map(), stageSignature: null,
        chainId: null, stepsThisRun: 0, maxStepsThisRun: 24,
        pins: Object.create(null), loopVisits: Object.create(null), loopPause: null, zeroCommitStreak: 0,
        lastSelected: undefined, lastRoot: undefined, lastNotice: null, lastError: null,
        runAbort: new AbortController(), pumpPromise: null, lastPumpAt: 0,
      };
      boards.set(boardId, st);
    }
    return st;
  }

  function applyCommittedPins(st, task) {
    if (!st || !task || !Array.isArray(task.proposals)) return;
    const created = new Map(), updated = new Map();
    for (const p of task.proposals) {
      if (p.status !== 'committed') continue;
      for (const op of (Array.isArray(p.operations) ? p.operations : [])) {
        if (!op || typeof op.table !== 'string') continue;
        if (op.op === 'create' && typeof op.rowId === 'string' && op.rowId) {
          if (!created.has(op.table)) created.set(op.table, []);
          created.get(op.table).push(op.rowId);
        } else if (op.op === 'update' && typeof op.id === 'string' && op.id) {
          if (!updated.has(op.table)) updated.set(op.table, []);
          updated.get(op.table).push(op.id);
        }
      }
    }
    for (const [table, ids] of created) st.pins[table] = [...new Set(ids)].slice(0, 8);
    for (const [table, ids] of updated) {
      if (!Array.isArray(st.pins[table]) || st.pins[table].length === 0) st.pins[table] = [...new Set(ids)].slice(0, 8);
    }
  }

  // Retain only the connection lease, never a completed RPC's abort signal.
  // Each grant has its own identity so a stale pump cannot inherit a new grant.
  function grant(st, key, access) {
    const { peer, stable = peer ?? lifeSignal, owner = () => true } = access;
    const signal = key === 'pipeline' ? AbortSignal.any([stable, st.runAbort.signal].filter(Boolean)) : stable;
    const binding = {
      peer, stable, signal, owner,
      authorized() {
        if (disposed || lifeSignal?.aborted || signal?.aborted || st[key] !== binding) return false;
        try { return owner() === true; } catch { return false; }
      },
    };
    return binding;
  }

  function startAccess(st, access) {
    const signal = AbortSignal.any([access.signal, st.runAbort.signal].filter(Boolean));
    return { ...access, signal, authorized: () => !disposed && !signal.aborted && access.authorized() };
  }

  function syncTimer() {
    if (!useTimer) return;
    const needed = !disposed && [...boards.values()].some(s => s.pipeline || s.approval);
    if (needed && !timer) {
      timer = setInterval(() => {
        for (const st of boards.values()) {
          if (st.pipeline || st.approval) void pump(st.boardId).catch(() => {});
        }
      }, pollMs);
      timer.unref?.();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function haltPipeline(st, message, code = 'STOPPED', extra = {}) {
    st.pipeline = null;
    st.mode = 'step';
    st.lastNotice = String(message).slice(0, 500);
    st.loopPause = null;
    st.lastError = { code, message: st.lastNotice, ...extra, at: now() };
    syncTimer();
  }

  function stopAutoApproveWithNotice(st, message) {
    st.approval = null;
    st.lastNotice = String(message).slice(0, 500);
    st.lastError = null;
    syncTimer();
  }

  // Build a private candidate. Publish targets and authority only after the
  // task kernel has durably accepted the first command.
  function newSegment(st, board, stages, launch, access) {
    const signature = definitionDigest(board);
    const same = st.stageSignature === signature;
    const { mode = 'step', provider, model, selected = {}, root } = launch;
    return {
      mode, chainId: launch.id, stageSignature: signature, stageTasks: same ? new Map(st.stageTasks) : new Map(),
      pipeline: mode === 'auto' ? grant(st, 'pipeline', access) : null,
      pins: selectedPins(board, same ? st.pins : null, selected), lastSelected: selected, lastRoot: root,
      route: provider && model ? { provider, model } : st.route,
      stepsThisRun: 0, maxStepsThisRun: stepCapFor(stages), loopVisits: Object.create(null),
      loopPause: null, zeroCommitStreak: 0,
    };
  }

  async function readBoard(boardId, authorized) {
    return store.run({ action: 'get', id: boardId }, authorized);
  }

  async function resolveRoute(st, board, stage, summaries) {
    if (st.route?.provider && st.route?.model) return st.route;
    const list = Array.isArray(summaries) ? summaries : [];
    const sameTpl = list.filter(s => s.templateKey === stage.taskKey && s.provider && s.model)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const anyTask = list.filter(s => s.provider && s.model).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const pick = sameTpl[0] ?? anyTask[0];
    if (pick) {
      st.route = { provider: pick.provider, model: pick.model };
      return st.route;
    }
    if (typeof deps.resolveCatalogRoute === 'function') {
      const cat = await deps.resolveCatalogRoute(board).catch(() => null);
      if (cat?.provider && cat?.model) {
        st.route = { provider: cat.provider, model: cat.model };
        return st.route;
      }
    }
    fail('NO_MODEL', '没有可用模型路线，请先确认模型可用或在发起时指定 provider 与 model。');
  }

  async function startStageRun(st, board, stage, summaries, access, launch, scope) {
    const info = stageDefinitionsFor(board);
    const segment = launch ? newSegment(st, board, info.stages, launch, access) : st;
    const template = info.templates.get(stage.taskKey);
    if (!template) fail('STALE', '阶段任务模板已变化，请刷新后重新确认。');
    const existing = stageSummaryFor(segment.stageTasks, stage, summaries, segment.stageSignature);
    if (needsReconciliation(existing)) fail('UNCERTAIN', '本阶段有提交结果待核对，请到任务面板核对回执后再运行。');
    const busy = summaries.find(s => s.stage && ACTIVE_TASK.has(s.status));
    if (busy) {
      return { outcome: 'already_running', stageKey: busy.stage.key, taskId: busy.id, message: '本台已有阶段任务在排队或运行，请先查看该任务。' };
    }
    if (currentPending(existing)) {
      return { outcome: 'needs_review', taskId: existing.id, message: `阶段「${stage.label}」仍有待审提案，请先核对并处理。` };
    }
    const resolved = resolveStageInputs({ board, template, stage, selected: segment.lastSelected, pins: segment.pins }, scope);
    if (!resolved.ok) return { outcome: 'needs_input', message: resolved.message, missing: resolved.missing };
    const route = await resolveRoute(segment, board, stage, summaries);
    if (!access.authorized()) fail('CANCELLED', '本次启动已取消。');
    const pipeline = segment.pipeline;
    function onSettled(task) {
      if (!pipeline?.authorized() || task.id !== st.stageTasks.get(stage.key) || task.currentRunId !== st.activeRunId) return;
      // With no writes or branches, progress is determined entirely by this
      // completion. Only the scheduler may start a new task or approve a write.
      if (task.status === 'completed' && !task.proposals.length && !stage.branches?.length) {
        advanceSettledStage(st, null, stage, task, info);
      }
    }
    const { task, replayed } = await tasks.run({
      action: 'taskStart', id: board.id, expectedRevision: board.revision,
      requestId: launch?.id ?? reqToken('pbs_', segment.chainId, segment.stepsThisRun, stage.key),
      ...(launch && { launchDigest: launch.digest }),
      templateKey: template.key, provider: route.provider, model: route.model, consent: true,
      title: stageTaskTitle(stage),
      stage: { key: stage.key, chainId: segment.chainId, definition: segment.stageSignature },
      ...(resolved.inputs.length ? { inputs: resolved.inputs } : {}),
      ...(resolved.skipped.length ? { allowMissingInputs: resolved.skipped.map(s => s.key) } : {}),
      ...(segment.lastRoot && template.allowRoot === true ? { root: segment.lastRoot } : {}),
    }, pipeline ? { ...access, onSettled } : access);
    if (!task?.id) fail('FAILED', '任务内核未返回任务实例。');
    if (replayed && launch) return { outcome: 'replayed', taskId: task.id };
    if (!access.authorized()) fail('CANCELLED', '本次启动已取消。');

    if (launch) Object.assign(st, segment);
    for (const input of resolved.inputs) {
      const decl = template.inputs.find(i => i.key === input.key);
      if (!decl.multiple) st.pins[decl.table] = input.rowIds;
    }
    st.stageTasks.set(stage.key, task.id);
    st.activeRunId = task.currentRunId;
    const visit = loopVisitKey(template, stage, st.pins);
    st.loopVisits[visit] = (st.loopVisits[visit] ?? 0) + 1;
    st.activeStageKey = stage.key;
    st.lastError = null;
    st.lastNotice = `已发起阶段「${stage.label}」任务，自动装配 ${resolved.inputs.length} 项输入。`;
    return { outcome: 'started', taskId: task.id, message: st.lastNotice };
  }

  function advanceSettledStage(st, board, stage, task, { stages, templates }, scope) {
    applyCommittedPins(st, task);
    const committedInTask = (task.proposals ?? []).filter(p => p.status === 'committed').length;
    if (task.status !== 'completed') return false;

    let noOpSkip = false;
    if (committedInTask === 0) {
      noOpSkip = true;
      const noChangePolicy = stage.onNoChange ?? 'continue';
      const streakAfter = (st.zeroCommitStreak ?? 0) + 1;
      st.zeroCommitStreak = streakAfter;
      if (noChangePolicy === 'pause' || streakAfter >= NO_PROGRESS_LIMIT) {
        const rawFinal = String((task.runs ?? []).at(-1)?.finalText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
        st.pipeline = null;
        st.mode = 'step';
        st.loopPause = null;
        st.lastNotice = (noChangePolicy === 'pause'
          ? `阶段「${stage.label}」完成但未产生落表提案（该阶段设置为无提案即停；目标可能已存在或无需写入）。${rawFinal ? `模型说明：${rawFinal}。` : ''}已暂停自动推进并切回手动，请查看后手动继续或调整目标。`
          : `连续 ${streakAfter} 个阶段完成但未产生落表提案（疑似连续空转），已自动熔断并暂停推进切回手动。${rawFinal ? `最近模型说明：${rawFinal}。` : ''}请核对目标后再次启动托管或调整阶段。`).slice(0, 600);
        st.lastError = null;
        syncTimer();
        return false;
      }
    } else {
      st.zeroCommitStreak = 0;
    }

    const trans = resolvePlaybookTransition({ board, stages, stage, pins: st.pins }, scope);
    if (trans.blocked) {
      haltPipeline(st, trans.blocked, 'NEEDS_INPUT', { stageKey: stage.key });
      return false;
    }
    const nextKey = trans.nextKey;
    if (!nextKey) {
      st.pipeline = null;
      st.loopPause = null;
      st.lastNotice = noOpSkip ? `阶段「${stage.label}」无新提案已跳过，后续阶段流程已走完。` : `阶段「${stage.label}」已完成，全部阶段流程已走完。`;
      st.lastError = null;
      syncTimer();
      return false;
    }

    const targetStage = stages.find(s => s.key === nextKey);
    const maxVisits = targetStage?.loop?.maxVisits ?? 3;
    const targetTemplate = targetStage ? templates.get(targetStage.taskKey) ?? null : null;
    const vkNext = targetStage ? loopVisitKey(targetTemplate, targetStage, st.pins ?? {}) : nextKey;
    const alreadyVisits = st.loopVisits?.[vkNext] ?? 0;
    if (alreadyVisits + 1 > maxVisits) {
      st.pipeline = null;
      st.mode = 'step';
      st.lastError = null;
      st.loopPause = { fromStageKey: stage.key, attemptedStageKey: nextKey, visits: alreadyVisits, maxVisits, at: now() };
      st.lastNotice = `阶段「${targetStage?.label ?? nextKey}」在本链已运行 ${alreadyVisits} 次（上限 ${maxVisits}），已暂停自动推进防循环并切回手动。可点击「继续自动推进」再跑一轮，或改选其他阶段处理。`;
      syncTimer();
      return false;
    }
    if (st.stepsThisRun >= st.maxStepsThisRun) {
      haltPipeline(st, `单轮托管推进已达阶段步数上限（${st.maxStepsThisRun}），已自动暂停防循环并切回手动，如需继续请再次启动。`, 'LOOP_GUARD');
      return false;
    }

    st.stepsThisRun += 1;
    st.activeStageKey = nextKey;
    st.stageTasks.set(nextKey, null);
    st.loopPause = null;
    st.lastNotice = noOpSkip
      ? `阶段「${stage.label}」本次未产生落表提案（目标已存在或无需写入），已自动跳过并继续进入「${targetStage?.label ?? nextKey}」。`
      : (trans.matchedBranch
        ? `阶段「${stage.label}」已完成，命中条件分支进入「${targetStage?.label ?? nextKey}」。`
        : `阶段「${stage.label}」已完成，自动进入下一阶段「${targetStage?.label ?? nextKey}」。`);
    return true;
  }

  async function pump(boardId, { force = false } = {}) {
    const st = boards.get(boardId);
    if (!st || disposed || !available()) return { pipelineActive: false };
    if (!st.pipeline && (!st.approval || pendingStage(boardId))) return { pipelineActive: false };
    if (st.pumpPromise) return st.pumpPromise;
    if (!force && st.lastPumpAt && now() - st.lastPumpAt < throttleMs()) return { pipelineActive: Boolean(st.pipeline), throttled: true };
    st.lastPumpAt = now();

    st.pumpPromise = (async () => {
      for (let iter = 0; iter < MAX_PUMP_ITERATIONS; iter++) {
        const ka = st.pipeline ?? st.approval;
        if (!ka || disposed) break;
        if (!ka.authorized()) {
          if (st.pipeline) haltPipeline(st, '连接或授权已失效，自动推进已停止。', 'DENIED');
          else stopAutoApproveWithNotice(st, '连接或授权已失效，自动批准已关闭。');
          break;
        }
        const scope = { indexes: new Map() };

        if (st.pipeline) {
          let board, task, boardRev, stage, defInfo;
          try {
            board = await readBoard(boardId, ka.authorized);
            if (!ka.authorized()) break;
            if (board.archived) fail('INVALID', '工作台已归档。');
            if (st.stageSignature !== definitionDigest(board)) fail('STALE', '流程定义已变更，请重新确认。');
            defInfo = stageDefinitionsFor(board);
            stage = defInfo.stages.find(s => s.key === st.activeStageKey);
            if (!stage) fail('STALE', '当前阶段已不存在。');
            const taskId = st.stageTasks.get(stage.key);
            if (!taskId) {
              const { tasks: summaries } = await tasks.run({ action: 'taskList', id: boardId, board }, ka);
              if (!ka.authorized()) break;
              const started = await startStageRun(st, board, stage, summaries, ka, undefined, scope);
              if (started.outcome !== 'started') {
                haltPipeline(st, started.message, started.outcome === 'needs_input' ? 'NEEDS_INPUT' : 'NEEDS_REVIEW', { stageKey: stage.key });
              }
              break;
            }

            const detail = await tasks.run({ action: 'taskGet', id: boardId, taskId }, ka);
            if (!ka.authorized()) break;
            if (st.stageTasks.get(stage.key) !== taskId || st.activeStageKey !== stage.key) continue;
            task = detail.task;
            if (!belongsToStage(task, stage, st.stageSignature) || task.stage.chainId !== st.chainId
              || task.currentRunId !== st.activeRunId || task.proposals?.some(p => p.status === 'pending' && p.runId !== st.activeRunId)) {
              fail('STALE', '阶段任务来源已变化，请重新确认。');
            }
            boardRev = detail.boardRevision ?? board.revision;
            if (boardRev !== board.revision) continue;
          } catch (err) {
            if (st.pipeline === ka) haltPipeline(st, err?.publicMessage ?? '阶段任务读取或启动失败，请核对后继续。', err?.code ?? 'FAILED', { stageKey: st.activeStageKey });
            break;
          }
          if (ACTIVE_TASK.has(task.status)) break;
          if (task.status === 'failed') {
            const code = (task.runs ?? []).at(-1)?.error?.code || 'FAILED';
            haltPipeline(st, `阶段「${stage.label}」任务未完成（${code}），已停止自动推进并切回手动，请查看后手动处理。`, code, { stageKey: stage.key });
            break;
          }
          if (task.status === 'paused' || task.pauseReason) {
            haltPipeline(st, '当前任务已暂停，托管授权已结束。请核对后由你决定是否继续。', 'STOPPED', { stageKey: stage.key });
            break;
          }
          if (task.status === 'cancelled') {
            haltPipeline(st, `阶段「${stage.label}」任务已取消，自动推进已切回手动。`, 'CANCELLED', { stageKey: stage.key });
            break;
          }
          const proposals = task.proposals ?? [];
          if (proposals.some(p => ['committing', 'uncertain'].includes(p.status))) {
            haltPipeline(st, `阶段「${stage.label}」有提案处于提交中或结果待对账状态，已切回手动，请核对后再继续。`, 'UNCERTAIN', { stageKey: stage.key });
            break;
          }

          const pending = proposals.filter(p => p.status === 'pending');
          if (pending.length) {
            const batch = pickBatchProposals(pending, boardRev);
            const committedOnTaskNow = proposals.filter(p => p.status === 'committed').length;
            if (batch.choiceRequired) {
              st.approval = null;
              haltPipeline(st, '本阶段有多份基于当前版本的提案，请核对后选择其中一份。', 'CHOICE_REQUIRED', { stageKey: stage.key });
              break;
            }
            if (!batch.chosen && committedOnTaskNow === 0) {
              haltPipeline(st, `阶段「${stage.label}」剩余 ${pending.length} 项待审提案基于旧版本（v${pending[0].baseRevision}，当前 v${boardRev}），无法直接落表；已切回手动，请重新运行本阶段生成新提案。`, 'STALE', { stageKey: stage.key });
              break;
            }
            const out = await executeTaskBatch({
              tasks, boardId, taskId: task.id, access: ka,
              requestIdFor: (kind, pid) => reqToken('pbt_', st.chainId, pid, boardRev, kind),
              expectedRunId: st.activeRunId, expectedRevision: boardRev, expectedProposalIds: pending.map(p => p.id),
              decision: 'approve', requireCrud: true,
            });
            if (!ka.authorized()) break;
            if (out.stoppedReason === 'NOT_PENDING') continue;
            if (out.stoppedReason) {
              st.approval = null;
              const nonCrud = out.stoppedReason === 'NON_CRUD';
              haltPipeline(st,
                nonCrud ? `阶段「${stage.label}」提案包含非标准增改操作，已切回手动交由你核对。` : `阶段「${stage.label}」提案自动落表未成功（${out.stoppedReason}），已切回手动且不会自动重试，请人工处理。`,
                nonCrud ? 'NON_CRUD' : 'DECIDE_FAILED', { stageKey: stage.key });
              break;
            }
            if (out.approvedCount > 0 || out.staleClosedCount > 0) {
              if (out.approvedCount > 0) {
                st.zeroCommitStreak = 0;
                st.lastNotice = `已自动批准落表「${stage.label}」1 项提案${out.boardRevision ? `（当前 v${out.boardRevision}）` : ''}。`;
              } else {
                st.lastNotice = '已自动清理旧版本失效提案，继续处理本阶段。';
              }
              st.lastError = null;
              continue;
            }
            break;
          }

          if (advanceSettledStage(st, board, stage, task, defInfo, scope)) continue;
          break;
        }

        let listRes;
        try { listRes = await tasks.run({ action: 'taskList', id: boardId }, ka); } catch { break; }
        if (!ka.authorized() || st.pipeline) break;
        if (listRes.tasks?.some(needsReconciliation)) {
          stopAutoApproveWithNotice(st, '有提案需要核对回执，已关闭自动批准。');
          break;
        }
        // Close outdated proposals before the one write that advances the board revision.
        const candidates = (listRes.tasks ?? [])
          .filter(s => (s.pendingProposals ?? 0) > 0 && REVIEWABLE_TASK.has(s.status))
          .sort((a, b) => currentPending(a) - currentPending(b));
        if (!candidates.length) break;
        if (candidates.reduce((n, s) => n + currentPending(s), 0) > 1) {
          stopAutoApproveWithNotice(st, '当前版本有多份待审提案，已关闭自动批准，请逐项核对并选择。');
          break;
        }
        const autoAccess = { ...ka, authorized: () => !st.pipeline && ka.authorized() };
        let progressed = false;
        for (const sum of candidates) {
          if (!autoAccess.authorized()) break;
          const out = await executeTaskBatch({
            tasks, boardId, taskId: sum.id, access: autoAccess,
            expectedRevision: listRes.boardRevision, expectedProposalIds: sum.pendingProposalIds,
            requestIdFor: (kind, pid) => reqToken('pba_', pid, kind, idFactory()),
            decision: 'approve', requireCrud: true, uniqueOnBoard: true,
          });
          if (!autoAccess.authorized()) break;
          if (sum.stage && sum.stage.definition === st.stageSignature && st.stageTasks.get(sum.stage.key) === sum.id) {
            applyCommittedPins(st, out.task);
          }
          if (out.stoppedReason === 'NON_CRUD') {
            stopAutoApproveWithNotice(st, '发现含非标准增改项的待批提案，已关闭自动批准并保留提案供人工核对（未自动重试）。');
            break;
          }
          if (out.failedCount > 0) {
            stopAutoApproveWithNotice(st, `自动批准提案未完成（${out.stoppedReason || 'FAILED'}），已关闭自动批准开关并保留提案供人工处理。`);
            break;
          }
          if (out.approvedCount > 0) {
            st.lastError = null;
            st.lastNotice = `已自动批准落表 ${out.approvedCount} 项提案${out.boardRevision ? `（当前 v${out.boardRevision}）` : ''}（自动批准不自动跳阶段）。`;
            progressed = true;
          }
          if (out.staleClosedCount > 0) progressed = true;
        }
        if (!progressed || !st.approval || st.pipeline) break;
      }
      return { pipelineActive: Boolean(st.pipeline), activeStageKey: st.activeStageKey, notice: st.lastNotice };
    })().finally(() => {
      st.pumpPromise = null;
      syncTimer();
    });
    return st.pumpPromise;
  }

  async function buildStatus(st, board, access, options) {
    const list = available() ? await tasks.run({ action: 'taskList', id: board.id, board }, access) : null;
    return playbookStatus(st, board, list, options);
  }

  // Serialize command admission per board. Model execution is owned by the
  // kernel after taskStart returns. Stop and disabling approval always bypass it.
  const commands = new Set();
  const controls = new Map();

  function pendingStage(id) {
    return [...commands].findLast(job => job.id === id && !job.enabling && !job.abort.signal.aborted);
  }

  function cancelPending(matches) {
    for (const job of commands) if (matches(job)) job.abort.abort();
  }

  // Stop and approval settings live only for this host session. A late retry
  // must not stop a subsequent chain or reverse a newer choice.
  function replayedControl(r) {
    if (!r.requestId) return false;
    const key = reqToken('pbc_', r.id, r.requestId);
    // Focus and selection only shape the response, not the command.
    const digest = requestDigest({ action: r.action, enabled: r.enabled });
    if (controls.has(key)) {
      if (controls.get(key) !== digest) fail('STALE', '该请求号已用于其他操作。');
      return true;
    }
    controls.set(key, digest);
    if (controls.size > EXECUTION_LIMITS.receipts) controls.delete(controls.keys().next().value);
    return false;
  }

  async function controlStatus(r, access) {
    const board = await readBoard(r.id, access.authorized);
    const status = await buildStatus(boards.get(r.id), board, access, r);
    return { ...status, lastAction: { outcome: 'replayed', message: '该操作已受理，已刷新当前状态。' } };
  }

  async function run(r, access) {
    const enabling = r.action === 'playbookAutoApprove' && r.enabled;
    if (!enabling && r.action !== 'playbookRun' && r.action !== 'playbookDecide') return dispatch(r, access);
    const prior = !enabling && pendingStage(r.id);
    const job = { id: r.id, peer: access.peer, enabling, abort: new AbortController() };
    const signal = AbortSignal.any([job.abort.signal, access.signal].filter(Boolean));
    const scoped = { ...access, signal, authorized: () => !signal.aborted && access.authorized() };
    job.done = (prior?.done ?? Promise.resolve()).catch(() => {}).then(() => dispatch(r, scoped));
    commands.add(job);
    try { return await job.done; }
    finally { commands.delete(job); }
  }

  function stopPipeline(boardId) {
    cancelPending(job => job.id === boardId && !job.enabling);
    const st = boards.get(boardId);
    if (!st) return;
    st.pipeline = null;
    st.mode = 'step';
    st.loopPause = null;
    st.loopVisits = Object.create(null);
    st.runAbort.abort();
    st.runAbort = new AbortController();
    syncTimer();
  }

  // An emergency halt revokes both grants, but keeps the user's chosen rows.
  const detach = tasks?.onBoardStop?.((boardId, kind) => {
    stopPipeline(boardId);
    cancelPending(job => job.id === boardId && job.enabling);
    const st = boards.get(boardId);
    if (st) stopAutoApproveWithNotice(st, '托管和本台自动批准已关闭，解除停止后如需使用请重新开启。');
    if (kind === 'archive') boards.delete(boardId);
  });

  async function dispatch(r, access) {
    if (disposed || !access?.authorized?.()) fail('DENIED', '当前连接没有本次操作的授权。');
    const boardId = r.id;
    if (r.action === 'playbookStatus') {
      const board = await readBoard(boardId, access.authorized);
      return buildStatus(boards.get(boardId), board, access, r);
    }

    if (r.action === 'playbookStop') {
      if (replayedControl(r)) return controlStatus(r, access);
      const st = ensureState(boardId);
      stopPipeline(boardId);
      let stoppedTasks = 0;
      st.stopping = true;
      try {
        const list = await tasks.run({ action: 'taskList', id: boardId }, access);
        for (const task of list.tasks) {
          if (!task.stage || !ACTIVE_TASK.has(task.status)) continue;
          const result = await tasks.run({
            action: 'taskCancel', id: boardId, taskId: task.id, expectedRunId: task.currentRunId,
            requestId: reqToken('pbc_', r.requestId, task.id),
          }, access);
          if (result.task.status === 'cancelled') stoppedTasks++;
        }
      } catch {
        const message = '托管已停止，但未能核实阶段任务是否取消。请在任务面板核对，仍在运行时可再次停止。';
        st.lastError = { code: 'UNCERTAIN', message, at: now() };
        fail('UNCERTAIN', message);
      } finally {
        st.stopping = false;
      }
      st.lastNotice = `已停止自动推进并切回手动步进${stoppedTasks ? `，取消了 ${stoppedTasks} 个运行中的阶段任务` : ''}。`;
      st.lastError = null;
      const board = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, board, access, r)), lastAction: { outcome: 'stopped', stoppedTasks } };
    }

    if (!available()) fail('UNSUPPORTED', '当前环境未启用受控任务内核。');
    const board = await readBoard(boardId, access.authorized);
    const launch = r.action === 'playbookRun'
      ? { id: reqToken('pbr_', r.requestId ?? idFactory()), digest: requestDigest(r) } : null;
    const activating = r.action === 'playbookAutoApprove' && r.enabled;
    const listing = (launch || activating) && await tasks.run({ action: 'taskList', id: boardId, board, launch }, access);
    if (listing?.launchTaskId) {
      return {
        ...playbookStatus(boards.get(boardId), board, listing, r),
        lastAction: { outcome: 'replayed', taskId: listing.launchTaskId, message: '已受理过本次启动，沿用原任务。' },
      };
    }
    if (Number.isSafeInteger(r.expectedRevision) && board.revision !== r.expectedRevision) fail('STALE', '工作台版本已变化，请刷新后再运行阶段。');
    if (board.archived === true) fail('INVALID', '工作台已归档只读。');
    if (listing?.halted) fail('CANCELLED', '本台已紧急停止，请先在任务面板解除。');

    const defInfo = stageDefinitionsFor(board);
    if (!defInfo.stages.length) fail('UNSUPPORTED', '该工作台未声明任务模板或阶段流程。');
    const stages = defInfo.stages;
    const current = boards.get(boardId);
    const stage = r.stageKey
      ? stages.find(s => s.key === r.stageKey)
      : (stages.find(s => s.key === current?.activeStageKey) ?? stages[0]);
    if (!stage) fail('INVALID', `未找到阶段「${r.stageKey}」。`);

    if (!access.authorized()) fail('CANCELLED', '本次操作已取消。');
    const st = ensureState(boardId);

    if (r.action === 'playbookAutoApprove') {
      if (replayedControl(r)) return controlStatus(r, access);
      if (!r.enabled) {
        cancelPending(job => job.id === boardId && job.enabling);
        st.approval = null;
      } else if (!st.approval?.authorized()) st.approval = grant(st, 'approval', access);
      st.lastError = null;
      st.lastNotice = st.approval
        ? '已开启「自动批准提案」。任务结束后自动关闭过期提案，当前版本只有一份增改提案时自动落表。有多份时暂停等待你选择。重启后自动关闭。'
        : '已关闭「自动批准提案」：手动步进下的提案恢复由你逐条批准。';
      if (st.approval) await pump(boardId, { force: true });
      syncTimer();
      const ka = { signal: access.signal, authorized: access.authorized };
      const freshBoard = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, freshBoard, ka, r)), lastAction: { outcome: st.approval ? 'auto_approve_on' : 'auto_approve_off', enabled: Boolean(st.approval), message: st.lastNotice } };
    }

    if (launch) {
      const busy = listing.tasks.find(s => s.stage && ACTIVE_TASK.has(s.status));
      if (st.stopping) fail('CANCELLED', '本台正在停止阶段任务。');
      if (busy || st.pipeline) {
        const stageKey = busy?.stage.key ?? st.activeStageKey;
        return {
          ...playbookStatus(st, board, listing, r),
          lastAction: { outcome: 'already_running', stageKey, taskId: busy?.id ?? st.stageTasks.get(stageKey),
            message: '本台已有阶段任务或托管流程在运行，请先查看或停止当前流程。' },
        };
      }
      let lastAction;
      try {
        lastAction = await startStageRun(st, board, stage, listing.tasks, startAccess(st, access), { ...r, ...launch });
        if (lastAction.outcome !== 'started') {
          st.lastNotice = lastAction.message;
          st.lastError = null;
        } else if (st.pipeline) {
          lastAction.outcome = 'running';
        }
      } catch (err) {
        if (!access.authorized()) throw err;
        haltPipeline(st, err?.publicMessage ?? '发起阶段任务失败，请核对后继续。', err?.code ?? 'FAILED', { stageKey: stage.key });
        lastAction = { outcome: r.mode === 'auto' ? 'halted' : 'failed', code: st.lastError.code, message: st.lastNotice };
      }
      syncTimer();
      const fresh = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, fresh, access, { selected: r.selected, focusStageKey: stage.key })), lastAction };
    }

    if (r.action === 'playbookDecide') {
      const signature = definitionDigest(board);
      const stageKey = stage.key;
      const ka = { signal: access.signal, authorized: access.authorized };
      const listRes = await tasks.run({ action: 'taskList', id: boardId, board }, ka);
      const taskId = stageSummaryFor(st.stageTasks, stage, listRes.tasks ?? [], signature)?.id ?? null;
      if ((r.taskId && r.taskId !== taskId) || (!r.proposalId && (!r.taskId || !r.proposalIds?.length))) {
        fail('STALE', '待审任务已变化，请刷新后重新核对。');
      }
      if (st.pipeline) fail('STALE', '本台正在托管推进，请先停止托管再手动审批。');
      if (!taskId) {
        return { ...(await buildStatus(st, board, ka, { focusStageKey: stageKey })), lastAction: { outcome: 'no_task', message: '本阶段还没有可审批的任务实例。' } };
      }

      const summary = await executeTaskBatch({
        tasks, boardId, taskId, access: ka,
        requestIdFor: (kind, pid) => reqToken('pbd_', r.requestId, pid, kind),
        expectedProposalIds: r.proposalIds, expectedRevision: r.expectedRevision,
        decision: r.decision, proposalId: r.proposalId ?? null, feedback: typeof r.feedback === 'string' ? r.feedback.trim() : '', requireCrud: false,
      });
      const afterTask = summary.task ?? {};
      if (summary.approvedCount > 0) {
        st.stageSignature = signature;
        st.stageTasks.set(stageKey, taskId);
        st.lastError = null;
        st.loopPause = null;
        applyCommittedPins(st, afterTask);
      }
      const remainPending = summary.remainingPending;
      const failedCount = summary.failedCount;
      const approvedCount = summary.approvedCount;
      const staleClosedCount = summary.staleClosedCount;
      const committedAfter = (afterTask.proposals ?? []).filter(p => p.status === 'committed').length;
      const outcome = batchOutcomeFor(r.decision, summary);
      st.lastNotice = outcome === 'not_pending'
        ? '该提案已不在待审状态，可能已被处理。'
        : formatBatchMessage(r.decision, summary, { feedback: r.feedback, noun: '阶段提案' });

      let nextAction = null;
      const stageClean = (afterTask.status === 'completed' || (afterTask.status === 'paused' && committedAfter > 0)) && remainPending === 0 && failedCount === 0 && approvedCount > 0;
      if (r.decision === 'approve' && r.continueNext === true) {
        if (approvedCount === 0 && staleClosedCount > 0 && remainPending === 0) {
          nextAction = { outcome: 'stale_closed', message: '该提案基于旧版本已失效并关闭，未自动跳阶段；请点击「按最新版本重新生成本阶段」生成新提案。' };
        } else if (!stageClean) {
          nextAction = { outcome: 'paused_review', message: afterTask.status === 'running' || afterTask.status === 'queued' ? '提案已处理，但当前阶段任务模型仍在运行，待任务完成后再继续下一阶段（或开启自动推进自动接力）。' : '仍有未处理完成或非完成态的提案，未自动进入下一阶段。' };
        } else {
          const boardForNext = await readBoard(boardId, access.authorized);
          const pins = selectedPins(boardForNext, st.pins, r.selected);
          const trans = definitionDigest(boardForNext) === signature
            ? resolvePlaybookTransition({ board: boardForNext, stages, stage, pins })
            : { blocked: '阶段定义已变化，请刷新后重新确认。' };
          const nextKey = trans.nextKey;
          if (trans.blocked) {
            nextAction = { outcome: 'needs_input', message: trans.blocked };
            st.lastNotice += ' ' + trans.blocked;
          } else if (!nextKey) {
            st.lastNotice += ' 当前已是最后一个阶段，流程完成。';
          } else {
            const nextStage = stages.find(s => s.key === nextKey);
            try {
              const list = await tasks.run({ action: 'taskList', id: boardId, board: boardForNext }, access);
              const nextLaunch = { id: reqToken('pbn_', r.requestId), digest: requestDigest(r), selected: r.selected };
              const ns = await startStageRun(st, boardForNext, nextStage, list.tasks, startAccess(st, access), nextLaunch);
              nextAction = { ...ns, stageKey: nextKey };
            } catch (err) {
              nextAction = { outcome: 'failed', code: err?.code ?? 'FAILED', stageKey: nextKey, message: err?.publicMessage ?? '下一阶段发起失败。' };
            }
          }
        }
      }
      const freshBoard = await readBoard(boardId, access.authorized);
      const snap = await buildStatus(st, freshBoard, ka, { focusStageKey: nextAction?.stageKey ?? stageKey, selected: r.selected });
      return {
        ...snap,
        lastAction: {
          outcome, message: st.lastNotice,
          approvedCount, staleClosedCount, results: summary.results, skipped: summary.skipped,
          ...(nextAction ? { next: nextAction } : {}),
        },
      };
    }

    fail('INVALID', '未知的阶段流程操作。');
  }

  return {
    run,
    tick: (boardId, opts = {}) => pump(boardId, { force: opts.force ?? true }),
    revoke(peer) {
      if (!peer) return;
      cancelPending(job => job.peer === peer);
      for (const st of boards.values()) {
        if (st.approval?.peer === peer) st.approval = null;
        if (st.pipeline?.peer === peer) {
          st.runAbort.abort();
          st.runAbort = new AbortController();
          haltPipeline(st, '连接已撤销，自动推进已停止并切回手动。', 'DENIED');
        }
      }
      syncTimer();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detach?.();
      cancelPending(() => true);
      commands.clear();
      controls.clear();
      for (const st of boards.values()) {
        st.pipeline = null;
        st.approval = null;
        try { st.runAbort.abort(); } catch {}
      }
      boards.clear();
      if (timer) { clearInterval(timer); timer = null; }
    },
  };
}
