import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, dispatchInteraction, evaluateScene, exportScene, importScene,
  parseRows, upgradeV1, validateScene } from '../../../src/dshome/scene/index.mjs';

const fields = [
  { key: 'name', label: '名称', type: 'text' }, { key: 'hp', label: '生命', type: 'number' },
  { key: 'armor', label: '护甲', type: 'number' },
  { key: 'ehp', label: '有效生命', type: 'formula', expression: 'hp*(1+armor/100)' },
  { key: 'extra', label: '额外生命', type: 'formula', expression: 'ehp-hp' },
];
const rows = [{ name: '云杉', hp: 1000, armor: 50 }, { name: '海棠', hp: 800, armor: 50 }];
const metrics = [{ label: '平均有效生命', op: 'avg', key: 'ehp' }, { label: '最大额外生命', op: 'max', key: 'extra' }];
const snapshot = { title: '角色生存分析 · 示例', fields, rows, metrics };
const legacy = { id: 'role_survival_demo', revision: 6, ...snapshot, history: [{ ...snapshot, metrics: metrics.slice(0, 1) }] };
const trend = { id: 'trend', type: 'curve', key: 'ehp', min: 1, max: 10 };
const layout = { id: 'root', type: 'group', children: [
  { id: 'pick', type: 'list', labelKey: 'name' },
  { id: 'pair', type: 'grid', columns: 2, children: [{ id: 'edit', type: 'editor', keys: ['hp', 'armor'] }, { id: 'stats', type: 'metrics' }] },
  trend, { id: 'cmp', type: 'compare', keys: ['name', 'ehp'] },
] };
const growth = [ ...fields.slice(0, 3), { key: 'grown', label: '成长生命', type: 'formula', expression: 'hp+100*($level-1)' },
  { ...fields[3], expression: 'grown*(1+armor/100)' }, { ...fields[4], expression: 'ehp-grown' } ];
const role = { action: 'create', id: 'roles', ...snapshot, fields: growth, layout,
  interactions: [{ id: 'pickRole', source: 'pick', event: 'select', action: 'select' }] };
const create = (changes = {}) => applyCommand(null, { ...role, ...changes });
const update = (s, action, changes) => applyCommand(s, { id: s.id, expectedRevision: s.revision, action, ...changes });
const revise = (s, changes) => update(s, 'revise', changes);
const rejects = (fn, match = /[\u4e00-\u9fff]/) => assert.throws(fn, error => error instanceof Error && match.test(error.message));

test('v1 修订 6 的独立夹具保留原始行、公式、聚合、顺序和旧修订；逐项升级历史', () => {
  const original = JSON.stringify(legacy);
  const s = upgradeV1(legacy);
  assert.equal(s.schemaVersion, 2);
  assert.equal(s.revision, 6);
  assert.deepEqual([s.fields, s.metrics, s.rows], [fields, metrics, rows]);
  assert.deepEqual(s.rowIds, ['r1', 'r2']);
  assert.ok(!Object.hasOwn(s, 'history'));
  assert.deepEqual(s.layout.children.map(n => n.type), ['list', 'editor', 'metrics', 'table']);
  const result = evaluateScene(s);
  assert.deepEqual(result.rows.map(r => [r.ehp, r.extra]), [[1500, 500], [1200, 400]]);
  assert.deepEqual(result.metrics, [1350, 500]);
  assert.equal(result.level, null);
  assert.deepEqual(result.series, []);
  const changed = update(s, 'edit', { rowIndex: 0, row: { armor: 20 } });
  assert.equal(changed.revision, 7);
  assert.deepEqual(evaluateScene(changed).metrics, [1200, 400]);
  rejects(() => update(changed, 'edit', { expectedRevision: 6, rowId: 'r1', row: { armor: 50 } }), /版本冲突/);
  const prior = upgradeV1({ id: s.id, revision: 5, ...legacy.history[0], history: [] });
  assert.deepEqual(prior.rowIds, s.rowIds);
  assert.deepEqual(evaluateScene(prior).metrics, [1350]);
  assert.deepEqual(evaluateScene(JSON.parse(JSON.stringify(s))).metrics, [1350, 500]);
  rejects(() => upgradeV1({ ...legacy, history: [{ ...snapshot, rows: [{ hp: '100' }] }] }));
  rejects(() => upgradeV1({ ...legacy, history: [legacy] }));
  rejects(() => upgradeV1({ ...legacy, schemaVersion: 6 }));
  assert.equal(JSON.stringify(legacy), original);
});

test('32 列旧表可用 v2 同名键、空文本、null 与最大文本，不套用显式曲线限制', () => {
  const names = ['level', 'selectedId', 'schemaVersion', 'rowIds', 'custom', 'layout', 'interactions', 'revision', 'filter'];
  const wide = Array.from({ length: 32 }, (_, i) => ({ key: names[i] ?? `col${i}`, label: `列${i}`, type: 'text' }));
  const large = { ...legacy, fields: wide, rows: [{ level: '', selectedId: null, schemaVersion: '字'.repeat(2048) }], metrics: [] };
  const s = upgradeV1(large);
  assert.deepEqual(s.fields, wide);
  assert.deepEqual(evaluateScene(s).rows, large.rows);
  assert.deepEqual(update(s, 'edit', { rowIndex: 0, row: { rowIds: '不混入行号' } }).rowIds, ['r1']);
  const numeric = { ...wide[30], type: 'number', key: 'inputValue' };
  const formula = { ...wide[31], type: 'formula', key: 'actual', expression: 'inputValue' };
  const base = upgradeV1({ ...large, fields: [...wide.slice(0, 30), numeric, formula], rows: [{ level: '原始列', inputValue: 45 }] });
  const evolved = revise(base, { layout: { ...trend, key: 'actual' }, fields: [
    ...base.fields.slice(0, -1), { ...formula, expression: 'inputValue*$level' },
  ] });
  assert.deepEqual(evolved.rows, base.rows);
  assert.equal(evaluateScene(evolved, { level: 2 }).selected.actual, 90);
  const old = { title: '大表', fields: [fields[0]], rows: Array(163).fill({ name: '字'.repeat(2048) }), metrics: [] };
  const restored = upgradeV1({ ...legacy, ...old, history: [old, old] });
  assert.deepEqual(restored.rows, old.rows);
  restored.rows[0].name = '';
  assert.equal(restored.rows[1].name.length, 2048);
  assert.equal(old.rows[0].name.length, 2048);
});

test('改造旧稿后按选择、等级、编辑、过滤联动，采样点与表格、比较同源', () => {
  const upgraded = upgradeV1(legacy);
  const s = revise(upgraded, { layout, fields: growth, interactions: role.interactions });
  assert.equal(s.revision, 7);
  assert.deepEqual(s.rows, upgraded.rows);
  assert.deepEqual(s.rowIds, upgraded.rowIds);
  const selected = dispatchInteraction(s, {}, { source: 'pick', event: 'select', value: 'r2' });
  const leveled = dispatchInteraction(s, selected.viewState, { source: 'trend', event: 'level', value: 3 });
  const result = evaluateScene(s, leveled.viewState);
  assert.equal(result.selectedIndex, 1);
  assert.equal(result.selected.name, '海棠');
  assert.equal(result.selected.ehp, 1500);
  assert.deepEqual(result.metrics, [1650, 600]);
  assert.deepEqual(result.compareIds, ['r2', 'r1']);
  assert.deepEqual(result.series.map(t => t.rowId), result.compareIds);
  assert.deepEqual(result.series[0].points.slice(0, 3).map(p => p.value), [1200, 1350, 1500]);
  for (const line of result.series) {
    const row = rows[s.rowIds.indexOf(line.rowId)];
    assert.equal(line.points.length, 10);
    for (const point of line.points) assert.equal(point.value, (row.hp + (point.level - 1) * 100) * 1.5);
    assert.equal(line.points[2].value, result.rows[s.rowIds.indexOf(line.rowId)].ehp);
  }
  const filter = dispatchInteraction(s, leveled.viewState, { source: 'pick', event: 'filter', value: '海' });
  const visible = evaluateScene(s, filter.viewState);
  assert.equal(visible.selectedIndex, 1);
  assert.deepEqual(visible.rowIds, ['r2']);
  assert.deepEqual(visible.metrics, [1500, 500]);
  const edit = dispatchInteraction(s, filter.viewState, { source: 'edit', event: 'submit', value: { armor: 20 } });
  assert.deepEqual(edit.command, { action: 'edit', id: s.id, rowId: 'r2', expectedRevision: 7, row: { armor: 20 } });
  const next = applyCommand(s, edit.command);
  const updated = evaluateScene(next, leveled.viewState);
  assert.deepEqual(updated.metrics, [1500, 600]);
  assert.equal(updated.series[0].points[2].value, 1200);
  assert.equal(updated.selected.ehp, 1200);
  assert.deepEqual(next.rows[0], s.rows[0]);
  assert.equal(s.rows[1].armor, 50);
  assert.ok(!Object.hasOwn(next.rows[1], 'ehp'));
  const none = evaluateScene(next, { filter: '无匹配' });
  assert.deepEqual([none.selected, none.selectedId, none.selectedIndex, none.series], [null, null, -1, []]);
});

test('等级只替换独立词元，区分相似前缀、科学计数和间接依赖', () => {
  const names = ['level', 'level2', 'level_bonus', 'myLevel'];
  const raw = names.map(key => ({ key, label: key, type: 'number' }));
  const e2 = { key: 'e2', label: '指数同名', type: 'formula', expression: '$level' };
  const output = expression => ({ key: 'ehp', label: '结果', type: 'formula', expression });
  const make = expression => create({ fields: [...raw, e2, output(expression)], metrics: [], layout: trend, interactions: [],
    rows: [{ level: 80, level2: 10, level_bonus: 5, myLevel: 4 }] });
  const s = make('level+level2+level_bonus+myLevel+$level+e2');
  assert.equal(evaluateScene(s, { level: 3 }).selected.ehp, 105);
  assert.equal(evaluateScene(s).series[0].points.at(-1).value, 119);
  rejects(() => make('level+1e2'), /依赖/);
  for (const expression of ['level+$level2', 'my$level+1', '$level_bonus', '$level$level', '$level.2', '1e+$level']) {
    rejects(() => make(expression));
  }
  const textOnly = create({ fields: [fields[0], output('$level*2')], rows: [{ name: '示例' }], metrics: [], layout: trend, interactions: [] });
  assert.equal(evaluateScene(textOnly).series[0].points.at(-1).value, 20);
});

test('按组件标识局部替换、追加、移除；其余数据不变，失败不产生部分成果', () => {
  const s = create();
  const before = structuredClone(s);
  const patches = [
    { op: 'replace', id: 'cmp', node: { id: 'cmp', type: 'compare', title: '同级对照', keys: ['ehp'] } },
    { op: 'append', id: 'pair', node: { id: 'gridTable', type: 'table' } },
    { op: 'remove', id: 'stats' },
  ];
  const next = revise(s, { patches });
  assert.equal(next.revision, 2);
  assert.deepEqual(next.layout.children.at(-1), patches[0].node);
  assert.deepEqual(next.layout.children[1].children.map(node => node.id), ['edit', 'gridTable']);
  for (const name of ['fields', 'rows', 'rowIds', 'metrics', 'interactions', 'custom']) assert.deepEqual(next[name], s[name]);
  next.rows[0].hp = 1;
  next.layout.children[1].children[0].title = '修改返回值';
  patches[0].node.title = '修改入参';
  assert.equal(next.layout.children.at(-1).title, '同级对照');
  for (const patch of [
    { op: 'remove', id: 'missing' }, { op: 'remove', id: 'root' }, { op: 'remove', id: 'pick' },
    { op: 'remove', id: 'trend' }, { op: 'append', id: 'edit', node: { type: 'list', id: 'new' } },
    { op: 'append', id: 'pair', node: { type: 'table', id: 'cmp' } }, { op: 'move', id: 'root' },
    { op: 'replace', id: 'edit', node: { type: 'editor', id: 'changed' } },
  ]) rejects(() => revise(s, { title: '不应生效', patches: [patches[0], patch] }));
  rejects(() => revise(s, { patches, layout }));
  rejects(() => revise(s, { patches: [] }));
  rejects(() => revise(s, { patches: Array(17).fill(patches[0]) }));
  assert.deepEqual(s, before);
});

test('采购预算不具备等级语义，导入 CSV / JSON、按行追加和编辑', () => {
  const order = { action: 'create', id: 'orders', title: '采购预算', fields: [
    { key: 'qty', label: '数量', type: 'number' }, { key: 'price', label: '单价', type: 'number' },
    { key: 'cost', label: '小计', type: 'formula', expression: 'qty*price' }],
    metrics: [{ label: '合计', key: 'cost', op: 'sum' }],
    layout: { id: 'budget', type: 'grid', columns: 2, children: [{ id: 'items', type: 'table' }, { id: 'total', type: 'metrics' }] } };
  const a = applyCommand(null, order);
  const b = update(a, 'append', { rows: parseRows('数量,单价\r\n2,8', a.fields) });
  const c = update(b, 'append', { rows: parseRows('[{"qty":3,"price":4}]', a.fields) });
  assert.deepEqual(c.rowIds, ['r1', 'r2']);
  assert.deepEqual(evaluateScene(c).metrics, [28]);
  const d = update(c, 'edit', { rowId: 'r2', rowIndex: 1, row: { qty: 4 } });
  assert.deepEqual(evaluateScene(d).metrics, [32]);
  assert.deepEqual(evaluateScene(d).series, []);
  assert.equal(evaluateScene(d).level, null);
  rejects(() => parseRows('小计\n9', a.fields));
  rejects(() => parseRows('[{"qty":1,"qty":2}]', a.fields));
  rejects(() => parseRows('数量,单价\n1,Infinity', a.fields));
  rejects(() => update(c, 'edit', { rowId: 'r2', rowIndex: 0, row: { qty: 4 } }));
  rejects(() => update(c, 'edit', { rowId: 'r2', row: { cost: 900 } }));
});

test('模板默认无数据，副本需显式授权且只能新建；未知键和重复键均拒绝', () => {
  const scene = create();
  const ui = { ...scene, canUndo: true, rowCount: 2 };
  const template = exportScene(ui);
  assert.ok(!template.includes('云杉'));
  const data = JSON.parse(template);
  for (const name of ['id', 'revision', 'rowIds', 'rows', 'history', 'canUndo', 'rowCount']) assert.ok(!Object.hasOwn(data, name));
  const cmd = importScene(template, 'copy');
  assert.equal(cmd.action, 'create');
  assert.deepEqual(applyCommand(null, cmd).rows, []);
  const full = exportScene(scene, { includeRows: true });
  const copy = applyCommand(null, importScene(full, 'copy'));
  assert.deepEqual(copy, { ...scene, id: 'copy' });
  rejects(() => applyCommand(scene, importScene(full, scene.id)));
  rejects(() => exportScene(scene, { includeRows: 'yes' }));
  rejects(() => exportScene({ ...ui, rowCount: 3 }));
  rejects(() => validateScene(ui));
  rejects(() => importScene(full.replace('"hp":1000', '"h\\u0070":8,"hp":1000'), 'copy'), /重复/);
  for (const injected of [{ id: 'victim' }, { history: [] }, { revision: 12 }, { action: 'edit' }, { schemaVersion: 1 },
    { layout: { type: 'table', id: 'bad', html: 'unsafe' } }, { sessionId: 'untrusted' }]) {
    rejects(() => importScene(JSON.stringify({ ...data, ...injected }), 'copy'));
  }
});

test('拒绝越权事件、非法公式、循环引用、越界计算和冲突；不改变输入', () => {
  const s = create(), original = structuredClone(s);
  for (const expr of ['unknown', 'ehp', 'name', '1e500', 'hp +', 'hp.value', '1e+$level', '$level.5', '2$level', '($level).call()',
    'hp;globalThis.x=0', '('.repeat(25) + '$level' + ')'.repeat(25)]) {
    rejects(() => revise(s, { fields: growth.map(field => field.key === 'grown' ? { ...field, expression: expr } : field) }));
  }
  rejects(() => revise(s, { fields }));
  rejects(() => revise(s, { fields: growth.slice(1) }));
  rejects(() => revise(s, { fields: [{ ...fields[0], type: 'number' }, ...growth.slice(1)] }));
  rejects(() => revise(s, { rows: [] }));
  rejects(() => revise(s, { title: '旧版本', expectedRevision: 0 }));
  rejects(() => revise({ ...s, revision: Number.MAX_SAFE_INTEGER }, { title: '新标题' }));
  rejects(() => update(s, 'undo', {}));
  rejects(() => update(s, 'append', { rows: [{ hp: 1 }, { hp: NaN }] }));
  for (const patch of [{ hp: '100' }, { armor: Infinity }, {}, { unknown: 5 }, JSON.parse('{"__proto__":1}')]) {
    rejects(() => update(s, 'edit', { rowIndex: 0, row: patch }));
  }
  for (const request of [
    { source: 'pick', event: 'select', value: 'r99' }, { source: 'trend', event: 'level', value: 11 },
    { source: 'trend', event: 'level', value: 1.5 }, { source: 'trend', event: 'level', value: '1' },
    { source: 'pick', event: 'submit', value: { hp: 10 } }, { source: 'edit', event: 'submit', value: { name: 'X' } },
    { source: 'pick', event: 'send' }, { source: 'missing', event: 'select', value: 'r1' },
  ]) rejects(() => dispatchInteraction(s, {}, request));
  rejects(() => dispatchInteraction(s, { selectedId: 'r1', filter: '海' }, { source: 'edit', event: 'submit', value: { hp: 50 } }));
  rejects(() => validateScene({ ...s, rowIds: ['r1', 'r1'] }));
  rejects(() => validateScene({ ...s, rowIds: [] }));
  rejects(() => validateScene({ ...s, schemaVersion: 1 }));
  rejects(() => evaluateScene(s, { compareIds: ['r1', 'r1'] }));
  rejects(() => evaluateScene(s, { filter: 'a'.repeat(129) }));
  assert.deepEqual(s, original);
});

test('布局受限、引用须存在；空值、除零和溢出不冒充 0', () => {
  const node = { type: 'list', id: 'x' };
  let nested = node;
  for (let i = 0; i < 6; i++) nested = { type: 'group', id: `g${i}`, children: [nested] };
  const bad = [nested, { ...node, labelKey: 'unknown' }, { ...node, style: 'fixed' }, { ...node, type: 'script' },
    { ...node, type: 'table', keys: ['hp', 'hp'] }, { ...node, type: 'editor', keys: ['ehp'] },
    { ...node, type: 'custom', programId: 'absent' }, { ...node, type: 'grid', columns: 4, children: [trend] },
    { ...node, type: 'group', children: Array.from({ length: 48 }, (_, i) => ({ ...node, id: `x${i}` })) },
    { ...trend, max: 102 }, { ...trend, min: 10 }, { ...trend, key: 'hp' }, { ...trend, key: 'noField' }];
  for (const invalid of bad) {
    const others = layout.children.filter(child => child.type !== invalid.type || child.type !== 'curve');
    rejects(() => create({ layout: { ...layout, children: [invalid, ...others] } }));
  }
  rejects(() => create({ layout: { ...layout, children: [...layout.children, { ...trend, id: 'secondCurve' }] } }), /一个等级曲线/);
  const missing = create({ rows: [{ hp: null, armor: 50 }, { hp: 20 }, { hp: 1e308, armor: 1000 }] });
  assert.deepEqual(evaluateScene(missing).metrics, [null, null]);
  assert.ok(evaluateScene(missing).series.every(t => t.points.every(p => p.value === null)));
  const zero = create({ fields: growth.map(field => field.key === 'ehp' ? { ...field, expression: 'grown/0' } : field) });
  assert.deepEqual(evaluateScene(zero).metrics, [null, null]);
  const negativeZero = create({ rows: [{ hp: -0, armor: -0 }] });
  assert.deepEqual(negativeZero.rows, [{ hp: 0, armor: 0 }]);
});
