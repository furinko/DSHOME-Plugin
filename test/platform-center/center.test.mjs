import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommand, emptyState, readModule } from '../../src/dshome/platform/core/index.mjs';
import { composeApp, templates, exportPackage, importPackage } from '../../src/dshome/platform/apps/index.mjs';
import { assistantAvailable, boardsFor, centerSession, pickModules, previewCommand, recentBoards } from '../../src/dshome/platform/center/session.mjs';
import { manualTemplates, revisionImpact } from '../../src/dshome/platform/center/editors.mjs';
import { detachFocus, projectNames } from '../../src/dshome/platform/center/ui.mjs';
import { centerZh, centerEn } from '../../src/dshome/platform/center/locale.mjs';

const [app, other] = templates();
function transport() {
  let state = emptyState(), signal;
  const calls = [];
  const api = {
    subscribe(fn) { signal = fn; return () => { signal = null; }; },
    async load() { return state; },
    async dispatch(command, revision) {
      assert.equal(revision, state.revision);
      calls.push(revision);
      state = applyCommand(state, command);
      return state;
    },
  };
  const session = centerSession(api);
  session.connect();
  return { api, session, calls, interrupt: () => signal() };
}

test('one session per API, serial revisions and independent open boards', async () => {
  const { session, api, calls } = transport();
  await session.reload();
  assert.equal(session, centerSession(api));
  assert.notEqual(session, transport().session);
  const [first, second] = await Promise.all([session.dispatch({ type: 'create', app }), session.dispatch({ type: 'createSpace', app: other })]);
  assert.deepEqual(calls, [0, 1]);
  assert.deepEqual(second.open, [first.active, second.active]);
  assert.equal(boardsFor(second, 'spaces')[0].id, second.active);
  assert.equal(boardsFor(second, 'solo', app.modules[0].title)[0].id, first.active);
  assert.equal(session.read().pending, 0);
});

test('unknown receipt and queued writes require explicit reload, never automatic replay', async () => {
  const { api, session, calls } = transport();
  await session.reload();
  const commit = api.dispatch;
  api.dispatch = async (...args) => { await commit(...args); throw Object.assign(Error('失联'), { code: 'uncertain' }); };
  const writes = [session.dispatch({ type: 'create', app }), session.dispatch({ type: 'create', app })];
  assert.deepEqual((await Promise.allSettled(writes)).map(v => v.status), ['rejected', 'rejected']);
  assert.equal(session.read().blocked, true);
  await assert.rejects(session.dispatch({ type: 'create', app }));
  assert.deepEqual(calls, [0]);
  await session.reload();
  assert.equal(session.read().state.boards.length, 1);
  assert.equal(session.read().reloadEpoch, 1);
  assert.deepEqual(calls, [0]);
});

test('connection replacement drops stale response, retains draft, refuses a stale reload', async () => {
  const { api, session, interrupt } = transport();
  await session.reload();
  session.local.ui = { prompt: '草稿' };
  const commit = api.dispatch;
  api.dispatch = async (...args) => { const result = await commit(...args); interrupt(); return result; };
  await assert.rejects(session.dispatch({ type: 'create', app }), { code: 'conflict' });
  assert.equal(session.read().state.revision, 0);
  assert.equal(session.local.ui.prompt, '草稿');
  await session.reload();
  api.load = async () => emptyState();
  await session.reload();
  assert.equal(session.read().blocked, true);
  assert.equal(session.read().state.revision, 1);
});

test('failed flush prevents close and stale unregister cannot remove newer guard', async () => {
  const { session } = transport();
  await session.reload();
  const { active } = await session.dispatch({ type: 'create', app });
  const old = session.registerFlush(active, async () => {});
  session.registerFlush(active, async () => { throw Error('保留草稿'); }); old();
  await assert.rejects(session.flush([active]).then(() => session.dispatch({ type: 'close', boardId: active })), /保留草稿/);
  assert.deepEqual(session.read().state.open, [active]);
});

test('cross-board picks keep keys isolated; preview is read-only, explicit no project overrides space', () => {
  let s = applyCommand(emptyState(), { type: 'create', app });
  s = applyCommand(s, { type: 'create', app: other });
  const [a, b] = s.boards;
  let selected = pickModules([], a, null, true);
  selected = pickModules(selected, b, null, true);
  selected = pickModules(selected, a, a.app.modules.at(-1).key, false);
  const combined = composeApp('组合', selected.map(p => ({ app: s.boards.find(x => x.id === p.boardId).app, keys: p.keys })));
  assert.equal(combined.modules.length, app.modules.length + other.modules.length - 1);
  const command = previewCommand({ type: 'createSpace', project: '北海' }, combined, s);
  assert.equal(s.spaces.length, 0);
  s = applyCommand(s, command);
  const key = combined.modules[0].key;
  assert.equal(readModule(s, s.active, key).project, '北海');
  s = applyCommand(s, { type: 'bind', boardId: s.active, project: '' });
  assert.equal(readModule(s, s.active, key).project, '');
  assert.deepEqual(projectNames(s), ['北海']);
  assert.deepEqual(importPackage(exportPackage(combined)), combined);
});

test('stale revision can only be saved as an independent copy, locale keys align', () => {
  const s = applyCommand(emptyState(), { type: 'create', app });
  const draft = { type: 'revise', boardId: s.active, version: 1 };
  const changed = applyCommand(s, { type: 'rename', boardId: s.active, name: '更新' });
  assert.throws(() => previewCommand(draft, app, changed));
  const copy = applyCommand(changed, previewCommand({ ...draft, type: 'saveAs' }, app, changed));
  assert.equal(copy.boards[0].name, '更新');
  assert.equal(copy.boards[1].spaceId, null);
  assert.deepEqual(Object.keys(centerZh), Object.keys(centerEn));
});

test('design ownership rejects dismissed, replaced and late results even across an ABA navigation', async () => {
  const { session, interrupt } = transport();
  await session.reload();
  const old = session.beginDesign();
  const gate = Promise.withResolvers();
  const pending = gate.promise.then(() => {
    if (old.current()) session.update({ sheet: { kind: 'Preview', app } });
  });
  const incoming = { kind: 'Import', text: '待审阅包' };
  session.update({ sheet: incoming });
  gate.resolve(); await pending;
  assert.equal(session.view().sheet, incoming);
  assert.equal(old.signal.aborted, true);
  session.update({ sheet: null });
  assert.equal(old.current(), false);
  const first = session.beginDesign(), second = session.beginDesign();
  assert.equal(first.current(), false);
  assert.equal(second.current(), true);
  interrupt();
  assert.equal(second.current(), false);
  await session.reload();
  assert.equal(second.current(), false);
});

test('assistant rejects a closed board, archive or removed module after reread', () => {
  const state = applyCommand(emptyState(), { type: 'create', app });
  const boardId = state.active;
  const sheet = { kind: 'Assistant', boardId, moduleKey: app.modules.at(-1).key };
  assert.equal(assistantAvailable(state, sheet), true);
  for (const command of [{ type: 'close', boardId }, { type: 'archive', boardId, value: true },
    { type: 'revise', boardId, app: { ...app, modules: app.modules.slice(0, -1) } }]) {
    assert.equal(assistantAvailable(applyCommand(state, command), sheet), false);
  }
});

test('recent means actual activation including switches and closed boards; search includes module projects', () => {
  let s = applyCommand(emptyState(), { type: 'create', app });
  const a = s.active;
  s = applyCommand(s, { type: 'create', app });
  const b = s.active;
  s = applyCommand(s, { type: 'open', boardId: a });
  s = applyCommand(s, { type: 'bind', boardId: a, key: app.modules[0].key, project: '云上计划' });
  s = applyCommand(s, { type: 'close', boardId: a });
  assert.deepEqual(recentBoards(s).map(x => x.id), [a, b]);
  assert.deepEqual(boardsFor(s, 'all', '云上计划').map(x => x.id), [a]);
  s = applyCommand(s, { type: 'archive', boardId: a, value: true });
  assert.deepEqual(recentBoards(s).map(x => x.id), [b]);
});

test('collection template v2 and revision impact match real storage identity and rollback', () => {
  const template = manualTemplates().find(a => a.modules.some(m => m.kind === 'collection'));
  const text = exportPackage(template);
  assert.equal(JSON.parse(text).version, 2);
  const clean = importPackage(text);
  let state = applyCommand(emptyState(), { type: 'create', app: clean, project: '海岸' });
  const boardId = state.active, key = clean.modules[0].key;
  state = applyCommand(state, { type: 'bind', boardId, key, project: '' });
  const before = readModule(state, boardId, key);
  const edited = structuredClone(clean);
  edited.modules[0].config.view = 'list';
  assert.deepEqual(revisionImpact(state.boards[0], edited).reset, []);
  edited.modules[0].config.fields.push({ key: 'memo', label: '附言', type: 'text' });
  const impact = revisionImpact(state.boards[0], edited);
  assert.deepEqual(impact.reset, [`${edited.modules[0].title} (${key})`]);
  state = applyCommand(state, { type: 'revise', boardId, app: edited });
  const after = readModule(state, boardId, key);
  assert.notEqual(after.instanceId, before.instanceId);
  assert.equal(after.project, '海岸');
  state = applyCommand(state, { type: 'rollback', boardId, version: 1 });
  assert.equal(readModule(state, boardId, key).instanceId, before.instanceId);
  assert.equal(readModule(state, boardId, key).project, '');
});

test('definitive failure leaves a readable error, then a successful action clears it', async () => {
  const { session, api } = transport();
  await session.reload();
  const commit = api.dispatch;
  api.dispatch = async () => { throw Object.assign(Error('拒绝'), { code: 'denied' }); };
  await assert.rejects(session.dispatch({ type: 'create', app }));
  assert.equal(session.read().issue, '拒绝');
  assert.equal(session.read().blocked, false);
  api.dispatch = commit;
  await session.dispatch({ type: 'create', app });
  assert.equal(session.read().issue, '');
  await session.reload();
  assert.equal(session.read().reloadEpoch, 1);
});

test('slot detachment drops live references, keeping only stable text bookmarks', () => {
  const bookmark = { anchor: JSON.stringify(['editor', 'm1_0', '带引号"的项目', 'chapter']), selection: [7, 10, 'backward'], top: 321, left: 5 };
  const memory = new Map([['b1', { ...bookmark, node: Symbol('released reference') }], ['b2', { node: Symbol('ephemeral') }]]);
  detachFocus(memory);
  assert.deepEqual([...memory], [['b1', bookmark]]);
});
