import { build as buildPlan } from '../engine/schema.mjs';
import { materialize, checkData, checkUI, makeContext } from '../engine/runtime.mjs';

const TITLE_TAG = '[阶段:';
const MAX_STAGES_FALLBACK = 16;
const DEFAULT_LOOP_MAX_VISITS = 3;
const planWeakCache = new WeakMap();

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

export function stageKeyFromTitle(title) {
  if (typeof title !== 'string' || !title.startsWith(TITLE_TAG)) return null;
  const end = title.indexOf(']');
  if (end <= TITLE_TAG.length) return null;
  return title.slice(TITLE_TAG.length, end);
}

export function findStageTaskSummary(summaries, stage) {
  const list = Array.isArray(summaries) ? summaries : [];
  return list
    .filter(s => s && stageKeyFromTitle(s.title) === stage?.key)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || String(b.id ?? '').localeCompare(String(a.id ?? '')))[0] ?? null;
}

export function stageSummaryFor(stageTasks, stage, summaries) {
  const list = Array.isArray(summaries) ? summaries : [];
  const trackedId = stageTasks instanceof Map ? stageTasks.get(stage?.key) : null;
  if (trackedId) {
    const hit = list.find(s => s && s.id === trackedId);
    if (hit) return hit;
  }
  return findStageTaskSummary(list, stage);
}

export function nextStageKey(stages, stage) {
  if (!stage || !Array.isArray(stages)) return null;
  if (stage.next) return stages.some(s => s.key === stage.next) ? stage.next : null;
  const i = stages.findIndex(s => s.key === stage.key);
  return i >= 0 && i + 1 < stages.length ? stages[i + 1].key : null;
}

export function resolveStageInputs({ board, template, stage, selected = {}, pins = null }) {
  const tableLabels = new Map((board?.definition?.tables ?? []).map(t => [t.key, t.label]));
  const allowEmpty = new Set(Array.isArray(stage?.allowEmptyInputs) ? stage.allowEmptyInputs : []);
  const declared = Array.isArray(template?.inputs) ? template.inputs : [];
  const inputs = [], skipped = [], missing = [];
  for (const inp of declared) {
    const rows = Array.isArray(board?.data?.[inp.table]) ? board.data[inp.table] : [];
    const ids = [];
    const seenId = new Set();
    for (const r of rows) {
      const id = r?._id;
      if (typeof id === 'string' && id && !seenId.has(id)) { seenId.add(id); ids.push(id); }
    }
    const idSet = new Set(ids);
    const selRaw = selected && typeof selected === 'object' && Array.isArray(selected[inp.table]) ? selected[inp.table] : [];
    const sel = [];
    const seenSel = new Set();
    for (const id of selRaw) {
      if (typeof id === 'string' && idSet.has(id) && !seenSel.has(id)) { seenSel.add(id); sel.push(id); }
    }
    const pinRaw = inp.multiple !== true && pins && Array.isArray(pins[inp.table]) ? pins[inp.table] : [];
    const pin = [];
    const seenPin = new Set();
    for (const id of pinRaw) {
      if (typeof id === 'string' && idSet.has(id) && !seenPin.has(id)) { seenPin.add(id); pin.push(id); }
    }
    const fallbackPool = inp.required === false ? [] : ids;
    const pool = inp.multiple === true
      ? (sel.length ? sel : fallbackPool)
      : (pin.length ? pin : (sel.length ? sel : fallbackPool));
    const picked = inp.multiple === true ? pool.slice(0, 8) : pool.slice(0, 1);
    if (picked.length) {
      inputs.push({ key: inp.key, rowIds: picked });
    } else if (inp.required === false) {
      skipped.push({ key: inp.key, label: inp.label, optional: true });
    } else if (allowEmpty.has(inp.key)) {
      skipped.push({ key: inp.key, label: inp.label, optional: false });
    } else {
      missing.push({ key: inp.key, label: inp.label, table: inp.table, tableLabel: tableLabels.get(inp.table) ?? inp.table });
    }
  }
  const message = missing.length
    ? `阶段「${stage.label}」缺少必填输入：${missing.map(m => `${m.label}（「${m.tableLabel}」表当前无记录）`).join('、')}。请先补齐对应表数据或调整该阶段输入配置。`
    : null;
  return { ok: missing.length === 0, inputs, skipped, missing, message };
}

export function resolvePlaybookTransition({ board, stages, stage, template = null, pins = {} }) {
  const fallback = nextStageKey(stages, stage);
  if (!board?.definition || !stage) return { nextKey: fallback, matchedBranch: null };
  let plan;
  try { plan = compiledPlanFor(board.definition); } catch { return { nextKey: fallback, matchedBranch: null }; }
  const pStage = plan?.playbook?.stages?.find(s => s.key === stage.key);
  const branches = Array.isArray(pStage?.branches) ? pStage.branches : [];
  if (!branches.length) return { nextKey: fallback, matchedBranch: null };
  let m;
  try {
    m = materialize(plan, checkData(plan, board.data), checkUI(plan, {}), null);
  } catch { return { nextKey: fallback, matchedBranch: null }; }
  const ctx = makeContext(m.result.rows, m.cache.errors);
  const allRows = m.result.rows ?? {};
  for (const br of branches) {
    const tRows = Array.isArray(allRows[br.table]) ? allRows[br.table] : [];
    const pinIds = (Array.isArray(pins[br.table]) ? pins[br.table] : []).filter(id => tRows.some(r => r._id === id));
    let ids = pinIds;
    if (!ids.length && template) {
      const singleKeys = new Set((template.inputs ?? []).filter(i => i.table === br.table && i.multiple !== true).map(i => i.key));
      if (singleKeys.size) {
        try {
          const r = resolveStageInputs({ board, template, stage, selected: {}, pins });
          ids = r.inputs.filter(i => singleKeys.has(i.key)).flatMap(i => i.rowIds);
        } catch { ids = []; }
      }
    }
    if (!ids.length && tRows.length === 1) ids = [tRows[0]._id];
    const idSet = new Set(ids);
    const targetRows = idSet.size ? tRows.filter(row => idSet.has(row._id)) : [];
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

export function briefProposal(p) {
  let creates = 0, updates = 0;
  for (const op of Array.isArray(p?.operations) ? p.operations : []) {
    if (op?.op === 'create') creates += 1;
    else if (op?.op === 'update') updates += 1;
  }
  return {
    proposalId: String(p?.id ?? ''), summary: String(p?.summary ?? '').slice(0, 240),
    creates, updates, baseRevision: p?.baseRevision ?? 0, status: String(p?.status ?? ''),
  };
}

export function stageSignature(stages) {
  return stages.map(s => `${s.key}:${s.taskKey}`).join('|');
}
