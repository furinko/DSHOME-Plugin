import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { validateDefinition } from '../src/dshome/platform/studio/engine/index.mjs';

const ALLOW_ENV = 'ALLOW_REAL_MODEL_SMOKE';
if (process.env[ALLOW_ENV] !== '1') {
  console.error(`Refusing real-model smoke run: set ${ALLOW_ENV}=1 explicitly. This gate launches/stops the desktop app and calls a paid model on an isolated temporary board.`);
  process.exit(2);
}

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cycleScript = fileURLToPath(new URL('./desktop-cycle.ps1', import.meta.url));
const verifyScript = fileURLToPath(new URL('./verify-normal.ps1', import.meta.url));
const desktopExe = process.env.SMOKE_DESKTOP_EXE || 'D:\\DeepSeekharness\\DeepSeek Harness.exe';
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const tasksFile = join(dshHome, 'storages', 'dshome_tasks.json');

const envProvider = process.env.SMOKE_PROVIDER || '';
const envModel = process.env.SMOKE_MODEL || '';
if ((envProvider && !envModel) || (!envProvider && envModel)) {
  console.error('SMOKE_PROVIDER and SMOKE_MODEL must be set together (or omit both to follow the Maker workbench model).');
  process.exit(2);
}
let provider = '';
let model = '';
const installSpec = (process.env.SMOKE_INSTALL_SPEC || '').trim();
const chainTimeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 900000);
const restartTimeoutMs = Number(process.env.SMOKE_RESTART_TIMEOUT_MS || 300000);
const maxChainTasks = Number(process.env.SMOKE_MAX_TASKS || 14);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = s => createHash('sha256').update(s).digest('hex');
const reqId = tag => `smk_${tag}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

function getFreeLoopbackPort() {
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

function runPs(file, args = [], timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch {} reject(new Error(`PowerShell timed out: ${file}`)); }, timeoutMs);
    p.stdout.on('data', d => { out += d.toString('utf8'); });
    p.stderr.on('data', d => { err += d.toString('utf8'); });
    p.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve({ code, out, err }) : reject(new Error(`PowerShell exit ${code}: ${err.slice(0, 400)}\n${out.slice(0, 600)}`));
    });
  });
}

function listeningAddrsOnPort(port) {
  if (!port) return [];
  const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || '';
  return out.split(/\r?\n/).filter(l => l.includes('LISTENING') && l.trim().split(/\s+/)[1]?.endsWith(`:${port}`)).map(l => l.trim().split(/\s+/)[1]);
}

class CdpClient {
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
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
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
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, {
        timer,
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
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

async function rpcTypert(client, method, args = {}, { timeoutMs = 60000 } = {}) {
  const expression = `(async () => {
    const method = ${JSON.stringify(method)};
    const args = ${JSON.stringify(args)};
    const rpcId = 'smk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    const r = await fetch('/api/' + method, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { httpStatus: r.status, json, textHead: json ? null : text.slice(0, 400) };
  })()`;
  return client.eval(expression, { timeoutMs: timeoutMs + 5000 });
}

function unwrapRaw(r, label) {
  if (!r || r.httpStatus !== 200 || !r.json) throw new Error(`${label} HTTP fail: ${JSON.stringify(r).slice(0, 300)}`);
  const outer = r.json.result ?? r.json;
  if (outer && outer.ok === false && outer.error) throw new Error(`${label} gateway error: ${JSON.stringify(outer.error).slice(0, 300)}`);
  return outer;
}
function unwrap(r, label) {
  const res = unwrapRaw(r, label);
  if (!res || res.ok !== true) throw new Error(`${label} failed: ${JSON.stringify(res).slice(0, 500)}`);
  return res.value;
}
async function studioRpc(client, request, { timeoutMs = 90000, allowFail = false } = {}) {
  const raw = await rpcTypert(client, 'dshomePlatform/run', { request: { action: 'studio', request } }, { timeoutMs });
  const v = unwrap(raw, `studio ${request.action}`);
  if (allowFail) return v;
  if (!v || v.ok !== true) throw new Error(`studio ${request.action} rejected: ${JSON.stringify(v).slice(0, 600)}`);
  return v.studio;
}
async function taskListRpc(client, boardId) {
  const r = await studioRpc(client, { action: 'taskList', id: boardId });
  return r?.tasks ?? r?.studio?.tasks ?? [];
}
async function taskGetRpc(client, boardId, taskId) {
  const r = await studioRpc(client, { action: 'taskGet', id: boardId, taskId });
  return r?.task ?? r?.studio?.task ?? null;
}
async function listCatalogModels(client) {
  const raw = await rpcTypert(client, 'dshomePlatform/run', { request: { action: 'ai', request: { action: 'models' } } }, { timeoutMs: 60000 });
  const v = unwrap(raw, 'ai models');
  return v?.result?.models ?? v?.models ?? [];
}

async function connectDesktopPage(debugPort, { timeoutMs = 90000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(3000) });
      const targets = await r.json();
      const page = targets.find(t => t.type === 'page' && (t.url.startsWith('dsh-app://app') || (/^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && !t.url.includes('devtools'))));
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

async function waitGateway(client, timeoutMs = 120000) {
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

async function waitPluginActive(client, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const rows = unwrap(await rpcTypert(client, 'pluginManager/listPlugins', {}), 'listPlugins');
      const d = Array.isArray(rows) ? rows.find(x => x.entryId === 'include:dshome-plugin') : null;
      if (d?.enabled === true && d?.fiberPhase === 'active') return d;
    } catch {}
    await sleep(1000);
  }
  throw new Error('include:dshome-plugin did not become active');
}

function buildSmokeDefinition() {
  return {
    version: 3,
    name: '冒烟门禁合成闭环台（一次性自动清理）',
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    tables: [
      { key: 'items', label: '条目', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' },
        { key: 'body', label: '正文', type: 'text' },
        { key: 'score', label: '评分', type: 'number' },
        { key: 'verdict', label: '审校状态', type: 'text' },
        { key: 'status', label: '状态', type: 'text' },
      ] },
      { key: 'reviews', label: '审校记录', primary: 'code', fields: [
        { key: 'code', label: '审校编号', type: 'text' },
        { key: 'item_code', label: '条目编号', type: 'text' },
        { key: 'verdict', label: '结论', type: 'text' },
        { key: 'note', label: '意见', type: 'text' },
      ] },
    ],
    views: [
      { key: 'items_v', title: '条目列表', kind: 'table', table: 'items' },
      { key: 'reviews_v', title: '审校记录列表', kind: 'table', table: 'reviews' },
    ],
    execution: {
      roles: [
        {
          key: 'smoke_role', label: '冒烟执行员',
          instructions: '你是冒烟测试角色。严格按任务目标调用工具：先用 board_query 读取真实行数据与 _id，再恰好调用一次 proposal_stage 提交全部改动，最后用一句中文回复完成。不要重复调用 proposal_stage，不要读取未授权表。',
          grants: {
            read: [
              { table: 'items', fields: ['code', 'body', 'score', 'verdict', 'status'] },
              { table: 'reviews', fields: ['code', 'item_code', 'verdict', 'note'] },
            ],
            draftWrite: true,
            propose: {
              create: [
                { table: 'items', fields: ['code', 'body', 'score', 'verdict', 'status'] },
                { table: 'reviews', fields: ['code', 'item_code', 'verdict', 'note'] },
              ],
              update: [{ table: 'items', fields: ['body', 'score', 'verdict', 'status'] }],
            },
          },
          limits: { maxSteps: 8, maxCalls: 12, timeoutMs: 120000, maxTokensPerRun: 80000 },
        },
      ],
      tasks: [
        {
          key: 't_write', label: '起草条目', role: 'smoke_role',
          goal: '先用 board_query 查询 items 表已有行。然后只调用一次 proposal_stage，在 operations 里只放 1 个 create 操作，向 items 表新增一行：主键 code 取未占用的最小编号（第一次用 IT-1，若已存在则依次用 IT-2、IT-3），body 写一段 40 到 60 字的中文记叙文段落，verdict 填 未审，status 填 草稿，score 字段不要填写。operations 里不要放其他操作，提交后直接用一句话回复完成，不要再调用任何工具。',
        },
        {
          key: 't_review', label: '审校打分', role: 'smoke_role',
          goal: '先用 board_query 查询 items 表目标行的 _id、verdict、score，以及 reviews 表已有行的 code。先计算本次新分数：若目标行当前 verdict 等于 未审，则本次新分数为 60；若 verdict 不等于 未审，则本次新分数为当前 score 数值加上 40（score 为空时按 60 加 40 得 100）。然后只调用一次 proposal_stage，在 operations 里放且只放 2 个操作：第 1 个是 create，table 填 reviews，fields 里 code 填不与已有记录重复的短编号（第一条用 RV-1，之后取已有最大编号加 1 如 RV-2），item_code 填目标行的 code，verdict 在本次新分数小于 85 时填 不通过、大于等于 85 时填 通过，note 填一句不超过 20 字的审校意见；第 2 个是 update，table 填 items，id 填目标行的 _id 字符串，field 填 score，value 填刚计算出的本次新分数（数字），不要改其他字段。提交后直接用一句话回复完成，不要再调用任何工具。',
          inputs: [{ key: 'target', label: '目标条目', table: 'items', multiple: false, required: true }],
        },
        {
          key: 't_revise', label: '返修正文', role: 'smoke_role',
          goal: '先用 board_query 查询 items 表目标行的 _id 和当前 body。然后只调用一次 proposal_stage，在 operations 里放且只放 2 个 update 操作，table 都填 items，id 都填目标行 board_query 返回的 _id 字符串：第 1 个 field 填 body，value 填该行当前 body 原文末尾紧接着加上 （已返修） 后的完整字符串（保留原文其他部分不变）；第 2 个 field 填 verdict，value 填 已返修。两个操作的 field 必须不同。提交后直接用一句话回复完成，不要再调用任何工具。',
          inputs: [{ key: 'target', label: '目标条目', table: 'items', multiple: false, required: true }],
        },
        {
          key: 't_finish', label: '定稿收尾', role: 'smoke_role',
          goal: '先用 board_query 查询 items 表目标行的 _id 和当前 status。然后只调用一次 proposal_stage，在 operations 里只放 1 个 update 操作：table 填 items，id 填目标行 _id 字符串，field 填 status，value 填 定稿。提交后直接用一句话回复完成，不要再调用任何工具。',
          inputs: [{ key: 'target', label: '目标条目', table: 'items', multiple: false, required: true }],
        },
      ],
    },
    playbook: {
      stages: [
        { key: 'write', label: '起草', taskKey: 't_write', views: ['items_v'], outputTable: 'items', next: 'review' },
        {
          key: 'review', label: '审校', taskKey: 't_review', views: ['items_v', 'reviews_v'], outputTable: 'items',
          next: 'revise', branches: [{ when: 'score >= 85', table: 'items', next: 'finish' }], loop: { maxVisits: 4 },
        },
        { key: 'revise', label: '返修', taskKey: 't_revise', views: ['items_v', 'reviews_v'], outputTable: 'items', next: 'review', loop: { maxVisits: 4 } },
        { key: 'finish', label: '定稿', taskKey: 't_finish', views: ['items_v', 'reviews_v'], outputTable: 'items' },
      ],
    },
  };
}

function extractTaskTokenTotals(task) {
  let input = 0, output = 0, calls = 0;
  for (const run of task?.runs ?? []) {
    const u = run?.usage?.totals ?? run?.usage;
    if (!u || typeof u !== 'object') continue;
    if (Number.isFinite(u.inputTokens)) input += u.inputTokens;
    if (Number.isFinite(u.outputTokens)) output += u.outputTokens;
    if (Number.isFinite(u.calls)) calls += u.calls;
    else calls += 1;
  }
  return { inputTokens: input, outputTokens: output, calls };
}

function findLedgersRoot(tasksJson) {
  return tasksJson?.tables?.ledgers ?? tasksJson?.ledgers ?? null;
}

function diskLedgerContains(tasksJson, boardId) {
  const root = findLedgersRoot(tasksJson);
  if (!root || typeof root !== 'object') return false;
  if (!Array.isArray(root) && Object.prototype.hasOwnProperty.call(root, boardId)) return true;
  let found = false;
  (function walk(o) {
    if (found || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    if (o.boardId === boardId || o.id === boardId && Array.isArray(o.tasks)) { found = true; return; }
    for (const v of Object.values(o)) walk(v);
  })(root);
  return found;
}

async function readDiskTasksJson() {
  try { return JSON.parse(await readFile(tasksFile, 'utf8')); }
  catch (err) { if (err?.code === 'ENOENT') return null; throw err; }
}

async function assertNoActiveTasksAnywhere() {
  const j = await readDiskTasksJson();
  if (!j) return;
  const root = findLedgersRoot(j) ?? j;
  const active = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    if (typeof o.id === 'string' && (o.status === 'queued' || o.status === 'running')) active.push({ id: o.id, status: o.status });
    for (const v of Object.values(o)) walk(v);
  })(root);
  if (active.length) throw new Error(`SMOKE_PRECHECK_ABORT_ACTIVE_TASKS: ${JSON.stringify(active.slice(0, 10))}`);
}

const tStart = Date.now();
const workTmp = await mkdtemp(join(tmpdir(), 'whale-playbook-gate-'));
const usedPorts = new Set();
const checkpoints = {};
const result = {
  pass: false, provider, model, modelSource: null, installSpec: installSpec || null, startedAt: new Date(tStart).toISOString(),
  smokeBoardId: null, stage1: null, stage2: null, cleanup: {}, checks: {}, errors: [],
};

let liveClient = null;
let livePort = 0;
let smokeId = null;
let baselineBoards = null;

function closeLiveClient() {
  try { liveClient?.close(); } catch {}
  liveClient = null;
}

async function openDebugDesktop(tag, { requirePlugin = true } = {}) {
  closeLiveClient();
  const port = await getFreeLoopbackPort();
  usedPorts.add(port);
  const outJson = join(workTmp, `cycle-${tag}.json`);
  const args = ['-DebugPort', String(port), '-OutJson', outJson, '-ExePath', desktopExe];
  const ps = await runPs(cycleScript, args, 120000);
  const line = ps.out.trim().split(/\r?\n/).filter(Boolean).pop();
  const info = JSON.parse(line);
  if (!info.oldAllExited || !info.newMainPid) throw new Error(`cycleDesktop ${tag} failed: ${JSON.stringify(info)}`);
  const client = await connectDesktopPage(port, { timeoutMs: 90000 });
  liveClient = client;
  livePort = port;
  await waitGateway(client);
  if (requirePlugin) await waitPluginActive(client);
  return { client, port };
}

async function snapshotAllBoards(client) {
  const list = await studioRpc(client, { action: 'list' });
  const boards = list?.boards ?? [];
  const snap = new Map();
  for (const s of boards) {
    const b = await studioRpc(client, { action: 'get', id: s.id });
    snap.set(b.id, { revision: b.revision, dataSha: sha(JSON.stringify(b.data)), defSha: sha(JSON.stringify(b.definition)), name: b.name, archived: Boolean(b.archived) });
  }
  return snap;
}

async function restoreNormalDesktop() {
  const args = ['-DebugPort', '0', '-OutJson', join(workTmp, 'cycle-normal.json'), '-ExePath', desktopExe];
  await runPs(cycleScript, args, 120000);
  let psNorm = null;
  for (let i = 0; i < 40; i++) {
    await sleep(2000);
    const raw = (await runPs(verifyScript, [], 30000)).out.trim().split(/\r?\n/).filter(Boolean).pop();
    psNorm = JSON.parse(raw);
    if (psNorm.mainWindowHandle > 0 && psNorm.debugArgCount === 0 && psNorm.dshProcCount > 0) break;
  }
  const leftoverListeners = [...usedPorts].reduce((n, p) => n + listeningAddrsOnPort(p).length, 0);
  return { psNorm, leftoverDebugPortListeners: leftoverListeners, ok: Boolean(psNorm && psNorm.mainWindowHandle > 0 && psNorm.debugArgCount === 0 && psNorm.dshProcCount > 0 && leftoverListeners === 0) };
}

try {
  const def = buildSmokeDefinition();
  validateDefinition(structuredClone(def));
  await assertNoActiveTasksAnywhere();

  let first;
  if (installSpec) {
    first = await openDebugDesktop('install-remove');
    unwrap(await rpcTypert(first.client, 'pluginManager/removeBundle', { name: 'dshome-plugin' }, { timeoutMs: 180000 }), 'removeBundle');
    unwrap(await rpcTypert(first.client, 'pluginManager/installBundle', { spec: installSpec, options: { enabled: true, requestId: reqId('inst') } }, { timeoutMs: 240000 }), 'installBundle');
    closeLiveClient();
    first = await openDebugDesktop('install-post');
    const bundles = (await unwrap(await rpcTypert(first.client, 'pluginManager/listBundles', {}), 'listBundles')).filter(b => b.name === 'dshome-plugin');
    const specDirName = installSpec.replaceAll('\\', '/').replace(/\/+$/, '').split('/').pop();
    checkpoints.bundleInstalledCorrectly = bundles.length === 1 && String(bundles[0].source).includes(specDirName);
    if (!checkpoints.bundleInstalledCorrectly) throw new Error(`Installed bundle verification failed: ${JSON.stringify(bundles.map(b => b.source))}`);
  } else {
    first = await openDebugDesktop('baseline');
  }

  baselineBoards = await snapshotAllBoards(first.client);
  await assertNoActiveTasksAnywhere();

  const catalogModels = await listCatalogModels(first.client);
  const modelSource = envProvider ? 'env-override' : 'maker-default-catalog-first';
  const route = envProvider
    ? { provider: envProvider, model: envModel }
    : (catalogModels.length ? { provider: catalogModels[0].provider, model: catalogModels[0].model } : null);
  if (!route) throw new Error('NO_MODEL: catalog returned no models for Maker default route.');
  if (!catalogModels.some(m => m.provider === route.provider && m.model === route.model)) {
    throw new Error(`Selected model is not in current catalog: ${route.provider}/${route.model}`);
  }
  await studioRpc(first.client, { action: 'preflight', provider: route.provider, model: route.model, withSource: false });
  provider = route.provider;
  model = route.model;
  result.provider = provider;
  result.model = model;
  result.modelSource = modelSource;
  console.log(`[gate] model route selected: ${provider}/${model} (${modelSource}, catalog size=${catalogModels.length})`);

  // Create isolated synthetic board with zero model calls.
  let job = await studioRpc(first.client, { action: 'manual', definition: def, data: { items: [], reviews: [] } });
  for (let i = 0; job.status === 'running' && i < 20; i++) {
    await sleep(500);
    job = await studioRpc(first.client, { action: 'poll', jobId: job.jobId });
  }
  if (job.status !== 'ready') throw new Error(`manual smoke draft not ready: ${JSON.stringify({ status: job.status, error: job.error })}`);
  const created = await studioRpc(first.client, { action: 'confirm', jobId: job.jobId, revision: job.revision, requestId: reqId('mk'), confirm: true });
  smokeId = created?.id ?? created?.board?.id ?? null;
  if (!smokeId) throw new Error(`confirm did not return board id: ${JSON.stringify(created).slice(0, 300)}`);
  result.smokeBoardId = smokeId;
  console.log(`[gate] isolated smoke board created id=${smokeId} revision=${created.revision}`);

  // Phase 1: real-model non-linear loop write -> review -> revise -> review -> branch finish.
  const run1 = await studioRpc(first.client, {
    action: 'playbookRun', id: smokeId, stageKey: 'write', mode: 'auto',
    provider, model, consent: true, requestId: reqId('p1run'),
  });
  result.stage1 = { initialOutcome: run1.lastAction?.outcome, initialError: run1.error ?? null };
  console.log('[gate] phase1 playbookRun started:', JSON.stringify(run1.lastAction));

  const p1Deadline = Date.now() + chainTimeoutMs;
  let st1 = null;
  let lastLogKey = '';
  for (;;) {
    await sleep(3000);
    st1 = await studioRpc(first.client, { action: 'playbookStatus', id: smokeId });
    const tl = await taskListRpc(first.client, smokeId);
    if (tl.length > maxChainTasks) {
      await studioRpc(first.client, { action: 'playbookStop', id: smokeId, requestId: reqId('capstop') }).catch(() => null);
      throw new Error(`SMOKE_TASK_CAP_EXCEEDED: tasks=${tl.length} > maxChainTasks=${maxChainTasks}`);
    }
    const activeTasks = tl.filter(t => t.status === 'queued' || t.status === 'running').length;
    const logKey = `${st1.pipelineActive}:${st1.activeStageKey}:${tl.length}:${activeTasks}:${st1.error?.code ?? ''}`;
    if (logKey !== lastLogKey) {
      lastLogKey = logKey;
      const counts = {};
      for (const t of tl) { const m = String(t.title || '').match(/\[阶段:([a-zA-Z0-9_]+)\]/); const k = m ? m[1] : 'other'; counts[k] = (counts[k] ?? 0) + 1; }
      console.log(`[gate] phase1 progress elapsed=${Math.round((Date.now() - tStart) / 1000)}s active=${st1.pipelineActive} stage=${st1.activeStageKey} tasks=${tl.length} running=${activeTasks} byStage=${JSON.stringify(counts)} err=${st1.error?.code ?? '-'}`);
    }
    if (st1.pipelineActive === false && activeTasks === 0 && tl.length > 0) break;
    if (Date.now() > p1Deadline) {
      await studioRpc(first.client, { action: 'playbookStop', id: smokeId, requestId: reqId('tostop') }).catch(() => null);
      throw new Error(`SMOKE_PHASE1_TIMEOUT after ${chainTimeoutMs}ms: ${JSON.stringify({ error: st1.error, notice: st1.notice, loopPause: st1.loopPause })}`);
    }
  }

  const boardAfter1 = await studioRpc(first.client, { action: 'get', id: smokeId });
  const summaries1 = await taskListRpc(first.client, smokeId);
  const fullTasks1 = [];
  for (const s of summaries1) fullTasks1.push(await taskGetRpc(first.client, smokeId, s.id));
  const stageCounts = {};
  for (const s of summaries1) { const m = String(s.title || '').match(/\[阶段:([a-zA-Z0-9_]+)\]/); const k = m ? m[1] : 'other'; stageCounts[k] = (stageCounts[k] ?? 0) + 1; }
  const pendingTotal = fullTasks1.reduce((n, t) => n + (t?.proposals ?? []).filter(p => p.status === 'pending').length, 0);
  const usage1 = fullTasks1.reduce((acc, t) => { const u = extractTaskTokenTotals(t); return { inputTokens: acc.inputTokens + u.inputTokens, outputTokens: acc.outputTokens + u.outputTokens, calls: acc.calls + u.calls }; }, { inputTokens: 0, outputTokens: 0, calls: 0 });

  const items1 = boardAfter1.data.items ?? [];
  const reviews1 = boardAfter1.data.reviews ?? [];
  Object.assign(checkpoints, {
    phase1CleanStopNoError: st1.error === null && st1.pipelineActive === false && st1.loopPause === null && st1.mode === 'auto',
    phase1OneItemWritten: items1.length === 1,
    phase1RevisedBodyAndVerdict: items1.length === 1 && String(items1[0].body).includes('返修') && items1[0].verdict === '已返修',
    phase1BranchToFinishScore: items1.length === 1 && Number(items1[0].score) >= 85 && items1[0].status === '定稿',
    phase1NonLinearLoopExecuted: (stageCounts.review ?? 0) >= 2 && (stageCounts.revise ?? 0) >= 1 && (stageCounts.finish ?? 0) === 1 && (stageCounts.write ?? 0) === 1,
    phase1ReviewsRecorded: reviews1.length >= 2,
    phase1ZeroPendingLeft: pendingTotal === 0,
  });
  result.stage1 = {
    ...result.stage1, finalStatus: { pipelineActive: st1.pipelineActive, mode: st1.mode, error: st1.error, loopPause: st1.loopPause, notice: st1.notice },
    items: items1, reviewsCount: reviews1.length, stageCounts, taskCount: summaries1.length, pendingTotal, usage: usage1,
  };
  console.log('[gate] phase1 finished:', JSON.stringify({ items: items1, reviewsCount: reviews1.length, stageCounts, usage: usage1 }));

  // Phase 2: full desktop restart -> autoApprove toggle in manual step mode commits proposals without user click, and fresh run never STALE.
  const scoreBefore2 = Number(items1[0]?.score ?? 0);
  const reviewsBefore2 = reviews1.length;
  const preRestartTaskIds = new Set(summaries1.map(s => s.id));
  const dataShaBeforeRestart = sha(JSON.stringify(boardAfter1.data));

  const second = await openDebugDesktop('phase2-restart');
  const boardAfterRestart = await studioRpc(second.client, { action: 'get', id: smokeId });
  const stRestart = await studioRpc(second.client, { action: 'playbookStatus', id: smokeId });
  checkpoints.phase2BoardDataSurvivesRestartUnchanged = sha(JSON.stringify(boardAfterRestart.data)) === dataShaBeforeRestart;
  checkpoints.phase2AutoApproveDefaultsOffAfterRestart = stRestart.autoApprove === false && stRestart.pipelineActive === false;

  const aaOn = await studioRpc(second.client, { action: 'playbookAutoApprove', id: smokeId, enabled: true, requestId: reqId('aaon') });
  const run2 = await studioRpc(second.client, {
    action: 'playbookRun', id: smokeId, stageKey: 'review', mode: 'step',
    provider, model, consent: true, requestId: reqId('p2run'),
  });
  const newTaskId = run2.lastAction?.taskId ?? null;
  checkpoints.phase2FreshStepRunStartedAfterRestart = run2.lastAction?.outcome === 'started' && Boolean(newTaskId) && !preRestartTaskIds.has(newTaskId) && run2.lastAction?.code !== 'STALE';
  if (!checkpoints.phase2FreshStepRunStartedAfterRestart) {
    throw new Error(`Phase2 fresh run did not start cleanly: ${JSON.stringify(run2.lastAction)}`);
  }

  const p2Deadline = Date.now() + restartTimeoutMs;
  let t2 = null, b2 = null, st2 = null;
  for (;;) {
    await sleep(3000);
    t2 = await taskGetRpc(second.client, smokeId, newTaskId);
    b2 = await studioRpc(second.client, { action: 'get', id: smokeId });
    st2 = await studioRpc(second.client, { action: 'playbookStatus', id: smokeId });
    const props = t2?.proposals ?? [];
    const stillPending = props.some(p => p.status === 'pending' || p.status === 'committing');
    if (t2 && t2.status !== 'queued' && t2.status !== 'running' && !stillPending && (b2.data.reviews?.length ?? 0) > reviewsBefore2) break;
    if (Date.now() > p2Deadline) {
      throw new Error(`SMOKE_PHASE2_TIMEOUT: taskStatus=${t2?.status} props=${JSON.stringify(props.map(p => [p.id?.slice(0, 8), p.status]))} reviews=${b2.data.reviews?.length} err=${JSON.stringify(st2.error)}`);
    }
  }
  await studioRpc(second.client, { action: 'playbookAutoApprove', id: smokeId, enabled: false, requestId: reqId('aaoff') }).catch(() => null);

  const committedProps2 = (t2?.proposals ?? []).filter(p => p.status === 'committed');
  checkpoints.phase2AutoApproveCommittedWithoutManualDecide = committedProps2.length >= 1 && (t2.proposals ?? []).every(p => !['pending', 'committing', 'uncertain'].includes(p.status));
  checkpoints.phase2AutoApproveWroteRealData = (b2.data.reviews?.length ?? 0) >= reviewsBefore2 + 1 && Number(b2.data.items?.[0]?.score ?? 0) > scoreBefore2;
  checkpoints.phase2ManualStepDidNotChainStages = st2.pipelineActive === false && st2.error === null;
  result.stage2 = {
    autoApproveInitiallyOn: aaOn.autoApprove === true, newTaskId, taskStatus: t2?.status,
    proposalStatuses: (t2?.proposals ?? []).map(p => p.status), scoreBefore: scoreBefore2, scoreAfter: b2.data.items?.[0]?.score,
    reviewsBefore: reviewsBefore2, reviewsAfter: b2.data.reviews?.length, manualDecideCallsByGate: 0,
    usage: extractTaskTokenTotals(t2),
  };
  console.log('[gate] phase2 finished:', JSON.stringify(result.stage2));
} catch (err) {
  result.errors.push(String(err?.stack ?? err?.message ?? err).slice(0, 2000));
  console.error('[gate] ERROR:', result.errors[0]);
} finally {
  try {
    // Reconnect via a fresh debug desktop if current client is gone or plugin was mid-install.
    if (!liveClient || liveClient.ws?.readyState !== 1) {
      if (smokeId || baselineBoards) {
        try {
          const c = await openDebugDesktop('cleanup-reconnect', { requirePlugin: false });
          liveClient = c.client;
        } catch (e) { result.cleanup.reconnectError = String(e?.message ?? e); }
      }
    }
    const client = liveClient;
    if (client && smokeId) {
      result.cleanup.boardStop = await studioRpc(client, { action: 'playbookStop', id: smokeId, requestId: reqId('finstop') }, { allowFail: true }).then(r => r?.ok === true, () => false);
      const listNow = await studioRpc(client, { action: 'list' }).catch(() => ({ boards: [] }));
      const exists = (listNow.boards ?? []).some(b => b.id === smokeId);
      if (exists) {
        const fresh = await studioRpc(client, { action: 'get', id: smokeId });
        const purged = await studioRpc(client, { action: 'purge', id: smokeId, expectedRevision: fresh.revision, requestId: reqId('purge'), confirm: true }, { timeoutMs: 120000, allowFail: true }).catch(err => ({ ok: false, error: String(err?.message ?? err) }));
        result.cleanup.purgeOk = Boolean(purged?.ok === true && purged?.studio?.purged);
        if (!result.cleanup.purgeOk) result.cleanup.purgeRaw = JSON.stringify(purged).slice(0, 400);
      } else {
        result.cleanup.purgeOk = true;
      }
    }
    if (client && (smokeId || baselineBoards)) {
      const listEnd = await studioRpc(client, { action: 'list' });
      result.cleanup.smokeBoardAbsentFromList = !(listEnd.boards ?? []).some(b => b.id === smokeId);
      if (baselineBoards) {
        const afterBoards = await snapshotAllBoards(client);
        const diffs = [];
        for (const [id, pre] of baselineBoards) {
          const post = afterBoards.get(id);
          if (!post || post.revision !== pre.revision || post.dataSha !== pre.dataSha || post.defSha !== pre.defSha) diffs.push(id);
        }
        for (const id of afterBoards.keys()) if (!baselineBoards.has(id)) diffs.push(`unexpected:${id}`);
        result.cleanup.preexistingBoardsUnchanged = diffs.length === 0 && result.cleanup.smokeBoardAbsentFromList === true;
        result.cleanup.changedBoardDiffs = diffs;
      }
    }
    closeLiveClient();

    if (smokeId) {
      // Ledger file must also drop smoke ledger after host persistence flush.
      const diskDeadline = Date.now() + 30000;
      let ledgerLeft = true;
      while (Date.now() < diskDeadline) {
        const j = await readDiskTasksJson();
        ledgerLeft = j ? diskLedgerContains(j, smokeId) : false;
        if (!ledgerLeft) break;
        await sleep(1000);
      }
      result.cleanup.smokeLedgerRemovedFromDisk = !ledgerLeft;
    }

    result.cleanup.normalDesktop = await restoreNormalDesktop();
  } catch (cleanupErr) {
    result.cleanup.cleanupError = String(cleanupErr?.stack ?? cleanupErr).slice(0, 1500);
  } finally {
    closeLiveClient();
    await rm(workTmp, { recursive: true, force: true }).catch(() => null);
  }

  result.pass = result.errors.length === 0
    && Object.keys(checkpoints).length >= 10
    && Object.values(checkpoints).every(v => v === true)
    && result.cleanup.smokeBoardAbsentFromList === true
    && result.cleanup.preexistingBoardsUnchanged === true
    && result.cleanup.smokeLedgerRemovedFromDisk === true
    && result.cleanup.normalDesktop?.ok === true;

  result.checks = checkpoints;
  result.durationMs = Date.now() - tStart;
  if (process.env.SMOKE_OUT_JSON) {
    await writeFile(process.env.SMOKE_OUT_JSON, JSON.stringify(result, null, 2) + '\n', 'utf8').catch(() => null);
  }
  console.log('SMOKE_GATE_RESULT ' + JSON.stringify({
    pass: result.pass, checks: result.checks, failedChecks: Object.entries(checkpoints).filter(([, v]) => v !== true).map(([k]) => k),
    smokeBoardId: result.smokeBoardId, stage1: result.stage1 ? { items: result.stage1.items, reviewsCount: result.stage1.reviewsCount, stageCounts: result.stage1.stageCounts, usage: result.stage1.usage, status: result.stage1.finalStatus } : null,
    stage2: result.stage2, cleanup: result.cleanup, errors: result.errors, durationSec: Math.round(result.durationMs / 1000),
  }));
  process.exit(result.pass ? 0 : 1);
}
