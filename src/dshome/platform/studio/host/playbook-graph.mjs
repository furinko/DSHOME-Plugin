import { build as buildPlan } from '../engine/schema.mjs';
import { materialize, checkData, checkUI, makeContext } from '../engine/runtime.mjs';
import { requestDigest } from '../execution/identity.mjs';

const TITLE_TAG = '[阶段:';
const MAX_STAGES_FALLBACK = 16;
const DEFAULT_LOOP_MAX_VISITS = 3;
const DEFINITION_DIGEST_MAX = 128;
const planWeakCache = new WeakMap();
const definitionDigests = new Map();

export function definitionDigest(board) {
  if (!board || typeof board.id !== 'string' || !board.id || !Number.isSafeInteger(board.revision)) {
    return requestDigest(board?.definition);
  }
  const key = `${board.id}:${board.revision}`;
  if (definitionDigests.has(key)) {
    const hit = definitionDigests.get(key);
    definitionDigests.delete(key);
    definitionDigests.set(key, hit);
    return hit;
  }
  const value = requestDigest(board.definition);
  definitionDigests.set(key, value);
  while (definitionDigests.size > DEFINITION_DIGEST_MAX) {
    definitionDigests.delete(definitionDigests.keys().next().value);
  }
  return value;
}

function graphScope(scope) {
  const local = scope ?? {};
  if (!local.indexes) local.indexes = new Map();
  return local;
}

function rowIndex(scope, rows) {
  const local = graphScope(scope);
  let byId = local.indexes.get(rows);
  if (!byId) {
    byId = new Map();
    for (const row of rows) if (!byId.has(row._id)) byId.set(row._id, row);
    local.indexes.set(rows, byId);
  }
  return byId;
}

function checkedDataFor(plan, data, scope) {
  const local = graphScope(scope);
  const checks = local.checks ?? (local.checks = new Map());
  const hit = checks.get(plan);
  if (hit && hit.dataRef === data) return hit.checked;
  const checked = checkData(plan, data);
  checks.set(plan, { dataRef: data, checked });
  return checked;
}

function compiledPlanFor(definition) {
  if (!definition || typeof definition !== 'object') return null;
  const hit = planWeakCache.get(definition);
  if (hit) return hit;
  const plan = buildPlan(definition);
  planWeakCache.set(definition, plan);
  return plan;
}

export function chainStepCap(stages) {
  const sum = (Array.isArray(stages) ? stages : []).reduce((n, s) => n + (s?.loop?.maxVisits ?? DEFAULT_LOOP_MAX_VISITS), 0);
  return Math.max(24, sum);
}

export function loopVisitKey(template, stage, pins = {}) {
  const singleTables = new Set();
  for (const inp of (Array.isArray(template?.inputs) ? template.inputs : [])) {
    if (inp && inp.multiple !== true && inp.required !== false && typeof inp.table === 'string') singleTables.add(inp.table);
  }
  const parts = [];
  for (const t of [...singleTables].sort()) {
    const ids = Array.isArray(pins?.[t]) ? pins[t] : [];
    if (ids.length) parts.push(t + ':' + ids.join(','));
  }
  return (stage?.key ?? '') + '@' + (parts.length ? parts.join('|') : '__chain__');
}

export function stageTaskTitle(stage) {
  return `${TITLE_TAG}${stage.key}] ${stage.label}`.slice(0, 160);
}

// Only the runner can supply stage metadata. Display titles are never authority.
export function belongsToStage(task, stage, definition) {
  return task?.stage?.key === stage.key && task.templateKey === stage.taskKey
    && task.stage.definition === definition;
}

export function needsReconciliation(summary) {
  return summary?.uncertainProposals > 0 || summary?.openProposals > summary?.pendingProposals;
}

export function currentPending(summary) {
  return summary?.currentBasePending ?? summary?.pendingProposals ?? 0;
}

export function stageSummaryFor(stageTasks, stage, summaries, definition) {
  const trackedId = stageTasks.get(stage.key);
  const matches = summaries.filter(s => belongsToStage(s, stage, definition));
  return matches.find(needsReconciliation)
    ?? matches.find(s => s.status === 'queued' || s.status === 'running')
    ?? matches.find(currentPending)
    ?? matches.find(s => s.id === trackedId)
    ?? matches.at(-1) ?? null;
}

export function nextStageKey(stages, stage) {
  if (!stage || !Array.isArray(stages)) return null;
  if (stage.next) return stages.some(s => s.key === stage.next) ? stage.next : null;
  const i = stages.findIndex(s => s.key === stage.key);
  return i >= 0 && i + 1 < stages.length ? stages[i + 1].key : null;
}

// Preview and launch merge an explicit selection identically. A running chain
// keeps its pinned outputs until the next deliberate start.
export function selectedPins(board, pins, selected) {
  const next = Object.assign(Object.create(null), pins);
  for (const [table, ids] of Object.entries(selected ?? {})) {
    if (board.data?.[table] && ids.length) next[table] = [...new Set(ids)];
  }
  return next;
}

// A missing selection and a lost target carry different intent. Never substitute
// a different row for a selection that has disappeared, even for optional inputs.
function targets(rows, requested, multiple = false, optional = false, scope) {
  const ids = [...new Set(requested ?? [])];
  if (ids.length) {
    const byId = rowIndex(scope, rows);
    if (ids.some(id => !byId.has(id))) return { reason: 'lost' };
    if (ids.length > (multiple ? 8 : 1)) return { reason: 'ambiguous' };
    return { ids };
  }
  if (optional) return { ids: [] };
  if (!multiple && rows.length > 1) return { reason: 'ambiguous' };
  return { ids: rows.slice(0, 8).map(row => row._id) };
}

export function rowLabels(board, table, ids, scope) {
  const primary = board.definition.tables.find(t => t.key === table)?.primary;
  const rows = board.data?.[table] ?? [];
  const byId = rowIndex(scope, rows);
  return ids.slice(0, 3).map(id => {
    const row = byId.get(id);
    return String((primary && row?.[primary]) || id).slice(0, 40);
  });
}

function targetMessage(board, table, reason, scope) {
  const label = board.definition.tables.find(t => t.key === table)?.label ?? table;
  const rows = board.data[table] ?? [];
  if (!rows.length) return `「${label}」表当前无记录，请先补齐数据`;
  const names = rowLabels(board, table, rows.slice(0, 3).map(r => r._id), scope);
  const detail = reason === 'lost' ? '原目标已不存在' : '存在多个候选';
  return `「${label}」${detail}，请重新选择目标（${names.join('、')}${rows.length > names.length ? '…' : ''}）`;
}

export function resolveStageInputs({ board, template, stage, selected = {}, pins = {} }, scope) {
  const local = graphScope(scope);
  const allowEmpty = new Set(stage.allowEmptyInputs);
  const inputs = [], skipped = [], missing = [];
  for (const inp of template.inputs ?? []) {
    const rows = board.data?.[inp.table] ?? [];
    const requested = (!inp.multiple && pins?.[inp.table]) || selected?.[inp.table];
    const { ids, reason } = targets(rows, requested, inp.multiple, inp.required === false, local);
    if (ids?.length) {
      inputs.push({ key: inp.key, rowIds: ids });
    } else if (!reason && (inp.required === false || allowEmpty.has(inp.key))) {
      skipped.push({ key: inp.key, label: inp.label, optional: inp.required === false });
    } else {
      const tableLabel = board.definition.tables.find(t => t.key === inp.table)?.label ?? inp.table;
      missing.push({ key: inp.key, label: inp.label, table: inp.table, tableLabel, reason: reason ?? 'empty' });
    }
  }
  const message = missing.length
    ? `阶段「${stage.label}」需要补选输入。${missing.map(m => targetMessage(board, m.table, m.reason, local)).join('。')}。`
    : null;
  return { ok: missing.length === 0, inputs, skipped, missing, message };
}

export function resolvePlaybookTransition({ board, stages, stage, pins = {} }, scope) {
  const fallback = nextStageKey(stages, stage);
  if (!board?.definition || !stage?.branches?.length) return { nextKey: fallback, matchedBranch: null };
  let plan;
  try { plan = compiledPlanFor(board.definition); } catch { return { nextKey: fallback, matchedBranch: null }; }
  const pStage = plan?.playbook?.stages?.find(s => s.key === stage.key);
  const branches = Array.isArray(pStage?.branches) ? pStage.branches : [];
  if (!branches.length) return { nextKey: fallback, matchedBranch: null };
  const local = graphScope(scope);
  let checked;
  try {
    checked = checkedDataFor(plan, board.data, local);
  } catch { return { nextKey: fallback, matchedBranch: null }; }
  let m;
  try {
    m = materialize(plan, checked, checkUI(plan, {}), null);
  } catch { return { nextKey: fallback, matchedBranch: null }; }
  const ctx = makeContext(m.result.rows, m.cache.errors);
  const allRows = m.result.rows ?? {};
  for (const br of branches) {
    const tRows = Array.isArray(allRows[br.table]) ? allRows[br.table] : [];
    const { ids, reason } = targets(tRows, pins[br.table], false, false, local);
    if (reason) return { nextKey: null, matchedBranch: null, blocked: targetMessage(board, br.table, reason, local) };
    const targetRows = tRows.filter(row => ids.includes(row._id));
    if (!targetRows.length) continue;
    let hit = false;
    try {
      for (const row of targetRows) {
        if (ctx.run(br.expr, row).value === true) { hit = true; break; }
      }
    } catch { hit = false; }
    if (hit && stages.some(s => s.key === br.next)) {
      return { nextKey: br.next, matchedBranch: { table: br.table, when: br.when, next: br.next } };
    }
  }
  return { nextKey: fallback, matchedBranch: null };
}

function inferOutputTable(task, roles) {
  const role = roles.get(task?.role);
  const create = role?.grants?.propose?.create;
  return Array.isArray(create) && create.length && typeof create[0]?.table === 'string' ? create[0].table : undefined;
}

export function stageDefinitionsFor(board) {
  const def = board?.definition ?? {};
  const taskList = Array.isArray(def.execution?.tasks) ? def.execution.tasks : [];
  const templates = new Map(taskList.map(t => [t.key, t]));
  if (Array.isArray(def.playbook?.stages) && def.playbook.stages.length) {
    return { hasPlaybook: true, isFallback: false, stages: def.playbook.stages, templates };
  }
  if (taskList.length) {
    const roles = new Map((Array.isArray(def.execution?.roles) ? def.execution.roles : []).map(r => [r.key, r]));
    const stages = taskList.slice(0, MAX_STAGES_FALLBACK).map(t => {
      const outputTable = inferOutputTable(t, roles);
      return { key: t.key, label: t.label, taskKey: t.key, ...(outputTable ? { outputTable } : {}) };
    });
    return { hasPlaybook: false, isFallback: true, stages, templates };
  }
  return { hasPlaybook: false, isFallback: false, stages: [], templates };
}

export function stageFocusViews(stage, board) {
  const viewKeys = new Set((board?.definition?.views ?? []).map(v => v.key));
  if (Array.isArray(stage.views) && stage.views.length) return stage.views.filter(v => viewKeys.has(v)).slice(0, 6);
  if (stage.outputTable) {
    const bound = (board?.definition?.views ?? []).filter(v => v.table === stage.outputTable).map(v => v.key).slice(0, 6);
    if (bound.length) return bound;
  }
  return [];
}
