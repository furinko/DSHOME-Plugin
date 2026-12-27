import { assertData } from '../../core/data.mjs';
import { ENGINE_LIMITS, formulaTables, renameFormulaTables, validateDefinition } from '../engine/index.mjs';
import { remapCanvas } from '../canvas/index.mjs';

// The first declared view determines a table's fallback row. Losing a sort
// or linked parent (including an ancestor) silently changes what its children
// display. Require an explicit pick rather than appending unrequested cards.
function requireSelectionChain(original, views) {
  const sources = new Set(views.map(view => view.table));
  for (const view of views) if (view.link) sources.add(view.link.table);
  const missing = [];
  for (const table of sources) {
    const before = original.find(v => v.table === table);
    const after = views.find(v => v.table === table);
    if (before?.link) sources.add(before.link.table);
    if (before && before !== after && (before.sort || before.link || after?.sort || after?.link)) {
      missing.push(`「${before.title}」(${before.key})`);
    }
  }
  if (missing.length) throw Error(`为保留原排序与联动选择，请同时勾选主视图：${missing.join('、')}`);
}

// Resolve the complete dependency graph within a selection BEFORE combining.
// Another board with matching names cannot satisfy a broken reference. Keep
// whole tables (fields/keys are table-local) and just the requested views.
function selection(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['definition', 'keys'].includes(k))) {
    throw Error('组合时只接受定义和视图键');
  }
  const d = validateDefinition(input.definition);
  if (d.operations?.length || d.triggers?.length || d.views.some(view => view.operations?.length) || d.extensions?.some(ext => ext.key === 'operations')) {
    throw Error('组合暂不支持含 AI 作业或触发器（operations/triggers）的定义；请另存或导出该工作台');
  }
  if (d.execution !== undefined || d.extensions?.some(ext => ext.key === 'execution')) {
    throw Error('组合暂不支持含受控任务（execution）的定义；请另存或导出该工作台');
  }
  if (d.playbook !== undefined || d.extensions?.some(ext => ext.key === 'playbook')) {
    throw Error('组合暂不支持含阶段流程（playbook）的定义；请另存或导出该工作台');
  }
  const all = input.keys === undefined;
  const index = new Map(d.views.map(view => [view.key, view]));
  const keys = all ? d.views.map(view => view.key) : input.keys;
  if (!Array.isArray(keys) || !keys.length || keys.length > index.size || new Set(keys).size !== keys.length ||
      keys.some(k => !index.has(k))) throw Error('请选择存在且不重复的视图');
  const views = d.views.filter(view => keys.includes(view.key));
  if (!all) requireSelectionChain(d.views, views);
  const actionKeys = new Set(views.flatMap(view => view.actions ?? []));
  const actions = (d.actions ?? []).filter(a => all || actionKeys.has(a.key));
  const tables = new Map(d.tables.map(t => [t.key, t]));
  const needed = new Set(all ? tables.keys() : []);
  const track = expression => {
    if (expression !== undefined) for (const table of formulaTables(expression)) needed.add(table);
  };
  for (const view of views) {
    needed.add(view.table);
    if (view.link) needed.add(view.link.table);
    track(view.visibleWhen);
  }
  for (const action of actions) {
    needed.add(action.table);
    track(action.when);
    for (const effect of action.effects) track(effect.formula);
  }
  // Set iterators also visit entries appended in the loop, terminating even
  // when different columns on two tables depend on each other.
  for (const key of needed) {
    if (!tables.has(key)) throw Error('缺少依赖表');
    for (const field of tables.get(key).fields) track(field.formula);
  }
  const extensions = (d.extensions ?? []).filter(e => all || views.some(v => v.extension === e.key));
  const items = d.layout?.items.filter(item => keys.includes(item.view)) ?? views.map(v => ({ view: v.key, span: 1 }));
  return { views, actions, tables: d.tables.filter(t => needed.has(t.key)), extensions, items, columns: d.layout?.columns ?? 1 };
}

function mapping(items, prefix, offset) {
  return Object.fromEntries(items.map(({ key }, i) => [key, `${prefix}${offset + i + 1}`]));
}

export function composeDefinitions(name, selections) {
  if (typeof name !== 'string' || !Array.isArray(selections) || !selections.length || selections.length > ENGINE_LIMITS.views) {
    throw Error('请提供名称并选择工作台');
  }
  assertData(selections, ENGINE_LIMITS.definitionBytes * 2 * ENGINE_LIMITS.views);
  const tables = [], views = [], actions = [], items = [], extensions = new Map();
  let columns = 1;
  for (const pick of selections) {
    const part = selection(pick);
    const t = mapping(part.tables, 't', tables.length);
    const v = mapping(part.views, 'v', views.length);
    const a = mapping(part.actions, 'a', actions.length);
    const rename = formula => renameFormulaTables(formula, t);
    for (const source of part.tables) {
      const fields = source.fields.map(field => field.formula === undefined ? field : { ...field, formula: rename(field.formula) });
      tables.push({ ...source, key: t[source.key], fields });
    }
    for (const source of part.views) {
      const view = { ...source, key: v[source.key], table: t[source.table] };
      if (source.actions) view.actions = source.actions.map(key => a[key]);
      if (source.visibleWhen !== undefined) view.visibleWhen = rename(source.visibleWhen);
      if (source.link) view.link = { ...source.link, table: t[source.link.table] };
      if (source.extension === 'canvas') view.config = remapCanvas(source.config, { action: key => a[key] });
      // A tool only sees field names and selected rows of its remapped table.
      else if (source.extension !== 'tool' && source.config !== undefined) throw Error('扩展未提供组合映射规则');
      views.push(view);
    }
    for (const source of part.actions) {
      const effects = source.effects.map(effect => ({ ...effect, formula: rename(effect.formula) }));
      const action = { ...source, key: a[source.key], table: t[source.table], effects };
      if (source.when !== undefined) action.when = rename(source.when);
      actions.push(action);
    }
    for (const ext of part.extensions) {
      if (extensions.has(ext.key) && extensions.get(ext.key).version !== ext.version) throw Error('扩展版本冲突');
      extensions.set(ext.key, ext);
    }
    columns = Math.max(columns, part.columns);
    for (const item of part.items) items.push({ view: v[item.view], fraction: item.span / part.columns });
    if (tables.length > ENGINE_LIMITS.tables || views.length > ENGINE_LIMITS.views || actions.length > ENGINE_LIMITS.actions) {
      throw Error('组合定义超过引擎容量，请减少选择');
    }
  }
  const layout = { columns, items: items.map(({view, fraction}) => ({ view, span: Math.max(1, Math.round(fraction * columns)) })) };
  return validateDefinition({ version: 3, name, tables, views, layout,
    ...(actions.length ? { actions } : {}), ...(extensions.size ? { extensions: [...extensions.values()] } : {}) });
}
