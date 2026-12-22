import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, composeApp, exportPackage, importPackage, parseApp, runAction, templates, validateApp,
} from '../../src/dshome/platform/apps/index.mjs';

const sample = () => ({ name: '材料清单', modules: [{ key: 'materials', title: '材料', kind: 'custom', config: {
  fields: [
    { key: 'name', label: '说明', type: 'text' },
    { key: 'units', label: '用量', type: 'number' },
    { key: 'cost', label: '单位成本', type: 'number' },
    { key: 'base', label: '小计', type: 'formula', expression: 'units * cost' },
    { key: 'gross', label: '总价', type: 'formula', expression: '(base + 1) * 1.5 - -2' },
  ],
  actions: [{ label: '调整用量', target: 'units', expression: 'units + base / 2' }],
} }] });

test('模板覆盖七类内置和自定义应用，每次返回独立、可往返的纯定义', () => {
  const apps = templates();
  assert.deepEqual(apps.map(app => app.modules.map(m => m.kind)), [
    ['chapters', 'editor', 'cast'], ['params', 'chart'], ['nodes', 'notes'], ['custom'],
  ]);
  for (const app of apps) {
    assert.deepEqual(validateApp(app), app);
    assert.deepEqual(parseApp(JSON.stringify(app)), app);
    assert.deepEqual(importPackage(exportPackage(app)), app);
  }
  const quote = apps[3].modules[0].config;
  const values = { qty: 7, price: 12.5 };
  assert.equal(calculate(quote, values).total, 87.5);
  const next = runAction(quote, values, 0);
  assert.equal(next.qty, 8);
  assert.equal(calculate(quote, next).total, 100);
  assert.equal(runAction(quote, undefined, 0).qty, 1);
  assert.deepEqual(values, { qty: 7, price: 12.5 });
  quote.fields[0].label = '已改变';
  assert.notEqual(templates()[3].modules[0].config.fields[0].label, '已改变');
});

test('非模板自定义应用完整分享，公式按顺序求值，动作仅显式调用', () => {
  const app = sample();
  const text = exportPackage(app);
  assert.deepEqual(JSON.parse(text), { format: 'whale-app', version: 1, app });
  const config = importPackage(text).modules[0].config;
  assert.deepEqual(calculate(config), { name: '', units: 0, cost: 0, base: 0, gross: 3.5 });
  const input = { name: '合成材料', units: '2', cost: 3 };
  assert.deepEqual(calculate(config, input), { name: input.name, units: 2, cost: 3, base: 6, gross: 12.5 });
  const next = runAction(config, input, 0);
  assert.deepEqual(next, { name: input.name, units: 5, cost: 3 });
  assert.equal(calculate(config, next).gross, 26);
  assert.equal(input.units, '2');
  assert.ok(!text.includes(input.name));
  config.actions[0].expression = '1 / 0';
  assert.doesNotThrow(() => importPackage(exportPackage({ name: '不执行', modules: [{ ...app.modules[0], config }] })));
  assert.equal(calculate(config, input).gross, 12.5);
  assert.throws(() => runAction(config, input, 0), /零/);
});

test('不可信公式、循环、字段或动作依赖、越界输入均被拒绝', () => {
  const config = sample().modules[0].config;
  for (const expression of [
    'process.exit()', 'Math.PI', 'units[0]', 'units; 3', 'name + 1', '1e999', '0x10', '1+', '1 2',
    'base', 'gross', 'unknown', '('.repeat(40) + '1' + ')'.repeat(40), '1'.repeat(257),
  ]) {
    const app = sample();
    app.modules[0].config.fields[3].expression = expression;
    assert.throws(() => validateApp(app), Error, expression);
  }
  for (const mutate of [
    c => { c.fields[0].key = 'units'; }, c => { c.fields[0].key = 'constructor'; },
    c => { c.fields[0].expression = '12'; }, c => { c.fields[0].type = 'script'; },
    c => { c.actions[0].target = 'base'; }, c => { c.actions[0].target = 'name'; },
    c => { c.actions[0].expression = 'missing'; }, c => { c.actions[0].auto = true; },
    c => { c.actions[0].label = '安全\u202eabc'; }, c => { c.fields[0].label = '标题\0内容'; },
    c => { c.actions[0].script = '1'; }, c => { c.actions[0].url = 'https://example.invalid'; },
    c => { c.fields = Array(33).fill(c.fields[0]); }, c => { c.actions = Array(13).fill(c.actions[0]); },
  ]) {
    const app = sample();
    mutate(app.modules[0].config);
    assert.throws(() => exportPackage(app));
  }
  for (const units of [true, '1+2', '1e999', '0x12', Infinity, {}, []]) assert.throws(() => calculate(config, { units }));
  assert.throws(() => calculate(config, { units: 1e308, cost: 1e308 }));
  assert.throws(() => calculate(config, { base: 2 }));
  for (const index of [-1, 1, 0.5, '0']) assert.throws(() => runAction(config, {}, index));
});

test('组合整台或选块，依赖按来源隔离且重映射，不按同名猜测', () => {
  const [novel, metrics, plot] = templates();
  const [chapters, editor] = novel.modules;
  const [params, chart] = metrics.modules;
  const picks = [{ app: novel }, { app: novel, keys: [editor.key, chapters.key] }, { app: metrics }, { app: plot, keys: [plot.modules[1].key] }];
  const before = structuredClone(picks);
  const composed = composeApp('  我的组合  ', picks);
  assert.equal(composed.name, '我的组合');
  const items = composed.modules;
  assert.equal(new Set(items.map(m => m.key)).size, 8);
  assert.equal(items[1].config.source, items[0].key);
  assert.equal(items[3].config.source, items[4].key);
  assert.equal(items[6].config.source, items[5].key);
  assert.equal(items[7].kind, 'notes');
  assert.deepEqual(importPackage(exportPackage(composed)), composed);
  assert.deepEqual(picks, before);
  for (const selections of [[], [{ app: novel, keys: null }], [{ app: novel, keys: [] }], [{ app: novel, keys: ['missing'] }],
    [{ app: novel, keys: [chapters.key, chapters.key] }], [{ app: novel, keys: [editor.key] }],
    [{ app: metrics, keys: [params.key] }, { app: metrics, keys: [chart.key] }], Array(12).fill({ app: novel })]) {
    assert.throws(() => composeApp('失败', selections));
  }
});

test('未知配置、错误来源、重复标识及非定义数据不得混入分享包', () => {
  for (const change of [
    a => { a.name = ' '; }, a => { a.name = 'a'.repeat(81); }, a => { a.modules[0].key = 'constructor'; },
    a => { a.modules[1].key = a.modules[0].key; }, a => { a.modules[0].kind = 'external'; },
    a => { a.modules[1].config.source = 'missing'; }, a => { a.modules[1].config.source = a.modules[2].key; },
    a => { a.modules[0].config = { script: 'foo' }; }, a => { a.modules[1].config.token = 'secret'; },
    a => { a.modules[2].project = 'private'; }, a => { a.modules[0].data = { rows: [] }; },
    a => { a.grants = []; }, a => { a.credentials = 'private'; }, a => { a.autoRun = true; },
  ]) {
    const app = templates()[0];
    change(app);
    assert.throws(() => exportPackage(app));
    assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 1, app })));
  }
  const [novel, metrics] = templates();
  delete novel.modules[1].config;
  assert.doesNotThrow(() => validateApp(novel));
  delete metrics.modules[1].config;
  assert.throws(() => validateApp(metrics));
});

test('解析器限制 UTF-8 字节和深度，拒绝转义同名键、未知格式/版本及旧布局', () => {
  const app = sample();
  app.name = '🐳123-a\\b"c: [{:}]';
  const text = exportPackage(app);
  const padded = text + ' '.repeat(65536 - Buffer.byteLength(text));
  assert.deepEqual(importPackage(padded), app);
  for (const bad of [null, {}, '', '[', padded + ' ', '['.repeat(999) + ']'.repeat(999),
    '{"version":1,"layout":["editor"]}', text.replace('whale-app', 'whale-layout'),
    text.replace('"version":1', '"version":2'), text.replace('"version":1', '"version":1,"version":1'),
    text.replace('"version":1', '"version":1.000000000000000001'), text.replace('"version":1', '"version":0.9999999999999999999'),
    text.replace('"key":', '"k\\u0065y":"hidden","key":'), text.replace('{', '{"token":"secret",'),
    text.replace('{', '{"__proto__":{},'), text.replace('"version":1', '"version":"1"'),
  ]) assert.throws(() => importPackage(bad));
  assert.throws(() => parseApp(JSON.stringify(app).replace('"label":', '"label":"X","label":')), /重复/);
});

test('直接对象拒绝访问器和序列化钩子，不触发它们，也不接受稀疏、递归或隐藏属性', () => {
  let calls = 0;
  for (const change of [
    a => Object.defineProperty(a, 'name', { get() { calls++; return '拦截'; } }),
    a => { a.toJSON = () => { calls++; }; }, a => { a.modules[0].config.loop = a; },
    a => { a.modules.length = 2; }, a => Object.defineProperty(a, 'secret', { value: 42 }),
  ]) {
    const app = sample();
    change(app);
    assert.throws(() => exportPackage(app));
  }
  assert.equal(calls, 0);
});
