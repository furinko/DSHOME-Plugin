import { createHash } from 'node:crypto';
import { z } from 'zod';
import { check, ensureBoard, guardJson, MIB, problem, summary, boardLimit } from './model.mjs';

// The DSH JSON backend treats unreadable per-record documents as absent. Keep
// authoritative manifests in a separate, strict single unit; never interpret
// missing referenced pages as an empty table, or collect an unowned page.
const pageSize = 128 * 1024;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const revision = z.strictObject({
  id: z.string().uuid(), name: z.string().min(1).max(512), project: z.string().max(512),
  revision: z.int().positive(), updatedAt: z.int().nonnegative(), requestId: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/),
  digest: hash, refs: z.array(hash).min(1).max(2048),
});
const headSchema = z.strictObject({
  entries: z.array(revision).max(20000), pending: z.array(hash).max(2048),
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
  const revisions = new Map(), seen = new Set(), used = new Set();
  for (const item of head.entries) {
    requireIntact(!seen.has(item.requestId) && item.revision === (revisions.get(item.id) ?? 0) + 1);
    revisions.set(item.id, item.revision);
    seen.add(item.requestId);
    for (const id of item.refs) used.add(id);
  }
  for (const id of used) requireIntact(chunks.get(id) !== undefined);
  for (const id of head.pending) requireIntact(!used.has(id));
  const pending = new Set(head.pending);
  for (const id of chunks.keys()) requireIntact(used.has(id) || pending.has(id));
}

// Only a durable manifest gives a snapshot visibility. A staging marker owns
// exactly the new, unreferenced keys, making even an interrupted batch safe to reap.
export async function transaction(facility, authorized, run) {
  let index, pages, auxiliary, result, error, publishing = false;
  const auth = () => check(authorized() === true, '操作已取消或授权失效。', 'DENIED');
  try {
    auth();
    index = await facility.open(indexSpec);
    auth();
    pages = await facility.open(pageSpec);
    auth();
    const table = index.table('manifests'), chunks = pages.table('chunks');
    const head = table.get('owner') ?? { entries: [], pending: [] };
    verify(head, chunks);
    async function publish(board, requestId, signature) {
      const { refs, blocks } = encode(board);
      const entry = { ...summary(board), requestId, digest: signature, refs };
      const next = { entries: [...head.entries, entry], pending: [] };
      check(headSchema.safeParse(next).success, '工作台历史版本或分块数量超限。', 'CAPACITY');
      guardJson(next, 8 * MIB);
      if (head.pending.length) {
        auth();
        await chunks.deleteMany(head.pending.filter(id => chunks.get(id) !== undefined));
      }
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
        await table.put('owner', { entries: head.entries, pending });
        try {
          for (const id of pending) {
            auth();
            await chunks.put(id, blocks.get(id));
          }
          auth();
        } catch (e) {
          // The old pointer is still authoritative. Failed cleanup leaves the
          // journal above for a fresh handle, never a partially visible board.
          try {
            await chunks.deleteMany(pending.filter(id => chunks.get(id) !== undefined));
            await table.put('owner', { entries: head.entries, pending: [] });
          } catch { /* quarantined unit: the next open must read the journal */ }
          throw e;
        }
      }
      auth();
      publishing = true;
      await table.put('owner', next);
      return board;
    }
    const session = {
      async open(spec, name) {
        auth();
        auxiliary = await facility.open(spec);
        auth();
        return auxiliary.table(name);
      },
      async commit(target, key, value) {
        auth();
        publishing = true;
        await target.put(key, value);
      },
    };
    result = await run(head.entries, entry => decode(entry, chunks), publish, session);
  } catch (e) { error = e; }
  finally {
    try { await auxiliary?.close(); } catch (e) { error ??= e; }
    try { await pages?.close(); } catch (e) { error ??= e; }
    try { await index?.close(); } catch (e) { error ??= e; }
  }
  if (publishing && (error || !authorized())) throw problem('UNCERTAIN', auxiliary ? '保存结果不明，请重新读取试算情景。' : '保存结果不明，请先查询操作回执。');
  if (error?.publicMessage) throw error;
  if (error) throw problem('UNAVAILABLE', '工作台存储不可用，未确认新版本。');
  auth();
  return result;
}
