// Pure constants and budget arithmetic for the governed task extension.
// No Host, storage, clock, model or crypto dependency belongs here.

const freeze = value => Object.freeze(value);

export const TASK_RUN_DEFAULTS = freeze({
  maxSteps: 16,
  maxCalls: 32,
  timeoutMs: null,
  maxTokensPerRun: null,
});

export const TASK_RUN_HARD = freeze({
  maxSteps: 24,
  maxCalls: 64,
  timeoutMs: 600_000,
  maxTokensPerRun: 1_000_000,
});

export const TASK_BUDGET_DEFAULTS = freeze({
  maxRuns: 8,
  maxCalls: 96,
  maxTokens: null,
});

export const EXECUTION_LIMITS = freeze({
  roles: 8,
  tasks: 16,
  instructionsChars: 4000,
  goalChars: 4000,
  readTablesPerRole: 12,
  grantFields: 64,
  taskInputs: 4,
  inputRows: 8,
  taskConcurrentRunsDefault: 1,
  taskConcurrentRunsMax: 4,
  taskMaxQueue: 8,
  taskStepsPerHourDefault: 30,
  retainedTasks: 100,
  nonTerminalTasks: 8,
  openProposalsPerBoard: 16,
  runsPerTask: 20,
  openProposalsPerTask: 4,
  historyProposalsPerTask: 8,
  draftsPerTask: 8,
  draftRevisionsPerDraft: 8,
  draftMaxChars: 262_144,
  taskDraftTotalChars: 1_000_000,
  draftWriteTextChars: 64_000,
  draftReadPageChars: 16_000,
  proposalOps: 16,
  proposalCreateFieldsMax: 64,
  proposalSummaryChars: 1000,
  proposalReasonChars: 2000,
  approvalFeedbackChars: 2000,
  sourceLocators: 64,
  beforePreviews: 16,
  planItems: 16,
  planTitleChars: 200,
  finalTextChars: 16_000,
  literalMaxChars: 8192,
  previewChars: 240,
  receipts: 256,
  ledgerBytes: 4 * 1024 * 1024,
  errorMessageChars: 1000,
  approvalDigestChars: 128,
});

export const DRAFT_KINDS = freeze(['markdown', 'text', 'json']);
export const DRAFT_LABEL = 'AI 草稿';

export const TASK_BUDGET_KEYS = freeze(Object.keys(TASK_BUDGET_DEFAULTS));
export const RUN_LIMIT_KEYS = freeze(Object.keys(TASK_RUN_DEFAULTS));

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function budgetError(code) {
  return Object.assign(new Error(code === 'OVER_BUDGET' ? '预算只能收紧，不能超过允许上限。' : '预算配置无效。'), { code });
}

function strictObject(value, allowed, label) {
  if (!plainObject(value)) throw budgetError('INVALID');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw budgetError('INVALID');
}

// Role limits may tighten the task-default run envelope, never raise it.
// Unknown keys, fractional values and zero/negative limits are invalid.
// Role limits may tighten maxSteps/maxCalls below their defaults. timeoutMs and
// maxTokensPerRun default to null (no wall-clock or token ceiling; owner manual stop
// controls runs) and may be set to positive integers up to TASK_RUN_HARD or null.
const NULLABLE_RUN_LIMITS = new Set(['timeoutMs', 'maxTokensPerRun']);
export function resolveRunLimits(roleLimits = {}, requested = {}) {
  strictObject(roleLimits, RUN_LIMIT_KEYS, 'roleLimits');
  strictObject(requested, RUN_LIMIT_KEYS, 'requested');
  const role = {}, task = {};
  for (const key of RUN_LIMIT_KEYS) {
    const nullable = NULLABLE_RUN_LIMITS.has(key);
    if (Object.hasOwn(roleLimits, key)) {
      const value = roleLimits[key];
      if (nullable) {
        if (value !== null && (!Number.isSafeInteger(value) || value < 1 || value > TASK_RUN_HARD[key])) throw budgetError('INVALID');
      } else if (!Number.isSafeInteger(value) || value < 1 || value > TASK_RUN_DEFAULTS[key]) throw budgetError('INVALID');
      role[key] = value;
    }
    if (Object.hasOwn(requested, key)) {
      const value = requested[key];
      if (nullable) {
        if (value === null) {
          if (typeof role[key] === 'number') throw budgetError('OVER_BUDGET');
        } else {
          if (!Number.isSafeInteger(value) || value < 1) throw budgetError('INVALID');
          const cap = typeof role[key] === 'number' ? role[key] : TASK_RUN_HARD[key];
          if (value > cap) throw budgetError('OVER_BUDGET');
        }
      } else {
        if (!Number.isSafeInteger(value) || value < 1) throw budgetError('INVALID');
        if (value > (role[key] ?? TASK_RUN_DEFAULTS[key])) throw budgetError('OVER_BUDGET');
      }
      task[key] = value;
    }
  }
  return freeze({
    maxSteps: Object.hasOwn(task, 'maxSteps') ? task.maxSteps : (role.maxSteps ?? TASK_RUN_DEFAULTS.maxSteps),
    maxCalls: Object.hasOwn(task, 'maxCalls') ? task.maxCalls : (role.maxCalls ?? TASK_RUN_DEFAULTS.maxCalls),
    timeoutMs: Object.hasOwn(task, 'timeoutMs') ? task.timeoutMs : (Object.hasOwn(role, 'timeoutMs') ? role.timeoutMs : TASK_RUN_DEFAULTS.timeoutMs),
    maxTokensPerRun: Object.hasOwn(task, 'maxTokensPerRun') ? task.maxTokensPerRun : (Object.hasOwn(role, 'maxTokensPerRun') ? role.maxTokensPerRun : TASK_RUN_DEFAULTS.maxTokensPerRun),
  });
}

// Task-level totals can only be tightened from the fixed defaults. Per-run
// limits stay separate; no currency amount is represented anywhere.
export function resolveTaskBudget(requested = {}) {
  strictObject(requested, TASK_BUDGET_KEYS, 'requested');
  const result = { ...TASK_BUDGET_DEFAULTS };
  for (const key of TASK_BUDGET_KEYS) {
    if (!Object.hasOwn(requested, key)) continue;
    const value = requested[key];
    if (key === 'maxTokens') {
      if (value !== null && (!Number.isSafeInteger(value) || value < 1)) throw budgetError('INVALID');
      result[key] = value;
      continue;
    }
    if (!Number.isSafeInteger(value) || value < 1) throw budgetError('INVALID');
    if (value > TASK_BUDGET_DEFAULTS[key]) throw budgetError('OVER_BUDGET');
    result[key] = value;
  }
  return freeze(result);
}
