import { assertData } from './data.mjs';

export function check(condition, message = '工作台字段或引用无效') {
  if (!condition) throw Error(message);
}

export function object(value) {
  check(value !== null && typeof value === 'object' && !Array.isArray(value), '需要对象');
}

// assertData has already ruled out symbols, accessors and inherited data.
export function fields(value, required, optional = []) {
  object(value);
  check(required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key)), '字段缺失或包含未知字段');
}

export function boardOf(state, id) {
  const board = state.boards.find(item => item.id === id);
  check(board, '工作台已不存在');
  return board;
}

export function spaceOf(state, id) {
  const space = state.spaces.find(item => item.id === id);
  check(space, '空间已不存在');
  return space;
}

// The single authority for effective archival: a board is archived when it is
// flagged itself or when its owning space is archived. A missing space fails
// closed, but validated states never contain that case.
export function isArchived(state, board) {
  if (!board) return true;
  if (board.archived === true) return true;
  if (board.spaceId === null || board.spaceId === undefined) return false;
  const space = state?.spaces?.find(item => item.id === board.spaceId);
  return space ? space.archived === true : true;
}

export function instanceOf(board, key) {
  const instance = board.instances.find(item => item.key === key);
  check(instance, '模块已不存在');
  return instance;
}

export function readBoard(state, boardId) {
  const { project, spaceId, epoch, version } = boardOf(state, boardId);
  // Resolve even overridden bindings fail-closed if the space is missing.
  const inherited = spaceId === null ? null : spaceOf(state, spaceId).project;
  return { project: project ?? inherited ?? '', epoch, version };
}

export function readModule(state, boardId, key) {
  const instance = instanceOf(boardOf(state, boardId), key);
  const inherited = readBoard(state, boardId).project;
  const project = instance.project ?? inherited;
  const partition = instance.partitions.find(item => item.project === project);
  return {
    instanceId: instance.id, project, epoch: instance.epoch,
    revision: partition?.revision ?? 0, data: partition?.data ?? null,
  };
}

export function readSource(state, boardId, key) {
  const source = boardOf(state, boardId).app.modules.find(item => item.key === key)?.config?.source;
  check(source, '模块未配置数据来源');
  const view = readModule(state, boardId, source);
  check(view.project === readModule(state, boardId, key).project, '模块与数据来源的项目不一致');
  return view;
}

// A stamp proves freshness, never authority. The AI host checks its own
// revocable in-memory permission before issuing or accepting a request.
export function assistantStamp(state, endpoint) {
  assertData(endpoint, 4096);
  fields(endpoint, ['boardId'], ['key']);
  const { boardId, key } = endpoint;
  const board = boardOf(state, boardId);
  check(state.open.includes(boardId) && !isArchived(state, board), '工作台未打开');
  const view = key === undefined ? readBoard(state, boardId) : readModule(state, boardId, key);
  const stamp = [boardId, board.version, key ?? null, view.project, view.epoch];
  const source = board.app.modules.find(item => item.key === key)?.config?.source;
  for (const item of board.instances) {
    if (key !== undefined && item.key !== key && item.key !== source) continue;
    const current = readModule(state, boardId, item.key);
    if (current.project === view.project) stamp.push([item.id, current.epoch, current.revision]);
  }
  return JSON.stringify(stamp);
}
