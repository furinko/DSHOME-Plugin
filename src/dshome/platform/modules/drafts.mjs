import { location } from './model.mjs';

// Kept by the plugin-owned api, not by the page or a global project name.
const sessions = new WeakMap();
export function session(api, boardId) {
  if (!sessions.has(api)) sessions.set(api, new Map());
  const boards = sessions.get(api);
  if (!boards.has(boardId)) boards.set(boardId, {
    drafts: new Map(), positions: new Map(), fonts: new Map(), focus: null, scroll: 0, generation: 0,
  });
  return boards.get(boardId);
}

export function sameStamp(a, b) {
  return !!a && !!b && a.instanceId === b.instanceId && a.project === b.project &&
    a.epoch === b.epoch && a.revision === b.revision;
}

export function canRetry(draft, current, generation) {
  return !!draft?.error && (draft.localLimit || generation !== draft.failedAt) && sameStamp(draft.guard, current);
}

export function exportDraft(draft) {
  return JSON.stringify({ module: draft.key, project: draft.guard.project, data: draft.data }, null, 2);
}

// Never replace a guard on a reload. Only our own successful acknowledgement
// can advance it. Incoming edits while a save is in flight form the next batch.
export function createQueue({ boardId, store, read, send, changed, mark, delay = 450 }) {
  const { drafts } = store;
  let timer;
  function notify() {
    mark(drafts.size !== 0);
    changed();
  }
  function pause() { clearTimeout(timer); }
  // Unmount suspends the debounce, not the draft. Re-arm only unsent,
  // healthy edits. An unknown receipt stays fenced until explicit recovery.
  function resume() {
    pause();
    if (drafts.size && ![...drafts.values()].some(d => d.error)) {
      timer = setTimeout(() => flush().catch(() => {}), delay);
    }
  }
  function stage(key, snapshot, data, via) {
    const id = location(boardId, snapshot);
    const draft = drafts.get(id) ?? { key, guard: snapshot };
    draft.data = data;
    if (via) draft.via = via;
    drafts.set(id, draft);
    notify();
    resume();
  }
  function fail(draft, error) {
    draft.error = error instanceof Error ? error.message : String(error);
    draft.localLimit = error?.code === 'localLimit';
    draft.failedAt = store.generation;
    notify();
  }
  async function drain() {
    while (drafts.size) {
      const blocked = [...drafts.values()].find(d => d.error);
      if (blocked) throw Error(blocked.error);
      const [id, draft] = drafts.entries().next().value;
      const { key, guard, data } = draft;
      try {
        if (!sameStamp(guard, read(key))) throw Error('项目、模块或版本已变化；原稿已保留');
        const cmd = { type: 'write', boardId, key, ...guard, data, ...(draft.via ? { via: draft.via } : {}) };
        if (new TextEncoder().encode(JSON.stringify(cmd)).byteLength > 1024 * 1024) {
          throw Object.assign(Error('模块内容超过 1 MiB，请导出草稿后缩减内容并重试'), { code: 'localLimit' });
        }
        const state = await send(cmd);
        const ack = read(key, state);
        if (!sameStamp({ ...guard, revision: guard.revision + 1 }, ack)) throw Error('无法确认保存结果，请核对最新状态');
        if (draft.data === data) drafts.delete(id);
        else draft.guard = ack;
      } catch (error) {
        fail(draft, error);
        throw error;
      }
      notify();
    }
  }
  function flush() {
    pause();
    if (!store.saving) {
      store.saving = Promise.resolve().then(drain).finally(() => { store.saving = null; changed(); });
      changed();
    }
    return store.saving;
  }
  function retry(id) {
    const draft = drafts.get(id);
    if (!draft || !canRetry(draft, read(draft.key), store.generation)) {
      throw Error('请先核对最新状态；版本不同不能直接覆盖');
    }
    delete draft.error;
    notify();
    return flush();
  }
  function discard(id) {
    if (!store.saving && drafts.get(id)?.error) { drafts.delete(id); notify(); }
  }
  return { stage, flush, retry, discard, pause, resume };
}
