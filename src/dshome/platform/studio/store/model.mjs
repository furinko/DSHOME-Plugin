import { assertData, sameData } from '../../core/data.mjs';
import { createEngine, engineFromPlan } from '../engine/index.mjs';
import { build } from '../engine/schema.mjs';
import { checkData } from '../engine/runtime.mjs';

export const MIB = 1024 * 1024;
export const boardLimit = 32 * MIB;
export const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
export function problem(code, message) {
  return Object.assign(Error(message), { code, publicMessage: message });
}
export function check(ok, message = '工作台数据或操作格式无效。', code = 'INVALID') {
  if (!ok) throw problem(code, message);
}
export function guardJson(value, limit = boardLimit) {
  try { assertData(value, limit); }
  catch (error) {
    if (error.code === 'CAPACITY') throw problem('CAPACITY', `容量超出限制（${limit / MIB} MiB），请减少数据范围。`);
    throw problem('INVALID', '工作台只接受无环的安全 JSON 数据。');
  }
}
export function engine(fn) {
  try { return fn(); }
  catch (error) {
    throw problem(error.code === 'LIMIT' ? 'CAPACITY' : 'INVALID', String(error.message || '工作台校验失败。').slice(0, 512));
  }
}
export const text = (x, size = 512) => typeof x === 'string' && x.length > 0 && x.length <= size && !/[\x00-\x1f\x7f]/.test(x);
export const summary = ({ id, name, project, revision, updatedAt, archived }) =>
  ({ id, name, project, revision, updatedAt, archived: archived === true });
export function validProject(project) {
  check(project === '' || (text(project) && project.trim().length > 0), '项目名须为短文本。');
}

// Source receipts are capabilities of exactly one investigation. Persist only the
// non-authoritative locator returned by that investigation, never the capability.
function locator(value, binding) {
  check(record(value) && text(value.path, 4096) && text(value.version) && !/[:\\]/.test(value.path) &&
    value.path.split('/').every(p => p && p !== '..' && p !== '.'), '需要有效的相对来源路径和版本。');
  const keep = binding ? ['fields', 'types', 'columns', 'count', 'firstRow', 'formulaCount', 'formulaCells'] :
    ['table', 'field', 'view', 'line', 'startLine', 'endLine', 'column', 'cell', 'row', 'action', 'note', 'label'];
  const result = {};
  for (const key of ['path', 'version', 'kind', 'sheet', ...keep]) if (Object.hasOwn(value, key)) {
    const item = value[key];
    if (key === 'formulaCells') check(Array.isArray(item) && item.every(cell => text(cell, 64)));
    else if (!['fields', 'types', 'columns'].includes(key)) check(item === null || typeof item === 'string' || Number.isSafeInteger(item));
    result[key] = item;
  }
  return result;
}
function dictionaries(definition, input, base) {
  const bindings = {};
  check(record(input));
  for (const [key, value] of Object.entries(input)) {
    const table = definition.tables.find(t => t.key === key && !t.scan);
    const item = locator(value, true);
    check(table && text(item.sheet) && record(item.fields) && Object.keys(item.fields).length &&
      Object.entries(item.fields).every(([k, v]) => text(v, 1024) && table.fields.some(f => f.key === k && !f.formula)), '来源映射与原始字段不匹配。');
    check(item.types === undefined || (record(item.types) && Object.entries(item.types).every(([k, v]) => Object.hasOwn(item.fields, k) && text(v))), '来源类型映射无效。');
    check(item.columns === undefined || (Array.isArray(item.columns) && item.columns.every(c => text(c, 1024))), '来源列无效。');
    check(item.count === undefined || item.count === (base[key]?.length ?? 0), '来源记录数与快照不符。');
    check(item.firstRow === undefined || Number.isSafeInteger(item.firstRow) && item.firstRow > 0, '来源起始行无效。');
    bindings[key] = item;
  }
  return bindings;
}
export function metadata(definition, input, base) {
  const meta = { bindings: dictionaries(definition, input.bindings ?? {}, base) };
  check(input.evidence === undefined || Array.isArray(input.evidence));
  meta.evidence = (input.evidence ?? []).map(v => locator(v, false));
  for (const kind of ['assumptions', 'checks', 'warnings']) {
    const values = input[kind] ?? [];
    check(Array.isArray(values) && values.every(v => typeof v === 'string'));
    meta[kind] = values;
  }
  // Replay fixtures belong to this board revision, never to a portable
  // definition or an actual table. Imported and pre-existing boards omit them.
  if (input.rehearsals !== undefined) {
    const cases = input.rehearsals;
    guardJson(cases,128*1024);
    check(Array.isArray(cases) && cases.length <= 16 && cases.every(c=>record(c) && text(c.name,80) &&
      Array.isArray(c.steps) && c.steps.length > 0 && c.steps.length <= 32 &&
      Array.isArray(c.expect) && c.expect.length > 0 && c.expect.length <= 24));
    meta.rehearsals = cases;
  }
  return meta;
}
// A receipt covers a whole file, not just the selected sheet or cited line.
// Apply after projection, so carried-over bindings participate even when the
// proposal itself only includes the newly mapped table. Keep old versions readable.
function consistentSources(draft) {
  const versions = new Map();
  for (const { path, version } of [...Object.values(draft.bindings), ...draft.evidence]) {
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    check(!versions.has(key) || versions.get(key) === version,
      '该文件已有旧版本数据或计算依据。请先刷新原来源并核对计算规则，再绑定这张表。', 'STALE');
    versions.set(key, version);
  }
  return draft;
}
// One plan per validation. The base and current rows share the same definition.
function validator(input) {
  const plan = engine(() => build(input));
  return { definition: plan.definition, plan, validate: data => engine(() => checkData(plan, data)) };
}
export function compileDefinition(input) {
  return validator(input);
}

export function parseDraft(input) {
  check(record(input));
  const { definition, validate } = validator(input.definition);
  const data = validate(input.data ?? {});
  return consistentSources({ definition, data, ...metadata(definition, input, data) });
}
function ensureBoardWith(board, compile, checkBase) {
  guardJson(board);
  validProject(board.project);
  check(board.name === board.definition.name);
  board.archived = board.archived ?? false;
  check(typeof board.archived === 'boolean', '工作台归档状态无效。');
  const { validate } = compile();
  if (checkBase) validate(board.base);
  validate(board.data);
  check(sameData(metadata(board.definition, board, board.base), {
    bindings: board.bindings, evidence: board.evidence, assumptions: board.assumptions, checks: board.checks, warnings: board.warnings,
    ...(board.rehearsals !== undefined && {rehearsals:board.rehearsals}),
  }));
  return board;
}
export function ensureBoard(board) {
  return ensureBoardWith(board, () => validator(board.definition), true);
}
// edit keeps the base and definition that load() already validated in this transaction.
export function ensureEditedBoard(board, current, compiled) {
  return ensureBoardWith(board, () => compiled, board.base !== current.base || board.definition !== current.definition);
}
export function editData(board, actions, plan) {
  check(Array.isArray(actions) && actions.length > 0 && actions.length <= 512, '一次保存须含 1–512 个编辑操作。');
  check(actions.some(a => a && !['select', 'filter'].includes(a.type)), '不能仅保存选择或筛选条件。');
  return engine(() => {
    const runtime = plan ? engineFromPlan(plan) : createEngine(board.definition);
    return runtime.applyActions(board.data, {}, actions).data;
  });
}

// Definition edits are not a back door for modifying business values. Project
// current rows and source rows separately, even if the user deleted a source row.
export function revisionOf(board, draft) {
  check(record(draft));
  const { definition, validate } = validator(draft.definition);
  const bindings = {}, data = {}, base = {};
  const existing = new Map(board.definition.tables.map(t => [t.key, t]));
  for (const table of definition.tables) {
    const key = table.key, old = existing.get(key);
    const binding = board.bindings[key];
    if (binding) {
      check(!table.scan && table.primary === old.primary && !!table.singleton === !!old.singleton,
        '绑定表不能更换主键、单例属性或改为扫描表；请另建工作台。');
      for (const field of table.fields) if (Object.hasOwn(binding.fields, field.key)) {
        const prior = old.fields.find(f => f.key === field.key);
        check(!field.formula && field.type === prior.type && field.unit === prior.unit,
          '不能直接改变来源列的类型、单位或改为公式；请另建工作台。');
      }
    }
    if (table.scan) continue;
    const incoming = draft.data?.[key] ?? [];
    check(Array.isArray(incoming));
    const initialBind = !binding && draft.bindings?.[key] && !board.base[key]?.length && !board.data[key]?.length;
    if (!old || old.scan || initialBind) {
      base[key] = data[key] = incoming;
      if (draft.bindings?.[key]) bindings[key] = draft.bindings[key];
      continue;
    }
    const seed = new Map(incoming.map(row => [row._id, row]));
    const fields = table.fields.filter(f => !f.formula);
    const keep = new Set(old.fields.filter(f => !f.formula).map(f => f.key));
    const project = rows => rows.map(row => {
      const out = { _id: row._id };
      for (const { key: field } of fields) {
        const origin = keep.has(field) ? row : seed.get(row._id);
        if (origin && Object.hasOwn(origin, field)) out[field] = origin[field];
      }
      return out;
    });
    data[key] = project(board.data[key] ?? []);
    base[key] = project(board.base[key] ?? []);
    if (binding) {
      const next = draft.bindings?.[key];
      check(!next || next.path === binding.path && next.sheet === binding.sheet && next.version === binding.version,
        '请使用刷新更新来源；换源须另建工作台。');
      const keys = new Set(fields.map(f => f.key));
      const pick = values => Object.fromEntries(Object.entries(values).filter(([k]) => keys.has(k)));
      const mapped = pick(binding.fields);
      if (Object.keys(mapped).length) bindings[key] = {
        ...binding, fields: mapped, ...(binding.types && { types: pick(binding.types) }),
      };
    } else check(!draft.bindings?.[key], '已有表增加新来源须另建工作台。');
  }
  const result = {
    definition, data: validate(data), base: validate(base),
    ...metadata(definition, { ...board, ...draft, bindings }, base),
  };
  return consistentSources(result);
}
export function prepareRevision(board, draft, { withBase = false } = {}) {
  guardJson(draft);
  const { base, ...next } = revisionOf(board, draft);
  return structuredClone(withBase ? { ...next, base } : next);
}
