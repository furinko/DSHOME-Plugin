import { composeApp, validateApp } from '../apps/index.mjs';
import { updateCollection } from '../apps/collection.mjs';
import { canReuse } from './schema.mjs';
import { assertData } from './data.mjs';
import { binding, validateState } from './state.mjs';
import { boardOf, check, fields, instanceOf, isArchived, object, readModule, spaceOf } from './model.mjs';

export { assertData } from './data.mjs';
export { previewRevision } from './schema.mjs';
export { emptyState, validateState } from './state.mjs';
export { assistantStamp, isArchived, readBoard, readModule, readSource } from './model.mjs';

function focus(state, board) {
  check(!isArchived(state, board), '请先恢复已归档的工作台');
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
  } else if (spaceId !== null) {
    const space = spaceOf(state, spaceId);
    check(!space.archived, '请先恢复空间后再添加工作台');
  }
  const board = {
    id, name: app.name, app, spaceId, project, epoch, archived: false, favorite: false,
    version: 1, history: [], prefs: {}, retired: [],
    instances: app.modules.map((module, i) => fresh(module, epoch, i)),
  };
  state.boards.push(board);
  focus(state, board);
}

// A module that became active again (through rollback or a new same-key
// definition) is no longer on the archive shelf. The archived incarnation is
// still kept by history/retired; the shelf never holds a duplicate entry.
function reconcileArchive(board) {
  if (!Array.isArray(board.moduleArchive)) return;
  const active = new Set(board.app.modules.map(module => module.key));
  board.moduleArchive = board.moduleArchive.filter(entry => !active.has(entry.key));
}

function revise(state, board, input, snapshot) {
  check(!isArchived(state, board), '请先恢复已归档的工作台');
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
  reconcileArchive(board);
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
    check(!space.archived, '请先恢复已归档的工作空间');
    space.project = command.project;
    space.epoch = state.revision;
    for (const board of state.boards) if (board.spaceId === space.id && board.project === null) bindBoard(board);
  } else {
    fields(command, ['type', 'boardId', 'project'], ['key']);
    const board = boardOf(state, command.boardId);
    check(!isArchived(state, board), '请先恢复已归档的工作台');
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

function archiveBoard(state, command) {
  const target = boardOf(state, command.boardId);
  const space = target.spaceId === null ? null : state.spaces.find(item => item.id === target.spaceId);
  check(!space?.archived, '请先恢复或删除整个工作空间');
  if (command.value) {
    // Repeating the same value is a successful no-op: never close twice or
    // advance epochs again.
    if (target.archived === true) return;
    if (state.open.includes(target.id)) close(state, target);
    target.archived = true;
  } else if (target.archived !== false) target.archived = false;
}

function archiveSpace(state, command) {
  const space = spaceOf(state, command.spaceId);
  if (command.value) {
    if (space.archived === true) return;
    // Close open members while the space is still active. Members keep their
    // own archived flag untouched.
    for (const id of [...state.open]) {
      const board = state.boards.find(item => item.id === id);
      if (board && board.spaceId === space.id) close(state, board);
    }
    space.archived = true;
  } else if (space.archived !== false) space.archived = false;
}

function archiveModule(state, command) {
  const { boardId, key, value } = command;
  const board = boardOf(state, boardId);
  check(!isArchived(state, board), '请先恢复已归档的工作台');
  check(typeof key === 'string', '模块不存在或未归档');
  const index = board.app.modules.findIndex(module => module.key === key);
  if (index >= 0) {
    if (!value) return;
    check(board.app.modules.length > 1, '至少保留一个模块；归档整个工作台请归档工作台');
    check(!board.app.modules.some(module => module.key !== key && module.config?.source === key),
      '仍被其他模块引用，请先解除关联或移除引用模块。');
    const definition = structuredClone(board.app.modules[index]);
    const instance = board.instances[index];
    // Same semantics as revise: the old definition and its instance enter
    // history/retired; all other modules keep their instances and data.
    revise(state, board, { ...board.app, modules: board.app.modules.filter((_, i) => i !== index) });
    board.moduleArchive = [...(Array.isArray(board.moduleArchive) ? board.moduleArchive : []),
      { key, module: definition, index, instanceId: instance.id }];
    return;
  }
  const entries = Array.isArray(board.moduleArchive) ? board.moduleArchive : [];
  const at = entries.findIndex(entry => entry.key === key);
  if (value) {
    check(at >= 0, '模块不存在或未归档');
    return;
  }
  check(at >= 0, '模块不存在或未归档');
  const entry = entries[at];
  check(board.app.modules.length < 32, '最多支持 32 个模块，请先移除其他模块后再恢复');
  if (entry.module.config?.source) {
    const source = board.app.modules.find(module => module.key === entry.module.config.source);
    const kind = entry.module.kind === 'editor' ? 'chapters' : 'params';
    check(source && source.kind === kind, `请先恢复来源模块 ${entry.module.config.source}`);
  }
  const position = Math.min(entry.index, board.app.modules.length);
  const modules = [...board.app.modules];
  modules.splice(position, 0, entry.module);
  const app = validateApp({ ...board.app, modules });
  const retired = board.retired.find(item => item.id === entry.instanceId);
  check(retired && retired.key === key && retired.kind === entry.module.kind, '归档模块实例已失效');
  board.history.push({ version: board.version, app: board.app, instanceIds: board.instances.map(item => item.id) });
  const instances = [...board.instances];
  instances.splice(position, 0, retired);
  retired.epoch = state.revision;
  board.instances = instances;
  board.retired = board.retired.filter(item => item !== retired);
  board.app = app;
  board.name = app.name;
  board.version++;
  board.epoch = state.revision;
  board.moduleArchive = entries.filter((_, i) => i !== at);
  const root = state.spaces.find(space => space.boardId === board.id);
  if (root) root.name = app.name;
}

function removeBoards(state, ids) {
  if (!ids.size) return;
  state.open = state.open.filter(id => !ids.has(id));
  if (state.active !== null && ids.has(state.active)) state.active = state.open.at(-1) ?? null;
  if (Array.isArray(state.prefs.recent)) state.prefs.recent = state.prefs.recent.filter(id => !ids.has(id));
}

function purgeModule(state, board, key) {
  const currentIndex = board.app.modules.findIndex(module => module.key === key);
  const entries = Array.isArray(board.moduleArchive) ? board.moduleArchive : [];
  const archivedIndex = entries.findIndex(entry => entry.key === key);
  check(currentIndex >= 0 || archivedIndex >= 0, '模块不存在');
  if (currentIndex >= 0) check(board.app.modules.length > 1, '至少保留一个模块；请直接彻底删除整个工作台');
  // Any surviving reference (current layout, any historical version, or
  // another archived module) would make the rewritten history invalid. Refuse
  // atomically and tell the user which modules to archive or purge first.
  const dependents = new Set();
  const collect = app => {
    for (const module of app.modules) {
      if (module.key !== key && module.config?.source === key) dependents.add(`${module.title} (${module.key})`);
    }
  };
  collect(board.app);
  for (const entry of board.history) collect(entry.app);
  for (const entry of entries) if (entry.key !== key) collect({ modules: [entry.module] });
  check(dependents.size === 0, `模块仍被以下模块引用，请先归档或彻底删除引用它的模块：${[...dependents].join('、')}`);

  const currentIds = new Set(), instances = [];
  board.app.modules.forEach((module, i) => {
    if (module.key === key) return;
    instances.push(board.instances[i]);
    currentIds.add(board.instances[i].id);
  });
  const referenced = new Set(), history = [];
  for (const entry of board.history) {
    const modules = [], instanceIds = [];
    entry.app.modules.forEach((module, i) => {
      if (module.key === key) return;
      modules.push(module);
      instanceIds.push(entry.instanceIds[i]);
    });
    if (!modules.length) continue;
    history.push({ version: history.length + 1, app: { ...entry.app, modules }, instanceIds });
    for (const id of instanceIds) referenced.add(id);
  }
  for (const id of currentIds) referenced.add(id);
  const retired = [];
  for (const item of board.retired) {
    if (item.key === key || currentIds.has(item.id) || !referenced.has(item.id)) continue;
    retired.push(item);
  }
  board.app = { ...board.app, modules: board.app.modules.filter(module => module.key !== key) };
  board.instances = instances;
  board.retired = retired;
  board.history = history;
  board.version = history.length + 1;
  board.moduleArchive = entries.filter(entry => entry.key !== key);
  if (Object.hasOwn(board.prefs, 'widths') && board.prefs.widths && typeof board.prefs.widths === 'object' &&
      !Array.isArray(board.prefs.widths) && Object.hasOwn(board.prefs.widths, key)) {
    delete board.prefs.widths[key];
  }
  board.epoch = state.revision;
  for (const item of board.instances) item.epoch = state.revision;
}

function purge(state, target) {
  object(target);
  check(typeof target.kind === 'string', '未知彻底删除目标');
  switch (target.kind) {
    case 'board': {
      fields(target, ['kind', 'boardId']);
      const board = boardOf(state, target.boardId);
      check(!state.spaces.some(space => space.boardId === board.id),
        '组合台随工作空间处理，请归档并彻底删除整个工作空间');
      const space = board.spaceId === null ? null : state.spaces.find(item => item.id === board.spaceId);
      check(!space?.archived, '请先恢复或删除整个工作空间');
      const ids = new Set([board.id]);
      removeBoards(state, ids);
      state.boards = state.boards.filter(item => item !== board);
      return;
    }
    case 'space': {
      fields(target, ['kind', 'spaceId']);
      const space = spaceOf(state, target.spaceId);
      const ids = new Set(state.boards.filter(board => board.spaceId === space.id).map(board => board.id));
      removeBoards(state, ids);
      state.boards = state.boards.filter(board => !ids.has(board.id));
      state.spaces = state.spaces.filter(item => item !== space);
      return;
    }
    case 'module': {
      fields(target, ['kind', 'boardId', 'key']);
      const board = boardOf(state, target.boardId);
      check(!isArchived(state, board), '请先恢复已归档的工作台');
      check(typeof target.key === 'string', '模块不存在');
      return purgeModule(state, board, target.key);
    }
    default: throw Error('未知彻底删除目标');
  }
}

// Pure helper for the Host: which boards does this lifecycle command touch?
// Used only as a best-effort hint to cancel stale Studio upgrade jobs.
export function affectedBoardIds(state, command) {
  const ids = [];
  const add = id => { if (typeof id === 'string' && !ids.includes(id)) ids.push(id); };
  const addSpace = spaceId => {
    const space = state?.spaces?.find(item => item.id === spaceId);
    if (space) add(space.boardId);
    for (const board of state?.boards ?? []) if (board.spaceId === spaceId) add(board.id);
  };
  if (!command || typeof command !== 'object') return ids;
  switch (command.type) {
    case 'archive':
    case 'archiveModule':
      add(command.boardId);
      break;
    case 'archiveSpace':
      addSpace(command.spaceId);
      break;
    case 'purge': {
      const target = command.target;
      if (!target || typeof target !== 'object') break;
      if (typeof target.boardId === 'string') add(target.boardId);
      if (typeof target.spaceId === 'string') addSpace(target.spaceId);
      break;
    }
    default: break;
  }
  return ids;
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
    case 'favorite': {
      expect(['boardId', 'value']);
      check(typeof c.value === 'boolean');
      board().favorite = c.value;
      return;
    }
    case 'archive': {
      expect(['boardId', 'value']);
      check(typeof c.value === 'boolean');
      archiveBoard(state, c);
      return;
    }
    case 'archiveSpace': {
      expect(['spaceId', 'value']);
      check(typeof c.value === 'boolean');
      archiveSpace(state, c);
      return;
    }
    case 'archiveModule': {
      expect(['boardId', 'key', 'value']);
      check(typeof c.value === 'boolean');
      archiveModule(state, c);
      return;
    }
    case 'purge': {
      expect(['target']);
      purge(state, c.target);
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
      if (Object.hasOwn(c, 'boardId')) {
        const target = board();
        check(!isArchived(state, target), '请先恢复已归档的工作台');
        Object.assign(target.prefs, c.prefs);
      } else Object.assign(state.prefs, c.prefs);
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
