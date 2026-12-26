import { createHash, randomUUID } from 'node:crypto';
import * as disk from 'node:fs/promises';
import { join } from 'node:path';
import { needsReview } from './assistant-cards.mjs';
import { domainError } from './assistant-core.mjs';

const MAX_BYTES = 6 * 1024 * 1024;
const MAX_HISTORY = 60;
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const writes = new Map();
const reservations = new WeakMap();

function snapshot(s, savedAt) {
  return { version: 2, sessionId: s.sessionId, savedAt, cards: [], drafts: [], designDrafts: [] };
}

// Draft edits replace records. Card content is immutable, with room reserved for
// a new approval ID, receipt metadata and escaped error text during settlement.
function reservation(record) {
  if (!reservations.has(record)) {
    const { promise, status, message, commandId, committedAt, resultRevision, manualOnly, validatedRevision, ...saved } = record;
    const metadata = record.cardId ? 2048 : 64;
    reservations.set(record, Buffer.byteLength(JSON.stringify(saved)) + metadata + 1);
  }
  return reservations.get(record);
}

function requiredBytes(s, replaced = []) {
  let bytes = Buffer.byteLength(JSON.stringify(snapshot(s, Number.MAX_SAFE_INTEGER)));
  for (const records of [s.drafts, s.designDrafts, s.cards]) {
    for (const item of records.values()) {
      if (replaced.includes(item) || (records === s.cards && !needsReview(item))) continue;
      bytes += reservation(item);
    }
  }
  return bytes;
}

export function requireSessionSpace(s, candidate, ...replaced) {
  if (requiredBytes(s, replaced) + reservation(candidate) > MAX_BYTES) {
    throw domainError('CAPACITY', '会话快照将超过 6 MiB，未接受本次修改。请精简草稿或处理待审卡片。');
  }
}

function encode(s, now) {
  // Trim only history before serializing, so large old previews do not multiply peak memory.
  const data = snapshot(s, now());
  let remaining = MAX_BYTES - requiredBytes(s);
  let history = 0;
  for (const card of [...s.cards.values()].reverse()) {
    if (!needsReview(card)) {
      const size = reservation(card);
      if (history >= MAX_HISTORY || size > remaining) {
        // A pending notification can still use the in-memory card.
        if (!card.promise) s.cards.delete(card.cardId);
        continue;
      }
      remaining -= size;
      history++;
    }
    const { promise, ...saved } = card;
    data.cards.push(saved);
  }
  data.cards.reverse();
  data.drafts = [...s.drafts.values()];
  data.designDrafts = [...s.designDrafts.values()];
  const text = JSON.stringify(data);
  return Buffer.byteLength(text) <= MAX_BYTES ? text : null;
}

function decode(text, s, legacy) {
  const data = JSON.parse(text);
  if (data?.version !== (legacy ? 1 : 2) || !Array.isArray(data.cards)) throw Error();
  if ((!legacy || data.sessionId !== undefined) && data.sessionId !== s.sessionId) throw Error();
  const cards = new Map(), drafts = new Map(), designDrafts = new Map();
  for (const card of data.cards) {
    if (!validId(card?.cardId) || (card.commandId !== undefined && !validId(card.commandId))
        || cards.has(card.cardId) || typeof card.boardId !== 'string'
        || !Number.isSafeInteger(card.baseRevision) || card.baseRevision < 1
        || !(card.kind === 'design' ? Array.isArray(card.diff) && card.draftDefinition
          : card.kind === 'data' && Array.isArray(card.previewOps) && Array.isArray(card.actions))) throw Error();
    delete card.promise;
    // A lost reply used to be recorded as a definitive failure or stale card.
    if (legacy && (card.status === 'failed' || card.status === 'stale')) card.status = 'uncertain';
    cards.set(card.cardId, card);
  }
  for (const d of data.drafts ?? []) {
    if (typeof d?.draftId !== 'string' || typeof d.text !== 'string' || !Number.isSafeInteger(d.revision)) throw Error();
    drafts.set(d.draftId, { ...d, manualOnly: true });
  }
  for (const d of data.designDrafts ?? []) {
    if (typeof d?.boardId !== 'string' || !d.draftDefinition) throw Error();
    const { baseDefinition, lastDiff, lastStats, ...draft } = d;
    designDrafts.set(d.boardId, { ...draft, manualOnly: true });
  }
  Object.assign(s, { cards, drafts, designDrafts, persistedOnce: true });
}

async function replace(fs, file, text) {
  // Injected memory adapters may expose a single atomic set operation.
  if (!fs.rename) return fs.writeFile(file, text, 'utf8');
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, text, { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temp, file);
  } catch (err) {
    await fs.rm?.(temp, { force: true });
    throw err;
  }
}

export function createAssistantState(home, now, fs = disk) {
  const dir = home && fs && join(home, 'whale-assistant-state');
  const fileFor = id => join(dir, createHash('sha256').update(id).digest('hex') + '.json');
  const pending = new Set();

  function warn(s, text) {
    s.persistenceNotice = { kind: 'persistence', text, at: now() };
  }

  async function write(s, file) {
    if (!s.persistedOnce && !s.cards.size && !s.drafts.size && !s.designDrafts.size) return;
    const text = encode(s, now);
    if (!text) return warn(s, '会话快照超过 6 MiB，最新更改尚未保存。请精简草稿或处理待审卡片。');
    await fs.mkdir(dir, { recursive: true });
    await replace(fs, file, text);
    s.persistedOnce = true;
    s.persistenceNotice = null;
  }

  function save(s) {
    clearTimeout(s.persistTimer);
    if (!dir || s.closed || s.stateBlocked || s.opening) return;
    if (s.queuedSave) return s.queuedSave;
    const file = fileFor(s.sessionId);
    // Coalesce pending saves, taking the snapshot only when its turn begins.
    const done = Promise.resolve(writes.get(file)).then(() => {
      s.queuedSave = null;
      return write(s, file);
    }).catch(() => warn(s, '会话快照保存失败，最新卡片或草稿可能无法在重启后恢复。'))
      .finally(() => {
        pending.delete(done);
        if (writes.get(file) === done) writes.delete(file);
      });
    writes.set(file, done);
    pending.add(done);
    s.queuedSave = done;
    return done;
  }

  function schedule(s) {
    if (!dir || s.closed || s.stateBlocked) return;
    clearTimeout(s.persistTimer);
    s.persistTimer = setTimeout(() => save(s), 200);
    s.persistTimer.unref?.();
  }

  async function read(file) {
    try {
      if (fs.lstat) {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw Error();
      }
      const text = await fs.readFile(file, 'utf8');
      return !fs.lstat && !text ? null : text;
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function restore(s) {
    if (!dir) return;
    const id = s.sessionId;
    const file = fileFor(id);
    await writes.get(file);
    try {
      const text = await read(file);
      if (text !== null) return decode(text, s, false);
    } catch {
      s.stateBlocked = true;
      return warn(s, '会话快照读取或身份校验失败。已保留原文件并暂停保存，请检查后重新打开。');
    }
    // v1 had no identity field. Require a reversible name and exact directory
    // entry, even on case-insensitive file systems. Never edit the old file.
    if (!fs.readdir) return;
    try {
      const old = join(home, 'whale-assistant-workspace', '.session-state');
      const name = id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120) + '.json';
      const names = await fs.readdir(old);
      if (!names.some(n => n.toLowerCase() === name.toLowerCase())) return;
      if (!/^[A-Za-z0-9.-]{1,119}$/.test(id) || !names.includes(name)) {
        return warn(s, '早期快照归属不明确，已保留原文件，未自动恢复。');
      }
      const text = await read(join(old, name));
      if (text !== null) decode(text, s, true);
    } catch (err) {
      if (err?.code !== 'ENOENT') warn(s, '早期快照无法读取，已保留原文件，未自动恢复。');
    }
  }

  return { save, schedule, restore, drain: () => Promise.all(pending) };
}
