import { checkShape, fail, readRows } from '../../whale/data.mjs';
import { evaluateScene as calculate } from '../../whale/engine.mjs';
import { checkAction, checkValue } from './custom.mjs';
import { copyData, integer, key, list } from './guard.mjs';
import { checkEvent } from './layout.mjs';
import { forView, snapshot } from './state.mjs';

function selection({ scene, curve }, value) {
  const view = copyData(value, { nodes: 16, bytes: 4096 });
  checkShape(view, ['selectedId', 'level', 'filter', 'compareIds'], '视图状态');
  const { filter = '', compareIds } = view;
  checkValue({ type: 'filter', value: filter });
  if (view.selectedId != null) key(view.selectedId, '选中行');
  if (compareIds !== undefined) {
    list(compareIds, 0, 6, '对比行');
    for (const id of compareIds) key(id, '对比行');
    if (new Set(compareIds).size !== compareIds.length) fail('对比行不能重复');
  }
  const level = view.level ?? curve?.min ?? null;
  if (curve) integer(level, curve.min, curve.max, '等级');
  else if (level !== null) fail('场景未定义等级曲线');
  const rowIds = [], rows = [], needle = filter.toLowerCase();
  scene.rows.forEach((row, index) => {
    if (needle && !Object.values(row).some(cell => String(cell ?? '').toLowerCase().includes(needle))) return;
    rowIds.push(scene.rowIds[index]);
    rows.push(row);
  });
  const selectedId = rowIds.includes(view.selectedId) ? view.selectedId : rowIds[0] ?? null;
  const viewState = { ...view, selectedId, level, filter };
  return { viewState, rows, rowIds, stale: view.selectedId != null && selectedId !== view.selectedId };
}

function sample({ scene, curve }, ids) {
  if (!curve || !ids.length) return [];
  const series = ids.map(rowId => ({ nodeId: curve.id, rowId, key: curve.key, points: [] }));
  // At most six rows per tick. Avoid re-encoding large text cells at every
  // level. Formulas cannot refer to text; missing numeric inputs equal null.
  const numeric = scene.fields.filter(field => field.type === 'number');
  const rows = ids.map(id => {
    const raw = scene.rows[scene.rowIds.indexOf(id)];
    if (!numeric.length) return { [scene.fields.find(field => field.type === 'text').key]: null };
    return Object.fromEntries(numeric.map(({ key }) => [key, raw[key] ?? null]));
  });
  const input = { ...scene, rows, metrics: [] };
  for (let level = curve.min; level <= curve.max; level++) {
    const result = calculate(snapshot(input, level));
    result.rows.forEach((row, i) => series[i].points.push({ level, value: row[curve.key] }));
  }
  return series;
}

export function evaluateScene(scene, viewState = {}) {
  const context = forView(scene);
  const state = selection(context, viewState);
  const { selectedId, level, filter } = state.viewState;
  const { rowIds } = state;
  const { rows, metrics } = calculate(snapshot({ ...context.scene, rows: state.rows }, level));
  const selectedIndex = context.scene.rowIds.indexOf(selectedId);
  const selected = rows[rowIds.indexOf(selectedId)] ?? null;
  const compareIds = selectedId === null ? [] : [selectedId];
  for (const id of state.viewState.compareIds ?? rowIds) {
    if (compareIds.length === 6) break;
    if (id !== selectedId && rowIds.includes(id)) compareIds.push(id);
  }
  return { rows, metrics, rowIds, selected, selectedIndex, selectedId, level, filter,
    compareIds, series: sample(context, compareIds) };
}

function edit(context, state, row) {
  const { scene, columns } = context;
  const { selectedId } = state.viewState;
  if (!selectedId || state.stale) fail('请重新选择要编辑的行');
  const { rows } = readRows([row], columns);
  return { action: 'edit', id: scene.id, expectedRevision: scene.revision, rowId: selectedId, row: rows[0] };
}

function transition(context, state, action) {
  checkAction(action);
  checkValue(action);
  const { type, value } = action;
  if (type === 'edit') return { viewState: state.viewState, command: edit(context, state, { [action.key]: value }) };
  if (type === 'select' && !state.rowIds.includes(value)) fail('只能选择可见行');
  const name = type === 'select' ? 'selectedId' : type;
  const { viewState } = selection(context, { ...state.viewState, [name]: value });
  return { viewState };
}

export function resolveAction(scene, viewState, action) {
  const context = forView(scene);
  const state = selection(context, viewState);
  if (state.stale) fail('选中项已变化，请重新运行');
  return transition(context, state, copyData(action, { nodes: 5, depth: 2 }));
}

function project(context, node, viewState) {
  const { scene, programs } = context;
  const { program, references } = programs.get(node.programId);
  const { selectedId, level, filter } = viewState;
  const row = {};
  if (selectedId !== null && references.size) {
    const raw = scene.rows[scene.rowIds.indexOf(selectedId)];
    const result = calculate(snapshot({ ...scene, rows: [raw], metrics: [] }, level));
    for (const name of references) row[name] = result.rows[0][name] ?? null;
  }
  return { program, input: { selectedId, level, filter, row } };
}

export function dispatchInteraction(scene, viewState, eventData) {
  const context = forView(scene);
  const state = selection(context, viewState);
  const request = copyData(eventData, { nodes: 40, depth: 3 });
  checkShape(request, ['source', 'event', 'value'], '组件事件');
  const { source, event, value } = request;
  const node = context.nodes.get(source)?.node;
  checkEvent(node, event);
  if (event === 'submit') {
    const command = edit(context, state, value);
    if (node.keys && Object.keys(command.row).some(name => !node.keys.includes(name))) fail('补丁超出当前编辑器列范围');
    return { viewState: state.viewState, command };
  }
  let next = state.viewState;
  if (event === 'run') {
    if (value !== undefined || state.stale) fail('运行事件不能带值或复用过期选择');
  } else {
    next = transition(context, state, { type: event, value }).viewState;
  }
  if (event === 'run' || context.bindings.get(`${source}:${event}`) === 'run') {
    return { viewState: next, ...project(context, node, next) };
  }
  return { viewState: next };
}
