import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  sleep, createDesktopController, studioRpc, studioTry, platformRpc,
  pluginManagerRpc, listBundles,
} from './lib/desktop-rpc.mjs';
import { usageTokens } from '../src/dshome/platform/ai/usage.mjs';
import { stageKeyFromTitle } from '../src/dshome/platform/studio/host/playbook-graph.mjs';
import { stageGraphHasCycle } from './lib/stage-graph.mjs';

if (process.env.ALLOW_REAL_MODEL_SMOKE !== '1') {
  console.error('Refusing real-model smoke: set ALLOW_REAL_MODEL_SMOKE=1 explicitly (restarts desktop and calls a paid model on an isolated temporary board).');
  process.exit(2);
}

const scenarioName = process.env.SMOKE_SCENARIO || 'loop';
const SCENARIOS = {
  loop: {
    stageKeys: ['draft', 'review', 'revise', 'finish'],
    reviewStageKey: 'review',
    expectLoop: true,
    prompt: [
      '请做一个简洁的「样稿质量审核」工作台，严格遵守以下明确结构需求（不要提问，直接设计并提交）：',
      '1. 表结构（字段 key 必须完全一致）：主表 drafts（主键 code 文本、body 文本、score 数值、status 文本）；审校记录表 reviews（主键 code 文本、draft_code 文本、note 文本）。',
      '2. 声明 execution@1 与 playbook@1，只设 1 个执行角色和 4 个任务模板，角色 limits 省略或保持 timeoutMs:null、maxTokensPerRun:null，不开 projectRead/allowRoot，角色对两表 read 全字段，propose.create 允许两表全部字段，propose.update 允许 drafts 的 body、score、status。',
      '3. 四个阶段（playbook.stages 的 key 必须依次为 draft、review、revise、finish，label 分别为 起草、审核、返修、定稿，outputTable 均为 drafts，每阶段 views 配对应核心视图）：',
      '   - draft 起草：新建一条 drafts（code 取未占用编号如 D-1，body 写 40–60 字中文段落，status 填 草稿，不填 score）。',
      '   - review 审核：先 board_query 读目标 drafts 行 _id 和当前 score，并查 reviews 已有 code；一次 proposal_stage 含 2 个操作：create 一条 reviews（code 唯一如 RV-1/RV-2 递增、draft_code 为目标 code、note 为一句短评语）+ update 目标 drafts 的 score（规则：当前 score 为空时写 60，否则写当前 score 加 40，只改 score 字段保证非空操作）。',
      '   - revise 返修：一次 proposal_stage 只含 1 个 update：把目标 drafts 的 body 更新为当前 body 末尾加 （已返修） 后的完整文本（不改其他字段）。',
      '   - finish 定稿：一次 proposal_stage 只含 1 个 update：把目标 drafts 的 status 改为 定稿。',
      '4. 所有任务模板 inputs 只保留一个必填单选目标输入（draft 无输入，review/revise/finish 的目标输入 table 为 drafts、multiple:false、required:true），不设多余必填参考输入。任务 goal 必须写明先 board_query 查 _id、恰好调用一次 proposal_stage、提交后一句中文收尾。',
      '5. 阶段流转：draft 的 next 为 review；review 命中条件分支 score >= 85（branches:[{when:"score >= 85",table:"drafts",next:"finish"}]，可带 table 字段）跳 finish，否则 next 到 revise；revise 的 next 回环到 review；finish 无 next 作为数组最后阶段。review 与 revise 配 loop:{maxVisits:4}。每个阶段 views 配 1–2 个已声明视图。',
      '完成后直接 workbench_submit({validate:true}) 提交，不要中途提问。',
    ].join('\n'),
  },
  linear: {
    stageKeys: ['draft', 'review', 'finish'],
    reviewStageKey: 'review',
    expectLoop: false,
    prompt: [
      '请做一个简洁的「样稿登记归档」工作台，严格遵守以下明确结构需求（不要提问，直接设计并提交）：',
      '1. 表结构（字段 key 必须完全一致）：主表 drafts（主键 code 文本、body 文本、score 数值、status 文本）；记录表 reviews（主键 code 文本、draft_code 文本、note 文本）。',
      '2. 声明 execution@1 与 playbook@1，只设 1 个执行角色和 3 个任务模板，角色 limits 省略或保持 timeoutMs:null、maxTokensPerRun:null，不开 projectRead/allowRoot，角色对两表 read 全字段，propose.create 允许两表全部字段，propose.update 允许 drafts 的 score、status。',
      '3. 三个任务与三个线性阶段（playbook.stages 的 key 依次为 draft、review、finish，label 为 起草、审核、归档，outputTable 均为 drafts，views 各配 1–2 个核心视图）：',
      '   - draft 起草：新建一条 drafts（code 取 D-1，body 写 40–60 字中文段落，status 填 草稿，不填 score）。',
      '   - review 审核：一次 proposal_stage 含 2 个操作：create 一条 reviews（唯一 code 如 RV-1、draft_code 为目标 code、note 短评语）+ update 目标 drafts 的 score（当前 score 为空写 88，否则写当前 score 加 1，只改 score 保证非空操作）。',
      '   - finish 归档：一次 proposal_stage 只含 1 个 update：目标 drafts 的 status 改为 定稿。',
      '4. draft 无输入，review/finish 各保留一个必填单选目标输入（table 为 drafts、multiple:false、required:true），goal 写清先 board_query 查 _id、恰好一次 proposal_stage、一句中文收尾。',
      '5. 本需求明确是纯线性流程：draft 的 next 为 review，review 的 next 为 finish，finish 无 next 放数组最后；不要加任何 branches 条件分支，也不要让流程回环。',
      '完成后直接 workbench_submit({validate:true}) 提交，不要中途提问。',
    ].join('\n'),
  },
};

if (scenarioName !== 'both' && !Object.hasOwn(SCENARIOS, scenarioName)) {
  console.error(`Invalid SMOKE_SCENARIO=${scenarioName}; expected loop, linear or both.`);
  process.exit(2);
}
const scenarios = scenarioName === 'both' ? Object.keys(SCENARIOS) : [scenarioName];
const envProvider = process.env.SMOKE_PROVIDER || '';
const envModel = process.env.SMOKE_MODEL || '';
if ((envProvider && !envModel) || (!envProvider && envModel)) {
  console.error('SMOKE_PROVIDER and SMOKE_MODEL must be set together (omit both to use Maker default model).');
  process.exit(2);
}

const desktopExe = process.env.SMOKE_DESKTOP_EXE || 'D:\\DeepSeekharness\\DeepSeek Harness.exe';
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const tasksFile = join(dshHome, 'storages', 'dshome_tasks.json');
const installSpec = (process.env.SMOKE_INSTALL_SPEC || '').trim();
const makerTimeoutMs = Number(process.env.SMOKE_MAKER_TIMEOUT_MS || 600000);
const makerMaxTokens = Number(process.env.SMOKE_MAKER_MAX_TOKENS || 1500000);
const chainTimeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 900000);
const restartTimeoutMs = Number(process.env.SMOKE_RESTART_TIMEOUT_MS || 300000);
const maxChainTasks = Number(process.env.SMOKE_MAX_TASKS || 16);
const maxQuestions = 2;

const sha = s => createHash('sha256').update(s).digest('hex');
const reqId = tag => `smk_${tag}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

function sumRunTokens(tasks) {
  let input = 0, output = 0, calls = 0;
  for (const r of tasks.flatMap(task => task.runs)) {
    const t = r?.usage?.totals ?? r?.usage ?? {};
    if (Number.isFinite(t.inputTokens)) input += t.inputTokens;
    if (Number.isFinite(t.outputTokens)) output += t.outputTokens;
    calls += r.calls;
  }
  return { inputTokens: input, outputTokens: output, calls };
}

async function assertNoActiveTasksOnDisk() {
  let j = null;
  try { j = JSON.parse(await readFile(tasksFile, 'utf8')); } catch (err) { if (err?.code === 'ENOENT') return; throw err; }
  const active = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    if (typeof o.id === 'string' && (o.status === 'queued' || o.status === 'running')) active.push({ id: o.id, status: o.status });
    for (const v of Object.values(o)) walk(v);
  })(j?.tables?.ledgers ?? j);
  if (active.length) throw new Error(`SMOKE_PRECHECK_ACTIVE_TASKS: ${JSON.stringify(active.slice(0, 8))}`);
}

function diskHasLedger(j, boardId) {
  const root = j?.tables?.ledgers ?? j?.ledgers;
  if (!root || typeof root !== 'object') return false;
  if (!Array.isArray(root) && Object.prototype.hasOwnProperty.call(root, boardId)) return true;
  let found = false;
  (function walk(o) {
    if (found || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    if (o.boardId === boardId || (o.id === boardId && Array.isArray(o.tasks))) { found = true; return; }
    for (const v of Object.values(o)) walk(v);
  })(root);
  return found;
}

async function listTaskSummaries(client, boardId) {
  const r = await studioRpc(client, { action: 'taskList', id: boardId });
  return r?.tasks ?? [];
}
async function getTask(client, boardId, taskId) {
  const r = await studioRpc(client, { action: 'taskGet', id: boardId, taskId });
  return r?.task ?? null;
}

async function snapshotBoards(client) {
  const list = await studioRpc(client, { action: 'list' });
  const map = new Map();
  for (const s of list?.boards ?? []) {
    const b = await studioRpc(client, { action: 'get', id: s.id });
    map.set(b.id, { revision: b.revision, dataSha: sha(JSON.stringify(b.data)), defSha: sha(JSON.stringify(b.definition)) });
  }
  return map;
}

const tStart = Date.now();
const workDir = await mkdtemp(join(tmpdir(), 'whale-maker-gate-'));
const desk = createDesktopController({ desktopExe, workDir });
const result = { pass: false, scenario: scenarioName, checks: {}, cleanup: {}, errors: [] };
let originalSpec, baselineBoards;
let startedDesktop = false;

async function installedSpec(client) {
  const bundles = (await listBundles(client)).filter(b => b.name === 'dshome-plugin');
  if (!bundles.length) return null;
  if (bundles.length !== 1 || !bundles[0].source?.startsWith('link:')) {
    throw new Error('Temporary switching requires one locally linked DSHOME bundle.');
  }
  return realpath(bundles[0].source.slice(5));
}

async function switchBundle(client, spec) {
  const current = await installedSpec(client);
  if (current === spec) return;
  await assertNoActiveTasksOnDisk();
  if (current) await pluginManagerRpc(client, 'pluginManager/removeBundle', { name: 'dshome-plugin' }, 180000);
  await pluginManagerRpc(client, 'pluginManager/installBundle', {
    spec: spec.replaceAll('\\', '/'), options: { enabled: true, requestId: reqId('inst') },
  }, 240000);
}

async function openDesktop(tag, options) {
  await assertNoActiveTasksOnDisk();
  startedDesktop = true;
  return (await desk.openDebug(tag, options)).client;
}

async function currentClient() {
  return desk.liveClient?.ws?.readyState === 1 ? desk.liveClient : openDesktop('reconnect', { requirePlugin: false });
}

async function findMakerReadyJob(client, job) {
  let cur = job, questions = 0;
  const deadline = Date.now() + makerTimeoutMs;
  let lastStatus = '';
  for (;;) {
    const tokens = usageTokens(cur.usage?.totals) ?? 0;
    const st = `${cur.status}:${cur.revision}:${tokens}`;
    if (st !== lastStatus) {
      lastStatus = st;
      console.log(`[gate] maker status=${cur.status} rev=${cur.revision} tokens=${tokens} elapsed=${Math.round((Date.now() - tStart) / 1000)}s`);
    }
    if (cur.status === 'failed' || cur.status === 'stopped') {
      throw new Error(`Maker job ended ${cur.status}: ${cur.error ?? ''} ${JSON.stringify((cur.events ?? []).slice(-3))}`);
    }
    if (tokens > makerMaxTokens) {
      await studioTry(client, { action: 'stop', jobId: cur.jobId });
      throw new Error(`SMOKE_MAKER_TOKEN_CAP exceeded (${tokens} > ${makerMaxTokens})`);
    }
    if (Date.now() > deadline) {
      await studioTry(client, { action: 'stop', jobId: cur.jobId });
      throw new Error(`SMOKE_MAKER_TIMEOUT after ${makerTimeoutMs}ms (last status ${cur.status})`);
    }
    if (cur.status === 'ready') return cur;
    await sleep(3000);
    cur = await studioRpc(client, { action: 'poll', jobId: cur.jobId });
    if (cur.status === 'question') {
      if (++questions > maxQuestions) {
        await studioTry(client, { action: 'stop', jobId: cur.jobId });
        throw new Error('Maker asked more questions than allowed: ' + String(cur.question || '').slice(0, 200));
      }
      cur = await studioRpc(client, {
        action: 'revise', jobId: cur.jobId, revision: cur.revision,
        prompt: '请直接按我提示词里给定的默认表名、字段 key、阶段 key 与数值规则完成，不要再提问；结构校验通过后直接 workbench_submit({validate:true}) 提交。',
      });
    }
  }
}

async function runStageAutoToSettle(client, boardId, stageKey, label) {
  await studioRpc(client, {
    action: 'playbookRun', id: boardId, ...(stageKey ? { stageKey } : {}), mode: 'auto',
    provider: result.provider, model: result.model, consent: true, requestId: reqId('auto'),
  });
  const deadline = Date.now() + chainTimeoutMs;
  for (;;) {
    await sleep(3000);
    const st = await studioRpc(client, { action: 'playbookStatus', id: boardId });
    const tl = await listTaskSummaries(client, boardId);
    if (tl.length > maxChainTasks) {
      await studioTry(client, { action: 'playbookStop', id: boardId, requestId: reqId('cap') });
      throw new Error(`SMOKE_TASK_CAP_EXCEEDED in ${label}: ${tl.length} > ${maxChainTasks}`);
    }
    const running = tl.filter(t => t.status === 'queued' || t.status === 'running').length;
    if (!st.pipelineActive && !running) return { status: st, summaries: tl };
    if (Date.now() > deadline) {
      await studioTry(client, { action: 'playbookStop', id: boardId, requestId: reqId('to') });
      throw new Error(`SMOKE_CHAIN_TIMEOUT in ${label}: ${JSON.stringify({ error: st.error, notice: st.notice })}`);
    }
  }
}


function ensureChecks(checks) {
  const failed = Object.keys(checks).filter(k => checks[k] !== true);
  if (failed.length) throw new Error('Failed checks: ' + failed.join(', '));
}

async function runScenario(name, route, report) {
  const scenario = SCENARIOS[name];
  const { checks, cleanup } = report;
  let client = desk.liveClient;
  let makerJobId, smokeId;
  console.log('[gate] starting ' + name);
  try {
    // Maker model authors the workbench via real start -> poll/revise -> confirm.
    const startedJob = await studioRpc(client, {
      action: 'start', prompt: scenario.prompt, provider: route.provider, model: route.model, consent: true,
    });
    makerJobId = startedJob.jobId;
    const readyJob = await findMakerReadyJob(client, startedJob);
    const createdBoard = await studioRpc(client, {
      action: 'confirm', jobId: readyJob.jobId, revision: readyJob.revision, requestId: reqId('mk'), confirm: true,
    });
    makerJobId = null;
    smokeId = createdBoard?.id ?? null;
    if (!smokeId || baselineBoards.has(smokeId)) {
      smokeId = null;
      throw new Error('Maker confirmation did not create a new board');
    }
    report.smokeBoardId = smokeId;
    console.log(`[gate] Maker produced board id=${smokeId} tables=${createdBoard.definition?.tables?.map(t => t.key).join(',')}`);

    // Structural acceptance: matches scenario prompt shape, not hardcoded template internals.
    const def = createdBoard.definition ?? {};
    const stageDefs = def.playbook?.stages ?? [];
    const defStageKeys = stageDefs.map(s => s.key);
    checks.makerProducedPlaybookAndTasks = def.playbook && Array.isArray(stageDefs) && stageDefs.length === scenario.stageKeys.length
      && Array.isArray(def.execution?.tasks) && def.execution.tasks.length === scenario.stageKeys.length
      && stageDefs.every(s => def.execution.tasks.some(t => t.key === s.taskKey));
    checks.makerStageKeysMatchPrompt = JSON.stringify(defStageKeys) === JSON.stringify(scenario.stageKeys);
    checks.makerGraphShapeMatchesScenario = scenario.expectLoop
      ? stageGraphHasCycle(stageDefs)
      : (!stageGraphHasCycle(stageDefs) && stageDefs.every(s => !(s.branches ?? []).length));
    checks.makerTwoPromptTablesPresent = Array.isArray(def.tables)
      && def.tables.some(t => t.key === 'drafts' && Array.isArray(t.fields) && t.fields.some(f => f.key === 'score') && t.fields.some(f => f.key === 'status'))
      && def.tables.some(t => t.key === 'reviews');

    const stBefore = await studioRpc(client, { action: 'playbookStatus', id: smokeId });
    checks.initialPlaybookSupportedAndNoError = stBefore.supported === true && stBefore.hasPlaybook === true;

    // Real-model execution of the Maker-produced stages.
    ensureChecks(checks);
    const settled = await runStageAutoToSettle(client, smokeId, scenario.stageKeys[0], name);
    const stEnd = settled.status;
    const boardAfter1 = await studioRpc(client, { action: 'get', id: smokeId });
    const drafts1 = boardAfter1.data?.drafts ?? [];
    const reviews1 = boardAfter1.data?.reviews ?? [];
    const sequence = settled.summaries.map(s => stageKeyFromTitle(s.title));
    const fullTasks1 = [];
    for (const s of settled.summaries) fullTasks1.push(await getTask(client, smokeId, s.id));
    const pendingLeft1 = fullTasks1.reduce((n, t) => n + (t?.proposals ?? []).filter(p => p.status === 'pending').length, 0);
    const usage1 = sumRunTokens(fullTasks1);
    report.maker = {
      makerUsage: readyJob.usage?.totals ?? null, draftRowCount: drafts1.length, reviewRowCount: reviews1.length,
      draftRowSample: drafts1[0] ? { code: drafts1[0].code, score: drafts1[0].score, status: drafts1[0].status, body: String(drafts1[0].body ?? '').slice(0, 120) } : null,
      sequence, taskCount: settled.summaries.length, stageStatuses: stEnd.stages?.map(s => [s.key, s.state]),
      finalNotice: stEnd.notice, error: stEnd.error, usage: usage1,
    };
    console.log('[gate] Maker board execution settled:', JSON.stringify({ sequence, drafts: report.maker.draftRowSample, reviews: reviews1.length, error: stEnd.error, usage: usage1 }));

    checks.execCleanFinishNoError = stEnd.mode === 'auto' && !stEnd.pipelineActive && !stEnd.error && pendingLeft1 === 0;
    const expected = scenario.expectLoop ? ['draft', 'review', 'revise', 'review', 'finish'] : scenario.stageKeys;
    checks.execStageTasksFollowPrompt = JSON.stringify(sequence) === JSON.stringify(expected);
    if (scenario.expectLoop) {
      checks.execLoopAndBranchSemantics = drafts1.length === 1 && reviews1.length === 2
        && Number(drafts1[0]?.score) === 100 && String(drafts1[0]?.body ?? '').includes('返修') && drafts1[0]?.status === '定稿';
    } else {
      checks.execLinearSemantics = drafts1.length === 1 && reviews1.length === 1
        && Number(drafts1[0]?.score) === 88 && drafts1[0]?.status === '定稿';
    }

    // Desktop restart -> autoApprove switch on board -> step run fresh without STALE, auto-pump commits without user click.
    ensureChecks(checks);
    const dataShaBeforeRestart = sha(JSON.stringify(boardAfter1.data));
    const preRestartIds = new Set(settled.summaries.map(s => s.id));
    client = await openDesktop('restart');

    const stAfterRestart = await studioRpc(client, { action: 'playbookStatus', id: smokeId });
    const boardAfterRestart = await studioRpc(client, { action: 'get', id: smokeId });
    checks.boardUnchangedByRestart = sha(JSON.stringify(boardAfterRestart.data)) === dataShaBeforeRestart;
    checks.autoApproveResetsOffAfterRestart = stAfterRestart.autoApprove === false && stAfterRestart.pipelineActive === false;

    const aaOn = await studioRpc(client, { action: 'playbookAutoApprove', id: smokeId, enabled: true, requestId: reqId('aaon') });
    const run2 = await studioRpc(client, {
      action: 'playbookRun', id: smokeId, stageKey: scenario.reviewStageKey, mode: 'step',
      provider: route.provider, model: route.model, consent: true, requestId: reqId('p2run'),
    });
    const newTaskId = run2.lastAction?.taskId ?? null;
    checks.postRestartFreshRunStartedNoStale = run2.lastAction?.outcome === 'started' && Boolean(newTaskId)
      && !preRestartIds.has(newTaskId) && run2.lastAction?.code !== 'STALE' && aaOn.autoApprove === true;
    if (!checks.postRestartFreshRunStartedNoStale) throw new Error('Post-restart step run failed to start: ' + JSON.stringify(run2.lastAction));

    const reviewsBefore2 = reviews1.length;
    const scoreBefore2 = Number(drafts1[0]?.score ?? 0);
    const p2Deadline = Date.now() + restartTimeoutMs;
    let task2 = null, board2 = null, st2 = null;
    for (;;) {
      await sleep(3000);
      task2 = await getTask(client, smokeId, newTaskId);
      board2 = await studioRpc(client, { action: 'get', id: smokeId });
      st2 = await studioRpc(client, { action: 'playbookStatus', id: smokeId });
      const props = task2?.proposals ?? [];
      const busyProps = props.some(p => p.status === 'pending' || p.status === 'committing');
      if (busyProps && !st2.autoApprove) throw new Error(st2.notice || 'Automatic approval stopped');
      if (task2 && !['queued', 'running'].includes(task2.status) && !busyProps) break;
      if (Date.now() > p2Deadline) {
        throw new Error(`SMOKE_PHASE2_TIMEOUT: taskStatus=${task2?.status} props=${JSON.stringify(props.map(p => [p.id?.slice(0, 8), p.status]))} notice=${st2?.notice}`);
      }
    }
    await studioTry(client, { action: 'playbookAutoApprove', id: smokeId, enabled: false, requestId: reqId('aaoff') });

    const props2 = task2?.proposals ?? [];
    report.postRestart = {
      newTaskId, taskStatus: task2?.status, proposalStatuses: props2.map(p => p.status),
      reviewsBefore: reviewsBefore2, reviewsAfter: board2.data?.reviews?.length,
      scoreBefore: scoreBefore2, scoreAfter: board2.data?.drafts?.[0]?.score,
      manualDecideCallsByGate: 0, usage: sumRunTokens([task2]),
    };
    checks.postRestartAutoApproveCommittedWithoutUserClick = props2.length >= 1 && props2.some(p => p.status === 'committed')
      && props2.every(p => !['pending', 'committing', 'uncertain'].includes(p.status));
    checks.postRestartAutoApproveWroteFormalData = board2.data?.reviews?.length === reviewsBefore2 + 1
      && Number(board2.data?.drafts?.[0]?.score) === scoreBefore2 + (scenario.expectLoop ? 40 : 1);
    checks.postRestartStepModeDidNotChain = st2.mode === 'step' && !st2.pipelineActive && !st2.error
      && (await listTaskSummaries(client, smokeId)).length === preRestartIds.size + 1;
    console.log('[gate] post-restart phase settled:', JSON.stringify(report.postRestart));
    ensureChecks(checks);
  } finally {
    if (makerJobId || smokeId) client = await currentClient();
    if (makerJobId) cleanup.makerJobStopped = !(await studioTry(client, { action: 'stop', jobId: makerJobId })).error;
    if (smokeId) {
      await studioTry(client, { action: 'playbookStop', id: smokeId, requestId: reqId('finstop') });
      const fresh = await studioRpc(client, { action: 'get', id: smokeId });
      const purged = await studioRpc(client, {
        action: 'purge', id: smokeId, expectedRevision: fresh.revision, requestId: reqId('purge'), confirm: true,
      }, { timeoutMs: 120000 });
      cleanup.purgeOk = purged?.purged?.id === smokeId && purged.purged.revision === fresh.revision;
      const list = await studioRpc(client, { action: 'list' });
      cleanup.smokeBoardAbsentFromList = !list.boards.some(b => b.id === smokeId);
      const diskDeadline = Date.now() + 30000;
      let left = true;
      while (Date.now() < diskDeadline) {
        let j = null;
        try { j = JSON.parse(await readFile(tasksFile, 'utf8')); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        left = j ? diskHasLedger(j, smokeId) : false;
        if (!left) break;
        await sleep(1000);
      }
      cleanup.smokeLedgerRemovedFromDisk = !left;
      ensureChecks(cleanup);
    }
  }
}

try {
  const target = installSpec && await realpath(installSpec);
  let client = await openDesktop('baseline');
  baselineBoards = await snapshotBoards(client);
  if (target) {
    originalSpec = await installedSpec(client);
    if (!originalSpec) throw new Error('Cannot identify the original DSHOME plugin');
    await switchBundle(client, target);
    client = await openDesktop('post-install');
    result.checks.bundleInstalledCorrectly = await installedSpec(client) === target;
    ensureChecks(result.checks);
  }
  const modelsOuter = await platformRpc(client, { action: 'ai', request: { action: 'models' } });
  const catalogModels = modelsOuter?.result?.models ?? [];
  const route = envProvider
    ? { provider: envProvider, model: envModel }
    : (catalogModels.length ? { provider: catalogModels[0].provider, model: catalogModels[0].model } : null);
  if (!route) throw new Error('No available model in catalog for Maker.');
  if (!catalogModels.some(m => m.provider === route.provider && m.model === route.model)) {
    throw new Error(`Requested model not in catalog: ${route.provider}/${route.model}`);
  }
  await studioRpc(client, { action: 'preflight', provider: route.provider, model: route.model, withSource: false });
  result.provider = route.provider;
  result.model = route.model;
  result.modelSource = envProvider ? 'env-override' : 'maker-default-catalog-first';
  console.log(`[gate] model route: ${result.provider}/${result.model} (${result.modelSource}, catalog=${catalogModels.length})`);

  for (const name of scenarios) {
    const report = scenarios.length === 1 ? result : (result[name] = { checks: {}, cleanup: {} });
    await runScenario(name, route, report);
  }
} catch (err) {
  result.errors.push(String(err?.stack ?? err).slice(0, 2000));
  console.error('[gate] ERROR:', result.errors[0]);
} finally {
  if (baselineBoards) {
    try {
      const after = await snapshotBoards(await currentClient());
      const ids = new Set([...baselineBoards.keys(), ...after.keys()]);
      const diffs = [...ids].filter(id => JSON.stringify(baselineBoards.get(id)) !== JSON.stringify(after.get(id)));
      result.cleanup.changedBoardDiffs = diffs;
      result.cleanup.preexistingBoardsUnchanged = diffs.length === 0;
    } catch (err) { result.errors.push('Board verification: ' + err.message); }
  }
  if (originalSpec) {
    try {
      const client = await currentClient();
      await switchBundle(client, originalSpec);
      result.cleanup.originalPluginRestored = await installedSpec(client) === originalSpec;
    } catch (err) { result.errors.push('Bundle restoration: ' + err.message); }
  }
  if (startedDesktop) {
    try {
      await assertNoActiveTasksOnDisk();
      result.cleanup.normalDesktop = await desk.restoreNormal();
    } catch (err) { result.errors.push('Desktop restoration: ' + err.message); }
  }
  desk.closeClient();
  await rm(workDir, { recursive: true, force: true });
  result.pass = !result.errors.length && result.cleanup.preexistingBoardsUnchanged === true
    && (!installSpec || result.cleanup.originalPluginRestored === true) && result.cleanup.normalDesktop?.ok === true;
  result.durationMs = Date.now() - tStart;
  if (process.env.SMOKE_OUT_JSON) await writeFile(process.env.SMOKE_OUT_JSON, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log('SMOKE_GATE_RESULT ' + JSON.stringify(result));
  process.exitCode = result.pass ? 0 : 1;
}
