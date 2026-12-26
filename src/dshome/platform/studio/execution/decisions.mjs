// Decision transitions operate on a private ledger snapshot. The kernel owns
// serialization and durability, including the boundary before a board write.
import { isProposalOpen, isRunActive, PROPOSAL_STATUS as P, TASK_STATUS as T } from './model.mjs';
import { requestDigest } from './identity.mjs';

export function payloadDigest({ id: boardId, requestId, expectedRevision, actions }) {
  return requestDigest({ boardId, requestId, expectedRevision, actions });
}

export function matchesEdit(board, command) {
  if (board?.id !== command.id || board.revision !== command.expectedRevision + 1) return false;
  return command.actions.every(action => {
    const row = board.data?.[action.table]?.find(r => r._id === action.id);
    if (!row) return false;
    if (action.type !== 'add') return row[action.field] === action.value;
    return Object.entries(action.values).every(([key, value]) => row[key] === value);
  });
}

export function recordDecision({ task, proposal, request }, id, at, command) {
  const approval = {
    id, proposalId: proposal.id, actor: 'owner', requestId: request.requestId, decidedAt: at,
    decision: command ? 'approved' : 'rejected',
  };
  if (command) {
    approval.payloadDigest = payloadDigest(command);
    proposal.commit = { requestId: command.requestId, payloadDigest: approval.payloadDigest, startedAt: at };
    proposal.status = P.COMMITTING;
    proposal.updatedAt = Math.max(proposal.updatedAt, at);
    delete proposal.error;
  } else if (request.feedback !== undefined) {
    approval.feedback = request.feedback;
  }
  task.approvals.push(approval);
}

// Only a deterministic refusal of the initial store edit can undo the intent.
// A lost acknowledgement always leaves an approval and a stable receipt key.
export function restorePending({ request, ledger, task, proposal }, code, at) {
  proposal.status = P.PENDING;
  proposal.updatedAt = Math.max(proposal.updatedAt, at);
  delete proposal.commit;
  delete proposal.error;
  task.approvals = task.approvals.filter(a => a.requestId !== request.requestId);
  delete ledger.receipts[request.requestId];
  if (code === 'DENIED' || code === 'CANCELLED') {
    task.status = T.PAUSED;
    task.pauseReason = 'authorization-lost';
  }
}

export function settleDecision({ task, proposal }, status, at, revision) {
  const approval = task.approvals.findLast(a => a.proposalId === proposal.id && a.decision === 'approved');
  proposal.status = status;
  proposal.updatedAt = Math.max(proposal.updatedAt, at);
  if (status === P.COMMITTED) {
    proposal.resultRevision = revision;
    delete proposal.error;
    if (approval) {
      approval.resultRevision = revision;
      delete approval.error;
    }
  } else if (status === P.STALE || status === P.UNCERTAIN) {
    proposal.error = { code: status === P.STALE ? 'STALE' : 'UNCERTAIN' };
    if (approval) approval.error = proposal.error;
  }

  if (task.status === T.CANCELLED || task.runs.some(run => isRunActive(run.status))) return;
  if (task.proposals.some(p => isProposalOpen(p.status))) {
    task.status = T.AWAITING_REVIEW;
  } else if (status === P.COMMITTED) {
    task.status = T.COMPLETED;
    delete task.pauseReason;
  } else if (task.status === T.AWAITING_REVIEW) {
    task.status = T.PAUSED;
    task.pauseReason ??= 'user';
  }
}

export function decisionResult({ task, proposal }, extra = {}) {
  return {
    ok: true, outcome: proposal.status,
    proposal: structuredClone(proposal), task: structuredClone(task),
    ...extra,
  };
}
