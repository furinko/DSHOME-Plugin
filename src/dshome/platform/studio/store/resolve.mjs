// Shared by preview and commit. Only the Host commits; a partial UI choice is local by default.
export function resolveRefresh({ data, conflicts, base }, resolutions = {}) {
  const result = structuredClone(data);
  const tables = new Map();
  for (const item of conflicts) {
    if (resolutions[item.conflictId] !== 'source') continue;
    const { table, id, field, source } = item;
    if (!tables.has(table)) tables.set(table, new Map(result[table].map(row => [row._id, row])));
    const rows = tables.get(table);
    if (field) rows.get(id)[field] = source;
    else if (source === null) rows.delete(id);
    else rows.set(id, { ...source });
  }
  for (const [key, rows] of tables) {
    const ordered = [];
    for (const row of base?.[key] ?? []) if (rows.has(row._id)) {
      ordered.push(rows.get(row._id));
      rows.delete(row._id);
    }
    result[key] = ordered.concat([...rows.values()]);
  }
  return result;
}
