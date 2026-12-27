import { validateDefinition } from '../engine/index.mjs';

// A composition intentionally contains no records. A chart or a conditional
// view alone cannot reliably create the first source row. Never suggest an
// editor that bypasses a readonly source or writes to a virtual scan.
export function missingInputs(definition) {
  const covered = new Set();
  for (const v of definition.views) {
    if (!v.link && !v.visibleWhen && (v.extension === 'tool' || ['table','form','detail','board','list','text','controls'].includes(v.kind))) {
      covered.add(v.table);
    }
  }
  return definition.tables.filter(t => !covered.has(t.key) && !t.scan && !t.readonly &&
    t.fields.some(f => !f.formula) && !t.fields.some(f => !f.formula && f.readonly));
}

// Explicit designer command only. Do not call this as a side effect of
// import, compose, preview, upgrade or saving a draft.
export function addInputViews(definition) {
  const copy = validateDefinition(definition);
  const used = new Set(copy.views.map(v => v.key));
  let serial = 0;
  for (const table of missingInputs(copy)) {
    let key;
    do { key = `input${++serial}`; } while (used.has(key));
    used.add(key);
    const title = table.label.length <= 155 ? `${table.label} · 录入` : table.label;
    copy.views.push({ key, title, kind: table.singleton ? 'form' : 'table', table: table.key });
    if (copy.layout) copy.layout.items.push({view:key, span:copy.layout.columns});
  }
  return validateDefinition(copy);
}
