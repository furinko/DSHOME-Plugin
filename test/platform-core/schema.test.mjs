import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/dshome/platform/core/index.mjs';

const field = (key, type = 'number') => ({ key, type, label: key });
const custom = (...fields) => ({ name: '卡片', modules: [{ key: 'card', kind: 'custom', title: '卡片', config: { fields } }] });
const create = app => core.applyCommand(core.emptyState(), { type: 'create', app, project: 'A' });
const view = s => core.readModule(s, s.active, 'card');
const apply = (s, type, rest) => core.applyCommand(s, { type, boardId: s.active, ...rest });
const save = (s, values) => apply(s, 'write', { key: 'card', ...view(s), data: { values } });
const rollback = (s, version) => apply(s, 'rollback', { version });
const bind = (s, project) => apply(s, 'bind', { key: 'card', project });

test('反例：同一 custom 增列写入再回退，旧字段、绑定和各项目数据不串代', () => {
  const v1 = custom(field('a'));
  const v2 = custom(field('a'), field('b'));
  let s = save(create(v1), { a: 1 });
  s = save(bind(s, 'B'), { a: 10 });
  const first = view(s);
  s = apply(s, 'revise', { app: v2 });
  const second = view(s);
  s = save(s, { a: 2, b: 3 });
  s = rollback(JSON.parse(JSON.stringify(s)), 1);
  assert.deepEqual(view(s).data.values, { a: 10 });
  assert.equal(view(s).instanceId, first.instanceId);
  assert.equal(view(s).project, 'B');
  assert.equal(view(bind(s, null)).data.values.a, 1);
  assert.notEqual(second.instanceId, first.instanceId);
  assert.equal(second.project, 'A');
  assert.equal(second.data, null);
  assert.throws(() => apply(s, 'write', { key: 'card', ...first }), { code: 'STALE' });
  s = rollback(s, 2);
  assert.deepEqual(view(s).data.values, { a: 2, b: 3 });
  assert.equal(view(s).instanceId, second.instanceId);
});

test('custom 预览和执行一致：改名排序复用，改类型、换键、删列另存', () => {
  const s = save(create(custom(field('a'), field('b'))), { a: 1, b: 2 });
  const same = custom(field('b'), { ...field('a'), label: '新名' });
  same.modules[0].title = '另一标题';
  assert.deepEqual(core.previewRevision(s.boards[0], same).resetKeys, []);
  const preserved = apply(s, 'revise', { app: same });
  assert.equal(view(preserved).instanceId, view(s).instanceId);
  assert.deepEqual(view(preserved).data, view(s).data);
  for (const app of [custom(field('a', 'text'), field('b')), custom(field('c'), field('b')), custom(field('a'))]) {
    assert.deepEqual(core.previewRevision(s.boards[0], app).resetKeys, ['card']);
    const next = apply(s, 'revise', { app });
    assert.equal(view(next).data, null);
    assert.notEqual(view(next).instanceId, view(s).instanceId);
    const bad = structuredClone(next);
    bad.boards[0].history[0].instanceIds[0] = view(next).instanceId;
    bad.boards[0].retired = [];
    assert.throws(() => core.validateState(bad));
  }
  assert.throws(() => save(s, { a: 1, ghost: 2 }));
});

const collection = () => ({ name: '流转', modules: [{ key: 'card', title: '任务', kind: 'collection', config: {
  view: 'board', fields: [field('a'), field('b', 'text'), { ...field('cost', 'formula'), expression: 'a * 2' }],
  actions: [{ label: '增一', target: 'a', expression: 'a + 1' }],
  status: { label: '状态', initial: 'draft', options: [{ key: 'draft', label: '初稿' }, { key: 'done', label: '完成' }] },
  transitions: [{ label: '提交', from: 'draft', to: 'done' }],
} }] });
const commandFor = (s, command) => {
  const { instanceId, project, epoch, revision } = view(s);
  return { type: 'collection', boardId: s.active, key: 'card', instanceId, project, epoch, revision, command };
};
const change = (s, command) => core.applyCommand(s, commandFor(s, command));
const add = { type: 'add', values: { a: 2, b: '书' } };

test('集合写入只接受原子操作，禁止整份替换、绕过状态机及旧分区写入', () => {
  let s = create(collection());
  const first = commandFor(s, add);
  s = core.applyCommand(s, first);
  assert.throws(() => core.applyCommand(s, first), { code: 'STALE' });
  assert.equal(view(s).data.records[0].status, 'draft');
  const old = commandFor(s, { type: 'remove', id: 'r1' });
  s = bind(s, 'B');
  assert.equal(view(s).data, null);
  s = bind(s, null);
  assert.throws(() => core.applyCommand(s, old), { code: 'STALE' });
  s = change(s, { type: 'edit', id: 'r1', values: { b: '图册' } });
  s = change(s, { type: 'action', id: 'r1', index: 0 });
  const submit = { type: 'transition', id: 'r1', index: 0 };
  s = change(s, submit);
  assert.deepEqual(view(s).data.records, [{ id: 'r1', status: 'done', values: { a: 3, b: '图册' } }]);
  const saved = structuredClone(s);
  assert.throws(() => apply(s, 'write', { key: 'card', ...view(s) }));
  assert.throws(() => core.applyCommand(s, { ...commandFor(s, add), data: null }));
  assert.throws(() => change(create(custom(field('a'))), add));
  for (const cmd of [submit, { ...add, status: 'done' }, { ...add, values: { cost: 4 } },
    { type: 'edit', id: 'r1', values: { status: 'draft' } }, { type: 'remove', id: 'r99' }]) {
    assert.throws(() => change(s, cmd));
    assert.deepEqual(s, saved);
  }
  s = change(s, { type: 'remove', id: 'r1' });
  assert.deepEqual(view(s).data, { nextId: 2, records: [] });
});

test('集合名称、排序与展示方式变化复用，字段、公式约束和状态键变化分代，历史分区必校验', () => {
  const s = change(create(collection()), add);
  const same = collection();
  const config = same.modules[0].config;
  config.view = 'list';
  config.fields[0].label = '新名';
  [config.fields[0], config.fields[1]] = [config.fields[1], config.fields[0]];
  config.status.options.reverse();
  assert.deepEqual(core.previewRevision(s.boards[0], same).resetKeys, []);
  const kept = apply(s, 'revise', { app: same });
  assert.equal(view(kept).instanceId, view(s).instanceId);
  assert.deepEqual(view(kept).data, view(s).data);
  for (const alter of [cfg => cfg.fields.push(field('more')), cfg => cfg.fields[1].type = 'number',
    cfg => cfg.fields[2].expression = '1 / a', cfg => cfg.status.options.push({ key: 'review', label: '复审' }),
    cfg => { cfg.status.options[1].key = 'end'; cfg.transitions[0].to = 'end'; }]) {
    const app = collection();
    alter(app.modules[0].config);
    assert.deepEqual(core.previewRevision(s.boards[0], app).resetKeys, ['card']);
    const next = apply(s, 'revise', { app });
    assert.equal(view(next).data, null);
    const fresh = change(next, { type: 'add', values: { a: 5 } });
    assert.deepEqual(view(rollback(fresh, 1)).data, view(s).data);
    for (const breakRow of [row => row.status = 'missing', row => delete row.values.b, row => row.values.extra = 3]) {
      const bad = structuredClone(fresh);
      breakRow(bad.boards[0].retired[0].partitions[0].data.records[0]);
      assert.throws(() => core.validateState(bad));
    }
  }
});

test('独立正文改为链接不暴露旧原稿，戳只跟踪当前来源，回滚恢复原稿', () => {
  const editor = source => ({ name: '稿件', modules: [
    { key: 'card', title: '正文', kind: 'editor', ...(source ? { config: { source } } : {}) },
    ...['one', 'two'].map(key => ({ key, title: key, kind: 'chapters' })),
  ] });
  let s = create(editor());
  const boardId = s.active;
  const set = (key, text) => apply(s, 'write', { key, ...core.readModule(s, boardId, key), data: { text } });
  const stamp = () => core.assistantStamp(s, { boardId, key: 'card' });
  s = set('card', '独立私稿');
  const original = view(s);
  const originalStamp = stamp();
  assert.deepEqual(core.previewRevision(s.boards[0], editor('one')).resetKeys, ['card']);
  s = apply(s, 'revise', { app: editor('one') });
  assert.notEqual(view(s).instanceId, original.instanceId);
  assert.equal(view(s).data, null);
  assert.throws(() => set('card', '隐藏副本'));
  const linked = stamp();
  s = set('two', '非来源');
  assert.equal(stamp(), linked);
  s = set('one', '当前来源');
  assert.notEqual(stamp(), linked);
  assert.equal(core.readSource(s, boardId, 'card').data.text, '当前来源');
  assert.ok(!JSON.stringify(s.boards[0].instances).includes('独立私稿'));
  assert.ok(!stamp().includes('独立私稿'));
  const linkedId = view(s).instanceId;
  s = apply(s, 'revise', { app: editor('two') });
  assert.notEqual(view(s).instanceId, linkedId);
  const relinked = stamp();
  s = set('one', '旧来源已编辑');
  assert.equal(stamp(), relinked);
  s = set('two', '新来源已编辑');
  assert.notEqual(stamp(), relinked);
  s = rollback(s, 1);
  assert.deepEqual(view(s).data, original.data);
  assert.notEqual(stamp(), originalStamp);
});

test('最近 20 台按实际打开顺序更新，聚焦去重，关闭不抹除', () => {
  let s = create(custom(field('a')));
  for (let i = 0; i < 21; i++) s = apply(s, 'copy', {});
  assert.deepEqual(s.prefs.recent, s.open.slice(-20).reverse());
  const boardId = s.open[4];
  s = core.applyCommand(s, { type: 'open', boardId });
  s = core.applyCommand(s, { type: 'open', boardId });
  assert.equal(s.prefs.recent[0], boardId);
  assert.equal(new Set(s.prefs.recent).size, 20);
  const closed = core.applyCommand(s, { type: 'close', boardId });
  assert.deepEqual(closed.prefs.recent, s.prefs.recent);
});
