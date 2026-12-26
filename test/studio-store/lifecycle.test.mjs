import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { digest } from '../../src/dshome/platform/studio/store/pages.mjs';
import { create, edit, initial, latest, memory, preview, receipt } from './fixtures.mjs';

const invalid = { code: 'INVALID' };
const stale = { code: 'STALE' };
const notFound = { code: 'NOT_FOUND' };
const denied = { code: 'DENIED' };
const uncertain = { code: 'UNCERTAIN' };

const archive = (id, revision, value, requestId) =>
  ({ action: 'archive', id, expectedRevision: revision, requestId, value });
const purge = (id, revision, requestId, confirm = true) =>
  ({ action: 'purge', id, expectedRevision: revision, requestId, confirm });
const scenario = (name, revision = 1) => ({ id: randomUUID(), version: 0, name, baselineRevision: revision,
  deltas: [{ table: 'prices', id: 'one', field: 'value', value: 8 }] });
const save = (board, item) => ({ action: 'saveScenario', id: board.id, expectedRevision: board.revision, scenario: item });
const remove = (board, item) => ({ action: 'deleteScenario', id: board.id, expectedRevision: board.revision,
  scenarioId: item.id, version: item.version });
const body = board => {
  const { revision, updatedAt, archived, ...rest } = board;
  return rest;
};

function instrument(db) {
  const originalOpen = db.open.bind(db);
  db.open = async spec => {
    if (db.onOpen) await db.onOpen(spec);
    const handle = await originalOpen(spec);
    const originalTable = handle.table.bind(handle);
    handle.table = name => {
      const table = originalTable(name);
      const originalDelete = table.deleteMany.bind(table);
      table.deleteMany = async keys => {
        if (db.onDelete) await db.onDelete(spec.name, name, keys);
        return originalDelete(keys);
      };
      return table;
    };
    return handle;
  };
  return db;
}

test('internal receipt reconciliation binds the exact command, including its target and request id', async () => {
  const store = createStore(memory());
  const a = await store.run(create());
  const command = edit(a, 12, 'card');
  const proof = { ...receipt('card'), command };
  assert.equal(await store.run(proof), null);
  const saved = await store.run(command);
  const reordered = Object.fromEntries(Object.entries(command).reverse());
  assert.deepEqual(await store.run({ ...proof, command: reordered }), saved);
  for (const changed of [{ id: randomUUID() }, { requestId: 'wrong' }, { actions: edit(a, 13).actions }]) {
    await assert.rejects(store.run({ ...proof, command: { ...command, ...changed } }), stale);
  }
  await store.run(purge(a.id, 2, 'gone'));
  await assert.rejects(store.run({ ...receipt('gone'), command: { ...command, requestId: 'gone' } }), stale);
  await store.close();
});

test('lifecycle admission reserves one board and command id, permits reads while draining and serializes replays',
  { timeout: 5000 }, async t => {
    const db = memory(), first = createStore(db), second = createStore(db);
    t.after(() => Promise.all([first.close(), second.close()]));
    const a = await first.run(create()), b = await first.run(create(initial(), 'create-b'));
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const command = archive(a.id, 1, true, 'pause');
    let stops = 0;
    const hooks = { beforeWrite: async () => { stops++; entered.resolve(); await resume.promise; } };
    const archiving = first.run(command, undefined, hooks);
    await entered.promise;
    const replay = second.run(command, undefined, hooks);
    try {
      assert.deepEqual(await second.run(latest(a.id)), a);
      await assert.rejects(second.run(edit(a)), stale);
      await assert.rejects(second.run(edit(b, 7, 'pause')), stale);
      assert.equal((await second.run(edit(b))).revision, 2);
    } finally { resume.resolve(); }
    const archived = await archiving;
    assert.deepEqual(await replay, archived);
    await assert.rejects(second.run(purge(a.id, 1, 'stale'), undefined, hooks), stale);
    assert.equal(stops, 1);

    const failed = purge(a.id, archived.revision, 'retry');
    await assert.rejects(first.run(failed, undefined, { beforeWrite: () => { throw Error('stop failed'); } }), /stop failed/);
    assert.equal((await second.run(failed, undefined, hooks)).purged.id, a.id);
    assert.equal(stops, 2);
  });

test('archive and restore publish lifecycle revisions, keep content and freeze content/scenario writes', async () => {
  const db = memory(), store = createStore(db);
  const a = await store.run(create());
  assert.equal(a.archived, false);
  const item = scenario('假设一');
  const saved = (await store.run(save(a, item))).scenarios[0];
  const archived = await store.run(archive(a.id, 1, true, 'archive-1'));
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, 2);
  assert.deepEqual(body(archived), body(a));
  assert.deepEqual((await store.run({ action: 'list' })).map(b => [b.revision, b.archived]), [[2, true]]);
  assert.deepEqual((await store.run({ action: 'history', id: a.id })).map(b => [b.revision, b.archived]),
    [[2, true], [1, false]]);
  assert.deepEqual((await store.run({ ...latest(a.id), revision: 1 })), a);
  assert.equal((await store.run({ ...latest(a.id), revision: 2 })).archived, true);
  // Same request replays the original snapshot; a different request payload is STALE.
  assert.deepEqual(await store.run(archive(a.id, 1, true, 'archive-1')), archived);
  await assert.rejects(store.run(archive(a.id, 1, false, 'archive-1')), stale);
  await assert.rejects(store.run(archive(a.id, 2, 'yes', 'bad-value')), invalid);

  // Archived boards are read-only for every content/scenario write.
  await assert.rejects(store.run(edit(archived)), invalid);
  await assert.rejects(store.run(edit(archived, 7, 'edit-2')), invalid);
  await assert.rejects(store.run({ action: 'restore', id: a.id, expectedRevision: 2, requestId: 'restore-frozen', revision: 1 }), invalid);
  await assert.rejects(store.run(save(archived, { ...item, id: randomUUID(), baselineRevision: 2 })), invalid);
  await assert.rejects(store.run(remove(archived, saved)), invalid);
  assert.deepEqual(await store.run({ action: 'scenarios', id: a.id }), { scenarios: [saved] });
  const diff = await store.run(preview(archived, [{ _id: 'one', ore: 'x', value: 5 }]));
  assert.ok(Array.isArray(diff.changes));
  assert.deepEqual(await store.run(latest(a.id)), archived);

  // A second archive request id publishes the same value as a new revision.
  const archivedAgain = await store.run(archive(a.id, 2, true, 'archive-2'));
  assert.equal(archivedAgain.revision, 3);
  assert.equal(archivedAgain.archived, true);
  assert.deepEqual(body(archivedAgain), body(a));
  // Unarchive is archive value:false; content and scenarios are preserved.
  const unarchived = await store.run(archive(a.id, 3, false, 'unarchive-1'));
  assert.equal(unarchived.archived, false);
  assert.equal(unarchived.revision, 4);
  assert.deepEqual(body(unarchived), body(a));
  assert.deepEqual(await store.run({ action: 'scenarios', id: a.id }), { scenarios: [saved] });
  assert.deepEqual((await store.run({ action: 'history', id: a.id })).map(b => [b.revision, b.archived]),
    [[4, false], [3, true], [2, true], [1, false]]);
  assert.equal((await store.run(edit(unarchived))).revision, 5);

  // Content rollback cannot target an archived revision or run on an archived board.
  const current = await store.run(latest(a.id));
  await assert.rejects(store.run({ action: 'restore', id: a.id, expectedRevision: current.revision,
    requestId: 'restore-archived-target', revision: 2 }), invalid);
  const restored = await store.run({ action: 'restore', id: a.id, expectedRevision: current.revision,
    requestId: 'restore-active-target', revision: 1 });
  assert.equal(restored.archived, false);
  assert.equal(restored.revision, current.revision + 1);
  assert.deepEqual(body(restored), body(a));
  const frozen = await store.run(archive(a.id, restored.revision, true, 'archive-3'));
  await assert.rejects(store.run({ action: 'restore', id: a.id, expectedRevision: frozen.revision,
    requestId: 'restore-while-archived', revision: 1 }), invalid);
});

test('revise is also frozen while archived', async () => {
  const store = createStore(memory());
  const a = await store.run(create());
  const archived = await store.run(archive(a.id, 1, true, 'archive-1'));
  await assert.rejects(store.run({ action: 'revise', id: a.id, expectedRevision: archived.revision,
    requestId: 'revise-frozen', draft: initial() }), invalid);
  await assert.rejects(store.run({ action: 'refresh', id: a.id, expectedRevision: archived.revision,
    requestId: 'refresh-frozen', draft: initial() }), invalid);
  assert.deepEqual(await store.run(latest(a.id)), archived);
});

test('purge works on an active board, removes all revisions and exclusive chunks, keeps shared chunks, whole scenarios and a contentless tombstone receipt', async () => {
  const db = memory(), store = createStore(db);
  const a = await store.run(create());
  const b = await store.run(create(undefined, 'create-b'));
  const itemA = scenario('甲情景');
  await store.run(save(a, itemA));
  const itemB = scenario('乙情景');
  await store.run(save(b, itemB));
  const other = { id: randomUUID(), name: '已删情景', version: 0, baselineRevision: 1,
    deltas: itemA.deltas };
  const doomed = (await store.run(save(a, other))).scenarios.find(s => s.id === other.id);
  await store.run(remove(a, doomed));
  assert.equal(db.experiments.get(a.id).retired.length, 1);
  assert.equal(db.experiments.get(b.id).scenarios.length, 1);

  const entries = db.manifests.get('owner').entries;
  const refsA = new Set(entries.filter(e => e.id === a.id).flatMap(e => e.refs));
  const refsB = new Set(entries.filter(e => e.id === b.id).flatMap(e => e.refs));
  const shared = [...refsA].filter(id => refsB.has(id));
  assert.ok(shared.length > 0, 'identical drafts share content chunks');

  // An active board can be purged directly; confirmation is mandatory.
  await assert.rejects(store.run(purge(a.id, 1, 'purge-noconfirm', false)), denied);
  await assert.rejects(store.run(purge(a.id, 2, 'purge-stale')), stale);
  const removed = await store.run(purge(a.id, 1, 'purge-a'));
  assert.deepEqual(Object.keys(removed), ['purged']);
  assert.deepEqual(Object.keys(removed.purged).sort(), ['id', 'revision', 'updatedAt']);
  assert.equal(removed.purged.id, a.id);
  assert.equal(removed.purged.revision, 1);
  assert.ok(Number.isSafeInteger(removed.purged.updatedAt));
  await assert.rejects(store.run(latest(a.id)), notFound);
  await assert.rejects(store.run({ action: 'history', id: a.id }), notFound);
  await assert.rejects(store.run({ action: 'scenarios', id: a.id }), notFound);
  assert.deepEqual((await store.run({ action: 'list' })).map(x => x.id), [b.id]);
  for (const id of refsB) assert.ok(db.chunks.has(id), 'other board chunks remain readable');
  for (const id of refsA) if (!refsB.has(id)) assert.equal(db.chunks.has(id), false, 'exclusive chunks are deleted');
  assert.equal(db.chunks.has(shared[0]), true);
  assert.deepEqual((await store.run(latest(b.id))).data, b.data);
  assert.equal(db.experiments.has(a.id), false);
  assert.equal(db.experiments.get(b.id).scenarios[0].id, itemB.id);

  // Receipt is read-only, contentless and reports cleanup completion.
  const rc = await store.run(receipt('purge-a'));
  assert.deepEqual(rc, { board: null, purged: removed.purged, cleanup: 'done' });
  const text = JSON.stringify(rc);
  assert.equal(text.includes('报价'), false);
  assert.equal(text.includes('prices.xlsx'), false);
  assert.equal(text.includes('原始净收益'), false);

  // requestId is unique across live entries and purge tombstones.
  await assert.rejects(store.run(create(initial(), 'purge-a')), stale);
  await assert.rejects(store.run({ ...edit(b, 6, 'purge-a') }), stale);
  await assert.rejects(store.run(purge(b.id, 1, 'purge-a')), stale);
  await assert.rejects(store.run(archive(b.id, 1, true, 'purge-a')), stale);
  // Replaying the exact purge request is idempotent.
  assert.deepEqual(await store.run(purge(a.id, 1, 'purge-a')), removed);
  await assert.rejects(store.run(purge(a.id, 1, 'purge-new')), notFound);
  await assert.rejects(store.run(archive(a.id, 1, true, 'archive-new')), notFound);
  assert.equal(db.experiments.has(a.id), false);
  // A fresh request can still purge the remaining active board.
  const second = await store.run(purge(b.id, 1, 'purge-b'));
  assert.equal(second.purged.id, b.id);
  assert.deepEqual(await store.run({ action: 'list' }), []);
  assert.equal(db.chunks.size, 0);
  assert.equal(db.experiments.size, 0);
  const head = db.manifests.get('owner');
  assert.equal(head.entries.length, 0);
  assert.equal(head.purges.length, 2);
  assert.equal(head.garbage, undefined);
});

test('a failed first manifest put leaves the target complete; a failed cleanup or clear put stays logically deleted and is finished by retry', async () => {
  // Before the first manifest put: nothing changed, no tombstone, full target.
  {
    const db = instrument(memory()), store = createStore(db);
    const a = await store.run(create());
    await store.run(save(a, scenario('保留')));
    const before = structuredClone(db.manifests.get('owner'));
    db.before = (table, key, value) => {
      if (table === 'manifests' && value.garbage) throw Error('before first put');
    };
    await assert.rejects(store.run(purge(a.id, 1, 'purge-before')), uncertain);
    delete db.before;
    assert.deepEqual(db.manifests.get('owner'), before);
    assert.deepEqual(await store.run(latest(a.id)), a);
    assert.equal(await store.run(receipt('purge-before')), null);
    assert.equal(db.experiments.has(a.id), true);
    const later = await store.run(purge(a.id, 1, 'purge-before-retry'));
    assert.equal(later.purged.id, a.id);
    assert.deepEqual(await store.run({ action: 'list' }), []);
  }
  // After the first manifest put throws: logical deletion is durable and cleanup is pending.
  {
    const db = instrument(memory()), store = createStore(db);
    const a = await store.run(create());
    await store.run(save(a, scenario('待清理')));
    const refs = db.manifests.get('owner').entries[0].refs;
    db.after = (table, key, value) => {
      if (table === 'manifests' && value.garbage) throw Error('after first put');
    };
    await assert.rejects(store.run(purge(a.id, 1, 'purge-after')), uncertain);
    delete db.after;
    await assert.rejects(store.run(latest(a.id)), notFound);
    await assert.rejects(store.run({ action: 'history', id: a.id }), notFound);
    const pending = await store.run(receipt('purge-after'));
    assert.equal(pending.board, null);
    assert.equal(pending.purged.id, a.id);
    assert.equal(pending.cleanup, 'pending');
    // Receipt never triggers GC.
    const chunkCount = db.chunks.size, experiments = db.experiments.size;
    await store.run(receipt('purge-after'));
    assert.equal(db.chunks.size, chunkCount);
    assert.equal(db.experiments.size, experiments);
    assert.ok(db.chunks.size > 0 && db.experiments.has(a.id));
    // The same purge request retries through recovery and finishes cleanup.
    const again = await store.run(purge(a.id, 1, 'purge-after'));
    assert.deepEqual(again.purged, pending.purged);
    assert.equal(db.experiments.has(a.id), false);
    for (const id of refs) assert.equal(db.chunks.has(id), false);
    const head = db.manifests.get('owner');
    assert.equal(head.entries.some(entry => entry.id === a.id), false);
    assert.equal(head.garbage, undefined);
    assert.equal((await store.run(receipt('purge-after'))).cleanup, 'done');
    // A later publish (including staging new chunks) preserves tombstones.
    const c = await store.run(create(initial(), 'create-c'));
    const c2 = await store.run({ ...edit(c, 9, 'edit-c') });
    assert.equal(c2.data.prices[0].value, 9);
    assert.equal((await store.run(receipt('purge-after'))).cleanup, 'done');
    assert.ok(db.manifests.get('owner').purges.some(item => item.requestId === 'purge-after'));
    assert.deepEqual((await store.run({ action: 'list' })).map(board => board.id), [c.id]);
  }
  // Chunk cleanup failure before scenario deletion: retry finishes both.
  {
    const db = instrument(memory()), store = createStore(db);
    const a = await store.run(create());
    await store.run(save(a, scenario('清理失败')));
    const refs = db.manifests.get('owner').entries[0].refs;
    db.onDelete = (spec, table) => {
      if (spec === 'dshome_studio_pages' && table === 'chunks') throw Error('chunk cleanup');
    };
    await assert.rejects(store.run(purge(a.id, 1, 'purge-chunks')), uncertain);
    delete db.onDelete;
    await assert.rejects(store.run(latest(a.id)), notFound);
    assert.equal((await store.run(receipt('purge-chunks'))).cleanup, 'pending');
    assert.equal(db.experiments.has(a.id), true, 'scenario document waits for a successful retry');
    const retried = await store.run(purge(a.id, 1, 'purge-chunks'));
    assert.equal(retried.purged.id, a.id);
    assert.equal(db.experiments.has(a.id), false);
    for (const id of refs) assert.equal(db.chunks.has(id), false);
    assert.equal((await store.run(receipt('purge-chunks'))).cleanup, 'done');
    assert.deepEqual(await store.run({ action: 'list' }), []);
  }
  // Scenario document cleanup failure after chunks were already removed: a later write recovers.
  {
    const db = instrument(memory()), store = createStore(db);
    const a = await store.run(create());
    await store.run(save(a, scenario('情景清理失败')));
    db.onDelete = spec => { if (spec === 'dshome_studio_scenarios') throw Error('scenario cleanup'); };
    await assert.rejects(store.run(purge(a.id, 1, 'purge-scenes')), uncertain);
    delete db.onDelete;
    assert.equal(db.experiments.has(a.id), true);
    assert.equal((await store.run(receipt('purge-scenes'))).cleanup, 'pending');
    await assert.rejects(store.run(latest(a.id)), notFound);
    const other = await store.run(create(undefined, 'create-other'));
    assert.notEqual(other.id, a.id);
    assert.equal(db.experiments.has(a.id), false);
    assert.equal((await store.run(receipt('purge-scenes'))).cleanup, 'done');
    assert.deepEqual((await store.run({ action: 'list' })).map(b => b.id), [other.id]);
  }
  // Clearing manifest (put #2) failure leaves the tombstone with pending garbage.
  {
    const db = instrument(memory()), store = createStore(db);
    const a = await store.run(create());
    await store.run(save(a, scenario('清尾失败')));
    db.before = (table, key, value) => {
      if (table === 'manifests' && value.purges?.length && !value.garbage) throw Error('clear put');
    };
    await assert.rejects(store.run(purge(a.id, 1, 'purge-clear')), uncertain);
    delete db.before;
    assert.equal(db.manifests.get('owner').entries.length, 0);
    assert.ok(db.manifests.get('owner').garbage.entries.length > 0);
    assert.equal((await store.run(receipt('purge-clear'))).cleanup, 'pending');
    const retried = await store.run(purge(a.id, 1, 'purge-clear'));
    assert.equal(retried.purged.id, a.id);
    assert.equal(db.manifests.get('owner').garbage, undefined);
    assert.equal(db.experiments.has(a.id), false);
    assert.equal((await store.run(receipt('purge-clear'))).cleanup, 'done');
    assert.deepEqual(await store.run({ action: 'list' }), []);
  }
});

test('silently ignored storage mutations cannot destroy a live board or acknowledge unfinished cleanup', async () => {
  for (const name of ['manifests', 'chunks', 'experiments']) {
    const db = memory(), store = createStore(db);
    const board = await store.run(create());
    await store.run(save(board, scenario('saved')));
    const command = purge(board.id, 1, 'remove');
    const method = name === 'manifests' ? 'set' : 'delete';
    db[name][method] = () => false;
    await assert.rejects(store.run(command), uncertain);
    delete db[name][method];
    const proof = await store.run(receipt(command.requestId));
    if (name === 'manifests') {
      assert.equal(proof, null);
      assert.deepEqual(await store.run(latest(board.id)), board);
    } else assert.equal(proof.cleanup, 'pending');
    await store.run(command);
    assert.equal((await store.run(receipt(command.requestId))).cleanup, 'done');
    assert.equal(db.chunks.size + db.experiments.size, 0);
    await store.close();
  }
});

test('a legacy manifest and legacy chunks without archived/purges/garbage stay readable and can be archived', async () => {
  const db = memory(), store = createStore(db);
  const a = await store.run(create());
  await store.close();
  // Strip `archived` from the persisted board content and manifest entry as an
  // older Studio version would have written it.
  const head = db.manifests.get('owner');
  const entry = head.entries[0];
  const refs = entry.refs.map(id => {
    const text = Buffer.from(db.chunks.get(id), 'base64').toString('utf8');
    if (!text.includes('"archived":false')) return id;
    const next = text.replace(',"archived":false', '').replace('"archived":false,', '');
    assert.notEqual(next, text);
    const value = Buffer.from(next, 'utf8').toString('base64');
    const nextId = digest(value);
    db.chunks.delete(id);
    db.chunks.set(nextId, value);
    return nextId;
  });
  const legacyEntry = { ...entry, refs };
  delete legacyEntry.archived;
  db.manifests.set('owner', { entries: [legacyEntry] });

  const reopened = createStore(db);
  assert.deepEqual((await reopened.run({ action: 'list' })).map(b => [b.revision, b.archived]), [[1, false]]);
  const legacy = await reopened.run(latest(a.id));
  assert.equal(legacy.archived, false);
  assert.deepEqual(body(legacy), body(a));
  assert.deepEqual((await reopened.run({ action: 'history', id: a.id })).map(b => b.archived), [false]);
  const archived = await reopened.run(archive(a.id, 1, true, 'legacy-archive'));
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, 2);
  const stored = db.manifests.get('owner');
  assert.equal(stored.purges, undefined);
  assert.equal(stored.garbage, undefined);
  assert.deepEqual(stored.entries.map(e => e.archived), [undefined, true]);
  assert.equal((await reopened.run(latest(a.id))).archived, true);
});

test('a legacy manifest without pending supports read and write, including on an empty store', async () => {
  const empty = memory();
  empty.manifests.set('owner', { entries: [] });
  const fresh = createStore(empty);
  assert.deepEqual(await fresh.run({ action: 'list' }), []);
  const a = await fresh.run(create());
  assert.equal(a.archived, false);
  const stored = empty.manifests.get('owner');
  assert.deepEqual(stored.pending, []);
  const reopened = createStore(empty);
  assert.equal((await reopened.run(latest(a.id))).id, a.id);
  const archived = await reopened.run(archive(a.id, 1, true, 'legacy-empty-archive'));
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, 2);
  assert.deepEqual((await reopened.run({ action: 'list' })).map(b => [b.revision, b.archived]), [[2, true]]);
});

test('scenario-domain failures keep cleanup markers without blocking unrelated writes; recovery clears the whole key', async () => {
  const db = instrument(memory()), store = createStore(db);
  const a = await store.run(create());
  assert.equal(db.experiments.has(a.id), false);
  db.onOpen = spec => { if (spec.name === 'dshome_studio_scenarios') throw Error('scenario unavailable'); };
  await assert.rejects(store.run(purge(a.id, 1, 'purge-no-scenarios')), uncertain);
  // The logical delete committed and chunks were reclaimed; both garbage
  // markers may remain until the next write normalizes the manifest.
  await assert.rejects(store.run(latest(a.id)), notFound);
  await assert.rejects(store.run({ action: 'history', id: a.id }), notFound);
  let head = db.manifests.get('owner');
  assert.equal(head.entries.length, 0);
  assert.deepEqual(head.garbage.scenarios, [a.id]);
  assert.equal(head.garbage.entries.length, 1);
  for (const ref of head.garbage.entries[0].refs) assert.equal(db.chunks.has(ref), false);
  assert.equal((await store.run(receipt('purge-no-scenarios'))).cleanup, 'pending');
  assert.equal(db.experiments.has(a.id), false);

  // While the optional domain is still unreachable, create and edit succeed.
  const b = await store.run(create(undefined, 'create-after-scenario-fail'));
  const edited = await store.run(edit(b, 7, 'edit-after-scenario-fail'));
  assert.equal(edited.data.prices[0].value, 7);
  assert.equal((await store.run(latest(b.id))).data.prices[0].value, 7);
  head = db.manifests.get('owner');
  assert.deepEqual(head.garbage.scenarios, [a.id]);
  assert.equal(head.garbage.entries.length, 0);
  const purgeMarker = head.purges.find(item => item.requestId === 'purge-no-scenarios');
  assert.equal(purgeMarker.revision, 1);
  assert.equal((await store.run(receipt('purge-no-scenarios'))).cleanup, 'pending');
  await assert.rejects(store.run(latest(a.id)), notFound);

  // Once the scenario domain recovers, the next write clears the marker.
  delete db.onOpen;
  const c = await store.run(create(undefined, 'create-after-scenario-recover'));
  head = db.manifests.get('owner');
  assert.equal(head.garbage, undefined);
  assert.equal(db.experiments.has(a.id), false);
  assert.equal((await store.run(receipt('purge-no-scenarios'))).cleanup, 'done');
  assert.deepEqual((await store.run({ action: 'list' })).map(x => x.id).sort(), [b.id, c.id].sort());
  assert.equal((await store.run(latest(b.id))).data.prices[0].value, 7);
  assert.equal((await store.run(latest(c.id))).id, c.id);
});

test('a board with scenarios whose scenario domain fails during purge stays logically deleted and retry removes the whole document', async () => {
  const db = instrument(memory()), store = createStore(db);
  const a = await store.run(create());
  await store.run(save(a, scenario('待清理情景')));
  const other = await store.run(create(undefined, 'other-board'));
  await store.run(save(other, scenario('保留情景')));
  assert.equal(db.experiments.has(a.id), true);
  db.onOpen = spec => { if (spec.name === 'dshome_studio_scenarios') throw Error('scenario unavailable'); };
  await assert.rejects(store.run(purge(a.id, 1, 'purge-scenarios')), uncertain);
  delete db.onOpen;
  await assert.rejects(store.run(latest(a.id)), notFound);
  assert.equal(db.experiments.has(a.id), true, 'the scenario document waits for the optional domain');
  const pending = await store.run(receipt('purge-scenarios'));
  assert.equal(pending.cleanup, 'pending');
  assert.equal(pending.purged.id, a.id);
  // Retrying the exact purge request finishes the scenario document and clear.
  const retried = await store.run(purge(a.id, 1, 'purge-scenarios'));
  assert.deepEqual(retried.purged, pending.purged);
  assert.equal(db.experiments.has(a.id), false);
  assert.equal(db.experiments.has(other.id), true);
  assert.equal(db.experiments.get(other.id).scenarios.length, 1);
  assert.equal(db.manifests.get('owner').garbage, undefined);
  assert.equal((await store.run(receipt('purge-scenarios'))).cleanup, 'done');
  assert.deepEqual((await store.run({ action: 'list' })).map(x => x.id), [other.id]);
});
