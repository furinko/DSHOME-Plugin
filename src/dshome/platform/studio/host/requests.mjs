import { assertData } from '../../core/data.mjs';
import { RUN_LIMIT_KEYS } from '../execution/contract.mjs';

// Owner-only wire input. Never spread additional client fields into an internal port.
export const STUDIO_REQUESTS = Object.freeze({
  list: '', get: 'id revision?', history: 'id', receipt: 'requestId',
  edit: 'id expectedRevision requestId actions', restore: 'id expectedRevision revision requestId confirm',
  archive: 'id expectedRevision requestId value', purge: 'id expectedRevision requestId confirm',
  scenarios: 'id', saveScenario: 'id expectedRevision scenario',
  deleteScenario: 'id expectedRevision scenarioId version',
  export: 'id revision', import: 'text project?', upgrade: 'boardId project?', compose: 'name selections project?',
  manual: 'definition data? project? id? expectedRevision?',
  preflight: 'provider model withSource',
  start: 'prompt provider model consent root? project? id? expectedRevision? retryOf?',
  refresh: 'id expectedRevision root consent', revise: 'jobId revision prompt',
  inspectBinding: 'id expectedRevision root consent path',
  bind: 'id expectedRevision root consent bindings',
  amend: 'jobId revision definition',
  poll: 'jobId', renew: 'jobId', stop: 'jobId', confirm: 'jobId revision requestId confirm resolutions?',
  operationStart: 'id expectedRevision operation rowId provider model consent',
  operationBatch: 'id expectedRevision operation rowIds provider model consent',
  operationPoll: 'runId', operationStop: 'runId', operationDiscard: 'runId',
  operationConfirm: 'runId? runIds? expectedRevision requestId',
  operationList: 'id?',
  triggerArm: 'id expectedRevision trigger provider model consent budget',
  triggerDisarm: 'triggerId? id? all?',
  triggerStatus: 'id?',
  taskList: 'id',
  taskGet: 'id taskId',
  taskDraft: 'id taskId draftId revision? offset? limit?',
  taskStart: 'id expectedRevision requestId templateKey inputs? provider model consent root? title? limits?',
  taskResume: 'id taskId expectedRevision requestId limits?',
  taskPause: 'id taskId requestId',
  taskCancel: 'id taskId requestId',
  taskStopAll: 'id requestId',
  taskEnable: 'id requestId',
  taskDecide: 'id expectedRevision requestId proposalId decision feedback?',
  playbookStatus: 'id focusStageKey? selected?',
  playbookRun: 'id expectedRevision? stageKey? mode? provider? model? root? selected? consent requestId',
  playbookDecide: 'id expectedRevision? stageKey? taskId? proposalId? proposalIds? decision feedback? continueNext? requestId selected?',
  playbookStop: 'id requestId focusStageKey? selected?',
  playbookAutoApprove: 'id enabled requestId focusStageKey? selected?',
  assistantProjects: 'boardId',
  assistantBindProject: 'boardId expectedRevision version scope roots goal consent',
  assistantUnbindProject: 'boardId expectedRevision version projectId confirm',
  assistantRunProject: 'boardId expectedRevision version projectId mode requestId context? consent',
  assistantOpen: 'boardId sessionId? projectId? provider? model? context? cwd?',
  assistantSend: 'sessionId text provider? model? context? requestId?',
  assistantGet: 'sessionId',
  assistantStop: 'sessionId',
  assistantConfirmCard: 'sessionId cardId requestId',
  assistantDismissCard: 'sessionId cardId',
  assistantReset: 'sessionId',
  assistantCardDetail: 'sessionId cardId',
  assistantSetApproval: 'sessionId mode',
  assistantTaskDecide: 'sessionId decision proposalId? boardId expectedRevision? feedback? requestId? batches?',
  assistantStopTasks: 'sessionId',
});
const messages = {
  INVALID: '请检查工作台请求、字段和输入值。', DENIED: '没有本次操作的授权。',
  CANCELLED: '任务已停止或连接已失效。', STALE: '草案、项目资料或工作台版本已变动，请核对后重新预览。',
  DISARMED: '触发器已撤防，尚未确认的触发提案已取消，未写回。',
  NOT_FOUND: '找不到该任务或工作台。', CAPACITY: '超过制作或数据容量限制，请缩小范围。',
  UNAVAILABLE: '当前环境无法提供这项服务。', UNCERTAIN: '保存结果未确认，请核对回执，不要重复提交。',
  FAILED: '操作失败，请核对模型、资料和工作台设置。',
  NO_MODEL: '没有可用模型。请先配置模型，或重新选择。',
  ROUTE: '所选模型路线不可用，请重新选择。',
  TIMEOUT: '本次作业超时，已停止且不会写回。',
  OUTPUT_INVALID: '模型输出不符合声明的字段与约束，已拒绝且未写回。',
  OUTPUT_TOO_LARGE: '模型输出超过长度上限，已拒绝且未写回。',
  OVER_BUDGET: '已达到作业次数或输出预算上限，请稍后再试。',
  UNSUPPORTED: '当前版本不支持该能力或选项。',
};
export function problem(code, message = messages[code]) {
  return Object.assign(Error(message), { code, publicMessage: message });
}
export function check(value, code = 'INVALID', message) {
  if (!value) throw problem(code, message);
}
export function failure(e) {
  const code = Object.hasOwn(messages, e?.code) ? e.code : 'FAILED';
  const detail = e?.publicMessage;
  return problem(code, typeof detail === 'string' && detail ? detail.slice(0, 512) : messages[code]);
}
export function plain(value) {
  return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function bytes(value) { return Buffer.byteLength(JSON.stringify(value)); }
function exact(r, fields) {
  check(plain(r));
  const keys = fields.split(' ').filter(Boolean);
  for (const key of Object.keys(r)) check(!key.endsWith('?') && (keys.includes(key) || keys.includes(`${key}?`)));
  for (const key of keys) check(key.endsWith('?') || Object.hasOwn(r, key));
}
function line(value, max) {
  check(typeof value === 'string' && value.length <= max && value.trim() && !/[\u0000-\u001f]/u.test(value));
}
function reviewSelection({ taskId, proposalIds }) {
  line(taskId, 256);
  check(Array.isArray(proposalIds) && proposalIds.length > 0 && proposalIds.length <= 8);
  check(new Set(proposalIds).size === proposalIds.length);
  for (const id of proposalIds) line(id, 256);
}
function revision(n) { check(Number.isSafeInteger(n) && n > 0); }
function uuid(value) {
  check(typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value));
}
function scenario(input) {
  exact(input, 'id name baselineRevision deltas version');
  uuid(input.id);
  line(input.name, 64);
  revision(input.baselineRevision);
  check(Number.isSafeInteger(input.version) && input.version >= 0);
  check(Array.isArray(input.deltas) && input.deltas.length >= 1 && input.deltas.length <= 100);
  for (const delta of input.deltas) {
    exact(delta, 'table id field value');
    line(delta.table, 48);
    line(delta.id, 256);
    line(delta.field, 48);
    check(Number.isFinite(delta.value));
  }
}
export function parse(input) {
  try { assertData(input, 8 * 1024 * 1024); }
  catch (e) { throw problem(e.code === 'CAPACITY' ? 'CAPACITY' : 'INVALID'); }
  check(plain(input) && typeof input.action === 'string' && Object.hasOwn(STUDIO_REQUESTS, input.action));
  const r = structuredClone(input);
  if (r.action === 'preflight') {
    try {
      exact(r, `action ${STUDIO_REQUESTS.preflight}`);
      line(r.provider, 192);
      line(r.model, 256);
      check(typeof r.withSource === 'boolean');
      for (const name of [r.provider,r.model]) {
        check(name.trim() === name && !/(?:^[~/]|\\|:\/|(?:^|\/)\.{1,2}(?:\/|$)|[\s"'`(=]\/)/u.test(name));
      }
      return r;
    } catch { throw problem('INVALID', '[WH-H-INPUT] 请检查模型选择和检查参数。'); }
  }
  exact(r, `action ${STUDIO_REQUESTS[r.action]}`);
  for (const key of ['consent', 'confirm']) if (key in r) check(r[key] === true, 'DENIED');
  for (const key of ['revision', 'expectedRevision']) if (key in r) revision(r[key]);
  if ('requestId' in r) check(typeof r.requestId === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(r.requestId));
  if ('feedback' in r) check(typeof r.feedback === 'string' && r.feedback.length <= 2000 && !r.feedback.includes('\0'));
  if (r.action.startsWith('assistant')) return parseAssistantRequest(r);
  for (const key of ['id', 'jobId', 'boardId', 'model', 'name', 'runId', 'rowId', 'triggerId', 'taskId', 'templateKey', 'proposalId', 'draftId']) if (key in r) line(r[key], 256);
  if ('provider' in r) line(r.provider, 192);
  const routeIdentity = () => {
    for (const name of [r.provider, r.model]) {
      check(name.trim() === name && !/(?:^[~/]|\\|:\/|(?:^|\/)\.{1,2}(?:\/|$)|[\s"'`(=]\/)/u.test(name));
    }
  };
  const declaredKey = value => {
    line(value, 48);
    check(/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value) && !['true', 'false', 'prototype'].includes(value));
  };
  const operationRequest = ['operationStart', 'operationBatch'].includes(r.action);
  if (operationRequest) {
    declaredKey(r.operation);
    routeIdentity();
    if (r.action === 'operationBatch') {
      check(Array.isArray(r.rowIds) && r.rowIds.length >= 1 && r.rowIds.length <= 32);
      for (const rowId of r.rowIds) line(rowId, 256);
      check(new Set(r.rowIds).size === r.rowIds.length);
    }
  }
  if (r.action === 'triggerArm') {
    declaredKey(r.trigger);
    routeIdentity();
    check(plain(r.budget), 'INVALID');
    for (const key of Object.keys(r.budget)) check(key === 'maxCalls' || key === 'maxTokens', 'INVALID');
    for (const key of ['maxCalls', 'maxTokens']) {
      check(Number.isSafeInteger(r.budget[key]) && r.budget[key] >= 1 && r.budget[key] <= 1_000_000_000, 'INVALID');
    }
  }
  if (r.action === 'triggerDisarm') {
    if ('triggerId' in r) check(!('id' in r) && !('all' in r), 'INVALID');
    else check('id' in r && r.all === true, 'INVALID');
  }
  if (r.action === 'taskStart') {
    routeIdentity();
    if ('inputs' in r) {
      check(Array.isArray(r.inputs) && r.inputs.length <= 4);
      for (const input of r.inputs) {
        exact(input, 'key rowIds');
        line(input.key, 48);
        check(Array.isArray(input.rowIds) && input.rowIds.length >= 1 && input.rowIds.length <= 8);
        for (const rowId of input.rowIds) line(rowId, 256);
        check(new Set(input.rowIds).size === input.rowIds.length);
      }
    }
    if ('title' in r) line(r.title, 160);
  }
  if (r.action === 'taskResume' || r.action === 'taskStart') {
    if ('limits' in r) {
      check(plain(r.limits));
      for (const key of Object.keys(r.limits)) check(RUN_LIMIT_KEYS.includes(key));
      for (const [lk, value] of Object.entries(r.limits)) check(value === null ? (lk === 'timeoutMs' || lk === 'maxTokensPerRun') : (Number.isSafeInteger(value) && value >= 1));
    }
  }
  if (r.action === 'taskDraft') {
    if ('offset' in r) check(Number.isSafeInteger(r.offset) && r.offset >= 0 && r.offset <= 1_000_000_000);
    if ('limit' in r) check(Number.isSafeInteger(r.limit) && r.limit >= 1 && r.limit <= 16000);
  }
  if (r.action === 'taskDecide') check(['approve', 'reject', 'reconcile'].includes(r.decision));
  if ('selected' in r && r.action.startsWith('playbook')) {
    check(plain(r.selected) && Object.keys(r.selected).length <= 32);
    for (const [tk, ids] of Object.entries(r.selected)) {
      check(/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(tk));
      check(Array.isArray(ids) && ids.length <= 16);
      for (const id of ids) line(id, 256);
    }
  }
  if ('focusStageKey' in r) declaredKey(r.focusStageKey);
  if (r.action === 'playbookRun') {
    if ('stageKey' in r) declaredKey(r.stageKey);
    if ('mode' in r) check(r.mode === 'step' || r.mode === 'auto');
    if ('provider' in r || 'model' in r) { check('provider' in r && 'model' in r); routeIdentity(); }
  }
  if (r.action === 'playbookDecide') {
    if ('stageKey' in r) declaredKey(r.stageKey);
    check(['approve', 'reject'].includes(r.decision));
    if ('proposalId' in r) check(!('proposalIds' in r));
    else {
      check(r.decision === 'approve');
      check(r.taskId && r.proposalIds && r.expectedRevision && r.stageKey, 'STALE', '请刷新后重新核对待审提案。');
      reviewSelection(r);
    }
    if ('continueNext' in r) check(typeof r.continueNext === 'boolean');
  }
  if (r.action === 'playbookAutoApprove') check(typeof r.enabled === 'boolean');
  if (r.action === 'operationConfirm') {
    check(('runId' in r) !== ('runIds' in r), 'INVALID', '请提供 runId 或 runIds 之一。');
    if ('runIds' in r) {
      check(Array.isArray(r.runIds) && r.runIds.length >= 1 && r.runIds.length <= 32);
      for (const runId of r.runIds) line(runId, 256);
      check(new Set(r.runIds).size === r.runIds.length);
    }
  }
  if (r.action === 'saveScenario') {
    scenario(r.scenario);
    check(r.scenario.baselineRevision === r.expectedRevision, 'STALE');
  }
  if (r.action === 'deleteScenario') {
    uuid(r.scenarioId);
    revision(r.version);
  }
  if (r.action === 'archive') check(typeof r.value === 'boolean');
  if ('project' in r && r.project !== '') line(r.project, 256);
  if ('root' in r) line(r.root, 2048);
  if ('retryOf' in r) line(r.retryOf, 64);
  if ('path' in r) line(r.path, 4096);
  if (r.action === 'bind') {
    check(Array.isArray(r.bindings) && r.bindings.length > 0 && r.bindings.length <= 64);
    for (const item of r.bindings) {
      exact(item, 'table path version sheet? fields');
      line(item.table, 48);
      line(item.path, 4096);
      line(item.version, 512);
      if ('sheet' in item) line(item.sheet, 512);
      check(plain(item.fields) && Object.keys(item.fields).length > 0 && Object.keys(item.fields).length <= 128);
      for (const [key, field] of Object.entries(item.fields)) { line(key, 48); line(field, 1024); }
    }
  }
  if (['start', 'manual'].includes(r.action)) check(('id' in r) === ('expectedRevision' in r));
  if ('prompt' in r) check(typeof r.prompt === 'string' && r.prompt.trim() && !r.prompt.includes('\0') && r.prompt.length <= 4000);
  if ('definition' in r) check(plain(r.definition));
  if ('data' in r) check(plain(r.data));
  if ('text' in r) check(typeof r.text === 'string' && r.text.length <= 1024 * 1024);
  if ('actions' in r) check(Array.isArray(r.actions) && r.actions.length && r.actions.every(plain));
  if ('resolutions' in r) check(plain(r.resolutions) && Object.values(r.resolutions).every(x => x === 'local' || x === 'source'));
  if ('selections' in r) {
    check(Array.isArray(r.selections) && r.selections.length && r.selections.length <= 64);
    for (const part of r.selections) {
      exact(part, 'id revision keys?');
      revision(part.revision);
      line(part.id, 256);
      if ('keys' in part) check(Array.isArray(part.keys) && part.keys.every(key => typeof key === 'string'));
    }
  }
  return r;
}

function parseAssistantRequest(r) {
  const idToken = value => {
    line(value, 80);
    check(/^[A-Za-z0-9_-]{1,80}$/.test(value));
  };
  if ('sessionId' in r) check(typeof r.sessionId === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(r.sessionId));
  if ('cardId' in r) idToken(r.cardId);
  if ('boardId' in r) check(typeof r.boardId === 'string' && r.boardId.length <= 256 && !/[\u0000-\u001f]/u.test(r.boardId));
  for (const key of ['provider', 'model']) {
    if (key in r) {
      line(r[key], key === 'provider' ? 192 : 256);
      check(r[key].trim() === r[key] && !/[\s"'`\\]|:\/|^[~/]/u.test(r[key]));
    }
  }
  if ('cwd' in r) check(typeof r.cwd === 'string' && r.cwd.length > 0 && r.cwd.length <= 512 && ![...r.cwd].some(ch => ch.charCodeAt(0) < 32));
  if ('text' in r) check(typeof r.text === 'string' && r.text.trim().length > 0 && r.text.length <= 8000 && !r.text.includes('\0'));
  if ('context' in r) check(plain(r.context) && JSON.stringify(r.context).length <= 32768);
  if ('projectId' in r) {
    uuid(r.projectId);
    check(!('cwd' in r || 'sessionId' in r));
  }
  if ('version' in r) check(Number.isSafeInteger(r.version) && r.version >= 0);
  if (r.action.includes('Project') || 'projectId' in r) line(r.boardId, 256);
  if (r.action === 'assistantBindProject') {
    if (r.scope !== null) {
      exact(r.scope, 'table rowId');
      line(r.scope.table, 48);
      line(r.scope.rowId, 256);
    }
    check(Array.isArray(r.roots) && r.roots.length >= 1 && r.roots.length <= 6);
    for (const root of r.roots) {
      exact(root, 'label path');
      line(root.label, 48);
      line(root.path, 2048);
    }
    check(typeof r.goal === 'string' && r.goal.trim() && r.goal.length <= 2000 && !r.goal.includes('\0'));
  }
  if (r.action === 'assistantRunProject') check(['plan', 'execute', 'sync'].includes(r.mode));
  else if ('mode' in r) check(['manual', 'data', 'all'].includes(r.mode));
  if ('decision' in r) check(['approve', 'reject'].includes(r.decision));
  if ('proposalId' in r) check(typeof r.proposalId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,124}$/.test(r.proposalId));
  if (r.action === 'assistantTaskDecide') {
    check(r.boardId);
    check(('proposalId' in r) !== ('batches' in r));
    if ('batches' in r) {
      check(r.expectedRevision, 'STALE', '请刷新后重新核对待审提案。');
      check(r.decision === 'approve' && Array.isArray(r.batches) && r.batches.length > 0 && r.batches.length <= 12);
      for (const item of r.batches) {
        exact(item, 'taskId proposalIds');
        reviewSelection(item);
      }
      check(new Set(r.batches.map(b => b.taskId)).size === r.batches.length);
    }
  }
  return r;
}

// Only a local source handle knows the project root. Suppress its common textual
// forms as well; never interpret a path written in a description as authorization.
export function description(text, root) {
  if (root) {
    const path = root.replace(/[\\/]+$/, '');
    check(path, 'INVALID');
    const match = path.split(/[\\/]+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+');
    text = text.replace(new RegExp(match, 'giu'), '【已授权项目】');
  }
  check(!/[a-z]:[\\/]|\\\\|file:\/\/|(?:^|[\s"“'：:（(`=「【])\/{1,2}[^/\s]+\/|\/(?:Users|home|root|tmp|mnt|Volumes|private|var|opt|etc)\//iu.test(text), 'DENIED',
    '请在资料来源中确认项目目录，描述中不要包含其他本机路径。');
  return text.trim();
}
