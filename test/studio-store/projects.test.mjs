import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { create, edit, latest, memory, receipt } from './fixtures.mjs';

const owner = () => true;
const empty = { version: 0, items: [] };
const project = () => ({
  id: randomUUID(), sessionId: 'session-1', scope: null,
  roots: [{ label: 'Repository', path: 'X:/synthetic/project', identity: 'a'.repeat(64) }],
  goal: 'Review', updatedAt: 1, plan: [{ id: 'read', title: 'Inspect', status: 'done' }],
  runs: [{
    id: 'start', mode: 'execute', turn: 0, status: 'completed', at: 1, summary: '',
    evidence: [
      { kind: 'changed', root: 0, path: 'test.txt' }, { kind: 'presented', root: 0, path: 'report.md' },
      { kind: 'command', tool: 'build', exitCode: 0 }, { kind: 'failed', tool: 'test' },
    ],
  }],
  pending: 0, commit: { revision: 1, count: 1 },
});

async function setup(t) {
  const db = memory(), store = createStore(db);
  t.after(() => store.close());
  const board = await store.run(create());
  const projects = async update => (await store.projects(board.id, owner, update)).document;
  return { db, store, board, projects };
}

test('project bindings survive reopen without changing the board, its history or the v1 manifest', async t => {
  const { db, store, board, projects } = await setup(t);
  const other = await store.run(create(undefined, 'other'));
  const head = structuredClone(db.manifests), pages = structuredClone(db.chunks);
  assert.deepEqual(await projects(), empty);
  assert.equal(db.projects.size, 0);
  await assert.rejects(store.run({ action: 'projects', id: board.id }), { code: 'INVALID' });
  await assert.rejects(store.projects(randomUUID(), owner), { code: 'NOT_FOUND' });
  const item = project();
  const saved = await projects((doc, current) => {
    assert.deepEqual(current, board);
    doc.items.push(item);
  });
  const expected = { version: 1, items: [item] };
  assert.deepEqual(saved, expected);
  saved.items[0].goal = 'mutated';
  assert.deepEqual(await projects(doc => { doc.items.length = 0; return false; }), expected);
  assert.deepEqual((await store.projects(other.id, owner)).document, empty);
  assert.deepEqual(await store.run(latest(board.id)), board);
  assert.deepEqual(db.manifests, head);
  assert.deepEqual(db.chunks, pages);
  await store.close();
  const fresh = createStore(db);
  t.after(() => fresh.close());
  assert.deepEqual((await fresh.projects(board.id, owner)).document, expected);
});

test('project updates serialize across hosts, observe the latest board and respect lifecycle reservations', async t => {
  const { db, store, board, projects } = await setup(t);
  const second = createStore(db);
  t.after(() => second.close());
  const { id } = board;
  const append = rowId => doc => doc.items.push({ ...project(), scope: { table: 'prices', rowId, key: 'b'.repeat(64) } });
  const [first, {document: next}] = await Promise.all([projects(append('one')), second.projects(id, owner, append('two'))]);
  assert.deepEqual([first.version, next.version], [1, 2]);
  assert.deepEqual(next.items.map(p => p.scope.rowId), ['one', 'two']);
  await store.run(edit(board));
  let seen;
  await projects((doc, current) => { seen = current.revision; return false; });
  assert.equal(seen, 2);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const archive = store.run({ action: 'archive', id, expectedRevision: 2, requestId: 'archive', value: true },
    owner, { beforeWrite: () => { entered.resolve(); return release.promise; } });
  await entered.promise;
  try {
    await assert.rejects(second.projects(id, owner, append('one')), { code: 'STALE' });
    assert.deepEqual((await second.projects(id, owner)).document, next);
  } finally { release.resolve(); }
  await archive;
  await assert.rejects(projects(append('one')), { code: 'INVALID' });
  assert.deepEqual(await projects(), next);
});

test('invalid or over-budget project updates never overwrite a valid snapshot; corrupt input fails closed', async t => {
  const { db, board, projects } = await setup(t);
  const before = await projects(doc => doc.items.push(project()));
  await assert.rejects(projects(async doc => { doc.items = []; }), { code: 'INVALID' });
  await assert.rejects(projects(doc => { doc.items[0].grants = []; }), { code: 'INVALID' });
  await assert.rejects(projects(doc => { doc.items[0].runs[0].evidence[0].root = 6; }), { code: 'INVALID' });
  await assert.rejects(projects(doc => { doc.items = Array(33).fill(project()); }), { code: 'CAPACITY' });
  const item = project();
  item.runs[0].evidence = Array(24).fill({ kind: 'changed', root: 0, path: '字'.repeat(500) });
  item.runs = Array(8).fill(item.runs[0]);
  await assert.rejects(projects(doc => { doc.items = Array(8).fill(item); }), { code: 'CAPACITY' });
  assert.deepEqual(await projects(), before);
  const corrupt = { ...before, unexpected: true };
  db.projects.set(board.id, corrupt);
  await assert.rejects(projects(), { code: 'UNAVAILABLE' });
  await assert.rejects(projects(doc => { doc.items = []; }), { code: 'UNAVAILABLE' });
  assert.deepEqual(db.projects.get(board.id), corrupt);
});

test('project writes verify authorization and storage acknowledgement; a read distinguishes lost replies', async t => {
  const { db, store, board, projects } = await setup(t);
  let active = true;
  await assert.rejects(store.projects(board.id, () => false), { code: 'DENIED' });
  await assert.rejects(store.projects(board.id, () => active, () => { active = false; }), { code: 'DENIED' });
  assert.equal(db.projects.size, 0);
  const append = doc => doc.items.push(project());
  db.projects.set = () => false;
  await assert.rejects(projects(append), { code: 'UNCERTAIN' });
  delete db.projects.set;
  assert.deepEqual(await projects(), empty);
  db.after = name => { if (name === 'projects') throw Error('lost reply'); };
  await assert.rejects(projects(append), { code: 'UNCERTAIN' });
  delete db.after;
  assert.equal((await projects()).version, 1);
  assert.equal(db.opened.size, 0);
});

for (const failed of ['projects', 'experiments']) {
  test(`purge keeps one v1 marker until both local documents are removed, including a failed ${failed} delete`, async t => {
    const { db, store, board, projects } = await setup(t);
    const { id } = board;
    const other = await store.run(create(undefined, 'other'));
    const saved = await store.projects(other.id, owner, doc => doc.items.push(project()));
    await projects(doc => doc.items.push(project()));
    await store.run({ action: 'saveScenario', id, expectedRevision: 1, scenario: {
      id: randomUUID(), name: 'trial', version: 0, baselineRevision: 1,
      deltas: [{ table: 'prices', id: 'one', field: 'value', value: 8 }],
    } });
    const command = { action: 'purge', id, expectedRevision: 1, requestId: 'delete', confirm: true };
    db[failed].delete = () => false;
    await assert.rejects(store.run(command), { code: 'UNCERTAIN' });
    delete db[failed].delete;
    assert.deepEqual(db.manifests.get('owner').garbage.scenarios, [id]);
    assert.equal((await store.run(receipt('delete'))).cleanup, 'pending');
    await assert.rejects(projects(), { code: 'NOT_FOUND' });
    assert.equal(db[failed].has(id), true);
    assert.deepEqual(await store.projects(other.id, owner), saved);
    await store.run(command);
    assert.equal((await store.run(receipt('delete'))).cleanup, 'done');
    assert.equal(db.projects.has(id) || db.experiments.has(id), false);
    assert.deepEqual(await store.projects(other.id, owner), saved);
  });
}

test('unbound status and activity updates check the manifest without decoding the board', async t => {
  const { db, store, board, projects } = await setup(t);
  const chunk = db.chunks.get.bind(db.chunks);
  let reads = 0;
  db.chunks.get = key => { reads++; return chunk(key); };
  const blockCount = db.chunks.size;
  const decodeReads = db.manifests.get('owner').entries[0].refs.length;
  assert.ok(blockCount > 0);
  await projects();
  assert.equal(reads, blockCount);
  reads = 0;
  await projects(doc => doc.items.push(project()));
  assert.equal(reads, blockCount + decodeReads);
  reads = 0;
  await store.projects(board.id, owner, doc => { doc.items[0].pending++; }, { summaryOnly: true });
  assert.equal(reads, blockCount);
  reads = 0;
  const loaded = await store.projects(board.id, owner);
  assert.equal(loaded.document.items[0].pending, 1);
  assert.deepEqual(loaded.board, board);
  assert.equal(reads, blockCount + decodeReads);
});
