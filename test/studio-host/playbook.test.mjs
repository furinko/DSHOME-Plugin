import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sampleDefinition, boardA, createHostHarness, createKernelHarness, scriptRunner, startRequest, taskMemory, until, waitTask, seedBoard,
} from '../studio-execution/task-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createTaskKernel } from '../../src/dshome/platform/studio/execution/kernel.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { resolveStageInputs, resolvePlaybookTransition, loopVisitKey, nextStageKey, stageDefinitionsFor } from '../../src/dshome/platform/studio/host/playbook-graph.mjs';
import { pickBatchProposals } from '../../src/dshome/platform/studio/host/task-batch.mjs';
import { createPlaybookRunner } from '../../src/dshome/platform/studio/host/playbook.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { requestDigest } from '../../src/dshome/platform/studio/execution/identity.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { STUDIO_WRITE_ACTIONS } from '../../src/dshome/platform/studio/store/resolve.mjs';
import { stageGraphHasCycle } from '../../scripts/lib/stage-graph.mjs';

test('验收判环遵循实际流转规则，包含隐式顺序、显式 next 与条件分支', () => {
  const flow = [{ key: 'review' }, { key: 'revise' }, { key: 'finish' }];
  assert.equal(stageGraphHasCycle(flow), false);
  flow[1].branches = [{ next: 'review' }];
  assert.equal(stageGraphHasCycle(flow), true);
  flow[0].next = 'finish';
  assert.equal(stageGraphHasCycle(flow), false);
  flow[0].branches = [{ next: 'revise' }];
  assert.equal(stageGraphHasCycle(flow), true);
});

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('withTimeout: ' + label)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function selection(snapshot, key) {
  const stage = snapshot.stages.find(s => s.key === key);
  return { taskId: stage.taskId, proposalIds: stage.pendingItems.map(p => p.proposalId), expectedRevision: snapshot.revision };
}

function makePbDef() {
  const def = structuredClone(sampleDefinition());
  def.name = '通用流程测试台';
  def.extensions = [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }];
  def.execution.tasks = [
    {
      key: 'step_plan', label: '规划方案', role: 'contract_reviewer',
      goal: '依据参考资料与目标合同制定规划并产出提案。',
      inputs: [
        { key: 'ref_rows', label: '参考资料', table: 'reports', multiple: true, required: true },
        { key: 'target', label: '目标合同', table: 'contracts', multiple: false, required: true },
      ],
    },
    {
      key: 'step_report', label: '撰写报告', role: 'contract_reviewer',
      goal: '依据目标合同与已有报告撰写新报告提案。',
      inputs: [
        { key: 'contract_ref', label: '关联合同', table: 'contracts', multiple: false, required: true },
        { key: 'prev_reports', label: '已有报告', table: 'reports', multiple: true, required: false },
      ],
    },
    {
      key: 'step_po', label: '需要采购单输入的步骤', role: 'contract_reviewer',
      goal: '必须选择采购单才能运行。',
      inputs: [{ key: 'po_in', label: '采购单', table: 'purchase_orders', multiple: false, required: true }],
    },
  ];
  def.playbook = {
    stages: [
      { key: 'plan', label: '规划', taskKey: 'step_plan', views: ['contracts_list'], allowEmptyInputs: ['ref_rows'], outputTable: 'reports' },
      { key: 'report', label: '报告', taskKey: 'step_report', views: ['reports_list'], outputTable: 'reports' },
    ],
  };
  return def;
}

function makeData() {
  return { ...boardA(), reports: [], purchase_orders: [] };
}

function pbRunnerScript(counter, opts = {}) {
  return scriptRunner(async ({ call, options }) => {
    if (opts.gate) await withTimeout(opts.gate, 8000, 'script-gate');
    if (opts.fail) throw Object.assign(new Error('simulated model failure'), { code: 'AGENT_FAILED' });
    const seq = ++counter.n;
    const staged = await call('proposal_stage', {
      summary: `第${seq}份阶段提案`,
      operations: [{ op: 'create', table: 'reports', fields: { report_code: `R-${seq}`, contract_code: 'C-1', summary: `摘要${seq}`, content: `正文${seq}` } }],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    return `已完成第${seq}份提案`;
  });
}

async function tickStatus(h, peer, focusStageKey) {
  const id = h.board.id;
  await h.host.playbookTick(id);
  return h.run({ action: 'playbookStatus', id, ...(focusStageKey && { focusStageKey }) }, peer);
}

async function runPbHost(t, { definition = makePbDef(), runTask, playbookOpts } = {}) {
  const counter = { n: 0 };
  const h = await createHostHarness(t, {
    definition, data: makeData(),
    runTask: runTask ?? pbRunnerScript(counter),
    ...(playbookOpts !== undefined ? { playbook: playbookOpts } : {}),
  });
  return h;
}

test('playbook wire parse: 白名单字段、mode/decision/stageKey/consent/selected 校验与 STUDIO_WRITE_ACTIONS 登记', () => {
  const run = parse({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: 'b1', expectedRevision: 2, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'req-1', selected: { contracts: ['c1'] } });
  assert.equal(run.mode, 'auto');
  assert.throws(() => parse({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: 'b1', expectedRevision: 2, mode: 'yolo', consent: true, requestId: 'r1' }));
  assert.throws(() => parse({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: 'b1', expectedRevision: 2, stageKey: 'bad key', consent: true, requestId: 'r1' }));
  assert.throws(() => parse({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: 'b1', expectedRevision: 2, consent: false, requestId: 'r1' }), err => err.code === 'DENIED');
  assert.throws(() => parse({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: 'b1', expectedRevision: 2, consent: true, requestId: 'r1', extra: 1 }));
  assert.throws(() => parse({ action: 'playbookRun', id: 'b1', expectedRevision: 2, consent: true, requestId: 'r1', provider: 'p-only' }));
  assert.throws(() => parse({ action: 'playbookDecide', id: 'b1', expectedRevision: 1, decision: 'reject', requestId: 'r1' }));
  assert.throws(() => parse({ action: 'playbookDecide', id: 'b1', expectedRevision: 1, decision: 'purge', proposalId: 'p1', requestId: 'r1' }));
  assert.ok(parse({ action: 'playbookDecide', id: 'b1', expectedRevision: 1, stageKey: 'plan', taskId: 'tx', proposalIds: ['p1'], decision: 'approve', continueNext: true, requestId: 'r1' }).continueNext);
  for (const action of ['playbookRun', 'playbookDecide', 'playbookStop']) assert.ok(STUDIO_WRITE_ACTIONS.includes(action), action);
  assert.ok(!STUDIO_WRITE_ACTIONS.includes('playbookStatus'));
});

test('resolveStageInputs 纯函数: 选中优先、单选/多选取数、可选与 allowEmptyInputs 跳过、必填缺行 needs_input', () => {
  const board = { definition: { tables: [{ key: 't1', label: '目标表' }, { key: 'tr', label: '参考表' }, { key: 'to', label: '可空表' }] }, data: {
    t1: [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }],
    tr: [], to: [],
  } };
  const template = { inputs: [
    { key: 'single', label: '单选目标', table: 't1', multiple: false, required: true },
    { key: 'multi', label: '多选参考', table: 't1', multiple: true, required: true },
    { key: 'emptyRef', label: '空参考', table: 'tr', multiple: true, required: true },
    { key: 'emptyOpt', label: '可选空', table: 'to', multiple: false, required: false },
  ] };
  const r1 = resolveStageInputs({ board, template, stage: { label: 'S', allowEmptyInputs: ['emptyRef'] }, selected: { t1: ['b'] } });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.inputs, [{ key: 'single', rowIds: ['b'] }, { key: 'multi', rowIds: ['b'] }]);
  const rNoSel = resolveStageInputs({ board, template, stage: { label: 'S', allowEmptyInputs: ['emptyRef'] }, selected: {} });
  assert.deepEqual(rNoSel.inputs.find(inp => inp.key === 'multi').rowIds, ['a', 'b', 'c'], 'unselected multiple input takes up to 8 table rows');
  assert.equal(r1.skipped.length, 2);

  const r2 = resolveStageInputs({ board, template, stage: { label: 'S', allowEmptyInputs: [] }, selected: { t1: ['b'] } });
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.missing.map(m => m.key), ['emptyRef']);
  assert.match(r2.message, /参考表/);

  const t2 = { inputs: [{ key: 'po', label: '采购单', table: 'to', multiple: false, required: true }] };
  const r3 = resolveStageInputs({ board, template: t2, stage: { label: 'S' } });
  assert.equal(r3.ok, false);
  assert.match(r3.message, /「目标表」|「可选空」|无记录/);

  const manyRows = { data: { t1: Array.from({ length: 12 }, (_, i) => ({ _id: 'r' + i })) }, definition: { tables: [{ key: 't1', label: 'T' }] } };
  const r4 = resolveStageInputs({ board: manyRows, template: { inputs: [{ key: 'm', label: 'M', table: 't1', multiple: true }] }, stage: { label: 'S' } });
  assert.equal(r4.inputs[0].rowIds.length, 8, 'multiple capped at 8 rows');
});

test('nextStageKey 与 stageDefinitionsFor 支持 next 分支与 execution.tasks 回退默认阶段', () => {
  const stages = [{ key: 'a', next: 'c' }, { key: 'b' }, { key: 'c' }];
  assert.equal(nextStageKey(stages, stages[0]), 'c');
  assert.equal(nextStageKey(stages, stages[2]), null);
  const fb = stageDefinitionsFor({ definition: { execution: { roles: sampleDefinition().execution.roles, tasks: [{ key: 'plan_restock', label: '补货', role: 'replenishment_planner' }] }, views: [] } });
  assert.equal(fb.hasPlaybook, false);
  assert.equal(fb.isFallback, true);
  assert.equal(fb.stages[0].outputTable, 'purchase_orders', 'fallback infers outputTable from role propose.create');
});

test('真实内核 allowMissingInputs: 裸 taskStart 仍拒绝缺必填，阶段 Runner 通过 allowEmptyInputs 放行空参考表', async t => {
  const h = await runPbHost(t);
  const peer = new AbortController().signal;
  await assert.rejects(h.run({
    action: 'taskStart', id: h.board.id, expectedRevision: 1, requestId: 'raw-no-allow',
    templateKey: 'step_plan', provider: 'fixture', model: 'model-a', consent: true,
    inputs: [{ key: 'target', rowIds: ['c1'] }],
  }, peer), err => err.code === 'INVALID', 'raw taskStart without allowMissingInputs rejects missing required input');

  const res = await h.run({
    action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 'pb-run-1',
  }, peer);
  assert.equal(res.lastAction.outcome, 'started', JSON.stringify(res.lastAction));
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1);
  const detail = await h.run({ action: 'taskGet', id: h.board.id, taskId: list.tasks[0].id }, peer);
  assert.deepEqual(detail.task.inputs, [{ key: 'target', table: 'contracts', rowIds: ['c1'] }], 'empty ref_rows omitted via allowMissingInputs, target auto-assembled');
});

test('手动步进: 阶段发起→待审不自动批→批准落表→continueNext 自动装配上一阶段产物行 ID 并启动下一阶段', async t => {
  const h = await runPbHost(t);
  const peer = new AbortController().signal;
  const r1 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 's-1' }, peer);
  assert.equal(r1.lastAction.outcome, 'started');

  const sWaiting = await until(
    () => h.run({ action: 'playbookStatus', id: h.board.id }, peer),
    s => s.stages[0].state === 'needs_review' && s.stages[0].pendingProposals === 1,
  );
  assert.equal(sWaiting.stages[0].canRun, false);
  assert.equal(sWaiting.mode, 'step');
  assert.equal((await h.run({ action: 'get', id: h.board.id }, peer)).revision, 1, 'step mode never auto-commits');

  const dec = await h.run({
    action: 'playbookDecide', id: h.board.id, stageKey: 'plan', ...selection(sWaiting, 'plan'),
    decision: 'approve', continueNext: true, requestId: 'd-1',
  }, peer);
  assert.equal(dec.lastAction.approvedCount, 1, JSON.stringify(dec.lastAction));
  assert.equal(dec.lastAction.next?.outcome, 'started', JSON.stringify(dec.lastAction.next));
  assert.equal(dec.activeStageKey, 'report');
  assert.equal(dec.revision, 2, 'one proposal commit advanced board revision');

  const boardNow = await h.run({ action: 'get', id: h.board.id }, peer);
  const r1Row = boardNow.data.reports.find(r => r.report_code === 'R-1');
  assert.ok(r1Row, 'stage 1 output row committed');
  const tasksAfter = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(tasksAfter.tasks.length, 2, 'continueNext started exactly one next-stage task');
  const second = tasksAfter.tasks.find(t => t.templateKey === 'step_report');
  const det2 = await h.run({ action: 'taskGet', id: h.board.id, taskId: second.id }, peer);
  const prevInput = det2.task.inputs.find(i => i.key === 'prev_reports');
  assert.equal(prevInput, undefined, 'optional required:false input is not auto-stuffed without explicit selection');
  const stepReportTpl = makePbDef().execution.tasks.find(t => t.key === 'step_report');
  const explicitPick = resolveStageInputs({ board: boardNow, template: stepReportTpl, stage: { label: '报告' }, selected: { reports: [r1Row._id] } });
  assert.deepEqual(explicitPick.inputs.find(i => i.key === 'prev_reports')?.rowIds, [r1Row._id], 'explicit selection of previous output row is honored');

  await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages[1].state === 'needs_review' || s.stages[1].state === 'done');
});

test('continueNext 在模型仍在运行时不提前推进下一阶段', async t => {
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let stagedOnce;
  const stagedPromise = new Promise(resolve => { stagedOnce = resolve; });
  const counter = { n: 0 };
  const runner = scriptRunner(async ({ call }) => {
    const seq = ++counter.n;
    const staged = await call('proposal_stage', {
      summary: `提前提案${seq}`,
      operations: [{ op: 'create', table: 'reports', fields: { report_code: `EARLY-${seq}`, contract_code: 'C-1', summary: 's', content: 'c' } }],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    if (seq === 1) { stagedOnce(); await withTimeout(gate, 8000, 'early-gate'); }
    return 'done';
  });
  const h = await runPbHost(t, { runTask: runner });
  const peer = new AbortController().signal;
  const r = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 'early-1' }, peer);
  const taskId = r.lastAction.taskId;
  await withTimeout(stagedPromise, 6000, 'stagedPromise');
  const early = await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages[0].pendingItems.length);

  const dec = await h.run({ action: 'playbookDecide', id: h.board.id, ...selection(early, 'plan'), stageKey: 'plan', decision: 'approve', continueNext: true, requestId: 'early-d' }, peer);
  assert.equal(dec.lastAction.approvedCount, 1);
  assert.equal(dec.lastAction.next?.outcome, 'paused_review', JSON.stringify(dec.lastAction));
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1, 'no next stage started while model still running');
  releaseGate();
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId }, peer), d => d.task.status === 'completed');
});

test('needs_input 阶段在目标输入表为空时不发起任务且状态明确为 needs_input', async t => {
  const def = makePbDef();
  def.playbook.stages.push({ key: 'needpo', label: '需采购单', taskKey: 'step_po', views: ['orders_list'] });
  const h = await runPbHost(t, { definition: def });
  const peer = new AbortController().signal;
  const res = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'needpo', mode: 'step', consent: true, requestId: 'ni-1' }, peer);
  assert.equal(res.lastAction.outcome, 'needs_input', JSON.stringify(res.lastAction));
  const stg = res.stages.find(s => s.key === 'needpo');
  assert.equal(stg.state, 'needs_input');
  assert.equal(stg.canRun, false);
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 0, 'no task started when required inputs missing');
});

test('auto 托管接力: 自动批 CRUD 提案并按顺序跑完两阶段后自动停驻、保留 mode=auto、数据真实落表', async t => {
  const h = await runPbHost(t, { playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  const r0 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'auto-start-1' }, peer);
  assert.equal(r0.mode, 'auto');
  assert.equal(r0.pipelineActive, true);

  const finalSnap = await until(
    () => tickStatus(h, peer, 'plan'),
    s => s.pipelineActive === false && s.stages.every(x => x.state === 'done'),
    { timeout: 8000, message: 'auto pipeline completes both stages' },
  );
  assert.equal(finalSnap.mode, 'auto', 'user-selected auto mode retained after completion');
  assert.equal(finalSnap.revision, 3, 'two committed proposals advanced revision from 1 to 3');
  const board = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(board.data.reports.length, 2, 'both stages produced rows in output table');
});

test('auto 异常即停: 外部提交导致版本偏移时剩余旧基线提案不强批、切回 step 且不循环重试', async t => {
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let stagedOnce;
  const stagedPromise = new Promise(resolve => { stagedOnce = resolve; });
  const runner = scriptRunner(async ({ call }) => {
    const staged = await call('proposal_stage', {
      summary: '外部写入后会过期的提案',
      operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-STALE', contract_code: 'C-1', summary: 's', content: 'c' } }],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    stagedOnce();
    await gate;
    return 'done';
  });
  const h = await runPbHost(t, { runTask: runner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'stale-run' }, peer);
  await withTimeout(stagedPromise, 6000, 'stagedPromise');

  await h.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'external-edit-1',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '外部并发修改标题' }],
  }, peer);

  // Let model finish its run so task settles with pending proposal at old baseRevision.
  releaseGate();
  const after = await until(
    () => tickStatus(h, peer),
    s => s.pipelineActive === false,
    { timeout: 8000 },
  );
  assert.equal(after.mode, 'step', 'stale conflict switches runner back to step');
  assert.ok(after.error && after.error.code === 'STALE', JSON.stringify(after.error));
  const errMsg = after.error.message;
  for (let i = 0; i < 3; i++) {
    const again = await h.run({ action: 'playbookStatus', id: h.board.id }, peer);
    assert.equal(again.error.message, errMsg, 'repeated status polls never retry errored auto approval');
  }
  const board = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(board.data.reports.length, 0, 'stale proposal never wrote to formal table');
});

test('auto 模型失败即停 & next 回环受默认 maxVisits=3 干净暂停收口且用户可再启新一轮', async t => {
  const hFail = await runPbHost(t, {
    runTask: scriptRunner(async () => { throw Object.assign(new Error('model boom'), { code: 'AGENT_FAILED' }); }),
    playbookOpts: { timer: false, pumpThrottleMs: 0 },
  });
  const peer = new AbortController().signal;
  await hFail.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hFail.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'fail-run' }, peer);
  const fSnap = await until(() => tickStatus(hFail, peer), s => s.pipelineActive === false, { timeout: 8000 });
  assert.equal(fSnap.mode, 'step');
  assert.equal(fSnap.stages[0].state, 'error');
  assert.ok(fSnap.error && fSnap.stages.every(s => s.state !== 'running'));

  const cycDef = makePbDef();
  cycDef.playbook.stages[0].next = 'report';
  cycDef.playbook.stages[1].next = 'plan';
  const hCyc = await runPbHost(t, { definition: cycDef, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  await hCyc.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hCyc.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'cyc-run' }, peer);
  const cycSnap = await until(() => tickStatus(hCyc, peer), s => s.loopPause !== null || s.pipelineActive === false, { timeout: 15000 });
  assert.equal(cycSnap.error, null, 'default loop visit cap pauses cleanly without error');
  assert.equal(cycSnap.pipelineActive, false);
  assert.equal(cycSnap.mode, 'step');
  assert.ok(cycSnap.loopPause && cycSnap.loopPause.attemptedStageKey === 'plan' && cycSnap.loopPause.maxVisits === 3, JSON.stringify(cycSnap.loopPause));
  const listCyc = await hCyc.run({ action: 'taskList', id: hCyc.board.id }, peer);
  assert.equal(listCyc.tasks.length, 6, 'each stage in 2-cycle runs default 3 times before clean pause, got ' + listCyc.tasks.length);
  assert.ok(cycSnap.stages.every(s => s.state === 'done'), 'completed stages keep done state on loop pause');

  const stoppedCyc = await hCyc.run({ action: 'playbookStop', id: hCyc.board.id, requestId: 'cyc-stop-1' }, peer);
  assert.equal(stoppedCyc.loopPause, null, 'playbookStop clears loopPause state');
  await hCyc.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hCyc.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'cyc-run-2' }, peer);
  await until(() => tickStatus(hCyc, peer), s => s.loopPause !== null, { timeout: 15000, message: 'second loop batch pauses at visit cap' });
  const listCyc2 = await hCyc.run({ action: 'taskList', id: hCyc.board.id }, peer);
  assert.equal(listCyc2.tasks.length, 12, 'fresh user run resets chain budget and executes another bounded 6-task batch, got ' + listCyc2.tasks.length);
});

test('playbookStop 取消运行中的阶段任务并切回手动；未声明 playbook 的 execution 台回退默认阶段可运行', async t => {
  let entered;
  const enteredP = new Promise(r => { entered = r; });
  const hStop = await runPbHost(t, {
    runTask: scriptRunner(async ({ signal }) => {
      entered();
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' }));
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }),
    playbookOpts: { timer: false, pumpThrottleMs: 0 },
  });
  const peer = new AbortController().signal;
  await hStop.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hStop.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'stop-run' }, peer);
  await withTimeout(enteredP, 6000, 'enteredP');
  const stopped = await hStop.run({ action: 'playbookStop', id: hStop.board.id, requestId: 'stop-1' }, peer);
  assert.equal(stopped.pipelineActive, false);
  assert.equal(stopped.mode, 'step');
  assert.equal(stopped.stages[0].taskStatus, 'cancelled', JSON.stringify(stopped.stages[0]));

  const fbDef = makePbDef();
  delete fbDef.playbook;
  fbDef.extensions = [{ key: 'execution', version: 1 }];
  const hFb = await runPbHost(t, { definition: fbDef });
  const stFb = await hFb.run({ action: 'playbookStatus', id: hFb.board.id }, peer);
  assert.equal(stFb.supported, true);
  assert.equal(stFb.isFallback, true);
  assert.equal(stFb.hasPlaybook, false);
  assert.equal(stFb.stages.length, 3);
  const rFb = await hFb.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hFb.board.id, expectedRevision: 1, stageKey: 'step_plan', mode: 'step', consent: true, requestId: 'fb-run-1' }, peer);
  assert.equal(rFb.lastAction.outcome, 'needs_input', 'fallback stage without allowEmptyInputs surfaces missing input cleanly');
});

test('阶段模型路线回退：省略 provider/model 时优先复用板上最近任务的模型路线', async t => {
  const counter = { n: 0 };
  const h = await createHostHarness(t, { definition: makePbDef(), data: makeData(), runTask: pbRunnerScript(counter) });
  const peer = new AbortController().signal;
  const seeded = await h.run({ action: 'taskStart', id: h.board.id, expectedRevision: 1, requestId: 'seed-route-task', templateKey: 'step_report', provider: 'priorProv', model: 'priorMod', consent: true, inputs: [{ key: 'contract_ref', rowIds: ['c1'] }] }, peer);
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId: seeded.task.id }, peer), d => d.task.status === 'awaiting_review' || d.task.status === 'completed');
  const res = await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'step', consent: true, requestId: 'route-fallback-1' }, peer);
  assert.equal(res.lastAction.outcome, 'started', JSON.stringify(res.lastAction));
  const det = await h.run({ action: 'taskGet', id: h.board.id, taskId: res.lastAction.taskId }, peer);
  assert.equal(det.task.provider, 'priorProv');
  assert.equal(det.task.model, 'priorMod');
});

test('createPlaybookRunner 直接单元调用: status 在非 execution 台上返回 supported:false', async () => {
  const facility = taskMemory();
  const store = createStore(facility);
  const board = await seedBoard(store, { version: 3, name: '纯表台', tables: [{ key: 't', label: 'T', fields: [{ key: 'v', label: 'V', type: 'number' }] }], views: [{ key: 'v1', title: 'V', kind: 'table', table: 't' }] }, { t: [{ _id: '1', v: 1 }] });
  const runner = createPlaybookRunner({ store, tasks: null, timer: false }, { timer: false });
  const res = await runner.run({ action: 'playbookStatus', id: board.id }, { authorized: () => true, signal: new AbortController().signal });
  assert.equal(res.supported, false);
  runner.dispose();
  await store.close();
});

test('optional required:false 输入未显式选中时不预填首行、显式选中后携带（避免参照项乱塞首行）', () => {
  const board = { definition: { tables: [{ key: 'ch', label: '章节' }] }, data: { ch: [{ _id: 'c1' }, { _id: 'c2' }] } };
  const template = { inputs: [
    { key: 'target', label: '目标', table: 'ch', multiple: false, required: true },
    { key: 'ref', label: '参照', table: 'ch', multiple: false, required: false },
  ] };
  const noSel = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: {} });
  assert.deepEqual(noSel.inputs, []);
  assert.equal(noSel.missing[0].reason, 'ambiguous');
  assert.match(noSel.message, /c1、c2/);
  assert.equal(noSel.skipped.some(s => s.key === 'ref' && s.optional), true);
  const withSel = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: { ch: ['c2'] } });
  assert.ok(withSel.inputs.some(i => i.key === 'ref' && i.rowIds[0] === 'c2'), 'selected rows on optional input are included');
});

test('auto 良性 0 提案默认跳过并接力下游：前段目标已存在不阻断托管，下游落表后链正常走完', async t => {
  const runner = scriptRunner(async ({ call, options }) => {
    if (options.prompt.includes('依据参考资料与目标合同制定规划')) return '核查后确认第 1 章已存在正文，无需重复新建，跳过写入';
    const st = await call('proposal_stage', { summary: '报告提案', operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-SKIP-1', contract_code: 'C-1', summary: 's', content: 'c' } }] });
    assert.equal(st.ok, true, JSON.stringify(st));
    return 'report done';
  });
  const h = await runPbHost(t, { runTask: runner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'nc-continue-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 10000 });
  assert.equal(snap.error, null, JSON.stringify(snap.error));
  assert.equal(snap.mode, 'auto', 'auto pipeline stays in auto mode and finishes rather than dropping to manual on benign skip');
  assert.equal(snap.stages[0].state, 'no_change', 'skipped stage keeps no_change historical marker on its cell');
  assert.equal(snap.stages[1].state, 'done', 'downstream stage ran and committed');
  assert.ok(snap.notice.includes('全部阶段流程已走完'), snap.notice);
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 2, 'both skipped upstream and downstream stage ran');
  const boardNow = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(boardNow.data.reports.length, 1, 'downstream report row committed');
  assert.equal(boardNow.revision, 2);
});

test('auto 阶段显式 onNoChange:pause 时 0 提案即干净暂停且不跑下游（保留显式严格模式）', async t => {
  const def = makePbDef();
  def.playbook.stages[0].onNoChange = 'pause';
  const skipRunner = scriptRunner(async () => '核对后确认目标已存在正文，按规则不重复新建，未提交提案');
  const h = await runPbHost(t, { definition: def, runTask: skipRunner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'nc-pause-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 8000 });
  assert.equal(snap.mode, 'step');
  assert.equal(snap.error, null, 'explicit onNoChange pause is a clean pause without error');
  assert.equal(snap.stages[0].state, 'no_change', JSON.stringify(snap.stages[0]));
  assert.equal(snap.stages[0].taskStatus, 'completed');
  assert.equal(snap.stages[0].canRun, true);
  assert.ok(snap.notice.includes('未产生落表提案') && snap.notice.includes('无提案即停'), snap.notice);
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1, 'downstream stage must NOT be started when stage explicitly sets onNoChange pause');
});

test('auto 连续 3 阶段均 0 落表提案触发防空转熔断暂停；再次启动重置连续计数', async t => {
  const def = makePbDef();
  def.playbook.stages = [
    { key: 'k1', label: '空转段1', taskKey: 'step_plan', views: ['contracts_list'], allowEmptyInputs: ['ref_rows'], outputTable: 'reports', next: 'k2' },
    { key: 'k2', label: '空转段2', taskKey: 'step_plan', views: ['contracts_list'], allowEmptyInputs: ['ref_rows'], outputTable: 'reports', next: 'k3' },
    { key: 'k3', label: '空转段3', taskKey: 'step_plan', views: ['contracts_list'], allowEmptyInputs: ['ref_rows'], outputTable: 'reports', next: 'k1' },
  ];
  const skipRunner = scriptRunner(async () => '本轮核对后认为无需写入，未提交提案');
  const h = await runPbHost(t, { definition: def, runTask: skipRunner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'k1', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'nc-streak-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 10000 });
  assert.equal(snap.error, null, 'no-progress circuit breaker pauses cleanly without red error');
  assert.equal(snap.mode, 'step');
  assert.ok(snap.notice.includes('连续 3 个阶段'), snap.notice);
  const countByTag = async () => {
    const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
    const out = {};
    for (const s of list.tasks) {
      const key = s.stage?.key;
      if (key) out[key] = (out[key] ?? 0) + 1;
    }
    return { total: list.tasks.length, out };
  };
  const c1 = await countByTag();
  assert.deepEqual(c1, { total: 3, out: { k1: 1, k2: 1, k3: 1 } }, 'stopped right after 3rd consecutive no-op instead of cycling to maxVisits');

  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'k1', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'nc-streak-2' }, peer);
  await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 10000 });
  const c2 = await countByTag();
  assert.deepEqual(c2, { total: 6, out: { k1: 2, k2: 2, k3: 2 } }, 'fresh user run resets streak and runs another bounded 3-task batch');
});

test('跨阶段在途互斥：阶段 A 运行中时再点阶段 B 运行不另起任务，返回 already_running 并跟随在途阶段', async t => {
  let releaseGate;
  const gate = new Promise(r => { releaseGate = r; });
  let entered;
  const enteredP = new Promise(r => { entered = r; });
  const counter = { n: 0 };
  const runner = scriptRunner(async ({ call }) => {
    entered();
    await withTimeout(gate, 8000, 'mutex-gate');
    const seq = ++counter.n;
    const st = await call('proposal_stage', {
      summary: '互斥提案' + seq,
      operations: [{ op: 'create', table: 'reports', fields: { report_code: 'MX-' + seq, contract_code: 'C-1', summary: 's', content: 'c' } }],
    });
    assert.equal(st.ok, true, JSON.stringify(st));
    return 'done';
  });
  const h = await runPbHost(t, { runTask: runner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'step', provider: 'fixture', model: 'model-a', consent: true, requestId: 'mx-a' }, peer);
  await withTimeout(enteredP, 5000, 'entered');

  const resB = await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'report', mode: 'step', provider: 'fixture', model: 'model-a', consent: true, requestId: 'mx-b' }, peer);
  assert.equal(resB.lastAction.outcome, 'already_running', JSON.stringify(resB.lastAction));
  assert.equal(resB.lastAction.stageKey, 'plan');
  assert.equal(resB.activeStageKey, 'plan');
  let list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1, 'no second stage task created while another stage task is active');

  const resA2 = await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'mx-a2' }, peer);
  assert.notEqual(resA2.lastAction.outcome, 'started', 'same in-flight task is followed, never started anew');
  list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1);

  releaseGate();
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId: resB.lastAction.taskId }, peer), d => d.task.status === 'awaiting_review' || d.task.status === 'completed', { timeout: 8000 });
});

test('queued 排队任务在阶段状态单独显示 queued（排队中）而非 running', async t => {
  let releaseGate;
  const gate = new Promise(r => { releaseGate = r; });
  let callCount = 0;
  let firstEntered;
  const firstP = new Promise(r => { firstEntered = r; });
  const runner = async (_ctx, options) => {
    callCount += 1;
    const myCall = callCount;
    options.onProgress?.({ type: 'started' });
    if (myCall === 1) {
      firstEntered();
      await withTimeout(gate, 8000, 'queue-gate');
    }
    if (options.signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' });
    options.onProgress?.({ type: 'completed' });
    return '排队测试完成';
  };
  const h = await createHostHarness(t, {
    definition: makePbDef(), data: makeData(), runTask: runner,
    execution: { maxConcurrentRuns: 1 },
    playbook: { timer: false, pumpThrottleMs: 0 },
  });
  const peer = new AbortController().signal;
  await h.run({ action: 'taskStart', id: h.board.id, expectedRevision: 1, requestId: 'q-t1', templateKey: 'step_report', provider: 'fixture', model: 'model-a', consent: true, inputs: [{ key: 'contract_ref', rowIds: ['c1'] }] }, peer);
  await withTimeout(firstP, 5000, 'first-entered');
  await h.run({ action: 'playbookRun', id: h.board.id, expectedRevision: 1, requestId: 'q-t2', stageKey: 'report', mode: 'step', provider: 'fixture', model: 'model-a', consent: true }, peer);
  const s = await h.run({ action: 'playbookStatus', id: h.board.id, focusStageKey: 'report' }, peer);
  const rs = s.stages.find(x => x.key === 'report');
  assert.equal(rs.taskStatus, 'queued');
  assert.equal(rs.state, 'queued');
  assert.equal(rs.canRun, false);
  assert.ok(String(rs.runDisabledReason).includes('排队'));
  releaseGate();
});

function makeLoopDef() {
  return {
    version: 3, name: '通用闭环台',
    tables: [
      { key: 'jobs', label: '对象', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' },
        { key: 'state', label: '状态', type: 'text' },
        { key: 'score', label: '分数', type: 'number' },
        { key: 'div', label: '除数', type: 'number' },
      ] },
      { key: 'notes', label: '记录', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' },
        { key: 'job_code', label: '对象编号', type: 'text' },
        { key: 'verdict', label: '结论', type: 'text' },
        { key: 'round', label: '轮次', type: 'number' },
      ] },
    ],
    views: [
      { key: 'jobs_v', title: '对象列表', kind: 'table', table: 'jobs' },
      { key: 'notes_v', title: '记录列表', kind: 'table', table: 'notes' },
    ],
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{
        key: 'worker', label: '执行员', instructions: '按目标写入或更新对象与记录。',
        grants: {
          read: [{ table: 'jobs', fields: ['code', 'state', 'score', 'div'] }, { table: 'notes', fields: ['code', 'job_code', 'verdict', 'round'] }],
          draftWrite: true,
          propose: {
            create: [{ table: 'jobs', fields: ['code', 'state', 'score', 'div'] }, { table: 'notes', fields: ['code', 'job_code', 'verdict', 'round'] }],
            update: [{ table: 'jobs', fields: ['state', 'score', 'div'] }],
          },
        },
      }],
      tasks: [
        { key: 't_seed', label: '新建对象', role: 'worker', goal: 'GOAL_SEED 新建一个工作对象' },
        { key: 't_audit', label: '审校对象', role: 'worker', goal: 'GOAL_AUDIT 审校目标对象', inputs: [{ key: 'target', label: '目标对象', table: 'jobs', multiple: false, required: true }] },
        { key: 't_revise', label: '返修对象', role: 'worker', goal: 'GOAL_REVISE 返修目标对象', inputs: [{ key: 'target', label: '目标对象', table: 'jobs', multiple: false, required: true }] },
        { key: 't_finish', label: '收尾对象', role: 'worker', goal: 'GOAL_FINISH 收尾目标对象', inputs: [{ key: 'target', label: '目标对象', table: 'jobs', multiple: false, required: true }] },
      ],
    },
    playbook: {
      stages: [
        { key: 'seed', label: '新建', taskKey: 't_seed', views: ['jobs_v'], outputTable: 'jobs', next: 'audit' },
        { key: 'audit', label: '审校', taskKey: 't_audit', views: ['jobs_v', 'notes_v'], outputTable: 'notes', next: 'revise', loop: { maxVisits: 4 }, branches: [{ when: 'verdict == "pass"', next: 'finish' }] },
        { key: 'revise', label: '返修', taskKey: 't_revise', views: ['jobs_v'], outputTable: 'jobs', next: 'audit', loop: { maxVisits: 4 } },
        { key: 'finish', label: '收尾', taskKey: 't_finish', views: ['jobs_v'], outputTable: 'jobs' },
      ],
    },
  };
}

function parsePromptInputs(options) {
  const m = String(options.prompt ?? '').match(/筛选）：(\[[^\n]*\])/);
  return m ? JSON.parse(m[1]) : [];
}

test('resolveStageInputs 目标游标 pins：仅单目标输入优先沿用 pins，多值输入忽略 pins，失效 pin 暂停补选', () => {
  const board = { definition: { tables: [{ key: 't1', label: '目标表' }, { key: 't2', label: '他表' }] }, data: { t1: [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }], t2: [{ _id: 'x' }] } };
  const template = { inputs: [
    { key: 'single', label: '单目标', table: 't1', multiple: false, required: true },
    { key: 'multi', label: '多参考', table: 't1', multiple: true, required: true },
    { key: 'other', label: '他表单目标', table: 't2', multiple: false, required: false },
  ] };
  const r = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: { t1: ['b'] }, pins: { t1: ['c'] } });
  assert.deepEqual(r.inputs.find(i => i.key === 'single').rowIds, ['c'], 'single-target input uses pin over selected and first row');
  assert.deepEqual(r.inputs.find(i => i.key === 'multi').rowIds, ['b'], 'multiple input keeps selected behavior and ignores pin');
  assert.equal(r.inputs.some(i => i.key === 'other'), false, 'table without pin keeps optional unselected behavior');
  const rNoSel = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: {}, pins: { t1: ['b'] } });
  assert.deepEqual(rNoSel.inputs.find(i => i.key === 'single').rowIds, ['b']);
  const rStale = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: {}, pins: { t1: ['gone-row'] } });
  assert.equal(rStale.ok, false);
  assert.equal(rStale.missing[0].reason, 'lost');
  assert.equal(rStale.inputs.some(i => i.key === 'single'), false);
});

test('resolvePlaybookTransition 按 pin 行求值分支、支持 branch.table 指定表、运行时求值异常安全回退', () => {
  const def = makeLoopDef();
  def.playbook.stages[1].branches = [{ when: 'score >= 90 && div > 0', table: 'jobs', next: 'finish' }];
  const validated = validateDefinition(def);
  const board = { definition: validated, data: {
    jobs: [{ _id: 'j1', code: 'J1', state: 'draft', score: 95, div: 1 }, { _id: 'j2', code: 'J2', state: 'draft', score: 40, div: 0 }],
    notes: [],
  } };
  const stages = validated.playbook.stages;
  const template = def.execution.tasks.find(tk => tk.key === 't_audit');
  const auditStage = stages[1];
  assert.equal(resolvePlaybookTransition({ board, stages, stage: auditStage, template, pins: { jobs: ['j1'] } }).nextKey, 'finish', 'pinned j1 satisfies branch -> finish');
  assert.equal(resolvePlaybookTransition({ board, stages, stage: auditStage, template, pins: { jobs: ['j2'] } }).nextKey, 'revise', 'pinned j2 misses branch -> fallback revise (not fooled by j1=95 in table)');
  const missing = resolvePlaybookTransition({ board, stages, stage: auditStage, pins: {} });
  assert.equal(missing.nextKey, null);
  assert.match(missing.blocked, /J1、J2/);
  const lost = resolvePlaybookTransition({ board: { ...board, data: { ...board.data, jobs: board.data.jobs.slice(0, 1) } },
    stages, stage: auditStage, pins: { jobs: ['j2'] } });
  assert.equal(lost.nextKey, null);
  assert.match(lost.blocked, /不存在/);
  const def2 = makeLoopDef();
  def2.playbook.stages[1].branches = [{ when: 'score / div > 1', table: 'jobs', next: 'finish' }];
  const v2 = validateDefinition(def2);
  const board2 = { definition: v2, data: board.data };
  assert.equal(resolvePlaybookTransition({ board: board2, stages: v2.playbook.stages, stage: v2.playbook.stages[1], template, pins: { jobs: ['j2'] } }).nextKey, 'revise', 'DIV_ZERO during when evaluation never throws and falls back');
});

test('auto 非线性闭环：新建行 pin 传给下游单目标、按分支走 审→返修→审→通过 环路并在达标后收尾', async t => {
  const callsLog = [];
  let noteSeq = 0, reviseSeq = 0;
  const runner = scriptRunner(async ({ call, options }) => {
    const inputs = parsePromptInputs(options);
    if (options.prompt.includes('GOAL_SEED')) {
      callsLog.push('seed');
      const st = await call('proposal_stage', { summary: '新建对象', operations: [{ op: 'create', table: 'jobs', fields: { code: 'J-NEW', state: 'draft', score: 10, div: 1 } }] });
      assert.equal(st.ok, true, JSON.stringify(st));
      return 'seed done';
    }
    if (options.prompt.includes('GOAL_AUDIT')) {
      callsLog.push('audit');
      const n = ++noteSeq;
      const st = await call('proposal_stage', { summary: '审校记录' + n, operations: [{ op: 'create', table: 'notes', fields: { code: 'N-' + n, job_code: 'J-NEW', verdict: n >= 2 ? 'pass' : 'fail', round: n } }] });
      assert.equal(st.ok, true, JSON.stringify(st));
      return 'audit ' + n;
    }
    if (options.prompt.includes('GOAL_REVISE')) {
      callsLog.push('revise');
      const jid = inputs.find(i => i.key === 'target')?.rowIds[0];
      assert.ok(jid, 'revise receives pinned target row id');
      const seq = ++reviseSeq;
      const st = await call('proposal_stage', { summary: '返修分数', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'score', value: 20 + seq }] });
      assert.equal(st.ok, true, JSON.stringify(st));
      return 'revise done';
    }
    if (options.prompt.includes('GOAL_FINISH')) {
      callsLog.push('finish');
      const jid = inputs.find(i => i.key === 'target')?.rowIds[0];
      assert.ok(jid, 'finish receives pinned target row id');
      const st = await call('proposal_stage', { summary: '收尾定稿', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'state', value: 'done' }] });
      assert.equal(st.ok, true, JSON.stringify(st));
      return 'finish done';
    }
    throw new Error('unexpected goal prompt');
  });
  const def = makeLoopDef();
  const h = await createHostHarness(t, { definition: def, data: { jobs: [{ _id: 'j-old', code: 'J-OLD', state: 'done', score: 80, div: 1 }], notes: [] }, runTask: runner, playbook: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'seed', mode: 'auto', consent: true, requestId: 'loop-e2e-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 12000, message: 'nonlinear loop finishes via pass branch' });
  assert.equal(snap.error, null, JSON.stringify(snap.error));
  assert.equal(snap.loopPause, null);
  assert.deepEqual(callsLog, ['seed', 'audit', 'revise', 'audit', 'finish']);
  assert.ok(snap.stages.every(s => s.state === 'done'), JSON.stringify(snap.stages.map(s => [s.key, s.state])));
  const boardNow = await h.run({ action: 'get', id: h.board.id }, peer);
  const jNew = boardNow.data.jobs.find(r => r.code === 'J-NEW');
  assert.ok(jNew, 'new job row committed');
  assert.equal(jNew.state, 'done');
  assert.equal(jNew.score, 21, 'revise ran once on the new pinned job');
  const oldRow = boardNow.data.jobs.find(r => r._id === 'j-old');
  assert.equal(oldRow.score, 80, 'pre-existing first row j-old was never used as target');
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  for (const sum of list.tasks) {
    if (sum.templateKey === 't_seed') continue;
    const d = await h.run({ action: 'taskGet', id: h.board.id, taskId: sum.id }, peer);
    const targetInp = d.task.inputs.find(i => i.key === 'target');
    assert.deepEqual(targetInp?.rowIds, [jNew._id], 'stage ' + sum.templateKey + ' locked to pinned new job, not j-old');
  }
});

test('auto 条件分支未命中持续回环到 loop.maxVisits 干净暂停，用户按 loopPause 目标再启可继续直至通过', async t => {
  const callsLog = [];
  let noteSeq = 0, reviseSeq = 0;
  const runner = scriptRunner(async ({ call, options }) => {
    const inputs = parsePromptInputs(options);
    if (options.prompt.includes('GOAL_SEED')) {
      callsLog.push('seed');
      const st = await call('proposal_stage', { summary: '新建对象', operations: [{ op: 'create', table: 'jobs', fields: { code: 'J-NEW', state: 'draft', score: 10, div: 1 } }] });
      assert.equal(st.ok, true);
      return 'ok';
    }
    if (options.prompt.includes('GOAL_AUDIT')) {
      callsLog.push('audit');
      const n = ++noteSeq;
      const st = await call('proposal_stage', { summary: '审校' + n, operations: [{ op: 'create', table: 'notes', fields: { code: 'N-' + n, job_code: 'J-NEW', verdict: 'fail', round: n } }] });
      assert.equal(st.ok, true);
      return 'ok';
    }
    if (options.prompt.includes('GOAL_REVISE')) {
      callsLog.push('revise');
      const jid = inputs.find(i => i.key === 'target')?.rowIds[0];
      const seq = ++reviseSeq;
      const st = await call('proposal_stage', { summary: '返修', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'score', value: 50 + seq }] });
      assert.equal(st.ok, true);
      return 'ok';
    }
    if (options.prompt.includes('GOAL_FINISH')) {
      callsLog.push('finish');
      const jid = inputs.find(i => i.key === 'target')?.rowIds[0];
      const st = await call('proposal_stage', { summary: '收尾', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'state', value: 'done' }] });
      assert.equal(st.ok, true);
      return 'ok';
    }
    throw new Error('unexpected goal');
  });
  const def = makeLoopDef();
  def.playbook.stages[1].loop = { maxVisits: 2 };
  const h = await createHostHarness(t, { definition: def, data: { jobs: [], notes: [] }, runTask: runner, playbook: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'seed', mode: 'auto', consent: true, requestId: 'lp-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 12000 });
  assert.equal(snap.error, null, 'loop limit pause is not an error');
  assert.equal(snap.mode, 'step');
  assert.ok(snap.loopPause && snap.loopPause.attemptedStageKey === 'audit' && snap.loopPause.fromStageKey === 'revise' && snap.loopPause.visits === 2 && snap.loopPause.maxVisits === 2, JSON.stringify(snap.loopPause));
  assert.deepEqual(callsLog, ['seed', 'audit', 'revise', 'audit', 'revise']);

  // Resume auto from loopPause.attemptedStageKey like the panel's primary button does (loopVisits reset -> another bounded batch).
  const rResume = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: snap.loopPause.attemptedStageKey, mode: 'auto', consent: true, requestId: 'lp-resume-auto' }, peer);
  assert.equal(rResume.loopPause, null, 'resuming auto clears loopPause immediately');
  const snap2 = await until(() => tickStatus(h, peer), s => s.loopPause !== null, { timeout: 12000, message: 'resumed loop pauses again at maxVisits cleanly' });
  assert.equal(snap2.error, null);
  assert.ok(snap2.loopPause && snap2.loopPause.visits >= 2);
});

test('手动步进 playbookDecide：continueNext:false 也更新 pins；continueNext:true 按分支目标而非数组下一项接力', async t => {
  const def = makeLoopDef();
  def.playbook.stages = [
    { key: 's_seed', label: '新建', taskKey: 't_seed', views: ['jobs_v'], outputTable: 'jobs', next: 's_audit', branches: [{ when: 'state == "urgent"', next: 's_finish' }] },
    { key: 's_audit', label: '审校', taskKey: 't_audit', views: ['jobs_v'], outputTable: 'notes' },
    { key: 's_finish', label: '收尾', taskKey: 't_finish', views: ['jobs_v'], outputTable: 'jobs' },
  ];
  const runner = scriptRunner(async ({ call, options }) => {
    if (options.prompt.includes('GOAL_SEED')) {
      const st = await call('proposal_stage', { summary: '紧急新建', operations: [{ op: 'create', table: 'jobs', fields: { code: 'J-U', state: 'urgent', score: 5, div: 1 } }] });
      assert.equal(st.ok, true);
      return 'seed ok';
    }
    if (options.prompt.includes('GOAL_FINISH')) {
      const jid = parsePromptInputs(options).find(i => i.key === 'target')?.rowIds[0];
      const st = await call('proposal_stage', { summary: '直接收尾', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'score', value: 99 }] });
      assert.equal(st.ok, true);
      return 'finish ok';
    }
    throw new Error('s_audit must NOT be started because branch routes to s_finish');
  });
  const h = await createHostHarness(t, { definition: def, data: { jobs: [{ _id: 'j-old', code: 'J-OLD', state: 'calm', score: 1, div: 1 }], notes: [] }, runTask: runner });
  const peer = new AbortController().signal;
  const r1 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 's_seed', mode: 'step', consent: true, requestId: 'md-1' }, peer);
  assert.equal(r1.lastAction.outcome, 'started');
  const seed = await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages[0].state === 'needs_review', { timeout: 8000 });
  const dec = await h.run({ action: 'playbookDecide', id: h.board.id, stageKey: 's_seed', ...selection(seed, 's_seed'), decision: 'approve', continueNext: true, requestId: 'md-d1' }, peer);
  assert.equal(dec.lastAction.approvedCount, 1);
  assert.equal(dec.lastAction.next?.stageKey, 's_finish', 'continueNext honors branch target s_finish over array next s_audit: ' + JSON.stringify(dec.lastAction));
  assert.equal(dec.activeStageKey, 's_finish');
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 2, 'only seed + branch target tasks exist, s_audit skipped');
  const tFin = list.tasks.find(x => x.templateKey === 't_finish');
  assert.ok(tFin, 't_finish task started');
  const det = await h.run({ action: 'taskGet', id: h.board.id, taskId: tFin.id }, peer);
  const boardNow = await h.run({ action: 'get', id: h.board.id }, peer);
  const newJob = boardNow.data.jobs.find(r => r.code === 'J-U');
  assert.deepEqual(det.task.inputs.find(i => i.key === 'target')?.rowIds, [newJob._id], 'branch target started with pinned newly created row id');

  // continueNext:false approval also refreshes pins without starting next stage.
  const finish = await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages.find(x => x.key === 's_finish').state === 'needs_review', { timeout: 8000 });
  const decOnly = await h.run({ action: 'playbookDecide', id: h.board.id, stageKey: 's_finish', ...selection(finish, 's_finish'), decision: 'approve', continueNext: false, requestId: 'md-d2' }, peer);
  assert.equal(decOnly.lastAction.approvedCount, 1);
  const list2 = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list2.tasks.length, 2, 'continueNext:false starts no further tasks');
});

test('loopVisitKey：按必填单目标输入的 pin 行区分目标签名，可选/多值输入不影响签名，无 pin 回退链级键', () => {
  const template = { inputs: [
    { key: 'target', table: 'jobs', multiple: false, required: true },
    { key: 'optSingle', table: 'other', multiple: false, required: false },
    { key: 'multi', table: 'refs', multiple: true, required: true },
  ] };
  const stage = { key: 'revise' };
  assert.equal(loopVisitKey(template, stage, { jobs: ['j1'] }), 'revise@jobs:j1');
  assert.notEqual(loopVisitKey(template, stage, { jobs: ['j1'] }), loopVisitKey(template, stage, { jobs: ['j2'] }));
  assert.equal(loopVisitKey(template, stage, { jobs: ['j1'], other: ['x1'], refs: ['r1'] }), loopVisitKey(template, stage, { jobs: ['j1'], other: ['x2'], refs: ['r2'] }), 'optional single and multiple inputs do not fragment loop count');
  assert.equal(loopVisitKey(template, stage, {}), 'revise@__chain__');
});

test('同一自动链游标切到新目标行后重新计算 loop.maxVisits（不为新目标误扣上一目标的返修次数）', async t => {
  const callsLog = [];
  const auditTargets = [];
  let releaseThird;
  const thirdGate = new Promise(r => { releaseThird = r; });
  const waitMs = ms => new Promise(r => setTimeout(r, ms));
  let noteSeq = 0, auditSeq = 0;
  const runner = scriptRunner(async ({ call, options }) => {
    const inputs = parsePromptInputs(options);
    const jid = inputs.find(i => i.key === 'target')?.rowIds[0];
    if (options.prompt.includes('GOAL_AUDIT')) {
      callsLog.push('audit');
      auditTargets.push(jid);
      const myA = ++auditSeq;
      if (myA === 3) { await withTimeout(thirdGate, 8000, 'third-gate-self-release'); return 'new target third audit released'; }
      const n = ++noteSeq;
      const st = await call('proposal_stage', { summary: '记录' + n, operations: [{ op: 'create', table: 'notes', fields: { code: 'N-' + n, job_code: 'J', verdict: 'fail', round: n } }] });
      assert.equal(st.ok, true);
      return 'audit';
    }
    if (options.prompt.includes('GOAL_REVISE')) {
      callsLog.push('revise');
      if (callsLog.filter(x => x === 'revise').length === 1) {
        const st1 = await call('proposal_stage', { summary: '第一次改分', operations: [{ op: 'update', table: 'jobs', id: jid, field: 'score', value: 11 }] });
        assert.equal(st1.ok, true, JSON.stringify(st1));
        return 'r1';
      }
      const st2 = await call('proposal_stage', { summary: '产出新目标对象', operations: [{ op: 'create', table: 'jobs', fields: { code: 'J-SECOND', state: 'draft', score: 5, div: 1 } }] });
      assert.equal(st2.ok, true, JSON.stringify(st2));
      return 'r2 new target';
    }
    throw new Error('unexpected goal in visit-scope test');
  });
  const def = makeLoopDef();
  def.playbook.stages = [
    { key: 'a', label: '审A', taskKey: 't_audit', views: ['jobs_v'], outputTable: 'notes', next: 'b', loop: { maxVisits: 2 } },
    { key: 'b', label: '改B', taskKey: 't_revise', views: ['jobs_v'], outputTable: 'jobs', next: 'a', loop: { maxVisits: 10 } },
  ];
  const h = await createHostHarness(t, { definition: def, data: { jobs: [{ _id: 'j1', code: 'J1', state: 'draft', score: 10, div: 1 }], notes: [] }, runTask: runner, playbook: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  try {
    await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'a', mode: 'auto', selected: { jobs: ['j1'] }, consent: true, requestId: 'vs-1' }, peer);
    const snap = await until(() => tickStatus(h, peer), () => callsLog.length >= 5, { timeout: 8000, message: 'third audit model call entered' });
    assert.equal(snap.error, null, JSON.stringify(snap.error));
    assert.equal(snap.loopPause, null, 'chain never hit loopPause before starting 3rd audit on new target');
    assert.equal(snap.pipelineActive, true, 'auto pipeline still actively running on 3rd audit');
    assert.deepEqual(callsLog, ['audit', 'revise', 'audit', 'revise', 'audit']);
    const boardNow = await h.run({ action: 'get', id: h.board.id }, peer);
    const jSecond = boardNow.data.jobs.find(r => r.code === 'J-SECOND');
    assert.ok(jSecond);
    assert.deepEqual(auditTargets, ['j1', 'j1', jSecond._id], '3rd audit used the new pinned target row J-SECOND');
  } finally {
    releaseThird();
    await Promise.race([
      h.run({ action: 'playbookStop', id: h.board.id, requestId: 'vs-stop' }, peer).catch(() => null),
      waitMs(5000),
    ]);
  }
});

test('单轮总步数保险丝 maxStepsThisRun 独立生效：小步数上限触发 LOOP_GUARD 硬保护切回手动', async () => {
  const def = makePbDef();
  def.playbook.stages[0].next = 'report';
  def.playbook.stages[1].next = 'plan';
  const validatedDef = validateDefinition(def);
  const board = { id: 'guard-b1', name: '保险丝台', revision: 2, archived: false, definition: validatedDef, data: makeData() };
  let seq = 0;
  const fakeTasks = new Map();
  const tasksMock = {
    actions: ['taskStart', 'taskDecide', 'taskCancel'],
    async run(req) {
      if (req.action === 'taskList') return { tasks: [...fakeTasks.values()].map(t => ({ ...t, pendingProposals: 0 })) };
      if (req.action === 'taskStart') {
        const id = 'gt-' + (++seq);
        const t = { id, templateKey: req.templateKey, stage: req.stage, title: req.title, status: 'running', proposals: [], runs: [], updatedAt: seq, createdAt: seq };
        fakeTasks.set(id, t);
        return { task: { ...t } };
      }
      if (req.action === 'taskGet') {
        const cur = fakeTasks.get(req.taskId);
        const done = { ...cur, status: 'completed', proposals: [{ id: 'prop-' + cur.id, status: 'committed', baseRevision: 2, createdAt: cur.createdAt, operations: [{ op: 'create', table: 'reports', rowId: 'row-' + cur.id, fields: {} }] }], runs: [{ status: 'completed' }] };
        fakeTasks.set(cur.id, done);
        return { task: done, boardRevision: 2 };
      }
      if (req.action === 'taskCancel') return { ok: true };
      throw new Error('unexpected tasks action ' + req.action);
    },
  };
  const storeMock = { async run() { return board; } };
  const access = { signal: new AbortController().signal, authorized: () => true };
  const runner = createPlaybookRunner({ store: storeMock, tasks: tasksMock }, { timer: false, pumpThrottleMs: 0, maxStepsThisRun: 2 });
  try {
    await runner.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: board.id, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'g-run' }, access);
    for (let i = 0; i < 10; i++) await runner.tick(board.id, { force: true });
    const s = await runner.run({ action: 'playbookStatus', id: board.id }, access);
    assert.equal(s.pipelineActive, false);
    assert.equal(s.mode, 'step');
    assert.equal(s.error?.code, 'LOOP_GUARD', JSON.stringify({ error: s.error, loopPause: s.loopPause }));
    assert.ok(fakeTasks.size <= 4, 'backstop halted before loopVisits default 3 cap: started ' + fakeTasks.size);
  } finally {
    runner.dispose();
  }
});

test('跨 Runner/内核生命周期重启：自动链 requestId 不与持久化 receipts 旧键碰撞，也不误回放旧任务', async t => {
  const def = makePbDef();
  const facility = taskMemory();
  const seed = createStore(facility);
  const seeded = await seedBoard(seed, def, makeData());
  await seed.close();
  const counter = { n: 0 };
  const access = { authorized: () => true, owner: () => true, signal: new AbortController().signal };
  const mkLifetime = async () => {
    const store = createStore(facility);
    const kernel = createTaskKernel({
      store, facility, budget: createModelBudget(), runTask: pbRunnerScript(counter),
      authorizeModel: async () => {}, openSources,
    });
    const runner = createPlaybookRunner({ store, tasks: kernel }, { timer: false, pumpThrottleMs: 0 });
    return { store, kernel, runner };
  };
  const l1 = await mkLifetime();
  try {
    await l1.runner.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: seeded.id, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'life1-start' }, access);
    const s1 = await until(async () => {
      await l1.runner.tick(seeded.id);
      return l1.runner.run({ action: 'playbookStatus', id: seeded.id }, access);
    }, s => s.pipelineActive === false, { timeout: 10000 });
    assert.equal(s1.error, null, JSON.stringify(s1.error));
    const b1 = await l1.store.run({ action: 'get', id: seeded.id });
    assert.equal(b1.data.reports.length, 2, 'lifetime 1 produced 2 report rows');
    assert.equal(b1.revision, 3);
  } finally {
    l1.runner.dispose();
    await l1.kernel.dispose();
    await l1.store.close();
  }

  // Fresh host lifetime on same persisted facility, plus an external board revision bump between lifetimes.
  const l2 = await mkLifetime();
  t.after(async () => {
    l2.runner.dispose();
    await l2.kernel.dispose().catch(() => {});
    await l2.store.close().catch(() => {});
  });
  const bBeforeEdit = await l2.store.run({ action: 'get', id: seeded.id });
  await l2.store.run({ action: 'edit', id: seeded.id, expectedRevision: bBeforeEdit.revision, requestId: 'between-life-edit', actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '跨生命周期外部改标题' }] });

  await l2.runner.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: seeded.id, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'life2-start' }, access);
  const s2 = await until(async () => {
      await l2.runner.tick(seeded.id);
      return l2.runner.run({ action: 'playbookStatus', id: seeded.id }, access);
    }, s => s.pipelineActive === false, { timeout: 10000 });
  assert.equal(s2.error, null, 'lifetime 2 must not hit persisted receipt collision STALE: ' + JSON.stringify(s2.error));
  const tasks2 = await l2.runner.run({ action: 'playbookStatus', id: seeded.id }, access);
  assert.equal(tasks2.stages[0].state, 'done');
  const b2 = await l2.store.run({ action: 'get', id: seeded.id });
  assert.equal(b2.data.reports.length, 4, 'lifetime 2 created 2 brand-new reports instead of replaying lifetime 1 tasks or failing STALE');
  const l2Tasks = await l2.kernel.run({ action: 'taskList', id: seeded.id }, access);
  assert.equal(l2Tasks.tasks.length, 4, 'ledger holds 4 distinct task instances across two lifetimes');
});

test('阶段启动持续失败 halt 带 stageKey：格子标 error(已停止) 而不是旧任务的 no_change，且显式重发保持同一 requestId', async () => {
  const def = validateDefinition(makePbDef());
  const board = { id: 'sf-b1', name: '启动失败台', revision: 5, archived: false, definition: def, data: makeData() };
  const oldDone = { id: 'old-done-task', templateKey: 'step_plan', title: '[阶段:plan] 规划', status: 'completed', proposals: [], runs: [{ status: 'completed' }], createdAt: 1, updatedAt: 1 };
  const startReqIds = [];
  const tasksMock = {
    actions: ['taskStart', 'taskDecide', 'taskCancel'],
    async run(req) {
      if (req.action === 'taskList') return { tasks: [{ ...oldDone, pendingProposals: 0 }] };
      if (req.action === 'taskStart') {
        startReqIds.push(req.requestId);
        throw Object.assign(new Error('simulated persistent receipt conflict'), { code: 'STALE', publicMessage: '该请求 ID 已用于其他操作。' });
      }
      if (req.action === 'taskGet') return { task: oldDone, boardRevision: board.revision };
      if (req.action === 'taskCancel') return { ok: true };
      throw new Error('unexpected tasks action ' + req.action);
    },
  };
  const storeMock = { async run() { return board; } };
  const access = { signal: new AbortController().signal, authorized: () => true };
  const runner = createPlaybookRunner({ store: storeMock, tasks: tasksMock }, { timer: false, pumpThrottleMs: 0 });
  try {
    const command = { action: 'playbookRun', provider: 'fixture', model: 'model-a', id: board.id, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'sf-run' };
    await runner.run(command, access);
    assert.equal(startReqIds.length, 1, 'do not silently retry a rejected revision');
    await runner.run(command, access);
    const s = await runner.run({ action: 'playbookStatus', id: board.id, focusStageKey: 'plan' }, access);
    assert.equal(s.pipelineActive, false);
    assert.equal(s.mode, 'step');
    assert.equal(s.error?.code, 'STALE');
    assert.equal(s.stages.find(x => x.key === 'plan').state, 'error', 'failed start stage shows error(已停止) rather than old no_change');
    assert.equal(s.stages.find(x => x.key === 'plan').canRun, true, 'stage remains manually re-runnable after start failure');
    assert.equal(startReqIds.length, 2);
    assert.equal(startReqIds[0], startReqIds[1], 'retry of the SAME chain step reuses deterministic requestId for idempotency');
  } finally {
    runner.dispose();
  }
});

test('读取提案期间关闭本台开关，内核不再收到有效的自动审批授权', async t => {
  const board = { id: 'b', revision: 1, definition: validateDefinition(makePbDef()), data: makeData() };
  const task = {
    id: 'external', status: 'awaiting_review', pendingProposals: 1,
    proposals: [{ id: 'p', status: 'pending', baseRevision: 1, operations: [{ op: 'update' }] }],
  };
  const reading = Promise.withResolvers(), resume = Promise.withResolvers();
  let writes = 0;
  const tasks = {
    actions: ['taskStart', 'taskDecide'],
    async run(req, access) {
      if (req.action === 'taskList') return { tasks: [task] };
      if (req.action === 'taskGet') {
        reading.resolve();
        await resume.promise;
        return { task, boardRevision: 1 };
      }
      if (access.authorized()) writes++;
      throw Object.assign(new Error('denied'), { code: 'DENIED' });
    },
  };
  const runner = createPlaybookRunner({ store: { run: async () => board }, tasks }, { timer: false });
  t.after(() => runner.dispose());
  const toggle = enabled => runner.run({ action: 'playbookAutoApprove', id: board.id, enabled }, { authorized: () => true });
  const enabling = toggle(true);
  await reading.promise;
  await toggle(false);
  resume.resolve();
  assert.equal((await enabling).autoApprove, false);
  assert.equal(writes, 0);
});

test('本台自动批准选定唯一候选后，另一任务在审批前新增同版提案，两份都须留待人工选择', async t => {
  const h = await createKernelHarness(t, { runTask: pbRunnerScript({ n: 0 }) });
  const { id } = h.board;
  async function propose(requestId) {
    const { task } = await h.run(startRequest(id, 1, { requestId }));
    await waitTask(h, id, task.id, task => task.status === 'awaiting_review');
  }
  await propose('first');
  const tasks = {
    actions: h.kernel.actions,
    async run(request, access) {
      if (request.action === 'taskDecide') await propose('second');
      return h.kernel.run(request, access);
    },
  };
  const runner = createPlaybookRunner({ store: h.store, tasks }, { timer: false });
  t.after(() => runner.dispose());
  const status = await runner.run({ action: 'playbookAutoApprove', id, enabled: true, requestId: 'on' }, h.access);
  assert.equal(status.revision, 1);
  assert.equal(status.autoApprove, false);
  assert.deepEqual((await h.run({ action: 'taskList', id })).tasks.map(task => task.pendingProposals), [1, 1]);
});

test('自动批准首次执行失败要保留停因，托管失败后本台开关也不能在下次轮询重试', async t => {
  const board = { id: 'b1', revision: 1, definition: validateDefinition(makePbDef()), data: makeData() };
  const access = { authorized: () => true };
  for (const mode of ['step', 'auto']) {
    let attempts = 0;
    let ready = mode === 'step';
    const task = {
      id: 't1', title: '规划', templateKey: 'step_plan', stage: { key: 'plan', definition: requestDigest(board.definition), chainId: 'c1' }, status: 'awaiting_review', pendingProposals: 1, currentBasePending: 1,
      proposals: [{ id: 'p1', status: 'pending', baseRevision: 1, operations: [{ op: 'create' }] }],
    };
    const tasks = {
      actions: ['taskStart', 'taskDecide'],
      async run(req) {
        if (req.action === 'taskList') return { tasks: ready ? [task] : [] };
        if (req.action === 'taskStart') {
          task.stage = req.stage;
          ready = true;
          return { task };
        }
        if (req.action === 'taskGet') return { task, boardRevision: 1 };
        assert.equal(req.action, 'taskDecide');
        attempts++;
        throw Object.assign(new Error('审批已满'), { code: 'CAPACITY' });
      },
    };
    const runner = createPlaybookRunner({ store: { run: async () => board }, tasks }, { timer: false, pumpThrottleMs: 0 });
    t.after(() => runner.dispose());
    const run = (action, args) => runner.run({ action, id: board.id, ...args }, access);
    let status = await run('playbookAutoApprove', { enabled: true });
    if (mode === 'auto') {
      assert.equal(status.autoApprove, true);
      await run('playbookRun', { stageKey: 'plan', mode, provider: 'fixture', model: 'model-a', requestId: 'auto' });
      await runner.tick(board.id);
      status = await run('playbookStatus');
    }
    assert.equal(status.autoApprove, false);
    assert.match(status.notice, /CAPACITY/);
    assert.equal((await run('playbookStatus')).stages[0].pendingProposals, 1);
    assert.equal(attempts, 1);
  }
});

test('pickBatchProposals 纯函数：同基线须选一份、非当前版本进 stale、非 pending 忽略', () => {
  const list = [
    { id: 'p_old_same', status: 'pending', baseRevision: 5, createdAt: 100 },
    { id: 'p_new_same', status: 'pending', baseRevision: 5, createdAt: 200 },
    { id: 'p_stale_other', status: 'pending', baseRevision: 3, createdAt: 50 },
    { id: 'p_done', status: 'committed', baseRevision: 5, createdAt: 120 },
  ];
  const b1 = pickBatchProposals(list, 5);
  assert.equal(b1.chosen, null);
  assert.equal(b1.choiceRequired, true);
  assert.deepEqual(b1.stale.map(p => p.id), ['p_stale_other']);
  const b2 = pickBatchProposals(list, 6);
  assert.equal(b2.chosen, null);
  assert.equal(b2.choiceRequired, false);
  assert.equal(b2.stale.length, 3);
});

test('auto 同一运行模型连提两份提案：暂停托管，保留两份并等待用户显式选择', async t => {
  const runner = scriptRunner(async ({ call, options }) => {
    if (options.prompt.includes('依据参考资料与目标合同制定规划')) {
      const s1 = await call('proposal_stage', { summary: '先交的简版', operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-OLD', contract_code: 'C-1', summary: '简版', content: '仅一条旧稿' } }] });
      assert.equal(s1.ok, true);
      const s2 = await call('proposal_stage', { summary: '完整替代提案', operations: [
        { op: 'create', table: 'reports', fields: { report_code: 'R-NEW', contract_code: 'C-1', summary: '完整版', content: '完整正文' } },
        { op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' },
      ] });
      assert.equal(s2.ok, true);
      return '已提交完整替代提案';
    }
    const st = await call('proposal_stage', { summary: '下游报告', operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-DOWN', contract_code: 'C-1', summary: '下游', content: '下游正文' } }] });
    assert.equal(st.ok, true);
    return 'downstream done';
  });
  const h = await runPbHost(t, { runTask: runner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'plan', mode: 'auto', consent: true, requestId: 'multi-prop-auto-1' }, peer);
  const snap = await until(() => tickStatus(h, peer), s => s.pipelineActive === false, { timeout: 10000 });
  assert.equal(snap.error.code, 'CHOICE_REQUIRED');
  assert.equal(snap.mode, 'step');
  const id = h.board.id;
  const stage = snap.stages[0];
  const ids = stage.pendingItems.map(p => p.proposalId);
  assert.equal(ids.length, 2);
  const command = { action: 'playbookDecide', id, taskId: stage.taskId, stageKey: stage.key, expectedRevision: 1, decision: 'approve' };
  const batch = await h.run({ ...command, proposalIds: ids, requestId: 'both' }, peer);
  assert.equal(batch.lastAction.approvedCount, 0);
  assert.equal((await h.run({ action: 'get', id }, peer)).revision, 1);
  assert.equal((await h.run({ action: 'taskList', id }, peer)).tasks.length, 1);
  const one = await h.run({ ...command, proposalId: ids[1], requestId: 'one' }, peer);
  assert.equal(one.lastAction.approvedCount, 1);
  const board = await h.run({ action: 'get', id }, peer);
  assert.deepEqual(board.data.reports.map(r => r.report_code), ['R-NEW']);
  assert.equal(board.data.contracts[0].risk_level, '中');
  const { task } = await h.run({ action: 'taskGet', id, taskId: stage.taskId }, peer);
  assert.deepEqual(task.proposals.map(p => p.status), ['pending', 'committed']);
});

test('手动 playbookDecide 点批准旧基线提案：走内核关闭为 stale、阶段解锁可重跑，不再留 pending 死锁', async t => {
  const h = await runPbHost(t);
  const peer = new AbortController().signal;
  const r1 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 'stale-manual-run' }, peer);
  const taskId = r1.lastAction.taskId;
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId }, peer), d => d.task.proposals.some(p => p.status === 'pending') && !['queued', 'running'].includes(d.task.status), { timeout: 8000 });
  await h.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'stale-ext-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '外部先行修改推进版本' }],
  }, peer);
  const sBefore = await h.run({ action: 'playbookStatus', id: h.board.id, focusStageKey: 'plan' }, peer);
  assert.notEqual(sBefore.stages[0].state, 'needs_review');
  assert.equal(sBefore.stages[0].canRun, true, `stale-only pending proposals must NOT block fresh stage run: ${JSON.stringify(sBefore.stages[0])}`);
  assert.equal(sBefore.stages[0].stalePendingCount, 1);
  const propId = (await h.run({ action: 'taskGet', id: h.board.id, taskId }, peer)).task.proposals.find(p => p.status === 'pending').id;

  const dec = await h.run({ action: 'playbookDecide', id: h.board.id, stageKey: 'plan', proposalId: propId, decision: 'approve', continueNext: false, requestId: 'stale-manual-approve-1' }, peer);
  assert.equal(dec.lastAction.approvedCount, 0, 'stale proposal never written to board');
  assert.equal(dec.lastAction.outcome, 'stale_closed', JSON.stringify(dec.lastAction));
  assert.equal(dec.lastAction.staleClosedCount, 1);
  assert.ok(dec.lastAction.message.includes('已关闭') && dec.lastAction.message.includes('已解锁'), dec.lastAction.message);
  assert.equal(dec.stages[0].pendingProposals, 0, 'stage pending count cleared');
  assert.equal(dec.stages[0].canRun, true, 'stage unlocked for re-run after stale close');

  const dTask = await h.run({ action: 'taskGet', id: h.board.id, taskId }, peer);
  assert.equal(dTask.task.proposals[0].status, 'stale', 'kernel marked proposal stale, not left pending');
  const bAfter = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(bAfter.data.reports.length, 0, 'no stale diff written');
  assert.equal(bAfter.revision, 2, 'board revision unchanged by stale close');

  const reRun = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'plan', mode: 'step', consent: true, requestId: 'stale-manual-rerun' }, peer);
  assert.equal(reRun.lastAction.outcome, 'started', 'user can re-run stage immediately after stale close');
});

test('旧版本残留 pending 提案未处理时直接 playbookRun：不被 needs_review 拦截而是立即发起新任务', async t => {
  const h = await runPbHost(t);
  const peer = new AbortController().signal;
  const r1 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 'stale-block-run-1' }, peer);
  assert.equal(r1.lastAction.outcome, 'started');
  const taskId1 = r1.lastAction.taskId;
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId: taskId1 }, peer), d => d.task.proposals.some(p => p.status === 'pending') && !['queued', 'running'].includes(d.task.status), { timeout: 8000 });
  await h.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'stale-block-ext-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '外部改版本令旧提案失效但仍 pending' }],
  }, peer);
  const midTask = await h.run({ action: 'taskGet', id: h.board.id, taskId: taskId1 }, peer);
  assert.ok(midTask.task.proposals.some(p => p.status === 'pending' && p.baseRevision === 1), 'old proposal still pending on old base');

  const r2 = await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'plan', mode: 'step', consent: true, requestId: 'stale-block-run-2' }, peer);
  assert.equal(r2.lastAction.outcome, 'started', `must start new task instead of needs_review: ${JSON.stringify(r2.lastAction)}`);
  assert.ok(r2.lastAction.taskId && r2.lastAction.taskId !== taskId1, 'fresh task instance created');
});

test('playbookAutoApprove 开关：wire 严格校验、默认关保持人工、开启后手动步进也自动批 CRUD 且不自动跳阶段、关闭恢复手动', async t => {
  assert.throws(() => parse({ action: 'playbookAutoApprove', id: 'b1', enabled: 'yes', requestId: 'r1' }), err => err.code === 'INVALID');
  assert.throws(() => parse({ action: 'playbookAutoApprove', id: 'b1', enabled: true, requestId: 'r1', extra: 1 }), err => err.code === 'INVALID');
  assert.equal(parse({ action: 'playbookAutoApprove', id: 'b1', enabled: true, requestId: 'r1' }).enabled, true);
  assert.ok(STUDIO_WRITE_ACTIONS.includes('playbookAutoApprove'));

  const h = await runPbHost(t, { playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  const s0 = await h.run({ action: 'playbookStatus', id: h.board.id }, peer);
  assert.equal(s0.autoApprove, false, 'autoApprove defaults to false');

  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, expectedRevision: 1, stageKey: 'plan', mode: 'step', consent: true, requestId: 'aa-step-1' }, peer);
  await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages[0].state === 'needs_review', { timeout: 8000 });
  const sStillManual = await h.run({ action: 'playbookStatus', id: h.board.id }, peer);
  assert.equal(sStillManual.stages[0].pendingProposals, 1, 'default off: status polls do not auto-approve');

  const onRes = await h.run({ action: 'playbookAutoApprove', id: h.board.id, enabled: true, requestId: 'aa-toggle-on' }, peer);
  assert.equal(onRes.autoApprove, true);
  assert.equal(onRes.pipelineActive, false, 'autoApprove alone does not start auto pipeline');
  assert.equal(onRes.mode, 'step');
  assert.equal(onRes.stages[0].pendingProposals, 0, 'enabling autoApprove immediately commits existing pending CRUD proposal');
  const b1 = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(b1.data.reports.length, 1, 'proposal committed by autoApprove');
  assert.equal((await h.run({ action: 'taskList', id: h.board.id }, peer)).tasks.length, 1, 'autoApprove does NOT chain into next stage');

  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'plan', mode: 'step', consent: true, requestId: 'aa-step-2' }, peer);
  await until(() => tickStatus(h, peer), s => s.stages[0].pendingProposals === 0 && s.stages[0].taskStatus === 'completed', { timeout: 8000 });
  const b2 = await h.run({ action: 'get', id: h.board.id }, peer);
  assert.equal(b2.data.reports.length, 2, 'subsequent manual stage run auto-approved by pump during status polls');

  const offRes = await h.run({ action: 'playbookAutoApprove', id: h.board.id, enabled: false, requestId: 'aa-toggle-off' }, peer);
  assert.equal(offRes.autoApprove, false);
  await h.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: h.board.id, stageKey: 'plan', mode: 'step', consent: true, requestId: 'aa-step-3' }, peer);
  await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.stages[0].state === 'needs_review', { timeout: 8000 });
  await h.run({ action: 'playbookStatus', id: h.board.id }, peer);
  const sAfterOff = await h.run({ action: 'playbookStatus', id: h.board.id }, peer);
  assert.equal(sAfterOff.stages[0].pendingProposals, 1, 'after turning autoApprove off new proposals remain manual');
});
