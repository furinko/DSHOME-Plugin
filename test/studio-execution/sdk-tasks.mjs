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
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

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

async function loadExample() {
  const text = await readFile(new URL('../../examples/execution-demo/execution-demo.whale.json', import.meta.url), 'utf8');
  return JSON.parse(text).definition;
}

function jsonResults(messages, predicate) {
  const out = [];
  for (const s of strings(messages)) {
    if (typeof s !== 'string' || !s.startsWith('{')) continue;
    try {
      const v = JSON.parse(s);
      if (v && typeof v === 'object' && !Array.isArray(v) && predicate(v)) out.push(v);
    } catch { /* not a tool JSON object */ }
  }
  return out;
}

function demoData() {
  return {
    contracts: [
      { _id: 'c-1', code: 'C-1001', title: '精密部件年度采购合同', counterparty: '甲辰智造（虚构）', status: '待审', risk_level: '低' },
      { _id: 'c-2', code: 'C-1002', title: '标准耗材框架协议', counterparty: '远山材料（虚构）', status: '待审', risk_level: '低' },
    ],
    reports: [],
    items: [
      { _id: 'i-sku-1', sku: 'SKU-01', name: '标准轴承', stock: 12, reorder_point: 30, restock_status: '待补货' },
      { _id: 'i-sku-2', sku: 'SKU-02', name: '密封圈', stock: 80, reorder_point: 50, restock_status: '待补货' },
    ],
    purchase_orders: [],
  };
}

async function seedHost(ctx, definition, data, requestPrefix) {
  const facility = taskMemory();
  ctx.provide('storageDomain', facility);
  const seed = createStore(facility);
  const board = await seed.run({
    action: 'create', requestId: `${requestPrefix}-seed`, project: '',
    draft: { definition: validateDefinition(structuredClone(definition)), data: structuredClone(data) },
  });
  await seed.close();
  return { board, host: createStudioHost(ctx) };
}

async function waitTaskStatus(host, boardId, taskId, statuses) {
  const deadline = Date.now() + 15000;
  for (;;) {
    const view = await host.run({ action: 'taskGet', id: boardId, taskId });
    if (statuses.includes(view.task.status)) return view.task;
    if (view.task.status === 'failed' && !statuses.includes('failed')) {
      assert.fail(`task failed unexpectedly: ${JSON.stringify(view.task.runs.map(r => ({ status: r.status, error: r.error, calls: r.steps.flatMap(s => s.toolCalls) })))}`);
    }
    assert.ok(Date.now() < deadline, `task did not reach ${statuses.join('/')} in time`);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

// Scenario C: real AgentLoop + provider-like cumulative usage (cacheReadTokens included).
// Model first makes the two exact mistakes seen on real DeepSeek (table name in sources,
// fields map on update), reads the structured path/error text from tool messages, self-corrects
// into a valid pending proposal after crossing the old 12k budget on step 4, then owner approves.
async function scenarioC() {
  const definition = await loadExample();
  let streams = 0;
  const provider = (options, n) => {
    streams = n;
    if (n === 1) {
      assert.ok(options.tools.some(tool => tool.name === 'proposal_stage'));
      assert.equal(options.tools.some(tool => tool.name === 'project_read'), false);
      return call('c1', 'board_query', { table: 'items', fields: ['_id', 'sku', 'shortage', 'restock_status'] });
    }
    if (n === 2) {
      const rows = jsonResults(options.messages, v => Array.isArray(v.rows) && v.table === 'items');
      assert.equal(rows.length, 1, 'model receives board_query rows JSON');
      return call('c2', 'proposal_stage', {
        summary: '补货提案', sources: ['items'],
        operations: [{ op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-SKU01-001', sku: 'SKU-01', qty: 18 } }],
      });
    }
    if (n === 3) {
      const failures = jsonResults(options.messages, v => v.ok === false && v.code === 'RECEIPT');
      assert.ok(failures.length >= 1, 'model receives RECEIPT failure JSON');
      assert.match(failures[0].error, /project_read/);
      assert.match(failures[0].error, /省略 sources/);
      return call('c3', 'proposal_stage', {
        summary: '补货提案（去掉错误 sources，但 update 结构仍错）', operations: [
          { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-SKU01-001', sku: 'SKU-01', qty: 18 } },
          { op: 'update', table: 'items', id: 'i-sku-1', fields: { restock_status: '已下单' } },
        ],
      });
    }
    if (n === 4) {
      const invalid = jsonResults(options.messages, v => v.ok === false && v.code === 'INVALID' && typeof v.path === 'string' && v.path.startsWith('operations[1]'));
      assert.ok(invalid.length >= 1, `model receives INVALID failure with operations[1] path: ${JSON.stringify(options.messages).slice(-1500)}`);
      return call('c4', 'proposal_stage', {
        summary: 'SKU-01 补货 18 件并更新补货状态', reason: '缺口公式计算 SKU-01 缺口 18，SKU-02 缺口 0 不处理',
        operations: [
          { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-SKU01-001', sku: 'SKU-01', qty: 18 } },
          { op: 'update', table: 'items', id: 'i-sku-1', field: 'restock_status', value: '已下单' },
        ],
      });
    }
    if (n === 5) {
      const okStage = jsonResults(options.messages, v => v.ok === true && v.status === 'pending' && typeof v.proposalId === 'string');
      assert.equal(okStage.length, 1, 'self-corrected proposal_stage returned ok:true pending');
      return text('补货提案已暂存，等待人工批准。');
    }
    throw Error(`unexpected scenario C provider call ${n}`);
  };
  const usages = [
    { inputTokens: 1500, outputTokens: 120, cacheReadTokens: 0, totalTokens: 1620 },
    { inputTokens: 200, outputTokens: 450, cacheReadTokens: 1800, totalTokens: 2450 },
    { inputTokens: 300, outputTokens: 1600, cacheReadTokens: 2200, totalTokens: 4100 },
    { inputTokens: 400, outputTokens: 900, cacheReadTokens: 3000, totalTokens: 4300 },
    { inputTokens: 250, outputTokens: 180, cacheReadTokens: 3400, totalTokens: 3830 },
  ];
  await withKernel(provider, async ({ ctx }) => {
    const { board, host } = await seedHost(ctx, definition, demoData(), 'sc');
    try {
      const started = await host.run({
        action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'sc-start',
        templateKey: 'plan_restock', provider: route.provider, model: route.model, consent: true,
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      const task = await waitTaskStatus(host, board.id, started.task.id, ['awaiting_review']);
      assert.equal(streams, 5);
      assert.equal(task.runs[0].status, 'completed');
      assert.equal(task.runs[0].usage.available, true);
      assert.equal(task.runs[0].usage.totals.totalTokens, 16300, 'cumulative provider totalTokens exceeded old 12k limit yet run finished');
      const stageCalls = task.runs[0].steps.flatMap(s => s.toolCalls).filter(c => c.name === 'proposal_stage');
      assert.deepEqual(stageCalls.map(c => [c.status, c.code ?? null]), [
        ['failed', 'RECEIPT'], ['failed', 'INVALID'], ['completed', null],
      ], 'ledger tool codes match model-visible failure codes without TOOL_FAILED collapse');
      assert.equal(task.proposals.length, 1);
      assert.equal(task.proposals[0].status, 'pending');

      const unchanged = await host.run({ action: 'get', id: board.id });
      assert.equal(unchanged.revision, 1);
      assert.equal(unchanged.data.purchase_orders.length, 0);

      const approved = await host.run({
        action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'sc-approve',
        proposalId: task.proposals[0].id, decision: 'approve',
      });
      assert.equal(approved.outcome, 'committed');
      assert.equal(approved.resultRevision, 2);
      const committed = await host.run({ action: 'get', id: board.id });
      assert.equal(committed.revision, 2);
      assert.equal(committed.data.purchase_orders.length, 1);
      assert.deepEqual(
        committed.data.purchase_orders.map(r => [r.po_code, r.sku, r.qty, r.status]),
        [['PO-SKU01-001', 'SKU-01', 18, '待审']],
      );
      assert.equal(committed.data.items.find(r => r.sku === 'SKU-01').restock_status, '已下单');
      assert.equal(committed.data.items.find(r => r.sku === 'SKU-02').restock_status, '待补货');

      const replay = await host.run({
        action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'sc-approve',
        proposalId: task.proposals[0].id, decision: 'approve',
      });
      assert.equal(replay.replayed, true);
      assert.equal((await host.run({ action: 'get', id: board.id })).revision, 2);
      assert.equal(ctx.agents.list().length, 0, 'transient agent disposed');
    } finally { await host.dispose(); }
  }, { usageForCall: (_options, n) => usages[n - 1] ?? null });
  console.log('PASS scenario C: real AgentLoop self-corrects RECEIPT/INVALID (path + reason visible) across old 12k token mark -> pending proposal -> approve -> one atomic store.edit');
}

// Scenario D: contract reviewer navigates real source root via list -> list -> read receipt,
// stages report create with draft-ref content and risk_level update, owner approves.
async function scenarioD() {
  const definition = await loadExample();
  const draftText = '# C-1001 审阅报告\n\n经审阅合同补充资料，条款整体可控，建议风险等级调整为中，待负责人复核。';
  let streams = 0;
  const provider = (options, n) => {
    streams = n;
    if (n === 1) return call('d1', 'board_query', { table: 'contracts', fields: ['_id', 'code', 'title', 'risk_level'], where: [{ field: 'code', op: 'eq', value: 'C-1001' }] });
    if (n === 2) return call('d2', 'project_read', { action: 'list' });
    if (n === 3) {
      const listed = jsonResults(options.messages, v => Array.isArray(v.entries))[0];
      const dir = listed?.entries.find(e => e.kind === 'directory' && e.path === 'contracts');
      assert.ok(dir, 'root list returns contracts directory entry');
      return call('d3', 'project_read', { action: 'list', path: dir.path });
    }
    if (n === 4) {
      const lists = jsonResults(options.messages, v => Array.isArray(v.entries));
      const sub = lists.find(l => l.entries.some(e => e.path === 'contracts/c-1001-review-notes.md'));
      assert.ok(sub, 'model found note file via subdirectory list');
      return call('d4', 'project_read', { action: 'read', path: sub.entries.find(e => e.path === 'contracts/c-1001-review-notes.md').path });
    }
    if (n === 5) return call('d5', 'draft_write', { action: 'create', kind: 'markdown', title: 'C-1001 审阅报告', text: draftText });
    if (n === 6) {
      const reads = jsonResults(options.messages, v => typeof v.receipt === 'string' && typeof v.text === 'string' && typeof v.startLine === 'number');
      const drafts = jsonResults(options.messages, v => v.ok === true && typeof v.draftId === 'string' && v.revision === 1);
      assert.ok(reads.length >= 1 && drafts.length >= 1, 'model has read receipt and draftId from real tool outputs');
      return call('d6', 'proposal_stage', {
        summary: 'C-1001 审阅报告与风险等级调整', reason: '依据授权目录补充资料与合同行',
        sources: [reads[0].receipt],
        operations: [
          { op: 'create', table: 'reports', fields: {
            report_code: 'RPT-C1001', contract_code: 'C-1001', summary: '条款整体可控',
            content: { draftId: drafts[0].draftId, revision: 1 },
          } },
          { op: 'update', table: 'contracts', id: 'c-1', field: 'risk_level', value: '中' },
        ],
      });
    }
    if (n === 7) return text('审阅报告草稿与提案已就绪，等待人工审批。');
    throw Error(`unexpected scenario D provider call ${n}`);
  };
  await withKernel(provider, async ({ ctx, root }) => {
    const srcDir = join(root, 'src');
    await mkdir(join(srcDir, 'contracts'), { recursive: true });
    const sampleNote = await readFile(new URL('../../examples/execution-demo/sample-files/contracts/c-1001-review-notes.md', import.meta.url), 'utf8');
    await writeFile(join(srcDir, 'contracts', 'c-1001-review-notes.md'), sampleNote, 'utf8');
    const sourceRoot = await realpath(srcDir);
    const { board, host } = await seedHost(ctx, definition, demoData(), 'sd');
    try {
      const started = await host.run({
        action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'sd-start',
        templateKey: 'review_contract', inputs: [{ key: 'contract', rowIds: ['c-1'] }],
        root: sourceRoot, provider: route.provider, model: route.model, consent: true,
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      const task = await waitTaskStatus(host, board.id, started.task.id, ['awaiting_review']);
      assert.equal(streams, 7);
      assert.equal(task.proposals.length, 1);
      const proposal = task.proposals[0];
      assert.equal(proposal.sourceLocators.length, 1);
      assert.equal(proposal.sourceLocators[0].path, 'contracts/c-1001-review-notes.md');
      assert.equal(JSON.stringify(proposal).includes(sourceRoot), false, 'proposal has no absolute root path');

      const approved = await host.run({
        action: 'taskDecide', id: board.id, expectedRevision: 1, requestId: 'sd-approve',
        proposalId: proposal.id, decision: 'approve',
      });
      assert.equal(approved.outcome, 'committed');
      assert.equal(approved.task.status, 'completed');
      const committed = await host.run({ action: 'get', id: board.id });
      assert.equal(committed.revision, 2);
      assert.equal(committed.data.reports.length, 1);
      assert.equal(committed.data.reports[0].report_code, 'RPT-C1001');
      assert.equal(committed.data.reports[0].content, draftText);
      assert.equal(committed.data.contracts.find(r => r.code === 'C-1001').risk_level, '中');
      assert.equal(committed.data.contracts.find(r => r.code === 'C-1001').status, '待审');
      assert.equal(ctx.agents.list().length, 0);
    } finally { await host.dispose(); }
  });
  console.log('PASS scenario D: real AgentLoop list->list->read receipt + draft-ref content -> proposal_stage with sources -> approve -> one store.edit; locators relative-only');
}

// Scenario E: budget hard gate trips on step-2 usage before its tool can finish;
// run is budget_exhausted/OVER_BUDGET, killed tool call is coded OVER_BUDGET (never TOOL_FAILED),
// board is untouched.
async function scenarioE() {
  const definition = await loadExample();
  definition.execution.roles.find(r => r.key === 'replenishment_planner').limits.maxTokensPerRun = 5000;
  const provider = (options, n) => {
    if (n === 1) return call('e1', 'board_query', { table: 'items', fields: ['sku', 'shortage'] });
    if (n === 2) return call('e2', 'proposal_stage', {
      summary: '不应执行的提案', operations: [{ op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-LATE', sku: 'SKU-01', qty: 5 } }],
    });
    return text('不应到达的最终文本');
  };
  const usages = [
    { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    { inputTokens: 4800, outputTokens: 600, cacheReadTokens: 4500, totalTokens: 9900 },
  ];
  await withKernel(provider, async ({ ctx }) => {
    const { board, host } = await seedHost(ctx, definition, demoData(), 'se');
    try {
      const started = await host.run({
        action: 'taskStart', id: board.id, expectedRevision: 1, requestId: 'se-start',
        templateKey: 'plan_restock', provider: route.provider, model: route.model, consent: true,
      });
      const deadline = Date.now() + 15000;
      let view;
      for (;;) {
        view = await host.run({ action: 'taskGet', id: board.id, taskId: started.task.id });
        if (view.task.runs[0] && !['queued', 'running'].includes(view.task.runs[0].status)) break;
        assert.ok(Date.now() < deadline, 'budget-aborted run did not settle');
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      const task = view.task;
      const run = task.runs[0];
      assert.equal(run.status, 'budget_exhausted');
      assert.equal(run.error.code, 'OVER_BUDGET');
      assert.equal(task.proposals.length, 0, 'aborted proposal_stage never staged a proposal');
      const allCalls = run.steps.flatMap(s => s.toolCalls);
      assert.ok(allCalls.every(c => c.code !== 'TOOL_FAILED'), `no misleading TOOL_FAILED on budget abort: ${JSON.stringify(allCalls)}`);
      const lateCalls = allCalls.filter(c => c.name === 'proposal_stage');
      for (const c of lateCalls) assert.equal(c.code, 'OVER_BUDGET', `aborted proposal_stage coded OVER_BUDGET: ${JSON.stringify(c)}`);
      const unchanged = await host.run({ action: 'get', id: board.id });
      assert.equal(unchanged.revision, 1);
      assert.equal(unchanged.data.purchase_orders.length, 0);
      assert.equal(ctx.agents.list().length, 0);
    } finally { await host.dispose(); }
  }, { usageForCall: (_options, n) => usages[n - 1] ?? null });
  console.log('PASS scenario E: real AgentLoop token budget abort attributes killed tool call to OVER_BUDGET (not TOOL_FAILED), zero board writes');
}

const watchdog = setTimeout(() => { console.error('sdk-tasks probe timed out'); process.exit(1); }, 120000);
try {
  await scenarioB();
  await scenarioC();
  await scenarioD();
  await scenarioE();
} finally { clearTimeout(watchdog); }
