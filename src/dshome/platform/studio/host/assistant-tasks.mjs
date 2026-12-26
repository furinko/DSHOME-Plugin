import { executeTaskBatch } from './task-batch.mjs';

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

const RUNNING_TASK_STATUS = new Set(['queued', 'running']);
const STOPPABLE_TASK_STATUS = new Set(['queued', 'running', 'awaiting_review']);
const MAX_WATCHED = 40;
const MAX_BATCH_TASKS = 50;

function fail(code, message) {
  throw Object.assign(new Error(String(message || '任务联动操作未完成。')), { code: code || 'FAILED', publicMessage: String(message || '任务联动操作未完成。').slice(0, 380) });
}

function tokenId(prefix, raw) {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '');
  const body = clean.replace(/^[^A-Za-z0-9_-]+/, '');
  return `${prefix}${(body || 'x').slice(0, 120)}`;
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
        watched: new Map(), approvalMode: 'manual', autoCards: new Set(),
        linkageNotice: null, commitSeq: 0, lastCommit: null, lastPumpAt: 0, pumping: null,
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
      const activeRunning = [...st.watched.values()].some(w => RUNNING_TASK_STATUS.has(w.status));
      const autoCardsPending = st.approvalMode !== 'manual' && s.cards && [...s.cards.values()].some(c => cardAutoEligible(st.approvalMode, c) && !st.autoCards.has(c.cardId));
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
      hint: '受控任务已发起（返回的 approvalMode 是确认卡档位）。任务提案在本台「自动批准提案」开启或托管推进时自动落表，否则由用户在工作台或待办区亲手批准；落表后系统会统一投递 [工作台回执] 唤醒你，不要反复轮询。',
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

  async function decideProposals(s, access, args = {}) {
    if (!available()) fail('UNSUPPORTED', '当前工作台未启用受控任务内核。');
    const st = ensureState(s);
    const decision = args.decision === 'reject' ? 'reject' : 'approve';
    if (decision === 'reject' && args.feedback !== undefined && (typeof args.feedback !== 'string' || args.feedback.length > 2000)) {
      fail('INVALID', 'feedback 须为不超过 2000 字的字符串。');
    }
    const bid = typeof args.boardId === 'string' && args.boardId ? args.boardId : s.boardId;
    if (!bid) fail('INVALID', '未指定目标工作台 boardId。');

    const kAcc = kAccess(s, access);
    const batches = [];
    if (args.allPending === true) {
      const list = await tasks.run({ action: 'taskList', id: bid }, kAcc);
      for (const sum of (list.tasks ?? []).slice(0, MAX_BATCH_TASKS)) {
        if ((sum.pendingProposals ?? 0) > 0) batches.push({ taskId: sum.id, proposalId: null });
      }
    } else {
      const ids = Array.isArray(args.proposalIds) ? args.proposalIds.slice(0, 50) : (args.proposalId ? [args.proposalId] : []);
      if (!ids.length) fail('INVALID', '请提供 proposalId 或开启 allPending。');
      const wanted = new Set(ids);
      const list = await tasks.run({ action: 'taskList', id: bid }, kAcc);
      for (const sum of (list.tasks ?? []).slice(0, MAX_BATCH_TASKS)) {
        if (!wanted.size) break;
        if ((sum.pendingProposals ?? 0) <= 0) continue;
        const detail = await tasks.run({ action: 'taskGet', id: bid, taskId: sum.id }, kAcc).catch(() => null);
        for (const p of detail?.task?.proposals ?? []) {
          if (p.status === 'pending' && wanted.has(p.id)) {
            wanted.delete(p.id);
            batches.push({ taskId: sum.id, proposalId: p.id });
          }
        }
      }
    }

    const results = [];
    let approvedCount = 0, rejectedCount = 0;
    let failure = null;
    for (const item of batches) {
      const out = await executeTaskBatch({
        tasks, boardId: bid, taskId: item.taskId, access: kAcc,
        requestIdFor: (kind, pid) => tokenId('wtd_', `${pid}_${kind}_${idFactory()}`),
        decision, proposalId: item.proposalId, feedback: typeof args.feedback === 'string' ? args.feedback : '', requireCrud: false,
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
      if (out.failedCount) {
        failure = out.stoppedReason;
        break;
      }
    }

    const label = decision === 'approve'
      ? `已在抽屉批准落表 ${approvedCount} 项任务提案${rejectedCount ? `，另关闭 ${rejectedCount} 项` : ''}`
      : `已在抽屉驳回 ${rejectedCount} 项任务提案（未写入正式表）`;
    st.linkageNotice = {
      text: failure ? `${label}，操作已停止（${failure}）。请核对提案状态。` : label + '。',
      isError: Boolean(failure) || (decision === 'approve' && approvedCount === 0 && !results.some(r => r.outcome === 'stale')),
    };
    try { await refreshBoard(s, kAcc); } catch {}
    try { deps.persist?.(s); } catch {}
    syncTimer();
    return { ok: true, decision, results, approvedCount, rejectedCount };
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
      try { deps.persist?.(s); } catch {}
    }
    return cancelled;
  }

  async function pumpSession(s, { force = false } = {}) {
    if (disposed || !isAlive(s)) return;
    const st = ensureState(s);
    const dueAutoCards = st.approvalMode !== 'manual' && s.cards
      ? [...s.cards.values()].filter(c => cardAutoEligible(st.approvalMode, c) && !st.autoCards.has(c.cardId)) : [];
    const watchedToSync = st.watched.size
      ? [...st.watched.values()].filter(w => RUNNING_TASK_STATUS.has(w.status) || (w.pendingProposals ?? 0) > 0) : [];
    if (!dueAutoCards.length && !watchedToSync.length) return;
    if (!force && now() - st.lastPumpAt < pumpThrottleMs) return;
    if (st.pumping) return st.pumping;
    st.pumping = (async () => {
      st.lastPumpAt = now();
      const kAcc = kAccess(s);

      if (watchedToSync.length && available()) {
        const byBoard = new Map();
        for (const w of watchedToSync) {
          if (!byBoard.has(w.boardId)) byBoard.set(w.boardId, []);
          byBoard.get(w.boardId).push(w);
        }
        for (const [boardId, wList] of [...byBoard.entries()].slice(0, 4)) {
          let listRes;
          try { listRes = await tasks.run({ action: 'taskList', id: boardId }, kAcc); } catch { continue; }
          const sumMap = new Map((listRes.tasks ?? []).map(t => [t.id, t]));
          for (const w of wList) {
            const sum = sumMap.get(w.taskId);
            if (!sum) continue;
            w.status = sum.status; w.title = sum.title ?? w.title;
            w.pendingProposals = sum.pendingProposals ?? 0;
            w.lastRunStatus = sum.lastRun?.status ?? w.lastRunStatus;
            if ((sum.pendingProposals ?? 0) > 0 || (w.pendingItems && w.pendingItems.length)) {
              try {
                const detail = await tasks.run({ action: 'taskGet', id: boardId, taskId: w.taskId }, kAcc);
                w.pendingItems = (detail.task?.proposals ?? []).filter(p => p.status === 'pending').map(projectTaskProposal);
              } catch { /* keep last known pending items */ }
            }
          }
        }
      }

      const committedCards = [], cardIssues = [];
      if (dueAutoCards.length && typeof confirmCardById === 'function') {
        const cardCands = [...dueAutoCards].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)).slice(0, 4);
        for (const card of cardCands) {
          if (st.approvalMode !== 'data' && st.approvalMode !== 'all') break;
          st.autoCards.add(card.cardId);
          try { await confirmCardById(s, card.cardId, kAcc); }
          catch (err) { cardIssues.push(`${String(card.title).slice(0, 40)}（${err?.code || 'FAILED'}）`); }
          if (card.status === 'committed') {
            committedCards.push(card);
          } else {
            cardIssues.push(`${String(card.title).slice(0, 40)}（${card.status}）`);
            st.approvalMode = 'manual';
            st.linkageNotice = { text: `确认卡「${String(card.title).slice(0, 40)}」自动写入未成功（${card.status}），已切回手动审批，请查看后手动处理。`, isError: true, at: now() };
            break;
          }
        }
      }

      if (committedCards.length && !st.linkageNotice?.isError) {
        const revs = committedCards.map(c => 'v' + (c.resultRevision ?? '?')).join('、');
        st.linkageNotice = { text: `已自动写入 ${committedCards.length} 张确认卡（生成修订 ${revs}），回执已发送给助手。`, isError: false, at: now() };
        try { await refreshBoard(s, kAcc); } catch {}
      }
      if (cardIssues.length && !st.linkageNotice?.isError) {
        st.linkageNotice = { text: `有 ${cardIssues.length} 张确认卡需手动处理：${cardIssues.slice(0, 3).join('；')}`, isError: true, at: now() };
      }
      try { deps.persist?.(s); } catch {}
    })().finally(() => { st.pumping = null; syncTimer(); });
    return st.pumping;
  }

  function pumpIfDue(s) {
    if (disposed || !s?.taskLink) return Promise.resolve();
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
