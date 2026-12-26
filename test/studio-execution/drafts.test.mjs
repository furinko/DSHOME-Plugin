import test from 'node:test';
import assert from 'node:assert/strict';
import {
  writeDraftRevision, readDraftSlice, makeDraftBlob, validateDraftBlob, sha256Hex,
  referencedDraftShas, orphanDraftShas, garbageCollectDrafts,
} from '../../src/dshome/platform/studio/execution/drafts.mjs';
import { validateTask } from '../../src/dshome/platform/studio/execution/ledger.mjs';
import { DRAFT_LABEL, EXECUTION_LIMITS } from '../../src/dshome/platform/studio/execution/contract.mjs';
import { NOW, memoryStorage, makeTask } from './fixtures.mjs';

function writer() {
  let tick = 0, serial = 0;
  return {
    now: () => NOW + ++tick,
    newId: () => `draft-${String(++serial).padStart(4, '0')}`,
  };
}

const write = (task, storage, input, deps = {}) => writeDraftRevision(task, input, {
  storage, runId: 'run-1', ...writer(), ...deps,
});

test('create writes an immutable content-addressed blob and returns a labelled ledger revision', async () => {
  const storage = memoryStorage();
  const original = makeTask();
  const before = JSON.stringify(original);
  const result = await write(original, storage, {
    action: 'create', draftId: 'draft-0001', kind: 'markdown', title: '审阅报告', text: '# 合成报告\n内容。',
  }, { now: () => NOW, newId: () => { throw Error('explicit draftId must be used'); } });
  assert.equal(JSON.stringify(original), before);
  assert.equal(result.result.ok, true);
  assert.equal(result.result.draftId, 'draft-0001');
  assert.equal(result.result.revision, 1);
  assert.equal(result.result.chars, '# 合成报告\n内容。'.length);
  assert.equal(result.task.drafts.length, 1);
  const draft = result.task.drafts[0];
  assert.equal(draft.label, DRAFT_LABEL);
  assert.equal(draft.title, '审阅报告');
  assert.equal(draft.kind, 'markdown');
  assert.equal(draft.currentRevision, 1);
  assert.deepEqual({ ...draft.revisions[0] }, {
    revision: 1, sha256: sha256Hex('# 合成报告\n内容。'), chars: '# 合成报告\n内容。'.length,
    createdAt: NOW, runId: 'run-1', roleKey: 'contract_reviewer', model: 'model-a', provider: 'fixture',
  });
  const blob = await storage.get(draft.revisions[0].sha256);
  assert.equal(blob.content, '# 合成报告\n内容。');
  assert.equal(blob.bytes, Buffer.byteLength('# 合成报告\n内容。', 'utf8'));
  validateDraftBlob(blob);
  assert.doesNotThrow(() => validateTask(result.task));
  assert.throws(() => validateDraftBlob({ ...blob, content: blob.content + 'x' }), { code: 'UNAVAILABLE' });
  assert.throws(() => validateDraftBlob({ ...blob, bytes: blob.bytes + 1 }), { code: 'UNAVAILABLE' });
});

test('append/replace create immutable revisions, require expectedRevision and reject stale writes', async () => {
  const storage = memoryStorage();
  let task = makeTask();
  const c = await write(task, storage, { action: 'create', draftId: 'draft-1', kind: 'text', title: '草稿', text: '第一段' }, { now: () => NOW + 1 });
  task = c.task;
  const firstSha = c.result.sha256;
  const a = await write(task, storage, { action: 'append', draftId: 'draft-1', expectedRevision: 1, text: ' 第二段' }, { now: () => NOW + 2 });
  task = a.task;
  assert.equal(a.result.revision, 2);
  assert.equal(a.result.chars, '第一段 第二段'.length);
  assert.equal(task.drafts[0].label, DRAFT_LABEL);
  assert.equal(task.drafts[0].revisions.length, 2);
  assert.equal(task.drafts[0].revisions[0].sha256, firstSha);
  assert.equal((await storage.get(firstSha)).content, '第一段', 'old blob is retained for audit');
  assert.equal((await storage.get(a.result.sha256)).content, '第一段 第二段');
  const r = await write(task, storage, { action: 'replace', draftId: 'draft-1', expectedRevision: 2, title: '改名草稿', text: '完全替换' }, { now: () => NOW + 3 });
  task = r.task;
  assert.equal(r.result.revision, 3);
  assert.equal(task.drafts[0].title, '改名草稿');
  assert.equal((await storage.get(r.result.sha256)).content, '完全替换');
  assert.equal((await storage.get(a.result.sha256)).content, '第一段 第二段');
  assert.equal(task.drafts[0].revisions.length, 3);
  const snapshot = JSON.stringify(task), keys = [...storage.map.keys()];
  for (const input of [
    { action: 'append', draftId: 'draft-1', expectedRevision: 2, text: 'x' },
    { action: 'replace', draftId: 'draft-1', expectedRevision: 1, text: 'x' },
    { action: 'append', draftId: 'draft-1', text: 'x' },
    { action: 'replace', draftId: 'draft-1', text: 'x' },
    { action: 'append', draftId: 'missing', expectedRevision: 1, text: 'x' },
    { action: 'replace', draftId: 'missing', expectedRevision: 1, text: 'x' },
    { action: 'create', draftId: 'draft-1', text: 'duplicate' },
    { action: 'create', expectedRevision: 1, text: 'bad' },
    { action: 'create', draftId: 'draft-2', kind: 'exe', text: 'bad' },
    { action: 'create', draftId: 'draft-2', title: 'bad\ntitle', text: 'bad' },
    { action: 'create', draftId: 'bad id', text: 'bad' },
    { action: 'delete', draftId: 'draft-1' },
    { action: 'create', draftId: 'draft-2', text: 42 },
  ]) {
    await assert.rejects(write(task, storage, input), error => ['STALE', 'INVALID', 'DUPLICATE', 'REFERENCE'].includes(error.code), JSON.stringify(input));
  }
  assert.equal(JSON.stringify(task), snapshot);
  assert.deepEqual([...storage.map.keys()], keys);
});

test('draft writes are limited by call text, per-draft chars, draft count, revision count and task total', async () => {
  const storage = memoryStorage();
  let task = makeTask();
  await assert.rejects(write(task, storage, { action: 'create', draftId: 'too-big', text: 'x'.repeat(64001) }), { code: 'LIMIT' });
  assert.equal(storage.map.size, 0);

  const counter = { n: 0 };
  let revTask = makeTask();
  const nid = () => `draft-${++counter.n}`;
  revTask = (await write(revTask, storage, { action: 'create', draftId: 'rev-1', text: 'a' }, { now: () => NOW })).task;
  for (let i = 2; i <= 8; i++) {
    revTask = (await write(revTask, storage, { action: 'append', draftId: 'rev-1', expectedRevision: i - 1, text: 'b' }, { now: () => NOW + i })).task;
  }
  assert.equal(revTask.drafts[0].revisions.length, EXECUTION_LIMITS.draftRevisionsPerDraft);
  const beforePut = storage.map.size;
  await assert.rejects(write(revTask, storage, { action: 'append', draftId: 'rev-1', expectedRevision: 8, text: 'c' }), { code: 'CAPACITY' });
  assert.equal(storage.map.size, beforePut, 'failed quota checks never put a blob');

  let many = makeTask();
  for (let i = 1; i <= 8; i++) {
    many = (await write(many, storage, { action: 'create', draftId: `many-${i}`, text: `d${i}` }, { now: () => NOW + i })).task;
  }
  assert.equal(many.drafts.length, 8);
  const beforeMany = storage.map.size;
  await assert.rejects(write(many, storage, { action: 'create', draftId: 'many-9', text: 'd9' }), { code: 'CAPACITY' });
  assert.equal(storage.map.size, beforeMany);

  let long = makeTask();
  long = (await write(long, storage, { action: 'create', draftId: 'long-1', text: 'x'.repeat(60000) }, { now: () => NOW })).task;
  for (let i = 2; i <= 4; i++) {
    long = (await write(long, storage, { action: 'append', draftId: 'long-1', expectedRevision: i - 1, text: 'x'.repeat(60000) }, { now: () => NOW + i })).task;
  }
  assert.equal(long.drafts[0].currentRevision, 4);
  assert.equal(long.drafts[0].revisions.reduce((sum, revision) => sum + revision.chars, 0), 600000);
  const beforeLong = storage.map.size;
  await assert.rejects(write(long, storage, { action: 'append', draftId: 'long-1', expectedRevision: 4, text: 'x'.repeat(30000) }), { code: 'LIMIT' });
  assert.equal(storage.map.size, beforeLong, 'single-draft overflow does not write a blob');

  // The task total counts every retained revision blob. One 4-revision draft
  // already holds 60k+120k+180k+240k = 600,000 chars.
  let total = makeTask();
  total = (await write(total, storage, { action: 'create', draftId: 'total-1', text: 'x'.repeat(60000) }, { now: () => NOW + 1 })).task;
  for (let r = 2; r <= 4; r++) {
    total = (await write(total, storage, { action: 'append', draftId: 'total-1', expectedRevision: r - 1, text: 'x'.repeat(60000) }, { now: () => NOW + 10 + r })).task;
  }
  total = (await write(total, storage, { action: 'create', draftId: 'total-2', text: 'x'.repeat(60000) }, { now: () => NOW + 30 })).task;
  total = (await write(total, storage, { action: 'append', draftId: 'total-2', expectedRevision: 1, text: 'x'.repeat(60000) }, { now: () => NOW + 31 })).task;
  total = (await write(total, storage, { action: 'append', draftId: 'total-2', expectedRevision: 2, text: 'x'.repeat(60000) }, { now: () => NOW + 32 })).task;
  assert.equal(total.drafts.reduce((sum, draft) => sum + draft.revisions.reduce((n, revision) => n + revision.chars, 0), 0), 960000);
  const beforeTotal = storage.map.size;
  await assert.rejects(write(total, storage, { action: 'append', draftId: 'total-2', expectedRevision: 3, text: 'x'.repeat(60000) }), { code: 'LIMIT' });
  assert.equal(storage.map.size, beforeTotal, 'task-total overflow writes no blob');
});

test('draft storage failures and tampering fail closed without a new ledger revision', async () => {
  const task = makeTask();
  const failing = { async get() { return undefined; }, async put() { throw Object.assign(new Error('disk'), { code: 'UNAVAILABLE' }); } };
  await assert.rejects(write(task, failing, { action: 'create', draftId: 'd1', text: 'x' }), { code: 'UNAVAILABLE' });
  assert.equal(task.drafts.length, 0);
  const storage = memoryStorage();
  let current = (await write(task, storage, { action: 'create', draftId: 'd1', text: 'abc' }, { now: () => NOW })).task;
  const sha = current.drafts[0].revisions[0].sha256;
  const blob = storage.map.get(sha);
  storage.map.set(sha, { ...blob, content: 'abcd' });
  await assert.rejects(write(current, storage, { action: 'append', draftId: 'd1', expectedRevision: 1, text: 'z' }), { code: 'UNAVAILABLE' });
  assert.equal(current.drafts[0].revisions.length, 1);
});

test('draft_read paginates a pinned revision and refuses invalid ranges', async () => {
  const storage = memoryStorage();
  const content = '0123456789'.repeat(5);
  let task = (await write(makeTask(), storage, { action: 'create', draftId: 'd1', title: '分页', text: content }, { now: () => NOW })).task;
  task = (await write(task, storage, { action: 'append', draftId: 'd1', expectedRevision: 1, text: 'TAIL' }, { now: () => NOW + 1 })).task;
  const first = await readDraftSlice(task, storage, { draftId: 'd1', limit: 4 });
  assert.deepEqual(first, {
    ok: true, draftId: 'd1', revision: 2, sha256: task.drafts[0].revisions[1].sha256, chars: 54,
    offset: 0, text: '0123', nextOffset: 4,
  });
  const old = await readDraftSlice(task, storage, { draftId: 'd1', revision: 1, offset: 48, limit: 10 });
  assert.equal(old.text, '89');
  assert.equal(Object.hasOwn(old, 'nextOffset'), false);
  const tail = await readDraftSlice(task, storage, { draftId: 'd1', offset: 50, limit: 10 });
  assert.equal(tail.text, 'TAIL');
  for (const input of [
    { draftId: 'missing' }, { draftId: 'd1', revision: 99 }, { draftId: 'd1', offset: -1 },
    { draftId: 'd1', limit: 0 }, { draftId: 'd1', limit: EXECUTION_LIMITS.draftReadPageChars + 1 },
  ]) {
    await assert.rejects(readDraftSlice(task, storage, input), error => ['INVALID', 'REFERENCE'].includes(error.code), JSON.stringify(input));
  }
});

test('content-addressed blobs dedupe identical text; orphan GC deletes only unreferenced blobs', async () => {
  const storage = memoryStorage();
  let task1 = makeTask({ id: 'task-1' });
  task1 = (await write(task1, storage, { action: 'create', draftId: 'd1', text: '共同内容' }, { now: () => NOW })).task;
  const sharedSha = task1.drafts[0].revisions[0].sha256;
  const old = await write(task1, storage, { action: 'append', draftId: 'd1', expectedRevision: 1, text: '旧修订专属' }, { now: () => NOW + 1 });
  task1 = old.task;
  const uniqueSha = old.result.sha256;
  const task2 = makeTask({ id: 'task-2', runs: [makeRunFor('task-2')] });
  let second = (await write(task2, storage, { action: 'create', draftId: 'd2', text: '共同内容' }, { now: () => NOW + 2 })).task;
  assert.equal(second.drafts[0].revisions[0].sha256, sharedSha, 'same content reuses the same sha256');
  const orphan = makeDraftBlob('无人引用的孤儿', { title: '孤儿', createdAt: NOW });
  storage.map.set(orphan.sha256, orphan);

  const ledger1 = { tasks: [task1] };
  const ledger2 = { tasks: [second] };
  const referenced = referencedDraftShas([ledger1, ledger2]);
  assert.ok(referenced.has(sharedSha));
  assert.ok(referenced.has(uniqueSha));
  assert.equal(referenced.has(orphan.sha256), false);
  assert.deepEqual(orphanDraftShas({ referenced, candidates: [orphan.sha256, sharedSha, uniqueSha, orphan.sha256] }),
    [orphan.sha256]);
  const blobs = {
    listBlobKeys: () => [...storage.map.keys()],
    deleteBlobs: keys => keys.forEach(key => storage.map.delete(key)),
  };
  const deleted = await garbageCollectDrafts({ storage: blobs, ledgers: [ledger1, ledger2] });
  assert.deepEqual(deleted, [orphan.sha256]);
  assert.equal(storage.map.has(sharedSha), true);
  assert.equal(storage.map.has(uniqueSha), true);
  assert.equal(storage.map.has(orphan.sha256), false);

  // Purge of board one alone must keep the shared blob still referenced by board two.
  const deletedOne = await garbageCollectDrafts({ storage: blobs, ledgers: [ledger2] });
  assert.deepEqual(deletedOne, [uniqueSha]);
  assert.equal(storage.map.has(sharedSha), true);
  assert.equal(storage.map.has(uniqueSha), false);
});

function makeRunFor(taskId) {
  return {
    id: 'run-1', taskId, attempt: 1, provider: 'fixture', model: 'model-a', status: 'running',
    baseRevision: 1, maxSteps: 16, maxCalls: 32, maxTokens: 80000, timeoutMs: 180000,
    startedAt: 1000, calls: 0, steps: [], usage: { available: false, calls: 0, unavailableCalls: 0, totals: {} },
  };
}

test('proposal open references are counted by GC, closed proposals are not', () => {
  const sha = 'a'.repeat(64), b = 'b'.repeat(64);
  const ledger = { tasks: [{
    drafts: [],
    proposals: [
      { status: 'pending', draftRefs: [{ sha256: sha }] },
      { status: 'rejected', draftRefs: [{ sha256: b }] },
    ],
  }] };
  const referenced = referencedDraftShas(ledger);
  assert.equal(referenced.has(sha), true);
  assert.equal(referenced.has(b), false);
});

test('empty append text is rejected without creating a revision or a blob', async () => {
  const task = makeTask();
  const storage = memoryStorage();
  const created = await write(task, storage, { action: 'create', draftId: 'd1', text: '第一段' });
  const before = await storage.list();
  await assert.rejects(write(created.task, storage, {
    action: 'append', draftId: 'd1', expectedRevision: 1, text: '',
  }), { code: 'INVALID' });
  assert.deepEqual(await storage.list(), before);
  assert.equal(created.task.drafts[0].revisions.length, 1);
});
