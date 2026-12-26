// Fixed deterministic task tools. Every argument is re-validated here against
// the role grants captured for this run; the Agent host only delivers raw JSON.
// No shell, filesystem, network, script or arbitrary path tool is ever defined.
import {
  EXECUTION_LIMITS as X, DRAFT_KINDS, TASK_RUN_DEFAULTS,
} from './contract.mjs';
import {
  PLAN_ITEM_STATUSES,
} from './model.mjs';

const BOARD_QUERY_RESULT_CHARS = 48_000;
const BOARD_QUERY_RESULT_BYTES = 131_072;
const SAFE = Object.freeze({
  INVALID: '参数不符合该工具的白名单、类型或长度约束。',
  FORBIDDEN: '当前任务角色未被授予该表、字段或操作。',
  REFERENCE: '引用的记录、草稿或目标不存在或不属于当前任务。',
  STALE: '数据或修订已变化，请重新读取后再试。',
  LIMIT: '超过该操作的长度、数量或结果上限，请缩小范围。',
  CAPACITY: '超过容量或配额上限。',
  DUPLICATE: '存在重复的目标、字段或标识。',
  READONLY: '不能写入只读、公式或主键字段。',
  TRANSITION: '不允许的状态迁移或初始状态。',
  TYPE: '值的类型、选项或格式不符合字段约束。',
  RANGE: '数值超出字段允许范围。',
  MISSING: '缺少必填字段或主键。',
  CONDITION: '不满足字段或动作条件。',
  UNAVAILABLE: '存储或资料暂不可用，未确认写入。',
  UNCERTAIN: '写入结果未确认，请勿重复提交。',
  CANCELLED: '执行已取消或授权已失效。',
  DENIED: '当前连接没有本次操作的授权。',
  TOOL_FAILED: '工具未能完成，请检查参数与资料范围。',
  CONTENT: '资料内容被安全策略拒绝。',
  FILE: '资料文件无法读取。',
  ENCODING: '资料文件编码不受支持。',
  TABLE: '资料表格无法读取或表头、工作表不符合要求。',
  EMPTY: '该范围内没有可读取的资料内容。',
  REVOKED: '资料授权已撤销。',
  RECEIPT: 'sources 只能填本次运行 project_read 返回的 receipt（read/inspect/sample/query 顶层 receipt 或 search 的 matches[].receipt）；当前凭据不属于本次运行或尚未读取。未引用文件来源时请省略 sources，不要填表名、文件路径或自造字符串。',
  OVER_BUDGET: '本次任务已达到预算上限。',
  INTERRUPTED: '本次运行已被中断。',
});
// Codes raised by pure/engine/source validators that must still map to a SAFE
// outward code (and therefore survive adapter/ledger code filters unchanged).
const CODE_MAP = Object.freeze({
  NOT_FOUND: 'REFERENCE',
  CYCLE: 'INVALID', FORMULA: 'INVALID', UNIT: 'INVALID', RELATION: 'REFERENCE', EXTENSION: 'INVALID',
  SHEET: 'TABLE', XLSX: 'TABLE', DATA_TYPE: 'TYPE',
});
const SOURCE_CODES = new Set([
  'INVALID', 'FORBIDDEN', 'REFERENCE', 'STALE', 'LIMIT', 'CAPACITY', 'DENIED', 'CONTENT',
  'FILE', 'ENCODING', 'TABLE', 'EMPTY', 'REVOKED', 'RECEIPT', 'UNAVAILABLE', 'CONDITION',
  'SHEET', 'XLSX', 'DATA_TYPE',
]);
const SOURCE_OPTIONS = Object.freeze({
  list: ['action', 'path', 'offset', 'limit'],
  find: ['action', 'path', 'query', 'offset', 'limit'],
  search: ['action', 'path', 'query', 'offset', 'limit'],
  read: ['action', 'path', 'offset', 'limit'],
  inspect: ['action', 'path'],
  sample: ['action', 'path', 'offset', 'limit', 'sheet', 'columns', 'where'],
  query: ['action', 'path', 'offset', 'limit', 'sheet', 'columns', 'where'],
});
const SOURCE_FILE_ACTIONS = new Set(['read', 'inspect', 'sample', 'query']);
const CONTROL = /[\u0000-\u001f\u007f]/u;
const SAFE_PATH = /^[A-Za-z0-9_.[\]-]{1,120}$/u;
const UNSAFE_REASON = /[A-Za-z]:[\\/]|[\\/]{2}|:\/\//u;
const POSIX_ABS = /(?:^|[\s:（(])\/[A-Za-z0-9_.-]+/u;
const DRAFT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function safePath(value) {
  return typeof value === 'string' && SAFE_PATH.test(value) ? value : undefined;
}
function safeReason(value, rawPath) {
  if (typeof value !== 'string') return undefined;
  let text = value;
  if (typeof rawPath === 'string' && rawPath && text.startsWith(`${rawPath}: `)) text = text.slice(rawPath.length + 2);
  text = text.trim();
  if (!text || text.length > 200 || CONTROL.test(text) || UNSAFE_REASON.test(text) || POSIX_ABS.test(text)) return undefined;
  return text;
}
function failurePayload(code, rawPath, rawReason) {
  const mapped = typeof code === 'string' ? (Object.hasOwn(CODE_MAP, code) ? CODE_MAP[code] : code) : undefined;
  const known = mapped && Object.hasOwn(SAFE, mapped) && /^[A-Z][A-Z0-9_]{1,39}$/.test(mapped) ? mapped : 'TOOL_FAILED';
  const path = safePath(rawPath);
  const reason = safeReason(rawReason, rawPath) ?? SAFE[known];
  return {
    ok: false, code: known, ...(path ? { path } : {}),
    error: path ? (reason.startsWith(path) ? reason : `${path}: ${reason}`) : reason,
  };
}
function fail(code, message) {
  return failurePayload(code, undefined, message);
}
function toolError(code, message, path) {
  throw Object.assign(new Error(message ?? SAFE[code] ?? '工具未能完成'), {
    toolCode: code, ...(path ? { path } : {}),
  });
}
function ok(condition, code, message, path) {
  if (!condition) toolError(code, message, path);
}
function exact(value, allowed, required = allowed) {
  ok(plain(value), 'INVALID', '参数须为普通 JSON 对象');
  for (const key of Object.keys(value)) {
    ok(allowed.includes(key), 'INVALID', `不支持参数键 ${key.slice(0, 64)}（允许：${allowed.join('、') || '无'}）`);
  }
  for (const key of required) ok(Object.hasOwn(value, key), 'INVALID', `缺少必填参数 ${key}`, key);
}
function string(value, { nonempty = true, max = 4096, singleLine = false, path } = {}) {
  ok(typeof value === 'string' && value.length <= max && !value.includes('\0'), 'INVALID', undefined, path);
  if (nonempty) ok(value.trim().length > 0, 'INVALID', undefined, path);
  if (singleLine) ok(!CONTROL.test(value), 'INVALID', undefined, path);
  return value;
}
function integer(value, min, max, path) {
  ok(Number.isSafeInteger(value) && value >= min && value <= max, 'INVALID', undefined, path);
  return value;
}
function scalar(value, path) {
  ok(value === null || typeof value === 'boolean' || typeof value === 'string'
    || (typeof value === 'number' && Number.isFinite(value)), 'INVALID', undefined, path);
  if (typeof value === 'string') ok(value.length <= 4096 && !value.includes('\0'), 'INVALID', undefined, path);
  return value;
}
function draftId(value, path = 'draftId') {
  string(value, { max: 128, path });
  ok(DRAFT_ID.test(value), 'INVALID', 'draftId 须以字母或数字开头，仅含字母、数字、下划线、点、冒号、连字符，最长 128 字符', path);
  return value;
}
function collectQueryReceipts(result) {
  const receipts = [];
  if (result && typeof result === 'object') {
    if (typeof result.receipt === 'string') receipts.push(result.receipt);
    if (Array.isArray(result.matches)) {
      for (const match of result.matches) if (match && typeof match.receipt === 'string') receipts.push(match.receipt);
    }
  }
  return receipts;
}

function describeValue(field, table) {
  return {
    key: field.key, label: field.label, type: field.type,
    ...(table?.primary === field.key ? { primary: true } : {}),
    ...(field.formula ? { formula: true } : {}),
    ...(field.readonly ? { readonly: true } : {}),
    ...(field.required ? { required: true } : {}),
    ...(field.default !== undefined ? { default: field.default } : {}),
    ...(field.options ? { options: [...field.options] } : {}),
    ...(field.transitions ? { transitions: field.transitions.map(pair => [...pair]) } : {}),
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
  };
}
function tableDefs(board) {
  return new Map(board.definition.tables.map(table => [table.key, table]));
}
function fieldDef(table, key) {
  return table.fields.find(field => field.key === key);
}
function describeGrants(board, grants) {
  const tables = tableDefs(board);
  const render = list => list.map(item => {
    const table = tables.get(item.table);
    return {
      table: item.table,
      label: table.label,
      ...(table.primary ? { primary: table.primary } : {}),
      fields: item.fields.map(key => describeValue(fieldDef(table, key), table)),
    };
  });
  return {
    read: render(grants.read),
    create: render(grants.propose.create),
    update: render(grants.propose.update),
  };
}

/** Returns only the tools this role is explicitly granted. */
export function createTaskTools(context) {
  const { role, board, baseRevision, limits, callbacks, alive } = context;
  const tools = [];
  const whenAlive = () => {
    if (!alive()) toolError('CANCELLED');
  };
  function add(name, description, parameters, handler) {
    tools.push({
      name, description, parameters,
      async execute(args) {
        try {
          whenAlive();
          const result = await handler(args ?? {});
          whenAlive();
          if (result && typeof result === 'object' && result.ok === false) {
            return failurePayload(result.code, result.path, result.reason ?? result.error);
          }
          return result;
        } catch (error) {
          if (!alive()) return failurePayload('CANCELLED');
          return failurePayload(error?.toolCode ?? error?.code, error?.path, error?.message);
        }
      },
    });
  }

  add('board_describe',
    'Describe the current task role, the readable tables/fields (with primary, formula, readonly, required, default, enum options, transitions and min/max), the create/update targets granted to this role, the pinned board revision and the task limits (maxSteps includes the final text-only reply step: tools may only be called on steps 1..maxToolSteps = maxSteps-1, never on the last step; timeoutMs/maxTokensPerRun null means no wall-clock or token ceiling). Only board data returned by board_query includes row _id; use a row _id as proposal_stage update.id. Contains no credentials or paths.',
    { type: 'object', properties: {}, additionalProperties: false },
    async args => {
      exact(args, []);
      whenAlive();
      const described = describeGrants(board, role.grants);
      return {
        ok: true,
        baseRevision,
        read: described.read,
        create: described.create,
        update: described.update,
        draftWrite: role.grants.draftWrite === true,
        projectRead: role.grants.projectRead === true && callbacks.hasProjectSource() === true,
        planUpdate: true,
        limits: {
          maxSteps: limits.maxSteps, maxToolSteps: Math.max(0, limits.maxSteps - 1), maxCalls: limits.maxCalls,
          timeoutMs: limits.timeoutMs, maxTokensPerRun: limits.maxTokensPerRun,
        },
        toolLimits: {
          boardQueryRows: 50, boardQueryResultChars: BOARD_QUERY_RESULT_CHARS,
          draftWriteTextChars: X.draftWriteTextChars, draftReadPageChars: X.draftReadPageChars,
          proposalOps: X.proposalOps, proposalLiteralChars: X.literalMaxChars,
          planItems: X.planItems, planTitleChars: X.planTitleChars,
        },
      };
    });

  const readGrant = role.grants.read;
  if (readGrant.length > 0) {
    const readable = new Map(readGrant.map(item => [item.table, new Set(item.fields)]));
    let evaluated;
    add('board_query',
      'Query rows from the pinned board snapshot. Only role-granted tables and business fields plus _id are readable. Every row returns _id (use it as proposal_stage update.id and to match task input rowIds). _id is allowed in fields and where (field: "_id", op: "eq" or "in"); other where/fields entries must be granted business fields. Returns _id, rows, total, baseRevision and truncation markers.',
      {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Granted table key from board_describe read list.' },
          fields: { type: 'array', items: { type: 'string' }, description: 'Granted business field keys to project (plus optional _id, which is always included). Omit to read all granted fields.' },
          where: { type: 'array', items: { type: 'object', properties: {
            field: { type: 'string', description: 'Granted business field key or _id.' },
            op: { type: 'string', enum: ['eq', 'in', 'contains'] },
            value: { description: 'Scalar for eq/contains (string for contains); non-empty array of scalars (1–64) for in.' },
          }, required: ['field', 'op', 'value'], additionalProperties: false } },
          limit: { type: 'integer' }, offset: { type: 'integer' },
        },
        required: ['table'], additionalProperties: false,
      },
      async args => {
        exact(args, ['table', 'fields', 'where', 'limit', 'offset'], ['table']);
        whenAlive();
        const grant = readable.get(args.table);
        ok(grant, 'FORBIDDEN');
        let fields;
        if (Object.hasOwn(args, 'fields')) {
          ok(Array.isArray(args.fields) && args.fields.length >= 1 && args.fields.length <= grant.size + 1, 'INVALID', undefined, 'fields');
          const seen = new Set();
          for (const name of args.fields) {
            ok(typeof name === 'string' && (name === '_id' || grant.has(name)), 'FORBIDDEN', undefined, 'fields');
            ok(!seen.has(name), 'INVALID', 'fields 存在重复字段', 'fields');
            seen.add(name);
          }
          fields = [...seen].filter(name => name !== '_id');
        } else fields = [...grant];
        const limit = Object.hasOwn(args, 'limit') ? integer(args.limit, 1, 50, 'limit') : 20;
        const offset = Object.hasOwn(args, 'offset') ? integer(args.offset, 0, 1_000_000, 'offset') : 0;
        const where = Object.hasOwn(args, 'where') ? args.where : [];
        ok(Array.isArray(where) && where.length <= 16, 'INVALID', undefined, 'where');
        for (const [index, clause] of where.entries()) {
          const at = `where[${index}]`;
          ok(plain(clause), 'INVALID', undefined, at);
          exact(clause, ['field', 'op', 'value']);
          ok(typeof clause.field === 'string' && (clause.field === '_id' || grant.has(clause.field)), 'FORBIDDEN', undefined, at);
          ok(['eq', 'in', 'contains'].includes(clause.op), 'INVALID', undefined, at);
          if (clause.op === 'in') {
            ok(Array.isArray(clause.value) && clause.value.length >= 1 && clause.value.length <= 64, 'INVALID', undefined, `${at}.value`);
            for (const item of clause.value) scalar(item, `${at}.value`);
          } else if (clause.op === 'contains') {
            ok(typeof clause.value === 'string' && clause.value.length <= 4096 && !clause.value.includes('\0'), 'INVALID', undefined, `${at}.value`);
          } else scalar(clause.value, `${at}.value`);
        }
        if (!evaluated) {
          try { evaluated = callbacks.evaluate(board); }
          catch { toolError('UNAVAILABLE', '无法求值当前数据快照。'); }
        }
        const source = evaluated.rows[args.table] ?? [];
        const matches = source.filter(row => where.every(clause => {
          const value = row[clause.field] ?? null;
          if (clause.op === 'eq') return value === clause.value;
          if (clause.op === 'in') return clause.value.some(item => value === item);
          return typeof value === 'string' && value.includes(clause.value);
        }));
        const all = [];
        for (const row of matches.slice(offset, offset + limit)) {
          const item = { _id: row._id };
          for (const name of fields) item[name] = row[name] ?? null;
          all.push(item);
        }
        const response = {
          ok: true, table: args.table, fields, baseRevision, offset, limit,
          total: matches.length, rows: all, truncated: offset + all.length < matches.length,
        };
        const size = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
        while (response.rows.length > 0 && (JSON.stringify(response).length > BOARD_QUERY_RESULT_CHARS || size(response) > BOARD_QUERY_RESULT_BYTES)) {
          response.rows.pop();
          response.truncated = true;
        }
        if (response.rows.length === 0 && matches.length > offset) {
          ok(JSON.stringify(response).length <= BOARD_QUERY_RESULT_CHARS && size(response) <= BOARD_QUERY_RESULT_BYTES, 'LIMIT');
        }
        if (response.truncated) response.nextOffset = offset + response.rows.length;
        return response;
      });
  }

  if (role.grants.draftWrite === true) {
    add('draft_read',
      'Read a slice of one existing draft belonging to the current task. Requires the task draftId and optional revision; pages are at most 16000 characters. This never reads board data or files.',
      {
        type: 'object',
        properties: {
          draftId: { type: 'string', description: 'Existing draft ID from draft_write result or task context.' },
          revision: { type: 'integer', description: 'Positive integer revision; defaults to latest revision.' },
          offset: { type: 'integer' }, limit: { type: 'integer' },
        },
        required: ['draftId'], additionalProperties: false,
      },
      async args => {
        exact(args, ['draftId', 'revision', 'offset', 'limit'], ['draftId']);
        draftId(args.draftId);
        const input = { draftId: args.draftId };
        if (Object.hasOwn(args, 'revision')) input.revision = integer(args.revision, 1, 1_000_000, 'revision');
        if (Object.hasOwn(args, 'offset')) input.offset = integer(args.offset, 0, 1_000_000_000, 'offset');
        if (Object.hasOwn(args, 'limit')) input.limit = integer(args.limit, 1, X.draftReadPageChars, 'limit');
        whenAlive();
        return callbacks.readDraft(input);
      });

    add('draft_write',
      'Create, append to or replace a task-private draft revision (never board data). create: pass text (required, up to 64000 chars), optional title (1–160 single-line chars), kind (markdown/text/json) and optional draftId; omit expectedRevision. draftId format: ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$ (ASCII letters/digits/_/.:/- only, starts with letter/digit); omit on create to auto-generate. append/replace: require draftId and expectedRevision equal to current revision. Returns {ok, draftId, revision, sha256, chars}. To put long draft text into a proposal field, use value {draftId, revision} in proposal_stage.',
      {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'append', 'replace'], description: 'create makes a new draft (no expectedRevision); append/replace need draftId and current expectedRevision.' },
          draftId: { type: 'string', description: 'ASCII draft ID matching ^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$; optional on create, required on append/replace. No spaces or Chinese characters.' },
          expectedRevision: { type: 'integer', description: 'Required on append/replace: current revision number. Omit on create.' },
          kind: { type: 'string', enum: [...DRAFT_KINDS] }, title: { type: 'string' },
          text: { type: 'string', description: 'Draft text for this revision (at most 64000 chars; non-empty for append).' },
        },
        required: ['action', 'text'], additionalProperties: false,
      },
      async args => {
        exact(args, ['action', 'draftId', 'expectedRevision', 'kind', 'title', 'text'], ['action', 'text']);
        ok(['create', 'append', 'replace'].includes(args.action), 'INVALID', 'action 只能是 create、append 或 replace', 'action');
        string(args.text, { nonempty: args.action === 'append', max: X.draftWriteTextChars, path: 'text' });
        ok(args.text.length <= X.draftWriteTextChars, 'LIMIT', undefined, 'text');
        if (args.action === 'create') {
          ok(!Object.hasOwn(args, 'expectedRevision'), 'INVALID', 'create 不接受 expectedRevision，请省略该字段', 'expectedRevision');
        } else {
          ok(Object.hasOwn(args, 'draftId'), 'INVALID', `${args.action} 必须提供 draftId`, 'draftId');
          ok(Object.hasOwn(args, 'expectedRevision'), 'INVALID', `${args.action} 必须提供 expectedRevision（当前草稿修订号）`, 'expectedRevision');
          integer(args.expectedRevision, 1, 1_000_000, 'expectedRevision');
        }
        if (Object.hasOwn(args, 'draftId')) draftId(args.draftId);
        if (Object.hasOwn(args, 'kind')) ok(DRAFT_KINDS.includes(args.kind), 'INVALID', undefined, 'kind');
        if (Object.hasOwn(args, 'title')) string(args.title, { max: 160, singleLine: true, path: 'title' });
        whenAlive();
        const result = await callbacks.writeDraft(args);
        if (result.ok) callbacks.markOutput();
        return result;
      });
  }

  if (role.grants.propose.create.length > 0 || role.grants.propose.update.length > 0) {
    const valueSchema = {
      description: 'Literal (string ≤8192 chars, number, boolean, or null for non-required fields) OR draft reference {"draftId":"草稿ID","revision":正整数} whose text becomes the field value (must satisfy target field type/length). No arrays or other objects.',
    };
    add('proposal_stage',
      'Validate and stage a pending proposal (never writes board data; owner approval is required later). Call at most ONCE per task run: repeated calls create SEPARATE coexisting pending proposals (a later call never replaces or withdraws an earlier one), and once one commits the board revision advances so all other proposals still on the old baseRevision become stale/uncommittable. For multiple pending proposals from one run at the same base, the newest staged proposal is treated as the final batch and earlier same-batch ones are closed as superseded. Put ALL intended creates/updates into ONE combined operations array in your single final stage call. operations has 1–16 items, each exactly one of: (1) create row: {"op":"create","table":"目标表key","fields":{"字段key":值,...}} — fields must be granted create fields and include table primary (unless defaulted) and required fields; omit rowId/id. (2) update ONE field on an existing row: {"op":"update","table":"目标表key","id":"目标行 _id 字符串","field":"单个字段key","value":新值} — id is _id from board_query; field is one granted update field; for enum status fields with transitions also use op "update" with value equal to an allowed target status string (never op "transition", never actionType/to). To update several fields on the same row, emit one update item per field with distinct field names. Check board_describe for enum options, transitions, primary, required, min/max. sources: omit entirely unless citing this run project_read receipts (receipt from read/inspect/sample/query or matches[].receipt from search); never pass table names, paths or invented strings, and omit when role has no project_read. Returns failure {ok:false, code, path?, error} on invalid input; fix the named path instead of retrying unchanged.',
      {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Short human-readable summary of the proposal, 1–1000 chars.' },
          reason: { type: 'string', description: 'Optional reason/evidence explanation, up to 2000 chars.' },
          drafts: { type: 'array', items: { type: 'string' }, description: 'Optional list of existing task draftIds referenced by your work (≤8, must belong to this task). Embedding draft text into a field uses {draftId, revision} as that field value instead.' },
          sources: { type: 'array', items: { type: 'string' }, description: 'Omit unless citing files read via project_read in THIS run. Items must be receipt strings returned by project_read (top-level receipt of read/inspect/sample/query, or matches[].receipt of search). Never table names, paths or made-up strings.' },
          operations: {
            type: 'array',
            minItems: 1,
            maxItems: X.proposalOps,
            description: '1–16 operations. create item keys: op, table, fields. update item keys: op, table, id, field, value. No other keys allowed on an item.',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['create', 'update'], description: 'create adds a row (with fields); update changes one field of an existing row (with id, field, value).' },
                table: { type: 'string', description: 'Target table key granted in board_describe create or update list.' },
                fields: {
                  type: 'object',
                  description: 'For op "create" only: map of granted field key → literal or {draftId, revision} value. Must include primary field unless it has a default. Do not include formula, readonly or ungranted fields.',
                  additionalProperties: true,
                },
                id: { type: 'string', description: 'For op "update" only: existing row _id string obtained from board_query.' },
                field: { type: 'string', description: 'For op "update" only: single granted update field key (never primary, formula or readonly).' },
                value: valueSchema,
              },
              required: ['op', 'table'],
              additionalProperties: false,
            },
          },
        },
        required: ['summary', 'operations'], additionalProperties: false,
      },
      async args => {
        exact(args, ['summary', 'reason', 'drafts', 'sources', 'operations'], ['summary', 'operations']);
        string(args.summary, { nonempty: true, max: X.proposalSummaryChars, path: 'summary' });
        if (Object.hasOwn(args, 'reason')) string(args.reason, { nonempty: false, max: X.proposalReasonChars, path: 'reason' });
        if (Object.hasOwn(args, 'drafts')) {
          ok(Array.isArray(args.drafts) && args.drafts.length <= X.draftsPerTask, 'INVALID', undefined, 'drafts');
          for (const id of args.drafts) string(id, { max: 128 });
        }
        if (Object.hasOwn(args, 'sources')) {
          ok(Array.isArray(args.sources) && args.sources.length <= X.sourceLocators, 'INVALID', undefined, 'sources');
          for (const receipt of args.sources) string(receipt, { max: 256, path: 'sources' });
        }
        ok(Array.isArray(args.operations) && args.operations.length >= 1 && args.operations.length <= X.proposalOps, 'LIMIT', undefined, 'operations');
        ok(args.operations.every(plain), 'INVALID', 'operations 每项须为普通对象', 'operations');
        whenAlive();
        const result = await callbacks.stageProposal(args);
        if (result.ok) callbacks.markOutput();
        return result;
      });
  }

  if (role.grants.projectRead === true && context.hasProjectSource) {
    add('project_read',
      'Read-only access to the explicitly authorized project source root. path must be a forward-slash relative path inside that root (e.g. notes/a.txt or data.csv): no leading /, no leading ./, no .. segments, no backslash \\, no drive letter C:, no hidden dot-prefixed names. Recommended flow: call action "list" with path omitted to see top-level entries; list is NON-recursive and returns entries[{path, kind: "file"|"directory"}] — pass a directory entry path as path to list inside it, or use action "find" with query for recursive filename search. Then call action "read" (or "inspect"/"sample"/"query") with an exact file path from list/find. Actions list/find return entries WITHOUT receipts. Receipts for proposal_stage.sources come only from: top-level result.receipt of read/inspect/sample/query, or matches[].receipt of search. Sensitive files, symlinks, oversized or non-UTF-8 files are refused.',
      {
        type: 'object',
        properties: {
          action: { type: 'string', enum: Object.keys(SOURCE_OPTIONS), description: 'list: list directory entries (path optional, no receipt); find: find entries by name query (no receipt); search: search text lines by query (matches[].receipt); read: read text file lines (path required, returns receipt); inspect: file/table metadata (path required, receipt); sample/query: table/csv/json rows (path required, receipt).' },
          path: { type: 'string', description: 'Forward-slash relative path within authorized root (omit or "" for list/find/search root). Required non-empty for read/inspect/sample/query. Never absolute, ./, .., backslash or drive-letter paths.' },
          query: { type: 'string', description: 'Required non-empty search string for find/search; ≤256 chars.' },
          offset: { type: 'integer' }, limit: { type: 'integer' },
          sheet: { type: 'string', description: 'Sheet name for multi-sheet workbooks when needed.' },
          columns: { type: 'array', items: {} }, where: { type: 'array', items: { type: 'object' } },
        },
        required: ['action'], additionalProperties: false,
      },
      async args => {
        ok(plain(args) && typeof args.action === 'string' && Object.hasOwn(SOURCE_OPTIONS, args.action), 'INVALID', undefined, 'action');
        exact(args, SOURCE_OPTIONS[args.action], ['action']);
        if (SOURCE_FILE_ACTIONS.has(args.action)) {
          ok(typeof args.path === 'string' && args.path.trim().length > 0, 'INVALID', `${args.action} 必须提供非空 path（相对授权根目录的正斜杠文件路径；可先用 list 获取）`, 'path');
        }
        if (Object.hasOwn(args, 'path')) {
          string(args.path, { nonempty: false, max: 4096, path: 'path' });
          const badFormat = args.path.startsWith('/') || args.path.startsWith('\\') || args.path.includes('\\')
            || args.path.startsWith('./') || /^[A-Za-z]:/.test(args.path)
            || args.path.split('/').some(seg => seg === '.' || seg === '..');
          ok(!badFormat, 'DENIED', 'path 须为相对授权根目录的正斜杠路径：不能以 / 或 ./ 开头、不能含 .. 或反斜杠或盘符；建议先用 list 获取 entry.path', 'path');
        }
        if (['find', 'search'].includes(args.action)) {
          ok(typeof args.query === 'string' && args.query.trim().length > 0, 'INVALID', `${args.action} 需要非空 query 字符串`, 'query');
        }
        if (Object.hasOwn(args, 'query')) string(args.query, { nonempty: false, max: 256, path: 'query' });
        if (Object.hasOwn(args, 'offset')) integer(args.offset, 0, 1_000_000, 'offset');
        if (Object.hasOwn(args, 'limit')) integer(args.limit, 1, 200, 'limit');
        if (Object.hasOwn(args, 'sheet')) string(args.sheet, { nonempty: false, max: 512, path: 'sheet' });
        if (Object.hasOwn(args, 'columns')) {
          ok(Array.isArray(args.columns) && args.columns.length <= 128, 'INVALID', undefined, 'columns');
          for (const column of args.columns) scalar(column, 'columns');
        }
        if (Object.hasOwn(args, 'where')) {
          ok(Array.isArray(args.where) && args.where.length <= 16 && args.where.every(plain), 'INVALID', undefined, 'where');
        }
        whenAlive();
        try {
          const result = await callbacks.projectRead(args);
          whenAlive();
          for (const receipt of collectQueryReceipts(result)) callbacks.trackReceipt(receipt);
          return result;
        } catch (error) {
          const code = SOURCE_CODES.has(error?.code) ? error.code : 'UNAVAILABLE';
          toolError(code, typeof error?.publicMessage === 'string' ? error.publicMessage : undefined);
        }
      });
  }

  add('plan_update',
    'Replace the task display plan snapshot with up to 16 items. It grants no permission and never submits or approves anything. Optional and not required before proposal_stage.',
    {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object', properties: {
          title: { type: 'string' }, status: { type: 'string', enum: [...PLAN_ITEM_STATUSES] },
        }, required: ['title', 'status'], additionalProperties: false } },
      },
      required: ['items'], additionalProperties: false,
    },
    async args => {
      exact(args, ['items'], ['items']);
      ok(Array.isArray(args.items) && args.items.length >= 1 && args.items.length <= X.planItems, 'INVALID', undefined, 'items');
      const items = [];
      for (const item of args.items) {
        exact(item, ['title', 'status']);
        string(item.title, { nonempty: true, max: X.planTitleChars, singleLine: true });
        ok(PLAN_ITEM_STATUSES.includes(item.status), 'INVALID');
        items.push({ title: item.title, status: item.status });
      }
      whenAlive();
      return callbacks.updatePlan(items);
    });

  return tools;
}

export const TASK_TOOL_LIMITS = Object.freeze({
  boardQueryResultChars: BOARD_QUERY_RESULT_CHARS,
  boardQueryResultBytes: BOARD_QUERY_RESULT_BYTES,
  defaults: TASK_RUN_DEFAULTS,
});

export { fail as toolFailure };
