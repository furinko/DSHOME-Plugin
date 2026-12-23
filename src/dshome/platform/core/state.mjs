import { validateApp } from '../apps/index.mjs';
import { assertData } from './data.mjs';
import { checkPartitions, storageShape } from './schema.mjs';
import { check, fields, object } from './model.mjs';

export function emptyState() {
  return { schema: 1, revision: 0, boards: [], spaces: [], open: [], active: null, prefs: {} };
}

export function binding(value) {
  check(value === null || (typeof value === 'string' && value.length <= 512 && value.trim() === value &&
    !/[\u0000-\u001f\u007f]/.test(value)), '项目标识无效');
}

function unique(items, key) {
  check(Array.isArray(items));
  const map = new Map(items.map(item => [item[key], item]));
  check(map.size === items.length, '标识重复');
  return map;
}

function validApp(app) {
  const clean = validateApp(app);
  // Persisted definitions are the canonical output, never unreviewed fields.
  check(JSON.stringify(clean) === JSON.stringify(app), '应用定义不规范');
}

export function validateState(state) {
  assertData(state, 16 * 1024 * 1024);
  fields(state, ['schema', 'revision', 'boards', 'spaces', 'open', 'active', 'prefs']);
  check(state.schema === 1 && Number.isSafeInteger(state.revision) && state.revision >= 0, '工作台状态版本无效');
  const tick = n => Number.isSafeInteger(n) && n > 0 && n <= state.revision;
  object(state.prefs);
  const spaces = unique(state.spaces, 'id');
  const boards = unique(state.boards, 'id');
  const ids = new Set();
  for (const space of state.spaces) {
    fields(space, ['id', 'name', 'boardId', 'project', 'epoch']);
    const root = boards.get(space.boardId);
    check(typeof space.id === 'string' && /^s[1-9]\d*$/.test(space.id) && tick(Number(space.id.slice(1))) &&
      tick(space.epoch) && root && root.spaceId === space.id && root.name === space.name);
    binding(space.project);
  }
  for (const board of state.boards) {
    fields(board, ['id', 'name', 'app', 'spaceId', 'project', 'archived', 'favorite', 'version', 'history', 'instances', 'retired', 'prefs', 'epoch']);
    check(typeof board.id === 'string' && /^b[1-9]\d*$/.test(board.id) && tick(Number(board.id.slice(1))) && tick(board.epoch));
    check(board.spaceId === null || spaces.has(board.spaceId));
    check(typeof board.archived === 'boolean' && typeof board.favorite === 'boolean' && board.name === board.app.name);
    binding(board.project);
    object(board.prefs);
    validApp(board.app);
    check(Array.isArray(board.history) && board.version === board.history.length + 1 && tick(board.version));
    check(Array.isArray(board.instances) && Array.isArray(board.retired) && board.instances.length === board.app.modules.length);
    const instances = new Map();
    for (const item of [...board.instances, ...board.retired]) {
      fields(item, ['id', 'key', 'kind', 'epoch', 'project', 'partitions']);
      check(typeof item.id === 'string' && /^m[1-9]\d*_\d+$/.test(item.id) && !ids.has(item.id) && tick(item.epoch));
      ids.add(item.id);
      instances.set(item.id, item);
      binding(item.project);
      unique(item.partitions, 'project');
      for (const part of item.partitions) {
        fields(part, ['project', 'revision', 'data']);
        binding(part.project);
        check(part.project !== null && tick(part.revision));
      }
    }
    const referenced = new Map();
    function match(module, item) {
      check(item && item.key === module.key && item.kind === module.kind, '模块实例引用失效');
      const shape = storageShape(module);
      if (referenced.has(item.id)) check(referenced.get(item.id) === shape, '历史版本混用了不兼容的模块实例');
      else {
        checkPartitions(module, item.partitions);
        referenced.set(item.id, shape);
      }
    }
    board.app.modules.forEach((module, i) => match(module, board.instances[i]));
    board.history.forEach((entry, i) => {
      fields(entry, ['version', 'app', 'instanceIds']);
      validApp(entry.app);
      check(entry.version === i + 1 && Array.isArray(entry.instanceIds) && entry.instanceIds.length === entry.app.modules.length);
      entry.app.modules.forEach((module, j) => match(module, instances.get(entry.instanceIds[j])));
    });
    check(instances.size === referenced.size, '历史实例未被引用');
  }
  check(Array.isArray(state.open) && new Set(state.open).size === state.open.length);
  for (const id of state.open) check(boards.get(id)?.archived === false, '打开列表包含已归档或不存在的台');
  check(state.active === null || state.open.includes(state.active), '当前台未打开');
  return state;
}
