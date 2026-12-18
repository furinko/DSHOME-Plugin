import { createDocuments, createEditor, editorShortcut, folderResults, officeSummary, previewLink, readFailure } from './documents.mjs';
import { createReminders, reminderGroups, reminderStatus } from './reminders.mjs';
import { turnResults } from './turns.mjs';

const css = `
.ds-home-c {box-sizing:border-box;min-width:0;white-space:normal;text-align:start;overflow-wrap:anywhere;font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);-webkit-app-region:no-drag}
dialog.ds-home-c {position:fixed;inset:0;margin:auto;padding:0;width:min(760px,calc(100vw - 20px));max-height:92dvh;overflow:auto;overscroll-behavior:contain;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);border-radius:12px}
dialog.ds-home-c::backdrop {background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.ds-home-c .home-head,.ds-home-c .home-body {padding:12px clamp(10px,3vw,18px)}
.ds-home-c .home-head {background:var(--dsw-alias-bg-overlay);border-block-end:1px solid var(--dsw-alias-border-l1)}
.ds-home-c .home-row {display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-block-end:8px}
.ds-home-c .home-row:last-child {margin-block-end:0}
.ds-home-c .home-row > * {min-width:0;max-width:100%}
.ds-home-c .home-grow {flex:1 1 140px}
.ds-home-c .home-head strong {font-size:16px}
.ds-home-c :is(p,small) {font-size:12px;color:var(--dsw-alias-label-secondary);margin:6px 0}
.ds-home-c :is(button,select,input,textarea,details) {box-sizing:border-box;max-width:100%;min-height:32px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:inherit;padding:4px 9px;font:inherit}
.ds-home-c :is(button,select,summary,label) {cursor:pointer}
.ds-home-c :is(input[type=search],select) {flex:1 1 172px;min-width:min(142px,100%);text-overflow:ellipsis}
.ds-home-c button:disabled {color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l1);cursor:default}
.ds-home-c button:not(:disabled):hover {background:var(--dsw-alias-interactive-bg-hover)}
.ds-home-c button[aria-pressed] {background:transparent;border-color:transparent}
.ds-home-c :is(button.home-accent,button[aria-pressed=true]) {border-color:var(--dsw-alias-brand-primary);font-weight:600;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,var(--dsw-alias-bg-base))}
.ds-home-c :focus-visible {outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.ds-home-c textarea {display:block;width:100%;min-height:32dvh;resize:vertical;font:13px/1.6 ui-monospace,monospace}
.ds-home-c [role=alert] {color:var(--dsw-alias-state-error-primary)}
.ds-home-c progress {max-width:100%;accent-color:var(--dsw-alias-brand-primary)}
.ds-home-c .home-divider {border-block-start:1px solid var(--dsw-alias-border-l1);margin-top:12px;padding-top:12px}
.ds-home-c .home-empty {text-align:center;padding:24px 0}
.ds-home-c .home-empty strong {font-size:14px}
.ds-home-c :is(pre,.home-sheet) {white-space:pre-wrap;overflow-wrap:anywhere;max-height:48dvh;overflow:auto;font:inherit}
.ds-home-c :is(img,video,audio) {display:block;max-width:100%;max-height:50dvh;margin:auto}
.ds-home-c table {border-collapse:collapse}
.ds-home-c td {border:1px solid var(--dsw-alias-border-l1);padding:4px;min-width:80px;vertical-align:top}
.ds-home-c td small {display:block;margin:0}
.ds-home-c a {color:var(--dsw-alias-brand-primary);text-decoration:underline}
.ds-home-c .home-turn {margin-block:8px;padding:8px 12px;border-color:var(--dsw-alias-border-l1);border-radius:12px}
.ds-home-c .home-turn:is([open],:hover,:focus-within) {border-color:var(--dsw-alias-border-l2)}
.ds-home-c .home-turn summary {display:flex;align-items:center;gap:10px;list-style:none;min-height:32px}
.ds-home-c .home-turn summary::after {content:'';margin-inline-start:auto;flex:none;width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
.ds-home-c .home-turn[open] summary::after {transform:rotate(45deg)}
.ds-home-c .home-turn-map {flex:none;display:grid;gap:4px;width:28px;color:var(--dshome-minimap-bar-quiet)}
.ds-home-c .home-turn-map > span {display:block;height:4px;background:currentColor;border-radius:2px}
.ds-home-c .home-turn-map > span:first-child {color:var(--dsw-alias-brand-primary)}
.ds-home-c .home-turn-label {min-width:0}
.ds-home-c .home-turn-label strong {display:block;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.ds-home-c .home-turn pre {margin:4px 0 8px;border-inline-start:2px solid var(--dshome-minimap-bar-quiet);padding-inline-start:10px}
.ds-home-c .home-turn pre:first-of-type {border-color:var(--dsw-alias-brand-primary)}
.ds-home-c .home-notices fieldset {min-inline-size:0;margin:12px 0 0;padding:0;border:none;border-block-start:1px solid var(--dsw-alias-border-l1)}
.ds-home-c .home-notices legend {font-size:12px;color:var(--dsw-alias-label-secondary);padding-inline-end:8px}
.ds-home-c .home-notices label {display:flex;align-items:center;min-height:32px;gap:8px;margin:2px 0;padding:2px 6px;border-radius:8px}
.ds-home-c .home-notices > label {font-size:14px;font-weight:600}
.ds-home-c .home-notices label:has(:disabled) {cursor:default;color:var(--dsw-alias-label-secondary)}
.ds-home-c .home-notices label:has(:enabled):is(:hover,:focus-within) {background:var(--dsw-alias-interactive-bg-hover)}
.ds-home-c .home-notices input {accent-color:var(--dsw-alias-brand-primary);margin:0;padding:0;flex:none;inline-size:16px;block-size:16px;min-height:0}
@media (forced-colors:active) {
  .ds-home-c .home-turn-map > span {border:1px solid CanvasText}
  .ds-home-c button[aria-pressed=true] {outline:2px solid Highlight;outline-offset:-3px}
  .ds-home-c :focus-visible {outline:2px solid Highlight}
  .ds-home-c button:disabled {color:GrayText}
}
@media (prefers-reduced-motion:reduce) {dialog.ds-home-c,.ds-home-c * {scroll-behavior:auto;transition:none;animation:none}}
`;

export function installCompanion(ctx, { React, t }) {
  const h = React.createElement, documents = createDocuments(t), Editor = createEditor(React, t);
  const alerts = createReminders(ctx, window);
  const useAlerts = () => React.useSyncExternalStore(alerts.subscribe, alerts.getSnapshot);
  const useLocale = () => React.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
  const row = (...children) => h('div', { className: 'home-row' }, ...children);
  function Settings() {
    useLocale();
    const { prefs, failed, muted } = useAlerts();
    function toggle(name) {
      return h('label', { key: name }, h('span', { className: 'home-grow' }, t(name)),
        h('small', { 'aria-hidden': true }, t(prefs[name] ? 'onState' : 'offState')),
        h('input', { type: 'checkbox', role: 'switch', checked: prefs[name], 'aria-checked': prefs[name],
          disabled: name !== 'enabled' && !prefs.enabled, onChange: e => alerts.change(name, e.target.checked) }));
    }
    return h('section', { className: 'ds-home-c', 'aria-label': t('notices') },
      h('style', null, css), h('div', { className: 'home-notices' }, toggle('enabled'),
        h('p', { role: 'status' }, t(reminderStatus(prefs, muted))),
        failed && h('p', { role: 'alert' }, t('prefsFailed')),
        Object.entries(reminderGroups).map(([name, fields]) => h('fieldset', { key: name },
          h('legend', null, t(name)), fields.map(toggle)))), h('p', null, t('prefs')));
  }

  function Turns({ useChat, view }) {
    const [filter, setFilter] = React.useState(view.turnFilter), [limit, setLimit] = React.useState(view.limit);
    const first = React.useRef(null);
    const items = useChat(chat => chat.navigation.items());
    const { rows, more, count } = turnResults(items, filter, limit);
    function jump() {
      // ChatTurnNavigationIndex exposes excerpts, not a transcript scroll API.
      const node = first.current;
      if (!node) return;
      node.parentElement.open = true;
      node.focus();
      node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    return h('section', { 'aria-label': t('turns') },
      row(h('input', { type: 'search', value: filter, autoComplete: 'off', spellCheck: false, 'aria-label': t('turnSearch'), placeholder: t('turnSearch'),
        onKeyDown: e => { if (editorShortcut(e) === 'next') { e.preventDefault(); jump(); } },
        onChange: e => { setFilter(view.turnFilter = e.target.value); setLimit(view.limit = 24); } }),
      h('button', { type: 'button', disabled: !count, onClick: jump }, t('jump'))),
      h('p', null, t('current')),
      h('p', { role: 'status' }, !items.length ? t('noLoaded') : !count ? t('noTurns') : `${t('matches')} ${count} / ${items.length}`),
      rows.map(({ row, bars }, index) => h('details', { key: row.anchorKey, className: 'home-turn' },
        h('summary', { ref: index === 0 ? first : undefined },
          h('span', { className: 'home-turn-map', 'aria-hidden': true }, bars.map((width, key) =>
            h('span', { key, style: { width: `${width}%` } }))),
          h('span', { className: 'home-turn-label' }, h('strong', null, `${t('turn')} #${row.turn}`),
            (row.prompt || row.response || t('noExcerpt')).slice(0, 100))),
        h('small', null, t('prompt')), h('pre', null, row.prompt || t('noExcerpt')),
        h('small', null, t('reply')), h('pre', null, row.response || t('noExcerpt')))),
      more && h('button', { type: 'button', onClick: () => setLimit(view.limit = limit + 24) }, t('showMore'), ` (${rows.length}/${count})`));
  }

  function Sheet({ page }) {
    const rows = page.rows.map((cells, i) => h('tr', { key: i },
      cells.map((cell, j) => h('td', { key: j, title: cell.formula ? `${t('formula')}: ${cell.formula}` : cell.address },
        h('small', null, cell.address), cell.value))));
    return h('div', { className: 'home-sheet', role: 'region', tabIndex: 0, 'aria-label': page.title },
      h('table', { 'aria-label': page.title }, h('tbody', null, rows)));
  }

  function Office({ preview }) {
    const [index, select] = React.useState(0);
    const { pages, truncated, description } = officeSummary(preview, t), page = pages[index];
    return h(React.Fragment, null, h('p', null, description, truncated && ` ${t('truncated')}`),
      pages.length > 1 && row(h('select', { value: index, 'aria-label': t('section'), onChange: e => select(Number(e.target.value)) },
        pages.map(({ title }, i) => h('option', { value: i, key: i }, title))), h('small', null, `${index + 1} / ${pages.length}`)),
      pages.length === 1 && h('strong', null, page.title),
      page?.rows?.length ? h(Sheet, { key: index, page }) : h('pre', { key: index }, page?.text || t('noText')));
  }

  // Only blobs prepared by the existing bounded reader. No URL survives a
  // document or page change; media unmounts rather than playing off-screen.
  function Preview({ preview }) {
    const { kind, file, blob } = preview;
    const media = React.useRef(null);
    const [url, setUrl] = React.useState(''), [failed, fail] = React.useState(false);
    React.useLayoutEffect(() => {
      const player = media.current;
      return () => player?.pause();
    }, [url]);
    React.useEffect(() => {
      const src = previewLink(blob ?? file);
      setUrl(src);
      if (src) return () => URL.revokeObjectURL(src);
    }, [preview]);
    return h('section', { 'aria-label': t('preview') },
      row(h('strong', { className: 'home-grow' }, file.name), h('small', null, t('preview')),
        url && h('a', { href: url, download: file.name }, t('downloadOriginal'))),
      url === null && h('p', { role: 'alert' }, t('previewUnavailable')),
      failed && h('p', { role: 'alert' }, t('mediaError')),
      kind === 'office' && h(Office, { preview }),
      url && kind === 'image' && h('img', { src: url, alt: file.name, onError: () => fail(true) }),
      url && ['audio', 'video'].includes(kind) && h(kind, { ref: media, src: url, controls: true, preload: 'metadata',
        'aria-label': file.name, onError: () => fail(true) }));
  }

  function DocumentOption({ tab }) {
    const dirty = React.useSyncExternalStore(tab.doc.subscribe, () => tab.doc.getSnapshot().dirty);
    return h('option', { value: tab.id }, `${tab.id} · ${t(dirty ? 'changed' : 'draft')} · ${tab.label}`);
  }

  function Desk({ sessionId, view }) {
    const picker = React.useRef(null), folder = React.useRef(null), lifetime = React.useRef(null);
    const fileButton = React.useRef(null), folderButton = React.useRef(null), documentsList = React.useRef(null);
    const [filter, setFilter] = React.useState(view.filter), [files, setFiles] = React.useState(view.files);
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
      catch (e) { if (!signal.aborted) setError(readFailure(e, file)); }
      finally { if (!signal.aborted) setBusy(false); }
    }
    function choose(chosen) {
      if (chosen.length > 10000) { setError('folderLimit'); return; }
      setFiles(view.files = Array.from(chosen)); setFilter(view.filter = ''); setError('');
    }
    const { rows, count } = React.useMemo(() => folderResults(files, filter), [files, filter]);
    const otherEdits = shelf.tabs.filter(item => item !== tab && item.doc?.getSnapshot().dirty).length;
    return h('section', { 'aria-busy': busy, 'aria-label': t('desk') },
      row(h('button', { ref: fileButton, type: 'button', disabled: busy, className: 'home-accent', onClick: () => picker.current.click() }, t('file')),
        h('input', { ref: picker, hidden: true, type: 'file', onChange: e => { open(e.target.files[0]); e.target.value = ''; } }),
        h('button', { ref: folderButton, type: 'button', disabled: busy, onClick: () => folder.current.click() }, t('folder')),
        h('input', { ref: folder, hidden: true, type: 'file', webkitdirectory: '', multiple: true, onChange: e => {
          choose(e.target.files); e.target.value = '';
        } }),
        h('button', { type: 'button', disabled: busy, onClick: () => open(new File([], `${t('note')} ${shelf.tabs.length + 1}`)) }, t('newNote'))),
      h('p', null, t('privacy')),
      !!files.length && h('div', { className: 'home-divider' },
        row(h('input', { type: 'search', value: filter, autoComplete: 'off', spellCheck: false, placeholder: t('choose'), 'aria-label': t('choose'), onChange: e => setFilter(view.filter = e.target.value) }),
          h('select', { value: '', disabled: busy || !count, 'aria-label': t('chooseFile'), onChange: e => open(rows[Number(e.target.value)]) },
            h('option', { value: '', disabled: true }, t('chooseFile')),
            rows.map((file, i) => h('option', { value: String(i), key: file.webkitRelativePath }, file.webkitRelativePath))),
          h('button', { type: 'button', disabled: busy, onClick: () => { choose([]); folderButton.current.focus(); } }, t('clearFolder'))),
        h('p', { role: 'status' }, count ? `${t('matches')} ${count} / ${files.length}` : t('noMatch'), count > rows.length && ` · ${t('firstFiles')}`)),
      busy && h('progress', { 'aria-label': t('loading') }), error && h('p', { role: 'alert' }, t(error)),
      !tab ? h('div', { className: 'home-empty' }, h('strong', null, t('emptyDesk')), h('p', null, t('fileLimit')))
        : h('div', { className: 'home-divider' },
          row(h('small', null, `${t('opened')} ${shelf.tabs.length}`, otherEdits ? ` · ${t('otherEdits')} ${otherEdits}` : ''),
            h('select', { ref: documentsList, value: tab.id, title: tab.label, 'aria-label': t('openItem'), onChange: e => {
              shelf.selected = shelf.tabs.find(item => item.id === Number(e.target.value)); render();
            } }, shelf.tabs.map(item => item.doc ? h(DocumentOption, { key: item.id, tab: item })
              : h('option', { value: item.id, key: item.id }, `${item.id} · ${t('preview')} · ${item.label}`))),
            h('button', { type: 'button', disabled: busy, 'aria-label': `${t('discard')} ${tab.label}`, onClick: async () => {
              if (!await documents.remove(sessionId, tab, () => window.confirm(t('confirm')))) return;
              render();
              (shelf.selected ? documentsList : fileButton).current?.focus();
            } }, t('discard'))),
          tab.doc ? h(Editor, { key: tab.id, tab, queries: view.queries }) : h(Preview, { key: tab.id, preview: tab.preview })));
  }

  function Panel({ sessionId, useChat, close }) {
    const dialog = React.useRef(null), [page, setPage] = React.useState('desk');
    // Preserve searches for one opening only, never on the session shelf.
    const [view] = React.useState(() => ({ files: [], filter: '', turnFilter: '', limit: 24, queries: new WeakMap() }));
    React.useLayoutEffect(() => {
      const node = dialog.current, opener = node.ownerDocument.activeElement;
      node.showModal();
      return () => {
        node.close();
        if (opener?.isConnected && node.ownerDocument.activeElement === node.ownerDocument.body) opener.focus({ preventScroll: true });
      };
    }, []);
    return h('dialog', { ref: dialog, className: 'ds-home-c', 'aria-label': t('companion'),
      onCancel: e => { e.preventDefault(); close(); }, onKeyDown: e => e.stopPropagation() },
      h('style', null, css),
      h('header', { className: 'home-head' },
        row(h('strong', { className: 'home-grow' }, `DSHOME · ${t('toolkit')}`), h('button', { type: 'button', onClick: close }, t('close'))),
        h('div', { className: 'home-row', role: 'group', 'aria-label': t('toolkit') }, ['desk', ...(useChat ? ['turns'] : []), 'notices'].map(id =>
          h('button', { key: id, type: 'button', 'aria-pressed': page === id, onClick: () => setPage(id) }, t(id))))),
      h('div', { className: 'home-body' }, page === 'desk' ? h(Desk, { sessionId, view }) : page === 'turns' ? h(Turns, { useChat, view }) : h(Settings)));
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
      'aria-haspopup': 'dialog', onClick: e => { e.currentTarget.focus({ preventScroll: true }); onClick(e); }, 'data-notice': !!notice },
      h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinejoin: 'round', strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M3 10 12 3l9 7M5 9v11h14V9M9 12h6m-6 4h4' })),
      h('span', { className: 'dswh-companion-label' }, t('toolkit')),
      notice && h('span', { role: 'status' }, notice));
  }
  const id = 'dshome-plugin.companion';
  ctx.effect(function* () {
    const name = 'settings.section';
    yield ctx.slots.inject(name, () => ctx.slots.register({ name, id, order: 90, label: () => `DSHOME · ${t('notices')}` }, Settings));
  }, 'dshome: local companion and notification preferences');
  return { Action, Panel, useNotice, hasUnsaved: documents.hasUnsaved, dispose() { documents.dispose(); return alerts.dispose(); } };
}
