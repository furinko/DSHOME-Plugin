import { randomUUID } from 'node:crypto';
import { digest, transaction } from './pages.mjs';
import { check, editData, ensureBoard, guardJson, MIB, parseDraft, record, revisionOf, summary, validProject } from './model.mjs';
import { refresh } from './refresh.mjs';
import { scenarios } from './scenarios.mjs';
export { prepareRevision } from './model.mjs';

const reads = ['list', 'get', 'history', 'previewRefresh', 'receipt'];
const writes = ['create', 'revise', 'edit', 'refresh', 'restore'];
const experiments = ['scenarios', 'saveScenario', 'deleteScenario'];
const positive = n => Number.isSafeInteger(n) && n > 0;
const stale = '工作台已更新，请先核对当前版本，不能覆盖旧草稿。';
const absent = '未找到相应的工作台或历史版本。';
const requestKey = id => typeof id === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(id);
function signature(request) {
  // A re-encoded request may have a different property order after transport.
  return digest(JSON.stringify(request, (_, value) => record(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value));
}

function dispatch(request, entries, load, publish, session) {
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
    if (action === 'receipt') return prior ? load(prior) : null;
    hash = signature(request);
    if (prior) {
      check(prior.digest === hash, '此操作 ID 已用于其他提交，请核对回执。', 'STALE');
      return load(prior);
    }
  }
  let board;
  if (action === 'create') {
    const draft = parseDraft(request.draft), project = request.project ?? '';
    validProject(project);
    board = { ...draft, id: randomUUID(), project, revision: 0, base: structuredClone(draft.data) };
  } else {
    const history = entries.filter(e => e.id === id);
    check(history.length, absent, 'NOT_FOUND');
    const latest = history.at(-1);
    if (experiments.includes(action)) return scenarios(request, latest, load, session);
    const historical = revision => {
      check(positive(revision));
      const entry = history[revision - 1];
      check(entry, absent, 'NOT_FOUND');
      return load(entry);
    };
    if (action === 'history') return history.reverse().map(summary);
    if (action === 'get') return request.revision === undefined ? load(latest) : historical(request.revision);
    check(positive(expectedRevision) && expectedRevision === latest.revision, stale, 'STALE');
    if (action === 'restore') board = { ...historical(request.revision), revision: expectedRevision };
    else {
      const current = load(latest);
      if (action === 'previewRefresh') return refresh(current, request.draft, undefined, true);
      if (action === 'refresh') board = refresh(current, request.draft, request.resolutions, false);
      if (action === 'edit') board = { ...current, data: editData(current, request.actions) };
      if (action === 'revise') board = { ...current, ...revisionOf(current, request.draft) };
    }
  }
  board.name = board.definition.name;
  board.updatedAt = Date.now();
  board.revision++;
  ensureBoard(board);
  return publish(board, requestId, hash);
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
      const previous = queues.get(facility) ?? Promise.resolve();
      const task = previous.then(() => transaction(facility, active, (...args) => dispatch(request, ...args)));
      tail = task.then(() => {}, () => {});
      queues.set(facility, tail);
      return task;
    },
    close() { life.abort(); return tail; },
  };
}
