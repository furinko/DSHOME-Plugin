import { commandSchema, WHALE_TYPERT } from './wire.mjs';
import { createStore, failure, unavailable, closed } from './store.mjs';
import { createWhaleTool, toolName } from './tool.mjs';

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
    const result = await this.execute(agent, cmd, lifetime);
    if (!result.ok || !result.scenes) return result;
    let toolAvailable = false;
    try { toolAvailable = !!this.tools?.get(toolName, agent); }
    catch { /* No selected native registry. */ }
    return { ...result, toolAvailable };
  }

  async execute(agent, cmd, signal) {
    const id = agent?.id;
    if (typeof id !== 'string' || !id || !id.isWellFormed() || signal?.aborted) return failure(closed);
    const session = this.sessions.get(id);
    if (!session || session.id !== id || agent.session !== session) return failure(closed);
    if (!this.store) return failure(unavailable);
    const parsed = commandSchema.safeParse(cmd);
    if (!parsed.success) return failure('请核对操作、参数、标识符及修订号，不要传入无关字段。');
    const result = await this.store.run(session, parsed.data, signal);
    return signal?.aborted || this.sessions.get(id) !== session ? failure(closed) : result;
  }
}

export function applyWhale(ctx) {
  const service = new WhaleService(ctx);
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
