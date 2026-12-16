import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, evaluateScene, validateScene } from '../src/whale/engine.mjs';
import { parseRows } from '../src/whale/data.mjs';

const text = (key, label) => ({ key, label, type: 'text' });
const number = (key, label) => ({ key, label, type: 'number' });
const formula = (key, label, expression) => ({ key, label, type: 'formula', expression });
const name = text('name', '名称'), hp = number('hp', '生命'), armor = number('armor', '护甲');
const fields = [name, hp, armor, formula('ehp', '有效生命', 'hp*(1+armor/100)')];
const game = (extra = {}) => ({ action: 'create', id: 'game_1', title: '数值试算', fields, ...extra });
const create = extra => applyCommand(null, game(extra));
const change = (s, action, args = {}) => applyCommand(s, { action, id: s.id, expectedRevision: s.revision, ...args });
const refuses = (fn, pattern = /[\u4e00-\u9fa5]/) => assert.throws(fn, e => e instanceof Error && pattern.test(e.message));

test('游戏试算：只保存原始值，公式按优先级串联，缺失、零分母及溢出不参与聚合', () => {
  const rows = [{ name: '甲', hp: 100, armor: 50 }, { hp: 20, armor: 0 }, { hp: 0 }, { hp: null }];
  const s = create({ rows, fields: [...fields, formula('ratio', '比值', '-(-ehp) / armor / 2'),
    formula('cost', '代价', 'hp * 1e308 - hp * 1e308')], metrics: [
    ...['sum', 'avg', 'min', 'max', 'count'].map(op => ({ op, key: 'ehp', label: op })),
    { op: 'count', label: '记录数' }, { op: 'count', key: 'name', label: '已命名' },
  ] });
  const result = evaluateScene(s);
  assert.deepEqual(result.metrics, [170, 85, 20, 150, 2, 4, 1]);
  assert.deepEqual(result.rows.map(r => [r.ehp, r.ratio, r.cost]), [
    [150, 1.5, null], [20, null, null], [null, null, 0], [null, null, null],
  ]);
  result.rows[0].hp = 5;
  assert.deepEqual(s.rows, rows);
  assert.equal(s.revision, 1);
  assert.deepEqual(s.history, []);
  assert.equal(validateScene(JSON.parse(JSON.stringify(s))), true);
});

test('非游戏：临时定义采购账本，新增列不填零，改标题和公式后可逐步撤销数据与定义', () => {
  const base = [text('item', '品名'), number('qty', '数量'), number('price', '单价')];
  const s = applyCommand(null, { action: 'create', id: 'orders', title: '采购', fields: base });
  const a = change(s, 'append', { rows: [{ item: '纸', qty: 2, price: 8 }] });
  const b = change(a, 'revise', { title: '采购含税', fields: [...base, number('tax', '税率'),
    formula('amount', '金额', 'qty * price * (1 + tax)')], metrics: [{ op: 'sum', key: 'amount', label: '合计' }] });
  assert.deepEqual(b.rows, a.rows);
  assert.deepEqual(evaluateScene(b).metrics, [null]);
  const c = change(b, 'edit', { rowIndex: 0, row: { tax: 0.25 } });
  assert.deepEqual(c.rows, [{ item: '纸', qty: 2, price: 8, tax: 0.25 }]);
  assert.deepEqual(evaluateScene(c).metrics, [20]);
  const d = change(c, 'revise', { fields: [...c.fields.slice(0, -1), formula('amount', '金额', 'qty*price')] });
  assert.deepEqual(evaluateScene(d).metrics, [16]);
  let state = d;
  for (const target of [c, b, a, s]) {
    const previous = state;
    state = change(JSON.parse(JSON.stringify(state)), 'undo');
    assert.deepEqual(state, { ...target, revision: previous.revision + 1 });
  }
  refuses(() => change(state, 'undo'), /撤销/);
});

test('版本冲突：四种本可成功的写入均须精确匹配 ID 和版本，撤销也不能复用旧版本号', () => {
  const s = change(create(), 'append', { rows: [{ hp: 10 }] });
  for (const [action, args] of [['revise', { title: '新标题' }], ['append', { rows: [{ hp: 5 }] }],
    ['edit', { rowIndex: 0, row: { hp: 3 } }], ['undo', {}]]) {
    assert.equal(change(s, action, args).revision, 3);
    for (const expectedRevision of [1, 3, '2']) {
      refuses(() => change(s, action, { ...args, expectedRevision }), /版本冲突/);
    }
    refuses(() => applyCommand(s, { id: s.id, action, ...args }), /版本冲突/);
    refuses(() => change(s, action, { ...args, id: 'another' }), /不匹配/);
  }
  const restored = change(s, 'undo');
  refuses(() => change(restored, 'append', { expectedRevision: 1, rows: [{ hp: 5 }] }), /版本冲突/);
  refuses(() => change({ ...s, revision: Number.MAX_SAFE_INTEGER }, 'undo'), /版本/);
});

test('拒绝删改原始列、越界、空写和伪造计算值，失败不改变旧状态', () => {
  const s = create({ rows: [{ hp: 5, armor: 10 }] }), before = structuredClone(s);
  refuses(() => applyCommand(s, game()));
  refuses(() => applyCommand(null, { action: 'undo', id: s.id, expectedRevision: 1 }));
  for (const args of [{ fields: [hp] },
    { fields: [name, text('hp', '生命'), armor] }, { fields: [name, hp, formula('armor', '护甲', 'hp')] },
    { title: ' ' }, { rows: [] }, {}]) refuses(() => change(s, 'revise', args));
  for (const rowIndex of [-1, 0.5, '0', 1]) refuses(() => change(s, 'edit', { rowIndex, row: { hp: 1 } }));
  for (const row of [{}, { hp: '1' }, { hp: Infinity }, { hp: NaN }, { name: {} }, { other: 'x' }, { ehp: 1 },
    JSON.parse('{"__proto__":1}'), { constructor: 'x' }, null, []]) {
    refuses(() => change(s, 'append', { rows: [{ hp: 2 }, row] }));
    refuses(() => change(s, 'edit', { rowIndex: 0, row }));
  }
  refuses(() => change(s, 'append', { rows: [] }));
  refuses(() => change(create(), 'revise', { fields: [name, hp] }), /原始列/);
  refuses(() => change(create(), 'revise', { fields: [name, hp, text('armor', '护甲')] }), /原始列/);
  assert.deepEqual(s, before);
});

test('定义与公式负控：非声明式输入、未知或后置引用、歧义别名、超深表达式均失败', () => {
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'bad key', '1a', 'a'.repeat(49)]) {
    refuses(() => create({ id: key }));
    refuses(() => create({ fields: [number(key, '数值')] }));
  }
  for (const fs of [[], [hp, hp], [hp, number('x', '生命')], [hp, text('new', 'hp')], [{ ...hp, type: 'html' }],
    [name, formula('test', '结果', 'hp'), hp], [{ ...name, expression: '1' }]]) refuses(() => create({ fields: fs }));
  for (const expression of ['', 'name', 'ehp', 'abs(hp)', 'hp.value', 'eval(2)', 'hp % 2', 'hp 2', '2(3)',
    'hp +', '()', ')', '(hp', '1e500', '('.repeat(30) + '1' + ')'.repeat(30), '-'.repeat(30) + '1']) {
    refuses(() => create({ fields: [name, hp, formula('ehp', '结果', expression)] }));
  }
  for (const metric of [{ op: 'sum', key: 'name' }, { op: 'sum' }, { op: 'count', key: 'other' }, { op: 'eval' }]) {
    refuses(() => create({ metrics: [{ ...metric, label: '指标' }] }));
  }
});

test('公式边界按括号与一元符号嵌套计数，四则运算不额外占用层数', () => {
  const expression = '('.repeat(24) + 'hp - 8 / 2 * 3 + .5' + ')'.repeat(24);
  const s = create({ fields: [hp, formula('total', '结果', expression)], rows: [{ hp: 20 }] });
  assert.equal(evaluateScene(s).rows[0].total, 8.5);
  refuses(() => create({ fields: [hp, formula('total', '结果', `(${expression})`)] }), /24/);
  refuses(() => create({ fields: [hp, formula('total', '结果', '1'.padEnd(257))] }), /256/);
});

test('DSH 快照：原始数值、导入、计算列和聚合均不产生负零', () => {
  const fields = [hp, formula('opposite', '相反值', '-hp'), formula('scaled', '缩放值', 'hp * -2')];
  const metrics = ['min', 'max', 'sum', 'avg'].map(op => ({ op, key: 'opposite', label: op }));
  const s = create({ fields, rows: [{ hp: -0 }], metrics });
  assert.deepEqual(s.rows, [{ hp: 0 }]);
  assert.deepEqual(parseRows('hp\n-0', fields), s.rows);
  assert.deepEqual(parseRows('[{"hp":-0}]', fields), s.rows);
  assert.deepEqual(evaluateScene(s), { rows: [{ hp: 0, opposite: 0, scaled: 0 }], metrics: [0, 0, 0, 0] });
  const tiny = create({ fields: [hp], rows: [{ hp: -Number.MIN_VALUE }, { hp: 0 }], metrics: [{ op: 'avg', key: 'hp', label: '均值' }] });
  assert.deepEqual(evaluateScene(tiny).metrics, [0]);
});

test('输入、当前状态与历史相互隔离；历史有界且回读拒绝嵌套历史、损坏行', () => {
  const row = { hp: 5 };
  const repeated = create({ rows: [row, row] });
  repeated.rows[0].hp = 0;
  assert.equal(repeated.rows[1].hp, 5);
  const cmd = game({ fields: structuredClone(fields), rows: [{ hp: 5 }] });
  const s = applyCommand(null, cmd);
  cmd.fields[0].label = '改写'; cmd.rows[0].hp = 7;
  const edited = change(s, 'edit', { rowIndex: 0, row: { hp: null } });
  assert.equal(edited.rows[0].hp, null);
  edited.fields[0].label = '新名称'; edited.rows[0].hp = 10;
  assert.equal(s.fields[0].label, '名称'); assert.equal(s.rows[0].hp, 5);
  assert.equal(edited.history[0].fields[0].label, '名称'); assert.equal(edited.history[0].rows[0].hp, 5);
  let state = s;
  for (let i = 0; i < 12; i++) state = change(state, 'revise', { title: `版本${i}` });
  assert.equal(state.history.length, 10);
  assert.equal(change(state, 'undo').history.length, 9);
  assert.equal(validateScene(state), true);
  const broken = structuredClone(state);
  broken.history[0].history = [];
  refuses(() => validateScene(broken));
  state.history.at(-1).rows[0].hp = '坏值';
  refuses(() => change(state, 'undo'));
});

test('CSV/JSON：BOM、key 和中文表头、转义、多行文本、空数值与科学计数', () => {
  const csv = '\uFEFF"名称",hp,护甲\r\n"甲,""乙""\r\n丙",-1.25e2,\r\n丁,0,.5\r\n';
  const rows = [{ name: '甲,"乙"\r\n丙', hp: -125, armor: null }, { name: '丁', hp: 0, armor: 0.5 }];
  assert.deepEqual(parseRows(csv, fields), rows);
  assert.deepEqual(parseRows('\uFEFF' + JSON.stringify(rows), fields), rows);
  assert.deepEqual(parseRows('[{"名称":"a:b","生命":1}]', fields), [{ name: 'a:b', hp: 1 }]);
  assert.deepEqual(parseRows('hp\n1\n\n', fields), [{ hp: 1 }]);
  assert.deepEqual(parseRows('name\n""\n', fields), [{ name: '' }]);
  assert.deepEqual(create({ rows: parseRows(csv, fields) }).rows, rows);
});

test('导入负控：拒绝重复键（含转义别名）、错位、未知列、公式列、错误类型或非有限数', () => {
  for (const source of ['', '[]', '[{}]', '{}', 'hp', 'hp\n\n', 'hp,hp\n1,2', 'hp,生命\n1,2', 'hp,x\n1,2', '名称,hp\n甲',
    'hp\n1,2', 'hp\n0x20', 'hp\n1foo', 'hp\nInfinity', 'ehp\n1', 'name\n"a', 'name\n"a"b', 'name\na"b',
    '[null]', '[{"hp":false}]', '[{"hp":1,"h\\u0070":2}]', '[{"hp":1,"生命":2}]', '[{"hp":1e999}]',
    '[{"hp":[1]}]', '[{"ehp":10}]', '[{"__proto__":1}]', '[{"hp":1},']) refuses(() => parseRows(source, fields));
});

test('限制按 UTF-8 字节及行列生效，历史按总字节淘汰而非展开嵌套', () => {
  refuses(() => create({ title: '字'.repeat(81) }), /标题/);
  refuses(() => create({ fields: [number('hp', '字'.repeat(65))] }), /列名/);
  refuses(() => create({ metrics: Array.from({ length: 13 }, (_, i) => ({ op: 'count', label: `个数${i}` })) }), /12/);
  refuses(() => create({ fields: Array.from({ length: 33 }, (_, i) => number(`n${i}`, `数${i}`)) }));
  refuses(() => create({ rows: Array(2001).fill({ hp: 1 }) }));
  refuses(() => create({ rows: [{ name: '字'.repeat(2049) }] }));
  refuses(() => parseRows('hp\n' + '1\n'.repeat(2001), fields));
  refuses(() => parseRows('名'.repeat(350000), fields), /MiB/);
  const row = { name: '字'.repeat(2000) };
  refuses(() => create({ rows: Array(180).fill(row) }), /MiB/);
  let state = create({ rows: Array(150).fill(row) });
  for (let i = 0; i < 3; i++) state = change(state, 'revise', { title: `大表${i}` });
  assert.equal(state.history.length, 2);
  assert.equal(change(state, 'undo').history.length, 1);
});
