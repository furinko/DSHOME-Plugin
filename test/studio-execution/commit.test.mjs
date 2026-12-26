import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleDefinition, boardA, createKernelHarness, waitTask, scriptRunner, startRequest } from './task-fixtures.mjs';
import { createTaskStorage } from '../../src/dshome/platform/studio/execution/storage.mjs';

const clone = value => structuredClone(value);
const riskUpdate = [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }];
const proposalRunner = (operations = riskUpdate) => scriptRunner(async ({ call }) => {
  const staged = await call('proposal_stage', { summary: '测试提案：更新风险等级', operations });
  assert.equal(staged.ok, true, JSON.stringify(staged));
  return '提案已生成，等待审批。';
});
const draftRunner = scriptRunner(async ({ call }) => {
  const draft = await call('draft_write', { action: 'create', kind: 'markdown', title: '审阅报告', text: '# 报告\n\n合成正文。' });
  assert.equal(draft.ok, true);
  const staged = await call('proposal_stage', {
    summary: '带草稿的提案', drafts: [draft.draftId],
    operations: [{
      op: 'create', table: 'reports',
      fields: { report_code: 'R-1', summary: '摘要', content: { draftId: draft.draftId, revision: 1 } },
    }],
  });
  assert.equal(staged.ok, true, JSON.stringify(staged));
  return '带草稿提案已生成。';
});

async function readLedger(facility, boardId) {
  const storage = createTaskStorage(facility);
  try { return await storage.readLedger(boardId); } finally { await storage.close(); }
}

async function proxiedHarness(t, { runTask = proposalRunner(), definition = sampleDefinition(), data = boardA() } = {}) {
  let intercept = null;
  let real = null;
  const proxy = {
    run(request, authorized) {
      if (intercept) return intercept({ request, authorized, pass: (nextRequest = request, nextAuth = authorized) => real.run(nextRequest, nextAuth) });
      return real.run(request, authorized);
    },
  };
  const h = await createKernelHarness(t, { definition, data, runTask, execution: { store: proxy } });
  real = h.store;
  return { h, setIntercept: fn => { intercept = fn; } };
}

async function taskWithProposal(t, options) {
  const harness = await proxiedHarness(t, options);
  const started = await harness.h.run(startRequest(harness.h.board.id, 1, { requestId: 'start-stage' }));
  const done = await waitTask(harness.h, harness.h.board.id, started.task.id);
  assert.equal(done.task.status, 'awaiting_review', JSON.stringify(done.task));
  return { ...harness, taskId: started.task.id, proposal: done.task.proposals[0] };
}

test('rejection records owner feedback, never calls store, pauses the task and resume feeds the feedback into the next run', async t => {
  let invocation = 0;
  const prompts = [];
  const runner = scriptRunner(async ({ call, options }) => {
    invocation++;
    prompts.push(options.prompt);
    if (invocation === 1) {
      const staged = await call('proposal_stage', { summary: '待驳回提案', reason: '第一次理由', operations: riskUpdate });
      assert.equal(staged.ok, true);
      return '已提交待审';
    }
    return '已按反馈重新处理';
  });
  const { h, setIntercept } = await proxiedHarness(t, { runTask: runner });
  let kernelEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit') kernelEdits++;
    return pass();
  });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'rj-start' }));
  const waiting = await waitTask(h, h.board.id, started.task.id);
  assert.equal(waiting.task.status, 'awaiting_review');
  const proposal = waiting.task.proposals[0];
  const rejected = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'rj-reject',
    proposalId: proposal.id, decision: 'reject', feedback: '缺少条款依据，请补充后重新提案。',
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.outcome, 'rejected');
  assert.equal(rejected.proposal.status, 'rejected');
  assert.equal(rejected.task.status, 'paused');
  assert.equal(rejected.task.pauseReason, 'user');
  const approval = rejected.task.approvals[0];
  assert.equal(approval.decision, 'rejected');
  assert.equal(approval.actor, 'owner');
  assert.equal(approval.feedback, '缺少条款依据，请补充后重新提案。');
  assert.equal(kernelEdits, 0, 'reject never calls store.edit');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  const replay = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'rj-reject',
    proposalId: proposal.id, decision: 'reject', feedback: '缺少条款依据，请补充后重新提案。',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.outcome, 'rejected');
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'rj-reject-2',
    proposalId: proposal.id, decision: 'reject',
  }), { code: 'INVALID' });
  const persisted = await readLedger(h.facility, h.board.id);
  assert.equal(persisted.tasks[0].proposals[0].status, 'rejected');
  assert.equal(persisted.tasks[0].approvals[0].feedback, '缺少条款依据，请补充后重新提案。');
  const resumed = await h.run({
    action: 'taskResume', id: h.board.id, taskId: started.task.id, expectedRevision: 1, requestId: 'rj-resume',
  });
  assert.equal(resumed.task.runs.length, 2);
  const done = await waitTask(h, h.board.id, started.task.id, task => task.status === 'completed');
  assert.equal(done.task.runs[1].finalText, '已按反馈重新处理');
  assert.match(prompts[1], /缺少条款依据，请补充后重新提案/);
  assert.match(prompts[1], /待驳回提案/);
  assert.equal(kernelEdits, 0);
});

test('concurrent external edit makes a pending proposal stale on approval without committing; precheck stale persists and never calls store', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  let kernelEdits = 0;
  let failedEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit') {
      kernelEdits++;
      if (request.requestId.startsWith('tc_')) { failedEdits++; throw Object.assign(new Error('stale-race'), { code: 'STALE' }); }
    }
    return pass();
  });
  // External edit advances the board revision before approval.
  const external = await h.store.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'external-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '并发改名' }],
  });
  assert.equal(external.revision, 2);
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'concurrent-approve',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'STALE' });
  assert.equal(failedEdits, 0, 'baseRevision mismatch is caught before store.edit');
  const after = await h.run({ action: 'taskGet', id: h.board.id, taskId });
  assert.equal(after.task.proposals[0].status, 'stale');
  assert.equal(after.task.proposals[0].error.code, 'STALE');
  assert.equal(after.task.status, 'paused');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).data.contracts[0].title, '并发改名');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).data.contracts[0].risk_level, '低');
  // The receipt makes the same decision idempotent without a second write.
  const replay = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'concurrent-approve',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.outcome, 'stale');
  assert.equal(failedEdits, 0);
});

test('a store STALE during the commit window marks the proposal stale and never partially writes', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  let kernelEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      kernelEdits++;
      throw Object.assign(new Error('store race stale'), { code: 'STALE' });
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'race-approve',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'STALE' });
  assert.equal(kernelEdits, 1);
  const state = await h.run({ action: 'taskGet', id: h.board.id, taskId });
  const settled = state.task.proposals[0];
  assert.equal(settled.status, 'stale');
  assert.equal(settled.error.code, 'STALE');
  assert.ok(settled.commit, 'the prewritten commit reference is retained for audit');
  assert.equal(state.task.approvals[0].decision, 'approved');
  assert.equal(state.task.approvals[0].error.code, 'STALE');
  assert.equal(Object.hasOwn(state.task.approvals[0], 'resultRevision'), false);
  assert.equal(state.task.status, 'paused');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).data.contracts[0].risk_level, '低');
  // Same requestId replay returns the recorded stale outcome; no store call.
  const replay = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'race-approve',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(replay.replayed, true);
  assert.equal(kernelEdits, 1);
});

test('deterministic INVALID/CAPACITY/DENIED restore pending, drop approval+receipt, and allow a clean retry with the same requestId', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  let mode = 'INVALID';
  let kernelEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      kernelEdits++;
      if (mode) throw Object.assign(new Error(`injected ${mode}`), { code: mode });
    }
    return pass(request);
  });
  for (const code of ['INVALID', 'CAPACITY', 'DENIED']) {
    mode = code;
    await assert.rejects(h.run({
      action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'retry-decide',
      proposalId: proposal.id, decision: 'approve',
    }), { code });
    const current = await h.run({ action: 'taskGet', id: h.board.id, taskId });
    assert.equal(current.task.proposals[0].status, 'pending', code);
    assert.equal(Object.hasOwn(current.task.proposals[0], 'commit'), false, code);
    assert.equal(Object.hasOwn(current.task.proposals[0], 'error'), false, code);
    assert.equal(current.task.approvals.length, 0, code);
    const ledger = await readLedger(h.facility, h.board.id);
    assert.equal(Object.hasOwn(ledger.receipts, 'retry-decide'), false, code);
    if (code === 'DENIED') {
      assert.equal(current.task.status, 'paused');
      assert.equal(current.task.pauseReason, 'authorization-lost');
    } else {
      assert.equal(current.task.status, 'awaiting_review');
    }
    assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  }
  assert.equal(kernelEdits, 3, 'each deterministic rejection was attempted once, nothing published');
  mode = null;
  const approved = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'retry-decide',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(approved.outcome, 'committed');
  assert.equal(approved.resultRevision, 2);
  assert.equal(approved.task.status, 'completed');
  const board = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(board.revision, 2);
  assert.equal(board.data.contracts[0].risk_level, '中');
  assert.equal(kernelEdits, 4);
});

test('UNCERTAIN after store published: reconcile confirms by receipt without a second store.edit', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  const requests = [];
  let first = true;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      requests.push(clone(request));
      if (first) { first = false; return pass(request).then(() => { throw Object.assign(new Error('reply lost'), { code: 'UNCERTAIN' }); }); }
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'uncertain-approve',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestId, `tc_${proposal.id}`);
  assert.equal(requests[0].expectedRevision, 1);
  const committedBoard = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(committedBoard.revision, 2);
  assert.equal(committedBoard.data.contracts[0].risk_level, '中');
  const uncertain = await h.run({ action: 'taskGet', id: h.board.id, taskId });
  assert.equal(uncertain.task.proposals[0].status, 'uncertain');
  assert.equal(uncertain.task.proposals[0].error.code, 'UNCERTAIN');
  assert.equal(uncertain.task.approvals[0].error.code, 'UNCERTAIN');
  assert.equal(Object.hasOwn(uncertain.task.approvals[0], 'resultRevision'), false);
  assert.equal(uncertain.task.status, 'awaiting_review');
  const ledger = await readLedger(h.facility, h.board.id);
  assert.equal(ledger.tasks[0].proposals[0].commit.requestId, `tc_${proposal.id}`);
  assert.equal(ledger.tasks[0].proposals[0].commit.payloadDigest.length, 64);
  assert.equal(ledger.receipts['uncertain-approve'].kind, 'taskdecide');

  const reconciled = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'reconcile-1',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(reconciled.outcome, 'committed');
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.stale, false);
  assert.equal(reconciled.resultRevision, 2);
  assert.equal(reconciled.proposal.status, 'committed');
  assert.equal(reconciled.task.status, 'completed');
  assert.equal(reconciled.task.approvals[0].resultRevision, 2);
  assert.equal(Object.hasOwn(reconciled.task.approvals[0], 'error'), false);
  assert.equal(requests.length, 1, 'receipt lookup never resends store.edit');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 2);
  const replay = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'reconcile-1',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.outcome, 'committed');
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'reconcile-2',
    proposalId: proposal.id, decision: 'reconcile',
  }), { code: 'INVALID' });
  const again = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'approve-after-commit',
    proposalId: proposal.id, decision: 'approve',
  });
  assert.equal(again.outcome, 'committed');
  assert.equal(requests.length, 1);
});

test('UNCERTAIN without publish: reconcile resends the identical requestId/payload exactly once and applies the edit once', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  const requests = [];
  let failNext = true;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      requests.push(clone(request));
      if (failNext) { failNext = false; throw Object.assign(new Error('unknown outcome'), { code: 'UNCERTAIN' }); }
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'uncertain-approve',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1);
  const before = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(before.revision, 1);
  assert.equal(before.data.contracts[0].risk_level, '低');
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'uncertain');
  const receiptLookup = await h.store.run({ action: 'receipt', requestId: `tc_${proposal.id}` });
  assert.equal(receiptLookup, null, 'store has no receipt for the unpublishe attempt');
  const reconciled = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-unpublished',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(reconciled.outcome, 'committed');
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.resultRevision, 2);
  assert.equal(reconciled.task.status, 'completed');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal(requests[0].requestId, `tc_${proposal.id}`);
  assert.equal(requests[0].expectedRevision, requests[1].expectedRevision);
  assert.deepEqual(requests[0].actions, requests[1].actions, 'rebuilt actions are byte-identical');
  const after = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(after.revision, 2);
  assert.equal(after.data.contracts[0].risk_level, '中');
  assert.equal((await h.store.run({ action: 'history', id: h.board.id })).length, 2);
  // A repeated reconcile uses the stored receipt and does not write again.
  const replay = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-unpublished',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(replay.replayed, true);
  assert.equal(requests.length, 2);
});

test('reconcile fails closed on mismatched receipt, tampered draft blob or missing digest; never resends', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t, { runTask: draftRunner });
  const requests = [];
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      requests.push(clone(request));
      throw Object.assign(new Error('unknown outcome'), { code: 'UNCERTAIN' });
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'uncertain-draft',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1);

  // 1) A receipt exists under the requestId but its board content does not match.
  let fakeReceipt = true;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) { requests.push(clone(request)); throw Object.assign(new Error('unknown'), { code: 'UNCERTAIN' }); }
    if (request.action === 'receipt' && fakeReceipt) {
      const board = clone(h.board);
      board.revision = 2;
      board.data.contracts[0].risk_level = '高';
      return Promise.resolve(board);
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-mismatch',
    proposalId: proposal.id, decision: 'reconcile',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1, 'mismatched receipt must not trigger a resend');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'uncertain');

  // 2) Tamper the draft blob so the rebuilt payload no longer verifies.
  fakeReceipt = false;
  const ledger = await readLedger(h.facility, h.board.id);
  const sha = ledger.tasks[0].proposals[0].draftRefs[0].sha256;
  const blobs = h.facility.domains.get('dshome_task_drafts');
  const original = blobs.get(sha);
  blobs.set(sha, { ...original, content: `${original.content}TAMPERED` });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-tampered',
    proposalId: proposal.id, decision: 'reconcile',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1, 'tampered payload never resends');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'uncertain');
  // Restore the blob; corrupted persisted commit digest also fails closed.
  blobs.set(sha, original);
  await h.run({ action: 'taskStopAll', id: h.board.id, requestId: 'tamper-halt' });
  await h.run({ action: 'taskEnable', id: h.board.id, requestId: 'tamper-enable' });
  // Write a directly corrupted committing entry through the storage wrapper
  // (the digest no longer matches the rebuilt payload).
  const storage = createTaskStorage(h.facility);
  try {
    const stored = await storage.readLedger(h.board.id);
    const target = stored.tasks[0].proposals[0];
    target.status = 'uncertain';
    target.commit.payloadDigest = 'f'.repeat(64);
    await storage.writeLedger(stored);
  } finally { await storage.close(); }
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-digest',
    proposalId: proposal.id, decision: 'reconcile',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
});

test('reconcile with no receipt and an advanced board marks stale without resending; an external edit is not overwritten', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  let kernelEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      kernelEdits++;
      throw Object.assign(new Error('unknown'), { code: 'UNCERTAIN' });
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'uncertain-race',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'UNCERTAIN' });
  const external = await h.store.run({
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'external-after-uncertain',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '人工并发修改' }],
  });
  assert.equal(external.revision, 2);
  setIntercept(null);
  const reconciled = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-race',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(reconciled.outcome, 'stale');
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.stale, true);
  assert.equal(reconciled.proposal.status, 'stale');
  assert.equal(reconciled.task.status, 'paused');
  assert.equal(kernelEdits, 1, 'no resend after board revision moved');
  const board = await h.store.run({ action: 'get', id: h.board.id });
  assert.equal(board.revision, 2);
  assert.equal(board.data.contracts[0].title, '人工并发修改');
  assert.equal(board.data.contracts[0].risk_level, '低');
});

test('reconcile respects halt and authorization: uncertain is preserved and resend waits for explicit enable/re-auth', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  const requests = [];
  let mode = 'uncertain';
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) {
      requests.push(clone(request));
      if (mode === 'uncertain') { mode = null; throw Object.assign(new Error('unknown'), { code: 'UNCERTAIN' }); }
    }
    return pass(request);
  });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'uncertain-auth',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'UNCERTAIN' });
  assert.equal(requests.length, 1);
  await h.run({ action: 'taskStopAll', id: h.board.id, requestId: 'auth-halt' });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-halted',
    proposalId: proposal.id, decision: 'reconcile',
  }), { code: 'CANCELLED' });
  assert.equal(requests.length, 1);
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'uncertain');
  await h.run({ action: 'taskEnable', id: h.board.id, requestId: 'auth-enable' });
  const ledgerBefore = await readLedger(h.facility, h.board.id);
  assert.equal(ledgerBefore.tasks[0].proposals[0].status, 'uncertain');
  // Authorization loss is simulated by the kernel access callback returning false.
  await assert.rejects(h.kernel.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-denied',
    proposalId: proposal.id, decision: 'reconcile',
  }, { authorized: () => false, owner: () => true }), { code: 'DENIED' });
  assert.equal(requests.length, 1, 'denied reconcile never resends');
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'uncertain');
  const reconciled = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 'reconcile-after-enable',
    proposalId: proposal.id, decision: 'reconcile',
  });
  assert.equal(reconciled.outcome, 'committed');
  assert.equal(reconciled.resultRevision, 2);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 2);
});

test('archive blocks approval without calling store; unarchive stale pending proposal is rejected STALE', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  let kernelEdits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit' && request.requestId.startsWith('tc_')) kernelEdits++;
    return pass(request);
  });
  const archived = await h.store.run({
    action: 'archive', id: h.board.id, expectedRevision: 1, requestId: 'archive-board', value: true,
  });
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, 2);
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 2, requestId: 'approve-archived',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'INVALID' });
  assert.equal(kernelEdits, 0);
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId })).task.proposals[0].status, 'pending');
  await h.store.run({ action: 'archive', id: h.board.id, expectedRevision: 2, requestId: 'unarchive-board', value: false });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 3, requestId: 'approve-after-unarchive',
    proposalId: proposal.id, decision: 'approve',
  }), { code: 'STALE' });
  const after = await h.run({ action: 'taskGet', id: h.board.id, taskId });
  assert.equal(after.task.proposals[0].status, 'stale');
  assert.equal(kernelEdits, 0);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).data.contracts[0].risk_level, '低');
});

test('taskSummary 只读摘要提供 currentBasePending 与 committedProposals，版本前进后即时反映可提交待批数', async t => {
  const { h, taskId, proposal } = await taskWithProposal(t);
  const boardId = h.board.id;
  const sumOf = async () => (await h.run({ action: 'taskList', id: boardId })).tasks.find(x => x.id === taskId);
  let s = await sumOf();
  assert.equal(s.pendingProposals, 1);
  assert.equal(s.currentBasePending, 1);
  assert.equal(s.committedProposals, 0);

  await h.store.run({
    action: 'edit', id: boardId, expectedRevision: 1, requestId: 'summary-ext-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '推进版本用于摘要测试' }],
  }, () => true);
  s = await sumOf();
  assert.equal(s.pendingProposals, 1);
  assert.equal(s.currentBasePending, 0);
  assert.equal(s.committedProposals, 0);

  const s2 = await h.run(startRequest(boardId, 2, { requestId: 'summary-start-2' }));
  await waitTask(h, boardId, s2.task.id);
  const d2 = await h.run({ action: 'taskGet', id: boardId, taskId: s2.task.id });
  const p2 = d2.task.proposals.find(p => p.status === 'pending');
  await h.run({ action: 'taskDecide', id: boardId, expectedRevision: 2, requestId: 'summary-decide-2', proposalId: p2.id, decision: 'approve' });
  const s1After = await sumOf();
  assert.equal(s1After.committedProposals, 0);
  const listNow = await h.run({ action: 'taskList', id: boardId });
  const sum2 = listNow.tasks.find(x => x.id === s2.task.id);
  assert.equal(sum2.committedProposals, 1);
  assert.equal(sum2.currentBasePending, 0);
  assert.ok(proposal.id !== p2.id);
});

test('正式表已发布而台账确认写入失败，重读后仅核对回执，不重发写入或重复通知', async t => {
  const { h, setIntercept, taskId, proposal } = await taskWithProposal(t);
  const { id } = h.board;
  let edits = 0;
  setIntercept(({ request, pass }) => {
    if (request.action === 'edit') edits++;
    return pass();
  });
  h.facility.hooks.beforePut = (name, _table, _key, ledger) => {
    if (name !== 'dshome_tasks' || ledger.tasks[0].proposals[0].status !== 'committed') return;
    delete h.facility.hooks.beforePut;
    throw Error('simulated ledger storage failure');
  };
  const command = { action: 'taskDecide', id, expectedRevision: 1, proposalId: proposal.id, requestId: 'approve', decision: 'approve' };
  await assert.rejects(h.run(command), { code: 'UNCERTAIN' });
  assert.equal((await h.store.run({ action: 'get', id })).revision, 2);
  assert.equal((await h.run({ action: 'taskGet', id, taskId })).task.proposals[0].status, 'uncertain');
  const verify = { ...command, requestId: 'verify', expectedRevision: 2, decision: 'reconcile' };
  const confirmed = await h.run(verify);
  assert.equal(confirmed.resultRevision, 2);
  assert.equal(confirmed.outcome, 'committed');
  for (const request of [command, verify]) {
    const replay = await h.run(request);
    assert.equal(replay.replayed, true);
    assert.equal(replay.resultRevision, undefined);
    assert.equal(replay.proposal.resultRevision, 2);
  }
  assert.equal(edits, 1);
});

test('历史已满时仍能依次驳回待审提案并按回执重放，保留最近处理的八项', async t => {
  const h = await createKernelHarness(t, { runTask: proposalRunner() });
  const id = h.board.id;
  const { task } = await h.run(startRequest(id, 1));
  await waitTask(h, id, task.id);
  const ledger = await readLedger(h.facility, id);
  const pending = ledger.tasks[0].proposals[0];
  ledger.tasks[0].proposals = [
    { ...pending, id: 'first', createdAt: 1, updatedAt: 1 },
    ...Array.from({ length: 8 }, (_, n) => ({ ...pending, id: 'done-' + n, status: 'rejected', createdAt: 10 + n, updatedAt: 10 + n })),
    pending,
  ];
  const storage = createTaskStorage(h.facility);
  await storage.writeLedger(ledger);
  await storage.close();
  for (const proposalId of ['first', pending.id]) {
    const reject = () => h.run({ action: 'taskDecide', id, proposalId, decision: 'reject', requestId: 'reject-' + proposalId, expectedRevision: 1 });
    assert.equal((await reject()).outcome, 'rejected');
    assert.equal((await reject()).replayed, true);
  }
  const result = await h.run({ action: 'taskGet', id, taskId: task.id });
  assert.equal(result.task.status, 'paused');
  assert.equal(result.task.proposals.length, 8);
  assert.ok(result.task.proposals.some(p => p.id === 'first'));
  assert.ok(!result.task.proposals.some(p => ['done-0', 'done-1'].includes(p.id)));
  assert.equal(result.boardRevision, 1);
});
