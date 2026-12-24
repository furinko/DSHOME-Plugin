// Pure UI decision helpers for the platform lifecycle. The reducer stays the
// authority; these helpers only mirror its preconditions so buttons can be
// disabled with a visible reason and confirmation text can show real counts.
import { isArchived } from './model.mjs';

export function moduleArchiveEntries(board) {
  return Array.isArray(board.moduleArchive) ? board.moduleArchive : [];
}

const sourceKind = kind => kind === 'editor' ? 'chapters' : kind === 'chart' ? 'params' : null;

export function moduleArchiveBlock(state, board, key) {
  if (isArchived(state, board)) return { code: 'boardArchived' };
  if (!board.app.modules.some(module => module.key === key)) return { code: 'missing' };
  if (board.app.modules.length === 1) return { code: 'last' };
  if (board.app.modules.some(module => module.key !== key && module.config?.source === key)) return { code: 'dependency' };
  return null;
}

export function moduleRestoreBlock(state, board, key) {
  if (isArchived(state, board)) return { code: 'boardArchived' };
  const entry = moduleArchiveEntries(board).find(item => item.key === key);
  if (!entry) return { code: 'missing' };
  if (board.app.modules.length >= 32) return { code: 'limit' };
  const source = entry.module.config?.source;
  if (source) {
    const active = board.app.modules.find(module => module.key === source);
    const kind = sourceKind(entry.module.kind);
    if (!active || active.kind !== kind) return { code: 'source', key: source };
  }
  return null;
}

export function modulePurgeBlock(state, board, key) {
  if (isArchived(state, board)) return { code: 'boardArchived' };
  const current = board.app.modules.some(module => module.key === key);
  const archived = moduleArchiveEntries(board).some(entry => entry.key === key);
  if (!current && !archived) return { code: 'missing' };
  if (current && board.app.modules.length === 1) return { code: 'last' };
  const uses = app => app.modules.some(module => module.key !== key && module.config?.source === key);
  if (uses(board.app) || board.history.some(entry => uses(entry.app)) ||
      moduleArchiveEntries(board).some(entry => entry.key !== key && entry.module.config?.source === key)) {
    return { code: 'dependency' };
  }
  return null;
}

export function purgeImpact(state, target) {
  if (!target || typeof target !== 'object') return null;
  if (target.kind === 'board') {
    const board = state.boards.find(item => item.id === target.boardId);
    if (!board) return null;
    return {
      modules: board.instances.length, archivedModules: moduleArchiveEntries(board).length,
      history: board.history.length,
    };
  }
  if (target.kind === 'space') {
    const space = state.spaces.find(item => item.id === target.spaceId);
    if (!space) return null;
    const members = state.boards.filter(board => board.spaceId === space.id);
    return {
      boards: members.length,
      modules: members.reduce((total, board) => total + board.instances.length, 0),
      history: members.reduce((total, board) => total + board.history.length, 0),
    };
  }
  if (target.kind === 'module') {
    const board = state.boards.find(item => item.id === target.boardId);
    if (!board) return null;
    if (!board.app.modules.some(module => module.key === target.key) &&
        !moduleArchiveEntries(board).some(entry => entry.key === target.key)) return null;
    const ids = new Set();
    for (const item of [...board.instances, ...board.retired]) if (item.key === target.key) ids.add(item.id);
    const history = board.history.filter(entry => entry.app.modules.some(module => module.key === target.key)).length;
    const current = board.app.modules.some(module => module.key === target.key);
    return { instances: ids.size, history, current, versions: history + (current ? 1 : 0) };
  }
  return null;
}

export function spaceMemberIds(state, spaceId) {
  return state.boards.filter(board => board.spaceId === spaceId).map(board => board.id);
}
