import assert from 'node:assert/strict';
import test from 'node:test';
import { composeApp, exportPackage, importPackage, parseApp, templates, validateApp } from '../../src/dshome/platform/apps/index.mjs';
import { collectionTemplate, collectionView, updateCollection, validateCollection } from '../../src/dshome/platform/apps/collection.mjs';

// No reliance on the library template's states, fields or commands.
function commission() {
  return { name: '委托进度', modules: [{ key: 'job', title: '制作清单', kind: 'collection', config: {
    view: 'list',
    fields: [
      { key: 'brief', type: 'text', label: '委托' },
      { key: 'hours', type: 'number', label: '工时' },
      { key: 'rate', type: 'number', label: '时薪' },
      { key: 'fee', type: 'formula', expression: 'hours * rate', label: '应收' },
      { key: 'deposit', type: 'formula', expression: 'fee / 2', label: '首付' },
    ],
    actions: [{ label: '追加半小时', target: 'hours', expression: 'hours + 0.5' }],
    status: { label: '阶段', initial: 'job', options: [
      { key: 'job', label: '登记' }, { key: 'review', label: '校对' }, { key: 'done', label: '交付' },
    ] },
    transitions: [
      { label: '提交校对', from: 'job', to: 'review' }, { label: '返工', from: 'review', to: 'job' },
      { label: '验收', from: 'review', to: 'done' },
    ],
  } }] };
}

const configOf = () => commission().modules[0].config;
const add = (brief, hours = '3', rate = 100) => ({ type: 'add', values: { brief, hours, rate } });
const transition = (id, index) => ({ type: 'transition', id, index });

test('非模板委托：新增、局部改价、动作、公式链、筛选和按状态分组', () => {
  const config = configOf();
  const first = updateCollection(config, null, add('封面 Cover'));
  const pair = updateCollection(config, first, add('内页', 1, 50));
  const edited = updateCollection(config, pair, { type: 'edit', id: 'r1', values: { rate: '120' } });
  const changed = updateCollection(config, edited, { type: 'action', id: 'r1', index: 0 });
  const data = updateCollection(config, changed, transition('r1', 0));
  assert.equal(first.records.length, 1);
  assert.deepEqual(first.records[0], { id: 'r1', status: 'job', values: { brief: '封面 Cover', hours: 3, rate: 100 } });
  assert.deepEqual(data.records[0].values, { brief: '封面 Cover', hours: 3.5, rate: 120 });
  assert.deepEqual(data.records[1], pair.records[1]);
  const list = collectionView(config, data);
  assert.equal(list.view, 'list');
  assert.deepEqual(list.records.map(row => row.values.deposit), [210, 25]);
  const board = collectionView(config, data, { view: 'board', status: 'review', query: ' cover ' });
  assert.equal(board.view, 'board');
  assert.deepEqual(board.groups.map(group => [group.label, group.records.map(row => row.id)]), [
    ['登记', []], ['校对', ['r1']], ['交付', []],
  ]);
  assert.deepEqual(collectionView(config, data, { query: '420' }).records, board.records);
  assert.deepEqual(collectionView(config, data, { query: '内页', status: 'review' }).records, []);
  board.records[0].values.brief = '仅视图';
  assert.equal(data.records[0].values.brief, '封面 Cover');
});

test('允许返工和重新送审；不允许跳过校对、直接改状态或重用已删除标识', () => {
  const config = configOf();
  let data = updateCollection(config, null, add('封面'));
  const before = structuredClone(data);
  for (const command of [
    transition('r1', 2), transition('r1', 3), transition('r1', '0'), transition('r2', 0),
    { ...add('恶意'), status: 'done' }, { ...add('恶意'), id: 'r1' },
    { type: 'edit', id: 'r1', status: 'done', values: {} }, { type: 'edit', id: 'r1', values: { status: 'done' } },
    { type: 'edit', id: 'r1', values: { fee: 20 } }, { type: 'edit', id: 'r1', values: { hours: 'bad' } },
    { type: 'action', id: 'r1', index: 1 }, { type: 'exec', id: 'r1' },
    { type: 'remove', id: 'r1', also: 'r2' }, add('溢出', 1e308, 1e308),
  ]) assert.throws(() => updateCollection(config, data, command));
  assert.deepEqual(data, before);
  for (const index of [0, 1, 0, 2]) data = updateCollection(config, data, transition('r1', index));
  assert.equal(data.records[0].status, 'done');
  assert.throws(() => updateCollection(config, data, transition('r1', 0)));
  const removed = updateCollection(config, data, { type: 'remove', id: 'r1' });
  assert.deepEqual(removed, { nextId: 2, records: [] });
  const next = updateCollection(config, removed, add('新委托'));
  assert.equal(next.records[0].id, 'r2');
  assert.throws(() => updateCollection(config, next, transition('r1', 0)));
});

test('组合重映射仅作用于模块引用；本地状态和字段保留，分享不带记录和筛选', () => {
  const app = commission();
  const config = app.modules[0].config;
  const data = updateCollection(config, null, add('仅本地私数', 11, 18));
  collectionView(config, data, { query: '仅本地私数' });
  const combined = composeApp('组合', [{ app }, { app: templates()[0] }, { app, keys: ['job'] }]);
  assert.equal(combined.modules[2].config.source, combined.modules[1].key);
  assert.notEqual(combined.modules[0].key, combined.modules[4].key);
  const text = exportPackage(combined);
  assert.ok(!/仅本地私数|records|nextId|query/.test(text));
  const pkg = JSON.parse(text);
  assert.equal(pkg.version, 2);
  const imported = importPackage(text);
  assert.deepEqual(imported, combined);
  for (const index of [0, 4]) {
    const copy = imported.modules[index].config;
    assert.deepEqual(copy, config);
    assert.deepEqual(validateCollection(copy, null).records, []);
    assert.equal(updateCollection(copy, null, add('新委托')).records[0].status, 'job');
  }
  assert.throws(() => importPackage(JSON.stringify({ ...pkg, version: 1 })));
  assert.throws(() => importPackage(JSON.stringify({ ...pkg, version: 3 })));
  assert.throws(() => importPackage(text.replace('"initial":', '"initial":"done","initial":')));
  assert.throws(() => exportPackage({ ...app, data }));
  assert.throws(() => exportPackage({ ...app, modules: [{ ...app.modules[0], config: { ...config, ...data } }] }));
  assert.equal(JSON.parse(exportPackage(templates()[3])).version, 1);
});

test('集合依赖与上限：状态、动作、计费公式、版本和额外属性均严格校验', () => {
  for (const mutate of [
    c => { c.view = 'html'; }, c => { delete c.status; }, c => { c.status.initial = 'unknown'; },
    c => { c.status.options[0].key = 'prototype'; }, c => { c.status.options[0].key = 'done'; },
    c => { c.status.options[0].label = '交付'; }, c => { c.status.options[0].script = 'start'; },
    c => { c.status.options = Array(17).fill(c.status.options[0]); }, c => { c.transitions[1].from = 'missing'; },
    c => { c.transitions[0].to = 'missing'; }, c => { c.transitions[0].to = 'job'; },
    c => { c.transitions[0].auto = true; }, c => { c.transitions.push(c.transitions[0]); },
    c => { c.transitions[2].label = '返工'; }, c => { c.transitions = Array(65).fill(c.transitions[0]); },
    c => { c.actions[0].target = 'fee'; }, c => { c.fields[3].expression = 'missing * rate'; },
    c => { c.fields[3].expression = 'fetch()'; }, c => { c.status.auth = 'secret'; },
  ]) {
    const app = commission();
    mutate(app.modules[0].config);
    assert.throws(() => parseApp(JSON.stringify(app)));
    assert.throws(() => validateCollection(app.modules[0].config, null));
  }
  const valid = collectionTemplate();
  assert.deepEqual(validateApp(valid), valid);
  assert.deepEqual(importPackage(exportPackage(valid)), valid);
  const config = valid.modules[0].config;
  const books = updateCollection(config, null, { type: 'add', values: { book: '书', days: 5, rate: 2 } });
  const lent = updateCollection(config, books, transition('r1', 0));
  assert.equal(collectionView(config, lent).groups[1].records[0].values.fee, 10);
  assert.deepEqual(updateCollection(config, lent, transition('r1', 1)), books);
});

test('存量数据、越界筛选、失效定义和超预算写入不被静默接受', () => {
  const config = configOf();
  const data = updateCollection(config, null, add('内容'));
  for (const mutate of [
    d => { d.records[0].status = 'unknown'; }, d => { d.nextId = 1; }, d => { d.records[0].id = 'r01'; },
    d => { d.records.push(d.records[0]); }, d => { d.records[0].values.fee = 3; }, d => { d.records[0].other = 1; },
  ]) {
    const broken = structuredClone(data); mutate(broken);
    assert.throws(() => validateCollection(config, broken));
  }
  const brokenFormula = configOf(); brokenFormula.fields[3].expression = 'rate / (hours - 3)';
  assert.throws(() => validateCollection(brokenFormula, data), /零/);
  for (const filter of [{ query: 'X'.repeat(257) }, { status: 'unknown' }, { view: 'bad' }, { exec: true }]) {
    assert.throws(() => collectionView(config, data, filter));
  }
  const full = { nextId: 501, records: Array.from({ length: 500 }, (_, i) => ({ ...data.records[0], id: `r${i + 1}` })) };
  assert.equal(collectionView(config, full).records.length, 500);
  assert.throws(() => updateCollection(config, full, add('超限')));
  full.records[0].values.brief = '鲸'.repeat(512);
  assert.throws(() => validateCollection(config, full));
});

test('32 字段 + 12 动作 + 16 状态 + 64 迁移同时达上限，解析、组合、分享及最后一项均可用', () => {
  const app = commission(), config = app.modules[0].config;
  config.fields = Array.from({ length: 32 }, (_, i) => i === 0
    ? { key: 'f0', type: 'number', label: '初值' }
    : { key: `f${i}`, type: 'formula', expression: `f${i - 1} + 1`, label: `计算 ${i}` });
  config.actions = Array.from({ length: 12 }, (_, i) => ({ label: `增加 ${i}`, target: 'f0', expression: `f31 + ${i}` }));
  config.status.options = Array.from({ length: 16 }, (_, i) => ({ key: `s${i}`, label: `状态 ${i}` }));
  config.status.initial = 's15';
  config.transitions = Array.from({ length: 64 }, (_, i) => ({
    label: `流转 ${i}`, from: `s${i % 16}`, to: `s${(i + 1 + Math.floor(i / 16)) % 16}`,
  }));
  const parsed = parseApp(JSON.stringify(app));
  const combined = composeApp('完整规格', [{ app: parsed }]);
  const restored = importPackage(exportPackage(combined)).modules[0].config;
  assert.deepEqual(restored, config);
  const first = updateCollection(restored, null, { type: 'add', values: { f0: 1 } });
  const second = updateCollection(restored, first, { type: 'action', id: 'r1', index: 11 });
  const last = updateCollection(restored, second, transition('r1', 63));
  const view = collectionView(restored, last, { view: 'board' });
  assert.equal(view.groups.length, 16);
  assert.equal(view.groups[3].records[0].values.f31, 74);
  for (const addOne of [
    c => c.fields.push({ key: 'extra', type: 'number', label: '额外字段' }),
    c => c.actions.push({ label: '额外动作', target: 'f0', expression: '0' }),
    c => c.status.options.push({ key: 's16', label: '额外状态' }),
    c => c.transitions.push({ label: '额外迁移', from: 's0', to: 's5' }),
  ]) {
    const over = structuredClone(app);
    addOne(over.modules[0].config);
    assert.throws(() => validateApp(over));
    assert.throws(() => validateCollection(over.modules[0].config, null));
  }
});
