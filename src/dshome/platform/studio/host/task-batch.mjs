export function isCrudTaskProposal(proposal) {
  const ops = Array.isArray(proposal?.operations) ? proposal.operations : [];
  return ops.length > 0 && ops.every(op => op && (op.op === 'create' || op.op === 'update'));
}

export function pickBatchProposals(pending = [], boardRev) {
  const list = Array.isArray(pending) ? pending.filter(p => p && p.status === 'pending') : [];
  const stale = list.filter(p => p.baseRevision !== boardRev).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const committable = list.filter(p => p.baseRevision === boardRev).reverse()
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { stale, superseded: committable.slice(1), chosen: committable[0] ?? null };
}

export function batchOutcomeFor(decision, summary) {
  if (summary.stoppedReason === 'NOT_PENDING') return 'not_pending';
  if (summary.failedCount) return 'failed';
  if (decision === 'approve' && summary.approvedCount === 0 && summary.staleClosedCount > 0) return 'stale_closed';
  return decision;
}

export function formatBatchMessage(decision, summary, { feedback = '', noun = '提案' } = {}) {
  const label = noun || '提案';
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
      + (summary.supersededClosedCount ? `，清理 ${summary.supersededClosedCount} 项被覆盖提案` : '')
      + '。';
  }
  if (summary.staleClosedCount > 0) {
    return `所选提案基于旧版本（当前工作台已前进）已无法直接落表，已关闭 ${summary.staleClosedCount} 项失效提案（未重复写入数据）。`
      + (summary.remainingPending === 0 ? '本阶段已解锁，请点击「按最新版本重新生成本阶段」基于最新版本生成新提案。' : '');
  }
  return `批准未完成（${summary.failedCount} 项未成功落表，提案仍保留待处理，可重试或核对后处理）。`;
}

export async function executeTaskBatch({
  tasks, boardId, taskId, access, requestIdFor, decision, proposalId = null, feedback = '', requireCrud = false,
}) {
  const summary = {
    approvedCount: 0, staleClosedCount: 0, supersededClosedCount: 0, rejectedCount: 0, failedCount: 0,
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
    const pending = summary.task.proposals.filter(p => p.status === 'pending' && (!proposalId || p.id === proposalId));
    if (!pending.length) {
      summary.stoppedReason = 'NOT_PENDING';
      return summary;
    }
    const batch = decision === 'approve' ? pickBatchProposals(pending, summary.boardRevision) : null;
    if (requireCrud && batch?.chosen && !isCrudTaskProposal(batch.chosen)) {
      summary.stoppedReason = 'NON_CRUD';
      return summary;
    }
    const plan = batch ? [...batch.stale, ...batch.superseded] : pending;
    if (batch?.chosen) plan.push(batch.chosen);

    for (const p of plan) {
      const superseded = batch?.superseded.includes(p);
      const action = superseded ? 'reject' : decision;
      const note = superseded ? '同一任务有更新的完整提案' : feedback;
      let out;
      try {
        out = await tasks.run({
          action: 'taskDecide', id: boardId, expectedRevision: p.baseRevision,
          requestId: requestIdFor(action, p.id), proposalId: p.id, decision: action,
          ...(action === 'reject' && note ? { feedback: String(note).slice(0, 2000) } : {}),
        }, access);
      } catch (err) {
        out = { code: err?.code || 'FAILED' };
        if (action === 'approve' && out.code === 'STALE') {
          // A request ID conflict can also raise STALE without closing the proposal.
          await refresh();
          if (summary.task.proposals.some(item => item.id === p.id && item.status === 'stale')) out.outcome = 'stale';
        }
      }
      const outcome = out?.outcome ?? out?.proposal?.status ?? out?.code ?? 'FAILED';
      const result = { proposalId: p.id, ok: true, outcome };
      summary.results.push(result);
      if (action === 'reject' && outcome === 'rejected') {
        summary.rejectedCount++;
        if (superseded) summary.supersededClosedCount++;
      } else if (action === 'approve' && outcome === 'committed') {
        summary.approvedCount++;
        result.resultRevision = out.resultRevision ?? out.proposal?.resultRevision ?? null;
      } else if (action === 'approve' && outcome === 'stale') {
        summary.staleClosedCount++;
        result.ok = false;
        result.closed = true;
        summary.skipped.push({ proposalId: p.id, reason: '基于旧版本已失效并关闭' });
      } else {
        result.ok = false;
        if (out?.code) result.code = out.code;
        summary.stoppedReason = outcome;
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
