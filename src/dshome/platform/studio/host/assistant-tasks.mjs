export const APPROVAL_MODES = Object.freeze(['manual', 'data', 'all']);

export function cardHasRemove(card) {
  const acts = Array.isArray(card?.actions) ? card.actions : [];
  const prev = Array.isArray(card?.previewOps) ? card.previewOps : [];
  return acts.some(a => a?.type === 'remove') || prev.some(o => o?.op === 'remove');
}

export function cardAutoEligible(mode, card) {
  if (!card || card.status !== 'pending') return false;
  if (mode !== 'data' && mode !== 'all') return false;
  if (card.kind === 'design') return mode === 'all';
  if (card.kind === 'data') return !cardHasRemove(card);
  return false;
}

function enterManualAfterAutoStop(st, reason, nowMs) {
  st.failStopCount = (st.failStopCount || 0) + 1;
  st.approvalMode = 'manual';
  if (reason) st.linkageNotice = { text: String(reason).slice(0, 300), isError: true, at: nowMs };
}

const ACTIVE_TASK_STATUS = new Set(['queued', 'running', 'awaiting_review']);
const MAX_WATCHED = 40;

function fail(code, message) {
  throw Object.assign(new Error(String(message || '任务联动操作未完成。')), { code: code || 'FAILED', publicMessage: String(message || '任务联动操作未完成。').slice(0, 380) });
}

function tokenId(prefix, raw) {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '');
  const body = clean.replace(/^[^A-Za-z0-9_-]+/, '');
  return `${prefix}${(body || 'x').slice(0, 120)}`;
}

export function isCrudTaskProposal(proposal) {
  const ops = Array.isArray(proposal?.operations) ? proposal.operations : [];
  return ops.length > 0 && ops.every(op => op && (op.op === 'create' || op.op === 'update'));
}

export function projectTaskProposal(p) {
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

export function projectWatchedDetail(task, boardRevision) {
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

function countPending(task) {
  return (Array.isArray(task?.proposals) ? task.proposals : []).filter(p => p.status === 'pending').length;
}

export function createTaskLinkage(deps, options = {}) {
  const { tasks, store, now, idFactory, isAlive, notify, refreshBoard, resolveRoute } = deps;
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
        watched: new Map(), approvalMode: 'manual', autoDecided: new Map(), autoCards: new Set(),
        failStopCount: 0, linkageNotice: null, commitSeq: 0, lastCommit: null, lastPumpAt: 0, pumping: null,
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

  function publicState(s) {
    const st = ensureState(s);
    return {
      approvalMode: st.approvalMode,
      linkageNotice: st.linkageNotice ? { ...st.linkageNotice } : null,
      lastTaskCommit: st.lastCommit ? { ...st.lastCommit, items: st.lastCommit.items.map(it => ({ ...it })) } : null,
      trackedTasks: [...st.watched.values()].sort((a, b) => b.addedAt - a.addedAt).slice(0, 12).map(watchedPublic),
    };
  }

  function syncTimer() {
    if (options.manualOnly) return;
    const needed = !disposed && [...active.values()].some(s => {
      const st = s.taskLink;
      if (!st) return false;
      const activeWatched = st.watched.size > 0 && [...st.watched.values()].some(w => ACTIVE_TASK_STATUS.has(w.status) || (st.approvalMode !== 'manual' && (w.pendingProposals ?? 0) > 0));
      const autoCardsPending = st.approvalMode !== 'manual' && s.cards && [...s.cards.values()].some(c => cardAutoEligible(st.approvalMode, c) && !st.autoCards.has(c.cardId));
      return activeWatched || Boolean(autoCardsPending);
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
    if (!APPROVAL_MODES.includes(mode)) fail('INVALID', '审批档位须为 manual、data 或 all。');
    const st = ensureState(s);
    st.approvalMode = mode;
    if (mode !== 'manual') st.linkageNotice = null;
    register(s);
    syncTimer();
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
      hint: st.approvalMode === 'manual'
        ? '提案产出后需用户在界面亲手批准（可在工作台待办区逐条或一键批准）。'
        : '受控任务 CRUD 提案产出后将按当前审批档由系统落表；若遇版本冲突或失败会自动切回手动档，绝不循环重试。',
    };
  }

  async function taskDetail(s, access, args = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const bid = typeof args.boardId === 'string' && args.boardId ? args.boardId : s.boardId;
    const taskId = typeof args.taskId === 'string' ? args.taskId : '';
    if (!bid || !taskId) fail('INVALID', 'taskDetail 需要 boardId（或已绑定工作台）与 taskId。');
    const res = await tasks.run({ action: 'taskGet', id: bid, taskId }, kAccess(s, access));
    const out = projectWatchedDetail(res.task, res.boardRevision);
    const st = ensureState(s);
    const w = st.watched.get(taskId);
    if (w) {
      w.status = out.status; w.title = out.title ?? w.title;
      w.pendingProposals = out.pendingProposals;
      w.lastRunStatus = out.currentRun?.status ?? w.lastRunStatus;
      w.pendingItems = out.proposals.filter(p => p.status === 'pending');
    }
    return out;
  }

  async function decideProposals(s, access, args = {}, { fromUser = false } = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const st = ensureState(s);
    if (!fromUser && st.approvalMode === 'manual') {
      fail('DENIED', '当前为手动审批档，助手不能直接批准或驳回落表提案，请用户在抽屉或工作台任务面板处理。');
    }
    const decision = args.decision === 'reject' ? 'reject' : 'approve';
    if (decision === 'reject' && args.feedback !== undefined && (typeof args.feedback !== 'string' || args.feedback.length > 2000)) {
      fail('INVALID', 'feedback 须为不超过 2000 字的字符串。');
    }
    const bid = typeof args.boardId === 'string' && args.boardId ? args.boardId : s.boardId;
    if (!bid) fail('INVALID', '未指定目标工作台 boardId。');

    const items = [];
    const seen = new Set();
    const addItem = (boardId, proposalId, baseRevision = null, summary = '') => {
      if (!proposalId || seen.has(proposalId) || items.length >= 50) return;
      seen.add(proposalId);
      items.push({ boardId, proposalId, baseRevision, summary });
    };

    if (args.allPending === true) {
      const list = await tasks.run({ action: 'taskList', id: bid }, kAccess(s, access));
      for (const summary of (list.tasks ?? []).slice(0, 50)) {
        if ((summary.pendingProposals ?? 0) <= 0) continue;
        const detail = await tasks.run({ action: 'taskGet', id: bid, taskId: summary.id }, kAccess(s, access));
        for (const p of detail.task?.proposals ?? []) if (p.status === 'pending') addItem(bid, p.id, p.baseRevision, p.summary);
      }
    } else {
      const ids = Array.isArray(args.proposalIds) ? args.proposalIds.slice(0, 50) : (args.proposalId ? [args.proposalId] : []);
      if (!ids.length) fail('INVALID', '请提供 proposalIds（或使用 allPending: true）。');
      const list = await tasks.run({ action: 'taskList', id: bid }, kAccess(s, access));
      const wanted = new Set(ids);
      const watchedIds = new Set([...st.watched.values()].filter(w => w.boardId === bid).map(w => w.taskId));
      const ordered = [...(list.tasks ?? [])].sort((a, b) => Number(watchedIds.has(b.id)) - Number(watchedIds.has(a.id)));
      for (const summary of ordered.slice(0, 50)) {
        if (!wanted.size) break;
        if ((summary.pendingProposals ?? 0) <= 0 && !watchedIds.has(summary.id)) continue;
        const detail = await tasks.run({ action: 'taskGet', id: bid, taskId: summary.id }, kAccess(s, access)).catch(() => null);
        for (const p of detail?.task?.proposals ?? []) {
          if (wanted.has(p.id)) { wanted.delete(p.id); addItem(bid, p.id, p.baseRevision, p.summary); }
        }
      }
    }
    if (!items.length) return { ok: true, decision, results: [], approvedCount: 0, message: '没有匹配的可处理提案。' };

    const results = [];
    const committedByBoard = new Map();
    let committedTotal = 0;
    for (const item of items) {
      try {
        const expected = item.baseRevision ?? (await store.run({ action: 'get', id: item.boardId }, () => isAlive(s))).revision;
        const out = await tasks.run({
          action: 'taskDecide', id: item.boardId, expectedRevision: expected,
          requestId: tokenId('wtd_', idFactory()), proposalId: item.proposalId,
          decision, ...(decision === 'reject' && typeof args.feedback === 'string' && args.feedback.trim() ? { feedback: args.feedback.trim() } : {}),
        }, kAccess(s, access));
        const outcome = out?.outcome ?? (out?.proposal?.status === 'committed' ? 'committed' : 'unknown');
        results.push({ proposalId: item.proposalId, ok: true, outcome, resultRevision: out?.resultRevision ?? null });
        if (outcome === 'committed') {
          committedTotal += 1;
          const prev = committedByBoard.get(item.boardId) ?? { boardId: item.boardId, revision: out?.resultRevision ?? null, count: 0, titles: [] };
          prev.count += 1;
          prev.revision = out?.resultRevision ?? prev.revision;
          if (item.summary && prev.titles.length < 3) prev.titles.push(String(item.summary).slice(0, 60));
          committedByBoard.set(item.boardId, prev);
        }
      } catch (err) {
        results.push({ proposalId: item.proposalId, ok: false, code: String(err?.code || 'FAILED'), error: String(err?.publicMessage || err?.message || '处理未完成').slice(0, 200) });
      }
    }

    if (committedByBoard.size) {
      st.commitSeq += 1;
      st.lastCommit = { seq: st.commitSeq, at: now(), items: [...committedByBoard.values()].map(({ titles, ...rest }) => rest) };
      try { await refreshBoard(s, kAccess(s, access)); } catch {}
      for (const cb of committedByBoard.values()) {
        const wBoard = cb.boardId;
        for (const w of st.watched.values()) {
          if (w.boardId === wBoard) w.pendingProposals = Math.max(0, (w.pendingProposals ?? 0) - cb.count);
        }
      }
      const desc = [...committedByBoard.values()].map(cb => `「${cb.boardId.slice(0, 8)}…」${cb.count} 项（${cb.titles.join('；')}）${cb.revision ? ' → v' + cb.revision : ''}`).join('；');
      const label = `${fromUser ? '你已在抽屉批准' : '已按档位批准'} ${committedTotal} 项任务提案落表（${desc}）。`;
      notify(s,
        `[系统事件] ${fromUser ? '用户在抽屉手动' : '系统自动'}批准了 ${committedTotal} 项受控任务提案并原子写入工作台（${desc}）。若这是你推进的环节，可基于新 revision 继续下一步（先查新数据再发起后续任务，避免基于旧版本操作）。`,
        label, false);
      st.linkageNotice = { text: label, isError: false, at: now() };
      deps.persist?.(s);
      if (fromUser && typeof deps.wake === 'function') {
        try { await deps.wake(s, `${label} 请先核对最新工作台版本与表数据（wb_overview / wb_query_rows），有明确下一步则继续推进；若目标已完成或无待办，简短汇报并停下等待用户指令。`, `task-user-decide:${st.commitSeq}`); } catch {}
      }
    }
    if (decision === 'approve' && !committedByBoard.size && results.length) {
      const bad = results.find(r => !r.ok || r.outcome !== 'committed');
      if (bad) st.linkageNotice = { text: `有提案批准未完成（${bad.outcome || bad.code || '未写入'}），未强行落表，请核对。`, isError: true, at: now() };
    }
    if (decision === 'reject' && results.some(r => r.ok && r.outcome === 'rejected')) {
      notify(s, `[系统事件] 用户/助手驳回了部分任务提案（原因：${String(args.feedback ?? '').slice(0, 200) || '未填写'}），被驳回提案未写入正式表。`,
        `已驳回 ${results.filter(r => r.ok).length} 条提案，未写入正式表。`, true);
    }
    syncTimer();
    return { ok: true, decision, results, approvedCount: committedTotal };
  }

  async function stopTasks(s) {
    const st = ensureState(s);
    const modeChanged = st.approvalMode !== 'manual';
    st.approvalMode = 'manual';
    const cancelled = [];
    const kAcc = kAccess(s);
    for (const w of st.watched.values()) {
      if (!ACTIVE_TASK_STATUS.has(w.status)) continue;
      try {
        await tasks.run({ action: 'taskCancel', id: w.boardId, taskId: w.taskId, requestId: tokenId('wtc_', idFactory()) }, kAcc);
        w.status = 'cancelled';
        cancelled.push(w.taskId);
      } catch { /* task may have finished between list and cancel */ }
    }
    syncTimer();
    if (cancelled.length || modeChanged) {
      notify(s, `[系统事件] 用户点击了停止任务：已取消本会话发起的 ${cancelled.length} 个活跃受控任务，并将审批档切回手动审批。`,
        `已停止 ${cancelled.length} 个助手发起的任务，审批已切回手动。`, false);
    }
    return cancelled;
  }

  async function pumpSession(s, { force = false } = {}) {
    if (disposed || !isAlive(s)) return;
    const st = ensureState(s);
    const dueAutoCards = st.approvalMode !== 'manual' && s.cards
      ? [...s.cards.values()].filter(c => cardAutoEligible(st.approvalMode, c) && !st.autoCards.has(c.cardId)) : [];
    if (st.watched.size === 0 && dueAutoCards.length === 0) return;
    if (!force && now() - st.lastPumpAt < pumpThrottleMs) return;
    if (st.pumping) return st.pumping;
    st.pumping = (async () => {
      st.lastPumpAt = now();
      const kAcc = kAccess(s);
      const byBoard = new Map();
      for (const w of (available() ? st.watched.values() : [])) {
        if (!byBoard.has(w.boardId)) byBoard.set(w.boardId, []);
        byBoard.get(w.boardId).push(w);
      }
      const committedBoards = new Map();
      const autoIssues = [];
      for (const [boardId, wList] of [...byBoard.entries()].slice(0, 4)) {
        let listRes;
        try { listRes = await tasks.run({ action: 'taskList', id: boardId }, kAcc); }
        catch { continue; }
        const sumMap = new Map((listRes.tasks ?? []).map(t => [t.id, t]));
        const needDetail = [];
        for (const w of wList) {
          const sum = sumMap.get(w.taskId);
          if (!sum) continue;
          w.status = sum.status; w.title = sum.title ?? w.title;
          w.pendingProposals = sum.pendingProposals ?? 0;
          w.lastRunStatus = sum.lastRun?.status ?? null;
          if (w.pendingProposals > 0 || (w.pendingItems && w.pendingItems.length)) needDetail.push(w);
        }
        for (const w of needDetail.slice(0, 12)) {
          try {
            const detail = await tasks.run({ action: 'taskGet', id: boardId, taskId: w.taskId }, kAcc);
            w.pendingItems = (detail.task?.proposals ?? []).filter(p => p.status === 'pending').map(projectTaskProposal);
            w.pendingProposals = countPending(detail.task);
            w.status = detail.task?.status ?? w.status;
            if (st.approvalMode !== 'manual') {
              const candidates = (detail.task?.proposals ?? [])
                .filter(p => p.status === 'pending' && !st.autoDecided.has(p.id))
                .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
              for (const p of candidates) {
                if (p.baseRevision !== (detail.boardRevision ?? p.baseRevision)) {
                  st.autoDecided.set(p.id, 'skipped_old_base');
                  autoIssues.push(`${String(w.title).slice(0, 40)}：提案基于旧版本 v${p.baseRevision}（当前 v${detail.boardRevision}），需重新生成`);
                  enterManualAfterAutoStop(st, `检测到基于旧版本的待审提案（v${p.baseRevision}），已切回手动审批，请重新生成后再处理。`, now());
                  break;
                }
                st.autoDecided.set(p.id, 'approving');
                if (!isCrudTaskProposal(p)) {
                  st.autoDecided.set(p.id, 'skipped_non_crud');
                  autoIssues.push('含非标准增改项的提案已跳过自动落表');
                  enterManualAfterAutoStop(st, '提案含非标准增改项，已跳过自动落表并切回手动审批，请人工核对处理。', now());
                  break;
                }
                try {
                  const out = await tasks.run({
                    action: 'taskDecide', id: boardId, expectedRevision: p.baseRevision,
                    requestId: tokenId('wta_', p.id), proposalId: p.id, decision: 'approve',
                  }, kAcc);
                  const outcome = out?.outcome ?? '';
                  st.autoDecided.set(p.id, outcome || 'unknown');
                  if (outcome === 'committed' || out?.proposal?.status === 'committed') {
                    const prev = committedBoards.get(boardId) ?? { boardId, revision: null, count: 0, titles: [] };
                    prev.count += 1;
                    prev.revision = out?.resultRevision ?? prev.revision;
                    if (w.title && prev.titles.length < 3) prev.titles.push(String(w.title).slice(0, 60));
                    committedBoards.set(boardId, prev);
                    if (out.task) {
                      w.status = out.task.status ?? w.status;
                      w.pendingProposals = countPending(out.task);
                      w.pendingItems = (out.task.proposals ?? []).filter(item => item.status === 'pending').map(projectTaskProposal);
                    }
                    detail.boardRevision = out?.resultRevision ?? (detail.boardRevision ?? 0) + 1;
                  } else {
                    autoIssues.push(`${String(w.title).slice(0, 40)}：${outcome || '未写入'}`);
                    enterManualAfterAutoStop(st, `提案自动落表返回「${outcome || '未写入'}」，已自动切回手动审批且不会重试，请人工处理。`, now());
                    break;
                  }
                } catch (err) {
                  st.autoDecided.set(p.id, 'err:' + String(err?.code || 'FAILED'));
                  autoIssues.push(`${String(w.title).slice(0, 40)}：${err?.code || '失败'}`);
                  enterManualAfterAutoStop(st, `提案自动批准失败（${err?.code || 'FAILED'}），已自动切回手动审批且不会重试，请核对后手动处理。`, now());
                  break;
                }
              }
            }
          } catch { /* keep last known pending items */ }
        }
      }

      const committedCards = [];
      const cardIssues = [];
      if ((st.approvalMode === 'data' || st.approvalMode === 'all') && s.cards && typeof deps.confirmCardById === 'function') {
        const cardCands = [...s.cards.values()]
          .filter(c => cardAutoEligible(st.approvalMode, c) && !st.autoCards.has(c.cardId))
          .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)).slice(0, 4);
        for (const card of cardCands) {
          st.autoCards.add(card.cardId);
          try { await deps.confirmCardById(s, card.cardId, kAccess(s)); }
          catch (err) { cardIssues.push(`${String(card.title).slice(0, 40)}（${err?.code || 'FAILED'}）`); }
          if (card.status === 'committed') {
            committedCards.push(card);
          } else {
            cardIssues.push(`${String(card.title).slice(0, 40)}（${card.status}）`);
            enterManualAfterAutoStop(st, `确认卡「${String(card.title).slice(0, 40)}」自动写入未成功（${card.status}），已自动切回手动审批，请查看后手动处理。`, now());
            break;
          }
        }
      }

      if (committedBoards.size) {
        st.commitSeq += 1;
        st.lastCommit = { seq: st.commitSeq, at: now(), items: [...committedBoards.values()].map(({ titles, ...rest }) => rest) };
        try { await refreshBoard(s, kAcc); } catch {}
        const total = [...committedBoards.values()].reduce((n, b) => n + b.count, 0);
        const brief = [...committedBoards.values()].map(b => `${b.titles.join('、') || b.boardId.slice(0, 8)}（${b.count} 项${b.revision ? '，v' + b.revision : ''}）`).join('；');
        st.linkageNotice = { text: `已按当前审批档自动落表 ${total} 项任务提案：${brief}`, isError: false, at: now() };
        notify(s,
          `[系统事件] 按当前审批档自动批准并落表了 ${total} 项受控任务提案（${brief}）。若随后收到 [工作台回执] 消息，以该回执中的最新 revision 与指引为准。`,
          `已自动落表 ${total} 项任务提案：${brief}`, false);
        if (typeof deps.wake === 'function') {
          try { await deps.wake(s, `系统已按你选择的「${st.approvalMode === 'data' ? '数据自动' : '全托管'}」审批档自动批准并落表 ${total} 项任务提案（${brief}）。请先查最新表数据与版本号，继续明确的下一步；若目标已完成或暂无待办，简短汇报并停下等待用户指令。`, `auto-task-commit:${st.commitSeq}`); } catch {}
        }
      }
      if (committedCards.length) {
        const revs = committedCards.map(c => 'v' + (c.resultRevision ?? '?')).join('、');
        st.linkageNotice = { text: `已自动写入 ${committedCards.length} 张确认卡（生成修订 ${revs}），回执已发送给助手。`, isError: false, at: now() };
        try { await refreshBoard(s, kAcc); } catch {}
      }
      if (autoIssues.length || cardIssues.length) {
        const allIssues = [...autoIssues, ...cardIssues];
        const brief = allIssues.slice(0, 4).join('；');
        if (!st.linkageNotice?.isError) st.linkageNotice = { text: `有 ${allIssues.length} 项提案/卡片需手动处理：${brief}`, isError: true, at: now() };
        notify(s,
          `[系统事件] 有 ${allIssues.length} 项提案或确认卡未自动写入（${brief}）。自动审批已按保护规则切回 manual 手动档，未写入项不会自动重试；请如实告知用户原因并请用户核对处理。`,
          `有 ${allIssues.length} 项内容需手动处理：${brief}`, true);
      }
      if (committedBoards.size || committedCards.length || autoIssues.length || cardIssues.length) {
        try { deps.persist?.(s); } catch {}
      }
    })().finally(() => { st.pumping = null; syncTimer(); });
    return st.pumping;
  }

  function pumpIfDue(s) {
    if (disposed || !s?.taskLink || s.taskLink.watched.size === 0) return Promise.resolve();
    register(s);
    return pumpSession(s).catch(() => {});
  }

  async function pumpAll() {
    for (const s of [...active.values()]) {
      if (!isAlive(s)) { onClose(s); continue; }
      try { await pumpSession(s); } catch {}
    }
    syncTimer();
  }

  return {
    ensureState, publicState, register, onClose, setMode, startTask, taskDetail, decideProposals, stopTasks, pumpSession, pumpIfDue,
    dispose() {
      disposed = true;
      if (timer) { clearInterval(timer); timer = null; }
      for (const s of active.values()) { try { s.taskLink?.abort.abort(); } catch {} }
      active.clear();
    },
  };
}
