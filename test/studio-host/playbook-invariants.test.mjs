import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createTaskKernel } from '../../src/dshome/platform/studio/execution/kernel.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { validateData } from '../../src/dshome/platform/studio/engine/index.mjs';
import { PROPOSAL_STATUSES } from '../../src/dshome/platform/studio/execution/model.mjs';
import { createPlaybookRunner } from '../../src/dshome/platform/studio/host/playbook.mjs';
import { seedBoard, scriptRunner, taskMemory, boardA } from '../studio-execution/task-fixtures.mjs';
import { sampleDefinition } from '../studio-execution/fixtures.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
const ACTIVE = new Set(['queued', 'running']);
const VALID_RUN_OUTCOMES = new Set(['started', 'already_running', 'needs_review', 'needs_input', 'failed', 'running', 'settled', 'halted', 'stopped']);
const BENIGN_DOMAIN_CODES = new Set(['STALE', 'INVALID', 'NOT_FOUND', 'CAPACITY', 'CANCELLED', 'DENIED', 'LIMIT', 'UNCERTAIN', 'UNAVAILABLE', 'AGENT_FAILED', 'AGENT_ABORTED']);

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`INVARIANT_RPC_TIMEOUT: ${label}`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function tryDomain(promise, label, stats) {
  try {
    return await withTimeout(promise, 12000, label);
  } catch (err) {
    const msg = String(err?.message ?? '');
    if (msg.startsWith('INVARIANT_RPC_TIMEOUT')) throw err;
    const code = err?.code ? String(err.code) : '';
    if (code && BENIGN_DOMAIN_CODES.has(code)) {
      stats.domainConflicts = (stats.domainConflicts ?? 0) + 1;
      return null;
    }
    throw err;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

function sleepAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function invariantDefinition() {
  const def = structuredClone(sampleDefinition());
  def.name = '阶段不变量测试台';
  def.extensions = [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }];
  def.execution.tasks = [
    {
      key: 't_plan', label: '规划生成', role: 'contract_reviewer',
      goal: 'GOAL_PLAN 依据合同与参考资料生成报告提案。',
      inputs: [
        { key: 'target', label: '目标合同', table: 'contracts', multiple: false, required: true },
        { key: 'refs', label: '已有报告参考', table: 'reports', multiple: true, required: true },
        { key: 'optRef', label: '可选单份参考', table: 'reports', multiple: false, required: false },
      ],
    },
    {
      key: 't_audit', label: '审校反馈', role: 'contract_reviewer',
      goal: 'GOAL_AUDIT 审校目标合同并提交报告提案。',
      inputs: [
        { key: 'target', label: '目标合同', table: 'contracts', multiple: false, required: true },
        { key: 'optRef', label: '可选参照报告', table: 'reports', multiple: false, required: false },
      ],
    },
    {
      key: 't_finish', label: '收尾确认', role: 'contract_reviewer',
      goal: 'GOAL_FINISH 收尾确认合同状态并提交汇总报告。',
      inputs: [{ key: 'target', label: '目标合同', table: 'contracts', multiple: false, required: true }],
    },
  ];
  def.playbook = {
    stages: [
      { key: 's1', label: '起草', taskKey: 't_plan', views: ['contracts_list'], allowEmptyInputs: ['refs'], outputTable: 'reports', next: 's2', loop: { maxVisits: 3 } },
      {
        key: 's2', label: '审校', taskKey: 't_audit', views: ['contracts_list', 'reports_list'], outputTable: 'reports', next: 's1', loop: { maxVisits: 2 },
        branches: [{ when: "risk_level == '高'", table: 'contracts', next: 's3' }],
      },
      { key: 's3', label: '收尾', taskKey: 't_finish', views: ['contracts_list'], outputTable: 'reports' },
    ],
  };
  return def;
}

function scenarioData() {
  return { ...boardA(), reports: [], purchase_orders: [] };
}

async function runScenario({ seed, steps, groupLabel }) {
  const rng = mulberry32(seed);
  const stats = { domainConflicts: 0, runsStarted: 0, proposalsSeen: 0, maxTaskCount: 0, committedTotal: 0 };
  const facility = taskMemory();
  const def = invariantDefinition();
  const seedStore = createStore(facility);
  const seeded = await seedBoard(seedStore, def, scenarioData());
  await seedStore.close();
  const boardId = seeded.id;

  let codeSeq = 0, editSeq = 0, reqSeq = 0;
  const clock = { t: 1_800_000_000_000 };
  const now = () => { clock.t += 5; return clock.t; };
  const nextReq = tag => `inv_${tag}_${seed}_${++reqSeq}`;

  const runTask = scriptRunner(async ({ call, signal }) => {
    const r = rng();
    if (r < 0.07) {
      if (rng() < 0.5) await sleepAbort(randInt(rng, 1, 8), signal);
      throw Object.assign(new Error('synthetic model fault'), { code: 'AGENT_FAILED' });
    }
    if (rng() < 0.5) await sleepAbort(randInt(rng, 1, 10), signal);
    if (rng() < 0.6) {
      try { await call('board_query', { table: 'contracts' }); } catch { /* query may be interrupted */ }
    }
    const p = rng();
    const k = p < 0.25 ? 0 : p < 0.73 ? 1 : p < 0.93 ? 2 : 3;
    for (let i = 0; i < k; i++) {
      const n1 = ++codeSeq;
      const ops = [{ op: 'create', table: 'reports', fields: { report_code: `R-${n1}`, contract_code: 'C-1', summary: `s${i}`, content: `正文片段${n1}` } }];
      if (k > 1 && i === k - 1 && rng() < 0.5) {
        const n2 = ++codeSeq;
        ops.push({ op: 'create', table: 'reports', fields: { report_code: `R-${n2}`, contract_code: 'C-1', summary: `s${i}b`, content: `补充${n2}` } });
      }
      try { await call('proposal_stage', { summary: `批次提案 ${n1}`, operations: ops }); }
      catch (err) { if (signal?.aborted || err?.code === 'AGENT_ABORTED') throw err; }
    }
    return `模型完成本轮（暂存尝试 ${k} 次）`;
  });

  const access = () => {
    const peer = new AbortController().signal;
    return { authorized: () => true, owner: () => true, signal: peer, peer, stable: peer };
  };
  const kaForKernel = () => {
    const sig = new AbortController().signal;
    return { authorized: () => true, owner: () => true, signal: sig, stable: sig, peer: sig };
  };

  let life = null;
  async function openLife() {
    const store = createStore(facility);
    const kernel = createTaskKernel({
      store, facility, budget: createModelBudget(), runTask, now,
      authorizeModel: async () => {}, openSources,
    });
    const runner = createPlaybookRunner({ store, tasks: kernel, now }, { timer: false, pumpThrottleMs: 0 });
    life = { store, kernel, runner, closed: false };
    return life;
  }
  async function closeLife() {
    if (!life || life.closed) return;
    life.closed = true;
    const cur = life;
    try { cur.runner.dispose(); } catch {}
    await withTimeout(cur.kernel.dispose(), 8000, `kernelDispose-${seed}`);
    await withTimeout(cur.store.close(), 8000, `storeClose-${seed}`);
  }

  await openLife();
  let prevRev = null, prevDataSha = null;
  const lastActionTag = { tag: 'init' };

  async function stepRpc(label, fn) {
    lastActionTag.tag = label;
    return withTimeout(Promise.resolve().then(fn), 12000, `${label} [group=${groupLabel} seed=${seed}]`);
  }

  async function checkAfterAction() {
    const b = await stepRpc('storeGetAfterAction', () => life.store.run({ action: 'get', id: boardId }));
    const tag = `[seed=${seed} group=${groupLabel} after=${lastActionTag.tag}]`;
    assert.ok(b.revision >= prevRev, `revision must never go backwards ${tag}: ${prevRev} -> ${b.revision}`);
    if (b.revision === prevRev) assert.equal(sha(JSON.stringify(b.data)), prevDataSha, `board data changed without revision bump ${tag}`);
    validateData(b.definition, b.data);
    prevRev = b.revision;
    prevDataSha = sha(JSON.stringify(b.data));
  }

  async function quiesce() {
    await stepRpc('quiesceStop', () => life.runner.run({ action: 'playbookStop', id: boardId, requestId: nextReq('qstop') }, access()));
    await stepRpc('quiesceAutoApproveOff', () => life.runner.run({ action: 'playbookAutoApprove', id: boardId, enabled: false, requestId: nextReq('qaa') }, access()));
    const deadline = Date.now() + 10000;
    let stableSince = null, lastSeenRev = -1;
    for (;;) {
      const tl = await stepRpc('quiesceTaskList', () => life.kernel.run({ action: 'taskList', id: boardId }, kaForKernel()));
      const active = (tl.tasks ?? []).filter(t => ACTIVE.has(t.status));
      const b = await stepRpc('quiesceGet', () => life.store.run({ action: 'get', id: boardId }));
      const nowMs = Date.now();
      if (active.length === 0 && b.revision === lastSeenRev) {
        if (stableSince === null) stableSince = nowMs;
      } else {
        stableSince = null;
        lastSeenRev = b.revision;
      }
      if (active.length === 0 && stableSince !== null && nowMs - stableSince >= 32) return;
      if (nowMs > deadline) {
        throw new Error(`tasks/pumps still active after stop [seed=${seed}]: ${JSON.stringify({ active: active.map(t => [t.id, t.status]), rev: b.revision })}`);
      }
      await sleepMs(15);
    }
  }

  async function assertQuiescentInvariants(label) {
    const st = await stepRpc('qStatus', () => life.runner.run({ action: 'playbookStatus', id: boardId, focusStageKey: 's1' }, access()));
    const b = await stepRpc('qGetBoard', () => life.store.run({ action: 'get', id: boardId }));
    const tag = `[invariant=${label} seed=${seed} group=${groupLabel}]`;
    assert.equal(st.pipelineActive, false, `pipelineActive must be false after quiesce ${tag}`);
    assert.equal(st.mode, 'step', `mode must be step after stop ${tag}`);
    assert.equal(st.autoApprove, false, `autoApprove must be false after disable ${tag}`);
    assert.ok(st.loopPause === null || typeof st.loopPause === 'object');
    validateData(b.definition, b.data);

    const tl = await stepRpc('qTaskList', () => life.kernel.run({ action: 'taskList', id: boardId }, kaForKernel()));
    const tasks = tl.tasks ?? [];
    stats.maxTaskCount = Math.max(stats.maxTaskCount, tasks.length);
    const activeTasks = tasks.filter(t => ACTIVE.has(t.status));
    assert.equal(activeTasks.length, 0, `no queued/running task left after quiesce ${tag}`);

    for (const stage of st.stages) {
      assert.equal(typeof stage.canRun, 'boolean');
      if (!stage.canRun) assert.ok(stage.runDisabledReason && String(stage.runDisabledReason).length > 0, `canRun false without reason ${tag} stage=${stage.key}`);
      assert.notEqual(stage.state, 'running', `no stage running at quiescence ${tag}`);
      assert.notEqual(stage.state, 'queued', `no stage queued at quiescence ${tag}`);

      let committablePending = 0;
      if (stage.taskId) {
        const d = await stepRpc('qTaskGet', () => life.kernel.run({ action: 'taskGet', id: boardId, taskId: stage.taskId }, kaForKernel()));
        const t = d.task;
        for (const p of (t.proposals ?? [])) {
          assert.ok(PROPOSAL_STATUSES.includes(p.status), `unknown proposal status ${p.status} ${tag}`);
          assert.ok(p.baseRevision <= b.revision, `proposal baseRevision in future ${tag}`);
          if (p.status === 'pending' && p.baseRevision === b.revision) committablePending += 1;
          if (p.status === 'committed') {
            assert.equal(p.resultRevision, p.baseRevision + 1, `committed resultRevision must equal baseRevision+1 ${tag}`);
            assert.ok(p.resultRevision <= b.revision, `committed resultRevision above board revision ${tag}`);
            assert.ok((t.approvals ?? []).some(a => a.proposalId === p.id && a.decision === 'approved' && a.resultRevision === p.resultRevision), `committed proposal missing matching approval record ${tag}`);
          } else {
            assert.equal(p.resultRevision, undefined, `non-committed proposal must not carry resultRevision ${tag} status=${p.status}`);
          }
        }
        const committedOnTask = (t.proposals ?? []).filter(p => p.status === 'committed').length;
        assert.ok(committedOnTask <= (t.runs?.length ?? 1), `at most one committed proposal per run base ${tag}`);
      }
      if (committablePending === 0 && b.archived !== true && stage.missingInputs.length === 0 && !ACTIVE.has(stage.taskStatus)) {
        assert.equal(stage.canRun, true, `stage blocked with no actionable current-base pending proposals ${tag} stage=${stage.key} state=${stage.state} reason=${stage.runDisabledReason} stalePending=${stage.stalePendingCount}`);
      }
      if (stage.state === 'needs_review') {
        assert.ok(committablePending > 0, `needs_review must have current-base pending proposals ${tag} stage=${stage.key}`);
      }
    }

    let committedBefore = 0;
    for (const t of tasks) {
      const d = await stepRpc('qTaskGet2', () => life.kernel.run({ action: 'taskGet', id: boardId, taskId: t.id }, kaForKernel()));
      committedBefore += d.task.proposals.filter(p => p.status === 'committed').length;
    }
    for (let i = 0; i < 3; i++) {
      await stepRpc('pureReadStatus', () => life.runner.run({ action: 'playbookStatus', id: boardId }, access()));
    }
    const bAfter = await stepRpc('qGetAfterReads', () => life.store.run({ action: 'get', id: boardId }));
    assert.equal(bAfter.revision, b.revision, `read-only status polls must not change revision ${tag}`);
    assert.equal(sha(JSON.stringify(bAfter.data)), sha(JSON.stringify(b.data)), `read-only status polls must not change data ${tag}`);
    let committedAfter = 0;
    for (const t of tasks) {
      const d = await stepRpc('qTaskGet3', () => life.kernel.run({ action: 'taskGet', id: boardId, taskId: t.id }, kaForKernel()));
      committedAfter += d.task.proposals.filter(p => p.status === 'committed').length;
    }
    assert.equal(committedAfter, committedBefore, `manual mode with autoApprove off must not auto-commit proposals ${tag}`);
    stats.committedTotal = committedAfter;
    prevRev = bAfter.revision;
    prevDataSha = sha(JSON.stringify(bAfter.data));
  }

  const actions = [
    ['poll', 24], ['run_step', 13], ['run_auto', 10], ['stop', 11], ['external_edit', 10],
    ['decide', 13], ['autoApprove', 9], ['restart', 8], ['decideContinue', 7],
  ];
  const totalWeight = actions.reduce((n, [, w]) => n + w, 0);
  function pickAction() {
    let x = rng() * totalWeight;
    for (const [name, w] of actions) { x -= w; if (x < 0) return name; }
    return 'poll';
  }

  try {
    const s0 = await stepRpc('initStatus', () => life.runner.run({ action: 'playbookStatus', id: boardId }, access()));
    prevRev = s0.revision;
    prevDataSha = sha(JSON.stringify((await life.store.run({ action: 'get', id: boardId })).data));

    for (let step = 0; step < steps; step++) {
      const act = pickAction();
      lastActionTag.tag = `${step}:${act}`;
      clock.t += 2000;
      await stepRpc('tick', () => life.runner.tick(boardId));

      if (act === 'poll') {
        await stepRpc(`stepPoll-${step}`, () => life.runner.run({ action: 'playbookStatus', id: boardId }, access()));
      } else if (act === 'run_step' || act === 'run_auto') {
        const stageKeys = ['s1', 's2', 's3'];
        const sk = stageKeys[randInt(rng, 0, stageKeys.length - 1)];
        const mode = act === 'run_step' ? 'step' : 'auto';
        const res = await tryDomain(life.runner.run({
          action: 'playbookRun', id: boardId, stageKey: sk, mode, provider: 'fixture', model: 'model-a',
          consent: true, requestId: nextReq(`run-${mode}`),
        }, access()), `stepRun-${mode}-${step} [seed=${seed}]`, stats);
        if (res) {
          assert.ok(Array.isArray(res.stages) && res.lastAction && VALID_RUN_OUTCOMES.has(res.lastAction.outcome), `unexpected playbookRun response: ${JSON.stringify(res.lastAction)}`);
          if (res.lastAction.outcome === 'started' && res.lastAction.taskId) stats.runsStarted += 1;
          if (res.lastAction.outcome === 'failed') assert.ok(typeof res.lastAction.code === 'string' && res.lastAction.message, `failed outcome missing code/message ${JSON.stringify(res.lastAction)}`);
        }
      } else if (act === 'stop') {
        await stepRpc(`stepStop-${step}`, () => life.runner.run({ action: 'playbookStop', id: boardId, requestId: nextReq('stop') }, access()));
      } else if (act === 'external_edit') {
        const bNow = await life.store.run({ action: 'get', id: boardId });
        await tryDomain(life.store.run({
          action: 'edit', id: boardId, expectedRevision: bNow.revision, requestId: nextReq('extEdit'),
          actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: `外部并发修改标题-${++editSeq}` }],
        }), `stepExtEdit-${step} [seed=${seed}]`, stats);
      } else if (act === 'decide' || act === 'decideContinue') {
        const tl = await life.kernel.run({ action: 'taskList', id: boardId }, kaForKernel());
        const withPend = (tl.tasks ?? []).filter(t => (t.pendingProposals ?? 0) > 0);
        if (withPend.length) {
          const sum = withPend[randInt(rng, 0, withPend.length - 1)];
          const d = await life.kernel.run({ action: 'taskGet', id: boardId, taskId: sum.id }, kaForKernel());
          const pend = (d.task?.proposals ?? []).filter(p => p.status === 'pending');
          if (pend.length) {
            stats.proposalsSeen += pend.length;
            const chosenP = pend[randInt(rng, 0, pend.length - 1)];
            const stageKey = sum.stage?.key ?? 's1';
            const decision = act === 'decideContinue' ? 'approve' : (rng() < 0.6 ? 'approve' : 'reject');
            const useSpecific = act !== 'decideContinue' && rng() < 0.7;
            const req = {
              action: 'playbookDecide', id: boardId, stageKey, decision, continueNext: decision === 'approve' && act === 'decideContinue',
              ...(useSpecific || decision === 'reject' ? { proposalId: chosenP.id }
                : { taskId: sum.id, proposalIds: pend.map(p => p.id), expectedRevision: d.boardRevision }),
              requestId: nextReq('decide'),
            };
            const dr = await tryDomain(life.runner.run(req, access()), `stepDecide-${step} [seed=${seed}]`, stats);
            if (dr) assert.ok(dr.lastAction && typeof dr.lastAction.outcome === 'string', `playbookDecide missing lastAction outcome`);
          }
        } else {
          await stepRpc(`stepDecideNoTask-${step}`, () => life.runner.run({ action: 'playbookStatus', id: boardId }, access()));
        }
      } else if (act === 'autoApprove') {
        const cur = await stepRpc('aaReadStatus', () => life.runner.run({ action: 'playbookStatus', id: boardId }, access()));
        await tryDomain(life.runner.run({ action: 'playbookAutoApprove', id: boardId, enabled: !cur.autoApprove, requestId: nextReq('aaToggle') }, access()), `stepAA-${step} [seed=${seed}]`, stats);
      } else if (act === 'restart') {
        await closeLife();
        await openLife();
      }

      await checkAfterAction();
      if ((step + 1) % 8 === 0) {
        await quiesce();
        await assertQuiescentInvariants(`checkpoint-step-${step + 1}`);
      }
    }

    await quiesce();
    await assertQuiescentInvariants('final-quiescent');
    return stats;
  } finally {
    await closeLife().catch(() => null);
  }
}

const BASE_SEEDS = [101, 202, 303, 404, 505, 606, 707, 808];
const seedStart = Number(process.env.PB_INV_SEED_START || 0);
const extraCount = process.env.PB_INV_EXTRA_COUNT ? Number(process.env.PB_INV_EXTRA_COUNT) : 0;
const extraSteps = process.env.PB_INV_STEPS ? Number(process.env.PB_INV_STEPS) : null;

if (extraCount > 0) {
  test(`playbook 状态机不变量 soak（PB_INV_EXTRA_COUNT=${extraCount} 个种子）`, async t => {
    t.diagnostic(`soak seeds ${seedStart}..${seedStart + extraCount - 1} steps=${extraSteps ?? 40}`);
    let runsStarted = 0, conflicts = 0;
    for (let i = 0; i < extraCount; i++) {
      const seed = seedStart + i;
      const s = await runScenario({ seed, steps: extraSteps ?? 40, groupLabel: 'soak' });
      runsStarted += s.runsStarted;
      conflicts += s.domainConflicts;
    }
    t.diagnostic(`soak completed ${extraCount} seeds: runsStarted=${runsStarted}, benignDomainConflicts=${conflicts}`);
  });
} else {
  test('playbook 状态机随机混沌不变量 [A]：重启/外部改版本/多提案/手动与自动交错/审批开关/停止下不变量恒成立', async t => {
    const defaultSeeds = BASE_SEEDS.slice(0, 4);
    let runsStarted = 0, tasksCreated = 0, committed = 0;
    for (const seed of defaultSeeds) {
      const s = await runScenario({ seed, steps: 22, groupLabel: 'A' });
      runsStarted += s.runsStarted;
      tasksCreated += s.maxTaskCount;
      committed += s.committedTotal;
    }
    assert.ok(tasksCreated >= 4 && committed >= 1, `chaos scenarios must be non-vacuous (tasksCreated=${tasksCreated}, committed=${committed})`);
    t.diagnostic(`group A seeds=${defaultSeeds.join(',')} all invariants held, runsStarted=${runsStarted}, tasksCreated=${tasksCreated}, committed=${committed}`);
  });
}

test('自动链有界停机不变量：多组初始模型行为下托管自动推进均在有限轮询内自停且新建任务数不超过保险丝', async t => {
  for (const seed of [11, 22, 33, 44, 55, 66]) {
    const rng = mulberry32(seed * 7919);
    const def = invariantDefinition();
    let codeSeq = 0;
    const runTask = scriptRunner(async ({ call, options, signal }) => {
      if (rng() < 0.35) await sleepAbort(10, signal);
      const k = String(options.title || '').includes('[阶段:s1]') ? (seed % 3) : (seed % 2);
      for (let i = 0; i < k; i++) {
        await call('proposal_stage', {
          summary: `p${++codeSeq}`,
          operations: [{ op: 'create', table: 'reports', fields: { report_code: `R-${++codeSeq}-${seed}`, contract_code: 'C-1', summary: 's', content: 'c' } }],
        });
      }
      return 'done';
    });
    const facility = taskMemory();
    const seedStore = createStore(facility);
    const seeded = await seedBoard(seedStore, def, scenarioData());
    await seedStore.close();
    const store = createStore(facility);
    const kernel = createTaskKernel({ store, facility, budget: createModelBudget(), runTask, authorizeModel: async () => {}, openSources });
    const runner = createPlaybookRunner({ store, tasks: kernel }, { timer: false, pumpThrottleMs: 0 });
    const peer = new AbortController().signal;
    const access = { authorized: () => true, owner: () => true, signal: peer, peer, stable: peer };
    try {
      const tl0 = await kernel.run({ action: 'taskList', id: seeded.id }, access);
      await withTimeout(runner.run({
        action: 'playbookRun', id: seeded.id, stageKey: seed % 2 ? 's1' : 's2', mode: 'auto',
        provider: 'fixture', model: 'model-a', consent: true, requestId: `bound-auto-${seed}`,
      }, access), 12000, `auto start ${seed}`);
      let settled = null;
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        await withTimeout(runner.tick(seeded.id), 10000, 'auto tick');
        const s = await withTimeout(runner.run({ action: 'playbookStatus', id: seeded.id }, access), 10000, `auto status ${seed}`);
        if (!s.pipelineActive) { settled = s; break; }
        await sleepMs(10);
      }
      assert.ok(settled && settled.pipelineActive === false, `auto chain must halt within bounded polls (seed=${seed})`);
      assert.equal(settled.mode, 'step', `auto chain must return to manual step mode on halt (seed=${seed})`);
      const tl1 = await kernel.run({ action: 'taskList', id: seeded.id }, access);
      const created = (tl1.tasks.length - tl0.tasks.length);
      assert.ok(created >= 1 && created <= 30, `auto chain bounded task creation (got ${created}, seed=${seed})`);
      await runner.run({ action: 'playbookStop', id: seeded.id, requestId: `bound-stop-${seed}` }, access);
    } finally {
      runner.dispose();
      await kernel.dispose();
      await store.close();
    }
  }
});

test('连续硬重启与恢复压力不变量：同一持久台账跨 8 个生命周期重启后自动链新发起绝不撞持久回执、任务 ID 全部新建不复用', async t => {
  const facility = taskMemory();
  const def = invariantDefinition();
  let codeSeq = 0;
  const runTask = scriptRunner(async ({ call }) => {
    await call('proposal_stage', {
      summary: 'restart batch',
      operations: [{ op: 'create', table: 'reports', fields: { report_code: `R-RS-${++codeSeq}`, contract_code: 'C-1', summary: 's', content: 'c' } }],
    });
    return 'ok';
  });
  const seedStore = createStore(facility);
  const seeded = await seedBoard(seedStore, def, scenarioData());
  await seedStore.close();

  const seenTaskIds = new Set();
  for (let gen = 0; gen < 8; gen++) {
    const store = createStore(facility);
    const kernel = createTaskKernel({ store, facility, budget: createModelBudget(), runTask, authorizeModel: async () => {}, openSources });
    const runner = createPlaybookRunner({ store, tasks: kernel }, { timer: false, pumpThrottleMs: 0 });
    const peer = new AbortController().signal;
    const access = { authorized: () => true, owner: () => true, signal: peer, peer, stable: peer };
    try {
      const beforeList = await kernel.run({ action: 'taskList', id: seeded.id }, access);
      const beforeIds = new Set((beforeList.tasks ?? []).map(x => x.id));
      await withTimeout(runner.run({
        action: 'playbookRun', id: seeded.id, stageKey: 's1', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: `gen-auto-${gen}-${Date.now()}`,
      }, access), 10000, `gen ${gen} auto run`);

      const deadline = Date.now() + 15000;
      let settled = null;
      for (;;) {
        await withTimeout(runner.tick(seeded.id), 10000, 'auto tick');
        const s = await withTimeout(runner.run({ action: 'playbookStatus', id: seeded.id }, access), 10000, `gen ${gen} status`);
        const tl = await kernel.run({ action: 'taskList', id: seeded.id }, access);
        const active = (tl.tasks ?? []).some(x => ACTIVE.has(x.status));
        if (!s.pipelineActive && !active) { settled = { s, tasks: tl.tasks ?? [] }; break; }
        if (Date.now() > deadline) throw new Error(`gen ${gen} auto chain did not settle: ${JSON.stringify(s.error)}`);
        await sleepMs(10);
      }
      assert.notEqual(settled.s.error?.code, 'STALE', `gen ${gen} auto chain must not fail STALE from persisted receipt collision: ${JSON.stringify(settled.s.error)}`);
      const freshTasks = settled.tasks.filter(x => !beforeIds.has(x.id));
      assert.ok(freshTasks.length >= 1, `gen ${gen} after restart must create at least 1 brand-new task (not replay stale receipts): totalBefore=${beforeIds.size} totalAfter=${settled.tasks.length} notice=${settled.s.notice}`);
      for (const ft of freshTasks) {
        assert.ok(!seenTaskIds.has(ft.id), `task id must never be reused across lifetimes (gen ${gen})`);
        seenTaskIds.add(ft.id);
      }
      await withTimeout(runner.run({ action: 'playbookStop', id: seeded.id, requestId: `gen-stop-${gen}-${Date.now()}` }, access), 10000, `gen ${gen} stop`);
    } finally {
      runner.dispose();
      await withTimeout(kernel.dispose(), 8000, `gen ${gen} kernel dispose`);
      await withTimeout(store.close(), 8000, `gen ${gen} store close`);
    }
  }
  assert.ok(seenTaskIds.size >= 8, `8 restart generations created distinct fresh tasks (got ${seenTaskIds.size})`);
});
