import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesk, moduleEn, moduleZh } from '../../src/dshome/platform/modules/index.mjs';
import { canRetry, createQueue, exportDraft, session } from '../../src/dshome/platform/modules/drafts.mjs';
import { collectionCommand, rawValues } from '../../src/dshome/platform/modules/collection.mjs';
import { collectionTemplate, collectionView } from '../../src/dshome/platform/apps/collection.mjs';
import { changeItem, focusKey, growth, initial, location, move, moveNode, newModule, projects, readable, removeItem,
  sourceFor, split, toggleLink, wordCount } from '../../src/dshome/platform/modules/model.mjs';
import { calculate, composeApp, runAction, templates } from '../../src/dshome/platform/apps/index.mjs';
import { applyCommand, emptyState, readModule, readSource } from '../../src/dshome/platform/core/index.mjs';

const [novel, stats, story, quote] = templates();
function desk(app = novel, project = 'A') {
  let state = applyCommand(emptyState(), { type: 'create', app, project });
  const boardId = state.active;
  const send = action => state = applyCommand(state, { boardId, ...action });
  const read = (key, s = state) => readModule(s, boardId, key);
  return { send, read, boardId, get state() { return state; }, get board() { return state.boards[0]; } };
}
function view(d, key) {
  const modules = d.board.app.modules;
  return sourceFor(modules.find(m => m.key === key), modules, new Map(modules.map(m => [m.key, d.read(m.key)])));
}
function buffer(d, send = d.send) {
  const store = session({}, d.boardId);
  const marked = [];
  const q = createQueue({ boardId: d.boardId, store, read: d.read, send, changed() {}, mark: v => marked.push(v) });
  return { ...q, store, marked };
}

test('production entry imports with matching locale keys, without a DOM', () => {
  assert.equal(typeof createDesk, 'function');
  assert.deepEqual(Object.keys(moduleZh), Object.keys(moduleEn));
  assert.equal(moduleZh.moduleChapters, '章节目录');
});

test('two novel pairs and two charts keep their remapped source identity across reordering', () => {
  const d = desk(composeApp('多来源', [novel, novel, stats, stats].map(app => ({ app }))));
  const editors = d.board.app.modules.filter(m => m.kind === 'editor');
  const charts = d.board.app.modules.filter(m => m.kind === 'chart');
  for (const pair of [editors, charts]) {
    const [a, b] = pair.map(m => view(d, m.key));
    assert.notEqual(a.key, b.key);
    d.send({ type: 'revise', app: { ...d.board.app, modules: [...d.board.app.modules].reverse() } });
    assert.equal(view(d, pair[0].key).key, a.key);
    d.send({ type: 'bind', key: b.key, project: '' });
    assert.equal(view(d, pair[1].key), null);
    assert.throws(() => readSource(d.state, d.boardId, pair[1].key), /项目/);
    assert.equal(view(d, pair[0].key).key, a.key);
  }
});

test('via guard rejects delayed editor write after editor-only rebind', async () => {
  const d = desk(), q = buffer(d);
  const { instanceId, epoch } = d.read('editor');
  q.stage('chapters', d.read('chapters'), changeItem(initial('chapters'), { text: '不该写入' }), { key: 'editor', instanceId, epoch });
  d.send({ type: 'bind', project: 'B', key: 'editor' });
  await assert.rejects(q.flush(), /变更/);
  assert.equal(d.read('chapters').data, null);
  assert.equal(q.store.drafts.size, 1);
  assert.deepEqual(projects(d.state), ['A', 'B']);
});

test('explicit no-project and pinned project isolate records even after re-entry', async () => {
  const d = desk(story), q = buffer(d), start = d.read('notes');
  q.stage('notes', start, { text: '个人稿' });
  await q.flush();
  d.send({ type: 'bind', project: '', key: 'notes' });
  assert.equal(d.read('notes').data, null);
  q.stage('notes', d.read('notes'), { text: '无项目稿' });
  await q.flush();
  d.send({ type: 'bind', project: 'B' });
  assert.equal(d.read('notes').data.text, '无项目稿');
  d.send({ type: 'bind', project: null, key: 'notes' });
  assert.equal(d.read('notes').data, null);
  d.send({ type: 'bind', project: 'A' });
  assert.equal(d.read('notes').data.text, '个人稿');
  assert.notEqual(location(d.boardId, start), location(d.boardId, d.read('notes')));
});

test('in-flight edits advance only on own receipt, coalesce latest value, clear dirty flag', async () => {
  const d = desk(story), sent = [];
  const q = buffer(d, cmd => {
    sent.push(cmd);
    if (sent.length === 1) q.stage('notes', d.read('notes'), { text: '三' });
    return d.send(cmd);
  });
  q.stage('notes', d.read('notes'), { text: '一' });
  q.stage('notes', d.read('notes'), { text: '二' });
  await Promise.all([q.flush(), q.flush()]);
  q.pause();
  assert.deepEqual(sent.map(c => [c.revision, c.data.text]), [[0, '二'], [1, '三']]);
  assert.equal(d.read('notes').data.text, '三');
  assert.equal(q.marked.at(-1), false);
});

test('reload does not silently replace conflict guard; recovery is explicit', async () => {
  const d = desk(story), q = buffer(d);
  const snapshot = d.read('notes'), id = location(d.boardId, snapshot);
  q.stage('notes', snapshot, { text: '未发送' });
  d.send({ type: 'write', key: 'notes', ...snapshot, data: { text: '其他端' } });
  await assert.rejects(q.flush(), /版本/);
  q.store.generation++;
  assert.throws(() => q.retry(id), /覆盖/);
  assert.equal(q.store.drafts.get(id).data.text, '未发送');
  assert.equal(d.read('notes').data.text, '其他端');
  q.discard(id);
  assert.equal(q.marked.at(-1), false);
});

test('retry requires explicit reload plus identical identity, epoch and content revision', async () => {
  const d = desk(story);
  let attempts = 0;
  const q = buffer(d, cmd => { if (!attempts++) throw Error('断线'); return d.send(cmd); });
  const snap = d.read('notes'), id = location(d.boardId, snap);
  q.stage('notes', snap, { text: '保留' });
  await assert.rejects(q.flush(), /断线/);
  await assert.rejects(q.flush(), /断线/);
  assert.throws(() => q.retry(id), /核对/);
  assert.equal(attempts, 1);
  q.store.generation++;
  await q.retry(id);
  assert.equal(d.read('notes').data.text, '保留');
  assert.equal(attempts, 2);
});

test('custom values use approved calculations, no computed fields in stored records', async () => {
  const d = desk(quote), q = buffer(d), m = d.board.app.modules[0];
  const values = runAction(m.config, { qty: '3', price: '20' }, 0);
  assert.equal(calculate(m.config, values).total, 80);
  assert.equal(readable(m, { values }), true);
  assert.equal(readable(m, { values: { ...values, total: 80 } }), false);
  q.stage(m.key, d.read(m.key), { values });
  await q.flush();
  d.send({ type: 'bind', project: 'B' });
  assert.equal(d.read(m.key).data, null);
  assert.equal(calculate(m.config, initial('custom').values).total, 0);
});

test('node operations reject invalid links, keep coordinates bounded and clean incident links', () => {
  const data = { nodes: ['x', 'y', 'z'].map(id => ({ id, x: 30, y: 50, title: '', note: '', type: 1 })), links: [['y', 'z']], selected: 'x' };
  assert.equal(readable({ kind: 'nodes' }, data), true);
  const next = toggleLink(data, 'y');
  assert.deepEqual(toggleLink(next, 'y'), data);
  assert.deepEqual(removeItem(next).links, [['y', 'z']]);
  assert.throws(() => toggleLink(data, 'x'));
  assert.throws(() => toggleLink(data, 'missing'));
  assert.deepEqual(moveNode(data.nodes[0], -100, 25, .5), { x: 0, y: 100 });
  assert.throws(() => moveNode(data.nodes[0], 1, 2, 0));
  assert.equal(readable({ kind: 'nodes' }, { ...data, links: [['x', 'bad']] }), false);
});

test('layout keys, reorder, slider bounds, example curve and Unicode count', () => {
  const d = desk();
  const first = newModule(d.board, 'notes', '便笺');
  d.send({ type: 'revise', app: { ...d.board.app, modules: [...d.board.app.modules, first] } });
  d.send({ type: 'revise', app: novel });
  assert.notEqual(newModule(d.board, 'notes', '便笺').key, first.key);
  assert.deepEqual(move([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.deepEqual(move([1, 2], 0, -1), [1, 2]);
  assert.deepEqual(split(2, 3, 2000, 1000), [4, 1]);
  assert.throws(() => split(2, 3, 5, 0));
  assert.equal(growth(initial('params'), 100), 1288);
  assert.equal(readable({ kind: 'params' }, { ...initial('params'), level: -1 }), false);
  assert.equal(wordCount('鲸 🐋\n鱼'), 3);
  assert.equal(readable({ kind: 'editor' }, { items: [{}], selected: '' }), false);
});

test('350k Han characters stay exportable; shortening allows a guarded retry without calling the host twice', async () => {
  const d = desk();
  let sends = 0;
  const q = buffer(d, cmd => { sends++; return d.send(cmd); });
  const guard = d.read('chapters'), id = location(d.boardId, guard);
  const text = '鲸'.repeat(350000);
  const full = changeItem(initial('chapters'), { text });
  q.stage('chapters', guard, full);
  await assert.rejects(q.flush(), /1 MiB/);
  assert.equal(sends, 0);
  const draft = q.store.drafts.get(id);
  const copy = JSON.parse(exportDraft(draft));
  assert.deepEqual(copy, { module: 'chapters', project: 'A', data: full });
  assert.equal(canRetry(draft, guard, 0), true);
  assert.equal(canRetry(draft, { ...guard, revision: 1 }, 0), false);
  q.stage('chapters', guard, changeItem(full, { text: text.slice(0, 300000) }));
  await q.retry(id);
  assert.equal(sends, 1);
  assert.equal(d.read('chapters').data.items[0].text.length, 300000);
  assert.equal(q.store.drafts.size, 0);
  assert.equal(copy.data.items[0].text.length, 350000);
});

test('collection UI actions use the real reducer, keep computed fields read-only and honor status filters', () => {
  const d = desk(collectionTemplate());
  const m = d.board.app.modules[0], read = () => d.read(m.key);
  const act = command => d.send(collectionCommand(d.boardId, m, read(), read(), command));
  act({ type: 'add', values: { book: '海图', days: '3', rate: '6' } });
  act({ type: 'add', values: { book: '山林', days: 1, rate: 2 } });
  const before = read();
  const board = collectionView(m.config, before.data, { view: 'board', query: '', status: '' });
  assert.equal(board.groups[0].records.length, 2);
  assert.equal(board.groups[0].records[0].values.fee, 18);
  const original = rawValues(m.config, board.records[0].values);
  assert.deepEqual(original, { book: '海图', days: 3, rate: 6 });
  assert.throws(() => act({ type: 'edit', id: 'r1', values: { fee: 99 } }));
  assert.throws(() => act({ type: 'edit', id: 'r1', values: { rate: '无效' } }));
  assert.throws(() => act({ type: 'transition', id: 'r1', index: 1 }), /不允许/);
  assert.throws(() => d.send({ type: 'write', key: m.key, ...before }), /专用/);
  act({ type: 'edit', id: 'r1', values: { ...original, days: 7 } });
  act({ type: 'transition', id: 'r1', index: 0 });
  act({ type: 'action', id: 'r1', index: 0 });
  const list = collectionView(m.config, read().data, { view: 'list', status: 'borrowed', query: '海' });
  assert.equal(list.records.length, 1);
  assert.equal(list.records[0].values.fee, 48);
  assert.throws(() => collectionCommand(d.boardId, m, before, read(), { type: 'remove', id: 'r1' }), /变化/);
  act({ type: 'transition', id: 'r1', index: 1 });
  act({ type: 'remove', id: 'r1' });
  assert.deepEqual(read().data.records.map(r => r.id), ['r2']);
  const previous = read();
  d.send({ type: 'bind', project: '' });
  assert.throws(() => collectionCommand(d.boardId, m, previous, read(), { type: 'add', values: original }), /变化/);
  assert.equal(read().data, null);
});

test('project chooser merges saved names, live bindings and explicit project IDs without blanks', () => {
  const d = desk();
  d.send({ type: 'bind', key: 'editor', project: 'B' });
  assert.deepEqual(projects({ ...d.state, prefs: { projects: ['C', '', null, 'A', 'C'] } }), ['C', 'A', 'B']);
});

test('focus survives remount but not a changed source, project, instance, field or chapter', () => {
  const path = ['editor', 'e1', 'a:"b', 'chapters', 'm1'];
  const key = focusKey(JSON.stringify(path), 'prose', 'c1');
  assert.deepEqual(JSON.parse(key), [...path, 'prose', 'c1']);
  for (const i of path.keys()) assert.notEqual(focusKey(JSON.stringify(path.with(i, 'other')), 'prose', 'c1'), key);
  assert.notEqual(focusKey(JSON.stringify(path), 'title', 'c1'), key);
  assert.notEqual(focusKey(JSON.stringify(path), 'prose', 'c2'), key);
});

test('switch to chat before debounce preserves an unsent edit; repeated remount sends it once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = {}, d = desk(story), sent = [];
  const store = session(api, d.boardId);
  const mount = () => createQueue({ boardId: d.boardId, store: session(api, d.boardId), read: d.read,
    send(cmd) { sent.push(cmd); return d.send(cmd); }, changed() {}, mark() {} });
  const old = mount();
  old.stage('notes', d.read('notes'), { text: '未发' });
  old.pause();
  t.mock.timers.tick(1000);
  assert.equal(store.saving, undefined);
  assert.equal(store.drafts.size, 1);
  assert.equal(session({}, d.boardId).drafts.size, 0);
  const current = mount();
  current.resume(); current.resume();
  t.mock.timers.tick(500);
  await store.saving;
  assert.equal(d.read('notes').data.text, '未发');
  assert.equal(store.drafts.size, 0);
  assert.equal(sent.length, 1);
});

test('re-entry after a project change keeps, but never resubmits, an invalid draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = desk(story), q = buffer(d);
  const original = d.read('notes');
  q.stage('notes', original, { text: '原稿' }); q.pause();
  d.send({ type: 'bind', project: 'B' });
  q.resume(); t.mock.timers.tick(500);
  await assert.rejects(q.store.saving, /项目/);
  q.resume(); t.mock.timers.tick(500);
  assert.equal(q.store.saving, null);
  assert.equal(d.read('notes').data, null);
  assert.equal(q.store.drafts.get(location(d.boardId, original)).data.text, '原稿');
  assert.equal(q.marked.at(-1), true);
});
