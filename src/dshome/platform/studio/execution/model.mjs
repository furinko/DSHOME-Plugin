import { ensure, key, line, list, own, shape, snapshot, unique } from '../engine/guard.mjs';
import { hasInvisibleText, hasLocalPathOrUrl, hasScriptOrCredential } from '../engine/text-guard.mjs';
import { EXECUTION_LIMITS as X, TASK_RUN_DEFAULTS, TASK_RUN_HARD, RUN_LIMIT_KEYS, resolveRunLimits } from './contract.mjs';

// ---------------------------------------------------------------------------
// execution@1 definition contract. The normalized plan is derived from a
// snapshot; the caller's definition and its JSON bytes are never rewritten.
// ---------------------------------------------------------------------------

function prose(value, path, max) {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    path, `须为 1–${max} 字符的非空纯文本`);
  ensure(!hasInvisibleText(value), path, '不得包含不可见控制符或无效编码');
  ensure(!hasLocalPathOrUrl(value, { bareDomains: true }) && !hasScriptOrCredential(value),
    path, '不得包含 URL、脚本、凭据或本机路径');
  return value;
}

function booleanField(object, prop, path) {
  if (own(object, prop)) ensure(typeof object[prop] === 'boolean', `${path}.${prop}`, '须为布尔值');
}

function validateLimits(limits, path) {
  shape(limits, RUN_LIMIT_KEYS, path);
  const effective = { ...TASK_RUN_DEFAULTS };
  for (const name of RUN_LIMIT_KEYS) {
    if (!own(limits, name)) continue;
    const value = limits[name];
    if (name === 'timeoutMs' || name === 'maxTokensPerRun') {
      ensure(value === null || (Number.isInteger(value) && value >= 1 && value <= TASK_RUN_HARD[name]),
        `${path}.${name}`, `须为 null（不限）或 1–${TASK_RUN_HARD[name]} 之间的正整数`);
    } else {
      ensure(Number.isInteger(value) && value >= 1 && value <= TASK_RUN_DEFAULTS[name],
        `${path}.${name}`, `须为 1–${TASK_RUN_DEFAULTS[name]} 之间的整数，且只能收紧`);
    }
    effective[name] = value;
  }
  return effective;
}

function fieldSet(item, path, tables, mode) {
  shape(item, ['table', 'fields'], path);
  ensure(typeof item.table === 'string' && tables.has(item.table), `${path}.table`, '未找到表', 'REFERENCE');
  const tableDef = tables.get(item.table);
  if (mode !== 'read') ensure(!tableDef.readonly && !tableDef.scan, `${path}.table`, '目标表须可写且非扫描', 'INVALID');
  const pathFields = `${path}.fields`;
  const names = list(item.fields, pathFields, X.grantFields, 1);
  unique(names, pathFields);
  const fields = [];
  for (const [index, name] of names.entries()) {
    const at = `${pathFields}[${index}]`;
    key(name, at);
    const field = tableDef.fields.find(candidate => candidate.key === name);
    ensure(field, at, `未知字段 ${item.table}.${name}`, 'REFERENCE');
    if (mode === 'create') {
      ensure(!field.formula && !field.readonly, at, '创建授权字段须为可写原始字段，排除公式和只读');
    } else if (mode === 'update') {
      ensure(field.key !== tableDef.primary && !field.formula && !field.readonly,
        at, '更新授权字段须排除主键、公式和只读字段');
    }
    fields.push(field.key);
  }
  return { table: tableDef.key, fields };
}

function grantTableList(value, path, tables, mode) {
  const max = mode === 'read' ? X.readTablesPerRole : Math.max(1, tables.size);
  const items = list(value, path, max, 0);
  const seen = new Set(), result = [];
  for (const [index, item] of items.entries()) {
    const at = `${path}[${index}]`;
    const parsed = fieldSet(item, at, tables, mode);
    ensure(!seen.has(parsed.table), `${at}.table`, `重复授权表 ${parsed.table}`, 'DUPLICATE');
    seen.add(parsed.table);
    result.push(parsed);
  }
  return result;
}

function validateGrants(grants, path, tables) {
  shape(grants, ['read', 'projectRead', 'draftWrite', 'propose'], path);
  booleanField(grants, 'projectRead', path);
  booleanField(grants, 'draftWrite', path);
  const read = own(grants, 'read') ? grantTableList(grants.read, `${path}.read`, tables, 'read') : [];
  let propose = { create: [], update: [] };
  if (own(grants, 'propose')) {
    shape(grants.propose, ['create', 'update'], `${path}.propose`);
    propose = {
      create: own(grants.propose, 'create') ? grantTableList(grants.propose.create, `${path}.propose.create`, tables, 'create') : [],
      update: own(grants.propose, 'update') ? grantTableList(grants.propose.update, `${path}.propose.update`, tables, 'update') : [],
    };
  }
  return {
    read,
    projectRead: grants.projectRead === true,
    draftWrite: grants.draftWrite !== false,
    propose,
  };
}

export function validateExecutionDefinition(definition, tableIndex = null) {
  const safe = snapshot(definition, 'definition');
  const tables = tableIndex ?? new Map(safe.tables.map(table => [table.key, table]));
  ensure(own(safe, 'execution'), 'definition.execution', '缺少 execution 定义');
  const execution = safe.execution;
  shape(execution, ['roles', 'tasks'], 'execution');
  const rolesRaw = list(execution.roles, 'execution.roles', X.roles, 1);
  const tasksRaw = list(execution.tasks, 'execution.tasks', X.tasks, 1);
  const roles = new Map();
  for (const [index, role] of rolesRaw.entries()) {
    const path = `execution.roles[${index}]`;
    shape(role, ['key', 'label', 'instructions', 'grants', 'limits'], path);
    key(role.key, `${path}.key`);
    ensure(!roles.has(role.key), `${path}.key`, `重复角色键 ${role.key}`, 'DUPLICATE');
    line(role.label, `${path}.label`);
    prose(role.instructions, `${path}.instructions`, X.instructionsChars);
    ensure(own(role, 'grants'), `${path}.grants`, '缺少权限声明');
    roles.set(role.key, Object.freeze({
      key: role.key,
      label: role.label,
      instructions: role.instructions,
      grants: validateGrants(role.grants, `${path}.grants`, tables),
      limits: own(role, 'limits') ? validateLimits(role.limits, `${path}.limits`) : { ...TASK_RUN_DEFAULTS },
    }));
  }
  const tasks = new Map();
  for (const [index, task] of tasksRaw.entries()) {
    const path = `execution.tasks[${index}]`;
    shape(task, ['key', 'label', 'role', 'goal', 'inputs', 'allowRoot'], path);
    key(task.key, `${path}.key`);
    ensure(!tasks.has(task.key), `${path}.key`, `重复任务键 ${task.key}`, 'DUPLICATE');
    line(task.label, `${path}.label`);
    ensure(typeof task.role === 'string' && roles.has(task.role), `${path}.role`, '任务引用的角色未声明', 'REFERENCE');
    prose(task.goal, `${path}.goal`, X.goalChars);
    booleanField(task, 'allowRoot', path);
    const inputsRaw = own(task, 'inputs') ? list(task.inputs, `${path}.inputs`, X.taskInputs, 0) : [];
    const inputKeys = new Set(), inputs = [];
    for (const [inputIndex, input] of inputsRaw.entries()) {
      const at = `${path}.inputs[${inputIndex}]`;
      shape(input, ['key', 'label', 'table', 'multiple', 'required'], at);
      key(input.key, `${at}.key`);
      ensure(!inputKeys.has(input.key), `${at}.key`, `重复输入键 ${input.key}`, 'DUPLICATE');
      inputKeys.add(input.key);
      line(input.label, `${at}.label`);
      ensure(typeof input.table === 'string' && tables.has(input.table), `${at}.table`, '输入引用的表不存在', 'REFERENCE');
      ensure(!tables.get(input.table).scan, `${at}.table`, '输入不能选择扫描表', 'INVALID');
      booleanField(input, 'multiple', at);
      booleanField(input, 'required', at);
      inputs.push(Object.freeze({
        key: input.key,
        label: input.label,
        table: input.table,
        multiple: input.multiple === true,
        required: input.required !== false,
      }));
    }
    tasks.set(task.key, Object.freeze({
      key: task.key,
      label: task.label,
      role: task.role,
      goal: task.goal,
      inputs: Object.freeze(inputs),
      allowRoot: task.allowRoot === true,
    }));
  }
  return Object.freeze({ roles, tasks });
}

// ---------------------------------------------------------------------------
// State machine: constants, transition edges and pure guards (design §2.3).
// ---------------------------------------------------------------------------

export const TASK_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  AWAITING_REVIEW: 'awaiting_review',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});
export const TASK_STATUSES = Object.freeze(Object.values(TASK_STATUS));
export const TASK_TERMINAL_STATUSES = Object.freeze([TASK_STATUS.COMPLETED, TASK_STATUS.FAILED, TASK_STATUS.CANCELLED]);
export const PAUSE_REASONS = Object.freeze([
  'user', 'pause', 'disconnect', 'reload', 'restart', 'archive', 'stop-all', 'authorization-lost', 'revoked',
]);

export const RUN_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  TIMED_OUT: 'timed_out',
  BUDGET_EXHAUSTED: 'budget_exhausted',
  CANCELLED: 'cancelled',
  INTERRUPTED: 'interrupted',
});
export const RUN_STATUSES = Object.freeze(Object.values(RUN_STATUS));
export const RUN_ACTIVE_STATUSES = Object.freeze([RUN_STATUS.QUEUED, RUN_STATUS.RUNNING]);
export const RUN_TERMINAL_STATUSES = Object.freeze([
  RUN_STATUS.COMPLETED, RUN_STATUS.FAILED, RUN_STATUS.TIMED_OUT,
  RUN_STATUS.BUDGET_EXHAUSTED, RUN_STATUS.CANCELLED, RUN_STATUS.INTERRUPTED,
]);

export const PROPOSAL_STATUS = Object.freeze({
  PENDING: 'pending',
  COMMITTING: 'committing',
  UNCERTAIN: 'uncertain',
  COMMITTED: 'committed',
  REJECTED: 'rejected',
  STALE: 'stale',
  WITHDRAWN: 'withdrawn',
});
export const PROPOSAL_STATUSES = Object.freeze(Object.values(PROPOSAL_STATUS));
export const PROPOSAL_OPEN_STATUSES = Object.freeze([PROPOSAL_STATUS.PENDING, PROPOSAL_STATUS.COMMITTING, PROPOSAL_STATUS.UNCERTAIN]);
export const PROPOSAL_TERMINAL_STATUSES = Object.freeze([
  PROPOSAL_STATUS.COMMITTED, PROPOSAL_STATUS.REJECTED, PROPOSAL_STATUS.STALE, PROPOSAL_STATUS.WITHDRAWN,
]);

export const PLAN_ITEM_STATUSES = Object.freeze(['pending', 'in_progress', 'done', 'blocked']);
export const STEP_STATUSES = Object.freeze(['running', 'completed', 'failed', 'cancelled']);
export const TOOL_CALL_STATUSES = Object.freeze(['pending', 'running', 'completed', 'failed', 'cancelled']);

export function isTaskTerminal(status) { return TASK_TERMINAL_STATUSES.includes(status); }
export function canPauseTask(status) { return status === TASK_STATUS.QUEUED || status === TASK_STATUS.RUNNING; }
export function canCancelTask(status) {
  return [TASK_STATUS.QUEUED, TASK_STATUS.RUNNING, TASK_STATUS.AWAITING_REVIEW, TASK_STATUS.PAUSED, TASK_STATUS.FAILED].includes(status);
}
export function canResumeTaskStatus(status) {
  return [TASK_STATUS.PAUSED, TASK_STATUS.FAILED, TASK_STATUS.COMPLETED].includes(status);
}

export function isRunTerminal(status) { return RUN_TERMINAL_STATUSES.includes(status); }
export function isRunActive(status) { return RUN_ACTIVE_STATUSES.includes(status); }

export function sameProposalIds(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected) || !actual.length || actual.length !== expected.length) return false;
  const ids = new Set(expected);
  return ids.size === expected.length && actual.every(id => ids.delete(id));
}

export function matchesPending(task, ids) {
  return sameProposalIds(task.proposals.filter(p => p.status === PROPOSAL_STATUS.PENDING).map(p => p.id), ids);
}

export function isProposalOpen(status) { return PROPOSAL_OPEN_STATUSES.includes(status); }
export function isProposalTerminal(status) { return PROPOSAL_TERMINAL_STATUSES.includes(status); }
export function canRejectProposal(status) { return status === PROPOSAL_STATUS.PENDING; }
export function canReconcileProposal(status) {
  return status === PROPOSAL_STATUS.COMMITTING || status === PROPOSAL_STATUS.UNCERTAIN;
}

// A run's ending determines the task only after taskCancel has already
// withdrawn pending proposals. Open proposals keep a non-cancel task in review.
export function taskStatusAfterRunEnd(runStatus, { hasOpenProposal = false, taskCancelled = false } = {}) {
  ensure(isRunTerminal(runStatus), 'runStatus', 'Run 尚未结束');
  if (taskCancelled) return TASK_STATUS.CANCELLED;
  if (hasOpenProposal) return TASK_STATUS.AWAITING_REVIEW;
  if (runStatus === RUN_STATUS.COMPLETED) return TASK_STATUS.COMPLETED;
  if (runStatus === RUN_STATUS.CANCELLED || runStatus === RUN_STATUS.INTERRUPTED) return TASK_STATUS.PAUSED;
  return TASK_STATUS.FAILED;
}

// Task resume is guarded by both status and unresolved proposals, board halt
// and current definition references. Returns null when allowed, else a code.
export function resumeTaskBlocker({ task, proposals = [], boardArchived = false, halted = false, templateExists = true, roleExists = true } = {}) {
  if (!task || !canResumeTaskStatus(task.status)) return 'INVALID';
  if (boardArchived) return 'INVALID';
  if (halted) return 'HALTED';
  if (!templateExists || !roleExists) return 'INVALID';
  const open = proposals.filter(item => isProposalOpen(item.status));
  if (open.length) {
    return open.some(item => item.status === PROPOSAL_STATUS.PENDING) ? 'PENDING_REVIEW' : 'UNCERTAIN';
  }
  return null;
}

export function proposalBlockerForApprove(proposal, { boardRevision, halted = false, archived = false } = {}) {
  if (!proposal || proposal.status !== PROPOSAL_STATUS.PENDING) return 'INVALID';
  if (archived) return 'INVALID';
  if (halted) return 'HALTED';
  if (boardRevision !== proposal.baseRevision) return 'STALE';
  return null;
}

export function buildExecutionSummaryModel(definition) {
  const execution = definition?.execution;
  if (!execution || typeof execution !== 'object' || !Array.isArray(execution.roles) || !Array.isArray(execution.tasks)) return null;
  const tables = new Map((Array.isArray(definition.tables) ? definition.tables : []).map(table => [table.key, table]));
  const mapGrants = list => (Array.isArray(list) ? list : []).map(item => {
    const table = tables.get(item.table);
    return {
      table: item.table,
      tableLabel: table?.label || item.table,
      fields: (Array.isArray(item.fields) ? item.fields : []).map(key => {
        const field = table?.fields?.find(fieldDef => fieldDef.key === key);
        return { key, label: field?.label || key };
      }),
    };
  });
  const roles = execution.roles.map(role => {
    const grants = role.grants ?? {};
    const propose = grants.propose ?? {};
    let limits;
    try { limits = resolveRunLimits(role.limits ?? {}); }
    catch { limits = { maxSteps: role.limits?.maxSteps ?? 16, maxCalls: role.limits?.maxCalls ?? 32, timeoutMs: role.limits?.timeoutMs ?? null, maxTokensPerRun: role.limits?.maxTokensPerRun ?? null }; }
    return {
      key: role.key,
      label: role.label || role.key,
      read: mapGrants(grants.read),
      create: mapGrants(propose.create),
      update: mapGrants(propose.update),
      projectRead: grants.projectRead === true,
      draftWrite: grants.draftWrite !== false,
      limits: {
        maxSteps: limits.maxSteps,
        maxToolSteps: Math.max(0, limits.maxSteps - 1),
        maxCalls: limits.maxCalls,
        timeoutMs: limits.timeoutMs,
        maxTokensPerRun: limits.maxTokensPerRun,
      },
    };
  });
  const roleLabelOf = key => roles.find(role => role.key === key)?.label || key;
  const tasks = execution.tasks.map(task => ({
    key: task.key,
    label: task.label || task.key,
    roleKey: task.role,
    roleLabel: roleLabelOf(task.role),
    goal: task.goal,
    allowRoot: task.allowRoot === true,
    inputs: (Array.isArray(task.inputs) ? task.inputs : []).map(input => ({
      key: input.key,
      label: input.label || input.key,
      tableLabel: tables.get(input.table)?.label || input.table,
      required: input.required !== false,
      multiple: input.multiple === true,
    })),
  }));
  return { roles, tasks };
}
