import { MIB } from './shared/data.mjs';
import { assertData } from './core/index.mjs';
import { isStudioWrite, requestSchema, resultSchema, studioCode } from './wire.mjs';

// Own the connection, not a selected Session or the lifetime of one main
// element. A UI can unmount during a write and re-subscribe to the same API.
export function createApi(ctx, t = (_key, fallback) => fallback) {
  const generation = ctx.connection.generation, listeners = new Set(), dirty = new Set();
  let connection = generation.getSnapshot(), epoch = new AbortController(), lease, closed = false;
  let barrier = 0, blocked, writing = 0, studioWrites = 0;
  const available = () => !!(!closed && lease && connection);
  const error = (code, message) => Object.assign(new Error(message), { code });
  function block(code) {
    barrier++;
    if (blocked !== 'uncertain') blocked = code;
  }
  function invalidate() {
    const previous = epoch;
    epoch = new AbortController();
    block(writing ? 'uncertain' : 'conflict');
    previous.abort();
    for (const callback of listeners) callback();
  }
  function sync() {
    const current = generation.getSnapshot();
    if (current === connection || closed) return;
    connection = current;
    invalidate();
  }
  const unsubscribe = generation.subscribe(sync);
  function bind(remote) {
    if (closed) return () => {};
    const owner = lease = { remote };
    invalidate();
    return () => {
      if (lease !== owner) return;
      lease = undefined;
      invalidate();
    };
  }

  async function send(request, signal) {
    sync();
    const write = request.action === 'dispatch';
    const refresh = () => error(blocked || 'conflict', t('platformCheck', '请先核对最新状态，不要重复提交。'));
    if (signal?.aborted) throw error('cancelled', t('entryCancelled', '已取消操作。'));
    if (!available()) throw error('offline', t('entryOffline', '连接不可用，请恢复后核对。'));
    if (write && blocked) throw refresh();
    if (!requestSchema.safeParse(request).success) {
      try { if (write) assertData(request.command, MIB); }
      catch (e) {
        if (e.code === 'CAPACITY') throw error('invalid', t('platformLimit', '单次提交最多 1 MiB（UTF-8，章节含整本），总库最多 16 MiB。请先另存草稿，再拆分到不同模块。'));
      }
      throw error('invalid', t('entryInvalid', '参数无效。'));
    }
    const before = barrier, life = signal ? AbortSignal.any([epoch.signal, signal]) : epoch.signal;
    const studioWrite = isStudioWrite(request);
    let reply;
    if (write) writing++;
    if (studioWrite) studioWrites++;
    try { reply = await lease.remote.run(request, life); }
    catch { /* A withdrawn namespace rejects; carrier failures are folded below. */ }
    finally { if (write) writing--; if (studioWrite) studioWrites--; }
    sync();
    const rejected = reply?.error?.code;
    if (!life.aborted && reply?.ok === false && ['remote-access/denied', 'gateway/input-invalid'].includes(rejected)) {
      if (rejected === 'remote-access/denied') throw error('denied', t('entryDenied', '当前连接无权使用鲸鱼。'));
      throw error('invalid', t('entryInvalid', '参数无效。'));
    }
    const parsed = !life.aborted && reply?.ok === true && resultSchema.safeParse(reply.value);
    const value = parsed?.success && parsed.data;
    if (request.action === 'studio') {
      if (value?.studio) return value.studio;
      if (value && !value.ok) throw error(value.code, value.error);
      // Never unlock or block the old catalog on a v3 write. Reconcile board
      // writes by requestId and scenario writes by reloading `scenarios`.
      if (studioWrite) throw error('UNCERTAIN', t('platformCheck', '请先核对最新状态，不要重复提交。'));
    }
    if (value && !value.ok) {
      if (['conflict', 'uncertain'].includes(value.code)) block(value.code);
      if (value.code === 'capacity') throw error('invalid', t('platformFull', value.error));
      throw error(value.code, value.error);
    }
    if (value && request.action === 'ai' && value.result) return value.result;
    if (value && request.action === 'load' && value.state) {
      // A read started *before* an ambiguous receipt cannot clear that fence.
      if (barrier !== before || writing) throw refresh();
      blocked = undefined;
      return value.state;
    }
    if (write) {
      if (value && value.state?.revision === request.expectedRevision + 1) return value.state;
      block('uncertain');
      throw refresh();
    }
    if (signal?.aborted) throw error('cancelled', t('entryCancelled', '已取消操作。'));
    if (life.aborted || reply?.ok !== true) throw error('offline', t('entryOffline', '连接不可用，请恢复后核对。'));
    throw error('invalid', t('entryInvalid', '无法核对回执。'));
  }
  const api = Object.freeze({
    t, available,
    load: () => send({ action: 'load' }),
    dispatch: (command, expectedRevision) => send({ action: 'dispatch', command, expectedRevision }),
    ai: (request, signal) => send({ action: 'ai', request }, signal),
    async studio(request, signal) {
      try { return await send({ action: 'studio', request }, signal); }
      catch (failure) {
        const code = failure.code === 'offline' ? 'UNAVAILABLE' : failure.code?.toUpperCase();
        if (!studioCode.safeParse(code).success) throw error('FAILED', t('platformCheck', '请先核对最新状态，不要重复提交。'));
        throw error(code, failure.message);
      }
    },
    setDirty(key, value) { if (!closed && value) dirty.add(key); else dirty.delete(key); },
    isDirty(key) { return !closed && dirty.has(key); },
    subscribe(callback) { if (!closed) listeners.add(callback); return () => listeners.delete(callback); },
  });
  return { api, bind, hasUnsaved: () => !!(writing || studioWrites || dirty.size || blocked === 'uncertain'),
    dispose() {
      if (closed) return;
      closed = true;
      lease = undefined;
      unsubscribe();
      listeners.clear();
      dirty.clear();
      epoch.abort();
    },
  };
}

// One mount per Remote service lifetime. A physical carrier generation change
// cancels requests but is not a reason to register the descriptors again.
export function mountRemote(ctx, info, bridge, namespace) {
  return ctx.inject(['remote'], async function* ownRemote(owner) {
    let release;
    try { release = await owner.remote.$mount(info); }
    catch { return; } // Remain unavailable; never borrow someone else's namespace.
    yield release;
    const lease = owner.inject([`remote.${namespace}`], child => bridge.bind(child.get('remote')[namespace]));
    yield () => lease.dispose();
    await lease;
  });
}
