import { sameData } from '../../core/data.mjs';
import { validateData } from '../engine/index.mjs';
import { check, engine, record, parseDraft, guardJson, MIB } from './model.mjs';
import { resolveRefresh } from './resolve.mjs';

function unique(rows, keyOf) {
  const index = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    check(key != null && key !== '' && !index.has(key), '刷新需要非空、唯一的稳定主键。');
    index.set(key, row);
  }
  return index;
}
const comparable = ({ path, sheet, fields, types = {} }) => ({ path, sheet, fields, types });
const cell = (r, f) => r[f] ?? null;
const equalRow = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => cell(a, k) === cell(b, k));

// Reconcile in key space, never by the order in which the rows were materialized.
// The source's own row order is retained in base for lookup of sheet coordinates.
function mergeTable(table, binding, initial, edited, incoming, change) {
  const { key, primary, singleton } = table;
  check(singleton || primary && Object.hasOwn(binding.fields, primary), `表 ${key} 没有可回查的稳定主键，不能自动合并。`);
  const keyOf = singleton ? () => 1 : row => row[primary];
  const old = unique(initial, keyOf), local = unique(edited, keyOf), fresh = unique(incoming, keyOf);
  const used = new Set([...initial, ...edited].map(r => r._id));
  const keys = new Map(initial.map(r => [r._id, keyOf(r)]));
  for (const row of edited) {
    check((!keys.has(row._id) || keys.get(row._id) === keyOf(row)) &&
      (!old.has(keyOf(row)) || old.get(keyOf(row))._id === row._id), '本地修改了主键或替换了记录，须先核对记录身份。');
  }
  const base = [], data = [];
  let suffix = 0;
  for (const [pk, source] of fresh) {
    const was = old.get(pk), here = local.get(pk);
    let id = was?._id ?? here?._id;
    if (id === undefined) {
      id = source._id;
      while (used.has(id)) id = `new_${++suffix}`;
      used.add(id);
    }
    const row = { ...source, _id: id };
    if (was) for (const [name, value] of Object.entries(was)) {
      if (name !== '_id' && !Object.hasOwn(binding.fields, name)) row[name] = value;
    }
    base.push(row);
    if (!was) {
      change({ table: key, id, kind: 'add', base: null, local: here ?? null, source: row }, here && !equalRow(here, row));
      data.push(here ?? row);
      continue;
    }
    if (!here) {
      if (!equalRow(was, row)) change({ table: key, id, kind: 'edit', base: was, local: null, source: row }, true);
      continue;
    }
    const merged = { ...here };
    for (const field of Object.keys(binding.fields)) {
      const a = cell(was, field), b = cell(here, field), c = cell(row, field);
      if (a === c) continue;
      change({ table: key, id, field, kind: 'edit', base: a, local: b, source: c }, b !== a && b !== c);
      if (a === b) merged[field] = c;
    }
    data.push(merged);
  }
  for (const [pk, was] of old) if (!fresh.has(pk)) {
    const here = local.get(pk), conflict = here && !equalRow(here, was);
    change({ table: key, id: was._id, kind: 'remove', base: was, local: here ?? null, source: null }, conflict);
    if (conflict) data.push(here);
  }
  for (const [pk, row] of local) if (!old.has(pk) && !fresh.has(pk)) data.push(row);
  return { base, data };
}

export function refresh(board, draft, resolutions, preview) {
  const source = parseDraft(draft), bound = Object.keys(board.bindings);
  check(bound.length > 0 && sameData(board.definition, source.definition) && bound.length === Object.keys(source.bindings).length,
    '刷新仅支持同一工作台定义及原有绑定。');
  const changes = [], conflicts = [], data = { ...board.data }, base = { ...board.base };
  let budget = 8 * MIB;
  function change(item, conflict) {
    if (conflict) item.conflictId = `c${conflicts.length + 1}`;
    budget -= (Buffer.byteLength(JSON.stringify(item)) + 1) * (conflict ? 2 : 1);
    check(budget >= 0, '待核对的刷新差异超过 8 MiB，请分批处理。', 'CAPACITY');
    changes.push(item);
    if (conflict) conflicts.push(item);
  }
  for (const key of bound) {
    const binding = board.bindings[key], next = source.bindings[key];
    check(next && sameData(comparable(binding), comparable(next)), '来源路径、表或字段映射变化，无法自动刷新。');
    const table = board.definition.tables.find(t => t.key === key);
    const merged = mergeTable(table, binding, board.base[key] ?? [], board.data[key] ?? [], source.data[key] ?? [], change);
    data[key] = merged.data;
    base[key] = merged.base;
  }
  const diff = { data, base, changes, conflicts };
  if (preview) {
    guardJson(diff, 40 * MIB);
    return diff;
  }
  const choices = resolutions === undefined ? {} : resolutions;
  check(record(choices) && Object.keys(choices).length === conflicts.length &&
    conflicts.every(c => ['local', 'source'].includes(choices[c.conflictId])), '请逐项处理刷新冲突后再保存。', 'STALE');
  const resolved = resolveRefresh(diff, choices);
  return {
    ...board, base, data: engine(() => validateData(board.definition, resolved)), bindings: source.bindings,
    // Table updates do not independently establish new formula provenance.
    evidence: draft.evidence ? source.evidence : board.evidence,
    warnings: draft.warnings ? source.warnings : board.warnings, checks: [],
  };
}
