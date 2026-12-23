import { controls, style } from './ui.mjs';
import { authoring } from './authoring.mjs';
import { preview } from './preview.mjs';
import { translator } from './locale.mjs';
import { studioSession, isDirty } from './session.mjs';
export { disposeStudio } from './session.mjs';
export { studioZh, studioEn } from './locale.mjs';

const names = { create: 'Create', upgrade: 'Upgrade', import: 'Import', manual: 'Blank', compose: 'Compose', desk: 'Loading' };
function title(tab, t) {
  const { board, job, page } = tab.read();
  return board ? [board.name, board.project].filter(Boolean).join(' · ') : job?.draft?.definition?.name || t(names[page] || 'Session');
}
export function createStudio(React) {
  const ui = controls(React);
  const { h, btn, row, stack, heading, note, box, input, progress } = ui;
  const { pages, NewMenu } = authoring(React, ui);
  const { Job, Desk, History } = preview(React, ui);
  const components = { ...pages, desk: Desk, history: History };
  function issue(e, t) {
    if (!e) return null;
    return h('div', { role: 'alert', className: 'wsc-alert' }, e.message || (['DISCONNECTED','STALE','NO_RECEIPT','Expired'].includes(e.code) ? t(e.code) : t('FailedAction')));
  }
  function Library({ x }) {
    const { boards, t, session, snap } = x;
    const [query, search] = React.useState('');
    const found = boards.filter(b => `${b.name} ${b.project || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
    return h('section', { className: 'wsc-library', hidden: !!snap.active, 'aria-label': t('Library') },
      stack(box('hero', heading(t(boards.length ? 'Library' : 'Empty')), note(t('LibraryHint')), h(NewMenu, { x })),
        row(input(query, search, { type: 'search', placeholder: t('Search'), 'aria-label': t('Search') }),
          btn(t('Reload'), session.reload, snap.loading)), snap.loading && progress(t('Loading')),
        issue(snap.issue, t), boards.length > 0 && !found.length && note(t('NoMatch')),
        box('cards', found.map(b => btn(h(React.Fragment, null, h('b', null, b.name), h('small', null, `${b.project || t('Unbound')} · v${b.revision}`)),
          () => session.open('desk', { id: b.id }), false, 'cover', { key: b.id })))));
  }
  function ExitGuard({ pending, cancel, t }) {
    const ref = React.useRef(null);
    React.useLayoutEffect(() => { ref.current?.focus(); }, [pending]);
    return h('div', { className: 'wsc-confirm', role: 'group', 'aria-label': t(pending.label),
      onKeyDown: e => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } } },
    note(t(pending.hint || 'DiscardHint')), btn(t('Keep'), cancel, false, '', { ref }),
    btn(t(pending.label), () => { cancel(); pending.action(); }, false, 'danger'));
  }
  function Panel({ shared, tab }) {
    const { t, snap, active } = shared;
    const s = React.useSyncExternalStore(tab.subscribe, tab.read);
    const shown = snap.active === tab.key || snap.beside === tab.key;
    const visible = active && shown;
    const view = React.useRef(null);
    const valid = React.useCallback(value => {
      const current = tab.read();
      if (current.instance === s.instance && current.valid !== value) tab.set({ valid: value });
    }, [tab, s.instance]);
    const x = { ...shared, tab, active: visible, s, validity: valid,
      ask: (label, action, hint) => tab.set({ guard: { label, action, hint } }) };
    const goBack = () => isDirty(s) ? x.ask('Discard', tab.reset) : tab.reset();
    const Component = s.job ? Job : components[s.page];
    const showStop = ['start', 'refresh', 'revise', 'bind'].includes(s.busy);
    const busy = !!s.busy && s.busy !== 'preflight'; // The optional check has its own inline cancel action.
    const cancel = () => tab.set({ guard: null });
    React.useLayoutEffect(() => {
      if (!visible || !view.current) return;
      const node = view.current;
      if (s.issue || s.pending || s.job || s.page !== 'desk') node.scrollTop = 0;
      if (node.ownerDocument.activeElement === node.ownerDocument.body) {
        const focus = node.querySelector('[data-whale-focus="studio-request"]') || node;
        focus.focus({ preventScroll: true });
      }
    }, [s.page, !!s.issue, s.job?.status, visible, !!s.pending, !!s.amendment]);
    return h('section', { ref: view, tabIndex: -1, className: 'wsc-panel', hidden: !shown,
      'aria-label': title(tab, t), onKeyDown: e => {
        if (e.defaultPrevented || e.nativeEvent?.isComposing || s.guard || s.pending || s.busy) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && s.page === 'desk') {
          e.preventDefault(); e.stopPropagation(); tab.edit();
        }
      } },
    s.guard && h(ExitGuard, { pending: s.guard, cancel, t }),
    issue(s.issue, t), s.notice && h('div', { role: 'status', className: 'wsc-status' }, t(s.notice)),
    s.pending && !s.busy && box('alert', note(t('Uncertain')), h('code', null, s.pending), btn(t('Verify'), tab.verify),
      s.checked && btn(t('Abandon'), tab.abandonReceipt, false, 'danger')),
    busy && box('status', progress(t('Waiting')),
      ['stop','stopping'].includes(s.busy) && t('Stopping'), showStop && btn(t('Stop'), tab.stop, false, 'danger')),
    h('div', { className: 'wsc-content', inert: !!(s.pending || busy || s.guard), 'aria-busy': busy },
      !s.job && s.page !== 'desk' && row(btn('← ' + t(s.board ? 'Back' : 'Cancel'), goBack, !!s.busy, 'plain'),
        !s.board && !s.checking && h(NewMenu, { x })),
      Component && h(Component, { x })));
  }
  return function Studio({ api, state, active = true, locale = 'zh', onCatalog, flushLegacy, navigationKey, initialMode = 'home',
    initialBoardId, legacyBoardId, reloadEpoch = 0 }) {
    const session = studioSession(api);
    const snap = React.useSyncExternalStore(session.subscribe, session.read);
    const t = translator(api, locale);
    const callback = React.useRef(onCatalog);
    const current = snap.tabs.find(tab => tab.key === snap.active);
    const boardId = current?.read().board?.id;
    const opened = JSON.stringify(snap.tabs.map(tab => tab.read().board?.id).filter(Boolean));
    React.useLayoutEffect(() => { callback.current = onCatalog; });
    React.useLayoutEffect(() => { session.connect(); }, [session]);
    React.useLayoutEffect(() => {
      if (active) session.navigate({ navigationKey: navigationKey ?? 0, initialMode, initialBoardId, legacyBoardId });
    }, [active, navigationKey, initialMode, initialBoardId, legacyBoardId, session]);
    React.useEffect(() => {
      if (reloadEpoch) void session.reload();
    }, [session, reloadEpoch]);
    React.useEffect(() => {
      callback.current?.(snap.boards.map(({ id, name, project, revision }) => ({ id, name, project, revision })), boardId, JSON.parse(opened));
    }, [snap.boards, boardId, opened]);
    const x = { session, api, snap, boards: snap.boards, t, state, locale, active, flushLegacy };
    const close = tab => {
      if (isDirty(tab.read())) { session.select(tab); tab.set({ guard: { label: 'Close', action: tab.close } }); }
      else tab.close();
    };
    return h('section', { className: 'wsc-root', 'aria-label': t('Title'), hidden: !active }, h('style', null, style),
      h('nav', { className: 'wsc-tabs', 'aria-label': t('Tabs') },
        btn(t('Library'), () => session.select(null), false, '', { 'aria-pressed': !current }),
        current && snap.tabs.length > 1 && ui.select(snap.beside || '', [['', t(snap.beside ? 'Single' : 'Split')],
          ...snap.tabs.filter(tab => tab !== current).map(tab => [tab.key, title(tab, t)])],
          key => session.compare(snap.tabs.find(tab => tab.key === Number(key))), { 'aria-label': t('Split') }),
        ...snap.tabs.map(tab => {
          const s = tab.read(), label = title(tab, t);
          return h('div', { className: 'wsc-group', key: tab.key },
            btn(`${isDirty(s) ? '• ' : ''}${label}`, () => session.select(tab), false, '', { 'aria-pressed': tab === current, title: label }),
            btn('×', () => close(tab), !!s.pending || !!s.busy || !!s.scenario?.pending, 'plain', { 'aria-label': `${t('Close')} · ${label}` }));
        }), btn('＋', () => session.open('create'), false, 'plain', { title: t('Create'), 'aria-label': t('Create') })),
      h(Library, { x }), h('div', { className: 'wsc-panes', hidden: !current },
        ...snap.tabs.map(tab => h(Panel, { key: tab.key, shared: x, tab }))));
  };
}
