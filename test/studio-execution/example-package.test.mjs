import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateDefinition, evaluate, createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';
import { validateExecutionDefinition } from '../../src/dshome/platform/studio/execution/model.mjs';
import { exportPackage, importPackage } from '../../src/dshome/platform/studio/portable/index.mjs';
import { mutableRows } from '../../src/dshome/platform/studio/views/model.mjs';
import { compileProposal, materializeProposalActions } from '../../src/dshome/platform/studio/execution/proposals.mjs';
import { writeDraftRevision } from '../../src/dshome/platform/studio/execution/drafts.mjs';
import { makeTask, makeRun, memoryStorage, NOW } from './fixtures.mjs';

const exampleDir = new URL('../../examples/execution-demo/', import.meta.url);
const pkgUrl = new URL('execution-demo.whale.json', exampleDir);
const notesUrl = new URL('sample-files/contracts/c-1001-review-notes.md', exampleDir);
const csvUrl = new URL('sample-files/inventory/items.csv', exampleDir);

test('execution@1 distributable example package round-trips and declares bounded roles/tasks', async () => {
  const text = await readFile(pkgUrl, 'utf8');
  const raw = JSON.parse(text);
  assert.deepEqual(Object.keys(raw).sort(), ['definition', 'format', 'version']);
  assert.equal(raw.format, 'whale-app');
  assert.equal(raw.version, 3);
  assert.equal(text, JSON.stringify({ format: 'whale-app', version: 3, definition: raw.definition }, null, 2) + '\n', 'example file stays canonical 2-space JSON with LF');

  const def = importPackage(text);
  assert.deepEqual(def, raw.definition);
  assert.equal(exportPackage(def), JSON.stringify({ format: 'whale-app', version: 3, definition: raw.definition }));
  assert.equal(JSON.stringify(validateDefinition(def)), JSON.stringify(def));

  const plan = validateExecutionDefinition(def);
  assert.equal(plan.roles.size, 2);
  assert.equal(plan.tasks.size, 2);
  const reviewer = plan.roles.get('contract_reviewer');
  assert.equal(reviewer.grants.projectRead, true);
  assert.deepEqual(reviewer.limits, { maxSteps: 10, maxCalls: 8, timeoutMs: 120000, maxTokensPerRun: 48000 });
  assert.deepEqual(reviewer.grants.propose.update, [{ table: 'contracts', fields: ['risk_level'] }]);
  const planner = plan.roles.get('replenishment_planner');
  assert.ok(!planner.grants.projectRead, 'restock role must not read project folder');
  assert.deepEqual(planner.limits, { maxSteps: 8, maxCalls: 6, timeoutMs: 90000, maxTokensPerRun: 36000 });

  const reviewTask = plan.tasks.get('review_contract');
  assert.equal(reviewTask.allowRoot, true);
  assert.equal(reviewTask.inputs[0].required, true);
  assert.equal(reviewTask.inputs[0].multiple, false);

  // Engine add rejects any table with a non-formula readonly field; tables targeted
  // by propose.create must therefore contain none so model proposals can stage and commit.
  const contractsTable = def.tables.find(t => t.key === 'contracts');
  const reportsTable = def.tables.find(t => t.key === 'reports');
  assert.equal(contractsTable.label, '合同');
  assert.equal(mutableRows(contractsTable), true, 'contracts must be manually seedable in Desk UI');
  assert.equal(mutableRows(reportsTable), true, 'reports has no non-formula readonly field and is addable');
  assert.ok(reportsTable.fields.every(f => !f.readonly), 'reports has no readonly fields');
  assert.ok(!reviewer.grants.propose.create[0].fields.includes('score'));
  assert.ok(reviewer.grants.propose.create[0].fields.includes('report_code'));

  const baseRows = { contracts: [{ _id: 'r1', code: 'C-1001', title: '精密部件年度采购合同', counterparty: '甲辰智造（虚构）', status: '待审', risk_level: '低' }], items: [{ _id: 'i1', sku: 'SKU-01', name: '标准轴承', stock: 12, reorder_point: 30, restock_status: '待补货' }] };
  const ev1 = evaluate(def, baseRows);
  assert.equal(ev1.rows.contracts[0].score, 0);
  assert.equal(ev1.rows.items[0].shortage, 18);
  const ev2 = evaluate(def, { contracts: [{ ...baseRows.contracts[0], status: '已审' }], items: [{ ...baseRows.items[0], stock: 80, reorder_point: 50 }] });
  assert.equal(ev2.rows.contracts[0].score, 1);
  assert.equal(ev2.rows.items[0].shortage, 0);
});

test('example proposals compile, rehearse and materialize for both templates without READONLY add traps', async () => {
  const def = importPackage(await readFile(pkgUrl, 'utf8'));
  const initialData = {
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
  const baseData = evaluate(def, initialData).data;
  const applyAll = (actions) => {
    const engine = createEngine(def);
    let state = engine.evaluate(baseData, {});
    for (const action of actions) state = engine.applyAction(state.data, state.ui, action);
    return state.data;
  };

  const restockTask = makeTask({
    id: 'task-1', templateKey: 'plan_restock', roleKey: 'replenishment_planner', status: 'running',
    runs: [makeRun({ id: 'run-1', taskId: 'task-1', baseRevision: 1, status: 'running' })],
  });
  const restockProposal = await compileProposal({
    definition: def, data: initialData, baseRevision: 1, task: restockTask, runId: 'run-1',
    summary: '补货提案', operations: [
      { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-SKU01-001', sku: 'SKU-01', qty: 18 } },
      { op: 'update', table: 'items', id: 'i-sku-1', field: 'restock_status', value: '已下单' },
    ],
  }, { readDraftBlob: async () => null, now: () => NOW });
  const restockActions = await materializeProposalActions(restockProposal, restockTask, { readDraftBlob: async () => null });
  const afterRestock = applyAll(restockActions);
  assert.equal(afterRestock.purchase_orders.length, 1);
  assert.deepEqual(afterRestock.purchase_orders.map(r => [r.po_code, r.sku, r.qty, r.status]), [['PO-SKU01-001', 'SKU-01', 18, '待审']]);
  assert.equal(afterRestock.items.find(r => r.sku === 'SKU-01').restock_status, '已下单');
  assert.equal(afterRestock.items.find(r => r.sku === 'SKU-02').restock_status, '待补货');

  const storage = memoryStorage();
  const written = await writeDraftRevision(makeTask({
    id: 'task-2', templateKey: 'review_contract', roleKey: 'contract_reviewer', status: 'running',
    inputs: [{ key: 'contract', table: 'contracts', rowIds: ['c-1'] }],
    runs: [makeRun({ id: 'run-1', taskId: 'task-2', baseRevision: 1, status: 'running' })],
  }), {
    action: 'create', draftId: 'review_r1', kind: 'markdown', title: '审阅报告', text: '# C-1001 审阅报告\n\n条款整体可控，建议风险等级调为中。',
  }, { storage, runId: 'run-1', now: () => NOW - 1 });
  const reviewProposal = await compileProposal({
    definition: def, data: initialData, baseRevision: 1, task: written.task, runId: 'run-1',
    summary: '审阅报告与风险等级提案',
    operations: [
      { op: 'create', table: 'reports', fields: {
        report_code: 'RPT-C1001', contract_code: 'C-1001', summary: '条款整体可控',
        content: { draftId: 'review_r1', revision: 1 },
      } },
      { op: 'update', table: 'contracts', id: 'c-1', field: 'risk_level', value: '中' },
    ],
  }, { readDraftBlob: sha => storage.get(sha), now: () => NOW });
  const reviewActions = await materializeProposalActions(reviewProposal, written.task, { readDraftBlob: sha => storage.get(sha) });
  const afterReview = applyAll(reviewActions);
  assert.equal(afterReview.reports.length, 1);
  assert.equal(afterReview.reports[0].report_code, 'RPT-C1001');
  assert.equal(afterReview.reports[0].content, '# C-1001 审阅报告\n\n条款整体可控，建议风险等级调为中。');
  assert.equal(afterReview.contracts.find(r => r.code === 'C-1001').risk_level, '中');
  assert.equal(afterReview.contracts.find(r => r.code === 'C-1001').status, '待审');

  await assert.rejects(compileProposal({
    definition: def, data: initialData, baseRevision: 1, task: written.task, runId: 'run-1',
    summary: '试图写公式列', operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-X', score: 1 } }],
  }, { readDraftBlob: sha => storage.get(sha), now: () => NOW }), err => err.code === 'FORBIDDEN');
});

test('execution@1 example rejects bare definitions, autonomy keys, private payloads and local paths', async () => {
  const text = await readFile(pkgUrl, 'utf8');
  const def = importPackage(text);
  assert.throws(() => importPackage(JSON.stringify(def)), err => err instanceof Error);
  for (const key of ['data', 'tasksLedger', 'sourceRoot', 'credentials']) {
    const outerBad = JSON.parse(text);
    outerBad[key] = {};
    assert.throws(() => importPackage(JSON.stringify(outerBad)), /需要鲸鱼 v3 纯定义分享包/, 'outer ' + key);
    const innerBad = structuredClone(def);
    innerBad[key] = {};
    assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: innerBad })), err => err?.code === 'INVALID' && err?.path === 'definition.' + key && err.message === 'definition.' + key + ': 不支持的字段', 'inner ' + key);
  }
  for (const key of ['autoCommit', 'autonomy', 'model', 'script', 'webhook']) {
    const bad = structuredClone(def);
    bad.execution[key] = key === 'model' ? 'fixture' : true;
    assert.throws(
      () => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: bad })),
      err => err?.code === 'INVALID' && err.path === 'execution.' + key,
      key
    );
  }
  const withPath = structuredClone(def);
  withPath.execution.roles[0].instructions = '读取 D:\\private\\secret 后汇报';
  const matchPathGuard = err => err?.code === 'INVALID' && err?.path === 'execution.roles[0].instructions' && /本机路径/.test(err.message);
  assert.throws(() => exportPackage(withPath), matchPathGuard);
  assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: withPath })), matchPathGuard);

  // No local absolute paths, URLs, or private workspace markers in committed example assets.
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]|\/home\/|http:\/\/|https:\/\//);
});

test('execution@1 example sample source files are present, clean and parseable', async () => {
  const notes = await readFile(notesUrl, 'utf8');
  assert.ok(notes.includes('C-1001') && notes.includes('虚构'));
  assert.doesNotMatch(notes, /[A-Za-z]:[\\/]/);

  const csv = await readFile(csvUrl, 'utf8');
  const lines = csv.trim().split('\n').map(line => line.replace(/\r$/, '').split(','));
  assert.deepEqual(lines[0], ['sku', 'name', 'stock', 'reorder_point']);
  assert.equal(lines.length, 4);
  for (const cols of lines.slice(1)) {
    assert.equal(cols.length, 4);
    assert.ok(Number(cols[2]) >= 0 && Number(cols[3]) >= 0);
  }
  assert.equal(Number(lines[1][3]) - Number(lines[1][2]), 18);
});
