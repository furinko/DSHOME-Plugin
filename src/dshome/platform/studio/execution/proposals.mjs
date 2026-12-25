// Proposal compilation is pure governance logic: it checks role grants,
// resolves draft references for rehearsal, and replays every action on a deep
// engine copy. No Host, storage unit, model or approval is touched here.
import { randomUUID } from 'node:crypto';
import { createEngine, validateDefinition } from '../engine/index.mjs';
import { ensure, own, shape, snapshot } from '../engine/guard.mjs';
import { EXECUTION_LIMITS as X } from './contract.mjs';
import { validateExecutionDefinition } from './model.mjs';
import { isProposalOpen } from './model.mjs';
import { validateDraftBlob } from './drafts.mjs';
import { validateTask, validateProposalForTask } from './ledger.mjs';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,124}$/;
const ROW_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
const DRAFT_REF_KEYS = ['draftId', 'revision'];

function fail(code, path, message) {
  throw Object.assign(new Error(path ? `${path}: ${message}` : message), { code, ...(path ? { path } : {}) });
}
function ok(condition, path, message, code = 'INVALID') {
  if (!condition) fail(code, path, message);
}
function stamp(now) {
  const at = typeof now === 'function' ? now() : now;
  ok(Number.isSafeInteger(at) && at >= 0, 'now', '时钟须返回安全非负整数时间戳', 'INVALID');
  return at;
}
function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value);
}
function isDraftRefValue(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function draftRefKey(draftId, revision) {
  return `${draftId}@${revision}`;
}

function blobReader(deps) {
  if (typeof deps.readDraftBlob === 'function') return async sha => deps.readDraftBlob(sha);
  if (deps.storage && typeof deps.storage.get === 'function') return async sha => deps.storage.get(sha);
  fail('INVALID', 'deps', '草稿引用需要注入 readDraftBlob 或 storage');
}

async function resolveDraftValue(value, path, { task, readBlob, refs, cache }) {
  if (!isDraftRefValue(value)) {
    if (value === null || typeof value === 'boolean') return { stored: value, resolved: value };
    if (typeof value === 'number') {
      ok(Number.isFinite(value), path, '数值须有限');
      return { stored: value, resolved: value };
    }
    if (typeof value === 'string') {
      ok(!value.includes('\0'), path, '字面量不得含空字符');
      ok(value.length <= X.literalMaxChars, path, `字面量最长 ${X.literalMaxChars} 字符；超长文本须走草稿引用`, 'LIMIT');
      return { stored: value, resolved: value };
    }
    fail('INVALID', path, '值只能是字面量或 {draftId,revision} 草稿引用');
  }
  shape(value, DRAFT_REF_KEYS, path);
  ok(own(value, 'draftId') && own(value, 'revision'), path, '草稿引用须同时给出 draftId 和 revision');
  ok(typeof value.draftId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value.draftId), path, '草稿 ID 无效');
  ok(Number.isSafeInteger(value.revision) && value.revision >= 1, path, '草稿修订号须为正整数');
  const draft = task.drafts.find(item => item.draftId === value.draftId);
  ok(draft, path, '草稿不属于本任务', 'FORBIDDEN');
  const revision = draft.revisions.find(item => item.revision === value.revision);
  ok(revision, path, '草稿修订不存在', 'STALE');
  const refKey = draftRefKey(value.draftId, value.revision);
  let entry = refs.get(refKey);
  if (!entry) {
    entry = { draftId: value.draftId, revision: value.revision, sha256: revision.sha256, chars: revision.chars };
    refs.set(refKey, entry);
  }
  let blob = cache.get(revision.sha256);
  if (!blob) {
    blob = await readBlob(revision.sha256);
    ok(blob !== undefined && blob !== null, path, '草稿 blob 不存在', 'STALE');
    try { validateDraftBlob(blob); } catch { fail('STALE', path, '草稿 blob 内容校验失败'); }
    ok(blob.sha256 === revision.sha256, path, '草稿 blob 摘要不符', 'STALE');
    cache.set(revision.sha256, blob);
  }
  ok(blob.chars === revision.chars, path, '草稿字符数与台账不符', 'STALE');
  return { stored: { draftId: value.draftId, revision: value.revision }, resolved: blob.content };
}

function previewOf(value) {
  if (typeof value === 'string') return { preview: value.slice(0, X.previewChars), chars: value.length };
  if (value === undefined || value === null) return { preview: null, chars: 0 };
  const text = JSON.stringify(value);
  return { preview: text.slice(0, X.previewChars), chars: text.length };
}

function safeSourceLocators(sourceLocators) {
  if (sourceLocators === undefined) return [];
  ok(Array.isArray(sourceLocators), 'sourceLocators', '来源定位须为数组', 'INVALID');
  return snapshot(sourceLocators, 'sourceLocators', X.sourceLocators * 4096 + 4096);
}

export async function compileProposal(input, deps = {}) {
  shape(input, ['definition', 'data', 'baseRevision', 'task', 'runId', 'summary', 'reason', 'operations', 'sourceLocators'], 'proposalInput');
  ok(own(input, 'definition') && own(input, 'data') && own(input, 'baseRevision') && own(input, 'task')
    && own(input, 'runId') && own(input, 'summary') && own(input, 'operations'), 'proposalInput', '缺少提案必需输入');
  ok(Number.isSafeInteger(input.baseRevision) && input.baseRevision >= 0, 'baseRevision', 'baseRevision 须为非负整数');

  const definition = validateDefinition(input.definition);
  ok(definition.execution !== undefined, 'definition.execution', '定义未声明 execution', 'INVALID');
  const plan = validateExecutionDefinition(definition);
  const tableMap = new Map(definition.tables.map(table => [table.key, table]));

  const task = validateTask(input.task);
  ok(task.autonomy === 'propose', 'task.autonomy', '仅 propose 任务可提交提案', 'INVALID');
  ok(task.status === 'running', 'task.status', '只有运行中的任务可提交提案', 'INVALID');
  const run = task.runs.find(item => item.id === input.runId);
  ok(run, 'runId', 'Run 不在任务中', 'REFERENCE');
  ok(run.status === 'running', 'run.status', '只有运行中的 Run 可提交提案', 'INVALID');
  ok(run.baseRevision === input.baseRevision, 'baseRevision', '提案 baseRevision 必须等于 Run 固定修订', 'STALE');
  const template = plan.tasks.get(task.templateKey);
  ok(template, 'task.templateKey', '任务模板不在定义中', 'STALE');
  ok(template.role === task.roleKey, 'task.roleKey', '任务角色与模板不一致', 'STALE');
  const role = plan.roles.get(task.roleKey);
  ok(role, 'task.roleKey', '角色不在定义中', 'STALE');

  const summary = input.summary;
  ok(typeof summary === 'string' && summary.trim().length > 0 && summary.length <= X.proposalSummaryChars && !summary.includes('\0'),
    'summary', `提案摘要须为 1–${X.proposalSummaryChars} 字符纯文本`);
  if (own(input, 'reason')) {
    ok(typeof input.reason === 'string' && input.reason.length <= X.proposalReasonChars && !input.reason.includes('\0'),
      'reason', `提案原因最长 ${X.proposalReasonChars} 字符`);
  }
  const locators = safeSourceLocators(input.sourceLocators);
  const rawOps = snapshot(input.operations, 'operations', X.ledgerBytes);
  ok(Array.isArray(rawOps) && rawOps.length >= 1 && rawOps.length <= X.proposalOps, 'operations',
    `提案操作数须为 1–${X.proposalOps}`);

  const createGrants = new Map(role.grants.propose.create.map(item => [item.table, new Set(item.fields)]));
  const updateGrants = new Map(role.grants.propose.update.map(item => [item.table, new Set(item.fields)]));
  const engine = createEngine(definition);
  let initial;
  try { initial = engine.evaluate(input.data, {}); } catch (error) { throw error; }
  const data = initial.data;
  const rowsByTable = new Map();
  for (const table of definition.tables) {
    const rows = data[table.key] ?? [];
    rowsByTable.set(table.key, new Map(rows.map(row => [row._id, row])));
  }

  const readBlob = blobReader(deps);
  const refs = new Map(), blobCache = new Map();
  const compiled = [], actions = [], beforePreviews = [];
  const updateTargets = new Set(), usedRowIds = new Map();
  const makeRowId = typeof deps.newRowId === 'function'
    ? deps.newRowId
    : () => `r_${randomUUID()}`;
  const now = deps.now ?? Date.now;
  const at = stamp(now);

  for (const [index, raw] of rawOps.entries()) {
    const path = `operations[${index}]`;
    ok(raw && typeof raw === 'object' && !Array.isArray(raw) && typeof raw.op === 'string', path, '操作须为对象');
    if (raw.op === 'create') {
      shape(raw, ['op', 'table', 'fields'], path);
      ok(own(raw, 'table') && own(raw, 'fields'), path, 'create 需要 table/fields');
      const table = tableMap.get(raw.table);
      ok(table, `${path}.table`, '未找到目标表', 'REFERENCE');
      ok(!table.readonly && !table.scan, `${path}.table`, '目标表不可写', 'READONLY');
      const grant = createGrants.get(raw.table);
      ok(grant, `${path}.table`, '角色未获创建该表的授权', 'FORBIDDEN');
      ok(raw.fields && typeof raw.fields === 'object' && !Array.isArray(raw.fields), `${path}.fields`, 'fields 须为对象');
      const names = Object.keys(raw.fields);
      ok(names.length >= 1 && names.length <= X.proposalCreateFieldsMax, `${path}.fields`,
        `创建字段须为 1–${X.proposalCreateFieldsMax} 个`);
      const storedFields = {}, resolvedFields = {};
      for (const name of names) {
        const fieldPath = `${path}.fields.${name}`;
        ok(grant.has(name), fieldPath, '角色未获创建该字段的授权', 'FORBIDDEN');
        const field = table.fields.find(item => item.key === name);
        ok(field, fieldPath, '未知字段', 'REFERENCE');
        ok(!field.formula && !field.readonly, fieldPath, '不能写入公式或只读字段', 'READONLY');
        const resolved = await resolveDraftValue(raw.fields[name], fieldPath, { task, readBlob, refs, cache: blobCache });
        storedFields[name] = resolved.stored;
        resolvedFields[name] = resolved.resolved;
      }
      if (!usedRowIds.has(table.key)) usedRowIds.set(table.key, new Set((data[table.key] ?? []).map(row => row._id)));
      const ids = usedRowIds.get(table.key);
      let rowId;
      try { rowId = makeRowId({ table: table.key, index }); } catch (error) { throw error; }
      ok(typeof rowId === 'string' && ROW_ID.test(rowId), `${path}.rowId`, '新行 ID 不符合稳定 ID 格式');
      ok(!ids.has(rowId), `${path}.rowId`, '新行 ID 与现有或已生成行冲突', 'DUPLICATE');
      ids.add(rowId);
      compiled.push({ op: 'create', table: table.key, rowId, fields: storedFields });
      actions.push({ type: 'add', table: table.key, id: rowId, values: resolvedFields });
    } else if (raw.op === 'update') {
      shape(raw, ['op', 'table', 'id', 'field', 'value'], path);
      ok(own(raw, 'table') && own(raw, 'id') && own(raw, 'field') && own(raw, 'value'), path, 'update 需要 table/id/field/value');
      const table = tableMap.get(raw.table);
      ok(table, `${path}.table`, '未找到目标表', 'REFERENCE');
      ok(!table.readonly && !table.scan, `${path}.table`, '目标表不可写', 'READONLY');
      const grant = updateGrants.get(raw.table);
      ok(grant && grant.has(raw.field), `${path}.field`, '角色未获更新该字段的授权', 'FORBIDDEN');
      const field = table.fields.find(item => item.key === raw.field);
      ok(field, `${path}.field`, '未知字段', 'REFERENCE');
      ok(field.key !== table.primary, `${path}.field`, '不能更新主键字段', 'FORBIDDEN');
      ok(!field.formula && !field.readonly, `${path}.field`, '不能更新公式或只读字段', 'READONLY');
      ok(typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 256 && !/[\u0000-\r]/.test(raw.id),
        `${path}.id`, '目标行 ID 无效');
      const rows = rowsByTable.get(table.key);
      ok(rows.has(raw.id), `${path}.id`, '目标行不存在', 'REFERENCE');
      const target = `${table.key}\0${raw.id}\0${raw.field}`;
      ok(!updateTargets.has(target), path, '同一提案不能重复更新同一字段', 'INVALID');
      updateTargets.add(target);
      const resolved = await resolveDraftValue(raw.value, `${path}.value`, { task, readBlob, refs, cache: blobCache });
      const actionType = field.transitions !== undefined ? 'transition' : 'edit';
      const old = rows.get(raw.id)?.[field.key];
      ok(!Object.is(old === undefined ? null : old, resolved.resolved === undefined ? null : resolved.resolved),
        path, '更新必须产生实际变化，禁止空操作', 'INVALID');
      const { preview, chars } = previewOf(old);
      beforePreviews.push({ table: table.key, id: raw.id, field: field.key, preview, chars });
      compiled.push({ op: 'update', table: table.key, id: raw.id, field: field.key, value: resolved.stored, actionType });
      actions.push({ type: actionType, table: table.key, id: raw.id, field: field.key, value: resolved.resolved });
    } else {
      fail('INVALID', `${path}.op`, '仅支持 create/update 操作');
    }
  }

  // Rehearse the exact mapped actions on an engine copy. Any type, enum,
  // transition, readonly, capacity or reference error rejects at staging.
  let rehearsed = initial;
  for (const action of actions) rehearsed = engine.applyAction(rehearsed.data, rehearsed.ui, action);

  const idFactory = deps.newId ?? randomUUID;
  const id = idFactory();
  ok(typeof id === 'string' && ID.test(id), 'id', '提案 ID 无效');
  const proposal = {
    id,
    taskId: task.id,
    runId: run.id,
    baseRevision: input.baseRevision,
    status: 'pending',
    summary,
    ...(own(input, 'reason') ? { reason: input.reason } : {}),
    operations: compiled,
    draftRefs: [...refs.values()],
    sourceLocators: locators,
    ...(beforePreviews.length ? { beforePreviews } : {}),
    createdAt: at,
    updatedAt: at,
  };
  return validateProposalForTask(proposal, task);
}

// Stage onto a task copy while enforcing the per-task open/history quotas.
export async function stageProposal(input, deps = {}) {
  const base = validateTask(input.task);
  const open = base.proposals.filter(item => isProposalOpen(item.status)).length;
  ok(open < X.openProposalsPerTask, 'proposals', `每任务最多 ${X.openProposalsPerTask} 个待审提案`, 'CAPACITY');
  const proposal = await compileProposal({ ...input, task: base }, deps);
  const next = structuredClone(base);
  const terminal = next.proposals
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !isProposalOpen(item.status))
    .sort((a, b) => (a.item.createdAt - b.item.createdAt) || (a.index - b.index));
  if (terminal.length >= X.historyProposalsPerTask) {
    const drop = new Set(terminal.slice(0, terminal.length - (X.historyProposalsPerTask - 1)).map(({ item }) => item.id));
    next.proposals = next.proposals.filter(item => !drop.has(item.id));
  }
  next.proposals.push(proposal);
  next.updatedAt = Math.max(next.updatedAt, proposal.updatedAt);
  const task = validateTask(next);
  return { task, proposal: structuredClone(task.proposals.find(item => item.id === proposal.id)) };
}

function pinnedRef(proposal, draftId, revision, path) {
  const key = draftRefKey(draftId, revision);
  const ref = proposal.draftRefs.find(item => draftRefKey(item.draftId, item.revision) === key);
  ok(ref, path, '草稿引用未在提案 draftRefs 中登记', 'STALE');
  return ref;
}

async function resolveMaterialValue(value, path, { proposal, readBlob, cache }) {
  if (!isDraftRefValue(value)) return cloneValue(value);
  const ref = pinnedRef(proposal, value.draftId, value.revision, path);
  let blob = cache.get(ref.sha256);
  if (!blob) {
    blob = await readBlob(ref.sha256);
    ok(blob !== undefined && blob !== null, path, '草稿 blob 不存在', 'STALE');
    try { validateDraftBlob(blob); } catch { fail('STALE', path, '草稿 blob 内容校验失败'); }
    ok(blob.sha256 === ref.sha256, path, '草稿 blob 摘要不符', 'STALE');
    cache.set(ref.sha256, blob);
  }
  ok(blob.chars === ref.chars, path, '草稿字符数与提案不符', 'STALE');
  return blob.content;
}

// Rebuild the exact store actions from the persisted proposal + ledger draft
// references. The caller performs the atomic store edit and commit bookkeeping.
export async function materializeProposalActions(proposal, task, deps = {}) {
  const checkedTask = validateTask(task);
  const checked = validateProposalForTask(proposal, checkedTask);
  ok(['pending', 'committing', 'uncertain'].includes(checked.status), 'proposal.status',
    '仅待审、提交中或结果未知的提案可重建提交动作', 'INVALID');
  const readBlob = blobReader(deps);
  const cache = new Map();
  const actions = [];
  for (const [index, operation] of checked.operations.entries()) {
    const path = `operations[${index}]`;
    if (operation.op === 'create') {
      const values = {};
      for (const [name, value] of Object.entries(operation.fields)) {
        values[name] = await resolveMaterialValue(value, `${path}.fields.${name}`, { proposal: checked, readBlob, cache });
      }
      actions.push({ type: 'add', table: operation.table, id: operation.rowId, values });
    } else {
      const value = await resolveMaterialValue(operation.value, `${path}.value`, { proposal: checked, readBlob, cache });
      actions.push({ type: operation.actionType, table: operation.table, id: operation.id, field: operation.field, value });
    }
  }
  return actions;
}
