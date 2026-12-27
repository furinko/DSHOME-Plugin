import assert from 'node:assert/strict';
import test from 'node:test';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { parse, STUDIO_REQUESTS } from '../../src/dshome/platform/studio/host/requests.mjs';
import { STUDIO_WRITE_ACTIONS } from '../../src/dshome/platform/studio/store/resolve.mjs';
import { isStudioWrite } from '../../src/dshome/platform/wire.mjs';
import { memory } from '../studio-store/fixtures.mjs';

const def = { version: 3, name: '制表', tables: [], views: [] };
const draft = { definition: def, data: {} };
const board = { ...draft, base: {}, id: 'board-1', revision: 1, archived: false, project: '',
  bindings: {}, evidence: [], assumptions: [], checks: [], warnings: [], updatedAt: 1 };
const base = { id: board.id, expectedRevision: 1, requestId: 'r1' };
const busyMessage = '该工作台有进行中的制作草案，请先停止或确认后再归档/删除。';
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

function makeHost(t, run, extra = {}) {
  const calls = [];
  const store = { close() {}, run: async (r, can) => { calls.push(r); assert.ok(can()); return run(r, can); } };
  const host = createController({ store, evaluate() {}, prepareRevision: (_board, proposed) => proposed,
    authorizeModel() {}, loadLegacy: async () => ({ revision: 1 }),
    previewUpgrade: () => draft, composeDefinitions: () => def, importPackage: () => def,
    async make() { return { kind: 'draft', draft }; }, ...extra });
  t.after(() => host.dispose());
  const peer = new AbortController();
  const call = (r, signal = undefined, identity = peer.signal, owner = () => true) => host.run(r, signal, identity, owner);
  return { host, call, calls };
}
function stateful(t, initial = board) {
  let current = initial, purged;
  return makeHost(t, async r => {
    if (r.action === 'get') {
      if (!current) throw Object.assign(Error('missing'), { code: 'NOT_FOUND' });
      return current;
    }
    if (r.action === 'receipt') return purged && r.requestId === purged.requestId
      ? { board: null, purged: purged.result.purged, cleanup: 'done' } : null;
    if (r.action === 'archive') {
      current = { ...current, archived: r.value, revision: current.revision + 1 };
      return current;
    }
    if (r.action === 'purge') {
      purged = { requestId: r.requestId, result: { purged: { id: r.id, revision: r.expectedRevision, updatedAt: 99 } } };
      current = null;
      return purged.result;
    }
    throw Object.assign(Error('unexpected'), { code: 'INVALID' });
  });
}

test('request whitelist accepts archive/purge with strict fields and boolean value/confirm', () => {
  assert.deepEqual(parse({ action: 'archive', ...base, value: true }), { action: 'archive', ...base, value: true });
  assert.deepEqual(parse({ action: 'archive', ...base, value: false }), { action: 'archive', ...base, value: false });
  assert.deepEqual(parse({ action: 'purge', ...base, confirm: true }), { action: 'purge', ...base, confirm: true });
  for (const bad of [
    { action: 'archive', ...base },
    { action: 'archive', ...base, value: 'true' },
    { action: 'archive', ...base, value: true, extra: 1 },
    { action: 'archive', ...base, value: true, confirm: true },
    { action: 'purge', ...base },
    { action: 'purge', ...base, confirm: 'true' },
    { action: 'purge', ...base, confirm: true, value: false },
    { action: 'purge', ...base, confirm: false },
    { action: 'purge', id: board.id, requestId: 'r1', confirm: true },
  ]) assert.throws(() => parse(bad), e => ['INVALID', 'DENIED'].includes(e.code));
});

test('controller dispatches archive/purge and receipt purged shape; archive/purge are uncertain writes', async t => {
  let ownerValid = true, mode = 'board', receiptValue;
  const { call, calls } = makeHost(t, async r => {
    if (r.action === 'archive') {
      if (mode === 'uncertain') ownerValid = false;
      return { ...board, archived: r.value, revision: 2 };
    }
    if (r.action === 'purge') {
      if (mode === 'uncertain') ownerValid = false;
      return { purged: { id: board.id, revision: 1, updatedAt: 7 } };
    }
    if (r.action === 'receipt') return receiptValue;
    throw Error('unexpected');
  });
  const archived = await call({ action: 'archive', ...base, value: true });
  assert.equal(archived.archived, true);
  const purged = await call({ action: 'purge', ...base, confirm: true });
  assert.deepEqual(purged, { purged: { id: board.id, revision: 1, updatedAt: 7 } });
  assert.equal(calls.at(-1).action, 'purge');

  receiptValue = board;
  assert.deepEqual(await call({ action: 'receipt', requestId: 'r1' }), { board });
  receiptValue = null;
  assert.deepEqual(await call({ action: 'receipt', requestId: 'missing' }), { board: null });
  const tomb = { board: null, purged: { id: board.id, revision: 2, updatedAt: 8 }, cleanup: 'pending' };
  receiptValue = tomb;
  assert.deepEqual(await call({ action: 'receipt', requestId: 'purge-r' }), tomb);

  mode = 'uncertain';
  await assert.rejects(call({ action: 'archive', ...base, value: true }, undefined, undefined, () => ownerValid),
    { code: 'UNCERTAIN' });
  ownerValid = true;
  await assert.rejects(call({ action: 'purge', ...base, confirm: true }, undefined, undefined, () => ownerValid),
    { code: 'UNCERTAIN' });
});

test('every public Studio request has a transport policy for lost responses', () => {
  const reads = [
    'list', 'get', 'history', 'receipt', 'scenarios', 'export', 'preflight', 'poll',
    'operationPoll', 'operationList', 'triggerStatus', 'taskList', 'taskGet', 'taskDraft',
    'playbookStatus', 'assistantProjects', 'assistantGet', 'assistantCardDetail',
  ];
  const transient = [
    'manual', 'import', 'upgrade', 'compose', 'start', 'refresh', 'revise', 'inspectBinding',
    'bind', 'amend', 'renew', 'stop', 'operationStart', 'operationBatch', 'operationStop',
    'operationDiscard', 'triggerArm', 'triggerDisarm',
  ];
  const nonWrites = [...reads, ...transient];
  assert.deepEqual([...nonWrites, ...STUDIO_WRITE_ACTIONS].sort(), Object.keys(STUDIO_REQUESTS).sort());
  for (const action of Object.keys(STUDIO_REQUESTS)) {
    assert.equal(isStudioWrite({ action: 'studio', request: { action } }), !nonWrites.includes(action), action);
  }
  assert.equal(isStudioWrite({ action: 'dispatch' }), false);
});

test('active jobs referencing the target block archive/purge without stopping or dropping the draft; stopped jobs allow it', async t => {
  const { call, calls } = stateful(t);
  const job = await call({ action: 'manual', id: board.id, expectedRevision: 1, definition: def, data: {} });
  assert.equal(job.status, 'ready');
  const archiveRequest = { action: 'archive', ...base, value: true };
  await assert.rejects(call(archiveRequest), e => e.code === 'INVALID' && e.publicMessage === busyMessage);
  await assert.rejects(call({ action: 'purge', ...base, confirm: true }), e => e.code === 'INVALID' && e.publicMessage === busyMessage);
  assert.equal(calls.some(r => ['archive', 'purge'].includes(r.action) && r.requestId === 'r1'), false);
  // The draft is still present and was not stopped.
  assert.equal((await call({ action: 'poll', jobId: job.jobId })).status, 'ready');
  await call({ action: 'stop', jobId: job.jobId });
  const archived = await call({ action: 'archive', ...base, value: true });
  assert.equal(archived.archived, true);
  const removed = await call({ action: 'purge', id: board.id, expectedRevision: 2, requestId: 'r2', confirm: true });
  assert.equal(removed.purged.id, board.id);
});

test('compose selections and other active jobs are classified correctly; only referencing jobs block', async t => {
  const { call } = stateful(t);
  const other = await call({ action: 'manual', definition: def, data: {} });
  assert.equal(other.status, 'ready');
  const composed = await call({ action: 'compose', name: '组合', selections: [{ id: board.id, revision: 1 }] });
  assert.equal(composed.status, 'ready');
  await assert.rejects(call({ action: 'archive', ...base, value: true }), { code: 'INVALID' });
  // The unrelated manual job remains live throughout.
  assert.equal((await call({ action: 'poll', jobId: other.jobId })).status, 'ready');
  await call({ action: 'stop', jobId: composed.jobId });
  const archived = await call({ action: 'archive', ...base, value: true });
  assert.equal(archived.archived, true);
  assert.equal((await call({ action: 'poll', jobId: other.jobId })).status, 'ready');
});

test('an archived board rejects new modifying jobs (manual with id, background start with id) without publishing', async t => {
  const archived = { ...board, archived: true };
  const { call, calls } = stateful(t, archived);
  await assert.rejects(call({ action: 'manual', id: board.id, expectedRevision: 1, definition: def, data: {} }),
    e => e.code === 'INVALID' && e.publicMessage.includes('已归档'));
  const started = await call({ action: 'start', prompt: '改一下', consent: true, provider: 'fake', model: 'test',
    id: board.id, expectedRevision: 1 });
  await tick();
  const terminal = await call({ action: 'poll', jobId: started.jobId });
  assert.equal(terminal.status, 'failed');
  assert.match(terminal.error, /已归档/);
  const writes = calls.filter(r => ['revise', 'edit', 'refresh', 'confirm'].includes(r.action));
  assert.deepEqual(writes, []);
});

test('purge success clears jobs that began referencing the target while the purge was in flight', async t => {
  let current = board;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let purgeStarted = false;
  const { call } = makeHost(t, async r => {
    if (r.action === 'get') return current;
    if (r.action === 'manual' || r.action === 'receipt') throw Error('unexpected');
    if (r.action === 'purge') {
      purgeStarted = true;
      await gate;
      current = null;
      return { purged: { id: r.id, revision: r.expectedRevision, updatedAt: 5 } };
    }
    throw Error('unexpected');
  });
  const purging = call({ action: 'purge', ...base, confirm: true });
  await tick();
  assert.equal(purgeStarted, true);
  const late = await call({ action: 'manual', id: board.id, expectedRevision: 1, definition: def, data: {} });
  assert.equal(late.status, 'ready');
  release();
  const outcome = await purging;
  assert.deepEqual(outcome, { purged: { id: board.id, revision: 1, updatedAt: 5 } });
  await assert.rejects(call({ action: 'poll', jobId: late.jobId }), { code: 'NOT_FOUND' });
});

test('cancelLegacy stops only matching in-memory upgrade jobs and is exposed by createStudioHost', async t => {
  const { host, call } = makeHost(t, async r => {
    if (r.action === 'get') return board;
    throw Error('unexpected');
  });
  const first = await call({ action: 'upgrade', boardId: 'legacy-1' });
  const second = await call({ action: 'upgrade', boardId: 'legacy-2' });
  assert.equal(first.status, 'ready');
  assert.equal(second.status, 'ready');
  assert.equal(typeof host.cancelLegacy, 'function');
  host.cancelLegacy(['legacy-1']);
  await assert.rejects(call({ action: 'poll', jobId: first.jobId }), { code: 'NOT_FOUND' });
  assert.equal((await call({ action: 'poll', jobId: second.jobId })).status, 'ready');
  host.cancelLegacy('legacy-2');
  await assert.rejects(call({ action: 'poll', jobId: second.jobId }), { code: 'NOT_FOUND' });
  // A committed diary receipt path must not throw from cancelLegacy when no job matches.
  host.cancelLegacy(['missing']);
});

test('createStudioHost returns cancelLegacy and dispose cleans up', async () => {
  const host = createStudioHost({ storageDomain: memory() });
  assert.equal(typeof host.run, 'function');
  assert.equal(typeof host.cancelLegacy, 'function');
  assert.equal(typeof host.dispose, 'function');
  host.cancelLegacy(['nothing']);
  await host.dispose();
});
