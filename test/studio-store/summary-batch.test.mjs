import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { check, editData, engine } from '../../src/dshome/platform/studio/store/model.mjs';
import { createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';
import { create, edit, initial, memory } from './fixtures.mjs';

const boardSummaryFields = board => {
  const { id, name, project, revision, updatedAt, archived } = board;
  return { id, name, project, revision, updatedAt, archived };
};

function countingPagesFacility(base) {
  const state = { chunkGets: 0 };
  const facility = {
    ...base,
    async open(spec) {
      const handle = await base.open(spec);
      if (spec.name !== 'dshome_studio_pages') return handle;
      return {
        ...handle,
        table(name) {
          const target = handle.table(name);
          return {
            ...target,
            get(key) {
              state.chunkGets++;
              return target.get(key);
            },
          };
        },
      };
    },
  };
  return { facility, state };
}

test('store.summary matches decoded get fields, stays read-only and never decodes chunks', async () => {
  const db = memory();
  const { facility, state } = countingPagesFacility(db);
  const store = createStore(facility);
  const created = await store.run(create());
  await store.run(edit(created, 8, 'edit-a'));
  const latestBoard = await store.run(edit({ ...created, revision: 2 }, 11, 'edit-b'));

  async function verifyCurrent(expected) {
    const before = state.chunkGets;
    const s1 = await store.summary(expected.id);
    const summaryGets = state.chunkGets - before;
    assert.deepEqual(s1, boardSummaryFields(expected));
    assert.deepEqual(s1, boardSummaryFields(await store.run({ action: 'get', id: expected.id })));

    const head = db.manifests.get('owner');
    const liveRefs = new Set(head.entries.flatMap(entry => entry.refs));
    const latestEntry = head.entries.filter(entry => entry.id === expected.id).at(-1);
    assert.equal(summaryGets, liveRefs.size, 'summary only touches chunk refs during manifest verify');

    const getBefore = state.chunkGets;
    await store.run({ action: 'get', id: expected.id });
    const getReads = state.chunkGets - getBefore;
    assert.equal(getReads - summaryGets, latestEntry.refs.length, 'get decodes latest entry chunks while summary does not');

    s1.name = 'tampered';
    s1.revision = -1;
    s1.archived = !s1.archived;
    const s2 = await store.summary(expected.id);
    assert.notEqual(s1, s2);
    assert.deepEqual(s2, boardSummaryFields(expected));
    assert.deepEqual(await store.summary(expected.id, undefined), boardSummaryFields(expected));
  }
  await verifyCurrent(latestBoard);
  await verifyCurrent(await store.run({ action: 'archive', id: latestBoard.id, expectedRevision: 3, requestId: 'arch-1', value: true }));

  await assert.rejects(store.summary('00000000-0000-4000-8000-000000000000'), { code: 'NOT_FOUND', message: '未找到相应的工作台或历史版本。' });
  await assert.rejects(store.run({ action: 'summary', id: latestBoard.id }), { code: 'INVALID' });
  await assert.rejects(store.summary(latestBoard.id, () => false), { code: 'DENIED' });
  await assert.rejects(store.summary(latestBoard.id, () => { throw Error('boom'); }), { code: 'DENIED' });

  const closed = createStore(memory());
  await closed.close();
  await assert.rejects(closed.summary(latestBoard.id), { code: 'DENIED' });
  await store.close();
});

test('store.summary follows latest manifest revision under serialized writes', async () => {
  const store = createStore(memory());
  const a = await store.run(create());
  const edits = await Promise.all([
    store.run(edit(a, 7, 'p1')),
    store.summary(a.id),
  ]);
  assert.equal(edits[1].id, a.id);
  const after = await store.summary(a.id);
  assert.equal(after.revision, 2);
  assert.deepEqual(after, boardSummaryFields(await store.run({ action: 'get', id: a.id })));
  await store.close();
});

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

const batchDef = () => ({
  version: 3,
  name: '批量编辑',
  tables: [
    { key: 'rows', label: '行', primary: 'code', fields: [
      { key: 'code', label: '码', type: 'text', required: true },
      { key: 'qty', label: '量', type: 'number', min: 0, max: 50 },
      { key: 'price', label: '价', type: 'number', min: 0 },
      { key: 'status', label: '态', type: 'enum', options: ['a', 'b', 'c'], default: 'a', transitions: [['a', 'b'], ['b', 'c'], ['c', 'a']] },
      { key: 'amount', label: '额', type: 'number', formula: 'qty * price' },
      { key: 'taxed', label: '税', type: 'number', formula: 'amount * 1.13' },
    ] },
  ],
  views: [{ key: 'v', title: 'v', kind: 'table', table: 'rows', actions: ['bump'] }],
  actions: [
    { key: 'bump', label: '加', table: 'rows', when: 'qty > 0', effects: [
      { type: 'set', field: 'price', formula: 'price + 1' },
      { type: 'transition', field: 'status', formula: `if(status == 'a', 'b', if(status == 'b', 'c', 'a'))` },
    ] },
  ],
});
function batchBoard() {
  return {
    definition: batchDef(),
    data: {
      rows: [
        { _id: 'r1', code: 'A', qty: 2, price: 3, status: 'a' },
        { _id: 'r2', code: 'B', qty: 4, price: 5, status: 'b' },
        { _id: 'r3', code: 'C', qty: 0, price: 8, status: 'c' },
      ],
    },
  };
}

function referenceEditData(board, actions) {
  check(Array.isArray(actions) && actions.length > 0 && actions.length <= 512, '一次保存须含 1–512 个编辑操作。');
  check(actions.some(a => a && !['select', 'filter'].includes(a.type)), '不能仅保存选择或筛选条件。');
  return engine(() => {
    const runtime = createEngine(board.definition);
    let data = board.data, ui = {};
    for (const action of actions) ({ data, ui } = runtime.applyAction(data, ui, action));
    return data;
  });
}
function storeError(fn) {
  try { fn(); } catch (error) { return { code: error.code, message: error.message, publicMessage: error.publicMessage }; }
  return null;
}

test('editData batch matches reference applyAction loop across seeds and preserves input board', () => {
  const board = batchBoard();
  const snapshot = structuredClone(board);
  for (let seed = 1; seed <= 30; seed++) {
    const rand = mulberry32(seed * 31337);
    const probe = createEngine(board.definition);
    let probeRun = probe.evaluate(board.data, {});
    const ids = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
    const count = int(rand, 20, 50);
    const actions = [];
    for (let i = 0; i < count; i++) {
      const r = rand();
      const candidate = r < 0.15 ? { type: 'select', table: 'rows', id: pick(rand, ids.slice(0, 3)) } :
        r < 0.25 ? { type: 'filter', table: 'rows', value: pick(rand, ['A', 'B', '']) } :
        r < 0.5 ? { type: 'edit', table: 'rows', id: pick(rand, ids.slice(0, 3)), field: pick(rand, ['qty', 'price']), value: int(rand, 0, 30) } :
        r < 0.65 ? { type: 'transition', table: 'rows', id: pick(rand, ids.slice(0, 3)), field: 'status', value: pick(rand, ['a', 'b', 'c']) } :
        r < 0.8 ? { type: 'run', key: 'bump', id: pick(rand, ids.slice(0, 3)) } :
        r < 0.9 ? { type: 'add', table: 'rows', id: `new${seed}_${i}`, values: { code: `K${seed}_${i}`, qty: int(rand, 1, 9), price: 2 } } :
        { type: 'remove', table: 'rows', id: pick(rand, ids.slice(0, 3)) };
      try {
        probeRun = probe.applyAction(probeRun.data, probeRun.ui, candidate);
        actions.push(candidate);
      } catch {
        if (rand() < 0.3) {
          const withBad = [...actions, candidate];
          assert.deepEqual(storeError(() => editData(board, withBad)), storeError(() => referenceEditData(board, withBad)));
        }
      }
    }
    const batch = actions.some(a => !['select', 'filter'].includes(a.type)) ? actions :
      [...actions, { type: 'edit', table: 'rows', id: 'r1', field: 'price', value: 4 }];
    const expected = referenceEditData(board, batch);
    const actual = editData(board, batch);
    assert.deepEqual(actual, expected, `seed ${seed}`);
  }
  assert.deepEqual(board, snapshot);
});

test('editData invalid batches throw identical code, INVALID/CAPACITY classification and message', () => {
  const board = batchBoard();
  const invalidBatches = [
    [],
    Array.from({ length: 513 }, () => ({ type: 'select', table: 'rows', id: 'r1' })),
    [{ type: 'select', table: 'rows', id: 'r1' }, { type: 'filter', table: 'rows', value: 'A' }],
    [{ type: 'edit', table: 'rows', id: 'r1', field: 'qty', value: -1 }, { type: 'edit', table: 'rows', id: 'r1', field: 'qty', value: 3 }],
    [{ type: 'add', table: 'rows', id: 'x1', values: { code: 'A', qty: 1, price: 1 } }, { type: 'edit', table: 'rows', id: 'x1', field: 'code', value: 'Z' }],
    [{ type: 'add', table: 'rows', id: 'x2', values: { code: 'NEW', qty: 99, price: 1 } }, { type: 'edit', table: 'rows', id: 'x2', field: 'qty', value: 5 }],
    [{ type: 'transition', table: 'rows', id: 'r1', field: 'status', value: 'c' }, { type: 'transition', table: 'rows', id: 'r1', field: 'status', value: 'a' }],
    [{ type: 'edit', table: 'nope', id: 'r1', field: 'qty', value: 1 }],
    [{ type: 'edit', table: 'rows', id: 'ghost', field: 'qty', value: 1 }],
    [{ type: 'run', key: 'bump', id: 'r3' }, { type: 'edit', table: 'rows', id: 'r3', field: 'qty', value: 10 }],
    [null],
    [{ type: 'bogus', table: 'rows', id: 'r1' }],
    [{ type: 'add', table: 'rows', id: 'r1', values: { code: 'Q', qty: 1, price: 1 } }],
    [{ type: 'add', table: 'rows', id: 'ok1', values: { code: 'Q', qty: -1, price: 1, status: 'b' } }],
    [{ type: 'add', table: 'rows', id: 'ok2', values: { code: 'Q', qty: 1, price: 1, status: 'b' } }],
  ];
  for (const [i, actions] of invalidBatches.entries()) {
    const expected = storeError(() => referenceEditData(board, actions));
    const actual = storeError(() => editData(board, actions));
    assert.ok(expected, `case ${i} reference must fail`);
    assert.deepEqual(actual, expected, `case ${i}`);
  }
});

test('editData final dataBytes overflow maps LIMIT to CAPACITY through batch entry', () => {
  const meg = 'y'.repeat(1024 * 1024);
  const bigDef = { version: 3, name: '大字段', tables: [{ key: 'docs', label: '档', fields: [
    { key: 'a', label: 'A', type: 'longtext' }, { key: 'b', label: 'B', type: 'longtext' },
  ] }], views: [{ key: 'v', title: 'v', kind: 'table', table: 'docs' }] };
  const bigBoard = { definition: bigDef, data: { docs: Array.from({ length: 31 }, (_, i) => ({ _id: `d${i}`, a: meg })) } };
  const over = [{ type: 'add', table: 'docs', id: 'big', values: { a: meg, b: meg } }];
  assert.throws(() => editData(bigBoard, over), error => error.code === 'CAPACITY' && typeof error.publicMessage === 'string');
  const okBoard = editData(bigBoard, [{ type: 'edit', table: 'docs', id: 'd0', field: 'b', value: 'short' }]);
  assert.equal(okBoard.docs.length, 31);
  assert.equal(okBoard.docs[0].b, 'short');
  assert.equal(bigBoard.data.docs[0].b, undefined);
});

test('store.run edit commits batch atomically with unchanged base and consistent summary', async () => {
  const store = createStore(memory());
  const draft = initial();
  const a = await store.run(create(draft));
  const actions = [
    { type: 'edit', table: 'prices', id: 'one', field: 'value', value: 7 },
    { type: 'edit', table: 'notes', id: 'a', field: 'memo', value: '批量写入' },
    { type: 'add', table: 'prices', id: 'three', values: { ore: '铝', value: 12 } },
    { type: 'select', table: 'prices', id: 'three' },
  ];
  const saved = await store.run({ action: 'edit', id: a.id, expectedRevision: a.revision, requestId: 'batch-edit-1', actions });
  const expectedData = referenceEditData(a, actions);
  assert.deepEqual(saved.data, expectedData);
  assert.deepEqual(saved.base, a.base);
  assert.equal(saved.revision, a.revision + 1);
  assert.equal((await store.summary(a.id)).revision, saved.revision);
  assert.deepEqual(await store.run({ action: 'get', id: a.id }), saved);

  const beforeBad = await store.run({ action: 'get', id: a.id });
  await assert.rejects(store.run({
    action: 'edit', id: a.id, expectedRevision: saved.revision, requestId: 'batch-bad-1',
    actions: [
      { type: 'edit', table: 'prices', id: 'one', field: 'value', value: 99 },
      { type: 'edit', table: 'prices', id: 'one', field: 'value', value: 'not-a-number' },
      { type: 'edit', table: 'prices', id: 'one', field: 'value', value: 6 },
    ],
  }), { code: 'INVALID' });
  assert.deepEqual(await store.run({ action: 'get', id: a.id }), beforeBad);
  await store.close();
});
