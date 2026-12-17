const maxFolders = 64, maxEntries = 8000, maxResults = 200;
const skipped = new Set(['.git', 'node_modules']);
export const textLimit = 2 * 1024 * 1024;

export function check(condition, code = 'FAILED') {
  if (!condition) throw Object.assign(Error(code), { code });
}

export function isText(text) {
  return typeof text === 'string' && text.length <= textLimit && !text.includes('\0') &&
    text.isWellFormed() && (text.length <= textLimit / 3 || new TextEncoder().encode(text).length <= textLimit);
}

export function validateReceipt(reply, path, root, reading) {
  check(reply?.path === path && typeof reply.version === 'string' && reply.version.length > 0, 'UNCERTAIN');
  check(reply.root && (!root || reply.root === root), 'STALE');
  if (reading) check(isText(reply.text), 'NOT_TEXT');
}

export async function listDirectory(adapter, path, root) {
  const reply = await adapter.list(path);
  check(reply?.path === path && Array.isArray(reply.entries));
  check(reply.root && (!root || reply.root === root), 'STALE');
  const entries = reply.entries.filter(item => item && ['directory', 'file'].includes(item.kind) &&
    typeof item.name === 'string' && item.name && !/[\\/\0]/.test(item.name) && !['.', '..'].includes(item.name) &&
    item.path === (path ? `${path}/${item.name}` : item.name));
  entries.sort((a, b) => (b.kind === 'directory') - (a.kind === 'directory') || a.name.localeCompare(b.name));
  return { path, root: reply.root, entries, truncated: !!reply.truncated || entries.length < reply.entries.length };
}

export async function searchProject(adapter, query, root) {
  const reply = await adapter.search(query.trim());
  check(Array.isArray(reply?.entries));
  check(reply.root && (!root || reply.root === root), 'STALE');
  return { root: reply.root, entries: reply.entries, truncated: !!reply.truncated };
}

// Only after a separate click when native search is unavailable. No file contents are read.
export async function scanProject(adapter, query, root, current) {
  const term = query.trim().toLowerCase();
  check(term, 'INVALID_PATH');
  const queue = [''], entries = [];
  let truncated = false, scanned = 0;
  for (let i = 0; i < queue.length; i++) {
    if (!current()) return;
    let folder;
    try { folder = await listDirectory(adapter, queue[i], root); }
    catch (error) {
      if (!i || !['DENIED', 'INVALID_PATH'].includes(error.code)) throw error;
      truncated = true;
      continue;
    }
    if (!current()) return;
    root = folder.root;
    truncated ||= folder.truncated;
    for (const item of folder.entries) {
      if (++scanned > maxEntries || entries.length >= maxResults) return { root, entries, truncated: true };
      const target = term.includes('/') ? item.path : item.name;
      if (target.toLowerCase().includes(term)) entries.push(item);
      if (item.kind !== 'directory' || skipped.has(item.name)) continue;
      if (queue.length < maxFolders) queue.push(item.path);
      else truncated = true;
    }
  }
  return { root, entries, truncated };
}
