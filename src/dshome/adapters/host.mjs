import { createHmac, randomBytes } from 'node:crypto';
import { createWorkbenchFiles } from '../../workbench/files.mjs';
import { commandSchema, contribution, maxBytes, relativePath, safeName, service } from './wire.mjs';

const failure = code => ({ ok: false, code });
const refuse = code => { throw Object.assign(Error(code), { refusal: code }); };
function failureCode(error, publishing) {
  if (error?.refusal) return error.refusal;
  switch (error?.code) {
    case 'workbench/read-conflict': case 'workbench/target-changed': case 'FS_STALE_VERSION': return 'CONFLICT';
    case 'workbench/session-unavailable': case 'workbench/workspace-changed': return 'STALE';
    case 'workbench/read-only': return 'READ_ONLY';
    case 'workbench/not-text': case 'workbench/invalid-text': return 'NOT_TEXT';
    case 'workbench/too-large': case 'FS_TOO_LARGE': return 'TOO_LARGE';
    case 'workbench/not-regular-file': case 'workbench/not-directory': return 'INVALID_PATH';
    case 'workbench/outside-workspace': case 'FS_SANDBOX_DENIED': return 'DENIED';
    case 'workspace-file/search-failed': case 'workbench/policy-unavailable': return 'UNAVAILABLE';
    default: return publishing ? 'UNCERTAIN' : 'FAILED';
  }
}

// The UI receives neither a writable absolute target nor a bare FsVersion.
// Recompute this receipt from a fresh, confined read before every conditional
// replace. No open-file cache; changing the live Session also changes the key.
function receipt(key, path, file, text) {
  if (!file.version || !file.absolutePath) refuse('FAILED');
  return createHmac('sha256', key)
    .update(JSON.stringify([file.projectId, path, file.absolutePath, file.version]))
    .update(text).digest('hex');
}

export class ProjectFiles {
  constructor(ctx) {
    this.ctx = ctx;
    this.sessions = ctx.sessions;
    Object.defineProperty(this, Symbol.for('cordis.tracker'), { value: { associate: service, property: 'ctx' } });
    this.typertRemote = Object.freeze({ service: this, serviceKey: service, namespace: service });
    ctx.provide(service, this);
  }

  async run(agent, input, signal) {
    const peer = this.ctx.invocation?.peer;
    if (peer?.principal?.kind !== 'owner' || !peer.signal || peer.signal.aborted) return failure('DENIED');
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) return failure('INVALID_PATH');
    const scope = this.scope;
    if (!scope) return failure('UNAVAILABLE');
    const { fs, sandboxPolicy, keys } = scope;
    const life = AbortSignal.any([signal, peer.signal, scope.signal]);
    const session = agent?.session, sessionId = agent?.id;
    const check = () => {
      if (life.aborted || peer.principal.kind !== 'owner' || !sessionId || !session || session.id !== sessionId
        || agent.session !== session || this.sessions.get(sessionId) !== session) refuse('STALE');
      // This adapter owns only the local execution world. A selected remote
      // execution host must not silently fall back to this machine's cwd.
      if (this.ctx.get('workingDirectory')?.host(session)) refuse('UNAVAILABLE');
    };
    const { action, path, query, text, version } = parsed.data;
    let publishing = false;
    try {
      check();
      const policy = () => {
        check();
        const current = sandboxPolicy.resolve({ session });
        if (!current?.workspaceRoot || (current.sessionId !== undefined && current.sessionId !== sessionId)) refuse('STALE');
        return current;
      };
      const initial = policy();
      const current = () => {
        const next = policy();
        if (next.workspaceRoot !== initial.workspaceRoot) refuse('STALE');
        return next;
      };
      // Keep the old canonical-boundary, byte-limit and symlink checks. At
      // the final write seam ask again, after the last asynchronous stat, so
      // an intervening read-only switch or session retirement wins.
      const guarded = {
        ...Object.fromEntries(['resolve', 'stat', 'lstat', 'readBytes', 'processPath', 'fileUrl', 'contains', 'listDir']
          .map(name => [name, fs[name].bind(fs)])),
        writeText(target, content, intent, abort) {
          const fresh = current();
          if (fresh.mode === 'read-only') refuse('READ_ONLY');
          if (!['workspace-write', 'danger-full-access'].includes(fresh.mode)) refuse('DENIED');
          if (intent?.kind !== 'replaceIfVersion' || !intent.version) refuse('CONFLICT');
          publishing = true;
          return fs.writeText(target, content, intent, abort, fresh);
        },
      };
      const files = createWorkbenchFiles({ fs: guarded, sessions: this.sessions, sandboxPolicy: { resolve: current } });
      const project = await files.project(sessionId, peer, life);
      const { projectId, workspaceRoot: root } = project;
      const result = { ok: true, action, sessionId, projectId, root };
      current();
      if (action === 'project') return result;
      if (projectId !== parsed.data.projectId) refuse('STALE');
      if (action === 'list') {
        const page = await files.list(sessionId, path || '.', peer, life, projectId);
        current();
        const entries = page.entries.filter(row => row.type !== 'other' && safeName(row.name)
          && row.name.length + (path ? path.length + 1 : 0) <= 4096).map(({ name, type: kind }) => ({ name, kind }));
        return { ...result, path, entries, truncated: page.truncated || entries.length !== page.entries.length };
      }
      if (action === 'search') {
        const search = this.ctx.get('workspaceFiles');
        if (!search?.search) refuse('UNAVAILABLE');
        const page = await search.search({ sessionId, workspaceRoot: root }, {
          query, excludedPaths: [], includeHidden: false, respectGitignore: true,
        }, life);
        if ((await files.project(sessionId, peer, life)).projectId !== projectId) refuse('STALE');
        current();
        const entries = page.matches.slice(0, 2000).filter(row => row.type !== 'other' && relativePath.safeParse(row.path).success)
          .map(({ path, type: kind }) => ({ path, name: path.split('/').at(-1), kind }));
        return { ...result, query, entries, truncated: page.truncated || page.incomplete || entries.length !== page.matches.length };
      }
      if (action === 'save') {
        if (!project.writable) refuse('READ_ONLY');
        if (Buffer.byteLength(text) > maxBytes) refuse('TOO_LARGE');
        if (!text.isWellFormed() || text.includes('\0')) refuse('NOT_TEXT');
      }
      const file = await files.read(sessionId, path, peer, life, projectId);
      const readOnly = current().mode === 'read-only';
      if (!keys.has(session)) keys.set(session, randomBytes(32));
      const key = keys.get(session), expected = receipt(key, path, file, file.text);
      if (action === 'read') return { ...result, path, version: expected, text: file.text, readOnly };
      if (version !== expected) refuse('CONFLICT');
      // No EOL, BOM or Unicode normalization: save the editor's exact bytes.
      const saved = await files.save(sessionId, path, text, file.version, peer, life, projectId, file.absolutePath);
      current();
      return { ...result, path, version: receipt(key, path, saved, text) };
    } catch (error) {
      const code = failureCode(error, publishing);
      if (publishing && (life.aborted || code === 'STALE' || code === 'FAILED')) return failure('UNCERTAIN');
      return failure(life.aborted ? 'STALE' : code);
    }
  }
}

export function applyWorkspace(ctx) {
  const files = new ProjectFiles(ctx);
  ctx.typert.register(contribution);
  ctx.inject(['fs', 'sandboxPolicy'], child => {
    const life = new AbortController();
    const scope = { fs: child.fs, sandboxPolicy: child.sandboxPolicy, signal: life.signal, keys: new WeakMap() };
    files.scope = scope;
    child.effect(() => () => {
      life.abort();
      if (files.scope === scope) files.scope = undefined;
    });
  });
}
