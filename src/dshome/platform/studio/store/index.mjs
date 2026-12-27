import { randomUUID } from 'node:crypto';
import { digest, transaction } from './pages.mjs';
import { check, compileDefinition, editData, ensureBoard, ensureEditedBoard, guardJson, MIB, parseDraft, record, revisionOf, summary, validProject } from './model.mjs';
import { refresh } from './refresh.mjs';
import { scenarios } from './scenarios.mjs';
import { projectDocument } from './projects.mjs';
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

async function dispatch(request, entries, load, publish, session, { prepare, trackTasks }) {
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
    // Internal callers can bind a receipt to the exact command they sent.
    const command = action === 'receipt' ? request.command : request;
    if ((prior || tomb) && command !== undefined) {
      check(command?.requestId === requestId && (prior ?? tomb).digest === signature(command),
        '此操作 ID 已用于其他提交，请核对回执。', 'STALE');
    }
    if (prior) return load(prior);
    if (tomb) {
      const purged = { id: tomb.id, revision: tomb.revision, updatedAt: tomb.updatedAt };
      if (action === 'receipt') return { board: null, purged,
        cleanup: tomb.tasksPending || session.cleanupPending(tomb.id) ? 'pending' : 'done' };
      // Only a verified cleanup may clear a pending marker.
      if (!prepare && !tomb.tasksPending) await session.markTasks(new Set([tomb.id]), trackTasks);
      return { purged };
    }
    if (action === 'receipt') return null;
    hash = signature(request);
  }
  let board, priorBoard, compiled;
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
      if (prepare) return null;
      return session.purge({ id, requestId, digest: hash, revision: latest.revision, updatedAt: Date.now(), entries: history, trackTasks });
    }
    const current = load(latest);
    if (action === 'archive') {
      // Archive and restore (archive value:false) both publish a lifecycle
      // revision. Content fields are copied verbatim; chunks stay shared.
      check(typeof request.value === 'boolean', '归档状态无效。');
      if (prepare) return null;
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
      else if (action === 'edit') {
        compiled = compileDefinition(current.definition);
        priorBoard = current;
        board = { ...current, data: editData(current, request.actions, compiled.plan) };
      }
      else if (action === 'revise') board = { ...current, ...revisionOf(current, request.draft) };
    }
  }
  board.name = board.definition.name;
  board.updatedAt = Date.now();
  board.revision++;
  if (compiled) ensureEditedBoard(board, priorBoard, compiled);
  else ensureBoard(board);
  const stored = await publish(board, requestId, hash);
  published.add(stored);
  return stored;
}

// Serialize fresh opens even across overlapped service generations. The official
// facility forbids a second open until the previous handle finishes closing.
const queues = new WeakMap();
export function createStore(facility) {
  const life = new AbortController();
  let tail = Promise.resolve(), pending;
  const guard = authorized => () => {
    try { return !life.signal.aborted && authorized() === true; } catch { return false; }
  };
  function begin(authorized) {
    const active = guard(authorized);
    check(active(), '操作已取消或授权失效。', 'DENIED');
    check(facility && typeof facility.open === 'function', '当前环境缺少工作台存储服务。', 'UNAVAILABLE');
    if (!queues.has(facility)) queues.set(facility, { tail, lifecycle: new Map() });
    return active;
  }
  function enqueue(active, write, run) {
    const queue = queues.get(facility);
    const task = queue.tail.then(() => transaction(facility, active, run, { write }));
    queue.tail = tail = task.then(() => {}, () => {});
    return task;
  }
  function observe(session) {
    pending = new Set(session.purges().filter(tomb => tomb.tasksPending).map(tomb => tomb.id));
  }
  return {
    signal: life.signal,
    async summary(id, authorized = () => true) {
      const active = begin(authorized);
      return enqueue(active, false, async (entries) => {
        const latest = entries.findLast(entry => entry.id === id);
        check(latest, absent, 'NOT_FOUND');
        return summary(latest);
      });
    },
    async projects(id, authorized, update, { summaryOnly = false } = {}) {
      const active = begin(authorized);
      check(update === undefined || typeof update === 'function');
      return enqueue(active, !!update, async (entries, load, _publish, session) => {
        if (update) check(!queues.get(facility).lifecycle.get(id)?.held, stale, 'STALE');
        const latest = entries.findLast(entry => entry.id === id);
        check(latest, absent, 'NOT_FOUND');
        if (update) check(!latest.archived, archivedMessage, 'INVALID');
        // The transaction always verifies the manifest. Decode the board only
        // for binding checks, never for an empty lookup or a progress write.
        const board = update && !summaryOnly ? load(latest) : summary(latest);
        const document = await projectDocument(session, board, update);
        if (!pending || update) observe(session);
        return { board: !update && document.items.length && !summaryOnly ? load(latest) : board, document };
      });
    },
    async run(input, authorized = () => true, { beforeWrite, hasTaskLedger } = {}) {
      const active = begin(authorized);
      guardJson(input, 40 * MIB);
      check(record(input) && (reads.includes(input.action) || writes.includes(input.action) || experiments.includes(input.action)));
      const request = structuredClone(input);
      const isWrite = writes.includes(request.action) || experimentWrites.includes(request.action);
      const { lifecycle } = queues.get(facility);
      const claim = {};
      function attempt(prepare, trackTasks = false) {
        return enqueue(active, isWrite && !prepare, async (entries, load, publish, session) => {
          // A draining task can read this board or try to commit. Reject a
          // competing write immediately so it can finish without a lock cycle.
          if (isWrite) for (const { held } of lifecycle.values()) {
            if (held && held !== request) check(held.id !== request.id && held.requestId !== request.requestId, stale, 'STALE');
          }
          const result = await dispatch(request, entries, load, publish, session, { prepare, trackTasks });
          if (prepare && !result) claim.held = request;
          if (!prepare && (!pending || isWrite || request.action === 'list')) observe(session);
          return result;
        });
      }
      if (!beforeWrite) return attempt(false);
      check(STUDIO_LIFECYCLE_ACTIONS.includes(request.action));
      // Serialize only lifecycle commands for this board. Stop tasks between
      // fresh transactions, with the revision and request id reserved until CAS.
      while (lifecycle.has(request.id)) await lifecycle.get(request.id).done;
      async function commit() {
        const replay = await attempt(true);
        if (replay && request.action === 'archive') return replay;
        if (!replay) await beforeWrite();
        // Settled v1 and pre-journal receipts share a shape. Probe only on
        // replay, outside the Store queue. Only a confirmed absence skips cleanup.
        const trackTasks = hasTaskLedger && (!replay || await hasTaskLedger(request.id).catch(() => true));
        return attempt(false, trackTasks);
      }
      const task = commit();
      const release = () => lifecycle.delete(request.id);
      claim.done = task.then(release, release);
      lifecycle.set(request.id, claim);
      return task;
    },
    async recoverTasks(purgeBoard, authorized, requiredId) {
      if (!pending?.size) return;
      const active = guard(authorized), cleaned = new Set();
      let confirmed = !pending.has(requiredId);
      // The kernel may need Store reads. Acknowledge only successful work in
      // a fresh manifest, retaining the durable markers on any interruption.
      for (const id of pending) {
        if (!active()) break;
        try { await purgeBoard(id); cleaned.add(id); } catch { /* retry on next list or write */ }
      }
      if (cleaned.size) {
        try {
          confirmed = await enqueue(active, true, async (_entries, _load, _publish, session) => {
            for (const id of cleaned) if (session.cleanupPending(id)) cleaned.delete(id);
            await session.markTasks(cleaned, false);
            observe(session);
            return !pending.has(requiredId);
          });
        } catch { /* keep the journal authoritative */ }
      }
      check(confirmed, '工作台已删除，附属数据清理尚未确认，请核对删除回执。', 'UNCERTAIN');
    },
    close() { life.abort(); return tail; },
  };
}
