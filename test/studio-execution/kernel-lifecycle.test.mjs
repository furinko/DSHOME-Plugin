import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  sampleDefinition, boardB, taskMemory, createKernelHarness, seedBoard, until, waitTask, scriptRunner,
  waitingRunner, startRequest, restockRequest, waitAbort,
} from './task-fixtures.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { createTaskKernel } from '../../src/dshome/platform/studio/execution/kernel.mjs';
import { createTaskStorage } from '../../src/dshome/platform/studio/execution/storage.mjs';
import { makeDraftBlob } from '../../src/dshome/platform/studio/execution/drafts.mjs';
import { createBoardLedger } from '../../src/dshome/platform/studio/execution/ledger.mjs';
import { makeTask, makeRun, makeProposal } from './fixtures.mjs';

const clone = value => structuredClone(value);

function gatedRunner() {
  const calls = [];
  const runTask = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    const gate = Promise.withResolvers();
    const record = { options, gate };
    calls.push(record);
    const aborted = new Promise((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' }));
      if (options.signal?.aborted) abort();
      else options.signal?.addEventListener('abort', abort, { once: true });
    });
    return Promise.race([gate.promise, aborted]);
  };
  return { runTask, calls };
}

test('bounded FIFO queue: per-board and global concurrency, queued pause, queue CAPACITY, resume creates a new attempt', async t => {
  const runner = gatedRunner();
  const h = await createKernelHarness(t, {
    runTask: runner.runTask, execution: { maxConcurrentRuns: 1, maxQueue: 2 },
  });
  const board2 = await seedBoard(h.store, sampleDefinition(), boardB());
  const t1 = await h.run(startRequest(h.board.id, 1, { requestId: 'q-1' }));
  const t2 = await h.run(restockRequest(board2.id, 1, { requestId: 'q-2' }));
  const t3 = await h.run(startRequest(h.board.id, 1, { requestId: 'q-3' }));
  assert.equal(t1.task.status, 'queued');
  assert.equal(t2.task.status, 'queued');
  assert.equal(t3.task.status, 'queued');
  await until(() => runner.calls.length, n => n === 1);
  await until(async () => (await h.run({ action: 'taskGet', id: h.board.id, taskId: t1.task.id })).task.runs[0].status,
    status => status === 'running');
  const second = await h.run({ action: 'taskGet', id: board2.id, taskId: t2.task.id });
  assert.equal(second.task.status, 'queued');
  assert.equal(second.task.runs[0].status, 'queued');
  assert.equal(second.task.activeRunId, second.task.runs[0].id, 'queued active Run is normalized with activeRunId');
  assert.equal(runner.calls.length, 1, 'global concurrency is 1; same-board queue waits too');
  await assert.rejects(h.run(restockRequest(board2.id, 1, { requestId: 'q-4' })), { code: 'CAPACITY' });
  assert.equal((await h.run({ action: 'taskList', id: board2.id })).tasks.length, 1, 'capacity rejection persisted nothing');

  // Pausing a queued task cancels its queued run and removes it from the queue.
  const paused = await h.run({ action: 'taskPause', id: board2.id, taskId: t2.task.id, requestId: 'q-pause' });
  assert.equal(paused.task.status, 'paused');
  assert.equal(paused.task.pauseReason, 'user');
  assert.equal(paused.task.runs[0].status, 'cancelled');
  assert.equal(paused.task.runs[0].error.code, 'PAUSED');
  assert.equal(runner.calls.length, 1, 'queued cancelled task never reaches the model');
  const pausedReplay = await h.run({ action: 'taskPause', id: board2.id, taskId: t2.task.id, requestId: 'q-pause' });
  assert.equal(pausedReplay.replayed, true);

  // First finishes -> the next queued task starts; second in queue order is t3.
  runner.calls[0].gate.resolve('one');
  const done1 = await waitTask(h, h.board.id, t1.task.id, task => task.status === 'completed');
  assert.equal(done1.task.runs[0].finalText, 'one');
  await until(() => runner.calls.length, n => n === 2);
  const third = await h.run({ action: 'taskGet', id: h.board.id, taskId: t3.task.id });
  assert.equal(third.task.status, 'running');
  assert.equal(third.task.runs[0].status, 'running');
  runner.calls[1].gate.resolve('three');
  await waitTask(h, h.board.id, t3.task.id, task => task.status === 'completed');
  assert.equal(runner.calls.length, 2, 'paused queued task was removed and never invoked');

  // Resume creates attempt+1, a new run and a new model invocation.
  const resumed = await h.run({
    action: 'taskResume', id: board2.id, taskId: t2.task.id, expectedRevision: 1, requestId: 'q-resume',
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.task.runs.length, 2);
  assert.equal(resumed.task.runs[1].attempt, 2);
  assert.equal(resumed.task.runs[1].status, 'queued');
  await until(() => runner.calls.length, n => n === 3);
  runner.calls[2].gate.resolve('two-resumed');
  const done2 = await waitTask(h, board2.id, t2.task.id, task => task.status === 'completed');
  assert.equal(done2.task.runs[0].status, 'cancelled');
  assert.equal(done2.task.runs[1].status, 'completed');
  assert.equal(done2.task.runs[1].finalText, 'two-resumed');
  assert.deepEqual(h.kernel.snapshotQueue().queued, []);
});

test('pause aborts an active run, preserves draft and usage, and resume continues as a fresh run with prior context', async t => {
  let invocations = 0;
  const started = Promise.withResolvers();
  const prompts = [];
  const runTask = async (_ctx, options) => {
    invocations++;
    prompts.push(options.prompt);
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    if (invocations === 1) {
      const tool = options.tools.find(item => item.name === 'draft_write');
      options.onProgress?.({ type: 'tool', name: 'draft_write', step: 1 });
      const result = await tool.execute({ action: 'create', title: '审阅报告', text: '暂停前已经写好的草稿' });
      options.onProgress?.({ type: 'result', name: 'draft_write', ok: result.ok, step: 1 });
      options.onUsage?.({ step: 1, usage: { available: true, inputTokens: 5, outputTokens: 2 } });
      started.resolve();
      return waitAbort(options.signal);
    }
    options.onUsage?.({ step: 1, usage: { available: true, inputTokens: 6, outputTokens: 3 } });
    options.onProgress?.({ type: 'completed' });
    return 'resumed';
  };
  const h = await createKernelHarness(t, { runTask });
  const startedTask = await h.run(startRequest(h.board.id, 1, { requestId: 'p-1' }));
  await started.promise;
  await until(async () => (await h.run({ action: 'taskGet', id: h.board.id, taskId: startedTask.task.id })).task.drafts.length, n => n === 1);
  const paused = await h.run({ action: 'taskPause', id: h.board.id, taskId: startedTask.task.id, requestId: 'p-pause' });
  assert.equal(paused.ok, true);
  assert.equal(paused.task.status, 'paused');
  assert.equal(paused.task.pauseReason, 'user');
  assert.equal(paused.task.runs.length, 1);
  const run = paused.task.runs[0];
  assert.equal(run.status, 'cancelled');
  assert.equal(run.error.code, 'PAUSED');
  assert.equal(run.finalText, undefined);
  assert.equal(run.steps[0].status, 'cancelled');
  assert.equal(run.usage.available, true);
  assert.equal(run.usage.totals.inputTokens, 5);
  assert.equal(run.calls, 1);
  assert.equal(paused.task.drafts.length, 1);
  assert.equal(paused.task.drafts[0].currentRevision, 1);
  assert.equal(paused.task.drafts[0].label, 'AI 草稿');
  assert.equal(paused.task.usageTotals.calls, 1);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  const blob = await BlobFrom(h, paused.task);
  assert.equal(blob.content, '暂停前已经写好的草稿');
  assert.equal(invocations, 1);

  const replay = await h.run({ action: 'taskPause', id: h.board.id, taskId: startedTask.task.id, requestId: 'p-pause' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.task.status, 'paused');

  const resumed = await h.run({
    action: 'taskResume', id: h.board.id, taskId: startedTask.task.id, expectedRevision: 1, requestId: 'p-resume',
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.task.runs.length, 2);
  assert.equal(resumed.task.runs[1].attempt, 2);
  const done = await waitTask(h, h.board.id, startedTask.task.id, task => task.status === 'completed');
  assert.equal(done.task.runs.length, 2);
  assert.equal(done.task.runs[0].status, 'cancelled');
  assert.equal(done.task.runs[1].status, 'completed');
  assert.equal(done.task.runs[1].finalText, 'resumed');
  assert.equal(done.task.runs[1].steps[0].usage.inputTokens, 6);
  assert.equal(done.task.usageTotals.totals.inputTokens, 11);
  assert.equal(done.task.usageTotals.calls, 2);
  assert.equal(done.task.drafts.length, 1, 'draft survives pause/resume');
  assert.equal(invocations, 2);
  assert.match(prompts[1], /审阅报告/);
  assert.match(prompts[1], /PAUSED/);
  assert.equal(prompts[1].includes('C:\\'), false);
});

async function BlobFrom(harness, task) {
  const storage = createTaskStorage(harness.facility);
  try {
    const sha = task.drafts[0].revisions[0].sha256;
    return await storage.getBlob(sha);
  } finally { await storage.close(); }
}

test('cancel aborts active run, withdraws pending proposals, leaves drafts/history readable and cannot resume', async t => {
  const ready = Promise.withResolvers();
  let invocations = 0;
  const runTask = async (_ctx, options) => {
    invocations++;
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    const tool = options.tools.find(item => item.name === 'proposal_stage');
    options.onProgress?.({ type: 'tool', name: 'proposal_stage', step: 1 });
    const result = await tool.execute({
      summary: '取消测试提案', operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    options.onProgress?.({ type: 'result', name: 'proposal_stage', ok: true, step: 1 });
    ready.resolve();
    return waitAbort(options.signal);
  };
  const h = await createKernelHarness(t, { runTask });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'c-1' }));
  await ready.promise;
  await until(async () => (await h.run({ action: 'taskGet', id: h.board.id, taskId: started.task.id })).task.proposals.length, n => n === 1);
  const cancelled = await h.run({ action: 'taskCancel', id: h.board.id, taskId: started.task.id, requestId: 'c-cancel' });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.task.status, 'cancelled');
  assert.equal(cancelled.task.runs[0].status, 'cancelled');
  assert.equal(cancelled.task.runs[0].error.code, 'CANCELLED');
  assert.equal(cancelled.task.proposals[0].status, 'withdrawn');
  assert.equal(Object.hasOwn(cancelled.task, 'pauseReason'), false);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  assert.equal(invocations, 1);
  const replay = await h.run({ action: 'taskCancel', id: h.board.id, taskId: started.task.id, requestId: 'c-cancel' });
  assert.equal(replay.replayed, true);
  await assert.rejects(h.run({
    action: 'taskResume', id: h.board.id, taskId: started.task.id, expectedRevision: 1, requestId: 'c-resume',
  }), { code: 'INVALID' });
  await assert.rejects(h.run({
    action: 'taskCancel', id: h.board.id, taskId: started.task.id, requestId: 'c-again',
  }), { code: 'INVALID' });
  assert.equal((await h.run({ action: 'taskGet', id: h.board.id, taskId: started.task.id })).task.proposals[0].status, 'withdrawn');
});

test('cancelling an awaiting_review task withdraws pending proposals without touching a completed run', async t => {
  const runner = pendingRunner();
  const h = await createKernelHarness(t, { runTask: runner });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'cr-1' }));
  const waiting = await waitTask(h, h.board.id, started.task.id);
  assert.equal(waiting.task.status, 'awaiting_review');
  const cancelled = await h.run({ action: 'taskCancel', id: h.board.id, taskId: started.task.id, requestId: 'cr-cancel' });
  assert.equal(cancelled.task.status, 'cancelled');
  assert.equal(cancelled.task.runs[0].status, 'completed');
  assert.equal(cancelled.task.proposals[0].status, 'withdrawn');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
});

test('taskStopAll halts the board, cancels active runs with HALTED, clears the queue, blocks start/resume/approve until taskEnable', async t => {
  const calls = [];
  let invocation = 0;
  const firstReady = Promise.withResolvers();
  const runner = gatedRunner();
  const runTask = async (ctx, options) => {
    invocation++;
    if (invocation === 1) {
      options.onProgress?.({ type: 'started' });
      options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
      const tool = options.tools.find(item => item.name === 'proposal_stage');
      options.onProgress?.({ type: 'tool', name: 'proposal_stage', step: 1 });
      const result = await tool.execute({
        summary: '停止前待审提案',
        operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      options.onProgress?.({ type: 'result', name: 'proposal_stage', ok: true, step: 1 });
      firstReady.resolve();
      return waitAbort(options.signal);
    }
    const gate = Promise.withResolvers();
    runner.calls.push({ gate });
    return gate.promise;
  };
  const h = await createKernelHarness(t, { runTask, execution: { maxConcurrentRuns: 1, maxQueue: 2 } });
  const first = await h.run(startRequest(h.board.id, 1, { requestId: 's-1' }));
  const second = await h.run(restockRequest(h.board.id, 1, { requestId: 's-2' }));
  await firstReady.promise;
  await until(async () => (await h.run({ action: 'taskGet', id: h.board.id, taskId: first.task.id })).task.proposals.length, n => n === 1);
  const stopped = await h.run({ action: 'taskStopAll', id: h.board.id, requestId: 's-stop' });
  assert.deepEqual([stopped.ok, stopped.halted], [true, true]);
  assert.equal(typeof stopped.haltedAt, 'number');
  assert.equal(runner.calls.length, 0, 'second queued task never invoked');
  const firstAfter = await h.run({ action: 'taskGet', id: h.board.id, taskId: first.task.id });
  assert.equal(firstAfter.halted, true);
  assert.equal(firstAfter.task.status, 'awaiting_review');
  assert.equal(firstAfter.task.pauseReason, 'stop-all');
  assert.equal(firstAfter.task.runs[0].status, 'cancelled');
  assert.equal(firstAfter.task.runs[0].error.code, 'HALTED');
  assert.equal(firstAfter.task.proposals[0].status, 'pending');
  const secondAfter = await h.run({ action: 'taskGet', id: h.board.id, taskId: second.task.id });
  assert.equal(secondAfter.task.status, 'paused');
  assert.equal(secondAfter.task.pauseReason, 'stop-all');
  assert.equal(secondAfter.task.runs[0].status, 'cancelled');
  assert.equal(secondAfter.task.runs[0].error.code, 'HALTED');
  assert.equal(invocation, 1);

  await assert.rejects(h.run(startRequest(h.board.id, 1, { requestId: 's-blocked-start' })), { code: 'CANCELLED' });
  await assert.rejects(h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 's-blocked-approve',
    proposalId: firstAfter.task.proposals[0].id, decision: 'approve',
  }), { code: 'CANCELLED' });
  await assert.rejects(h.run({
    action: 'taskResume', id: h.board.id, taskId: second.task.id, expectedRevision: 1, requestId: 's-blocked-resume',
  }), { code: 'CANCELLED' });
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);
  const stopReplay = await h.run({ action: 'taskStopAll', id: h.board.id, requestId: 's-stop' });
  assert.equal(stopReplay.replayed, true);
  assert.equal(stopReplay.halted, true);

  const enabled = await h.run({ action: 'taskEnable', id: h.board.id, requestId: 's-enable' });
  assert.deepEqual([enabled.ok, enabled.halted], [true, false]);
  const enableReplay = await h.run({ action: 'taskEnable', id: h.board.id, requestId: 's-enable' });
  assert.deepEqual([enableReplay.replayed, enableReplay.halted], [true, false]);
  // Pending proposal survived halt; after enable approval succeeds and completes the task.
  const approved = await h.run({
    action: 'taskDecide', id: h.board.id, expectedRevision: 1, requestId: 's-approve',
    proposalId: firstAfter.task.proposals[0].id, decision: 'approve',
  });
  assert.equal(approved.outcome, 'committed');
  assert.equal(approved.task.status, 'completed');
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 2);
  // The paused queued task can now resume as a fresh run.
  const resumed = await h.run({
    action: 'taskResume', id: h.board.id, taskId: second.task.id, expectedRevision: 2, requestId: 's-resume',
  });
  assert.equal(resumed.task.runs.length, 2);
  await until(() => runner.calls.length, n => n === 1);
  runner.calls[0].gate.resolve('resumed-after-enable');
  const done = await waitTask(h, h.board.id, second.task.id, task => task.status === 'completed');
  assert.equal(done.task.runs[1].finalText, 'resumed-after-enable');
});

test('taskStopAll can pre-set halt with no tasks; old boards without execution@1 are unsupported and untouched', async t => {
  const h = await createKernelHarness(t, { runTask: scriptRunner(async () => 'DONE') });
  const stopped = await h.run({ action: 'taskStopAll', id: h.board.id, requestId: 'empty-stop' });
  assert.equal(stopped.halted, true);
  const list = await h.run({ action: 'taskList', id: h.board.id });
  assert.equal(list.halted, true);
  assert.equal(list.tasks.length, 0);
  await assert.rejects(h.run(restockRequest(h.board.id, 1, { requestId: 'halted-new' })), { code: 'CANCELLED' });
  await h.run({ action: 'taskEnable', id: h.board.id, requestId: 'empty-enable' });
  const started = await h.run(restockRequest(h.board.id, 1, { requestId: 'after-enable' }));
  assert.equal(started.ok, true);
  await waitTask(h, h.board.id, started.task.id);

  const plain = clone(sampleDefinition());
  delete plain.extensions;
  delete plain.execution;
  const legacy = await createKernelHarness(t, { definition: plain, data: boardB(), runTask: scriptRunner(async () => 'DONE') });
  const empty = await legacy.run({ action: 'taskList', id: legacy.board.id });
  assert.deepEqual([empty.ok, empty.halted, empty.tasks.length], [true, false, 0]);
  await assert.rejects(legacy.run(restockRequest(legacy.board.id, 1, { requestId: 'old-start' })), { code: 'UNSUPPORTED' });
  await assert.rejects(legacy.run({ action: 'taskStopAll', id: legacy.board.id, requestId: 'old-stop' }), { code: 'UNSUPPORTED' });
  assert.equal(legacy.facility.domains.has('dshome_tasks') && legacy.facility.domains.get('dshome_tasks').size > 0, false,
    'old board reads/writes create no task ledger');
});

test('peer disconnect, owner demotion and explicit revoke interrupt active runs without auto-resume', async t => {
  let invocations = 0;
  const gate = Promise.withResolvers();
  const waiters = [];
  const runTask = async (_ctx, options) => {
    invocations++;
    options.onProgress?.({ type: 'started' });
    waiters.push(options);
    if (invocations > 3) return 'manual-after-revoke';
    return waitAbort(options.signal);
  };
  const h = await createKernelHarness(t, { runTask, execution: { monitorMs: 30 } });
  const peer = new AbortController();
  let owner = true;
  const first = await h.runWithAccess(startRequest(h.board.id, 1, { requestId: 'd-1' }), peer.signal, () => owner);
  await until(() => invocations, n => n === 1);
  peer.abort();
  const paused1 = await waitTask(h, h.board.id, first.task.id, task => task.status === 'paused');
  assert.equal(paused1.task.pauseReason, 'disconnect');
  assert.equal(paused1.task.runs[0].status, 'interrupted');
  assert.equal(paused1.task.runs[0].error.code, 'INTERRUPTED');
  assert.equal(invocations, 1);
  assert.equal((await h.store.run({ action: 'get', id: h.board.id })).revision, 1);

  // Owner demotion without peer abort is caught by the controller/monitor.
  const peer2 = new AbortController();
  const second = await h.runWithAccess(startRequest(h.board.id, 1, { requestId: 'd-2' }), peer2.signal, () => owner);
  await until(() => invocations, n => n === 2);
  owner = false;
  const paused2 = await waitTask(h, h.board.id, second.task.id, task => task.status === 'paused');
  await until(async () => (await h.run({ action: 'taskGet', id: h.board.id, taskId: second.task.id })).task.runs[0].status,
    status => status === 'interrupted');
  const secondFinal = await h.run({ action: 'taskGet', id: h.board.id, taskId: second.task.id });
  assert.equal(secondFinal.task.pauseReason, 'revoked');
  assert.equal(invocations, 2);
  owner = true;

  // Explicit revoke interrupts a still-running peer and blocks new RPCs from it.
  const peer3 = new AbortController();
  const third = await h.runWithAccess(startRequest(h.board.id, 1, { requestId: 'd-3' }), peer3.signal, () => true);
  await until(() => invocations, n => n === 3);
  h.kernel.revoke(peer3.signal);
  const done3 = await waitTask(h, h.board.id, third.task.id, task => task.status === 'paused');
  assert.equal(done3.task.pauseReason, 'revoked');
  assert.equal(done3.task.runs[0].status, 'interrupted');
  peer3.abort();
  await assert.rejects(h.runWithAccess(restockRequest(h.board.id, 1, { requestId: 'd-blocked' }), peer3.signal, () => true), { code: 'DENIED' });

  // A paused task after revoke can only continue through an explicit new run.
  const resumed = await h.run({
    action: 'taskResume', id: h.board.id, taskId: first.task.id, expectedRevision: 1, requestId: 'd-resume',
  });
  assert.equal(resumed.task.runs.length, 2);
  const finished = await waitTask(h, h.board.id, first.task.id, task => task.status === 'completed');
  assert.equal(finished.task.runs[1].finalText, 'manual-after-revoke');
  assert.equal(finished.task.runs[0].status, 'interrupted');
});

test('dispose interrupts active runs, persists paused/interrupted and a reloaded kernel never auto-resumes', async t => {
  const facility = taskMemory();
  let invocations = 0;
  const runTask = async (_ctx, options) => {
    invocations++;
    options.onProgress?.({ type: 'started' });
    if (invocations === 1) return waitAbort(options.signal);
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onProgress?.({ type: 'completed' });
    return 'after-reload';
  };
  const h = await createKernelHarness(t, { facility, runTask });
  const started = await h.run(startRequest(h.board.id, 1, { requestId: 'r-1' }));
  await until(() => invocations, n => n === 1);
  await h.kernel.dispose();
  assert.equal(invocations, 1);
  const storage = createTaskStorage(facility);
  const raw = await storage.readLedger(h.board.id);
  await storage.close();
  assert.equal(raw.tasks[0].status, 'paused');
  assert.equal(raw.tasks[0].pauseReason, 'reload');
  assert.equal(Object.hasOwn(raw.tasks[0], 'activeRunId'), false);
  assert.equal(raw.tasks[0].runs[0].status, 'interrupted');
  assert.equal(raw.tasks[0].runs[0].error.code, 'INTERRUPTED');

  const kernel2 = createTaskKernel({
    store: h.store, facility, budget: createModelBudget(), runTask,
    authorizeModel: async () => {}, openSources: async () => { throw Error('unused'); },
  });
  t.after(() => kernel2.dispose());
  const access2 = { authorized: () => true, owner: () => true };
  const got = await kernel2.run({ action: 'taskGet', id: h.board.id, taskId: started.task.id }, access2);
  assert.equal(got.task.status, 'paused');
  assert.equal(got.task.pauseReason, 'reload');
  assert.equal(got.task.runs.length, 1);
  await delay(30);
  assert.equal(invocations, 1, 'opening the ledger schedules no model run');
  const resumed = await kernel2.run({
    action: 'taskResume', id: h.board.id, taskId: started.task.id, expectedRevision: 1, requestId: 'r-resume',
  }, access2);
  assert.equal(resumed.task.runs.length, 2);
  const done = await until(
    () => kernel2.run({ action: 'taskGet', id: h.board.id, taskId: started.task.id }, access2),
    result => result.task.status === 'completed', { message: 'reloaded task completion' });
  assert.equal(done.task.runs[1].finalText, 'after-reload');
  assert.equal(invocations, 2);
});

test('reopen normalization turns orphaned running/committing records into paused/uncertain without model calls; unknown versions fail closed', async t => {
  let invocations = 0;
  const h = await createKernelHarness(t, { runTask: waitingRunner(() => { invocations++; }) });
  const boardId = h.board.id;
  const task = makeTask({
    id: 'orphan-task', boardId, status: 'running', activeRunId: 'run-1', currentRunId: 'run-1',
    title: '遗留任务', goalSnapshot: '审阅遗留合同并起草报告。', inputs: [],
  });
  task.runs = [makeRun({ id: 'run-1', taskId: 'orphan-task', status: 'running', baseRevision: 1 })];
  task.proposals = [
    makeProposal(task, 'p-commit', {
      status: 'committing', runId: 'run-1', baseRevision: 1,
      commit: { requestId: 'tc_p-commit', payloadDigest: 'c'.repeat(64), startedAt: 1 },
    }),
    makeProposal(task, 'p-pending', { runId: 'run-1', baseRevision: 1, createdAt: 1001, updatedAt: 1001 }),
  ];
  const ledger = createBoardLedger({ boardId });
  ledger.tasks.push(task);
  const seedStorage = createTaskStorage(h.facility);
  await seedStorage.writeLedger(ledger);
  await seedStorage.close();

  const normalized = await h.run({ action: 'taskGet', id: boardId, taskId: 'orphan-task' });
  assert.equal(normalized.task.status, 'awaiting_review');
  assert.equal(normalized.task.pauseReason, 'restart');
  assert.equal(Object.hasOwn(normalized.task, 'activeRunId'), false);
  assert.equal(normalized.task.runs[0].status, 'interrupted');
  assert.equal(normalized.task.runs[0].error.code, 'INTERRUPTED');
  const committing = normalized.task.proposals.find(item => item.id === 'p-commit');
  const pending = normalized.task.proposals.find(item => item.id === 'p-pending');
  assert.equal(committing.status, 'uncertain');
  assert.equal(committing.error.code, 'UNCERTAIN');
  assert.equal(pending.status, 'pending');
  assert.equal(invocations, 0);
  const readBackStorage = createTaskStorage(h.facility);
  const persisted = await readBackStorage.readLedger(boardId);
  await readBackStorage.close();
  assert.equal(persisted.tasks[0].status, 'awaiting_review');
  assert.equal(persisted.tasks[0].runs[0].status, 'interrupted');
  assert.equal(persisted.tasks[0].proposals.find(item => item.id === 'p-commit').status, 'uncertain');

  // Unknown ledger version / malformed record: refuse to open and keep raw bytes.
  const raw = { version: 2, boardId, halted: false, tasks: [], receipts: {} };
  const rawText = JSON.stringify(raw);
  h.facility.domains.get('dshome_tasks').set(boardId, clone(raw));
  await assert.rejects(h.run({ action: 'taskList', id: boardId }), { code: 'UNAVAILABLE' });
  await assert.rejects(h.run(restockRequest(boardId, 1, { requestId: 'v2-start' })), { code: 'UNAVAILABLE' });
  assert.equal(JSON.stringify(h.facility.domains.get('dshome_tasks').get(boardId)), rawText);
  const malformed = { version: 1, boardId, halted: true, tasks: [], receipts: {} };
  h.facility.domains.get('dshome_tasks').set(boardId, clone(malformed));
  await assert.rejects(h.run({ action: 'taskGet', id: boardId, taskId: 'orphan-task' }), { code: 'UNAVAILABLE' });
  assert.deepEqual(h.facility.domains.get('dshome_tasks').get(boardId), malformed);
});

test('timeout, token budget, shared hourly step budget, missing usage and agent failures are classified without false success', async t => {
  // Timeout classification.
  const timeoutRunner = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    throw Object.assign(new Error('timeout'), { code: 'AGENT_TIMEOUT' });
  };
  const h1 = await createKernelHarness(t, { runTask: timeoutRunner });
  const start1 = await h1.run(startRequest(h1.board.id, 1, { requestId: 't-timeout' }));
  const timeoutTask = await waitTask(h1, h1.board.id, start1.task.id, task => task.status === 'failed');
  assert.equal(timeoutTask.task.runs[0].status, 'timed_out');
  assert.equal(timeoutTask.task.runs[0].error.code, 'TIMEOUT');
  assert.equal(timeoutTask.task.runs[0].steps[0].status, 'failed');
  assert.equal((await h1.store.run({ action: 'get', id: h1.board.id })).revision, 1);

  // Per-run token budget: usage over the role limit aborts the run as budget_exhausted.
  const small = clone(sampleDefinition());
  small.execution.roles.find(role => role.key === 'contract_reviewer').limits.maxTokensPerRun = 10;
  const budgetRunner = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onUsage?.({ step: 1, usage: { available: true, totalTokens: 11 } });
    return waitAbort(options.signal);
  };
  const h2 = await createKernelHarness(t, { definition: small, runTask: budgetRunner });
  const start2 = await h2.run(startRequest(h2.board.id, 1, { requestId: 't-budget' }));
  const finalBudget = await until(
    () => h2.run({ action: 'taskGet', id: h2.board.id, taskId: start2.task.id }),
    result => ['failed', 'completed', 'paused'].includes(result.task.status), { message: 'token budget task end' });
  assert.equal(finalBudget.task.status, 'failed');
  assert.equal(finalBudget.task.runs[0].status, 'budget_exhausted');
  assert.equal(finalBudget.task.runs[0].error.code, 'OVER_BUDGET');
  assert.equal(finalBudget.task.runs[0].steps[0].usage.totalTokens, 11);

  // Shared host budget: only one task step per hour reaches the model.
  const shared = createModelBudget({ maxTaskStepsPerHour: 1, maxCallsPerHour: 10 });
  const budgetAwareRunner = async (_ctx, options) => {
    let reservation;
    try { reservation = options.budget.reserve('task'); }
    catch { throw Object.assign(new Error('hourly task budget exhausted'), { code: 'AGENT_OVER_BUDGET' }); }
    reservation.start();
    reservation.settle({ inputTokens: 1, outputTokens: 1 });
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    options.onProgress?.({ type: 'completed' });
    return 'ok';
  };
  const h3 = await createKernelHarness(t, { runTask: budgetAwareRunner, budget: shared, data: boardB() });
  const first = await h3.run(restockRequest(h3.board.id, 1, { requestId: 't-shared-1' }));
  await waitTask(h3, h3.board.id, first.task.id, task => task.status === 'completed');
  const second = await h3.run(restockRequest(h3.board.id, 1, { requestId: 't-shared-2' }));
  const secondDone = await waitTask(h3, h3.board.id, second.task.id, task => task.status === 'failed');
  assert.equal(secondDone.task.runs[0].status, 'budget_exhausted');
  assert.equal(secondDone.task.runs[0].error.code, 'OVER_BUDGET');
  assert.equal(shared.snapshot().used.taskSteps, 1);

  // Missing provider usage is recorded as unavailable, never fabricated zeros.
  const unavailableRunner = scriptRunner(async ({ call, options, usage }) => {
    const wrote = await call('draft_write', { action: 'create', title: '无用量草稿', text: '内容' });
    assert.equal(wrote.ok, true);
    options.onUsage?.({ step: 1, usage: undefined });
    return '完成';
  });
  const h4 = await createKernelHarness(t, { runTask: unavailableRunner });
  const start4 = await h4.run(startRequest(h4.board.id, 1, { requestId: 't-unavailable' }));
  const done4 = await waitTask(h4, h4.board.id, start4.task.id, task => task.status === 'completed');
  assert.deepEqual(done4.task.runs[0].steps[0].usage, { available: false });
  assert.equal(done4.task.runs[0].usage.available, false);
  assert.equal(done4.task.runs[0].usage.calls, 1);
  assert.equal(done4.task.runs[0].usage.unavailableCalls, 1);
  assert.deepEqual(done4.task.runs[0].usage.totals, {});
  assert.deepEqual(done4.task.usageTotals.totals, {});
  assert.equal(JSON.stringify(done4.task).includes('cost'), false);

  // Agent isolation failure fails the run/task with a fixed code.
  const scopeRunner = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    throw Object.assign(new Error('scope violation'), { code: 'AGENT_SCOPE' });
  };
  const h5 = await createKernelHarness(t, { runTask: scopeRunner });
  const start5 = await h5.run(startRequest(h5.board.id, 1, { requestId: 't-scope' }));
  const scopeTask = await waitTask(h5, h5.board.id, start5.task.id, task => task.status === 'failed');
  assert.equal(scopeTask.task.runs[0].status, 'failed');
  assert.equal(scopeTask.task.runs[0].error.code, 'SCOPE');

  // Empty final text: accepted only after a draft/proposal output exists.
  const emptyWithOutput = scriptRunner(async ({ call }) => {
    const wrote = await call('draft_write', { action: 'create', title: '草稿', text: '有产物' });
    assert.equal(wrote.ok, true);
    return '';
  });
  const h6 = await createKernelHarness(t, { runTask: emptyWithOutput });
  const start6 = await h6.run(startRequest(h6.board.id, 1, { requestId: 't-empty-ok' }));
  const done6 = await waitTask(h6, h6.board.id, start6.task.id, task => task.status === 'completed');
  assert.equal(done6.task.runs[0].finalText, '');
  assert.equal(done6.task.drafts.length, 1);
  const emptyWithoutOutput = scriptRunner(async () => '');
  const h7 = await createKernelHarness(t, { runTask: emptyWithoutOutput });
  const start7 = await h7.run(startRequest(h7.board.id, 1, { requestId: 't-empty-fail' }));
  const failed7 = await waitTask(h7, h7.board.id, start7.task.id, task => task.status === 'failed');
  assert.equal(failed7.task.runs[0].status, 'failed');
  assert.equal(failed7.task.runs[0].error.code, 'FAILED');
  assert.equal(failed7.task.finalText, undefined);
});

test('route revocation and adapter limit failures stop before tools/retries with fixed failure states', async t => {
  let modelCalls = 0, modelInvocations = 0;
  const h1 = await createKernelHarness(t, {
    runTask: async () => { modelInvocations++; return 'SHOULD_NOT_RUN'; },
    execution: {
      authorizeModel: async () => {
        modelCalls++;
        if (modelCalls >= 2) throw Object.assign(new Error('route removed'), { code: 'AI_NO_MODEL' });
      },
    },
  });
  const started = await h1.run(restockRequest(h1.board.id, 1, { requestId: 'route-revoked' }));
  assert.equal(modelCalls, 1, 'taskStart validates the route once before admission');
  const failed = await waitTask(h1, h1.board.id, started.task.id, task => task.status === 'failed');
  assert.equal(modelCalls, 2, 'run start rechecks the route before calling the model');
  assert.equal(modelInvocations, 0);
  assert.equal(failed.task.runs[0].status, 'failed');
  assert.equal(failed.task.runs[0].error.code, 'NO_MODEL');
  assert.equal((await h1.store.run({ action: 'get', id: h1.board.id })).revision, 1);

  const limitRunner = async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - 1 });
    throw Object.assign(new Error('adapter limit'), { code: 'AGENT_LIMIT' });
  };
  const h2 = await createKernelHarness(t, { runTask: limitRunner });
  const limited = await h2.run(startRequest(h2.board.id, 1, { requestId: 'adapter-limit' }));
  const done = await waitTask(h2, h2.board.id, limited.task.id, task => task.status === 'failed');
  assert.equal(done.task.runs[0].status, 'budget_exhausted');
  assert.equal(done.task.runs[0].error.code, 'LIMIT');
  assert.equal(done.task.runs[0].steps[0].status, 'failed');
  assert.equal((await h2.store.run({ action: 'get', id: h2.board.id })).revision, 1);
});

function pendingRunner() {
  return scriptRunner(async ({ call }) => {
    const staged = await call('proposal_stage', {
      summary: '待取消', operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
    });
    assert.equal(staged.ok, true);
    return '已提交待审';
  });
}

test('停止命令命中自然结束的轮次，不撤回待审提案，也不能跨轮次生效', async t => {
  const h = await createKernelHarness(t, { runTask: pendingRunner() });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  const { task: pending } = await waitTask(h, id, task.id);
  const stop = { action: 'taskCancel', id, taskId: task.id, expectedRunId: task.currentRunId, requestId: 'stop' };
  assert.deepEqual((await h.run(stop)).task, pending);
  await h.run({ action: 'taskDecide', id, expectedRevision: 1, proposalId: pending.proposals[0].id, requestId: 'reject', decision: 'reject' });
  const resumed = await h.run({ action: 'taskResume', id, expectedRevision: 1, taskId: task.id, requestId: 'resume' });
  assert.notEqual(resumed.task.currentRunId, task.currentRunId);
  await assert.rejects(h.run(stop), { code: 'STALE' });
  assert.equal((await waitTask(h, id, task.id)).task.status, 'awaiting_review');
});

test('台账或草稿写入无报错却未持久化时，存储层拒绝确认', async t => {
  const facility = taskMemory({ beforePut(_name, _table, _id, _value, records) { records.set = () => {}; } });
  const storage = createTaskStorage(facility);
  t.after(() => storage.close());
  const ledger = createBoardLedger({ boardId: 'missing-write' });
  await assert.rejects(storage.writeLedger(ledger), { code: 'UNCERTAIN' });
  assert.equal(await storage.readLedger(ledger.boardId), null);
  const draft = makeDraftBlob('内容', { kind: 'text', title: '草稿', createdAt: 1 });
  await assert.rejects(storage.putBlob(draft.sha256, draft), { code: 'UNCERTAIN' });
  assert.equal(await storage.getBlob(draft.sha256), null);
});

test('续跑实际传给适配器的调用上限不得超过任务剩余额度，耗尽后拒绝再次排队', async t => {
  const limits = [];
  const h = await createKernelHarness(t, { runTask: scriptRunner(async ({ options, call }) => {
    limits.push(options.maxCalls);
    assert.equal((await call('board_describe')).ok, true);
    return 'done';
  }) });
  const id = h.board.id;
  const ledger = createBoardLedger({ boardId: id });
  const runs = [32, 32, 31].map((calls, i) => makeRun({
    id: 'r' + i, attempt: i + 1, calls, endedAt: 1001, status: 'completed',
  }));
  const task = makeTask({ boardId: id, status: 'completed', runs, inputs: [{ key: 'contract', table: 'contracts', rowIds: ['c1'] }] });
  ledger.tasks.push(task);
  const storage = createTaskStorage(h.facility);
  await storage.writeLedger(ledger);
  await storage.close();
  const resume = requestId => h.run({ action: 'taskResume', id, taskId: task.id, requestId, expectedRevision: 1 });
  await resume('last-call');
  const done = await waitTask(h, id, task.id);
  assert.equal(done.task.status, 'completed');
  assert.deepEqual(limits, [1]);
  assert.equal(done.task.runs.at(-1).maxCalls, 1);
  await assert.rejects(resume('over'), { code: 'OVER_BUDGET' });
  assert.equal(limits.length, 1);
});

test('完成八次后重复提交最后一次续跑返回原回执，新请求不占用第九次模型调用', async t => {
  let calls = 0;
  const h = await createKernelHarness(t, { runTask: scriptRunner(async () => { calls++; return 'done'; }) });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  const resume = requestId => h.run({ action: 'taskResume', id, taskId: task.id, requestId, expectedRevision: 1 });
  for (let attempt = 1; attempt <= 8; attempt++) {
    if (attempt > 1) await resume('resume-' + attempt);
    const done = await waitTask(h, id, task.id);
    assert.equal(done.task.runs.length, attempt);
  }
  assert.equal((await resume('resume-8')).replayed, true);
  await assert.rejects(resume('resume-9'), { code: 'OVER_BUDGET' });
  assert.equal(calls, 8);
});

test('第九个未结束任务不会入账，既有任务不被替换', async t => {
  const h = await createKernelHarness(t, { runTask: waitingRunner() });
  const { id } = h.board;
  const ids = [];
  for (let n = 0; n < 8; n++) {
    const { task } = await h.run(startRequest(id, 1, { requestId: 'start-' + n }));
    await h.run({ action: 'taskPause', id, taskId: task.id, requestId: 'pause-' + n });
    ids.push(task.id);
  }
  await assert.rejects(h.run(startRequest(id, 1, { requestId: 'extra' })), { code: 'CAPACITY' });
  assert.deepEqual((await h.run({ action: 'taskList', id })).tasks.map(t => t.id), ids);
});

test('空台的解除停止也有回执，迟到的重放不能解除后来的紧急停止', async t => {
  const h = await createKernelHarness(t);
  const { id } = h.board;
  const enable = () => h.run({ action: 'taskEnable', id, requestId: 'enable-empty' });
  assert.equal((await enable()).halted, false);
  await h.run({ action: 'taskStopAll', id, requestId: 'hold' });
  const replay = await enable();
  assert.equal(replay.replayed, true);
  assert.equal(replay.halted, true);
  await assert.rejects(h.run(startRequest(id, 1)), { code: 'CANCELLED' });
});

test('紧急停止等待旧任务退出期间已重新启用，迟到的停止应答报告当前状态', async t => {
  const entered = Promise.withResolvers(), stopping = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await createKernelHarness(t, { runTask: async (_ctx, { signal }) => {
    signal.addEventListener('abort', () => stopping.resolve(), { once: true });
    entered.resolve();
    await release.promise;
    return 'stopped';
  } });
  const { id } = h.board;
  await h.run(startRequest(id, 1));
  await entered.promise;
  const result = h.run({ action: 'taskStopAll', id, requestId: 'hold' });
  await stopping.promise;
  try { await h.run({ action: 'taskEnable', id, requestId: 'resume' }); }
  finally { release.resolve(); }
  const stopped = await result;
  assert.equal(stopped.halted, false);
  assert.equal(Object.hasOwn(stopped, 'haltedAt'), false);
});

test('紧急停止的台账写入丢失应答，仍会中止在途模型，重放可核对停止状态', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await createKernelHarness(t, { runTask: async (_ctx, { signal }) => {
    entered.resolve(signal);
    await release.promise;
    return 'stopped';
  } });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  const signal = await entered.promise;
  h.facility.hooks.afterPut = (_domain, table, _id, value) => {
    if (table === 'ledgers' && value.halted) {
      delete h.facility.hooks.afterPut;
      throw Object.assign(new Error(), { code: 'unknown-state' });
    }
  };
  const request = { action: 'taskStopAll', id, requestId: 'lost-stop' };
  try {
    await assert.rejects(h.run(request), { code: 'UNCERTAIN' });
    assert.equal(signal.aborted, true);
  } finally { release.resolve(); }
  const replay = await h.run(request);
  assert.equal(replay.replayed, true);
  assert.equal(replay.halted, true);
  assert.equal((await waitTask(h, id, task.id)).task.pauseReason, 'stop-all');
});

test('暂停写入已生效但应答丢失，旧请求重放不能暂停后来恢复的新一轮', async t => {
  const signals = [];
  const h = await createKernelHarness(t, { runTask: waitingRunner(({ signal }) => signals.push(signal)) });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  await until(() => signals.length, n => n === 1);
  h.facility.hooks.afterPut = (_domain, table, _id, value) => {
    if (table === 'ledgers' && value.tasks[0].status === 'paused') {
      delete h.facility.hooks.afterPut;
      throw Object.assign(new Error(), { code: 'unknown-state' });
    }
  };
  const pause = { action: 'taskPause', id, taskId: task.id, requestId: 'pause' };
  await assert.rejects(h.run(pause), { code: 'UNCERTAIN' });
  await h.run({ action: 'taskResume', id, taskId: task.id, expectedRevision: 1, requestId: 'resume' });
  await until(() => signals.length, n => n === 2);
  const replay = await h.run(pause);
  assert.equal(replay.replayed, true);
  assert.equal(replay.task.status, 'running');
  assert.equal(signals[1].aborted, false);
});

test('暂停与取消相撞，只确认实际执行的操作', async t => {
  const entered = Promise.withResolvers(), stopping = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await createKernelHarness(t, { runTask: async (_ctx, { signal }) => {
    signal.addEventListener('abort', () => stopping.resolve(), { once: true });
    entered.resolve();
    await release.promise;
  } });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  await entered.promise;
  const cmd = { action: 'taskPause', id, taskId: task.id, requestId: 'pause' };
  const first = h.run(cmd);
  await stopping.promise;
  const replay = h.run(cmd);
  const rejected = assert.rejects(h.run({ ...cmd, action: 'taskCancel', requestId: 'cancel' }), { code: 'STALE' });
  release.resolve();
  await rejected;
  assert.equal((await first).task.status, 'paused');
  assert.equal((await replay).replayed, true);
  assert.equal(Object.hasOwn(h.facility.domains.get('dshome_tasks').get(id).receipts, 'cancel'), false);
});

test('模型用量记录写入失败时终止执行，不将缺失计量的任务标为成功', async t => {
  let failed = false;
  const facility = taskMemory({ beforePut(_domain, table, _id, value) {
    if (table === 'ledgers' && !failed && value.tasks[0]?.runs[0]?.steps[0]?.usage) {
      failed = true;
      throw new Error('cannot record usage');
    }
  } });
  const h = await createKernelHarness(t, { facility, runTask: async (_ctx, opts) => {
    opts.onUsage({ step: 1, usage: { available: true, inputTokens: 25, outputTokens: 15 } });
    return 'done';
  } });
  const { id } = h.board;
  const { task } = await h.run(startRequest(id, 1));
  const done = await waitTask(h, id, task.id);
  assert.equal(failed, true);
  assert.equal(done.task.status, 'failed');
  assert.equal(done.task.runs[0].error.code, 'UNAVAILABLE');
});
