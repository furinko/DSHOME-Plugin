import { defaultCanvas } from '../canvas/index.mjs';

// Structural edits are immutable and lossless outside the explicitly edited property.
// Keys never follow display names: references in formulas, data and source maps remain stable.
export const language = locale => /^en\b/i.test(locale) ? (_, en) => en : zh => zh;
export const find = (items, key) => items?.find(item => item.key === key);
export const patch = (object, values) => {
  const next = { ...object, ...values };
  for (const key of Object.keys(values)) if (values[key] === undefined) delete next[key];
  return next;
};
export const change = (items, index, values) => items.map((item, i) => i === index ? patch(item, values) : item);
export const move = (items, index, delta) => {
  if (index < 0 || index >= items.length || index + delta < 0 || index + delta >= items.length) return items;
  const next = items.slice();
  next.splice(index + delta, 0, ...next.splice(index, 1));
  return next;
};
export const without = (items, index) => items.filter((_, i) => index !== i);
export const optional = items => items.length ? items : undefined;
export function freshKey(items, prefix, prop = 'key') {
  const keys = new Set(items.map(item => item[prop]));
  let n = items.length + 1;
  while (keys.has(prefix + n)) n++;
  return prefix + n;
}
export function newField(table, t, type = 'text') {
  const key = freshKey(table.fields, 'f');
  return { key, label: t('字段 ', 'Field ') + key.slice(1), type };
}
export function seedRecord(table, records) {
  if (table.readonly || table.scan || (table.singleton && records.length)) return null;
  const row = { _id: freshKey(records, 'row', '_id') };
  for (const field of table.fields) if (field.formula === undefined && field.default !== undefined) row[field.key] = field.default;
  return row;
}
export function newTable(def, t, mode = 'records') {
  const key = freshKey(def.tables, 't');
  if (mode === 'scan') return {
    key, label: t('参数扫描 ', 'Sweep ') + key.slice(1), fields: [{ key: 'x', label: t('变量', 'Variable'), type: 'number' }],
    scan: { field: 'x', min: 0, max: 10, step: 1 },
  };
  const single = mode === 'singleton';
  return { key, label: (single ? t('参数组 ', 'Parameters ') : t('数据表 ', 'Table ')) + key.slice(1),
    ...(single ? { singleton: true } : {}), fields: [{ key: 'f1', label: single ? t('参数', 'Parameter') : t('名称', 'Name'), type: single ? 'number' : 'text' }] };
}
export function emptyDefinition(locale = 'zh-CN') {
  const t = language(locale);
  const table = newTable({ tables: [] }, t);
  return { version: 3, name: t('未命名工作台', 'Untitled workbench'), tables: [table],
    views: [{ key: 'v1', table: table.key, title: table.label, kind: 'table' }] };
}
export function setType(field, type, t) {
  if (type === field.type) return field;
  const base = patch(field, { type, unit: undefined, precision: undefined, min: undefined, max: undefined, step: undefined,
    options: undefined, default: undefined, transitions: undefined });
  if (type === 'enum') base.options = [t('待处理', 'Pending'), t('完成', 'Done')];
  return base;
}
export function renameOption(field, index, value) {
  const old = field.options[index];
  const next = { options: field.options.map((item, i) => index === i ? value : item) };
  if (field.default === old) next.default = value;
  if (field.transitions) next.transitions = field.transitions.map(pair => pair.map(x => x === old ? value : x));
  return next;
}
export function addView(def, table) {
  const view = { key: freshKey(def.views, 'v'), kind: table.singleton ? 'controls' : 'table', table: table.key, title: table.label };
  const next = { ...def, views: [...def.views, view] };
  if (def.layout) next.layout = { ...def.layout, items: [...def.layout.items, { view: view.key, span: def.layout.columns }] };
  return next;
}
export function removeView(def, index) {
  const next = { ...def, views: without(def.views, index) };
  if (def.layout) next.layout = { ...def.layout, items: def.layout.items.filter(item => item.view !== def.views[index].key) };
  return syncViewExtensions(next);
}
export function removeAction(def, index) {
  const key = def.actions[index].key;
  const views = def.views.map(view => {
    if (!view.actions?.includes(key)) return view;
    const next = patch(view, { actions: optional(view.actions.filter(k => k !== key)) });
    if (view.extension === 'canvas') next.config = { ...view.config, marks: view.config.marks.map(mark =>
      mark.action === key ? patch(mark, { action: undefined }) : mark) };
    return next;
  });
  return patch(def, { actions: optional(without(def.actions, index)), views });
}
export function layoutOf(def) {
  return def.layout ?? { columns: 2, items: def.views.map(view => ({ view: view.key, span: 1 })) };
}
export function resize(layout, columns) {
  return { ...layout, columns, items: layout.items.map(item => ({ ...item, span: Math.min(item.span, columns) })) };
}
function defaultTool(t) {
  return {
    initial: { size: 10 },
    program: `const total = state.total ?? rows.length;
return [
  { type: "number", key: "total", label: "${t('数量', 'Quantity')}", min: 0, step: 1, placeholder: "${t('留空按当前行数', 'Blank uses row count')}" },
  { type: "number", key: "size", label: "${t('每批数量', 'Batch size')}", min: 1, step: 1 },
  { type: "metric", key: "batches", label: "${t('所需批次', 'Batches needed')}", value: state.size ? Math.ceil(total / state.size) : null }
];`,
  };
}
const viewExtensions = ['canvas', 'tool'];
export function viewKind(view, kind, table, t = language('zh')) {
  const base = patch(view, { kind, x: undefined, series: undefined, group: undefined, config: undefined, extension: undefined });
  if (kind === 'chart') {
    const numeric = table.fields.filter(f => f.type === 'number');
    base.x = table.fields[0].key;
    base.series = [{ field: (numeric.find(f => f.key !== base.x) ?? numeric[0])?.key ?? '' }];
  } else if (kind === 'board') base.group = table.fields.find(f => f.type === 'enum')?.key ?? '';
  else if (viewExtensions.includes(kind)) {
    base.kind = 'extension';
    base.extension = kind;
    base.config = kind === 'canvas' ? defaultCanvas(table) : view.extension === 'tool' ? view.config : defaultTool(t);
  }
  return base;
}
export function syncViewExtensions(def) {
  const used = new Set(def.views.map(view => view.extension));
  const extensions = (def.extensions ?? []).filter(({ key }) => !viewExtensions.includes(key) || used.has(key));
  for (const key of viewExtensions) if (used.has(key) && !find(extensions, key)) extensions.push({ key, version: 1 });
  return patch(def, { extensions: optional(extensions) });
}
export function relationFormula({ op, table, target, field, local }) {
  const value = `${table}.${field}`;
  const match = `${table}.${target}`;
  if (op === 'lookup') return `lookup(${match}, ${local}, ${value})`;
  return target && local ? `${op}(${value}, ${match}, ${local})` : `${op}(${value})`;
}
