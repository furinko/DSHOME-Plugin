import { validateScene as validateLegacy } from '../../whale/engine.mjs';
import { byteLength, checkShape, fail, indexFields, MAX_ROWS, MIB, readRows } from '../../whale/data.mjs';
import { copyData, integer, key, list } from './guard.mjs';
import { defaultLayout, inspectLayout, patchLayout } from './layout.mjs';

const definition = ['title', 'fields', 'metrics', 'layout', 'interactions', 'custom'];
const properties = ['schemaVersion', 'id', 'revision', 'rows', 'rowIds', ...definition];
const commands = {
  create: [...definition, 'rows'], revise: ['expectedRevision', ...definition, 'patches'],
  append: ['expectedRevision', 'rows'], edit: ['expectedRevision', 'rowId', 'rowIndex', 'row'],
};

// Substitute a validated integer literal at a token boundary. This keeps the
// existing arithmetic grammar and never adds a reserved key to a user's rows.
export function snapshot({ title, fields, rows, metrics }, level) {
  if (level !== null) fields = fields.map(field => field.type !== 'formula' ? field : {
    ...field, expression: field.expression.replaceAll('$level', ` ${level}`),
  });
  return { title, fields, metrics, rows };
}

function inspect(scene) {
  checkShape(scene, properties, '场景');
  if (scene.schemaVersion !== 2) fail('只支持版本 2 的场景结构');
  const { id, revision, rows, rowIds, ...body } = scene;
  key(id, '场景标识');
  integer(revision, 1, Number.MAX_SAFE_INTEGER, '修订号');
  list(rows, 0, MAX_ROWS, '数据行');
  list(rowIds, rows.length, rows.length, '行标识');
  for (const rowId of rowIds) key(rowId, '行标识');
  if (new Set(rowIds).size !== rows.length) fail('行标识不能重复');
  const columns = indexFields(scene.fields);
  const layout = inspectLayout(scene);
  if (byteLength(JSON.stringify({ id, revision, ...body })) > 120 * 1024) fail('场景定义不能超过 120 KiB');
  if (layout.curve && byteLength(JSON.stringify(snapshot(scene, null))) > MIB) fail('场景定义与数据合计不能超过 1 MiB');
  validateLegacy({ id, revision, history: [], ...snapshot(scene, layout.curve?.min ?? null) });
  return { scene, columns, ...layout };
}

export function validateScene(scene) {
  return inspect(copyData(scene)).scene;
}

export function forView(value) {
  const scene = copyData(value);
  checkShape(scene, [...properties, 'canUndo', 'rowCount'], '场景视图');
  if (scene.canUndo !== undefined && typeof scene.canUndo !== 'boolean') fail('撤销状态无效');
  if (scene.rowCount !== undefined && scene.rowCount !== scene.rows?.length) fail('需要完整场景数据，行数不符');
  delete scene.canUndo;
  delete scene.rowCount;
  return inspect(scene);
}

function extendIds(ids, count) {
  const used = new Set(ids);
  for (let i = ids.length + 1; ids.length < count; i++) {
    const id = `r${i}`;
    if (!used.has(id)) ids.push(id);
  }
  return ids;
}

export function upgradeV1(record) {
  // v1 allows a 1 MiB current snapshot AND 2 MiB of flat history. Validate
  // every supplied entry before dropping the envelope, never silently repair it.
  const source = copyData(record, { bytes: 4 * MIB, nodes: 500000 });
  checkShape(source, ['schemaVersion', 'id', 'revision', 'title', 'fields', 'metrics', 'rows', 'history'], '旧场景');
  const { schemaVersion = 1, history = [], ...data } = source;
  if (schemaVersion !== 1) fail('不是版本 1 的场景');
  validateLegacy({ ...data, history });
  return inspect({ schemaVersion: 2, ...data, rowIds: extendIds([], data.rows.length),
    layout: defaultLayout(), interactions: [], custom: [] }).scene;
}

function revise(next, cmd) {
  const changes = definition.filter(name => Object.hasOwn(cmd, name));
  if (cmd.patches === undefined && !changes.length) fail('请提供要调整的场景定义');
  if (cmd.patches !== undefined && cmd.layout !== undefined) fail('布局补丁与整组布局不能同时提交');
  if (cmd.fields !== undefined) {
    const columns = indexFields(cmd.fields);
    for (const { key, type } of next.fields) {
      if (type === 'formula') continue;
      const field = columns.get(key);
      if (field?.key !== key || field.type !== type) fail(`不可删除或改变原始列 ${key} 的类型`);
    }
  }
  for (const name of changes) next[name] = cmd[name];
  if (cmd.patches !== undefined) next.layout = patchLayout(next.layout, cmd.patches);
}

export function applyCommand(previous, command) {
  const cmd = copyData(command);
  if (typeof cmd?.action !== 'string' || !Object.hasOwn(commands, cmd.action)) fail('未知场景操作');
  const { action, id } = cmd;
  checkShape(cmd, ['action', 'id', ...commands[action]], '操作命令');
  key(id, '场景标识');
  if (action === 'create') {
    if (previous !== null) fail('该场景已存在，不能覆盖');
    const { title, fields, rows = [], metrics = [], layout = defaultLayout(), interactions = [], custom = [] } = cmd;
    list(rows, 0, MAX_ROWS, '数据行');
    return inspect({ schemaVersion: 2, id, revision: 1, title, fields, metrics, rows,
      rowIds: extendIds([], rows.length), layout, interactions, custom }).scene;
  }
  if (!previous) fail('场景不存在');
  const next = validateScene(previous);
  if (next.id !== id) fail('场景标识不匹配');
  if (next.revision !== cmd.expectedRevision) fail('场景版本冲突，请刷新后重试');
  if (!Number.isSafeInteger(++next.revision)) fail('修订号已达上限');
  if (action === 'revise') revise(next, cmd);
  else if (action === 'append') {
    list(cmd.rows, 1, MAX_ROWS - next.rows.length, '追加数据');
    next.rows.push(...cmd.rows);
    extendIds(next.rowIds, next.rows.length);
  } else {
    const index = cmd.rowId === undefined ? cmd.rowIndex : next.rowIds.indexOf(cmd.rowId);
    integer(index, 0, next.rows.length - 1, '编辑行号');
    if (cmd.rowIndex !== undefined && cmd.rowIndex !== index) fail('行标识与编辑行号不匹配');
    const { rows } = readRows([cmd.row], indexFields(next.fields));
    next.rows[index] = { ...next.rows[index], ...rows[0] };
  }
  return inspect(next).scene;
}
