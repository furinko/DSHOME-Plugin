import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { byteLength, isKey, MIB } from '../../whale/data.mjs';
import { validateScene as validateLegacy } from '../../whale/engine.mjs';
import { applyCommand, upgradeV1, validateScene } from '../scene/index.mjs';
import { resultSchema } from './wire.mjs';

export const failure = error => ({ ok: false, error });
export const unavailable = '鲸鱼存储不可用或数据损坏，无法确认状态。请恢复存储后重新读取，勿重复提交。';
export const closed = '当前会话不可用或已切换，请重新打开「会话工作台」并核对场景 ID 和修订号。';
const conflict = '场景修订冲突，请重新读取并核对后再修改。';
const changed = '场景冲突：原版场景与当前场景同名或来源已变化，请先核对两个版本，不会自动覆盖。';
const missing = '当前会话未找到该场景，请先列出可用场景。';
const hash = value => createHash('sha256').update(value).digest('hex');
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const legacySchema = z.custom(validateLegacy);
const sourceSchema = z.strictObject({ revision: z.number().int().positive(), digest });
const maxScenes = 32;
// A v1 record may already contain 10 snapshots / 2 MiB. Leave room for all
// ten upgraded snapshots AND the original head on the migration write.
const maxSteps = 16, maxHistoryBytes = 6 * MIB;
const sceneSchema = z.custom(value => !!validateScene(value));
const entitySchema = z.strictObject({
  entityId: z.uuid(),
  binding: z.strictObject({ scope: digest, id: z.string().refine(isKey) }),
  source: sourceSchema.nullable(),
  scene: sceneSchema,
  history: z.array(sceneSchema).max(maxSteps),
}).refine(record => {
  const { binding, history, scene, source } = record;
  if (scene.id !== binding.id || (source && source.revision >= scene.revision)) return false;
  let previous = 0;
  for (const item of history) {
    if (item.id !== binding.id || item.revision <= previous || item.revision >= scene.revision) return false;
    previous = item.revision;
  }
  return byteLength(JSON.stringify(history)) <= maxHistoryBytes;
});

const summary = ({ scene, history }) => ({
  id: scene.id, title: scene.title, revision: scene.revision, rowCount: scene.rows.length, canUndo: history.length > 0,
});
const result = record => resultSchema.parse({ ok: true, scene: { ...record.scene, ...summary(record) } });

function upgrade(record, fingerprint) {
  const { id, revision, history } = record;
  // Legacy snapshots carry no revision stamps. Assign their stack positions
  // below the real head; only the head is ever a public concurrency token.
  return {
    source: { revision, digest: fingerprint },
    scene: upgradeV1(record),
    history: history.map((data, i) => upgradeV1({ ...data, id, revision: revision - history.length + i, history: [] })),
  };
}

function transition(previous, cmd) {
  const history = previous?.history.slice() ?? [];
  if (cmd.action === 'undo') {
    if (!history.length) throw Error('没有可撤销的操作。');
    const revision = previous.scene.revision + 1;
    if (!Number.isSafeInteger(revision)) throw Error('场景修订已达上限。');
    return { scene: validateScene({ ...history.pop(), revision }), history };
  }
  const scene = applyCommand(previous?.scene ?? null, cmd);
  if (previous) {
    history.push(previous.scene);
    let bytes = byteLength(JSON.stringify(history));
    while (history.length > maxSteps || bytes > maxHistoryBytes) {
      if (!previous.entityId) throw Error('旧版历史无法完整迁移，未保存更改。');
      bytes -= byteLength(JSON.stringify(history.shift())) + 1;
    }
  }
  return { scene, history };
}

// A partition limits disk reads to the live session. Random entity identity,
// binding, provenance and undo stack form ONE durable replacement: the Domain
// API does not provide transactions across records, tables or domains.
export function createStore(facility, sessions) {
  const queues = new Map(), seen = new WeakMap();
  let disposed = false;

  async function perform(session, cmd, signal) {
    const active = () => !disposed && !signal?.aborted && sessions.get(session.id) === session;
    if (!active()) return failure(closed);
    const scope = hash(session.id);
    const current = await facility.open({ name: 'dshome_entities_' + scope, version: 2, layout: 'single',
      tables: { entities: { valueSchema: entitySchema } } });
    let legacy;
    try {
      if (!active()) return failure(closed);
      const table = current.table('entities'), records = new Map();
      for (const [key, value] of table.entries()) {
        if (value.entityId !== key || value.binding.scope !== scope || records.has(value.binding.id)) return failure(unavailable);
        records.set(value.binding.id, value);
      }
      // The installed JSON backend's single layout never materializes a unit
      // on open. Do not use per-record bootstrap, backup-and-skip, or put on v1.
      legacy = await facility.open({ name: 'dshome_whale_' + scope, version: 1, layout: 'single',
        tables: { scenes: { valueSchema: legacySchema } } });
      if (!active()) return failure(closed);
      const observed = seen.get(session) ?? new Map();
      seen.set(session, observed);
      for (const [id, value] of legacy.table('scenes').entries()) {
        if (value.id !== id) return failure(unavailable);
        const fingerprint = hash(JSON.stringify(value));
        if (records.has(id)) {
          const { source } = records.get(id);
          if (source?.digest !== fingerprint || source.revision !== value.revision) return failure(changed);
        } else {
          if (id === cmd.id && cmd.action !== 'get' && observed.has(id) && observed.get(id) !== fingerprint) {
            return failure(changed);
          }
          records.set(id, upgrade(value, fingerprint));
        }
      }
      if (records.size > maxScenes) return failure(unavailable);
      if (cmd.action === 'list') {
        // A passive refresh must not silently acknowledge external changes
        // to a previously opened source that kept its revision number.
        for (const [id, value] of records) {
          if (!value.entityId && !observed.has(id)) observed.set(id, value.source.digest);
        }
        return { ok: true, scenes: Array.from(records.values(), summary) };
      }
      const previous = records.get(cmd.id);
      if (cmd.action === 'get') {
        if (!previous) return failure(missing);
        if (!previous.entityId) observed.set(cmd.id, previous.source.digest);
        return result(previous);
      }
      if (cmd.action === 'create') {
        if (previous || observed.has(cmd.id)) return failure('场景 ID 已存在或来源已变化，请使用新的 ID。');
        if (records.size >= maxScenes) return failure('每个会话最多创建 32 个鲸鱼场景。');
      } else {
        if (!previous) return failure(missing);
        if (cmd.expectedRevision !== previous.scene.revision) return failure(conflict);
      }
      let next;
      try { next = transition(previous, cmd); }
      catch (error) { return failure(error.message); }
      const entityId = previous?.entityId ?? randomUUID();
      if (!previous?.entityId && table.get(entityId)) return failure(unavailable);
      // Domain.put does not validate on write. Validate both what we persist
      // and what we'll send before firing the only side effect.
      const record = entitySchema.parse({ entityId, binding: { scope, id: cmd.id }, source: previous?.source ?? null, ...next });
      const response = result(record);
      if (!active()) return failure(closed);
      await table.put(entityId, record);
      observed.delete(cmd.id);
      return active() ? response : failure(closed);
    } finally {
      // Even a rejected publish may have landed. Always release both handles
      // before unblocking the next request, which must read the actual state.
      try { await legacy?.close(); } finally { await current.close(); }
    }
  }

  return {
    run(session, cmd, signal) {
      if (disposed) return Promise.resolve(failure(closed));
      const tail = queues.get(session.id) ?? Promise.resolve();
      const run = tail.then(() => perform(session, cmd, signal)).catch(() => failure(unavailable));
      queues.set(session.id, run);
      return run.finally(() => { if (queues.get(session.id) === run) queues.delete(session.id); });
    },
    async close() { disposed = true; await Promise.all(queues.values()); },
  };
}
