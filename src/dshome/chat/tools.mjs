import { reminderGroups, reminderStatus } from './reminders.mjs';
import { toolsCss } from './styles.mjs';

const pageSize = 24;

// The native navigation index holds excerpts of loaded turns, not the transcript.
export function turnResults(items, filter, limit = pageSize) {
  const query = filter.trim().toLowerCase();
  const turn = /^#\d+$/.test(query) ? Number(query.slice(1)) : null;
  const matches = !query ? items : items.filter(row => turn === null
    ? `${row.turn} ${row.prompt} ${row.response}`.toLowerCase().includes(query)
    : row.turn === turn);
  return { rows: matches.slice(-limit).reverse(), count: matches.length };
}

let flashTimer = null, flashNode = null;

export function scrollToTurn(doc, sessionId, row) {
  if (!doc || !row) return false;
  const bodies = [...doc.querySelectorAll('[data-conversation-content]')].filter(el => el.dataset.conversationVariant === 'main');
  const body = bodies.find(el => sessionId && el.dataset.conversationSession === sessionId) || bodies[0] || doc;
  let target = null;
  if (row.anchorKey != null && row.anchorKey !== '') {
    for (const el of body.querySelectorAll('[data-chat-anchor-key]')) {
      if (el.dataset.chatAnchorKey === String(row.anchorKey)) { target = el; break; }
    }
  }
  if (!target && row.turn != null) {
    for (const el of body.querySelectorAll('[data-chat-turn]')) {
      if (Number(el.dataset.chatTurn) === Number(row.turn)) { target = el; break; }
    }
  }
  if (!target) return false;

  if (target.hasAttribute('data-dshm-collapsed') && !target.hasAttribute('data-dshm-head')) {
    const id = target.id;
    if (id) {
      for (const btn of doc.querySelectorAll('[data-dshm-summary]')) {
        if (btn.getAttribute('aria-controls')?.split(/\s+/).includes(id) && btn.getAttribute('aria-expanded') !== 'true') {
          btn.click();
          break;
        }
      }
    }
  }

  target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  clearTimeout(flashTimer);
  if (flashNode && flashNode !== target) flashNode.removeAttribute('data-dh-jump-flash');
  flashNode = target;
  target.setAttribute('data-dh-jump-flash', '');
  flashTimer = setTimeout(() => {
    if (flashNode === target) flashNode = null;
    target.removeAttribute('data-dh-jump-flash');
  }, 1200);
  flashTimer?.unref?.();
  return true;
}

export function createTools(React, { t, useLocale, reminders }) {
  const { createElement: h, useState, useRef, useLayoutEffect, useSyncExternalStore } = React;
  const useAlerts = () => useSyncExternalStore(reminders.subscribe, reminders.getSnapshot);
  const style = h('style', null, toolsCss);

  function Settings() {
    useLocale();
    const { prefs, muted, failed, connected } = useAlerts();
    const status = !connected && prefs.enabled ? 'disconnected' : reminderStatus(prefs, muted);
    function toggle(key) {
      return h('label', { key }, t(key), h('input', {
        type: 'checkbox', role: 'switch', checked: prefs[key], 'aria-checked': prefs[key],
        disabled: key !== 'enabled' && !prefs.enabled, onChange: e => reminders.change(key, e.target.checked),
      }));
    }
    return h('section', { className: 'dh-chat-notices', 'aria-label': t('notices') }, style, toggle('enabled'),
      h('p', { role: 'status' }, t(status)), failed && h('p', { role: 'alert' }, t('prefsFailed')),
      Object.entries(reminderGroups).map(([key, fields]) =>
        h('fieldset', { key }, h('legend', null, t(key)), fields.map(toggle))));
  }

  function Turns({ useChat, sessionId, close }) {
    const [filter, setFilter] = useState('');
    const [limit, setLimit] = useState(pageSize);
    const [active, setActive] = useState(0);
    const [jumpMissed, setJumpMissed] = useState(false);
    const listRef = useRef(null);
    const pendingPreview = useRef(false);
    const items = useChat(chat => chat.navigation.items());
    const { rows, count } = turnResults(items, filter, limit);

    function previewIndex(index) {
      const list = listRef.current;
      if (!list || index < 0) return;
      const node = list.querySelectorAll('details')[index]?.querySelector('summary');
      if (!node) return;
      node.parentElement.open = true;
      node.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    }
    function previewActive() {
      previewIndex(Math.min(active, rows.length - 1));
    }
    function moveActive(delta) {
      if (!count) return;
      const next = ((active + delta) % count + count) % count;
      pendingPreview.current = true;
      setActive(next);
      if (next >= limit) setLimit(Math.ceil((next + 1) / pageSize) * pageSize);
    }
    useLayoutEffect(() => {
      if (!pendingPreview.current) return;
      pendingPreview.current = false;
      previewIndex(Math.min(active, rows.length - 1));
    }, [active, limit, rows.length]);

    function goToRow(row) {
      if (!row) return;
      if (scrollToTurn(listRef.current?.ownerDocument ?? globalThis.document, sessionId, row)) close();
      else setJumpMissed(true);
    }
    function jumpActive() {
      if (!count) return;
      const idx = Math.min(active, count - 1);
      const targetRows = turnResults(items, filter, Math.max(limit, idx + 1)).rows;
      goToRow(targetRows[idx]);
    }

    function excerpt(row, i) {
      const { turn, anchorKey, prompt, response } = row;
      return h('details', { key: anchorKey ?? turn },
        h('summary', null,
          h('span', { className: 'dh-chat-bars', 'aria-hidden': true }, [prompt, response].map((value, key) =>
            h('i', { key, style: { width: value ? `${Math.min(100, 14 + 9 * Math.sqrt(value.length))}%` : 0 } }))),
          h('strong', null, `#${turn}`),
          h('span', { className: 'dh-turn-excerpt' }, (prompt || response || t('noExcerpt')).slice(0, 100)),
          h('button', { type: 'button', className: 'dh-turn-jump',
            onClick: e => { e.preventDefault(); e.stopPropagation(); goToRow(row); },
            onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); } }, t('jumpTurn'))),
        h('small', null, t('prompt')), h('pre', null, prompt || t('noExcerpt')),
        h('small', null, t('reply')), h('pre', null, response || t('noExcerpt')));
    }
    return h('section', { 'aria-label': t('turns') },
      h('div', { className: 'dh-chat-query' },
        h('input', { type: 'search', value: filter, autoComplete: 'off', spellCheck: false,
          placeholder: t('turnSearch'), 'aria-label': t('turnSearch'),
          onKeyDown(e) {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); previewActive(); }
          },
          onChange(e) { setFilter(e.target.value); setLimit(pageSize); setActive(0); setJumpMissed(false); } }),
        h('button', { type: 'button', disabled: !count, onClick: jumpActive }, t('jumpTurn')),
        h('button', { type: 'button', disabled: !count, onClick: previewActive }, t('jump'))),
      h('p', null, t('current')),
      h('div', { className: 'dh-chat-match-bar' },
        h('button', { type: 'button', 'aria-label': t('prevMatch'), title: t('prevMatch'), disabled: !count, onClick: () => moveActive(-1) }, '↑'),
        h('button', { type: 'button', 'aria-label': t('nextMatch'), title: t('nextMatch'), disabled: !count, onClick: () => moveActive(1) }, '↓'),
        h('p', { role: 'status' }, !items.length ? t('noLoaded') : count ? `${t('matches')} ${count} / ${items.length} · ${Math.min(active, count - 1) + 1}/${count}` : t('noTurns'))),
      jumpMissed && h('p', { role: 'alert', className: 'dh-chat-jump-miss' }, t('unmountedTurn')),
      h('div', { ref: listRef }, rows.map(excerpt)),
      rows.length < count && h('button', { type: 'button', onClick: () => setLimit(n => n + pageSize) },
        t('showMore'), ` (${rows.length}/${count})`));
  }

  function Dialog({ useChat, sessionId, close }) {
    const dialog = useRef(null);
    const [page, setPage] = useState(useChat ? 'turns' : 'notices');
    useLayoutEffect(() => {
      const node = dialog.current;
      node.showModal();
      node.querySelector('input[type="search"]')?.focus();
      return () => node.close();
    }, []);
    return h('dialog', { ref: dialog, className: 'dh-chat-tools', 'aria-label': t('toolkit'),
      onCancel: e => { e.preventDefault(); close(); }, onKeyDown: e => e.stopPropagation() },
      h('header', null,
        h('div', { className: 'dh-chat-seg', role: 'group' },
          (useChat ? ['turns', 'notices'] : ['notices']).map(key =>
            h('button', { key, type: 'button', 'aria-pressed': page === key, onClick: () => setPage(key) }, t(key)))),
        h('button', { type: 'button', 'aria-label': t('close'), title: t('close'), onClick: close }, '×')),
      page === 'turns' ? h(Turns, { useChat, sessionId, close }) : h(Settings));
  }

  function NoticeBanner({ Portal }) {
    const { event } = useAlerts();
    if (!event) return null;
    const key = event === 'notifyOnApproval' ? 'noticeApproval'
      : event === 'notifyOnUserQuestion' ? 'noticeQuestion'
        : event === 'notifyOnBackground' ? 'noticeBackground' : 'noticeCompletion';
    const blocking = event === 'notifyOnApproval' || event === 'notifyOnUserQuestion';
    return h(Portal, null,
      h('div', { className: 'dh-chat-notice', 'data-kind': blocking ? 'blocking' : 'done', role: 'status' },
        h('span', { className: 'dh-chat-notice-dot', 'aria-hidden': true }),
        h('span', { className: 'dh-chat-notice-text' }, t(key)),
        h('button', { type: 'button', className: 'dh-chat-notice-view', onClick: () => reminders.openTarget() }, t('noticeView')),
        h('button', { type: 'button', className: 'dh-chat-notice-close', 'aria-label': t('close'), title: t('close'), onClick: () => reminders.dismiss() }, '×')));
  }

  function Trigger(props) {
    const { useDocumentPortal } = props;
    useLocale();
    const { event } = useAlerts();
    const [open, setOpen] = useState(false);
    const Portal = useDocumentPortal();
    const label = event ? `${t('toolkit')} · ${t(event)}` : t('toolkit');
    return h(React.Fragment, null, style,
      h('button', { className: 'dh-chat-trigger', type: 'button', 'aria-label': label, title: label,
        'aria-haspopup': 'dialog', 'aria-expanded': open, 'data-notice': event || undefined,
        onClick: e => { e.currentTarget.focus({ preventScroll: true }); setOpen(true); } },
        h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinejoin: 'round', strokeLinecap: 'round', 'aria-hidden': true },
          h('path', { d: 'M10 18H8l-5 3V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v4M7 8h7m-7 4h3m12 9-3.2-3.2' }),
          h('circle', { cx: 16, cy: 15, r: 4 })),
        h('span', { role: 'status' }, event && t(event))),
      event && !open && h(NoticeBanner, { Portal }),
      open && h(Portal, null, h(Dialog, { useChat: props.useChat, sessionId: props.sessionId, close: () => setOpen(false) })));
  }

  function Entry(props) {
    const active = props.usePanelInfo(s => s.activePanelId === null);
    return active && props.sessionId ? h(Trigger, { ...props, key: props.sessionId }) : null;
  }

  return { Entry, Settings };
}
