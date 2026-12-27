import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionEnabled, createEngine, ENGINE_LIMITS, engineFromPlan, recordControls, selectedRow, viewRows, viewVisible,
} from '../../src/dshome/platform/studio/engine/index.mjs';
import { build } from '../../src/dshome/platform/studio/engine/schema.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1));

const definition = () => ({
  version: 3,
  name: '批量等价',
  tables: [
    { key: 'items', label: '条目', primary: 'sku', fields: [
      { key: 'sku', label: '编码', type: 'text', required: true },
      { key: 'cat', label: '分类', type: 'text' },
      { key: 'qty', label: '数量', type: 'number', min: 0, max: 100 },
      { key: 'price', label: '单价', type: 'number', min: 0 },
      { key: 'kind', label: '类别', type: 'enum', options: ['A', 'B', 'C'], default: 'A' },
      { key: 'status', label: '状态', type: 'enum', options: ['new', 'open', 'done', 'archived'], default: 'new',
        transitions: [['new', 'open'], ['open', 'done'], ['open', 'new'], ['done', 'archived']] },
      { key: 'flag', label: '标记', type: 'boolean' },
      { key: 'day', label: '日期', type: 'date' },
      { key: 'memo', label: '备注', type: 'text' },
      { key: 'amount', label: '金额', type: 'number', formula: 'qty * price' },
      { key: 'rate', label: '费率', type: 'number', formula: 'lookup(cats.code, cat, cats.rate)' },
      { key: 'gross', label: '含税', type: 'number', formula: 'amount * (1 + settings.tax) * coalesce(rate, 1)' },
      { key: 'net', label: '净额', type: 'number', formula: `if(status == 'done', gross, gross - 1)` },
    ] },
    { key: 'cats', label: '分类', primary: 'code', fields: [
      { key: 'code', label: '分类码', type: 'text', required: true },
      { key: 'rate', label: '费率', type: 'number', min: 0, max: 10 },
      { key: 'sumQty', label: '合计', type: 'number', formula: 'sum(items.qty, items.cat, code)' },
    ] },
    { key: 'settings', label: '参数', singleton: true, fields: [
      { key: 'tax', label: '税率', type: 'number', min: 0, max: 1 },
    ] },
    { key: 'locked', label: '只读', readonly: true, fields: [
      { key: 'v', label: '值', type: 'number' },
    ] },
  ],
  views: [
    { key: 'itemList', title: '条目', kind: 'table', table: 'items', sort: { field: 'qty' }, actions: ['finish', 'half'] },
    { key: 'itemBoard', title: '看板', kind: 'board', table: 'items', group: 'status' },
    { key: 'catList', title: '分类', kind: 'table', table: 'cats' },
    { key: 'params', title: '参数', kind: 'controls', table: 'settings' },
  ],
  actions: [
    { key: 'finish', label: '完成', table: 'items', when: `status == 'open'`, effects: [
      { type: 'transition', field: 'status', formula: `'done'` },
      { type: 'set', field: 'price', formula: 'price + 1' },
    ] },
    { key: 'half', label: '减半', table: 'items', effects: [
      { type: 'set', field: 'price', formula: 'price * 0.5' },
    ] },
    { key: 'boom', label: '故障', table: 'items', effects: [
      { type: 'set', field: 'price', formula: '1 / (qty - qty)' },
    ] },
  ],
});

function initialData() {
  return {
    items: [
      { _id: 'i1', sku: 'S1', cat: 'c1', qty: 3, price: 10, kind: 'A', status: 'new', flag: true, day: '2026-01-01', memo: 'a' },
      { _id: 'i2', sku: 'S2', cat: 'c2', qty: 0, price: 4, kind: 'B', status: 'open', flag: false, day: '2026-01-02', memo: '' },
      { _id: 'i3', sku: 'S3', cat: 'c1', qty: 5, price: 2, kind: 'C', status: 'done', flag: true, day: null, memo: null },
    ],
    cats: [
      { _id: 'c1', code: 'c1', rate: 2 },
      { _id: 'c2', code: 'c2', rate: 1.5 },
    ],
    settings: [{ _id: 's', tax: 0.1 }],
    locked: [{ _id: 'l1', v: 1 }],
  };
}
const initialUi = () => ({ selected: { items: 'i1' }, filters: { cats: '' } });

function assertInteractiveParity(actual, expected, def) {
  for (const view of def.views) {
    assert.deepEqual(viewRows(actual, view), viewRows(expected, view), `viewRows ${view.key}`);
    assert.deepEqual(selectedRow(actual, view), selectedRow(expected, view), `selectedRow ${view.key}`);
    assert.equal(viewVisible(actual, view), viewVisible(expected, view), `viewVisible ${view.key}`);
    assert.deepEqual(recordControls(actual, view, new Set()), recordControls(expected, view, new Set()), `recordControls ${view.key}`);
  }
  for (const cmd of def.actions) {
    for (const row of expected.rows[cmd.table]) {
      assert.equal(actionEnabled(actual, cmd.key, row._id), actionEnabled(expected, cmd.key, row._id), `actionEnabled ${cmd.key}`);
    }
  }
}

function captureError(fn) {
  try { fn(); } catch (error) { return { code: error.code, path: error.path, message: error.message }; }
  return null;
}
function runSerial(engine, data, ui, actions) {
  let d = data, u = ui, last;
  for (const action of actions) {
    last = engine.applyAction(d, u, action);
    d = last.data;
    u = last.ui;
  }
  return { result: last ?? engine.evaluate(d, u), data: d, ui: u };
}

function randomAction(rand, state, seq) {
  const itemIds = state.rows.items.map(r => r._id);
  const catIds = state.rows.cats.map(r => r._id);
  const roll = rand();
  if (roll < 0.10) return { type: 'select', table: 'items', id: pick(rand, itemIds) };
  if (roll < 0.18) return { type: 'filter', table: 'items', value: pick(rand, ['', 'S', 'c1', 'done', 'xyz', '  ']) };
  if (roll < 0.25) return { type: 'select', table: 'cats', id: pick(rand, catIds) };
  if (roll < 0.42) {
    const id = pick(rand, itemIds);
    const field = pick(rand, ['qty', 'price', 'kind', 'flag', 'memo', 'day', 'cat', 'sku']);
    const value = field === 'qty' ? int(rand, 0, 20) : field === 'price' ? int(rand, 0, 30) + 0.5 :
      field === 'kind' ? pick(rand, ['A', 'B', 'C']) : field === 'flag' ? rand() < 0.5 :
      field === 'day' ? (rand() < 0.3 ? null : '2026-03-15') : field === 'cat' ? pick(rand, ['c1', 'c2', null]) :
      field === 'memo' ? pick(rand, [null, '', 'm' + int(rand, 0, 50)]) : pick(rand, ['S9', 'S8', 'S7', 'S1']);
    return { type: 'edit', table: 'items', id, field, value };
  }
  if (roll < 0.52) {
    const edges = [['new', 'open'], ['open', 'done'], ['open', 'new'], ['done', 'archived']];
    const candidates = state.rows.items.filter(r => edges.some(([from]) => from === r.status));
    if (candidates.length) {
      const row = pick(rand, candidates);
      const allowed = edges.filter(([from]) => from === row.status).map(([, to]) => to);
      return { type: 'transition', table: 'items', id: row._id, field: 'status', value: pick(rand, allowed) };
    }
  }
  if (roll < 0.66) {
    const id = `n${seq}_${int(rand, 0, 5)}`;
    return { type: 'add', table: 'items', id, values: {
      sku: `NS_${seq}_${int(rand, 1, 20)}`, qty: int(rand, 1, 9), price: int(rand, 1, 12), kind: pick(rand, ['A', 'B', 'C']), flag: rand() < 0.5,
    } };
  }
  if (roll < 0.74 && itemIds.length > 1) {
    return { type: 'remove', table: 'items', id: pick(rand, itemIds) };
  }
  if (roll < 0.84) {
    const id = pick(rand, itemIds);
    return { type: 'run', key: pick(rand, ['finish', 'half']), id };
  }
  if (roll < 0.90) {
    return { type: 'edit', table: 'settings', id: 's', field: 'tax', value: Math.round(rand() * 50) / 100 };
  }
  if (roll < 0.95) {
    const cat = pick(rand, state.rows.cats);
    return { type: 'edit', table: 'cats', id: cat._id, field: 'rate', value: Math.round(rand() * 30) / 10 };
  }
  return { type: 'edit', table: 'settings', id: 's', field: 'tax', value: null };
}

test('engine exposes applyActions on createEngine and engineFromPlan; empty batch equals evaluate', () => {
  const def = definition();
  const e1 = createEngine(def), e2 = engineFromPlan(build(def));
  assert.equal(typeof e1.applyActions, 'function');
  assert.equal(typeof e2.applyActions, 'function');
  assert.deepEqual(e1.applyActions(initialData(), initialUi(), []), createEngine(def).evaluate(initialData(), initialUi()));
  assert.deepEqual(e2.applyActions(initialData(), undefined, []), createEngine(def).evaluate(initialData(), undefined));
});

test('random multi-table sequences match serial applyAction across 20 seeds', () => {
  const def = definition();
  for (let seed = 1; seed <= 20; seed++) {
    const rand = mulberry32(seed * 7919);
    const count = int(rand, 20, 50);
    const probe = createEngine(def);
    let probeRun = probe.evaluate(initialData(), initialUi());
    const actions = [];
    for (let i = 0; i < count; i++) {
      const candidate = randomAction(rand, probeRun, i);
      try {
        probeRun = probe.applyAction(probeRun.data, probeRun.ui, candidate);
        actions.push(candidate);
      } catch {
        if (rand() < 0.25) {
          const attempt = [...actions, candidate];
          assert.deepEqual(
            captureError(() => createEngine(def).applyActions(initialData(), initialUi(), attempt)),
            captureError(() => runSerial(createEngine(def), initialData(), initialUi(), attempt)),
          );
        }
      }
    }
    const serialEngine = createEngine(def), batchEngine = createEngine(def);
    const expected = runSerial(serialEngine, initialData(), initialUi(), actions).result;
    const actual = batchEngine.applyActions(initialData(), initialUi(), actions);
    assert.deepEqual(actual, expected, `seed ${seed} final result`);
    assertInteractiveParity(actual, expected, def);

    // Incremental previous cache carries over cleanly into later mixed calls.
    const follow = { type: 'edit', table: 'items', id: actual.data.items[0]._id, field: 'price', value: 17 };
    assert.deepEqual(batchEngine.applyAction(actual.data, actual.ui, follow),
      serialEngine.applyAction(expected.data, expected.ui, follow));
    assert.deepEqual(batchEngine.evaluate(actual.data, actual.ui), serialEngine.evaluate(expected.data, expected.ui));
  }
});

test('pure random action streams either succeed identically or fail at the exact same step with identical error', () => {
  const def = definition();
  for (let seed = 1; seed <= 12; seed++) {
    const rand = mulberry32(seed * 104729 + 13);
    const pool = initialData();
    const allIds = ['i1', 'i2', 'i3', 'n1', 'n2', 'missing'];
    const actions = Array.from({ length: 30 }, (_, i) => {
      const kind = int(rand, 0, 7);
      if (kind === 0) return { type: 'edit', table: 'items', id: pick(rand, allIds), field: 'qty', value: pick(rand, [1, 5, -3, 'x', null, 200]) };
      if (kind === 1) return { type: 'add', table: 'items', id: `n${int(rand, 1, 3)}`, values: { sku: pick(rand, ['S1', 'SX', 'SY']), qty: pick(rand, [1, -1, 'bad']), price: 2 } };
      if (kind === 2) return { type: 'transition', table: 'items', id: pick(rand, allIds), field: 'status', value: pick(rand, ['new', 'open', 'done', 'archived']) };
      if (kind === 3) return { type: 'remove', table: 'items', id: pick(rand, allIds) };
      if (kind === 4) return { type: 'run', key: pick(rand, ['finish', 'half', 'boom', 'nope']), id: pick(rand, allIds) };
      if (kind === 5) return { type: 'select', table: 'items', id: pick(rand, allIds) };
      if (kind === 6) return { type: 'filter', table: 'items', value: pick(rand, ['S', '']) };
      return { type: 'edit', table: pick(rand, ['items', 'cats', 'nope']), id: pick(rand, allIds), field: 'rate', value: 1 };
    });
    const serialErr = captureError(() => runSerial(createEngine(def), initialData(), initialUi(), actions));
    const batchErr = captureError(() => createEngine(def).applyActions(initialData(), initialUi(), actions));
    assert.deepEqual(batchErr, serialErr, `seed ${seed} error parity`);
    if (serialErr) {
      // Find the first failing prefix length k; batch must succeed below k and throw the same error at k+1.
      let k = 0;
      while (k < actions.length) {
        const prefix = actions.slice(0, k + 1);
        if (captureError(() => runSerial(createEngine(def), pool, initialUi(), prefix))) break;
        k++;
      }
      assert.equal(captureError(() => createEngine(def).applyActions(initialData(), initialUi(), actions.slice(0, k))), null);
      assert.deepEqual(captureError(() => createEngine(def).applyActions(initialData(), initialUi(), actions.slice(0, k + 1))), serialErr);
    } else {
      assert.deepEqual(createEngine(def).applyActions(initialData(), initialUi(), actions),
        runSerial(createEngine(def), initialData(), initialUi(), actions).result);
    }
  }
});

test('no fix-forward: illegal intermediate steps fail immediately even if later actions repair them', () => {
  const def = definition(), data = initialData(), ui = initialUi();
  const cases = [
    // add accepts raw values without setValue scalar check; only post-apply data validation catches these.
    [
      { type: 'add', table: 'items', id: 'bad1', values: { sku: 'NEW1', qty: -5, price: 1 } },
      { type: 'edit', table: 'items', id: 'bad1', field: 'qty', value: 5 },
    ],
    [
      { type: 'add', table: 'items', id: 'bad2', values: { sku: 'S1', qty: 2, price: 1 } },
      { type: 'edit', table: 'items', id: 'bad2', field: 'sku', value: 'UNIQUE' },
    ],
    [
      { type: 'add', table: 'items', id: 'bad3', values: { sku: null, qty: 2, price: 1 } },
      { type: 'edit', table: 'items', id: 'bad3', field: 'sku', value: 'FIXED' },
    ],
    [
      { type: 'edit', table: 'items', id: 'i1', field: 'qty', value: 'bad' },
      { type: 'edit', table: 'items', id: 'i1', field: 'qty', value: 10 },
    ],
    [
      { type: 'transition', table: 'items', id: 'i1', field: 'status', value: 'archived' },
      { type: 'transition', table: 'items', id: 'i1', field: 'status', value: 'open' },
    ],
    [
      { type: 'edit', table: 'items', id: 'i1', field: 'nonexistent', value: 1 },
      { type: 'edit', table: 'items', id: 'i1', field: 'qty', value: 10 },
    ],
    [
      { type: 'add', table: 'items', id: 'bad4', values: { sku: 'S3', extraField: 1 } },
      { type: 'remove', table: 'items', id: 'bad4' },
    ],
    [
      { type: 'remove', table: 'items', id: 'i1' },
      { type: 'edit', table: 'items', id: 'i1', field: 'qty', value: 10 },
    ],
    [
      { type: 'run', key: 'boom', id: 'i1' },
      { type: 'edit', table: 'items', id: 'i1', field: 'price', value: 3 },
    ],
    [
      { type: 'edit', table: 'settings', id: 's', field: 'tax', value: 5 },
      { type: 'edit', table: 'settings', id: 's', field: 'tax', value: 0.2 },
    ],
  ];
  for (const [index, pair] of cases.entries()) {
    const full = [pair[0], { type: 'select', table: 'items', id: 'i2' }, pair[1]];
    const serial = captureError(() => runSerial(createEngine(def), data, ui, full));
    assert.ok(serial, `case ${index} must fail serially`);
    const batch = captureError(() => createEngine(def).applyActions(data, ui, full));
    assert.deepEqual(batch, serial, `case ${index} full batch`);
    let k = 0;
    while (k < full.length && !captureError(() => runSerial(createEngine(def), data, ui, full.slice(0, k + 1)))) k++;
    assert.ok(k < full.length, `case ${index} first failing index exists`);
    assert.equal(captureError(() => createEngine(def).applyActions(data, ui, full.slice(0, k))), null, `case ${index} before step ${k + 1} succeeds`);
    assert.deepEqual(captureError(() => createEngine(def).applyActions(data, ui, full.slice(0, k + 1))), batch, `case ${index} fails at exact step ${k + 1}`);
  }
});

test('structural limits: singleton row cap and L.cells cap fail at the violating step', () => {
  const def = definition();
  const singletonPair = [
    { type: 'add', table: 'settings', id: 's2', values: { tax: 0.2 } },
    { type: 'remove', table: 'settings', id: 's2' },
  ];
  const serial = captureError(() => runSerial(createEngine(def), initialData(), {}, singletonPair));
  assert.deepEqual(serial, { code: 'INVALID', path: 'data.settings', message: 'data.settings: 需记录数组，单例最多一行' });
  assert.deepEqual(captureError(() => createEngine(def).applyActions(initialData(), {}, singletonPair)), serial);

  const fields = [{ key: 'code', label: '编码', type: 'text' },
    ...Array.from({ length: 22 }, (_, i) => ({ key: 'n' + i, label: 'N' + i, type: 'number' })),
    { key: 'calc', label: '合计', type: 'number', formula: 'n0 + 1' }];
  const wideDef = { version: 3, name: '宽表', tables: [{ key: 'wide', label: '宽', fields }], views: [{ key: 'v', title: 'v', kind: 'table', table: 'wide' }] };
  const perRow = fields.length;
  const baseRows = Math.floor(ENGINE_LIMITS.cells / perRow);
  assert.ok(baseRows * perRow <= ENGINE_LIMITS.cells && (baseRows + 1) * perRow > ENGINE_LIMITS.cells);
  const wideData = { wide: Array.from({ length: baseRows }, (_, i) => ({ _id: `r${i}`, code: `c${i}` })) };
  const addOver = { type: 'add', table: 'wide', id: 'overflow', values: { code: 'over' } };
  const removeOver = { type: 'remove', table: 'wide', id: 'overflow' };
  const pair = [addOver, removeOver];
  const limitSerial = captureError(() => runSerial(createEngine(wideDef), wideData, {}, pair));
  assert.equal(limitSerial.code, 'LIMIT');
  assert.equal(limitSerial.path, 'data.wide');
  assert.deepEqual(captureError(() => createEngine(wideDef).applyActions(wideData, {}, pair)), limitSerial);
});

test('final L.dataBytes overflow is rejected by checkData; transient overflow allowed mid-batch', () => {
  const bigDef = { version: 3, name: '大文本', tables: [{ key: 'docs', label: '文档', fields: [
    { key: 'a', label: 'A', type: 'longtext' }, { key: 'b', label: 'B', type: 'longtext' },
  ] }], views: [{ key: 'v', title: 'v', kind: 'table', table: 'docs' }] };
  const meg = 'x'.repeat(1024 * 1024);
  const data = { docs: Array.from({ length: 31 }, (_, i) => ({ _id: `d${i}`, a: meg })) };
  const heavyAdd = { type: 'add', table: 'docs', id: 'tmp', values: { a: meg, b: meg } };
  const removeTmp = { type: 'remove', table: 'docs', id: 'tmp' };

  const transient = createEngine(bigDef).applyActions(data, {}, [heavyAdd, removeTmp]);
  assert.equal(transient.data.docs.length, 31);
  assert.deepEqual(transient.data, data);

  const overFinal = [heavyAdd, removeTmp, heavyAdd];
  assert.equal(captureError(() => createEngine(bigDef).applyActions(data, {}, overFinal)).code, 'LIMIT');
});

test('applyActions isolates input data/ui, returned data and frozen rows from engine cache', () => {
  const def = definition();
  const input = initialData(), ui = initialUi();
  const inputSnapshot = structuredClone(input), uiSnapshot = structuredClone(ui);
  const actions = [
    { type: 'edit', table: 'items', id: 'i1', field: 'qty', value: 7 },
    { type: 'add', table: 'items', id: 'new1', values: { sku: 'NEW-SKU', qty: 2, price: 3 } },
    { type: 'filter', table: 'items', value: 'S' },
  ];
  const engine = createEngine(def);
  const result = engine.applyActions(input, ui, actions);
  assert.deepEqual(input, inputSnapshot);
  assert.deepEqual(ui, uiSnapshot);
  assert.notEqual(result.data, input);
  assert.notEqual(result.data.items, input.items);
  assert.ok(Object.isFrozen(result.rows) && Object.isFrozen(result.rows.items) && Object.isFrozen(result.rows.items[0]));

  const clean = structuredClone(result.data);
  result.data.items[0].qty = 99999;
  result.data.items[0].sku = 'MUTATED';
  result.ui.filters.items = 'corrupted';
  assert.deepEqual(input, inputSnapshot);

  const fresh = createEngine(def).evaluate(clean, { selected: result.ui.selected, filters: { items: 'S' } });
  const afterMutation = engine.evaluate(clean, { selected: result.ui.selected, filters: { items: 'S' } });
  assert.deepEqual(afterMutation.rows, fresh.rows);
  assert.deepEqual(afterMutation.issues, fresh.issues);

  // Engine incremental cache is reused inside batch: untouched formula cells are not recomputed.
  const manyRows = { items: Array.from({ length: 200 }, (_, i) => ({ _id: `r${i}`, sku: `K${i}`, qty: i % 50, price: 2, status: 'new' })) };
  const batchEngine = createEngine(def);
  const batchRes = batchEngine.applyActions(manyRows, {}, Array.from({ length: 5 }, (_, i) => ({
    type: 'edit', table: 'items', id: `r${i}`, field: 'qty', value: i + 10,
  })));
  assert.ok(batchRes.stats.reused > 500, `expected formula cache reuse, got ${JSON.stringify(batchRes.stats)}`);
  const serialRes = runSerial(createEngine(def), manyRows, {}, Array.from({ length: 5 }, (_, i) => ({
    type: 'edit', table: 'items', id: `r${i}`, field: 'qty', value: i + 10,
  }))).result;
  assert.deepEqual(batchRes, serialRes);
});
