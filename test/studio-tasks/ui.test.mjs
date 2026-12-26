import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { createStudioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { emptyDefinition } from '../../src/dshome/platform/studio/editor/index.mjs';
import {
  makeBoard, makeTask, makeRun, makeDraft, makeProposal, makeApi, mountTasks, listOk, getOk,
  defaultModels, clone,
} from './fixtures.mjs';
import { createRuntime, tick, wait } from './runtime.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const taskButton = (runtime, label) => runtime.buttons().find(node => runtime.textOf(node).trim() === label);
const byAria = (runtime, label) => runtime.buttonAria(label);
const one = (runtime, predicate) => runtime.find(predicate);
const selectAria = (runtime, label) => runtime.find(node => node.type === 'select' && node.props['aria-label'] === label);
const inputAria = (runtime, label) => runtime.find(node => ['input', 'textarea'].includes(node.type) && node.props['aria-label'] === label);
function within(node, predicate) {
  const out = [];
  (function walk(value) {
    if (value == null || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value.type && predicate(value)) out.push(value);
    walk(value.children);
  })(node);
  return out;
}
function checkbox(runtime, text) {
  const label = runtime.find(node => node.type === 'label'
    && String(node.props.className || '').includes('wsc-check')
    && runtime.textOf(node).includes(text));
  return label ? within(label, node => node.type === 'input')[0] : undefined;
}
function fillSelect(runtime, label, value) {
  const node = selectAria(runtime, label);
  assert.ok(node, `select ${label}`);
  runtime.change(node, value);
}
async function openReviewForm(runtime, {
  template = 'review_contract', input = 'c1', model = '0', title = '', root = '',
  rootConsent = true, consent = true, checkRoot = false,
} = {}) {
  const start = taskButton(runtime, '发起任务');
  assert.ok(start, 'start button');
  runtime.click(start);
  await runtime.settle();
  fillSelect(runtime, '任务模板', template);
  await runtime.settle();
  if (template === 'review_contract' && input !== null) {
    fillSelect(runtime, '选择合同', input);
    await runtime.settle();
  }
  if (title) {
    runtime.change(inputAria(runtime, '任务标题（可选）'), title);
    await runtime.settle();
  }
  if (model !== null) {
    fillSelect(runtime, '任务模型', model);
    await runtime.settle();
  }
  if (root) {
    runtime.change(inputAria(runtime, '授权只读资料目录'), root);
    await runtime.settle();
    if (checkRoot) {
      const rootBox = checkbox(runtime, '仅本任务只读该目录');
      assert.ok(rootBox, 'root consent checkbox');
      runtime.change(rootBox, rootConsent);
      await runtime.settle();
    }
  }
  if (consent) {
    const box = checkbox(runtime, '我明确同意用所选模型发起本次任务');
    assert.ok(box, 'general consent checkbox');
    runtime.change(box, true);
    await runtime.settle();
  }
}

test('legacy boards never render the tasks panel or call task RPCs', async t => {
  const definition = emptyDefinition('zh');
  const table = definition.tables[0].key;
  const board = {
    id: 'legacy-1', name: '旧工作台', project: '', revision: 1, archived: false,
    definition, data: { [table]: [{ _id: 'A', [definition.tables[0].fields[0].key]: 'x' }] },
    base: { [table]: [{ _id: 'A', [definition.tables[0].fields[0].key]: 'x' }] },
    bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [],
  };
  const calls = [];
  const api = {
    setDirty() {}, subscribe() { return () => {}; },
    async studio(request) {
      calls.push(clone(request));
      if (request.action === 'list') return { boards: [{ id: board.id, name: board.name, project: '', revision: 1, archived: false }] };
      if (request.action === 'get') return clone(board);
      if (request.action === 'history') return { boards: [] };
      if (request.action === 'scenarios') return { scenarios: [] };
      throw Error(`Unexpected ${JSON.stringify(request)}`);
    },
  };
  const session = createStudioSession(api);
  t.after(() => session.dispose());
  const runtime = createRuntime();
  const Studio = createStudio(runtime.React);
  runtime.mount(runtime.h(Studio, {
    api, state: {}, active: true, locale: 'zh', initialMode: 'open', initialBoardId: board.id,
  }));
  await runtime.settle();
  assert.ok(runtime.find(node => node.type === 'h2' && runtime.textOf(node) === board.name),
    'the legacy Desk itself is rendered before asserting the task panel is absent');
  assert.equal(runtime.find(node => node.props?.['data-tasks-panel'] === 'true'), undefined);
  assert.equal(runtime.text().includes('发起任务'), false);
  assert.equal(calls.some(request => String(request.action).startsWith('task')), false);
  runtime.unmount();
});

test('execution@1 boards mount the tasks panel inside the Studio Desk and route task RPCs from the page', async t => {
  const board = makeBoard();
  const task = makeTask({
    id: 'task-desk', title: '桌面任务', status: 'paused', pauseReason: 'user',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-desk', taskId: 'task-desk', status: 'cancelled', error: { code: 'PAUSED' } })],
  });
  const calls = [];
  const api = {
    setDirty() {}, subscribe() { return () => {}; },
    async studio(request) {
      calls.push(clone(request));
      if (request.action === 'list') return { boards: [{ id: board.id, name: board.name, project: board.project, revision: board.revision, archived: false }] };
      if (request.action === 'get') return clone(board);
      if (request.action === 'history') return { boards: [] };
      if (request.action === 'scenarios') return { scenarios: [] };
      if (request.action === 'taskList') return listOk(board, [task]);
      if (request.action === 'taskGet') return getOk(board, task);
      throw Error(`Unexpected ${JSON.stringify(request)}`);
    },
  };
  const session = createStudioSession(api);
  t.after(() => session.dispose());
  const runtime = createRuntime();
  const Studio = createStudio(runtime.React, { taskPollMs: 1000 });
  runtime.mount(runtime.h(Studio, {
    api, state: {}, active: true, locale: 'zh', initialMode: 'open', initialBoardId: board.id,
  }));
  await runtime.settle();
  assert.ok(runtime.find(node => node.type === 'h2' && runtime.textOf(node) === board.name), 'execution Desk is rendered');
  const panel = runtime.find(node => node.props?.['data-tasks-panel'] === 'true');
  assert.ok(panel, 'execution@1 Desk mounts the tasks panel through preview');
  assert.equal(panel.props['aria-label'], '任务');
  assert.ok(calls.some(request => request.action === 'taskList' && request.id === board.id));
  const view = byAria(runtime, '查看任务 · 桌面任务');
  assert.ok(view, 'task card rendered from the page taskList');
  runtime.click(view);
  await runtime.settle();
  assert.ok(calls.some(request => request.action === 'taskGet' && request.taskId === 'task-desk'));
  assert.match(runtime.text(), /任务详情 · 桌面任务/);
  runtime.unmount();
});

test('tasks home lists active and folded history with real usage, budget and safe detail', async t => {
  const board = makeBoard();
  const draft = makeDraft();
  const pendingTask = makeTask({
    id: 'task-review', title: '审阅合同甲', status: 'awaiting_review', sourceRoot: 'C:\\SECRET\\ROOT\\SHOULD_NOT_RENDER',
    drafts: [draft],
  });
  pendingTask.runs = [makeRun({ taskId: pendingTask.id })];
  pendingTask.proposals = [makeProposal(pendingTask)];
  const runningTask = makeTask({
    id: 'task-run', title: '补货计划乙', status: 'running', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', provider: 'fixture', model: 'model-b',
    usageTotals: { available: false, calls: 1, unavailableCalls: 1, totals: {} },
    runs: [makeRun({ id: 'run-live', taskId: 'task-run', status: 'running', endedAt: undefined,
      steps: [{ turn: 1, step: 1, startedAt: 1000, status: 'running', toolCalls: [] }],
      usage: { available: false, calls: 1, unavailableCalls: 1, totals: {} } })],
  });
  runningTask.runs[0].steps[0].endedAt = undefined;
  const doneTask = makeTask({
    id: 'task-done', title: '已完成丙', status: 'completed', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', runs: [makeRun({ id: 'run-done', taskId: 'task-done' })],
  });
  doneTask.runs[0].error = { code: 'TIMEOUT' };
  const tasks = [doneTask, runningTask, pendingTask];
  const api = makeApi({
    board, tasks, draftText: (request) => ({ text: `# 报告\n${board.name}`, title: '审阅报告' }),
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  const text = runtime.text();
  assert.match(text, /任务/);
  assert.match(text, /工作台修订 · v1/);
  assert.match(text, /活动任务/);
  assert.match(text, /审阅合同甲/);
  assert.match(text, /待审批/);
  assert.match(text, /待审 1/);
  assert.match(text, /草稿 1/);
  assert.match(text, /补货计划乙/);
  assert.match(text, /运行中/);
  assert.match(text, /用量不可用/);
  assert.match(text, /终态历史 · 1/);
  assert.match(text, /已完成丙/);
  assert.match(text, /超时/);
  assert.match(text, /模型调用预算/);
  assert.match(text, /任务步数 3\/30/);
  assert.match(text, /任务模板 · 2/);
  assert.match(text, /审阅合同并起草报告/);
  assert.match(text, /合同审阅员/);
  assert.match(text, /阅读所选合同及授权资料/);
  assert.match(text, /制定补货计划/);
  assert.match(text, /补货计划员/);
  assert.match(text, /按库存缺口制定补货计划/);
  assert.equal(text.includes('SECRET'), false, 'sourceRoot never rendered');
  assert.equal(text.includes('C:\\'), false);
  assert.equal(api.calls.filter(call => call.action === 'taskGet').length, 0, 'no detail until selected');

  // Select the pending task; its goal, plan, runs, usage, drafts and proposal appear.
  const select = byAria(runtime, '查看任务 · 审阅合同甲');
  assert.ok(select, 'selection button has task context aria-label');
  runtime.click(select);
  await runtime.settle();
  const detail = runtime.text();
  assert.match(detail, /任务详情 · 审阅合同甲/);
  assert.match(detail, /阅读所选合同并输出审阅报告草稿/);
  assert.match(detail, /读取合同/);
  assert.match(detail, /起草报告/);
  assert.match(detail, /Run 时间线/);
  assert.match(detail, /board_query/);
  assert.match(detail, /proposal_stage/);
  assert.match(detail, /任务累计用量/);
  assert.match(detail, /任务预算: 轮次 1\/8/);
  assert.match(detail, /token 不限/);
  assert.equal(detail.includes('SECRET'), false);
  assert.ok(api.calls.some(call => call.action === 'taskGet' && call.taskId === 'task-review'));
});

test('start form validates template inputs, model choice and root consent, then sends the exact consent payload', async t => {
  const board = makeBoard({ revision: 2 });
  const tasks = [];
  const started = makeTask({
    id: 'task-started', title: '新合同任务', status: 'queued', inputs: [{ key: 'contract', table: 'contracts', rowIds: ['c1'] }],
    runs: [makeRun({ id: 'run-started', taskId: 'task-started', status: 'queued', endedAt: undefined, calls: 0, steps: [], usage: { available: false, calls: 0, unavailableCalls: 0, totals: {} } })],
    proposals: [], drafts: [],
  });
  let startAttempts = 0;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      startAttempts++;
      tasks.push(started);
      return { ok: true, task: clone(started) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  assert.match(runtime.text(), /还没有受控任务/);
  assert.equal(api.aiCalls.length, 0, 'catalog is not loaded before the start form opens');

  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(api.aiCalls.filter(call => call.action === 'models').length, 1);
  const templateSelect = selectAria(runtime, '任务模板');
  assert.ok(templateSelect);

  fillSelect(runtime, '任务模板', 'review_contract');
  await runtime.settle();
  assert.match(runtime.text(), /必填输入尚未选择/);
  assert.ok(inputAria(runtime, '授权只读资料目录'), 'allowRoot template shows the root field');
  assert.equal(inputAria(runtime, '授权只读资料目录').props.maxLength, 2048);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);

  fillSelect(runtime, '选择合同', 'c1');
  await runtime.settle();
  assert.equal(runtime.text().includes('必填输入尚未选择'), false);
  const modelSelect = selectAria(runtime, '任务模型');
  assert.ok(modelSelect);
  assert.equal(within(modelSelect, node => node.type === 'option').length, 3, 'choose + two catalog routes');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'model still not chosen');

  fillSelect(runtime, '任务模型', '0');
  await runtime.settle();
  const rootInput = inputAria(runtime, '授权只读资料目录');
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.disabled, true, 'root consent requires a root');
  runtime.change(rootInput, 'C:\\Authorized\\Contracts');
  await runtime.settle();
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.disabled, false);
  const consent = checkbox(runtime, '我明确同意用所选模型发起本次任务');
  runtime.change(consent, true);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'root requires separate consent');

  // A model reload discards the selected route and resets consent.
  const reload = taskButton(runtime, '重新加载模型');
  assert.ok(reload);
  runtime.click(reload);
  await runtime.settle();
  assert.equal(selectAria(runtime, '任务模型').props.value, '');
  assert.equal(checkbox(runtime, '我明确同意用所选模型发起本次任务').props.checked, false);
  fillSelect(runtime, '任务模型', '0');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  runtime.change(inputAria(runtime, '任务标题（可选）'), '  审阅合同 甲  ');
  await runtime.settle();
  runtime.change(inputAria(runtime, '授权只读资料目录'), 'C:\\Authorized\\Contracts');
  await runtime.settle();
  runtime.change(checkbox(runtime, '仅本任务只读该目录'), true);
  await runtime.settle();
  const submit = taskButton(runtime, '同意并开始');
  assert.equal(submit.props.disabled, false);
  runtime.click(submit);
  await runtime.settle();
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 1);
  const payload = starts[0];
  assert.deepEqual(Object.keys(payload).sort(), [
    'action', 'consent', 'expectedRevision', 'id', 'inputs', 'model', 'provider', 'requestId', 'root', 'templateKey', 'title',
  ]);
  assert.equal(payload.id, board.id);
  assert.equal(payload.expectedRevision, 2);
  assert.match(payload.requestId, /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
  assert.equal(payload.templateKey, 'review_contract');
  assert.deepEqual(payload.inputs, [{ key: 'contract', rowIds: ['c1'] }]);
  assert.equal(payload.provider, 'fixture');
  assert.equal(payload.model, 'model-a');
  assert.equal(payload.consent, true);
  assert.equal(payload.root, 'C:\\Authorized\\Contracts');
  assert.equal(payload.title, '审阅合同 甲');
  assert.equal('grants' in payload || 'actions' in payload || 'limits' in payload, false);
  assert.equal(startAttempts, 1);
  assert.equal(runtime.text().includes('发起受控任务'), false, 'form closes after success');
  assert.match(runtime.text(), /任务详情 · 新合同任务/);
  assert.ok(api.calls.some(call => call.action === 'taskGet' && call.taskId === 'task-started'));
  assert.ok(api.calls.some(call => call.action === 'taskList' && call.id === board.id));
});

test('start form shows row-existence errors after the board changes and handles multiple selection', async t => {
  const board = makeBoard();
  const source = clone(board.definition);
  source.execution.tasks[0].inputs[0].multiple = true;
  source.execution.tasks[0].inputs[0].required = false;
  board.definition = (await import('../../src/dshome/platform/studio/engine/index.mjs')).validateDefinition(source);
  const api = makeApi({ board, tasks: [], onStudio: async request => request.action === 'taskStart' ? { ok: true, task: makeTask({ id: 'multi-task' }) } : undefined });
  const { runtime, setBoard } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  fillSelect(runtime, '任务模板', 'review_contract');
  await runtime.settle();
  assert.match(runtime.text(), /可多选，最多 8 行/);
  assert.ok(runtime.text().includes('必填') === false, 'required:false input does not demand a selection');
  const root = clone(board);
  root.data.contracts = [];
  root.definition = clone(board.definition);
  root.definition.execution.tasks[0].inputs[0].required = true;
  // Pick a row first on the original board, then simulate the row disappearing.
  const boxes = runtime.all(node => node.type === 'input' && node.props.type === 'checkbox' && node.props['aria-label']?.startsWith('选择合同'));
  assert.ok(boxes.length >= 1);
  runtime.change(boxes[0], true);
  await runtime.settle();
  fillSelect(runtime, '任务模型', '0');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  setBoard(root);
  await runtime.settle();
  assert.match(runtime.text(), /所选输入行已不存在/);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);
});

test('multiple selection submits every chosen row id', async t => {
  const board = makeBoard();
  const extra = clone(board.data.contracts[0]);
  extra._id = 'c2'; extra.code = 'C-2'; extra.title = '合成合同二';
  board.data.contracts.push(extra);
  const source = clone(board.definition);
  source.execution.tasks[0].inputs[0].multiple = true;
  board.definition = (await import('../../src/dshome/platform/studio/engine/index.mjs')).validateDefinition(source);
  const started = makeTask({ id: 'task-multi', title: '多选任务', runs: [], proposals: [], drafts: [] });
  const tasks = [];
  let payload = null;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      payload = clone(request);
      tasks.push(started);
      return { ok: true, task: clone(started) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  fillSelect(runtime, '任务模板', 'review_contract');
  await runtime.settle();
  const boxes = () => runtime.all(node => node.type === 'input' && node.props.type === 'checkbox'
    && String(node.props['aria-label'] || '').startsWith('选择合同'));
  assert.equal(boxes().length, 2);
  runtime.change(boxes()[0], true);
  await runtime.settle();
  runtime.change(boxes()[1], true);
  await runtime.settle();
  fillSelect(runtime, '任务模型', '0');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  runtime.click(taskButton(runtime, '同意并开始'));
  await runtime.settle();
  assert.deepEqual(payload.inputs, [{ key: 'contract', rowIds: ['c1', 'c2'] }]);
});

test('task start is single-flight, selects the new task, polls only while active and stops when idle', async t => {
  const board = makeBoard();
  const tasks = [];
  const started = makeTask({
    id: 'task-new', title: '轮询任务', status: 'queued', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', runs: [makeRun({
      id: 'run-new', taskId: 'task-new', status: 'queued', endedAt: undefined, calls: 0, steps: [],
      usage: { available: false, calls: 0, unavailableCalls: 0, totals: {} },
    })], proposals: [], drafts: [],
  });
  const gate = deferred();
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      await gate.promise;
      tasks.push(started);
      return { ok: true, task: clone(started) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 15 });
  await runtime.settle();
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  fillSelect(runtime, '任务模板', 'plan_restock');
  await runtime.settle();
  assert.equal(inputAria(runtime, '授权只读资料目录'), undefined, 'allowRoot=false templates never show a root input');
  fillSelect(runtime, '任务模型', '1');
  await runtime.settle();
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), true);
  await runtime.settle();
  const submit = taskButton(runtime, '同意并开始');
  assert.equal(submit.props.disabled, false);
  assert.equal(runtime.click(submit), true);
  await tick();
  runtime.flush();
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 1);
  assert.deepEqual(Object.keys(starts[0]).sort(), ['action', 'consent', 'expectedRevision', 'id', 'model', 'provider', 'requestId', 'templateKey']);
  assert.equal(starts[0].provider, 'fixture');
  assert.equal(starts[0].model, 'model-b');
  assert.equal(starts[0].consent, true);
  assert.equal('inputs' in starts[0] || 'root' in starts[0] || 'title' in starts[0], false);
  assert.equal(runtime.text().includes('正在发起任务…'), true);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'busy start disables the submit');
  runtime.click(taskButton(runtime, '同意并开始'));
  await tick();
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'second click while pending is ignored');

  gate.resolve();
  await runtime.settle();
  assert.match(runtime.text(), /任务详情 · 轮询任务/);
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'resolved start creates only one request');
  assert.ok(api.calls.some(call => call.action === 'taskGet' && call.taskId === 'task-new'));
  const listBefore = api.calls.filter(call => call.action === 'taskList').length;
  const getBefore = api.calls.filter(call => call.action === 'taskGet').length;
  await wait(55);
  await runtime.settle();
  const listPolled = api.calls.filter(call => call.action === 'taskList').length;
  const getPolled = api.calls.filter(call => call.action === 'taskGet').length;
  assert.ok(listPolled > listBefore, 'active task triggers list polling');
  assert.ok(getPolled > getBefore, 'selected active task triggers detail polling');

  started.status = 'completed';
  started.updatedAt = 2000;
  started.runs[0].status = 'completed';
  started.runs[0].endedAt = 2000;
  await wait(55);
  await runtime.settle();
  assert.match(runtime.text(), /任务状态?|已完成/);
  const listIdle = api.calls.filter(call => call.action === 'taskList').length;
  const getIdle = api.calls.filter(call => call.action === 'taskGet').length;
  await wait(90);
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskList').length, listIdle, 'no list timer remains when idle');
  assert.equal(api.calls.filter(call => call.action === 'taskGet').length, getIdle, 'no detail timer remains when idle');
});

test('start errors show readable code hints, refresh state, redact raw errors and lock UNCERTAIN until checked', async t => {
  const board = makeBoard({ revision: 1 });
  const tasks = [];
  let mode = 'STALE';
  const started = makeTask({
    id: 'task-confirm', title: '确认后任务', status: 'queued',
    templateKey: 'review_contract', roleKey: 'contract_reviewer', proposals: [], drafts: [], runs: [],
  });
  started.runs = [makeRun({ id: 'run-confirm', taskId: 'task-confirm', status: 'queued', steps: [], calls: 0 })];
  delete started.runs[0].endedAt;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      if (mode === 'OK') {
        tasks.push(started);
        return { ok: true, task: clone(started) };
      }
      throw Object.assign(new Error('raw provider secret detail'), { code: mode, publicMessage: 'raw provider secret detail' });
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { root: 'C:\\Authorized\\Data', checkRoot: true });
  const cases = [
    ['NO_MODEL', /没有可用模型/],
    ['UNSUPPORTED', /不支持/],
    ['DENIED', /当前连接或授权不可用/],
    ['CAPACITY', /队列、审批或容量上限/],
    ['OVER_BUDGET', /预算上限/],
    ['STALE', /工作台已有新修订/],
    ['INVALID', /输入、状态或定义/],
    ['ROUTE', /没有可用模型/],
    ['CANCELLED', /任务已停止或连接失效/],
  ];
  for (const [code, hint] of cases) {
    mode = code;
    assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true, code);
    await runtime.settle();
    const text = runtime.text();
    assert.ok(text.includes(`[${code}]`), `code ${code}: ${text.slice(0, 300)}`);
    assert.match(text, hint, code);
    assert.equal(text.includes('raw provider secret detail'), false, 'raw error text never rendered');
    assert.equal(runtime.text().includes('发起受控任务'), true, 'form remains available for correction');
  }
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, cases.length);
  assert.equal(new Set(starts.map(call => call.requestId)).size, starts.length, 'deterministic failures do not trap a request id');
  const listBefore = api.calls.filter(call => call.action === 'taskList').length;
  mode = 'UNCERTAIN';
  assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true);
  await runtime.settle();
  assert.match(runtime.text(), /\[UNCERTAIN\]/);
  assert.match(runtime.text(), /发起结果未确认，可能已创建任务/);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true, 'UNCERTAIN locks the start form');
  assert.ok(api.calls.filter(call => call.action === 'taskList').length > listBefore, 'errors refresh the task list');
  const check = taskButton(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  runtime.click(check);
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false, 'explicit check unlocks a new submission');
  // Re-submitting after the explicit check reuses the unconfirmed requestId so
  // a task that was actually created is replayed rather than duplicated.
  const uncertainId = api.calls.filter(call => call.action === 'taskStart').at(-1).requestId;
  mode = 'OK';
  assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true);
  await runtime.settle();
  const replay = api.calls.filter(call => call.action === 'taskStart').at(-1);
  assert.equal(replay.requestId, uncertainId, 'checked UNCERTAIN start reuses the same idempotent requestId');
  assert.equal(replay.consent, true);
  assert.match(runtime.text(), /任务详情 · 确认后任务/);
});

test('model catalog failure is readable and reload restores the route list without carrying consent', async t => {
  const board = makeBoard();
  let fail = true;
  const api = makeApi({
    board, tasks: [],
    onAi: async () => {
      if (fail) throw Object.assign(new Error('private catalog'), { code: 'NO_MODEL' });
      return { models: clone(defaultModels) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  fillSelect(runtime, '任务模板', 'plan_restock');
  await runtime.settle();
  assert.match(runtime.text(), /没有可用模型/);
  assert.match(runtime.text(), /\[NO_MODEL\]/);
  assert.equal(runtime.text().includes('private catalog'), false);
  fail = false;
  runtime.click(taskButton(runtime, '重新加载模型'));
  await runtime.settle();
  const models = selectAria(runtime, '任务模型');
  assert.ok(models);
  assert.equal(within(models, node => node.type === 'option').length, 3);
});

test('drafts are safely paged and pending proposals show diff, draft content, relative locators, provenance and explicit approval', async t => {
  const board = makeBoard();
  const longText = `# 审阅报告\n<script>alert('x')</script><img src=x onerror=alert(1)>\n${'条款内容。'.repeat(5000)}尾部标记-END`;
  const draft = makeDraft();
  const task = makeTask({
    id: 'task-pro', title: '提案任务', status: 'awaiting_review', drafts: [draft],
    approvals: [{
      id: 'appr-old', proposalId: 'old-proposal', decision: 'rejected', actor: 'owner',
      requestId: 'req-old', decidedAt: 1500, feedback: '旧反馈请保留',
    }],
  });
  const proposal = makeProposal(task);
  proposal.sourceLocators = [{
    path: 'contracts/acme-nda.md', version: '1', line: 12, root: 'C:\\SECRET\\ROOT',
    receipt: 'RECEIPT-SECRET', nested: { receipt: 'NESTED-SECRET', note: 'ok' },
  }, {
    path: 'C:\\SECRET\\ROOT\\abs.md', file: 'C:\\SECRET\\file.txt', dir: '/etc/passwd',
    unc: '\\\\SECRET-SERVER\\share', note: 'visible-note', list: ['C:\\SECRET\\arr.txt', 'relative/item.md'],
    sourceRoot: 'D:\\SECRET\\source', receipts: ['RECEIPT'],
  }];
  task.proposals = [proposal, makeProposal(task, {
    id: 'old-proposal', status: 'rejected', summary: '旧提案', createdAt: 900, updatedAt: 950,
  })];
  const tasks = [task];
  let decidePayload = null;
  const gate = deferred();
  const api = makeApi({
    board, tasks,
    draftText: request => ({ text: longText, title: '审阅报告' }),
    onStudio: async request => {
      if (request.action !== 'taskDecide') return undefined;
      decidePayload = clone(request);
      await gate.promise;
      proposal.status = 'committed';
      proposal.resultRevision = 2;
      proposal.commit = { requestId: `tc_${proposal.id}`, payloadDigest: 'b'.repeat(64), startedAt: 1000 };
      const run = task.runs[0];
      task.approvals.push({
        id: 'appr-new', proposalId: proposal.id, decision: 'approved', actor: 'owner',
        requestId: request.requestId, decidedAt: 2000, resultRevision: 2,
        payloadDigest: 'b'.repeat(64), runId: run.id,
      });
      task.status = 'completed';
      task.updatedAt = 2000;
      board.revision = 2;
      return { ok: true, outcome: 'committed', resultRevision: 2, proposal: clone(proposal), task: clone(task) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 提案任务'));
  await runtime.settle();
  let text = runtime.text();
  assert.match(text, /审阅报告/);
  assert.match(text, /AI 草稿/);
  assert.match(text, /更新合同风险并新建审阅报告/);
  assert.match(text, /依据合同条款/);
  assert.match(text, /更新字段 · contracts · c1 · risk_level/);
  assert.match(text, /低/);
  assert.match(text, /新增行 · reports · r-new-1/);
  assert.match(text, /变更后 · content/);
  assert.match(text, /仅显示前 2000 字符/);
  assert.match(text, /来源 Run run-1 · fixture \/ model-a/);
  assert.match(text, /AI 草稿 · 等待批准/);
  assert.equal(text.includes('AI 草稿 · AI 草稿'), false, 'the fixed draft label is never duplicated');
  assert.match(text, /旧反馈请保留/);
  assert.match(text, /contracts\/acme-nda\.md/);
  assert.equal(text.includes('SECRET'), false, 'root/receipt are stripped from locators at render time');
  assert.equal(text.includes('NESTED-SECRET'), false);
  assert.equal(text.includes('RECEIPT-SECRET'), false);
  assert.equal(text.includes('/etc/passwd'), false, 'absolute Unix paths never render in locators');
  assert.ok(text.includes('visible-note'), 'harmless relative locator fields remain visible');
  assert.ok(text.includes('relative/item.md'), 'relative array entries remain visible');
  assert.equal(runtime.find(node => ['script', 'img', 'iframe'].includes(node.type)), undefined, 'markup is text, never live elements');
  assert.equal(runtime.elements().some(node => 'dangerouslySetInnerHTML' in node.props), false);
  assert.ok(text.includes("<script>alert('x')</script>"), 'hostile markup is shown as literal text');
  assert.equal(runtime.text().includes('loading'), false);

  // Open the draft reader and page to the end; later content is appended as text.
  const openDraft = runtime.buttons().find(node => String(node.props['aria-label'] || '').startsWith('在草稿区查看'));
  assert.ok(openDraft);
  runtime.click(openDraft);
  await runtime.settle();
  const more = runtime.buttons().find(node => String(node.props['aria-label'] || '').startsWith('加载下一页草稿'));
  assert.ok(more, 'draft longer than one page exposes load more');
  runtime.click(more);
  await runtime.settle();
  assert.match(runtime.text(), /尾部标记-END/);
  assert.match(runtime.text(), /已到草稿末尾/);
  assert.equal(runtime.find(node => ['script', 'img', 'iframe'].includes(node.type)), undefined);

  // Approval requires two explicit clicks: the first only expands the confirmation.
  const approveLabel = '批准提案 · 更新合同风险并新建审阅报告';
  const rejectLabel = '驳回提案 · 更新合同风险并新建审阅报告';
  assert.ok(byAria(runtime, approveLabel));
  assert.ok(byAria(runtime, rejectLabel));
  runtime.click(byAria(runtime, approveLabel));
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 0, 'first click never sends a decision');
  assert.match(runtime.text(), /将提交 2 项变更，基于修订 v1/);
  assert.match(runtime.text(), /只调用一次 store\.edit/);
  assert.match(runtime.text(), /确认批准并提交/);
  runtime.click(taskButton(runtime, '取消确认'));
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 0);
  runtime.click(byAria(runtime, approveLabel));
  await runtime.settle();
  assert.equal(runtime.click(taskButton(runtime, '确认批准并提交')), true);
  await tick();
  runtime.flush();
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 1);
  assert.deepEqual(Object.keys(decidePayload).sort(), ['action', 'decision', 'expectedRevision', 'id', 'proposalId', 'requestId']);
  assert.equal(decidePayload.action, 'taskDecide');
  assert.equal(decidePayload.id, board.id);
  assert.equal(decidePayload.expectedRevision, 1);
  assert.equal(decidePayload.proposalId, 'proposal-1');
  assert.equal(decidePayload.decision, 'approve');
  assert.match(decidePayload.requestId, /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
  assert.equal('feedback' in decidePayload, false);
  // Busy approval disables task controls and any repeat approve click is refused.
  assert.equal(byAria(runtime, approveLabel).props.disabled, true);
  assert.equal(runtime.click(byAria(runtime, approveLabel)), false);
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 1);
  gate.resolve();
  await runtime.settle();
  text = runtime.text();
  assert.match(text, /已提交，生成修订 v2/);
  assert.match(text, /提案 · 已提交/);
  assert.match(text, /AI 草稿 · 已批准/);
  assert.doesNotMatch(text, /AI 草稿 · 人工批准/);
  assert.equal(runtime.text().includes('AI 草稿 · AI 草稿'), false);
  assert.equal(byAria(runtime, approveLabel), undefined, 'committed proposal exposes no approve action');
  assert.equal(byAria(runtime, rejectLabel), undefined);
  assert.ok(api.calls.some(call => call.action === 'taskList' && call.id === board.id));
  assert.ok(api.calls.some(call => call.action === 'taskGet' && call.taskId === 'task-pro'));
});

function singleUpdateProposal(task, overrides = {}) {
  return makeProposal(task, {
    operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中', actionType: 'edit' }],
    draftRefs: [],
    beforePreviews: [{ table: 'contracts', id: 'c1', field: 'risk_level', preview: '低', chars: 1 }],
    ...overrides,
  });
}

test('reject requires confirmation, caps feedback at 2000 characters and sends no approve fields', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-reject', title: '驳回任务', status: 'awaiting_review' });
  const proposal = singleUpdateProposal(task, { id: 'proposal-reject', summary: '驳回摘要' });
  task.proposals = [proposal];
  let payload = null;
  const api = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action !== 'taskDecide') return undefined;
      payload = clone(request);
      proposal.status = 'rejected';
      task.approvals.push({
        id: 'appr-rej', proposalId: proposal.id, decision: 'rejected', actor: 'owner',
        requestId: request.requestId, decidedAt: 2000, ...(request.feedback ? { feedback: request.feedback } : {}),
      });
      task.status = 'paused';
      return { ok: true, outcome: 'rejected', proposal: clone(proposal), task: clone(task) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 驳回任务'));
  await runtime.settle();
  runtime.click(byAria(runtime, '驳回提案 · 驳回摘要'));
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 0, 'opening feedback never sends');
  const areaNode = inputAria(runtime, '驳回反馈（可选，≤2000 字符）');
  assert.ok(areaNode);
  assert.equal(areaNode.type, 'textarea');
  assert.equal(areaNode.props.maxLength, 2000);
  runtime.change(areaNode, 'x'.repeat(2001));
  await runtime.settle();
  assert.equal(taskButton(runtime, '确认驳回').props.disabled, true, 'over-limit feedback disables confirm');
  assert.match(runtime.text(), /2001 \/ 2000/);
  const limitText = '反馈'.repeat(1000);
  assert.equal(limitText.length, 2000);
  runtime.change(inputAria(runtime, '驳回反馈（可选，≤2000 字符）'), limitText);
  await runtime.settle();
  assert.match(runtime.text(), /2000 \/ 2000/);
  assert.equal(taskButton(runtime, '确认驳回').props.disabled, false);
  runtime.click(taskButton(runtime, '确认驳回'));
  await runtime.settle();
  assert.deepEqual(Object.keys(payload).sort(), ['action', 'decision', 'expectedRevision', 'feedback', 'id', 'proposalId', 'requestId']);
  assert.equal(payload.decision, 'reject');
  assert.equal(payload.feedback, limitText);
  assert.equal('approve' in payload, false);
  assert.match(runtime.text(), /已驳回，未写入工作台/);
  assert.match(runtime.text(), /提案 · 已驳回/);
  assert.match(runtime.text(), /AI 草稿 · 人工驳回/);
  assert.equal(runtime.text().includes('AI 草稿 · AI 草稿'), false);
  assert.equal(byAria(runtime, '批准提案 · 驳回摘要'), undefined);
  assert.equal(byAria(runtime, '驳回提案 · 驳回摘要'), undefined);
});

test('uncertain and committing proposals explain reconcile, send it explicitly and terminal states expose no actions', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-reconcile', title: '对账任务', status: 'awaiting_review' });
  const commit = id => ({ requestId: `tc_${id}`, payloadDigest: 'b'.repeat(64), startedAt: 1000 });
  const proposals = [
    singleUpdateProposal(task, { id: 'p-uncertain', summary: '未知提案', status: 'uncertain', commit: commit('p-uncertain'), error: { code: 'UNCERTAIN' } }),
    singleUpdateProposal(task, { id: 'p-committing', summary: '提交中提案', status: 'committing', commit: commit('p-committing') }),
    singleUpdateProposal(task, { id: 'p-committed', summary: '已提交提案', status: 'committed', commit: commit('p-committed'), resultRevision: 2 }),
    singleUpdateProposal(task, { id: 'p-rejected', summary: '已驳回提案', status: 'rejected' }),
    singleUpdateProposal(task, { id: 'p-stale', summary: '已过期提案', status: 'stale' }),
    singleUpdateProposal(task, { id: 'p-withdrawn', summary: '已撤回提案', status: 'withdrawn' }),
  ];
  task.proposals = proposals;
  task.approvals = [{
    id: 'appr-commit', proposalId: 'p-committed', decision: 'approved', actor: 'owner',
    requestId: 'req-commit', decidedAt: 1800, resultRevision: 2, payloadDigest: 'b'.repeat(64),
  }];
  const decisions = [];
  const api = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action !== 'taskDecide') return undefined;
      decisions.push(clone(request));
      const target = task.proposals.find(item => item.id === request.proposalId);
      if (request.proposalId === 'p-uncertain') {
        target.status = 'committed';
        target.resultRevision = 3;
        return { ok: true, outcome: 'committed', reconciled: true, resultRevision: 3, proposal: clone(target), task: clone(task) };
      }
      if (request.proposalId === 'p-committing') {
        target.status = 'stale';
        return { ok: true, outcome: 'stale', stale: true, reconciled: true, proposal: clone(target), task: clone(task) };
      }
      throw Error('unexpected decision');
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 对账任务'));
  await runtime.settle();
  let text = runtime.text();
  assert.match(text, /结果未确认/);
  assert.match(text, /提交中（待核对）/);
  assert.match(text, /可能已经生效/);
  assert.match(text, /同一 requestId/);
  assert.match(text, /已提交/);
  assert.match(text, /已驳回/);
  assert.match(text, /已过期/);
  assert.match(text, /已撤回/);
  assert.match(text, /AI 草稿 · 提交结果未确认/);
  assert.match(text, /AI 草稿 · 未提交/);
  assert.equal(text.includes('AI 草稿 · 等待批准'), false, 'non-pending proposals never claim to await approval');
  assert.equal(text.includes('AI 草稿 · AI 草稿'), false, 'the fixed draft label is never duplicated');
  for (const summary of ['未知提案', '提交中提案', '已提交提案', '已驳回提案', '已过期提案', '已撤回提案']) {
    assert.equal(byAria(runtime, `批准提案 · ${summary}`), undefined, `no approve for ${summary}`);
    assert.equal(byAria(runtime, `驳回提案 · ${summary}`), undefined, `no reject for ${summary}`);
  }
  const reconcileUnknown = byAria(runtime, '对账提案 · 未知提案');
  const reconcileCommitting = byAria(runtime, '对账提案 · 提交中提案');
  assert.ok(reconcileUnknown);
  assert.ok(reconcileCommitting);
  for (const summary of ['已提交提案', '已驳回提案', '已过期提案', '已撤回提案']) {
    assert.equal(byAria(runtime, `对账提案 · ${summary}`), undefined);
  }
  runtime.click(reconcileUnknown);
  await runtime.settle();
  assert.equal(decisions.length, 1);
  assert.deepEqual(Object.keys(decisions[0]).sort(), ['action', 'decision', 'expectedRevision', 'id', 'proposalId', 'requestId']);
  assert.equal(decisions[0].decision, 'reconcile');
  assert.equal(decisions[0].proposalId, 'p-uncertain');
  assert.equal('feedback' in decisions[0], false);
  assert.match(runtime.text(), /已提交，生成修订 v3/);
  assert.equal(byAria(runtime, '对账提案 · 未知提案'), undefined);
  runtime.click(byAria(runtime, '对账提案 · 提交中提案'));
  await runtime.settle();
  assert.equal(decisions.length, 2);
  assert.equal(decisions[1].decision, 'reconcile');
  assert.match(runtime.text(), /提案已过期，未提交/);
  assert.equal(byAria(runtime, '对账提案 · 提交中提案'), undefined);
  text = runtime.text();
  assert.match(text, /工作台已有新修订/);
  assert.equal(api.calls.some(call => call.action === 'taskDecide' && call.decision === 'approve'), false, 'reconcile never sends approve');
});

test('pending proposal based on an older revision disables approval but allows reject', async t => {
  const board = makeBoard({ revision: 2 });
  const task = makeTask({ id: 'task-stale-base', title: '旧版提案任务', status: 'awaiting_review' });
  const proposal = singleUpdateProposal(task, { id: 'p-old-base', summary: '旧版提案', baseRevision: 1 });
  task.proposals = [proposal];
  const api = makeApi({ board, tasks: [task] });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 旧版提案任务'));
  await runtime.settle();
  assert.match(runtime.text(), /工作台已更新，本提案已失效；不会强制提交/);
  const approve = byAria(runtime, '批准提案 · 旧版提案');
  const reject = byAria(runtime, '驳回提案 · 旧版提案');
  assert.ok(approve);
  assert.equal(approve.props.disabled, true);
  assert.equal(runtime.click(approve), false);
  assert.ok(reject);
  assert.equal(reject.props.disabled, false);
  runtime.click(reject);
  await runtime.settle();
  assert.ok(inputAria(runtime, '驳回反馈（可选，≤2000 字符）'), 'stale pending can still be rejected');
  assert.equal(api.calls.some(call => call.action === 'taskDecide'), false);
});

test('approve STALE, UNCERTAIN and DENIED show readable hints and refresh into safe states', async t => {
  for (const scenario of [
    { code: 'STALE', expect: /工作台已有新修订/, status: 'stale', outcome: /提案 · 已过期/ },
    { code: 'UNCERTAIN', expect: /提交结果未确认：可能已生效/, status: 'uncertain', outcome: /结果未确认/ },
    { code: 'DENIED', expect: /当前连接或授权不可用/, status: 'pending', outcome: /提案 · 待审/ },
  ]) {
    const board = makeBoard();
    const task = makeTask({ id: `task-${scenario.code}`, title: `错误${scenario.code}`, status: 'awaiting_review' });
    const proposal = singleUpdateProposal(task, { id: `p-${scenario.code}`, summary: `摘要${scenario.code}` });
    task.proposals = [proposal];
    const api = makeApi({
      board, tasks: [task],
      onStudio: async request => {
        if (request.action !== 'taskDecide') return undefined;
        if (scenario.code === 'STALE') {
          proposal.status = 'stale';
          proposal.error = { code: 'STALE' };
          task.status = 'paused';
        } else if (scenario.code === 'UNCERTAIN') {
          proposal.status = 'uncertain';
          proposal.error = { code: 'UNCERTAIN' };
          proposal.commit = { requestId: `tc_${proposal.id}`, payloadDigest: 'c'.repeat(64), startedAt: 2000 };
        }
        throw Object.assign(new Error('raw approve hidden'), { code: scenario.code });
      },
    });
    const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
    await runtime.settle();
    runtime.click(byAria(runtime, `查看任务 · 错误${scenario.code}`));
    await runtime.settle();
    runtime.click(byAria(runtime, `批准提案 · 摘要${scenario.code}`));
    await runtime.settle();
    runtime.click(taskButton(runtime, '确认批准并提交'));
    await runtime.settle();
    const text = runtime.text();
    assert.ok(text.includes(`[${scenario.code}]`), `${scenario.code}: ${text.slice(-400)}`);
    assert.match(text, scenario.expect, scenario.code);
    assert.equal(text.includes('raw approve hidden'), false);
    assert.match(text, scenario.outcome, scenario.code);
    assert.ok(api.calls.some(call => call.action === 'taskList' && call.id === board.id));
    assert.ok(api.calls.some(call => call.action === 'taskGet' && call.taskId === task.id));
    if (scenario.code === 'UNCERTAIN') {
      assert.ok(byAria(runtime, `对账提案 · 摘要${scenario.code}`), 'uncertain state offers reconcile');
      assert.equal(byAria(runtime, `批准提案 · 摘要${scenario.code}`), undefined);
    }
    if (scenario.code === 'STALE') {
      assert.equal(byAria(runtime, `批准提案 · 摘要${scenario.code}`), undefined);
    }
    runtime.unmount();
  }
});

test('task controls require confirmation, gate by state and send exact pause/resume/cancel payloads', async t => {
  const board = makeBoard({ revision: 3 });
  const running = makeTask({
    id: 'task-running', title: '运行任务', status: 'running', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-live', taskId: 'task-running', status: 'running', endedAt: undefined })],
  });
  running.runs[0].status = 'running';
  delete running.runs[0].endedAt;
  const paused = makeTask({
    id: 'task-paused', title: '暂停任务', status: 'paused', pauseReason: 'user',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-done', taskId: 'task-paused', status: 'completed' })],
  });
  const tasks = [running, paused];
  const calls = [];
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action === 'taskPause') {
        calls.push(clone(request));
        running.status = 'paused';
        running.pauseReason = 'user';
        running.runs[0].status = 'cancelled';
        running.runs[0].error = { code: 'PAUSED' };
        running.runs[0].endedAt = 2100;
        return { ok: true, task: clone(running) };
      }
      if (request.action === 'taskResume') {
        calls.push(clone(request));
        running.status = 'running';
        delete running.pauseReason;
        running.runs.push(makeRun({ id: 'run-next', taskId: 'task-running', attempt: 2, status: 'queued', endedAt: undefined }));
        delete running.runs[1].endedAt;
        running.runs[1].status = 'queued';
        return { ok: true, task: clone(running) };
      }
      if (request.action === 'taskCancel') {
        calls.push(clone(request));
        running.status = 'cancelled';
        return { ok: true, task: clone(running) };
      }
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 运行任务'));
  await runtime.settle();
  const pause = byAria(runtime, '暂停 · 运行任务');
  const resume = byAria(runtime, '继续任务 · 运行任务');
  const cancel = byAria(runtime, '取消任务 · 运行任务');
  assert.equal(pause.props.disabled, false);
  assert.equal(resume.props.disabled, true, 'running tasks cannot resume');
  assert.equal(cancel.props.disabled, false);
  runtime.click(pause);
  await runtime.settle();
  assert.match(runtime.text(), /暂停会中止当前 Run/);
  assert.equal(calls.length, 0, 'first click only opens confirmation');
  assert.ok(byAria(runtime, '确认暂停 · 运行任务'));
  runtime.click(taskButton(runtime, '取消确认'));
  await runtime.settle();
  assert.equal(runtime.text().includes('暂停会中止当前 Run'), false);
  runtime.click(byAria(runtime, '暂停 · 运行任务'));
  await runtime.settle();
  runtime.click(byAria(runtime, '确认暂停 · 运行任务'));
  await runtime.settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['action', 'id', 'requestId', 'taskId']);
  assert.equal(calls[0].action, 'taskPause');
  assert.equal(calls[0].taskId, 'task-running');
  assert.match(calls[0].requestId, /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
  assert.match(runtime.text(), /暂停已确认/);
  assert.equal(byAria(runtime, '暂停 · 运行任务').props.disabled, true);
  assert.equal(byAria(runtime, '继续任务 · 运行任务').props.disabled, false, 'paused task can resume');

  runtime.click(byAria(runtime, '继续任务 · 运行任务'));
  await runtime.settle();
  assert.match(runtime.text(), /当前定义与当前授权/);
  assert.match(runtime.text(), /基于当前工作台修订发起一个新的 Run/);
  assert.equal(calls.length, 1);
  runtime.click(byAria(runtime, '确认继续（新 Run） · 运行任务'));
  await runtime.settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(Object.keys(calls[1]).sort(), ['action', 'expectedRevision', 'id', 'requestId', 'taskId']);
  assert.equal(calls[1].action, 'taskResume');
  assert.equal(calls[1].expectedRevision, 3, 'resume pins the current board revision');
  assert.equal(calls[1].taskId, 'task-running');
  assert.match(runtime.text(), /已发起新的 Run/);
  assert.equal(api.calls.some(call => call.action === 'taskResume' && call.expectedRevision !== 3), false);

  runtime.click(byAria(runtime, '取消任务 · 运行任务'));
  await runtime.settle();
  assert.match(runtime.text(), /取消会中止活动 Run/);
  runtime.click(byAria(runtime, '确认取消任务 · 运行任务'));
  await runtime.settle();
  assert.equal(calls.length, 3);
  assert.deepEqual(Object.keys(calls[2]).sort(), ['action', 'id', 'requestId', 'taskId']);
  assert.equal(calls[2].action, 'taskCancel');
  assert.match(runtime.text(), /任务已取消，待审提案已撤回/);
  for (const label of ['暂停 · 运行任务', '继续任务 · 运行任务', '取消任务 · 运行任务']) {
    assert.equal(byAria(runtime, label).props.disabled, true, `${label} disabled for cancelled task`);
  }
});

test('emergency stop and enable are explicit confirmations, refresh halted state and never auto-resume', async t => {
  const board = makeBoard({ revision: 2 });
  const paused = makeTask({
    id: 'task-paused', title: '暂停待续', status: 'paused', pauseReason: 'stop-all',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-stop', taskId: 'task-paused', status: 'cancelled', error: { code: 'HALTED' } })],
  });
  const tasks = [paused];
  let halted = false;
  const calls = [];
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action === 'taskList') return listOk(board, tasks, halted ? { halted: true, haltedAt: 3000 } : {});
      if (request.action === 'taskGet') {
        const task = tasks.find(item => item.id === request.taskId);
        return getOk(board, task, halted ? { halted: true, haltedAt: 3000 } : {});
      }
      if (request.action === 'taskStopAll') {
        calls.push(clone(request));
        halted = true;
        return { ok: true, halted: true, haltedAt: 3000 };
      }
      if (request.action === 'taskEnable') {
        calls.push(clone(request));
        halted = false;
        return { ok: true, halted: false };
      }
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 暂停待续'));
  await runtime.settle();
  assert.equal(byAria(runtime, '继续任务 · 暂停待续').props.disabled, false);
  assert.equal(byAria(runtime, '紧急停止').props.disabled, false);
  assert.equal(byAria(runtime, '解除停止').props.disabled, true);
  runtime.click(byAria(runtime, '紧急停止'));
  await runtime.settle();
  assert.match(runtime.text(), /会立即中止本板全部活动 Run、清空排队/);
  assert.equal(calls.length, 0);
  runtime.click(taskButton(runtime, '确认紧急停止'));
  await runtime.settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['action', 'id', 'requestId']);
  assert.equal(calls[0].action, 'taskStopAll');
  assert.match(runtime.text(), /已紧急停止/);
  assert.match(runtime.text(), /停止时间/);
  assert.match(runtime.text(), /已紧急停止本板任务/);
  assert.equal(byAria(runtime, '紧急停止').props.disabled, true);
  assert.equal(byAria(runtime, '解除停止').props.disabled, false);
  assert.equal(byAria(runtime, '继续任务 · 暂停待续').props.disabled, true, 'halted blocks resume');
  assert.equal(byAria(runtime, '暂停 · 暂停待续').props.disabled, true);
  assert.equal(api.calls.some(call => call.action === 'taskResume'), false, 'halting never resumes automatically');

  runtime.click(byAria(runtime, '解除停止'));
  await runtime.settle();
  assert.match(runtime.text(), /恢复发起、继续和批准；不会自动继续或重试任何已中断任务/);
  assert.equal(calls.length, 1);
  runtime.click(taskButton(runtime, '确认解除停止'));
  await runtime.settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(Object.keys(calls[1]).sort(), ['action', 'id', 'requestId']);
  assert.equal(calls[1].action, 'taskEnable');
  assert.match(runtime.text(), /已解除停止；不会自动继续任务/);
  assert.equal(runtime.find(node => String(node.props?.className || '').includes('wsc-flag')
    && runtime.textOf(node).includes('已紧急停止')), undefined, 'header halt flag is cleared');
  assert.equal(byAria(runtime, '解除停止').props.disabled, true);
  assert.equal(byAria(runtime, '紧急停止').props.disabled, false);
  assert.equal(byAria(runtime, '继续任务 · 暂停待续').props.disabled, false);
  assert.equal(api.calls.some(call => call.action === 'taskResume'), false, 'lifting a halt does not auto-resume');
});

test('archived boards render tasks read-only with every write control disabled', async t => {
  const board = makeBoard({ archived: true });
  const task = makeTask({ id: 'task-arch', title: '归档任务', status: 'paused', templateKey: 'plan_restock', roleKey: 'replenishment_planner' });
  const proposal = singleUpdateProposal(task, { id: 'p-arch', summary: '归档提案' });
  task.proposals = [proposal];
  const api = makeApi({ board, tasks: [task] });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 归档任务'));
  await runtime.settle();
  assert.match(runtime.text(), /工作台已归档：任务与草稿只读/);
  for (const label of ['发起任务', '紧急停止', '解除停止']) {
    const button = byAria(runtime, label);
    assert.ok(button, label);
    assert.equal(button.props.disabled, true, `${label} disabled when archived`);
  }
  for (const label of ['暂停 · 归档任务', '继续任务 · 归档任务', '取消任务 · 归档任务']) {
    assert.equal(byAria(runtime, label).props.disabled, true, `${label} disabled when archived`);
  }
  assert.equal(byAria(runtime, '批准提案 · 归档提案').props.disabled, true);
  assert.equal(byAria(runtime, '驳回提案 · 归档提案').props.disabled, true);
  assert.equal(api.calls.some(call => ['taskStart', 'taskPause', 'taskResume', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide'].includes(call.action)), false);
});

test('polling is single-flight, disconnect aborts in-flight requests and freezes writes, and unmount clears timers', async t => {
  const board = makeBoard();
  const task = makeTask({
    id: 'task-poll', title: '轮询中任务', status: 'running', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-poll', taskId: 'task-poll', status: 'running', endedAt: undefined })],
  });
  task.runs[0].status = 'running';
  delete task.runs[0].endedAt;
  const counts = { list: 0, get: 0 }, aborted = [];
  const api = makeApi({
    board, tasks: [task],
    onStudio: (request, signal) => {
      if (request.action === 'taskList') {
        counts.list++;
        if (counts.list > 1) return new Promise((resolve, reject) => {
          const abort = () => { aborted.push('list'); reject(Object.assign(new Error('aborted'), { code: 'ABORTED' })); };
          if (signal?.aborted) return abort();
          signal?.addEventListener('abort', abort, { once: true });
        });
      }
      if (request.action === 'taskGet') {
        counts.get++;
        if (counts.get > 1) return new Promise((resolve, reject) => {
          const abort = () => { aborted.push('get'); reject(Object.assign(new Error('aborted'), { code: 'ABORTED' })); };
          if (signal?.aborted) return abort();
          signal?.addEventListener('abort', abort, { once: true });
        });
      }
      return undefined;
    },
  });
  const { runtime, setIssue } = mountTasks(t, { board, api: api.api, pollMs: 15 });
  await runtime.settle();
  assert.equal(counts.list, 1);
  assert.equal(counts.get, 0, 'no task detail is loaded until selected');
  runtime.click(byAria(runtime, '查看任务 · 轮询中任务'));
  await runtime.settle();
  assert.equal(counts.get, 1);
  await wait(60);
  runtime.flush();
  assert.equal(counts.list, 2, 'only one poll request may be in flight');
  assert.equal(counts.get, 1, 'detail poll waits behind the single in-flight list poll');
  setIssue({ code: 'DISCONNECTED' });
  await runtime.settle();
  assert.match(runtime.text(), /连接已断开：已停止轮询并中止在途请求/);
  assert.equal(aborted.includes('list'), true, 'disconnect aborts the in-flight poll');
  for (const label of ['刷新任务', '发起任务', '紧急停止']) {
    assert.equal(byAria(runtime, label).props.disabled, true, `${label} frozen while disconnected`);
  }
  for (const label of ['暂停 · 轮询中任务', '继续任务 · 轮询中任务', '取消任务 · 轮询中任务']) {
    assert.equal(byAria(runtime, label).props.disabled, true, `${label} frozen while disconnected`);
  }
  const afterDisconnect = { ...counts };
  await wait(60);
  runtime.flush();
  assert.deepEqual(counts, afterDisconnect, 'no timer retries after disconnect');
  runtime.unmount();
  await wait(50);
  assert.deepEqual(counts, afterDisconnect, 'unmount leaves no polling timer');
});

test('reloaded interrupted, paused and uncertain states are shown without automatic resume, retry or approval', async t => {
  const board = makeBoard();
  const paused = makeTask({
    id: 'task-interrupted', title: '中断任务', status: 'paused', pauseReason: 'restart', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', proposals: [], drafts: [], approvals: [],
    runs: [makeRun({ id: 'run-int', taskId: 'task-interrupted', status: 'interrupted', error: { code: 'INTERRUPTED' } })],
  });
  const waiting = makeTask({ id: 'task-uncertain', title: '待核对任务', status: 'awaiting_review', templateKey: 'plan_restock', roleKey: 'replenishment_planner' });
  waiting.proposals = [singleUpdateProposal(waiting, {
    id: 'p-reload', summary: '重载未知提案', status: 'uncertain',
    commit: { requestId: 'tc_p-reload', payloadDigest: 'd'.repeat(64), startedAt: 1000 }, error: { code: 'UNCERTAIN' },
  })];
  const api = makeApi({ board, tasks: [paused, waiting], pollMs: 20 });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 20 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 中断任务'));
  await runtime.settle();
  let text = runtime.text();
  assert.match(text, /已暂停/);
  assert.match(text, /宿主重启/);
  assert.match(text, /已中断/);
  assert.match(text, /\[INTERRUPTED\]/);
  assert.equal(byAria(runtime, '暂停 · 中断任务').props.disabled, true);
  assert.equal(byAria(runtime, '继续任务 · 中断任务').props.disabled, false);
  runtime.click(byAria(runtime, '查看任务 · 待核对任务'));
  await runtime.settle();
  text = runtime.text();
  assert.match(text, /结果未确认/);
  assert.ok(byAria(runtime, '对账提案 · 重载未知提案'));
  assert.equal(byAria(runtime, '批准提案 · 重载未知提案'), undefined);
  await wait(70);
  await runtime.settle();
  for (const action of ['taskStart', 'taskResume', 'taskPause', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide']) {
    assert.equal(api.calls.some(call => call.action === action), false, `${action} is never automatic after reload`);
  }
});

test('English locale, contextual aria labels, native controls and status roles remain accessible', async t => {
  const board = makeBoard();
  const task = makeTask({ id: 'task-en', title: 'Contract review', status: 'awaiting_review' });
  const proposal = singleUpdateProposal(task, { id: 'p-en', summary: 'Update risk and report' });
  task.proposals = [proposal];
  const api = makeApi({ board, tasks: [task] });
  const { runtime } = mountTasks(t, { board, api: api.api, locale: 'en', pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, 'View task · Contract review'));
  await runtime.settle();
  const text = runtime.text();
  for (const expected of [
    'Tasks', 'Start task', 'Active tasks', 'Awaiting review', 'Latest run', 'Pending review', 'Drafts',
    'Task budget', 'Pause', 'Resume task', 'Cancel task', 'Approve…', 'Reject…',
    'Update risk and report', 'Summary', 'Proposal',
  ]) assert.ok(text.includes(expected), `English UI contains ${expected}`);
  assert.equal(runtime.find(node => node.props?.['data-tasks-panel'] === 'true').props['aria-label'], 'Tasks');
  assert.ok(byAria(runtime, 'Pause · Contract review'));
  assert.ok(byAria(runtime, 'Resume task · Contract review'));
  assert.ok(byAria(runtime, 'Cancel task · Contract review'));
  assert.ok(byAria(runtime, 'Approve proposal · Update risk and report'));
  assert.ok(byAria(runtime, 'Reject proposal · Update risk and report'));
  assert.ok(byAria(runtime, 'View task · Contract review'));
  const toggles = runtime.elements().filter(node => typeof node.props?.onClick === 'function');
  assert.ok(toggles.length > 5);
  for (const node of toggles) {
    assert.equal(node.type, 'button', 'only native buttons receive click handlers');
    assert.equal(node.props.type, 'button', 'button defaults to type=button');
    assert.notEqual(node.props.tabIndex, -1);
  }
  assert.equal(runtime.find(node => node.props?.role === 'alert' && runtime.textOf(node).length > 0), undefined);
  runtime.click(byAria(runtime, 'Start task'));
  await runtime.settle();
  fillSelect(runtime, 'Task template', 'plan_restock');
  await runtime.settle();
  assert.equal(selectAria(runtime, 'Task template').props['aria-label'], 'Task template');
  assert.equal(inputAria(runtime, 'Task title (optional)').props['aria-label'], 'Task title (optional)');
  assert.ok(checkbox(runtime, 'I consent to start this task'));
  assert.match(runtime.text(), /No model route|Model list not loaded|Model A/);
});

test('Escape cancels control, approve and reject confirmations without sending any request', async t => {
  const board = makeBoard();
  const waiting = makeTask({ id: 'task-esc', title: 'Escape审批任务', status: 'awaiting_review' });
  waiting.proposals = [singleUpdateProposal(waiting, { id: 'p-esc', summary: 'Esc提案' })];
  const running = makeTask({
    id: 'task-esc-run', title: 'Escape运行任务', status: 'running', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-esc', taskId: 'task-esc-run', status: 'running' })],
  });
  delete running.runs[0].endedAt;
  const api = makeApi({ board, tasks: [waiting, running] });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · Escape审批任务'));
  await runtime.settle();
  const groupByLabel = label => runtime.find(node => node.type === 'div' && node.props?.role === 'group'
    && node.props['aria-label'] === label);
  runtime.click(byAria(runtime, '批准提案 · Esc提案'));
  await runtime.settle();
  let group = groupByLabel('批准… · Esc提案');
  assert.ok(group, 'approve confirmation group');
  assert.match(runtime.text(), /将提交 1 项变更，基于修订 v1/);
  group.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  await runtime.settle();
  assert.equal(runtime.text().includes('将提交 1 项变更'), false, 'Escape closes the approve confirmation');

  runtime.click(byAria(runtime, '驳回提案 · Esc提案'));
  await runtime.settle();
  group = groupByLabel('驳回… · Esc提案');
  assert.ok(group, 'reject confirmation group');
  assert.ok(inputAria(runtime, '驳回反馈（可选，≤2000 字符）'));
  group.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  await runtime.settle();
  assert.equal(inputAria(runtime, '驳回反馈（可选，≤2000 字符）'), undefined, 'Escape closes the reject feedback');

  runtime.click(byAria(runtime, '查看任务 · Escape运行任务'));
  await runtime.settle();
  runtime.click(byAria(runtime, '暂停 · Escape运行任务'));
  await runtime.settle();
  group = groupByLabel('确认任务操作');
  assert.ok(group, 'control confirmation group');
  assert.match(runtime.text(), /暂停会中止当前 Run/);
  group.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  await runtime.settle();
  assert.equal(runtime.text().includes('暂停会中止当前 Run'), false, 'Escape closes the control confirmation');
  assert.equal(api.calls.some(call => ['taskStart', 'taskResume', 'taskPause', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide']
    .includes(call.action)), false, 'Escape never sends a write request');
});

test('text and json drafts render as inert literal text with fixed AI draft labels and no injected HTML', async t => {
  const board = makeBoard();
  const drafts = [
    makeDraft({ draftId: 'd-text', title: '纯文本草稿', kind: 'text' }),
    makeDraft({ draftId: 'd-json', title: '结构化草稿', kind: 'json' }),
  ];
  const task = makeTask({ id: 'task-drafts', title: '草稿预览任务', status: 'completed', drafts, proposals: [], approvals: [] });
  const payload = '<img src=x onerror=alert(1)> & "quoted" <script>alert(2)</script>';
  const api = makeApi({
    board, tasks: [task],
    draftText: request => ({
      text: request.draftId === 'd-json' ? JSON.stringify({ draftId: 'd-json', payload }) : payload,
      title: request.draftId === 'd-json' ? '结构化草稿' : '纯文本草稿',
    }),
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 草稿预览任务'));
  await runtime.settle();
  assert.match(runtime.text(), /纯文本草稿/);
  assert.match(runtime.text(), /结构化草稿/);
  runtime.click(byAria(runtime, '预览草稿 · 纯文本草稿 · r1'));
  await runtime.settle();
  assert.ok(runtime.text().includes(payload), 'text draft content is shown verbatim as text');
  assert.equal(runtime.find(node => ['script', 'img', 'iframe'].includes(node.type)), undefined);
  runtime.click(byAria(runtime, '预览草稿 · 结构化草稿 · r1'));
  await runtime.settle();
  assert.ok(runtime.text().includes(JSON.stringify({ draftId: 'd-json', payload })), 'json draft is not parsed into markup');
  assert.equal(runtime.find(node => ['script', 'img', 'iframe'].includes(node.type)), undefined);
  assert.equal(runtime.elements().some(node => 'dangerouslySetInnerHTML' in node.props), false);
  assert.ok((runtime.text().match(/AI 草稿/g) || []).length >= 2, 'drafts carry the fixed AI draft label');
});

test('task list and detail errors render code hints and recover only through an explicit reload', async t => {
  const board = makeBoard();
  const task = makeTask({
    id: 'task-err', title: '错误恢复任务', status: 'paused', pauseReason: 'user',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [],
  });
  let listFails = true, getFails = true;
  const api = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action === 'taskList' && listFails) throw Object.assign(new Error('raw secret list'), { code: 'UNAVAILABLE' });
      if (request.action === 'taskGet' && getFails) throw Object.assign(new Error('raw secret get'), { code: 'UNAVAILABLE' });
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  let text = runtime.text();
  assert.match(text, /\[UNAVAILABLE\]/);
  assert.equal(text.includes('raw secret'), false, 'raw host errors are never rendered');
  assert.ok(runtime.buttons().some(node => runtime.textOf(node).trim() === '刷新任务'), 'list error offers explicit reload');
  assert.ok(runtime.find(node => node.props?.role === 'alert' && runtime.textOf(node).includes('[UNAVAILABLE]')));
  listFails = false;
  const reload = runtime.buttons().find(node => runtime.textOf(node).trim() === '刷新任务');
  assert.equal(runtime.click(reload), true);
  await runtime.settle();
  const view = byAria(runtime, '查看任务 · 错误恢复任务');
  assert.ok(view, 'list recovers after explicit reload');
  runtime.click(view);
  await runtime.settle();
  text = runtime.text();
  assert.match(text, /\[UNAVAILABLE\]/);
  assert.equal(text.includes('raw secret'), false, 'raw detail errors are never rendered');
  assert.equal(text.includes('任务详情 · 错误恢复任务'), false, 'failed detail is not presented as loaded');
  getFails = false;
  runtime.click(byAria(runtime, '刷新任务'));
  await runtime.settle();
  assert.match(runtime.text(), /任务详情 · 错误恢复任务/);
  assert.equal(runtime.text().includes('[UNAVAILABLE]'), false, 'detail recovers after explicit reload');
});

test('UNCERTAIN start locks every field, close/reopen and model reload until explicit verification, then replays the original request', async t => {
  const board = makeBoard({ revision: 1 });
  const tasks = [];
  let mode = 'UNCERTAIN';
  const created = makeTask({
    id: 'task-uncertain-replay', title: '原始标题', status: 'queued',
    templateKey: 'review_contract', roleKey: 'contract_reviewer', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-uncertain-replay', taskId: 'task-uncertain-replay', status: 'queued', calls: 0, steps: [], usage: { available: false, calls: 0, unavailableCalls: 0, totals: {} } })],
  });
  delete created.runs[0].endedAt;
  let starts = 0;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      starts++;
      if (mode === 'UNCERTAIN') throw Object.assign(new Error('network lost after accept'), { code: 'UNCERTAIN' });
      tasks.push(created);
      return { ok: true, task: clone(created) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { title: '原始标题', root: 'C:\\Authorized\\One', checkRoot: true });
  const submit = () => taskButton(runtime, '同意并开始');
  assert.equal(submit().props.disabled, false);
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  assert.equal(starts, 1);
  const firstPayload = clone(api.calls.filter(call => call.action === 'taskStart').at(-1));
  assert.match(runtime.text(), /\[UNCERTAIN\]/);
  assert.equal(submit().props.disabled, true, 'UNCERTAIN locks the submit button');
  const modelCallsBefore = api.aiCalls.length;
  for (const [label, node] of [
    ['template', selectAria(runtime, '任务模板')],
    ['single input', selectAria(runtime, '选择合同')],
    ['title', inputAria(runtime, '任务标题（可选）')],
    ['root', inputAria(runtime, '授权只读资料目录')],
    ['root consent', checkbox(runtime, '仅本任务只读该目录')],
    ['general consent', checkbox(runtime, '我明确同意用所选模型发起本次任务')],
    ['model', selectAria(runtime, '任务模型')],
    ['reload models', taskButton(runtime, '重新加载模型')],
    ['close form', taskButton(runtime, '收起发起表单')],
    ['header start toggle', taskButton(runtime, '发起任务')],
  ]) {
    assert.ok(node, `${label} control exists`);
    assert.equal(node.props.disabled, true, `${label} is disabled while UNCERTAIN`);
  }
  // Handlers must also refuse direct mutation attempts (defense in depth; the
  // deterministic runtime calls onChange even on disabled inputs).
  runtime.change(selectAria(runtime, '任务模板'), 'plan_restock');
  runtime.change(selectAria(runtime, '选择合同'), 'missing');
  runtime.change(inputAria(runtime, '任务标题（可选）'), 'changed after uncertain');
  runtime.change(inputAria(runtime, '授权只读资料目录'), 'C:\\Authorized\\Two');
  runtime.change(checkbox(runtime, '仅本任务只读该目录'), false);
  runtime.change(selectAria(runtime, '任务模型'), '1');
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), false);
  runtime.click(taskButton(runtime, '重新加载模型'));
  runtime.click(taskButton(runtime, '收起发起表单'));
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(api.aiCalls.length, modelCallsBefore, 'model catalog is never reloaded while locked');
  assert.equal(runtime.text().includes('发起受控任务'), true, 'form stays open');
  assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract');
  assert.equal(selectAria(runtime, '选择合同').props.value, 'c1');
  assert.equal(inputAria(runtime, '任务标题（可选）').props.value, '原始标题');
  assert.equal(inputAria(runtime, '授权只读资料目录').props.value, 'C:\\Authorized\\One');
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.checked, true);
  assert.equal(selectAria(runtime, '任务模型').props.value, '0');
  assert.equal(checkbox(runtime, '我明确同意用所选模型发起本次任务').props.checked, true);
  assert.equal(submit().props.disabled, true, 'still locked after attempted bypasses');
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'no second start while locked');

  // The board moved on while the form waited; the explicit check refreshes the
  // snapshot, then the unchanged form replays the exact original request body
  // and requestId (including its original expectedRevision) for Host receipt replay.
  board.revision = 2;
  mode = 'OK';
  const check = taskButton(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  assert.equal(runtime.click(check), true);
  await runtime.settle();
  assert.equal(submit().props.disabled, false, 'only explicit successful verification unlocks');
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  const taskStarts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(taskStarts.length, 2);
  assert.equal(taskStarts[1].requestId, taskStarts[0].requestId, 'same idempotent requestId after checking');
  assert.deepEqual(taskStarts[1], firstPayload, 'the original request body is replayed unchanged');
  assert.equal(taskStarts[1].expectedRevision, 1);
  assert.match(runtime.text(), /任务详情 · 原始标题/);
});

test('changing or clearing the authorized root revokes prior root consent and requires consent for the new directory', async t => {
  const board = makeBoard();
  const tasks = [];
  let payload = null;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      payload = clone(request);
      const created = makeTask({ id: 'task-root-new', title: '新目录任务', status: 'queued', proposals: [], drafts: [], runs: [] });
      tasks.push(created);
      return { ok: true, task: clone(created) };
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { root: 'C:\\Authorized\\One', checkRoot: true });
  const submit = () => taskButton(runtime, '同意并开始');
  const rootInput = () => inputAria(runtime, '授权只读资料目录');
  assert.equal(submit().props.disabled, false, 'consent to directory One enables submit');
  runtime.change(rootInput(), 'C:\\Authorized\\Two');
  await runtime.settle();
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.checked, false, 'changing the root clears prior consent');
  assert.equal(checkbox(runtime, '我明确同意用所选模型发起本次任务').props.checked, true, 'general model consent is untouched');
  assert.equal(submit().props.disabled, true, 'new directory requires fresh root consent');
  runtime.change(rootInput(), '');
  await runtime.settle();
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.checked, false);
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.disabled, true, 'no root means nothing to consent to');
  runtime.change(rootInput(), 'C:\\Authorized\\Two');
  await runtime.settle();
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.checked, false, 're-entering a directory does not restore old consent');
  assert.equal(submit().props.disabled, true);
  runtime.change(checkbox(runtime, '仅本任务只读该目录'), true);
  await runtime.settle();
  assert.equal(checkbox(runtime, '仅本任务只读该目录').props.checked, true);
  assert.equal(submit().props.disabled, false, 'fresh consent for directory Two enables submit');
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  assert.equal(payload.root, 'C:\\Authorized\\Two');
  assert.equal(payload.consent, true);
  assert.equal('rootConsent' in payload, false, 'only the single explicit consent boolean is sent');
});

test('approval uses the highest board revision across list and detail snapshots', async t => {
  const board = makeBoard({ revision: 1 });
  const task = makeTask({ id: 'task-newer-detail', title: '较新详情任务', status: 'awaiting_review' });
  task.proposals = [singleUpdateProposal(task, { id: 'p-newer-detail', summary: '较新详情提案' })];
  const api = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action === 'taskList') return listOk(board, [task], { boardRevision: 1, halted: false });
      if (request.action === 'taskGet') return getOk(board, task, { boardRevision: 2, halted: false });
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 较新详情任务'));
  await runtime.settle();
  const text = runtime.text();
  assert.match(text, /工作台修订 · v2/, 'the detail snapshot advances the shown revision');
  assert.equal(byAria(runtime, '批准提案 · 较新详情提案').props.disabled, true, 'older list revision cannot re-enable approve');
  assert.equal(byAria(runtime, '驳回提案 · 较新详情提案').props.disabled, false, 'reject remains available');
});

test('halted reported only by the detail snapshot keeps resume and halt controls disabled', async t => {
  const board = makeBoard({ revision: 1 });
  const task = makeTask({
    id: 'task-halt-detail', title: '详情已停止任务', status: 'paused', pauseReason: 'stop-all',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [], runs: [],
  });
  const api = makeApi({
    board, tasks: [task],
    onStudio: async request => {
      if (request.action === 'taskList') return listOk(board, [task], { halted: false });
      if (request.action === 'taskGet') return getOk(board, task, { halted: true, haltedAt: 3000 });
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 详情已停止任务'));
  await runtime.settle();
  assert.match(runtime.text(), /已紧急停止/);
  assert.equal(byAria(runtime, '继续任务 · 详情已停止任务').props.disabled, true, 'detail halted blocks resume even if list is stale');
  assert.equal(byAria(runtime, '紧急停止').props.disabled, true);
  assert.equal(byAria(runtime, '解除停止').props.disabled, false);
});

test('control confirmation buttons disable on disconnect and archive without sending any write', async t => {
  const board = makeBoard();
  const running = makeTask({
    id: 'task-confirm-run', title: '确认运行任务', status: 'running', templateKey: 'plan_restock',
    roleKey: 'replenishment_planner', proposals: [], drafts: [],
    runs: [makeRun({ id: 'run-confirm-run', taskId: 'task-confirm-run', status: 'running' })],
  });
  delete running.runs[0].endedAt;
  const api = makeApi({
    board, tasks: [running],
    onStudio: async request => (['taskPause', 'taskResume', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide', 'taskStart'].includes(request.action)
      ? { ok: true } : undefined),
  });
  const { runtime, setIssue } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 确认运行任务'));
  await runtime.settle();
  runtime.click(byAria(runtime, '暂停 · 确认运行任务'));
  await runtime.settle();
  const confirmPause = byAria(runtime, '确认暂停 · 确认运行任务');
  assert.ok(confirmPause);
  assert.equal(confirmPause.props.disabled, false);
  setIssue({ code: 'DISCONNECTED' });
  await runtime.settle();
  assert.equal(byAria(runtime, '确认暂停 · 确认运行任务').props.disabled, true, 'disconnect visually disables confirmation');
  assert.equal(runtime.click(byAria(runtime, '确认暂停 · 确认运行任务')), false);
  assert.equal(api.calls.some(call => call.action === 'taskPause'), false);

  const board2 = makeBoard({ revision: 2 });
  const paused = makeTask({
    id: 'task-confirm-pause', title: '确认暂停任务', status: 'paused', pauseReason: 'user',
    templateKey: 'plan_restock', roleKey: 'replenishment_planner', proposals: [], drafts: [], runs: [],
  });
  const api2 = makeApi({ board: board2, tasks: [paused] });
  const mounted = mountTasks(t, { board: board2, api: api2.api, pollMs: 1000 });
  await mounted.runtime.settle();
  mounted.runtime.click(byAria(mounted.runtime, '查看任务 · 确认暂停任务'));
  await mounted.runtime.settle();
  mounted.runtime.click(byAria(mounted.runtime, '继续任务 · 确认暂停任务'));
  await mounted.runtime.settle();
  const confirmResume = byAria(mounted.runtime, '确认继续（新 Run） · 确认暂停任务');
  assert.ok(confirmResume);
  assert.equal(confirmResume.props.disabled, false);
  mounted.setBoard({ ...board2, archived: true });
  await mounted.runtime.settle();
  assert.match(mounted.runtime.text(), /工作台已归档/);
  assert.equal(byAria(mounted.runtime, '确认继续（新 Run） · 确认暂停任务').props.disabled, true, 'archive visually disables confirmation');
  assert.equal(mounted.runtime.click(byAria(mounted.runtime, '确认继续（新 Run） · 确认暂停任务')), false);
  assert.equal(api2.calls.some(call => ['taskPause', 'taskResume', 'taskCancel', 'taskStopAll', 'taskEnable', 'taskDecide', 'taskStart'].includes(call.action)), false);
});

test('draft preview retries a failed first page and clears the old error after a successful load more', async t => {
  const board = makeBoard();
  const draft = makeDraft();
  const task = makeTask({ id: 'task-draft-retry', title: '草稿重试任务', status: 'completed', drafts: [draft], proposals: [], approvals: [] });
  const tail = 'TAIL-DRAFT-END';
  const fullText = 'A'.repeat(16000) + tail;
  let initialFail = true, moreFail = true;
  const api = makeApi({
    board, tasks: [task],
    draftText: () => ({ text: fullText, title: '审阅报告' }),
    onStudio: async request => {
      if (request.action !== 'taskDraft') return undefined;
      const offset = request.offset ?? 0;
      if (offset === 0 && initialFail) {
        initialFail = false;
        throw Object.assign(new Error('raw draft secret'), { code: 'UNAVAILABLE' });
      }
      if (offset > 0 && moreFail) {
        moreFail = false;
        throw Object.assign(new Error('raw more secret'), { code: 'UNAVAILABLE' });
      }
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  runtime.click(byAria(runtime, '查看任务 · 草稿重试任务'));
  await runtime.settle();
  runtime.click(byAria(runtime, '预览草稿 · 审阅报告 · r1'));
  await runtime.settle();
  let text = runtime.text();
  assert.match(text, /\[UNAVAILABLE\]/);
  assert.equal(text.includes('raw draft secret'), false, 'raw draft errors never render');
  const retry = taskButton(runtime, '重试读取草稿');
  assert.ok(retry, 'failed first page exposes an explicit retry');
  assert.ok(String(retry.props['aria-label']).startsWith('重试读取草稿'));
  assert.equal(runtime.click(retry), true);
  await runtime.settle();
  text = runtime.text();
  assert.equal(text.includes('[UNAVAILABLE]'), false, 'successful retry clears the old issue');
  assert.ok(text.includes('A'.repeat(100)), 'first page loaded');
  const more = () => runtime.buttons().find(node => String(node.props['aria-label'] || '').startsWith('加载下一页草稿'));
  assert.ok(more());
  assert.equal(runtime.click(more()), true);
  await runtime.settle();
  text = runtime.text();
  assert.match(text, /\[UNAVAILABLE\]/);
  assert.equal(text.includes('raw more secret'), false);
  assert.ok(more(), 'load-more button stays available for retry after failure');
  assert.equal(runtime.click(more()), true);
  await runtime.settle();
  text = runtime.text();
  assert.equal(text.includes('TAIL-DRAFT-END'), true, 'second page appended');
  assert.equal(text.includes('[UNAVAILABLE]'), false, 'successful load more clears the stale error');
  assert.match(text, /已到草稿末尾/);
  const draftCalls = api.calls.filter(call => call.action === 'taskDraft');
  assert.equal(draftCalls.filter(call => (call.offset ?? 0) === 0).length, 2, 'first page retried explicitly once');
  assert.equal(draftCalls.filter(call => call.offset === 16000).length, 2, 'load more retried explicitly once');
});

test('disconnect during an in-flight start keeps the original requestId locked and replays one accepted task after explicit verification', async t => {
  const board = makeBoard({ revision: 1 });
  const tasks = [];
  const created = makeTask({
    id: 'task-accepted-before-disconnect', title: '制定补货计划', status: 'awaiting_review',
    templateKey: 'review_contract', roleKey: 'contract_reviewer', proposals: [], drafts: [],
  });
  let first = true;
  const api = makeApi({
    board, tasks,
    onStudio: async (request, signal) => {
      if (request.action !== 'taskStart') return undefined;
      if (first) {
        first = false;
        tasks.push(created); // the server accepted the start before the link dropped
        return await new Promise((resolve, reject) => {
          const abort = () => reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }));
          if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
        });
      }
      return { ok: true, task: clone(created) };
    },
  });
  const { runtime, setIssue } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { title: '制定补货计划' });
  const submit = () => taskButton(runtime, '同意并开始');
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1);
  assert.equal(runtime.text().includes('正在发起任务…'), true);
  const firstPayload = clone(api.calls.filter(call => call.action === 'taskStart')[0]);

  setIssue({ code: 'DISCONNECTED' });
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/);
  assert.equal(tasks.length, 1);
  setIssue(null);
  await runtime.settle();
  const modelCalls = api.aiCalls.length;
  assert.match(runtime.text(), /发起结果未确认/);
  for (const node of [
    selectAria(runtime, '任务模板'), selectAria(runtime, '任务模型'), inputAria(runtime, '任务标题（可选）'),
    checkbox(runtime, '我明确同意用所选模型发起本次任务'), taskButton(runtime, '收起发起表单'),
    taskButton(runtime, '重新加载模型'), taskButton(runtime, '发起任务'), submit(),
  ]) {
    assert.ok(node);
    assert.equal(node.props.disabled, true, 'disconnect-aborted start keeps every control locked after reconnect');
  }
  // Handler-level bypass attempts are refused too (the deterministic runtime
  // still invokes onChange on disabled controls).
  runtime.change(inputAria(runtime, '任务标题（可选）'), 'changed after disconnect');
  runtime.change(selectAria(runtime, '任务模板'), 'plan_restock');
  runtime.change(selectAria(runtime, '任务模型'), '1');
  runtime.change(checkbox(runtime, '我明确同意用所选模型发起本次任务'), false);
  runtime.click(taskButton(runtime, '重新加载模型'));
  runtime.click(taskButton(runtime, '收起发起表单'));
  runtime.click(taskButton(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(api.aiCalls.length, modelCalls);
  assert.equal(inputAria(runtime, '任务标题（可选）').props.value, '制定补货计划');
  assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract');
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'no new request while uncertain');

  const check = taskButton(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  assert.equal(runtime.click(check), true);
  await runtime.settle();
  assert.equal(runtime.text().includes('发起结果未确认'), false, 'successful explicit check unlocks');
  assert.equal(submit().props.disabled, false);
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].requestId, firstPayload.requestId, 'the original idempotent requestId is replayed');
  assert.deepEqual(starts[1], firstPayload, 'the original body including expectedRevision is replayed unchanged');
  assert.equal(tasks.length, 1, 'the accepted task is reused, never duplicated');
  assert.match(runtime.text(), /任务详情 · 制定补货计划/);
});

test('ambiguous transport start failures lock the request and retry with a new id only after checking an edited form', async t => {
  const board = makeBoard({ revision: 1 });
  const tasks = [];
  let mode = 'UNAVAILABLE';
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      throw Object.assign(new Error('raw transport secret'), { code: mode });
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { title: '初始标题' });
  const submit = () => taskButton(runtime, '同意并开始');
  const ambiguousIds = [];
  let expectedTitle = '初始标题';
  for (const [index, code] of ['UNAVAILABLE', 'FAILED', 'TIMEOUT', 'UNKNOWN_TRANSPORT'].entries()) {
    mode = code;
    const before = api.calls.filter(call => call.action === 'taskStart').length;
    assert.equal(runtime.click(submit()), true, code);
    await runtime.settle();
    const calls = api.calls.filter(call => call.action === 'taskStart');
    assert.equal(calls.length, before + 1);
    ambiguousIds.push(calls.at(-1).requestId);
    assert.match(runtime.text(), new RegExp(`\\[${code}\\]`));
    assert.equal(runtime.text().includes('raw transport secret'), false);
    assert.match(runtime.text(), /发起结果未确认/);
    assert.equal(submit().props.disabled, true, `${code} keeps the start locked`);
    runtime.change(inputAria(runtime, '任务标题（可选）'), 'bypass while locked');
    runtime.change(selectAria(runtime, '任务模板'), 'plan_restock');
    await runtime.settle();
    assert.equal(inputAria(runtime, '任务标题（可选）').props.value, expectedTitle, 'field handlers refuse while locked');
    assert.equal(selectAria(runtime, '任务模板').props.value, 'review_contract');
    assert.equal(api.calls.filter(call => call.action === 'taskStart').length, before + 1);
    const check = taskButton(runtime, '我已核对，刷新任务列表');
    assert.ok(check, `${code} exposes explicit verification`);
    assert.equal(runtime.click(check), true);
    await runtime.settle();
    assert.equal(submit().props.disabled, false, `${code} unlocks only after a successful check`);
    expectedTitle = `核对后标题${index}`;
    runtime.change(inputAria(runtime, '任务标题（可选）'), expectedTitle);
    await runtime.settle();
    assert.equal(submit().props.disabled, false);
  }
  // After the final check, the operator edited the form: the next submission
  // intentionally uses a fresh requestId (a pure replay would keep the old id).
  mode = 'STALE';
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  const last = api.calls.filter(call => call.action === 'taskStart').at(-1);
  assert.equal(ambiguousIds.includes(last.requestId), false, 'editing after a successful check starts a fresh request');
  assert.equal(new Set(ambiguousIds).size, 4, 'each ambiguous failure kept its own id until explicit verification');
  assert.match(runtime.text(), /\[STALE\]/);
});

test('explicit verification waits for an in-flight list poll and only unlocks after a fresh successful read', async t => {
  const board = makeBoard({ revision: 1 });
  const tasks = [];
  let gate = null;
  const api = makeApi({
    board, tasks,
    onStudio: async request => {
      if (request.action === 'taskStart') throw Object.assign(new Error('uncertain'), { code: 'UNCERTAIN' });
      if (request.action === 'taskList' && gate) {
        const current = gate;
        gate = null;
        await current.promise;
      }
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime);
  const submit = () => taskButton(runtime, '同意并开始');
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  assert.equal(submit().props.disabled, true);
  const listBefore = api.calls.filter(call => call.action === 'taskList').length;
  gate = deferred();
  const gated = gate;
  const refresh = taskButton(runtime, '刷新任务');
  assert.ok(refresh);
  assert.equal(runtime.click(refresh), true);
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskList').length, listBefore + 1, 'manual refresh holds the single list flight');
  const check = taskButton(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  assert.equal(runtime.click(check), true);
  await runtime.settle();
  const checking = () => runtime.elements().some(node => node.type === 'progress' && node.props['aria-label'] === '正在刷新并核对…');
  assert.equal(checking(), true, 'the check shows an in-progress indicator while waiting');
  assert.equal(submit().props.disabled, true, 'checking does not unlock before the in-flight list settles');
  assert.equal(api.calls.filter(call => call.action === 'taskList').length, listBefore + 1, 'check waits instead of firing a parallel list');
  gated.resolve();
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskList').length, listBefore + 2, 'check performs a fresh list read after the in-flight flight settles');
  assert.equal(submit().props.disabled, false, 'only the fresh successful read unlocks');
  assert.equal(checking(), false);
});

test('an old board check settling after a board switch never unlocks the new board', async t => {
  const board1 = makeBoard({ id: 'board-old-check', revision: 1 });
  const board2 = makeBoard({ id: 'board-new-check', name: '第二台工作台', revision: 1 });
  const tasks = [];
  const oldList = deferred();
  let holdOldList = false;
  const api = makeApi({
    board: board1, tasks,
    onStudio: async request => {
      if (request.action === 'taskList' && request.id === board1.id && holdOldList) {
        holdOldList = false;
        await oldList.promise;
        return listOk(board1, []);
      }
      if (request.action === 'taskStart') throw Object.assign(new Error('uncertain'), { code: 'UNCERTAIN' });
      if (request.action === 'taskList' && request.id === board2.id) return listOk(board2, []);
      return undefined;
    },
  });
  const { runtime, setBoard } = mountTasks(t, { board: board1, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime);
  assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true);
  await runtime.settle();
  holdOldList = true;
  assert.equal(runtime.click(taskButton(runtime, '我已核对，刷新任务列表')), true);
  await runtime.settle();
  assert.equal(api.calls.filter(call => call.action === 'taskList' && call.id === board1.id).length, 3);
  setBoard(board2);
  await runtime.settle();
  await openReviewForm(runtime);
  assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true);
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);
  oldList.resolve();
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/, 'the stale board check must not clear the new board lock');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);
  assert.equal(inputAria(runtime, '任务标题（可选）').props.disabled, true);
  assert.equal(api.calls.filter(call => call.action === 'taskStart' && call.id === board2.id).length, 1);
});

test('stale halted list state re-evaluates after an explicit successful refresh', async t => {
  const board = makeBoard({ revision: 1 });
  let halted = true;
  const api = makeApi({
    board, tasks: [],
    onStudio: async request => {
      if (request.action === 'taskList') return listOk(board, [], { halted });
      return undefined;
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  assert.match(runtime.text(), /已紧急停止/);
  assert.equal(taskButton(runtime, '发起任务').props.disabled, true);
  assert.equal(taskButton(runtime, '解除停止').props.disabled, false);
  halted = false;
  assert.equal(runtime.click(taskButton(runtime, '刷新任务')), true);
  await runtime.settle();
  assert.equal(runtime.text().includes('已紧急停止'), false, 'refresh adopts the current halted flag');
  assert.equal(taskButton(runtime, '发起任务').props.disabled, false);
  assert.equal(taskButton(runtime, '解除停止').props.disabled, true);
});

test('a model catalog reload that finishes after a start becomes UNCERTAIN leaves the lock, route and consent untouched', async t => {
  const board = makeBoard({ revision: 1 });
  let modelsGate = null;
  let firstCatalog = true;
  const api = makeApi({
    board, tasks: [],
    onAi: async () => {
      if (firstCatalog) { firstCatalog = false; return { models: clone(defaultModels) }; }
      const current = modelsGate;
      assert.ok(current, 'second catalog load is gated by the test');
      await current.promise;
      return { models: [{ provider: 'fixture', model: 'model-z', name: 'Model Z' }] };
    },
    onStudio: async request => {
      if (request.action !== 'taskStart') return undefined;
      throw Object.assign(new Error('uncertain'), { code: 'UNCERTAIN' });
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 1000 });
  await runtime.settle();
  await openReviewForm(runtime, { title: '原始路线标题' });
  assert.equal(runtime.text().includes('Model A · fixture / model-a'), true);
  modelsGate = deferred();
  const gated = modelsGate;
  // Issue both handlers before the re-render that would disable the submit
  // button for the busy catalog, so the reload is genuinely in flight when
  // the start settles as UNCERTAIN.
  assert.equal(runtime.click(taskButton(runtime, '重新加载模型')), true);
  assert.equal(runtime.click(taskButton(runtime, '同意并开始')), true);
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/);
  assert.equal(api.aiCalls.length, 2, 'catalog reload was started before the lock');
  gated.resolve();
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/, 'lock survives the late catalog completion');
  assert.equal(runtime.text().includes('Model A · fixture / model-a'), true, 'catalog is not replaced while locked');
  assert.equal(runtime.text().includes('Model Z'), false, 'the late catalog is ignored');
  assert.equal(selectAria(runtime, '任务模型').props.value, '0', 'the chosen route index is preserved');
  assert.equal(checkbox(runtime, '我明确同意用所选模型发起本次任务').props.checked, true, 'consent is preserved');
  assert.equal(inputAria(runtime, '任务标题（可选）').props.value, '原始路线标题');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1);
});

test('a start ignoring abort locks immediately on disconnect and cannot relock the verified form on late completion', async t => {
  const board = makeBoard();
  const start = deferred();
  const api = makeApi({ board, onStudio: request => request.action === 'taskStart' ? start.promise : undefined });
  const { runtime, setIssue } = mountTasks(t, { board, api: api.api });
  await runtime.settle();
  await openReviewForm(runtime);
  runtime.click(taskButton(runtime, '同意并开始'));
  await runtime.settle();
  setIssue({ code: 'DISCONNECTED' });
  await runtime.settle();
  setIssue(null);
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/);
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, true);
  runtime.click(taskButton(runtime, '我已核对，刷新任务列表'));
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  start.resolve({ ok: true, task: { id: 'late' } });
  await runtime.settle();
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  assert.equal(api.calls.filter(c => c.action === 'taskStart').length, 1);
});

test('switching boards detaches an in-flight start and model reload from the new form', async t => {
  const first = makeBoard({ id: 'old-start' });
  const second = makeBoard({ id: 'new-start' });
  const models = deferred(), start = deferred();
  const api = makeApi({
    board: first,
    onAi: (_, calls) => calls.length === 2 ? models.promise : { models: defaultModels },
    onStudio(request) {
      if (request.action === 'taskStart') return start.promise;
      if (request.action === 'taskList' && request.id === second.id) return listOk(second, []);
    },
  });
  const { runtime, setBoard } = mountTasks(t, { board: first, api: api.api });
  await runtime.settle();
  await openReviewForm(runtime);
  runtime.click(taskButton(runtime, '重新加载模型'));
  runtime.click(taskButton(runtime, '同意并开始'));
  await runtime.settle();
  assert.equal(api.aiCalls.length, 2);
  assert.equal(api.calls.filter(c => c.action === 'taskStart').length, 1);
  setBoard(second);
  await runtime.settle();
  assert.equal(taskButton(runtime, '发起任务').props.disabled, false);
  await openReviewForm(runtime, { title: '新工作台任务' });

  start.resolve({ ok: true, task: { id: 'old-task' } });
  models.resolve({ models: [{ provider: 'fixture', model: 'old-catalog' }] });
  await runtime.settle();
  assert.doesNotMatch(runtime.text(), /old-catalog|任务已发起|发起结果未确认/);
  assert.equal(inputAria(runtime, '任务标题（可选）').props.value, '新工作台任务');
  assert.equal(selectAria(runtime, '任务模型').props.value, '0');
  assert.equal(taskButton(runtime, '同意并开始').props.disabled, false);
  assert.equal(api.calls.some(c => c.action === 'taskGet' && c.taskId === 'old-task'), false);
});

test('停止应答显示本板已被重新启用时不提示停止成功', async t => {
  const board = makeBoard();
  const api = makeApi({ board, tasks: [], onStudio: async request => {
    if (request.action === 'taskStopAll') return { ok: true, halted: false };
  } });
  const { runtime } = mountTasks(t, { board, api: api.api });
  await runtime.settle();
  runtime.click(byAria(runtime, '紧急停止'));
  await runtime.settle();
  runtime.click(taskButton(runtime, '确认紧急停止'));
  await runtime.settle();
  assert.equal(api.calls.some(c => c.action === 'taskStopAll'), true);
  assert.doesNotMatch(runtime.text(), /已紧急停止本板任务/);
  assert.equal(byAria(runtime, '紧急停止').props.disabled, false);
});

test('驳回时撤销旧详情请求，写后刷新完成前禁止再次审批，迟到快照不能复活提案', async t => {
  const board = makeBoard();
  const task = makeTask({ status: 'awaiting_review' });
  const proposal = singleUpdateProposal(task, { summary: '驳回后不再审批' });
  task.proposals = [proposal];
  const stale = getOk(board, task);
  const before = deferred(), after = deferred();
  let gets = 0, oldSignal;
  const api = makeApi({ board, tasks: [task], onStudio(request, signal) {
    if (request.action === 'taskGet') {
      if (++gets === 2) { oldSignal = signal; return before.promise; }
      if (gets === 3) return after.promise;
    }
    if (request.action === 'taskDecide') {
      proposal.status = 'rejected';
      task.status = 'paused';
      return { ok: true, outcome: 'rejected' };
    }
  } });
  const { runtime } = mountTasks(t, { board, api: api.api });
  await runtime.settle();
  for (const label of ['查看待处理任务', '刷新任务', '驳回提案 · 驳回后不再审批', '确认驳回']) {
    assert.ok(runtime.click(byAria(runtime, label) ?? taskButton(runtime, label)), label);
    await runtime.settle();
  }
  assert.equal(oldSignal.aborted, true);
  assert.equal(gets, 3);
  const approve = () => byAria(runtime, '批准提案 · 驳回后不再审批');
  assert.equal(runtime.click(approve()), false);
  after.resolve(getOk(board, task));
  await runtime.settle();
  before.resolve(stale);
  await runtime.settle();
  assert.match(runtime.text(), /已驳回，未写入工作台/);
  assert.equal(approve(), undefined);
  assert.equal(byAria(runtime, '刷新任务').props.disabled, false);
  assert.equal(api.calls.filter(c => c.action === 'taskDecide').length, 1);
});

test('解除停止后重新读取列表和详情，迟到的已停止标记不能锁死任务页', async t => {
  for (const delayed of ['taskList', 'taskGet']) {
    const board = makeBoard();
    const task = makeTask({ title: '已停任务', status: 'paused', proposals: [] });
    const old = deferred();
    let halted = true, gate = false, oldSignal;
    const api = makeApi({ board, onStudio(request, signal) {
      if (request.action === 'taskEnable') { halted = false; return { ok: true, halted }; }
      const snapshot = request.action === 'taskList' ? listOk(board, [task], { halted }) : getOk(board, task, { halted });
      if (gate && request.action === delayed) {
        gate = false;
        oldSignal = signal;
        return old.promise.then(() => snapshot);
      }
      return snapshot;
    } });
    const { runtime } = mountTasks(t, { board, api: api.api });
    await runtime.settle();
    runtime.click(byAria(runtime, '查看任务 · 已停任务'));
    await runtime.settle();
    gate = true;
    for (const label of ['刷新任务', '解除停止', '确认解除停止']) {
      assert.ok(runtime.click(taskButton(runtime, label)), label);
      await runtime.settle();
    }
    old.resolve();
    await runtime.settle();
    assert.equal(oldSignal.aborted, true, delayed);
    assert.match(runtime.text(), /已解除停止/);
    assert.doesNotMatch(runtime.text(), /已紧急停止/);
    assert.equal(byAria(runtime, '发起任务').props.disabled, false);
    assert.equal(byAria(runtime, '刷新任务').props.disabled, false);
  }
});

test('后台轮询不穿插到写入中，写后详情不可用时收起旧操作并允许刷新', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const board = makeBoard();
  const task = makeTask({ title: '轮询暂停', status: 'running', proposals: [] });
  const pause = deferred();
  let failRead = false;
  const api = makeApi({ board, tasks: [task], onStudio(request) {
    if (request.action === 'taskPause') return pause.promise;
    if (request.action === 'taskGet' && failRead) throw Object.assign(new Error(), { code: 'UNAVAILABLE' });
  } });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 100 });
  await runtime.settle();
  for (const label of ['查看任务 · 轮询暂停', '暂停 · 轮询暂停', '确认暂停 · 轮询暂停']) {
    assert.ok(runtime.click(byAria(runtime, label)), label);
    await runtime.settle();
  }
  t.mock.timers.tick(200);
  await runtime.settle();
  assert.deepEqual(api.calls.map(req => req.action), ['taskList', 'taskGet', 'taskPause']);
  failRead = true;
  task.status = 'paused';
  pause.resolve({ ok: true, task: clone(task) });
  await runtime.settle();
  assert.deepEqual(api.calls.slice(-2).map(req => req.action), ['taskList', 'taskGet']);
  assert.match(runtime.text(), /\[UNAVAILABLE\]/);
  assert.equal(byAria(runtime, '暂停 · 轮询暂停'), undefined);
  failRead = false;
  assert.ok(runtime.click(byAria(runtime, '刷新任务')));
  await runtime.settle();
  assert.doesNotMatch(runtime.text(), /\[UNAVAILABLE\]/);
  assert.equal(byAria(runtime, '暂停 · 轮询暂停').props.disabled, true);
});

test('暂停、取消、继续的迟到回执不显示与最新任务状态冲突的成功提示', async t => {
  for (const [label, confirm, action, initial, reply, latest, misleading] of [
    ['暂停', '确认暂停', 'taskPause', 'running', 'cancelled', 'cancelled', /暂停已确认/],
    ['取消任务', '确认取消任务', 'taskCancel', 'running', 'paused', 'paused', /待审提案已撤回/],
    ['继续任务', '确认继续（新 Run）', 'taskResume', 'paused', 'queued', 'completed', /已发起新的 Run/],
  ]) {
    const board = makeBoard();
    const task = makeTask({ title: '状态核对', status: initial, proposals: [] });
    const api = makeApi({ board, tasks: [task], onStudio(request) {
      if (request.action !== action) return;
      task.status = latest;
      return { ok: true, task: { ...clone(task), status: reply } };
    } });
    const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 60000 });
    await runtime.settle();
    for (const button of ['查看任务', label, confirm]) {
      assert.ok(runtime.click(byAria(runtime, button + ' · 状态核对')), button);
      await runtime.settle();
    }
    assert.equal(api.calls.filter(c => c.action === action).length, 1);
    assert.doesNotMatch(runtime.text(), misleading);
  }
});

test('发起应答到达时任务已结束，显示最新详情且不再提示刚发起', async t => {
  const board = makeBoard(), tasks = [];
  const api = makeApi({ board, tasks, onStudio(request) {
    if (request.action !== 'taskStart') return;
    const task = makeTask({ title: '快速结束', status: 'completed', proposals: [] });
    tasks.push(task);
    return { ok: true, task: { ...clone(task), status: 'queued' } };
  } });
  const { runtime } = mountTasks(t, { board, api: api.api });
  await runtime.settle();
  await openReviewForm(runtime);
  assert.ok(runtime.click(taskButton(runtime, '同意并开始')));
  await runtime.settle();
  assert.match(runtime.text(), /任务详情 · 快速结束已完成/);
  assert.doesNotMatch(runtime.text(), /任务已发起/);
});
