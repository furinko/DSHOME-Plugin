import { resultSchema } from '../data/wire.mjs';
import { changesManuscript } from '../data/manuscript.mjs';
import { mainScope } from '../ui/bridge.mjs';

// The session anchor and panel are necessary, not sufficient. The UI also
// matches the live frame, dock and entry before it may issue a request.
export function mainSession(list, panel) {
  return panel?.activePanelId === null ? mainScope(list) || null : null;
}

export function createBridge(ctx, t) {
  const generation = ctx.connection.generation, list = ctx.sessions.list, panel = ctx.layout.panelInfo;
  const current = () => panel.getSnapshot()?.activePanelId === null ? mainScope(list.getSnapshot()) : false;
  const listeners = new Set();
  let namespace, closed = false, epoch = new AbortController();
  let session = current(), connection = generation.getSnapshot();
  function invalidate() {
    const previous = epoch;
    epoch = new AbortController();
    previous.abort();
    for (const fn of listeners) fn();
  }
  function sync() {
    const id = current(), next = generation.getSnapshot();
    if (closed || (session === id && connection === next)) return;
    session = id;
    connection = next;
    invalidate();
  }
  const off = [generation, list, panel].map(source => source.subscribe(sync));
  function bind(remote) {
    if (closed) return () => {};
    const lease = { remote };
    namespace = lease;
    invalidate();
    return () => {
      if (namespace !== lease) return;
      namespace = undefined;
      invalidate();
    };
  }
  const available = () => !closed && !!namespace && !!connection && !connection.signal?.aborted;
  const failure = (key, extra) => ({ ok: false, error: t(key), ...extra });
  async function run(sessionId, cmd, signal) {
    sync();
    if (signal?.aborted) return failure('entryCancelled', { aborted: true });
    if (!available()) return failure('entryOffline', { disconnected: true });
    if (!sessionId || sessionId !== session) return failure('entryChanged', { aborted: true });
    const owner = namespace, active = epoch, carrier = connection;
    const life = AbortSignal.any([signal, active.signal, carrier.signal].filter(Boolean));
    const write = cmd?.action === 'manuscript' ? changesManuscript(cmd.request?.action) : cmd?.action !== 'list' && cmd?.action !== 'get';
    const unknown = write ? { uncertain: true } : {};
    let reply;
    try {
      reply = await owner.remote.run(sessionId, cmd, life);
    } catch {
      // A withdrawn method rejects instead of returning a carrier failure.
      reply = null;
    }
    if (signal?.aborted) return failure('entryCancelled', { aborted: true, ...unknown });
    if (!available() || owner !== namespace || carrier !== generation.getSnapshot()) {
      return failure('entryOffline', { disconnected: true, ...unknown });
    }
    if (active !== epoch || life.aborted || sessionId !== current()) {
      return failure('entryChanged', { aborted: true, ...unknown });
    }
    // Gateway and the application have separate result envelopes. Never retry
    // a write, report an ambiguous receipt, or forward a transport stack.
    if (reply?.ok !== true) {
      const code = reply?.error?.code;
      if (code === 'gateway/input-invalid' || code === 'remote-access/denied') {
        return failure(code === 'remote-access/denied' ? 'entryDenied' : 'entryInvalid');
      }
      return failure('entryOffline', { disconnected: true, ...unknown });
    }
    const result = resultSchema.safeParse(reply.value);
    if (!result.success) return failure('entryInvalid', unknown);
    const value = result.data;
    if (!value.ok) return value;
    if (cmd?.action === 'manuscript') {
      try {
        if (value.source !== cmd.source) throw Error();
        const data = JSON.parse(value.manuscript);
        if (data?.ok === false && typeof data.error === 'string' && typeof data.code === 'string') return data;
        if (data?.ok !== true || data.source !== cmd.source) throw Error();
        if (cmd.request.action === 'handoff' ? typeof data.prompt !== 'string' : !Array.isArray(data.books)) throw Error();
        return data;
      } catch { return failure('entryInvalid', unknown); }
    }
    const { scene, scenes } = value;
    const matched = cmd?.action === 'list'
      ? Array.isArray(scenes) && new Set(scenes.map(item => item.id)).size === scenes.length
      : scene && scene.id === cmd?.id && scene.rowCount === scene.rows.length && scene.rowIds.length === scene.rowCount
        && (!write || scene.revision === (cmd?.expectedRevision ?? 0) + 1);
    return matched ? value : failure('entryInvalid', unknown);
  }
  run.available = available;
  run.scope = current;
  run.owns = id => current() === id;
  run.subscribe = fn => {
    if (!closed) listeners.add(fn);
    return () => listeners.delete(fn);
  };
  return { bind, run, dispose() {
    if (closed) return;
    closed = true;
    for (const release of off) release();
    namespace = undefined;
    listeners.clear();
    epoch.abort();
  } };
}

// One mount per Remote service lifetime. A physical carrier generation change
// cancels requests but is *not* a reason to register the descriptors again.
export function mountRemote(ctx, info, bridge, namespace = 'dshomeWhale') {
  // Make acquisition part of fiber startup, not an unawaited child effect.
  return ctx.inject(['remote'], async function* ownRemote(owner) {
    let release;
    try { release = await owner.remote.$mount(info); }
    catch { return; } // Remain unavailable; never borrow someone else's namespace.
    yield release;
    const lease = owner.inject([`remote.${namespace}`], child => bridge.bind(child.get('remote')[namespace]));
    yield () => lease.dispose();
    await lease;
  });
}
