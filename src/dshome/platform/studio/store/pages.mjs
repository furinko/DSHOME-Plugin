import { createHash } from 'node:crypto';
import { z } from 'zod';
import { sameData } from '../../core/data.mjs';
import { check, ensureBoard, guardJson, MIB, problem, summary, boardLimit } from './model.mjs';
import { scenarioSpec } from './scenarios.mjs';

// The DSH JSON backend treats unreadable per-record documents as absent. Keep
// authoritative manifests in a separate, strict single unit; never interpret
// missing referenced pages as an empty table, or collect an unowned page.
const pageSize = 128 * 1024;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const requestKey = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/);
const revision = z.strictObject({
  id: z.string().uuid(), name: z.string().min(1).max(512), project: z.string().max(512),
  revision: z.int().positive(), updatedAt: z.int().nonnegative(), requestId: requestKey,
  digest: hash, refs: z.array(hash).min(1).max(2048), archived: z.boolean().optional(),
});
const tombstone = z.strictObject({
  id: z.string().uuid(), requestId: requestKey, digest: hash,
  revision: z.int().positive(), updatedAt: z.int().nonnegative(),
  tasksPending: z.boolean().optional(),
});
const garbageSchema = z.strictObject({
  entries: z.array(revision).max(20000),
  scenarios: z.array(z.string().uuid()).max(20000),
});
export const tombstoneLimit = 2048;
const headSchema = z.strictObject({
  entries: z.array(revision).max(20000), pending: z.array(hash).max(2048).optional(),
  purges: z.array(tombstone).max(tombstoneLimit).optional(),
  garbage: garbageSchema.optional(),
});
const indexSpec = { name: 'dshome_studio', version: 1, layout: 'single', tables: {
  manifests: { valueSchema: headSchema },
} };
const pageSpec = { name: 'dshome_studio_pages', version: 1, layout: 'per-record', tables: {
  chunks: { valueSchema: z.string().min(4).max(Math.ceil(pageSize / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/) },
} };
export const digest = value => createHash('sha256').update(value).digest('hex');
function damaged() { return problem('UNAVAILABLE', '工作台清单或数据块损坏，已停止读写，请保留原数据。'); }
function requireIntact(ok) { if (!ok) throw damaged(); }

// The current handle must reflect each write before the next step can rely on it.
async function putVerified(table, key, value) {
  await table.put(key, value);
  requireIntact(sameData(table.get(key), value));
}

function encode(board) {
  const refs = [], blocks = new Map();
  const write = part => {
    const bytes = Buffer.from(part);
    for (let start = 0; start < bytes.length; start += pageSize) {
      const value = bytes.subarray(start, start + pageSize).toString('base64');
      const id = digest(value);
      refs.push(id);
      blocks.set(id, value);
    }
  };
  // Independent row groups prevent a change in the first cell from rewriting
  // the tail of a sheet. Source and edited groups share identical page keys.
  const { base, data, ...rest } = board;
  write(JSON.stringify(rest).slice(0, -1));
  for (const [name, tables] of [['base', base], ['data', data]]) {
    write(`,"${name}":{`);
    let comma = '';
    for (const [key, rows] of Object.entries(tables)) {
      write(`${comma}${JSON.stringify(key)}:[`);
      for (let n = 0; n < rows.length; n += 512) {
        write((n ? ',' : '') + JSON.stringify(rows.slice(n, n + 512)).slice(1, -1));
      }
      write(']');
      comma = ',';
    }
    write('}');
  }
  write('}');
  return { refs, blocks };
}
function decode(entry, chunks) {
  let size = 0;
  try {
    const parts = entry.refs.map(id => {
      const value = chunks.get(id);
      requireIntact(value && digest(value) === id);
      const bytes = Buffer.from(value, 'base64');
      size += bytes.length;
      requireIntact(size <= boardLimit);
      return bytes;
    });
    const board = ensureBoard(JSON.parse(Buffer.concat(parts).toString('utf8')));
    requireIntact(Object.entries(summary(entry)).every(([k, v]) => board[k] === v));
    return board;
  } catch { throw damaged(); }
}

function verify(head, chunks) {
  requireIntact(headSchema.safeParse(head).success);
  const revisions = new Map(), liveRequests = new Set(), liveRefs = new Set();
  for (const item of head.entries) {
    requireIntact(!liveRequests.has(item.requestId) && item.revision === (revisions.get(item.id) ?? 0) + 1);
    revisions.set(item.id, item.revision);
    liveRequests.add(item.requestId);
    for (const id of item.refs) liveRefs.add(id);
  }
  for (const id of liveRefs) requireIntact(chunks.get(id) !== undefined);
  const pending = head.pending ?? [];
  const pendingSet = new Set(pending);
  requireIntact(pendingSet.size === pending.length);
  for (const id of pendingSet) requireIntact(!liveRefs.has(id));
  // A logically deleted revision may stay in garbage until physical cleanup
  // completes. Its chunks are optional, but must never collide with live work.
  const garbageRefs = new Set(), garbageRequests = new Set(), garbageRevisions = new Map();
  const garbage = head.garbage ?? { entries: [], scenarios: [] };
  requireIntact(head.entries.length + garbage.entries.length <= 20000);
  for (const item of garbage.entries) {
    requireIntact(!liveRequests.has(item.requestId) && !garbageRequests.has(item.requestId) &&
      !revisions.has(item.id) && item.revision === (garbageRevisions.get(item.id) ?? 0) + 1);
    garbageRevisions.set(item.id, item.revision);
    garbageRequests.add(item.requestId);
    for (const id of item.refs) {
      requireIntact(!pendingSet.has(id));
      garbageRefs.add(id);
    }
  }
  for (const id of garbage.scenarios) requireIntact(!revisions.has(id));
  for (const id of chunks.keys()) requireIntact(liveRefs.has(id) || garbageRefs.has(id) || pendingSet.has(id));
  const purgeRequests = new Set();
  for (const item of head.purges ?? []) {
    requireIntact(!purgeRequests.has(item.requestId) && !liveRequests.has(item.requestId) && !garbageRequests.has(item.requestId));
    requireIntact(!revisions.has(item.id));
    purgeRequests.add(item.requestId);
  }
}

// Only a durable manifest gives a snapshot visibility. A staging marker owns
// exactly the new, unreferenced keys, making even an interrupted batch safe to reap.
export async function transaction(facility, authorized, run, options = {}) {
  const write = options.write === true;
  let index, pages, auxiliary, result, error, publishing = false, scenarioWrite = false, head;
  const auth = () => check(authorized() === true, '操作已取消或授权失效。', 'DENIED');
  try {
    auth();
    index = await facility.open(indexSpec);
    auth();
    pages = await facility.open(pageSpec);
    auth();
    const table = index.table('manifests'), chunks = pages.table('chunks');
    head = table.get('owner') ?? { entries: [], pending: [] };
    verify(head, chunks);

    // Chunk reclamation is a prerequisite for clearing pending/garbage entries:
    // a failure here must keep the write from making the manifest inconsistent.
    async function sweepChunks({ pending, garbage, entries }) {
      const drop = new Set(pending);
      for (const entry of garbage?.entries ?? []) for (const id of entry.refs) drop.add(id);
      for (const entry of entries) for (const id of entry.refs) drop.delete(id);
      const keys = [...drop].filter(id => chunks.get(id) !== undefined);
      if (keys.length) await chunks.deleteMany(keys);
      requireIntact(keys.every(id => chunks.get(id) === undefined));
    }

    // Scenario documents live in a separate optional domain. Its failure must
    // not block unrelated writes: return the markers that still need cleanup
    // so the manifest keeps them without making live work fail forever.
    async function sweepScenarios(garbage) {
      const scenes = [...new Set(garbage?.scenarios ?? [])];
      if (!scenes.length) return [];
      try {
        auth();
        const experiments = await session.open(scenarioSpec, 'experiments');
        const existing = scenes.filter(id => experiments.get(id) !== undefined);
        if (existing.length) await experiments.deleteMany(existing);
        return existing.filter(id => experiments.get(id) !== undefined);
      } catch {
        return scenes;
      }
    }

    async function commitHead(next) {
      await session.commit(table, 'owner', next);
      head = next;
    }

    // Writes finish any published-but-uncleaned purge (or interrupted staging
    // marker) before running. Reads never write and receipt never triggers GC.
    async function recover() {
      const garbage = head.garbage;
      const pending = head.pending ?? [];
      const hasGarbage = !!(garbage && ((garbage.entries?.length ?? 0) > 0 || (garbage.scenarios?.length ?? 0) > 0));
      if (!hasGarbage && pending.length === 0) return;
      publishing = true;
      await sweepChunks(head);
      const remainingScenarios = await sweepScenarios(garbage);
      const changed = pending.length > 0 || (garbage?.entries?.length ?? 0) > 0 ||
        remainingScenarios.length !== (garbage?.scenarios?.length ?? 0);
      if (changed) {
        auth();
        const next = { entries: head.entries, pending: [] };
        if (head.purges?.length) next.purges = head.purges;
        if (remainingScenarios.length) next.garbage = { entries: [], scenarios: remainingScenarios };
        check(headSchema.safeParse(next).success, '工作台清单损坏。', 'UNAVAILABLE');
        await commitHead(next);
      }
      publishing = false;
    }

    async function publish(board, requestId, signature) {
      const { refs, blocks } = encode(board);
      const entry = { ...summary(board), requestId, digest: signature, refs };
      // Recovery may leave scenario cleanup markers. Carry them through every step.
      requireIntact(!head.pending?.length && !head.garbage?.entries.length);
      const next = { ...head, entries: [...head.entries, entry], pending: [] };
      check(headSchema.safeParse(next).success, '工作台历史版本或分块数量超限。', 'CAPACITY');
      guardJson(next, 8 * MIB);
      const pending = [];
      let capacity = 256 * MIB;
      for (const [, value] of chunks.entries()) capacity -= value.length;
      for (const [id, value] of blocks) {
        const current = chunks.get(id);
        if (current !== undefined) requireIntact(value === current);
        else { pending.push(id); capacity -= value.length; }
      }
      check(capacity >= 0, '工作台独立数据区（256 MiB）已满，请缩小数据范围。', 'CAPACITY');
      auth();
      if (pending.length) {
        const staging = { ...head, pending };
        await putVerified(table, 'owner', staging);
        try {
          for (const id of pending) {
            auth();
            await putVerified(chunks, id, blocks.get(id));
          }
          auth();
        } catch (e) {
          // The old pointer is still authoritative. Failed cleanup leaves the
          // journal above for a fresh handle, never a partially visible board.
          try {
            await sweepChunks(staging);
            await putVerified(table, 'owner', head);
          } catch { /* quarantined unit: the next open must read the journal */ }
          throw e;
        }
      }
      await commitHead(next);
      return board;
    }

    // The first manifest put is the logical commit of a purge. Any later
    // cleanup failure is reported as UNCERTAIN; retrying the same request or
    // any later write finishes removing garbage without reviving the target.
    async function purge({ id, requestId, digest: signature, revision: targetRevision, updatedAt, entries: targetEntries, trackTasks }) {
      auth();
      const remaining = head.entries.filter(entry => entry.id !== id);
      const garbage = {
        entries: [...(head.garbage?.entries ?? []), ...targetEntries],
        scenarios: [...new Set([...(head.garbage?.scenarios ?? []), id])],
      };
      const garbageIds = new Set([...garbage.scenarios, ...garbage.entries.map(entry => entry.id)]);
      const tomb = { id, requestId, digest: signature, revision: targetRevision, updatedAt };
      if (trackTasks) tomb.tasksPending = true;
      const purges = [...(head.purges ?? []), tomb];
      while (purges.length > tombstoneLimit) {
        const index = purges.findIndex(item => !item.tasksPending && !garbageIds.has(item.id));
        check(index >= 0, '工作台历史版本或删除回执数量超限。', 'CAPACITY');
        purges.splice(index, 1);
      }
      const pending = head.pending ?? [];
      const next = { entries: remaining, pending, purges, garbage };
      check(remaining.length + garbage.entries.length <= 20000, '工作台历史版本或分块数量超限。', 'CAPACITY');
      check(headSchema.safeParse(next).success, '工作台历史版本或分块数量超限。', 'CAPACITY');
      guardJson(next, 8 * MIB);
      await commitHead(next);
      await sweepChunks(head);
      const remainingScenarios = await sweepScenarios(garbage);
      // The logical delete is already published. Failing to clean the optional
      // scenario domain leaves its marker in garbage and surfaces UNCERTAIN;
      // retries (or any later write) finish it without reviving this board.
      if (remainingScenarios.length) throw Error('scenario cleanup pending');
      auth();
      const cleared = { entries: remaining, pending: [] };
      if (purges.length) cleared.purges = purges;
      check(headSchema.safeParse(cleared).success, '工作台历史版本或删除回执数量超限。', 'CAPACITY');
      guardJson(cleared, 8 * MIB);
      await commitHead(cleared);
      return { purged: { id, revision: targetRevision, updatedAt } };
    }

    const session = {
      async open(spec, name) {
        auth();
        if (auxiliary) {
          const previous = auxiliary;
          auxiliary = undefined;
          await previous.close();
        }
        auxiliary = await facility.open(spec);
        auth();
        return auxiliary.table(name);
      },
      async commit(target, key, value) {
        auth();
        publishing = true;
        scenarioWrite = target !== table;
        await putVerified(target, key, value);
      },
      purges: () => head.purges ?? [],
      async markTasks(ids, pending) {
        const purges = session.purges().map(tomb => {
          if (!ids.has(tomb.id) || tomb.tasksPending === (pending || undefined)) return tomb;
          // A settled v1 receipt must omit this key. Older readers are strict.
          const { tasksPending, ...receipt } = tomb;
          return pending ? { ...receipt, tasksPending: true } : receipt;
        });
        if (purges.every((tomb, i) => tomb === head.purges[i])) return;
        const next = { ...head, purges };
        guardJson(next, 8 * MIB);
        await commitHead(next);
      },
      cleanupPending: id => (head.garbage?.entries ?? []).some(entry => entry.id === id) ||
        (head.garbage?.scenarios ?? []).includes(id),
      purge,
    };
    if (write) await recover();
    result = await run(head.entries, entry => decode(entry, chunks), publish, session);
  } catch (e) { error = e; }
  finally {
    try { await auxiliary?.close(); } catch (e) { error ??= e; }
    try { await pages?.close(); } catch (e) { error ??= e; }
    try { await index?.close(); } catch (e) { error ??= e; }
  }
  if (publishing && (error || !authorized())) throw problem('UNCERTAIN', scenarioWrite ? '保存结果不明，请重新读取试算情景。' : '保存结果不明，请先查询操作回执。');
  if (error?.publicMessage) throw error;
  if (error) throw problem('UNAVAILABLE', '工作台存储不可用，未确认新版本。');
  auth();
  return result;
}
