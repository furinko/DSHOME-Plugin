import { createEngine, selectedRow } from '../engine/index.mjs';

const engineCache = new WeakMap();

function engineFor(definition) {
  let engine = engineCache.get(definition);
  if (!engine) {
    engine = createEngine(definition);
    engineCache.set(definition, engine);
  }
  return engine;
}

export function normalizeSelected(selected) {
  const out = {};
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return out;
  for (const [table, value] of Object.entries(selected)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(table) || ['__proto__', 'constructor', 'prototype'].includes(table)) continue;
    const ids = Array.isArray(value) ? value : (typeof value === 'string' && value ? [value] : []);
    const clean = ids.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 256).slice(0, 16);
    if (clean.length) out[table] = clean;
  }
  return out;
}

// Use the canvas's canonical selection, including its sort, filter and parent links.
export function projectSelection({ board, data, ui }, table) {
  const selected = normalizeSelected(ui?.selected);
  if (!table) return { selected, scope: null };
  const definition = board.definition;
  const source = definition.tables.find(item => item.key === table);
  if (!source || source.scan) return null;
  try {
    const result = engineFor(definition).evaluate(data ?? board.data, ui ?? {});
    const row = selectedRow(result, { table });
    if (!row) return null;
    for (const key of Object.keys(selected)) {
      const current = result.rows[key] && selectedRow(result, { table: key });
      if (current) selected[key] = [current._id];
      else delete selected[key];
    }
    selected[table] = [row._id];
    return { selected, scope: { table, rowId: row._id }, label: (source.label || table) + ' · ' + (row[source.primary] ?? row._id) };
  } catch { return null; }
}

export function projectAt(items, scope) {
  return items.find(item => item.scope?.table === scope?.table && item.scope?.rowId === scope?.rowId);
}
