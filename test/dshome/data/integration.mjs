import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { applyWhale as applyLegacy } from '../../../src/whale/host.mjs';
import { applyWhale } from '../../../src/dshome/data/host.mjs';
import { evaluateScene, exportScene, importScene } from '../../../src/dshome/scene/index.mjs';
import { fixture } from './sdk.mjs';

const id = 'role_survival_demo';
const scope = createHash('sha256').update('A').digest('hex');
const oldFile = `dshome_whale_${scope}.json`, newFile = `dshome_entities_${scope}.json`;
const fields = [
  { key: 'role', type: 'text', label: '角色' }, { key: 'hp', type: 'number', label: '生命' }, { key: 'armor', type: 'number', label: '护甲' },
  { key: 'effective', type: 'formula', expression: 'hp*(1+armor/100)', label: '有效生命' },
  { key: 'bonus', type: 'formula', expression: 'effective-hp', label: '额外生命' },
];
const metrics = [{ label: '平均有效生命', op: 'avg', key: 'effective' }, { label: '最大额外生命', op: 'max', key: 'bonus' }];
const rows = [{ role: '云杉', hp: 1000, armor: 50 }, { role: '海棠', hp: 800, armor: 50 }];
const create = { action: 'create', id, title: '角色生存分析 · 示例', fields, rows, metrics };
const list = { action: 'list' }, get = { action: 'get', id };
const edit = { action: 'edit', id, rowIndex: 0, row: { armor: 20 }, expectedRevision: 6 };
const undo = expectedRevision => ({ action: 'undo', id, expectedRevision });
const content = (dir, file) => readFile(join(dir, file), 'utf8');
const readEntities = async dir => Object.values(JSON.parse(await content(dir, newFile)).tables.entities);

// Recreate a synthetic v6 using the old, unmodified Host and real SDK writes.
// Its five prior states deliberately differ in data, formulas and aggregates.
async function seeded(t, extra = 0) {
  const f = await fixture(t, applyLegacy);
  const commands = [
    { action: 'create', id, title: create.title, fields: fields.slice(0, 3) },
    { action: 'revise', id, expectedRevision: 1, fields: fields.slice(0, 4) },
    { action: 'revise', id, expectedRevision: 2, metrics: metrics.slice(0, 1) },
    { action: 'append', id, expectedRevision: 3, rows: [{ ...rows[0], armor: 20 }, rows[1]] },
    { action: 'edit', id, expectedRevision: 4, rowIndex: 0, row: { armor: 50 } },
    { action: 'revise', id, expectedRevision: 5, fields, metrics },
  ];
  for (let i = 0; i < extra; i++) commands.push({ action: 'revise', id, expectedRevision: 6 + i, title: `版本${7 + i}` });
  for (const [i, cmd] of commands.entries()) assert.equal((await f.model(cmd)).scene.revision, i + 1);
  await f.fiber.dispose();
  const source = await content(f.dir, oldFile);
  const value = JSON.parse(source).tables.scenes[id];
  assert.equal(value.revision, 6 + extra);
  assert.deepEqual(value.rows, rows);
  const updated = f.mount(applyWhale); await updated;
  return { ...f, updated, source, value };
}

function checkScene(scene, revision, armor = 50) {
  assert.equal(scene.revision, revision); assert.equal(scene.schemaVersion, 2);
  assert.deepEqual(scene.fields, fields); assert.deepEqual(scene.metrics, metrics);
  assert.deepEqual(scene.rows, [{ ...rows[0], armor }, rows[1]]);
  assert.deepEqual(scene.rowIds, ['r1', 'r2']); assert.equal(scene.rowCount, 2);
  assert.equal(scene.canUndo, true); assert.equal('history' in scene, false);
  const computed = evaluateScene(scene);
  assert.deepEqual(computed.rows.map(r => [r.effective, r.bonus]), armor === 50 ? [[1500, 500], [1200, 400]] : [[1200, 200], [1200, 400]]);
  assert.deepEqual(computed.metrics, armor === 50 ? [1350, 500] : [1200, 400]);
}

test('v1/v6 read-only, one migration, exact history, undo and cold remount', async t => {
  const { dir, source, value, ctx, updated, mount, ui, model, tool } = await seeded(t);
  assert.deepEqual(await ui(list), { ok: true, toolAvailable: true,
    scenes: [{ id, title: create.title, revision: 6, rowCount: 2, canUndo: true }] });
  checkScene((await ui(get)).scene, 6);
  assert.doesNotMatch(JSON.stringify(await model(get)), /history|云杉|海棠|rowIds|entityId|binding|digest/);
  assert.equal((await tool(create)).isError, true);
  assert.match((await ui(undo(5))).error, /冲突/);
  assert.equal((await tool({ ...edit, row: { effective: 0 } })).isError, true);
  assert.deepEqual(await readdir(dir), [oldFile]);
  assert.equal(await content(dir, oldFile), source);
  assert.equal((await model(edit)).scene.revision, 7);
  checkScene((await ui(get)).scene, 7, 20);
  const [entity] = await readEntities(dir);
  assert.deepEqual(entity.binding, { scope, id }); assert.equal(entity.source.revision, 6);
  assert.equal(entity.history.length, 6);
  assert.deepEqual(entity.history.slice(0, 5).map(({ title, fields, rows, metrics }) => ({ title, fields, rows, metrics })), value.history);
  assert.equal(entity.history.at(-1).revision, 6);
  assert.match((await ui(edit)).error, /冲突/);
  checkScene((await ui(undo(7))).scene, 8);
  await updated.dispose();
  assert.equal(ctx.tools.get('dshome_whale'), undefined); assert.equal(ctx.get('dshomeWhale'), undefined);
  await mount(applyWhale);
  checkScene((await ui(get)).scene, 8);
  const reopened = await readEntities(dir);
  assert.equal(reopened.length, 1); assert.equal(reopened[0].entityId, entity.entityId);
  let revision = 8;
  for (const item of value.history.toReversed()) {
    const { scene } = await ui(undo(revision++));
    for (const key of ['title', 'rows', 'fields', 'metrics']) assert.deepEqual(scene[key], item[key]);
    assert.equal(scene.revision, revision);
  }
  assert.equal((await ui(get)).scene.canUndo, false); assert.equal((await tool(undo(revision))).isError, true);
  assert.equal(await content(dir, oldFile), source);
});

test('full v1 undo capacity survives first migration; undo can also be the first write', async t => {
  const f = await seeded(t, 5);
  assert.equal(f.value.history.length, 10);
  assert.equal((await f.ui({ ...edit, expectedRevision: 11 })).scene.revision, 12);
  assert.equal((await readEntities(f.dir))[0].history.length, 11);
  const other = await seeded(t);
  const { scene } = await other.ui(undo(6));
  assert.equal(scene.revision, 7); assert.deepEqual(scene.fields, fields.slice(0, 4));
  assert.deepEqual(scene.metrics, metrics.slice(0, 1));
  assert.equal((await readEntities(other.dir))[0].history.length, 4);
  assert.equal(await content(other.dir, oldFile), other.source);
});

test('SDK Tools model builds non-table layout, retrieves component IDs, edits one node, and undoes', async t => {
  const { ctx, ui, model, tool, dir } = await fixture(t, applyWhale);
  const schema = ctx.tools.get('dshome_whale').parameters;
  for (const key of ['layout', 'patches', 'interactions', 'custom', 'rowId']) assert.ok(schema.properties[key]);
  const layout = { id: 'panel', type: 'grid', columns: 2, children: [
    { id: 'people', type: 'list', labelKey: 'role' }, { id: 'trend', type: 'curve', key: 'growth', min: 1, max: 8 },
    { id: 'compare', type: 'compare', keys: ['effective'] }, { id: 'show', type: 'custom', programId: 'boost' },
  ] };
  const interactions = [{ id: 'pick', source: 'people', event: 'select', action: 'select' }];
  const custom = [{ id: 'boost', output: { field: 'role' }, actions: [{ type: 'edit', key: 'armor', value: { op: 'add', args: [{ field: 'armor' }, 5] } }] }];
  const made = await model({ ...create, fields: [...fields, { key: 'growth', type: 'formula', expression: 'hp*$level', label: '成长' }],
    layout, interactions, custom });
  assert.deepEqual(made.scene, { id, title: create.title, revision: 1, rowCount: 2, canUndo: false });
  const definition = (await model(get)).scene;
  assert.deepEqual(definition.layout, layout); assert.deepEqual(definition.custom, custom);
  assert.deepEqual(definition.interactions, interactions); assert.equal('rows' in definition, false);
  const before = (await ui(get)).scene;
  assert.deepEqual(evaluateScene(before, { level: 3 }).rows.map(row => row.growth), [3000, 2400]);
  const node = { ...definition.layout.children[2], title: '对照', keys: ['role', 'growth'] };
  const patch = { action: 'revise', id, expectedRevision: 1, patches: [{ op: 'replace', id: node.id, node }] };
  assert.equal((await model(patch)).scene.revision, 2);
  const expected = structuredClone(before);
  expected.revision = 2; expected.canUndo = true; expected.layout.children[2] = node;
  assert.deepEqual((await ui(get)).scene, expected);
  const bytes = await content(dir, newFile);
  assert.equal((await tool({ ...patch, expectedRevision: 2, patches: [...patch.patches, { op: 'remove', id: 'people' }] })).isError, true);
  assert.equal((await tool({ ...patch, expectedRevision: 2, custom: [{ id: 'boost', output: { op: 'script', args: [] } }] })).isError, true);
  assert.equal(await content(dir, newFile), bytes);
  assert.equal((await model(undo(2))).scene.revision, 3);
  assert.deepEqual((await ui(get)).scene, { ...before, revision: 3 });
});

test('bounded model pages, stable row IDs, no historical cells on the wire', async t => {
  const { model, ui, tool } = await fixture(t, applyWhale);
  await model(create);
  assert.deepEqual((await model({ ...get, limit: 1 })).scene.rows, [rows[0]]);
  assert.equal((await model({ ...get, limit: 1 })).scene.nextOffset, 1);
  const page = (await model({ ...get, offset: 1, limit: 20, rowKeys: ['armor'] })).scene;
  assert.deepEqual(page.rowIds, ['r2']); assert.deepEqual(page.rows, [{ armor: 50 }]);
  assert.equal('nextOffset' in page, false);
  for (const args of [{ ...get, limit: 21 }, { ...get, offset: 1 }, { ...get, limit: 1, rowKeys: ['effective'] },
    { ...get, limit: 0 }, { ...list, limit: 1 }]) assert.equal((await tool(args)).isError, true);
  await model({ action: 'edit', id, rowId: page.rowIds[0], row: { role: '新名称' }, expectedRevision: 1 });
  assert.doesNotMatch(JSON.stringify(await ui(get)), /海棠|history|binding/);
  assert.doesNotMatch(JSON.stringify(await model(get)), /海棠|新名称|rowIds|history/);
  const wide = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, type: 'text', label: `值${i}` }));
  const large = Object.fromEntries(wide.map(({ key }) => [key, 'x'.repeat(2048)]));
  await model({ ...create, id: 'wide', fields: wide, metrics: [], rows: [large, large] });
  assert.match((await tool({ action: 'get', id: 'wide', limit: 1 })).error.message, /rowKeys/);
  const part = await model({ action: 'get', id: 'wide', limit: 2, rowKeys: wide.slice(0, 7).map(f => f.key) });
  assert.equal(part.scene.rows.length, 1); assert.equal(part.scene.nextOffset, 1);
  assert.equal(part.scene.rows[0].k0, large.k0); assert.equal(part.scene.rows[0].k8, undefined);
});

test('explicit portable JSON creates independent template or data copy, never overwrites', async t => {
  const { ui, tool, model } = await seeded(t);
  const original = (await ui(get)).scene;
  const template = exportScene(original);
  assert.doesNotMatch(template, /rowIds|rows|history|revision|云杉|海棠|role_survival_demo/);
  assert.equal((await tool(get, 'B')).isError, true);
  assert.deepEqual((await model(list, 'B')).scenes, []);
  const empty = await ui(importScene(template, 'template'), 'B');
  assert.equal(empty.scene.rowCount, 0); assert.equal(empty.scene.canUndo, false);
  const clone = importScene(exportScene(original, { includeRows: true }), 'copy');
  const copy = (await ui(clone, 'B')).scene;
  assert.equal(copy.revision, 1); assert.equal(copy.canUndo, false); assert.deepEqual(copy.rows, original.rows);
  assert.equal((await ui(clone, 'B')).ok, false);
  assert.equal((await tool({ ...clone, history: [] }, 'B')).isError, true);
  assert.equal((await ui({ ...edit, id: 'copy', expectedRevision: 1 }, 'B')).scene.rows[0].armor, 20);
  assert.equal((await ui({ action: 'get', id: 'copy' })).ok, false);
  checkScene((await ui(get)).scene, 6);
});

test('simultaneous UI and model commits on v6: one winner, one conflict, one migrated record', async t => {
  const { ui, tool, dir, source } = await seeded(t);
  const append = { action: 'append', expectedRevision: 6, id, rows: [{ role: '丙', hp: 400, armor: 0 }] };
  const [a, b] = await Promise.all([ui(append), tool(append)]);
  assert.equal(Number(a.ok) + Number(!b.isError), 1);
  assert.match(a.ok ? b.error.message : a.error, /冲突/);
  const current = (await ui(get)).scene;
  assert.equal(current.revision, 7); assert.deepEqual(current.rows, [...rows, ...append.rows]);
  assert.deepEqual(current.rowIds, ['r1', 'r2', 'r3']); assert.equal((await readEntities(dir)).length, 1);
  assert.equal(await content(dir, oldFile), source);
});

test('owner-only Gateway, strict commands and live identity; absent domains do not materialize', async t => {
  const { ui, tool, raw, sessions, dir } = await fixture(t, applyWhale);
  assert.deepEqual(await ui(list), { ok: true, scenes: [], toolAvailable: true });
  assert.equal((await ui(create, 'A', 'grant')).ok, false);
  assert.equal((await tool(create, 'missing')).isError, true);
  assert.equal((await ui(get)).ok, false);
  for (const extra of [{ sessionId: 'B' }, { scope: 'A' }, { path: 'unavailable' }, { history: [] }, { revision: 6 }]) {
    assert.equal((await raw({ ...create, ...extra })).ok, false);
    assert.equal((await tool({ ...create, ...extra })).isError, true);
  }
  assert.equal((await tool({ ...create, layout: { type: 'list', id: 'items', file: 'x' } })).isError, true);
  assert.equal((await tool({ ...create, rows: [JSON.parse('{"__proto__":1,"hp":5}')] })).isError, true);
  sessions.set('A', { id: 'A' });
  assert.equal((await ui(create)).ok, false); assert.equal((await tool(create)).isError, true);
  sessions.delete('A');
  assert.equal((await ui(get)).ok, false);
  assert.deepEqual(await readdir(dir), []);
});

test('disabled services report unavailable, never synthesize an empty success', async t => {
  const unavailable = await fixture(t, applyWhale, { storage: false });
  assert.equal((await unavailable.tool(create)).isError, true);
  assert.match((await unavailable.ui(list)).error, /存储/);
  const viewer = await fixture(t, applyWhale, { tools: false });
  assert.equal((await viewer.ui(list)).toolAvailable, false);
  assert.equal((await viewer.ui(create)).scene.revision, 1);
});

test('corruption of the legacy medium, version, key or an old snapshot fails closed with original bytes intact', async t => {
  const { dir, source, ui, tool } = await seeded(t);
  const mutations = [
    () => '{',
    doc => { doc.unit.version = 6; },
    doc => { doc.tables.scenes[id].id = 'unrelated'; },
    doc => { doc.tables.scenes[id].history[2].fields[3].expression = 'unknown/0'; },
    doc => { doc.tables.scenes[id].history[0].rows = [{ hp: 'not a number' }]; },
  ];
  for (const corrupt of mutations) {
    const copy = JSON.parse(source);
    const bytes = corrupt(copy) ?? JSON.stringify(copy);
    await writeFile(join(dir, oldFile), bytes);
    assert.equal((await ui(list)).ok, false);
    const error = await tool(edit);
    assert.equal(error.isError, true); assert.match(error.error.message, /存储/);
    assert.ok(!JSON.stringify(error).includes(dir));
    assert.equal(await content(dir, oldFile), bytes); assert.deepEqual(await readdir(dir), [oldFile]);
  }
});

test('same-revision source drift before and after migration cannot overwrite either version', async t => {
  const { dir, source, ui, model, tool } = await seeded(t);
  await model(get);
  const old = JSON.parse(source);
  old.tables.scenes[id].title = '外部变更';
  const changed = JSON.stringify(old);
  await writeFile(join(dir, oldFile), changed);
  // An automatic background list is not an explicit get of the new data.
  assert.equal((await ui(list)).scenes[0].title, '外部变更');
  assert.match((await ui(edit)).error, /来源/); assert.deepEqual(await readdir(dir), [oldFile]);
  assert.equal((await model(get)).scene.title, '外部变更');
  assert.equal((await ui(edit)).scene.revision, 7);
  const bytes = await content(dir, newFile);
  await writeFile(join(dir, oldFile), source);
  const rejected = await tool(undo(7));
  assert.equal(rejected.isError, true); assert.match(rejected.error.message, /来源/);
  assert.equal(await content(dir, newFile), bytes); assert.equal(await content(dir, oldFile), source);
});

test('an unrelated legacy record arriving under an occupied alias does not replace the new entity', async t => {
  const f = await fixture(t, applyWhale);
  await f.model(create);
  const before = await content(f.dir, newFile);
  await f.fiber.dispose();
  const old = f.mount(applyLegacy); await old;
  await f.model({ ...create, rows: [], title: '同名不同来源' });
  await old.dispose();
  const original = await content(f.dir, oldFile);
  await f.mount();
  assert.match((await f.ui(get)).error, /同名/);
  assert.equal((await f.tool({ ...edit, expectedRevision: 1 })).isError, true);
  assert.equal(await content(f.dir, newFile), before); assert.equal(await content(f.dir, oldFile), original);
});

test('migrated entity has its own durable copy; mismatched bindings and corrupt v2 history are rejected', async t => {
  const { dir, ui, source, updated, mount } = await seeded(t);
  checkScene((await ui(edit)).scene, 7, 20);
  await updated.dispose();
  const legacy = JSON.parse(source);
  legacy.tables.scenes = {};
  await writeFile(join(dir, oldFile), JSON.stringify(legacy));
  await mount(applyWhale);
  checkScene((await ui(get)).scene, 7, 20);
  const saved = await content(dir, newFile);
  for (const corrupt of [
    entity => { entity.binding.scope = '0'.repeat(64); },
    entity => { entity.entityId = '00000000-0000-4000-8000-000000000001'; },
    entity => { entity.history.at(-1).rowIds = []; },
    entity => { entity.history.at(-1).revision = 7; },
  ]) {
    const doc = JSON.parse(saved);
    corrupt(Object.values(doc.tables.entities)[0]);
    const bytes = JSON.stringify(doc);
    await writeFile(join(dir, newFile), bytes);
    assert.match((await ui(undo(7))).error, /存储/);
    assert.equal(await content(dir, newFile), bytes);
  }
});

test('owner disconnect during open cancels before commit; no half-migration', async t => {
  const { dir, backend, raw, source, ui } = await seeded(t);
  const disconnect = new AbortController();
  const open = backend.kv.open;
  let hit = false;
  backend.kv.open = async spec => {
    const unit = await open(spec);
    if (spec.name + '.json' === oldFile) { hit = true; disconnect.abort(); }
    return unit;
  };
  const result = await raw(edit, 'A', 'owner', disconnect.signal);
  assert.equal(hit, true); assert.ok(!result.ok || !result.value.ok);
  assert.deepEqual(await readdir(dir), [oldFile]); assert.equal(await content(dir, oldFile), source);
  checkScene((await ui(get)).scene, 6);
});

test('pre- and post-publication failures: reopen, no partial record or blind retry', async t => {
  const { backend, ui, tool, source, dir } = await seeded(t);
  const open = backend.kv.open;
  let fault = 'before', attempts = 0;
  backend.kv.open = async spec => {
    const unit = await open(spec);
    const put = unit.putRecord.bind(unit);
    unit.putRecord = async (...args) => {
      attempts++;
      if (fault === 'before') throw Error('isolated failure ' + dir);
      await put(...args);
      if (fault === 'after') throw Error('isolated uncertain result ' + dir);
    };
    return unit;
  };
  const first = await tool(edit);
  assert.equal(first.isError, true); assert.equal(attempts, 1); assert.ok(!JSON.stringify(first).includes(dir));
  assert.deepEqual(await readdir(dir), [oldFile]);
  checkScene((await ui(get)).scene, 6);
  fault = 'after';
  assert.match((await ui(edit)).error, /重新读取/); assert.equal(attempts, 2);
  checkScene((await ui(get)).scene, 7, 20);
  const entities = await readEntities(dir);
  assert.equal(entities.length, 1); assert.equal(entities[0].history.length, 6); assert.equal(entities[0].source.revision, 6);
  assert.match((await ui(edit)).error, /冲突/); assert.equal(attempts, 2);
  const durable = await content(dir, newFile);
  fault = 'before';
  assert.equal((await tool(undo(7))).isError, true);
  assert.equal(await content(dir, newFile), durable);
  fault = null;
  checkScene((await ui(undo(7))).scene, 8);
  assert.equal(attempts, 4); assert.equal(await content(dir, oldFile), source);
});
