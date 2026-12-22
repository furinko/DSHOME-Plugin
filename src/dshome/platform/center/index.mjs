import { createDesk } from '../modules/index.mjs';
import { assistantDraft, createAssistant } from '../ai/client.mjs';
import { assistantAvailable, centerSession, boardsFor, recentBoards, findStudioBoards, navigationState } from './session.mjs';
import { translator } from './locale.mjs';
import { createUi, detachFocus, rememberFocus, restoreFocus } from './ui.mjs';
import { createEditors } from './editors.mjs';
import { css } from './style.mjs';

export function createCenter(React, Studio) {
  const Desk = createDesk(React), Assistant = createAssistant(React);
  const ui = createUi(React), editors = createEditors(React, ui);
  const { h, el, button, input, icon, note, row, check, Project, Cover, Mark, Tide, Layer } = ui;
  function Manage({ x, board }) {
    const { t, state, run, session, amend, sheet, finish, show, preview, reload } = x;
    const space = state.spaces.find(s => s.id === board.spaceId);
    const boardId = board.id;
    const act = (command, ids = [boardId]) => run(async () => {
      await session.flush(ids);
      const next = await session.dispatch(command);
      finish(next, false);
    });
    const binding = (item, label, key, where, ids) => {
      const value = Object.hasOwn(sheet, key) ? sheet[key] : item.project;
      return row(h(Project, { label: t(label), t, state, value, change: v => amend({ [key]: v }) }),
        button(t('Save'), () => act({ type: 'bind', ...where, project: value }, ids), '', { disabled: value === ' ' || value === item.project }));
    };
    return el('div', 'stack', h('h3', null, `${board.name} · v${board.version}`), row(
      !board.archived && button(t('Edit'), () => preview(board.app, { type: 'revise', boardId, version: board.version }), 'primary'),
      !board.archived && button(t('Upgrade'), () => x.nav.upgrade(boardId)),
      button(t('SaveAs'), () => preview(board.app, { type: 'saveAs', boardId })),
      button(t('Share'), () => show({ kind: 'Share', boardId })),
      button(t(board.archived ? 'Restore' : 'Archive'), () => act({ type: 'archive', boardId, value: !board.archived }))),
    button(t('Reload'), reload, 'plain'),
    !board.archived && el('div', 'stack', space && binding(space, 'SpaceProject', 'spaceProject', { spaceId: space.id },
      state.boards.filter(b => b.spaceId === space.id).map(b => b.id)),
    binding(board, 'BoardProject', 'project', { boardId }), note(t('ProjectHelp'))),
    h('h3', null, t('History')), note(t('HistoryHelp')), [...board.history].reverse().map(entry => h('details', { key: entry.version },
      h('summary', null, `v${entry.version} · ${entry.app.name}`), h(Cover, { app: entry.app }),
      h('pre', { className: 'whc-code' }, JSON.stringify(entry.app, null, 2)),
      !board.archived && button(t('Rollback'), () => act({ type: 'rollback', boardId, version: entry.version })))));
  }
  function Settings({ x }) {
    const { t, state, sheet, amend, run, session, finish } = x;
    const prefs = sheet.prefs || state.prefs;
    const hidden = Array.isArray(prefs.hidden) ? prefs.hidden : [];
    const projects = Array.isArray(prefs.projects) ? prefs.projects.filter(p => typeof p === 'string') : [];
    const patch = delta => amend({ prefs: { ...prefs, ...delta } });
    return el('div', 'stack', check(t('Startup'), !!prefs.restore, restore => patch({ restore })),
      h('h3', null, t('Sections')), ...['Continue', 'Open', 'Recent', 'Create'].map(k => check(t(k), !hidden.includes(k),
        show => patch({ hidden: show ? hidden.filter(v => v !== k) : [...hidden, k] }))),
      h('h3', null, t('Projects')), note(t('ProjectHelp')), note(t('SavedProjects')), row(input(sheet.name || '', name => amend({ name }), { maxLength: 80, placeholder: t('ProjectName') }),
        button(t('Add'), () => amend({ prefs: { ...prefs, projects: [...new Set([...projects, sheet.name.trim()])] }, name: '' }), '', { disabled: !sheet.name?.trim() })),
      ...projects.map(name => row(name, icon('×', t('Remove'), () => patch({ projects: projects.filter(n => n !== name) })))),
      button(t('Save'), () => run(async () => finish(await session.dispatch({ type: 'prefs', prefs }), false)), 'primary'));
  }
  function studioCards(boards, nav, t, mode) {
    return !!boards.length && el('div', 'stack', h('h2', null, t('Studio')),
      el('div', mode === 'list' ? 'list' : 'cards', boards.map(b => h('article', { key: b.id, className: 'whc-card' },
        button(h(React.Fragment, null, h('b', null, b.name), h('small', null,
          [b.project || t('None'), b.revision && `v${b.revision}`].filter(Boolean).join(' · '))), () => nav.openStudio(b.id), 'cardLink')))));
  }
  function StudioHub({ x }) {
    const { t, view, update, nav, chat } = x;
    const boards = findStudioBoards(view.studioBoards, view.query);
    return h('section', { className: 'whc-hub', hidden: !nav.home, inert: !!view.sheet, 'aria-label': t('Home') }, el('div', 'canvas',
      row(h(Mark), h('h1', null, t('Title')), chat),
      row(input(view.query, query => update({ query }), { type: 'search', placeholder: t('StudioSearch'), 'aria-label': t('StudioSearch'),
        'data-search': true, onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && boards.length) nav.openStudio(boards[0].id); } }),
      button('＋ ' + t('Create'), nav.onCreate, 'primary', { disabled: nav.disabled }),
      view.studioRoute.navigationKey > 0 && button(t('ResumeStudio'), nav.resumeStudio, '', { disabled: nav.disabled })),
      studioCards(boards, nav, t)));
  }
  function Hub({ x }) {
    const { state, t, view, update, show, open, run, session, manage, home, nav } = x;
    const { prefs } = state;
    const group = view.query.trim() && view.group === 'Home' ? 'All' : view.group;
    const all = boardsFor(state, group.toLowerCase(), view.query);
    const active = state.boards.find(b => b.id === state.active);
    const isHome = group === 'Home';
    const visible = section => !Array.isArray(prefs.hidden) || !prefs.hidden.includes(section);
    const card = b => {
      const space = state.spaces.find(s => s.id === b.spaceId);
      const star = t(b.favorite ? 'Unstar' : 'Star');
      return h('article', { key: b.id, className: 'whc-card' },
        button(h(React.Fragment, null, prefs.display !== 'list' && h(Cover, { app: b.app }),
          h('b', null, b.name), h('small', null, `${space ? t('Spaces') + ' · ' + space.name : t('Solo')} / ${b.app.modules.length} ${t('Modules')}`),
          h('small', null, `${(b.project ?? space?.project) || t('None')} · ${b.id}`)),
        () => b.archived ? manage(b.id) : open(b.id), 'cardLink'),
        row(icon(b.favorite ? '★' : '☆', star + ' · ' + b.name,
          () => run(() => session.dispatch({ type: 'favorite', boardId: b.id, value: !b.favorite })), { 'aria-pressed': b.favorite }),
        icon('•••', t('Manage') + ' · ' + b.name, () => manage(b.id))));
    };
    const fresh = !state.boards.length && !view.studioBoards.length;
    const boards = ['Home', 'All', 'Solo'].includes(group) ? findStudioBoards(view.studioBoards, view.query) : [];
    const recent = recentBoards(state);
    return h('section', { className: 'whc-hub', hidden: !home, inert: !!view.sheet, 'aria-label': t('Home') }, el('div', 'canvas',
      row(h(Mark), h('h1', null, t('Title')), x.chat, el('div', 'grow'), active && button('← ' + t('Back'), () => update({ home: false })),
        button(t('Reload'), x.reload, 'plain'), button(t('Settings'), () => show({ kind: 'Settings' }))),
      row(!fresh && input(view.query, query => update({ query }), { type: 'search', placeholder: t('Search'), 'aria-label': t('Search'), 'data-search': true,
        onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && group !== 'Archive') {
          if (boards.length) nav.openStudio(boards[0].id); else if (all.length) open(all[0].id);
        } } }),
      button('＋ ' + t('Create'), nav.onCreate, 'primary', { disabled: nav.disabled }),
      view.studioRoute.navigationKey > 0 && button(t('ResumeStudio'), nav.resumeStudio, '', { disabled: nav.disabled }),
      button(t('Legacy'), () => show({ kind: 'Legacy' })), button(t('LegacyImport'), () => show({ kind: 'Import' })),
      !!state.boards.length && button(t('Compose'), () => show({ kind: 'Compose' }), '', { disabled: !boardsFor(state, 'all').length })),
      !fresh && el('nav', 'nav', ...['Home', 'All', 'Spaces', 'Solo', 'Favorites', 'Archive'].map(k => button(t(k),
        () => update({ group: k, query: '' }), 'plain', { 'aria-pressed': group === k }))),
      isHome && (fresh || visible('Continue') && active) && el('div', 'hero', h(Tide),
        h('small', null, fresh ? t('Title') : t('Continue')), h('h2', null, fresh ? t('Empty') : active.name),
        fresh ? note(t('Welcome')) : button(t('Resume') + ' →', () => open(active.id), 'primary')),
      isHome && visible('Open') && !!state.open.length && row(h('h3', null, t('Open')), ...state.open.map(id => button(state.boards.find(b => b.id === id).name, () => open(id)))),
      studioCards(boards, nav, t, prefs.display),
      !fresh && (!isHome || visible('Recent')) && (!boards.length || (isHome ? recent : all).length > 0) && el('div', 'stack', row(h('h2', null, t(isHome ? 'Recent' : group)), el('div', 'grow'),
        ...['Cards', 'List'].map(mode => button(t(mode), () => run(() => session.dispatch({ type: 'prefs', prefs: { display: mode.toLowerCase() } })),
          'plain', { 'aria-pressed': (prefs.display || 'cards') === mode.toLowerCase() }))),
        (isHome ? recent : all).length ? el('div', prefs.display === 'list' ? 'list' : 'cards', (isHome ? recent : all).map(card)) : note(t('NoResults'))),
      isHome && !fresh && visible('Create') && button('✧ ' + t('Create'), nav.onCreate, 'template', { disabled: nav.disabled })));
  }
  return function Center({ api, navigation, subscribeLocale, locale }) {
    const language = React.useSyncExternalStore(subscribeLocale, locale).active;
    const session = centerSession(api), { local } = session;
    const t = translator(api);
    const snap = React.useSyncExternalStore(session.subscribe, session.read);
    const { state, reloadEpoch, pending, blocked, issue, loading } = snap;
    const root = React.useRef(null);
    const view = React.useSyncExternalStore(session.subscribe, session.view);
    const { sheet, busy } = view;
    const { update, attempt, run } = session;
    const flushLegacy = React.useCallback(id => session.flush([id]), [session]);
    const nav = React.useMemo(() => navigationState(session),
      [session, state, blocked, loading, view.home, sheet, !!busy, !!view.designing, view.studioBoards, view.studioCurrent]);
    const { home, studio } = nav;
    React.useLayoutEffect(() => navigation?.publish(nav), [navigation, nav]);
    const activeId = state?.active;
    const get = id => state?.boards.find(b => b.id === id);
    React.useEffect(session.connect, [session]);
    React.useLayoutEffect(() => () => detachFocus(local.focus), [local]);
    const resume = () => {
      if (root.current && session.read().state?.active === activeId && !session.view().sheet) {
        restoreFocus(local.focus, activeId, root.current.querySelector('.whc-desk:not([hidden])'), root.current);
      }
    };
    React.useLayoutEffect(() => {
      if (!state || sheet) return;
      const doc = root.current.ownerDocument;
      if (doc.activeElement && doc.activeElement !== doc.body && !root.current.contains(doc.activeElement)) return;
      if (!home) resume();
      else if (activeId) root.current.querySelector('[data-search]')?.focus({ preventScroll: true });
    }, [home, activeId, sheet?.kind, local]);
    const chat = navigation && button(t('Chat'), () => attempt(() => {
      if (navigation.leave() === false) throw Error(t('ChatUnavailable'));
    }), 'plain');
    const show = next => { if (!local.ui?.busy || next?.kind === 'Assistant') update({ sheet: next, error: '', notice: '' }); };
    const amend = delta => { if (session.view().sheet === sheet && !session.view().busy) update({ sheet: { ...sheet, ...delta }, error: '' }); };
    const preview = (app, extra) => show({ kind: 'Preview', app, type: 'create', project: null, ...extra });
    const finish = (next, enter, clear) => update({ sheet: null, home: !next.active || !enter && home, error: '', notice: t('Saved'), ...(clear && { prompt: '' }) });
    const open = async id => {
      if (await nav.onOpen(id) && !home && activeId === id) resume();
    };
    const manage = boardId => show({ kind: 'Manage', boardId });
    const close = id => run(async () => {
      await session.flush([id]);
      const next = await session.dispatch({ type: 'close', boardId: id });
      local.focus.delete(id);
      update({ undo: id, home: !next.active, notice: t('Closed') });
    });
    const reload = async () => {
      await session.reload();
      if (!session.read().blocked) update({ error: '', notice: t('Checked'),
        ...(['Manage', 'Settings'].includes(sheet?.kind) && { sheet: null }) });
    };
    const status = issue || view.error || view.notice || blocked ? h('div', { className: 'whc-status', role: issue || blocked || view.error ? 'alert' : 'status' },
      issue || view.error || view.notice, blocked ? row(t('ClassicUnavailable'), button(t('Reload'), reload, 'primary', { disabled: loading })) :
        row(issue && button(t('Reload'), reload), view.undo && button(t('Undo'), () => open(view.undo)), icon('×', t('Close'), () => { session.dismiss(); update({ notice: '', error: '', undo: null }); }))) : null;
    const style = h('style', null, css);
    const x = { state, session, api, home, view, sheet, t, run, attempt, update, show, amend, preview, open, manage, finish, reload, chat, nav };
    const kind = sheet?.kind;
    const Panel = editors[kind] || ({ Manage, Settings })[kind];
    const board = get(sheet?.boardId);
    const assistant = !!state && !blocked && assistantAvailable(state, sheet);
    const keys = e => {
      if (sheet || busy || view.designing || e.defaultPrevented || e.nativeEvent.isComposing) return;
      if ((state?.boards.length || view.studioBoards.length) && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); e.stopPropagation(); update({ home: true, group: 'All', query: '' });
        root.current.querySelector('[data-search]')?.focus();
      } else if (e.key === 'Escape' && home && activeId) {
        e.preventDefault(); e.stopPropagation(); update({ home: false });
      }
    };
    return h('section', { className: 'whc-root', ref: root, onKeyDown: keys, 'aria-label': t('Title') }, style,
      (pending > 0 || loading || busy) && h('progress', { className: 'whc-progress', 'aria-label': t('Working') }),
      (!sheet || studio) && status,
      // Tab can arrive from the host switch before it reaches the dialog.
      state && h('div', { className: 'whc-work', hidden: home || studio, inert: !!sheet },
        el('header', 'bar', chat, button(h(React.Fragment, null, h(Mark), t('Home')), nav.onHome, 'plain'),
          el('nav', 'tabs', state.open.map(id => h('div', { className: 'whc-tab', key: id },
            button(get(id).name, () => open(id), 'plain', { 'aria-pressed': activeId === id }), icon('×', t('Close') + get(id).name, () => close(id))))),
          icon('⌕', t('Quick') + ' Ctrl K', () => update({ home: true, group: 'All', query: '' })),
          button(t('Manage'), () => manage(activeId), 'plain')),
        state.open.map(id => {
          const capture = event => {
            if (event.currentTarget !== event.target && (event.type === 'blur' || event.target.ownerDocument.activeElement === event.target)) {
              rememberFocus(local.focus, id, event.target);
            }
          };
          return h('div', { key: id, className: 'whc-desk', hidden: id !== activeId, tabIndex: -1, onFocusCapture: capture, onBlurCapture: capture, onSelectCapture: capture },
            h(Desk, { api, state, board: get(id), dispatch: session.dispatch, active: !home && id === activeId && !sheet,
              registerFlush: session.registerFlush, reloadEpoch,
              onAssistant: moduleKey => {
                if (session.view().sheet || session.read().state?.active !== id || session.view().home) return;
                return run(async () => {
                  await session.flush([id]);
                  show({ kind: 'Assistant', boardId: id, moduleKey, draft: assistantDraft(api) });
                });
              } }));
        })),
      nav.state ? h(Hub, { x }) : h(StudioHub, { x }),
      h('div', { className: 'whc-work', hidden: !studio },
        el('header', 'bar', chat, button(h(React.Fragment, null, h(Mark), t('Home')), nav.onHome, 'plain', { disabled: nav.disabled })),
        h(Studio, { api, state: nav.state, t, dispatch: session.dispatch, flushLegacy, active: studio, locale: language.startsWith('zh') ? 'zh' : 'en',
          onClose: nav.onHome, onCatalog: session.onCatalog, reloadEpoch, ...view.studioRoute })),
      sheet && !studio && h(Layer, { key: kind, t, title: t(kind), assistant, busy, chat, bookmark: view.modal, onClose: () => show(null) },
        status, assistant ? h(Assistant, { key: `${board.id}:${sheet.moduleKey || ''}:${reloadEpoch}`, state, board, moduleKey: sheet.moduleKey, draft: sheet.draft,
          api, dispatch: session.dispatch, onClose: () => show(null) }) : kind === 'Assistant' ? note(t('Expired')) :
          Panel && (!sheet.boardId || board) ? h(Panel, { x, board }) : note(t('NoResults'))));
  };
}
