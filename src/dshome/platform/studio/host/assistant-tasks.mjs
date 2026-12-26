import { sameProposalIds } from '../execution/model.mjs';
import { cardAutoEligible } from './assistant-cards.mjs';
import { executeTaskBatch } from './task-batch.mjs';

const APPROVAL_MODES = Object.freeze(['manual', 'data', 'all']);

const RUNNING_TASK_STATUS = new Set(['queued', 'running']);
const STOPPABLE_TASK_STATUS = new Set(['queued', 'running', 'awaiting_review']);
const MAX_WATCHED = 40;

function fail(code, message) {
  throw Object.assign(new Error(String(message || '任务联动操作未完成。')), { code: code || 'FAILED', publicMessage: String(message || '任务联动操作未完成。').slice(0, 380) });
}

function tokenId(prefix, raw) {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '');
  const body = clean.replace(/^[^A-Za-z0-9_-]+/, '');
  return `${prefix}${(body || 'x').slice(0, 120)}`;
}

function projectTaskProposal(p) {
  const ops = Array.isArray(p?.operations) ? p.operations : [];
  let creates = 0, updates = 0;
  const tables = new Set();
  for (const op of ops) {
    if (op.op === 'create') creates += 1;
    else if (op.op === 'update') updates += 1;
    if (typeof op.table === 'string') tables.add(op.table);
  }
  const previews = (Array.isArray(p?.beforePreviews) ? p.beforePreviews : []).slice(0, 4).map(b => ({
    table: String(b?.table ?? ''), field: String(b?.field ?? ''), text: String(b?.preview ?? '').slice(0, 120),
  }));
  return {
    proposalId: String(p?.id ?? ''), status: String(p?.status ?? ''),
    summary: String(p?.summary ?? '').slice(0, 280), baseRevision: p?.baseRevision ?? 0,
    creates, updates, tables: [...tables].slice(0, 6), previews,
    resultRevision: p?.resultRevision ?? null, createdAt: p?.createdAt ?? 0,
  };
}

function projectWatchedDetail(task, boardRevision) {
  const proposals = (Array.isArray(task?.proposals) ? task.proposals : [])
    .slice(-20).map(projectTaskProposal);
  const lastRun = (task.runs ?? []).at(-1) ?? null;
  return {
    ok: true, taskId: task.id, title: task.title, templateKey: task.templateKey, status: task.status,
    provider: task.provider, model: task.model, boardRevision,
    pendingProposals: proposals.filter(p => p.status === 'pending').length,
    currentRun: lastRun ? {
      id: lastRun.id, attempt: lastRun.attempt, status: lastRun.status, calls: lastRun.calls ?? null,
      stepCount: Array.isArray(lastRun.steps) ? lastRun.steps.length : 0,
      errorCode: lastRun.error?.code ?? null,
    } : null,
    proposals,
  };
}

function syncWatchedFromTask(w, task) {
  if (!w || !task) return;
  w.status = task.status ?? w.status;
  const pending = (task.proposals ?? []).filter(p => p.status === 'pending');
  w.pendingProposals = pending.length;
  w.pendingItems = pending.map(projectTaskProposal);
  w.lastRunStatus = task.runs?.at(-1)?.status ?? w.lastRunStatus;
}

export function createTaskLinkage(deps, options = {}) {
  const { tasks, store, now, idFactory, isAlive, notify, refreshBoard, resolveRoute, confirmCardById } = deps;
  const pumpIntervalMs = Number.isFinite(options.pumpMs) && options.pumpMs >= 20 ? options.pumpMs : 3500;
  const pumpThrottleMs = Number.isFinite(options.pumpThrottleMs) && options.pumpThrottleMs >= 0 ? options.pumpThrottleMs : 800;

  const active = new Map();
  let timer = null;
  let disposed = false;

  function available() {
    return Boolean(tasks && Array.isArray(tasks.actions)
      && ['taskList', 'taskGet', 'taskStart', 'taskDecide', 'taskCancel'].every(a => tasks.actions.includes(a)));
  }

  function ensureState(s) {
    if (!s.taskLink) {
      s.taskLink = {
        watched: new Map(), approvalMode: 'manual', approvalEpoch: 0,
        linkageNotice: null, commitSeq: 0, lastCommit: null, lastRefreshAt: 0, refreshing: null, pumping: null,
        abort: new AbortController(),
      };
    }
    return s.taskLink;
  }

  function kAccess(s, access) {
    const st = ensureState(s);
    return {
      signal: st.abort.signal, stable: st.abort.signal,
      peer: access?.peer ?? s.peer ?? undefined,
      owner: access?.owner ?? s.owner,
      authorized: () => !disposed && !st.abort.signal.aborted && isAlive(s),
    };
  }

  function watchedPublic(w) {
    return {
      taskId: w.taskId, boardId: w.boardId, templateKey: w.templateKey, title: w.title,
      status: w.status, pendingProposals: w.pendingProposals ?? 0, lastRunStatus: w.lastRunStatus ?? null,
      note: w.note ?? null, pendingItems: Array.isArray(w.pendingItems) ? w.pendingItems.slice(0, 8) : [],
    };
  }

  function visibleTasks(s) {
    return [...s.taskLink.watched.values()].filter(w => w.boardId === s.boardId)
      .sort((a, b) => b.addedAt - a.addedAt).slice(0, 12).map(watchedPublic);
  }

  function publicState(s) {
    const st = ensureState(s);
    return {
      approvalMode: st.approvalMode,
      linkageNotice: st.linkageNotice ? { ...st.linkageNotice } : null,
      lastTaskCommit: st.lastCommit ? { ...st.lastCommit, items: st.lastCommit.items.map(it => ({ ...it })) } : null,
      trackedTasks: visibleTasks(s),
      canStopTasks: [...st.watched.values()].some(w => STOPPABLE_TASK_STATUS.has(w.status)),
    };
  }

  function syncTimer() {
    if (options.manualOnly) return;
    const needed = !disposed && [...active.values()].some(s => {
      const st = s.taskLink;
      if (!st) return false;
      const activeRunning = [...st.watched.values()].some(w => RUNNING_TASK_STATUS.has(w.status));
      const autoCardsPending = st.approvalMode !== 'manual' && s.cards && [...s.cards.values()].some(c => cardAutoEligible(st.approvalMode, c));
      return activeRunning || Boolean(autoCardsPending);
    });
    if (needed && !timer) {
      timer = setInterval(() => { void pumpAll(); }, pumpIntervalMs);
      timer.unref?.();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function register(s) {
    if (disposed) return;
    ensureState(s);
    active.set(s.sessionId, s);
    syncTimer();
  }

  function onClose(s) {
    active.delete(s.sessionId);
    if (s.taskLink) { try { s.taskLink.abort.abort(); } catch {} }
    syncTimer();
  }

  function setMode(s, mode) {
    if (!APPROVAL_MODES.includes(mode)) fail('INVALID', '确认卡审批档位须为 manual、data 或 all。');
    const st = ensureState(s);
    if (mode !== st.approvalMode) st.approvalEpoch++;
    st.approvalMode = mode;
    if (mode !== 'manual') st.linkageNotice = null;
    register(s);
    return st.approvalMode;
  }

  async function startTask(s, access, args = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const bid = typeof args.boardId === 'string' && args.boardId ? args.boardId : s.boardId;
    if (!bid) fail('INVALID', '未指定目标工作台 boardId。');
    const templateKey = typeof args.templateKey === 'string' ? args.templateKey.trim() : '';
    if (!templateKey) fail('INVALID', 'templateKey 不能为空。');
    const board = await store.run({ action: 'get', id: bid }, () => isAlive(s));
    const templates = Array.isArray(board.definition?.execution?.tasks) ? board.definition.execution.tasks : [];
    const template = templates.find(t => t.key === templateKey);
    if (!template) {
      const avail = templates.map(t => `${t.key}(${t.label})`).join('、') || '无';
      fail('INVALID', `工作台没有任务模板「${templateKey}」。可用模板：${avail}`);
    }
    const inputs = args.inputs === undefined ? [] : args.inputs;
    if (!Array.isArray(inputs) || inputs.some(e => !e || typeof e.key !== 'string' || !Array.isArray(e.rowIds))) {
      fail('INVALID', 'inputs 须为 [{key, rowIds:[行ID...]}] 数组。');
    }
    const route = await resolveRoute(s, board, args);
    if (!route || typeof route.provider !== 'string' || typeof route.model !== 'string' || !route.provider || !route.model) {
      fail('NO_MODEL', '没有可用模型路线，请指定 provider 与 model。');
    }
    const req = {
      action: 'taskStart', id: board.id, expectedRevision: board.revision,
      requestId: tokenId('wt_', idFactory()), templateKey,
      provider: route.provider, model: route.model, consent: true,
      ...(inputs.length ? { inputs: structuredClone(inputs) } : {}),
      ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim().slice(0, 160) } : {}),
      ...(typeof args.root === 'string' && args.root.trim() ? { root: args.root.trim() } : {}),
    };
    const st = ensureState(s);
    const res = await tasks.run(req, kAccess(s, access));
    const task = res?.task;
    if (!task?.id) fail('FAILED', '任务内核未返回有效任务实例。');
    s.taskModelRoute = { provider: route.provider, model: route.model };
    const w = {
      taskId: task.id, boardId: board.id, templateKey: task.templateKey ?? templateKey,
      title: task.title ?? template.label ?? templateKey, status: task.status ?? 'queued',
      pendingProposals: 0, lastRunStatus: task.runs?.at(-1)?.status ?? 'queued',
      pendingItems: [], addedAt: now(), note: null,
    };
    st.watched.set(task.id, w);
    while (st.watched.size > MAX_WATCHED) {
      const oldest = [...st.watched.values()].sort((a, b) => a.addedAt - b.addedAt)[0];
      if (!oldest) break;
      st.watched.delete(oldest.taskId);
    }
    register(s);
    return {
      ok: true, taskId: task.id, title: w.title, templateKey: w.templateKey, status: w.status,
      approvalMode: st.approvalMode,
      modelRoute: { provider: route.provider, model: route.model },
      hint: '受控任务已发起（返回的 approvalMode 是确认卡档位）。本次任务独立于托管推进。未开启本台「自动批准提案」或有多份候选时，请用户在工作台或待办区批准。留意 [工作台回执]，不要反复轮询。',
    };
  }

  async function taskDetail(s, access, args = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const bid = typeof args.boardId === 'string' && args.boardId ? args.boardId : s.boardId;
    const taskId = typeof args.taskId === 'string' ? args.taskId : '';
    if (!bid || !taskId) fail('INVALID', 'taskDetail 需要 boardId（或已绑定工作台）与 taskId。');
    const res = await tasks.run({ action: 'taskGet', id: bid, taskId }, kAccess(s, access));
    const out = projectWatchedDetail(res.task, res.boardRevision);
    const w = ensureState(s).watched.get(taskId);
    if (w?.boardId === bid) {
      w.title = out.title ?? w.title;
      syncWatchedFromTask(w, res.task);
    }
    return out;
  }

  async function decideProposals(s, access, args = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const st = ensureState(s);
    const decision = args.decision === 'reject' ? 'reject' : 'approve';
    if (decision === 'reject' && args.feedback !== undefined && (typeof args.feedback !== 'string' || args.feedback.length > 2000)) {
      fail('INVALID', 'feedback 须为不超过 2000 字的字符串。');
    }
    const { boardId: bid, proposalId, expectedRevision } = args;
    const stale = () => fail('STALE', '工作台或待审提案已变化，请重新核对当前列表。');
    if (!bid || bid !== s.boardId) stale();

    const kAcc = kAccess(s, access);
    const scoped = { ...kAcc, authorized: () => s.boardId === bid && kAcc.authorized() && access.authorized() };
    const batches = [];
    if (proposalId) {
      const task = visibleTasks(s).find(w => w.pendingItems.some(p => p.proposalId === proposalId));
      if (!task) stale();
      batches.push({ taskId: task.taskId });
    } else {
      if (!Array.isArray(args.batches) || !args.batches.length || decision !== 'approve') fail('INVALID');
      // Check the entire selection before writing. The executor rechecks each task at commit time.
      const { tasks: summaries, boardRevision } = await tasks.run({ action: 'taskList', id: bid }, scoped);
      if (expectedRevision !== boardRevision) stale();
      const visible = visibleTasks(s);
      let current;
      for (const batch of args.batches) {
        const { taskId, proposalIds } = batch;
        const task = visible.find(w => w.taskId === taskId);
        const live = summaries.find(t => t.id === taskId);
        if (!task || task.pendingProposals !== task.pendingItems.length
          || !sameProposalIds(task.pendingItems.map(p => p.proposalId), proposalIds)
          || !sameProposalIds(live?.pendingProposalIds, proposalIds)) stale();
        const count = task.pendingItems.filter(p => p.baseRevision === boardRevision).length;
        if (count > 1 || (count && current)) fail('INVALID', '当前版本有多项候选提案，请单独批准其中一项。');
        if (count) current = batch;
        else batches.push(batch);
      }
      // Only the single current proposal can advance the board revision.
      if (current) batches.push(current);
    }

    const results = [];
    let approvedCount = 0, rejectedCount = 0, staleClosedCount = 0;
    let failure = null;
    for (const item of batches) {
      const out = await executeTaskBatch({
        tasks, boardId: bid, taskId: item.taskId, access: scoped,
        requestIdFor: (kind, pid) => tokenId('wtd_', `${pid}_${kind}_${idFactory()}`),
        decision, proposalId, expectedRevision, expectedProposalIds: item.proposalIds, feedback: args.feedback,
      });
      if (out.task) {
        const w = st.watched.get(item.taskId);
        if (w) syncWatchedFromTask(w, out.task);
      }
      for (const r of out.results) {
        results.push({
          proposalId: r.proposalId, ok: Boolean(r.ok), outcome: r.outcome,
          ...(r.resultRevision !== undefined && r.resultRevision !== null ? { resultRevision: r.resultRevision } : {}),
          ...(r.code ? { code: r.code } : {}),
        });
      }
      approvedCount += out.approvedCount;
      rejectedCount += out.rejectedCount;
      staleClosedCount += out.staleClosedCount;
      if (out.failedCount) {
        failure = out.stoppedReason;
        break;
      }
    }

    const label = decision === 'approve'
      ? `已在抽屉批准落表 ${approvedCount} 项任务提案${staleClosedCount ? `，关闭 ${staleClosedCount} 项失效提案` : ''}`
      : `已在抽屉驳回 ${rejectedCount} 项任务提案（未写入正式表）`;
    st.linkageNotice = {
      text: failure ? `${label}，操作已停止（${failure}）。请核对提案状态。` : label + '。',
      isError: Boolean(failure) || (decision === 'approve' && !approvedCount && !staleClosedCount),
    };
    try { await refreshBoard(s, kAcc); } catch {}
    syncTimer();
    return { ok: true, decision, results, approvedCount, rejectedCount, staleClosedCount };
  }

  async function stopTasks(s) {
    const st = ensureState(s);
    const cancelled = [];
    const kAcc = kAccess(s);
    for (const w of st.watched.values()) {
      if (!STOPPABLE_TASK_STATUS.has(w.status)) continue;
      try {
        await tasks.run({ action: 'taskCancel', id: w.boardId, taskId: w.taskId, requestId: tokenId('wtc_', idFactory()) }, kAcc);
        w.status = 'cancelled';
        cancelled.push(w.taskId);
      } catch { /* task already settled */ }
    }
    syncTimer();
    if (cancelled.length) {
      notify(s, `[系统事件] 用户点击了停止任务：已取消本会话发起的 ${cancelled.length} 个活跃受控任务（确认卡审批档位不受影响）。`,
        `已停止 ${cancelled.length} 个助手发起的任务。`, false);
    }
    return cancelled;
  }

  async function refreshTasksIfDue(s, { force = false } = {}) {
    const st = s.taskLink;
    if (disposed || !st?.watched.size || !isAlive(s) || !available()) return;
    if (st.refreshing) return st.refreshing;
    if (!force && now() - st.lastRefreshAt < pumpThrottleMs) return;
    const byBoard = new Map();
    for (const w of st.watched.values()) {
      if (!RUNNING_TASK_STATUS.has(w.status) && !w.pendingProposals) continue;
      if (!byBoard.has(w.boardId)) byBoard.set(w.boardId, []);
      byBoard.get(w.boardId).push(w);
    }
    if (!byBoard.size) return;
    st.lastRefreshAt = now();
    const kAcc = kAccess(s);
    st.refreshing = (async () => {
      for (const [boardId, watched] of [...byBoard].slice(0, 4)) {
        let list;
        try { list = await tasks.run({ action: 'taskList', id: boardId }, kAcc); } catch { continue; }
        const summaries = new Map(list.tasks.map(t => [t.id, t]));
        for (const w of watched) {
          const sum = summaries.get(w.taskId);
          if (!sum) continue;
          w.status = sum.status; w.title = sum.title ?? w.title;
          w.pendingProposals = sum.pendingProposals;
          w.lastRunStatus = sum.lastRun?.status ?? w.lastRunStatus;
          if (!w.pendingProposals) { w.pendingItems = []; continue; }
          if (sameProposalIds(sum.pendingProposalIds, w.pendingItems?.map(p => p.proposalId))) continue;
          try {
            const { task } = await tasks.run({ action: 'taskGet', id: boardId, taskId: w.taskId }, kAcc);
            syncWatchedFromTask(w, task);
          } catch { w.pendingItems = []; }
        }
      }
    })().finally(() => { st.refreshing = null; });
    return st.refreshing;
  }

  async function pumpSession(s, { force = false } = {}) {
    if (disposed || !isAlive(s)) return;
    const st = ensureState(s);
    if (st.pumping) return st.pumping;
    // Switching back to the same mode does not renew a queued approval.
    const epoch = st.approvalEpoch;
    const approvalActive = () => epoch === st.approvalEpoch;
    const candidates = st.approvalMode !== 'manual' && s.cards
      ? [...s.cards.values()].filter(c => cardAutoEligible(st.approvalMode, c))
        .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)).slice(0, 4) : [];
    if (!candidates.length) return refreshTasksIfDue(s, { force }).finally(syncTimer);
    st.pumping = (async () => {
      await refreshTasksIfDue(s, { force });
      const kAcc = { ...kAccess(s), approvalActive };
      const committedCards = [];
      for (const card of candidates) {
        if (!approvalActive() || !kAcc.authorized()) return;
        // No await between checking the exact preview and claiming it for commit.
        if (s.cards.get(card.cardId) !== card || !cardAutoEligible(st.approvalMode, card)) continue;
        try { await confirmCardById(s, card.cardId, kAcc); }
        catch { /* The card's durable status distinguishes an unknown receipt from failure. */ }
        if (!approvalActive() || !kAcc.authorized()) return;
        if (card.status === 'committed') { committedCards.push(card); continue; }
        setMode(s, 'manual');
        const uncertain = card.status === 'uncertain';
        const reason = uncertain ? '写入结果待核对，请核对回执' : `自动写入未成功（${card.status}），请查看后手动处理`;
        st.linkageNotice = { text: `已切回手动审批。确认卡「${String(card.title).slice(0, 40)}」${reason}。`, isError: !uncertain, at: now() };
        break;
      }

      if (committedCards.length && st.approvalMode !== 'manual' && !st.linkageNotice?.isError) {
        const revs = committedCards.map(c => 'v' + (c.resultRevision ?? '?')).join('、');
        st.linkageNotice = { text: `已自动写入 ${committedCards.length} 张确认卡（生成修订 ${revs}）。`, isError: false, at: now() };
        try { await refreshBoard(s, kAcc); } catch {}
      }
    })().finally(() => { st.pumping = null; syncTimer(); });
    return st.pumping;
  }

  async function pumpAll() {
    for (const s of [...active.values()]) {
      if (!isAlive(s)) { onClose(s); continue; }
      try { await pumpSession(s); } catch {}
    }
    syncTimer();
  }

  return {
    ensureState, publicState, register, onClose, setMode, startTask, taskDetail, decideProposals, stopTasks, pumpSession, refreshTasksIfDue,
    dispose() {
      disposed = true;
      if (timer) { clearInterval(timer); timer = null; }
      for (const s of active.values()) { try { s.taskLink?.abort.abort(); } catch {} }
      active.clear();
    },
  };
}
