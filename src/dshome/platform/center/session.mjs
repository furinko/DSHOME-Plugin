// One writer per plugin API, not per tab or React mount. Never replay a lost receipt.
import { isArchived } from '../core/index.mjs';

const sessions = new WeakMap();

export function centerSession(api) {
  if (!sessions.has(api)) sessions.set(api, createSession(api));
  return sessions.get(api);
}

// Shared lifecycle execution: dirty check first (read-only), then one atomic
// command, then the UI settlement. Extracted so tests can drive the exact
// path without rendering React.
export async function lifecycleAction({ session, update, command, ids, notice, guardDirty = true,
  after = 'close', boardId, home, t }) {
  if (guardDirty && session.blockedByDrafts(ids)) throw Error(t('DirtyBlocked'));
  const next = await session.dispatch(command);
  if (after === 'manage') update({ sheet: { kind: 'Manage', boardId }, error: '', notice });
  else if (after === 'keep') update({ error: '', notice });
  else {
    for (const id of ids) session.local.focus.delete(id);
    update({ sheet: null, error: '', notice, home: !next.active || home });
  }
  return next;
}

function sameStudioRows(a, b) {
  return a.length === b.length && a.every((row, i) => {
    const next = b[i];
    return !!next && row.id === next.id && row.name === next.name && row.project === next.project &&
      row.revision === next.revision && row.open === next.open;
  });
}

export function createSession(api) {
  const listeners = new Set();
  const flushers = new Map();
  const local = { focus: new Map(), ui: { group: 'Home', prompt: '', query: '', sheet: null,
    studioBoards: [], studioRoute: { initialMode: 'home', navigationKey: 0 } } };
  let design;
  let snapshot = { state: null, pending: 0, loading: false, blocked: false, issue: '', reloadEpoch: 0 };
  let generation = 0, tail = Promise.resolve(), unsubscribe;
  const publish = patch => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) fn();
  };
  const interrupt = error => {
    design?.abort();
    generation++;
    publish({ blocked: true, issue: error?.message || '连接已变化，请核对最新状态。' });
  };
  const stale = () => Object.assign(Error('连接或版本已变化，操作已暂停。'), { code: 'conflict' });
  const enqueue = fn => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
  function reload() {
    if (snapshot.loading) return tail;
    design?.abort();
    const ticket = ++generation;
    publish({ loading: true });
    return enqueue(async () => {
      try {
        if (ticket !== generation) throw stale();
        const state = await api.load();
        if (ticket !== generation) throw stale();
        if (!Number.isSafeInteger(state?.revision) || state.revision < (snapshot.state?.revision ?? 0)) throw stale();
        if (!snapshot.state) local.startHome = !state.prefs.restore;
        publish({ state, blocked: false, issue: '', reloadEpoch: snapshot.reloadEpoch + (snapshot.state ? 1 : 0) });
      } catch (error) {
        if (ticket === generation) interrupt(error);
      } finally { publish({ loading: false }); }
    });
  }
  function dispatch(command) {
    if (snapshot.blocked || !snapshot.state || snapshot.loading) return Promise.reject(stale());
    const ticket = generation;
    api.setDirty?.('center:queue', true);
    publish({ pending: snapshot.pending + 1 });
    return enqueue(async () => {
      try {
        if (ticket !== generation || snapshot.blocked) throw stale();
        const revision = snapshot.state.revision;
        const state = await api.dispatch(command, revision);
        if (ticket !== generation || state?.revision !== revision + 1) throw stale();
        publish({ state, issue: '' });
        return state;
      } catch (error) {
        if (ticket === generation) {
          if (['invalid', 'denied', 'cancelled'].includes(error?.code)) publish({ issue: error.message });
          else interrupt(error);
        }
        throw error;
      } finally {
        api.setDirty?.('center:queue', snapshot.pending > 1);
        publish({ pending: snapshot.pending - 1 });
      }
    });
  }
  function connect() {
    if (!unsubscribe) {
      unsubscribe = api.subscribe?.(() => {
        local.ui.sheet?.draft?.clear();
        interrupt();
      }) || (() => {});
      if (!snapshot.state && !snapshot.blocked) reload();
    }
  }
  // An inline designer and a dialog never own a result simultaneously. Even a
  // transport that ignores abort cannot publish after navigation or a reread.
  function beginDesign() {
    design?.abort();
    const token = design = new AbortController();
    const owner = local.ui.sheet, ticket = generation;
    return {
      signal: token.signal,
      abort: () => token.abort(),
      current: () => !token.signal.aborted && design === token && owner === local.ui.sheet && ticket === generation,
    };
  }
  // The design belongs to this form, not a React mount. A main-panel change
  // must neither cancel it nor submit a second (possibly paid) request.
  async function generate(make) {
    if (local.ui.designing || local.ui.busy || snapshot.loading || snapshot.blocked) return;
    const request = beginDesign();
    const done = () => update({ designing: false });
    request.signal.addEventListener('abort', done, { once: true });
    update({ designing: true, designError: '' });
    try {
      const app = await make(request.signal);
      if (request.current()) update({ sheet: { kind: 'Preview', type: 'create', project: null, source: 'Create', app } });
    } catch (error) {
      if (request.current()) update({ designError: error.message });
    } finally {
      request.signal.removeEventListener('abort', done);
      if (request.current()) done();
    }
  }
  async function attempt(fn) {
    try { await fn(); return true; }
    catch (error) { update({ error: error.message }); return false; }
  }
  async function run(fn) {
    if (local.ui.busy || snapshot.blocked || snapshot.loading) return false;
    publish({ issue: '' });
    update({ busy: true, error: '', notice: '' });
    try { return await attempt(fn); } finally { update({ busy: false }); }
  }
  // Keep the form and busy state in the same lifetime as pending writes. A
  // response after a React remount must update the new subscriber, not a dead hook.
  function update(patch) {
    if (['sheet', 'home', 'group', 'query'].some(key => Object.hasOwn(patch, key) && patch[key] !== local.ui[key])) design?.abort();
    if (Object.hasOwn(patch, 'sheet') && patch.sheet !== local.ui.sheet) {
      local.ui.sheet?.draft?.clear(true);
      if (patch.sheet?.kind !== local.ui.sheet?.kind) {
        patch = { ...patch, modal: patch.sheet ? { focus: new Map(), scroll: 0 } : null };
      }
    }
    local.ui = { ...local.ui, ...patch };
    const draft = local.ui.sheet;
    api.setDirty?.('center:form', !!(local.ui.prompt || draft && (draft.kind === 'Preview' || draft.text || draft.name ||
      draft.prefs || draft.selections || Object.hasOwn(draft, 'project') || Object.hasOwn(draft, 'spaceProject'))));
    for (const fn of listeners) fn();
  }
  // Registration survives a slot unmount so generation changes cannot be missed.
  // The API owns the listener set and disposes it with its plugin lifetime.
  return {
    local, dispatch, reload, connect, beginDesign, generate, cancelDesign: () => design?.abort(),
    hasStudio: typeof api.studio === 'function',
    // A read-only projection for navigation; never put v3 rows into the v1 catalog.
    onCatalog(boards, currentId, openedIds = [currentId]) {
      const opened = new Set(openedIds);
      // Archived Studio boards live only inside Studio's own archive shelf;
      // the hub rail and cards must never list them, even if a callback still
      // includes the flag.
      const studioBoards = boards.filter(board => !board.archived)
        .map(({ id, name, project, revision }) => ({ id, name, project, revision, open: opened.has(id) }));
      if (local.ui.studioCurrent === currentId && sameStudioRows(local.ui.studioBoards, studioBoards)) return;
      update({ studioBoards, studioCurrent: currentId });
    },
    attempt, run, update, view: () => local.ui,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    read: () => snapshot,
    dismiss() { if (!snapshot.blocked) publish({ issue: '' }); },
    // Read-only dirty check for archive/purge guards. Never flushes, saves or
    // discards drafts; callers block the dangerous action and ask the user to
    // save or discard first.
    blockedByDrafts(ids = []) {
      if (snapshot.pending > 0 || snapshot.blocked || snapshot.loading) return true;
      return [...new Set(ids)].some(id => api.isDirty?.(`modules:${id}`) || api.isDirty?.(`record:${id}`));
    },
    registerFlush(id, fn) {
      flushers.set(id, fn);
      return () => { if (flushers.get(id) === fn) flushers.delete(id); };
    },
    async flush(ids) {
      const ticket = generation;
      // A batch may span several project-bound desks. Do not silently skip
      // later guards if the user switches panels during the first save.
      const guards = [...new Set(ids)].map(id => [id, flushers.get(id)]);
      for (const [id, original] of guards) {
        if (!snapshot.state || snapshot.blocked || snapshot.loading || ticket !== generation) throw stale();
        const guard = flushers.get(id) || original;
        await guard?.();
      }
      if (ticket !== generation) throw stale();
    },
  };
}

// The rail and the center use the same open path. Recheck on invocation:
// React can still be showing a previous publication during a second click.
const studioPrefix = 'studio:'; // legacy board IDs are b[1-9][0-9]*
export function findStudioBoards(boards, query) {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  return boards.filter(({ name, id, project, revision, archived }) => {
    if (archived) return false;
    const title = [name, id, project, revision && `v${revision}`].join(' ').toLocaleLowerCase();
    return terms.every(term => title.includes(term));
  });
}
export function navigationState(session) {
  const { state, blocked } = session.read();
  const view = session.view();
  const studio = view.sheet?.kind === 'Create';
  const home = !studio && (blocked || !state?.active || (view.home ?? session.local.startHome));
  const disabled = () => {
    const { blocked, loading, state } = session.read();
    const { sheet, busy, designing } = session.view();
    return !!(!session.hasStudio && (!state || blocked || loading) || busy || designing || sheet && (!studio || view.sheet !== sheet));
  };
  const enter = (initialMode, extra) => {
    const navigationKey = session.view().studioRoute.navigationKey + 1;
    session.update({ sheet: { kind: 'Create' }, studioRoute: { initialMode, navigationKey, ...extra }, error: '', notice: '' });
    return true;
  };
  const openStudio = id => !disabled() && session.view().studioBoards.some(board => board.id === id) && enter('open', { initialBoardId: id });
  return {
    state: blocked ? null : state, home, studio, hasStudio: session.hasStudio, disabled: disabled(), openStudio,
    studioRows: view.studioBoards.map(({ id, name, project, revision, open }) => {
      const subtitle = [project, revision && `v${revision}`].filter(Boolean).join(' · ');
      return { id: studioPrefix + id, name, ...(subtitle ? { subtitle } : {}),
        current: studio && view.studioCurrent === id, open, space: false, favorite: false };
    }),
    onHome() {
      if (disabled()) return false;
      session.update({ home: true, group: 'Home', query: '', sheet: null });
      return true;
    },
    onCreate: () => !disabled() && enter('create'),
    resumeStudio: () => !disabled() && enter('resume'),
    upgrade(boardId) {
      const sheet = session.view().sheet;
      if (sheet?.kind !== 'Manage' || sheet.boardId !== boardId) return false;
      return session.run(async () => {
        await session.flush([boardId]);
        if (sheet === session.view().sheet) enter('upgrade', { legacyBoardId: boardId });
      });
    },
    async onOpen(boardId) {
      if (typeof boardId === 'string' && boardId.startsWith(studioPrefix)) return openStudio(boardId.slice(studioPrefix.length));
      const { state: current, blocked, loading } = session.read();
      if (disabled() || blocked || loading || !current?.boards.some(b => b.id === boardId && !isArchived(current, b))) return false;
      return session.run(async () => {
        if (current.active && current.active !== boardId) await session.flush([current.active]);
        await session.dispatch({ type: 'open', boardId });
        session.update({ home: false, sheet: null, undo: null, notice: '', query: '' });
      });
    },
  };
}

export function boardsFor(state, group, query = '') {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const spaces = new Map(state.spaces.map(s => [s.id, s]));
  return state.boards.filter(board => {
    const space = spaces.get(board.spaceId);
    const archived = isArchived(state, board);
    if (group === 'archive') {
      // An archived space is shown once as a space entry, never as its
      // members. Individually archived boards outside archived spaces (also
      // when the space itself is still active) stay listable here.
      if (!archived || space?.archived === true) return false;
    } else if (archived) return false;
    if (group === 'favorites' && !board.favorite || group === 'solo' && space ||
        group === 'spaces' && space?.boardId !== board.id || group === 'open' && !state.open.includes(board.id)) return false;
    const title = [board.id, board.name, board.project, space?.name, space?.project,
      ...board.instances.map(m => m.project), ...board.app.modules.flatMap(m => [m.title, m.key])].join(' ').toLocaleLowerCase();
    return terms.every(term => title.includes(term));
  });
}

// Archived spaces are listed once each in the Archive group; their members
// (root and children) are represented by that single entry, not expanded.
export function archivedSpaces(state, query = '') {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  return state.spaces.filter(space => {
    if (space.archived !== true) return false;
    const members = state.boards.filter(board => board.spaceId === space.id);
    const title = [space.id, space.name, space.project, ...members.flatMap(board => [board.name, board.id])]
      .filter(Boolean).join(' ').toLocaleLowerCase();
    return terms.every(term => title.includes(term));
  });
}

export function recentBoards(state) {
  const entries = Array.isArray(state.prefs.recent) ? state.prefs.recent : [];
  const live = new Map(state.boards.filter(b => !isArchived(state, b)).map(b => [b.id, b]));
  // No invented chronology for older states that have no activity log.
  return [...new Set(entries.length ? entries : [state.active])].map(id => live.get(id)).filter(Boolean).slice(0, 6);
}

export function assistantAvailable(state, sheet) {
  if (sheet?.kind !== 'Assistant' || !state.open.includes(sheet.boardId)) return false;
  const board = state.boards.find(b => b.id === sheet.boardId);
  return !!board && !isArchived(state, board) && (!sheet.moduleKey || board.app.modules.some(m => m.key === sheet.moduleKey));
}

// Distinct source boards may share keys. A group is consumed atomically so the
// app composer can preserve and remap internal references.
export function pickModules(selections, board, key, checked) {
  const previous = selections.find(s => s.boardId === board.id)?.keys ?? [];
  const keys = board.app.modules.map(m => m.key).filter(k => (key == null || k === key) ? checked : previous.includes(k));
  const item = { boardId: board.id, keys };
  if (!keys.length) return selections.filter(s => s.boardId !== board.id);
  return previous.length ? selections.map(s => s.boardId === board.id ? item : s) : [...selections, item];
}

export function stalePreview(draft, state) {
  const board = state.boards.find(b => b.id === draft.boardId);
  return draft.type === 'revise' && (!board || draft.version !== board.version || isArchived(state, board));
}

export function previewCommand(draft, app, state) {
  if (stalePreview(draft, state)) throw Error('原工作台已变化，请先另存为独立台，或取消后重新编辑。');
  if (draft.type === 'revise') return { type: 'revise', app, boardId: draft.boardId };
  if (draft.type === 'saveAs') return { type: 'saveAs', app, boardId: draft.boardId };
  if (draft.type === 'createSpace') return { type: 'createSpace', app, project: draft.project };
  return { type: 'create', app, spaceId: draft.spaceId || null, project: draft.project };
}
