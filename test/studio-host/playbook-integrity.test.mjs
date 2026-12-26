import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boardA, createHostHarness, sampleDefinition, loseAcknowledgement, startRequest, scriptRunner,
  until, waitingRunner,
} from '../studio-execution/task-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';

const review = { key: 'review', label: 'Review', taskKey: 'review_contract' };
const stock = { key: 'stock', label: 'Inventory', taskKey: 'plan_restock' };

function definition(...stages) {
  const def = sampleDefinition();
  def.extensions.push({ key: 'playbook', version: 1 });
  def.playbook = { stages };
  return def;
}

function allowStale(err) {
  if (!['STALE', 'NOT_FOUND'].includes(err.code)) throw err;
}

const reportRunner = (...counts) => scriptRunner(async ({ call }) => {
  for (let n = counts.shift() ?? 1; n > 0; n--) {
    const fields = { report_code: 'R-' + n, contract_code: 'C-1', summary: 'OK', content: 'OK' };
    const staged = await call('proposal_stage', { summary: 'Review', operations: [{ op: 'create', table: 'reports', fields }] });
    assert.equal(staged.ok, true, JSON.stringify(staged));
  }
  return 'OK';
});

async function board(t, options = {}) {
  const { host, board, facility } = await createHostHarness(t, {
    definition: definition(review), playbook: { timer: false, pumpThrottleMs: 0 }, ...options,
  });
  const { id } = board;
  const peer = new AbortController().signal;
  const run = (action, args = {}, caller = peer) => host.run({ action, id, ...args }, undefined, caller);
  const play = (args = {}) => run('playbookRun', {
    mode: 'step', provider: 'fixture', model: 'model-a', consent: true, expectedRevision: 1, requestId: 'start', ...args,
  });
  const status = () => run('playbookStatus');
  const toggle = () => run('playbookAutoApprove', { enabled: true, requestId: 'toggle' });
  const tasks = async () => (await run('taskList')).tasks;
  const wait = (taskId, state) => until(() => run('taskGet', { taskId }), r => r.task.status === state);
  async function propose(args) {
    const { lastAction } = await play(args);
    assert.equal(lastAction.outcome, 'started');
    return (await wait(lastAction.taskId, 'awaiting_review')).task;
  }
  return { id, host, facility, peer, run, play, status, toggle, tasks, wait, propose };
}

test('C2 对照 · 同一 taskStart 原样重放只创建一个实例', async t => {
  const h = await board(t);
  const req = startRequest(h.id, 1);
  await h.run('taskStart', req);
  await h.run('taskStart', req);
  assert.equal((await h.tasks()).length, 1);
});

test('P1 流程不能仅凭显示标题认领并自动批准其他模板的普通任务', async t => {
  const h = await board(t, { definition: definition(stock), runTask: reportRunner() });
  const { task } = await h.run('taskStart', startRequest(h.id, 1, { title: '[阶段:stock] Inventory' }));
  await h.wait(task.id, 'awaiting_review');
  const result = await h.play({ mode: 'auto', stageKey: stock.key });
  assert.equal(result.autoApprove, false);
  const original = await h.run('taskGet', { taskId: task.id });
  assert.equal(original.task.proposals[0].status, 'pending');
  assert.equal((await h.run('get')).data.reports.length, 0);
});

test('P2 旧界面批量批准不能命中新任务，即使工作台版本没变', async t => {
  const h = await board(t, { runTask: reportRunner() });
  const first = await h.propose();
  const old = (await h.status()).stages[0];
  await h.run('playbookDecide', {
    stageKey: old.key, proposalId: first.proposals[0].id, decision: 'reject', requestId: 'other-window',
  });
  const next = await h.propose({ requestId: 'another' });
  assert.notEqual(first.id, next.id);
  assert.equal((await h.run('get')).revision, 1);
  const approve = { stageKey: old.key, expectedRevision: 1, decision: 'approve', requestId: 'old-window' };
  await assert.rejects(h.run('playbookDecide', approve), { code: 'STALE' });
  const proposalIds = old.pendingItems.map(p => p.proposalId);
  await assert.rejects(h.run('playbookDecide', { ...approve, taskId: old.taskId, proposalIds }), { code: 'STALE' });
  const changed = await h.run('playbookDecide', { ...approve, taskId: next.id, proposalIds });
  assert.equal(changed.lastAction.approvedCount, 0);
  assert.equal((await h.run('get')).revision, 1);
  const current = await h.run('taskGet', { taskId: next.id });
  assert.equal(current.task.proposals[0].status, 'pending');
});

test('P3 两个并发步进请求至多产生一份在途阶段任务', async t => {
  const h = await board(t, { runTask: waitingRunner(() => {}) });
  await Promise.all([h.play(), h.play({ requestId: 'second' })]);
  assert.equal((await h.tasks()).length, 1);
});

test('P4 无落表的托管流程已结束，原样重发请求不能再次启动模型', async t => {
  const h = await board(t);
  await h.play({ mode: 'auto' });
  await until(h.tasks, list => list[0]?.status === 'completed');
  assert.equal((await h.status()).pipelineActive, false);
  const replay = await h.play({ mode: 'auto' });
  assert.equal(replay.lastAction.outcome, 'replayed');
  assert.equal(replay.pipelineActive, false);
  assert.equal((await h.tasks()).length, 1);
});

test('P5 显式指定的目标已不存在，暂停补选，不能切到另一行', async t => {
  const h = await board(t);
  await h.play({ selected: { contracts: ['deleted'] } }).catch(allowStale);
  assert.equal((await h.tasks()).length, 0);
});

async function definitionChange(t, change) {
  const third = { ...review, key: 'third', label: 'Third' };
  const h = await board(t, { definition: definition(review, stock, third) });
  await h.play({ mode: 'auto' });
  await until(h.tasks, list => list[0]?.status === 'completed');
  const store = createStore(h.facility);
  const updated = structuredClone(definition(review, stock, third));
  change(updated);
  try {
    await store.run({ action: 'revise', id: h.id, expectedRevision: 1, requestId: 'revise', draft: { definition: updated, data: {} } });
  } finally { await store.close(); }
  await h.host.playbookTick(h.id);
  assert.equal((await h.status()).error?.code, 'STALE');
  assert.equal((await h.tasks()).length, 1);
  assert.equal((await h.status()).pipelineActive, false);
}

test('P6 运行中同键改写下一跳，应暂停等待重新确认', t =>
  definitionChange(t, def => { def.playbook.stages[0].next = 'third'; }));

for (const [part, change] of [
  ['回环次数', def => { def.playbook.stages[0].loop = { maxVisits: 2 }; }],
  ['角色指令', def => { def.execution.roles[0].instructions = '按变更后的指令审阅'; }],
  ['授权范围', def => { def.execution.roles[0].grants.propose.update[0].fields.pop(); }],
  ['模板输入', def => { def.execution.tasks[0].inputs[0].multiple = true; }],
  ['表结构', def => { def.tables[0].fields[1].readonly = true; }],
]) test(`同键修改${part}后不得沿用原托管授权`, t => definitionChange(t, change));

test('P7 另一连接的过期请求不能转移已开启的自动审批归属', async t => {
  const h = await board(t);
  await h.toggle();
  const other = new AbortController().signal;
  await assert.rejects(h.run('playbookRun', {
    mode: 'step', consent: true, expectedRevision: 2, requestId: 'stale',
  }, other), { code: 'STALE' });
  h.host.revoke(h.peer);
  assert.equal((await h.run('playbookStatus', {}, other)).autoApprove, false);
});

test('P8 阶段仍有结果不明的提案时，显示待对账并暂停重新运行', async t => {
  const h = await board(t, { runTask: reportRunner() });
  const task = await h.propose();
  h.facility.hooks.afterPut = loseAcknowledgement;
  await assert.rejects(h.run('taskDecide', {
    proposalId: task.proposals[0].id, decision: 'approve', expectedRevision: 1, requestId: 'once',
  }), { code: 'UNCERTAIN' });
  delete h.facility.hooks.afterPut;
  const previous = await h.run('taskGet', { taskId: task.id });
  assert.equal(previous.task.proposals[0].status, 'uncertain');
  assert.equal((await h.run('get')).revision, 2);
  const ui = (await h.status()).stages[0];
  await h.play({ requestId: 'again', expectedRevision: 2 }).catch(err => {
    if (err.code !== 'UNCERTAIN') throw err;
  });
  assert.equal(ui.state, 'needs_reconcile');
  assert.match(ui.runDisabledReason, /核对/);
  assert.deepEqual([ui.canRun, (await h.tasks()).length], [false, 1]);
  await h.play({ mode: 'auto', requestId: 'again-auto', expectedRevision: 2 }).catch(err => {
    if (err.code !== 'UNCERTAIN') throw err;
  });
  assert.equal((await h.tasks()).length, 1);
  const settled = await h.run('taskDecide', {
    proposalId: task.proposals[0].id, decision: 'reconcile', expectedRevision: 2, requestId: 'check',
  });
  assert.equal(settled.outcome, 'committed');
  assert.equal((await h.status()).stages[0].canRun, true);
});

const archive = { value: true, requestId: 'archive', expectedRevision: 1 };

test('L1 过期归档失败应保留运行中的任务和自动审批设置', async t => {
  const h = await board(t, { runTask: waitingRunner(() => {}) });
  const start = await h.play();
  await h.wait(start.lastAction.taskId, 'running');
  await h.toggle();
  await assert.rejects(h.run('archive', { ...archive, expectedRevision: 2 }), { code: 'STALE' });
  assert.equal((await h.run('get')).archived, false);
  assert.deepEqual([(await h.tasks())[0].status, (await h.status()).autoApprove], ['running', true]);
});

test('L2 归档后恢复并启动新任务，旧回执重放不能暂停新任务', async t => {
  const h = await board(t, { runTask: waitingRunner(() => {}) });
  await h.run('archive', archive);
  await h.run('archive', { value: false, requestId: 'restore', expectedRevision: 2 });
  const start = await h.play({ expectedRevision: 3 });
  await h.wait(start.lastAction.taskId, 'running');
  assert.equal((await h.run('archive', archive)).revision, 2);
  assert.equal((await h.run('get')).revision, 3);
  assert.equal((await h.tasks())[0].status, 'running');
});

test('L3 清理中断时，删除回执不能把残留的台账和草稿标为完成', async t => {
  const h = await board(t, { runTask: scriptRunner(async ({ call }) => {
    const out = await call('draft_write', { action: 'create', kind: 'text', title: 'Synthetic', text: 'Draft' });
    assert.equal(out.ok, true);
    return 'OK';
  }) });
  const { task } = await h.run('taskStart', startRequest(h.id, 1));
  await h.wait(task.id, 'completed');
  h.facility.hooks.beforeDelete = name => { if (name === 'dshome_tasks') throw Error('simulated cleanup failure'); };
  const command = { requestId: 'purge', expectedRevision: 1, confirm: true };
  await h.run('purge', command).catch(err => assert.ok(['UNAVAILABLE', 'UNCERTAIN'].includes(err.code)));
  const receipt = await h.host.run({ action: 'receipt', requestId: command.requestId }, undefined, h.peer);
  const ledgers = h.facility.domains.get('dshome_tasks');
  const blobs = h.facility.domains.get('dshome_task_drafts');
  const observed = [receipt.cleanup, ledgers.has(h.id), blobs.size];
  delete h.facility.hooks.beforeDelete;
  await h.run('purge', command);
  assert.deepEqual([ledgers.has(h.id), blobs.size], [false, 0]);
  assert.deepEqual(observed, ['pending', true, 1]);
});

test('M1 16 阶段在 0、4、8 份待审时查询都只打开一次目录、分块和任务域', async t => {
  const stages = Array.from({ length: 16 }, (_, i) => ({ ...review, key: 'review' + i }));
  const h = await board(t, { definition: definition(...stages), runTask: reportRunner() });
  const open = h.facility.open.bind(h.facility);
  let staged = 0;
  for (const pending of [0, 4, 8]) {
    while (staged < pending) {
      const { key } = stages[staged++];
      await h.propose({ stageKey: key, requestId: 'start-' + key });
    }
    const counts = {};
    h.facility.open = spec => {
      counts[spec.name] = (counts[spec.name] ?? 0) + 1;
      return open(spec);
    };
    const result = await h.status();
    h.facility.open = open;
    assert.equal(result.stages.filter(s => s.state === 'needs_review').length, pending);
    const previews = result.stages.flatMap(s => s.pendingItems);
    assert.equal(previews.length, pending);
    assert.ok(previews.every(p => p.summary === 'Review' && p.creates === 1 && !('operations' in p)));
    assert.deepEqual(counts, { dshome_studio: 1, dshome_studio_pages: 1, dshome_tasks: 1 });
  }
});

test('两阶段同时步进只占一个运行位，普通同名任务不随阶段停止', async t => {
  const h = await board(t, { definition: definition(review, { ...review, key: 'second' }), runTask: waitingRunner(() => {}) });
  const normal = await h.run('taskStart', startRequest(h.id, 1, { requestId: 'normal', title: '[阶段:review] Review' }));
  const results = await Promise.all([h.play(), h.play({ requestId: 'next', stageKey: 'second' })]);
  assert.deepEqual(results.map(r => r.lastAction.outcome).sort(), ['already_running', 'started']);
  const tasks = await h.tasks();
  assert.equal(tasks.filter(task => task.stage).length, 1);
  await h.run('playbookStop', { requestId: 'stop' });
  const stopped = await h.tasks();
  assert.equal(stopped.find(x => x.stage).status, 'cancelled');
  assert.equal(stopped.find(x => x.id === normal.task.id).status, 'running');
});

test('托管启动回执跨重开仍有效，同号异参拒绝，显式新一轮才启动新任务', async t => {
  const h = await board(t);
  const command = { action: 'playbookRun', id: h.id, mode: 'auto', consent: true, requestId: 'once',
    provider: 'fixture', model: 'model-a', expectedRevision: 1 };
  const first = await h.host.run(command, undefined, h.peer);
  await h.wait(first.lastAction.taskId, 'completed');
  await h.host.dispose();
  const reopened = await createHostHarness(t, { facility: h.facility, execution: { noBoard: true }, playbook: { timer: false } });
  const replay = await reopened.run(command, h.peer);
  assert.equal(replay.pipelineActive, false);
  assert.equal(replay.lastAction.taskId, first.lastAction.taskId);
  assert.equal(replay.lastAction.outcome, 'replayed');
  await assert.rejects(reopened.run({ ...command, mode: 'step' }, h.peer), { code: 'STALE' });
  const next = await reopened.run({ ...command, requestId: 'new' }, h.peer);
  assert.notEqual(next.lastAction.taskId, first.lastAction.taskId);
  const tasks = await reopened.run({ action: 'taskList', id: h.id }, h.peer);
  assert.equal(new Set(tasks.tasks.map(t => t.stage.chainId)).size, 2);
});

test('运行前 RPC 取消不会留下可在下一次调度启动的托管授权', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await board(t, { execution: { authorizeModel: async () => { entered.resolve(); await release.promise; } } });
  await h.toggle();
  const rpc = new AbortController();
  const call = h.host.run({ action: 'playbookRun', id: h.id, stageKey: 'review', requestId: 'cancel',
    provider: 'fixture', model: 'model-a', mode: 'auto', consent: true }, rpc.signal, h.peer);
  await entered.promise;
  assert.equal((await h.status()).pipelineActive, false);
  rpc.abort();
  release.resolve();
  await assert.rejects(call, err => ['CANCELLED', 'DENIED', 'UNCERTAIN'].includes(err.code));
  await h.host.playbookTick(h.id);
  const status = await h.status();
  assert.equal(status.pipelineActive, false);
  assert.equal(status.autoApprove, true);
  assert.equal((await h.tasks()).length, 0);
});

test('开关与停止命令的延迟重放不能覆盖新授权，也不能取消新一轮任务', async t => {
  const h = await board(t, { runTask: waitingRunner(() => {}) });
  await h.toggle();
  await h.run('playbookAutoApprove', { requestId: 'off', enabled: false });
  assert.equal((await h.toggle()).autoApprove, false);
  await h.play();
  await h.run('playbookStop', { requestId: 'stop' });
  const second = await h.play({ requestId: 'other' });
  await h.wait(second.lastAction.taskId, 'running');
  await h.run('playbookStop', { requestId: 'stop' });
  assert.equal((await h.tasks()).at(-1).status, 'running');
});

test('状态查询仅读取，手动产生的同模板提案不能被下一轮托管认领', async t => {
  const h = await board(t, { runTask: reportRunner() });
  const task = await h.propose();
  const follow = await h.play({ mode: 'auto', requestId: 'new-round' });
  assert.equal(follow.lastAction.outcome, 'needs_review');
  assert.equal(follow.pipelineActive, false);
  await h.host.playbookTick(h.id);
  assert.equal((await h.status()).stages[0].taskId, task.id);
  assert.equal((await h.run('get')).revision, 1);
  assert.equal((await h.tasks()).length, 1);
});

test('仅查看不会自动审批，关闭面板后 Host 定时器仍独立接力', async t => {
  const paused = await board(t, { runTask: reportRunner() });
  const start = await paused.play({ mode: 'auto' });
  await paused.wait(start.lastAction.taskId, 'awaiting_review');
  for (let i = 0; i < 3; i++) assert.equal((await paused.status()).revision, 1);
  await paused.host.playbookTick(paused.id);
  assert.equal((await paused.run('get')).revision, 2);

  const h = await board(t, { definition: definition(review, { ...review, key: 'next' }),
    playbook: { pollMs: 100, pumpThrottleMs: 0 } });
  await h.play({ mode: 'auto' });
  const list = await until(h.tasks, tasks => tasks.length === 2 && tasks.every(s => s.status === 'completed'));
  assert.deepEqual(list.map(s => s.stage.key), ['review', 'next']);
  assert.equal((await h.status()).pipelineActive, false);
});

test('重新选行时预览、单步与批准后接力使用同一目标，丢失时停住', async t => {
  for (const target of ['c1', 'gone']) {
    const data = boardA();
    data.contracts.push({ ...data.contracts[0], _id: 'c2', code: 'C-2', title: '另一份合同' });
    const h = await board(t, { data, definition: definition(review, { ...review, key: 'next' }), runTask: reportRunner() });
    const first = await h.status();
    assert.equal(first.stages[0].canRun, false);
    assert.match(first.stages[0].runDisabledReason, /C-1、C-2/);
    const task = await h.propose({ selected: { contracts: ['c2'] } });
    const selected = { contracts: [target] };
    const preview = (await h.run('playbookStatus', { selected })).stages[1];
    if (target === 'c1') assert.deepEqual(preview.inputPreview[0].labels, ['C-1']);
    else assert.equal(preview.canRun, false);
    const out = await h.run('playbookDecide', { expectedRevision: 1, requestId: 'decide', decision: 'approve',
      taskId: task.id, stageKey: 'review', continueNext: true, selected, proposalId: task.proposals[0].id });
    if (target === 'c1') {
      const next = await h.run('taskGet', { taskId: out.lastAction.next.taskId });
      assert.deepEqual(next.task.inputs[0].rowIds, [target]);
    } else {
      assert.equal(out.lastAction.next.outcome, 'needs_input');
      assert.equal((await h.tasks()).length, 1);
    }
  }
});

test('授权只属于发起时的运行，人工暂停再恢复后不沿用托管权限', async t => {
  let count = 0;
  const h = await board(t, { runTask: (...args) => (++count === 1 ? waitingRunner() : reportRunner())(...args) });
  const start = await h.play({ mode: 'auto' });
  const taskId = start.lastAction.taskId;
  const first = await h.wait(taskId, 'running');
  await h.run('taskPause', { taskId, requestId: 'pause' });
  await h.run('taskResume', { taskId, expectedRevision: 1, requestId: 'resume' });
  const second = await h.wait(taskId, 'awaiting_review');
  assert.notEqual(first.task.currentRunId, second.task.currentRunId);
  await h.host.playbookTick(h.id);
  const snap = await h.status();
  assert.equal(snap.pipelineActive, false);
  assert.equal(snap.stages[0].state, 'needs_review');
  assert.equal(snap.revision, 1);
});

test('手动恢复较早的阶段任务后，待审任务优先于后续已完成的任务', async t => {
  let count = 0;
  const h = await board(t, {
    runTask: (...args) => (++count < 3 ? scriptRunner(async () => 'Done') : reportRunner())(...args),
  });
  const first = await h.play();
  const taskId = first.lastAction.taskId;
  await h.wait(taskId, 'completed');
  const second = await h.play({ requestId: 'second' });
  await h.wait(second.lastAction.taskId, 'completed');
  await h.run('taskResume', { taskId, expectedRevision: 1, requestId: 'resume' });
  await h.wait(taskId, 'awaiting_review');
  assert.equal((await h.status()).stages[0].taskId, taskId);
  assert.equal((await h.play({ requestId: 'third' })).lastAction.outcome, 'needs_review');
  assert.equal((await h.tasks()).length, 2);
});

test('停止时台账不可读，不能宣称运行中的任务已取消', async t => {
  const h = await board(t, { runTask: waitingRunner() });
  const start = await h.play();
  await h.wait(start.lastAction.taskId, 'running');
  const open = h.facility.open.bind(h.facility);
  h.facility.open = spec => {
    if (spec.name === 'dshome_tasks') {
      h.facility.open = open;
      throw Error('temporary');
    }
    return open(spec);
  };
  await assert.rejects(h.run('playbookStop', { requestId: 'failed-stop' }), { code: 'UNCERTAIN' });
  assert.equal((await h.status()).stages[0].taskStatus, 'running');
  const stopped = await h.run('playbookStop', { requestId: 'retry-stop' });
  assert.equal(stopped.stages[0].taskStatus, 'cancelled');
});

test('阶段审批丢失应答需要核对，整台自动批准也不能忽略纯未决记录', async t => {
  const h = await board(t, { runTask: reportRunner() });
  const task = await h.propose();
  h.facility.hooks.afterPut = loseAcknowledgement;
  const out = await h.run('playbookDecide', { expectedRevision: 1, requestId: 'unknown', taskId: task.id,
    stageKey: 'review', decision: 'approve', proposalId: task.proposals[0].id });
  delete h.facility.hooks.afterPut;
  assert.equal(out.lastAction.outcome, 'uncertain');
  assert.match(out.lastAction.message, /核对回执/);
  assert.equal(out.revision, 2);
  assert.equal((await h.toggle()).autoApprove, false);
});

test('自动批准与托管分别绑定实际开启者，撤销其中一方只终止它自己的授权', async t => {
  for (const revokeApproval of [false, true]) {
    const h = await board(t, { runTask: waitingRunner() });
    const other = new AbortController().signal;
    await h.toggle();
    const running = await h.run('playbookRun', {
      requestId: 'other', expectedRevision: 1, consent: true,
      provider: 'fixture', model: 'model-a', mode: 'auto',
    }, other);
    assert.equal(running.pipelineActive, true);
    assert.equal(running.autoApprove, true);
    h.host.revoke(revokeApproval ? h.peer : other);
    const status = await h.run('playbookStatus', {}, revokeApproval ? other : h.peer);
    assert.equal(status.autoApprove, !revokeApproval);
    assert.equal(status.pipelineActive, revokeApproval);
  }
});

test('同一开关再次设为开不能把原有授权转移给另一连接', async t => {
  const h = await board(t);
  const other = new AbortController().signal;
  await h.toggle();
  await h.run('playbookAutoApprove', { requestId: 'also-on', enabled: true }, other);
  h.host.revoke(h.peer);
  assert.equal((await h.run('playbookStatus', {}, other)).autoApprove, false);
});

test('本台自动批准先处理过期提案，落表后不因自身推进版本而误报冲突', async t => {
  let time = 1000;
  const h = await board(t, { now: () => ++time, runTask: reportRunner(2, 1) });
  const older = await h.propose();
  await h.run('edit', {
    expectedRevision: 1, requestId: 'external',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: 'v2' }],
  });
  await h.propose({ expectedRevision: 2, requestId: 'new' });
  await h.run('taskDecide', { requestId: 'reject', decision: 'reject', expectedRevision: 1, proposalId: older.proposals[0].id });
  const status = await h.toggle();
  assert.equal(status.revision, 3);
  assert.equal(status.autoApprove, true);
  assert.ok((await h.tasks()).every(task => task.pendingProposals === 0));
});

for (const mutation of ['模板授权变更', '输入行被删', '无关数据更新']) {
  test(`阶段任务出队前重新核对授权和选行 · ${mutation}`, async t => {
    let calls = 0;
    const data = boardA();
    data.contracts.push({ ...data.contracts[0], _id: 'c2', code: 'C-2' });
    const def = definition(review);
    delete def.tables.find(table => table.key === 'contracts').fields.find(f => f.key === 'locked').readonly;
    const h = await board(t, { data, definition: def, runTask: (...args) => (++calls === 1 ? waitingRunner() : scriptRunner(async () => 'OK'))(...args) });
    const first = await h.run('taskStart', startRequest(h.id, 1));
    await h.wait(first.task.id, 'running');
    const stage = await h.play({ mode: 'auto', selected: { contracts: ['c1'] } });
    const taskId = stage.lastAction.taskId;
    await h.wait(taskId, 'queued');
    const write = { id: h.id, requestId: 'external', expectedRevision: 1 };
    if (mutation === '模板授权变更') {
      const store = createStore(h.facility);
      const draft = { definition: def, data: {} };
      draft.definition.execution.roles[0].instructions = '修改后的角色';
      try { await store.run({ action: 'revise', ...write, draft }); }
      finally { await store.close(); }
    } else {
      const action = mutation === '输入行被删' ? { type: 'remove', table: 'contracts', id: 'c1' }
        : { type: 'edit', table: 'contracts', id: 'c2', field: 'title', value: 'v2' };
      await h.run('edit', { ...write, actions: [action] });
    }
    await h.run('taskPause', { taskId: first.task.id, requestId: 'release' });
    const { task } = await until(() => h.run('taskGet', { taskId }), r => ['completed', 'failed'].includes(r.task.status));
    const allowed = mutation === '无关数据更新';
    assert.equal(calls, allowed ? 2 : 1);
    assert.equal(task.status, allowed ? 'completed' : 'failed');
    if (allowed) assert.equal(task.runs[0].baseRevision, 2);
    else assert.equal(task.runs[0].error?.code, 'STALE');
    await h.host.playbookTick(h.id);
    assert.equal((await h.status()).pipelineActive, false);
  });
}

test('重载交叠时新宿主识别仍存活的阶段，不重复启动，且能紧急停止旧宿主的运行', async t => {
  const signals = [];
  const runTask = waitingRunner(({ signal }) => signals.push(signal));
  const first = await board(t, { runTask });
  const { id, peer, facility } = first;
  const { lastAction } = await first.play();
  await first.wait(lastAction.taskId, 'running');
  const next = await createHostHarness(t, { facility, runTask, execution: { noBoard: true }, playbook: { timer: false } });
  const result = await next.run({
    action: 'playbookRun', id, mode: 'step', consent: true, requestId: 'second', expectedRevision: 1,
    provider: 'fixture', model: 'model-a',
  }, peer);
  assert.equal(result.lastAction.outcome, 'already_running');
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  await next.run({ action: 'taskStopAll', id, requestId: 'stop' }, peer);
  assert.equal(signals[0].aborted, true);
  assert.deepEqual((await first.tasks()).map(task => task.status), ['paused']);
});

test('紧急停止撤回旧宿主的全台自动批准，解除后保留提案并要求重新授权', async t => {
  const h = await board(t, { runTask: reportRunner() });
  await h.toggle();
  const { task } = await h.run('taskStart', startRequest(h.id, 1));
  await h.wait(task.id, 'awaiting_review');
  const next = await createHostHarness(t, { facility: h.facility, execution: { noBoard: true }, playbook: { timer: false } });
  const stop = { action: 'taskStopAll', id: h.id, requestId: 'stop' };
  await next.run(stop);
  const status = await h.status();
  assert.equal(status.halted, true);
  assert.equal(status.autoApprove, false);
  assert.equal(status.stages[0].canRun, false);
  const enable = () => h.run('playbookAutoApprove', { enabled: true, requestId: 'enable' });
  await assert.rejects(enable(), { code: 'CANCELLED' });
  await next.run({ action: 'taskEnable', id: h.id, requestId: 'resume' });
  await h.host.playbookTick(h.id);
  assert.equal((await h.run('get')).revision, 1);
  assert.equal((await h.tasks())[0].pendingProposals, 1);
  assert.equal((await enable()).autoApprove, true);
  assert.equal((await h.run('get')).revision, 2);
  assert.equal((await next.run(stop)).replayed, true);
  assert.equal((await h.status()).autoApprove, true, '旧停止回执不能撤回新授权');
});

test('停止和开关的应答使用当前预览目标，同一控制请求重放允许切换焦点', async t => {
  const data = boardA();
  data.contracts.push({ ...data.contracts[0], _id: 'c2', code: 'C-2', title: '另一份合同' });
  const h = await board(t, { data });
  for (const action of ['playbookStop', 'playbookAutoApprove']) {
    const control = id => h.run(action, { requestId: action, focusStageKey: review.key,
      selected: { contracts: [id] }, ...(action === 'playbookAutoApprove' && { enabled: false }) });
    const first = await control('c2');
    assert.deepEqual(first.stages[0].inputPreview[0].labels, ['C-2']);
    const replay = await control('c1');
    assert.equal(replay.lastAction.outcome, 'replayed');
    assert.deepEqual(replay.stages[0].inputPreview[0].labels, ['C-1']);
  }
});

for (const mode of ['auto', 'step']) test(`${mode} 提案暂存后模型失败，保留给用户，不自动落表`, async t => {
  const stage = reportRunner();
  const h = await board(t, { runTask: async (...args) => {
    await stage(...args);
    throw Object.assign(new Error(), { code: 'AGENT_FAILED' });
  } });
  if (mode === 'step') await h.toggle();
  const { lastAction } = await h.play({ mode });
  const { task } = await h.wait(lastAction.taskId, 'awaiting_review');
  assert.equal(task.runs[0].status, 'failed');
  await h.host.playbookTick(h.id);
  assert.equal((await h.run('get')).revision, 1);
  const status = await h.status();
  assert.equal(status.pipelineActive || status.autoApprove, false);
  assert.equal(status.stages[0].pendingProposals, 1);
  const approved = await h.run('playbookDecide', {
    stageKey: review.key, taskId: task.id, proposalId: task.proposals[0].id, decision: 'approve', requestId: 'owner',
  });
  assert.equal(approved.revision, 2);
});

for (const revoke of [false, true]) test(`开启自动批准的读取未结束时${revoke ? '撤销连接' : '显式关闭'}，旧命令不能补开`, async t => {
  const h = await board(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const open = h.facility.open.bind(h.facility);
  h.facility.open = async spec => {
    if (spec.name === 'dshome_tasks') {
      h.facility.open = open;
      entered.resolve();
      await resume.promise;
    }
    return open(spec);
  };
  const enabling = h.toggle().catch(error => error.code);
  await entered.promise;
  const disabling = revoke ? h.host.revoke(h.peer)
    : h.run('playbookAutoApprove', { enabled: false, requestId: 'off' }, new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  await Promise.all([enabling, disabling]);
  assert.equal((await h.status()).autoApprove, false);
});
