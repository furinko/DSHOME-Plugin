import { problem } from './requests.mjs';
import { AGENT_STAGES } from '../agent/stages.mjs';

// The probe has no job ID, transcript, prompt, storage or source port. A peer
// can request only a static tool set and a locally registered provider.
const errors = {
  ROUTE:['UNAVAILABLE','所选模型路由不可用，请重新选择。'],
  CHECK:['UNAVAILABLE','未能完成 Agent 隔离检查。'],
  BUSY:['CAPACITY','已有环境检查正在进行。'],
  CANCELLED:['CANCELLED','本次环境检查已取消。'],
  TIMEOUT:['UNAVAILABLE','环境检查超时，未开始制作。'],
};
export function probeError(stage) {
  const [code, description] = errors[stage];
  return problem(code, `[WH-H-${stage}] ${description}`);
}

export function createPreflight({hasProvider,preflight}, timeout = 20_000) {
  let current, assembling = false;
  async function assemble(options) {
    // Cancellation returns promptly to the peer, but the adapter may still be
    // draining a handle. Do not overlap another setup with that cleanup.
    assembling = true;
    try { return await preflight(options); }
    finally { assembling = false; }
  }
  async function run({provider,model,withSource}, access) {
    if (current || assembling) throw probeError('BUSY');
    const control = new AbortController();
    current = {peer:access.peer,control};
    const signal = AbortSignal.any([access.signal,control.signal]);
    const deadline = Date.now() + timeout;
    const cancel = () => control.abort();
    const verify = () => {
      if (Date.now() >= deadline || signal.aborted || !access.authorized()) cancel();
      signal.throwIfAborted();
    };
    let elapsed = false;
    const timeoutId = setTimeout(() => { elapsed = true; cancel(); },timeout);
    const ownerCheck = setInterval(() => { if (!access.authorized()) cancel(); },500);
    timeoutId.unref?.();
    ownerCheck.unref?.();
    const aborted = Promise.withResolvers();
    // Resolving is safe even when an owner check fails before the first race.
    // Every continuation verifies the signal again before proceeding.
    const interrupt = () => aborted.resolve();
    signal.addEventListener('abort',interrupt,{once:true});
    let route = true;
    try {
      verify();
      const registered = await Promise.race([hasProvider(provider),aborted.promise]);
      verify();
      if (registered !== true) throw probeError('ROUTE');
      route = false;
      const result = await Promise.race([assemble({provider,model,withSource,signal}),aborted.promise]);
      verify();
      if (result?.ok !== true) throw probeError('CHECK');
      return {ok:true};
    } catch (e) {
      if (elapsed || Date.now() >= deadline) throw probeError('TIMEOUT');
      if (signal.aborted || !access.authorized()) throw probeError('CANCELLED');
      if (route) throw probeError('ROUTE');
      throw agentFailure(e) ?? probeError('CHECK');
    } finally {
      clearTimeout(timeoutId);
      clearInterval(ownerCheck);
      signal.removeEventListener('abort',interrupt);
      current = undefined;
    }
  }
  function revoke(peer) { if (current && current.peer === peer) current.control.abort(); }
  return {run,revoke};
}

// Never forward a provider/SDK exception message. The adapter is the sole
// origin of its small diagnostic stage vocabulary.
export function agentFailure(error) {
  const stage = error?.stage;
  if (typeof stage === 'string' && Object.hasOwn(AGENT_STAGES,stage)) {
    return problem('UNAVAILABLE',`Agent：${AGENT_STAGES[stage]}。 [${stage}]`);
  }
}
