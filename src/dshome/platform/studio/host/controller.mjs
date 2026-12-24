import { createJobs } from './jobs.mjs';
import { createOperations } from './operations.mjs';
import { parse, check, bytes, failure } from './requests.mjs';
import { validated } from './drafts.mjs';
import { createPreflight } from './preflight.mjs';
import { STUDIO_WRITE_ACTIONS } from '../store/resolve.mjs';
import { createModelBudget } from '../engine/budget.mjs';

const busyMessage = '该工作台有进行中的制作草案，请先停止或确认后再归档/删除。';

// Kept separate from the import boundary so a synthetic port cannot be supplied
// by a client, the model or an imported package.
export function createController(ports, options) {
  const life = new AbortController(), { store } = ports;
  const budget = createModelBudget(options?.budget, typeof options?.operations?.now === 'function' ? options.operations.now : Date.now);
  let shutdown;
  async function load(id, revision, authorized) {
    const board = await store.run({action:'get', id}, authorized);
    check(authorized(), 'CANCELLED');
    check(board.revision === revision, 'STALE');
    return board;
  }
  const jobs = createJobs({...ports, load}, options, budget);
  const ops = createOperations(ports, options?.operations, budget);
  const probe = createPreflight(ports, options?.preflightTimeout);
  async function dispatch(r, access) {
    const {authorized} = access;
    switch (r.action) {
      case 'preflight': return probe.run(r, access);
      case 'list': case 'history': return { boards:await store.run(r, authorized) };
      case 'receipt': {
        const value = await store.run(r, authorized);
        return value && Object.hasOwn(value, 'purged') ? value : { board:value };
      }
      case 'restore': {
        const { confirm, ...command } = r;
        return store.run(command, authorized);
      }
      case 'archive':
        check(!jobs.activeFor(r.id).length, 'INVALID', busyMessage);
        {
          const outcome = await store.run(r, authorized);
          ops.dropTarget(r.id);
          return outcome;
        }
      case 'purge': {
        check(!jobs.activeFor(r.id).length, 'INVALID', busyMessage);
        const outcome = await store.run(r, authorized);
        jobs.dropTarget(r.id);
        ops.dropTarget(r.id);
        return outcome;
      }
      case 'scenarios': case 'saveScenario': case 'deleteScenario':
      case 'get': return store.run(r, authorized);
      case 'edit': {
        const board = await store.run(r, authorized);
        if (authorized()) ops.notifyCommit(board, r.actions, 'edit');
        return board;
      }
      case 'export': {
        const board = await load(r.id, r.revision, authorized);
        return {text:validated(() => ports.exportPackage(board.definition))};
      }
      default: return ops.actions.includes(r.action) ? ops.run(r, access) : jobs.run(r, access);
    }
  }
  async function run(request, rpc, peer, owner = () => true) {
    try {
      const signal = AbortSignal.any([life.signal, rpc, peer].filter(Boolean));
      function authorized() {
        let stillOwner = false;
        try { stillOwner = owner() === true; } catch { /* fail closed */ }
        // A delayed RPC can outlive its grant. Check each job's *own* grant;
        // newer work may already be running under the same peer signal.
        if (!stillOwner) jobs.recheck(peer);
        return stillOwner && !signal.aborted;
      }
      check(authorized(), 'DENIED');
      const r = parse(request);
      const result = await dispatch(r, {authorized, owner, signal, peer});
      const writing = STUDIO_WRITE_ACTIONS.includes(r.action);
      if (!authorized()) {
        // A task that never delivered its ticket must not outlive the caller.
        if (result?.jobId && !r.jobId && !peer?.aborted) {
          await jobs.run({action:'stop', jobId:result.jobId}, {peer}).catch(() => {});
        }
        check(false, writing ? 'UNCERTAIN' : 'CANCELLED');
      }
      check(result && bytes(result) <= 64 * 1024 * 1024, writing ? 'UNCERTAIN' : 'CAPACITY');
      return structuredClone(result);
    } catch (error) { throw failure(error); }
  }
  function dispose() {
    if (!shutdown) {
      life.abort();
      ops.dispose();
      shutdown = Promise.all([jobs.dispose(), store.close()]).then(() => { budget.dispose(); });
    }
    return shutdown;
  }
  function revoke(peer) { probe.revoke(peer); jobs.revoke(peer); ops.revoke(peer); }
  function cancelLegacy(ids) {
    try { jobs.cancelLegacy(ids); } catch { /* best-effort memory cleanup only */ }
  }
  return { run, revoke, dispose, cancelLegacy, triggerTick: () => ops.triggerTick() };
}
