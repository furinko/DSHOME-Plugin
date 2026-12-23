import { createEngine } from '../engine/index.mjs';
import { preflightStage } from './locale.mjs';

// One studio per mounted plugin API. A tab owns its request, job and unsaved edits,
// not the React mount (leaving the main panel can unmount that entire subtree).
const sessions = new WeakMap();
export function studioSession(api) {
  if (!sessions.has(api)) sessions.set(api, createStudioSession(api));
  return sessions.get(api);
}
export function disposeStudio(api) {
  sessions.get(api)?.dispose();
  sessions.delete(api);
}

const blank = () => ({ root: '', project: '', prompt: '', text: '', name: '', parts: [], reply: '' });
const idle = () => ({ form: blank(), job: null, replies: [], lastFailure: null, trial: null, resolutions: {}, issue: null, scenario: null, amendment: null, stopFailed: false, stopToDesk: false,
  valid: true, pending: null, checked: false, busy: '', notice: '', stale: false, expired: false, changes: [], ui: {}, checking: false, readiness: null });
const failure = e => ({ code: String(e?.code || 'FAILED'), message: String(e?.publicMessage || e?.message || '').slice(0, 800) });
const live = job => ['running', 'ready', 'question'].includes(job?.status);
export const scenarioBusy = s => Boolean(s.scenario?.pending || s.scenario?.dirty);
export const isDirty = s => Boolean(s.pending || live(s.job) || !s.valid || s.changes.length || s.form.modified || s.busy || scenarioBusy(s));
const tabStatus = s => ({ name: s.board?.name || s.job?.draft?.definition?.name || '', dirty: isDirty(s),
  working: s.job?.status === 'running' || !!s.busy, locked: !!s.scenario?.pending || !!s.pending || !!s.busy,
  page: s.page, id: s.board?.id });
const saved = board => ({ ...idle(), page: 'desk', board, data: board.data });

export function createStudioSession(api, { pollMs = 950, renewMs = 25000, newId = () => crypto.randomUUID() } = {}) {
  const listeners = new Set();
  let snap = { tabs: [], active: null, beside: null, boards: [], loading: false, issue: null };
  let disposed = false, counter = 0, catalog, unsubscribe, lastKey, connected = false;
  function publish(patch) {
    if (disposed) return;
    snap = { ...snap, ...patch };
    api.setDirty?.('studio:tabs', snap.tabs.some(t => isDirty(t.read())));
    for (const listener of listeners) listener();
  }
  const select = tab => publish({ active: tab?.key ?? null,
    beside: !tab ? null : tab.key === snap.beside ? snap.active : snap.beside });
  function compare(tab) {
    if (tab && (!contains(tab) || tab.key === snap.active || !snap.active)) return;
    publish({ beside: tab?.key ?? null });
  }
  const contains = tab => !disposed && snap.tabs.includes(tab);
  const raise = e => publish({ issue: failure(e) });
  async function reload() {
    if (disposed) return;
    catalog?.abort();
    const ctrl = catalog = new AbortController();
    publish({ loading: true, issue: null });
    try {
      const { boards } = await api.studio({ action: 'list' }, ctrl.signal);
      if (!Array.isArray(boards)) throw Error('INVALID');
      if (!ctrl.signal.aborted) publish({ boards });
    } catch (e) { if (!ctrl.signal.aborted) raise(e); }
    finally { if (!ctrl.signal.aborted) publish({ loading: false }); }
  }
  function connect() {
    if (connected || disposed) return;
    connected = true;
    unsubscribe = api.subscribe?.(() => {
      catalog?.abort();
      for (const tab of snap.tabs) tab.interrupt();
      publish({ loading: false, issue: { code: 'DISCONNECTED' } });
    });
    void reload();
  }
  function close(tab) {
    if (!contains(tab) || tab.read().pending || tab.read().scenario?.pending) return;
    const tabs = snap.tabs.filter(t => t !== tab);
    const active = tab.key === snap.active ? snap.beside ?? tabs.at(-1)?.key ?? null : snap.active;
    publish({ tabs, active, beside: [active, tab.key].includes(snap.beside) ? null : snap.beside });
    tab.dispose();
  }
  function open(page, { id, ...form } = {}) {
    if (disposed) return;
    const found = id && snap.tabs.find(tab => tab.id() === id);
    if (found) { select(found); return found; }
    const tab = makeTab(++counter, page, form, id);
    publish({ tabs: [...snap.tabs, tab], active: tab.key });
    if (id) void tab.load();
    return tab;
  }
  function navigate({ navigationKey, initialMode, initialBoardId, legacyBoardId }) {
    if (lastKey === navigationKey && lastKey !== undefined) return;
    lastKey = navigationKey;
    if (initialMode === 'open' && initialBoardId) open('desk', { id: initialBoardId });
    else if (initialMode === 'upgrade') open('upgrade', { boardId: legacyBoardId || initialBoardId });
    else if (initialMode === 'create') open('create');
    else if (initialMode !== 'resume') select(null);
  }
  function release(job) {
    if (!live(job)) return;
    // Best effort on teardown. A user-initiated stop separately awaits its receipt.
    try { Promise.resolve(api.studio({ action: 'stop', jobId: job.jobId })).catch(() => {}); } catch { /* disconnect revokes */ }
  }
  function makeTab(key, page, fields, requestedId) {
    let s = { ...idle(), page, instance: 0, form: { ...blank(), ...fields } };
    let flight, watcher, timer, lease, heartbeat, closed = false;
    const subscribe = new Set();
    function set(patch) {
      if (closed || disposed) return;
      const before = tabStatus(s);
      if ('checking' in patch && patch.checking !== s.checking) {
        if (s.busy === 'preflight') { flight?.abort(); flight = null; patch = { busy: '', ...patch }; }
        patch = { ...patch, readiness: null };
      }
      s = { ...s, ...patch };
      const after = tabStatus(s);
      if (Object.keys(before).some(k => before[k] !== after[k])) publish({ tabs: [...snap.tabs] });
      for (const notify of subscribe) notify();
    }
    const fresh = patch => set({ instance: s.instance + 1, valid: true, ...patch });
    const fail = err => set({ issue: failure(err) });
    const clearPoll = () => { clearTimeout(timer); watcher?.abort(); watcher = undefined; };
    function clearLease() {
      clearInterval(heartbeat); heartbeat = undefined;
      lease?.abort(); lease = undefined;
    }
    async function renew() {
      if (closed || disposed || lease || s.pending || !live(s.job) || s.expired) return;
      const ctrl = lease = new AbortController();
      const { jobId, revision, status } = s.job;
      const current = () => !closed && !disposed && !ctrl.signal.aborted && lease === ctrl && !s.pending &&
        s.job?.jobId === jobId && s.job.revision === revision && s.job.status === status;
      try {
        const result = await api.studio({ action: 'renew', jobId }, ctrl.signal);
        if (!result?.alive) throw Error('Expired');
      } catch (e) {
        if (!current()) return;
        if (status === 'running' && e?.code === 'CANCELLED') {
          // A finished job can reject renewal before the next scheduled poll.
          // Replace that poll with one terminal-only read, sharing its abort path.
          clearPoll(); watcher = ctrl;
          let terminal;
          try { terminal = await api.studio({ action: 'poll', jobId }, ctrl.signal); }
          catch { /* Unverified terminal state: keep the existing expiry guard. */ }
          if (!current()) return;
          if (terminal?.jobId === jobId && terminal.revision === revision && ['failed', 'stopped'].includes(terminal.status)) {
            return accept(terminal);
          }
        }
        clearPoll(); clearLease(); release(s.job);
        if (s.busy === 'revise' || s.busy === 'amend') { flight?.abort(); flight = null; }
        set({ busy: '', expired: true, stale: true, stalled: true, issue: { code: 'Expired' } });
      } finally { if (lease === ctrl) lease = undefined; }
    }
    function accept(job, reply) {
      clearPoll();
      const { status, revision, jobId } = job;
      if (!jobId || (s.job && (s.job.jobId !== jobId || s.job.revision > revision))) throw Error('STALE');
      if (!live(job)) clearLease();
      else if (!heartbeat && ['create', 'refresh', 'bind'].includes(s.page)) heartbeat = setInterval(renew, renewMs);
      const patch = { job, amendment: null, form: { ...s.form, reply: '' }, issue: null, trial: null, resolutions: {}, stalled: false, checking: false };
      if (s.page === 'create') {
        // Local reference only. Never merge old replies into a fresh request or
        // retain the failed draft, a revoked ticket or a grant in the record.
        patch.replies = reply ? [...s.replies, reply] : s.job ? s.replies : [];
        patch.lastFailure = status === 'failed' ? { error: job.error, events: job.events ?? [], replies: patch.replies } : null;
      }
      if (status === 'running' && s.job?.status === 'running') set(patch);
      else fresh(patch);
      if (status === 'running') timer = setTimeout(poll, pollMs);
    }
    async function poll() {
      if (closed || disposed || flight || (watcher && watcher === lease) || s.expired || s.job?.status !== 'running') return;
      clearPoll();
      const ctrl = watcher = new AbortController();
      const { jobId } = s.job;
      set({ stalled: false });
      try {
        const job = await api.studio({ action: 'poll', jobId }, ctrl.signal);
        if (!ctrl.signal.aborted) accept(job);
      } catch (e) { if (!ctrl.signal.aborted) set({ stalled: true, issue: failure(e) }); }
    }
    function showBoard(board, notice = '', retain = false) {
      if (!board || !board.id || (requestedId && requestedId !== board.id)) throw Error('INVALID');
      requestedId = board.id;
      clearLease();
      fresh({ ...saved(board), ui: retain ? s.ui : {}, notice });
    }
    async function call(request, then, write = false, before) {
      if (closed || disposed || flight || (s.pending && request.action !== 'receipt')) return;
      const ctrl = flight = new AbortController();
      const action = request.action;
      set({ busy: action, issue: null, notice: '', ...(write && { pending: request.requestId }) });
      try {
        if (before) await before();
        if (ctrl.signal.aborted) return;
        const result = await api.studio(request, ctrl.signal);
        if (ctrl.signal.aborted) {
          if (result?.jobId && action !== 'stop') release(result);
          return;
        }
        if (s.busy === 'stopping' && result?.jobId) {
          // Do not abort the ticket RPC: the bridge cannot deliver an id after
          // abort. Release it before ever publishing the job as usable.
          flight = null;
          set({ job: result, busy: 'stop' });
          return stop();
        }
        then(result);
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const known = ['INVALID', 'CAPACITY', 'DENIED', 'NOT_FOUND', 'STALE', 'CANCELLED'].includes(e?.code);
        const stale = ['STALE', 'NOT_FOUND', 'DENIED', 'CANCELLED'].includes(e?.code);
        if (action === 'stop' && ['NOT_FOUND', 'CANCELLED'].includes(e?.code)) then(null, true);
        else set({ issue: failure(e), ...(write && known && { pending: null }), ...(stale && write && { stale: true }) });
      } finally {
        if (ctrl === flight) { flight = null; set({ busy: '' }); }
      }
    }
    function write(request) {
      if (flight || s.pending || s.stale || scenarioBusy(s) || !s.valid || closed || disposed) return;
      return call({ ...request, requestId: newId() }, board => {
        showBoard(board, 'Saved', request.action === 'edit');
        void reload();
      }, true);
    }
    function run(request, before) {
      if (s.job || !s.valid) return;
      return call(request, accept, false, before);
    }
    function clearPreflight() {
      if (s.busy === 'preflight') {
        flight?.abort(); flight = null;
        set({ busy: '', readiness: null });
      } else if (s.readiness) set({ readiness: null });
    }
    // This check is not authorization. Share the tab's RPC lock with start,
    // but never pass through the review object, a job or an exception string.
    async function preflight() {
      if (disposed || closed || flight || s.busy || s.pending || s.job || s.page !== 'create' || !s.checking) return;
      const { provider, model, root } = s.checking;
      const ctrl = flight = new AbortController();
      set({ busy: 'preflight', readiness: null, issue: null });
      let readiness;
      try {
        const result = await api.studio({ action: 'preflight', provider, model, withSource: !!root }, ctrl.signal);
        readiness = { ok: result?.ok === true };
      } catch (e) {
        readiness = { ok: false, stage: preflightStage(e) };
      }
      if (ctrl === flight && !ctrl.signal.aborted) {
        flight = null;
        set({ busy: '', readiness });
      }
    }
    function binding(instance, action, request, signal) {
      if (s.instance !== instance || s.page !== 'bind' || s.job || closed || disposed || s.busy || s.pending ||
          !s.board || request.id !== s.board.id || request.expectedRevision !== s.board.revision) throw Error('STALE');
      if (request.action !== action || !['inspectBinding', 'bind'].includes(action) || request.consent !== true) throw Error('DENIED');
      return action === 'bind' ? run(request) : api.studio(request, signal);
    }
    function leaveRefresh(instance, toDesk) {
      if (s.instance !== instance || s.page !== 'refresh' || !s.board || !s.job?.refresh || s.job.status !== 'ready' ||
          s.busy || flight || s.stopFailed) return;
      return stopJob(toDesk);
    }
    function stop() { return stopJob(s.stopToDesk); }
    function stopJob(toDesk) {
      if (s.pending || closed || disposed || (flight && s.busy === 'stop')) return;
      clearPoll(); clearLease();
      if (flight && !s.job && ['start', 'refresh', 'bind', 'stopping'].includes(s.busy)) {
        set({ busy: 'stopping', checking: false });
        return;
      }
      flight?.abort(); flight = null;
      const job = s.job;
      const done = (receipt, gone) => {
        // A stop may already have revoked this ticket. Otherwise the response
        // must identify this exact preview and cannot be a commit or live job.
        if (job?.refresh && !gone && (receipt?.jobId !== job.jobId || receipt.revision !== job.revision ||
            !['stopped', 'failed'].includes(receipt.status))) return;
        if (toDesk) return fresh({ ...saved(s.board), ui: s.ui });
        fresh({ job: null, busy: '', trial: null, checking: false, stalled: false, stale: false, amendment: null,
          resolutions: {}, stopFailed: false, stopToDesk: false, expired: false, replies: [], notice: job?.status === 'failed' ? '' : 'Stopped', issue: null });
      };
      if (!live(job)) return done(null, true);
      set({ stale: true, stalled: true, stopFailed: true, stopToDesk: toDesk });
      return call({ action: 'stop', jobId: job.jobId }, done);
    }
    function interrupt() {
      clearPoll(); clearLease(); release(s.job);
      flight?.abort(); flight = null;
      if (s.job?.status === 'ready' && !s.pending) {
        set({ busy: '', expired: true, stale: true, issue: { code: 'Expired' } });
      } else if (s.pending || s.job || s.busy || s.checking) fresh({ busy: '', job: null, checking: false, trial: null,
        issue: { code: 'DISCONNECTED' }, stalled: false });
    }
    function reset() {
      if (s.busy || s.pending) return;
      clearPoll(); clearLease(); release(s.job);
      if (s.board) fresh(saved(s.board));
      else close(tab);
    }
    function confirm() {
      const job = s.job;
      if (job?.status !== 'ready' || s.trial || !job.draft || s.form.reply.trim() || s.amendment) return;
      const request = { action: 'confirm', jobId: job.jobId, revision: job.revision, confirm: true };
      if (job.refresh) {
        if (!job.refresh.conflicts.every(c => ['local', 'source'].includes(s.resolutions[c.conflictId]))) return;
        request.resolutions = s.resolutions;
      }
      return write(request);
    }
    const tab = {
      key, id: () => requestedId, read: () => s,
      subscribe: fn => { subscribe.add(fn); return () => subscribe.delete(fn); },
      set, fail, run, poll, confirm, interrupt, stop, reset, binding, preflight, clearPreflight,
      cancelRefresh: instance => leaveRefresh(instance, true),
      editRefresh: instance => leaveRefresh(instance, false),
      close: () => close(tab),
      amend(patch, modified = true) {
        if (!s.busy && !s.pending) set({ form: { ...s.form, ...patch, ...(modified && { modified: true }) }, issue: null, notice: '' });
      },
      begin(next, form = {}) {
        if (s.busy || s.pending || s.changes.length || !s.valid || s.job || scenarioBusy(s)) return;
        fresh({ ...idle(), ui: s.ui, page: next, form: { ...blank(), ...form } });
      },
      load: () => !scenarioBusy(s) && call({ action: 'get', id: requestedId }, board => showBoard(board)),
      editDraft() {
        if (s.stale || s.busy || s.pending || !s.valid || s.trial || s.job?.status !== 'ready' || s.job.refresh || s.form.reply.trim()) return;
        fresh({ amendment: s.job.draft.definition });
      },
      cancelDraftEdit() { fresh({ amendment: null, issue: null }); },
      previewAmendment() {
        if (s.stale || !s.valid || !s.amendment || s.job?.status !== 'ready') return;
        const definition = s.amendment;
        return call({ action: 'amend', jobId: s.job.jobId, revision: s.job.revision, definition }, updated => {
          accept(updated);
          if (s.page === 'manual') set({ form: { ...s.form, definition } });
        });
      },
      scenario(instance, state) {
        if (instance === s.instance && s.page === 'desk') set({ scenario: state });
      },
      applyScenario(instance, actions) {
        if (!s.board || s.page !== 'desk' || instance !== s.instance || s.stale || isDirty(s)) throw Error('STALE');
        if (!Array.isArray(actions) || actions.length < 1 || actions.length > 100 || actions.some(a => a.type !== 'edit')) throw Error('INVALID');
        const engine = createEngine(s.board.definition);
        let next = { data: s.data, ui: s.ui };
        for (const action of actions) next = engine.applyAction(next.data, next.ui, action);
        set({ data: next.data, ui: next.ui, changes: [...actions], notice: 'ScenarioApplied' });
      },
      revise(prompt) {
        if (s.stale || !s.valid || s.page !== 'create' || !['question', 'ready'].includes(s.job?.status) || !prompt.trim() || s.trial) return;
        return call({ action: 'revise', jobId: s.job.jobId, revision: s.job.revision, prompt: prompt.trim() }, job => accept(job, prompt));
      },
      action(instance, action, next) {
        if (instance !== s.instance || s.busy || s.pending || s.stale || scenarioBusy(s)) throw Error('STALE');
        if (s.job?.status === 'ready') set({ trial: next.data });
        else if (s.page === 'desk' && s.board) {
          const last = s.changes.at(-1);
          // Text fields and sliders can emit an update per keystroke. Do not
          // collapse across intervening operations (including transitions).
          const replace = action.type === 'edit' && last?.type === 'edit' &&
            ['table', 'id', 'field'].every(k => action[k] === last[k]);
          const changes = [...(replace ? s.changes.slice(0, -1) : s.changes), action];
          if (changes.length > 512) throw Error('请先保存已有修改再继续（512 条）。Save current changes before continuing.');
          set({ data: next.data, changes, notice: '' });
        }
        else throw Error('STALE');
      },
      resolve(id, option) { fresh({ resolutions: { ...s.resolutions, [id]: option }, trial: null }); },
      untrial() { fresh({ trial: null }); },
      edit() {
        if (s.page === 'desk' && s.changes.length) return write({ action: 'edit', id: s.board.id, expectedRevision: s.board.revision, actions: s.changes });
      },
      restore(revision) {
        if (s.page === 'history' && s.form.snapshot?.revision === revision) return write({ action: 'restore', id: s.board.id,
          expectedRevision: s.board.revision, revision, confirm: true });
      },
      verify() {
        if (!s.pending) return;
        return call({ action: 'receipt', requestId: s.pending }, ({ board }) => {
          if (board) showBoard(board, 'Saved');
          else set({ issue: { code: 'NO_RECEIPT' }, checked: true });
          void reload();
        });
      },
      abandonReceipt() {
        if (!s.pending || !s.checked || s.busy) return;
        set({ pending: null, checked: false, stale: true, issue: { code: 'STALE' } });
      },
      history() {
        tab.begin('history');
        if (s.page === 'history') return call({ action: 'history', id: s.board.id }, ({ boards }) => set({ form: { ...s.form, history: boards } }));
      },
      inspect(revision) {
        return call({ action: 'get', id: s.board.id, revision }, snapshot => fresh({ form: { ...s.form, snapshot } }));
      },
      share() {
        tab.begin('share');
        if (s.page === 'share') return call({ action: 'export', id: s.board.id, revision: s.board.revision }, ({ text }) => set({ form: { ...s.form, text } }));
      },
      part(id, selected) {
        const parts = s.form.parts.filter(p => p.id !== id);
        if (!selected) return tab.amend({ parts });
        return call({ action: 'get', id }, ({ definition, revision }) => set({ form: { ...s.form, modified: true,
          parts: [...parts, { id, revision, views: definition.views, keys: definition.views.map(v => v.key) }] } }));
      },
      dispose() {
        closed = true;
        clearPoll(); clearLease(); flight?.abort();
        if (!s.pending) release(s.job);
        subscribe.clear();
      },
    };
    return tab;
  }
  return {
    connect, navigate, open, reload, select, compare, close, read: () => snap,
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    dispose() {
      disposed = true; catalog?.abort(); unsubscribe?.();
      for (const tab of snap.tabs) tab.dispose();
      listeners.clear(); api.setDirty?.('studio:tabs', false);
    },
  };
}
