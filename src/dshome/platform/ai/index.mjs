import { randomUUID } from 'node:crypto';
import { AiError, check, exact, text, endpoint, identity, recipe, excerpt, snapshot } from './route.mjs';
import { service, catalog, select, design, suggest } from './llm.mjs';

const stale = () => new AiError('STALE', '项目、内容或授权已变化。已丢弃旧结果，请重新检查流程。');
const stopped = () => new AiError('STOPPED', '任务已停止，未采用结果。');
const busy = () => new AiError('BUSY', '已有任务在运行，请先停止或等待完成。');
const fields = {
  models: [], design: ['prompt', 'provider', 'model'], status: ['endpoint'],
  grant: ['revision', 'steps', 'previousId'], revoke: ['grantId'], stop: ['taskId'],
  ask: ['revision', 'grantId', 'prompt', 'taskId'],
};

function capture(state, steps) {
  try { return snapshot(state, steps); }
  catch (e) { throw e instanceof AiError ? e : stale(); }
}

// Created once per authenticated local profile. Neither a tool nor an imported
// definition may enter run(). Only the Gateway can establish userId, load and signal.
export function createAI(ctx) {
  const grants = new Map(), active = new Map(), traces = [], controllers = new Set();
  let disposed = false;

  function cancel(grant) {
    grants.delete(grant.origin);
    for (const job of active.values()) if (job.grant === grant) job.controller.abort(stale());
  }

  async function bounded(signal, run) {
    if (controllers.size >= 8) throw busy();
    const controller = new AbortController();
    controllers.add(controller);
    const stop = () => controller.abort(stopped());
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => controller.abort(new AiError('TIMEOUT', '模型请求超时。')), 180000);
    try {
      const cancelled = new Promise((_, reject) => controller.signal.addEventListener('abort',
        () => reject(controller.signal.reason), { once: true }));
      return await Promise.race([cancelled, run(controller)]);
    } finally {
      controllers.delete(controller);
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  async function ask(request, load, signal) {
    const taskId = text(request.taskId, 80), prompt = text(request.prompt, 6000);
    const grant = [...grants.values()].find(item => item.grantId === request.grantId);
    if (!grant) throw stale();
    const { origin, steps } = grant;
    const points = steps.map(step => identity(step.endpoint));
    if (active.size >= 3 || traces.some(t => t.taskId === taskId) ||
        [...active.values()].some(job => job.points.some(id => points.includes(id)))) throw busy();
    const trace = { taskId, started: Date.now(), status: 'running',
      steps: steps.map(({ endpoint }) => ({ endpoint, status: 'waiting' })) };
    traces.unshift(trace);
    if (traces.length > 40) traces.splice(traces.findLastIndex(t => t.status !== 'running'), 1);
    try {
      const result = await bounded(signal, async controller => {
        active.set(taskId, { grant, controller, points });
        const abort = controller.signal;
        let stamp;
        async function verify() {
          abort.throwIfAborted();
          const state = await load();
          abort.throwIfAborted();
          if (grants.get(origin) !== grant || (stamp === undefined && state.revision !== request.revision)) throw stale();
          const current = capture(state, steps);
          if (current.binding !== grant.binding || (stamp !== undefined && stamp !== current.content)) throw stale();
          stamp = current.content;
          return state;
        }
        await verify();
        const results = [];
        for (const [index, step] of steps.entries()) {
          const previous = results.at(-1)?.text;
          if (step.when && !previous.includes(step.when)) {
            for (const rest of trace.steps.slice(index)) rest.status = 'skipped';
            break;
          }
          // DSH routing itself does not enforce catalog membership. Recheck
          // after each handoff, then recheck permissions after async lookup.
          const llm = service(ctx);
          select(await catalog(llm), step);
          const state = await verify();
          abort.throwIfAborted();
          trace.steps[index].status = 'running';
          const answer = await suggest(llm, step, prompt, previous, excerpt(state, step), abort);
          await verify();
          trace.steps[index].status = 'done';
          results.push({ endpoint: step.endpoint, text: answer });
        }
        return { taskId, results };
      });
      active.get(taskId).controller.signal.throwIfAborted();
      if (grants.get(origin) !== grant || disposed || signal?.aborted) throw stale();
      trace.status = 'done';
      return structuredClone(result);
    } catch (e) {
      trace.status = ['AI_STOPPED', 'AI_ABORTED'].includes(e.code) ? 'stopped' : 'failed';
      for (const part of trace.steps) if (part.status !== 'done') part.status = trace.status;
      throw e;
    } finally { active.delete(taskId); }
  }

  async function run({ userId, load, request, signal }) {
    try {
      if (userId !== 'owner') throw new AiError('OWNER', '仅本机所有者可操作助手。');
      if (disposed || signal?.aborted) throw stopped();
      check(typeof request?.action === 'string' && Object.hasOwn(fields, request.action));
      exact(request, ['action', ...fields[request.action]]);
      switch (request.action) {
        case 'models': return await bounded(signal, async () => ({ models: await catalog(service(ctx)) }));
        case 'design': {
          text(request.prompt, 6000);
          if ('provider' in request || 'model' in request) { text(request.provider, 192); text(request.model, 256); }
          return await bounded(signal, ctrl => design(service(ctx), request, ctrl.signal));
        }
        case 'grant': {
          const steps = recipe(request.steps), origin = identity(steps[0].endpoint);
          return await bounded(signal, async ctrl => {
            const models = await catalog(service(ctx));
            for (const step of steps) select(models, step);
            const state = await load();
            ctrl.signal.throwIfAborted();
            const previous = grants.get(origin);
            if (state.revision !== request.revision || previous?.grantId !== request.previousId) throw stale();
            if (!previous && grants.size >= 256) throw new AiError('LIMIT', '授权过多，请先撤销不用的流程。');
            const { binding } = capture(state, steps);
            if (previous) cancel(previous);
            const grantId = randomUUID();
            grants.set(origin, { origin, steps, grantId, binding });
            return { grantId };
          });
        }
        case 'status': {
          const id = identity(endpoint(request.endpoint));
          const grant = grants.get(id);
          const state = await load();
          if (disposed || signal?.aborted) throw stopped();
          if (grants.get(id) !== grant) throw stale();
          if (grant) {
            try { if (capture(state, grant.steps).binding !== grant.binding) cancel(grant); }
            catch { cancel(grant); }
          }
          const tasks = traces.filter(t => t.steps.some(step => identity(step.endpoint) === id)).slice(0, 8);
          return structuredClone({ grant: grants.has(id) ? { grantId: grant.grantId, steps: grant.steps } : null, tasks });
        }
        case 'ask': return await ask(structuredClone(request), load, signal);
        case 'stop': {
          const job = active.get(text(request.taskId, 80));
          if (job) job.controller.abort(stopped());
          return { stopped: !!job };
        }
        case 'revoke': {
          const id = text(request.grantId, 80);
          const grant = [...grants.values()].find(item => item.grantId === id);
          if (!grant) throw stale();
          cancel(grant);
          return { revoked: true };
        }
      }
    } catch (e) {
      if (e instanceof AiError) throw e;
      throw new AiError('FAILED', '助手服务暂不可用。请检查连接、模型及工作台状态。');
    }
  }
  return { run, dispose() {
    disposed = true;
    for (const ctrl of controllers) ctrl.abort(stopped());
    grants.clear();
    traces.length = 0;
  } };
}
