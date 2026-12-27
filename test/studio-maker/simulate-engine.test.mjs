import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace } from '../../src/dshome/platform/studio/maker/draft.mjs';
import { createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';

const definition = () => ({
  version: 3,
  name: '沙盘复用',
  tables: [{ key: 'goods', label: '商品', primary: 'code', fields: [
    { key: 'code', label: '码', type: 'text' },
    { key: 'qty', label: '量', type: 'number', min: 0, max: 100 },
    { key: 'price', label: '价', type: 'number', min: 0 },
    { key: 'stage', label: '段', type: 'enum', options: ['s1', 's2', 's3'], default: 's1', transitions: [['s1', 's2'], ['s2', 's3']] },
    { key: 'total', label: '额', type: 'number', formula: 'qty * price' },
    { key: 'inv', label: '倒', type: 'number', formula: 'price / qty' },
  ] }],
  views: [{ key: 'v', title: '表', kind: 'table', table: 'goods', actions: ['step', 'risky'] }],
  actions: [
    { key: 'step', label: '推进', table: 'goods', when: `qty > 0 && stage != 's3'`, effects: [
      { type: 'transition', field: 'stage', formula: `if(stage == 's1', 's2', 's3')` },
      { type: 'set', field: 'qty', formula: 'qty + 1' },
    ] },
    { key: 'risky', label: '冒险', table: 'goods', effects: [
      { type: 'set', field: 'price', formula: 'price / (qty - qty)' },
    ] },
  ],
});
const fixture = () => ({
  goods: [
    { _id: 'g1', code: 'A', qty: 1, price: 5, stage: 's1' },
    { _id: 'g2', code: 'B', qty: 3, price: 2, stage: 's2' },
  ],
});

function referenceSimulate(def, data, actions) {
  const engine = createEngine(def);
  let run = engine.evaluate(data);
  for (const action of actions) run = engine.applyAction(run.data, run.ui, action);
  return run;
}

test('simulate reuses one engine across steps while keeping intermediate state and results exact', () => {
  const def = definition();
  const actions = [
    { type: 'run', key: 'step', id: 'g1' },
    { type: 'run', key: 'step', id: 'g1' },
    { type: 'edit', table: 'goods', id: 'g1', field: 'price', value: 9 },
    { type: 'edit', table: 'goods', id: 'g2', field: 'qty', value: 10 },
    { type: 'add', table: 'goods', id: 'g3', values: { code: 'C', qty: 4, price: 3 } },
    { type: 'run', key: 'step', id: 'g3' },
    { type: 'filter', table: 'goods', value: 'C' },
    { type: 'remove', table: 'goods', id: 'g3' },
  ];

  const ref = referenceSimulate(def, fixture(), actions);
  const expectedCells = [
    { table: 'goods', id: 'g1', field: 'stage', value: 's3' },
    { table: 'goods', id: 'g1', field: 'qty', value: 3 },
    { table: 'goods', id: 'g1', field: 'total', value: ref.rows.goods.find(r => r._id === 'g1').total },
    { table: 'goods', id: 'g2', field: 'total', value: 20 },
  ];

  const w1 = workspace({ draft: { definition: def } }), w2 = workspace({ draft: { definition: def } });
  const r1 = w1.workbench_simulate({ data: fixture(), actions, expect: expectedCells });
  const r2 = w2.workbench_simulate({ data: fixture(), actions, expect: expectedCells });
  assert.deepEqual(r1, r2);
  assert.equal(r1.simulated, true);
  assert.equal(r1.passed, expectedCells.length);
  assert.equal(r1.issueCount, 0);

  // Identical scenario signature reuses scenario id; a new signature allocates next id.
  const again1 = w1.workbench_simulate({ data: fixture(), actions, expect: expectedCells });
  const again2 = w2.workbench_simulate({ data: fixture(), actions, expect: expectedCells });
  assert.deepEqual(again1, again2);
  assert.equal(again1.scenario, r1.scenario);
  const shorter = actions.slice(1);
  const refShorter = referenceSimulate(def, fixture(), shorter).rows.goods.find(r => r._id === 'g1');
  const shorterArgs = { data: fixture(), actions: shorter,
    expect: [{ table: 'goods', id: 'g1', field: 'qty', value: refShorter.qty }] };
  const other1 = w1.workbench_simulate(shorterArgs), other2 = w2.workbench_simulate(shorterArgs);
  assert.deepEqual(other1, other2);
  assert.equal(other1.scenario, r1.scenario + 1);

  assert.equal(w1.progress.simulated, w2.progress.simulated);
  assert.deepEqual(w1.progress, w2.progress);
});

test('simulate error attribution for run hard faults, conditions and expectation mismatches is unchanged', () => {
  const def = definition();
  const mk = () => workspace({ draft: { definition: def } });
  const w1 = mk(), w2 = mk();

  const runCase = (w, args) => {
    try { return { ok: w.workbench_simulate(args) }; }
    catch (error) { return { code: error.code, message: error.message, publicMessage: error.publicMessage }; }
  };

  const cases = [
    // run effect DIV_ZERO -> recorded in failedTrials with scenario action message
    { data: fixture(), actions: [{ type: 'run', key: 'risky', id: 'g1' }], expect: [{ table: 'goods', id: 'g1', field: 'price', value: 5 }] },
    // run when false -> CONDITION error rethrown as-is, not recorded in failedTrials
    { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: 0 }, { type: 'run', key: 'step', id: 'g1' }] },
    // hard formula issue in run diagnostics when expect omitted (g1 qty -> 0 makes inv DIV_ZERO)
    { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: 0 }] },
    // expectation mismatch
    { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: 7 }], expect: [{ table: 'goods', id: 'g1', field: 'qty', value: 8 }] },
    // plain invalid edit TYPE error
    { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: -2 }] },
    // >16 actions rejected
    { data: fixture(), actions: Array.from({ length: 17 }, () => ({ type: 'select', table: 'goods', id: 'g1' })) },
  ];
  for (const [index, args] of cases.entries()) {
    const a = runCase(w1, args), b = runCase(w2, args);
    assert.ok(!a.ok, `case ${index} must fail`);
    assert.deepEqual(a, b, `case ${index} error parity`);
    assert.deepEqual(w1.progress, w2.progress, `case ${index} progress parity`);
  }

  // After a failed trial, a sound rerun of the exact scenario clears it in both.
  const badScenario = { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: 0 }] };
  const passScenario = { data: fixture(), actions: [{ type: 'edit', table: 'goods', id: 'g1', field: 'qty', value: 0 }], expect: [{ table: 'goods', id: 'g1', field: 'qty', value: 0 }] };
  assert.ok(!runCase(w1, badScenario).ok);
  assert.ok(!runCase(w2, badScenario).ok);
  assert.ok(w1.progress.failedTrials > 0);
  assert.deepEqual(w1.progress, w2.progress);
  const p1 = runCase(w1, passScenario), p2 = runCase(w2, passScenario);
  assert.deepEqual(p1, p2);
  assert.deepEqual(w1.progress, w2.progress);
});
