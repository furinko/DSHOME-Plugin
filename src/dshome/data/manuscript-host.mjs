import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeHandoff } from '../../whale/novel-handoff.mjs';
import { changesManuscript, manuscriptRequest } from './manuscript.mjs';

// These pins exist only in a locally built, opted-in distribution. No runtime
// setting, remote command, tool argument or project file can provide them.
const pins = typeof __DSHOME_NOVEL_ADAPTER__ === 'undefined' ? null : __DSHOME_NOVEL_ADAPTER__;
const bundle = fileURLToPath(new URL('.', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const errors = {
  STALE: '会话或书库已变更，请重新打开工作台。', DISABLED: '当前工作区未启用本地书库。',
  INVALID: '请检查书号、章节、修订及参数，不要传入无关字段。', LIMIT: '书稿请求超过大小限制。',
  READ_ONLY: '当前会话只读，不能保存书稿。', DENIED: '无法确认当前会话的本地文件权限。',
  RUNTIME: 'Python 3.13 或书库适配器缺失、签名已变化，请核验并重新构建可信本地包。',
  FAILED: '无法确认书库回执，请重新读取。', UNCERTAIN: '无法确认保存结果，请重新打开书库核对，勿重复提交。',
  BUSY: '已有书库操作进行中，请稍后再试。',
};
const failure = code => ({ ok: false, code, error: errors[code] });
class Refusal extends Error {}
const refuse = code => { throw new Refusal(code); };
const canonical = async path => !relative(path, await realpath(path));
const contained = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
async function regular(path, limit) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || !await canonical(path)) throw Error();
  return readFile(path);
}

// No PATH search and no inherited Python settings, user site, shell or cwd.
async function runtime(root) {
  try {
    const local = process.env.LOCALAPPDATA;
    if (!pins || process.platform !== 'win32' || !/^[A-Z]:\\/i.test(local || '')) throw Error();
    const python = join(local, 'Programs', 'Python', 'Python313', 'python.exe');
    const dir = join(bundle, 'studio');
    if (contained(root, bundle) || contained(bundle, root) || contained(root, python) || !await canonical(dir)) throw Error();
    for (const [file, hash] of [[python, pins.python], [join(dir, 'desk.py'), pins.desk], [join(dir, 'library.py'), pins.library]]) {
      if (digest(await regular(file, 2 ** 20)) !== hash) throw Error();
    }
    // -B suppresses writes, not reads. Never accept cached sibling bytecode.
    if (await lstat(join(dir, '__pycache__')).catch(e => { if (e.code !== 'ENOENT') throw e; })) throw Error();
    return { dir, argv: [python, '-I', '-B', '-S', '-X', 'utf8', join(dir, 'desk.py'), root] };
  } catch { refuse('RUNTIME'); }
}

function execute(argv, cwd, body, signal) {
  return new Promise((accept, reject) => {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
    const child = spawn(argv[0], argv.slice(1), { cwd, env, shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'], signal, timeout: 15000 });
    const chunks = [];
    let length = 0, failed = false;
    const stop = () => { failed = true; child.kill(); };
    child.on('error', () => { failed = true; });
    child.stdin.on('error', stop);
    child.stdout.on('error', stop).on('data', chunk => {
      length += chunk.length;
      if (length > 4 * 1024 * 1024) stop();
      else chunks.push(chunk);
    });
    child.once('close', status => {
      if (status !== 0 || failed || signal.aborted) return reject(Error());
      try { accept(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { reject(Error()); }
    });
    child.stdin.end(body);
  });
}

export function createManuscripts(ctx, adapter = pins && { runtime, execute }) {
  const life = new AbortController(), busy = new Set();
  function policy(agent, session, signal) {
    if (life.signal.aborted || signal?.aborted || !session || !agent?.id || session.id !== agent.id ||
        agent.session !== session || ctx.sessions.get(agent.id) !== session) refuse('STALE');
    const cwd = ctx.get('workingDirectory');
    const current = ctx.get('sandboxPolicy')?.resolve({ session });
    if (!current || !cwd || cwd.host(session) || cwd.get(session) !== current.workspaceRoot ||
        (current.sessionId != null && current.sessionId !== session.id) ||
        !['workspace-write', 'read-only', 'danger-full-access'].includes(current.mode)) refuse('DENIED');
    return current;
  }
  async function inspect(agent, session, signal) {
    if (!adapter) refuse('DISABLED');
    const { workspaceRoot: root, mode } = policy(agent, session, signal);
    try {
      if (!isAbsolute(root) || resolve(root) !== root || parse(root).root === root ||
          (process.platform === 'win32' && !/^[a-z]:\\/i.test(root)) || !await canonical(root)) throw Error();
      const folder = await lstat(root, { bigint: true });
      if (!folder.isDirectory()) throw Error();
      const file = join(root, '.novel-desk.json');
      const marker = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await regular(file, 256)));
      if (marker?.version !== 1 || marker.enabled !== true || Object.keys(marker).length !== 2) throw Error();
      const source = digest(JSON.stringify([session.id, root, String(folder.dev), String(folder.ino)]));
      return { root, mode, source };
    } catch { refuse('DISABLED'); }
  }
  return {
    enabled: !!adapter,
    close: () => life.abort(),
    async source(agent, signal) {
      const session = agent?.session;
      try {
        const info = await inspect(agent, session, signal);
        if (policy(agent, session, signal).workspaceRoot === info.root) return info.source;
      } catch { /* No marker or insufficient permissions: keep the ordinary scene. */ }
    },
    async request(agent, input, expectedSource, signal) {
      const parsed = manuscriptRequest.safeParse(input);
      if (!parsed.success) return failure('INVALID');
      const cmd = parsed.data, write = changesManuscript(cmd.action);
      const session = agent?.session;
      const lifetime = AbortSignal.any([life.signal, signal, AbortSignal.timeout(20000)].filter(Boolean));
      let started = false, key;
      try {
        const { root, mode, source } = await inspect(agent, session, lifetime);
        if ((expectedSource !== undefined || cmd.action !== 'open') && source !== expectedSource) refuse('STALE');
        if (write && mode === 'read-only') refuse('READ_ONLY');
        if (busy.has(session) || busy.size >= 6) refuse('BUSY');
        key = session; busy.add(key);
        const request = cmd.action === 'handoff' ? { action: 'open', book: cmd.book, chapter: cmd.chapter } : cmd;
        const body = Buffer.from(JSON.stringify(request));
        if (body.length > 1024 * 1024) refuse('LIMIT');
        const { dir, argv } = await adapter.runtime(root);
        let args = argv;
        if (mode !== 'danger-full-access') {
          const sandbox = ctx.get('sandbox');
          if (!sandbox) refuse('DENIED');
          const confined = await sandbox.confine(argv, { mode, workspaceRoot: root, sessionId: session.id }, lifetime);
          if (confined?.enforcement !== 'full' || !isAbsolute(confined.argv?.[0] || '')) refuse('DENIED');
          args = confined.argv;
        }
        const check = async () => {
          const next = await inspect(agent, session, lifetime);
          const current = policy(agent, session, lifetime);
          if (next.source !== source || current.workspaceRoot !== root || current.mode !== mode) refuse('STALE');
        };
        await check();
        lifetime.throwIfAborted();
        started = true;
        const result = await adapter.execute(args, dir, body, lifetime);
        await check();
        if (result?.ok === false && typeof result.code === 'string' && typeof result.error === 'string') return result;
        if (result?.ok !== true || !Array.isArray(result.books) || !('book' in result) || !('chapter' in result)) throw Error();
        const value = cmd.action === 'handoff' ? makeHandoff(cmd, result) : result;
        return { ...value, source };
      } catch (error) {
        return failure(started && write ? 'UNCERTAIN' : error instanceof Refusal ? error.message : 'FAILED');
      } finally { if (key) busy.delete(key); }
    },
  };
}
