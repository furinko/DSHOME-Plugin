import { mainSession } from '../entry/bridge.mjs';
import { commandSchema, maxBytes, relativePath, remoteInfo, resultSchema, service } from './wire.mjs';

// UI translates these stable codes. Never surface a transport stack, local
// filename or arbitrary provider error as user-facing text.
function fail(code) { throw Object.assign(Error(code), { code }); }
const mounts = new WeakMap();

// Only use the namespace that this instance installed. A collision, unload
// or a failed $mount must not cause a fallback to somebody else's Remote.
export function mountWorkspace(ctx) {
  const mount = {};
  mounts.set(ctx, mount);
  const fiber = ctx.inject(['remote'], async function* (owner) {
    let release;
    try { release = await owner.remote.$mount(remoteInfo); }
    catch { return; }
    yield release;
    const lease = owner.inject(['remote.' + service], child => {
      const life = new AbortController();
      const endpoint = { remote: child.get('remote')[service], signal: life.signal };
      mount.endpoint = endpoint;
      return () => {
        life.abort();
        if (mount.endpoint === endpoint) mount.endpoint = undefined;
      };
    });
    yield () => lease.dispose();
    await lease;
  });
  const dispose = () => {
    if (mounts.get(ctx) === mount) mounts.delete(ctx);
    return fiber.dispose();
  };
  dispose.ready = fiber;
  return dispose;
}

function webpage(value) {
  // URL alone would repair a missing slash, a backslash or embedded tabs.
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > 8192
    || /[\s\\\x00-\x1f\x7f]/u.test(value) || !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)) fail('INVALID_URL');
  let url;
  try { url = new URL(value); } catch { fail('INVALID_URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password
    || url.origin === globalThis.location?.origin) fail('INVALID_URL');
  return url.href;
}

export function createWorkspaceAdapter(ctx, sessionId) {
  const sessions = ctx?.sessions, list = sessions?.list, panel = ctx?.layout?.panelInfo, generation = ctx?.connection?.generation;
  const status = ctx?.uiSession?.sessionStatus;
  let project, disposed = false, epoch = new AbortController();
  function suspend() {
    const prior = epoch;
    epoch = new AbortController();
    prior.abort();
  }
  function capture() {
    if (disposed) fail('STALE');
    const current = () => mainSession(list?.getSnapshot(), panel?.getSnapshot());
    const session = sessions?.binding?.(sessionId)?.session;
    const carrier = generation?.getSnapshot();
    if (!sessionId || !list || !panel || !carrier || carrier.signal?.aborted) fail('UNAVAILABLE');
    const owner = () => !disposed && current() === sessionId && generation.getSnapshot() === carrier
      && !carrier.signal?.aborted && session?.sessionId === sessionId
      && sessions.binding(sessionId)?.session === session
      && session.getSnapshot().sessionId === sessionId && session.getSnapshot().openState === 'open' && !session.getSnapshot().removed;
    const valid = () => owner() && status?.getSnapshot().get(sessionId)?.pendingInteraction == null;
    if (!valid()) fail('STALE');
    return { session, carrier, valid, owner };
  }

  async function execute(request) {
    const { session, carrier, valid, owner } = capture();
    const endpoint = mounts.get(ctx)?.endpoint;
    if (!endpoint?.remote?.run) fail('UNAVAILABLE');
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, epoch.signal, endpoint.signal, carrier.signal].filter(Boolean));
    let saving = false, interrupted = false, detached = false;
    const check = () => {
      if (signal.aborted || !valid() || mounts.get(ctx)?.endpoint !== endpoint) {
        if (saving) fail('UNCERTAIN');
        if (interrupted && !detached && owner() && mounts.get(ctx)?.endpoint === endpoint) fail('INTERRUPTED');
        fail('STALE');
      }
    };
    // Observe only in-flight operations, including a round trip A → B → A.
    const sync = () => {
      if (valid()) return;
      if (owner()) interrupted = true;
      else detached = true;
      abort.abort();
    };
    const off = [generation, list, panel, session, status].filter(Boolean).map(source => source.subscribe(sync));
    async function invoke(cmd) {
      check();
      if (!commandSchema.safeParse(cmd).success) fail('INVALID_PATH');
      saving = cmd.action === 'save';
      let reply;
      try { reply = await endpoint.remote.run(sessionId, cmd, signal); }
      catch { check(); fail(saving ? 'UNCERTAIN' : 'UNAVAILABLE'); }
      check();
      if (reply?.ok !== true) {
        const code = reply?.error?.code;
        if (code === 'remote-access/denied') fail('DENIED');
        if (code === 'gateway/lookup-not-found') fail('STALE');
        if (code === 'gateway/input-invalid') fail('INVALID_PATH');
        fail(saving ? 'UNCERTAIN' : 'UNAVAILABLE');
      }
      const result = resultSchema.safeParse(reply.value);
      if (!result.success) fail(saving ? 'UNCERTAIN' : 'FAILED');
      const value = result.data;
      if (!value.ok) fail(value.code);
      if (value.sessionId !== sessionId || value.action !== cmd.action || value.path !== cmd.path || value.query !== cmd.query
        || (project && (value.projectId !== project.projectId || value.root !== project.root))) fail(saving ? 'UNCERTAIN' : 'STALE');
      return value;
    }
    try {
      if (!project) {
        const first = await invoke({ action: 'project' });
        check();
        if (project && (first.projectId !== project.projectId || first.root !== project.root)) fail('STALE');
        project = first;
      }
      const value = await invoke(request.action === 'project' ? request : { ...request, projectId: project.projectId });
      check();
      return value;
    } finally { for (const release of off) release(); }
  }

  async function open(kind, url) {
    const owner = epoch;
    const { valid } = capture();
    // A terminal belongs to the Session's current cwd. If the user was
    // browsing a specific project, don't silently open in a different one.
    if (kind === 'terminal' && project) await execute({ action: 'project' });
    if (owner.signal.aborted || !valid()) fail('STALE');
    const right = ctx.get?.('sidebarRight'), tabs = ctx.get?.('sidebarRightTabs');
    if (!right?.openTab || tabs?.get(kind)?.id !== '@deepseek-ai/dsh-client-ui-sidebar-' + kind) fail('UNAVAILABLE');
    if (!valid() || right.mounted?.getSnapshot() !== sessionId) fail('STALE');
    try {
      if (kind === 'browser') right.openTab(kind, { params: { url } });
      else right.openTab(kind);
    } catch { fail('UNAVAILABLE'); }
    if (!valid() || right.mounted.getSnapshot() !== sessionId) fail('STALE');
    if (!right.isExpanded?.() || right.active?.()?.kind !== kind) fail('UNAVAILABLE');
  }

  return Object.freeze({
    async list(path = '') {
      if (path !== '' && !relativePath.safeParse(path).success) fail('INVALID_PATH');
      const { entries, root, truncated } = await execute({ action: 'list', path });
      return { path, root, truncated, entries: entries.map(row => ({ ...row, path: path ? path + '/' + row.name : row.name })) };
    },
    async search(query) {
      const { entries, root, truncated } = await execute({ action: 'search', query });
      return { root, entries, truncated };
    },
    async read(path) {
      if (!relativePath.safeParse(path).success) fail('INVALID_PATH');
      const { root, text, version, readOnly } = await execute({ action: 'read', path });
      return { root, path, text, version, readOnly };
    },
    async save(path, text, version) {
      if (!relativePath.safeParse(path).success) fail('INVALID_PATH');
      if (!project || typeof version !== 'string' || !/^[0-9a-f]{64}$/.test(version)) fail('CONFLICT');
      if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) fail('NOT_TEXT');
      if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) fail('TOO_LARGE');
      const saved = await execute({ action: 'save', path, text, version });
      return { path, root: saved.root, version: saved.version };
    },
    openTerminal: () => open('terminal'),
    async openWeb(value) { return open('browser', webpage(value)); },
    suspend,
    dispose() { disposed = true; epoch.abort(); },
  });
}
