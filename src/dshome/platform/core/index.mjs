import { composeApp, validateApp } from '../apps/index.mjs';
import { updateCollection } from '../apps/collection.mjs';
import { canReuse } from './schema.mjs';
import { assertData } from './data.mjs';
import { binding, validateState } from './state.mjs';
import { boardOf, check, fields, instanceOf, object, readModule, spaceOf } from './model.mjs';

export { assertData } from './data.mjs';
export { previewRevision } from './schema.mjs';
export { emptyState, validateState } from './state.mjs';
export { assistantStamp, readBoard, readModule, readSource } from './model.mjs';

function focus(state, board) {
  check(!board.archived, '请先恢复已归档的工作台');
  if (!state.open.includes(board.id)) state.open.push(board.id);
  state.active = board.id;
  const recent = Array.isArray(state.prefs.recent) ? state.prefs.recent : [];
  const ids = new Set(state.boards.map(item => item.id));
  state.prefs.recent = [...new Set([board.id, ...recent.filter(id => ids.has(id))])].slice(0, 20);
}

function close(state, board) {
  check(state.open.includes(board.id), '工作台未打开');
  state.open.splice(state.open.indexOf(board.id), 1);
  if (state.active === board.id) state.active = state.open.at(-1) ?? null;
  board.epoch = state.revision;
  for (const item of board.instances) item.epoch = state.revision;
}

function fresh(module, epoch, index) {
  return { id: `m${epoch}_${index}`, key: module.key, kind: module.kind, epoch, project: null, partitions: [] };
}

function create(state, input, { type, spaceId = null, project = null }) {
  const app = validateApp(input);
  const epoch = state.revision;
  const id = `b${epoch}`;
  if (type === 'createSpace') {
    spaceId = `s${epoch}`;
    state.spaces.push({ id: spaceId, name: app.name, boardId: id, project, epoch });
    project = null;
  } else if (spaceId !== null) spaceOf(state, spaceId);
  const board = {
    id, name: app.name, app, spaceId, project, epoch, archived: false, favorite: false,
    version: 1, history: [], prefs: {}, retired: [],
    instances: app.modules.map((module, i) => fresh(module, epoch, i)),
  };
  state.boards.push(board);
  focus(state, board);
}

function revise(state, board, input, snapshot) {
  const app = validateApp(input);
  const all = new Map([...board.instances, ...board.retired].map(item => [item.id, item]));
  board.history.push({ version: board.version, app: board.app, instanceIds: board.instances.map(item => item.id) });
  // Ordinary edits preserve only compatible live instances. A rollback, in contrast,
  // must select the actual incarnation recorded in that historical version.
  board.instances = app.modules.map((module, i) => {
    const item = snapshot ? all.get(snapshot.instanceIds[i]) :
      board.instances.find((_, index) => canReuse(board.app.modules[index], module));
    if (!item) return fresh(module, state.revision, i);
    all.delete(item.id);
    item.epoch = state.revision;
    return item;
  });
  board.retired = [...all.values()];
  board.app = app;
  board.name = app.name;
  board.version++;
  board.epoch = state.revision;
  const root = state.spaces.find(space => space.boardId === board.id);
  if (root) root.name = app.name;
}

function bind(state, command) {
  binding(command.project);
  function bindBoard(board) {
    board.epoch = state.revision;
    for (const item of board.instances) if (item.project === null) item.epoch = state.revision;
  }
  if (Object.hasOwn(command, 'spaceId')) {
    fields(command, ['type', 'spaceId', 'project']);
    const space = spaceOf(state, command.spaceId);
    space.project = command.project;
    space.epoch = state.revision;
    for (const board of state.boards) if (board.spaceId === space.id && board.project === null) bindBoard(board);
  } else {
    fields(command, ['type', 'boardId', 'project'], ['key']);
    const board = boardOf(state, command.boardId);
    if (Object.hasOwn(command, 'key')) {
      const item = instanceOf(board, command.key);
      item.project = command.project;
      item.epoch = state.revision;
    } else {
      board.project = command.project;
      bindBoard(board);
    }
  }
}

function current(ok) {
  if (!ok) throw Object.assign(Error('现场已变更，请重新读取后确认编辑'), { code: 'STALE' });
}

function write(state, command) {
  const { boardId, key, instanceId, project, epoch, revision, via } = command;
  const board = boardOf(state, boardId);
  current(state.open.includes(boardId) && board.instances.some(item => item.key === key));
  const view = readModule(state, boardId, key);
  current(instanceId === view.instanceId && project === view.project && epoch === view.epoch && revision === view.revision);
  if (via) {
    fields(via, ['key', 'instanceId', 'epoch']);
    const editor = board.app.modules.find(module => module.key === via.key);
    current(editor?.kind === 'editor' && editor.config?.source === key);
    const owner = readModule(state, boardId, via.key);
    current(owner.project === project && owner.instanceId === via.instanceId && owner.epoch === via.epoch);
  } else check(!Object.hasOwn(command, 'via'));
  const item = instanceOf(board, key);
  const module = board.app.modules.find(entry => entry.key === key);
  check(!module.config?.source, '请编辑关联模块的数据来源');
  check((item.kind === 'collection') === (command.type === 'collection'), '记录集只能使用专用命令');
  const data = item.kind === 'collection' ? updateCollection(module.config, view.data, command.command) : command.data;
  const part = item.partitions.find(entry => entry.project === project);
  if (part) {
    part.revision++;
    part.data = data;
  } else item.partitions.push({ project, revision: 1, data });
}

function reduce(state, c) {
  object(c);
  const expect = (required, optional) => fields(c, ['type', ...required], optional);
  const board = () => boardOf(state, c.boardId);
  switch (c.type) {
    case 'create':
    case 'createSpace':
      expect(['app'], c.type === 'create' ? ['spaceId', 'project'] : ['project']);
      return create(state, c.app, c);
    case 'copy': {
      expect(['boardId'], ['name', 'spaceId']);
      const app = board().app;
      return create(state, Object.hasOwn(c, 'name') ? { ...app, name: c.name } : app, c);
    }
    case 'saveAs':
      expect(['boardId', 'app'], ['spaceId']);
      board();
      return create(state, c.app, c);
    case 'compose': {
      expect(['name', 'selections'], ['spaceId']);
      check(Array.isArray(c.selections) && c.selections.length > 0 && c.selections.length <= 32);
      const selections = c.selections.map(entry => {
        fields(entry, ['boardId'], ['keys']);
        const app = boardOf(state, entry.boardId).app;
        return Object.hasOwn(entry, 'keys') ? { app, keys: entry.keys } : { app };
      });
      return create(state, composeApp(c.name, selections), c);
    }
    case 'revise':
      expect(['boardId', 'app']);
      return revise(state, board(), c.app);
    case 'rename':
      expect(['boardId', 'name']);
      return revise(state, board(), { ...board().app, name: c.name });
    case 'rollback': {
      expect(['boardId', 'version']);
      const entry = board().history.find(item => item.version === c.version);
      check(entry, '找不到指定历史版本');
      return revise(state, board(), entry.app, entry);
    }
    case 'favorite':
    case 'archive': {
      expect(['boardId', 'value']);
      check(typeof c.value === 'boolean');
      const target = board();
      if (c.type === 'favorite') target.favorite = c.value;
      else {
        if (c.value && state.open.includes(target.id)) close(state, target);
        target.archived = c.value;
      }
      return;
    }
    case 'open':
    case 'close':
      expect(['boardId']);
      return c.type === 'open' ? focus(state, board()) : close(state, board());
    case 'home':
      expect([]);
      state.active = null;
      return;
    case 'prefs':
      expect(['prefs'], ['boardId']);
      object(c.prefs);
      Object.assign(Object.hasOwn(c, 'boardId') ? board().prefs : state.prefs, c.prefs);
      return;
    case 'bind':
      return bind(state, c);
    case 'write':
      expect(['boardId', 'key', 'instanceId', 'project', 'epoch', 'revision', 'data'], ['via']);
      return write(state, c);
    case 'collection':
      expect(['boardId', 'key', 'instanceId', 'project', 'epoch', 'revision', 'command']);
      return write(state, c);
    default:
      throw Error('未知工作台命令');
  }
}

export function applyCommand(state, command) {
  assertData(command, 1024 * 1024);
  const next = structuredClone(validateState(state));
  next.revision++;
  reduce(next, structuredClone(command));
  return validateState(next);
}
