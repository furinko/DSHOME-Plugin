import { studioZh, studioEn } from './locale.mjs';
import { renderExecutionSummaryNode } from './preview.mjs';
import { assistantText } from './assistant-locale.mjs';

const format = (template, values) => String(template).replace(/%([a-z]+)%/g, (m, k) => (k in values ? String(values[k]) : m));
const uid = () => `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export function normalizeSelected(selected) {
  const out = {};
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return out;
  for (const [table, value] of Object.entries(selected)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(table) || ['__proto__', 'constructor', 'prototype'].includes(table)) continue;
    const ids = Array.isArray(value) ? value : (typeof value === 'string' && value ? [value] : []);
    const clean = ids.filter(id => typeof id === 'string' && id.length > 0).slice(0, 16);
    if (clean.length) out[table] = clean;
  }
  return out;
}

const style = `
.wsc-root{position:relative}
.wsc-asst{position:absolute;top:49px;right:0;bottom:0;width:min(400px,92cqw);z-index:35;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,var(--ws-paper));border-left:1px solid var(--ws-line);box-shadow:-8px 0 24px rgba(0,0,0,.14);overflow:hidden}
.wsc-asst[hidden]{display:none!important}
.wsc-asst-head{display:flex;align-items:center;gap:4px;padding:7px 10px;border-bottom:1px solid var(--ws-line);flex:none}
.wsc-asst-body{flex:1;min-height:0;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px}
.wsc-asst-msg{padding:8px 10px;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.55;max-width:100%}
.wsc-asst-user{align-self:flex-end;background:var(--ws-tint);max-width:92%}
.wsc-asst-ai{align-self:flex-start;background:var(--dsw-alias-bg-base,var(--ws-paper));border:1px solid var(--ws-line)}
.wsc-asst-notice{font-size:12px;color:var(--ws-muted);padding:2px 4px;white-space:pre-wrap;overflow-wrap:anywhere}
.wsc-asst-error{font-size:12px;color:var(--ws-danger)}
.wsc-asst-card{border:1px solid var(--ws-line);border-radius:12px;padding:10px;background:var(--ws-paper);display:flex;flex-direction:column;gap:6px;font-size:13px}
.wsc-asst-card .wsc-card{padding:10px}
.wsc-asst-foot{flex:none;border-top:1px solid var(--ws-line);padding:8px;display:flex;flex-direction:column;gap:6px;background:var(--ws-paper)}
.wsc-asst-fulltext{max-height:240px;overflow:auto;white-space:pre-wrap;background:var(--dsw-alias-bg-base);padding:6px;border-radius:6px;font-size:12px;overflow-wrap:anywhere}
.wsc-asst-op{font-size:12px;padding:5px 6px;border-radius:6px;background:var(--dsw-alias-bg-base)}
`;

export function createAssistantDrawer(React, ui, options = {}) {
  const { h, note, btn } = ui;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 10 ? options.pollMs : 400;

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
    const isDesign = card.kind === 'design';
    const statusLabel = t(`CardStatus_${card.status}`);
    const toggleDetail = () => {
      const next = !openDetail;
      setOpenDetail(next);
      if (next) onToggleDetail(card.cardId);
    };
    return h('div', { className: 'wsc-asst-card', 'data-assistant-card': card.cardId, 'data-card-kind': card.kind, 'data-card-status': card.status },
      h('div', { className: 'wsc-row', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
        h('strong', null, card.title),
        h('span', { className: 'wsc-flag' }, statusLabel)),
      card.summary ? note(card.summary) : null,
      isDesign && card.diff?.length
        ? h('div', { className: 'wsc-stack', style: { gap: '2px' } }, ...card.diff.slice(0, 12).map((line, i) => note(`• ${line}`)))
        : null,
      !isDesign && card.hasRemove ? h('div', { className: 'wsc-flag', role: 'note' }, t('HasRemoveWarn')) : null,
      !isDesign && Array.isArray(card.ops)
        ? h('div', { className: 'wsc-stack', style: { gap: '4px' } }, ...card.ops.slice(0, 12).map((op, i) => h(OpSummary, { key: `${card.cardId}-${i}`, op, t })))
        : null,
      isDesign && card.executionSummary ? renderExecutionSummaryNode(card.executionSummary, ui, tStudio) : null,
      card.message && card.status !== 'committed' ? note(card.message) : null,
      card.status === 'committed' ? h('div', { className: 'wsc-status' }, format(t('AppliedRevision'), { v: card.resultRevision })) : null,
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
        card.status === 'pending' ? btn(isDesign ? t('ConfirmDesign') : t('ConfirmData'), () => onConfirm(card), !!confirming, 'primary', { 'data-confirm-card-btn': card.cardId }) : null,
        card.status === 'pending' ? btn(t('Dismiss'), () => onDismiss(card), !!confirming) : null,
        btn(openDetail ? t('HideDetails') : t('Details'), toggleDetail, false, 'plain', { 'aria-expanded': openDetail })),
      openDetail ? (detailState === 'loading' ? note(t('LoadingDetail')) : detailState ? h(DetailBlock, { detail: detailState, locale: t('Title') }) : null) : null);
  }

  return function AssistantDrawer({ api, board, selected, locale, open, onOpenChange, onBoardCommitted }) {
    const t = key => assistantText(api, locale, key);
    const tStudio = key => (locale === 'en' ? studioEn : studioZh)['studio' + key] ?? key;
    const ctxKey = board?.id ?? '';
    const sessionsRef = React.useRef(new Map());
    const [, bumpSessions] = React.useState(0);
    const [snaps, setSnaps] = React.useState({});
    const [inputs, setInputs] = React.useState({});
    const [models, setModels] = React.useState(null);
    const [modelIndex, setModelIndex] = React.useState(null);
    const [modelsIssue, setModelsIssue] = React.useState(false);
    const [uiBusy, setUiBusy] = React.useState('');
    const [confirmingMap, setConfirmingMap] = React.useState({});
    const [issue, setIssue] = React.useState('');
    const [details, setDetails] = React.useState({});
    const inFlightPoll = React.useRef(false);
    const confirmingRef = React.useRef(new Set());

    const entry = sessionsRef.current.get(ctxKey);
    const sessionId = entry?.sessionId ?? null;
    const snap = sessionId ? (snaps[sessionId] ?? entry?.snap ?? null) : null;
    const input = inputs[ctxKey] ?? '';
    const selectedRows = normalizeSelected(selected);

    const storeSnap = (sid, next) => {
      if (!next || next.sessionId !== sid) return;
      setSnaps(prev => {
        const old = prev[sid];
        if (old && Number.isSafeInteger(next.seq) && Number.isSafeInteger(old.seq) && next.seq < old.seq) return prev;
        return { ...prev, [sid]: next };
      });
      const currentEntry = [...sessionsRef.current.entries()].find(([, v]) => v.sessionId === sid)?.[1];
      if (currentEntry && !(currentEntry.snap && next.seq < currentEntry.snap.seq)) currentEntry.snap = next;
    };

    React.useEffect(() => {
      if (!open || models !== null || modelsIssue) return undefined;
      const ctrl = new AbortController();
      Promise.resolve(api.ai({ action: 'models' }, ctrl.signal)).then(res => {
        if (ctrl.signal.aborted) return;
        const list = Array.isArray(res?.models) ? res.models : [];
        setModels(list);
        setModelIndex(prev => prev !== null && prev >= 0 && prev < list.length ? prev : (list.length ? 0 : null));
      }).catch(() => { if (!ctrl.signal.aborted) { setModels([]); setModelsIssue(true); } });
      return () => ctrl.abort();
    }, [open, models, modelsIssue, api]);

    React.useEffect(() => {
      if (modelIndex !== null || !Array.isArray(models) || !models.length) return;
      setModelIndex(0);
    }, [models, modelIndex]);

    const fetchLatest = React.useCallback(async sid => {
      if (!sid || inFlightPoll.current) return null;
      inFlightPoll.current = true;
      try {
        const next = await api.studio({ action: 'assistantGet', sessionId: sid });
        storeSnap(sid, next);
        return next;
      } catch (err) {
        if (err?.code === 'NOT_FOUND') {
          for (const [k, v] of sessionsRef.current.entries()) if (v.sessionId === sid) sessionsRef.current.delete(k);
          bumpSessions(n => n + 1);
        }
        return null;
      } finally { inFlightPoll.current = false; }
    }, [api]);

    React.useEffect(() => {
      if (!open) return undefined;
      if (!sessionId) { setIssue(''); return undefined; }
      void fetchLatest(sessionId);
      if (snap?.status !== 'running') return undefined;
      const timer = setInterval(() => { void fetchLatest(sessionId); }, pollMs);
      return () => clearInterval(timer);
    }, [open, sessionId, snap?.status, fetchLatest, pollMs]);

    const contextPayload = () => ({ selected: selectedRows });

    async function send() {
      const text = input.trim();
      const model = models && modelIndex !== null ? models[modelIndex] : null;
      if (!text || !model || uiBusy) return;
      setIssue('');
      setUiBusy(sessionId ? 'send' : 'open');
      try {
        let sid = sessionId;
        if (!sid) {
          const opened = await api.studio({
            action: 'assistantOpen', boardId: ctxKey, provider: model.provider, model: model.model, context: contextPayload(),
          });
          sid = opened.sessionId;
          sessionsRef.current.set(ctxKey, { sessionId: sid, snap: opened });
          bumpSessions(n => n + 1);
          storeSnap(sid, opened);
        }
        const res = await api.studio({
          action: 'assistantSend', sessionId: sid, text, provider: model.provider, model: model.model, context: contextPayload(),
        });
        storeSnap(sid, res);
        if (res.accepted || res.queued) setInputs(prev => ({ ...prev, [ctxKey]: '' }));
      } catch (err) {
        setIssue(err?.message || t('OpenSessionFailed'));
        if (err?.code === 'NOT_FOUND' && sessionId) {
          for (const [k, v] of sessionsRef.current.entries()) if (v.sessionId === sessionId) sessionsRef.current.delete(k);
          bumpSessions(n => n + 1);
        }
      } finally { setUiBusy(''); }
    }

    async function stop() {
      if (!sessionId) return;
      try {
        const res = await api.studio({ action: 'assistantStop', sessionId });
        storeSnap(sessionId, res);
        if (res.restoredText) setInputs(prev => ({ ...prev, [ctxKey]: prev[ctxKey] ? `${res.restoredText}\n${prev[ctxKey]}` : res.restoredText }));
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
    }

    async function reset() {
      if (!sessionId || uiBusy) return;
      setUiBusy('reset');
      setIssue('');
      try {
        const res = await api.studio({ action: 'assistantReset', sessionId });
        storeSnap(sessionId, res);
        setDetails({});
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally { setUiBusy(''); }
    }

    async function confirmCard(card) {
      if (!sessionId || confirmingRef.current.has(card.cardId)) return;
      confirmingRef.current.add(card.cardId);
      setConfirmingMap(prev => ({ ...prev, [card.cardId]: true }));
      setIssue('');
      try {
        const res = await api.studio({ action: 'assistantConfirmCard', sessionId, cardId: card.cardId, requestId: uid() });
        storeSnap(sessionId, res);
        const updatedItem = res.items?.find(it => it.role === 'card' && it.card?.cardId === card.cardId);
        if (updatedItem?.card?.status === 'committed') onBoardCommitted?.(updatedItem.card.boardId);
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally {
        confirmingRef.current.delete(card.cardId);
        setConfirmingMap(prev => ({ ...prev, [card.cardId]: false }));
      }
    }

    async function dismissCard(card) {
      if (!sessionId || confirmingMap[card.cardId]) return;
      setConfirmingMap(prev => ({ ...prev, [card.cardId]: true }));
      try {
        const res = await api.studio({ action: 'assistantDismissCard', sessionId, cardId: card.cardId });
        storeSnap(sessionId, res);
      } catch (err) { setIssue(err?.message || t('OpenSessionFailed')); }
      finally { setConfirmingMap(prev => ({ ...prev, [card.cardId]: false })); }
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

    const running = snap?.status === 'running';
    const model = models && modelIndex !== null ? models[modelIndex] : null;
    const canSend = Boolean(input.trim() && model && !uiBusy);
    const items = snap?.items ?? [];
    const selectedCount = Object.values(selectedRows).reduce((n, arr) => n + arr.length, 0);

    return h('aside', {
      className: 'wsc-asst', hidden: !open, 'aria-label': t('Title'), 'data-assistant-drawer': 'true',
      onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onOpenChange(false); } },
    },
      h('style', null, style),
      h('div', { className: 'wsc-asst-head' },
        h('strong', null, t('Title')),
        h('div', { style: { flex: '1' } }),
        btn(t('NewChat'), reset, !sessionId || !!uiBusy, 'plain', { 'aria-label': t('NewChat') }),
        btn('×', () => onOpenChange(false), false, 'plain', { 'aria-label': t('CloseLabel') })),
      h('div', { className: 'wsc-asst-body', 'data-assistant-body': 'true' },
        h('div', { className: 'wsc-asst-notice' },
          `${t('BoundBoard')}: ${board ? `${board.name} · v${board.revision}` : t('NoBoardBound')}${selectedCount ? ` · ${format(t('SelectedRows'), { n: selectedCount })}` : ''}`),
        items.length === 0 && !running ? note(t('EmptyHint')) : null,
        ...items.map(item => {
          if (item.role === 'card' && item.card) {
            return h(CardView, {
              key: `card-${item.card.cardId}`, card: item.card, t, confirming: !!confirmingMap[item.card.cardId],
              onConfirm: confirmCard, onDismiss: dismissCard,
              detailState: details[item.card.cardId], onToggleDetail: loadDetail, tStudio,
            });
          }
          if (item.role === 'user') {
            return h('div', { key: `i-${item.seq}`, className: 'wsc-asst-msg wsc-asst-user', 'data-msg-role': 'user' },
              item.text, item.queued ? h('div', { className: 'wsc-asst-notice' }, '…') : null);
          }
          if (item.role === 'assistant') {
            return h('div', {
              key: `i-${item.seq}`, className: 'wsc-asst-msg wsc-asst-ai', 'data-msg-role': 'assistant',
              ...(item.partial ? { 'data-partial': 'true' } : {}), ...(item.pause ? { 'data-pause': 'true' } : {}),
            }, item.text);
          }
          return h('div', { key: `i-${item.seq}`, className: item.error ? 'wsc-asst-notice wsc-asst-error' : 'wsc-asst-notice', role: item.error ? 'alert' : undefined }, item.text);
        }),
        running && snap.streamText ? h('div', { className: 'wsc-asst-msg wsc-asst-ai', 'data-streaming': 'true' }, snap.streamText, h('span', { className: 'wsc-asst-notice' }, ' ▍')) : null,
        (snap?.activity?.length || running) ? h('details', { className: 'wsc-details', 'data-assistant-activity': 'true', open: running || undefined },
          h('summary', null, `${t('ToolProcess')} · ${snap?.activity?.length ?? 0}`),
          h('div', { className: 'wsc-stack', style: { gap: '2px' } },
            ...(snap?.activity ?? []).filter(a => a.phase === 'end').map((a, idx) =>
              h('p', { key: `act-${idx}`, className: 'wsc-note' }, `${a.name} · ${a.ok ? t('ToolOk') : `${t('ToolFail')}${a.code ? ` [${a.code}]` : ''}`}`)))) : null,
        issue ? h('div', { className: 'wsc-asst-notice wsc-asst-error', role: 'alert', 'data-assistant-error': 'true' }, issue) : null,
        modelsIssue ? h('div', { className: 'wsc-asst-notice' }, t('NoModels')) : null),
      h('div', { className: 'wsc-asst-foot' },
        running ? note(t('RunningHint')) : note(t('IdleHint')),
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
          h('select', {
            className: 'wsc-input', 'aria-label': t('ModelLabel'), value: modelIndex === null ? '' : String(modelIndex),
            disabled: !models?.length || !!uiBusy, style: { flex: '1' },
            onChange: e => setModelIndex(e.target.value === '' ? null : Number(e.target.value)),
          },
            h('option', { value: '' }, models === null ? t('LoadingModels') : t('ChooseModel')),
            ...(models ?? []).map((m, i) => h('option', { key: `${m.provider}/${m.model}`, value: String(i) }, `${m.name || m.model} · ${m.provider}`))),
          running ? btn(t('Stop'), stop, false, 'danger', { 'data-assistant-stop': 'true' }) : null),
        h('textarea', {
          className: 'wsc-input', rows: 3, maxLength: 8000, value: input, 'aria-label': t('InputLabel'), 'data-assistant-input': 'true',
          placeholder: running ? t('PlaceholderBusy') : t('PlaceholderIdle'),
          onChange: e => setInputs(prev => ({ ...prev, [ctxKey]: e.target.value })),
          onKeyDown: e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent?.isComposing || e.isComposing) return;
            e.preventDefault();
            void send();
          },
        }),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
          note(t('MemNote')),
          btn(running ? t('QueueSend') : t('Send'), () => { void send(); }, !canSend, 'primary', {
            'aria-label': t('Send'), 'data-assistant-send': 'true',
          }))));
  };
}
