import { createDesk } from '../modules/index.mjs';
import { assistantDraft, createAssistant } from '../ai/client.mjs';
import { isArchived } from '../core/index.mjs';
import { moduleArchiveEntries, modulePurgeBlock, moduleRestoreBlock, purgeImpact, spaceMemberIds } from '../core/lifecycle.mjs';
import { assistantAvailable, centerSession, boardsFor, recentBoards, findStudioBoards, navigationState, archivedSpaces, lifecycleAction } from './session.mjs';
import { createConfirm } from './confirm.mjs';
import { translator } from './locale.mjs';
import { createUi, detachFocus, rememberFocus, restoreFocus } from './ui.mjs';
import { createEditors } from './editors.mjs';
import { css } from './style.mjs';

export function createCenter(React, Studio) {
  const Desk = createDesk(React), Assistant = createAssistant(React);
  const ui = createUi(React), editors = createEditors(React, ui);
  const Confirm = createConfirm(ui);
  const { h, el, button, input, icon, note, row, check, Project, Cover, Mark, Tide, Layer } = ui;
  function HistoryEntry({ entry, archived, t, onRollback }) {
    const [open, setOpen] = React.useState(false);
    return h('details', { onToggle: event => {
      const value = event?.currentTarget?.open ?? event?.target?.open;
      setOpen(value === undefined ? !open : Boolean(value));
    } },
      h('summary', null, `v${entry.version} · ${entry.app.name}`),
      h(Cover, { app: entry.app }),
      open && h('pre', { className: 'whc-code' }, JSON.stringify(entry.app, null, 2)),
      !archived && button(t('Rollback'), onRollback));
  }
  function Manage({ x, board }) {
    const { t, state, run, session, amend, sheet, finish, show, preview, reload, actions } = x;
    const space = state.spaces.find(s => s.id === board.spaceId);
    const archived = isArchived(state, board);
    const spaceArchived = space?.archived === true;
    const isRoot = !!space && space.boardId === board.id;
    const boardId = board.id;
    const act = (command, ids = [boardId]) => run(async () => {
      await session.flush(ids);
      const next = await session.dispatch(command);
      finish(next, false);
    });
    const reason = block => {
      if (!block) return '';
      switch (block.code) {
        case 'source': return `${t('SourceBlocked')} ${block.key}`;
        case 'boardArchived': return t('BoardArchivedBlocked');
        case 'last': return t('LastModuleBlocked');
        case 'limit': return t('ModuleLimitBlocked');
        case 'dependency': return t('DependencyBlocked');
        default: return t('MissingModuleBlocked');
      }
    };
    const binding = (item, label, key, where, ids) => {
      const value = Object.hasOwn(sheet, key) ? sheet[key] : item.project;
      return row(h(Project, { label: t(label), t, state, value, change: v => amend({ [key]: v }) }),
        button(t('Save'), () => act({ type: 'bind', ...where, project: value }, ids), '', { disabled: value === ' ' || value === item.project }));
    };
    const archivedModules = moduleArchiveEntries(board);
    return el('div', 'stack', h('h3', null, `${board.name} · v${board.version}`), row(
      !archived && button(t('Edit'), () => preview(board.app, { type: 'revise', boardId, version: board.version }), 'primary'),
      !archived && button(t('Upgrade'), () => x.nav.upgrade(boardId)),
      button(t('SaveAs'), () => preview(board.app, { type: 'saveAs', boardId })),
      button(t('Share'), () => show({ kind: 'Share', boardId })),
      !archived && button(t('Archive'), () => actions.archiveBoard(board)),
      archived && board.archived && !spaceArchived && button(t('Restore'), () => actions.restoreBoard(board), 'primary'),
      !isRoot && !spaceArchived && button(t('PurgeAction'), () => actions.purgeBoard(board), 'plain danger')),
    button(t('Reload'), reload, 'plain'),
    spaceArchived && note(t('SpaceArchivedBlocked')),
    isRoot && el('div', 'stack', h('h3', null, t('Workspace')), note(t('WorkspaceHelp')),
      row(!spaceArchived && button(t('ArchiveSpace'), () => actions.archiveSpace(space)),
        spaceArchived && button(t('RestoreSpace'), () => actions.restoreSpace(space), 'primary'),
        button(t('PurgeSpaceAction'), () => actions.purgeSpace(space), 'plain danger'))),
    !archived && el('div', 'stack', space && binding(space, 'SpaceProject', 'spaceProject', { spaceId: space.id },
      state.boards.filter(b => b.spaceId === space.id).map(b => b.id)),
    binding(board, 'BoardProject', 'project', { boardId }), note(t('ProjectHelp'))),
    h('h3', null, t('ArchivedModules')), note(t('ArchivedModulesHelp')),
    archivedModules.length ? archivedModules.map(entry => {
      const restoreBlock = moduleRestoreBlock(state, board, entry.key);
      const purgeBlock = modulePurgeBlock(state, board, entry.key);
      const restoreReason = reason(restoreBlock), purgeReason = reason(purgeBlock);
      return h('div', { key: entry.key, className: 'whc-stack' },
        row(h('strong', null, entry.module.title), h('small', null, entry.key),
          button(t('Restore'), () => { if (!restoreBlock) actions.restoreModule(board, entry); }, '', {
            disabled: !!restoreBlock, title: restoreReason || undefined }),
          button(t('PurgeAction'), () => { if (!purgeBlock) actions.purgeModule(board, entry); }, 'plain danger', {
            disabled: !!purgeBlock, title: purgeReason || undefined })),
        restoreReason && note(restoreReason), purgeReason && purgeReason !== restoreReason && note(purgeReason));
    }) : note(t('NoArchivedModules')),
    h('h3', null, t('History')), note(t('HistoryHelp')), [...board.history].reverse().map(entry =>
      h(HistoryEntry, { key: entry.version, entry, archived, t, onRollback: () => act({ type: 'rollback', boardId, version: entry.version }) })));
  }
  function Settings({ x }) {
    const { t, state, sheet, amend, run, session, finish } = x;
    const prefs = sheet.prefs || state.prefs;
    const hidden = Array.isArray(prefs.hidden) ? prefs.hidden : [];
    const projects = Array.isArray(prefs.projects) ? prefs.projects.filter(p => typeof p === 'string') : [];
    const patch = delta => amend({ prefs: { ...prefs, ...delta } });
    return el('div', 'stack', check(t('Startup'), !!prefs.restore, restore => patch({ restore })),
      h('h3', null, t('Sections')), note(t('SectionsHelp')), ...['Continue', 'Open', 'Recent', 'Create'].map(k => check(t(k), !hidden.includes(k),
        show => patch({ hidden: show ? hidden.filter(v => v !== k) : [...hidden, k] }))),
      h('h3', null, t('Projects')), note(t('ProjectHelp')), note(t('SavedProjects')), row(input(sheet.name || '', name => amend({ name }), { maxLength: 80, placeholder: t('ProjectName') }),
        button(t('Add'), () => amend({ prefs: { ...prefs, projects: [...new Set([...projects, sheet.name.trim()])] }, name: '' }), '', { disabled: !sheet.name?.trim() })),
      ...projects.map(name => row(name, icon('×', t('Remove'), () => patch({ projects: projects.filter(n => n !== name) })))),
      button(t('Save'), () => run(async () => finish(await session.dispatch({ type: 'prefs', prefs }), false)), 'primary'));
  }
  function studioIcon() {
    return h('span', { className: 'whc-card-badge' },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round' },
        h('rect', { x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.5 }), h('rect', { x: 13.5, y: 3.5, width: 7, height: 7, rx: 1.5 }),
        h('rect', { x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.5 }), h('rect', { x: 13.5, y: 13.5, width: 7, height: 7, rx: 1.5 })));
  }
  function HubTitle({ t, children }) {
    return el('div', 'titlebar', h('h1', null, t('Title')),
      children ? h('div', { className: 'whc-title-actions' }, children) : null);
  }
  function studioCards(boards, nav, t, mode, extra) {
    if (!boards.length && !extra) return null;
    const items = boards.map(b => {
      const body = h(React.Fragment, null,
        h('div', { className: 'whc-card-top', 'aria-hidden': true }, studioIcon()),
        h('b', null, b.name),
        h('small', null, [b.project, b.revision && `v${b.revision}`].filter(Boolean).join(' · ')),
        h('span', { className: 'whc-card-foot' },
          b.open ? h('span', { className: 'whc-pill' }, t('Open')) : null,
          h('span', { className: 'whc-open-go' }, t('OpenGo'))));
      return h('article', { key: b.id, className: 'whc-card whc-studio-card' },
        button(body, () => nav.openStudio(b.id), 'cardLink'));
    });
    return el('div', 'stack',
      boards.length ? h('h2', { className: 'whc-sec-title' }, t('Studio'), h('span', { className: 'whc-count' }, boards.length)) : null,
      el('div', mode === 'list' && boards.length ? 'list' : 'cards', ...items, extra || null));
  }
  function createCardButton(t, nav) {
    return button(h(React.Fragment, null,
      h('span', { className: 'whc-create-plus', 'aria-hidden': true }, '＋'),
      h('b', null, t('Create')), h('small', null, t('CreateCardHint'))),
    nav.onCreate, '', { className: 'whc-btn whc-create-card', 'data-create-card': 'true', disabled: nav.disabled, title: t('Create') });
  }
  function StudioHub({ x }) {
    const { t, view, update, nav } = x;
    const boards = findStudioBoards(view.studioBoards, view.query);
    return h('section', { className: 'whc-hub', hidden: !nav.home, inert: !!view.sheet, 'aria-label': t('Home') }, el('div', 'canvas',
      h(HubTitle, { t }),
      row(input(view.query, query => update({ query }), { type: 'search', placeholder: t('StudioSearch'), 'aria-label': t('StudioSearch'),
        'data-search': true, onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && boards.length) nav.openStudio(boards[0].id); } }),
      button('＋ ' + t('Create'), nav.onCreate, 'primary', { disabled: nav.disabled }),
      view.studioRoute.navigationKey > 0 && button(t('ResumeStudio'), nav.resumeStudio, '', { disabled: nav.disabled })),
      studioCards(boards, nav, t)));
  }
  function Hub({ x }) {
    const { state, t, view, update, show, open, run, session, manage, home, nav, actions } = x;
    const moreRef = React.useRef(null);
    const { prefs } = state;
    const group = view.query.trim() && view.group === 'Home' ? 'All' : view.group;
    const all = boardsFor(state, group.toLowerCase(), view.query);
    const archivedSpaceList = group === 'Archive' ? archivedSpaces(state, view.query) : [];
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
        () => isArchived(state, b) ? manage(b.id) : open(b.id), 'cardLink'),
        row(icon(b.favorite ? '★' : '☆', star + ' · ' + b.name,
          () => run(() => session.dispatch({ type: 'favorite', boardId: b.id, value: !b.favorite })), { 'aria-pressed': b.favorite }),
        icon('•••', t('Manage') + ' · ' + b.name, () => manage(b.id))));
    };
    const spaceCard = space => {
      const members = state.boards.filter(b => b.spaceId === space.id);
      const root = members.find(b => b.id === space.boardId);
      return h('article', { key: space.id, className: 'whc-card' },
        button(h(React.Fragment, null, prefs.display !== 'list' && root && h(Cover, { app: root.app }),
          h('b', null, space.name), h('small', null, `${t('SpaceLabel')} · ${members.length} ${t('BoardsCount')}`),
          h('small', null, `${space.project || t('None')} · ${t('Archive')}`)),
        () => manage(space.boardId), 'cardLink'),
        row(
          button(t('Restore'), () => actions.restoreSpace(space), 'plain'),
          button(t('PurgeAction'), () => actions.purgeSpace(space), 'plain danger')));
    };
    const fresh = !state.boards.length && !view.studioBoards.length;
    const boards = ['Home', 'All', 'Solo'].includes(group) ? findStudioBoards(view.studioBoards, view.query) : [];
    const recent = recentBoards(state);
    const content = isHome ? recent : all;
    const hasContent = content.length > 0 || archivedSpaceList.length > 0;
    const createEntry = isHome && !fresh && visible('Create') ? createCardButton(t, nav) : null;
    const moreItem = (label, hint, onClick, disabled = false) => h('div', { className: 'whc-more-item', key: label },
      button(label, () => {
        if (moreRef.current) {
          const summary = moreRef.current.querySelector(':scope > summary');
          moreRef.current.open = false;
          summary?.focus?.();
        }
        onClick();
      }, 'plain', { disabled }),
      h('small', null, hint));
    return h('section', { className: 'whc-hub', hidden: !home, inert: !!view.sheet, 'aria-label': t('Home') }, el('div', 'canvas',
      h(HubTitle, { t },
        active && button('← ' + t('Back'), () => update({ home: false }), 'plain'),
        button(t('Reload'), x.reload, 'plain'), button(t('Settings'), () => show({ kind: 'Settings' }))),
      row(!fresh && input(view.query, query => update({ query }), { type: 'search', placeholder: t('Search'), 'aria-label': t('Search'), 'data-search': true,
        onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && group !== 'Archive') {
          if (boards.length) nav.openStudio(boards[0].id); else if (all.length) open(all[0].id);
        } } }),
      button('＋ ' + t('Create'), nav.onCreate, 'primary', { disabled: nav.disabled }),
      view.studioRoute.navigationKey > 0 && button(t('ResumeStudio'), nav.resumeStudio, '', { disabled: nav.disabled }),
      h('details', { className: 'whc-more-menu', ref: moreRef, onKeyDown: event => {
        if (event.key !== 'Escape' || !moreRef.current?.open) return;
        event.preventDefault(); event.stopPropagation();
        moreRef.current.open = false;
        moreRef.current.querySelector(':scope > summary')?.focus?.();
      } },
        h('summary', { title: t('More'), 'aria-label': t('More') }, '⋯'),
        h('div', { className: 'whc-more-pop' },
          moreItem(t('Legacy'), t('LegacyHint'), () => show({ kind: 'Legacy' })),
          moreItem(t('LegacyImport'), t('LegacyImportHint'), () => show({ kind: 'Import' })),
          !!state.boards.length && moreItem(t('Compose'), t('ComposeHint'), () => show({ kind: 'Compose' }), !boardsFor(state, 'all').length)))),
      !fresh && el('nav', 'nav', ...['Home', 'All', 'Spaces', 'Solo', 'Favorites', 'Archive'].map(k => button(t(k),
        () => update({ group: k, query: '' }), 'plain', { 'aria-pressed': group === k }))),
      isHome && (fresh || visible('Continue') && active) && el('div', 'hero', h(Tide),
        !fresh && h('small', null, t('Continue')), h('h2', null, fresh ? t('Empty') : active.name),
        fresh ? note(t('Welcome')) : button(t('Resume') + ' →', () => open(active.id), 'primary')),
      isHome && visible('Open') && !!state.open.length && row(h('h3', null, t('Open')), ...state.open.map(id => button(state.boards.find(b => b.id === id).name, () => open(id)))),
      studioCards(boards, nav, t, prefs.display, createEntry),
      !fresh && (!isHome || visible('Recent')) && (!boards.length || hasContent) && el('div', 'stack', row(h('h2', null, t(isHome ? 'Recent' : group)), el('div', 'grow'),
        h('div', { className: 'whc-seg' }, ...['Cards', 'List'].map(mode => button(t(mode), () => run(() => session.dispatch({ type: 'prefs', prefs: { display: mode.toLowerCase() } })),
          'plain', { 'aria-pressed': (prefs.display || 'cards') === mode.toLowerCase() })))),
        hasContent ? el('div', prefs.display === 'list' ? 'list' : 'cards', ...archivedSpaceList.map(spaceCard), ...content.map(card)) : note(t('NoResults')))));
  }
  return function Center({ api, navigation, subscribeLocale, locale, hostBridge }) {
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
    const hadSheet = React.useRef(false);
    React.useLayoutEffect(() => {
      if (!state || sheet) { hadSheet.current = !!sheet; return; }
      const closedSheet = hadSheet.current;
      hadSheet.current = false;
      if (closedSheet) {
        // The sheet closes while the Hub/Desk is still inert; the opener can be
        // focused only after inert is removed in this same commit.
        const opener = sheetOpener.current;
        sheetOpener.current = null;
        if (opener?.isConnected && root.current.contains(opener) && opener.getClientRects?.().length) {
          opener.focus({ preventScroll: true });
          return;
        }
      }
      const doc = root.current.ownerDocument;
      if (doc.activeElement && doc.activeElement !== doc.body && !root.current.contains(doc.activeElement)) return;
      if (!home) resume();
      else if (activeId) root.current.querySelector('[data-search]')?.focus({ preventScroll: true });
    }, [home, activeId, sheet?.kind, local]);
    const chat = navigation && button(t('Chat'), () => attempt(() => {
      if (navigation.leave() === false) throw Error(t('ChatUnavailable'));
    }), 'plain');
    const sheetOpener = React.useRef(null);
    const show = next => {
      if (local.ui?.busy && next?.kind !== 'Assistant') return;
      if (next && !sheet) sheetOpener.current = root.current?.ownerDocument?.activeElement ?? null;
      update({ sheet: next, error: '', notice: '' });
    };
    const amend = delta => { if (session.view().sheet === sheet && !session.view().busy) update({ sheet: { ...sheet, ...delta }, error: '' }); };
    const preview = (app, extra) => show({ kind: 'Preview', app, type: 'create', project: null, ...extra });
    const finish = (next, enter, clear) => update({ sheet: null, home: !next.active || !enter && home, error: '', notice: t('Saved'), ...(clear && { prompt: '' }) });
    const open = async id => {
      if (await nav.onOpen(id) && !home && activeId === id) resume();
    };
    const manage = boardId => show({ kind: 'Manage', boardId });
    const named = (label, name) => `${t(label)}「${name}」`;
    const confirm = config => show({ kind: 'Confirm', acknowledged: false, ...config });
    const lifecycle = (command, ids, notice, options = {}) => lifecycleAction({
      session, update, command, ids, notice, home, t, ...options,
    });
    const actions = {
      archiveBoard(board) {
        confirm({ title: `${t('ArchiveTitle')}「${board.name}」`, body: t('ArchiveBoardBody'), labelKey: 'Archive', danger: false,
          action: () => lifecycle({ type: 'archive', boardId: board.id, value: true }, [board.id], named('ArchivedNotice', board.name)) });
      },
      restoreBoard(board) {
        return run(() => lifecycle({ type: 'archive', boardId: board.id, value: false }, [board.id],
          named('RestoredNotice', board.name), { guardDirty: false }));
      },
      purgeBoard(board) {
        const impact = purgeImpact(state, { kind: 'board', boardId: board.id });
        if (!impact) return;
        confirm({ title: `${t('PurgeBoardTitle')}「${board.name}」`,
          body: t('PurgeBoardBody').replace('{M}', String(impact.modules)).replace('{R}', String(impact.history)),
          labelKey: 'PurgeConfirmButton', danger: true,
          action: () => lifecycle({ type: 'purge', target: { kind: 'board', boardId: board.id } }, [board.id],
            named('PurgedNotice', board.name)) });
      },
      archiveSpace(space) {
        const ids = spaceMemberIds(state, space.id);
        confirm({ title: `${t('ArchiveSpaceTitle')}「${space.name}」`,
          body: t('ArchiveSpaceBody').replace('{B}', String(ids.length)), labelKey: 'ArchiveSpace', danger: false,
          action: () => lifecycle({ type: 'archiveSpace', spaceId: space.id, value: true }, ids, named('SpaceArchivedNotice', space.name)) });
      },
      restoreSpace(space) {
        const ids = spaceMemberIds(state, space.id);
        return run(() => lifecycle({ type: 'archiveSpace', spaceId: space.id, value: false }, ids,
          named('SpaceRestoredNotice', space.name), { guardDirty: false }));
      },
      purgeSpace(space) {
        const ids = spaceMemberIds(state, space.id);
        confirm({ title: `${t('PurgeSpaceTitle')}「${space.name}」`,
          body: t('PurgeSpaceBody').replace('{B}', String(ids.length)), labelKey: 'PurgeConfirmButton', danger: true,
          action: () => lifecycle({ type: 'purge', target: { kind: 'space', spaceId: space.id } }, ids,
            named('SpacePurgedNotice', space.name)) });
      },
      restoreModule(board, entry) {
        return run(() => lifecycle({ type: 'archiveModule', boardId: board.id, key: entry.key, value: false }, [board.id],
          named('ModuleRestoredNotice', entry.module.title), { guardDirty: false, after: 'keep' }));
      },
      purgeModule(board, entry) {
        const impact = purgeImpact(state, { kind: 'module', boardId: board.id, key: entry.key });
        if (!impact) return;
        confirm({ title: `${t('PurgeModuleTitle')}「${entry.module.title}」`,
          body: t('PurgeModuleBody').replace('{T}', entry.module.title).replace('{P}', String(impact.instances)).replace('{H}', String(impact.history)),
          labelKey: 'PurgeConfirmButton', danger: true, back: { kind: 'Manage', boardId: board.id },
          action: () => lifecycle({ type: 'purge', target: { kind: 'module', boardId: board.id, key: entry.key } }, [board.id],
            named('ModulePurgedNotice', entry.module.title), { guardDirty: true, after: 'manage', boardId: board.id }) });
      },
    };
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
    const x = { state, session, api, home, view, sheet, t, run, attempt, update, show, amend, preview, open, manage, finish, reload, chat, nav,
      actions, lifecycle, confirm };
    const kind = sheet?.kind;
    const Panel = editors[kind] || ({ Manage, Settings, Confirm })[kind];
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
        el('header', 'bar', button(t('Home'), nav.onHome, 'plain'),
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
        h(Studio, { api, state: nav.state, t, dispatch: session.dispatch, flushLegacy, active: studio, locale: language.startsWith('zh') ? 'zh' : 'en', hostBridge,
          leading: button('← ' + t('Home'), nav.onHome, 'plain', { disabled: nav.disabled, 'data-studio-home': 'true' }),
          onClose: nav.onHome, onCatalog: session.onCatalog, reloadEpoch, ...view.studioRoute })),
      sheet && !studio && h(Layer, { key: kind, t, title: sheet.title || t(kind), assistant, busy, chat, bookmark: view.modal,
        describedBy: kind === 'Confirm' ? 'whc-confirm-body' : undefined, onClose: () => show(null) },
        status, assistant ? h(Assistant, { key: `${board.id}:${sheet.moduleKey || ''}:${reloadEpoch}`, state, board, moduleKey: sheet.moduleKey, draft: sheet.draft,
          api, dispatch: session.dispatch, onClose: () => show(null) }) : kind === 'Assistant' ? note(t('Expired')) :
          Panel && (!sheet.boardId || board) ? h(Panel, { x, board }) : note(t('NoResults'))));
  };
}
