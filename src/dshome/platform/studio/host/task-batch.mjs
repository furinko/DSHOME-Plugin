import { matchesPending } from '../execution/model.mjs';

export function isCrudTaskProposal(proposal) {
  const ops = Array.isArray(proposal?.operations) ? proposal.operations : [];
  return ops.length > 0 && ops.every(op => op && (op.op === 'create' || op.op === 'update'));
}

export function pickBatchProposals(pending = [], boardRev) {
  const list = Array.isArray(pending) ? pending.filter(p => p && p.status === 'pending') : [];
  const current = list.filter(p => p.baseRevision === boardRev);
  return {
    stale: list.filter(p => p.baseRevision !== boardRev),
    chosen: current.length === 1 ? current[0] : null,
    choiceRequired: current.length > 1,
  };
}

export function batchOutcomeFor(decision, summary) {
  if (summary.stoppedReason === 'NOT_PENDING') return 'not_pending';
  if (summary.stoppedReason === 'UNCERTAIN') return 'uncertain';
  if (summary.failedCount) return 'failed';
  if (decision === 'approve' && summary.approvedCount === 0 && summary.staleClosedCount > 0) return 'stale_closed';
  return decision;
}

export function formatBatchMessage(decision, summary, { feedback = '', noun = '提案' } = {}) {
  const label = noun || '提案';
  if (summary.stoppedReason === 'UNCERTAIN') return '提交结果尚不明确，请在任务面板核对回执，暂勿重试。';
  if (summary.stoppedReason === 'CHOICE_REQUIRED') return '有多份基于当前版本的提案，请核对后选择其中一份。';
  if (summary.failedCount) {
    const count = decision === 'reject' ? summary.rejectedCount : summary.approvedCount;
    return `本次${decision === 'reject' ? '驳回' : '批准'}了 ${count} 项${label}，操作已停止（${summary.stoppedReason}）。请核对提案状态。`;
  }
  if (decision === 'reject') {
    const head = summary.rejectedCount ? `已驳回 ${summary.rejectedCount} 项` : '已驳回';
    return `${head}${label}（未写入正式表）。` + (feedback ? ` 意见：${String(feedback).slice(0, 80)}` : '');
  }
  if (summary.approvedCount > 0) {
    return `已批准落表 ${summary.approvedCount} 项${label}`
      + (summary.staleClosedCount ? `，同时关闭 ${summary.staleClosedCount} 项旧版本失效提案` : '')
      + '。';
  }
  if (summary.staleClosedCount > 0) {
    return `所选提案基于旧版本（当前工作台已前进）已无法直接落表，已关闭 ${summary.staleClosedCount} 项失效提案（未重复写入数据）。`
      + (summary.remainingPending === 0 ? '本阶段已解锁，请点击「按最新版本重新生成本阶段」基于最新版本生成新提案。' : '');
  }
  return `批准未完成（${summary.failedCount} 项未成功落表，提案仍保留待处理，可重试或核对后处理）。`;
}

export async function executeTaskBatch({
  tasks, boardId, taskId, access, requestIdFor, decision, proposalId = null, expectedProposalIds, expectedRevision, expectedRunId,
  feedback = '', requireCrud = false, uniqueOnBoard = false,
}) {
  const summary = {
    approvedCount: 0, staleClosedCount: 0, rejectedCount: 0, failedCount: 0,
    results: [], skipped: [], remainingPending: 0, task: null, boardRevision: null, stoppedReason: null,
  };
  async function refresh() {
    const { task, boardRevision } = await tasks.run({ action: 'taskGet', id: boardId, taskId }, access);
    if (!task || !Number.isSafeInteger(boardRevision)) throw Object.assign(new Error(), { code: task ? 'INVALID' : 'NOT_FOUND' });
    summary.task = task;
    summary.boardRevision = boardRevision;
    summary.remainingPending = task.proposals.filter(p => p.status === 'pending').length;
  }

  // Freeze the selection before the first decision. A later proposal needs a fresh approval.
  try {
    await refresh();
    if ((expectedRunId && summary.task.currentRunId !== expectedRunId)
      || (expectedRevision != null && summary.boardRevision !== expectedRevision)
      || (expectedProposalIds && !matchesPending(summary.task, expectedProposalIds))) {
      summary.stoppedReason = 'STALE';
      summary.failedCount = 1;
      return summary;
    }
    const pending = summary.task.proposals.filter(p => p.status === 'pending' && (!proposalId || p.id === proposalId));
    if (!pending.length) {
      summary.stoppedReason = 'NOT_PENDING';
      return summary;
    }
    const batch = decision === 'approve' ? pickBatchProposals(pending, summary.boardRevision) : null;
    if (batch?.choiceRequired) {
      summary.stoppedReason = 'CHOICE_REQUIRED';
      summary.failedCount = 1;
      return summary;
    }
    if (requireCrud && batch?.chosen && !isCrudTaskProposal(batch.chosen)) {
      summary.stoppedReason = 'NON_CRUD';
      return summary;
    }
    const plan = batch?.stale ?? pending;
    if (batch?.chosen) plan.push(batch.chosen);

    const remaining = !proposalId && new Set(expectedProposalIds ?? pending.map(p => p.id));
    for (const p of plan) {
      let out;
      try {
        out = await tasks.run({
          action: 'taskDecide', id: boardId, expectedRevision: p.baseRevision,
          ...(remaining && { review: {
            taskId, proposalIds: [...remaining], boardRevision: summary.boardRevision,
            ...(expectedRunId && { runId: expectedRunId }), ...(uniqueOnBoard && { uniqueOnBoard: true }),
          } }),
          requestId: requestIdFor(decision, p.id), proposalId: p.id, decision,
          ...(decision === 'reject' && feedback ? { feedback: String(feedback).slice(0, 2000) } : {}),
        }, access);
      } catch (err) {
        out = { code: err?.code || 'FAILED' };
        if (decision === 'approve' && out.code === 'STALE') {
          // A request ID conflict can also raise STALE without closing the proposal.
          await refresh();
          if (summary.task.proposals.some(item => item.id === p.id && item.status === 'stale')) out.outcome = 'stale';
        }
      }
      const outcome = out?.outcome ?? out?.proposal?.status ?? out?.code ?? 'FAILED';
      const result = { proposalId: p.id, ok: true, outcome };
      summary.results.push(result);
      if (remaining) remaining.delete(p.id);
      if (decision === 'reject' && outcome === 'rejected') {
        summary.rejectedCount++;
      } else if (decision === 'approve' && outcome === 'committed') {
        summary.approvedCount++;
        result.resultRevision = out.resultRevision ?? out.proposal?.resultRevision ?? null;
      } else if (decision === 'approve' && outcome === 'stale') {
        summary.staleClosedCount++;
        result.ok = false;
        result.closed = true;
        summary.skipped.push({ proposalId: p.id, reason: '基于旧版本已失效并关闭' });
      } else {
        result.ok = false;
        if (out?.code) result.code = out.code;
        summary.stoppedReason = ['uncertain', 'committing'].includes(outcome) ? 'UNCERTAIN' : outcome;
        break;
      }
    }
    await refresh();
  } catch (err) {
    summary.stoppedReason ??= err?.code || 'FAILED';
  }
  if (summary.stoppedReason) summary.failedCount = 1;
  return summary;
}
