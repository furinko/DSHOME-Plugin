import { execFile, spawnSync } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

const cycleScript = fileURLToPath(new URL('../desktop-cycle.ps1', import.meta.url));
const invoke = promisify(execFile);

export function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export function listeningAddrsOnPort(port) {
  if (!port) return [];
  const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
  if (out.status !== 0) throw new Error('LISTENER_CHECK_FAILED');
  return out.stdout.split(/\r?\n/)
    .filter(l => l.includes('LISTENING') && l.trim().split(/\s+/)[1]?.endsWith(`:${port}`))
    .map(l => l.trim().split(/\s+/)[1]);
}

async function runCycle(args) {
  const command = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', cycleScript, ...args];
  // A guarded refusal exits with 1 and includes a machine-readable reason.
  const { stdout } = await invoke('powershell.exe', command, { windowsHide: true, timeout: 120000 })
    .catch(error => { if (error.code === 1) return error; throw error; });
  return JSON.parse(stdout);
}

export class CdpClient {
  constructor(wsUrl, timeoutMs = 60000) {
    this.wsUrl = wsUrl;
    this.timeoutMs = timeoutMs;
    this.seq = 0;
    this.pending = new Map();
  }

  async open() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve, reject, timer } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(timer);
      msg.error ? reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`)) : resolve(msg.result);
    });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP websocket open timeout')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('CDP websocket error')); }, { once: true });
    });
    return this;
  }

  send(method, params = {}, timeoutMs = this.timeoutMs) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { timer, resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, { timeoutMs = this.timeoutMs } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, timeoutMs);
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error('Page eval exception: ' + String(ex?.description ?? r.exceptionDetails.text ?? 'unknown').slice(0, 600));
    }
    return r.result?.value;
  }

  close() { try { this.ws?.close(); } catch {} }
}

export async function rpcTypert(client, method, args = {}, { timeoutMs = 60000 } = {}) {
  const expression = `(async () => {
    const method = ${JSON.stringify(method)};
    const args = ${JSON.stringify(args)};
    const rpcId = 'smk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    const r = await fetch('/api/' + method, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { httpStatus: r.status, json, textHead: json ? null : text.slice(0, 400) };
  })()`;
  return client.eval(expression, { timeoutMs: timeoutMs + 5000 });
}

export function unwrapTypert(r, label) {
  if (!r || r.httpStatus !== 200 || !r.json) throw new Error(`${label} HTTP fail: ${JSON.stringify(r).slice(0, 300)}`);
  return r.json.result ?? r.json;
}

export async function platformRpc(client, innerRequest, { timeoutMs = 60000 } = {}) {
  const outer = unwrapTypert(await rpcTypert(client, 'dshomePlatform/run', { request: innerRequest }, { timeoutMs }), innerRequest.action);
  if (!outer || outer.ok !== true) throw new Error(`${innerRequest.action} gateway rejected: ${JSON.stringify(outer).slice(0, 400)}`);
  return outer.value;
}

export async function studioRpc(client, request, { timeoutMs = 90000 } = {}) {
  const v = await platformRpc(client, { action: 'studio', request }, { timeoutMs });
  if (!v || v.ok !== true) {
    const err = new Error(`studio ${request.action} rejected: ${JSON.stringify(v).slice(0, 500)}`);
    err.code = v?.code;
    throw err;
  }
  return v.studio;
}

export async function studioTry(client, request, { timeoutMs = 90000 } = {}) {
  try {
    return await studioRpc(client, request, { timeoutMs });
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), code: err?.code };
  }
}

export async function confirmSmokeBoard(desk, job, requestId, baseline) {
  const client = await desk.currentClient();
  let board;
  try {
    board = await studioRpc(client, {
      action: 'confirm', jobId: job.jobId, revision: job.revision, requestId, confirm: true,
    });
  } catch (error) {
    if (error.code === 'STALE') throw error;
    // A lost reply can hide a committed create. Never infer ownership from a list diff.
    const receipt = await studioRpc(await desk.currentClient(), { action: 'receipt', requestId });
    if (!receipt.board || !isDeepStrictEqual(receipt.board.definition, job.draft.definition)
        || !isDeepStrictEqual(receipt.board.data, job.draft.data)) throw error;
    board = receipt.board;
  }
  if (!board?.id || board.revision !== 1 || baseline.has(board.id)) {
    throw new Error('Maker confirmation did not create a new board');
  }
  return board;
}

export async function connectDesktopPage(debugPort, { timeoutMs = 90000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      const targets = await r.json();
      const page = targets.find(t => t.type === 'page'
        && (/^dsh-app:\/\/app(?:\/|$)/.test(t.url) || (/^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && !t.url.includes('devtools'))));
      if (page?.webSocketDebuggerUrl?.startsWith(`ws://127.0.0.1:${debugPort}/devtools/page/`)) {
        const client = await new CdpClient(page.webSocketDebuggerUrl).open();
        try {
          const state = await client.eval('({ url: location.href, ready: document.readyState })');
          if (state.ready === 'complete' && state.url === page.url) return client;
        } catch {}
        client.close();
      }
    } catch (e) { lastErr = String(e?.message ?? e); }
    await sleep(700);
  }
  throw new Error(`Timed out waiting for desktop page on CDP ${debugPort}: ${lastErr}`);
}

export async function waitGateway(client, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await rpcTypert(client, 'pluginManager/listPlugins', {}, { timeoutMs: 10000 });
      if (r.httpStatus === 200 && r.json) return;
    } catch {}
    await sleep(1000);
  }
  throw new Error('pluginManager gateway never became ready');
}

export async function waitPluginActive(client, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outer = unwrapTypert(await rpcTypert(client, 'pluginManager/listPlugins', {}), 'listPlugins');
      const rows = outer.value ?? outer;
      const list = Array.isArray(rows) ? rows : (rows?.value ?? []);
      const d = list.find(x => x.entryId === 'include:dshome-plugin');
      if (d?.enabled === true && d?.fiberPhase === 'active') return d;
    } catch {}
    await sleep(1000);
  }
  throw new Error('include:dshome-plugin did not become active');
}

export function createDesktopController({ desktopExe, workDir, tasksFile }) {
  const usedPorts = new Set();
  let liveClient = null, identity, blocked;

  async function cyclePs(debugPort, tag, inspect = false) {
    if (blocked) throw new Error(blocked.reason);
    if (inspect && !identity) throw new Error('UNOWNED_DESKTOP');
    if (!inspect) closeClient();
    const outJson = join(workDir, `cycle-${tag}-${debugPort}.json`);
    const args = ['-DebugPort', String(debugPort), '-OutJson', outJson, '-ExePath', desktopExe, '-TasksFile', tasksFile];
    if (identity) args.push('-ExpectedMainPid', String(identity.pid), '-ExpectedStart', identity.start);
    if (inspect) args.push('-InspectOnly');
    const info = await runCycle(args).catch(() => null);
    if (!info?.ok || !info.newMainPid || !info.start || (!inspect && !info.oldAllExited)) {
      blocked = { phase: info?.phase ?? tag, reason: info?.reason ?? 'DESKTOP_CHECK_FAILED', cycleFile: outJson };
      throw new Error(blocked.reason);
    }
    identity = { pid: info.newMainPid, start: info.start, sessionId: info.sessionId, debugPort };
    return info;
  }

  const assertIdle = () => cyclePs(identity?.debugPort, 'inspect', true);
  async function attach(port) {
    liveClient = await connectDesktopPage(port);
    await waitGateway(liveClient);
    return liveClient;
  }

  async function openDebug(tag) {
    const port = await getFreeLoopbackPort();
    await cyclePs(port, tag);
    usedPorts.add(port);
    const client = await attach(port);
    await waitPluginActive(client);
    return client;
  }

  async function currentClient() {
    if (blocked) throw new Error(blocked.reason);
    if (liveClient?.ws?.readyState === 1) return liveClient;
    await assertIdle();
    return attach(identity.debugPort);
  }

  function closeClient() {
    try { liveClient?.close(); } catch {}
    liveClient = null;
  }

  async function restoreNormal() {
    const psNorm = await cyclePs(0, 'normal');
    const leftoverListeners = [...usedPorts].reduce((n, p) => n + listeningAddrsOnPort(p).length, 0);
    return { psNorm, leftoverDebugPortListeners: leftoverListeners, ok: leftoverListeners === 0 };
  }

  return {
    openDebug, closeClient, restoreNormal, assertIdle, currentClient,
    get state() { return { desktopExe, lastVerified: identity, blocked }; },
  };
}

// Restoration is ordered. If ownership, activity or the original link cannot
// be verified, leave the desktop available for a deliberate manual recovery.
export async function restoreDesktop(desk, originalSpec, restorePlugin) {
  const { blocked, lastVerified } = desk.state;
  if (!lastVerified && ['identify', 'precheck'].includes(blocked?.phase)) {
    return { recovery: { status: 'untouched', ...blocked } };
  }
  const cleanup = {};
  let phase = 'precheck';
  try {
    await desk.assertIdle();
    if (originalSpec) {
      phase = 'plugin';
      cleanup.originalPluginRestored = await restorePlugin(originalSpec);
      if (!cleanup.originalPluginRestored) throw new Error('PLUGIN_NOT_VERIFIED');
    }
    phase = 'normal';
    cleanup.normalDesktop = await desk.restoreNormal();
    if (!cleanup.normalDesktop.ok) throw new Error('DEBUG_LISTENER_REMAINS');
    cleanup.recovery = { status: 'restored' };
  } catch (error) {
    const { lastVerified, desktopExe, blocked } = desk.state;
    cleanup.recovery = {
      status: 'manual', phase: blocked?.phase ?? phase,
      reason: blocked?.reason ?? (error.message === 'PLUGIN_CHANGED' ? 'PLUGIN_CHANGED' : 'RESTORE_NOT_VERIFIED'),
      desktopExe, lastVerified, cycleFile: blocked?.cycleFile, originalSpec: originalSpec ?? null,
      steps: [
        'Wait for active tasks and in-flight commits to finish. Check the installation path and session before touching DSH.',
        ...(originalSpec && !cleanup.originalPluginRestored ? ['Verify the local DSHOME link in Plugin Manager and restore originalSpec if needed.'] : []),
        'Exit DSH normally, reopen desktopExe without debugging arguments and verify the previous debug port is closed.',
      ],
    };
  }
  return cleanup;
}

async function pluginManagerRpc(client, method, args = {}, timeoutMs = 120000) {
  const outer = unwrapTypert(await rpcTypert(client, method, args, { timeoutMs }), method);
  if (!outer || outer.ok !== true) throw new Error(`${method} failed: ${JSON.stringify(outer).slice(0, 400)}`);
  return outer.value;
}

export function createBundleSwitch(desk) {
  const name = 'dshome-plugin';
  let detached = false;
  async function current(client) {
    const result = await pluginManagerRpc(client, 'pluginManager/listBundles');
    const all = Array.isArray(result) ? result : result?.bundles ?? result?.value;
    if (!Array.isArray(all)) throw new Error('Cannot verify installed bundles');
    const bundles = all.filter(bundle => bundle.name === name);
    if (!bundles.length) return null;
    if (bundles.length !== 1 || !bundles[0].source?.startsWith('link:')) {
      throw new Error('Temporary switching requires one locally linked DSHOME bundle.');
    }
    return realpath(bundles[0].source.slice(5));
  }

  // Re-check both sides before uninstall. A long run can outlive either
  // directory, and realpath of the manifest catches redirected junctions.
  async function verifyBundle(dir) {
    const file = join(dir, 'package.json');
    try {
      if (await realpath(file) === file && JSON.parse(await readFile(file, 'utf8')).name === name) return;
    } catch {}
    throw new Error('PLUGIN_CHANGED');
  }

  async function replace(client, from, to, requestId) {
    await desk.assertIdle();
    const selected = await current(client);
    await verifyBundle(to);
    if (selected === to) return;
    // Only our own acknowledged uninstall permits restoring into an empty slot.
    if (selected ? selected !== from : !detached) throw new Error('PLUGIN_CHANGED');
    if (selected) {
      await verifyBundle(selected);
      await pluginManagerRpc(client, 'pluginManager/removeBundle', { name }, 180000);
      detached = true;
      await desk.assertIdle();
      if (await current(client)) throw new Error('PLUGIN_CHANGED');
      await verifyBundle(to);
    }
    await pluginManagerRpc(client, 'pluginManager/installBundle', {
      spec: to.replaceAll('\\', '/'), options: { enabled: true, requestId },
    }, 240000);
    detached = false;
  }
  return { current, replace };
}
