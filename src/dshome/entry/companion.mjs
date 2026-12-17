import { LocalPreview } from '../../workbench/local-ui.mjs';
import { createDocuments, createEditor } from './documents.mjs';
import { createReminders, switches } from './reminders.mjs';
import { turnPreviews } from './turns.mjs';

const css = `
.ds-home-c {box-sizing:border-box;white-space:normal;text-align:start;font:inherit;font-size:14px;line-height:1.55;color:var(--dsw-alias-label-primary);-webkit-app-region:no-drag}
dialog.ds-home-c {position:fixed;inset:0;margin:auto;padding:18px;width:min(760px,94vw);max-height:88dvh;overflow:auto;overscroll-behavior:contain;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);border-radius:16px}
dialog.ds-home-c::backdrop {background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.ds-home-c :is(.home-row,header) {display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-block-end:10px}
.ds-home-c header strong {flex:1;min-width:120px;overflow-wrap:anywhere}
.ds-home-c :is(p,small) {font-size:13px;color:var(--dsw-alias-label-secondary);margin:8px 0}
.ds-home-c :is(button,select,input,textarea,details) {box-sizing:border-box;max-width:100%;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:inherit;padding:6px 10px;font:inherit}
.ds-home-c :is(button,select,summary,label) {cursor:pointer}
.ds-home-c :is(input[type=search],select) {flex:1;min-width:min(155px,100%)}
.ds-home-c :is(button:disabled) {opacity:.55;cursor:default}
.ds-home-c :is(details:hover,button:not(:disabled):hover,button[aria-pressed=true]) {border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-base))}
.ds-home-c :focus-visible {outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.ds-home-c textarea {width:100%;min-height:36dvh;resize:vertical;font:14px/1.6 ui-monospace,monospace}
.ds-home-c :is(details,label) {display:block;margin:8px 0;overflow-wrap:anywhere}
.ds-home-c input[type=checkbox] {accent-color:var(--dsw-alias-brand-primary);margin-inline-end:10px}
.ds-home-c [role=alert] {color:var(--dsw-alias-state-error-primary)}
.ds-home-c :is(pre,.wb-local-preview) {white-space:pre-wrap;overflow-wrap:anywhere;max-height:55dvh;overflow:auto}
.ds-home-c :is(img,video,audio,object) {display:block;max-width:100%;max-height:50dvh;margin:auto}
.ds-home-c object {width:100%;height:48dvh}
.ds-home-c td {border:1px solid var(--dsw-alias-border-l1);padding:4px;min-width:70px}
.ds-home-c a {color:var(--dsw-alias-brand-primary)}
.ds-home-c header strong {color:var(--dsw-alias-brand-primary);letter-spacing:.04em}
.ds-home-c .home-turn {padding:10px 12px;border-radius:14px;overflow-wrap:anywhere}
.ds-home-c .home-turn:is([open],:hover,:focus-within) {border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,var(--dsw-alias-border-l1));box-shadow:0 0 16px color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent)}
.ds-home-c .home-turn summary {display:flex;align-items:center;gap:10px;list-style:none}
.ds-home-c .home-turn summary::after {content:'';margin-inline-start:auto;flex:none;width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
.ds-home-c .home-turn[open] summary::after {transform:rotate(45deg)}
.ds-home-c .home-turn-map {flex:none;display:grid;gap:4px;width:32px;color:var(--dshome-minimap-bar-quiet)}
.ds-home-c .home-turn-map > span {display:block;height:4px;background:currentColor;border-radius:2px}
.ds-home-c .home-turn-map > span:first-child {color:var(--dsw-alias-brand-primary)}
.ds-home-c .home-turn[open] .home-turn-map {color:var(--dsw-alias-label-primary)}
.ds-home-c .home-turn-label {min-width:0;white-space:pre-line}
.ds-home-c .home-turn-label strong {font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.ds-home-c .home-turn pre {margin:10px 0 0;border-inline-start:3px solid var(--dshome-minimap-bar-quiet);padding-inline-start:10px;font-size:13px}
.ds-home-c .home-turn pre:first-of-type {border-color:var(--dsw-alias-brand-primary)}
.ds-home-c .home-notices label {display:flex;align-items:center;min-height:32px;gap:8px;margin:2px 0;padding:4px 8px;border-radius:9px}
.ds-home-c .home-notices label:has(:disabled) {cursor:default;color:var(--dsw-alias-label-secondary)}
.ds-home-c .home-notices label:has(:enabled):is(:hover,:focus-within) {background:var(--dsw-alias-interactive-bg-hover)}
.ds-home-c .home-notices input {margin:0;flex:none;inline-size:16px;block-size:16px}
@media (forced-colors:active) {.ds-home-c .home-turn-map > span {border:1px solid CanvasText}}
`;

export function installCompanion(ctx, { React, t }) {
  const h = React.createElement, documents = createDocuments(t), Editor = createEditor(React, t);
  const alerts = createReminders(ctx, window);
  const useAlerts = () => React.useSyncExternalStore(alerts.subscribe, alerts.getSnapshot);
  const useLocale = () => React.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
  function Settings() {
    useLocale();
    const state = useAlerts();
    return h('section', { className: 'ds-home-c', 'aria-label': t('notices') },
      h('style', null, css), h('strong', null, t('notices')), h('p', null, t('prefs')),
      h('div', { className: 'home-notices' }, switches.map(name => h('label', { key: name }, h('input', { type: 'checkbox', role: 'switch',
        checked: state.prefs[name], disabled: name !== 'enabled' && !state.prefs.enabled,
        onChange: e => alerts.change(name, e.target.checked) }), t(name)))),
      state.failed && h('p', { role: 'alert' }, t('prefsFailed')),
      state.muted && state.prefs.sound && h('p', { role: 'status' }, t('muted')));
  }

  function Turns({ useChat }) {
    const [filter, setFilter] = React.useState(''), [limit, setLimit] = React.useState(24);
    const items = useChat(chat => chat.navigation.items());
    const { rows, more } = turnPreviews(items, filter, limit);
    return h('section', null, h('p', null, t('current')),
      h('input', { type: 'search', value: filter, 'aria-label': t('find'), placeholder: t('find'),
        onChange: e => { setFilter(e.target.value); setLimit(24); } }),
      !rows.length && h('p', { role: 'status' }, t('noTurns')),
      rows.map(({ row, bars }) => h('details', { key: row.anchorKey, className: 'home-turn' },
        h('summary', null,
          h('span', { className: 'home-turn-map', 'aria-hidden': true }, bars.map((width, key) =>
            h('span', { key, style: { width: `${width}%` } }))),
          h('span', { className: 'home-turn-label' }, h('strong', null, `${t('turn')} ${row.turn}`), '\n', row.prompt.slice(0, 100))),
        h('pre', null, row.prompt), h('pre', null, row.response))),
      more && h('button', { type: 'button', onClick: () => setLimit(limit + 24) }, t('showMore')));
  }

  function Desk({ sessionId }) {
    const picker = React.useRef(null), folder = React.useRef(null), lifetime = React.useRef(null);
    const [filter, setFilter] = React.useState(''), [files, setFiles] = React.useState([]);
    const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
    const [, render] = React.useReducer(n => n + 1, 0);
    React.useLayoutEffect(() => {
      const owner = lifetime.current = new AbortController();
      return () => owner.abort();
    }, [sessionId]);
    const shelf = documents.shelf(sessionId), tab = shelf.selected;
    async function open(file) {
      if (!file || busy) return;
      const signal = lifetime.current.signal;
      setBusy(true); setError('');
      try { await documents.open(sessionId, file, signal); }
      catch (e) { if (!signal.aborted) setError(e.message || t('readError')); }
      finally { if (!signal.aborted) setBusy(false); }
    }
    const rows = files.filter(file => file.webkitRelativePath.toLowerCase().includes(filter.toLowerCase())).slice(0, 200);
    return h('section', { 'aria-busy': busy },
      h('p', null, t('privacy')), h('p', null, t('fileLimit')),
      h('div', { className: 'home-row' },
        h('button', { type: 'button', disabled: busy, onClick: () => picker.current.click() }, t('file')),
        h('input', { ref: picker, hidden: true, type: 'file', onChange: e => { open(e.target.files[0]); e.target.value = ''; } }),
        h('button', { type: 'button', disabled: busy, onClick: () => folder.current.click() }, t('folder')),
        h('input', { ref: folder, hidden: true, type: 'file', webkitdirectory: '', multiple: true, onChange: e => {
          const chosen = e.target.files;
          if (chosen.length > 10000) setError(t('capacity'));
          else { setFiles(Array.from(chosen)); setFilter(''); setError(''); }
          e.target.value = '';
        } }),
        h('button', { type: 'button', disabled: busy, onClick: () => open(new File([], `${t('note')} ${shelf.tabs.length + 1}`)) }, t('newNote'))),
      !!files.length && h('div', { className: 'home-row' },
        h('input', { type: 'search', value: filter, placeholder: t('choose'), 'aria-label': t('choose'), onChange: e => setFilter(e.target.value) }),
        h('select', { value: '', disabled: busy, 'aria-label': t('file'), onChange: e => open(rows[Number(e.target.value)]) },
          h('option', { value: '', disabled: true }, t('file'), ` (${rows.length}/${files.length})`),
          rows.map((file, i) => h('option', { value: String(i), key: file.webkitRelativePath }, file.webkitRelativePath)))),
      busy && h('progress', { 'aria-label': t('loading') }), error && h('p', { role: 'alert' }, error),
      !tab ? h('p', null, t('emptyDesk')) : h(React.Fragment, null,
        h('div', { className: 'home-row' },
          h('select', { value: tab.id, 'aria-label': t('openItem'), onChange: e => {
            shelf.selected = shelf.tabs.find(row => row.id === Number(e.target.value)); render();
          } }, shelf.tabs.map(row => h('option', { value: row.id, key: row.id }, `${row.id} · ${row.name}`))),
          h('button', { type: 'button', disabled: busy, onClick: async () => {
            if (await documents.remove(sessionId, tab, () => window.confirm(t('confirm')))) render();
          } }, t('discard'))),
        tab.doc ? h(Editor, { key: tab.id, tab }) : h(LocalPreview, { key: tab.id, preview: tab.preview, showing: true })));
  }

  function Panel({ sessionId, useChat, close }) {
    const dialog = React.useRef(null), [page, setPage] = React.useState('desk');
    React.useLayoutEffect(() => {
      const node = dialog.current;
      node.showModal();
      return () => node.close();
    }, []);
    return h('dialog', { ref: dialog, className: 'ds-home-c', 'aria-label': t('companion'),
      onCancel: e => { e.preventDefault(); close(); }, onKeyDown: e => e.stopPropagation() },
      h('style', null, css),
      h('header', null, h('strong', null, 'DSHOME'), h('button', { type: 'button', onClick: close }, t('close'))),
      h('div', { className: 'home-row' }, ['desk', ...(useChat ? ['turns'] : []), 'notices'].map(id =>
        h('button', { key: id, type: 'button', 'aria-pressed': page === id, onClick: () => setPage(id) }, t(id)))),
      page === 'desk' ? h(Desk, { sessionId }) : page === 'turns' ? h(Turns, { useChat }) : h(Settings));
  }

  function useNotice() {
    const { event } = useAlerts();
    return event ? t(`short_${event}`) : '';
  }
  // Only the trigger moves. The dialog is still rendered by the matched Session
  // entry through its own document portal, not through the root-scoped frame.
  function Action({ onClick }) {
    const notice = useNotice();
    const label = t('companion') + (notice ? ` · ${notice}` : '');
    return h('button', { type: 'button', className: 'dswh-companion', 'aria-label': label, title: label,
      'aria-haspopup': 'dialog', onClick, 'data-notice': !!notice },
      h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinejoin: 'round', strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M3 10 12 3l9 7M5 9v11h14V9M9 12h6m-6 4h4' })),
      notice && h('span', { role: 'status' }, notice));
  }
  const id = 'dshome-plugin.companion';
  ctx.effect(function* () {
    const name = 'settings.section';
    yield ctx.slots.inject(name, () => ctx.slots.register({ name, id, order: 90, label: () => `DSHOME · ${t('notices')}` }, Settings));
  }, 'dshome: local companion and notification preferences');
  return { Action, Panel, useNotice, hasUnsaved: documents.hasUnsaved, dispose() { documents.dispose(); return alerts.dispose(); } };
}
