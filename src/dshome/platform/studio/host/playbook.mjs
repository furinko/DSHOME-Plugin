import { randomUUID } from 'node:crypto';
import { executeTaskBatch, batchOutcomeFor, formatBatchMessage, pickBatchProposals } from './task-batch.mjs';
import {
  chainStepCap, loopVisitKey, stageTaskTitle, stageKeyFromTitle, stageSummaryFor,
  nextStageKey, resolveStageInputs, resolvePlaybookTransition, stageDefinitionsFor,
  stageFocusViews, briefProposal, stageSignature,
} from './playbook-graph.mjs';

export {
  loopVisitKey, stageTaskTitle, nextStageKey, resolveStageInputs, resolvePlaybookTransition, stageDefinitionsFor,
} from './playbook-graph.mjs';
export { pickBatchProposals } from './task-batch.mjs';

const ACTIVE_TASK = new Set(['queued', 'running']);
const REVIEWABLE_TASK = new Set(['awaiting_review', 'completed', 'paused']);
const NO_PROGRESS_LIMIT = 3;
const MAX_PUMP_ITERATIONS = 64;

function fail(code, message) {
  throw Object.assign(new Error(message), { code, publicMessage: message });
}

function cleanToken(raw) {
  return String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '').replace(/^[^A-Za-z0-9_-]+/, '');
}

function reqToken(prefix, raw) {
  const body = cleanToken(raw) || 'x';
  return `${prefix}${body}`.slice(0, 120).replace(/^[^A-Za-z0-9_-]+/, 'r');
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
        boardId, mode: 'step', pipelineActive: false, autoApprove: false,
        activeStageKey: null, route: null, stageTasks: new Map(), stageSignature: null,
        chainId: idFactory(), runEpoch: 0, stepsThisRun: 0, maxStepsThisRun: 24,
        pins: Object.create(null), loopVisits: Object.create(null), loopPause: null, zeroCommitStreak: 0,
        appliedCommitIds: new Set(),
        lastSelected: undefined, lastRoot: undefined, lastNotice: null, lastError: null,
        runAbort: new AbortController(), pumpPromise: null, lastPumpAt: 0,
        peer: null, owner: null, stableSignal: null, updatedAt: now(),
      };
      boards.set(boardId, st);
    }
    return st;
  }

  function applyCommittedPins(st, task) {
    if (!st || !task || !Array.isArray(task.proposals)) return;
    const fresh = task.proposals
      .filter(p => p && p.status === 'committed' && p.id && !st.appliedCommitIds.has(p.id))
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    if (!fresh.length) return;
    const created = new Map(), updated = new Map();
    for (const p of fresh) {
      st.appliedCommitIds.add(p.id);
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

  function seedPinsFromSelected(st, board, selected) {
    if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return;
    for (const [tk, rawIds] of Object.entries(selected)) {
      if (!Array.isArray(rawIds) || !Array.isArray(board.data?.[tk])) continue;
      const valid = new Set(board.data[tk].map(r => r?._id).filter(id => typeof id === 'string' && id));
      const clean = [...new Set(rawIds.filter(id => typeof id === 'string' && valid.has(id)))].slice(0, 8);
      if (clean.length) st.pins[tk] = clean;
    }
  }

  function ownerAlive(st) {
    if (disposed || lifeSignal?.aborted) return false;
    try {
      if (st.peer?.aborted || st.stableSignal?.aborted) return false;
      return typeof st.owner !== 'function' || st.owner() === true;
    } catch { return false; }
  }

  function bgAccess(st) {
    const signal = lifeSignal ? AbortSignal.any([lifeSignal, st.runAbort.signal]) : st.runAbort.signal;
    return {
      signal,
      stable: st.stableSignal ?? lifeSignal ?? undefined,
      ...(st.peer ? { peer: st.peer } : {}),
      owner: st.owner ?? (() => true),
      authorized: () => !signal.aborted && ownerAlive(st),
    };
  }

  function callStartAccess(st, access) {
    return {
      signal: access?.signal ?? st.runAbort.signal,
      stable: access?.stable ?? st.stableSignal ?? lifeSignal ?? undefined,
      ...(access?.peer ? { peer: access.peer } : {}),
      owner: access?.owner ?? st.owner ?? (() => true),
      authorized: () => !disposed && (typeof access?.authorized === 'function' ? access.authorized() : true),
    };
  }

  function bindCaller(st, access) {
    if (access?.stable) st.stableSignal = access.stable;
    else if (access?.peer) st.stableSignal = access.peer;
    if (access?.peer) st.peer = access.peer;
    if (typeof access?.owner === 'function') st.owner = access.owner;
  }

  function syncTimer() {
    if (!useTimer) return;
    const needed = !disposed && [...boards.values()].some(s => (s.pipelineActive && s.mode === 'auto') || (s.autoApprove && ownerAlive(s)));
    if (needed && !timer) {
      timer = setInterval(() => {
        for (const st of boards.values()) {
          if ((st.pipelineActive && st.mode === 'auto') || st.autoApprove) void pump(st.boardId).catch(() => {});
        }
      }, pollMs);
      timer.unref?.();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function haltPipeline(st, message, code = 'STOPPED', extra = {}) {
    st.pipelineActive = false;
    st.mode = 'step';
    st.lastNotice = String(message).slice(0, 500);
    st.loopPause = null;
    st.lastError = { code, message: st.lastNotice, ...extra, at: now() };
    st.updatedAt = now();
    syncTimer();
  }

  function stopAutoApproveWithNotice(st, message) {
    st.autoApprove = false;
    st.lastNotice = String(message).slice(0, 500);
    st.lastError = null;
    st.updatedAt = now();
    syncTimer();
  }

  function beginAutoSegment(st, stageKey, stages) {
    st.mode = 'auto';
    st.pipelineActive = true;
    st.stepsThisRun = 0;
    st.maxStepsThisRun = stepCapFor(stages);
    st.loopVisits = Object.create(null);
    st.chainId = idFactory();
    st.runEpoch += 1;
    st.runAbort = new AbortController();
    st.activeStageKey = stageKey;
  }

  async function readBoard(boardId, authorized) {
    return store.run({ action: 'get', id: boardId }, authorized);
  }

  async function resolveRoute(st, board, stage, opts, summaries) {
    if (typeof opts.provider === 'string' && opts.provider && typeof opts.model === 'string' && opts.model) {
      st.route = { provider: opts.provider, model: opts.model };
      return st.route;
    }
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

  async function startStageRun(st, stage, opts, ka, summaries, accessForStart) {
    const freshBoard = await readBoard(st.boardId, accessForStart.authorized);
    if (freshBoard.archived === true) return { outcome: 'failed', message: '工作台已归档只读，不能发起阶段任务。' };
    const defInfo = stageDefinitionsFor(freshBoard);
    const template = defInfo.templates.get(stage.taskKey);
    if (!template) return { outcome: 'failed', message: `阶段「${stage.label}」引用的任务模板 ${stage.taskKey} 已不存在。` };

    const list = Array.isArray(summaries) ? summaries : [];
    const existing = stageSummaryFor(st.stageTasks, stage, list);
    if (existing && ACTIVE_TASK.has(existing.status)) {
      st.stageTasks.set(stage.key, existing.id);
      return { outcome: 'already_running', taskId: existing.id, message: `阶段「${stage.label}」已有正在运行的任务，继续跟踪该任务而不重复发起。` };
    }
    if (existing && (existing.pendingProposals ?? 0) > 0) {
      const committableExisting = Number.isSafeInteger(existing.currentBasePending) ? existing.currentBasePending : existing.pendingProposals;
      if (committableExisting > 0) {
        st.stageTasks.set(stage.key, existing.id);
        return { outcome: 'needs_review', taskId: existing.id, message: `阶段「${stage.label}」还有 ${committableExisting} 项当前版本待审提案未处理，请先批准或处理后再重新发起。` };
      }
    }

    const resolved = resolveStageInputs({ board: freshBoard, template, stage, selected: opts.selected, pins: st.pins });
    if (!resolved.ok) return { outcome: 'needs_input', message: resolved.message, missing: resolved.missing };

    const route = await resolveRoute(st, freshBoard, stage, opts, list);
    const rawId = opts.deterministicId ? `${st.chainId}_${st.runEpoch}_${st.stepsThisRun}_${stage.key}` : (opts.requestId || idFactory());
    const req = {
      action: 'taskStart', id: freshBoard.id, expectedRevision: freshBoard.revision,
      requestId: reqToken('pbs_', rawId), templateKey: template.key,
      provider: route.provider, model: route.model, consent: true,
      title: stageTaskTitle(stage),
      ...(resolved.inputs.length ? { inputs: resolved.inputs } : {}),
      ...(resolved.skipped.length ? { allowMissingInputs: resolved.skipped.map(s => s.key) } : {}),
      ...(opts.root && template.allowRoot === true ? { root: opts.root } : {}),
    };
    const res = await tasks.run(req, ka);
    const task = res?.task;
    if (!task?.id) return { outcome: 'failed', message: '任务内核未返回任务实例。' };

    st.stageTasks.set(stage.key, task.id);
    const vkStart = loopVisitKey(template, stage, st.pins ?? {});
    st.loopVisits[vkStart] = (st.loopVisits[vkStart] ?? 0) + 1;
    st.activeStageKey = stage.key;
    st.lastError = null;
    st.lastNotice = `已发起阶段「${stage.label}」任务，自动装配 ${resolved.inputs.length} 项输入。`;
    st.updatedAt = now();
    return { outcome: 'started', taskId: task.id, message: st.lastNotice };
  }

  function advanceSettledStage(st, board, stage, template, task, stages, templates) {
    const committedInTask = (task.proposals ?? []).filter(p => p.status === 'committed').length;
    if (task.status !== 'completed' && !(task.status === 'paused' && committedInTask > 0)) return false;

    let noOpSkip = false;
    if (committedInTask === 0) {
      noOpSkip = true;
      const noChangePolicy = stage.onNoChange ?? 'continue';
      const streakAfter = (st.zeroCommitStreak ?? 0) + 1;
      st.zeroCommitStreak = streakAfter;
      if (noChangePolicy === 'pause' || streakAfter >= NO_PROGRESS_LIMIT) {
        const rawFinal = String((task.runs ?? []).at(-1)?.finalText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
        st.pipelineActive = false;
        st.mode = 'step';
        st.loopPause = null;
        st.lastNotice = (noChangePolicy === 'pause'
          ? `阶段「${stage.label}」完成但未产生落表提案（该阶段设置为无提案即停；目标可能已存在或无需写入）。${rawFinal ? `模型说明：${rawFinal}。` : ''}已暂停自动推进并切回手动，请查看后手动继续或调整目标。`
          : `连续 ${streakAfter} 个阶段完成但未产生落表提案（疑似连续空转），已自动熔断并暂停推进切回手动。${rawFinal ? `最近模型说明：${rawFinal}。` : ''}请核对目标后再次启动托管或调整阶段。`).slice(0, 600);
        st.lastError = null;
        st.updatedAt = now();
        syncTimer();
        return false;
      }
    } else {
      st.zeroCommitStreak = 0;
    }

    const trans = resolvePlaybookTransition({ board, stages, stage, template, pins: st.pins ?? {} });
    const nextKey = trans.nextKey;
    if (!nextKey) {
      st.pipelineActive = false;
      st.loopPause = null;
      st.lastNotice = noOpSkip ? `阶段「${stage.label}」无新提案已跳过，后续阶段流程已走完。` : `阶段「${stage.label}」已完成，全部阶段流程已走完。`;
      st.lastError = null;
      st.updatedAt = now();
      syncTimer();
      return false;
    }

    const targetStage = stages.find(s => s.key === nextKey);
    const maxVisits = targetStage?.loop?.maxVisits ?? 3;
    const targetTemplate = targetStage ? templates.get(targetStage.taskKey) ?? null : null;
    const vkNext = targetStage ? loopVisitKey(targetTemplate, targetStage, st.pins ?? {}) : nextKey;
    const alreadyVisits = st.loopVisits?.[vkNext] ?? 0;
    if (alreadyVisits + 1 > maxVisits) {
      st.pipelineActive = false;
      st.mode = 'step';
      st.lastError = null;
      st.loopPause = { fromStageKey: stage.key, attemptedStageKey: nextKey, visits: alreadyVisits, maxVisits, at: now() };
      st.lastNotice = `阶段「${targetStage?.label ?? nextKey}」在本链已运行 ${alreadyVisits} 次（上限 ${maxVisits}），已暂停自动推进防循环并切回手动。可点击「继续自动推进」再跑一轮，或改选其他阶段处理。`;
      st.updatedAt = now();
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
    const activeMode = () => st.pipelineActive && st.mode === 'auto';
    if (!activeMode() && !st.autoApprove) return { pipelineActive: false };
    if (st.pumpPromise) return st.pumpPromise;
    if (!force && st.lastPumpAt && now() - st.lastPumpAt < throttleMs()) return { pipelineActive: st.pipelineActive, throttled: true };
    st.lastPumpAt = now();

    st.pumpPromise = (async () => {
      const ka = bgAccess(st);
      for (let iter = 0; iter < MAX_PUMP_ITERATIONS; iter++) {
        if (disposed || (!activeMode() && !st.autoApprove)) break;
        if (!ownerAlive(st)) {
          if (activeMode()) haltPipeline(st, '连接或授权已失效，自动推进已停止。', 'DENIED');
          else stopAutoApproveWithNotice(st, '连接或授权已失效，自动批准已关闭。');
          break;
        }

        if (activeMode()) {
          let board;
          try { board = await readBoard(boardId, () => ownerAlive(st)); }
          catch (err) { haltPipeline(st, `读取工作台失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED'); break; }
          if (board.archived === true) { haltPipeline(st, '工作台已归档，自动推进已停止。', 'INVALID'); break; }
          const defInfo = stageDefinitionsFor(board);
          const stages = defInfo.stages;
          if (!stages.length) { haltPipeline(st, '工作台没有可执行的任务模板阶段，已切回手动。', 'UNSUPPORTED'); break; }
          if (st.stageSignature && st.stageSignature !== stageSignature(stages)) {
            haltPipeline(st, '阶段流程定义在运行中发生变更，已停止自动推进并切回手动，请确认后继续。', 'STALE');
            break;
          }
          st.stageSignature = stageSignature(stages);
          const stage = stages.find(s => s.key === st.activeStageKey) ?? stages[0];
          st.activeStageKey = stage.key;
          const template = defInfo.templates.get(stage.taskKey);
          if (!template) { haltPipeline(st, `阶段「${stage.label}」的任务模板已不存在，已切回手动。`, 'REFERENCE', { stageKey: stage.key }); break; }

          let listRes;
          try { listRes = await tasks.run({ action: 'taskList', id: boardId }, ka); }
          catch (err) { haltPipeline(st, `读取任务台账失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED'); break; }
          const summaries = listRes.tasks ?? [];
          let sum = st.stageTasks.get(stage.key) ? summaries.find(s => s.id === st.stageTasks.get(stage.key)) ?? null : null;
          if (!sum) {
            const sameStage = summaries.filter(s => stageKeyFromTitle(s?.title) === stage.key)
              .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
            const inflight = sameStage.find(s => ACTIVE_TASK.has(s.status))
              ?? sameStage.find(s => (s.currentBasePending ?? 0) > 0)
              ?? null;
            if (inflight) {
              st.stageTasks.set(stage.key, inflight.id);
              sum = inflight;
            }
          }

          if (!sum) {
            let started;
            try {
              started = await startStageRun(st, stage, { deterministicId: true, selected: st.lastSelected, root: st.lastRoot }, ka, summaries, { authorized: ka.authorized });
            } catch (err) {
              if (err?.code === 'STALE') {
                try {
                  started = await startStageRun(st, stage, { deterministicId: true, selected: st.lastSelected, root: st.lastRoot }, ka, summaries, { authorized: ka.authorized });
                } catch (err2) {
                  haltPipeline(st, `发起阶段任务失败（${err2?.code || 'FAILED'}），已切回手动。`, err2?.code || 'FAILED', { stageKey: stage.key });
                  break;
                }
              } else {
                haltPipeline(st, `发起阶段「${stage.label}」任务失败（${err?.code || 'FAILED'}）：${String(err?.publicMessage || err?.message || '').slice(0, 160)}`, err?.code || 'FAILED', { stageKey: stage.key });
                break;
              }
            }
            if (started.outcome === 'started') break;
            if (started.outcome === 'already_running' && started.taskId) { st.stageTasks.set(stage.key, started.taskId); continue; }
            haltPipeline(st, started.message || `阶段「${stage.label}」暂不能发起，已切回手动。`, started.outcome === 'needs_input' ? 'NEEDS_INPUT' : 'NEEDS_REVIEW', { stageKey: stage.key });
            break;
          }

          let detail;
          try { detail = await tasks.run({ action: 'taskGet', id: boardId, taskId: sum.id }, ka); }
          catch (err) {
            if (err?.code === 'NOT_FOUND') { st.stageTasks.set(stage.key, null); continue; }
            haltPipeline(st, `读取阶段任务失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED');
            break;
          }
          const task = detail?.task;
          if (!task) { st.stageTasks.set(stage.key, null); continue; }
          applyCommittedPins(st, task);
          const boardRev = detail.boardRevision ?? board.revision;

          if (ACTIVE_TASK.has(task.status)) break;
          if (task.status === 'failed') {
            const code = (task.runs ?? []).at(-1)?.error?.code || 'FAILED';
            haltPipeline(st, `阶段「${stage.label}」任务未完成（${code}），已停止自动推进并切回手动，请查看后手动处理。`, code, { stageKey: stage.key });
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
            if (!batch.chosen && committedOnTaskNow === 0) {
              haltPipeline(st, `阶段「${stage.label}」剩余 ${pending.length} 项待审提案基于旧版本（v${pending[0].baseRevision}，当前 v${boardRev}），无法直接落表；已切回手动，请重新运行本阶段生成新提案。`, 'STALE', { stageKey: stage.key });
              break;
            }
            const out = await executeTaskBatch({
              tasks, boardId, taskId: task.id, access: ka,
              requestIdFor: (kind, pid) => reqToken('pbt_', `${st.chainId}_${pid}_${boardRev}_${kind}`),
              decision: 'approve', requireCrud: true,
            });
            applyCommittedPins(st, out.task);
            if (out.stoppedReason === 'NOT_PENDING') continue;
            if (out.stoppedReason) {
              st.autoApprove = false;
              const nonCrud = out.stoppedReason === 'NON_CRUD';
              haltPipeline(st,
                nonCrud ? `阶段「${stage.label}」提案包含非标准增改操作，已切回手动交由你核对。` : `阶段「${stage.label}」提案自动落表未成功（${out.stoppedReason}），已切回手动且不会自动重试，请人工处理。`,
                nonCrud ? 'NON_CRUD' : 'DECIDE_FAILED', { stageKey: stage.key });
              break;
            }
            if (out.approvedCount > 0 || out.staleClosedCount > 0 || out.supersededClosedCount > 0 || out.rejectedCount > 0) {
              if (out.approvedCount > 0) {
                st.zeroCommitStreak = 0;
                st.lastNotice = `已自动批准落表「${stage.label}」1 项提案${out.boardRevision ? `（当前 v${out.boardRevision}）` : ''}。`;
              } else {
                st.lastNotice = '已自动清理旧版本失效或被覆盖的提案，继续处理本阶段。';
              }
              st.lastError = null;
              continue;
            }
            break;
          }

          if (advanceSettledStage(st, board, stage, template, task, stages, defInfo.templates)) continue;
          break;
        }

        let listRes;
        try { listRes = await tasks.run({ action: 'taskList', id: boardId }, ka); } catch { break; }
        const candidates = (listRes.tasks ?? [])
          .filter(s => (s.pendingProposals ?? 0) > 0 && REVIEWABLE_TASK.has(s.status))
          .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
        if (!candidates.length) break;
        const autoAccess = { ...ka, authorized: () => st.autoApprove && !activeMode() && ka.authorized() };
        let progressed = false;
        for (const sum of candidates.slice(0, 8)) {
          if (!autoAccess.authorized()) break;
          const out = await executeTaskBatch({
            tasks, boardId, taskId: sum.id, access: autoAccess,
            requestIdFor: (kind, pid) => reqToken('pba_', `${st.chainId}_${pid}_${kind}_${idFactory().slice(0, 8)}`),
            decision: 'approve', requireCrud: true,
          });
          applyCommittedPins(st, out.task);
          if (!autoAccess.authorized()) break;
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
          if (out.staleClosedCount > 0 || out.supersededClosedCount > 0 || out.rejectedCount > 0) progressed = true;
        }
        if (!progressed || !st.autoApprove || activeMode()) break;
      }
      return { pipelineActive: st.pipelineActive, activeStageKey: st.activeStageKey, notice: st.lastNotice };
    })().finally(() => {
      st.pumpPromise = null;
      st.updatedAt = now();
      syncTimer();
    });
    return st.pumpPromise;
  }

  async function buildStatus(st, board, ka, { focusStageKey = null, selected = st?.lastSelected ?? {} } = {}) {
    const defInfo = stageDefinitionsFor(board);
    const stages = defInfo.stages;
    if (!available() || !stages.length) {
      return {
        ok: true, supported: false, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
        mode: st?.mode ?? 'step', pipelineActive: false, activeStageKey: null, autoApprove: Boolean(st?.autoApprove), stages: [],
        notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
        reason: stages.length ? '当前环境未启用受控任务内核。' : '该工作台未声明 execution.tasks 受控任务模板，可先用「更多操作 → 交给助手修改」补齐任务模板与阶段流程。',
      };
    }

    const listRes = await tasks.run({ action: 'taskList', id: board.id }, ka);
    const summaries = listRes.tasks ?? [];
    const stageTasks = st?.stageTasks ?? new Map();
    const sumsByStage = new Map(stages.map(s => [s.key, stageSummaryFor(stageTasks, s, summaries)]));

    const previewByStage = new Map();
    for (const s of stages) {
      const sum = sumsByStage.get(s.key);
      if (!sum || !(sum.pendingProposals > 0)) continue;
      try {
        const d = await tasks.run({ action: 'taskGet', id: board.id, taskId: sum.id }, ka);
        if (d?.task) previewByStage.set(s.key, (d.task.proposals ?? []).filter(p => p.status === 'pending').slice(0, 5).map(briefProposal));
      } catch { previewByStage.set(s.key, []); }
    }

    const focusKeyForNext = focusStageKey ?? st?.activeStageKey ?? null;
    const outStages = stages.map(s => {
      const template = defInfo.templates.get(s.taskKey);
      const sum = sumsByStage.get(s.key) ?? null;
      const taskStatus = sum?.status ?? null;
      const pendingCount = sum?.pendingProposals ?? 0;
      const committableCount = sum && Number.isSafeInteger(sum.currentBasePending) ? sum.currentBasePending : pendingCount;
      const stalePendingCount = Math.max(0, pendingCount - committableCount);
      const committedInTask = sum?.committedProposals ?? 0;
      const resolved = template
        ? resolveStageInputs({ board, template, stage: s, selected, pins: st?.pins ?? null })
        : { ok: false, message: '阶段任务模板不存在。', missing: [] };

      let state = 'idle';
      if (taskStatus === 'queued') state = 'queued';
      else if (taskStatus === 'running') state = 'running';
      else if (committableCount > 0) state = 'needs_review';
      else if (!resolved.ok) state = 'needs_input';
      else if (taskStatus === 'failed' || (st?.lastError?.stageKey === s.key && !st?.pipelineActive && st.lastError.code !== 'NEEDS_INPUT')) state = 'error';
      else if (taskStatus === 'completed') state = committedInTask === 0 ? 'no_change' : 'done';
      else if (taskStatus === 'paused') state = committedInTask > 0 ? 'done' : 'paused';

      const activeOrReview = state === 'running' || state === 'queued' || state === 'needs_review';
      const canRun = Boolean(template) && resolved.ok && !activeOrReview && board.archived !== true;
      const runDisabledReason = !template ? '阶段任务模板不存在'
        : state === 'running' ? '本阶段任务正在运行中'
          : state === 'queued' ? '本阶段任务正在排队中（同板串行执行）'
            : state === 'needs_review' ? '请先批准或处理本阶段待审提案'
              : !resolved.ok ? resolved.message
                : board.archived === true ? '工作台已归档只读' : null;
      const rowCount = s.outputTable ? (Array.isArray(board.data?.[s.outputTable]) ? board.data[s.outputTable].length : 0) : null;

      return {
        key: s.key, label: s.label, taskKey: s.taskKey,
        nextKey: nextStageKey(stages, s),
        resolvedNextKey: s.key === focusKeyForNext
          ? (() => { try { return resolvePlaybookTransition({ board, stages, stage: s, template, pins: st?.pins ?? {} }).nextKey; } catch { return nextStageKey(stages, s); } })()
          : nextStageKey(stages, s),
        branchTargets: [...new Set((Array.isArray(s.branches) ? s.branches : []).map(b => b.next))],
        loopMaxVisits: s.loop?.maxVisits ?? null,
        visits: st?.loopVisits?.[loopVisitKey(template, s, st?.pins ?? {})] ?? 0,
        views: stageFocusViews(s, board),
        outputTable: s.outputTable ?? null, rowCount,
        state, taskId: sum?.id ?? null, taskStatus,
        pendingProposals: pendingCount,
        stalePendingCount,
        pendingItems: previewByStage.get(s.key) ?? [],
        canRun, runDisabledReason,
        missingInputs: resolved.missing ?? [],
        inputPreview: (resolved.inputs ?? []).map(inp => {
          const decl = (template?.inputs ?? []).find(i => i.key === inp.key);
          return { key: inp.key, label: decl?.label ?? inp.key, count: inp.rowIds.length };
        }),
        committedCount: committedInTask,
      };
    });

    const activeStageKey = st?.activeStageKey && stages.some(s => s.key === st.activeStageKey)
      ? st.activeStageKey
      : (outStages.find(s => s.state === 'running' || s.state === 'queued' || s.state === 'needs_review')?.key ?? outStages[0]?.key ?? null);
    return {
      ok: true, supported: true, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
      mode: st?.mode ?? 'step', pipelineActive: Boolean(st?.pipelineActive && st?.mode === 'auto'),
      activeStageKey, stages: outStages,
      loopPause: st?.loopPause ?? null,
      autoApprove: Boolean(st?.autoApprove),
      targets: summarizePins(board, st?.pins),
      notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
    };
  }

  function summarizePins(board, pins) {
    const out = [];
    const tableDefs = new Map((board.definition?.tables ?? []).map(td => [td.key, td]));
    for (const [tk, ids] of Object.entries(pins ?? {})) {
      if (!Array.isArray(ids) || !ids.length || out.length >= 6) continue;
      const rows = Array.isArray(board.data?.[tk]) ? board.data[tk] : [];
      const byId = new Map(rows.map(r => [r._id, r]));
      const validIds = ids.filter(id => byId.has(id));
      if (!validIds.length) continue;
      const tDef = tableDefs.get(tk);
      out.push({
        table: tk, tableLabel: tDef?.label ?? tk, ids: validIds.slice(0, 8),
        labels: validIds.slice(0, 3).map(id => { const row = byId.get(id); const lv = tDef?.primary ? row[tDef.primary] : null; return String(lv ?? id).slice(0, 40); }),
      });
    }
    return out;
  }

  async function run(r, access) {
    if (disposed || !access || typeof access.authorized !== 'function' || access.authorized() !== true) fail('DENIED', '当前连接没有本次操作的授权。');
    const boardId = r.id;

    if (r.action === 'playbookStatus') {
      const cur = boards.get(boardId);
      if (cur && ((cur.pipelineActive && cur.mode === 'auto') || cur.autoApprove)) {
        try { await pump(boardId); } catch { /* surfaced via status */ }
      }
      const st = boards.get(boardId) ?? null;
      const ka = { signal: access.signal, authorized: access.authorized };
      return buildStatus(st, await readBoard(boardId, access.authorized), ka, { focusStageKey: r.focusStageKey ?? null, selected: r.selected ?? st?.lastSelected ?? {} });
    }

    bindCaller(ensureState(boardId), access);
    const st = boards.get(boardId);

    if (r.action === 'playbookStop') {
      st.pipelineActive = false;
      st.mode = 'step';
      st.loopPause = null;
      st.loopVisits = Object.create(null);
      st.runEpoch += 1;
      try { st.runAbort.abort(); } catch {}
      st.runAbort = new AbortController();
      const stoppedTasks = [];
      const kaCancel = { signal: access.signal, authorized: access.authorized };
      try {
        const listRes = await tasks.run({ action: 'taskList', id: boardId }, kaCancel);
        const activeIds = new Set();
        for (const sum of (listRes.tasks ?? [])) {
          if (!ACTIVE_TASK.has(sum.status)) continue;
          if (stageKeyFromTitle(sum.title) || [...st.stageTasks.values()].includes(sum.id)) activeIds.add(sum.id);
        }
        for (const taskId of [...activeIds].slice(0, 12)) {
          try {
            await tasks.run({ action: 'taskCancel', id: boardId, taskId, requestId: reqToken('pbc_', `${cleanToken(r.requestId)}_${taskId}`) }, kaCancel);
            stoppedTasks.push(taskId);
          } catch { /* already settled */ }
        }
      } catch { /* mode is already manual */ }
      st.lastNotice = `已停止自动推进并切回手动步进${stoppedTasks.length ? `，取消了 ${stoppedTasks.length} 个运行中的阶段任务` : ''}。`;
      st.lastError = null;
      st.updatedAt = now();
      syncTimer();
      const board = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, board, kaCancel, {})), lastAction: { outcome: 'stopped', stoppedTasks: stoppedTasks.length } };
    }

    if (!available()) fail('UNSUPPORTED', '当前环境未启用受控任务内核。');
    const board = await readBoard(boardId, access.authorized);
    if (Number.isSafeInteger(r.expectedRevision) && board.revision !== r.expectedRevision) fail('STALE', '工作台版本已变化，请刷新后再运行阶段。');
    if (board.archived === true) fail('INVALID', '工作台已归档只读。');

    const defInfo = stageDefinitionsFor(board);
    if (!defInfo.stages.length) fail('UNSUPPORTED', '该工作台未声明任务模板或阶段流程。');
    const stages = defInfo.stages;
    const stage = r.stageKey
      ? stages.find(s => s.key === r.stageKey)
      : (stages.find(s => s.key === st.activeStageKey) ?? stages[0]);
    if (!stage) fail('INVALID', `未找到阶段「${r.stageKey}」。`);

    if (r.action === 'playbookAutoApprove') {
      st.autoApprove = r.enabled === true;
      st.lastError = null;
      st.lastNotice = st.autoApprove
        ? '已开启「自动批准提案」：本台全部受控任务的 CRUD 提案在模型收尾后自动批准落表，并自动关闭旧版本失效/被覆盖提案（不自动跳下一阶段；重启后恢复默认关闭）。'
        : '已关闭「自动批准提案」：手动步进下的提案恢复由你逐条批准。';
      if (st.autoApprove) await pump(boardId, { force: true });
      syncTimer();
      const ka = { signal: access.signal, authorized: access.authorized };
      const freshBoard = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, freshBoard, ka, { focusStageKey: st.activeStageKey ?? null, selected: st.lastSelected })), lastAction: { outcome: st.autoApprove ? 'auto_approve_on' : 'auto_approve_off', enabled: st.autoApprove, message: st.lastNotice } };
    }

    if (r.action === 'playbookRun') {
      const kaList = { signal: access.signal, authorized: access.authorized };
      const listRes = await tasks.run({ action: 'taskList', id: boardId }, kaList);
      const summaries = listRes.tasks ?? [];
      const wasAutoActive = st.pipelineActive && st.mode === 'auto';
      const keyOfTask = sum => {
        const tagKey = stageKeyFromTitle(sum.title);
        if (tagKey && stages.some(s => s.key === tagKey)) return tagKey;
        for (const [k, tid] of st.stageTasks.entries()) if (tid === sum.id && stages.some(s => s.key === k)) return k;
        return null;
      };
      const inflight = summaries.filter(s => ACTIVE_TASK.has(s.status)).map(sum => ({ sum, key: keyOfTask(sum) })).filter(x => x.key)
        .sort((a, b) => (a.sum.status === 'running' ? 0 : 1) - (b.sum.status === 'running' ? 0 : 1) || (a.sum.createdAt ?? 0) - (b.sum.createdAt ?? 0));
      const otherInflight = inflight.filter(x => x.key !== stage.key);

      if (r.mode) st.mode = r.mode;
      st.lastSelected = r.selected ?? st.lastSelected ?? {};
      st.loopPause = null;
      st.zeroCommitStreak = 0;
      seedPinsFromSelected(st, board, r.selected);
      st.lastRoot = typeof r.root === 'string' ? r.root : undefined;
      if (r.provider && r.model) st.route = { provider: r.provider, model: r.model };
      st.lastError = null;
      st.updatedAt = now();

      if (st.mode === 'auto' && !wasAutoActive) beginAutoSegment(st, stage.key, stages);
      let lastAction;
      if (otherInflight.length > 0) {
        const chosen = otherInflight[0];
        const busyStage = stages.find(s => s.key === chosen.key);
        st.activeStageKey = chosen.key;
        st.stageTasks.set(chosen.key, chosen.sum.id);
        st.stageSignature = stageSignature(stages);
        st.pipelineActive = st.mode === 'auto';
        st.lastNotice = `本台已有阶段「${busyStage.label}」的任务正在${chosen.sum.status === 'queued' ? '排队' : '运行'}中，已改为跟随该任务而不重复发起（如需先运行其他阶段，请先点「停止」取消在途任务）。`;
        syncTimer();
        lastAction = { outcome: 'already_running', stageKey: chosen.key, taskId: chosen.sum.id, message: st.lastNotice };
        const freshBoardBusy = await readBoard(boardId, access.authorized);
        return { ...(await buildStatus(st, freshBoardBusy, kaList, { focusStageKey: chosen.key, selected: st.lastSelected })), lastAction };
      }

      if (st.mode === 'auto') {
        st.stageSignature = stageSignature(stages);
        st.activeStageKey = stage.key;
        st.stageTasks.set(stage.key, null);
        st.lastNotice = null;
        syncTimer();
        try { await pump(boardId, { force: true }); } catch {}
        lastAction = st.lastError ? { outcome: 'halted', message: st.lastError.message } : { outcome: st.pipelineActive ? 'running' : 'settled', message: st.lastNotice };
      } else {
        st.pipelineActive = false;
        st.activeStageKey = stage.key;
        st.lastNotice = null;
        const kaStart = callStartAccess(st, access);
        try {
          lastAction = await startStageRun(st, stage, { ...r, deterministicId: false }, kaStart, summaries, { authorized: kaStart.authorized });
        } catch (err) {
          st.lastError = { code: err?.code || 'FAILED', message: String(err?.publicMessage || err?.message || '发起失败'), stageKey: stage.key, at: now() };
          st.lastNotice = st.lastError.message;
          lastAction = { outcome: 'failed', code: st.lastError.code, message: st.lastError.message };
        }
      }
      const freshBoard = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, freshBoard, kaList, { focusStageKey: st.activeStageKey ?? stage.key, selected: st.lastSelected })), lastAction };
    }

    if (r.action === 'playbookDecide') {
      st.lastError = null;
      st.loopPause = null;
      const stageKey = stage.key;
      const ka = { signal: access.signal, authorized: access.authorized };
      const listRes = await tasks.run({ action: 'taskList', id: boardId }, ka);
      const taskId = stageSummaryFor(st.stageTasks, stage, listRes.tasks ?? [])?.id ?? null;
      if (taskId) st.stageTasks.set(stageKey, taskId);
      if (!taskId) {
        return { ...(await buildStatus(st, board, ka, { focusStageKey: stageKey })), lastAction: { outcome: 'no_task', message: '本阶段还没有可审批的任务实例。' } };
      }

      const summary = await executeTaskBatch({
        tasks, boardId, taskId, access: ka,
        requestIdFor: (kind, pid) => reqToken('pbd_', `${pid}_${kind}_${idFactory().slice(0, 8)}`),
        decision: r.decision, proposalId: r.proposalId ?? null, feedback: typeof r.feedback === 'string' ? r.feedback.trim() : '', requireCrud: false,
      });
      const afterTask = summary.task ?? {};
      applyCommittedPins(st, afterTask);
      const remainPending = summary.remainingPending;
      const failedCount = summary.failedCount;
      const approvedCount = summary.approvedCount;
      const staleClosedCount = summary.staleClosedCount;
      const supersededClosedCount = summary.supersededClosedCount;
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
          const trans = resolvePlaybookTransition({ board: boardForNext, stages, stage, template: defInfo.templates.get(stage.taskKey), pins: st.pins ?? {} });
          const nextKey = trans.nextKey;
          if (!nextKey) {
            st.lastNotice += ' 当前已是最后一个阶段，流程完成。';
          } else {
            const nextStage = stages.find(s => s.key === nextKey);
            st.activeStageKey = nextKey;
            st.stageTasks.set(nextKey, null);
            st.lastSelected = r.selected ?? st.lastSelected ?? {};
            seedPinsFromSelected(st, boardForNext, r.selected);
            if (st.mode === 'auto') {
              beginAutoSegment(st, nextKey, stages);
              st.stageSignature = stageSignature(stages);
              syncTimer();
              try { await pump(boardId, { force: true }); } catch {}
              nextAction = { outcome: st.pipelineActive ? 'auto_started' : 'settled', stageKey: nextKey, message: st.lastNotice };
            } else {
              const kaStart = callStartAccess(st, access);
              try {
                const freshList = await tasks.run({ action: 'taskList', id: boardId }, ka);
                const ns = await startStageRun(st, nextStage, { ...r, selected: st.lastSelected, deterministicId: false }, kaStart, freshList.tasks ?? [], { authorized: kaStart.authorized });
                nextAction = { ...ns, stageKey: nextKey };
              } catch (err) {
                nextAction = { outcome: 'failed', code: err?.code || 'FAILED', stageKey: nextKey, message: String(err?.publicMessage || err?.message || '下一阶段发起失败') };
              }
            }
          }
        }
      }
      st.updatedAt = now();
      const freshBoard = await readBoard(boardId, access.authorized);
      const snap = await buildStatus(st, freshBoard, ka, { focusStageKey: nextAction?.stageKey ?? stageKey, selected: st.lastSelected });
      return {
        ...snap,
        lastAction: {
          outcome, message: st.lastNotice,
          approvedCount, staleClosedCount, supersededClosedCount, results: summary.results, skipped: summary.skipped,
          ...(nextAction ? { next: nextAction } : {}),
        },
      };
    }

    fail('INVALID', '未知的阶段流程操作。');
  }

  return {
    run,
    tick: (boardId, opts = {}) => pump(boardId, { force: opts.force ?? true }),
    dropBoard(boardId) {
      const st = boards.get(boardId);
      if (!st) return;
      st.pipelineActive = false;
      st.autoApprove = false;
      st.mode = 'step';
      try { st.runAbort.abort(); } catch {}
      boards.delete(boardId);
      syncTimer();
    },
    revoke(peer) {
      for (const st of boards.values()) {
        if (st.peer && st.peer === peer) {
          st.pipelineActive = false;
          st.autoApprove = false;
          st.mode = 'step';
          st.lastNotice = '连接已撤销，自动推进已停止并切回手动。';
          try { st.runAbort.abort(); } catch {}
          st.runAbort = new AbortController();
        }
      }
      syncTimer();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const st of boards.values()) {
        st.pipelineActive = false;
        st.autoApprove = false;
        try { st.runAbort.abort(); } catch {}
      }
      boards.clear();
      if (timer) { clearInterval(timer); timer = null; }
    },
  };
}
