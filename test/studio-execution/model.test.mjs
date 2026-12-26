import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_STATUSES, TASK_TERMINAL_STATUSES, PAUSE_REASONS, RUN_STATUSES, RUN_ACTIVE_STATUSES,
  RUN_TERMINAL_STATUSES, PROPOSAL_STATUSES, PROPOSAL_OPEN_STATUSES, PROPOSAL_TERMINAL_STATUSES,
  PLAN_ITEM_STATUSES, STEP_STATUSES, TOOL_CALL_STATUSES, isTaskTerminal, canPauseTask, canCancelTask,
  canResumeTaskStatus, isRunTerminal, isRunActive, isProposalOpen, isProposalTerminal,
  canRejectProposal, canReconcileProposal, taskStatusAfterRunEnd, resumeTaskBlocker,
  proposalBlockerForApprove,
} from '../../src/dshome/platform/studio/execution/model.mjs';

test('state constants are the single complete vocabulary from design §2.3', () => {
  assert.deepEqual(TASK_STATUSES, ['queued', 'running', 'awaiting_review', 'paused', 'completed', 'failed', 'cancelled']);
  assert.deepEqual(TASK_TERMINAL_STATUSES, ['completed', 'failed', 'cancelled']);
  assert.deepEqual(RUN_STATUSES, ['queued', 'running', 'completed', 'failed', 'timed_out', 'budget_exhausted', 'cancelled', 'interrupted']);
  assert.deepEqual(RUN_ACTIVE_STATUSES, ['queued', 'running']);
  assert.deepEqual(RUN_TERMINAL_STATUSES, ['completed', 'failed', 'timed_out', 'budget_exhausted', 'cancelled', 'interrupted']);
  assert.deepEqual(PROPOSAL_STATUSES, ['pending', 'committing', 'uncertain', 'committed', 'rejected', 'stale', 'withdrawn']);
  assert.deepEqual(PROPOSAL_OPEN_STATUSES, ['pending', 'committing', 'uncertain']);
  assert.deepEqual(PROPOSAL_TERMINAL_STATUSES, ['committed', 'rejected', 'stale', 'withdrawn']);
  assert.deepEqual(PLAN_ITEM_STATUSES, ['pending', 'in_progress', 'done', 'blocked']);
  assert.deepEqual(STEP_STATUSES, ['running', 'completed', 'failed', 'cancelled']);
  assert.deepEqual(TOOL_CALL_STATUSES, ['pending', 'running', 'completed', 'failed', 'cancelled']);
  assert.ok(PAUSE_REASONS.includes('pause') && PAUSE_REASONS.includes('stop-all') && PAUSE_REASONS.includes('revoked'));
});

test('task guards apply to every persisted status', () => {
  assert.deepEqual(TASK_STATUSES.filter(isTaskTerminal), ['completed', 'failed', 'cancelled']);
  assert.deepEqual(TASK_STATUSES.filter(canPauseTask), ['queued', 'running']);
  assert.deepEqual(TASK_STATUSES.filter(canResumeTaskStatus), ['paused', 'completed', 'failed']);
  assert.deepEqual(TASK_STATUSES.filter(canCancelTask), ['queued', 'running', 'awaiting_review', 'paused', 'failed']);
});

test('run end status maps to the task result table and never cancels an open review', () => {
  assert.deepEqual(RUN_STATUSES.filter(isRunActive), ['queued', 'running']);
  assert.deepEqual(RUN_STATUSES.filter(isRunTerminal), ['completed', 'failed', 'timed_out', 'budget_exhausted', 'cancelled', 'interrupted']);
  assert.equal(taskStatusAfterRunEnd('completed'), 'completed');
  assert.equal(taskStatusAfterRunEnd('completed', { hasOpenProposal: true }), 'awaiting_review');
  assert.equal(taskStatusAfterRunEnd('cancelled'), 'paused');
  assert.equal(taskStatusAfterRunEnd('cancelled', { hasOpenProposal: true }), 'awaiting_review');
  assert.equal(taskStatusAfterRunEnd('interrupted'), 'paused');
  assert.equal(taskStatusAfterRunEnd('interrupted', { hasOpenProposal: true }), 'awaiting_review');
  for (const status of ['failed', 'timed_out', 'budget_exhausted']) {
    assert.equal(taskStatusAfterRunEnd(status), 'failed');
    assert.equal(taskStatusAfterRunEnd(status, { hasOpenProposal: true }), 'awaiting_review');
  }
  assert.equal(taskStatusAfterRunEnd('cancelled', { hasOpenProposal: true, taskCancelled: true }), 'cancelled');
  assert.equal(taskStatusAfterRunEnd('completed', { hasOpenProposal: true, taskCancelled: true }), 'cancelled');
  for (const active of ['queued', 'running']) {
    assert.throws(() => taskStatusAfterRunEnd(active), { code: 'INVALID' });
  }
});

test('resume guard rejects active statuses, unresolved proposals, halted/archived boards and stale definitions', () => {
  const task = status => ({ status });
  for (const status of ['paused', 'failed', 'completed']) {
    assert.equal(resumeTaskBlocker({ task: task(status) }), null);
  }
  for (const status of ['queued', 'running', 'awaiting_review', 'cancelled', 'unknown']) {
    assert.equal(resumeTaskBlocker({ task: task(status) }), 'INVALID');
  }
  assert.equal(resumeTaskBlocker({ task: task('paused'), halted: true }), 'HALTED');
  assert.equal(resumeTaskBlocker({ task: task('paused'), boardArchived: true }), 'INVALID');
  assert.equal(resumeTaskBlocker({ task: task('paused'), templateExists: false }), 'INVALID');
  assert.equal(resumeTaskBlocker({ task: task('paused'), roleExists: false }), 'INVALID');
  assert.equal(resumeTaskBlocker({ task: task('paused'), proposals: [{ status: 'pending' }] }), 'PENDING_REVIEW');
  assert.equal(resumeTaskBlocker({ task: task('paused'), proposals: [{ status: 'committing' }] }), 'UNCERTAIN');
  assert.equal(resumeTaskBlocker({ task: task('paused'), proposals: [{ status: 'uncertain' }] }), 'UNCERTAIN');
  assert.equal(resumeTaskBlocker({ task: task('paused'), proposals: [{ status: 'committed' }, { status: 'rejected' }, { status: 'stale' }, { status: 'withdrawn' }] }), null);
});

test('proposal guards keep unresolved writes separate from ordinary review', () => {
  assert.deepEqual(PROPOSAL_STATUSES.filter(canRejectProposal), ['pending']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(canReconcileProposal), ['committing', 'uncertain']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(isProposalOpen), ['pending', 'committing', 'uncertain']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(isProposalTerminal), ['committed', 'rejected', 'stale', 'withdrawn']);
});

test('approval guard requires pending proposal, current base revision and an enabled board', () => {
  const proposal = { status: 'pending', baseRevision: 7 };
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7 }), null);
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 8 }), 'STALE');
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7, halted: true }), 'HALTED');
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7, archived: true }), 'INVALID');
  for (const status of ['committing', 'uncertain', 'committed', 'rejected', 'stale', 'withdrawn']) {
    assert.equal(proposalBlockerForApprove({ status, baseRevision: 7 }, { boardRevision: 7 }), 'INVALID');
  }
  assert.equal(proposalBlockerForApprove(null, { boardRevision: 7 }), 'INVALID');
});
