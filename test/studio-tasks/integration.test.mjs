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
