import { affectedBoardIds, applyCommand, emptyState } from './core/index.mjs';
import { createAI } from './ai/index.mjs';
import { isStudioWrite, PLATFORM_TYPERT, requestSchema, resultSchema, service, stateSchema, studioCode } from './wire.mjs';

const failure = (code, error) => ({ ok: false, code, error });
const denied = failure('denied', '仅已认证的本机使用者可以打开鲸鱼中心。');
const unavailable = failure('unavailable', '鲸鱼存储不可用或格式不兼容，未覆盖原内容。请检查后重新读取。');
const uncertain = failure('uncertain', '保存结果未知，请先核对最新状态，不要重复提交。');
const conflict = failure('conflict', '工作现场已变化，请先核对最新状态，再决定如何处理草稿。');
const invalid = failure('invalid', '操作或数据不符合工作台规则，请检查输入。');
const spec = {
  name: 'dshome_platform', version: 1, layout: 'single', tables: { catalogs: { valueSchema: stateSchema } },
};

// DSH rc.5 exposes a single {kind:'owner'} per profile, not an account id.
// Peer ids are transient and there is no caller-supplied partition selector.
const userId = 'owner';

// A single handle at a time, including first write. Close even on failed put:
// an unknown outcome quarantines the domain until a new open sees the medium.
export function createCatalog(facility, onApplied) {
  const life = new AbortController();
  let tail = Promise.resolve();
  async function transact(request, authorized) {
    const write = request.action === 'dispatch';
    let domain, publishing = false;
    try {
      if (!authorized()) return denied;
      domain = await facility.open(spec);
      if (!authorized()) return denied;
      const table = domain.table('catalogs');
      const current = table.get(userId) ?? emptyState();
      if (!write) return { ok: true, state: structuredClone(current) };
      if (request.expectedRevision !== current.revision) return conflict;
      let state;
      try {
        state = applyCommand(current, request.command);
        if (state.revision !== current.revision + 1 || !stateSchema.safeParse(state).success) return invalid;
      } catch (error) {
        if (error.code === 'CAPACITY') return failure('capacity', '保存将超过目录容量（16 MiB）。请另存草稿，并减少已保存内容。');
        return error.code === 'STALE' ? conflict : failure('invalid', error.message?.slice(0, 512) || invalid.error);
      }
      if (!authorized()) return denied;
      publishing = true;
      await table.put(userId, state);
      if (!authorized()) return uncertain;
      // Lifecycle commands may invalidate in-memory Studio upgrade drafts for
      // legacy boards. This is a best-effort hint; the persisted revision and
      // Studio's own legacy checks stay authoritative, and failure never
      // changes the platform result or blocks its transaction.
      try { onApplied?.(current, request.command); } catch { /* best effort */ }
      return { ok: true, state: structuredClone(state) };
    } catch { return publishing ? uncertain : unavailable; }
    finally { await domain?.close(); }
  }
  return {
    signal: life.signal,
    run(request, authorized) {
      const task = tail.then(() => transact(request, () => !life.signal.aborted && authorized()))
        .catch(() => request.action === 'dispatch' ? uncertain : unavailable);
      tail = task.then(() => {});
      return task;
    },
    close() { life.abort(); return tail; },
  };
}

export class PlatformService {
  constructor(ctx) {
    this.ctx = ctx;
    this.grants = new WeakMap();
    Object.defineProperty(this, Symbol.for('cordis.tracker'), { value: { associate: service, property: 'ctx' } });
    this.typertRemote = Object.freeze({ service: this, serviceKey: service, namespace: service });
    ctx.provide(service, this);
  }

  async run(request, signal) {
    let peer;
    // A local service caller has no invocation context. Cordis may throw on
    // that property rather than returning undefined outside the Gateway.
    try { peer = this.ctx.invocation?.peer; } catch { return denied; }
    const scope = this.scope;
    const peerSignal = peer?.signal;
    if (!peerSignal) return denied;
    if (peer.principal?.kind !== 'owner' || peerSignal.aborted) {
      // A short demotion can begin and end between job monitor ticks. Fence
      // in-flight authorizations as well as revoking the peer's existing jobs.
      this.grants.delete(peerSignal);
      scope?.studio?.revoke?.(peerSignal);
      return denied;
    }
    if (signal?.aborted) return denied;
    if (!scope) return unavailable;
    if (!this.grants.has(peerSignal)) this.grants.set(peerSignal, {});
    const grant = this.grants.get(peerSignal);
    const lifetime = AbortSignal.any([peerSignal, signal, scope.catalog.signal].filter(Boolean));
    const owner = () => this.grants.get(peerSignal) === grant && !peerSignal.aborted && !scope.catalog.signal.aborted &&
      peer.principal?.kind === 'owner' && peer.signal === peerSignal && scope === this.scope;
    const authorized = () => !lifetime.aborted && owner();
    const parsed = requestSchema.safeParse(request);
    if (!parsed.success) return invalid;
    request = parsed.data;
    if (request.action === 'studio') {
      // The RPC may finish before the task. Only the original connection signal
      // can identify its owner and revoke access after the start receipt.
      const lost = isStudioWrite(request) ? failure('UNCERTAIN', uncertain.error) : denied;
      try {
        const studio = await scope.studio.run(request.request, lifetime, peerSignal, owner);
        if (!authorized()) return lost;
        const reply = resultSchema.safeParse({ ok: true, studio });
        return reply.success ? reply.data : failure('UNCERTAIN', uncertain.error);
      } catch (error) {
        if (!authorized()) return lost;
        const code = studioCode.safeParse(error?.code);
        const message = code.success && typeof error.publicMessage === 'string' && error.publicMessage.slice(0, 512);
        return failure(code.success ? code.data : 'FAILED', message || '工作台操作未完成，请核对最新状态。');
      }
    }
    if (request.action !== 'ai') {
      const reply = await scope.catalog.run(request, authorized);
      return authorized() ? reply : request.action === 'dispatch' ? uncertain : denied;
    }

    // Never retain the transaction lock while waiting for a model, a stop
    // request or user action. Every assistant guard rereads the current state.
    const load = async () => {
      const result = await scope.catalog.run({ action: 'load' }, authorized);
      if (!result.ok || !authorized()) throw Error('unavailable');
      return result.state;
    };
    try {
      const result = await scope.ai.run({ userId, load, request: request.request, signal: lifetime });
      if (!authorized()) return denied;
      const reply = resultSchema.safeParse({ ok: true, result });
      return reply.success ? reply.data : invalid;
    } catch (error) {
      if (!authorized()) return denied;
      const detail = typeof error?.publicMessage === 'string' && error.publicMessage.slice(0, 512);
      return failure('ai', detail || '助手暂时不可用，请核对模型和授权。');
    }
  }
}

export function applyPlatform(ctx, createStudioHost) {
  const platform = new PlatformService(ctx);
  ctx.typert.register(PLATFORM_TYPERT);
  ctx.inject(['storageDomain'], child => {
    const scope = {};
    scope.catalog = createCatalog(child.storageDomain, (state, command) => {
      const ids = affectedBoardIds(state, command);
      if (!ids.length || !scope.studio) return;
      const pending = scope.studio.cancelLegacy?.(ids);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    });
    scope.ai = createAI(child);
    scope.studio = createStudioHost(child, {
      async loadLegacy(signal) {
        const authorized = () => signal && !signal.aborted && scope === platform.scope;
        const reply = await scope.catalog.run({ action: 'load' }, authorized);
        if (!reply.ok || !authorized()) throw Error('unavailable');
        return reply.state;
      },
    });
    platform.scope = scope;
    child.effect(() => async () => {
      if (platform.scope === scope) platform.scope = undefined;
      await Promise.all([scope.catalog.close(), scope.ai.dispose(), scope.studio.dispose()]);
    });
  });
}
