import { studioZh, studioEn } from './locale.mjs';
import { renderExecutionSummaryNode } from './preview.mjs';
import { assistantText } from './assistant-locale.mjs';
import { WHALE_SESSION_SLOT } from './assistant-host.mjs';
import { normalizeSelected } from './selection.mjs';

export { normalizeSelected };

const format = (template, values) => String(template).replace(/%([a-z]+)%/g, (m, k) => (k in values ? String(values[k]) : m));
const uid = () => `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export const SESSION_MAP_KEY = 'whale.assistant.hostSessionByBoard.v1';
export const SESSION_HISTORY_KEY = 'whale.assistant.hostSessionHistory.v1';
const validSessionId = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id);

export function readSessionHistory(storage) {
  try {
    const raw = storage?.getItem?.(SESSION_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, arr] of Object.entries(parsed)) {
      if (Array.isArray(arr)) out[k] = arr.filter(x => typeof x === 'string' && x.length > 0 && x.length <= 160).slice(0, 30);
    }
    return out;
  } catch { return {}; }
}

export function withSessionInHistory(map, ctxKey, sessionId, max = 30) {
  const base = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  const prev = Array.isArray(base[ctxKey]) ? base[ctxKey].filter(x => typeof x === 'string' && x !== sessionId) : [];
  return { ...base, [ctxKey]: [sessionId, ...prev].slice(0, max) };
}

function writeSessionHistory(storage, map) {
  try { storage?.setItem?.(SESSION_HISTORY_KEY, JSON.stringify(map)); } catch {}
}

export function buildSwitchableSessions({ historyIds = [], sessionsSnapshot = null, archivedIds = [], currentSessionId = null, limit = 30 } = {}) {
  const byId = sessionsSnapshot?.byId ?? {};
  const archived = new Set(archivedIds ?? []);
  const seen = new Set();
  const out = [];
  const push = (id, isHistory) => {
    if (!id || seen.has(id) || archived.has(id)) return;
    const row = byId[id] ?? null;
    if (row && (row.origin === 'subagent' || row.parentId)) return;
    if (row && row.blank === true && id !== currentSessionId && !isHistory) return;
    if (sessionsSnapshot && !row && id !== currentSessionId) return;
    seen.add(id);
    const title = String(row?.displayTitle || row?.title || '').trim() || ('会话 ' + String(id).slice(0, 8));
    out.push({ sessionId: id, title, updatedAt: Number.isFinite(row?.updatedAt) ? row.updatedAt : 0, running: Boolean(row?.running), active: id === currentSessionId });
  };
  for (const id of historyIds) push(id, true);
  const extra = [];
  for (const id of sessionsSnapshot?.ids ?? Object.keys(byId)) {
    const row = byId[id];
    if (!row) continue;
    const title = String(row.title ?? row.displayTitle ?? '');
    if (title.startsWith('鲸鱼助手')) extra.push(row);
  }
  extra.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const r of extra) push(r.id, false);
  return out.slice(0, Math.max(1, limit));
}

export function readSavedHostSessions(storage) {
  try {
    const raw = storage?.getItem?.(SESSION_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k.length <= 256 && validSessionId(v)) out[k] = v;
    }
    return out;
  } catch { return {}; }
}

export function writeSavedHostSessions(storage, map) {
  try { storage?.setItem?.(SESSION_MAP_KEY, JSON.stringify(map)); } catch {}
}

const OPEN_CARD_RANK = { uncertain: 0, pending: 1, committing: 2 };

export function sortDrawerCards(cards) {
  const rank = card => OPEN_CARD_RANK[card.status] ?? 3;
  return [...(cards ?? [])].sort((a, b) => (rank(a) - rank(b)) || ((b.createdAt ?? 0) - (a.createdAt ?? 0)));
}

const style = `
.wsc-asst{position:relative;width:min(460px,44cqw);min-width:300px;flex:none;align-self:stretch;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,var(--ws-paper));border-left:1px solid var(--ws-line);overflow:hidden}
.wsc-asst[hidden]{display:none!important}
.wsc-asst-head{display:flex;align-items:center;gap:4px;padding:5px 8px;border-bottom:1px solid var(--ws-line);flex:none;flex-wrap:nowrap}
.wsc-asst-ctx{position:absolute;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none}
.wsc-asst-cardsbox{flex:none;border-bottom:1px solid var(--ws-line);background:var(--ws-paper);display:flex;flex-direction:column}
.wsc-asst-todobox{flex:none;max-height:28%;display:flex;flex-direction:column;overflow:hidden;border-bottom:1px solid var(--ws-line);background:var(--ws-paper)}
.wsc-asst-todobody{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px;padding-top:4px}
.wsc-asst-cardsbar{display:flex;align-items:center;gap:6px;padding:4px 8px;font-size:12px;font-weight:650;flex:none;flex-wrap:wrap;white-space:nowrap}
.wsc-asst-apprbar{flex:none;display:flex;align-items:center;gap:4px;padding:4px 8px;border-bottom:1px solid var(--ws-line);font-size:11px;flex-wrap:nowrap;background:var(--ws-paper);white-space:nowrap}
.wsc-asst-tasksbox{padding:0 8px;display:flex;flex-direction:column;gap:6px}.wsc-asst-taskitem{border:1px solid var(--ws-line);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:5px;background:var(--dsw-alias-bg-base,var(--ws-paper))}
.wsc-asst-cardslist{padding:0 10px 10px;display:flex;flex-direction:column;gap:8px}
.wsc-asst-conv{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base,var(--ws-paper))}
.wsc-asst-conv [data-conversation-content]{flex:1;min-height:0}
.wsc-asst-fallback{padding:12px;display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--ws-muted)}
.wsc-asst-notice{font-size:12px;color:var(--ws-muted);padding:2px 10px;white-space:pre-wrap;overflow-wrap:anywhere}
.wsc-asst-error{font-size:12px;color:var(--ws-danger)}
.wsc-asst-sessbar{flex:none;display:flex;align-items:center;gap:6px;padding:4px 10px;border-bottom:1px solid var(--ws-line);background:var(--ws-paper);font-size:12px}
.wsc-asst-sesslist{position:absolute;top:38px;left:8px;right:8px;z-index:30;max-height:38%;overflow:auto;box-shadow:0 10px 28px rgba(0,0,0,.16);border:1px solid var(--ws-line);border-radius:10px;border-bottom:1px solid var(--ws-line);background:var(--ws-paper);padding:6px;display:flex;flex-direction:column;gap:4px}
.wsc-asst-sessitem{display:flex;align-items:center;gap:6px;width:100%;text-align:left;font-size:12px;padding:5px 8px;border-radius:8px;border:1px solid transparent;background:none;cursor:pointer;color:inherit}
.wsc-asst-sessitem[aria-pressed=true]{background:var(--ws-tint);border-color:color-mix(in srgb,var(--ws-accent) 25%,var(--ws-line))}
.wsc-asst-warn{font-size:12px;color:var(--ws-warning,#b45309);background:rgba(245,158,11,0.09);padding:6px 10px;border-bottom:1px solid var(--ws-line);flex:none;white-space:pre-wrap}
.wsc-asst-card{border:1px solid var(--ws-line);border-radius:12px;padding:10px;background:var(--ws-paper);display:flex;flex-direction:column;gap:6px;font-size:13px}
.wsc-asst-card .wsc-card{padding:10px}
.wsc-asst-execbox{border:1px solid var(--ws-line);border-radius:10px;background:var(--dsw-alias-bg-base,var(--ws-paper));overflow:hidden}
.wsc-asst-execbar{display:flex;align-items:center;gap:6px;padding:5px 8px;flex-wrap:nowrap}
.wsc-asst-exectitle{font-size:12px;font-weight:650;flex:1;min-width:0;overflow-wrap:anywhere}
.wsc-asst-exectag{font-size:11px;padding:1px 6px;border-radius:6px;background:var(--ws-tint);color:var(--ws-accent);flex:none;white-space:nowrap}
.wsc-asst-execbar .wsc-btn.plain{padding:2px 6px;min-height:26px;font-size:12px}
.wsc-asst-execdetail{border-top:1px solid var(--ws-line);padding:8px}
.wsc-asst-foot{flex:none;border-top:1px solid var(--ws-line);padding:5px 10px;background:var(--ws-paper)}
.wsc-asst-fulltext{max-height:240px;overflow:auto;white-space:pre-wrap;background:var(--dsw-alias-bg-base);padding:6px;border-radius:6px;font-size:12px;overflow-wrap:anywhere}
.wsc-asst-op{font-size:12px;padding:5px 6px;border-radius:6px;background:var(--dsw-alias-bg-base)}
@container studio (max-width:980px){.wsc-mainrow{flex-direction:column;overflow:auto}.wsc-asst{width:100%;min-width:0;max-height:52%;border-left:none;border-top:1px solid var(--ws-line)}}
`;

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function createAssistantDrawer(React, ui, options = {}) {
  const { h, note, btn } = ui;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 50 ? options.pollMs : 1200;

  function OpSummary({ op, t }) {
    if (op.op === 'add') {
      return h('div', { className: 'wsc-asst-op' },
        h('strong', null, `${t('AddRow')} · ${op.tableLabel} · ${op.rowLabel}`),
        (op.fields ?? []).slice(0, 8).map(f => note(`${f.label}: ${f.afterPreview || '—'}${f.afterChars > 40 ? `（${format(t('LongTextChars'), { n: f.afterChars })}）` : ''}`)));
    }
    if (op.op === 'remove') {
      return h('div', { className: 'wsc-asst-op' },
        h('strong', { className: 'wsc-flag' }, `${t('RemoveRow')} · ${op.tableLabel} · ${op.rowLabel}`));
    }
    return h('div', { className: 'wsc-asst-op' },
      h('strong', null, `${t('EditRow')} · ${op.tableLabel} · ${op.rowLabel}`),
      (op.changes ?? []).map(c => note(`${c.fieldLabel}: ${c.beforePreview || '—'} → ${c.afterPreview || '—'}${c.afterChars > 40 ? `（${format(t('LongTextChars'), { n: c.afterChars })}）` : ''}`)));
  }

  function DetailBlock({ detail, locale }) {
    if (!detail) return null;
    if (detail.kind === 'design') {
      return h('pre', { className: 'wsc-code' }, JSON.stringify(detail.definition ?? {}, null, 2));
    }
    return h('div', { className: 'wsc-asst-card', 'data-detail-ops': 'true' },
      (detail.detailOps ?? []).map((op, idx) => h('div', { key: idx, className: 'wsc-asst-op' },
        h('strong', null, `${op.tableLabel} · ${op.rowLabel}`),
        ...(op.fields ?? []).map(f => h('div', { key: f.key }, note(f.label), h('div', { className: 'wsc-asst-fulltext' }, String(f.value ?? '')))),
        ...(op.changes ?? []).map(c => h('div', { key: c.key },
          note(c.fieldLabel),
          h('div', { className: 'wsc-asst-fulltext' }, `${c.before == null ? '—' : String(c.before)}  →  ${c.after == null ? '—' : String(c.after)}`))),
        ...(op.snapshot ?? []).slice(0, 12).map(s => note(`${s.label}: ${s.value == null ? '—' : String(s.value).slice(0, 200)}`)))));
  }

  function CardView({ card, t, confirming, onConfirm, onDismiss, detailState, onToggleDetail, tStudio }) {
    const [openDetail, setOpenDetail] = React.useState(false);
    const [execOpen, setExecOpen] = React.useState(false);
    const isDesign = card.kind === 'design';
    const statusLabel = t(`CardStatus_${card.status}`);
    const toggleDetail = () => {
      const next = !openDetail;
      setOpenDetail(next);
      if (next) onToggleDetail(card.cardId);
    };
    return h('div', { className: 'wsc-asst-card', 'data-assistant-card': card.cardId, 'data-card-kind': card.kind, 'data-card-status': card.status },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'nowrap' } },
        h('strong', { style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere' } }, card.title),
        h('span', { className: 'wsc-flag', style: { flex: 'none', whiteSpace: 'nowrap' } }, statusLabel)),
      card.summary ? note(card.summary) : null,
      isDesign && card.diff?.length
        ? h('div', { className: 'wsc-stack', style: { gap: '2px' } }, ...card.diff.slice(0, 12).map((line, i) => note(`• ${line}`)))
        : null,
      !isDesign && card.hasRemove && card.status === 'pending' ? h('div', { className: 'wsc-flag', role: 'note' }, t('HasRemoveWarn')) : null,
      !isDesign && Array.isArray(card.ops)
        ? h('div', { className: 'wsc-stack', style: { gap: '4px' } }, ...card.ops.slice(0, 12).map((op, i) => h(OpSummary, { key: `${card.cardId}-${i}`, op, t })))
        : null,
      isDesign && card.executionSummary
        ? h('div', { className: 'wsc-asst-execbox' },
            h('div', { className: 'wsc-asst-execbar' },
              h('span', { className: 'wsc-asst-exectitle' }, tStudio('ExecSummaryTitle')),
              h('span', { className: 'wsc-asst-exectag' }, t('ProposeOnlyTag')),
              btn(execOpen ? t('ExecSummaryToggleHide') : t('ExecSummaryToggleShow'), () => setExecOpen(v => !v), false, 'plain', {
                'aria-expanded': execOpen, 'data-assistant-exec-toggle': card.cardId,
              })),
            execOpen ? h('div', { className: 'wsc-asst-execdetail' }, renderExecutionSummaryNode(card.executionSummary, ui, tStudio)) : null)
        : null,
      card.message && card.status !== 'committed' ? note(card.message) : null,
      card.status === 'committed' ? h('div', { className: 'wsc-status' }, format(t('AppliedRevision'), { v: card.resultRevision })) : null,
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } },
        card.status === 'pending' ? btn(isDesign ? t('ConfirmDesign') : t('ConfirmData'), () => onConfirm(card), !!confirming, 'primary', { 'data-confirm-card-btn': card.cardId, style: { whiteSpace: 'nowrap', flex: 'none' } }) : null,
        card.status === 'pending' ? btn(t('Dismiss'), () => onDismiss(card), !!confirming, '', { style: { whiteSpace: 'nowrap', flex: 'none' } }) : null,
        card.status === 'uncertain' ? btn(t('CheckReceipt'), () => onConfirm(card), !!confirming, 'primary', { 'data-check-card-receipt': card.cardId }) : null,
        btn(openDetail ? t('HideDetails') : t('Details'), toggleDetail, false, 'plain', { 'aria-expanded': openDetail, style: { whiteSpace: 'nowrap' } })),
      openDetail ? (detailState === 'loading' ? note(t('LoadingDetail')) : detailState ? h(DetailBlock, { detail: detailState, locale: t('Title') }) : null) : null);
  }

  return function AssistantDrawer({ api, board, selected, locale, open, onOpenChange, onBoardCommitted, hostBridge,
    project, projectHint, projectSessions = [], switchLabel, onSwitch }) {
    const t = key => assistantText(api, locale, key);
    const tStudio = key => (locale === 'en' ? studioEn : studioZh)['studio' + key] ?? key;
    const ctxKey = board?.id ?? '__unbound__';
    const boardIdArg = board?.id ?? '';
    const projectId = project?.id;
    const waiting = Boolean(projectHint);
    const storage = options.storage !== undefined ? options.storage : defaultStorage();
    const canRetain = Boolean(hostBridge?.sessions?.retain);
    const canEmbed = Boolean(canRetain && hostBridge?.renderSlot && hostBridge?.SessionProvider);

    const [view, setView] = React.useState(null);
    const [uiBusy, setUiBusy] = React.useState('');
    const [confirmingMap, setConfirmingMap] = React.useState({});
    const [issue, setIssue] = React.useState('');
    const [details, setDetails] = React.useState({});
    const [todoOpen, setTodoOpen] = React.useState(true);
    const [switcherOpen, setSwitcherOpen] = React.useState(false);
    const [, setSessListTick] = React.useState(0);
    const [taskBusy, setTaskBusy] = React.useState('');
    const boundRef = React.useRef(null);
    const openingRef = React.useRef(null);
    const recoveryRef = React.useRef(null);
    const confirmingRef = React.useRef(new Set());
    const committedSeenRef = React.useRef(new Set());
    const seenTaskCommitSeqRef = React.useRef(new Map());
    React.useEffect(() => {
      const cleanups = [];
      try {
        if (typeof hostBridge?.sessions?.list?.subscribe === 'function') cleanups.push(hostBridge.sessions.list.subscribe(() => setSessListTick(v => v + 1)));
        if (typeof hostBridge?.workspaces?.list?.subscribe === 'function') cleanups.push(hostBridge.workspaces.list.subscribe(() => setSessListTick(v => v + 1)));
      } catch {}
      return () => { for (const fn of cleanups) { if (typeof fn === 'function') { try { fn(); } catch {} } } };
    }, [hostBridge]);
    const latestSelectedRef = React.useRef(selected);
    latestSelectedRef.current = selected;

    const activeRef = open && !waiting && view?.binding.ctxKey === ctxKey && view.binding.api === api
      && view.binding.projectId === projectId ? view.binding : null;
    const sessionId = activeRef?.sessionId ?? null;
    const snap = activeRef ? view.snap : null;

    function storeSnap(binding, next, order) {
      const sid = binding.sessionId;
      if (boundRef.current !== binding || next?.sessionId !== sid || (next.boardId != null && next.boardId !== boardIdArg)) return;
      // seq counts transcript items. Approval and task updates can share a seq.
      const seq = next.seq ?? binding.seq;
      if (seq < binding.seq || (seq === binding.seq && order < binding.applied)) return;
      binding.seq = seq;
      binding.applied = order;
      setView({ binding, snap: next });
      const changed = new Set();
      for (const card of next.cards ?? []) {
        if (card.status !== 'committed') continue;
        const key = `${card.cardId}:${card.resultRevision ?? ''}`;
        if (committedSeenRef.current.has(key)) continue;
        committedSeenRef.current.add(key);
        if (order && card.boardId) changed.add(card.boardId);
      }
      if (next.lastTaskCommit && Number.isSafeInteger(next.lastTaskCommit.seq)) {
        const prevSeq = seenTaskCommitSeqRef.current.get(sid) ?? 0;
        if (next.lastTaskCommit.seq > prevSeq) {
          seenTaskCommitSeqRef.current.set(sid, next.lastTaskCommit.seq);
          for (const item of next.lastTaskCommit.items ?? []) if (item.boardId) changed.add(item.boardId);
        }
      }
      for (const id of changed) onBoardCommitted?.(id);
      return next;
    }

    function releaseBinding() {
      const previous = boundRef.current;
      boundRef.current = null;
      try { previous?.ref?.release(); } catch {}
    }

    async function openForBoard(mode = 'resume', target) {
      if (!open || waiting || openingRef.current) return;
      clearTimeout(recoveryRef.current);
      const token = openingRef.current = {};
      setIssue(''); setUiBusy(mode); setSwitcherOpen(false);
      const saved = projectId ? null : readSavedHostSessions(storage)[ctxKey];
      const current = () => openingRef.current === token && api.available?.() !== false
        && (projectId || readSavedHostSessions(storage)[ctxKey] === saved);
      const context = { selected: normalizeSelected(latestSelectedRef.current) };
      const request = sid => api.studio({
        action: 'assistantOpen', boardId: boardIdArg, ...(projectId ? { projectId } : sid ? { sessionId: sid } : {}),
        context,
      });
      try {
        if (!current()) throw Error(t('OpenSessionFailed'));
        let requested = projectId ? project.sessionId : mode === 'resume' ? saved : target;
        let res;
        try { res = await request(requested); }
        catch (err) {
          if (mode !== 'resume' || !saved || err?.code !== 'NOT_FOUND' || !current()) throw err;
          requested = null;
          res = await request();
        }
        const sid = res?.sessionId;
        if (!current() || !validSessionId(sid) || (requested && sid !== requested) || (!projectId && projectSessions.includes(sid))
          || (res.boardId != null && res.boardId !== boardIdArg)) {
          throw Error(t('OpenSessionFailed'));
        }
        const ref = canRetain ? hostBridge.sessions.retain(sid, { source: 'gateway', facets: { conversation: true } }) : null;
        ref?.ready?.catch?.(() => {});
        releaseBinding();
        const binding = boundRef.current = {
          api, ctxKey, projectId, sessionId: sid, ref, selectedKey: JSON.stringify(context.selected),
          issued: 0, applied: 0, writes: 0, canRecover: !!requested,
        };
        storeSnap(binding, res, 0);
        if (!projectId) {
          if (sid !== saved) writeSavedHostSessions(storage, { ...readSavedHostSessions(storage), [ctxKey]: sid });
          writeSessionHistory(storage, withSessionInHistory(readSessionHistory(storage), ctxKey, sid));
        }
        setTodoOpen(true);
      } catch (err) {
        if (openingRef.current === token) setIssue(err?.message || t('OpenSessionFailed'));
      } finally {
        if (openingRef.current === token) { openingRef.current = null; setUiBusy(''); }
      }
    }

    React.useEffect(() => {
      setView(null);
      setUiBusy(''); setIssue(''); setSwitcherOpen(false);
      if (open && !waiting) void openForBoard();
      return () => {
        openingRef.current = null;
        clearTimeout(recoveryRef.current);
        releaseBinding();
      };
    }, [open, ctxKey, api, projectId, project?.sessionId, waiting]);

    async function requestSnap(request) {
      if (!activeRef || boundRef.current !== activeRef) return;
      const poll = request.action === 'assistantGet';
      if (poll && activeRef.writes) return;
      if (!poll) activeRef.writes++;
      const order = ++activeRef.issued;
      try {
        const res = await api.studio({ ...request, sessionId });
        if (poll && order !== activeRef.issued) return;
        return storeSnap(activeRef, res, order);
      } catch (err) {
        if (boundRef.current === activeRef && (!poll || order === activeRef.issued)) throw err;
      } finally {
        if (!poll) activeRef.writes--;
      }
    }

    // Keep selected-row context fresh on the bound host session without resending messages.
    const selectedKey = JSON.stringify(normalizeSelected(selected));
    React.useEffect(() => {
      if (!activeRef || activeRef.selectedKey === selectedKey) return undefined;
      const timer = setTimeout(() => {
        if (boundRef.current !== activeRef) return;
        activeRef.selectedKey = selectedKey;
        api.studio({ action: 'assistantOpen', boardId: boardIdArg, ...(projectId ? { projectId } : { sessionId }),
          context: { selected: normalizeSelected(latestSelectedRef.current) } })
          .catch(() => {});
      }, 450);
      return () => clearTimeout(timer);
    }, [activeRef, selectedKey]);

    async function fetchLatest() {
      if (!activeRef || activeRef.polling || boundRef.current !== activeRef) return;
      activeRef.polling = true;
      try {
        if (await requestSnap({ action: 'assistantGet' })) activeRef.canRecover = true;
      } catch (err) {
        if (err?.code !== 'NOT_FOUND' || boundRef.current !== activeRef || openingRef.current || api.available?.() === false) return;
        releaseBinding();
        setView(null);
        if (projectId) { setIssue(err.message || t('OpenSessionFailed')); return; }
        const map = readSavedHostSessions(storage);
        if (map[ctxKey] && map[ctxKey] !== sessionId) return;
        delete map[ctxKey];
        writeSavedHostSessions(storage, map);
        // Never loop creating replacements if a brand-new session is missing too.
        if (activeRef.canRecover) recoveryRef.current = setTimeout(() => { void openForBoard(); }, 200);
      } finally { activeRef.polling = false; }
    }

    React.useEffect(() => {
      if (!activeRef) return undefined;
      void fetchLatest();
      const timer = setInterval(fetchLatest, pollMs);
      return () => clearInterval(timer);
    }, [activeRef, pollMs]);

    async function confirmCard(card) {
      if (!sessionId || confirmingRef.current.has(card.cardId)) return;
      confirmingRef.current.add(card.cardId);
      setConfirmingMap(prev => ({ ...prev, [card.cardId]: true }));
      setIssue('');
      try {
        await requestSnap({ action: 'assistantConfirmCard', cardId: card.cardId, requestId: uid() });
        await fetchLatest();
      } catch (err) { setIssue(card.status === 'uncertain' ? t('ReceiptUnknown') : err?.message || t('OpenSessionFailed')); }
      finally {
        confirmingRef.current.delete(card.cardId);
        setConfirmingMap(prev => ({ ...prev, [card.cardId]: false }));
      }
    }

    async function dismissCard(card) {
      if (!sessionId || confirmingRef.current.has(card.cardId)) return;
      confirmingRef.current.add(card.cardId);
      setConfirmingMap(prev => ({ ...prev, [card.cardId]: true }));
      setIssue('');
      try {
        await requestSnap({ action: 'assistantDismissCard', cardId: card.cardId });
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally {
        confirmingRef.current.delete(card.cardId);
        setConfirmingMap(prev => ({ ...prev, [card.cardId]: false }));
      }
    }

    async function loadDetail(cardId) {
      if (!sessionId || details[cardId]) return;
      setDetails(prev => ({ ...prev, [cardId]: 'loading' }));
      try {
        const res = await api.studio({ action: 'assistantCardDetail', sessionId, cardId });
        setDetails(prev => ({ ...prev, [cardId]: res.card ?? null }));
      } catch {
        setDetails(prev => { const next = { ...prev }; delete next[cardId]; return next; });
      }
    }

    async function setApprovalMode(mode) {
      if (!sessionId || taskBusy) return;
      setTaskBusy('approval'); setIssue('');
      try {
        await requestSnap({ action: 'assistantSetApproval', mode });
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally { setTaskBusy(''); }
    }

    async function decideTaskProposal(decision, selection) {
      if (!sessionId || !boardIdArg || taskBusy) return;
      setTaskBusy(selection.proposalId ?? 'all'); setIssue('');
      try {
        await requestSnap({
          action: 'assistantTaskDecide', boardId: boardIdArg, decision, requestId: uid(), ...selection,
        });
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally { setTaskBusy(''); }
    }

    async function stopMyTasks() {
      if (!sessionId || taskBusy) return;
      setTaskBusy('stop'); setIssue('');
      try {
        await requestSnap({ action: 'assistantStopTasks' });
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally { setTaskBusy(''); }
    }

    const trackedTasks = boardIdArg && snap?.boardId === boardIdArg
      ? (snap.trackedTasks ?? []).filter(w => w.boardId === boardIdArg) : [];
    const pendingTasks = trackedTasks.filter(w => w.pendingProposals > 0);
    const pendingItems = pendingTasks.flatMap(w => w.pendingItems ?? []);
    const expectedRevision = board?.revision;
    const complete = Number.isSafeInteger(expectedRevision)
      && pendingTasks.every(w => w.pendingItems?.length === w.pendingProposals)
      && pendingItems.every(p => Number.isSafeInteger(p.baseRevision) && p.baseRevision > 0 && p.baseRevision <= expectedRevision);
    const currentCount = pendingItems.filter(p => p.baseRevision === expectedRevision).length;
    const canApproveShown = todoOpen && complete && pendingTasks.length > 0 && currentCount <= 1;
    const batchLabel = t(complete && pendingTasks.length && !currentCount ? 'CloseShown' : 'ApproveShown');
    const taskStatusText = st => {
      const zhMap = { queued: '排队中', running: '运行中', awaiting_review: '待审批', paused: '已暂停', completed: '已完成', failed: '未完成', cancelled: '已停止' };
      const enMap = { queued: 'Queued', running: 'Running', awaiting_review: 'Review', paused: 'Paused', completed: 'Done', failed: 'Failed', cancelled: 'Stopped' };
      return (locale === 'en' ? enMap : zhMap)[st] ?? st;
    };
    const allCards = sortDrawerCards(snap?.cards ?? []);
    const pendingCards = allCards.filter(c => Object.hasOwn(OPEN_CARD_RANK, c.status));
    const handledCards = allCards.slice(pendingCards.length);
    const selectedRows = normalizeSelected(selected);
    const selectedCount = Object.values(selectedRows).reduce((n, arr) => n + arr.length, 0);
    const contextText = `${t('BoundBoard')}: ${board ? `${board.name} · v${board.revision}` : t('NoBoardBound')}${selectedCount ? ` · ${format(t('SelectedRows'), { n: selectedCount })}` : ''}`;

    function approveShown() {
      if (!canApproveShown) return;
      const batches = pendingTasks.map(w => ({ taskId: w.taskId, proposalIds: w.pendingItems.map(p => p.proposalId) }));
      void decideTaskProposal('approve', { batches, expectedRevision });
    }

    function renderProposalItem(p) {
      return h('div', { key: p.proposalId, className: 'wsc-asst-card', 'data-task-proposal-id': p.proposalId, style: { padding: '8px', gap: '4px' } },
        h('div', { style: { fontSize: '12px' } }, p.summary || p.proposalId),
        h('div', { style: { fontSize: '11px', color: 'var(--ws-muted)' } },
          format(t('TaskCreateCount'), { n: p.creates ?? 0 }) + ' · ' + format(t('TaskUpdateCount'), { n: p.updates ?? 0 }) + ((p.tables ?? []).length ? ' · ' + p.tables.join(', ') : '')),
        (p.previews ?? []).length > 0
          ? h('div', { style: { fontSize: '11px', color: 'var(--ws-muted)' } }, (p.previews ?? []).map(pv => pv.field + ': ' + pv.text).join(' / '))
          : null,
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
          btn(t(p.baseRevision < expectedRevision ? 'CloseStale' : 'ApproveOne'), () => { void decideTaskProposal('approve', { proposalId: p.proposalId }); }, Boolean(taskBusy), 'primary', { 'data-task-proposal-approve': p.proposalId, style: { fontSize: '12px', whiteSpace: 'nowrap' } }),
          btn(t('RejectOne'), () => { void decideTaskProposal('reject', { proposalId: p.proposalId }); }, Boolean(taskBusy), '', { 'data-task-proposal-reject': p.proposalId, style: { fontSize: '12px', whiteSpace: 'nowrap' } })));
    }

    function renderTrackedTask(w) {
      return h('div', { key: w.taskId, className: 'wsc-asst-taskitem', 'data-tracked-task-id': w.taskId },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          h('strong', { style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '12px' } }, w.title || w.templateKey),
          h('span', { className: 'wsc-asst-exectag' }, taskStatusText(w.status))),
        h('div', { style: { fontSize: '11px', color: 'var(--ws-muted)' } },
          (w.pendingProposals ?? 0) > 0 ? w.templateKey + ' · ' + t('TaskPendingProps') + ' ' + w.pendingProposals : w.templateKey),
        w.pendingItems?.length > 0
          ? h('div', { className: 'wsc-stack', style: { gap: '6px' } }, ...w.pendingItems.map(renderProposalItem))
          : null);
    }

    function switcherItems() {
      let snapList = null, archivedIds = [];
      try { snapList = hostBridge?.sessions?.list?.getSnapshot?.() ?? null; } catch { snapList = null; }
      try { archivedIds = hostBridge?.workspaces?.list?.getSnapshot?.()?.archivedSessionIds ?? []; } catch { archivedIds = []; }
      const hist = readSessionHistory(storage)[ctxKey] ?? [];
      const mergedHist = sessionId && !hist.includes(sessionId) ? [sessionId, ...hist] : hist;
      return buildSwitchableSessions({ historyIds: mergedHist, sessionsSnapshot: snapList, archivedIds: [...archivedIds, ...projectSessions], currentSessionId: sessionId, limit: 30 });
    }

    function renderSessionDropdown() {
      if (!sessionId || !switcherOpen) return null;
      const items = switcherItems();
      const fmtTime = ts => {
        if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
        try { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); } catch { return ''; }
      };
      return h('div', { className: 'wsc-asst-sesslist', 'data-assistant-session-switcher': 'true' },
        btn('＋ ' + t('NewChat'), () => { void openForBoard('new'); }, Boolean(uiBusy), 'plain', { 'data-assistant-switch-new': 'true', style: { justifyContent: 'flex-start', fontSize: '12px' } }),
        ...items.map(it => h('button', {
          key: it.sessionId, type: 'button', className: 'wsc-asst-sessitem',
          'data-assistant-switch-to': it.sessionId, 'aria-pressed': it.sessionId === sessionId,
          onClick: () => { if (it.sessionId === sessionId) setSwitcherOpen(false); else void openForBoard('switch', it.sessionId); },
        },
          h('span', { style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, it.title),
          it.running ? h('span', { style: { fontSize: '11px', color: 'var(--ws-accent)' } }, '●') : null,
          h('span', { style: { fontSize: '11px', color: 'var(--ws-muted)', flex: 'none' } }, fmtTime(it.updatedAt)))));
    }

    function renderApprovalBar() {
      if (!sessionId) return null;
      const rawMode = snap?.approvalMode ?? 'manual';
      const mode = ['manual', 'data', 'all'].includes(rawMode) ? rawMode : 'manual';
      return h('div', { className: 'wsc-asst-apprbar', 'data-assistant-approval-bar': 'true', role: 'group', 'aria-label': t('ApprovalLabel') },
        ...['manual', 'data', 'all'].map(m => btn(t('Approval_' + m), () => { void setApprovalMode(m); }, Boolean(taskBusy), mode === m ? 'primary' : 'plain', {
          'aria-pressed': mode === m, 'data-assistant-approval-mode': m,
          title: t('ApprovalHint_' + m),
          style: { fontSize: '11px', padding: '2px 8px', minHeight: '24px', whiteSpace: 'nowrap', flex: 'none' },
        })),
        h('span', { style: { flex: '1', minWidth: '0', fontSize: '11px', color: 'var(--ws-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: t('ApprovalHint_' + mode) }, t('ApprovalHint_' + mode)));
    }

    function renderCard(card) {
      return h(CardView, {
        key: `card-${card.cardId}`, card, t, confirming: !!confirmingMap[card.cardId],
        onConfirm: confirmCard, onDismiss: dismissCard,
        detailState: details[card.cardId], onToggleDetail: loadDetail, tStudio,
      });
    }

    function renderTodoPanel() {
      if (!sessionId || (!allCards.length && !trackedTasks.length && !snap?.canStopTasks)) return null;
      const pendingPropsTotal = trackedTasks.reduce((n, w) => n + (w.pendingProposals ?? 0), 0);
      const badge = pendingCards.length + pendingPropsTotal;
      const preview = !complete ? t('BatchIncomplete')
        : currentCount > 1 ? format(t('BatchChoice'), { rev: expectedRevision, n: currentCount })
          : format(t('BatchPreview'), { rev: expectedRevision, apply: currentCount, stale: pendingItems.length - currentCount });
      const taskSection = trackedTasks.length > 0
        ? h('div', { className: 'wsc-asst-tasksbox', 'data-assistant-tasks': 'true' },
            pendingPropsTotal > 0 ? h('div', { role: 'status', className: 'wsc-note', 'data-assistant-batch-preview': 'true' }, preview) : null,
            ...trackedTasks.map(renderTrackedTask))
        : null;
      const cardSection = allCards.length > 0
        ? h('div', { 'data-assistant-cards': 'true', style: { padding: '0 8px 8px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            ...pendingCards.map(renderCard),
            handledCards.length > 0
              ? h('details', { className: 'wsc-details' },
                  h('summary', null, `${t('RecentHandledCards')} · ${handledCards.length}`),
                  h('div', { className: 'wsc-stack', style: { gap: '6px', marginTop: '6px' } },
                    ...handledCards.slice(0, 10).map(renderCard)))
              : null)
        : null;
      return h('div', { className: 'wsc-asst-todobox', 'data-assistant-todo-panel': 'true' },
        h('div', { className: 'wsc-asst-cardsbar' },
          btn(todoOpen ? '▾' : '▸', () => setTodoOpen(v => !v), false, 'plain', { 'aria-expanded': todoOpen, 'aria-label': t('TodoTitle'), 'data-todo-box-toggle': 'true', 'data-task-box-toggle': 'true', style: { padding: '2px 4px', minHeight: '24px' } }),
          h('span', null, t('TodoTitle') + (badge ? ` · ${badge}` : '')),
          h('div', { style: { flex: '1' } }),
          trackedTasks.length > 0 ? btn(batchLabel, approveShown, Boolean(taskBusy) || !canApproveShown, 'plain', { 'data-assistant-approve-all': 'true', title: preview, style: { fontSize: '11px', padding: '2px 6px', minHeight: '24px', whiteSpace: 'nowrap' } }) : null,
          snap.canStopTasks ? btn(t('StopMyTasks'), () => { void stopMyTasks(); }, Boolean(taskBusy), 'plain', { 'data-assistant-stop-tasks': 'true', title: t('StopMyTasks'), style: { fontSize: '11px', padding: '2px 6px', minHeight: '24px', whiteSpace: 'nowrap' } }) : null),
        todoOpen ? h('div', { className: 'wsc-asst-todobody' }, taskSection, cardSection) : null);
    }

    if (!open) return null;
    const headItems = sessionId && !projectId ? switcherItems() : [];
    const activeHeadItem = headItems.find(it => it.sessionId === sessionId);
    const headShortTitle = (activeHeadItem?.title ?? t('Title')).slice(0, 18);
    return h('aside', {
      className: 'wsc-asst', 'aria-label': t('Title'), 'data-assistant-drawer': 'true',
      'data-host-session-id': sessionId ?? '',
    },
      h('style', null, style),
      h('span', { className: 'wsc-asst-ctx', 'data-assistant-context': 'true' }, contextText),
      h('div', { className: 'wsc-asst-head' },
        projectId || waiting
          ? h('strong', { className: 'wsc-project-name', title: project?.goal }, project?.roots[0].label ?? tStudio('ProjectHub'))
          : btn(headShortTitle + (switcherOpen ? ' ▴' : ' ▾'), () => setSwitcherOpen(v => !v), !sessionId, 'plain', {
          'aria-expanded': switcherOpen, 'data-assistant-session-switcher-toggle': 'true', title: contextText,
          style: { flex: '1', minWidth: '0', maxWidth: '100%', justifyContent: 'flex-start', fontSize: '12px', padding: '3px 6px', minHeight: '26px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }),
        sessionId && typeof hostBridge?.openSession === 'function'
          ? btn(t('OpenInHostChat'), () => { const err = hostBridge.openSession(sessionId); if (err) setIssue(String(err)); }, false, 'plain', { 'data-assistant-open-host': 'true', title: t('OpenInHostChat'), style: { whiteSpace: 'nowrap', fontSize: '11px', padding: '3px 6px', minHeight: '26px', flex: 'none' } })
          : null,
        !projectId && !waiting && btn(t('NewChat'), () => { void openForBoard('new'); }, !!uiBusy, 'plain', { 'aria-label': t('NewChat'), title: t('NewChat'), 'data-assistant-new-chat': 'true', style: { whiteSpace: 'nowrap', flex: 'none', fontSize: '12px', padding: '3px 8px', minHeight: '26px' } }),
        switchLabel && btn(switchLabel, onSwitch, false, 'plain', { 'data-assistant-switch-mode': 'true' }),
        btn('×', () => onOpenChange(false), false, 'plain', { 'aria-label': t('CloseLabel'), style: { flex: 'none', padding: '2px 6px', minHeight: '26px' } })),
      !projectId && renderSessionDropdown(),
      renderApprovalBar(),
      issue ? h('div', { className: 'wsc-asst-notice wsc-asst-error', role: 'alert', 'data-assistant-error': 'true' }, issue) : null,
      snap?.turnNotice?.text ? h('div', { className: 'wsc-asst-warn', role: 'status', 'data-assistant-turn-notice': 'true' }, snap.turnNotice.text) : null,
      snap?.linkageNotice?.text ? h('div', { className: snap.linkageNotice.isError ? 'wsc-asst-notice wsc-asst-error' : 'wsc-asst-notice', role: 'status', 'data-assistant-linkage-notice': 'true', style: { fontSize: '11px', padding: '3px 10px' } }, snap.linkageNotice.text) : null,
      renderTodoPanel(),
      h('div', { className: 'wsc-asst-conv', 'data-assistant-host-conversation': 'true' },
        canEmbed && sessionId && activeRef?.ref
          ? h(hostBridge.SessionProvider, { session: activeRef.ref, empty: () => h('div', { className: 'wsc-asst-fallback' }, note(t('LoadingHostSession'))) },
              hostBridge.renderSlot(WHALE_SESSION_SLOT, {}))
          : h('div', { className: 'wsc-asst-fallback' },
              note(projectHint || (!canEmbed || issue ? t('HostBridgeUnavailable') : t('LoadingHostSession'))),
              !waiting && !uiBusy && btn(t('Retry'), () => { void openForBoard(); }, false, '', { 'data-assistant-retry-open': 'true' }))),
      h('div', { className: 'wsc-asst-foot', style: { padding: '4px 10px' } },
        h('div', { className: 'wsc-asst-notice', title: t('MemNote'), style: { padding: 0, fontSize: '11px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, t('MemNote'))));
  };
}
