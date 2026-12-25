import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_STATUS, TASK_STATUSES, TASK_TERMINAL_STATUSES, PAUSE_REASONS,
  RUN_STATUS, RUN_STATUSES, RUN_ACTIVE_STATUSES, RUN_TERMINAL_STATUSES,
  PROPOSAL_STATUS, PROPOSAL_STATUSES, PROPOSAL_OPEN_STATUSES, PROPOSAL_TERMINAL_STATUSES,
  PLAN_ITEM_STATUSES, STEP_STATUSES, TOOL_CALL_STATUSES,
  isTaskStatus, isTaskTerminal, isTaskNonTerminal, canTransitionTask, canPauseTask, canCancelTask, canResumeTaskStatus,
  isRunStatus, isRunTerminal, isRunActive, canCancelRun,
  isProposalStatus, isProposalOpen, isProposalTerminal, canTransitionProposal,
  canApproveProposal, canRejectProposal, canReconcileProposal, canWithdrawProposal,
  taskStatusAfterRunEnd, resumeTaskBlocker, canResumeTask, proposalBlockerForApprove, canApproveProposalOnBoard,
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
  for (const invalid of ['', undefined, null, 'unknown', 'done']) {
    assert.equal(isTaskStatus(invalid), false);
    assert.equal(isRunStatus(invalid), false);
    assert.equal(isProposalStatus(invalid), false);
  }
});

test('task transition edges and pause/resume/cancel guards match the design', () => {
  const positive = [
    ['queued', 'running'], ['queued', 'paused'], ['queued', 'cancelled'],
    ['running', 'completed'], ['running', 'awaiting_review'], ['running', 'paused'], ['running', 'failed'], ['running', 'cancelled'],
    ['awaiting_review', 'completed'], ['awaiting_review', 'paused'], ['awaiting_review', 'cancelled'],
    ['paused', 'queued'], ['paused', 'cancelled'],
    ['completed', 'queued'], ['failed', 'queued'], ['failed', 'cancelled'],
  ];
  for (const [from, to] of positive) assert.equal(canTransitionTask(from, to), true, `${from}→${to}`);
  const negative = [
    ['queued', 'completed'], ['queued', 'awaiting_review'], ['queued', 'failed'],
    ['running', 'queued'], ['running', 'running'],
    ['awaiting_review', 'running'], ['awaiting_review', 'failed'], ['awaiting_review', 'queued'],
    ['paused', 'running'], ['paused', 'completed'], ['paused', 'failed'], ['paused', 'awaiting_review'],
    ['completed', 'running'], ['completed', 'failed'], ['completed', 'cancelled'],
    ['failed', 'completed'], ['failed', 'awaiting_review'], ['failed', 'paused'],
    ['cancelled', 'queued'], ['cancelled', 'paused'], ['cancelled', 'completed'],
  ];
  for (const [from, to] of negative) assert.equal(canTransitionTask(from, to), false, `${from}→${to}`);
  assert.deepEqual(TASK_STATUSES.filter(isTaskTerminal), ['completed', 'failed', 'cancelled']);
  assert.deepEqual(TASK_STATUSES.filter(status => isTaskNonTerminal(status)), ['queued', 'running', 'awaiting_review', 'paused']);
  assert.deepEqual(TASK_STATUSES.filter(canPauseTask), ['queued', 'running']);
  assert.deepEqual(TASK_STATUSES.filter(canResumeTaskStatus), ['paused', 'completed', 'failed']);
  assert.deepEqual(TASK_STATUSES.filter(canCancelTask), ['queued', 'running', 'awaiting_review', 'paused', 'failed']);
});

test('run end status maps to the task result table and never cancels an open review', () => {
  assert.deepEqual(RUN_STATUSES.filter(isRunActive), ['queued', 'running']);
  assert.deepEqual(RUN_STATUSES.filter(isRunTerminal), ['completed', 'failed', 'timed_out', 'budget_exhausted', 'cancelled', 'interrupted']);
  assert.deepEqual(RUN_STATUSES.filter(canCancelRun), ['queued', 'running']);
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
    assert.equal(canResumeTask({ task: task(status) }), true);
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

test('proposal transition edges keep pending/committing/uncertain/stale/withdrawn terminal rules', () => {
  const positive = [
    ['pending', 'committing'], ['pending', 'rejected'], ['pending', 'stale'], ['pending', 'withdrawn'],
    ['committing', 'committed'], ['committing', 'uncertain'], ['committing', 'pending'], ['committing', 'stale'],
    ['uncertain', 'committed'], ['uncertain', 'stale'], ['uncertain', 'committing'],
  ];
  for (const [from, to] of positive) assert.equal(canTransitionProposal(from, to), true, `${from}→${to}`);
  const negative = [
    ['pending', 'committed'], ['pending', 'uncertain'], ['pending', 'pending'],
    ['committing', 'rejected'], ['committing', 'withdrawn'], ['committing', 'committing'],
    ['uncertain', 'pending'], ['uncertain', 'rejected'], ['uncertain', 'withdrawn'], ['uncertain', 'uncertain'],
    ['committed', 'pending'], ['committed', 'committing'], ['committed', 'stale'],
    ['rejected', 'pending'], ['rejected', 'withdrawn'],
    ['stale', 'pending'], ['stale', 'committing'], ['stale', 'withdrawn'],
    ['withdrawn', 'pending'], ['withdrawn', 'rejected'], ['withdrawn', 'stale'],
  ];
  for (const [from, to] of negative) assert.equal(canTransitionProposal(from, to), false, `${from}→${to}`);
  assert.deepEqual(PROPOSAL_STATUSES.filter(canApproveProposal), ['pending']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(canRejectProposal), ['pending']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(canWithdrawProposal), ['pending']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(canReconcileProposal), ['committing', 'uncertain']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(isProposalOpen), ['pending', 'committing', 'uncertain']);
  assert.deepEqual(PROPOSAL_STATUSES.filter(isProposalTerminal), ['committed', 'rejected', 'stale', 'withdrawn']);
});

test('approval guard requires pending proposal, current base revision and an enabled board', () => {
  const proposal = { status: 'pending', baseRevision: 7 };
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7 }), null);
  assert.equal(canApproveProposalOnBoard(proposal, { boardRevision: 7 }), true);
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 8 }), 'STALE');
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7, halted: true }), 'HALTED');
  assert.equal(proposalBlockerForApprove(proposal, { boardRevision: 7, archived: true }), 'INVALID');
  for (const status of ['committing', 'uncertain', 'committed', 'rejected', 'stale', 'withdrawn']) {
    assert.equal(proposalBlockerForApprove({ status, baseRevision: 7 }, { boardRevision: 7 }), 'INVALID');
  }
  assert.equal(proposalBlockerForApprove(null, { boardRevision: 7 }), 'INVALID');
});

