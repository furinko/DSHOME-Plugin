import { commandSchema, WHALE_TYPERT } from './wire.mjs';
import { createStore, failure, unavailable, closed } from './store.mjs';
import { createWhaleTool, toolName } from './tool.mjs';
import { createManuscripts } from './manuscript-host.mjs';
import { manuscriptTool } from './manuscript-tool.mjs';
import { manuscriptCommand } from './manuscript.mjs';

// Cordis supplies the invocation-scoped context through the tracker. No
// additional Cordis runtime is bundled, and no authority travels in a command.
export class WhaleService {
  constructor(ctx) {
    this.ctx = ctx;
    this.sessions = ctx.sessions;
    const name = 'dshomeWhale';
    Object.defineProperty(this, Symbol.for('cordis.tracker'), { value: { associate: name, property: 'ctx' } });
    this.typertRemote = Object.freeze({ service: this, serviceKey: name, namespace: name });
    ctx.provide(name, this);
  }

  async run(agent, cmd, signal) {
    const peer = this.ctx.invocation?.peer;
    if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted) return failure('鲸鱼仅对已认证的本地使用者开放。');
    const lifetime = signal && peer.signal ? AbortSignal.any([signal, peer.signal]) : signal ?? peer.signal;
    if (cmd?.action === 'manuscript') {
      const parsed = manuscriptCommand.safeParse(cmd);
      if (!peer.signal || !parsed.success || !this.desk?.enabled) return failure('书库未启用或参数无效。');
      const { request, source } = parsed.data;
      const value = await this.desk.request(agent, request, source, lifetime);
      if (lifetime.aborted || peer.principal.kind !== 'owner') return failure(closed);
      return { ok: true, source, manuscript: JSON.stringify(value) };
    }
    const result = await this.execute(agent, cmd, lifetime);
    if (!result.ok || !result.scenes) return result;
    let toolAvailable = false;
    try { toolAvailable = !!this.tools?.get(toolName, agent); }
    catch { /* No selected native registry. */ }
    const novelSource = this.desk?.enabled && peer.signal && await this.desk.source(agent, lifetime);
    if (lifetime?.aborted || peer.principal.kind !== 'owner' || agent.session !== this.sessions.get(agent.id)) return failure(closed);
    return { ...result, toolAvailable, ...(novelSource ? { novelSource } : {}) };
  }

  async execute(agent, cmd, signal) {
    const id = agent?.id;
    if (typeof id !== 'string' || !id || !id.isWellFormed() || signal?.aborted) return failure(closed);
    const session = this.sessions.get(id);
    if (!session || session.id !== id || agent.session !== session) return failure(closed);
    if (!this.store) return failure(unavailable);
    const parsed = commandSchema.safeParse(cmd);
    if (!parsed.success || parsed.data.action === 'manuscript') return failure('请核对操作、参数、标识符及修订号，不要传入无关字段。');
    const result = await this.store.run(session, parsed.data, signal);
    return signal?.aborted || this.sessions.get(id) !== session ? failure(closed) : result;
  }
}

export function applyWhale(ctx) {
  const service = new WhaleService(ctx);
  service.desk = createManuscripts(ctx);
  ctx.effect(() => service.desk.close);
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
    if (service.desk.enabled) tools.register(manuscriptTool(service.desk));
    service.tools = tools;
    scope.effect(() => () => { if (service.tools === tools) service.tools = undefined; });
  });
}
