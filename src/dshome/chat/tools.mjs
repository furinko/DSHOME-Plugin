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

  function Turns({ useChat }) {
    const [filter, setFilter] = useState('');
    const [limit, setLimit] = useState(pageSize);
    const first = useRef(null);
    const items = useChat(chat => chat.navigation.items());
    const { rows, count } = turnResults(items, filter, limit);
    function jump() {
      const node = first.current;
      if (!node) return;
      node.parentElement.open = true;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    function excerpt(row, i) {
      const { turn, anchorKey, prompt, response } = row;
      return h('details', { key: anchorKey },
        h('summary', { ref: i === 0 ? first : undefined },
          h('span', { className: 'dh-chat-bars', 'aria-hidden': true }, [prompt, response].map((value, key) =>
            h('i', { key, style: { width: value ? `${Math.min(100, 14 + 9 * Math.sqrt(value.length))}%` : 0 } }))),
          h('strong', null, `#${turn}`), h('span', null, (prompt || response || t('noExcerpt')).slice(0, 100))),
        h('small', null, t('prompt')), h('pre', null, prompt || t('noExcerpt')),
        h('small', null, t('reply')), h('pre', null, response || t('noExcerpt')));
    }
    return h('section', { 'aria-label': t('turns') },
      h('div', { className: 'dh-chat-query' },
        h('input', { type: 'search', value: filter, autoComplete: 'off', spellCheck: false,
          placeholder: t('turnSearch'), 'aria-label': t('turnSearch'),
          onKeyDown(e) {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); jump(); }
          },
          onChange(e) { setFilter(e.target.value); setLimit(pageSize); } }),
        h('button', { type: 'button', disabled: !count, onClick: jump }, t('jump'))),
      h('p', null, t('current')),
      h('p', { role: 'status' }, !items.length ? t('noLoaded') : count ? `${t('matches')} ${count} / ${items.length}` : t('noTurns')),
      rows.map(excerpt),
      rows.length < count && h('button', { type: 'button', onClick: () => setLimit(n => n + pageSize) },
        t('showMore'), ` (${rows.length}/${count})`));
  }

  function Dialog({ useChat, close }) {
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
        (useChat ? ['turns', 'notices'] : ['notices']).map(key =>
          h('button', { key, type: 'button', 'aria-pressed': page === key, onClick: () => setPage(key) }, t(key))),
        h('button', { type: 'button', 'aria-label': t('close'), title: t('close'), onClick: close }, '×')),
      page === 'turns' ? h(Turns, { useChat }) : h(Settings));
  }

  function Trigger({ useChat, useDocumentPortal }) {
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
      open && h(Portal, null, h(Dialog, { useChat, close: () => setOpen(false) })));
  }

  function Entry(props) {
    const active = props.usePanelInfo(s => s.activePanelId === null);
    return active && props.sessionId ? h(Trigger, { ...props, key: props.sessionId }) : null;
  }

  return { Entry, Settings };
}
