import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDefinition, editorError } from '../../src/dshome/platform/studio/editor/index.mjs';
import { language, patch, change, move, setType, newTable, newField, renameOption, layoutOf, resize, addView, removeView, viewKind,
  syncCanvas, removeAction, relationFormula, seedRecord } from '../../src/dshome/platform/studio/editor/model.mjs';
import { validateDefinition, evaluate, viewRows, applyAction } from '../../src/dshome/platform/studio/engine/index.mjs';
import { defaultCanvas } from '../../src/dshome/platform/studio/canvas/index.mjs';
import { addInputViews, missingInputs } from '../../src/dshome/platform/studio/portable/inputs.mjs';
const t = language('zh-CN');

test('manual definition uses the same v3 validator, is blank and has independent identity', () => {
  const def = emptyDefinition();
  assert.deepEqual(validateDefinition(def), def);
  assert.equal(editorError(def, {}), '');
  assert.equal(emptyDefinition('en-US').name, 'Untitled workbench');
  assert.ok(editorError({ ...def, name: '' }));
  assert.ok(editorError({ ...def, views: [] }));
  assert.ok(editorError(def, { t1: [{ _id: 'row', unknown: 2 }] }));
  assert.ok(editorError({ ...def, version: 2 }));
  def.tables[0].label = 'changed';
  assert.notEqual(def.tables[0].label, emptyDefinition().tables[0].label);
});

test('manual seed preserves 0 and false, never fabricates missing values or computed cells', () => {
  const def = emptyDefinition();
  const table = def.tables[0];
  table.fields.push({ key: 'n', type: 'number', label: '数', default: 0 }, { key: 'b', type: 'boolean', label: '有效', default: false },
    { key: 'derived', type: 'number', label: '结果', formula: 'n + 1' });
  const row = seedRecord(table, [{ _id: 'row2' }]);
  assert.deepEqual(row, { _id: 'row3', n: 0, b: false });
  assert.equal(evaluate(def, { t1: [row] }).rows.t1[0].derived, 1);
  assert.equal(seedRecord({ ...table, readonly: true }, []), null);
  assert.equal(seedRecord({ ...table, singleton: true }, [row]), null);
  assert.equal(seedRecord(newTable(def, t, 'scan'), []), null);
});

test('lookup builder + chart: 11 to 14, true zero retained, unknown is not zero, duplicate and mismatched units fail', () => {
  const def = emptyDefinition();
  const table = def.tables[0];
  const price = newTable(def, t);
  price.primary = 'f1';
  price.fields.push({ ...newField(price, t, 'number'), unit: '币/件' });
  const lookup = relationFormula({ op: 'lookup', table: price.key, field: 'f2', target: 'f1', local: 'f1' });
  table.fields.push({ key: 'qty', label: '数量', type: 'number', unit: '件' }, { key: 'cost', label: '成本', type: 'number', unit: '币' },
    { key: 'net', label: '净值', type: 'number', unit: '币', formula: `qty * ${lookup} - cost` });
  def.tables.push(price);
  def.views[0] = patch(viewKind(def.views[0], 'chart', table), { series: [{ field: 'net', kind: 'bar' }] });
  const input = { t1: [{ _id: 'one', f1: 'ore', qty: 3, cost: 4 }], t2: [{ _id: 'two', f1: 'ore', f2: 5 }] };
  const result = evaluate(def, input);
  assert.equal(viewRows(result, def.views[0])[0].net, 11);
  const updatePrice = value => applyAction(def, input, {}, { type: 'edit', table: 't2', field: 'f2', id: 'two', value }).rows.t1[0].net;
  assert.equal(updatePrice(6), 14);
  assert.equal(updatePrice(0), -4);
  assert.equal(updatePrice(null), null);
  assert.equal(input.t2[0].f2, 5);
  assert.ok(editorError(def, { ...input, t2: [...input.t2, { _id: 'repeat', f1: 'ore' }] }));
  price.fields[1].unit = '币/公斤';
  assert.ok(editorError(def, input));
});

test('grouped aggregate, singleton, sweep and their dependent columns are editable without business-specific defaults', () => {
  const def = emptyDefinition();
  const records = def.tables[0];
  records.fields.push(newField(records, t, 'number'));
  const singleton = newTable(def, t, 'singleton');
  def.tables.push(singleton);
  const scan = newTable(def, t, 'scan');
  def.tables.push(scan);
  const grouped = relationFormula({ op: 'sum', table: records.key, field: 'f2', target: 'f1', local: 'f1' });
  records.fields.push({ key: 'total', type: 'number', label: '合计', formula: grouped });
  scan.fields.push({ key: 'y', type: 'number', label: '曲线', formula: 'x * t2.f1' });
  const result = evaluate(def, { t1: [{ _id: 'a', f1: 'x', f2: 3 }, { _id: 'b', f1: 'x', f2: 7 }], t2: [{ _id: 's', f1: 4 }] });
  assert.equal(result.rows.t1[1].total, 10);
  assert.equal(result.rows.t3.at(-1).y, 40);
  assert.equal(relationFormula({ op: 'avg', table: records.key, field: 'f2' }), 'avg(t1.f2)');
  scan.fields[1].formula = 'y + 1';
  assert.ok(editorError(def));
});

test('state edges, button bindings and unrelated properties survive revision edits', () => {
  const def = emptyDefinition();
  const table = def.tables[0];
  const state = setType(newField(table, t), 'enum', t);
  state.transitions = [['待处理', '完成']]; state.default = '待处理';
  const renamed = patch(state, renameOption(state, 0, '待审'));
  assert.deepEqual(renamed.transitions, [['待审', '完成']]);
  assert.equal(renamed.default, '待审');
  table.fields.push(renamed);
  def.actions = [{ key: 'review', label: '通过', table: table.key, effects: [{ type: 'transition', field: 'f2', formula: '"完成"' }] }];
  def.views[0] = { ...viewKind(def.views[0], 'board', table), actions: ['review'], sort: { field: 'f1', desc: false }, visibleWhen: 'true' };
  const original = structuredClone(def);
  const next = { ...def, views: change(def.views, 0, { title: '审稿' }) };
  assert.deepEqual(next.views[0], { ...original.views[0], title: '审稿' });
  const row = seedRecord(table, []);
  const result = applyAction(next, { t1: [row] }, {}, { type: 'run', key: 'review', id: row._id });
  assert.equal(result.rows.t1[0].f2, '完成');
  assert.throws(() => applyAction(next, result.data, {}, { type: 'transition', table: 't1', field: 'f2', value: '待审', id: row._id }));
  const cleaned = removeAction(next, 0);
  assert.equal(editorError(cleaned), '');
  assert.equal(cleaned.views[0].actions, undefined);
  assert.deepEqual(def, original);
});

test('layout includes each view once; explicit repair adds input to a chart-only definition without rewriting the layout', () => {
  const def = emptyDefinition();
  const table = def.tables[0];
  table.fields.push(newField(table, t, 'number'));
  def.views[0] = viewKind(def.views[0], 'chart', table);
  def.layout = layoutOf(def);
  const first = addView(def, table);
  const next = removeView(first, 1);
  assert.deepEqual(next, def);
  assert.deepEqual(missingInputs(next), [table]);
  const fixed = addInputViews(next);
  assert.equal(fixed.views.length, 2);
  assert.equal(def.views.length, 1);
  assert.deepEqual(fixed.layout.items[0], def.layout.items[0]);
  const resized = resize(fixed.layout, 1);
  const items = move(resized.items, 1, -1);
  assert.equal(editorError({ ...fixed, layout: { ...resized, items } }), '');
  assert.equal(items[0].view, fixed.views[1].key);
  assert.equal(items[0].span, 1);
  assert.equal(fixed.layout.items[1].span, 2);
  assert.equal(move(items, 0, -1), items);
});

test('built-in canvas declaration is shared until the last canvas leaves', () => {
  const def = emptyDefinition();
  const table = def.tables[0];
  const pair = addView(def, table);
  const both = syncCanvas({ ...pair, views: pair.views.map(v => viewKind(v, 'extension', table, defaultCanvas)) });
  assert.equal(editorError(both), '');
  assert.deepEqual(both.extensions, [{ key: 'canvas', version: 1 }]);
  const single = syncCanvas(removeView(both, 1));
  assert.deepEqual(single.extensions, both.extensions);
  const clean = syncCanvas({ ...single, views: [viewKind(single.views[0], 'table', table)] });
  assert.deepEqual(clean, def);
  assert.ok(editorError({ ...both, extensions: [] }));
});

test('deleting a canvas action removes that target only and keeps the source definition intact', () => {
  const def = emptyDefinition();
  const view = viewKind(def.views[0], 'extension', def.tables[0], defaultCanvas);
  view.actions = ['rename', 'clear'];
  view.config.marks[0].action = 'rename';
  view.config.marks[1].action = 'clear';
  const actions = view.actions.map(key => ({ key, label: key, table: 't1', effects: [{ type: 'set', field: 'f1', formula: '""' }] }));
  const source = syncCanvas({ ...def, views: [view], actions });
  assert.equal(editorError(source), '');
  const revised = removeAction(source, 0);
  assert.equal(editorError(revised), '');
  assert.deepEqual(revised.views[0].actions, ['clear']);
  assert.equal(revised.views[0].config.marks[0].action, undefined);
  assert.equal(revised.views[0].config.marks[1].action, 'clear');
  assert.equal(source.views[0].config.marks[0].action, 'rename');
});
