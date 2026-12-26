import { randomUUID } from 'node:crypto';
import { isCrudTaskProposal } from './assistant-tasks.mjs';
import { build as buildPlan } from '../engine/schema.mjs';
import { materialize, checkData, checkUI, makeContext } from '../engine/runtime.mjs';

const ACTIVE_TASK = new Set(['queued', 'running']);
const TITLE_TAG = '[阶段:';
const MAX_STAGES_FALLBACK = 16;
const MAX_DETAIL_FETCH = 32;
const DEFAULT_LOOP_MAX_VISITS = 3;
const NO_PROGRESS_LIMIT = 3;
const planWeakCache = new WeakMap();

function compiledPlanFor(definition) {
  if (!definition || typeof definition !== 'object') return null;
  const hit = planWeakCache.get(definition);
  if (hit) return hit;
  const plan = buildPlan(definition);
  planWeakCache.set(definition, plan);
  return plan;
}

function chainStepCap(stages) {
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

function fail(code, message) {
  throw Object.assign(new Error(message), { code, publicMessage: message });
}

function own(obj, key) { return Object.hasOwn(obj, key); }

function cleanToken(raw) {
  return String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '').replace(/^[^A-Za-z0-9_-]+/, '');
}

function reqToken(prefix, raw) {
  const body = cleanToken(raw) || 'x';
  return `${prefix}${body}`.slice(0, 120).replace(/^[^A-Za-z0-9_-]+/, 'r');
}

export function stageTaskTitle(stage) {
  return `${TITLE_TAG}${stage.key}] ${stage.label}`.slice(0, 160);
}

function stageKeyFromTitle(title) {
  if (typeof title !== 'string' || !title.startsWith(TITLE_TAG)) return null;
  const end = title.indexOf(']');
  if (end <= TITLE_TAG.length) return null;
  return title.slice(TITLE_TAG.length, end);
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

export function pickBatchProposals(pending = [], boardRev) {
  const list = Array.isArray(pending) ? pending.filter(p => p && p.status === 'pending') : [];
  const stale = list.filter(p => p.baseRevision !== boardRev).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const committable = list.filter(p => p.baseRevision === boardRev)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { stale, superseded: committable.slice(1), chosen: committable[0] ?? null };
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

function stageFocusViews(stage, board) {
  const viewKeys = new Set((board?.definition?.views ?? []).map(v => v.key));
  if (Array.isArray(stage.views) && stage.views.length) return stage.views.filter(v => viewKeys.has(v)).slice(0, 6);
  if (stage.outputTable) {
    const bound = (board?.definition?.views ?? []).filter(v => v.table === stage.outputTable).map(v => v.key).slice(0, 6);
    if (bound.length) return bound;
  }
  return [];
}

function briefProposal(p) {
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

function stageSignature(stages) {
  return stages.map(s => `${s.key}:${s.taskKey}`).join('|');
}

export function createPlaybookRunner(deps, options = {}) {
  const { store, tasks } = deps;
  const lifeSignal = deps.lifeSignal ?? null;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const idFactory = typeof deps.idFactory === 'function' ? deps.idFactory : randomUUID;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 100 ? options.pollMs : 2500;
  const pumpThrottleMs = Number.isFinite(options.pumpThrottleMs) && options.pumpThrottleMs >= 0 ? options.pumpThrottleMs : 700;
  const useTimer = options.timer !== false;

  const boards = new Map();
  let disposed = false;
  let timer = null;

  function available() {
    return Boolean(tasks && Array.isArray(tasks.actions) && tasks.actions.includes('taskStart') && tasks.actions.includes('taskDecide'));
  }

  function stepCapFor(stages) {
    return Number.isSafeInteger(options.maxStepsThisRun) && options.maxStepsThisRun >= 1 ? options.maxStepsThisRun : chainStepCap(stages);
  }

  function ensureState(boardId) {
    let st = boards.get(boardId);
    if (!st) {
      st = {
        boardId, mode: 'step', pipelineActive: false, activeStageKey: null, route: null,
        recs: new Map(), stepsThisRun: 0, maxStepsThisRun: 24, runEpoch: 0, stageSignature: null,
        chainId: idFactory(),
        pins: Object.create(null), loopVisits: Object.create(null), loopPause: null, zeroCommitStreak: 0,
        autoApprove: false, autoApprovePump: null, lastAutoPumpAt: 0, autoApproveFailed: new Set(),
        lastNotice: null, lastError: null, runAbort: new AbortController(),
        ticking: null, lastTickAt: 0, peer: null, owner: null, stableSignal: null, updatedAt: now(),
      };
      boards.set(boardId, st);
    }
    return st;
  }

  function recFor(st, key) {
    let rec = st.recs.get(key);
    if (!rec) {
      rec = { taskId: null, taskStatus: null, startedAt: 0, updatedAt: 0, committed: 0, error: null, autoDecided: new Set(), committedProposalIds: new Set() };
      st.recs.set(key, rec);
    }
    return rec;
  }

  function applyCommittedPins(st, rec, task) {
    if (!st || !rec || !task || !Array.isArray(task.proposals)) return 0;
    if (!st.pins) st.pins = Object.create(null);
    if (!(rec.committedProposalIds instanceof Set)) rec.committedProposalIds = new Set();
    const fresh = task.proposals
      .filter(p => p && p.status === 'committed' && p.id && !rec.committedProposalIds.has(p.id))
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    if (!fresh.length) return 0;
    const created = new Map(), updated = new Map();
    for (const p of fresh) {
      rec.committedProposalIds.add(p.id);
      for (const op of (Array.isArray(p.operations) ? p.operations : [])) {
        if (!op || typeof op.table !== 'string') continue;
        if (op.op === 'create' && typeof op.rowId === 'string' && op.rowId) {
          if (!created.has(op.table)) created.set(op.table, []);
          created.get(op.table).push(op.rowId);
        } else if (op.op === 'update' && typeof op.id === 'string' && op.id) {
          if (!updated.has(op.table)) updated.set(op.table, []);
          updated.get(op.table).push(op.id);
        }
      }
    }
    for (const [table, ids] of created) st.pins[table] = [...new Set(ids)].slice(0, 8);
    for (const [table, ids] of updated) {
      if (!Array.isArray(st.pins[table]) || st.pins[table].length === 0) st.pins[table] = [...new Set(ids)].slice(0, 8);
    }
    return fresh.length;
  }

  function seedPinsFromSelected(st, board, selected) {
    if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return;
    if (!st.pins) st.pins = Object.create(null);
    for (const [tk, rawIds] of Object.entries(selected)) {
      if (!Array.isArray(rawIds)) continue;
      const rows = Array.isArray(board.data?.[tk]) ? board.data[tk] : null;
      if (!rows) continue;
      const valid = new Set(rows.map(r => r?._id).filter(id => typeof id === 'string' && id));
      const clean = [...new Set(rawIds.filter(id => typeof id === 'string' && valid.has(id)))].slice(0, 8);
      if (clean.length) st.pins[tk] = clean;
    }
  }

  function ownerAlive(st) {
    if (disposed || lifeSignal?.aborted) return false;
    try {
      if (st.peer?.aborted || st.stableSignal?.aborted) return false;
      return typeof st.owner !== 'function' || st.owner() === true;
    } catch { return false; }
  }

  function bgAccess(st) {
    const sigs = [lifeSignal, st.runAbort.signal].filter(Boolean);
    return {
      signal: sigs.length > 1 ? AbortSignal.any(sigs) : (sigs[0] ?? undefined),
      stable: st.stableSignal ?? lifeSignal ?? undefined,
      ...(st.peer ? { peer: st.peer } : {}),
      owner: st.owner ?? (() => true),
      authorized: () => !st.runAbort.signal.aborted && ownerAlive(st),
    };
  }

  function callStartAccess(st, access) {
    return {
      signal: access?.signal ?? st.runAbort.signal,
      stable: access?.stable ?? st.stableSignal ?? lifeSignal ?? undefined,
      ...(access?.peer ? { peer: access.peer } : {}),
      owner: access?.owner ?? st.owner ?? (() => true),
      authorized: () => !disposed && (typeof access?.authorized === 'function' ? access.authorized() : true),
    };
  }

  function bindCaller(st, access) {
    if (access?.stable) st.stableSignal = access.stable;
    else if (access?.peer) st.stableSignal = access.peer;
    if (access?.peer) st.peer = access.peer;
    if (typeof access?.owner === 'function') st.owner = access.owner;
  }

  function syncTimer() {
    if (!useTimer) return;
    const needed = !disposed && [...boards.values()].some(s => (s.pipelineActive && s.mode === 'auto') || (s.autoApprove && ownerAlive(s)));
    if (needed && !timer) {
      timer = setInterval(() => {
        for (const st of boards.values()) {
          if (st.pipelineActive && st.mode === 'auto') void tick(st.boardId).catch(() => {});
          else if (st.autoApprove) void pumpAutoApprove(st.boardId).catch(() => {});
        }
      }, pollMs);
      timer.unref?.();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function haltPipeline(st, message, code = 'STOPPED', extra = {}) {
    st.pipelineActive = false;
    st.mode = 'step';
    st.lastNotice = String(message).slice(0, 500);
    st.loopPause = null;
    st.lastError = { code, message: st.lastNotice, ...extra, at: now() };
    st.updatedAt = now();
    syncTimer();
  }

  async function readBoard(boardId, authorized) {
    const board = await store.run({ action: 'get', id: boardId }, authorized);
    return board;
  }

  async function resolveRoute(st, board, stage, opts, summaries) {
    if (typeof opts.provider === 'string' && opts.provider && typeof opts.model === 'string' && opts.model) {
      st.route = { provider: opts.provider, model: opts.model };
      return st.route;
    }
    if (st.route?.provider && st.route?.model) return st.route;
    const list = Array.isArray(summaries) ? summaries : [];
    const sameTpl = list.filter(s => s.templateKey === stage.taskKey && s.provider && s.model)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const anyTask = list.filter(s => s.provider && s.model).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const pick = sameTpl[0] ?? anyTask[0];
    if (pick) {
      st.route = { provider: pick.provider, model: pick.model };
      return st.route;
    }
    if (typeof deps.resolveCatalogRoute === 'function') {
      const cat = await deps.resolveCatalogRoute(board).catch(() => null);
      if (cat?.provider && cat?.model) {
        st.route = { provider: cat.provider, model: cat.model };
        return st.route;
      }
    }
    fail('NO_MODEL', '没有可用模型路线，请先确认模型可用或在发起时指定 provider 与 model。');
  }

  function findStageTaskSummary(summaries, stage, rec) {
    if (rec?.taskId) {
      const exact = summaries.find(s => s.id === rec.taskId);
      if (exact) return exact;
    }
    const tag = `${TITLE_TAG}${stage.key}]`;
    const matches = summaries.filter(s => typeof s.title === 'string' && s.title.startsWith(tag))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return matches[0] ?? null;
  }

  async function startStageRun(st, stage, opts, ka, summaries, accessForStart) {
    const freshBoard = await readBoard(st.boardId, accessForStart.authorized);
    if (freshBoard.archived === true) return { outcome: 'failed', message: '工作台已归档只读，不能发起阶段任务。' };
    const defInfo = stageDefinitionsFor(freshBoard);
    const template = defInfo.templates.get(stage.taskKey);
    if (!template) return { outcome: 'failed', message: `阶段「${stage.label}」引用的任务模板 ${stage.taskKey} 已不存在。` };

    const list = Array.isArray(summaries) ? summaries : [];
    const existing = findStageTaskSummary(list, stage, recFor(st, stage.key));
    if (existing && ACTIVE_TASK.has(existing.status)) {
      const rec = recFor(st, stage.key);
      rec.taskId = existing.id;
      rec.taskStatus = existing.status;
      return { outcome: 'already_running', taskId: existing.id, message: `阶段「${stage.label}」已有正在运行的任务，继续跟踪该任务而不重复发起。` };
    }
    if (existing && (existing.pendingProposals ?? 0) > 0) {
      let committableExisting = existing.pendingProposals;
      try {
        const dExist = await tasks.run({ action: 'taskGet', id: freshBoard.id, taskId: existing.id }, ka);
        const pExist = dExist?.task?.proposals ?? [];
        committableExisting = pExist.filter(p => p.status === 'pending' && p.baseRevision === freshBoard.revision).length;
      } catch { /* fall back to summary count conservatively */ }
      if (committableExisting > 0) {
        const rec = recFor(st, stage.key);
        rec.taskId = existing.id;
        rec.taskStatus = existing.status;
        return { outcome: 'needs_review', taskId: existing.id, message: `阶段「${stage.label}」还有 ${committableExisting} 项当前版本待审提案未处理，请先批准或处理后再重新发起。` };
      }
    }

    const resolved = resolveStageInputs({ board: freshBoard, template, stage, selected: opts.selected, pins: st.pins });
    if (!resolved.ok) {
      const rec = recFor(st, stage.key);
      rec.updatedAt = now();
      return { outcome: 'needs_input', message: resolved.message, missing: resolved.missing };
    }

    const route = await resolveRoute(st, freshBoard, stage, opts, list);
    const rawId = opts.deterministicId ? `${st.chainId}_${st.runEpoch}_${st.stepsThisRun}_${stage.key}` : (opts.requestId || idFactory());
    const req = {
      action: 'taskStart', id: freshBoard.id, expectedRevision: freshBoard.revision,
      requestId: reqToken('pbs_', rawId), templateKey: template.key,
      provider: route.provider, model: route.model, consent: true,
      title: stageTaskTitle(stage),
      ...(resolved.inputs.length ? { inputs: resolved.inputs } : {}),
      ...(resolved.skipped.length ? { allowMissingInputs: resolved.skipped.map(s => s.key) } : {}),
      ...(opts.root && template.allowRoot === true ? { root: opts.root } : {}),
    };
    const res = await tasks.run(req, ka);
    const task = res?.task;
    if (!task?.id) return { outcome: 'failed', message: '任务内核未返回任务实例。' };
    const rec = recFor(st, stage.key);
    rec.taskId = task.id;
    if (!st.loopVisits) st.loopVisits = Object.create(null);
    const vkStart = loopVisitKey(template, stage, st.pins ?? {});
    st.loopVisits[vkStart] = (st.loopVisits[vkStart] ?? 0) + 1;
    rec.taskStatus = task.status ?? 'queued';
    rec.startedAt = now();
    rec.updatedAt = now();
    rec.committed = 0;
    rec.error = null;
    rec.autoDecided = new Set();
    st.activeStageKey = stage.key;
    st.lastError = null;
    st.lastNotice = `已发起阶段「${stage.label}」任务，自动装配 ${resolved.inputs.length} 项输入。`;
    st.updatedAt = now();
    return { outcome: 'started', taskId: task.id, message: st.lastNotice };
  }

  async function pumpAutoApprove(boardId, kaOverride = null, opts = {}) {
    const st = boards.get(boardId);
    if (!st || !st.autoApprove || disposed || !available()) return { skipped: true };
    if (st.pipelineActive && st.mode === 'auto') return { skipped: true };
    if (st.autoApprovePump) return st.autoApprovePump;
    if (!opts.force && now() - (st.lastAutoPumpAt ?? 0) < Math.max(500, pumpThrottleMs)) return { skipped: true };
    if (!kaOverride && !ownerAlive(st)) return { skipped: true };
    st.lastAutoPumpAt = now();
    st.autoApprovePump = (async () => {
      const ka = kaOverride ?? bgAccess(st);
      const out = { approved: 0, closedStale: 0, closedSuperseded: 0, skippedNonCrud: 0 };
      let taskListRes;
      try { taskListRes = await tasks.run({ action: 'taskList', id: boardId }, ka); }
      catch { return out; }
      const summaries = (taskListRes.tasks ?? []).filter(s => s.pendingProposals > 0 && !ACTIVE_TASK.has(s.status)
        && (s.status === 'awaiting_review' || s.status === 'completed' || s.status === 'paused')
        && (stageKeyFromTitle(s.title) || [...st.recs.values()].some(rc => rc.taskId === s.id)));
      summaries.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
      let decisions = 0;
      for (const sum of summaries.slice(0, 6)) {
        if (decisions >= 12 || st.pipelineActive || !st.autoApprove || disposed) break;
        let task = null;
        try { const d = await tasks.run({ action: 'taskGet', id: boardId, taskId: sum.id }, ka); task = d?.task ?? null; } catch { continue; }
        if (!task || ACTIVE_TASK.has(task.status) || task.status === 'failed' || task.status === 'cancelled') continue;
        if ((task.proposals ?? []).some(p => ['committing', 'uncertain'].includes(p.status))) continue;
        const pending = (task.proposals ?? []).filter(p => p.status === 'pending');
        if (!pending.length) continue;
        let boardNow;
        try { boardNow = await readBoard(boardId, ka.authorized); } catch { continue; }
        const boardRev = boardNow.revision;
        const batch = pickBatchProposals(pending, boardRev);
        const rec = [...st.recs.values()].find(rc => rc.taskId === task.id) ?? (stageKeyFromTitle(task.title) ? recFor(st, stageKeyFromTitle(task.title)) : null);
        for (const p of batch.stale.slice(0, 8)) {
          if (decisions >= 12) break;
          decisions += 1;
          try {
            await tasks.run({
              action: 'taskDecide', id: boardId, expectedRevision: p.baseRevision,
              requestId: reqToken('pbr_', `${st.chainId}_${p.id}`), proposalId: p.id,
              decision: 'reject', feedback: `自动批准清理：提案基于旧版本 v${p.baseRevision} 已失效（当前 v${boardRev}），未写入数据`,
            }, ka);
            out.closedStale += 1;
          } catch {}
        }
        for (const p of batch.superseded.slice(0, 8)) {
          if (decisions >= 12) break;
          decisions += 1;
          try {
            await tasks.run({
              action: 'taskDecide', id: boardId, expectedRevision: p.baseRevision,
              requestId: reqToken('pbr_', `${st.chainId}_sup_${p.id}`), proposalId: p.id,
              decision: 'reject', feedback: '自动批准去重：被同一任务最后提交的完整提案覆盖',
            }, ka);
            out.closedSuperseded += 1;
          } catch {}
        }
        if (!batch.chosen || decisions >= 12) continue;
        const chosen = batch.chosen;
        if (!isCrudTaskProposal(chosen)) { out.skippedNonCrud += 1; continue; }
        if (st.autoApproveFailed.has(chosen.id)) continue;
        decisions += 1;
        let outDec = null, decErr = null;
        try {
          outDec = await tasks.run({
            action: 'taskDecide', id: boardId, expectedRevision: chosen.baseRevision,
            requestId: reqToken('pba_', `${st.chainId}_${chosen.id}`), proposalId: chosen.id, decision: 'approve',
          }, ka);
        } catch (err) { decErr = err; }
        const committed = outDec?.outcome === 'committed' || outDec?.proposal?.status === 'committed';
        if (committed) {
          out.approved += 1;
          if (rec) {
            rec.committed += 1;
            if (outDec.task) applyCommittedPins(st, rec, outDec.task);
          }
          st.lastError = null;
          st.lastNotice = `已按「自动批准提案」自动批准落表 1 项提案（当前 v${outDec.resultRevision ?? '最新'}）${out.closedStale + out.closedSuperseded ? `，并清理 ${out.closedStale + out.closedSuperseded} 项旧版本/被覆盖提案` : ''}。`;
        } else if (decErr?.code === 'STALE' || outDec?.outcome === 'stale') {
          out.closedStale += 1;
        } else {
          st.autoApproveFailed.add(chosen.id);
          st.lastNotice = `自动批准有 1 项提案未成功落表（${decErr?.code || outDec?.outcome || 'FAILED'}），已保留待人工核对，不会自动反复重试。`;
        }
      }
      if (!out.approved && (out.closedStale || out.closedSuperseded)) {
        st.lastNotice = `已自动清理 ${out.closedStale + out.closedSuperseded} 项旧版本失效/被覆盖提案，相关阶段已解锁，可重新运行生成新提案。`;
      }
      st.updatedAt = now();
      return out;
    })().finally(() => { st.autoApprovePump = null; });
    return st.autoApprovePump;
  }

  async function tick(boardId, { force = false } = {}) {
    const st = boards.get(boardId);
    if (!st || disposed || !st.pipelineActive || st.mode !== 'auto' || !available()) {
      return { pipelineActive: false };
    }
    if (st.ticking) return st.ticking;
    if (!force && now() - st.lastTickAt < pumpThrottleMs) return { pipelineActive: st.pipelineActive, throttled: true };
    st.lastTickAt = now();
    st.ticking = (async () => {
      const ka = bgAccess(st);
      outer: for (let iter = 0; iter < 32; iter++) {
        if (disposed || !st.pipelineActive || st.mode !== 'auto') break;
        if (!ownerAlive(st)) {
          haltPipeline(st, '连接或授权已失效，自动推进已停止。', 'DENIED');
          break;
        }
        let board;
        try { board = await readBoard(boardId, () => ownerAlive(st)); }
        catch (err) { haltPipeline(st, `读取工作台失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED'); break; }
        if (board.archived === true) { haltPipeline(st, '工作台已归档，自动推进已停止。', 'INVALID'); break; }
        const defInfo = stageDefinitionsFor(board);
        const stages = defInfo.stages;
        if (!stages.length) { haltPipeline(st, '工作台没有可执行的任务模板阶段，已切回手动。', 'UNSUPPORTED'); break; }
        if (st.stageSignature && st.stageSignature !== stageSignature(stages)) {
          haltPipeline(st, '阶段流程定义在运行中发生变更，已停止自动推进并切回手动，请确认后继续。', 'STALE');
          break;
        }
        st.stageSignature = stageSignature(stages);
        let stage = stages.find(s => s.key === st.activeStageKey) ?? stages[0];
        st.activeStageKey = stage.key;
        const template = defInfo.templates.get(stage.taskKey);
        if (!template) { haltPipeline(st, `阶段「${stage.label}」的任务模板已不存在，已切回手动。`, 'REFERENCE'); break; }
        const rec = recFor(st, stage.key);

        if (!rec.taskId) {
          let listRes;
          try { listRes = await tasks.run({ action: 'taskList', id: boardId }, ka); }
          catch (err) { haltPipeline(st, `读取任务台账失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED'); break; }
          const summaries = listRes.tasks ?? [];
          const tagPrefix = `${TITLE_TAG}${stage.key}]`;
          const sameStageSums = summaries.filter(s => typeof s.title === 'string' && s.title.startsWith(tagPrefix))
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
          let inflight = sameStageSums.find(s => ACTIVE_TASK.has(s.status)) ?? null;
          if (!inflight) {
            const reviewCandidates = sameStageSums.filter(s => (s.pendingProposals ?? 0) > 0).slice(0, 4);
            for (const cand of reviewCandidates) {
              try {
                const dc = await tasks.run({ action: 'taskGet', id: boardId, taskId: cand.id }, ka);
                const cp = dc?.task?.proposals ?? [];
                if (cp.some(p => p.status === 'pending' && p.baseRevision === board.revision)) { inflight = cand; break; }
              } catch { /* candidate may have been trimmed */ }
            }
          }
          if (inflight) {
            rec.taskId = inflight.id;
            rec.taskStatus = inflight.status;
          } else {
            let started;
            try {
              started = await startStageRun(st, stage, { deterministicId: true, selected: st.lastSelected, root: st.lastRoot }, ka, summaries, {
                authorized: ka.authorized,
              });
            } catch (err) {
              if (err?.code === 'STALE') {
                try {
                  started = await startStageRun(st, stage, { deterministicId: true, selected: st.lastSelected, root: st.lastRoot }, ka, summaries, {
                    authorized: ka.authorized,
                  });
                } catch (err2) { haltPipeline(st, `发起阶段任务失败（${err2?.code || 'FAILED'}），已切回手动。`, err2?.code || 'FAILED', { stageKey: stage.key }); break outer; }
              } else {
                haltPipeline(st, `发起阶段「${stage.label}」任务失败（${err?.code || 'FAILED'}）：${String(err?.publicMessage || err?.message || '').slice(0, 160)}`, err?.code || 'FAILED', { stageKey: stage.key });
                break outer;
              }
            }
            if (started.outcome === 'started') break;
            if (started.outcome === 'already_running' && started.taskId) { rec.taskId = started.taskId; continue; }
            haltPipeline(st, started.message || `阶段「${stage.label}」暂不能发起，已切回手动。`, started.outcome === 'needs_input' ? 'NEEDS_INPUT' : 'NEEDS_REVIEW', { stageKey: stage.key });
            break outer;
          }
        }

        let detail;
        try { detail = await tasks.run({ action: 'taskGet', id: boardId, taskId: rec.taskId }, ka); }
        catch (err) {
          if (err?.code === 'NOT_FOUND') { rec.taskId = null; continue; }
          haltPipeline(st, `读取阶段任务失败（${err?.code || 'FAILED'}），已切回手动。`, err?.code || 'FAILED');
          break outer;
        }
        const task = detail?.task;
        if (!task) { rec.taskId = null; continue; }
        rec.taskStatus = task.status;
        rec.updatedAt = now();
        applyCommittedPins(st, rec, task);
        const boardRev = detail.boardRevision ?? board.revision;

        if (ACTIVE_TASK.has(task.status)) break;
        if (task.status === 'failed') {
          const runErr = (task.runs ?? []).at(-1)?.error;
          const code = runErr?.code || 'FAILED';
          rec.error = code;
          haltPipeline(st, `阶段「${stage.label}」任务未完成（${code}），已停止自动推进并切回手动，请查看后手动处理。`, code, { stageKey: stage.key });
          break outer;
        }
        if (task.status === 'cancelled') {
          haltPipeline(st, `阶段「${stage.label}」任务已取消，自动推进已切回手动。`, 'CANCELLED', { stageKey: stage.key });
          break outer;
        }
        const openOrUncertain = (task.proposals ?? []).filter(p => ['committing', 'uncertain'].includes(p.status));
        if (openOrUncertain.length) {
          haltPipeline(st, `阶段「${stage.label}」有提案处于提交中或结果待对账状态，已切回手动，请核对后再继续。`, 'UNCERTAIN', { stageKey: stage.key });
          break outer;
        }
        const pending = (task.proposals ?? []).filter(p => p.status === 'pending');
        if (pending.length) {
          const batch = pickBatchProposals(pending, boardRev);
          const committedOnTaskNow = (task.proposals ?? []).filter(p => p.status === 'committed').length;
          if (!batch.chosen && committedOnTaskNow === 0) {
            haltPipeline(st, `阶段「${stage.label}」剩余 ${pending.length} 项待审提案基于旧版本（v${pending[0].baseRevision}，当前 v${boardRev}），无法直接落表；已切回手动，请重新运行本阶段生成新提案。`, 'STALE', { stageKey: stage.key });
            break outer;
          }
          const toClose = [...batch.stale.map(p => ({ p, why: `基于旧版本 v${p.baseRevision} 已失效（当前 v${boardRev}）` })), ...batch.superseded.map(p => ({ p, why: '同批多次提交，已被最后提交的完整提案覆盖' }))];
          if (toClose.length) {
            for (const item of toClose.slice(0, 12)) {
              try {
                await tasks.run({
                  action: 'taskDecide', id: boardId, expectedRevision: item.p.baseRevision,
                  requestId: reqToken('pbr_', `${st.chainId}_${item.p.id}`), proposalId: item.p.id,
                  decision: 'reject', feedback: `自动推进清理：${item.why}（未重复写入数据）`,
                }, ka);
              } catch { /* already closed concurrently */ }
            }
            st.lastNotice = `已自动清理 ${toClose.length} 项旧版本失效/被覆盖提案，继续处理本阶段剩余提案。`;
            st.lastError = null;
            st.updatedAt = now();
            continue;
          }
          const target = batch.chosen;
          if (!isCrudTaskProposal(target)) {
            haltPipeline(st, `阶段「${stage.label}」提案包含非标准增改操作，已切回手动交由你核对。`, 'NON_CRUD', { stageKey: stage.key });
            break outer;
          }
          if (rec.autoDecided.has(target.id)) {
            haltPipeline(st, `阶段「${stage.label}」提案自动落表未成功，已切回手动且不会自动重试，请人工处理。`, 'DECIDE_FAILED', { stageKey: stage.key });
            break outer;
          }
          rec.autoDecided.add(target.id);
          let out;
          try {
            out = await tasks.run({
              action: 'taskDecide', id: boardId, expectedRevision: target.baseRevision,
              requestId: reqToken('pbt_', `${st.chainId}_${target.id}_${target.baseRevision}`), proposalId: target.id, decision: 'approve',
            }, ka);
          } catch (err) {
            if (err?.code === 'STALE') continue;
            haltPipeline(st, `阶段「${stage.label}」提案自动批准失败（${err?.code || 'FAILED'}），已切回手动且不会自动重试。`, err?.code || 'FAILED', { stageKey: stage.key });
            break outer;
          }
          const committed = out?.outcome === 'committed' || out?.proposal?.status === 'committed';
          if (!committed) {
            if (out?.outcome === 'stale') continue;
            haltPipeline(st, `阶段「${stage.label}」提案落表结果为 ${out?.outcome || '未写入'}，已切回手动。`, 'DECIDE_FAILED', { stageKey: stage.key });
            break outer;
          }
          rec.committed += 1;
          st.zeroCommitStreak = 0;
          if (out.task) { rec.taskStatus = out.task.status; applyCommittedPins(st, rec, out.task); }
          st.lastNotice = `已自动批准落表「${stage.label}」1 项提案${out.resultRevision ? `（当前 v${out.resultRevision}）` : ''}。`;
          st.lastError = null;
          continue;
        }

        const committedInTask = (task.proposals ?? []).filter(p => p.status === 'committed').length;
        if (task.status === 'completed' || (task.status === 'paused' && committedInTask > 0)) {
          let noOpSkip = false;
          if (committedInTask === 0) {
            noOpSkip = true;
            const noChangePolicy = stage.onNoChange ?? 'continue';
            const streakAfter = (st.zeroCommitStreak ?? 0) + 1;
            st.zeroCommitStreak = streakAfter;
            if (noChangePolicy === 'pause' || streakAfter >= NO_PROGRESS_LIMIT) {
              const rawFinal = String((task.runs ?? []).at(-1)?.finalText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
              st.pipelineActive = false;
              st.mode = 'step';
              st.loopPause = null;
              st.lastNotice = (noChangePolicy === 'pause'
                ? `阶段「${stage.label}」完成但未产生落表提案（该阶段设置为无提案即停；目标可能已存在或无需写入）。${rawFinal ? `模型说明：${rawFinal}。` : ''}已暂停自动推进并切回手动，请查看后手动继续或调整目标。`
                : `连续 ${streakAfter} 个阶段完成但未产生落表提案（疑似连续空转），已自动熔断并暂停推进切回手动。${rawFinal ? `最近模型说明：${rawFinal}。` : ''}请核对目标后再次启动托管或调整阶段。`).slice(0, 600);
              st.lastError = null;
              st.updatedAt = now();
              syncTimer();
              break outer;
            }
          } else {
            st.zeroCommitStreak = 0;
          }
          const trans = resolvePlaybookTransition({ board, stages, stage, template, pins: st.pins ?? {} });
          const nextKey = trans.nextKey;
          if (!nextKey) {
            st.pipelineActive = false;
            st.loopPause = null;
            st.lastNotice = noOpSkip
              ? `阶段「${stage.label}」无新提案已跳过，后续阶段流程已走完。`
              : `阶段「${stage.label}」已完成，全部阶段流程已走完。`;
            st.lastError = null;
            st.updatedAt = now();
            break outer;
          }
          const targetStage = stages.find(s => s.key === nextKey);
          const maxVisits = targetStage?.loop?.maxVisits ?? DEFAULT_LOOP_MAX_VISITS;
          const targetTemplate = targetStage ? defInfo.templates.get(targetStage.taskKey) : null;
          const vkNext = targetStage ? loopVisitKey(targetTemplate, targetStage, st.pins ?? {}) : nextKey;
          const alreadyVisits = st.loopVisits?.[vkNext] ?? 0;
          if (alreadyVisits + 1 > maxVisits) {
            st.pipelineActive = false;
            st.mode = 'step';
            st.lastError = null;
            st.loopPause = { fromStageKey: stage.key, attemptedStageKey: nextKey, visits: alreadyVisits, maxVisits, at: now() };
            st.lastNotice = `阶段「${targetStage?.label ?? nextKey}」在本链已运行 ${alreadyVisits} 次（上限 ${maxVisits}），已暂停自动推进防循环并切回手动。可点击「继续自动推进」再跑一轮，或改选其他阶段处理。`;
            st.updatedAt = now();
            syncTimer();
            break outer;
          }
          if (st.stepsThisRun >= st.maxStepsThisRun) {
            haltPipeline(st, `单轮托管推进已达阶段步数上限（${st.maxStepsThisRun}），已自动暂停防循环并切回手动，如需继续请再次启动。`, 'LOOP_GUARD');
            break outer;
          }
          st.stepsThisRun += 1;
          st.activeStageKey = nextKey;
          recFor(st, nextKey).taskId = null;
          st.loopPause = null;
          st.lastNotice = noOpSkip
            ? `阶段「${stage.label}」本次未产生落表提案（目标已存在或无需写入），已自动跳过并继续进入「${targetStage?.label ?? nextKey}」。`
            : (trans.matchedBranch
              ? `阶段「${stage.label}」已完成，命中条件分支进入「${targetStage?.label ?? nextKey}」。`
              : `阶段「${stage.label}」已完成，自动进入下一阶段「${targetStage?.label ?? nextKey}」。`);
          continue;
        }

        if (task.status === 'paused') {
          haltPipeline(st, `阶段「${stage.label}」任务已暂停（无待批提案），已切回手动，请核对后手动继续。`, 'PAUSED', { stageKey: stage.key });
          break outer;
        }
        break;
      }
      return { pipelineActive: st.pipelineActive, activeStageKey: st.activeStageKey, notice: st.lastNotice };
    })().finally(() => {
      st.ticking = null;
      st.updatedAt = now();
      syncTimer();
    });
    return st.ticking;
  }

  async function buildStatus(st, board, ka, { focusStageKey = null, selected = st?.lastSelected ?? {} } = {}) {
    const defInfo = stageDefinitionsFor(board);
    const stages = defInfo.stages;
    if (!available() || !stages.length) {
      return {
        ok: true, supported: false, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
        mode: st?.mode ?? 'step', pipelineActive: false, activeStageKey: null, autoApprove: Boolean(st?.autoApprove), stages: [],
        notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
        reason: stages.length ? '当前环境未启用受控任务内核。' : '该工作台未声明 execution.tasks 受控任务模板，可先用「更多操作 → 交给助手修改」补齐任务模板与阶段流程。',
      };
    }
    const listRes = await tasks.run({ action: 'taskList', id: board.id }, ka);
    const summaries = listRes.tasks ?? [];
    const sumById = new Map(summaries.map(s => [s.id, s]));
    const byTagKey = new Map();
    for (const sum of summaries) {
      const k = stageKeyFromTitle(sum.title);
      if (!k) continue;
      const prev = byTagKey.get(k);
      if (!prev || (sum.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) byTagKey.set(k, sum);
    }

    const detailWanted = new Set();
    const prio = [];
    for (const s of stages) {
      const rec = st?.recs.get(s.key);
      const sum = (rec?.taskId ? sumById.get(rec.taskId) : null) ?? byTagKey.get(s.key) ?? null;
      const weight = (s.key === (focusStageKey ?? st?.activeStageKey) ? 4 : 0) + ((sum?.pendingProposals ?? 0) > 0 ? 2 : 0) + (rec?.taskId ? 1 : 0);
      prio.push({ key: s.key, sum, weight });
    }
    prio.sort((a, b) => b.weight - a.weight);
    for (const item of prio) {
      if (item.sum && (item.weight >= 3 || item.weight >= 2 && detailWanted.size < MAX_DETAIL_FETCH || item.sum.pendingProposals > 0 && detailWanted.size < MAX_DETAIL_FETCH)) {
        detailWanted.add(item.sum.id);
      }
    }

    const details = new Map();
    for (const taskId of detailWanted) {
      try {
        const d = await tasks.run({ action: 'taskGet', id: board.id, taskId }, ka);
        if (d?.task) details.set(taskId, d.task);
      } catch { /* task may have been trimmed */ }
    }
    if (st) {
      const trackedRecs = new Map([...st.recs.values()].filter(rc => rc.taskId).map(rc => [rc.taskId, rc]));
      const orderedTasks = [...details.values()].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
      for (const dTask of orderedTasks) {
        const rc = trackedRecs.get(dTask.id);
        if (rc) applyCommittedPins(st, rc, dTask);
      }
    }

    const focusKeyForNext = focusStageKey ?? st?.activeStageKey ?? null;
    const outStages = stages.map(s => {
      const template = defInfo.templates.get(s.taskKey);
      const rec = st?.recs.get(s.key);
      const sum = (rec?.taskId ? sumById.get(rec.taskId) : null) ?? byTagKey.get(s.key) ?? null;
      const detailTask = sum ? details.get(sum.id) : null;
      const taskStatus = detailTask?.status ?? sum?.status ?? rec?.taskStatus ?? null;
      const pendingProps = detailTask
        ? (detailTask.proposals ?? []).filter(p => p.status === 'pending')
        : [];
      const pendingCount = detailTask ? pendingProps.length : (sum?.pendingProposals ?? 0);
      const committableProps = detailTask ? pendingProps.filter(p => p.baseRevision === board.revision) : pendingProps;
      const committableCount = detailTask ? committableProps.length : pendingCount;
      const stalePendingCount = Math.max(0, pendingCount - committableCount);
      const resolved = template
        ? resolveStageInputs({ board, template, stage: s, selected, pins: st?.pins ?? null })
        : { ok: false, message: '阶段任务模板不存在。', missing: [] };

      const committedInTask = detailTask
        ? (detailTask.proposals ?? []).filter(p => p.status === 'committed').length
        : (rec?.committed ?? 0);
      let state = 'idle';
      if (taskStatus === 'queued') state = 'queued';
      else if (taskStatus === 'running') state = 'running';
      else if (committableCount > 0) state = 'needs_review';
      else if (!resolved.ok) state = 'needs_input';
      else if (taskStatus === 'failed' || (st?.lastError?.stageKey === s.key && !st?.pipelineActive && st.lastError.code !== 'NEEDS_INPUT')) state = 'error';
      else if (taskStatus === 'completed') state = committedInTask === 0 ? 'no_change' : 'done';
      else if (taskStatus === 'paused') state = committedInTask > 0 ? 'done' : 'paused';

      const rowCount = s.outputTable ? (Array.isArray(board.data?.[s.outputTable]) ? board.data[s.outputTable].length : 0) : null;
      const activeOrReview = state === 'running' || state === 'queued' || state === 'needs_review';
      const canRun = Boolean(template) && resolved.ok && !activeOrReview && board.archived !== true;
      const runDisabledReason = !template ? '阶段任务模板不存在'
        : state === 'running' ? '本阶段任务正在运行中'
          : state === 'queued' ? '本阶段任务正在排队中（同板串行执行）'
          : state === 'needs_review' ? '请先批准或处理本阶段待审提案'
            : !resolved.ok ? resolved.message
              : board.archived === true ? '工作台已归档只读' : null;

      return {
        key: s.key, label: s.label, taskKey: s.taskKey,
        nextKey: nextStageKey(stages, s),
        resolvedNextKey: s.key === focusKeyForNext
          ? (() => { try { return resolvePlaybookTransition({ board, stages, stage: s, template, pins: st?.pins ?? {} }).nextKey; } catch { return nextStageKey(stages, s); } })()
          : nextStageKey(stages, s),
        branchTargets: [...new Set((Array.isArray(s.branches) ? s.branches : []).map(b => b.next))],
        loopMaxVisits: s.loop?.maxVisits ?? null,
        visits: st?.loopVisits?.[loopVisitKey(template, s, st?.pins ?? {})] ?? 0,
        views: stageFocusViews(s, board),
        outputTable: s.outputTable ?? null, rowCount,
        state, taskId: sum?.id ?? null, taskStatus,
        pendingProposals: pendingCount,
        stalePendingCount,
        pendingItems: pendingProps.slice(0, 5).map(briefProposal),
        canRun, runDisabledReason,
        missingInputs: resolved.missing ?? [],
        inputPreview: (resolved.inputs ?? []).map(inp => {
          const decl = (template?.inputs ?? []).find(i => i.key === inp.key);
          return { key: inp.key, label: decl?.label ?? inp.key, count: inp.rowIds.length };
        }),
        committedCount: rec?.committed ?? 0,
      };
    });

    const activeStageKey = st?.activeStageKey && stages.some(s => s.key === st.activeStageKey)
      ? st.activeStageKey : (outStages.find(s => s.state === 'running' || s.state === 'queued' || s.state === 'needs_review')?.key ?? outStages[0]?.key ?? null);
    return {
      ok: true, supported: true, hasPlaybook: defInfo.hasPlaybook, isFallback: defInfo.isFallback,
      mode: st?.mode ?? 'step', pipelineActive: Boolean(st?.pipelineActive && st?.mode === 'auto'),
      activeStageKey, stages: outStages,
      loopPause: st?.loopPause ?? null,
      autoApprove: Boolean(st?.autoApprove),
      targets: (() => {
        const out = [];
        const pinEntries = st?.pins ? Object.entries(st.pins) : [];
        const tableDefs = new Map((board.definition?.tables ?? []).map(td => [td.key, td]));
        for (const [tk, ids] of pinEntries) {
          if (!Array.isArray(ids) || !ids.length || out.length >= 6) continue;
          const rows = Array.isArray(board.data?.[tk]) ? board.data[tk] : [];
          const byId = new Map(rows.map(r => [r._id, r]));
          const validIds = ids.filter(id => byId.has(id));
          if (!validIds.length) continue;
          const tDef = tableDefs.get(tk);
          out.push({
            table: tk, tableLabel: tDef?.label ?? tk, ids: validIds.slice(0, 8),
            labels: validIds.slice(0, 3).map(id => { const row = byId.get(id); const lv = tDef?.primary ? row[tDef.primary] : null; return String(lv ?? id).slice(0, 40); }),
          });
        }
        return out;
      })(),
      notice: st?.lastNotice ?? null, error: st?.lastError ?? null, revision: board.revision,
    };
  }

  async function run(r, access) {
    if (disposed || !access || typeof access.authorized !== 'function' || access.authorized() !== true) fail('DENIED', '当前连接没有本次操作的授权。');
    const boardId = r.id;
    if (r.action === 'playbookStatus') {
      let st = boards.get(boardId);
      if (st?.pipelineActive && st.mode === 'auto') {
        try { await tick(boardId, { force: false }); } catch { /* surfaced via status */ }
      } else if (st?.autoApprove) {
        const kaNow = { signal: access.signal, authorized: access.authorized, owner: access.owner, peer: access.peer, stable: access.stable };
        try { await pumpAutoApprove(boardId, kaNow); } catch { /* surfaced via status */ }
      }
      st = st ?? boards.get(boardId) ?? null;
      const ka = { signal: access.signal, authorized: access.authorized };
      return buildStatus(st, await readBoard(boardId, access.authorized), ka, { focusStageKey: r.focusStageKey ?? null, selected: r.selected ?? st?.lastSelected ?? {} });
    }

    bindCaller(stGuard(boardId), access);
    const st = boards.get(boardId);

    if (r.action === 'playbookStop') {
      st.pipelineActive = false;
      st.mode = 'step';
      st.loopPause = null;
      st.loopVisits = Object.create(null);
      st.runEpoch += 1;
      try { st.runAbort.abort(); } catch {}
      st.runAbort = new AbortController();
      const stoppedTasks = [];
      const ka = bgAccess(st);
      try {
        const listRes = await tasks.run({ action: 'taskList', id: boardId }, { signal: access.signal, authorized: access.authorized });
        const activeIds = new Set();
        for (const rec of st.recs.values()) {
          if (rec.taskId) {
            const sum = (listRes.tasks ?? []).find(s => s.id === rec.taskId);
            if (sum && ACTIVE_TASK.has(sum.status)) activeIds.add(sum.id);
          }
        }
        for (const sum of (listRes.tasks ?? [])) {
          if (stageKeyFromTitle(sum.title) && ACTIVE_TASK.has(sum.status)) activeIds.add(sum.id);
        }
        for (const taskId of [...activeIds].slice(0, 12)) {
          try {
            await tasks.run({ action: 'taskCancel', id: boardId, taskId, requestId: reqToken('pbc_', `${cleanToken(r.requestId)}_${taskId}`) },
              { signal: access.signal, authorized: access.authorized });
            stoppedTasks.push(taskId);
          } catch { /* already settled */ }
        }
      } catch { /* best-effort cancel; mode is already manual */ }
      st.lastNotice = `已停止自动推进并切回手动步进${stoppedTasks.length ? `，取消了 ${stoppedTasks.length} 个运行中的阶段任务` : ''}。`;
      st.lastError = null;
      st.updatedAt = now();
      syncTimer();
      const board = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, board, { signal: access.signal, authorized: access.authorized }, {})), lastAction: { outcome: 'stopped', stoppedTasks: stoppedTasks.length } };
    }

    if (!available()) fail('UNSUPPORTED', '当前环境未启用受控任务内核。');
    const board = await readBoard(boardId, access.authorized);
    if (Number.isSafeInteger(r.expectedRevision) && board.revision !== r.expectedRevision) fail('STALE', '工作台版本已变化，请刷新后再运行阶段。');
    if (board.archived === true) fail('INVALID', '工作台已归档只读。');

    const defInfo = stageDefinitionsFor(board);
    if (!defInfo.stages.length) fail('UNSUPPORTED', '该工作台未声明任务模板或阶段流程。');
    const stages = defInfo.stages;
    const stage = r.stageKey
      ? stages.find(s => s.key === r.stageKey)
      : (stages.find(s => s.key === st.activeStageKey) ?? stages[0]);
    if (!stage) fail('INVALID', `未找到阶段「${r.stageKey}」。`);

    if (r.action === 'playbookAutoApprove') {
      st.autoApprove = r.enabled === true;
      st.autoApproveFailed = new Set();
      st.lastError = null;
      if (st.autoApprove) {
        const kaPump = { signal: access.signal, authorized: access.authorized, owner: access.owner, peer: access.peer, stable: access.stable };
        try { await pumpAutoApprove(boardId, kaPump, { force: true }); } catch {}
      }
      st.lastNotice = st.autoApprove
        ? '已开启「自动批准提案」：本台阶段任务的 CRUD 提案在模型收尾后自动批准落表，并自动清理旧版本失效/被覆盖提案（不自动跳下一阶段；重启后恢复默认关闭）。'
        : '已关闭「自动批准提案」：手动步进下的提案恢复由你逐条批准。';
      syncTimer();
      const ka = { signal: access.signal, authorized: access.authorized };
      const freshBoard = await readBoard(boardId, access.authorized);
      return { ...(await buildStatus(st, freshBoard, ka, { focusStageKey: st.activeStageKey ?? null, selected: st.lastSelected })), lastAction: { outcome: st.autoApprove ? 'auto_approve_on' : 'auto_approve_off', enabled: st.autoApprove, message: st.lastNotice } };
    }

    if (r.action === 'playbookRun') {
      const kaList = { signal: access.signal, authorized: access.authorized };
      const listRes = await tasks.run({ action: 'taskList', id: boardId }, kaList);
      const summaries = listRes.tasks ?? [];
      const wasAutoActive = st.pipelineActive && st.mode === 'auto';
      const keyOfTask = sum => {
        const tagKey = stageKeyFromTitle(sum.title);
        if (tagKey && stages.some(s => s.key === tagKey)) return tagKey;
        for (const [k, rec] of st.recs.entries()) if (rec.taskId === sum.id && stages.some(s => s.key === k)) return k;
        return null;
      };
      const inflight = summaries.filter(s => ACTIVE_TASK.has(s.status)).map(sum => ({ sum, key: keyOfTask(sum) })).filter(x => x.key)
        .sort((a, b) => (a.sum.status === 'running' ? 0 : 1) - (b.sum.status === 'running' ? 0 : 1) || (a.sum.createdAt ?? 0) - (b.sum.createdAt ?? 0));
      const otherInflight = inflight.filter(x => x.key !== stage.key);

      if (r.mode) st.mode = r.mode;
      st.lastSelected = r.selected ?? st.lastSelected ?? {};
      st.loopPause = null;
      st.zeroCommitStreak = 0;
      seedPinsFromSelected(st, board, r.selected);
      st.lastRoot = typeof r.root === 'string' ? r.root : undefined;
      if (r.provider && r.model) st.route = { provider: r.provider, model: r.model };
      st.lastError = null;
      st.updatedAt = now();

      let lastAction;
      if (otherInflight.length > 0) {
        const chosen = otherInflight[0];
        const busyStage = stages.find(s => s.key === chosen.key);
        st.activeStageKey = chosen.key;
        recFor(st, chosen.key).taskId = chosen.sum.id;
        st.stageSignature = stageSignature(stages);
        st.pipelineActive = st.mode === 'auto';
        if (st.pipelineActive && !wasAutoActive) {
          st.stepsThisRun = 0;
          st.maxStepsThisRun = stepCapFor(stages);
          st.chainId = idFactory();
          st.runEpoch += 1;
          st.runAbort = new AbortController();
        }
        st.lastNotice = `本台已有阶段「${busyStage.label}」的任务正在${chosen.sum.status === 'queued' ? '排队' : '运行'}中，已改为跟随该任务而不重复发起（如需先运行其他阶段，请先点「停止」取消在途任务）。`;
        syncTimer();
        lastAction = { outcome: 'already_running', stageKey: chosen.key, taskId: chosen.sum.id, message: st.lastNotice };
        const freshBoardBusy = await readBoard(boardId, access.authorized);
        const snapBusy = await buildStatus(st, freshBoardBusy, { signal: access.signal, authorized: access.authorized }, { focusStageKey: chosen.key, selected: st.lastSelected });
        return { ...snapBusy, lastAction };
      }

      if (st.mode === 'auto') {
        st.pipelineActive = true;
        if (!wasAutoActive) {
          st.stepsThisRun = 0;
          st.maxStepsThisRun = stepCapFor(stages);
          st.loopVisits = Object.create(null);
          st.chainId = idFactory();
          st.runEpoch += 1;
          st.runAbort = new AbortController();
        }
        st.stageSignature = stageSignature(stages);
        st.activeStageKey = stage.key;
        recFor(st, stage.key).taskId = null;
        st.lastNotice = null;
        syncTimer();
        await tick(st.boardId, { force: true });
        lastAction = st.lastError ? { outcome: 'halted', message: st.lastError.message } : { outcome: st.pipelineActive ? 'running' : 'settled', message: st.lastNotice };
      } else {
        st.pipelineActive = false;
        st.activeStageKey = stage.key;
        st.lastNotice = null;
        const kaStart = callStartAccess(st, access);
        try {
          lastAction = await startStageRun(st, stage, { ...r, deterministicId: false }, kaStart, listRes.tasks ?? [], { authorized: kaStart.authorized });
        } catch (err) {
          st.lastError = { code: err?.code || 'FAILED', message: String(err?.publicMessage || err?.message || '发起失败'), stageKey: stage.key, at: now() };
          st.lastNotice = st.lastError.message;
          lastAction = { outcome: 'failed', code: st.lastError.code, message: st.lastError.message };
        }
      }
      const freshBoard = await readBoard(boardId, access.authorized);
      const snap = await buildStatus(st, freshBoard, { signal: access.signal, authorized: access.authorized }, { focusStageKey: st.activeStageKey ?? stage.key, selected: st.lastSelected });
      return { ...snap, lastAction };
    }

    if (r.action === 'playbookDecide') {
      st.lastError = null;
      st.loopPause = null;
      const stageKey = stage.key;
      const rec = recFor(st, stageKey);
      const ka = { signal: access.signal, authorized: access.authorized };
      let taskId = rec.taskId;
      if (!taskId) {
        const listRes = await tasks.run({ action: 'taskList', id: boardId }, ka);
        const sum = findStageTaskSummary(listRes.tasks ?? [], stage, rec);
        taskId = sum?.id ?? null;
        if (taskId) rec.taskId = taskId;
      }
      if (!taskId) {
        const snap = await buildStatus(st, board, ka, { focusStageKey: stage.key });
        return { ...snap, lastAction: { outcome: 'no_task', message: '本阶段还没有可审批的任务实例。' } };
      }

      const results = [], skipped = [];
      let curDetail = await tasks.run({ action: 'taskGet', id: boardId, taskId }, ka);
      let curTask = curDetail.task;
      let curRev = curDetail.boardRevision ?? board.revision;
      const initialPending = (curTask.proposals ?? []).filter(p => p.status === 'pending');
      if (r.proposalId && !initialPending.some(p => p.id === r.proposalId)) {
        const snap = await buildStatus(st, board, ka, { focusStageKey: stage.key });
        return { ...snap, lastAction: { outcome: 'not_pending', message: '该提案已不在待审状态，可能已被处理。' } };
      }

      let approvedCount = 0, hardFailedCount = 0, staleClosedCount = 0, supersededClosedCount = 0;
      const rejectOne = async (item, feedbackText, tagSuffix) => {
        try {
          const out = await tasks.run({
            action: 'taskDecide', id: boardId, expectedRevision: item.baseRevision,
            requestId: reqToken('pbd_', `${item.id}_${tagSuffix}_${idFactory().slice(0, 8)}`), proposalId: item.id,
            decision: 'reject',
            ...(feedbackText ? { feedback: feedbackText.slice(0, 2000) } : {}),
          }, ka);
          const outcome = out?.outcome ?? (out?.proposal?.status === 'rejected' ? 'rejected' : 'unknown');
          const ok = outcome === 'rejected' || out?.proposal?.status === 'rejected';
          results.push({ proposalId: item.id, ok, outcome });
          if (ok) supersededClosedCount += tagSuffix.startsWith('sup') ? 1 : 0;
          if (!ok) hardFailedCount += 1;
          return ok;
        } catch (err) {
          results.push({ proposalId: item.id, ok: false, outcome: String(err?.code || 'FAILED'), code: String(err?.code || 'FAILED') });
          hardFailedCount += 1;
          return false;
        }
      };
      const approveOne = async item => {
        try {
          const out = await tasks.run({
            action: 'taskDecide', id: boardId, expectedRevision: item.baseRevision,
            requestId: reqToken('pbd_', `${item.id}_${idFactory().slice(0, 8)}`), proposalId: item.id,
            decision: 'approve',
          }, ka);
          const outcome = out?.outcome ?? (out?.proposal?.status === 'committed' ? 'committed' : 'unknown');
          if (outcome === 'committed' || out?.proposal?.status === 'committed') {
            approvedCount += 1;
            results.push({ proposalId: item.id, ok: true, outcome: 'committed', resultRevision: out?.resultRevision ?? null });
            if (out?.task) curTask = out.task;
            if (Number.isSafeInteger(out?.resultRevision)) curRev = out.resultRevision;
            return 'committed';
          }
          if (outcome === 'stale') {
            staleClosedCount += 1;
            results.push({ proposalId: item.id, ok: false, outcome: 'stale', closed: true });
            skipped.push({ proposalId: item.id, reason: '基于旧版本已失效并关闭' });
            return 'stale';
          }
          hardFailedCount += 1;
          results.push({ proposalId: item.id, ok: false, outcome: String(outcome) });
          return 'failed';
        } catch (err) {
          if (err?.code === 'STALE') {
            staleClosedCount += 1;
            results.push({ proposalId: item.id, ok: false, outcome: 'stale', closed: true });
            skipped.push({ proposalId: item.id, reason: '基于旧版本已失效并关闭' });
            return 'stale';
          }
          hardFailedCount += 1;
          results.push({ proposalId: item.id, ok: false, outcome: String(err?.code || 'FAILED'), code: String(err?.code || 'FAILED') });
          return 'failed';
        }
      };

      if (r.decision === 'reject') {
        for (let i = 0; i < initialPending.filter(p => !r.proposalId || p.id === r.proposalId).length && i < 16; i++) {
          const list = initialPending.filter(p => !r.proposalId || p.id === r.proposalId);
          if (!list[i]) break;
          const ok = await rejectOne(list[i], typeof r.feedback === 'string' ? r.feedback.trim() : '', 'user');
          if (!ok) break;
        }
        // Count explicit user rejections separately from superseded cleanup for message clarity.
        supersededClosedCount = 0;
      } else if (r.proposalId) {
        const one = initialPending.find(p => p.id === r.proposalId);
        if (one) await approveOne(one);
      } else {
        for (let round = 0; round < 24; round++) {
          let dNow;
          try { dNow = await tasks.run({ action: 'taskGet', id: boardId, taskId }, ka); } catch { break; }
          curTask = dNow.task ?? curTask;
          curRev = dNow.boardRevision ?? curRev;
          const pNow = (curTask.proposals ?? []).filter(p => p.status === 'pending');
          if (!pNow.length || hardFailedCount) break;
          const batch = pickBatchProposals(pNow, curRev);
          if (batch.stale.length || batch.superseded.length) {
            for (const sp of batch.stale.slice(0, 8)) await approveOne(sp);
            for (const sp of batch.superseded.slice(0, 8)) await rejectOne(sp, '批量批准去重：被同一任务最后提交的完整提案覆盖', 'sup_batch');
            continue;
          }
          if (!batch.chosen) break;
          const res = await approveOne(batch.chosen);
          if (res === 'failed') break;
        }
      }

      let afterDetail;
      try { afterDetail = await tasks.run({ action: 'taskGet', id: boardId, taskId }, ka); } catch { afterDetail = curDetail; }
      const afterTask = afterDetail.task ?? curTask;
      applyCommittedPins(st, rec, afterTask);
      const remainPending = (afterTask.proposals ?? []).filter(p => p.status === 'pending');
      const failedCount = hardFailedCount;
      const committedAfter = (afterTask.proposals ?? []).filter(p => p.status === 'committed').length;
      if (r.decision === 'approve') {
        st.lastNotice = approvedCount > 0
          ? `已批准落表 ${approvedCount} 项阶段提案${staleClosedCount ? `，同时关闭 ${staleClosedCount} 项旧版本失效提案` : ''}${supersededClosedCount ? `，清理 ${supersededClosedCount} 项被覆盖提案` : ''}${failedCount ? `，${failedCount} 项未完成已停下` : ''}。`
          : staleClosedCount > 0
            ? `所选提案基于旧版本（当前工作台已前进）已无法直接落表，已关闭 ${staleClosedCount} 项失效提案（未重复写入数据）。${!remainPending.length ? '本阶段已解锁，请点击「按最新版本重新生成本阶段」基于最新版本生成新提案。' : ''}`
            : `批准未完成（${failedCount} 项未成功落表，提案仍保留待处理，可重试或核对后处理）。`;
      } else {
        st.lastNotice = `已驳回提案（未写入正式表）。${r.feedback ? ` 意见：${r.feedback.slice(0, 80)}` : ''}`;
      }

      let nextAction = null;
      const stageClean = (afterTask.status === 'completed' || (afterTask.status === 'paused' && committedAfter > 0)) && remainPending.length === 0 && !failedCount && approvedCount > 0;
      if (r.decision === 'approve' && r.continueNext === true) {
        if (approvedCount === 0 && staleClosedCount > 0 && !remainPending.length) {
          nextAction = { outcome: 'stale_closed', message: '该提案基于旧版本已失效并关闭，未自动跳阶段；请点击「按最新版本重新生成本阶段」生成新提案。' };
        } else if (!stageClean) {
          nextAction = { outcome: 'paused_review', message: afterTask.status === 'running' || afterTask.status === 'queued' ? '提案已处理，但当前阶段任务模型仍在运行，待任务完成后再继续下一阶段（或开启自动推进自动接力）。' : '仍有未处理完成或非完成态的提案，未自动进入下一阶段。' };
        } else {
          const boardForNext = await readBoard(boardId, access.authorized);
          const trans = resolvePlaybookTransition({ board: boardForNext, stages, stage, template: defInfo.templates.get(stage.taskKey), pins: st.pins ?? {} });
          const nextKey = trans.nextKey;
          if (!nextKey) {
            st.lastNotice += ' 当前已是最后一个阶段，流程完成。';
          } else {
            const nextStage = stages.find(s => s.key === nextKey);
            st.activeStageKey = nextKey;
            recFor(st, nextKey).taskId = null;
            st.lastSelected = r.selected ?? st.lastSelected ?? {};
            seedPinsFromSelected(st, boardForNext, r.selected);
            if (st.mode === 'auto') {
              st.pipelineActive = true;
              st.stepsThisRun = 0;
              st.maxStepsThisRun = stepCapFor(stages);
              st.chainId = idFactory();
              st.loopVisits = Object.create(null);
              st.stageSignature = stageSignature(stages);
              st.runEpoch += 1;
              st.runAbort = new AbortController();
              syncTimer();
              await tick(boardId, { force: true });
              nextAction = { outcome: st.pipelineActive ? 'auto_started' : 'settled', stageKey: nextKey, message: st.lastNotice };
            } else {
              const listRes = await tasks.run({ action: 'taskList', id: boardId }, ka);
              const kaStart = callStartAccess(st, access);
              try {
                const ns = await startStageRun(st, nextStage, { ...r, selected: st.lastSelected, deterministicId: false }, kaStart, listRes.tasks ?? [], { authorized: kaStart.authorized });
                nextAction = { ...ns, stageKey: nextKey };
              } catch (err) {
                nextAction = { outcome: 'failed', code: err?.code || 'FAILED', stageKey: nextKey, message: String(err?.publicMessage || err?.message || '下一阶段发起失败') };
              }
            }
          }
        }
      }
      st.updatedAt = now();
      const freshBoard = await readBoard(boardId, access.authorized);
      const snap = await buildStatus(st, freshBoard, ka, { focusStageKey: nextAction?.stageKey ?? stage.key, selected: st.lastSelected });
      const laOutcome = (r.decision === 'approve' && approvedCount === 0 && staleClosedCount > 0) ? 'stale_closed' : r.decision;
      return { ...snap, lastAction: { outcome: laOutcome, message: st.lastNotice, approvedCount, staleClosedCount, supersededClosedCount, results, skipped, ...(nextAction ? { next: nextAction } : {}) } };
    }

    fail('INVALID', '未知的阶段流程操作。');
  }

  function stGuard(boardId) {
    if (!boardId) fail('INVALID', '缺少工作台 id。');
    return ensureState(boardId);
  }

  function dropBoard(boardId) {
    const st = boards.get(boardId);
    if (!st) return;
    st.pipelineActive = false;
    st.mode = 'step';
    try { st.runAbort.abort(); } catch {}
    boards.delete(boardId);
    syncTimer();
  }

  function revoke(peer) {
    for (const st of boards.values()) {
      if (st.peer && st.peer === peer) {
        st.pipelineActive = false;
        st.mode = 'step';
        st.lastNotice = '连接已撤销，自动推进已停止并切回手动。';
        try { st.runAbort.abort(); } catch {}
        st.runAbort = new AbortController();
      }
    }
    syncTimer();
  }

  return {
    run,
    tick,
    dropBoard,
    revoke,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const st of boards.values()) {
        st.pipelineActive = false;
        try { st.runAbort.abort(); } catch {}
      }
      boards.clear();
      if (timer) { clearInterval(timer); timer = null; }
    },
  };
}
