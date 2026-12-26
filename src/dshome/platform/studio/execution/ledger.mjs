// Pure execution ledger shapes, quotas, trimming and recovery normalization.
// No Host, storage instance, timer or model is touched here.
import { key, line, list, own, shape, snapshot } from '../engine/guard.mjs';
import { aggregateUsage, USAGE_FIELDS } from '../../ai/usage.mjs';
import {
  EXECUTION_LIMITS as X, DRAFT_KINDS, DRAFT_LABEL, TASK_RUN_HARD,
} from './contract.mjs';
import {
  TASK_STATUS, TASK_STATUSES, RUN_STATUSES, RUN_STATUS, PROPOSAL_STATUS, PROPOSAL_STATUSES,
  PLAN_ITEM_STATUSES, STEP_STATUSES, TOOL_CALL_STATUSES, PAUSE_REASONS,
  isRunActive, isProposalOpen, isProposalTerminal, isTaskTerminal, canPauseTask,
} from './model.mjs';

const HEX64 = /^[a-f0-9]{64}$/;
const REQUEST_KEY = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
const MAX_DRAFT_REFS = X.proposalOps * X.proposalCreateFieldsMax;

function fail(code, path, message) {
  throw Object.assign(new Error(`${path}: ${message}`), { code, path });
}
function ok(condition, path, message, code = 'INVALID') {
  if (!condition) fail(code, path, message);
}
function cap() {
  throw Object.assign(new Error('记录超过容量上限，已拒绝新写入。'), { code: 'CAPACITY' });
}
function req(object, keys, path) {
  for (const name of keys) ok(own(object, name), `${path}.${name}`, '缺少必填字段');
}
function timestamp(value, path) {
  ok(Number.isSafeInteger(value) && value >= 0, path, '须为安全非负整数时间戳');
}
function idText(value, path) {
  line(value, path, 256);
}
function requestKey(value, path) {
  ok(typeof value === 'string' && REQUEST_KEY.test(value), path, '操作 ID 格式无效');
}
function text(value, path, max, { nonempty = true } = {}) {
  ok(typeof value === 'string' && value.length <= max && (!nonempty || value.trim().length > 0)
    && !value.includes('\0'), path, `须为${nonempty ? '非空' : ''}纯文本，最长 ${max} 字符`);
}
function hex64(value, path) {
  ok(typeof value === 'string' && HEX64.test(value), path, '须为 64 位小写 sha256 十六进制');
}
function bool(value, path) {
  ok(typeof value === 'boolean', path, '须为布尔值');
}
function enumValue(value, values, path) {
  ok(values.includes(value), path, '枚举值无效');
}
function uniqueBy(values, path, code = 'DUPLICATE') {
  ok(new Set(values).size === values.length, path, '存在重复项', code);
}

export function usageSummary(entries = []) {
  const aggregate = aggregateUsage(entries);
  return {
    available: aggregate.available,
    calls: aggregate.calls.length,
    unavailableCalls: aggregate.unavailableCalls,
    totals: { ...aggregate.totals },
  };
}
export function emptyUsageSummary() {
  return { available: false, calls: 0, unavailableCalls: 0, totals: {} };
}

function checkNormalizedUsage(value, path) {
  shape(value, ['available', ...USAGE_FIELDS], path);
  req(value, ['available'], path);
  bool(value.available, `${path}.available`);
  let fields = 0;
  for (const name of USAGE_FIELDS) {
    if (!own(value, name)) continue;
    ok(Number.isSafeInteger(value[name]) && value[name] >= 0, `${path}.${name}`, 'token 须为非负安全整数');
    fields++;
  }
  ok(value.available === (fields > 0), path, '可用用量须带至少一个上报字段；缺失时不得编造零');
}

function checkUsageSummary(value, path) {
  shape(value, ['available', 'calls', 'unavailableCalls', 'totals'], path);
  req(value, ['available', 'calls', 'unavailableCalls', 'totals'], path);
  bool(value.available, `${path}.available`);
  ok(Number.isSafeInteger(value.calls) && value.calls >= 0, `${path}.calls`, '须为非负安全整数');
  ok(Number.isSafeInteger(value.unavailableCalls) && value.unavailableCalls >= 0 && value.unavailableCalls <= value.calls,
    `${path}.unavailableCalls`, '不可用次数须在 0 到 calls 之间');
  ok(value.available === (value.calls > value.unavailableCalls), path, '可用性与调用计数不一致');
  shape(value.totals, USAGE_FIELDS, `${path}.totals`);
  let fields = 0;
  for (const name of USAGE_FIELDS) {
    if (!own(value.totals, name)) continue;
    ok(Number.isSafeInteger(value.totals[name]) && value.totals[name] >= 0, `${path}.totals.${name}`, 'token 须为非负安全整数');
    fields++;
  }
  ok(value.available ? fields > 0 : fields === 0, `${path}.totals`, '不可用汇总不得含 token，可用汇总须有 token');
}

function checkError(value, path) {
  shape(value, ['code', 'message'], path);
  req(value, ['code'], path);
  ok(typeof value.code === 'string' && ERROR_CODE.test(value.code), `${path}.code`, '错误码格式无效');
  if (own(value, 'message')) text(value.message, `${path}.message`, X.errorMessageChars, { nonempty: false });
}

export function validatePlan(plan, path = 'plan') {
  shape(plan, ['updatedAt', 'items'], path);
  req(plan, ['updatedAt', 'items'], path);
  timestamp(plan.updatedAt, `${path}.updatedAt`);
  const items = list(plan.items, `${path}.items`, X.planItems, 0);
  for (const [index, item] of items.entries()) {
    const at = `${path}.items[${index}]`;
    shape(item, ['title', 'status'], at);
    req(item, ['title', 'status'], at);
    ok(typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= X.planTitleChars
      && !/[\u0000-\u001f\u007f]/.test(item.title), `${at}.title`, `计划标题须为 1–${X.planTitleChars} 字符单行文字`);
    enumValue(item.status, PLAN_ITEM_STATUSES, `${at}.status`);
  }
  return plan;
}

function checkDraftRevision(revision, path) {
  shape(revision, ['revision', 'sha256', 'chars', 'createdAt', 'runId', 'roleKey', 'model', 'provider'], path);
  req(revision, ['revision', 'sha256', 'chars', 'createdAt', 'runId', 'roleKey', 'model', 'provider'], path);
  ok(Number.isSafeInteger(revision.revision) && revision.revision >= 1, `${path}.revision`, '修订号须为正整数');
  hex64(revision.sha256, `${path}.sha256`);
  ok(Number.isSafeInteger(revision.chars) && revision.chars >= 0 && revision.chars <= X.draftMaxChars, `${path}.chars`, '字符数超限');
  timestamp(revision.createdAt, `${path}.createdAt`);
  idText(revision.runId, `${path}.runId`);
  key(revision.roleKey, `${path}.roleKey`);
  text(revision.model, `${path}.model`, 256);
  text(revision.provider, `${path}.provider`, 256);
}

function checkDraftMeta(draft, path) {
  shape(draft, ['draftId', 'title', 'kind', 'currentRevision', 'revisions', 'label'], path);
  req(draft, ['draftId', 'title', 'kind', 'currentRevision', 'revisions', 'label'], path);
  idText(draft.draftId, `${path}.draftId`);
  line(draft.title, `${path}.title`, 160);
  enumValue(draft.kind, DRAFT_KINDS, `${path}.kind`);
  ok(draft.label === DRAFT_LABEL, `${path}.label`, `草稿来源标签须固定为 ${DRAFT_LABEL}`);
  const revisions = list(draft.revisions, `${path}.revisions`, X.draftRevisionsPerDraft, 1);
  for (const [index, revision] of revisions.entries()) {
    checkDraftRevision(revision, `${path}.revisions[${index}]`);
    ok(revision.revision === index + 1, `${path}.revisions[${index}].revision`, '修订号须连续从 1 开始');
  }
  ok(Number.isSafeInteger(draft.currentRevision) && draft.currentRevision === revisions.length,
    `${path}.currentRevision`, '当前修订号须指向最后一个修订');
}

function checkApproval(approval, path) {
  shape(approval, ['id', 'proposalId', 'decision', 'actor', 'feedback', 'requestId', 'payloadDigest', 'decidedAt', 'resultRevision', 'error'], path);
  req(approval, ['id', 'proposalId', 'decision', 'actor', 'requestId', 'decidedAt'], path);
  idText(approval.id, `${path}.id`);
  idText(approval.proposalId, `${path}.proposalId`);
  enumValue(approval.decision, ['approved', 'rejected'], `${path}.decision`);
  ok(approval.actor === 'owner', `${path}.actor`, '审批人只能是 owner');
  if (own(approval, 'feedback')) text(approval.feedback, `${path}.feedback`, X.approvalFeedbackChars, { nonempty: false });
  requestKey(approval.requestId, `${path}.requestId`);
  if (own(approval, 'payloadDigest')) hex64(approval.payloadDigest, `${path}.payloadDigest`);
  timestamp(approval.decidedAt, `${path}.decidedAt`);
  if (own(approval, 'resultRevision')) ok(Number.isSafeInteger(approval.resultRevision) && approval.resultRevision >= 0,
    `${path}.resultRevision`, '结果修订须为非负整数');
  if (own(approval, 'error')) checkError(approval.error, `${path}.error`);
}

function checkValue(value, path) {
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') {
    ok(Number.isFinite(value), path, '数值须有限');
    return null;
  }
  if (typeof value === 'string') {
    ok(!value.includes('\0'), path, '字面量不得含空字符');
    ok(value.length <= X.literalMaxChars, path, `字面量最长 ${X.literalMaxChars} 字符；超长文本须走草稿引用`, 'LIMIT');
    return null;
  }
  ok(value !== null && typeof value === 'object' && !Array.isArray(value), path, '只能是字面量或草稿引用');
  shape(value, ['draftId', 'revision'], path);
  req(value, ['draftId', 'revision'], path);
  idText(value.draftId, `${path}.draftId`);
  ok(Number.isSafeInteger(value.revision) && value.revision >= 1, `${path}.revision`, '草稿修订号须为正整数');
  return `${value.draftId}@${value.revision}`;
}

function checkStoredOperation(operation, path) {
  shape(operation, ['op', 'table', 'rowId', 'fields', 'id', 'field', 'value', 'actionType'], path);
  ok(own(operation, 'op') && (operation.op === 'create' || operation.op === 'update'), `${path}.op`, '仅支持 create/update');
  const refs = [];
  if (operation.op === 'create') {
    shape(operation, ['op', 'table', 'rowId', 'fields'], path);
    req(operation, ['op', 'table', 'rowId', 'fields'], path);
    key(operation.table, `${path}.table`);
    idText(operation.rowId, `${path}.rowId`);
    ok(operation.fields && typeof operation.fields === 'object' && !Array.isArray(operation.fields),
      `${path}.fields`, '须为字段对象');
    const names = Object.keys(operation.fields);
    ok(names.length >= 1 && names.length <= X.proposalCreateFieldsMax, `${path}.fields`,
      `创建字段须为 1–${X.proposalCreateFieldsMax} 个`);
    for (const name of names) {
      key(name, `${path}.fields.${name}`);
      const ref = checkValue(operation.fields[name], `${path}.fields.${name}`);
      if (ref) refs.push(ref);
    }
  } else {
    shape(operation, ['op', 'table', 'id', 'field', 'value', 'actionType'], path);
    req(operation, ['op', 'table', 'id', 'field', 'value', 'actionType'], path);
    key(operation.table, `${path}.table`);
    idText(operation.id, `${path}.id`);
    key(operation.field, `${path}.field`);
    enumValue(operation.actionType, ['edit', 'transition'], `${path}.actionType`);
    const ref = checkValue(operation.value, `${path}.value`);
    if (ref) refs.push(ref);
  }
  return refs;
}

function checkLocatorValue(value, path, depth = 0) {
  ok(depth <= 8, path, '来源定位嵌套过深');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') { ok(Number.isFinite(value), path, '来源定位数值须有限'); return; }
  if (typeof value === 'string') { ok(value.length <= 4096 && !value.includes('\0'), path, '来源定位文字过长或含空字符'); return; }
  ok(value !== null && typeof value === 'object', path, '来源定位仅接受纯 JSON');
  if (Array.isArray(value)) {
    ok(value.length <= 256, path, '来源定位数组过长');
    for (const [index, item] of value.entries()) checkLocatorValue(item, `${path}[${index}]`, depth + 1);
    return;
  }
  const keys = Object.keys(value);
  ok(keys.length <= 64, path, '来源定位字段过多');
  for (const name of keys) {
    ok(name !== 'receipt' && name !== 'root', `${path}.${name}`, '来源定位不得保存 receipt 能力或 root');
    checkLocatorValue(value[name], `${path}.${name}`, depth + 1);
  }
}

function checkSourceLocators(locators, path) {
  const items = list(locators, path, X.sourceLocators, 0);
  for (const [index, locator] of items.entries()) {
    const at = `${path}[${index}]`;
    ok(locator !== null && typeof locator === 'object' && !Array.isArray(locator), at, '来源定位须为对象');
    checkLocatorValue(locator, at);
    if (own(locator, 'path')) {
      const p = locator.path;
      ok(typeof p === 'string' && p.length > 0 && !p.includes('\0'), `${at}.path`, '来源路径无效');
      ok(!p.startsWith('/') && !p.startsWith('\\') && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..'),
        `${at}.path`, '来源路径须为相对路径且不得越界');
    }
  }
}

function checkBeforePreviews(previews, path) {
  const items = list(previews, path, X.beforePreviews, 0);
  for (const [index, preview] of items.entries()) {
    const at = `${path}[${index}]`;
    shape(preview, ['table', 'id', 'field', 'preview', 'chars'], at);
    req(preview, ['table', 'id', 'field', 'preview', 'chars'], at);
    key(preview.table, `${at}.table`);
    idText(preview.id, `${at}.id`);
    key(preview.field, `${at}.field`);
    ok(preview.preview === null || (typeof preview.preview === 'string' && preview.preview.length <= X.previewChars
      && !preview.preview.includes('\0')), `${at}.preview`, `旧值预览须为不超过 ${X.previewChars} 字符的字符串或 null`);
    ok(Number.isSafeInteger(preview.chars) && preview.chars >= 0, `${at}.chars`, '原长度须为非负安全整数');
  }
}

function checkCommit(commit, path) {
  shape(commit, ['requestId', 'payloadDigest', 'startedAt'], path);
  req(commit, ['requestId', 'payloadDigest'], path);
  requestKey(commit.requestId, `${path}.requestId`);
  hex64(commit.payloadDigest, `${path}.payloadDigest`);
  if (own(commit, 'startedAt')) timestamp(commit.startedAt, `${path}.startedAt`);
}

function validateDraftRef(ref, path = 'draftRef') {
  shape(ref, ['draftId', 'revision', 'sha256', 'chars'], path);
  req(ref, ['draftId', 'revision', 'sha256', 'chars'], path);
  idText(ref.draftId, `${path}.draftId`);
  ok(Number.isSafeInteger(ref.revision) && ref.revision >= 1, `${path}.revision`, '草稿修订号须为正整数');
  hex64(ref.sha256, `${path}.sha256`);
  ok(Number.isSafeInteger(ref.chars) && ref.chars >= 0 && ref.chars <= X.draftMaxChars, `${path}.chars`, '字符数超限');
  return ref;
}

function checkProposal(proposal, path, task) {
  shape(proposal, ['id', 'taskId', 'runId', 'baseRevision', 'status', 'summary', 'reason', 'operations', 'draftRefs',
    'sourceLocators', 'beforePreviews', 'createdAt', 'updatedAt', 'commit', 'resultRevision', 'error'], path);
  req(proposal, ['id', 'taskId', 'runId', 'baseRevision', 'status', 'summary', 'operations', 'draftRefs',
    'sourceLocators', 'createdAt', 'updatedAt'], path);
  idText(proposal.id, `${path}.id`);
  ok(proposal.taskId === task.id, `${path}.taskId`, '提案 taskId 与任务不一致');
  idText(proposal.runId, `${path}.runId`);
  const sourceRun = task.runs.find(run => run.id === proposal.runId);
  ok(sourceRun, `${path}.runId`, '提案 runId 不在任务 runs 中', 'REFERENCE');
  ok(proposal.baseRevision === sourceRun.baseRevision, `${path}.baseRevision`, '提案 baseRevision 必须等于来源 Run 的固定修订', 'STALE');
  ok(Number.isSafeInteger(proposal.baseRevision) && proposal.baseRevision >= 0, `${path}.baseRevision`, 'baseRevision 须为非负整数');
  enumValue(proposal.status, PROPOSAL_STATUSES, `${path}.status`);
  text(proposal.summary, `${path}.summary`, X.proposalSummaryChars);
  if (own(proposal, 'reason')) text(proposal.reason, `${path}.reason`, X.proposalReasonChars, { nonempty: false });
  timestamp(proposal.createdAt, `${path}.createdAt`);
  timestamp(proposal.updatedAt, `${path}.updatedAt`);
  ok(proposal.updatedAt >= proposal.createdAt, `${path}.updatedAt`, 'updatedAt 不得早于 createdAt');

  const draftRefs = list(proposal.draftRefs, `${path}.draftRefs`, MAX_DRAFT_REFS, 0);
  const draftIndex = new Map();
  for (const draft of task.drafts) {
    for (const revision of draft.revisions) draftIndex.set(`${draft.draftId}@${revision.revision}`, revision);
  }
  const refKeys = [];
  for (const [index, ref] of draftRefs.entries()) {
    validateDraftRef(ref, `${path}.draftRefs[${index}]`);
    const refKey = `${ref.draftId}@${ref.revision}`;
    refKeys.push(refKey);
    const known = draftIndex.get(refKey);
    ok(known && known.sha256 === ref.sha256 && known.chars === ref.chars,
      `${path}.draftRefs[${index}]`, '草稿引用不在本任务台账或内容摘要不符', 'STALE');
  }
  uniqueBy(refKeys, `${path}.draftRefs`);

  const operations = list(proposal.operations, `${path}.operations`, X.proposalOps, 1);
  const usedRefs = [];
  for (const [index, operation] of operations.entries()) {
    usedRefs.push(...checkStoredOperation(operation, `${path}.operations[${index}]`));
  }
  const usedSet = new Set(usedRefs);
  ok([...usedSet].every(refKey => refKeys.includes(refKey)), `${path}.operations`, '操作引用了未登记的草稿修订', 'INVALID');
  ok(refKeys.every(refKey => usedSet.has(refKey)), `${path}.draftRefs`, 'draftRefs 必须与操作中的草稿引用逐一对应');

  checkSourceLocators(proposal.sourceLocators, `${path}.sourceLocators`);
  if (own(proposal, 'beforePreviews')) checkBeforePreviews(proposal.beforePreviews, `${path}.beforePreviews`);
  if (own(proposal, 'commit')) checkCommit(proposal.commit, `${path}.commit`);
  if (own(proposal, 'resultRevision')) ok(Number.isSafeInteger(proposal.resultRevision) && proposal.resultRevision >= 0,
    `${path}.resultRevision`, '结果修订须为非负整数');
  if (own(proposal, 'error')) checkError(proposal.error, `${path}.error`);

  const status = proposal.status;
  if (['committing', 'uncertain', 'committed'].includes(status)) {
    ok(own(proposal, 'commit'), `${path}.commit`, `${status} 提案必须带 commit 预写`);
  } else if (status === 'pending' || status === 'rejected' || status === 'withdrawn') {
    ok(!own(proposal, 'commit'), `${path}.commit`, `${status} 提案不得带 commit`);
  }
  if (status === 'committed') {
    ok(own(proposal, 'resultRevision'), `${path}.resultRevision`, '已提交提案必须记录 resultRevision');
  } else {
    ok(!own(proposal, 'resultRevision'), `${path}.resultRevision`, '仅 committed 提案可记录 resultRevision');
  }
}

function checkStepRecord(record, path, maxSteps = TASK_RUN_HARD.maxSteps) {
  shape(record, ['turn', 'step', 'startedAt', 'endedAt', 'status', 'toolCalls', 'usage', 'finish'], path);
  req(record, ['turn', 'step', 'startedAt', 'status', 'toolCalls'], path);
  ok(record.turn === 1, `${path}.turn`, '仅支持单 turn 记录');
  ok(Number.isSafeInteger(record.step) && record.step >= 1 && record.step <= maxSteps,
    `${path}.step`, `步骤号须为 1–${maxSteps}`);
  timestamp(record.startedAt, `${path}.startedAt`);
  if (own(record, 'endedAt')) {
    timestamp(record.endedAt, `${path}.endedAt`);
    ok(record.endedAt >= record.startedAt, `${path}.endedAt`, '结束时间不得早于开始时间');
  }
  enumValue(record.status, STEP_STATUSES, `${path}.status`);
  if (record.status !== 'running') ok(own(record, 'endedAt'), `${path}.endedAt`, '已结束步骤须记录 endedAt');
  if (own(record, 'finish')) text(record.finish, `${path}.finish`, 64);
  if (own(record, 'usage')) checkNormalizedUsage(record.usage, `${path}.usage`);
  const calls = list(record.toolCalls, `${path}.toolCalls`, TASK_RUN_HARD.maxCalls, 0);
  const callIds = [];
  for (const [index, call] of calls.entries()) {
    const at = `${path}.toolCalls[${index}]`;
    shape(call, ['callId', 'name', 'status', 'code', 'startedAt', 'endedAt', 'argsDigest', 'summary'], at);
    req(call, ['callId', 'name', 'status'], at);
    idText(call.callId, `${at}.callId`);
    ok(typeof call.name === 'string' && TOOL_NAME.test(call.name), `${at}.name`, '工具名无效');
    enumValue(call.status, TOOL_CALL_STATUSES, `${at}.status`);
    callIds.push(call.callId);
    if (own(call, 'code')) ok(typeof call.code === 'string' && ERROR_CODE.test(call.code), `${at}.code`, '错误码格式无效');
    if (own(call, 'startedAt')) timestamp(call.startedAt, `${at}.startedAt`);
    if (own(call, 'endedAt')) {
      timestamp(call.endedAt, `${at}.endedAt`);
      if (own(call, 'startedAt')) ok(call.endedAt >= call.startedAt, `${at}.endedAt`, '结束时间不得早于开始时间');
    }
    if (own(call, 'argsDigest')) text(call.argsDigest, `${at}.argsDigest`, 128);
    if (own(call, 'summary')) text(call.summary, `${at}.summary`, 512, { nonempty: false });
  }
  uniqueBy(callIds, `${path}.toolCalls`);
}

function checkRun(run, path, taskId) {
  shape(run, ['id', 'taskId', 'attempt', 'provider', 'model', 'status', 'baseRevision', 'maxSteps', 'maxCalls', 'maxTokens',
    'timeoutMs', 'startedAt', 'endedAt', 'calls', 'steps', 'finalText', 'usage', 'error'], path);
  req(run, ['id', 'taskId', 'attempt', 'provider', 'model', 'status', 'baseRevision', 'maxSteps', 'maxCalls', 'maxTokens',
    'timeoutMs', 'calls', 'steps', 'usage'], path);
  idText(run.id, `${path}.id`);
  ok(run.taskId === taskId, `${path}.taskId`, 'Run taskId 与任务不一致');
  ok(Number.isSafeInteger(run.attempt) && run.attempt >= 1, `${path}.attempt`, 'attempt 须为正整数');
  text(run.provider, `${path}.provider`, 256);
  text(run.model, `${path}.model`, 256);
  enumValue(run.status, RUN_STATUSES, `${path}.status`);
  ok(Number.isSafeInteger(run.baseRevision) && run.baseRevision >= 0, `${path}.baseRevision`, 'baseRevision 须为非负整数');
  ok(Number.isSafeInteger(run.maxSteps) && run.maxSteps >= 1 && run.maxSteps <= TASK_RUN_HARD.maxSteps, `${path}.maxSteps`, '步数上限无效');
  ok(Number.isSafeInteger(run.maxCalls) && run.maxCalls >= 1 && run.maxCalls <= TASK_RUN_HARD.maxCalls, `${path}.maxCalls`, '调用上限无效');
  ok(run.maxTokens === null || (Number.isSafeInteger(run.maxTokens) && run.maxTokens >= 1 && run.maxTokens <= TASK_RUN_HARD.maxTokensPerRun), `${path}.maxTokens`, 'token 上限无效');
  ok(run.timeoutMs === null || (Number.isSafeInteger(run.timeoutMs) && run.timeoutMs >= 1 && run.timeoutMs <= TASK_RUN_HARD.timeoutMs), `${path}.timeoutMs`, '超时上限无效');
  ok(Number.isSafeInteger(run.calls) && run.calls >= 0, `${path}.calls`, '调用计数须为非负整数');
  if (own(run, 'startedAt')) timestamp(run.startedAt, `${path}.startedAt`);
  if (own(run, 'endedAt')) {
    timestamp(run.endedAt, `${path}.endedAt`);
    if (own(run, 'startedAt')) ok(run.endedAt >= run.startedAt, `${path}.endedAt`, '结束时间不得早于开始时间');
  }
  const terminal = !isRunActive(run.status);
  if (terminal) ok(own(run, 'endedAt'), `${path}.endedAt`, '终态 Run 须记录 endedAt');
  else ok(!own(run, 'endedAt'), `${path}.endedAt`, '活跃 Run 不应有 endedAt');
  if (own(run, 'finalText')) {
    ok(typeof run.finalText === 'string' && run.finalText.length <= X.finalTextChars && !run.finalText.includes('\0'),
      `${path}.finalText`, `最终摘要最长 ${X.finalTextChars} 字符`);
  }
  checkUsageSummary(run.usage, `${path}.usage`);
  if (own(run, 'error')) checkError(run.error, `${path}.error`);
  const steps = list(run.steps, `${path}.steps`, TASK_RUN_HARD.maxSteps, 0);
  const stepNumbers = [];
  for (const [index, step] of steps.entries()) {
    checkStepRecord(step, `${path}.steps[${index}]`, run.maxSteps);
    stepNumbers.push(step.step);
  }
  uniqueBy(stepNumbers, `${path}.steps`);
}

function checkTask(task, path) {
  shape(task, ['id', 'boardId', 'project', 'stage', 'templateKey', 'roleKey', 'title', 'goalSnapshot', 'inputs', 'sourceRoot',
    'provider', 'model', 'autonomy', 'status', 'revision', 'currentRunId', 'activeRunId', 'pauseReason', 'usageTotals',
    'createdAt', 'updatedAt', 'plan', 'runs', 'drafts', 'proposals', 'approvals'], path);
  req(task, ['id', 'boardId', 'project', 'templateKey', 'roleKey', 'title', 'goalSnapshot', 'inputs', 'provider', 'model',
    'autonomy', 'status', 'revision', 'usageTotals', 'createdAt', 'updatedAt', 'runs', 'drafts', 'proposals', 'approvals'], path);
  idText(task.id, `${path}.id`);
  idText(task.boardId, `${path}.boardId`);
  ok(typeof task.project === 'string' && task.project.length <= 256 && !/[\u0000-\u001f\u007f]/.test(task.project),
    `${path}.project`, '项目标签须为不超过 256 字符的文字');
  if (own(task, 'stage')) {
    const at = path + '.stage';
    shape(task.stage, ['key', 'chainId', 'definition'], at);
    key(task.stage.key, at + '.key');
    idText(task.stage.chainId, at + '.chainId');
    hex64(task.stage.definition, at + '.definition');
  }
  key(task.templateKey, `${path}.templateKey`);
  key(task.roleKey, `${path}.roleKey`);
  line(task.title, `${path}.title`, 160);
  text(task.goalSnapshot, `${path}.goalSnapshot`, X.goalChars);
  const inputs = list(task.inputs, `${path}.inputs`, X.taskInputs, 0);
  const inputKeys = [];
  for (const [index, input] of inputs.entries()) {
    const at = `${path}.inputs[${index}]`;
    shape(input, ['key', 'table', 'rowIds'], at);
    req(input, ['key', 'table', 'rowIds'], at);
    key(input.key, `${at}.key`);
    key(input.table, `${at}.table`);
    inputKeys.push(input.key);
    const rowIds = list(input.rowIds, `${at}.rowIds`, X.inputRows, 1);
    rowIds.forEach((id, rowIndex) => idText(id, `${at}.rowIds[${rowIndex}]`));
    uniqueBy(rowIds, `${at}.rowIds`);
  }
  uniqueBy(inputKeys, `${path}.inputs`);
  if (own(task, 'sourceRoot')) {
    ok(typeof task.sourceRoot === 'string' && task.sourceRoot.length > 0 && task.sourceRoot.length <= 4096
      && !/[\u0000\r\n]/.test(task.sourceRoot), `${path}.sourceRoot`, '来源根路径无效');
  }
  text(task.provider, `${path}.provider`, 256);
  text(task.model, `${path}.model`, 256);
  ok(task.autonomy === 'propose', `${path}.autonomy`, 'P0 仅允许 autonomy:"propose"');
  enumValue(task.status, TASK_STATUSES, `${path}.status`);
  ok(Number.isSafeInteger(task.revision) && task.revision >= 0, `${path}.revision`, '任务修订须为非负整数');
  timestamp(task.createdAt, `${path}.createdAt`);
  timestamp(task.updatedAt, `${path}.updatedAt`);
  ok(task.updatedAt >= task.createdAt, `${path}.updatedAt`, 'updatedAt 不得早于 createdAt');
  if (own(task, 'pauseReason')) enumValue(task.pauseReason, PAUSE_REASONS, `${path}.pauseReason`);
  checkUsageSummary(task.usageTotals, `${path}.usageTotals`);
  if (own(task, 'plan')) validatePlan(task.plan, `${path}.plan`);

  const runs = list(task.runs, `${path}.runs`, X.runsPerTask, 0);
  const runIds = [], attempts = [];
  for (const [index, run] of runs.entries()) {
    checkRun(run, `${path}.runs[${index}]`, task.id);
    runIds.push(run.id); attempts.push(run.attempt);
  }
  uniqueBy(runIds, `${path}.runs`); uniqueBy(attempts, `${path}.runs`);
  const activeRuns = runs.filter(run => isRunActive(run.status));
  ok(activeRuns.length <= 1, `${path}.runs`, '同一任务至多一个活跃 Run');
  if (own(task, 'currentRunId')) ok(runIds.includes(task.currentRunId), `${path}.currentRunId`, 'currentRunId 不在 runs 中', 'REFERENCE');
  // A single active Run always has exactly one identity in activeRunId.
  // Older persisted records that omitted the pointer are normalized on the
  // validation copy; a mismatching pointer is still rejected below.
  if (activeRuns.length === 1 && !own(task, 'activeRunId')) task.activeRunId = activeRuns[0].id;
  if (own(task, 'activeRunId')) {
    const active = runs.find(run => run.id === task.activeRunId);
    ok(active, `${path}.activeRunId`, 'activeRunId 不在 runs 中', 'REFERENCE');
    ok(isRunActive(active.status), `${path}.activeRunId`, 'activeRunId 必须指向活跃 Run');
    ok(activeRuns.length === 1 && activeRuns[0].id === task.activeRunId,
      `${path}.activeRunId`, 'activeRunId 必须与唯一活跃 Run 一致');
  }

  const drafts = list(task.drafts, `${path}.drafts`, X.draftsPerTask, 0);
  const draftIds = [];
  let totalChars = 0;
  for (const [index, draft] of drafts.entries()) {
    checkDraftMeta(draft, `${path}.drafts[${index}]`);
    draftIds.push(draft.draftId);
    for (const revision of draft.revisions) totalChars += revision.chars;
  }
  uniqueBy(draftIds, `${path}.drafts`);
  ok(totalChars <= X.taskDraftTotalChars, `${path}.drafts`, '每任务草稿总字符数超限', 'LIMIT');

  const proposals = list(task.proposals, `${path}.proposals`, X.openProposalsPerTask + X.historyProposalsPerTask, 0);
  const proposalIds = [];
  let openProposals = 0, historyProposals = 0;
  for (const [index, proposal] of proposals.entries()) {
    checkProposal(proposal, `${path}.proposals[${index}]`, task);
    proposalIds.push(proposal.id);
    if (isProposalOpen(proposal.status)) openProposals++;
    else historyProposals++;
  }
  uniqueBy(proposalIds, `${path}.proposals`);
  ok(openProposals <= X.openProposalsPerTask, `${path}.proposals`, `每任务待审提案不得超过 ${X.openProposalsPerTask}`, 'CAPACITY');
  ok(historyProposals <= X.historyProposalsPerTask, `${path}.proposals`, `每任务历史提案不得超过 ${X.historyProposalsPerTask}`, 'CAPACITY');

  const approvals = list(task.approvals, `${path}.approvals`, X.approvalsPerTask, 0);
  const approvalIds = [];
  for (const [index, approval] of approvals.entries()) {
    checkApproval(approval, `${path}.approvals[${index}]`);
    approvalIds.push(approval.id);
  }
  uniqueBy(approvalIds, `${path}.approvals`);
}

function checkReceipt(receipt, path) {
  shape(receipt, ['digest', 'kind', 'at', 'resultRef'], path);
  req(receipt, ['digest', 'kind', 'at', 'resultRef'], path);
  hex64(receipt.digest, `${path}.digest`);
  ok(typeof receipt.kind === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(receipt.kind), `${path}.kind`, '回执类型无效');
  timestamp(receipt.at, `${path}.at`);
  ok((typeof receipt.resultRef === 'string' && receipt.resultRef.length <= 512 && !receipt.resultRef.includes('\0')),
    `${path}.resultRef`, '回执结果引用无效');
}

export function createBoardLedger({ boardId } = {}) {
  idText(boardId, 'boardId');
  return { version: 1, boardId, halted: false, tasks: [], receipts: {} };
}

export function estimateLedgerBytes(ledger) {
  return Buffer.byteLength(JSON.stringify(ledger), 'utf8');
}

export function validateBoardLedger(ledger, { boardId } = {}) {
  const copy = snapshot(ledger, 'ledger', X.ledgerBytes);
  ok(copy.version === 1, 'ledger.version', '不支持的台账版本', 'UNAVAILABLE');
  shape(copy, ['version', 'boardId', 'halted', 'haltedAt', 'tasks', 'receipts'], 'ledger');
  req(copy, ['version', 'boardId', 'halted', 'tasks', 'receipts'], 'ledger');
  idText(copy.boardId, 'ledger.boardId');
  if (boardId !== undefined) ok(copy.boardId === boardId, 'ledger.boardId', '台账 boardId 不匹配', 'REFERENCE');
  bool(copy.halted, 'ledger.halted');
  if (copy.halted) {
    timestamp(copy.haltedAt, 'ledger.haltedAt');
    ok(own(copy, 'haltedAt'), 'ledger.haltedAt', 'halted 台账须记录 haltedAt');
  } else ok(!own(copy, 'haltedAt'), 'ledger.haltedAt', '未停止台账不得带 haltedAt');
  const tasks = list(copy.tasks, 'ledger.tasks', X.retainedTasks + X.nonTerminalTasks, 0);
  const taskIds = [];
  let nonTerminal = 0, terminalCount = 0, openBoard = 0;
  for (const [index, task] of tasks.entries()) {
    checkTask(task, `ledger.tasks[${index}]`);
    ok(task.boardId === copy.boardId, `ledger.tasks[${index}].boardId`, '任务 boardId 与台账不一致');
    taskIds.push(task.id);
    if (!isTaskTerminal(task.status)) nonTerminal++;
    else terminalCount++;
    openBoard += countOpenProposals(task);
  }
  uniqueBy(taskIds, 'ledger.tasks');
  ok(nonTerminal <= X.nonTerminalTasks, 'ledger.tasks', `未终态任务不得超过 ${X.nonTerminalTasks}`, 'CAPACITY');
  ok(terminalCount <= X.retainedTasks, 'ledger.tasks', `终态任务留存不得超过 ${X.retainedTasks}`, 'INVALID');
  ok(openBoard <= X.openProposalsPerBoard, 'ledger.tasks', `每板待审提案不得超过 ${X.openProposalsPerBoard}`, 'CAPACITY');
  ok(copy.receipts && typeof copy.receipts === 'object' && !Array.isArray(copy.receipts), 'ledger.receipts', '回执须为对象');
  const receiptKeys = Object.keys(copy.receipts);
  ok(receiptKeys.length <= X.receipts, 'ledger.receipts', `回执不得超过 ${X.receipts}`, 'CAPACITY');
  for (const keyName of receiptKeys) {
    requestKey(keyName, `ledger.receipts.${keyName}`);
    checkReceipt(copy.receipts[keyName], `ledger.receipts.${keyName}`);
  }
  return copy;
}

// Stored documents fail closed: unknown versions and malformed records are
// UNAVAILABLE and the caller receives a fresh error without any overwrite.
export function openBoardLedger(raw, { boardId } = {}) {
  try {
    return validateBoardLedger(raw, { boardId });
  } catch (error) {
    throw Object.assign(new Error('台账版本或记录不可用，已拒绝打开并保留原字节。'), { code: 'UNAVAILABLE', cause: error.code });
  }
}

export function validateTask(task) {
  const copy = snapshot(task, 'task', X.ledgerBytes);
  checkTask(copy, 'task');
  return copy;
}

export function validateProposalForTask(proposal, task) {
  const copyTask = snapshot(task, 'task', X.ledgerBytes);
  const copyProposal = snapshot(proposal, 'proposal', X.ledgerBytes);
  checkProposal(copyProposal, 'proposal', copyTask);
  return copyProposal;
}

function trimTaskCollections(task, keepProposal) {
  // Keep all open proposals; retain newest 8 terminal history entries.
  const terminalProposals = task.proposals
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => isProposalTerminal(item.status))
    .sort((a, b) => Number(a.item.id === keepProposal) - Number(b.item.id === keepProposal)
      || a.item.updatedAt - b.item.updatedAt || a.index - b.index);
  if (terminalProposals.length > X.historyProposalsPerTask) {
    const drop = new Set(terminalProposals.slice(0, terminalProposals.length - X.historyProposalsPerTask).map(entry => entry.item.id));
    task.proposals = task.proposals.filter(item => !drop.has(item.id));
  }
  // Keep active runs and runs referenced by any retained proposal (open or
  // historical): a validated proposal always points at a retained Run. Then
  // retain the latest 20.
  const keptRuns = new Set(task.proposals.map(item => item.runId));
  if (task.runs.length > X.runsPerTask) {
    const protectedIds = new Set(task.runs.filter(run => isRunActive(run.status) || keptRuns.has(run.id)).map(run => run.id));
    const removable = task.runs.filter(run => !protectedIds.has(run.id)).sort((a, b) => a.attempt - b.attempt);
    const excess = task.runs.length - X.runsPerTask;
    if (removable.length < excess) cap();
    const drop = new Set(removable.slice(0, excess).map(run => run.id));
    task.runs = task.runs.filter(run => !drop.has(run.id));
  }
}

function trimReceipts(ledger, append) {
  const entries = Object.entries(ledger.receipts);
  const limit = X.receipts - (append ? 1 : 0);
  if (entries.length > limit) {
    entries.sort(([ka, a], [kb, b]) => a.at - b.at || (ka < kb ? -1 : ka > kb ? 1 : 0));
    for (const [key] of entries.slice(0, entries.length - limit)) delete ledger.receipts[key];
  }
  // Keep the new receipt even if the clock moved backwards.
  if (append) ledger.receipts = { ...ledger.receipts, [append.requestId]: append.receipt };
}

// Trim only the documented retention sets. Never drops an open proposal, its
// task or its run; if the board still exceeds the byte budget, reject CAPACITY.
export function trimLedgerForCapacity(ledger, { maxBytes = X.ledgerBytes, append, keepProposal } = {}) {
  ok(Number.isSafeInteger(maxBytes) && maxBytes > 0, 'maxBytes', '容量上限须为正整数');
  const copy = snapshot(ledger, 'ledger', Math.max(X.ledgerBytes * 8, maxBytes * 2));
  ok(copy.version === 1, 'ledger.version', '不支持的台账版本', 'UNAVAILABLE');
  ok(Array.isArray(copy.tasks), 'ledger.tasks', '台账 tasks 无效');
  ok(copy.receipts && typeof copy.receipts === 'object' && !Array.isArray(copy.receipts), 'ledger.receipts', '台账 receipts 无效');
  for (const task of copy.tasks) {
    if (!task || typeof task !== 'object' || !Array.isArray(task.proposals) || !Array.isArray(task.runs)) {
      fail('INVALID', 'ledger.tasks', '台账任务缺少 runs/proposals');
    }
    trimTaskCollections(task, keepProposal);
  }
  const terminal = copy.tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => isTaskTerminal(task.status)
      && !task.proposals.some(item => isProposalOpen(item.status)))
    .sort((a, b) => ((a.task.updatedAt ?? a.task.createdAt) - (b.task.updatedAt ?? b.task.createdAt)) || (a.index - b.index));
  const terminalCount = copy.tasks.filter(task => isTaskTerminal(task.status)).length;
  if (terminalCount > X.retainedTasks) {
    const excess = terminalCount - X.retainedTasks;
    if (terminal.length < excess) cap();
    const drop = new Set(terminal.slice(0, excess).map(entry => entry.task.id));
    copy.tasks = copy.tasks.filter(task => !drop.has(task.id));
  }
  if (append) ok(!own(copy.receipts, append.requestId), 'requestId', '回执已存在', 'DUPLICATE');
  trimReceipts(copy, append);
  let clean;
  try { clean = validateBoardLedger(copy); }
  catch (error) {
    if (error.code === 'LIMIT' || error.code === 'CAPACITY') cap();
    throw error;
  }
  if (estimateLedgerBytes(clean) > maxBytes) cap();
  return clean;
}

export function addReceipt(ledger, requestId, receipt, { maxBytes } = {}) {
  requestKey(requestId, 'requestId');
  const value = snapshot(receipt, 'receipt', 4096);
  checkReceipt(value, 'receipt');
  return trimLedgerForCapacity(ledger, {
    maxBytes, append: { requestId, receipt: value },
    keepProposal: value.kind === 'taskdecide' ? value.resultRef : undefined,
  });
}

export function setLedgerHalted(ledger, halted, { now = Date.now } = {}) {
  bool(halted, 'halted');
  const copy = validateBoardLedger(ledger);
  copy.halted = halted;
  if (halted) {
    const at = typeof now === 'function' ? now() : now;
    timestamp(at, 'now');
    copy.haltedAt = at;
  } else delete copy.haltedAt;
  return copy;
}

// A terminal run cannot leave an in-flight step or tool call in the UI.
export function finishRun(run, { runStatus, errorCode, finalText }, at) {
  run.status = runStatus;
  run.endedAt = Math.max(at, run.startedAt ?? at);
  const completed = runStatus === RUN_STATUS.COMPLETED;
  if (completed) {
    delete run.error;
    run.finalText = (finalText ?? '').slice(0, X.finalTextChars);
  } else run.error = { code: errorCode ?? 'FAILED' };
  const status = completed ? 'completed'
    : runStatus === RUN_STATUS.CANCELLED || runStatus === RUN_STATUS.INTERRUPTED ? 'cancelled' : 'failed';
  for (const step of run.steps) {
    if (step.status === 'running') {
      step.status = status;
      step.endedAt = Math.max(at, step.startedAt);
    }
    for (const call of step.toolCalls) {
      if (call.status !== 'pending' && call.status !== 'running') continue;
      call.status = status;
      call.endedAt = Math.max(at, call.startedAt ?? at);
      if (!completed) call.code = errorCode ?? 'TOOL_FAILED';
    }
  }
}

// Reopening never resumes a model or resends a write. The kernel supplies
// the set of live controls when reading a ledger already open in this process.
export function normalizeLedgerOnOpen(raw, { boardId, now = Date.now, isLive = () => false } = {}) {
  const ledger = openBoardLedger(raw, { boardId });
  const at = typeof now === 'function' ? now() : now;
  timestamp(at, 'now');
  let changed = false;
  for (const task of ledger.tasks) {
    let running = false;
    for (const run of task.runs) {
      if (!isRunActive(run.status)) continue;
      if (isLive(run.id)) {
        running = true;
        continue;
      }
      finishRun(run, { runStatus: RUN_STATUS.INTERRUPTED, errorCode: 'INTERRUPTED' }, at);
      changed = true;
    }
    for (const proposal of task.proposals) {
      if (proposal.status !== PROPOSAL_STATUS.COMMITTING) continue;
      proposal.status = PROPOSAL_STATUS.UNCERTAIN;
      proposal.updatedAt = Math.max(proposal.updatedAt, at);
      proposal.error = { code: 'UNCERTAIN' };
      changed = true;
    }
    if (running) continue;
    if (canPauseTask(task.status)) {
      task.status = countOpenProposals(task) ? TASK_STATUS.AWAITING_REVIEW : TASK_STATUS.PAUSED;
      task.pauseReason = 'restart';
    } else if (!own(task, 'activeRunId')) continue;
    delete task.activeRunId;
    task.updatedAt = Math.max(task.updatedAt, at);
    changed = true;
  }
  return { ledger, changed };
}

export function countOpenProposals(task) {
  return task.proposals.filter(item => isProposalOpen(item.status)).length;
}

function briefProposal({ id, summary, operations, baseRevision, status }) {
  const creates = operations.filter(op => op.op === 'create').length;
  const updates = operations.filter(op => op.op === 'update').length;
  return { proposalId: id, summary: summary.slice(0, X.previewChars), creates, updates, baseRevision, status };
}

export function taskSummary(task, boardRevision, preview = false) {
  const runs = task.runs ?? [];
  const lastRun = runs.at(-1);
  const open = task.proposals.filter(item => isProposalOpen(item.status));
  const pending = open.filter(item => item.status === PROPOSAL_STATUS.PENDING);
  return {
    id: task.id, boardId: task.boardId, project: task.project, templateKey: task.templateKey,
    ...(task.stage && { stage: task.stage }),
    roleKey: task.roleKey, title: task.title, status: task.status, revision: task.revision,
    provider: task.provider, model: task.model, createdAt: task.createdAt, updatedAt: task.updatedAt,
    ...(task.pauseReason ? { pauseReason: task.pauseReason } : {}),
    ...(task.currentRunId ? { currentRunId: task.currentRunId } : {}),
    ...(task.activeRunId ? { activeRunId: task.activeRunId } : {}),
    usageTotals: structuredClone(task.usageTotals),
    ...(task.plan ? { plan: structuredClone(task.plan) } : {}),
    runCount: runs.length,
    ...(lastRun ? {
      lastRun: {
        id: lastRun.id, attempt: lastRun.attempt, status: lastRun.status, calls: lastRun.calls,
        stepCount: lastRun.steps.length,
        baseRevision: lastRun.baseRevision, usage: structuredClone(lastRun.usage),
        ...(lastRun.error ? { error: structuredClone(lastRun.error) } : {}),
      },
    } : {}),
    openProposals: open.length,
    pendingProposals: pending.length, pendingProposalIds: pending.map(p => p.id),
    ...(preview && task.stage && { pendingItems: pending.map(briefProposal) }),
    currentBasePending: pending.filter(item => item.baseRevision === boardRevision).length,
    committedProposals: task.proposals.filter(item => item.status === PROPOSAL_STATUS.COMMITTED).length,
    uncertainProposals: open.filter(item => item.status === PROPOSAL_STATUS.UNCERTAIN).length,
    draftCount: task.drafts.length,
  };
}
