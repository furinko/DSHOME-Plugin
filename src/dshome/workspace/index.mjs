import { createWorkspaceAdapter } from '../adapters/index.mjs';
import { createSessions, isOpen, unsaved } from './model.mjs';
import { effectiveWidth, encodeLayout, formatPercent, presetPressed, presets, widthRange, widthView } from './layout.mjs';
import { composing, controls, download, moveButton } from './controls.mjs';
import { createEditor } from './editor.mjs';
import { translator } from './locale.mjs';
import { css } from './styles.mjs';

export function createWorkspace({ React, ctx, t }) {
  const { createElement: h, useRef, useState, useLayoutEffect, useSyncExternalStore } = React;
  const { session, hasUnsaved, dispose } = createSessions(id => createWorkspaceAdapter(ctx, id));
  const tr = translator(t);
  const { icon, button } = controls(h, tr);
  const Editor = createEditor(React, tr, { icon, button, FileLayout });
  const openers = new WeakMap();
  const noop = () => () => {};
  const closed = () => false;

  // Only the open/closed boundary invalidates the parent canvas. Keystrokes and
  // document receipts do not re-render the scene or change its lease.
  function useOpen(sessionId) {
    const store = session(sessionId);
    return useSyncExternalStore(store?.subscribe ?? noop, store?.isOpen ?? closed);
  }

  function Launchers({ store, onReveal, createRef }) {
    const dirty = useSyncExternalStore(store.subscribe, store.dirty);
    const project = useRef(null);
    useLayoutEffect(() => {
      openers.set(store, { project: project.current, createRef });
      return () => openers.delete(store);
    }, [store, createRef]);
    return h('div', { className: 'ws-launchers', role: 'group', 'aria-label': tr('workspace') },
      h('style', null, css),
      button('project', 'files', () => { onReveal?.(); void store.revealFiles(); }, { ref: project }, 'files'),
      dirty && h('small', { role: 'status', title: tr('dirty') }, h('span', null, tr('dirty'))));
  }

  function Tools({ sessionId, onReveal, createRef }) {
    const store = session(sessionId);
    return store ? h(Launchers, { key: sessionId, store, onReveal, createRef }) : null;
  }

  function Explorer({ state, store, focus, origin }) {
    const { folder, query, results, listing, opening } = state;
    const [limit, setLimit] = useState(100);
    const panel = useRef(null), filter = useRef(null), list = useRef(null);
    useLayoutEffect(() => { if (focus) panel.current.focus(); }, [focus]);
    const entries = results?.entries ?? folder?.entries ?? [];
    const search = () => {
      if (!query.trim() || listing) return;
      filter.current.focus();
      void store.browse('', true);
    };
    const navigate = path => {
      store.cancelOpen();
      panel.current.focus();
      void store.browse(path);
    };
    const path = folder?.path || '';
    const parent = path.split('/').slice(0, -1).join('/');
    useLayoutEffect(() => {
      setLimit(100);
      if (list.current) list.current.scrollTop = 0;
    }, [folder, results]);
    useLayoutEffect(() => {
      if (limit > 100) list.current?.children[limit - 100]?.focus();
    }, [limit]);
    const clear = () => { store.query(''); filter.current.focus(); };
    return h('aside', { ref: panel, tabIndex: -1, className: 'ws-card ws-explorer', 'aria-label': tr('project'),
      onFocusCapture: store.resumeFiles },
      h('div', { className: 'ws-row ws-head' }, h('h3', null, tr('project')),
        folder && button('root', 'files', () => navigate(''), { disabled: !!listing || (!path && !results) }, true),
        folder && button('refresh', 'refresh', () => navigate(path), { disabled: !!listing }, true),
        button('hideFiles', 'close', () => { store.toggleTree(); openers.get(store)?.project.focus(); }, {}, true)),
      h('div', { className: 'ws-row ws-filter' },
        h('input', { type: 'search', ref: filter, placeholder: tr('searchHint'), 'aria-label': tr('search'), maxLength: 256,
          autoComplete: 'off', value: query, onFocus: store.cancelOpen, onChange: event => store.query(event.target.value),
          onKeyDown: event => {
            if (composing(event)) return;
            if (event.key === 'ArrowDown' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
                !listing && entries.length) {
              event.preventDefault(); event.stopPropagation(); list.current?.firstElementChild?.focus();
            }
            if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (!event.repeat) search(); }
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); clear(); }
          } }),
        query && button('clear', 'close', clear, {}, true),
        button('search', 'search', search, { disabled: !query.trim() || !!listing }, true)),
      listing && h('div', { className: 'ws-row' }, h('small', { 'aria-live': 'polite' }, tr(listing)),
        button('cancel', 'close', () => { store.query(query); filter.current.focus(); }, {}, true)),
      state.canScan && button('scan', null, () => store.browse('', 'scan')),
      results ? h('div', { className: 'ws-row' }, h('small', { role: 'status' }, tr('results'), ` · ${entries.length}`),
        button('back', 'files', clear))
        : folder && h('div', { className: 'ws-row' },
          button('up', 'up', () => navigate(parent), { disabled: !path || !!listing }, true),
          h('small', { className: 'ws-location', dir: 'auto', title: path || folder.root }, path || tr('root'))),
      opening && h('div', { className: 'ws-row' },
        h('small', { className: 'ws-location', role: 'status', title: opening }, tr('loading'), ' ', opening),
        button('cancelOpen', 'close', () => { store.cancelOpen(); panel.current.focus(); }, {}, true)),
      (results ?? folder)?.truncated && h('small', null, tr('truncated')),
      !results && !folder ? !listing && h('div', { className: 'ws-intro' }, h('p', null, tr('browseHint')),
        button('browse', 'files', () => navigate('')))
        : h('div', { className: 'ws-entries', ref: list, 'aria-busy': !!listing, onKeyDown: e => moveButton(e, true) },
          !listing && !entries.length && h('small', { role: 'status' }, tr(results ? 'none' : 'emptyFolder')),
          entries.slice(0, limit).map(entry => {
            const directory = entry.kind === 'directory';
            return h('button', { type: 'button', key: entry.path, title: entry.path, disabled: !!listing,
              'aria-current': state.tabs.some(tab => tab.id === state.selected && tab.path === entry.path) || undefined,
              'aria-disabled': opening === entry.path || undefined,
              'aria-label': `${tr(directory ? 'folder' : 'file')} · ${entry.path}`,
              onClick: event => {
                if (store.snapshot().opening === entry.path) return;
                if (directory) return navigate(entry.path);
                const source = Symbol();
                origin.current = { source, trigger: event.currentTarget };
                return store.open(entry.path, source);
              } },
            icon(directory ? 'files' : 'file'),
            h('span', { className: 'ws-entry' }, h('bdi', null, entry.name),
              results && h('small', { dir: 'auto' }, entry.path.split('/').slice(0, -1).join('/') || tr('root'))));
          }),
          entries.length > limit && button('more', null, () => setLimit(limit + 100))));
  }

  function Layout({ store, value, view, busy, fitted }) {
    const input = useRef(null);
    const change = next => store.layout('set', next);
    const save = event => download(event.currentTarget, 'dshome-layout.json', encodeLayout(value), store.report, 'layoutExported');
    return h('div', { className: 'ws-drawer', role: 'group', 'aria-label': tr('layout'), 'aria-busy': busy },
      h('div', { className: 'ws-row' }, h('strong', null, tr('preset')),
        Object.entries(presets).map(([name, preset]) => button(name, null, () => change(preset), {
          key: name, title: tr(`${name}Hint`), 'aria-pressed': presetPressed(preset, value, fitted) }))),
      h('div', { className: 'ws-row' },
        h('label', { className: 'ws-row' }, tr('side'),
          h('select', { value: value.side, onChange: event => change({ side: event.target.value }) },
            ['left', 'right', 'hidden'].map(side => h('option', { value: side, key: side }, tr(side))))),
        h('label', { className: 'ws-row' }, h('input', { type: 'checkbox', checked: value.wrap,
          onChange: e => change({ wrap: e.target.checked }) }), tr('wrap')),
        h('label', { className: 'ws-row ws-expand' }, `${tr('width')} ${formatPercent(view.value)}%`,
          h('input', { type: 'range', min: view.min, max: view.max, step: view.split ? 0.01 : 1, value: view.value,
            disabled: value.side === 'hidden', 'aria-label': tr('width'),
            onChange: e => store.resizeWidth(Number(e.target.value)) }))),
      h('div', { className: 'ws-row' },
        button('saveLayout', 'save', () => store.layout('save'), { disabled: busy, className: 'ws-primary' }),
        button('restore', null, () => store.layout('restore')), button('reset', null, () => store.layout('reset'))),
      h('div', { className: 'ws-row' }, h('small', null, 'JSON'),
        button(busy ? 'importing' : 'import', null, () => input.current.click(), { disabled: busy }),
        button('export', 'download', save, { disabled: busy }),
        h('input', { type: 'file', hidden: true, ref: input, accept: '.json,application/json', 'aria-label': tr('import'),
          onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; void store.importLayout(file); } })),
      h('small', null, tr('layoutHint')));
  }

  function FileLayout({ store, state, children }) {
    const trigger = useRef(null);
    const expanded = state.drawer === 'layout';
    const view = widthView(state.layout, { tree: state.tree, selected: state.selected, stageWidth: state.stageWidth,
      fitted: state.widthFit });
    return h('div', { className: 'ws-layout', onFocusCapture: () => store.resumeDocument(state.selected),
      onKeyDown: e => {
        if (e.key !== 'Escape' || !expanded || composing(e)) return;
        e.preventDefault(); e.stopPropagation(); store.drawer(''); trigger.current.focus();
      } },
      h('div', { className: 'ws-layout-tools' }, children,
        button('layout', 'layout', () => store.drawer('layout'), { ref: trigger, 'aria-expanded': expanded }, true)),
      expanded && h(Layout, { store, value: state.layout, view, busy: state.importing, fitted: state.widthFit }));
  }

  function Splitter({ value, view, store }) {
    const drag = useRef(null);
    const sign = value.side === 'right' ? -1 : 1;
    const end = () => { drag.current = null; };
    return h('div', { className: 'ws-splitter', role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
      title: tr('width'), 'aria-label': tr('width'), 'aria-valuemin': formatPercent(view.min),
      'aria-valuemax': formatPercent(view.max), 'aria-valuenow': formatPercent(view.value),
      'aria-valuetext': `${formatPercent(view.value)}%`,
      onDoubleClick: () => store.layout('set', { width: presets.split.width }),
      onKeyDown: e => {
        const width = { ArrowLeft: view.value - sign, ArrowRight: view.value + sign, Home: view.min, End: view.max }[e.key];
        if (width !== undefined) { e.preventDefault(); store.resizeWidth(width); }
      }, onPointerDown: e => {
        if (e.button !== 0 || !e.isPrimary) return;
        const total = e.currentTarget.parentElement?.getBoundingClientRect().width || 0;
        if (!(total > 0)) return;
        store.measureStage(total);
        const range = widthRange(total);
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, raw: effectiveWidth(view.value, total),
          total, min: range.min, max: range.max };
      }, onPointerMove: e => {
        const move = drag.current;
        if (move?.id !== e.pointerId || !move.total) return;
        const next = move.raw + sign * (e.clientX - move.x) * 100 / move.total;
        move.x = e.clientX;
        move.raw = Math.min(move.max, Math.max(move.min, next));
        store.resizeWidth(move.raw);
      }, onPointerCancel: end, onPointerUp: end, onLostPointerCapture: end });
  }

  function TrayContent({ store }) {
    const state = useSyncExternalStore(store.subscribe, store.snapshot);
    const { feedback, receipt, external, stale } = state;
    const busy = state.listing || state.opening || state.importing || external || state.tabs.some(doc => doc.saving || doc.comparing);
    if (!feedback && !receipt && !stale && !busy) return null;
    const dirtyFiles = state.tabs.some(tab => tab.path && unsaved(tab));
    return h('div', { className: 'dshome-ws ws-tray' },
      stale && h('div', { className: 'ws-row ws-message', role: 'alert' },
        tr(dirtyFiles ? 'closeFiles' : 'reconnectHint'), button('reconnect', 'refresh', store.reconnect, { disabled: dirtyFiles || !!busy })),
      feedback && feedback.word !== 'STALE' && h('div', { className: 'ws-row ws-message', role: feedback.error ? 'alert' : 'status' },
        tr(feedback.word), button('dismiss', 'close', () => store.report(''), { className: 'ws-last' }, true)),
      receipt && h('div', { className: 'ws-row ws-message', role: 'status' },
        tr(receipt), button('dismiss', 'close', store.dismissReceipt, { className: 'ws-last' }, true)),
      !!busy && h('progress', { 'aria-label': tr('loading') }));
  }

  function Tray({ sessionId }) {
    const store = session(sessionId);
    return store ? h(TrayContent, { key: sessionId, store }) : null;
  }

  function Modules({ store }) {
    const state = useSyncExternalStore(store.subscribe, store.snapshot);
    const previous = useRef({ focus: state.focus, tree: state.tree });
    const origin = useRef(null);
    const grid = useRef(null);
    const open = isOpen(state);
    useLayoutEffect(() => store.start(), [store]);
    useLayoutEffect(() => {
      const node = grid.current;
      if (!open || !node) return;
      const measure = () => store.measureStage(node.getBoundingClientRect().width);
      measure();
      if (typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }, [store, open, state.tree, !!state.selected]);
    useLayoutEffect(() => {
      previous.current = { focus: state.focus, tree: state.tree };
      if (!state.opening) origin.current = null;
    });
    if (!open) return null;
    const { layout, tree, selected, pane } = state;
    const view = widthView(layout, { tree, selected, stageWidth: state.stageWidth, fitted: state.widthFit });
    const focus = previous.current.focus === state.focus ? null : state.focus;
    const afterClose = doc => {
      const next = store.snapshot();
      if (next.selected === doc.id) return;
      if (next.selected) store.select(next.selected);
      else if (next.tree) store.revealFiles();
      else {
        const opener = openers.get(store);
        (doc.path ? opener?.project : opener?.createRef.current)?.focus();
      }
    };
    const side = !selected ? 'files' : tree ? layout.side : 'editor';
    return h('section', { className: 'dshome-ws', 'aria-label': tr('workspace') },
      tree && !!selected && h('div', { className: 'ws-switch', role: 'group', 'aria-label': tr('workspace') },
        button('files', 'files', store.revealFiles, { 'aria-pressed': pane === 'files' }),
        button('documents', 'file', () => store.select(selected), { 'aria-pressed': pane === 'editor' })),
      h('div', { ref: grid, className: 'ws-grid', 'data-side': side, 'data-pane': pane,
        style: { '--ws-width': `${formatPercent(view.value)}%` } },
        tree && h(Explorer, { state, store, origin, focus: !previous.current.tree || (focus?.files && focus) }),
        tree && !!selected && h(Splitter, { value: layout, view, store }),
        !!selected && h(Editor, { store, state, focus, afterClose, origin: origin.current })));
  }

  function View({ sessionId, active }) {
    const store = active && session(sessionId);
    return store ? h(Modules, { key: sessionId, store }) : null;
  }
  return { Tools, Tray, View, noteLabel: () => tr('newNote'), useOpen, session, hasUnsaved, dispose };
}
