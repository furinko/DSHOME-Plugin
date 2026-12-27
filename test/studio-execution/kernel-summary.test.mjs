import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskKernel } from '../../src/dshome/platform/studio/execution/kernel.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { sampleDefinition, boardA, taskMemory, scriptRunner, until } from './task-fixtures.mjs';

const summaryOf = b => ({
  id: b.id, name: b.name, project: b.project ?? '',
  revision: b.revision, updatedAt: b.updatedAt, archived: b.archived === true,
});

function makeFakeStore(board) {
  const state = { board: structuredClone(board), runCalls: [], summaryCalls: [], summaryImpl: null };
  const notFound = () => Object.assign(new Error('找不到该工作台。'), { code: 'NOT_FOUND' });
  const store = {
    runCalls: state.runCalls,
    summaryCalls: state.summaryCalls,
    state,
    async run(req, authorized = () => true) {
      state.runCalls.push(req);
      if (!authorized()) throw Object.assign(new Error('denied'), { code: 'DENIED' });
      if (req.action === 'get') {
        if (!state.board || state.board.id !== req.id) throw notFound();
        return structuredClone(state.board);
      }
      throw Object.assign(new Error(`unexpected store action ${req.action}`), { code: 'INVALID' });
    },
    async summary(id, authorized = () => true) {
      state.summaryCalls.push({ id, authorized });
      if (typeof state.summaryImpl === 'function') return state.summaryImpl(id, authorized);
      if (!authorized()) throw Object.assign(new Error('denied'), { code: 'DENIED' });
      if (!state.board || state.board.id !== id) throw notFound();
      return summaryOf(state.board);
    },
  };
  return store;
}

async function setup(t) {
  const definition = validateDefinition(structuredClone(sampleDefinition()));
  const fullBoard = {
    id: 'board-summary-1', name: definition.name, project: 'demo', revision: 1, updatedAt: 1800000000000,
    archived: false, definition, data: structuredClone(boardA()), base: structuredClone(boardA()),
  };
  const store = makeFakeStore(fullBoard);
  const runTask = scriptRunner(async ({ call }) => {
    const staged = await call('proposal_stage', {
      summary: '调整合同风险等级',
      operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
    });
    assert.equal(staged.ok, true, JSON.stringify(staged));
    return '已提交审阅提案';
  });
  const kernel = createTaskKernel({
    store, facility: taskMemory(), runTask,
    authorizeModel: async () => {}, openSources, now: () => 1800000000000,
  });
  t.after(() => kernel.dispose());
  const access = { authorized: () => true, owner: () => true };
  const started = await kernel.run({
    action: 'taskStart', id: fullBoard.id, expectedRevision: 1, requestId: 'sum-start-1',
    templateKey: 'review_contract', provider: 'fixture', model: 'model-a', consent: true,
    inputs: [{ key: 'contract', rowIds: ['c1'] }],
    stage: { key: 's1', chainId: 'chain-1', definition: 'a'.repeat(64) },
  }, access);
  const taskId = started.task.id;
  await until(
    () => kernel.run({ action: 'taskGet', id: fullBoard.id, taskId }, access),
    r => r.task.status === 'awaiting_review' && r.task.proposals.some(p => p.status === 'pending'),
    { message: 'task awaiting review with pending proposal' },
  );
  store.runCalls.length = 0;
  store.summaryCalls.length = 0;
  return { kernel, store, board: store.state.board, taskId, access };
}

test('taskList/taskGet use store.summary when available without full get and keep results identical to get fallback', async t => {
  const { kernel, store, board, taskId, access } = await setup(t);

  const viaSummaryList = await kernel.run({ action: 'taskList', id: board.id }, access);
  const viaSummaryGet = await kernel.run({ action: 'taskGet', id: board.id, taskId }, access);
  assert.equal(store.summaryCalls.length, 2);
  assert.equal(store.runCalls.length, 0, 'no full store.run get when summary exists');
  assert.equal(viaSummaryList.boardRevision, board.revision);
  assert.equal(viaSummaryList.archived, false);
  assert.equal(viaSummaryGet.boardRevision, board.revision);
  assert.equal(viaSummaryGet.task.id, taskId);
  assert.ok(!('pendingItems' in viaSummaryList.tasks[0]), 'external-style list without r.board does not compute preview pendingItems');

  const savedSummary = store.summary;
  store.summary = undefined;
  store.runCalls.length = 0;
  store.summaryCalls.length = 0;
  const viaGetList = await kernel.run({ action: 'taskList', id: board.id }, access);
  const viaGetGet = await kernel.run({ action: 'taskGet', id: board.id, taskId }, access);
  assert.equal(store.runCalls.filter(r => r.action === 'get').length, 2);
  assert.equal(store.summaryCalls.length, 0);
  assert.deepEqual(viaSummaryList, viaGetList, 'taskList output identical between summary and get');
  assert.deepEqual(viaSummaryGet, viaGetGet, 'taskGet output identical between summary and get');
  store.summary = savedSummary;

  // Archived flag is reflected from summary.
  board.archived = true;
  const archivedList = await kernel.run({ action: 'taskList', id: board.id }, access);
  assert.equal(archivedList.archived, true);
});

test('taskList preserves board === r.board identity rule for stage preview and skips store read for matching r.board', async t => {
  const { kernel, store, board, access } = await setup(t);

  const internalBoard = { id: board.id, revision: board.revision, archived: board.archived === true };
  const internalList = await kernel.run({ action: 'taskList', id: board.id, board: internalBoard }, access);
  assert.equal(store.summaryCalls.length, 0, 'host-supplied r.board does not hit summary');
  assert.equal(store.runCalls.length, 0, 'host-supplied r.board does not hit run get');
  assert.equal(Array.isArray(internalList.tasks[0].pendingItems), true, 'same r.board reference enables preview');
  assert.equal(internalList.tasks[0].pendingItems.length, 1);

  const mismatchIdList = await kernel.run({ action: 'taskList', id: board.id, board: { ...internalBoard, id: 'other-board' } }, access);
  assert.equal(store.summaryCalls.length, 1, 'mismatched r.board.id falls back to readBoardSummary');
  assert.ok(!('pendingItems' in mismatchIdList.tasks[0]));

  const plainList = await kernel.run({ action: 'taskList', id: board.id }, access);
  assert.ok(!('pendingItems' in plainList.tasks[0]));
});

test('readBoardSummary keeps NOT_FOUND guard, storeAuthorized revocation wiring and DENIED errors', async t => {
  const { kernel, store, board, access } = await setup(t);

  await assert.rejects(kernel.run({ action: 'taskList', id: 'no-such-board' }, access), { code: 'NOT_FOUND' });
  await assert.rejects(kernel.run({ action: 'taskGet', id: 'no-such-board', taskId: 'x' }, access), { code: 'NOT_FOUND' });

  store.state.summaryImpl = async id => ({ ...summaryOf(store.state.board), id: `${id}-wrong` });
  await assert.rejects(kernel.run({ action: 'taskList', id: board.id }, access), { code: 'NOT_FOUND' });
  store.state.summaryImpl = async () => null;
  await assert.rejects(kernel.run({ action: 'taskGet', id: board.id, taskId: 'x' }, access), { code: 'NOT_FOUND' });
  store.state.summaryImpl = null;

  // The authorized callback passed to store.summary must track storeAuthorized(access) live.
  let revoked = false;
  const liveAccess = { authorized: () => !revoked, owner: () => true };
  store.state.summaryImpl = async (id, authorized) => {
    assert.equal(typeof authorized, 'function');
    assert.equal(authorized(), true);
    revoked = true;
    assert.equal(authorized(), false, 'authorized callback observes disconnection mid-read');
    throw Object.assign(new Error('连接授权已失效。'), { code: 'DENIED' });
  };
  await assert.rejects(kernel.run({ action: 'taskList', id: board.id }, liveAccess), { code: 'DENIED' });

  await assert.rejects(kernel.run({ action: 'taskList', id: board.id }, { ...access, authorized: () => false }), { code: 'DENIED' });
});
