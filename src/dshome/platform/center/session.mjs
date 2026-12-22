// One writer per plugin API, not per tab or React mount. Never replay a lost receipt.
const sessions = new WeakMap();

export function centerSession(api) {
  if (!sessions.has(api)) sessions.set(api, createSession(api));
  return sessions.get(api);
}

export function createSession(api) {
  const listeners = new Set();
  const flushers = new Map();
  const local = { focus: new Map(), ui: { group: 'Home', prompt: '', query: '', sheet: null } };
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
      unsubscribe = api.subscribe?.(() => interrupt()) || (() => {});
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
  // Keep the form and busy state in the same lifetime as pending writes. A
  // response after a React remount must update the new subscriber, not a dead hook.
  function update(patch) {
    if (['sheet', 'home', 'group', 'query'].some(key => Object.hasOwn(patch, key) && patch[key] !== local.ui[key])) design?.abort();
    local.ui = { ...local.ui, ...patch };
    const draft = local.ui.sheet;
    api.setDirty?.('center:form', !!(local.ui.prompt || draft && (draft.kind === 'Preview' || draft.text || draft.name ||
      draft.prefs || draft.selections || Object.hasOwn(draft, 'project') || Object.hasOwn(draft, 'spaceProject'))));
    for (const fn of listeners) fn();
  }
  // Registration survives a slot unmount so generation changes cannot be missed.
  // The API owns the listener set and disposes it with its plugin lifetime.
  return {
    local, dispatch, reload, connect, beginDesign, update, view: () => local.ui,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    read: () => snapshot,
    dismiss() { if (!snapshot.blocked) publish({ issue: '' }); },
    registerFlush(id, fn) {
      flushers.set(id, fn);
      return () => { if (flushers.get(id) === fn) flushers.delete(id); };
    },
    async flush(ids) {
      const ticket = generation;
      for (const id of new Set(ids)) {
        if (snapshot.blocked || snapshot.loading || ticket !== generation) throw stale();
        await flushers.get(id)?.();
      }
      if (ticket !== generation) throw stale();
    },
  };
}

export function boardsFor(state, group, query = '') {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const spaces = new Map(state.spaces.map(s => [s.id, s]));
  return state.boards.filter(board => {
    if (board.archived !== (group === 'archive')) return false;
    const space = spaces.get(board.spaceId);
    if (group === 'favorites' && !board.favorite || group === 'solo' && space ||
        group === 'spaces' && space?.boardId !== board.id || group === 'open' && !state.open.includes(board.id)) return false;
    const title = [board.id, board.name, board.project, space?.name, space?.project,
      ...board.instances.map(m => m.project), ...board.app.modules.flatMap(m => [m.title, m.key])].join(' ').toLocaleLowerCase();
    return terms.every(term => title.includes(term));
  });
}

export function recentBoards(state) {
  const entries = Array.isArray(state.prefs.recent) ? state.prefs.recent : [];
  const live = new Map(state.boards.filter(b => !b.archived).map(b => [b.id, b]));
  // No invented chronology for older states that have no activity log.
  return [...new Set(entries.length ? entries : [state.active])].map(id => live.get(id)).filter(Boolean).slice(0, 6);
}

export function assistantAvailable(state, sheet) {
  if (sheet?.kind !== 'Assistant' || !state.open.includes(sheet.boardId)) return false;
  const board = state.boards.find(b => b.id === sheet.boardId);
  return !!board && !board.archived && (!sheet.moduleKey || board.app.modules.some(m => m.key === sheet.moduleKey));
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
  return draft.type === 'revise' && (!board || draft.version !== board.version || board.archived);
}

export function previewCommand(draft, app, state) {
  if (stalePreview(draft, state)) throw Error('原工作台已变化，请先另存为独立台，或取消后重新编辑。');
  if (draft.type === 'revise') return { type: 'revise', app, boardId: draft.boardId };
  if (draft.type === 'saveAs') return { type: 'saveAs', app, boardId: draft.boardId };
  if (draft.type === 'createSpace') return { type: 'createSpace', app, project: draft.project };
  return { type: 'create', app, spaceId: draft.spaceId || null, project: draft.project };
}
