import { createWorkspaceAdapter } from '../adapters/index.mjs';
import { createSessions, isOpen, unsaved } from './model.mjs';
import { encodeLayout, maxWidth, minWidth, presets } from './layout.mjs';
import { controls, download } from './controls.mjs';
import { createEditor } from './editor.mjs';
import { translator } from './locale.mjs';
import { css } from './styles.mjs';

export function createWorkspace({ React, ctx, t }) {
  const { createElement: h, useRef, useState, useLayoutEffect, useSyncExternalStore } = React;
  const { session, hasUnsaved, dispose } = createSessions(id => createWorkspaceAdapter(ctx, id));
  const tr = translator(t);
  const { icon, button } = controls(h, tr);
  const Editor = createEditor(React, tr, { icon, button });
  const openers = new WeakMap();
  const noop = () => () => {};
  const closed = () => false;

  // Only the open/closed boundary invalidates the parent canvas. Keystrokes and
  // document receipts do not re-render the scene or change its lease.
  function useOpen(sessionId) {
    const store = session(sessionId);
    return useSyncExternalStore(store?.subscribe ?? noop, store?.isOpen ?? closed);
  }

  function dismiss(store) {
    store.drawer('');
    openers.get(store)?.focus();
  }

  function Launchers({ store }) {
    const drawer = useSyncExternalStore(store.subscribe, () => store.snapshot().drawer);
    const dirty = useSyncExternalStore(store.subscribe, store.dirty);
    const trigger = useRef(null);
    useLayoutEffect(() => {
      openers.set(store, trigger.current);
      return () => openers.delete(store);
    }, [store]);
    return h('div', { className: 'ws-launchers', role: 'group', 'aria-label': tr('workspace'),
      onKeyDown: e => {
        if (e.key === 'Escape' && drawer) { e.stopPropagation(); e.preventDefault(); dismiss(store); }
      } },
      h('style', null, css),
      button('moreTools', 'more', () => store.drawer(drawer ? '' : 'more'), {
        ref: trigger, 'aria-expanded': !!drawer, title: tr('toolsHint'), 'aria-label': tr('toolsHint') }),
      dirty && h('small', { role: 'status' }, tr('dirty')));
  }

  function Tools({ sessionId }) {
    const store = session(sessionId);
    return store ? h(Launchers, { key: sessionId, store }) : null;
  }

  function Explorer({ state, store, focus, origin }) {
    const { folder, query, results, listing, opening } = state;
    const [limit, setLimit] = useState(100);
    const panel = useRef(null);
    useLayoutEffect(() => { if (focus) panel.current.focus(); }, [focus]);
    const entries = results?.entries ?? folder?.entries ?? [];
    const search = () => { if (query.trim() && !listing) void store.browse('', true); };
    const path = folder?.path || '';
    const parent = path.split('/').slice(0, -1).join('/');
    useLayoutEffect(() => setLimit(100), [folder, results]);
    return h('aside', { ref: panel, tabIndex: -1, className: 'ws-card ws-explorer', 'aria-label': tr('project') },
      h('div', { className: 'ws-row ws-head' }, h('h3', null, tr('project')),
        folder && button('root', 'files', () => store.browse(), { disabled: !!listing }, true),
        folder && button('refresh', 'refresh', () => store.browse(path), { disabled: !!listing }, true),
        button('hideFiles', 'close', () => { store.toggleTree(); openers.get(store)?.focus(); }, {}, true)),
      h('div', { className: 'ws-row ws-filter' },
        h('input', { type: 'search', placeholder: tr('searchHint'), 'aria-label': tr('search'), maxLength: 256,
          autoComplete: 'off', value: query, onChange: event => store.query(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); search(); }
          } }),
        button('search', 'search', search, { disabled: !query.trim() || !!listing }, true)),
      listing && h('div', { className: 'ws-row' }, h('small', { 'aria-live': 'polite' }, tr(listing)),
        button('cancel', 'close', () => store.query(query), {}, true)),
      state.canScan && button('scan', null, () => store.browse('', 'scan')),
      results ? h('div', { className: 'ws-row' }, h('small', null, tr('results'), ` · ${entries.length}`),
        button('back', 'close', () => store.query(''), {}, true))
        : folder && h('div', { className: 'ws-row' },
          button('up', 'up', () => store.browse(parent), { disabled: !path || !!listing }, true),
          h('small', { className: 'ws-ellipsis', dir: 'auto', title: path || folder.root }, path || tr('root'))),
      opening && h('small', { className: 'ws-ellipsis', 'aria-live': 'polite' }, tr('loading'), ' ', opening),
      (results ?? folder)?.truncated && h('small', null, tr('truncated')),
      !results && !folder ? h('div', { className: 'ws-intro' }, h('p', null, tr('browseHint')),
        button('browse', 'files', () => store.browse(), { disabled: !!listing }))
        : h('div', { className: 'ws-entries' },
          !entries.length && h('small', null, tr(results ? 'none' : 'emptyFolder')),
          entries.slice(0, limit).map(entry => {
            const directory = entry.kind === 'directory';
            return h('button', { type: 'button', key: entry.path, title: entry.path, disabled: !!listing,
              'aria-current': state.tabs.some(tab => tab.id === state.selected && tab.path === entry.path) || undefined,
              onClick: event => {
                if (directory) return store.browse(entry.path);
                const source = Symbol();
                origin.current = { source, trigger: event.currentTarget };
                return store.open(entry.path, source);
              } },
            icon(directory ? 'files' : 'file'),
            h('span', { className: 'ws-ellipsis', dir: 'auto' }, results ? entry.path : entry.name));
          }),
          entries.length > limit && button('more', null, () => setLimit(limit + 100))));
  }

  function Layout({ store, value, busy }) {
    const input = useRef(null);
    const change = next => store.layout('set', next);
    const save = event => download(event.currentTarget, 'dshome-layout.json', encodeLayout(value), store.report);
    return h('div', { className: 'ws-drawer', role: 'group', 'aria-label': tr('layout') },
      h('div', { className: 'ws-row' }, h('strong', null, tr('preset')),
        Object.entries(presets).map(([name, preset]) => button(name, null, () => change(preset), {
          key: name, 'aria-pressed': Object.keys(preset).every(k => preset[k] === value[k]) })),
        h('select', { value: value.side, 'aria-label': tr('side'), onChange: event => change({ side: event.target.value }) },
          ['left', 'right', 'hidden'].map(side => h('option', { value: side, key: side }, tr(side)))),
        h('label', { className: 'ws-row' }, h('input', { type: 'checkbox', checked: value.wrap,
          onChange: e => change({ wrap: e.target.checked }) }), tr('wrap')),
        h('label', { className: 'ws-row ws-expand' }, `${tr('width')} ${value.width}%`,
          h('input', { type: 'range', min: minWidth, max: maxWidth, value: value.width, disabled: value.side === 'hidden',
            'aria-label': tr('width'), onChange: e => change({ width: Number(e.target.value) }) }))),
      h('div', { className: 'ws-row' },
        button('saveLayout', 'save', () => store.layout('save'), { disabled: busy, className: 'ws-primary' }),
        button('restore', null, () => store.layout('restore')), button('reset', null, () => store.layout('reset')),
        button('import', null, () => input.current.click(), { disabled: busy }), button('export', 'download', save),
        h('input', { type: 'file', hidden: true, ref: input, accept: '.json,application/json', 'aria-label': tr('import'),
          onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; void store.importLayout(file); } })),
      h('small', null, tr('layoutHint')));
  }

  function Web({ store, busy, onExternal }) {
    const [url, setUrl] = useState('');
    const input = useRef(null);
    useLayoutEffect(() => { input.current.focus(); }, []);
    const open = () => { if (url.trim() && !busy) void store.external('web', url.trim(), onExternal); };
    return h('div', { className: 'ws-drawer ws-row' },
      h('input', { ref: input, type: 'url', className: 'ws-expand', autoComplete: 'off', spellCheck: false,
        placeholder: 'https://', 'aria-label': tr('address'), value: url, onChange: e => setUrl(e.target.value),
        onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); open(); } } }),
      button('webHint', 'web', open, { disabled: !!busy || !url.trim(), className: 'ws-primary' }));
  }

  function Splitter({ value, store }) {
    const drag = useRef(null);
    const sign = value.side === 'right' ? -1 : 1;
    const resize = size => store.layout('set', { width: Math.min(maxWidth, Math.max(minWidth, Math.round(size))) });
    const end = () => { drag.current = null; };
    return h('div', { className: 'ws-splitter', role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
      title: tr('width'), 'aria-label': tr('width'), 'aria-valuemin': minWidth, 'aria-valuemax': maxWidth,
      'aria-valuenow': value.width, 'aria-valuetext': `${value.width}%`, onDoubleClick: () => resize(presets.split.width),
      onKeyDown: e => {
        const width = { ArrowLeft: value.width - sign, ArrowRight: value.width + sign, Home: minWidth, End: maxWidth }[e.key];
        if (width !== undefined) { e.preventDefault(); resize(width); }
      }, onPointerDown: e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, start: value.width, total: e.currentTarget.parentElement.clientWidth };
      }, onPointerMove: e => {
        const move = drag.current;
        if (move?.id === e.pointerId && move.total) resize(move.start + sign * (e.clientX - move.x) * 100 / move.total);
      }, onPointerCancel: end, onPointerUp: end, onLostPointerCapture: end });
  }

  function TrayContent({ store, onExternal }) {
    const state = useSyncExternalStore(store.subscribe, store.snapshot);
    const { drawer, layout, feedback, external, stale } = state;
    const actions = useRef(null);
    useLayoutEffect(() => {
      if (drawer && drawer !== 'web') actions.current?.focus();
    }, [drawer]);
    const busy = state.listing || state.opening || state.importing || external || state.tabs.some(doc => doc.saving || doc.comparing);
    if (!drawer && !feedback && !stale && !busy) return null;
    const dirtyFiles = state.tabs.some(tab => tab.path && unsaved(tab));
    return h('div', { className: 'dshome-ws ws-tray',
      onKeyDown: e => {
        if (e.key !== 'Escape' || !drawer || e.nativeEvent.isComposing) return;
        e.preventDefault(); e.stopPropagation(); dismiss(store);
      } },
      drawer && h('div', { className: 'ws-tray-body', ref: actions, role: 'group', tabIndex: -1,
        'aria-label': tr(drawer === 'more' ? 'moreTools' : drawer) },
        drawer === 'more' && h('div', { className: 'ws-row ws-drawer' },
          button(state.tree ? 'hideFiles' : 'project', 'files', () => {
            if (state.tree) openers.get(store)?.focus();
            return store.toggleTree();
          }, { 'aria-expanded': state.tree }),
          button('newNote', 'note', () => { openers.get(store)?.focus(); store.newNote(); }),
          button('layout', 'layout', () => store.drawer('layout')),
          button('web', 'web', () => store.drawer('web'), { title: tr('webHint') }),
          button('terminalHint', 'terminal', () => store.external('terminal', undefined, onExternal), { disabled: !!external })),
        drawer === 'layout' && h(Layout, { store, value: layout, busy: state.importing }),
        drawer === 'web' && h(Web, { store, busy: external, onExternal }),
        button('closeTools', 'close', () => dismiss(store), {}, true)),
      stale && h('div', { className: 'ws-row ws-message', role: 'alert' },
        tr(dirtyFiles ? 'closeFiles' : 'reconnectHint'), button('reconnect', 'refresh', store.reconnect, { disabled: dirtyFiles || !!busy })),
      feedback && feedback.word !== 'STALE' && h('div', { className: 'ws-row ws-message', role: feedback.error ? 'alert' : 'status' },
        tr(feedback.word), button('dismiss', 'close', () => store.report(''), { className: 'ws-last' }, true)),
      !!busy && h('progress', { 'aria-label': tr('loading') }));
  }

  function Tray({ sessionId, onExternal }) {
    const store = session(sessionId);
    return store ? h(TrayContent, { key: sessionId, store, onExternal }) : null;
  }

  function Modules({ store }) {
    const state = useSyncExternalStore(store.subscribe, store.snapshot);
    const previous = useRef({ focus: state.focus, tree: state.tree });
    const origin = useRef(null);
    useLayoutEffect(() => store.start(), [store]);
    useLayoutEffect(() => {
      previous.current = { focus: state.focus, tree: state.tree };
      if (!state.opening) origin.current = null;
    });
    if (!isOpen(state)) return null;
    const { layout, tree, selected } = state;
    const side = !selected ? 'files' : tree ? layout.side : 'editor';
    return h('section', { className: 'dshome-ws', 'aria-label': tr('workspace') },
      h('div', { className: 'ws-grid', 'data-side': side, style: { '--ws-width': `${layout.width}%` } },
        tree && h(Explorer, { state, store, origin, focus: !previous.current.tree }),
        tree && !!selected && h(Splitter, { value: layout, store }),
        !!selected && h(Editor, { store, state, focus: previous.current.focus === state.focus ? null : state.focus, origin: origin.current })));
  }

  function View({ sessionId, active }) {
    const store = active && session(sessionId);
    return store ? h(Modules, { key: sessionId, store }) : null;
  }
  return { Tools, Tray, View, useOpen, session, hasUnsaved, dispose };
}
