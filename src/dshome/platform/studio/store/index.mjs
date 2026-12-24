import { randomUUID } from 'node:crypto';
import { digest, transaction } from './pages.mjs';
import { check, editData, ensureBoard, guardJson, MIB, parseDraft, record, revisionOf, summary, validProject } from './model.mjs';
import { refresh } from './refresh.mjs';
import { scenarios } from './scenarios.mjs';
import { STUDIO_LIFECYCLE_ACTIONS } from './resolve.mjs';
export { prepareRevision } from './model.mjs';

const reads = ['list', 'get', 'history', 'previewRefresh', 'receipt'];
const writes = ['create', 'revise', 'edit', 'refresh', 'restore', ...STUDIO_LIFECYCLE_ACTIONS];
const experiments = ['scenarios', 'saveScenario', 'deleteScenario'];
const experimentWrites = ['saveScenario', 'deleteScenario'];
const positive = n => Number.isSafeInteger(n) && n > 0;
const stale = '工作台已更新，请先核对当前版本，不能覆盖旧草稿。';
const absent = '未找到相应的工作台或历史版本。';
const archivedMessage = '工作台已归档，只读。请先恢复（取消归档）后再修改。';
const archivedRestore = '不能通过历史版本恢复已归档的工作台；请先取消归档。';
const requestKey = id => typeof id === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(id);
// Boards returned by a call that actually published a new revision. Idempotent
// replays and historical receipts return a decoded older Board that is never
// added, so callers can tell a real commit from a replayed response without
// keeping an unbounded/bounded guess log of request ids or revisions.
const published = new WeakSet();
export const wasPublished = value => published.has(value);
function signature(request) {
  // A re-encoded request may have a different property order after transport.
  return digest(JSON.stringify(request, (_, value) => record(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value));
}

async function dispatch(request, entries, load, publish, session) {
  const { action, id, requestId, expectedRevision } = request;
  if (action === 'list') {
    const latest = new Map();
    for (const entry of entries) latest.set(entry.id, summary(entry));
    return [...latest.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  let hash;
  if (action === 'receipt' || writes.includes(action)) {
    check(requestKey(requestId), '请提供有效操作 ID。');
    const prior = entries.find(e => e.requestId === requestId);
    const tomb = session.purges().find(item => item.requestId === requestId);
    if (action === 'receipt') {
      if (prior) return load(prior);
      if (tomb) return { board: null,
        purged: { id: tomb.id, revision: tomb.revision, updatedAt: tomb.updatedAt },
        cleanup: session.cleanupPending(tomb.id) ? 'pending' : 'done' };
      return null;
    }
    hash = signature(request);
    if (prior) {
      check(prior.digest === hash, '此操作 ID 已用于其他提交，请核对回执。', 'STALE');
      return load(prior);
    }
    if (tomb) {
      check(tomb.digest === hash, '此操作 ID 已用于其他提交，请核对回执。', 'STALE');
      return { purged: { id: tomb.id, revision: tomb.revision, updatedAt: tomb.updatedAt } };
    }
  }
  let board;
  if (action === 'create') {
    const draft = parseDraft(request.draft), project = request.project ?? '';
    validProject(project);
    board = { ...draft, id: randomUUID(), project, revision: 0, base: structuredClone(draft.data), archived: false };
  } else {
    const history = entries.filter(e => e.id === id);
    check(history.length, absent, 'NOT_FOUND');
    const latest = history.at(-1);
    if (experiments.includes(action)) {
      if (action !== 'scenarios' && load(latest).archived === true) check(false, archivedMessage, 'INVALID');
      return scenarios(request, latest, load, session);
    }
    const historical = revision => {
      check(positive(revision));
      const entry = history[revision - 1];
      check(entry, absent, 'NOT_FOUND');
      return load(entry);
    };
    if (action === 'history') return history.reverse().map(summary);
    if (action === 'get') return request.revision === undefined ? load(latest) : historical(request.revision);
    check(positive(expectedRevision) && expectedRevision === latest.revision, stale, 'STALE');
    if (action === 'purge') {
      check(request.confirm === true, '彻底删除需要明确确认。', 'DENIED');
      return session.purge({ id, requestId, digest: hash, revision: latest.revision, updatedAt: Date.now(), entries: history });
    }
    const current = load(latest);
    if (action === 'archive') {
      // Archive and restore (archive value:false) both publish a lifecycle
      // revision. Content fields are copied verbatim; chunks stay shared.
      check(typeof request.value === 'boolean', '归档状态无效。');
      board = { ...current, archived: request.value };
    } else {
      if (action !== 'previewRefresh') check(current.archived !== true, archivedMessage, 'INVALID');
      if (action === 'restore') {
        const target = historical(request.revision);
        check(target.archived !== true, archivedRestore, 'INVALID');
        board = { ...target, revision: expectedRevision };
      } else if (action === 'previewRefresh') {
        return refresh(current, request.draft, undefined, true);
      } else if (action === 'refresh') board = refresh(current, request.draft, request.resolutions, false);
      else if (action === 'edit') board = { ...current, data: editData(current, request.actions) };
      else if (action === 'revise') board = { ...current, ...revisionOf(current, request.draft) };
    }
  }
  board.name = board.definition.name;
  board.updatedAt = Date.now();
  board.revision++;
  ensureBoard(board);
  const stored = await publish(board, requestId, hash);
  published.add(stored);
  return stored;
}

// Serialize fresh opens even across overlapped service generations. The official
// facility forbids a second open until the previous handle finishes closing.
const queues = new WeakMap();
export function createStore(facility) {
  const life = new AbortController();
  let tail = Promise.resolve();
  return {
    signal: life.signal,
    async run(input, authorized = () => true) {
      const active = () => {
        try { return !life.signal.aborted && authorized() === true; } catch { return false; }
      };
      check(active(), '操作已取消或授权失效。', 'DENIED');
      check(facility && typeof facility.open === 'function', '当前环境缺少工作台存储服务。', 'UNAVAILABLE');
      guardJson(input, 40 * MIB);
      check(record(input) && (reads.includes(input.action) || writes.includes(input.action) || experiments.includes(input.action)));
      const request = structuredClone(input);
      const isWrite = writes.includes(request.action) || experimentWrites.includes(request.action);
      const previous = queues.get(facility) ?? Promise.resolve();
      const task = previous.then(() => transaction(facility, active, (...args) => dispatch(request, ...args), { write: isWrite }));
      tail = task.then(() => {}, () => {});
      queues.set(facility, tail);
      return task;
    },
    close() { life.abort(); return tail; },
  };
}
