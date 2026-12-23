// A view can share exactly one named source, never the first module of a kind.
export function sourceFor(module, modules, snapshots) {
  const own = snapshots.get(module.key);
  if (!own) return null;
  const kind = { editor: 'chapters', chart: 'params' }[module.kind];
  const key = module.config?.source;
  if (!kind || (!key && module.kind === 'editor')) return module;
  const source = modules.find(item => item.key === key && item.kind === kind);
  return source && own.project === snapshots.get(key)?.project ? source : null;
}

export function location(boardId, snapshot) {
  return JSON.stringify([boardId, snapshot.instanceId, snapshot.project, snapshot.epoch]);
}

// Unlike the write guard, the caret must survive a reorder or a new revision.
export function focusKey(path, role, itemId = null) {
  return JSON.stringify([...JSON.parse(path), role, itemId]);
}

export function move(items, from, to) {
  if (![from, to].every(i => Number.isInteger(i) && i >= 0 && i < items.length)) return items;
  const result = [...items];
  result.splice(to, 0, ...result.splice(from, 1));
  return result;
}

export function split(start, next, delta, span) {
  if (!(span > 0 && start > 0 && next > 0) || !Number.isFinite(delta)) throw Error('分栏尺寸无效');
  const total = start + next;
  const ratio = Math.min(.8, Math.max(.2, start / total + delta / span));
  const left = total * ratio;
  return [left, total - left];
}

export function newModule(board, kind, title, config) {
  // Do not resurrect a removed instance on add (only rollback may do so).
  const taken = new Set([board.app, ...board.history.map(v => v.app)].flatMap(a => a.modules.map(m => m.key)));
  for (const m of board.instances) taken.add(m.key);
  let index = board.version, key;
  do { key = `${kind}${index++}`; } while (taken.has(key));
  return { key, kind, title, ...(config ? { config } : {}) };
}

export function projects(state) {
  const names = Array.isArray(state.prefs?.projects) ? state.prefs.projects : [];
  const bindings = [...state.spaces, ...state.boards, ...state.boards.flatMap(b => b.instances)].map(item => item.project);
  return [...new Set([...names, ...bindings].filter(p => typeof p === 'string' && p))];
}

export function wordCount(text) {
  let n = 0;
  for (const char of text) if (!/\s/u.test(char)) n++;
  return n;
}

export const scales = [ ['base', 0, 1000], ['gain', 0, 100], ['rate', 0, 100], ['level', 1, 100] ];
export function growth(values, level) {
  const n = level - 1;
  return Math.round(values.base + values.gain * n * (1 + values.rate * n / 9900));
}

export function initial(kind) {
  switch (kind) {
    case 'chapters': case 'editor': return { items: [{ id: 'c1', title: '', text: '' }], selected: 'c1' };
    case 'cast': return { items: [], selected: null };
    case 'notes': return { text: '' };
    case 'nodes': return { nodes: [], links: [], selected: null };
    case 'params': return { base: 100, gain: 10, rate: 20, level: 60 };
    case 'custom': return { values: {} };
    case 'collection': return { nextId: 1, records: [] };
    default: throw Error('未知模块');
  }
}

function listValid(items, selected, fields) {
  return Array.isArray(items) && items.every(item => item && typeof item.id === 'string' && !!item.id &&
    fields.every(k => typeof item[k] === 'string')) && new Set(items.map(i => i.id)).size === items.length &&
    (items.length ? items.some(i => i.id === selected) : selected === null);
}

// User-imported definitions and assistant proposals are not trusted runtime records.
export function readable(module, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  switch (module.kind) {
    case 'chapters': case 'editor': return listValid(data.items, data.selected, ['title', 'text']);
    case 'cast': return listValid(data.items, data.selected, ['name', 'role', 'bio']);
    case 'notes': return typeof data.text === 'string';
    case 'params': return scales.every(([key, min, max]) => Number.isInteger(data[key]) && data[key] >= min && data[key] <= max);
    case 'nodes': {
      if (!listValid(data.nodes, data.selected, ['title', 'note']) || !Array.isArray(data.links)) return false;
      const ids = new Set(data.nodes.map(n => n.id));
      return data.nodes.every(n => [0, 1, 2, 3].includes(n.type) && [n.x, n.y].every(v => Number.isFinite(v) && v >= 0 && v <= 10000)) &&
        data.links.every(link => Array.isArray(link) && link.length === 2 && link[0] !== link[1] && link.every(id => ids.has(id)));
    }
    case 'custom': return !!data.values && typeof data.values === 'object' && !Array.isArray(data.values) &&
      Object.entries(data.values).every(([k, v]) => module.config.fields.some(f => f.key === k && f.type !== 'formula') &&
        (typeof v === 'string' || Number.isFinite(v)));
    case 'collection': return Array.isArray(data.records) && Number.isSafeInteger(data.nextId);
    default: return false;
  }
}

export function changeItem(data, patch) {
  const key = data.nodes ? 'nodes' : 'items';
  return { ...data, [key]: data[key].map(v => v.id === data.selected ? { ...v, ...patch, id: v.id } : v) };
}

export function removeItem(data) {
  const key = data.nodes ? 'nodes' : 'items';
  const at = data[key].findIndex(v => v.id === data.selected);
  if (at === -1) return data;
  const items = data[key].filter(v => v.id !== data.selected);
  return { ...data, [key]: items, selected: (items[at] ?? items.at(-1))?.id ?? null,
    ...(data.nodes ? { links: data.links.filter(edge => !edge.includes(data.selected)) } : {}) };
}

export function toggleLink(data, target) {
  if (!data.selected || data.selected === target || !data.nodes.some(n => n.id === target)) throw Error('连接目标无效');
  const match = ([a, b]) => a === data.selected && b === target;
  return { ...data, links: data.links.some(match) ? data.links.filter(edge => !match(edge)) : [...data.links, [data.selected, target]] };
}

export function moveNode(node, dx, dy, zoom = 1) {
  if (![dx, dy, zoom].every(Number.isFinite) || zoom <= 0) throw Error('画布坐标无效');
  const bound = v => Math.round(Math.max(0, Math.min(10000, v)));
  return { x: bound(node.x + dx / zoom), y: bound(node.y + dy / zoom) };
}
