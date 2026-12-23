// A deleted source row is still part of the baseline. Both the picker and
// the host check eligibility; the latter always uses the committed board.
export function emptyTables(board) {
  return board.definition.tables.filter(t => !t.scan && t.fields.some(f => !f.formula) &&
    !board.data[t.key]?.length && !board.base[t.key]?.length && !Object.hasOwn(board.bindings ?? {}, t.key));
}

export function needed(table, field) {
  return table.primary === field.key || !!field.required || !!field.transitions;
}
