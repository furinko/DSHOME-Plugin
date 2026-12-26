import { randomUUID } from 'node:crypto';
import { validateDefinition, validateData, evaluate, ENGINE_GUIDE, CAPABILITIES } from '../engine/index.mjs';
import { buildExecutionSummaryModel } from '../execution/model.mjs';
import { editData, revisionOf } from '../store/model.mjs';
import { patch } from '../maker/contract.mjs';
import { domainError } from './assistant-core.mjs';

const MAX_PREVIEW = 120;
const textOf = value => value === null || value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value));
const previewOf = value => textOf(value).slice(0, MAX_PREVIEW);
const clone = value => structuredClone(value);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function toolFail(code, error, extra = {}) {
  return { ok: false, code, error: String(error).slice(0, 380), ...extra };
}

function safeToolCode(code, fallback = 'INVALID') {
  const ok = new Set([
    'INVALID', 'FORBIDDEN', 'REFERENCE', 'STALE', 'LIMIT', 'CAPACITY', 'DUPLICATE', 'READONLY',
    'TRANSITION', 'TYPE', 'RANGE', 'MISSING', 'CONDITION', 'UNAVAILABLE', 'CANCELLED', 'DENIED',
    'NOT_FOUND', 'OVER_BUDGET', 'FAILED', 'TIMEOUT', 'UNSUPPORTED', 'NO_MODEL', 'ROUTE',
  ]);
  return typeof code === 'string' && ok.has(code) ? code : fallback;
}

function isDraftRef(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makeId(prefix) {
  return `${prefix}_${Array.from({ length: 18 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`;
}

function rowLabelOf(tableDef, row, fallbackId) {
  const primary = tableDef?.primary;
  const candidate = primary ? row?.[primary] : undefined;
  const val = candidate ?? row?.title ?? row?.name ?? row?.code ?? fallbackId;
  return String(val ?? fallbackId).slice(0, 80);
}

function summarizeDefinitionDiff(base, next) {
  const out = [];
  if (base.name !== next.name) out.push(`工作台名称：「${base.name}」→「${next.name}」`);
  const baseTables = new Map(base.tables.map(t => [t.key, t]));
  const nextTables = new Map(next.tables.map(t => [t.key, t]));
  for (const t of next.tables) {
    const old = baseTables.get(t.key);
    if (!old) { out.push(`新增表「${t.label}」(${t.key})，含 ${t.fields.length} 个字段`); continue; }
    const removed = old.fields.filter(f => !t.fields.some(n => n.key === f.key)).map(f => f.label || f.key);
    const added = t.fields.filter(f => !old.fields.some(o => o.key === f.key)).map(f => f.label || f.key);
    const changed = t.fields.filter(f => {
      const o = old.fields.find(x => x.key === f.key);
      return o && JSON.stringify(o) !== JSON.stringify(f);
    }).map(f => f.label || f.key);
    if (old.primary !== t.primary) out.push(`表「${t.label}」主键变更：${old.primary ?? '无'} → ${t.primary ?? '无'}`);
    if (added.length) out.push(`表「${t.label}」新增字段：${added.join('、')}`);
    if (removed.length) out.push(`表「${t.label}」移除字段：${removed.join('、')}`);
    if (changed.length) out.push(`表「${t.label}」调整字段：${changed.join('、')}`);
  }
  for (const old of base.tables) if (!nextTables.has(old.key)) out.push(`删除表「${old.label}」(${old.key})`);
  const baseViews = new Map(base.views.map(v => [v.key, v]));
  const addedViews = next.views.filter(v => !baseViews.has(v.key)).map(v => v.title || v.key);
  const removedViews = base.views.filter(v => !next.views.some(n => n.key === v.key)).map(v => v.title || v.key);
  const changedViews = next.views.filter(v => {
    const o = baseViews.get(v.key);
    return o && JSON.stringify(o) !== JSON.stringify(v);
  }).map(v => v.title || v.key);
  if (addedViews.length) out.push(`新增视图：${addedViews.join('、')}`);
  if (removedViews.length) out.push(`移除视图：${removedViews.join('、')}`);
  if (changedViews.length) out.push(`调整视图：${changedViews.join('、')}`);
  if (JSON.stringify(base.actions ?? []) !== JSON.stringify(next.actions ?? [])) out.push('手工动作(actions)配置已调整');
  const hasExec = d => Boolean(d.execution);
  if (hasExec(base) !== hasExec(next)) out.push(next.execution ? '新增受控执行(execution@1)定义' : '移除受控执行定义');
  else if (next.execution && JSON.stringify(base.execution) !== JSON.stringify(next.execution)) {
    const br = base.execution.roles.map(r => r.key), nr = next.execution.roles.map(r => r.key);
    const changedRoles = next.execution.roles.filter(r => JSON.stringify(r) !== JSON.stringify(base.execution.roles.find(o => o.key === r.key))).map(r => r.label || r.key);
    const parts = [];
    if (JSON.stringify(br) !== JSON.stringify(nr)) parts.push(`角色清单调整为 ${nr.join('、')}`);
    if (changedRoles.length) parts.push(`角色权限/指令/限额调整：${changedRoles.join('、')}`);
    if (JSON.stringify(base.execution.tasks) !== JSON.stringify(next.execution.tasks)) parts.push('任务模板(tasks)有调整');
    out.push(...(parts.length ? parts : ['受控执行配置已调整']));
  }
  if (JSON.stringify(base.layout ?? null) !== JSON.stringify(next.layout ?? null)) out.push('页面布局(layout)已调整');
  return out.length ? out.slice(0, 30) : ['定义细节有调整'];
}

function designStats(def) {
  return {
    tables: def.tables.length, views: def.views.length,
    actions: def.actions?.length ?? 0,
    roles: def.execution?.roles?.length ?? 0,
    tasks: def.execution?.tasks?.length ?? 0,
  };
}

export function publicCard(card) {
  const base = {
    cardId: card.cardId, kind: card.kind, boardId: card.boardId, boardName: card.boardName,
    baseRevision: card.baseRevision, title: card.title, summary: card.summary,
    status: card.status, message: card.message ?? null,
    resultRevision: card.resultRevision ?? null, createdAt: card.createdAt,
  };
  if (card.kind === 'design') {
    return { ...base, diff: card.diff.slice(0, 30), stats: card.stats, executionSummary: card.executionSummary };
  }
  return {
    ...base, ops: card.previewOps.slice(0, 40), opsCount: card.previewOps.length,
    hasRemove: card.previewOps.some(op => op.op === 'remove'),
  };
}

function toolSpec(name, description, properties, required = []) {
  return {
    name, description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  };
}

export function buildAssistantTools({ session, store, tasks, access, limits, now, idFactory, taskActions }) {
  const randomId = idFactory ?? randomUUID;
  const cardIdNew = () => randomId().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || makeId('card');

  async function loadBoard(boardIdArg) {
    const id = boardIdArg ?? session.boardId;
    if (!id || typeof id !== 'string') throw domainError('INVALID', '未指定目标工作台 boardId，请指定一个已存在工作台的 id，或先在工作台中打开它。');
    const board = await store.run({ action: 'get', id }, access.authorized);
    session.lastKnownBoard = { id: board.id, name: board.name, revision: board.revision, archived: board.archived === true };
    return board;
  }

  function resolveValue(value) {
    if (isDraftRef(value)) {
      const keys = Object.keys(value);
      if (!own(value, 'draftId') || !own(value, 'revision') || keys.some(k => !['draftId', 'revision'].includes(k))) {
        throw domainError('INVALID', '对象值仅支持草稿引用 {draftId, revision} 两个键。');
      }
      const d = session.drafts.get(value.draftId);
      if (!d) throw domainError('NOT_FOUND', `找不到助手草稿 ${value.draftId}，请先用 wb_write_draft 写入草稿。`);
      if (d.revision !== value.revision) {
        throw domainError('STALE', `草稿 ${value.draftId} 最新修订为 ${d.revision}（你引用的是 ${value.revision}），请改用 revision=${d.revision}。`);
      }
      return { value: d.text, fromDraft: true };
    }
    return { value, fromDraft: false };
  }

  function buildDataCard(bid, board, draft) {
    const baseData = draft.baseData, afterData = draft.dataAfter;
    const previewOps = [], detailOps = [];
    for (const table of board.definition.tables) {
      const bRows = new Map((baseData[table.key] ?? []).map(r => [r._id, r]));
      const aRows = new Map((afterData[table.key] ?? []).map(r => [r._id, r]));
      for (const row of afterData[table.key] ?? []) {
        if (bRows.has(row._id)) continue;
        const fields = table.fields.filter(f => !f.formula && row[f.key] !== undefined).map(f => ({
          key: f.key, label: f.label,
          afterPreview: previewOf(row[f.key]), afterChars: textOf(row[f.key]).length, value: row[f.key],
        }));
        previewOps.push({
          op: 'add', table: table.key, tableLabel: table.label, id: row._id,
          rowLabel: rowLabelOf(table, row, row._id), fields: fields.map(({ value: _v, ...rest }) => rest),
        });
        detailOps.push({ op: 'add', table: table.key, tableLabel: table.label, id: row._id, rowLabel: rowLabelOf(table, row, row._id), fields });
      }
      for (const oldRow of baseData[table.key] ?? []) {
        const newRow = aRows.get(oldRow._id);
        if (!newRow) {
          previewOps.push({ op: 'remove', table: table.key, tableLabel: table.label, id: oldRow._id, rowLabel: rowLabelOf(table, oldRow, oldRow._id) });
          detailOps.push({
            op: 'remove', table: table.key, tableLabel: table.label, id: oldRow._id, rowLabel: rowLabelOf(table, oldRow, oldRow._id),
            snapshot: table.fields.filter(f => !f.formula).map(f => ({ key: f.key, label: f.label, value: oldRow[f.key] ?? null })),
          });
          continue;
        }
        const changes = [], detailChanges = [];
        for (const f of table.fields) {
          if (f.formula) continue;
          const before = oldRow[f.key] === undefined ? null : oldRow[f.key];
          const after = newRow[f.key] === undefined ? null : newRow[f.key];
          if (JSON.stringify(before) === JSON.stringify(after)) continue;
          changes.push({
            field: f.key, fieldLabel: f.label,
            beforePreview: previewOf(before), afterPreview: previewOf(after),
            afterChars: textOf(after).length,
          });
          detailChanges.push({ key: f.key, fieldLabel: f.label, before, after });
        }
        if (changes.length) {
          previewOps.push({ op: 'edit', table: table.key, tableLabel: table.label, id: oldRow._id, rowLabel: rowLabelOf(table, oldRow, oldRow._id), changes });
          detailOps.push({ op: 'edit', table: table.key, tableLabel: table.label, id: oldRow._id, rowLabel: rowLabelOf(table, oldRow, oldRow._id), changes: detailChanges });
        }
      }
    }
    return { previewOps, detailOps };
  }

  function pushCardItem(card) {
    session.items.push({ seq: ++session.seq, role: 'card', cardId: card.cardId, ts: now() });
    session.trimItems();
  }

  const readOnlyBoardProps = { boardId: { type: 'string', description: '工作台 id；省略时使用当前会话绑定的工作台。' } };

  const specs = [
    toolSpec('wb_overview', '只读获取工作台结构概览：表/字段（类型、主键、公式、readonly、枚举 options、默认值、transitions）、视图、动作、execution 角色权限与限额、当前行数和版本号。修改定义前先调用。', { ...readOnlyBoardProps }),
    toolSpec('wb_read_definition', '分页只读获取工作台完整定义的 JSON 文本（紧凑 JSON）。返回 offset/total/text 与 nextOffset，用 offset 继续读取。需要精确 JSON 指针路径时配合 wb_patch_definition 使用。', {
      ...readOnlyBoardProps, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1000, maximum: 20000 },
    }),
    toolSpec('wb_query_rows', '只读查询工作台某张表的行（含公式计算结果），每行带 _id。支持 fields 投影、where（eq/in/contains，字段可用 _id）与分页（limit ≤50）。不返回来源路径或凭据。', {
      ...readOnlyBoardProps, table: { type: 'string' },
      fields: { type: 'array', maxItems: 30, items: { type: 'string' } },
      where: {
        type: 'array', maxItems: 8,
        items: {
          type: 'object', additionalProperties: false,
          properties: { field: { type: 'string' }, op: { type: 'string', enum: ['eq', 'in', 'contains'] }, value: {} },
          required: ['field', 'op'],
        },
      },
      limit: { type: 'integer', minimum: 1, maximum: 50 }, offset: { type: 'integer', minimum: 0 },
    }, ['table']),
    toolSpec('wb_guide', '读取引擎 v3 定义语法指南(ENGINE_GUIDE)或能力清单(CAPABILITIES)切片。改台遇到语法不确定时先查，不要凭空编造键名。', {
      part: { type: 'string', enum: ['guide', 'capabilities'] },
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 500, maximum: 12000 },
    }),
    toolSpec('wb_task_list', '只读列出某工作台最近的受控任务摘要（状态、待审/待对账提案数、最近 Run 状态与错误码），便于回答用户「跑到哪了」。不启动或修改任务。', {
      ...readOnlyBoardProps, limit: { type: 'integer', minimum: 1, maximum: 30 },
    }),
    toolSpec('wb_write_draft', '在助手会话内写临时草稿（仅存内存、不写正式表）：action=create 新建 draftId（可省略自动生成）、append 在末尾追加（请在 text 开头自带换行）、replace 整体替换。单次 text ≤60000 字、单草稿总长 ≤262144 字，长章节用 append 分段写。返回最新 revision 供草稿引用。', {
      action: { type: 'string', enum: ['create', 'append', 'replace'] },
      draftId: { type: 'string', description: '字母数字开头的 1-64 位标识；create 可省略自动生成，append/replace 必填。' },
      title: { type: 'string' }, text: { type: 'string' },
    }, ['action', 'text']),
    toolSpec('wb_read_draft', '分页读取本会话内助手草稿内容，用于核对或继续修改。', {
      draftId: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 500, maximum: 16000 },
    }, ['draftId']),
    toolSpec('wb_patch_definition', '在会话内改台草稿上应用一批原子 JSON 补丁（只改内存草案、不动线上工作台）：路径如 /name、/views/0/title、/execution/tasks/0/goal、数组末尾用 /-（数字下标用 "0" 形式字符串）。每次 patch 都跑完整 validateDefinition，失败不改草案并返回具体错误。改完须调用 wb_validate_definition 再 wb_stage_design_card。', {
      ...readOnlyBoardProps,
      changes: {
        type: 'array', minItems: 1, maxItems: 40,
        items: {
          type: 'object', additionalProperties: false,
          properties: { op: { type: 'string', enum: ['add', 'replace', 'remove'] }, path: { type: 'string' }, value: {} },
          required: ['op', 'path'],
        },
      },
      note: { type: 'string' },
    }, ['changes']),
    toolSpec('wb_validate_definition', '校验当前改台草案：在保留现有行数据的投影规则(revisionOf)下做真实数据兼容校验并试算公式。新增 required 字段若老数据缺失且无 default 会在此报错，可补 default 或改为非必填。通过后才能发确认卡。', { ...readOnlyBoardProps }),
    toolSpec('wb_stage_design_card', '把已通过 wb_validate_definition 的当前改台草案生成一张「改台确认卡」发给用户（同板旧待确认卡自动作废）。manual/data 档需用户点击「确认应用」，all 档由系统自动应用并投递回执。生成后用简短文字说明改动要点。', {
      ...readOnlyBoardProps, summary: { type: 'string' },
    }),
    toolSpec('wb_reset_design_draft', '放弃某工作台当前未应用的会话内改台草案并使对应待确认设计卡作废（不影响线上工作台数据）。遇到 STALE 提示时先调用它再重新 patch。', { ...readOnlyBoardProps }),
    toolSpec('wb_propose_data_change', '提出正式表数据修改确认卡（确认后单次原子写入：manual 档用户手点，data/all 档不含删行的卡自动落表，含 remove 删行的卡任何档位都需用户亲手点）：actions 每项为 {type:"add",table,id?,values}、{type:"edit",table,id,field,value}、{type:"transition",table,id,field,value} 或 {type:"remove",table,id}。规则：带 transitions 的状态字段必须用 transition（值须在合法迁移边内），普通原始可写字段用 edit；公式/readonly/主键不可 edit；add 的 values 须含主键与全部无默认值的 required 字段且避开公式/readonly；若目标表本身含非公式 readonly 字段则引擎禁止对该表 add。长文本（正文等超 8192 字）先用 wb_write_draft 写草稿，再把 value/values 字段写为 {"draftId":"...","revision":最新修订号}。同一工作台未确认的多次数据修改会累积进同一张确认卡一起生效。', {
      ...readOnlyBoardProps, summary: { type: 'string' },
      actions: {
        type: 'array', minItems: 1, maxItems: 64,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            type: { type: 'string', enum: ['add', 'edit', 'transition', 'remove'] },
            table: { type: 'string' }, id: { type: 'string' }, field: { type: 'string' },
            value: {}, values: { type: 'object', additionalProperties: true },
          },
          required: ['type', 'table'],
        },
      },
    }, ['summary', 'actions']),
    toolSpec('wb_start_task', '发起工作台的一个受控任务模板（走工作台自己的任务引擎、角色规则、质量闸门与提案审批；适用于多步生产、方案竞标、批量写作、正文生成、审校诊断等）。先用 wb_overview 看 execution.tasks 的模板 key/goal/inputs，需要行输入时先用 wb_query_rows 查真实行 _id。发起后用 wb_task_detail 跟踪；提案审批按当前 approvalMode 处理。', {
      ...readOnlyBoardProps,
      templateKey: { type: 'string', description: 'execution.tasks 中定义的模板 key。' },
      inputs: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, properties: { key: { type: 'string' }, rowIds: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } } }, required: ['key', 'rowIds'] } },
      title: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
      root: { type: 'string', description: '项目/资料根目录路径；仅模板 allowRoot 时允许。' },
    }, ['templateKey']),
    toolSpec('wb_task_detail', '只读查看某个受控任务实例的最新进度、当前运行状态与提案列表（含新增行数、修改字段数和预览摘要）。用于跟踪 wb_start_task 发起的任务，避免无间隔空转轮询。', {
      ...readOnlyBoardProps, taskId: { type: 'string' },
    }, ['taskId']),
    toolSpec('wb_decide_proposals', '批准或驳回任务提案（走内核版本校验与原子写入）。仅在非手动审批档（data/all）可用；手动审批档（manual）下调用会被拒绝，提案必须由用户亲手点批。decision=reject 时可附 feedback 修改意见供下次继续参考。', {
      ...readOnlyBoardProps,
      proposalIds: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } },
      decision: { type: 'string', enum: ['approve', 'reject'] }, feedback: { type: 'string' },
    }, ['proposalIds', 'decision']),
  ];

  const handlers = {
    async wb_overview(args) {
      const board = await loadBoard(args.boardId);
      const def = board.definition;
      const tables = def.tables.map(t => ({
        key: t.key, label: t.label, primary: t.primary ?? null,
        singleton: !!t.singleton, readonly: !!t.readonly, scan: !!t.scan,
        rowCount: (board.data?.[t.key] ?? []).length,
        fields: t.fields.map(f => ({
          key: f.key, label: f.label, type: f.type,
          ...(f.formula ? { formula: f.formula } : {}), ...(f.readonly ? { readonly: true } : {}),
          ...(f.required ? { required: true } : {}), ...(f.options ? { options: f.options } : {}),
          ...(f.default !== undefined ? { default: f.default } : {}), ...(f.transitions ? { transitions: f.transitions } : {}),
          ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}),
        })),
      }));
      return {
        ok: true, boardId: board.id, name: board.name, revision: board.revision, archived: board.archived === true,
        approvalMode: session.taskLink?.approvalMode ?? 'manual',
        extensions: def.extensions ?? [],
        playbook: def.playbook
          ? { stages: (def.playbook.stages ?? []).map(s => {
              const item = { key: s.key, label: s.label, taskKey: s.taskKey, views: s.views ?? [], allowEmptyInputs: s.allowEmptyInputs ?? [] };
              if (s.outputTable) item.outputTable = s.outputTable;
              if (s.next) item.next = s.next;
              if (Array.isArray(s.branches) && s.branches.length) item.branches = s.branches;
              if (s.loop) item.loop = s.loop;
              return item;
            }) }
          : null,
        tables,
        views: def.views.map(v => ({ key: v.key, title: v.title, kind: v.kind, table: v.table, ...(v.group ? { group: v.group } : {}), ...(v.link ? { link: v.link } : {}), ...(v.actions ? { actions: v.actions } : {}) })),
        actions: (def.actions ?? []).map(a => ({ key: a.key, label: a.label, table: a.table, ...(a.when ? { when: a.when } : {}) })),
        operations: (def.operations ?? []).map(o => ({ key: o.key, label: o.label, table: o.table })),
        execution: def.execution ? {
          roles: def.execution.roles.map(r => ({ key: r.key, label: r.label, grants: r.grants, limits: r.limits ?? null })),
          tasks: def.execution.tasks.map(t => ({ key: t.key, label: t.label, role: t.role, goal: String(t.goal).slice(0, 360), inputs: t.inputs ?? [], allowRoot: t.allowRoot === true })),
        } : null,
      };
    },

    async wb_read_definition(args) {
      const board = await loadBoard(args.boardId);
      const full = JSON.stringify(board.definition);
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const limit = Number.isSafeInteger(args.limit) ? Math.min(20000, Math.max(1000, args.limit)) : 14000;
      const slice = full.slice(offset, offset + limit);
      const end = offset + slice.length;
      return {
        ok: true, boardId: board.id, revision: board.revision, offset, total: full.length, text: slice,
        ...(end < full.length ? { nextOffset: end } : {}),
      };
    },

    async wb_query_rows(args) {
      const board = await loadBoard(args.boardId);
      const tableDef = board.definition.tables.find(t => t.key === args.table);
      if (!tableDef) return toolFail('REFERENCE', `表 ${args.table} 不存在。`);
      const allowedFields = new Set(['_id', ...tableDef.fields.map(f => f.key)]);
      const fields = args.fields?.length ? args.fields : ['_id', ...tableDef.fields.map(f => f.key)];
      for (const f of fields) if (!allowedFields.has(f)) return toolFail('INVALID', `字段 ${f} 不在表 ${args.table} 中，可用字段：${[...allowedFields].join(', ')}`);
      const uniqueFields = [...new Set(['_id', ...fields])];
      const where = Array.isArray(args.where) ? args.where : [];
      for (const w of where) {
        if (!w || !allowedFields.has(w.field)) return toolFail('INVALID', `where 字段 ${w?.field} 不可用`);
        if (!['eq', 'in', 'contains'].includes(w.op)) return toolFail('INVALID', `不支持的 where 操作符 ${w?.op}，仅支持 eq/in/contains`);
        if (w.op === 'in' && !Array.isArray(w.value)) return toolFail('INVALID', `where 字段 ${w.field} 的 in 需要数组 value`);
      }
      const ev = evaluate(board.definition, board.data);
      const allRows = (ev.rows[args.table] ?? []).filter(row => where.every(w => {
        const v = row[w.field];
        if (w.op === 'eq') return v === w.value;
        if (w.op === 'in') return w.value.some(item => item === v);
        return textOf(v).includes(textOf(w.value));
      }));
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const limit = Number.isSafeInteger(args.limit) ? Math.min(50, Math.max(1, args.limit)) : 20;
      const page = allRows.slice(offset, offset + limit);
      const rows = page.map(row => Object.fromEntries(uniqueFields.map(k => [k, row[k] === undefined ? null : row[k]])));
      const end = offset + rows.length;
      return {
        ok: true, table: args.table, boardId: board.id, revision: board.revision, total: allRows.length, offset, rows,
        ...(end < allRows.length ? { nextOffset: end } : {}),
      };
    },

    async wb_guide(args) {
      const part = args.part === 'capabilities' ? JSON.stringify(CAPABILITIES) : ENGINE_GUIDE;
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const limit = Number.isSafeInteger(args.limit) ? Math.min(12000, Math.max(500, args.limit)) : 8000;
      const text = part.slice(offset, offset + limit);
      const end = offset + text.length;
      return { ok: true, part: args.part === 'capabilities' ? 'capabilities' : 'guide', offset, total: part.length, text, ...(end < part.length ? { nextOffset: end } : {}) };
    },

    async wb_task_list(args) {
      if (!tasks || !Array.isArray(tasks.actions) || !tasks.actions.includes('taskList')) return toolFail('UNSUPPORTED', '当前未启用受控任务台账查询。');
      const bid = args.boardId ?? session.boardId;
      if (!bid) return toolFail('INVALID', '未指定 boardId。');
      const limit = Number.isSafeInteger(args.limit) ? Math.min(30, Math.max(1, args.limit)) : 20;
      try {
        const res = await tasks.run({ action: 'taskList', id: bid }, access);
        return {
          ok: true, boardId: bid, halted: res.halted === true, archived: res.archived === true,
          tasks: (res.tasks ?? []).slice(0, limit).map(t => ({
            id: t.id, title: t.title, status: t.status, templateKey: t.templateKey,
            pendingProposals: t.pendingProposals ?? 0, uncertainProposals: t.uncertainProposals ?? 0,
            runCount: t.runCount ?? 0,
            lastRun: t.lastRun ? { status: t.lastRun.status, code: t.lastRun.error?.code ?? null, calls: t.lastRun.calls ?? null } : null,
          })),
        };
      } catch (err) {
        return toolFail(safeToolCode(err?.code), err?.publicMessage || '任务列表查询失败，请确认该工作台存在且已启用任务面板。');
      }
    },

    async wb_write_draft(args) {
      if (!['create', 'append', 'replace'].includes(args.action)) return toolFail('INVALID', 'action 仅支持 create/append/replace。');
      if (typeof args.text !== 'string' || args.text.length > limits.maxDraftWriteChars) {
        return toolFail('LIMIT', `单次 text 须为字符串且不超过 ${limits.maxDraftWriteChars} 字；更长内容请分多次 append。`);
      }
      let id = args.draftId;
      if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(id))) {
        return toolFail('INVALID', 'draftId 须为字母数字开头的 1-64 位安全字符。');
      }
      let draft = id ? session.drafts.get(id) : null;
      if (args.action === 'create') {
        if (draft) return toolFail('DUPLICATE', `草稿 ${id} 已存在（当前 revision=${draft.revision}），如需追加请用 append，如需覆盖请用 replace。`);
        if (session.drafts.size >= 32) return toolFail('CAPACITY', '本会话草稿数量已达 32 个上限，请用 append 继续已有草稿。');
        id = id || `d_${Math.random().toString(36).slice(2, 10)}`;
        draft = { draftId: id, title: String(args.title || '助手草稿').slice(0, 80), text: '', revision: 0, updatedAt: now() };
        session.drafts.set(id, draft);
      } else {
        if (!draft) return toolFail('NOT_FOUND', `草稿 ${id || '(未提供 draftId)'} 不存在，请先 action=create 新建。`);
      }
      const nextText = args.action === 'append' ? draft.text + args.text : args.text;
      if (nextText.length > limits.maxDraftChars) {
        return toolFail('CAPACITY', `草稿总长度将达 ${nextText.length} 字，超过单草稿上限 ${limits.maxDraftChars} 字。`);
      }
      if (args.title) draft.title = String(args.title).slice(0, 80);
      draft.text = nextText;
      draft.revision += 1;
      draft.updatedAt = now();
      return { ok: true, draftId: draft.draftId, title: draft.title, revision: draft.revision, chars: draft.text.length };
    },

    async wb_read_draft(args) {
      const draft = session.drafts.get(args.draftId);
      if (!draft) return toolFail('NOT_FOUND', `草稿 ${args.draftId} 不存在。`);
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const limit = Number.isSafeInteger(args.limit) ? Math.min(16000, Math.max(500, args.limit)) : 12000;
      const text = draft.text.slice(offset, offset + limit);
      const end = offset + text.length;
      return {
        ok: true, draftId: draft.draftId, title: draft.title, revision: draft.revision, chars: draft.text.length,
        offset, text, ...(end < draft.text.length ? { nextOffset: end } : {}),
      };
    },

    async wb_patch_definition(args) {
      const board = await loadBoard(args.boardId);
      if (board.archived) return toolFail('INVALID', '工作台已归档只读，请先取消归档后再修改定义。');
      const bid = board.id;
      let d = session.designDrafts.get(bid);
      if (d && d.baseRevision !== board.revision) {
        return toolFail('STALE', `工作台已从 v${d.baseRevision} 变为 v${board.revision}。会话内旧草案基于旧版本，请先调用 wb_reset_design_draft 放弃旧草案（或先用它确认要保留的改动思路），再重新 patch。`);
      }
      if (!d) {
        if (session.designDrafts.size >= 8) session.designDrafts.delete(session.designDrafts.keys().next().value);
        d = {
          boardId: bid, baseRevision: board.revision, baseDefinition: clone(board.definition),
          draftDefinition: clone(board.definition), revision: 0, validatedRevision: -1, note: '',
        };
        session.designDrafts.set(bid, d);
      }
      try {
        const candidate = validateDefinition(patch(d.draftDefinition, args.changes));
        d.draftDefinition = candidate;
        d.revision += 1;
        d.validatedRevision = -1;
        if (typeof args.note === 'string') d.note = args.note.slice(0, 200);
        const diff = summarizeDefinitionDiff(d.baseDefinition, d.draftDefinition);
        return {
          ok: true, boardId: bid, baseRevision: d.baseRevision, draftRevision: d.revision,
          diffCount: diff.length, diff: diff.slice(0, 12),
        };
      } catch (err) {
        return toolFail(safeToolCode(err?.code), err?.message || '定义补丁未通过校验', err?.path ? { path: err.path } : {});
      }
    },

    async wb_validate_definition(args) {
      const board = await loadBoard(args.boardId);
      const bid = board.id;
      const d = session.designDrafts.get(bid);
      if (!d) return toolFail('INVALID', '当前工作台还没有改台草案，请先调用 wb_patch_definition。');
      if (d.baseRevision !== board.revision) return toolFail('STALE', `工作台版本已变为 v${board.revision}（草案基于 v${d.baseRevision}），请先 wb_reset_design_draft 再重做草案。`);
      let projected;
      try {
        projected = revisionOf(board, { definition: d.draftDefinition });
      } catch (err) {
        return toolFail(safeToolCode(err?.code), `定义或现有数据投影不兼容：${err?.message || '校验失败'}`, err?.path ? { path: err.path } : {});
      }
      const ev = evaluate(projected.definition, projected.data);
      const hardCodes = new Set(['DIV_ZERO', 'NON_FINITE', 'RANGE']);
      const hardIssues = ev.issues.filter(i => hardCodes.has(i.code));
      if (hardIssues.length) return toolFail('FORMULA', `公式试算出现硬错误：${hardIssues[0].message}（${hardIssues[0].path}）`, { issues: ev.issues.slice(0, 6) });
      d.validatedRevision = d.revision;
      d.lastDiff = summarizeDefinitionDiff(d.baseDefinition, d.draftDefinition);
      d.lastStats = designStats(d.draftDefinition);
      return {
        ok: true, valid: true, boardId: bid, draftRevision: d.revision,
        unchanged: JSON.stringify(d.draftDefinition) === JSON.stringify(board.definition),
        diffCount: d.lastDiff.length, diff: d.lastDiff.slice(0, 16),
        issueCount: ev.issues.length, issues: ev.issues.slice(0, 5),
      };
    },

    async wb_stage_design_card(args) {
      const board = await loadBoard(args.boardId);
      const bid = board.id;
      const d = session.designDrafts.get(bid);
      if (!d) return toolFail('INVALID', '没有可提交的改台草案。');
      if (d.baseRevision !== board.revision) return toolFail('STALE', `工作台已更新到 v${board.revision}，草案已过期，请重新 patch。`);
      if (d.validatedRevision !== d.revision) return toolFail('INVALID', '当前草案尚未通过最新校验，请先调用 wb_validate_definition。');
      if (JSON.stringify(d.draftDefinition) === JSON.stringify(board.definition)) {
        return toolFail('INVALID', '当前草案与线上定义没有差异，无需生成确认卡。');
      }
      for (const c of session.cards.values()) {
        if (c.kind === 'design' && c.boardId === bid && c.status === 'pending') {
          c.status = 'superseded';
          c.message = '已被更新后的改台确认卡取代。';
        }
      }
      const card = {
        cardId: cardIdNew(), kind: 'design', boardId: bid, boardName: board.name,
        baseRevision: board.revision, title: `改台确认：${d.draftDefinition.name}`,
        summary: String(args.summary || d.note || '').trim().slice(0, 300) || '应用本次对话中确认的工作台定义调整',
        diff: clone(d.lastDiff ?? summarizeDefinitionDiff(d.baseDefinition, d.draftDefinition)),
        stats: designStats(d.draftDefinition),
        executionSummary: buildExecutionSummaryModel(d.draftDefinition),
        status: 'pending', message: null, resultRevision: null,
        createdAt: now(), draftDefinition: clone(d.draftDefinition),
      };
      session.cards.set(card.cardId, card);
      pushCardItem(card);
      return {
        ok: true, cardId: card.cardId, status: 'pending',
        hint: session.taskLink?.approvalMode === 'all'
          ? '当前为全托管（all）档，该改台确认卡将由系统自动应用并向你投递 [工作台回执]；若自动应用失败会切回手动并提示用户。请简短说明改动要点，不要声称尚未完成的修改已生效。'
          : '确认卡已出现在用户界面。当前档位下改台卡需用户点击「确认应用」才会写入工作台；请用简短文字总结改动并提醒用户审阅确认卡，收到 [工作台回执] 或看到 committed 前不要声称已经修改完成。',
      };
    },

    async wb_reset_design_draft(args) {
      const bid = args.boardId ?? session.boardId;
      if (!bid) return toolFail('INVALID', '未指定 boardId。');
      session.designDrafts.delete(bid);
      let n = 0;
      for (const c of session.cards.values()) {
        if (c.kind === 'design' && c.boardId === bid && c.status === 'pending') {
          c.status = 'dismissed';
          c.message = '草案已重置，卡片作废。';
          n++;
        }
      }
      return { ok: true, boardId: bid, reset: true, invalidatedCards: n };
    },

    async wb_propose_data_change(args) {
      const board = await loadBoard(args.boardId);
      const bid = board.id;
      if (board.archived) return toolFail('INVALID', '工作台已归档只读，不能修改正式数据。');
      const summary = String(args.summary ?? '').trim();
      if (!summary || summary.length > 300) return toolFail('INVALID', 'summary 须为 1–300 字的变更说明。');
      if (!Array.isArray(args.actions) || !args.actions.length || args.actions.length > 64) return toolFail('LIMIT', 'actions 须为 1–64 项。');

      const tableMap = new Map(board.definition.tables.map(t => [t.key, t]));
      let batch = [];
      try {
        for (const [i, raw] of args.actions.entries()) {
          const at = `actions[${i}]`;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw domainError('INVALID', `${at} 须为对象`);
          if (!['add', 'edit', 'transition', 'remove'].includes(raw.type)) throw domainError('INVALID', `${at}.type 仅支持 add/edit/transition/remove`);
          const table = tableMap.get(raw.table);
          if (!table) throw domainError('REFERENCE', `${at}.table 表 ${raw.table} 不存在`);
          if (table.readonly || table.scan) throw domainError('READONLY', `${at}.table 表「${table.label}」不可写`);
          if (raw.type === 'add') {
            if (!raw.values || typeof raw.values !== 'object' || Array.isArray(raw.values)) throw domainError('INVALID', `${at}.values 须为字段对象`);
            const values = {};
            for (const [fk, fv] of Object.entries(raw.values)) {
              const field = table.fields.find(f => f.key === fk);
              if (!field) throw domainError('REFERENCE', `${at}.values.${fk} 字段不存在于表「${table.label}」`);
              if (field.formula || field.readonly) throw domainError('READONLY', `${at}.values.${fk} 公式或只读字段不可写入`);
              values[fk] = resolveValue(fv).value;
            }
            if (table.primary && !own(values, table.primary)) {
              const pf = table.fields.find(f => f.key === table.primary);
              if (pf && pf.default === undefined) throw domainError('MISSING', `${at}.values 缺少主键字段 ${table.primary}（请提供主键值）`);
            }
            const missing = table.fields.filter(f => f.required && !f.formula && !f.readonly && !own(values, f.key) && f.default === undefined).map(f => f.key);
            if (missing.length) throw domainError('MISSING', `${at}.values 缺少必填字段：${missing.join('、')}`);
            const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : `r_${randomId().replace(/[^A-Za-z0-9]/g, '').slice(0, 20)}`;
            batch.push({ type: 'add', table: table.key, id, values });
          } else if (raw.type === 'remove') {
            if (typeof raw.id !== 'string' || !raw.id) throw domainError('INVALID', `${at}.id 必填（行 _id）`);
            batch.push({ type: 'remove', table: table.key, id: raw.id });
          } else {
            if (typeof raw.id !== 'string' || !raw.id) throw domainError('INVALID', `${at}.id 必填（行 _id）`);
            const field = table.fields.find(f => f.key === raw.field);
            if (!field) throw domainError('REFERENCE', `${at}.field 字段 ${raw.field} 不存在于表「${table.label}」`);
            if (field.formula || field.readonly || field.key === table.primary) throw domainError('FORBIDDEN', `${at}.field 公式/只读/主键字段不可通过卡片更新`);
            if (!own(raw, 'value')) throw domainError('INVALID', `${at}.value 必填`);
            const value = resolveValue(raw.value).value;
            const opType = field.transitions ? 'transition' : (raw.type === 'transition' ? 'transition' : 'edit');
            batch.push({ type: opType, table: table.key, id: raw.id, field: field.key, value });
          }
        }
      } catch (err) {
        return toolFail(safeToolCode(err?.code), err?.publicMessage || err?.message || '数据修改参数无效');
      }

      let draft = session.dataDrafts.get(bid);
      let pendingCard = draft ? session.cards.get(draft.cardId) : null;
      if (draft && (draft.baseRevision !== board.revision || !pendingCard || pendingCard.status !== 'pending')) {
        if (pendingCard && pendingCard.status === 'pending') {
          pendingCard.status = 'stale';
          pendingCard.message = '工作台已更新或确认卡已处理，未提交的修改已失效。';
        }
        draft = null;
        pendingCard = null;
      }
      if (!draft) {
        draft = { boardId: bid, baseRevision: board.revision, baseData: clone(board.data), dataAfter: clone(board.data), actions: [], cardId: null };
        session.dataDrafts.set(bid, draft);
      }

      let nextData;
      try {
        nextData = editData({ definition: board.definition, data: draft.dataAfter }, batch);
        validateData(board.definition, nextData);
      } catch (err) {
        const msg = String(err?.message || '修改未通过校验');
        const hint = /字段类型|必填|TYPE/.test(msg) ? '（提示：含 transitions 的状态字段请用 type=transition；长文本超过 8192 字请先用 wb_write_draft 写草稿再以 {draftId,revision} 引用。）' : '';
        return toolFail(safeToolCode(err?.code), `${msg.slice(0, 280)}${hint}`, err?.path ? { path: err.path } : {});
      }

      draft.dataAfter = nextData;
      draft.actions.push(...batch);
      const built = buildDataCard(bid, board, draft);
      if (built.previewOps.length === 0) {
        draft.actions.splice(draft.actions.length - batch.length, batch.length);
        draft.dataAfter = clone(board.data);
        for (const a of draft.actions) draft.dataAfter = editData({ definition: board.definition, data: draft.dataAfter }, [a]);
        return toolFail('INVALID', '本次修改与现有数据相比没有产生实际变化，未生成卡片。');
      }

      if (pendingCard && pendingCard.cardId === draft.cardId) {
        pendingCard.summary = `${summary}（累计 ${draft.actions.length} 项操作）`;
        pendingCard.previewOps = built.previewOps;
        pendingCard.detailOps = built.detailOps;
        pendingCard.actions = clone(draft.actions);
      } else {
        const card = {
          cardId: cardIdNew(), kind: 'data', boardId: bid, boardName: board.name,
          baseRevision: board.revision, title: `数据修改确认：${board.name}`,
          summary: draft.actions.length > batch.length ? `${summary}（累计 ${draft.actions.length} 项操作）` : summary,
          previewOps: built.previewOps, detailOps: built.detailOps, actions: clone(draft.actions),
          status: 'pending', message: null, resultRevision: null, createdAt: now(),
        };
        session.cards.set(card.cardId, card);
        draft.cardId = card.cardId;
        pushCardItem(card);
      }
      const autoData = (session.taskLink?.approvalMode === 'data' || session.taskLink?.approvalMode === 'all')
        && !built.previewOps.some(op => op.op === 'remove') && !draft.actions.some(a => a.type === 'remove');
      return {
        ok: true, cardId: draft.cardId, status: 'pending', opCount: draft.actions.length,
        hint: autoData
          ? '当前审批档会自动处理这张不含删行的数据卡：系统落表后会向你投递 [工作台回执]，现在只需简短告知用户你提交了什么修改，收到回执后再继续下一步。'
          : '数据修改确认卡已展示给用户。当前修改需用户亲手点击「确认写入」才会落表（含删行操作在任何档位都需手点，或当前为手动审批档）；请简短说明改动并请用户核对确认，收到回执前不要声称数据已写入。',
      };
    },

    async wb_start_task(args) {
      if (!taskActions?.startTask) return toolFail('UNSUPPORTED', '当前未启用受控任务联动能力。');
      return taskActions.startTask(session, access, args);
    },

    async wb_task_detail(args) {
      if (!taskActions?.taskDetail) return toolFail('UNSUPPORTED', '当前未启用受控任务联动能力。');
      return taskActions.taskDetail(session, access, args);
    },

    async wb_decide_proposals(args) {
      if (!taskActions?.decideProposals) return toolFail('UNSUPPORTED', '当前未启用受控任务联动能力。');
      return taskActions.decideProposals(session, access, args, { fromUser: false });
    },
  };

  return specs.map(spec => ({
    ...spec,
    async execute(args, signal) {
      if (signal?.aborted) return toolFail('CANCELLED', '本次操作已停止。');
      try {
        return await handlers[spec.name](args ?? {});
      } catch (err) {
        if (signal?.aborted || err?.code === 'CANCELLED') throw err;
        return toolFail(safeToolCode(err?.code, 'FAILED'), err?.publicMessage || err?.message || '工具未完成，请核对输入');
      }
    },
  }));
}
