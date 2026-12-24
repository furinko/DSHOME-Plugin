import { isArchived, previewRevision, readModule, readSource } from '../core/index.mjs';
import { moduleArchiveBlock, modulePurgeBlock, purgeImpact } from '../core/lifecycle.mjs';
import { templates } from '../apps/index.mjs';
import { collectionTemplate } from '../apps/collection.mjs';
import { collectionCommand, createCollection, rawValues } from './collection.mjs';
import { canRetry, createQueue, exportDraft, sameStamp, session } from './drafts.mjs';
import { createDialogs } from './dialogs.mjs';
import { initial, location, move, newModule, projects, readable, sourceFor, split } from './model.mjs';
import { createViews } from './views.mjs';
import { translate, moduleZh, moduleEn } from './locale.mjs';
import { styles } from './styles.mjs';

export { moduleZh, moduleEn };
const weights = { editor: 2.6, chart: 2, nodes: 2.5, cast: 1.3 };
const symbols = { chapters: '☰', editor: '✎', cast: '◎', nodes: '◇', notes: '▤', params: '≡', chart: '↗', custom: '⊞', collection: '▥' };

export function createDesk(React) {
  const { createElement: h, useLayoutEffect, useState, useMemo, useRef } = React;
  const button = (label, icon, onClick, { text, ...props } = {}) => h('button', { type: 'button',
    'aria-label': label, title: label, onClick, ...props }, icon && h('span', { 'aria-hidden': true }, icon), text && label);
  const View = createViews(React, button);
  const { Records, Form } = createCollection(React, button);
  const { Dialog, PurgeConfirm } = createDialogs(React, button);

  function Recovery({ draft, t }) {
    const anchor = useRef(null);
    const text = useMemo(() => exportDraft(draft), [draft, draft.data]);
    useLayoutEffect(() => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
      anchor.current.href = url;
      return () => URL.revokeObjectURL(url);
    }, [text]);
    return h(React.Fragment, null, h('small', null, t(draft.localLimit ? 'reduceHint' : 'recoverHint')),
      h('textarea', { rows: 9, 'aria-label': t('recover'), readOnly: true, value: text, onFocus: e => e.target.select() }),
      h('a', { ref: anchor, download: `whale-${draft.key}-draft.json` }, t('download')));
  }

  function Binding({ project, parent, options, t, bind }) {
    const [mode, setMode] = useState(project === null ? 'inherit' : project === '' ? 'none' : 'fixed');
    const [id, setId] = useState(project ?? '');
    const optionsId = React.useId();
    return h('form', { className: 'whm-form', onSubmit: e => {
      e.preventDefault(); bind(mode === 'inherit' ? null : mode === 'none' ? '' : id.trim());
    } }, h('label', null, t('project'), h('select', { value: mode, onChange: e => setMode(e.target.value) },
      h('option', { value: 'inherit' }, t('inherit'), ' · ', parent || t('none')),
      h('option', { value: 'none' }, t('none')), h('option', { value: 'fixed' }, t('fixed')))),
    mode === 'fixed' && h('label', null, t('projectId'), h('input', { list: optionsId, required: true, value: id,
      onChange: e => setId(e.target.value) }), h('datalist', { id: optionsId }, options.map(p => h('option', { key: p, value: p })))),
    h('button', { type: 'submit', className: 'whm-accent', disabled: mode === 'fixed' && !id.trim() }, t('apply')));
  }

  return function Desk({ state, board, dispatch, api, active, onAssistant, registerFlush, reloadEpoch = 0 }) {
    const t = translate(api);
    const boardId = board.id, modules = board.app.modules;
    const store = session(api, boardId);
    const [, refresh] = React.useReducer(n => n + 1, 0);
    const [dialog, show] = useState(null), [error, setError] = useState('');
    const [preview, resize] = useState(null), [columns, setColumns] = useState(1);
    const [busy, setBusy] = useState(false), [drop, setDrop] = useState(null);
    const grid = useRef(null), dragging = useRef(null), sizing = useRef(null), live = useRef({ state, dispatch });
    const queue = useMemo(() => createQueue({ boardId, store,
      read: (key, s = live.current.state) => readModule(s, boardId, key),
      send: async cmd => {
        const next = await live.current.dispatch(cmd);
        if (next.revision > live.current.state.revision) live.current.state = next;
        return next;
      }, changed: () => store.refresh?.(), mark: dirty => api.setDirty?.(`modules:${boardId}`, dirty),
    }), [boardId, store, api]);
    useLayoutEffect(() => {
      live.current.dispatch = dispatch;
      if (live.current.state.revision <= state.revision) live.current.state = state;
    }, [state, dispatch]);
    useLayoutEffect(() => {
      store.refresh = refresh;
      queue.resume();
      const el = grid.current;
      el.scrollTop = store.scroll;
      const observe = new ResizeObserver(() => {
        if (el.clientWidth) setColumns(el.clientWidth >= 870 ? 3 : el.clientWidth >= 550 ? 2 : 1);
      });
      observe.observe(el);
      return () => { observe.disconnect(); queue.pause(); if (store.refresh === refresh) delete store.refresh; };
    }, [store, queue]);
    useLayoutEffect(() => registerFlush?.(boardId, async () => {
      if (store.form) throw Error(translate(api)('recordDirty'));
      await queue.flush();
    }), [registerFlush, boardId, queue, store, api]);
    useLayoutEffect(() => {
      if (reloadEpoch !== store.generation) { store.generation = reloadEpoch; refresh(); }
    }, [reloadEpoch, store]);
    useLayoutEffect(() => {
      if (!active) {
        show(null);
        if (store.drafts.size) queue.flush().catch(() => {});
      } else grid.current.scrollTop = store.scroll;
    }, [active, store, queue]);

    const snapshots = new Map(modules.map(m => [m.key, readModule(state, boardId, m.key)]));
    const space = state.spaces.find(s => s.id === board.spaceId);
    const project = board.project ?? space?.project ?? '';
    const focus = modules.find(m => m.key === store.focus);
    const close = () => show(null);
    const ask = (prompt, run, danger = true) => show({ kind: 'confirm', prompt, run, danger });
    const modal = (kind, module) => show({ kind, module });
    const report = e => setError(e.message || String(e));
    const frozen = isArchived(state, board);
    const dirtyNow = () => !!store.form || store.drafts.size > 0 || !!store.saving || !!api.isDirty?.(`modules:${boardId}`);
    const blockText = block => {
      if (!block) return '';
      if (block.code === 'dirty') return t('dirtyBlocked');
      if (block.code === 'source') return `${t('sourceBlocked')} ${block.key}`;
      return t(block.code === 'boardArchived' ? 'archivedBlocked' : block.code === 'last' ? 'lastBlocked' :
        block.code === 'limit' ? 'limitBlocked' : block.code === 'dependency' ? 'dependencyBlocked' : 'missingBlocked');
    };
    const withDirty = block => block || (dirtyNow() ? { code: 'dirty' } : null);
    function editRecord(form) {
      store.form = form;
      api.setDirty?.(`record:${boardId}`, !!form);
      store.refresh?.();
    }
    async function submitRecord(m, guard, action, form = null) {
      if (busy || store.recordBusy) return;
      store.recordBusy = true;
      setBusy(true); setError('');
      try {
        const current = readModule(live.current.state, boardId, m.key);
        const cmd = collectionCommand(boardId, m, guard, current, action);
        await dispatch(cmd);
        if (form) editRecord(null);
      } catch (e) {
        if (form) editRecord({ ...form, issue: e.message || String(e) });
        else report(e);
      } finally { store.recordBusy = false; setBusy(false); store.refresh?.(); }
    }
    async function afterSave(action) {
      if (busy) return;
      close(); setBusy(true); setError('');
      try { await queue.flush(); await action(); } catch (e) { report(e); } finally { setBusy(false); }
    }
    // Lifecycle actions never auto-save or discard drafts. Callers have
    // already checked the read-only dirty guard; a failure leaves the draft
    // and reports through the desk alert/notice.
    async function direct(command, keepDialog = false) {
      if (busy) return;
      if (!keepDialog) close();
      setBusy(true); setError('');
      try {
        const next = await dispatch(command);
        if (next?.revision > live.current.state.revision) live.current.state = next;
        close();
        store.refresh?.();
      } catch (e) {
        if (keepDialog) close();
        report(e);
      } finally { setBusy(false); store.refresh?.(); }
    }
    const command = cmd => afterSave(() => dispatch({ ...cmd, boardId }));
    const revise = list => command({ type: 'revise', app: { ...board.app, modules: list } });
    const reorder = (from, to) => {
      if (from !== to && to >= 0 && to < modules.length) revise(move(modules, from, to));
    };
    const toggle = key => { store.focus = store.focus === key ? null : key; refresh(); };
    const bind = (m, value) => command({ type: 'bind', ...(m ? { key: m.key } : {}), project: value });
    const prefs = widths => command({ type: 'prefs', prefs: { widths } });
    const base = Object.fromEntries(modules.map(m => {
      const w = board.prefs.widths?.[m.key];
      return [m.key, Number.isFinite(w) && w > 0 && w < 100 ? w : weights[m.kind] || 1];
    }));
    const widths = preview || base;
    function divider(i) {
      const a = modules[i].key, b = modules[i + 1].key;
      const adjust = (delta, span) => {
        const [left, right] = split(base[a], base[b], delta, span);
        return { ...base, [a]: left, [b]: right };
      };
      return h('div', { className: 'whm-split', key: `:${a}`, role: 'separator', 'aria-orientation': 'vertical', tabIndex: 0,
        'aria-label': t('split'), title: t('split'), 'aria-valuenow': Math.round(100 * widths[a] / (widths[a] + widths[b])),
        onDoubleClick: () => prefs({}), onKeyDown: e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); prefs(adjust(e.key === 'ArrowLeft' ? -1 : 1, 20)); }
        }, onPointerDown: e => {
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          sizing.current = { start: e.clientX, span: el.previousElementSibling.clientWidth + el.nextElementSibling.clientWidth };
        }, onPointerMove: e => {
          const d = sizing.current;
          if (d && e.currentTarget.hasPointerCapture(e.pointerId)) resize(adjust(e.clientX - d.start, d.span));
        }, onPointerUp: e => {
          const d = sizing.current;
          if (d && Math.abs(e.clientX - d.start) > 2) prefs(adjust(e.clientX - d.start, d.span));
        }, onLostPointerCapture: () => { sizing.current = null; resize(null); } });
    }
    function panel(m, i) {
      const own = snapshots.get(m.key);
      const source = sourceFor(m, modules, snapshots);
      const snapshot = !source ? null : source === m ? own : readSource(state, boardId, m.key);
      const id = snapshot && location(boardId, snapshot);
      const draft = store.drafts.get(id);
      const data = source && (draft?.data ?? snapshot.data ?? initial(source.kind));
      const instance = board.instances.find(v => v.key === m.key);
      const change = next => queue.stage(source.key, snapshot, next, source !== m ? {
        key: m.key, instanceId: own.instanceId, epoch: own.epoch,
      } : null);
      const path = JSON.stringify([m.key, own.instanceId, own.project, source?.key, snapshot?.instanceId]);
      const title = `${m.title} · ${own.project || t('none')}`;
      const grip = button(t('arrange'), '⠿', () => modal('settings', m), { draggable: true, className: 'whm-grip',
        onDragStart: e => { dragging.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-whale-module', String(i)); },
        onDragEnd: () => { dragging.current = null; setDrop(null); }, onKeyDown: e => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault(); reorder(i, i + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1));
        } });
      return h('section', { className: 'whm-card', key: m.key, hidden: !!focus && focus !== m, 'aria-label': title,
        style: { flexGrow: widths[m.key] }, 'data-drop': drop === i,
        onDragOver: e => { if (dragging.current !== null) { e.preventDefault(); setDrop(i); } },
        onDrop: e => { if (dragging.current !== null) { e.preventDefault(); reorder(dragging.current, i); dragging.current = null; setDrop(null); } } },
      h('div', { className: 'whm-head' }, grip, h('span', { 'aria-hidden': true }, symbols[m.kind]),
        h('strong', { title }, m.title), instance.project !== null && button(`${t('fixed')} · ${own.project || t('none')}`, '●', () => modal('settings', m), { className: 'whm-pin' }),
        button(`${t(m.config?.source ? 'linkedHelp' : 'help')} · ${source?.title || m.title}`, '✧', () => afterSave(() => onAssistant(source.key)), { disabled: !source }),
        button(t(focus ? 'exit' : 'focus'), focus ? '↙' : '⛶', () => toggle(m.key)),
        button(`${t('settings')} · ${m.title}`, '•••', () => modal('settings', m))),
      h('div', { className: 'whm-body', key: path }, !source ? h('div', { className: 'whm-empty' },
        h('p', { role: 'alert' }, t('mismatch')), button(t('settings'), '', () => modal('settings', m), { text: true })) :
        !readable(source, data) ? h('p', { className: 'whm-help', role: 'alert' }, t('unreadable')) :
        m.kind === 'collection' ? h(Records, { module: m, data, t, ask,
          submit: action => submitRecord(m, own, action),
          open: record => editRecord({ module: m, guard: own, id: record?.id, values: rawValues(m.config, record?.values ?? {}) }),
        }) : h(View, { module: m, title: board.name, data, change, store, path, t, ask })));
    }
    function add(kind, config) {
      const list = [...modules];
      const dependency = { chart: 'params', editor: 'chapters' }[kind];
      if (dependency) {
        const candidates = modules.filter(m => m.kind === dependency && snapshots.get(m.key).project === project);
        let source = candidates.length === 1 ? candidates[0] : null;
        if (!source && kind === 'chart') {
          source = newModule(board, dependency, t(dependency)); list.push(source);
        }
        if (source) config = { source: source.key };
      }
      store.focus = null;
      revise([...list, newModule(board, kind, t(kind), config)]);
    }
    function menu(m) {
      const i = modules.indexOf(m);
      const dependents = modules.some(item => item.config?.source === m.key);
      const sourceKind = { editor: 'chapters', chart: 'params' }[m.kind];
      const instance = board.instances.find(v => v.key === m.key);
      const archiveBlock = withDirty(moduleArchiveBlock(state, board, m.key));
      const purgeBlock = withDirty(modulePurgeBlock(state, board, m.key));
      const archiveReason = blockText(archiveBlock), purgeReason = blockText(purgeBlock);
      return h(React.Fragment, null, h(Binding, { project: instance.project, parent: project, options: projects(state), t, bind: p => bind(m, p) }),
        sourceKind && h('label', null, t('source'), h('select', { value: m.config?.source || '', onChange: e => {
          const next = { ...m };
          if (e.target.value) next.config = { source: e.target.value }; else delete next.config;
          const list = modules.map(item => item === m ? next : item);
          if (previewRevision(board, { ...board.app, modules: list }).resetKeys.length) ask(t('sourceReset'), () => revise(list));
          else revise(list);
        } }, m.kind === 'editor' && h('option', { value: '' }, t('independent')),
        modules.filter(item => item.kind === sourceKind).map(item => h('option', { key: item.key, value: item.key },
          `${item.title} · ${item.key} · ${snapshots.get(item.key).project || t('none')}`))), h('small', null, t('linkHint'))),
        h('div', { className: 'whm-actions' }, button(t('previous'), '‹', () => reorder(i, i - 1), { text: true, disabled: !i }),
          button(t('next'), '›', () => reorder(i, i + 1), { text: true, disabled: i === modules.length - 1 })),
        dependents && h('small', null, t('required')),
        h('div', { className: 'whm-actions' },
          button(t('archiveModule'), '−', () => {
            if (archiveBlock) return;
            ask(t('archiveModuleHint'), () => direct({ type: 'archiveModule', boardId, key: m.key, value: true }), false);
          }, { text: true, disabled: !!archiveBlock, title: archiveReason || undefined }),
          button(t('purgeModule'), '×', () => {
            if (purgeBlock) return;
            show({ kind: 'purge', module: m, acknowledged: false });
          }, { text: true, className: 'whm-danger', disabled: !!purgeBlock, title: purgeReason || undefined })),
        archiveReason && h('small', { role: 'note' }, archiveReason),
        purgeReason && purgeReason !== archiveReason && h('small', { role: 'note' }, purgeReason));
    }
    function popup() {
      if (!active) return null;
      if (store.form) {
        const draft = store.form;
        const cancel = () => { if (!busy && !store.recordBusy) editRecord(null); };
        return h(Dialog, { key: 'record', title: t(draft.id ? 'recordEdit' : 'recordAdd'), close: cancel, t },
          h(Form, { draft, t, busy: busy || store.recordBusy, close: cancel, edit: editRecord,
            stale: !sameStamp(draft.guard, snapshots.get(draft.module.key)),
            submit: action => submitRecord(draft.module, draft.guard, action, draft) }));
      }
      if (!dialog) return null;
      const { kind, module, prompt, run } = dialog;
      const current = modules.find(v => v.key === module?.key);
      let content;
      if (kind === 'recover' && store.drafts.has(dialog.id)) content = h(Recovery, { draft: store.drafts.get(dialog.id), t });
      if (kind === 'settings' && current) content = menu(current);
      if (kind === 'boardProject') content = h(Binding, { project: board.project, parent: space?.project, options: projects(state), t, bind: p => bind(null, p) });
      if (kind === 'confirm') content = h(React.Fragment, null, h('p', null, prompt), h('div', { className: 'whm-actions' },
        button(t('cancel'), '', close, { text: true, disabled: busy }),
        button(t('confirm'), '', () => { if (!busy) { close(); run(); } }, { text: true, disabled: busy,
          className: dialog.danger === false ? 'whm-accent' : 'whm-danger' })));
      if (kind === 'purge' && current) {
        const impact = purgeImpact(state, { kind: 'module', boardId, key: current.key });
        const body = t('purgeBody').replace('{T}', current.title)
          .replace('{P}', String(impact ? impact.instances : t('all'))).replace('{H}', String(impact ? impact.history : t('all')));
        const cancel = () => { if (!busy && !store.recordBusy) close(); };
        const setAcknowledged = value => {
          if (!busy && !store.recordBusy) show({ ...dialog, acknowledged: !!value });
        };
        return h(Dialog, { key: `purge:${current.key}`, title: `${t('purgeTitle')} · ${current.title}`, close: cancel, t,
          describedBy: 'whm-purge-body', alert: true, closeDisabled: busy || store.recordBusy },
        h(PurgeConfirm, { body, busy: busy || store.recordBusy, cancel, acknowledged: !!dialog.acknowledged, setAcknowledged,
          confirm: () => { if (!busy && !store.recordBusy) direct({ type: 'purge', target: { kind: 'module', boardId, key: current.key } }, true); },
          t }));
      }
      if (kind === 'add') content = h(React.Fragment, null, h('small', null, t('addHint')),
        Object.keys(symbols).filter(k => !['custom', 'collection'].includes(k)).map(k => button(t(k), symbols[k], () => add(k), { key: k, text: true })),
        [...templates(), collectionTemplate()].flatMap(app => app.modules.filter(m => ['custom', 'collection'].includes(m.kind)).map(m => button(m.title, symbols[m.kind],
          () => add(m.kind, m.config), { key: m.key, text: true }))));
      if (!content) return null;
      return h(Dialog, { key: kind, title: current ? `${t(kind)} · ${current.title}` : t(kind), close, t }, content);
    }
    const failed = [...store.drafts.entries()].filter(([, d]) => d.error);
    const cards = [];
    modules.forEach((m, i) => {
      if (!focus && i && i % columns === 0) cards.push(h('div', { key: `/${i}`, className: 'whm-break' }));
      else if (!focus && i) cards.push(divider(i - 1));
      cards.push(panel(m, i));
    });
    return h('div', { className: 'whm-desk', onKeyDown: e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !dialog && focus) { e.stopPropagation(); toggle(focus.key); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); queue.flush().catch(report); }
    } }, h('style', null, styles),
    h('div', { className: 'whm-bar' }, button(`${t('boardProject')} · ${board.project === null ? t('inherit') + ' · ' : ''}${project || t('none')}`, '◈',
      () => modal('boardProject'), { text: true, className: 'whm-project' }),
    h('small', { role: 'status' }, t(store.saving ? 'saving' : store.drafts.size ? 'pending' : 'saved')),
    store.drafts.size > 0 && button(t('save'), '↓', () => queue.flush().catch(report)),
    focus ? button(t('exit'), '↙', () => toggle(focus.key), { text: true }) : button(t('reset'), '↺', () => prefs({})),
    button(t('add'), '+', () => modal('add'), { text: true, disabled: modules.length >= 32 }),
    button(t('assistant'), '✧', () => afterSave(() => onAssistant()), { text: true, className: 'whm-accent' })),
    error && h('div', { className: 'whm-row', role: 'alert' }, error, button(t('close'), '×', () => setError(''))),
    failed.map(([id, d]) => h('div', { key: id, className: 'whm-failure' }, h('span', { role: 'alert' },
      `${d.key} · ${d.guard.project || t('none')} · ${d.error}`),
    button(t('exportDraft'), '↓', () => show({ kind: 'recover', id }), { text: true, className: 'whm-accent' }),
    button(t('retry'), '↺', () => { try { queue.retry(id).catch(report); } catch (e) { report(e); } },
      { text: true, disabled: !canRetry(d, snapshots.get(d.key), store.generation) }),
    button(t('discard'), '−', () => ask(t('discardHint'), () => queue.discard(id)), { text: true }))),
    h('div', { className: 'whm-grid', ref: grid, inert: busy, onScroll: e => { if (active) store.scroll = e.currentTarget.scrollTop; } }, cards), popup());
  };
}
