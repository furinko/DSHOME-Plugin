import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantManager, buildBoardDigest } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

function memWorkspaceFs() {
  const files = new Map();
  return {
    async mkdir() {},
    async writeFile(p, content, opts = {}) {
      if (opts.flag === 'wx' && files.has(String(p))) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files.set(String(p), String(content));
    },
  };
}

function fakeSessionController() {
  let n = 0;
  return {
    async create() { n += 1; return { sessionId: `summary-sess-${n}` }; },
    async rename() { return { title: 'ok' }; },
    async prompt() { return { accepted: true }; },
    cancel() { return { accepted: true }; },
  };
}

function makeBoard(id, name, revision, rowCount = 1) {
  const definition = validateDefinition(structuredClone(novelDef()));
  const data = seedData();
  while (data.outline.length < rowCount) {
    const i = data.outline.length + 1;
    data.outline.push({ _id: `o${i}`, ch_no: i, title: `第${i}章`, status: '待写' });
  }
  return { id, name, project: '', revision, updatedAt: 1700000000000 + revision, archived: false, definition, data, base: structuredClone(data) };
}

function makeFakeStore(boards) {
  const counts = { get: 0, summary: 0, list: 0 };
  const summaryOf = b => ({ id: b.id, name: b.name, project: b.project, revision: b.revision, updatedAt: b.updatedAt, archived: b.archived === true });
  const notFound = () => Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
  const checkAuth = authorized => {
    if (typeof authorized === 'function' && !authorized()) throw Object.assign(new Error('denied'), { code: 'DENIED' });
  };
  return {
    counts,
    async summary(id, authorized = () => true) {
      counts.summary += 1;
      checkAuth(authorized);
      const b = boards.get(id);
      if (!b) throw notFound();
      return summaryOf(b);
    },
    async run(req, authorized = () => true) {
      checkAuth(authorized);
      if (req.action === 'get') {
        counts.get += 1;
        const b = boards.get(req.id);
        if (!b) throw notFound();
        return structuredClone(b);
      }
      if (req.action === 'list') {
        counts.list += 1;
        return [...boards.values()].map(summaryOf);
      }
      throw new Error(`unexpected action ${req.action}`);
    },
  };
}

async function setup(t, boards, { withSummary = true } = {}) {
  const store = makeFakeStore(boards);
  if (!withSummary) delete store.summary;
  const manager = createAssistantManager({ store, tasks: null }, {
    sessionController: fakeSessionController(),
    agents: { get: () => null },
    workspaceFs: memWorkspaceFs(),
    now: () => 1700000000000,
  });
  t.after(() => manager.dispose());
  const peer = new AbortController();
  const access = { peer: peer.signal, signal: peer.signal, owner: () => true, authorized: () => !peer.signal.aborted };
  const board = boards.values().next().value;
  const opened = await manager.run({ action: 'assistantOpen', boardId: board.id }, access);
  store.counts.get = 0;
  store.counts.summary = 0;
  return { manager, store, board, access, sessionId: opened.sessionId, opened };
}

test('assistantGet uses store.summary to skip full get and buildBoardDigest while board summary is unchanged', async t => {
  const b1 = makeBoard('board-a', '测试小说台', 1, 1);
  const boards = new Map([[b1.id, b1]]);
  const { manager, store, access, sessionId, opened } = await setup(t, boards);

  store.counts.get = 0;
  store.counts.summary = 0;

  const first = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.summary, 1);
  assert.equal(store.counts.get, 0, 'first assistantGet already reuses digest built during open');
  assert.deepEqual(first.boardDigest, opened.boardDigest);
  assert.deepEqual(first.boardDigest, buildBoardDigest(b1));
  assert.deepEqual(first.lastKnownBoard, { id: b1.id, name: b1.name, revision: 1, archived: false });

  const second = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.summary, 2);
  assert.equal(store.counts.get, 0, 'second assistantGet with unchanged summary does zero get RPCs');
  assert.equal(second.boardDigest, first.boardDigest, 'digest object reused');
  assert.deepEqual(second.boardDigest, first.boardDigest);
  assert.deepEqual(second.lastKnownBoard, first.lastKnownBoard);

  b1.data.outline.push({ _id: 'o-extra', ch_no: 99, title: '新章', status: '在写' });
  b1.revision = 2;
  const third = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.summary, 3);
  assert.equal(store.counts.get, 1, 'revision change triggers one full get');
  assert.equal(third.boardDigest.revision, 2);
  assert.equal(third.lastKnownBoard.revision, 2);
  assert.equal(third.boardDigest.tables.find(tb => tb.key === 'outline').rowCount, 2);
  assert.deepEqual(third.boardDigest, buildBoardDigest(b1));

  const fourth = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.get, 1, 'back to summary-only polling after refresh');
  assert.equal(fourth.boardDigest, third.boardDigest);

  // Name / archived checks also guard cache validity even if revision were unchanged.
  b1.name = '改名后的小说台';
  const fifth = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.get, 2);
  assert.equal(fifth.boardDigest.name, '改名后的小说台');
  assert.equal(fifth.lastKnownBoard.name, '改名后的小说台');

  b1.archived = true;
  const sixth = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.get, 3);
  assert.equal(sixth.boardDigest.archived, true);
  assert.equal(sixth.lastKnownBoard.archived, true);
});

test('assistantGet falls back to run get when store.summary is absent or summary throws, and tolerates missing board', async t => {
  const b1 = makeBoard('board-fb', '回退测试台', 1, 1);
  const boards = new Map([[b1.id, b1]]);
  const { manager, store, access, sessionId } = await setup(t, boards, { withSummary: false });

  const first = await manager.run({ action: 'assistantGet', sessionId }, access);
  const second = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.get, 2, 'without store.summary every assistantGet uses run get');
  assert.equal(store.counts.summary, 0);
  assert.deepEqual(first.boardDigest, second.boardDigest);
  assert.deepEqual(first.boardDigest, buildBoardDigest(b1));

  // If summary exists but throws transiently, fallback get still refreshes cleanly.
  store.summary = async () => { throw new Error('summary broken'); };
  const third = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.equal(store.counts.get, 3);
  assert.deepEqual(third.boardDigest, buildBoardDigest(b1));

  // Deleted board: both summary and get throw NOT_FOUND; original tolerant behavior keeps last known snapshot.
  boards.delete(b1.id);
  store.summary = async () => { throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' }); };
  const afterDelete = await manager.run({ action: 'assistantGet', sessionId }, access);
  assert.deepEqual(afterDelete.boardDigest, third.boardDigest);
  assert.deepEqual(afterDelete.lastKnownBoard, third.lastKnownBoard);
});

test('assistantGet never serves cached digest when lastKnownBoard or boardDigest points at different board or revision', async t => {
  const b1 = makeBoard('board-main', '主台', 1, 1);
  const b2 = makeBoard('board-other', '另一台', 5, 4);
  const boards = new Map([[b1.id, b1], [b2.id, b2]]);
  const { manager, store, access, sessionId } = await setup(t, boards);
  const sid = sessionId;
  const overview = manager.hostToolDefinitions.find(d => d.name === 'wb_overview');
  const invokeOverview = boardId => overview.execute({ boardId }, { agent: { session: { id: sid } }, signal: access.signal, callId: 'c_' + Math.random() });

  // wb_overview loadBoard writes session.lastKnownBoard for another board without touching boardDigest.
  await invokeOverview(b2.id);
  store.counts.get = 0;
  const afterOther = await manager.run({ action: 'assistantGet', sessionId: sid }, access);
  assert.equal(store.counts.get, 1, 'lastKnownBoard from another board forces full get to realign digest');
  assert.equal(afterOther.lastKnownBoard.id, b1.id);
  assert.equal(afterOther.lastKnownBoard.name, '主台');
  assert.deepEqual(afterOther.boardDigest, buildBoardDigest(b1));

  // Tool reads bound board at a newer revision: lastKnownBoard moves ahead of boardDigest, digest must still refresh.
  b1.data.outline.push({ _id: 'o-new', ch_no: 2, title: '第二章', status: '待写' });
  b1.revision = 2;
  await invokeOverview(b1.id);
  store.counts.get = 0;
  const realigned = await manager.run({ action: 'assistantGet', sessionId: sid }, access);
  assert.equal(store.counts.get, 1, 'stale boardDigest revision misses cache even when lastKnownBoard already matches summary');
  assert.equal(realigned.boardDigest.revision, 2);
  assert.equal(realigned.lastKnownBoard.revision, 2);
  assert.equal(realigned.boardDigest.tables.find(tb => tb.key === 'outline').rowCount, 2);
  assert.deepEqual(realigned.boardDigest, buildBoardDigest(b1));

  store.counts.get = 0;
  await manager.run({ action: 'assistantGet', sessionId: sid }, access);
  assert.equal(store.counts.get, 0, 'subsequent unchanged poll returns to summary fast path');
});
