import { createHash } from 'node:crypto';
import { z } from 'zod';
import { applyCommand, validateScene } from './engine.mjs';
import { commandSchema, WHALE_TYPERT } from './host-wire.mjs';
import { createWhaleTool } from './host-tool.mjs';

const failure = error => ({ ok: false, error });
const unavailable = '鲸鱼存储不可用，无法确认数据状态。请恢复存储后刷新核对。';
const closed = '当前会话不可用或已切换，请重新打开鲸鱼。';
const valueSchema = z.custom(validateScene);
const summary = ({ id, title, revision, rows }) => ({ id, title, revision, rowCount: rows.length });

// Use a single, authoritative unit per session. DSH's JSON backend atomically
// replaces it and rejects malformed content, unlike its disposable per-record layout.
function createStore(facility, sessions) {
  const queues = new Map();
  let disposed = false;
  async function perform(session, cmd, signal) {
    const active = () => !disposed && !signal?.aborted && sessions.get(session.id) === session;
    if (!active()) return failure(closed);
    const name = 'dshome_whale_' + createHash('sha256').update(session.id).digest('hex');
    const domain = await facility.open({ name, version: 1, layout: 'single', tables: { scenes: { valueSchema } } });
    try {
      if (!active()) return failure(closed);
      const table = domain.table('scenes');
      const scenes = [];
      for (const [key, value] of table.entries()) {
        if (key !== value.id) return failure('场景索引损坏，未改动数据。');
        if (cmd.action === 'list') scenes.push(summary(value));
      }
      if (cmd.action === 'list') return { ok: true, scenes };
      let next = table.get(cmd.id) ?? null;
      if (cmd.action === 'get') {
        if (!next) return failure('未找到场景，请先列出当前会话的工具。');
      } else {
        if (cmd.action === 'create' && !next && table.size >= 32) return failure('每个会话最多创建 32 个鲸鱼工具。');
        try { next = applyCommand(next, cmd); }
        catch (error) { return failure(error.message); }
        if (!active()) return failure(closed);
        await table.put(cmd.id, next);
      }
      const { history, ...scene } = next;
      return { ok: true, scene: { ...scene, canUndo: history.length > 0 } };
    } finally {
      // A failed write may have replaced the file already. Reopen for the next
      // request rather than retaining an uncertain memory projection.
      await domain.close();
    }
  }
  return {
    run(session, cmd, signal) {
      if (disposed) return Promise.resolve(failure(unavailable));
      // Serialize the complete read / revision check / durable write, not just put().
      const previous = queues.get(session.id) ?? Promise.resolve();
      const run = previous.then(() => perform(session, cmd, signal)).catch(() => failure(unavailable));
      queues.set(session.id, run);
      return run.finally(() => { if (queues.get(session.id) === run) queues.delete(session.id); });
    },
    async close() { disposed = true; await Promise.all(queues.values()); },
  };
}

// A public TypertGatewayBinding with Cordis Service.tracker, without bundling
// another Cordis runtime. The Gateway binds this.ctx to this invocation only.
export class WhaleService {
  constructor(ctx) {
    this.ctx = ctx;
    const name = 'dshomeWhale';
    Object.defineProperty(this, Symbol.for('cordis.tracker'), { value: { associate: name, property: 'ctx' } });
    this.typertRemote = Object.freeze({ service: this, serviceKey: name, namespace: name });
    ctx.provide(name, this);
  }
  async run(agent, cmd, signal) {
    const peer = this.ctx.invocation?.peer;
    if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted) return failure('鲸鱼仅对已认证的本地使用者开放。');
    const value = await this.execute(agent, cmd, signal);
    if (value.ok && value.scenes) {
      let toolAvailable = false;
      try { toolAvailable = !!this.tools?.get('dshome_whale', agent); }
      catch { /* No selected native registry. */ }
      return { ...value, toolAvailable };
    }
    return value;
  }
  async execute(agent, cmd, signal) {
    const id = agent?.id;
    if (typeof id !== 'string' || !id || !id.isWellFormed() || signal?.aborted) return failure(closed);
    const session = this.sessions.get(id);
    if (!session || session.id !== id || (agent.session && agent.session !== session)) return failure(closed);
    if (!this.store) return failure(unavailable);
    const parsed = commandSchema.safeParse(cmd);
    if (!parsed.success) return failure('请检查操作所需的参数、列名和修订号，不要传入无关字段。');
    return this.store.run(session, parsed.data, signal);
  }
}

export function applyWhale(ctx) {
  const service = new WhaleService(ctx);
  service.sessions = ctx.sessions;
  ctx.typert.register(WHALE_TYPERT);
  ctx.inject(['storageDomain'], scope => {
    const store = createStore(scope.storageDomain, service.sessions);
    service.store = store;
    scope.effect(() => () => {
      if (service.store === store) service.store = undefined;
      return store.close();
    });
  });
  ctx.inject(['tools'], scope => {
    const tools = scope.tools;
    tools.register(createWhaleTool(service));
    service.tools = tools;
    scope.effect(() => () => { if (service.tools === tools) service.tools = undefined; });
  });
}
