import { controls, style } from './ui.mjs';
import { authoring } from './authoring.mjs';
import { preview } from './preview.mjs';
import { translator } from './locale.mjs';
import { studioSession, isDirty } from './session.mjs';
import { createAssistantDrawer } from './assistant.mjs';
import { projectAt, projectSelection } from './selection.mjs';
import { assistantText } from './assistant-locale.mjs';
export { disposeStudio } from './session.mjs';
export { studioZh, studioEn } from './locale.mjs';

const names = { create: 'Create', upgrade: 'Upgrade', import: 'Import', manual: 'Blank', compose: 'Compose', desk: 'Loading' };
const codeKeys = ['DISCONNECTED', 'STALE', 'NO_RECEIPT', 'Expired', 'UNSAVED', 'LOCKED'];
const noTab = () => null;
const noSubscription = () => () => {};
const format = (template, values) => String(template).replace(/%([a-z]+)%/g, (match, key) => values[key] ?? match);
function title(tab, t) {
  const { board, job, page } = tab.read();
  return board ? board.name : job?.draft?.definition?.name || t(names[page] || 'Session');
}
export function createStudio(React, options = {}) {
  const ui = controls(React);
  const { h, btn, row, stack, heading, note, box, input, check, progress } = ui;
  const { pages, NewMenu } = authoring(React, ui);
  const { Job, Desk, History } = preview(React, ui, options);
  const components = { ...pages, desk: Desk, history: History };
  const AssistantDrawer = createAssistantDrawer(React, ui, { pollMs: options.assistantPollMs });
  function AssistantDock({ tab, request, close, hostBridge, x }) {
    const s = React.useSyncExternalStore(tab?.subscribe ?? noSubscription, tab?.read ?? noTab);
    const [chat, setChat] = React.useState(null);
    const projectTab = React.useRef(null);
    const { api, locale, t, session } = x;
    const board = s?.board;
    const items = s?.projects?.items ?? [];
    React.useLayoutEffect(() => {
      if (items.length) projectTab.current = tab;
      else if (projectTab.current !== tab) projectTab.current = null;
    }, [tab, items.length]);
    const table = items[0]?.scope?.table;
    const target = React.useMemo(() => board && projectSelection(s, table), [board, s?.data, s?.ui, table]);
    const match = target && projectAt(items, target.scope);
    const project = match?.orphaned ? null : match;
    const loading = tab?.id() && (!board || (s.page === 'desk' && !s.projects));
    const hint = s?.projectReadError ? t('ProjectReadError') : loading ? t('Loading')
      : items.length && !project ? t(target ? 'ProjectNoMatch' : 'ProjectNoRow')
      : tab && projectTab.current === tab && !items.length ? t('ProjectDetached') : '';
    const scope = JSON.stringify([tab?.key, project?.id, target?.scope]);
    React.useLayoutEffect(() => { setChat(null); }, [scope]);
    const ordinary = chat?.request === request && chat.scope === scope;
    return h(AssistantDrawer, {
      api, board, locale, hostBridge, open: x.active, onOpenChange: close,
      selected: !ordinary && project ? target.selected : s?.ui?.selected,
      project: !ordinary ? project : null, projectHint: !ordinary ? hint : '',
      projectSessions: items.map(item => item.sessionId),
      switchLabel: items.length || (hint && !ordinary && !loading) ? t(ordinary ? 'ProjectReturn' : 'ProjectOrdinary') : '',
      onSwitch: () => setChat(ordinary ? null : { request, scope }),
      onBoardCommitted: id => {
        if (tab?.read().board?.id === id) void tab.reloadSaved();
        void session.reload();
      },
    });
  }
  function issue(e, t) {
    if (!e) return null;
    return h('div', { role: 'alert', className: 'wsc-alert' },
      e.message || (codeKeys.includes(e.code) ? t(e.code) : t('FailedAction')));
  }
  function LifecycleStatus({ x }) {
    const { t, snap, session } = x;
    const life = snap.lifecycle;
    if (!life) return null;
    const label = life.busy === 'verify' ? 'Verifying' : life.kind === 'purge' ? 'Deleting' : 'Archiving';
    return h(React.Fragment, null,
      issue(life.issue, t),
      life.notice && h('div', { role: 'status', className: 'wsc-status' }, t(life.notice)),
      life.pending && !life.busy && box('alert', note(t('Uncertain')), h('code', null, life.pending),
        btn(t('Verify'), session.verifyLifecycle),
        life.checked && btn(t('Abandon'), session.abandonLifecycle, false, 'danger')),
      life.busy && h('div', { role: 'status', className: 'wsc-status' }, progress(t(label)), t(label)));
  }
  function ConfirmDialog({ dialog, t, session, api, onClose }) {
    const dangerous = dialog.kind === 'purge';
    const [busy, setBusy] = React.useState(false);
    const [confirmed, setConfirmed] = React.useState(false);
    const [counts, setCounts] = React.useState({ revisions: null, scenarios: null });
    const dialogRef = React.useRef(null);
    const cancelRef = React.useRef(null);
    const previous = React.useRef(null);
    const mounted = React.useRef(true);
    const inFlight = React.useRef(false);
    React.useLayoutEffect(() => {
      mounted.current = true;
      previous.current = dialogRef.current?.ownerDocument?.activeElement ?? null;
      cancelRef.current?.focus();
      return () => {
        mounted.current = false;
        const target = previous.current;
        if (target && target.isConnected) target.focus();
      };
    }, []);
    React.useEffect(() => {
      if (!dangerous) return;
      const ctrl = new AbortController();
      Promise.allSettled([
        api.studio({ action: 'get', id: dialog.id }, ctrl.signal),
        api.studio({ action: 'history', id: dialog.id }, ctrl.signal),
        api.studio({ action: 'scenarios', id: dialog.id }, ctrl.signal),
      ]).then(([g, hist, scenes]) => {
        if (ctrl.signal.aborted) return;
        const board = g.status === 'fulfilled' ? (g.value?.board ?? g.value) : null;
        const history = hist.status === 'fulfilled' && Array.isArray(hist.value?.boards) ? hist.value.boards : null;
        const scenarios = scenes.status === 'fulfilled' && Array.isArray(scenes.value?.scenarios) ? scenes.value.scenarios : null;
        setCounts({ revisions: board && history ? history.length : null, scenarios: board && scenarios ? scenarios.length : null });
      });
      return () => ctrl.abort();
    }, [api, dangerous, dialog.id]);
    const name = dialog.name || '';
    const dialogTitle = format(t(dangerous ? 'PurgeTitle' : 'ArchiveTitle'), { name });
    const body = dangerous
      ? format(t('PurgeBody'), {
        name,
        revisions: counts.revisions == null
          ? t('AllRevisions') : t('CountRevisions').replace('%n%', String(counts.revisions)),
        scenarios: counts.scenarios == null
          ? t('AllScenarios') : t('CountScenarios').replace('%n%', String(counts.scenarios)),
      })
      : format(t('ArchiveBody'), { name });
    const label = dangerous ? 'PurgeConfirm' : dialog.archived ? 'RestoreAction' : 'ArchiveAction';
    const statusText = dangerous ? t('Deleting') : t('Archiving');
    const submit = async () => {
      if (inFlight.current || busy || (dangerous && !confirmed)) return;
      inFlight.current = true;
      setBusy(true);
      try {
        if (dangerous) await session.purge(dialog.id);
        else if (dialog.archived) await session.restore(dialog.id);
        else await session.archive(dialog.id, true);
      } finally {
        inFlight.current = false;
        if (mounted.current) setBusy(false);
        onClose();
      }
    };
    const cancel = () => { if (!busy && !inFlight.current) onClose(); };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (busy || inFlight.current) { event.preventDefault(); return; }
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const items = [...root.querySelectorAll('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
        .filter(item => item !== root);
      if (!items.length) { event.preventDefault(); root.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      const focused = root.ownerDocument.activeElement;
      if (event.shiftKey && (focused === first || focused === root || !root.contains(focused))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (focused === last || !root.contains(focused))) {
        event.preventDefault(); first.focus();
      }
    };
    return h('div', { className: 'wsc-overlay' },
      h('div', { className: 'wsc-dialog', role: dangerous ? 'alertdialog' : 'dialog', 'aria-modal': 'true',
        'aria-labelledby': 'wsc-lifecycle-title', 'aria-describedby': 'wsc-lifecycle-body',
        ref: dialogRef, tabIndex: -1, onKeyDown },
      h('h2', { id: 'wsc-lifecycle-title', className: 'wsc-title' }, dialogTitle),
      h('p', { id: 'wsc-lifecycle-body', className: 'wsc-note' }, body),
      dangerous && check(t('PurgeCheckbox'), confirmed, setConfirmed, { disabled: busy }),
      busy && h('div', { role: 'status', className: 'wsc-status' }, progress(statusText), statusText),
      row(btn(t('Cancel'), cancel, busy, '', { ref: cancelRef }),
        dangerous
          ? btn(t('PurgeConfirm'), submit, busy || !confirmed, 'danger')
          : btn(t(label), submit, busy, 'primary'))));
  }
  function Library({ x }) {
    const { boards, t, session, snap, askLifecycle } = x;
    const [query, search] = React.useState('');
    const [filter, setFilter] = React.useState('active');
    const headingRef = React.useRef(null);
    React.useEffect(() => {
      if (snap.lifecycle?.notice) headingRef.current?.focus({ preventScroll: true });
    }, [snap.lifecycle?.noticeSeq]);
    const archivedBoards = boards.filter(b => b.archived === true);
    const activeBoards = boards.filter(b => b.archived !== true);
    const scoped = filter === 'archived' ? archivedBoards : activeBoards;
    const found = scoped.filter(b => `${b.name} ${b.project || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
    const locked = !!snap.lifecycle?.busy || !!snap.lifecycle?.pending;
    const openIds = new Set(snap.tabs.map(tab => tab.read().board?.id).filter(Boolean));
    // Archive/restore/purge are whole-Board lifecycle writes; a tab holding an
    // in-flight operation confirmation must settle before any of them can start.
    const confirming = id => snap.tabs.some(tab => (tab.read().board?.id === id || tab.id() === id) && !!tab.read().opConfirm);
    const card = b => {
      const archived = b.archived === true;
      const lifecycleLocked = locked || confirming(b.id);
      const opened = openIds.has(b.id);
      const open = () => session.open('desk', { id: b.id });
      const openLabel = `${t(archived ? 'OpenArchived' : 'OpenWorkbench')} · ${b.name}`;
      const coverLabel = [b.name, b.project, `v${b.revision}`, archived && t('ArchivedLabel')].filter(Boolean).join(' · ');
      return h('div', { className: 'wsc-card wsc-item', key: b.id, 'data-lib-card': b.id },
        btn(h(React.Fragment, null,
          h('span', { className: 'wsc-lib-badge', 'aria-hidden': 'true' },
            h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' },
              h('rect', { x: 4, y: 4, width: 7, height: 7, rx: 1.6 }), h('rect', { x: 13, y: 4, width: 7, height: 7, rx: 1.6 }),
              h('rect', { x: 4, y: 13, width: 7, height: 7, rx: 1.6 }), h('path', { d: 'M16.5 13.5v6M13.5 16.5h6' }))),
          h('b', null, b.name),
          h('small', null, [b.project, `v${b.revision}`, archived && t('ArchivedLabel')].filter(Boolean).join(' · '))),
          open, false, 'cover', { 'aria-label': coverLabel, title: t(archived ? 'OpenArchived' : 'OpenWorkbench') }),
        h('div', { className: 'wsc-row' },
          opened && !archived && h('span', { className: 'wsc-pill' }, t('OpenedShort')),
          archived && h('span', { className: 'wsc-pill wsc-pill-muted' }, t('ArchivedLabel')),
          btn(h(React.Fragment, null, t('OpenShort'), ' →'), open, false, 'wsc-lib-open',
            { 'data-lib-open': b.id, 'aria-label': openLabel }),
          h('details', { className: 'wsc-lib-more', onKeyDown: event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.preventDefault(); event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector(':scope > summary')?.focus?.();
          } },
            h('summary', { className: 'wsc-btn plain', title: t('MoreActions'), 'aria-label': `${t('MoreActions')} · ${b.name}` }, '⋯'),
            h('div', { className: 'wsc-more-menu' },
              archived
                ? btn(t('RestoreAction'), () => { if (session.checkLifecycle(b.id)) void session.restore(b.id); }, lifecycleLocked)
                : btn(t('ArchiveAction'), () => askLifecycle({ kind: 'archive', id: b.id, name: b.name, archived: false }), lifecycleLocked),
              btn(t('PurgeAction'), () => askLifecycle({ kind: 'purge', id: b.id, name: b.name }), lifecycleLocked, 'danger')))));
    };
    const noBoards = boards.length === 0;
    const showTools = !noBoards || snap.loading || !!snap.issue;
    const emptyArt = h('span', { className: 'wsc-empty-art', 'aria-hidden': 'true' },
      h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
        h('path', { d: 'M3 9.5c3-2.4 6-2.4 9 0s6 2.4 9 0' }),
        h('path', { d: 'M3 15c3-2.4 6-2.4 9 0s6 2.4 9 0' })));
    return h('section', { className: 'wsc-library', hidden: !!snap.active, 'aria-label': t('Library') },
      stack(box('hero', h('h2', { className: 'wsc-title', tabIndex: -1, ref: headingRef }, t(boards.length ? 'Library' : 'Empty')),
        note(t('LibraryHint')), h(NewMenu, { x }),
        h('svg', { className: 'wsc-tide', 'aria-hidden': 'true', viewBox: '0 0 420 140', preserveAspectRatio: 'none' },
          h('path', { d: 'M40 104C130 92 170 52 240 60s104-20 160-42', fill: 'none', stroke: 'currentColor', strokeWidth: 2 }),
          h('path', { d: 'M60 124C140 112 190 76 252 82s96-18 150-38', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, opacity: 0.6 }),
          h('circle', { cx: 300, cy: 52, r: 26, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, opacity: 0.7 }),
          h('circle', { cx: 90, cy: 62, r: 3, fill: 'currentColor', opacity: 0.7 }))),
      showTools && h('div', { className: 'wsc-row wsc-lib-tools' },
        input(query, search, { type: 'search', placeholder: t('Search'), 'aria-label': t('Search') }),
        h('div', { className: 'wsc-seg', role: 'group', 'aria-label': t('Library') },
          btn(t('FilterActive'), () => setFilter('active'), false, '', { 'aria-pressed': filter === 'active' }),
          btn(t('FilterArchived'), () => setFilter('archived'), false, '', { 'aria-pressed': filter === 'archived' })),
        btn(t('Reload'), session.reload, snap.loading)), snap.loading && progress(t('Loading')),
      issue(snap.issue, t), h(LifecycleStatus, { x }),
      noBoards && !snap.loading && h('div', { className: 'wsc-empty-lib', 'data-lib-empty': 'true' },
        emptyArt,
        h('h3', { className: 'wsc-empty-title' }, t('EmptyBoardTitle')),
        h('p', { className: 'wsc-empty-hint' }, t('EmptyBoardHint')),
        h('div', { className: 'wsc-empty-actions' },
          btn(t('Create'), () => session.open('create'), false, 'wsc-cta'),
          btn(t('Reload'), session.reload, snap.loading))),
      !noBoards && filter === 'archived' && !scoped.length && h('div', { className: 'wsc-empty-lib wsc-empty-compact' },
        h('h3', { className: 'wsc-empty-title' }, t('FilterArchived')),
        h('p', { className: 'wsc-empty-hint' }, t('EmptyArchived')),
        h('div', { className: 'wsc-empty-actions' }, btn(t('ViewActive'), () => setFilter('active')))),
      !noBoards && scoped.length > 0 && !found.length && h('div', { className: 'wsc-empty-lib wsc-empty-compact' },
        h('h3', { className: 'wsc-empty-title' }, t('NoMatch')),
        h('div', { className: 'wsc-empty-actions' }, btn(t('ClearSearch'), () => search('')))),
      found.length > 0 && box('cards', found.map(card))));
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
    }, [s.page, !!s.issue, s.job?.status, visible, !!s.pending, !!s.amendment, snap.lifecycle?.noticeSeq, snap.tabs.length]);
    return h('section', { ref: view, tabIndex: -1, className: 'wsc-panel', hidden: !shown,
      'aria-label': title(tab, t), onKeyDown: e => {
        if (e.defaultPrevented || e.nativeEvent?.isComposing || s.guard || s.pending || s.busy) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && s.page === 'desk') {
          e.preventDefault(); e.stopPropagation(); tab.edit();
        }
      } },
    s.guard && h(ExitGuard, { pending: s.guard, cancel, t }),
    issue(s.issue, t), s.notice && h('div', { role: 'status', className: 'wsc-status' }, t(s.notice)),
    h(LifecycleStatus, { x }),
    s.pending && !s.busy && box('alert', note(t('Uncertain')), h('code', null, s.pending), btn(t('Verify'), tab.verify),
      s.checked && btn(t('Abandon'), tab.abandonReceipt, false, 'danger')),
    busy && box('status', progress(t('Waiting')),
      ['stop','stopping'].includes(s.busy) && t('Stopping'), showStop && btn(t('Stop'), tab.stop, false, 'danger')),
    h('div', { className: 'wsc-content', inert: !!(s.pending || busy || s.guard), 'aria-busy': busy || !!s.opConfirm },
      !s.job && s.page !== 'desk' && h('div', { className: 'wsc-row wsc-panel-nav' },
        btn('← ' + t(s.board ? 'Back' : 'Cancel'), goBack, !!s.busy, 'plain'),
        !s.board && !s.checking && h(NewMenu, { x })),
      Component && h(Component, { x })));
  }
  return function Studio({ api, state, active = true, locale = 'zh', onCatalog, flushLegacy, navigationKey, initialMode = 'home',
    initialBoardId, legacyBoardId, reloadEpoch = 0, hostBridge, leading }) {
    const session = studioSession(api);
    const snap = React.useSyncExternalStore(session.subscribe, session.read);
    const t = translator(api, locale);
    const callback = React.useRef(onCatalog);
    const [dialog, setDialog] = React.useState(null);
    const [assistant, setAssistant] = React.useState({ open: false });
    const assistantToggle = React.useRef(null);
    const closeAssistant = () => {
      setAssistant({ open: false });
      assistantToggle.current?.focus?.({ preventScroll: true });
    };
    const current = snap.tabs.find(tab => tab.key === snap.active);
    const openAssistant = tab => {
      if (tab.key !== session.read().active) session.select(tab);
      // An earlier project action cannot reopen a drawer the user has since closed.
      setAssistant(current => current === assistant ? { open: true } : current);
    };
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
      // Only active workbenches leave the Studio: the platform Hub/rail never
      // shows archived boards; the archive shelf is internal to this Library.
      const visible = snap.boards.filter(b => b.archived !== true);
      const ids = new Set(visible.map(b => b.id));
      callback.current?.(visible.map(({ id, name, project, revision }) => ({ id, name, project, revision, archived: false })),
        ids.has(boardId) ? boardId : undefined,
        JSON.parse(opened).filter(id => ids.has(id)));
    }, [snap.boards, boardId, opened]);
    const askLifecycle = next => {
      if (!session.checkLifecycle(next.id)) return;
      setDialog(next);
    };
    const activeBoards = snap.boards.filter(b => b.archived !== true);
    const x = { session, api, snap, boards: snap.boards, activeBoards, t, state, locale, active, flushLegacy, askLifecycle, openAssistant };
    const close = tab => {
      if (isDirty(tab.read())) { session.select(tab); tab.set({ guard: { label: 'Close', action: tab.close } }); }
      else tab.close();
    };
    return h('section', { className: 'wsc-root', 'aria-label': t('Title'), hidden: !active }, h('style', null, style),
      h('nav', { className: 'wsc-tabs', 'aria-label': t('Tabs') },
        leading || null,
        btn(t('Library'), () => session.select(null), false, '', { 'aria-pressed': !current }),
        current && snap.tabs.length > 1 && ui.select(snap.beside || '', [['', t(snap.beside ? 'Single' : 'Split')],
          ...snap.tabs.filter(tab => tab !== current).map(tab => [tab.key, title(tab, t)])],
          key => session.compare(snap.tabs.find(tab => tab.key === Number(key))), { 'aria-label': t('Split') }),
        ...snap.tabs.map(tab => {
          const s = tab.read(), label = title(tab, t);
          return h('div', { className: 'wsc-group', key: tab.key },
            btn(`${isDirty(s) ? '• ' : ''}${label}`, () => session.select(tab), false, '', { 'aria-pressed': tab === current,
              title: s.board ? [s.board.name, s.board.project, Number.isFinite(s.board.revision) ? `v${s.board.revision}` : ''].filter(Boolean).join(' · ') : label }),
            btn('×', () => close(tab), !!s.pending || !!s.busy || !!s.opConfirm || !!s.scenario?.pending, 'plain', { 'aria-label': `${t('Close')} · ${label}` }));
        }), btn('＋', () => session.open('create'), false, 'plain', { title: t('Create'), 'aria-label': t('Create') }),
        h('div', { className: 'wsc-grow' }),
        btn(assistantText(api, locale, 'Title'), () => setAssistant(v => ({ open: !v.open })), false, assistant.open ? 'primary' : '',
          { ref: assistantToggle, 'aria-label': assistantText(api, locale, 'ToggleAria'), 'aria-pressed': assistant.open, 'aria-expanded': assistant.open, 'data-assistant-toggle': 'true' })),
      h('div', { className: 'wsc-mainrow' },
        h('div', { className: 'wsc-maincol' },
          h(Library, { x }),
          h('div', { className: 'wsc-panes', hidden: !current },
            ...snap.tabs.map(tab => h(Panel, { key: tab.key, shared: x, tab })))),
        assistant.open && h(AssistantDock, { x, tab: current, request: assistant, close: closeAssistant, hostBridge })),
      dialog && h(ConfirmDialog, { dialog, t, session, api, onClose: () => setDialog(null) }));
  };
}
