// Shared schema for inert, editable recipes. Possessing a recipe is not permission to run it.
import { assistantStamp, readBoard, readModule } from '../core/index.mjs';

export class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = `AI_${code}`;
    this.publicMessage = message;
  }
}

export function check(ok) {
  if (!ok) throw new AiError('INPUT', '助手请求格式不正确，请检查流程和输入长度。');
}

export function exact(value, allowed) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.keys(value).every(key => allowed.includes(key)));
}

export function text(value, max, empty = false) {
  check(typeof value === 'string' && value.length <= max && (empty || value.trim()) && !value.includes('\0'));
  return value;
}

export function endpoint(value) {
  exact(value, ['boardId', 'key']);
  const result = { boardId: text(value.boardId, 128) };
  if ('key' in value) result.key = text(value.key, 48);
  return result;
}

export const identity = point => JSON.stringify([point.boardId, point.key ?? null]);
export const maxSteps = 5;

export function recipe(steps) {
  check(Array.isArray(steps) && steps.length > 0 && steps.length <= maxSteps);
  const seen = new Set();
  return steps.map((step, i) => {
    exact(step, ['endpoint', 'provider', 'model', 'role', 'includeData', 'when']);
    const point = endpoint(step.endpoint);
    const id = identity(point);
    if (seen.has(id)) throw new AiError('LOOP', '同一个助手不能在一条流程中重复出现。');
    seen.add(id);
    check(typeof step.includeData === 'boolean' && (i || step.when === ''));
    return { endpoint: point, provider: text(step.provider, 192), model: text(step.model, 256),
      role: text(step.role, 400, true), includeData: step.includeData, when: text(step.when, 80, true) };
  });
}

export function scopeOf(state, point) {
  if (!state.open.includes(point.boardId)) throw new AiError('CLOSED', '请先打开流程中的工作台。');
  if (point.key) {
    const board = state.boards.find(item => item.id === point.boardId);
    if (board?.app.modules.find(item => item.key === point.key)?.config?.source) {
      throw new AiError('LINK', '关联视图不能独立授权，请选择提供内容的来源模块。');
    }
  }
  return point.key ? readModule(state, point.boardId, point.key) : readBoard(state, point.boardId);
}

// Only expose current, visible business fields. Never serialize opaque records,
// private editor metadata, removed custom fields or dormant source partitions.
function projectData(item, data) {
  const pick = (record, keys) => Object.fromEntries(keys.filter(key =>
    typeof record?.[key] === 'string' || Number.isFinite(record?.[key])).map(key => [key, record[key]]));
  const rows = (list, transform) => Array.isArray(list) ? list.slice(0, 100).map(transform) : [];
  const values = record => pick(record, item.config.fields.filter(f => f.type !== 'formula').map(f => f.key));
  switch (item.kind) {
    case 'notes': return pick(data, ['text']);
    case 'params': return pick(data, ['base', 'gain', 'rate', 'level']);
    case 'nodes': return rows(data.nodes, row => pick(row, ['title', 'note', 'type']));
    case 'cast': return rows(data.items, row => pick(row, ['name', 'role', 'bio']));
    case 'editor': case 'chapters': return rows(data.items, row => pick(row, ['title', 'text']));
    case 'custom': return values(data.values);
    case 'collection': return rows(data.records, row => ({ ...pick(row, ['status']), values: values(row?.values) }));
    default: return null;
  }
}

// This is also the UI's disclosure preview. The host always recomputes it from
// its own guarded state and never accepts client-supplied excerpts.
export function excerpt(state, { includeData, endpoint: point }) {
  if (!includeData) return undefined;
  const { boardId, key } = point;
  const board = state.boards.find(item => item.id === boardId);
  const { project } = scopeOf(state, point);
  let out = '';
  for (const item of board.app.modules) {
    if (item.config?.source || (key && key !== item.key)) continue;
    const current = readModule(state, boardId, item.key);
    if (current.project !== project || current.data === null) continue;
    out += JSON.stringify({ title: item.title, data: projectData(item, current.data) }) + '\n';
    if (out.length >= 4000) break;
  }
  return out.slice(0, 4000);
}

// Bind grants to actual instances and binding generations, never just a project name.
// Bind an individual run to content revisions too, including every possible recipient.
export function snapshot(state, steps) {
  let project;
  const scopes = [], stamps = [];
  for (const { endpoint: point } of steps) {
    const current = scopeOf(state, point);
    if (typeof current.project !== 'string' || (project !== undefined && current.project !== project)) {
      throw new AiError('PROJECT', '只能连接同一生效项目中的助手。');
    }
    project = current.project;
    const board = state.boards.find(item => item.id === point.boardId);
    const members = point.key ? [current] : board.app.modules.map(({ key }) => readModule(state, board.id, key))
      .filter(item => item.project === project);
    scopes.push([board.id, board.version, current.epoch, project, members.map(item => [item.instanceId, item.epoch])]);
    stamps.push(assistantStamp(state, point));
  }
  return { binding: JSON.stringify(scopes), content: JSON.stringify(stamps) };
}
