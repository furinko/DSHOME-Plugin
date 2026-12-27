import { z } from 'zod';
import { guardJson, MIB, problem } from './model.mjs';

// Private to the Host. Paths never enter Board revisions or portable definitions.
const text = max => z.string().min(1).max(max);
const nonnegative = z.int().nonnegative();
const digest = z.string().regex(/^[0-9a-f]{64}$/i);
const evidence = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['changed', 'presented']), root: nonnegative.max(5), path: text(512) }),
  z.strictObject({ kind: z.literal('command'), tool: text(64), exitCode: z.int().nullable() }),
  z.strictObject({ kind: z.literal('failed'), tool: text(64) }),
]);
const run = z.strictObject({
  id: text(128), stepId: text(128).nullish(), treeId: text(128).optional(), resultRevision: z.int().positive().optional(),
  mode: z.enum(['plan', 'execute', 'chat', 'sync']), turn: nonnegative.nullable(),
  status: z.enum(['queued', 'running', 'completed', 'aborted', 'blocked', 'error', 'unknown']),
  at: nonnegative, summary: z.string().max(600), evidence: z.array(evidence).max(24),
});
const step = z.strictObject({
  id: text(128), title: text(240), priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
  status: z.enum(['pending', 'active', 'done', 'blocked', 'paused']),
});
const project = z.strictObject({
  id: z.string().uuid(), sessionId: text(128),
  scope: z.strictObject({ table: text(48), rowId: text(256), key: digest }).nullable(),
  roots: z.array(z.strictObject({ label: text(48), path: text(2048), identity: digest })).min(1).max(6),
  goal: text(2000), updatedAt: nonnegative, treeId: text(128).nullish(), plan: z.array(step).max(32), runs: z.array(run).max(8),
  pending: nonnegative, commit: z.strictObject({ revision: z.int().positive(), count: nonnegative }).nullable(),
});
const document = z.strictObject({ version: nonnegative, items: z.array(project).max(32) });
const documentLimit = 2 * MIB;
export const projectSpec = { name: 'dshome_studio_projects', version: 1, layout: 'single', tables: {
  projects: { valueSchema: document },
} };

export async function projectDocument(session, board, update) {
  const { id } = board;
  const table = await session.open(projectSpec, 'projects');
  const raw = table.get(id);
  const current = raw === undefined ? { version: 0, items: [] } : raw;
  let next;
  try {
    guardJson(current, documentLimit);
    next = document.parse(current);
  } catch { throw problem('UNAVAILABLE', '工作台项目记录不可用，已保留原数据。'); }
  if (!update) return next;
  const result = update(next, board);
  if (result === false) return structuredClone(current);
  if (typeof result?.then === 'function') {
    Promise.resolve(result).catch(() => {});
    throw problem('INVALID', '项目更新必须同步完成。');
  }
  next.version = current.version + 1;
  guardJson(next, documentLimit);
  const parsed = document.safeParse(next);
  if (!parsed.success) {
    if (parsed.error.issues.some(issue => issue.code === 'too_big' && issue.origin === 'array')) {
      throw problem('CAPACITY', '项目记录超出容量限制。');
    }
    throw problem('INVALID', '项目记录格式无效。');
  }
  const other = [...table.entries()].filter(([key]) => key !== id);
  guardJson([...other, [id, parsed.data]], 8 * MIB);
  await session.commit(table, id, parsed.data, '项目绑定与进度');
  return parsed.data;
}
