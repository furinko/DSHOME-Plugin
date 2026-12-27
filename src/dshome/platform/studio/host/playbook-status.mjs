import {
  currentPending, definitionDigest, loopVisitKey, needsReconciliation, nextStageKey, resolvePlaybookTransition, resolveStageInputs,
  rowLabels, selectedPins, stageDefinitionsFor, stageFocusViews, stageSummaryFor,
} from './playbook-graph.mjs';

const blocked = {
  needs_reconcile: '本阶段有提交结果待核对，请到任务面板核对回执后再运行。',
  running: '本阶段任务正在运行中',
  queued: '本阶段任务正在排队中（同板串行执行）',
  needs_review: '请先批准或处理本阶段待审提案',
};

export function playbookStatus(st, board, list, { focusStageKey = null, selected } = {}) {
  const summaries = list?.tasks;
  const halted = list?.halted === true;
  const defInfo = stageDefinitionsFor(board);
  const stages = defInfo.stages;
  if (!summaries || !stages.length) {
    return {
      ok: true, supported: false, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
      mode: st?.mode ?? 'step', pipelineActive: false, activeStageKey: null, autoApprove: Boolean(st?.approval), stages: [],
      notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
      reason: stages.length ? '当前环境未启用受控任务内核。' : '该工作台未声明 execution.tasks 受控任务模板，可先用工作台顶部的「改版工作台」补齐任务模板与阶段流程。',
    };
  }

  const scope = { indexes: new Map() };
  const stageTasks = st?.stageTasks ?? new Map();
  const signature = definitionDigest(board);
  const same = signature === st?.stageSignature;
  const pins = selectedPins(board, same ? st.pins : null, st?.pipeline ? null : selected);
  const focusKeyForNext = focusStageKey ?? st?.activeStageKey ?? stages[0].key;
  const outStages = stages.map(s => {
    const template = defInfo.templates.get(s.taskKey);
    const sum = stageSummaryFor(stageTasks, s, summaries, signature);
    const taskStatus = sum?.status ?? null;
    const pendingCount = sum?.pendingProposals ?? 0;
    const committableCount = currentPending(sum);
    const stalePendingCount = Math.max(0, pendingCount - committableCount);
    const committedInTask = sum?.committedProposals ?? 0;
    const resolved = template
      ? resolveStageInputs({ board, template, stage: s, selected: selected ?? st?.lastSelected, pins }, scope)
      : { ok: false, message: '阶段任务模板不存在。', missing: [] };

    let state = 'idle';
    if (needsReconciliation(sum)) state = 'needs_reconcile';
    else if (taskStatus === 'queued') state = 'queued';
    else if (taskStatus === 'running') state = 'running';
    else if (committableCount > 0) state = 'needs_review';
    else if (!resolved.ok) state = 'needs_input';
    else if (taskStatus === 'failed' || (st?.lastError?.stageKey === s.key && !st?.pipeline && st.lastError.code !== 'NEEDS_INPUT')) state = 'error';
    else if (taskStatus === 'completed') state = committedInTask === 0 ? 'no_change' : 'done';
    else if (taskStatus === 'paused') state = committedInTask > 0 ? 'done' : 'paused';

    const runDisabledReason = halted ? '本台已紧急停止，请先在任务面板解除。'
      : blocked[state] ?? (!resolved.ok ? resolved.message : board.archived ? '工作台已归档只读' : null);
    const rowCount = s.outputTable ? (board.data?.[s.outputTable]?.length ?? 0) : null;
    const nextKey = nextStageKey(stages, s);
    const trans = s.key === focusKeyForNext && s.branches?.length
      ? resolvePlaybookTransition({ board, stages, stage: s, pins }, scope)
      : { nextKey: s.branches?.length ? null : nextKey };

    return {
      key: s.key, label: s.label, taskKey: s.taskKey,
      nextKey, resolvedNextKey: trans.nextKey,
      ...(trans.blocked && { transitionBlocked: trans.blocked }),
      branchTargets: [...new Set((Array.isArray(s.branches) ? s.branches : []).map(b => b.next))],
      loopMaxVisits: s.loop?.maxVisits ?? null,
      visits: st?.loopVisits?.[loopVisitKey(template, s, pins)] ?? 0,
      views: stageFocusViews(s, board),
      outputTable: s.outputTable ?? null, rowCount,
      state, taskId: sum?.id ?? null, taskStatus,
      pendingProposals: pendingCount,
      stalePendingCount,
      pendingItems: sum?.pendingItems ?? [],
      canRun: !runDisabledReason, runDisabledReason,
      missingInputs: resolved.missing ?? [],
      inputPreview: (resolved.inputs ?? []).map(inp => {
        const decl = (template?.inputs ?? []).find(i => i.key === inp.key);
        return { key: inp.key, label: decl?.label ?? inp.key, count: inp.rowIds.length, labels: rowLabels(board, decl.table, inp.rowIds, scope) };
      }),
      committedCount: committedInTask,
    };
  });

  const activeStageKey = st?.activeStageKey && stages.some(s => s.key === st.activeStageKey)
    ? st.activeStageKey
    : (outStages.find(s => Object.hasOwn(blocked, s.state))?.key ?? outStages[0]?.key ?? null);
  return {
    ok: true, supported: true, halted, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
    mode: st?.mode ?? 'step', pipelineActive: Boolean(st?.pipeline),
    activeStageKey, stages: outStages,
    loopPause: st?.loopPause ?? null,
    autoApprove: Boolean(st?.approval),
    targets: summarizePins(board, pins, scope),
    notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
  };
}

function summarizePins(board, pins, scope) {
  const out = [];
  const tableDefs = new Map((board.definition?.tables ?? []).map(td => [td.key, td]));
  for (const [tk, ids] of Object.entries(pins ?? {})) {
    if (!Array.isArray(ids) || !ids.length || out.length >= 6) continue;
    const rows = Array.isArray(board.data?.[tk]) ? board.data[tk] : [];
    const byId = new Map(rows.map(r => [r._id, r]));
    const validIds = ids.filter(id => byId.has(id));
    if (!validIds.length) continue;
    const tDef = tableDefs.get(tk);
    out.push({
      table: tk, tableLabel: tDef?.label ?? tk, ids: validIds.slice(0, 8),
      labels: rowLabels(board, tk, validIds, scope),
    });
  }
  return out;
}
