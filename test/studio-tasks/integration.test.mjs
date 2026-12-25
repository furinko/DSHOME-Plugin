import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHostHarness, scriptRunner, boardB, until,
} from '../studio-execution/task-fixtures.mjs';
import { makeApi, mountTasks, clone } from './fixtures.mjs';
import { wait } from './runtime.mjs';

async function waitFor(runtime, predicate, message) {
  for (let i = 0; i < 200; i++) {
    await wait(10);
    await runtime.settle();
    if (predicate(runtime)) return runtime.text();
  }
  assert.fail(`timed out waiting for ${message}: ${runtime.text().slice(-600)}`);
}

test('Studio task panel drives the real Host controller end-to-end: start -> poll -> approve -> one atomic Board revision', async t => {
  let invocations = 0;
  const runTask = scriptRunner(async ({ call }) => {
    invocations++;
    const draft = await call('draft_write', {
      action: 'create', kind: 'markdown', title: '补货计划', text: '计划正文：A 补 4 件，B 补 2 件。',
    });
    assert.equal(draft.ok, true);
    const staged = await call('proposal_stage', {
      summary: '补货采购单提案', drafts: [draft.draftId],
      operations: [
        { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-UI-1', sku: 'A', qty: 4 } },
        { op: 'update', table: 'items', id: 'i1', field: 'restock_status', value: '已下单' },
      ],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    return '补货提案已生成';
  });
  const harness = await createHostHarness(t, { data: boardB(), runTask });
  const board = harness.board;
  const api = makeApi({
    board,
    onStudio: async (request, signal) => harness.host.run(request, signal),
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 10 });
  await runtime.settle();
  assert.match(runtime.text(), /还没有受控任务/);

  runtime.click(runtime.buttons().find(node => runtime.textOf(node).trim() === '发起任务'));
  await runtime.settle();
  runtime.change(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '任务模板'), 'plan_restock');
  await runtime.settle();
  runtime.change(runtime.find(node => node.type === 'select' && node.props['aria-label'] === '任务模型'), '0');
  await runtime.settle();
  const label = runtime.find(node => node.type === 'label' && String(node.props.className || '').includes('wsc-check')
    && runtime.textOf(node).includes('我明确同意用所选模型发起本次任务'));
  const consent = (function find(node) {
    if (node == null || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const child of node) { const found = find(child); if (found) return found; } return null; }
    if (node.type === 'input' && node.props?.type === 'checkbox') return node;
    return find(node.children);
  })(label);
  assert.ok(consent);
  runtime.change(consent, true);
  await runtime.settle();
  const submit = runtime.buttons().find(node => runtime.textOf(node).trim() === '同意并开始');
  assert.equal(runtime.click(submit), true);
  await runtime.settle();

  // The real kernel runs the deterministic scripted agent and the UI polling sees the pending proposal.
  await waitFor(runtime, rt => Boolean(rt.buttonAria('批准提案 · 补货采购单提案')), 'pending proposal in UI');
  const before = await harness.host.run({ action: 'get', id: board.id });
  assert.equal(before.revision, 1, 'proposal staging leaves the Board untouched');
  assert.equal(before.data.purchase_orders.length, 0);
  assert.equal(invocations, 1);
  const text = runtime.text();
  assert.match(text, /待人工审批/);
  assert.match(text, /补货采购单提案/);
  assert.match(text, /补货采购单/);
  assert.match(text, /AI 草稿/);
  assert.match(text, /新增行 · purchase_orders/);
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].expectedRevision, 1);
  assert.equal(starts[0].templateKey, 'plan_restock');
  assert.equal(starts[0].provider, 'fixture');
  assert.equal(starts[0].model, 'model-a');
  assert.equal(starts[0].consent, true);
  assert.match(starts[0].requestId, /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);

  const approve = runtime.buttons().find(node => node.props['aria-label'] === '批准提案 · 补货采购单提案');
  assert.ok(approve);
  runtime.click(approve);
  await runtime.settle();
  assert.equal(api.calls.some(call => call.action === 'taskDecide'), false, 'opening the confirmation writes nothing');
  assert.match(runtime.text(), /将提交 2 项变更，基于修订 v1/);
  runtime.click(runtime.buttons().find(node => runtime.textOf(node).trim() === '确认批准并提交'));
  await runtime.settle();
  await waitFor(runtime, rt => rt.text().includes('已提交，生成修订 v2'), 'committed notice');

  const after = await harness.host.run({ action: 'get', id: board.id });
  assert.equal(after.revision, 2, 'one atomic revision after one approval');
  assert.equal(after.data.purchase_orders.length, 1);
  assert.equal(after.data.purchase_orders[0].po_code, 'PO-UI-1');
  assert.equal(after.data.purchase_orders[0].sku, 'A');
  assert.equal(after.data.purchase_orders[0].qty, 4);
  assert.equal(after.data.items[0].restock_status, '已下单');
  assert.equal(invocations, 1, 'approval never invokes the model again');
  assert.equal(api.calls.filter(call => call.action === 'taskDecide').length, 1);
  const decideCall = api.calls.find(call => call.action === 'taskDecide');
  assert.equal(decideCall.decision, 'approve');
  assert.equal(decideCall.expectedRevision, 1);
  const listedTask = (await harness.host.run({ action: 'taskList', id: board.id })).tasks[0];
  assert.equal(decideCall.proposalId, (await harness.host.run({ action: 'taskGet', id: board.id, taskId: listedTask.id })).task.proposals[0].id);
  const finalText = await waitFor(runtime, rt => rt.text().includes('提案 · 已提交'), 'committed proposal in UI');
  assert.match(finalText, /AI 草稿 · 人工批准/);
  assert.match(finalText, /已完成/);
  const history = await harness.host.run({ action: 'history', id: board.id });
  assert.equal(history.boards.length, 2, 'Board history keeps revision 1 and revision 2');
});

function buttonByText(runtime, label) {
  return runtime.buttons().find(node => runtime.textOf(node).trim() === label);
}
function selectByAria(runtime, label) {
  return runtime.find(node => node.type === 'select' && node.props['aria-label'] === label);
}
function inputByAria(runtime, label) {
  return runtime.find(node => ['input', 'textarea'].includes(node.type) && node.props['aria-label'] === label);
}
function checkboxByText(runtime, text) {
  const label = runtime.find(node => node.type === 'label'
    && String(node.props.className || '').includes('wsc-check')
    && runtime.textOf(node).includes(text));
  function within(node, predicate) {
    if (node == null || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) { for (const child of node) { const found = within(child, predicate); if (found) return found; } return undefined; }
    if (node.type === 'input' && predicate(node)) return node;
    return within(node.children, predicate);
  }
  return label ? within(label, node => node.props?.type === 'checkbox') : undefined;
}

test('Studio UNCERTAIN start keeps the form, model route and requestId locked, and explicit verification replays the real Host receipt without a duplicate task', async t => {
  let invocations = 0;
  const runTask = scriptRunner(async () => { invocations++; return 'DONE'; });
  const harness = await createHostHarness(t, { data: boardB(), runTask });
  const board = harness.board;
  let loseFirst = true;
  const api = makeApi({
    board,
    onStudio: async (request, signal) => {
      if (request.action === 'taskStart' && loseFirst) {
        loseFirst = false;
        // The server really accepts and creates the task; the response is lost.
        const result = await harness.host.run(request, signal);
        assert.equal(result.ok, true, JSON.stringify(result));
        throw Object.assign(new Error('network lost after server accepted'), { code: 'UNCERTAIN' });
      }
      return harness.host.run(request, signal);
    },
  });
  const { runtime } = mountTasks(t, { board, api: api.api, pollMs: 10 });
  await runtime.settle();
  assert.equal(runtime.click(buttonByText(runtime, '发起任务')), true);
  await runtime.settle();
  runtime.change(selectByAria(runtime, '任务模板'), 'plan_restock');
  await runtime.settle();
  runtime.change(selectByAria(runtime, '任务模型'), '0');
  await runtime.settle();
  let consent = checkboxByText(runtime, '我明确同意用所选模型发起本次任务');
  assert.ok(consent);
  runtime.change(consent, true);
  await runtime.settle();
  assert.equal(runtime.click(buttonByText(runtime, '同意并开始')), true);
  await runtime.settle();
  const first = api.calls.filter(call => call.action === 'taskStart').at(-1);
  assert.ok(first?.requestId);
  const afterUncertain = await harness.host.run({ action: 'taskList', id: board.id });
  assert.equal(afterUncertain.tasks.length, 1, 'the first start reached the Host and created exactly one task');
  assert.match(runtime.text(), /\[UNCERTAIN\]/);
  assert.equal(buttonByText(runtime, '同意并开始').props.disabled, true);
  const modelCallsBefore = api.aiCalls.length;

  // Attempt every bypass reported by the independent review: edit title,
  // change template/model/consent, reload the catalog, close and reopen.
  runtime.change(inputByAria(runtime, '任务标题（可选）'), 'changed after uncertain');
  runtime.change(selectByAria(runtime, '任务模板'), 'review_contract');
  runtime.change(selectByAria(runtime, '任务模型'), '1');
  consent = checkboxByText(runtime, '我明确同意用所选模型发起本次任务');
  runtime.change(consent, false);
  runtime.click(buttonByText(runtime, '重新加载模型'));
  runtime.click(buttonByText(runtime, '收起发起表单'));
  runtime.click(buttonByText(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(api.aiCalls.length, modelCallsBefore, 'model catalog is not reloaded under lock');
  assert.equal(buttonByText(runtime, '同意并开始').props.disabled, true, 'submit stays locked after attempted bypasses');
  assert.equal(inputByAria(runtime, '任务标题（可选）').props.value, '', 'title edit is refused');
  assert.equal(selectByAria(runtime, '任务模板').props.value, 'plan_restock');
  assert.equal(selectByAria(runtime, '任务模型').props.value, '0');
  assert.equal(checkboxByText(runtime, '我明确同意用所选模型发起本次任务').props.checked, true);
  assert.equal(buttonByText(runtime, '收起发起表单').props.disabled, true);
  assert.equal(buttonByText(runtime, '发起任务').props.disabled, true);
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'no second taskStart before explicit verification');
  assert.equal((await harness.host.run({ action: 'taskList', id: board.id })).tasks.length, 1);

  // Explicit verification refreshes the list and unlocks the unchanged form;
  // the second submit carries the exact original request so the real Host
  // replays its receipt instead of creating a second task or running the model again.
  const check = buttonByText(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  assert.equal(runtime.click(check), true);
  await runtime.settle();
  assert.equal(buttonByText(runtime, '同意并开始').props.disabled, false);
  assert.equal(runtime.click(buttonByText(runtime, '同意并开始')), true);
  await runtime.settle();
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].requestId, first.requestId, 'explicit verification reuses the original requestId');
  assert.deepEqual(starts[1], first, 'the original request body is replayed unchanged');
  await waitFor(runtime, rt => rt.text().includes('任务详情') && rt.text().includes('已完成'), 'replayed task detail');
  const finalList = await harness.host.run({ action: 'taskList', id: board.id });
  assert.equal(finalList.tasks.length, 1, 'real Host keeps exactly one task after replay');
  assert.equal(finalList.tasks[0].id, afterUncertain.tasks[0].id);
  assert.equal(invocations, 1, 'the scripted model runner is invoked only once across UNCERTAIN + replay');
  const gets = await harness.host.run({ action: 'taskGet', id: board.id, taskId: finalList.tasks[0].id });
  assert.equal(gets.task.runs.length, 1);
});

test('real Host accepted start then client disconnect keeps the request locked and replays the receipt without a second task or runner invocation', async t => {
  let invocations = 0;
  const runTask = scriptRunner(async () => { invocations++; return 'DONE'; });
  const harness = await createHostHarness(t, { data: boardB(), runTask });
  const board = harness.board;
  let first = true;
  const api = makeApi({
    board,
    onStudio: async (request, signal) => {
      if (request.action === 'taskStart' && first) {
        first = false;
        // The real Host accepts and creates the task before the client link drops.
        const result = await harness.host.run(request);
        assert.equal(result.ok, true, JSON.stringify(result));
        return await new Promise((resolve, reject) => {
          const abort = () => reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }));
          if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
        });
      }
      return harness.host.run(request, signal);
    },
  });
  const { runtime, setIssue } = mountTasks(t, { board, api: api.api, pollMs: 10 });
  await runtime.settle();
  assert.equal(runtime.click(buttonByText(runtime, '发起任务')), true);
  await runtime.settle();
  runtime.change(selectByAria(runtime, '任务模板'), 'plan_restock');
  await runtime.settle();
  runtime.change(inputByAria(runtime, '任务标题（可选）'), '断线前标题');
  await runtime.settle();
  runtime.change(selectByAria(runtime, '任务模型'), '0');
  await runtime.settle();
  const consent = checkboxByText(runtime, '我明确同意用所选模型发起本次任务');
  assert.ok(consent);
  runtime.change(consent, true);
  await runtime.settle();
  const submit = () => buttonByText(runtime, '同意并开始');
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  const firstCall = api.calls.filter(call => call.action === 'taskStart').at(-1);
  assert.ok(firstCall?.requestId);
  const accepted = await harness.host.run({ action: 'taskList', id: board.id });
  assert.equal(accepted.tasks.length, 1, 'the real Host created one task before the disconnect');
  assert.equal(runtime.text().includes('正在发起任务…'), true);

  setIssue({ code: 'DISCONNECTED' });
  await runtime.settle();
  assert.match(runtime.text(), /发起结果未确认/);
  setIssue(null);
  await runtime.settle();
  assert.equal((await harness.host.run({ action: 'taskList', id: board.id })).tasks.length, 1);
  assert.match(runtime.text(), /发起结果未确认/);
  assert.equal(inputByAria(runtime, '任务标题（可选）').props.disabled, true, 'title stays locked after reconnect');
  assert.equal(selectByAria(runtime, '任务模板').props.disabled, true);
  assert.equal(selectByAria(runtime, '任务模型').props.disabled, true);
  assert.equal(checkboxByText(runtime, '我明确同意用所选模型发起本次任务').props.disabled, true);
  assert.equal(buttonByText(runtime, '重新加载模型').props.disabled, true);
  assert.equal(buttonByText(runtime, '收起发起表单').props.disabled, true);
  assert.equal(buttonByText(runtime, '发起任务').props.disabled, true);
  assert.equal(submit().props.disabled, true);
  const modelCallsBefore = api.aiCalls.length;

  // Every bypass attempt is refused and never sends another start while locked.
  runtime.change(inputByAria(runtime, '任务标题（可选）'), 'changed after reconnect');
  runtime.change(selectByAria(runtime, '任务模板'), 'review_contract');
  runtime.change(selectByAria(runtime, '任务模型'), '1');
  const consentAgain = checkboxByText(runtime, '我明确同意用所选模型发起本次任务');
  assert.ok(consentAgain);
  runtime.change(consentAgain, false);
  runtime.click(buttonByText(runtime, '重新加载模型'));
  runtime.click(buttonByText(runtime, '收起发起表单'));
  runtime.click(buttonByText(runtime, '发起任务'));
  await runtime.settle();
  assert.equal(api.aiCalls.length, modelCallsBefore, 'model catalog is not reloaded under lock');
  assert.equal(inputByAria(runtime, '任务标题（可选）').props.value, '断线前标题', 'title edit is refused');
  assert.equal(selectByAria(runtime, '任务模板').props.value, 'plan_restock');
  assert.equal(selectByAria(runtime, '任务模型').props.value, '0');
  assert.equal(checkboxByText(runtime, '我明确同意用所选模型发起本次任务').props.checked, true);
  assert.equal(submit().props.disabled, true);
  assert.equal(api.calls.filter(call => call.action === 'taskStart').length, 1, 'no second taskStart before explicit verification');
  assert.equal((await harness.host.run({ action: 'taskList', id: board.id })).tasks.length, 1);

  // Explicit verification refreshes the list and unlocks the unchanged form;
  // resubmission carries the exact original request so the real Host replays
  // its receipt instead of creating a second task or invoking the runner again.
  const check = buttonByText(runtime, '我已核对，刷新任务列表');
  assert.ok(check);
  assert.equal(runtime.click(check), true);
  await runtime.settle();
  assert.equal(runtime.text().includes('发起结果未确认'), false, 'successful explicit check unlocks');
  assert.equal(submit().props.disabled, false);
  assert.equal(runtime.click(submit()), true);
  await runtime.settle();
  const starts = api.calls.filter(call => call.action === 'taskStart');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].requestId, firstCall.requestId, 'the original requestId is replayed');
  assert.deepEqual(starts[1], firstCall, 'the original request body is replayed unchanged');
  await waitFor(runtime, rt => rt.text().includes('任务详情') && rt.text().includes('已完成'), 'replayed task detail');
  const finalList = await harness.host.run({ action: 'taskList', id: board.id });
  assert.equal(finalList.tasks.length, 1, 'real Host keeps exactly one task after replay');
  assert.equal(finalList.tasks[0].id, accepted.tasks[0].id);
  assert.equal(invocations, 1, 'the scripted model runner is invoked only once across disconnect + replay');
  const detail = await harness.host.run({ action: 'taskGet', id: board.id, taskId: finalList.tasks[0].id });
  assert.equal(detail.task.runs.length, 1);
});
