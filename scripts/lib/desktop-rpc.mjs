import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

const cycleScript = fileURLToPath(new URL('../desktop-cycle.ps1', import.meta.url));
const verifyScript = fileURLToPath(new URL('../verify-normal.ps1', import.meta.url));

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
  const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || '';
  return out.split(/\r?\n/)
    .filter(l => l.includes('LISTENING') && l.trim().split(/\s+/)[1]?.endsWith(`:${port}`))
    .map(l => l.trim().split(/\s+/)[1]);
}

export function runPs(file, args = [], timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => {
      try { p.kill(); } catch {}
      reject(new Error(`PowerShell timed out: ${file}`));
    }, timeoutMs);
    p.stdout.on('data', d => { out += d.toString('utf8'); });
    p.stderr.on('data', d => { err += d.toString('utf8'); });
    p.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve({ code, out, err }) : reject(new Error(`PowerShell exit ${code}: ${err.slice(0, 300)}\n${out.slice(0, 500)}`));
    });
  });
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

export async function connectDesktopPage(debugPort, { timeoutMs = 90000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(3000) });
      const targets = await r.json();
      const page = targets.find(t => t.type === 'page'
        && (t.url.startsWith('dsh-app://app') || (/^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && !t.url.includes('devtools'))));
      if (page?.webSocketDebuggerUrl) {
        const client = await new CdpClient(page.webSocketDebuggerUrl).open();
        try {
          const state = await client.eval('({ url: location.href, ready: document.readyState })');
          if (state.ready === 'complete' && (state.url.startsWith('dsh-app://app') || /^http:\/\/127\.0\.0\.1:\d+\//.test(state.url))) return client;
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

export function createDesktopController({ desktopExe, workDir }) {
  const usedPorts = new Set();
  let liveClient = null;

  async function cyclePs(debugPort, tag) {
    closeClient();
    const outJson = join(workDir, `cycle-${tag}-${debugPort}.json`);
    const ps = await runPs(cycleScript, ['-DebugPort', String(debugPort), '-OutJson', outJson, '-ExePath', desktopExe], 120000);
    const info = JSON.parse(ps.out.trim().split(/\r?\n/).filter(Boolean).pop());
    if (!info.oldAllExited || (debugPort > 0 && !info.newMainPid)) throw new Error(`cycleDesktop ${tag} failed: ${JSON.stringify(info)}`);
    return info;
  }

  async function openDebug(tag, { requirePlugin = true } = {}) {
    const port = await getFreeLoopbackPort();
    await cyclePs(port, tag);
    usedPorts.add(port);
    const client = await connectDesktopPage(port, { timeoutMs: 90000 });
    liveClient = client;
    await waitGateway(client);
    if (requirePlugin) await waitPluginActive(client);
    return { client, port };
  }

  function closeClient() {
    try { liveClient?.close(); } catch {}
    liveClient = null;
  }

  async function restoreNormal() {
    await cyclePs(0, 'normal');
    let psNorm = null;
    for (let i = 0; i < 40; i++) {
      await sleep(2000);
      const ps = await runPs(verifyScript, [], 30000);
      psNorm = JSON.parse(ps.out.trim().split(/\r?\n/).filter(Boolean).pop());
      if (psNorm.mainWindowHandle > 0 && psNorm.debugArgCount === 0 && psNorm.dshProcCount > 0) break;
    }
    const leftoverListeners = [...usedPorts].reduce((n, p) => n + listeningAddrsOnPort(p).length, 0);
    const ok = Boolean(psNorm && psNorm.mainWindowHandle > 0 && psNorm.debugArgCount === 0 && psNorm.dshProcCount > 0 && leftoverListeners === 0);
    return { psNorm, leftoverDebugPortListeners: leftoverListeners, ok };
  }

  return {
    openDebug, closeClient, restoreNormal,
    get liveClient() { return liveClient; },
    usedPorts,
  };
}

export async function pluginManagerRpc(client, method, args = {}, timeoutMs = 120000) {
  const outer = unwrapTypert(await rpcTypert(client, method, args, { timeoutMs }), method);
  if (!outer || outer.ok !== true) throw new Error(`${method} failed: ${JSON.stringify(outer).slice(0, 400)}`);
  return outer.value;
}

export async function listBundles(client) {
  const v = await pluginManagerRpc(client, 'pluginManager/listBundles', {});
  return Array.isArray(v) ? v : (v?.bundles ?? v?.value ?? []);
}
