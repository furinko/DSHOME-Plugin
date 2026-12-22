import { createJobs } from './jobs.mjs';
import { parse, check, bytes, failure } from './requests.mjs';
import { validated } from './drafts.mjs';
import { createPreflight } from './preflight.mjs';

// Kept separate from the import boundary so a synthetic port cannot be supplied
// by a client, the model or an imported package.
export function createController(ports, options) {
  const life = new AbortController(), { store } = ports;
  let shutdown;
  async function load(id, revision, authorized) {
    const board = await store.run({action:'get', id}, authorized);
    check(authorized(), 'CANCELLED');
    check(board.revision === revision, 'STALE');
    return board;
  }
  const jobs = createJobs({...ports, load}, options);
  const probe = createPreflight(ports, options?.preflightTimeout);
  async function dispatch(r, access) {
    const {authorized} = access;
    switch (r.action) {
      case 'preflight': return probe.run(r, access);
      case 'list': case 'history': return { boards:await store.run(r, authorized) };
      case 'receipt': return { board:await store.run(r, authorized) };
      case 'restore': {
        const { confirm, ...command } = r;
        return store.run(command, authorized);
      }
      case 'scenarios': case 'saveScenario': case 'deleteScenario':
      case 'edit': case 'get': return store.run(r, authorized);
      case 'export': {
        const board = await load(r.id, r.revision, authorized);
        return {text:validated(() => ports.exportPackage(board.definition))};
      }
      default: return jobs.run(r, access);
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
      const writing = ['edit','restore','confirm','saveScenario','deleteScenario'].includes(r.action);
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
      shutdown = Promise.all([jobs.dispose(), store.close()]).then(() => {});
    }
    return shutdown;
  }
  function revoke(peer) { probe.revoke(peer); jobs.revoke(peer); }
  return { run, revoke, dispose };
}
