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
  TABLE: '资料表格无法读取。',
  EMPTY: '该范围内没有可读取的资料内容。',
  REVOKED: '资料授权已撤销。',
  RECEIPT: '来源凭据无效或不属于本次运行。',
  OVER_BUDGET: '本次任务已达到预算上限。',
  INTERRUPTED: '本次运行已被中断。',
});
const SOURCE_CODES = new Set([
  'INVALID', 'FORBIDDEN', 'REFERENCE', 'STALE', 'LIMIT', 'CAPACITY', 'DENIED', 'CONTENT',
  'FILE', 'ENCODING', 'TABLE', 'EMPTY', 'REVOKED', 'RECEIPT', 'UNAVAILABLE', 'CONDITION',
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
const CONTROL = /[\u0000-\u001f\u007f]/u;

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function fail(code, message) {
  const known = code && Object.hasOwn(SAFE, code) && /^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? code : 'TOOL_FAILED';
  return { ok: false, code: known, error: message ?? SAFE[known] ?? SAFE.TOOL_FAILED };
}
function toolError(code, message) {
  throw Object.assign(new Error(message ?? SAFE[code] ?? '工具未能完成'), { toolCode: code });
}
function ok(condition, code, message) {
  if (!condition) toolError(code, message);
}
function exact(value, allowed, required = allowed) {
  ok(plain(value), 'INVALID');
  for (const key of Object.keys(value)) ok(allowed.includes(key), 'INVALID');
  for (const key of required) ok(Object.hasOwn(value, key), 'INVALID');
}
function string(value, { nonempty = true, max = 4096, singleLine = false } = {}) {
  ok(typeof value === 'string' && value.length <= max && !value.includes('\0'), 'INVALID');
  if (nonempty) ok(value.trim().length > 0, 'INVALID');
  if (singleLine) ok(!CONTROL.test(value), 'INVALID');
  return value;
}
function integer(value, min, max) {
  ok(Number.isSafeInteger(value) && value >= min && value <= max, 'INVALID');
  return value;
}
function scalar(value) {
  ok(value === null || typeof value === 'boolean' || typeof value === 'string'
    || (typeof value === 'number' && Number.isFinite(value)), 'INVALID');
  if (typeof value === 'string') ok(value.length <= 4096 && !value.includes('\0'), 'INVALID');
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

function describeValue(field) {
  return {
    key: field.key, label: field.label, type: field.type,
    ...(field.formula ? { formula: true } : {}),
    ...(field.readonly ? { readonly: true } : {}),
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
      fields: item.fields.map(key => describeValue(fieldDef(table, key))),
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
          if (result && typeof result === 'object' && result.ok === false && typeof result.error !== 'string') {
            return { ...result, error: SAFE[result.code] ?? SAFE.TOOL_FAILED };
          }
          return result;
        } catch (error) {
          if (!alive()) return fail('CANCELLED');
          return fail(error?.toolCode ?? error?.code, SAFE[error?.toolCode] ?? undefined);
        }
      },
    });
  }

  add('board_describe',
    'Describe the current task role, the readable tables/fields, the create/update targets granted to this role, the pinned board revision and the task limits. Contains no credentials or paths.',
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
          maxSteps: limits.maxSteps, maxCalls: limits.maxCalls,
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
      'Query rows from the pinned board snapshot. Only the role granted tables and fields are readable; formula columns are evaluated by the engine. Returns _id, rows and truncation markers.',
      {
        type: 'object',
        properties: {
          table: { type: 'string' },
          fields: { type: 'array', items: { type: 'string' } },
          where: { type: 'array', items: { type: 'object', properties: {
            field: { type: 'string' }, op: { type: 'string', enum: ['eq', 'in', 'contains'] }, value: {},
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
          ok(Array.isArray(args.fields) && args.fields.length >= 1 && args.fields.length <= grant.size, 'INVALID');
          const seen = new Set();
          for (const name of args.fields) {
            ok(typeof name === 'string' && grant.has(name), 'FORBIDDEN');
            ok(!seen.has(name), 'INVALID');
            seen.add(name);
          }
          fields = [...args.fields];
        } else fields = [...grant];
        const limit = Object.hasOwn(args, 'limit') ? integer(args.limit, 1, 50) : 20;
        const offset = Object.hasOwn(args, 'offset') ? integer(args.offset, 0, 1_000_000) : 0;
        const where = Object.hasOwn(args, 'where') ? args.where : [];
        ok(Array.isArray(where) && where.length <= 16, 'INVALID');
        for (const clause of where) {
          exact(clause, ['field', 'op', 'value']);
          ok(typeof clause.field === 'string' && grant.has(clause.field), 'FORBIDDEN');
          ok(['eq', 'in', 'contains'].includes(clause.op), 'INVALID');
          if (clause.op === 'in') {
            ok(Array.isArray(clause.value) && clause.value.length >= 1 && clause.value.length <= 64, 'INVALID');
            for (const item of clause.value) scalar(item);
          } else if (clause.op === 'contains') {
            ok(typeof clause.value === 'string' && clause.value.length <= 4096 && !clause.value.includes('\0'), 'INVALID');
          } else scalar(clause.value);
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
      'Read a slice of one draft belonging to the current task. Requires the task draftId and optional revision; pages are at most 16000 characters. This never reads board data or files.',
      {
        type: 'object',
        properties: {
          draftId: { type: 'string' }, revision: { type: 'integer' },
          offset: { type: 'integer' }, limit: { type: 'integer' },
        },
        required: ['draftId'], additionalProperties: false,
      },
      async args => {
        exact(args, ['draftId', 'revision', 'offset', 'limit'], ['draftId']);
        string(args.draftId, { max: 128 });
        const input = { draftId: args.draftId };
        if (Object.hasOwn(args, 'revision')) input.revision = integer(args.revision, 1, 1_000_000);
        if (Object.hasOwn(args, 'offset')) input.offset = integer(args.offset, 0, 1_000_000_000);
        if (Object.hasOwn(args, 'limit')) input.limit = integer(args.limit, 1, X.draftReadPageChars);
        whenAlive();
        return callbacks.readDraft(input);
      });

    add('draft_write',
      'Create, append to or replace a task-private draft revision. Only the draft area is written, never board data. append/replace require expectedRevision; single write text is at most 64000 characters.',
      {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'append', 'replace'] },
          draftId: { type: 'string' }, expectedRevision: { type: 'integer' },
          kind: { type: 'string', enum: [...DRAFT_KINDS] }, title: { type: 'string' }, text: { type: 'string' },
        },
        required: ['action', 'text'], additionalProperties: false,
      },
      async args => {
        exact(args, ['action', 'draftId', 'expectedRevision', 'kind', 'title', 'text'], ['action', 'text']);
        ok(['create', 'append', 'replace'].includes(args.action), 'INVALID');
        string(args.text, { nonempty: args.action === 'append', max: X.draftWriteTextChars });
        ok(args.text.length <= X.draftWriteTextChars, 'LIMIT');
        if (args.action === 'create') {
          ok(!Object.hasOwn(args, 'expectedRevision'), 'INVALID');
        } else {
          ok(Object.hasOwn(args, 'draftId') && Object.hasOwn(args, 'expectedRevision'), 'INVALID');
          integer(args.expectedRevision, 1, 1_000_000);
        }
        if (Object.hasOwn(args, 'draftId')) string(args.draftId, { max: 128 });
        if (Object.hasOwn(args, 'kind')) ok(DRAFT_KINDS.includes(args.kind), 'INVALID');
        if (Object.hasOwn(args, 'title')) string(args.title, { max: 160, singleLine: true });
        whenAlive();
        const result = await callbacks.writeDraft(args);
        if (result.ok) callbacks.markOutput();
        return result;
      });
  }

  if (role.grants.propose.create.length > 0 || role.grants.propose.update.length > 0) {
    add('proposal_stage',
      'Validate and stage a pending proposal of board row creates and/or field updates against the pinned board revision and the role grants. This does not write board data; only an owner can approve it later.',
      {
        type: 'object',
        properties: {
          summary: { type: 'string' }, reason: { type: 'string' },
          drafts: { type: 'array', items: { type: 'string' } },
          sources: { type: 'array', items: { type: 'string' } },
          operations: { type: 'array', items: { type: 'object' } },
        },
        required: ['summary', 'operations'], additionalProperties: false,
      },
      async args => {
        exact(args, ['summary', 'reason', 'drafts', 'sources', 'operations'], ['summary', 'operations']);
        string(args.summary, { nonempty: true, max: X.proposalSummaryChars });
        if (Object.hasOwn(args, 'reason')) string(args.reason, { nonempty: false, max: X.proposalReasonChars });
        if (Object.hasOwn(args, 'drafts')) {
          ok(Array.isArray(args.drafts) && args.drafts.length <= X.draftsPerTask, 'INVALID');
          for (const id of args.drafts) string(id, { max: 128 });
        }
        if (Object.hasOwn(args, 'sources')) {
          ok(Array.isArray(args.sources) && args.sources.length <= X.sourceLocators, 'INVALID');
          for (const receipt of args.sources) string(receipt, { max: 256 });
        }
        ok(Array.isArray(args.operations) && args.operations.length >= 1 && args.operations.length <= X.proposalOps, 'LIMIT');
        ok(args.operations.every(plain), 'INVALID');
        whenAlive();
        const result = await callbacks.stageProposal(args);
        if (result.ok) callbacks.markOutput();
        return result;
      });
  }

  if (role.grants.projectRead === true && context.hasProjectSource) {
    add('project_read',
      'Read-only access to the explicitly authorized project source root. Paths must be relative within that root; sensitive files, symlinks, oversized or non-UTF-8 files are refused. Returns fixed safe error codes.',
      {
        type: 'object',
        properties: {
          action: { type: 'string', enum: Object.keys(SOURCE_OPTIONS) },
          path: { type: 'string' }, query: { type: 'string' }, offset: { type: 'integer' },
          limit: { type: 'integer' }, sheet: { type: 'string' }, columns: { type: 'array' },
          where: { type: 'array' },
        },
        required: ['action'], additionalProperties: false,
      },
      async args => {
        ok(plain(args) && typeof args.action === 'string' && Object.hasOwn(SOURCE_OPTIONS, args.action), 'INVALID');
        exact(args, SOURCE_OPTIONS[args.action], ['action']);
        if (Object.hasOwn(args, 'path')) string(args.path, { nonempty: false, max: 4096 });
        if (Object.hasOwn(args, 'query')) string(args.query, { nonempty: false, max: 256 });
        if (Object.hasOwn(args, 'offset')) integer(args.offset, 0, 1_000_000);
        if (Object.hasOwn(args, 'limit')) integer(args.limit, 1, 200);
        if (Object.hasOwn(args, 'sheet')) string(args.sheet, { nonempty: false, max: 512 });
        if (Object.hasOwn(args, 'columns')) {
          ok(Array.isArray(args.columns) && args.columns.length <= 128, 'INVALID');
          for (const column of args.columns) scalar(column);
        }
        if (Object.hasOwn(args, 'where')) {
          ok(Array.isArray(args.where) && args.where.length <= 16 && args.where.every(plain), 'INVALID');
        }
        whenAlive();
        try {
          const result = await callbacks.projectRead(args);
          whenAlive();
          for (const receipt of collectQueryReceipts(result)) callbacks.trackReceipt(receipt);
          return result;
        } catch (error) {
          const code = SOURCE_CODES.has(error?.code) ? error.code : 'UNAVAILABLE';
          toolError(code);
        }
      });
  }

  add('plan_update',
    'Replace the task display plan snapshot with up to 16 items. It grants no permission and never submits or approves anything.',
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
      ok(Array.isArray(args.items) && args.items.length >= 1 && args.items.length <= X.planItems, 'INVALID');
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
