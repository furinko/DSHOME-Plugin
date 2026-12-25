import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHostHarness, waitTask, until, scriptRunner, waitingRunner,
  startRequest, restockRequest,
} from './task-fixtures.mjs';

const hostRun = (host, request) => host.run(request, undefined, undefined, () => true);

test('taskStart replay returns the current task before board revision, halt or archive gates', async t => {
  let calls = 0;
  const h = await createHostHarness(t, { runTask: waitingRunner(() => { calls++; }) });
  const request = startRequest(h.board.id, 1, { requestId: 'replay-start-live' });
  const started = await hostRun(h.host, request);
  assert.equal(started.ok, true);
  await until(() => hostRun(h.host, { action: 'taskGet', id: h.board.id, taskId: started.task.id }),
    result => result.task.status === 'running' && result.task.runs[0].status === 'running', { message: 'running task' });
  assert.equal(calls, 1);

  const edited = await hostRun(h.host, {
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'unrelated-edit',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '合成合同（未受影响）' }],
  });
  assert.equal(edited.revision, 2);
  const replayAfterEdit = await hostRun(h.host, request);
  assert.equal(replayAfterEdit.ok, true);
  assert.equal(replayAfterEdit.replayed, true);
  assert.equal(replayAfterEdit.task.id, started.task.id);
  assert.equal(replayAfterEdit.task.runs.length, 1);
  assert.equal(calls, 1, 'replay never invokes the model runner again');

  const halted = await hostRun(h.host, { action: 'taskStopAll', id: h.board.id, requestId: 'halt-replay' });
  assert.equal(halted.halted, true);
  const replayWhileHalted = await hostRun(h.host, request);
  assert.equal(replayWhileHalted.replayed, true);
  assert.equal(replayWhileHalted.task.id, started.task.id);
  assert.equal(calls, 1);

  const archived = await hostRun(h.host, {
    action: 'archive', id: h.board.id, expectedRevision: 2, requestId: 'archive-replay', value: true,
  });
  assert.equal(archived.archived, true);
  const replayWhileArchived = await hostRun(h.host, request);
  assert.equal(replayWhileArchived.replayed, true);
  assert.equal(replayWhileArchived.task.id, started.task.id);
  assert.equal((await hostRun(h.host, { action: 'taskList', id: h.board.id })).tasks.length, 1);
  assert.equal(calls, 1);
});

test('taskStart replay after completion survives halt and archive without starting another task', async t => {
  let calls = 0;
  const h = await createHostHarness(t, { runTask: async (ctx, options) => { calls++; return 'DONE'; } });
  const request = restockRequest(h.board.id, 1, { requestId: 'replay-start-done' });
  const started = await hostRun(h.host, request);
  const done = await waitTask(h, h.board.id, started.task.id);
  assert.equal(done.task.status, 'completed');
  assert.equal(calls, 1);
  await hostRun(h.host, { action: 'taskStopAll', id: h.board.id, requestId: 'halt-done' });
  const afterHalt = await hostRun(h.host, request);
  assert.equal(afterHalt.replayed, true);
  assert.equal(afterHalt.task.id, started.task.id);
  assert.equal(afterHalt.task.status, 'completed');
  await hostRun(h.host, { action: 'archive', id: h.board.id, expectedRevision: 1, requestId: 'archive-done', value: true });
  const afterArchive = await hostRun(h.host, request);
  assert.equal(afterArchive.replayed, true);
  assert.equal(afterArchive.task.id, started.task.id);
  assert.equal(calls, 1);
  const list = await hostRun(h.host, { action: 'taskList', id: h.board.id });
  assert.equal(list.tasks.length, 1);
  assert.equal(list.archived, true);
  assert.equal(list.halted, true);
});

test('taskResume replay returns the current task before board revision, halt and archive gates', async t => {
  let calls = 0;
  const h = await createHostHarness(t, { runTask: waitingRunner(() => { calls++; }) });
  const started = await hostRun(h.host, startRequest(h.board.id, 1, { requestId: 'resume-base' }));
  await until(() => hostRun(h.host, { action: 'taskGet', id: h.board.id, taskId: started.task.id }),
    result => result.task.status === 'running' && result.task.runs[0].status === 'running', { message: 'first run' });
  const paused = await hostRun(h.host, {
    action: 'taskPause', id: h.board.id, taskId: started.task.id, requestId: 'pause-base',
  });
  assert.equal(paused.task.status, 'paused');
  assert.equal(calls, 1);
  const resumeRequest = {
    action: 'taskResume', id: h.board.id, taskId: started.task.id,
    expectedRevision: 1, requestId: 'replay-resume-live',
  };
  const resumed = await hostRun(h.host, resumeRequest);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.replayed, undefined);
  await until(() => hostRun(h.host, { action: 'taskGet', id: h.board.id, taskId: started.task.id }),
    result => result.task.status === 'running' && result.task.runs.length === 2 && result.task.runs[1].status === 'running',
    { message: 'second run' });
  assert.equal(calls, 2);

  const edited = await hostRun(h.host, {
    action: 'edit', id: h.board.id, expectedRevision: 1, requestId: 'edit-after-resume',
    actions: [{ type: 'edit', table: 'contracts', id: 'c1', field: 'title', value: '合成合同（未受影响）' }],
  });
  assert.equal(edited.revision, 2);
  const replayAfterEdit = await hostRun(h.host, resumeRequest);
  assert.equal(replayAfterEdit.replayed, true);
  assert.equal(replayAfterEdit.task.id, started.task.id);
  assert.equal(replayAfterEdit.task.runs.length, 2);
  assert.equal(calls, 2);

  await hostRun(h.host, { action: 'taskStopAll', id: h.board.id, requestId: 'halt-resume' });
  const replayWhileHalted = await hostRun(h.host, resumeRequest);
  assert.equal(replayWhileHalted.replayed, true);
  assert.equal(replayWhileHalted.task.runs.length, 2);
  await hostRun(h.host, { action: 'archive', id: h.board.id, expectedRevision: 2, requestId: 'archive-resume', value: true });
  const replayWhileArchived = await hostRun(h.host, resumeRequest);
  assert.equal(replayWhileArchived.replayed, true);
  assert.equal(replayWhileArchived.task.id, started.task.id);
  assert.equal(replayWhileArchived.task.runs.length, 2);
  assert.equal(calls, 2);

  // The same requestId with a different body is still rejected rather than replayed.
  await assert.rejects(hostRun(h.host, { ...resumeRequest, expectedRevision: 2 }), { code: 'STALE' });
  await assert.rejects(hostRun(h.host, { ...resumeRequest, requestId: 'resume-new-id', expectedRevision: 1 }), { code: 'STALE' });
});
