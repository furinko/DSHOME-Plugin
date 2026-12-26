import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleDefinition, boardA, createHostHarness, scriptRunner, until, seedBoard } from '../studio-execution/task-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { taskMemory } from '../studio-execution/task-fixtures.mjs';
import { resolveStageInputs, nextStageKey, stageDefinitionsFor, createPlaybookRunner } from '../../src/dshome/platform/studio/host/playbook.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { STUDIO_WRITE_ACTIONS } from '../../src/dshome/platform/studio/store/resolve.mjs';

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('withTimeout: ' + label)), ms); }),
  ]).finally(() => clearTimeout(timer));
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
  assert.ok(parse({ action: 'playbookDecide', id: 'b1', expectedRevision: 1, stageKey: 'plan', decision: 'approve', continueNext: true, requestId: 'r1' }).continueNext);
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
  assert.deepEqual(rNoSel.inputs[1].rowIds, ['a', 'b', 'c'], 'unselected multiple input takes up to 8 table rows');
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
    action: 'playbookDecide', id: h.board.id, expectedRevision: 1, stageKey: 'plan',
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
  await until(() => h.run({ action: 'taskGet', id: h.board.id, taskId }, peer), d => d.task.proposals.some(p => p.status === 'pending'));

  const dec = await h.run({ action: 'playbookDecide', id: h.board.id, expectedRevision: 1, stageKey: 'plan', decision: 'approve', continueNext: true, requestId: 'early-d' }, peer);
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
    () => h.run({ action: 'playbookStatus', id: h.board.id, focusStageKey: 'plan' }, peer),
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
    () => h.run({ action: 'playbookStatus', id: h.board.id }, peer),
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

test('auto 模型失败即停 & next 循环受单轮阶段步数上限收口', async t => {
  const hFail = await runPbHost(t, {
    runTask: scriptRunner(async () => { throw Object.assign(new Error('model boom'), { code: 'AGENT_FAILED' }); }),
    playbookOpts: { timer: false, pumpThrottleMs: 0 },
  });
  const peer = new AbortController().signal;
  await hFail.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hFail.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'fail-run' }, peer);
  const fSnap = await until(() => hFail.run({ action: 'playbookStatus', id: hFail.board.id }, peer), s => s.pipelineActive === false, { timeout: 8000 });
  assert.equal(fSnap.mode, 'step');
  assert.equal(fSnap.stages[0].state, 'error');
  assert.ok(fSnap.error && fSnap.stages.every(s => s.state !== 'running'));

  const cycDef = makePbDef();
  cycDef.playbook.stages[0].next = 'report';
  cycDef.playbook.stages[1].next = 'plan';
  const hCyc = await runPbHost(t, { definition: cycDef, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  await hCyc.run({ action: 'playbookRun', provider: 'fixture', model: 'model-a', id: hCyc.board.id, mode: 'auto', stageKey: 'plan', consent: true, requestId: 'cyc-run' }, peer);
  const cycSnap = await until(() => hCyc.run({ action: 'playbookStatus', id: hCyc.board.id }, peer), s => s.error?.code === 'LOOP_GUARD' || s.pipelineActive === false, { timeout: 15000 });
  assert.equal(cycSnap.error?.code, 'LOOP_GUARD', JSON.stringify(cycSnap));
  assert.equal(cycSnap.pipelineActive, false);
  assert.equal(cycSnap.mode, 'step');
  const listCyc = await hCyc.run({ action: 'taskList', id: hCyc.board.id }, peer);
  assert.ok(listCyc.tasks.length <= 5, `cycle bounded to <=5 tasks, got ${listCyc.tasks.length}`);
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
  assert.deepEqual(noSel.inputs, [{ key: 'target', rowIds: ['c1'] }], 'optional input omitted when user did not select rows');
  assert.equal(noSel.skipped.some(s => s.key === 'ref' && s.optional), true);
  const withSel = resolveStageInputs({ board, template, stage: { label: 'S' }, selected: { ch: ['c2'] } });
  assert.ok(withSel.inputs.some(i => i.key === 'ref' && i.rowIds[0] === 'c2'), 'selected rows on optional input are included');
});

test('auto 托管遇到 0 落表提案的 completed 阶段（模型判断目标已存在跳过）标 no_change 暂停推进且不跑下游', async t => {
  const skipRunner = scriptRunner(async () => '核对后确认第 1 章已存在正文，按规则不重复新建，未提交提案');
  const h = await runPbHost(t, { runTask: skipRunner, playbookOpts: { timer: false, pumpThrottleMs: 0 } });
  const peer = new AbortController().signal;
  await h.run({ action: 'playbookRun', id: h.board.id, stageKey: 'plan', mode: 'auto', provider: 'fixture', model: 'model-a', consent: true, requestId: 'nc-auto-1' }, peer);
  const snap = await until(() => h.run({ action: 'playbookStatus', id: h.board.id }, peer), s => s.pipelineActive === false, { timeout: 8000 });
  assert.equal(snap.mode, 'step');
  assert.equal(snap.stages[0].state, 'no_change', JSON.stringify(snap.stages[0]));
  assert.equal(snap.stages[0].taskStatus, 'completed');
  assert.equal(snap.stages[0].canRun, true, 'user can still manually re-run or adjust after reviewing');
  assert.ok(snap.notice.includes('未产生落表提案') && snap.notice.includes('已存在'), snap.notice);
  const list = await h.run({ action: 'taskList', id: h.board.id }, peer);
  assert.equal(list.tasks.length, 1, 'downstream stage must NOT be started when upstream produced no commits');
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
  await h.run({ action: 'taskStart', id: h.board.id, expectedRevision: 1, requestId: 'q-t2', templateKey: 'step_report', title: '[阶段:report] 撰写报告', provider: 'fixture', model: 'model-a', consent: true, inputs: [{ key: 'contract_ref', rowIds: ['c1'] }] }, peer);
  const s = await h.run({ action: 'playbookStatus', id: h.board.id, focusStageKey: 'report' }, peer);
  const rs = s.stages.find(x => x.key === 'report');
  assert.equal(rs.taskStatus, 'queued');
  assert.equal(rs.state, 'queued');
  assert.equal(rs.canRun, false);
  assert.ok(String(rs.runDisabledReason).includes('排队'));
  releaseGate();
});
