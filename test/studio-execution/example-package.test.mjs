import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateDefinition, evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { validateExecutionDefinition } from '../../src/dshome/platform/studio/execution/model.mjs';
import { exportPackage, importPackage } from '../../src/dshome/platform/studio/portable/index.mjs';
import { mutableRows } from '../../src/dshome/platform/studio/views/model.mjs';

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
  assert.deepEqual(reviewer.limits, { maxSteps: 10, maxCalls: 8, timeoutMs: 120000, maxTokensPerRun: 18000 });
  assert.deepEqual(reviewer.grants.propose.update, [{ table: 'contracts', fields: ['risk_level'] }]);
  const planner = plan.roles.get('replenishment_planner');
  assert.ok(!planner.grants.projectRead, 'restock role must not read project folder');
  assert.deepEqual(planner.limits, { maxSteps: 8, maxCalls: 6, timeoutMs: 90000, maxTokensPerRun: 12000 });

  const reviewTask = plan.tasks.get('review_contract');
  assert.equal(reviewTask.allowRoot, true);
  assert.equal(reviewTask.inputs[0].required, true);
  assert.equal(reviewTask.inputs[0].multiple, false);

  // Interactive seeding rule: contracts is manually seedable (no non-formula readonly field);
  // reports carries the non-formula readonly field (locked) outside proposal grants.
  const contractsTable = def.tables.find(t => t.key === 'contracts');
  const reportsTable = def.tables.find(t => t.key === 'reports');
  assert.equal(contractsTable.label, '合同');
  assert.equal(mutableRows(contractsTable), true, 'contracts must be manually seedable in Desk UI');
  assert.equal(mutableRows(reportsTable), false, 'reports carries non-formula readonly locked field');
  assert.ok(!reviewer.grants.propose.create[0].fields.includes('locked'));
  assert.ok(!reviewer.grants.propose.create[0].fields.includes('score'));

  const baseRows = { contracts: [{ _id: 'r1', code: 'C-1001', title: '精密部件年度采购合同', counterparty: '甲辰智造（虚构）', status: '待审', risk_level: '低' }], items: [{ _id: 'i1', sku: 'SKU-01', name: '标准轴承', stock: 12, reorder_point: 30, restock_status: '待补货' }] };
  const ev1 = evaluate(def, baseRows);
  assert.equal(ev1.rows.contracts[0].score, 0);
  assert.equal(ev1.rows.items[0].shortage, 18);
  const ev2 = evaluate(def, { contracts: [{ ...baseRows.contracts[0], status: '已审' }], items: [{ ...baseRows.items[0], stock: 80, reorder_point: 50 }] });
  assert.equal(ev2.rows.contracts[0].score, 1);
  assert.equal(ev2.rows.items[0].shortage, 0);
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
