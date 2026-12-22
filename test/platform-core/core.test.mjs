import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCommand, assertData, assistantStamp, emptyState, readBoard, readModule, readSource, validateState,
} from '../../src/dshome/platform/core/index.mjs';
import { exportPackage, importPackage, templates } from '../../src/dshome/platform/apps/index.mjs';

const moduleOf = (kind, key = kind, source) => ({ key, kind, title: '同名', ...(source ? { config: { source } } : {}) });
const app = { name: '同名', modules: [moduleOf('notes')] };
const pair = { name: '配对', modules: [moduleOf('params'), moduleOf('chart', 'chart', 'params'),
  moduleOf('chapters'), moduleOf('editor', 'editor', 'chapters')] };
const start = (input = app) => applyCommand(emptyState(), { type: 'createSpace', app: input, project: 'A' });
const write = (s, data, boardId = s.active, key = 'notes') => ({ type: 'write', boardId, key, ...readModule(s, boardId, key), data });
const stale = (s, command) => assert.throws(() => applyCommand(s, command), { code: 'STALE' });
const run = (s, ...commands) => commands.reduce(applyCommand, s);

test('无会话：多开、同名、启动页、偏好、关闭恢复和归档均可序列化', () => {
  const first = start();
  const boardId = first.active;
  const data = { text: '未完稿' };
  const command = write(first, data);
  const saved = applyCommand(first, command);
  data.text = '外部改动';
  assert.equal(readModule(first, boardId, 'notes').data, null);
  let s = run(saved, { type: 'prefs', prefs: { display: 'cards' } }, { type: 'prefs', prefs: { recent: [boardId] } },
    { type: 'prefs', boardId, prefs: { focus: 'notes' } }, { type: 'favorite', boardId, value: true },
    { type: 'copy', boardId }, { type: 'home' });
  assert.equal(s.active, null);
  assert.equal(s.revision, 8);
  assert.equal(s.open.length, 2);
  assert.equal(s.boards[0].favorite, true);
  const other = s.open[1];
  assert.deepEqual(s.prefs, { display: 'cards', recent: [other, boardId] });
  assert.notEqual(boardId, other);
  const pending = write(s, '旧', boardId);
  const stamp = assistantStamp(s, { boardId });
  s = run(s, { type: 'open', boardId }, { type: 'close', boardId });
  assert.equal(s.active, other);
  assert.throws(() => assistantStamp(s, { boardId }));
  stale(s, pending);
  s = applyCommand(validateState(JSON.parse(JSON.stringify(s))), { type: 'open', boardId });
  stale(s, pending);
  assert.notEqual(assistantStamp(s, { boardId }), stamp);
  assert.equal(readModule(s, boardId, 'notes').data.text, '未完稿');
  assert.equal(s.boards[0].prefs.focus, 'notes');
  s = applyCommand(s, { type: 'archive', boardId, value: true });
  assert.throws(() => applyCommand(s, { type: 'open', boardId }));
  assert.equal(run(s, { type: 'archive', boardId, value: false }, { type: 'open', boardId }).active, boardId);
});

for (const scope of ['space', 'board', 'module']) test(`${scope} A→B→A、显式无关联、旧写与迟到建议`, () => {
  let s = start();
  const boardId = s.active;
  const endpoint = { boardId, key: 'notes' };
  const target = scope === 'space' ? { spaceId: s.spaces[0].id } : scope === 'board' ? { boardId } : endpoint;
  const bind = project => ({ type: 'bind', ...target, project });
  const view = () => readModule(s, boardId, 'notes');
  const old = write(s, '旧');
  const before = assistantStamp(s, endpoint);
  s = applyCommand(s, write(s, 'A 私有草稿'));
  stale(s, old);
  assert.notEqual(assistantStamp(s, endpoint), before);
  const stamp = assistantStamp(s, endpoint);
  const pending = write(s, '来自旧 A');
  s = applyCommand(s, bind('B'));
  assert.equal(view().data, null);
  assert.equal(view().project, 'B');
  stale(s, pending);
  s = run(s, write(s, 'B 私有草稿'), bind('A'));
  stale(s, pending);
  assert.notEqual(assistantStamp(s, endpoint), stamp);
  assert.equal(view().data, 'A 私有草稿');
  s = applyCommand(s, bind(''));
  assert.equal(view().project, '');
  assert.equal(view().data, null);
  s = run(s, write(s, '无项目'), bind('B'));
  assert.equal(view().data, 'B 私有草稿');
  s = applyCommand(s, bind(null));
  assert.equal(view().data, scope === 'space' ? '无项目' : 'A 私有草稿');
});

test('空间切换不影响已指定项目的台，异项目模块改动不进入台级上下文', () => {
  let s = start(pair);
  const boardId = s.active;
  s = run(s, { type: 'bind', boardId, project: 'B' }, { type: 'bind', boardId, key: 'params', project: 'C' });
  const stamp = assistantStamp(s, { boardId });
  s = run(s, { type: 'bind', spaceId: s.spaces[0].id, project: 'C' }, write(s, 12, boardId, 'params'));
  assert.equal(readBoard(s, boardId).project, 'B');
  assert.equal(assistantStamp(s, { boardId }), stamp);
  s = applyCommand(s, write(s, '当前项目', boardId, 'chapters'));
  assert.notEqual(assistantStamp(s, { boardId }), stamp);
});

test('来源与消费者分别切项目时不串读；配对编辑拒绝代次变化和伪造来源', () => {
  let s = start(pair);
  const boardId = s.active;
  const bind = (key, project) => ({ type: 'bind', boardId, key, project });
  const endpoint = { boardId, key: 'chart' };
  const stamp = assistantStamp(s, endpoint);
  s = applyCommand(s, write(s, 22, boardId, 'params'));
  assert.equal(readSource(s, boardId, 'chart').data, 22);
  assert.notEqual(assistantStamp(s, endpoint), stamp);
  s = applyCommand(s, bind('chart', 'B'));
  assert.throws(() => readSource(s, boardId, 'chart'));
  s = applyCommand(s, bind('params', 'B'));
  assert.equal(readSource(s, boardId, 'chart').data, null);
  s = applyCommand(s, bind('params', 'A'));
  assert.throws(() => readSource(s, boardId, 'chart'));
  const paired = () => {
    const { instanceId, epoch } = readModule(s, boardId, 'editor');
    return { ...write(s, '正文', boardId, 'chapters'), via: { key: 'editor', instanceId, epoch } };
  };
  const pending = paired();
  s = applyCommand(s, bind('editor', 'B'));
  stale(s, paired());
  s = applyCommand(s, bind('editor', null));
  stale(s, pending);
  stale(s, { ...write(s, '错误', boardId, 'params'), via: paired().via });
  s = applyCommand(s, paired());
  assert.equal(readSource(s, boardId, 'editor').data, '正文');
});

test('修订按实例而非同名 key 回退；旧授权戳和旧写入均失效', () => {
  let s = start();
  const boardId = s.active;
  const endpoint = { boardId, key: 'notes' };
  const revise = module => ({ type: 'revise', boardId, app: { name: '同名', modules: [module] } });
  const rollback = version => ({ type: 'rollback', boardId, version });
  s = applyCommand(s, write(s, '第一份'));
  const original = write(s, '迟到');
  const stamp = assistantStamp(s, endpoint);
  for (const module of [moduleOf('params', 'notes'), moduleOf('cast'), moduleOf('notes')]) {
    s = applyCommand(s, revise(module));
    assert.equal(readModule(s, boardId, module.key).data, null);
  }
  assert.notEqual(write(s, '新').instanceId, original.instanceId);
  s = run(s, write(s, '第二份'), rollback(1));
  assert.equal(readModule(s, boardId, 'notes').data, '第一份');
  assert.equal(write(s, '新').instanceId, original.instanceId);
  assert.notEqual(assistantStamp(s, endpoint), stamp);
  stale(s, original);
  s = run(s, rollback(4), { type: 'rename', boardId, name: '新组合台' });
  assert.equal(s.spaces[0].name, '新组合台');
  assert.equal(s.boards[0].version, 7);
  assert.equal(readModule(s, boardId, 'notes').data, '第二份');
  assert.throws(() => applyCommand(s, rollback(7)));
});

test('组合、复制、另存、分享导入和扩展模板均仅复用定义', () => {
  let s = start(pair);
  const boardId = s.active;
  s = applyCommand(s, write(s, 99, boardId, 'params'));
  const commands = [{ type: 'copy', boardId }, { type: 'saveAs', boardId, app: pair },
    { type: 'compose', name: '组合', selections: [{ boardId }, { boardId, keys: ['params', 'chart'] }] },
    { type: 'create', app: importPackage(exportPackage(pair)) }, ...templates().map(app => ({ type: 'create', app }))];
  for (const command of commands) {
    const next = applyCommand(s, command);
    assert.notEqual(next.active, boardId);
    assert.equal(readBoard(next, next.active).project, '');
    for (const item of next.boards.at(-1).instances) {
      assert.equal(readModule(next, next.active, item.key).data, null);
      assert.equal(item.project, null);
    }
    if (command.type === 'compose') {
      const modules = next.boards.at(-1).app.modules;
      assert.equal(modules[5].config.source, modules[4].key);
      assert.notEqual(modules[5].config.source, modules[0].key);
    }
  }
});

test('拒绝未知命令、无效引用、权限注入、历史损坏；失败不污染状态', () => {
  const s = start(pair);
  const boardId = s.active;
  const before = structuredClone(s);
  for (const c of [{ type: 'merge', state: {} }, { type: 'grant' }, { type: 'revoke' },
    { type: 'home', grants: [] }, { type: 'open', boardId: 'b0' }, { type: 'create', app, spaceId: 'ghost' },
    { type: 'bind', boardId, spaceId: 's1', project: 'X' }, { type: 'bind', boardId, project: '  ' },
    { type: 'compose', selections: [{ boardId, keys: ['chart'] }], name: '漏依赖' },
    { type: 'revise', boardId, app: { name: '伪造', modules: [moduleOf('chart')] } }]) {
    assert.throws(() => applyCommand(s, c));
    assert.deepEqual(s, before);
  }
  const revised = applyCommand(s, { type: 'revise', boardId, app });
  for (const corrupt of [x => x.grants = [], x => x.active = 'ghost', x => x.boards[0].spaceId = 'gone',
    x => x.boards[0].history[0].instanceIds[0] = 'gone', x => x.open.push(boardId), x => x.spaces[0].boardId = null]) {
    const bad = structuredClone(revised);
    corrupt(bad);
    assert.throws(() => validateState(bad));
  }
});

test('共享 JSON 守卫：UTF-8 字节、深度、循环、非 JSON、危险键和访问器', () => {
  assertData('鲸', 5);
  for (const value of ['鲸', 'abcdef', { abcdef: 0 }, [0, 1, 2, 3], { abc: 0 }]) {
    assert.throws(() => assertData(value, 4), { code: 'CAPACITY' });
  }
  let deep = 0;
  for (let i = 0; i < 48; i++) deep = [deep];
  assertData(deep, 1024);
  const loop = {};
  loop.self = loop;
  let invoked = false;
  for (const bad of [[deep], loop, NaN, Infinity, new Date(), undefined, 1n, Array(3), { get value() { invoked = true; } },
    JSON.parse('{"__proto__":1}'), { constructor: 0 }, { prototype: 0 }, { [Symbol()]: 1 }]) {
    assert.throws(() => assertData(bad, 1024), err => err.code !== 'CAPACITY');
  }
  assert.equal(invoked, false);
});
