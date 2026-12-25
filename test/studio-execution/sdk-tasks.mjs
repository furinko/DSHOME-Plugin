// $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE test/studio-execution/sdk-tasks.mjs
// Offline rc.5 Host end-to-end probe: real DSH AgentLoop + scripted local
// LlmAdapter (no profile, credentials, network or real model). Host RPC ->
// task kernel -> fixed tools -> durable task ledger/drafts -> one store.edit.
import assert from 'node:assert/strict';
import { withKernel, route } from '../studio-hostproof/kernel.mjs';
import { sampleDefinition, boardB, taskMemory } from './task-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

const reportText = '补货计划：A 补 4 件，B 补 2 件；C 无需补货。';
const text = value => ({ type: 'text', text: value });
const call = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, out);
  return out;
}
function draftIdFrom(messages) {
  for (const candidate of strings(messages)) {
    if (!candidate.startsWith('{') || !candidate.includes('"draftId"')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && parsed.ok === true && typeof parsed.draftId === 'string' && parsed.revision === 1) return parsed.draftId;
    } catch { /* not this string */ }
  }
  return null;
}

async function scenarioB() {
  let streams = 0;
  const provider = (options, n) => {
    streams = n;
    if (n === 1) {
      assert.deepEqual(options.tools.map(tool => tool.name).sort(), [
        'board_describe', 'board_query', 'draft_read', 'draft_write', 'plan_update', 'proposal_stage',
      ], 'only the role-granted fixed tools are visible; project_read is absent without a source root');
      for (const forbidden of ['bash', 'pwsh', 'read_file', 'write_file', 'web_search', 'fetch', 'run_code', 'agent', 'approve']) {
        assert.equal(options.tools.some(tool => tool.name === forbidden), false);
      }
      return call('c1', 'board_query', { table: 'items', fields: ['sku', 'name', 'shortage', 'restock_status'] });
    }
    if (n === 2) return call('c2', 'draft_write', { action: 'create', kind: 'markdown', title: '补货计划', text: reportText });
    if (n === 3) return call('c3', 'plan_update', { items: [
      { title: '核对库存缺口', status: 'done' }, { title: '生成并提交补货提案', status: 'done' },
    ] });
    if (n === 4) {
      const draftId = draftIdFrom(options.messages);
      assert.ok(draftId, 'draft_write tool result must include the generated draftId');
      return call('c4', 'proposal_stage', {
        summary: '补货采购单、状态迁移与计划报告',
        drafts: [draftId],
        operations: [
          { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-R1', sku: 'A', qty: 4 } },
          { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-R2', sku: 'B', qty: 2 } },
          { op: 'update', table: 'items', id: 'i1', field: 'restock_status', value: '已下单' },
          { op: 'update', table: 'items', id: 'i2', field: 'restock_status', value: '已下单' },
          { op: 'create', table: 'reports', fields: {
            report_code: 'PLAN-R1', summary: '补货计划', content: { draftId, revision: 1 },
          } },
        ],
      });
    }
    if (n === 5) return text('补货提案已提交，等待人工批准。');
    throw Error(`unexpected provider call ${n}`);
  };

  await withKernel(provider, async ({ ctx, requests }) => {
    const facility = taskMemory();
    ctx.provide('storageDomain', facility);
    const seed = createStore(facility);
    const board = await seed.run({
      action: 'create', requestId: 'real-seed', project: '',
      draft: { definition: validateDefinition(sampleDefinition()), data: boardB() },
    });
    await seed.close();
    const host = createStudioHost(ctx);
    try {
      const started = await host.run({
        action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'real-start',
        templateKey: 'plan_restock', provider: route.provider, model: route.model, consent: true,
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      const deadline = Date.now() + 8000;
      let view;
      for (;;) {
        view = await host.run({ action: 'taskGet', id: board.id, taskId: started.task.id });
        if (view.task.status === 'awaiting_review') break;
        assert.ok(!['failed', 'cancelled'].includes(view.task.status), JSON.stringify(view.task.runs));
        assert.ok(Date.now() < deadline, 'task did not finish in time');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const task = view.task;
      assert.equal(task.runs.length, 1);
      const run = task.runs[0];
      assert.equal(run.status, 'completed');
      assert.equal(run.provider, route.provider);
      assert.equal(run.model, route.model);
      assert.equal(run.finalText, '补货提案已提交，等待人工批准。');
      assert.equal(streams, 5, 'real AgentLoop performed five model steps');
      assert.equal(run.steps.length, 5);
      assert.equal(run.steps.every(step => step.status === 'completed'), true);
      assert.deepEqual(run.steps.flatMap(step => step.toolCalls).map(item => item.name),
        ['board_query', 'draft_write', 'plan_update', 'proposal_stage']);
      assert.equal(run.steps.flatMap(step => step.toolCalls).every(item => item.status === 'completed'), true);
      assert.equal(run.calls, 4);
      assert.equal(run.usage.available, false, 'fixture returns no provider usage: unavailable, not fabricated zero');
      assert.equal(Object.keys(run.usage.totals).length, 0);
      assert.equal(run.usage.unavailableCalls, 5);
      assert.equal(task.drafts.length, 1);
      assert.equal(task.drafts[0].label, 'AI 草稿');
      assert.equal(task.proposals.length, 1);
      assert.equal(task.proposals[0].status, 'pending');
      assert.equal(task.proposals[0].baseRevision, 1);
      assert.equal(task.plan.items.length, 2);
      assert.equal(view.budget.used.taskSteps, 5, 'shared host budget counted the task model steps');
      assert.equal(requests.length, 5);
      assert.equal(ctx.agents.list().length, 0, 'transient task agent session was disposed');
      const unchanged = await host.run({ action: 'get', id: board.id });
      assert.equal(unchanged.revision, 1);
      assert.equal(unchanged.data.purchase_orders.length, 0);
      assert.equal(unchanged.data.items[0].restock_status, '待补货');

      const approved = await host.run({
        action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'real-approve',
        proposalId: task.proposals[0].id, decision: 'approve',
      });
      assert.equal(approved.outcome, 'committed');
      assert.equal(approved.resultRevision, 2);
      assert.equal(approved.task.status, 'completed');
      const committed = await host.run({ action: 'get', id: board.id });
      assert.equal(committed.revision, 2);
      assert.equal(committed.data.purchase_orders.length, 2);
      assert.deepEqual(committed.data.purchase_orders.map(row => [row.po_code, row.qty]), [['PO-R1', 4], ['PO-R2', 2]]);
      assert.equal(committed.data.items[0].restock_status, '已下单');
      assert.equal(committed.data.items[1].restock_status, '已下单');
      assert.equal(committed.data.items[2].restock_status, '待补货');
      assert.equal(committed.data.reports[0].content, reportText);
      const replay = await host.run({
        action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'real-approve',
        proposalId: task.proposals[0].id, decision: 'approve',
      });
      assert.equal(replay.replayed, true);
      assert.equal(replay.outcome, 'committed');
      assert.equal((await host.run({ action: 'get', id: board.id })).revision, 2);
    } finally { await host.dispose(); }
    // A fresh Host over the same storage reads the durable state and receipts.
    const host2 = createStudioHost(ctx);
    try {
      const list = await host2.run({ action: 'taskList', id: board.id });
      assert.equal(list.tasks.length, 1);
      assert.equal(list.tasks[0].status, 'completed');
      const detail = await host2.run({ action: 'taskGet', id: board.id, taskId: list.tasks[0].id });
      assert.equal(detail.task.proposals[0].status, 'committed');
      assert.equal(detail.task.proposals[0].resultRevision, 2);
      assert.equal(streams, 5, 'no model call on reload');
    } finally { await host2.dispose(); }
  });
  console.log('PASS rc.5 Host end-to-end: real AgentLoop five steps -> kernel tools -> task ledger/drafts -> one atomic store.edit commit; reload idle');
}

const watchdog = setTimeout(() => { console.error('sdk-tasks probe timed out'); process.exit(1); }, 30000);
try { await scenarioB(); } finally { clearTimeout(watchdog); }
