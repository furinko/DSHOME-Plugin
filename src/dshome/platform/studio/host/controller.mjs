import { createJobs } from './jobs.mjs';
import { createOperations } from './operations.mjs';
import { parse, check, bytes, failure } from './requests.mjs';
import { validated } from './drafts.mjs';
import { createPreflight } from './preflight.mjs';
import { createAssistantManager } from './assistant.mjs';
import { createPlaybookRunner } from './playbook.mjs';
import { catalog } from '../../ai/llm.mjs';
import { STUDIO_WRITE_ACTIONS } from '../store/resolve.mjs';
import { createModelBudget } from '../engine/budget.mjs';

const busyMessage = '该工作台有进行中的制作草案，请先停止或确认后再归档/删除。';

function createTaskCommitHub(notifyCommitted, debounceMs = 200) {
  const pending = new Map();
  let stopped = false;
  async function flush(boardId) {
    const entry = pending.get(boardId);
    if (!entry) return;
    pending.delete(boardId);
    if (entry.timer) clearTimeout(entry.timer);
    if (stopped) return;
    try { await notifyCommitted(boardId, { revision: entry.revision, count: entry.count, titles: entry.titles }); } catch {}
  }
  return {
    observe(request, result) {
      if (stopped || request?.action !== 'taskDecide' || !['approve', 'reconcile'].includes(request.decision)) return;
      // Only a new commit or a newly reconciled commit returns a top-level revision.
      if (result?.outcome !== 'committed' || !Number.isSafeInteger(result.resultRevision)) return;
      const boardId = request.id;
      if (typeof boardId !== 'string' || !boardId) return;
      let entry = pending.get(boardId);
      if (!entry) {
        entry = { revision: result.resultRevision, count: 0, titles: [], timer: null };
        pending.set(boardId, entry);
      }
      entry.count += 1;
      entry.revision = Math.max(entry.revision, result.resultRevision);
      const summary = result?.proposal?.summary;
      if (typeof summary === 'string' && summary && entry.titles.length < 3 && !entry.titles.includes(summary.slice(0, 60))) entry.titles.push(summary.slice(0, 60));
      if (debounceMs <= 0) { void flush(boardId); return; }
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => { void flush(boardId); }, debounceMs);
      entry.timer.unref?.();
    },
    dispose() {
      stopped = true;
      for (const entry of pending.values()) if (entry.timer) clearTimeout(entry.timer);
      pending.clear();
    },
  };
}

// Kept separate from the import boundary so a synthetic port cannot be supplied
// by a client, the model or an imported package.
export function createController(ports, options) {
  const life = new AbortController(), { store } = ports;
  const budget = options?.budgetInstance ?? createModelBudget(options?.budget, typeof options?.operations?.now === 'function' ? options.operations.now : Date.now);
  const rawTasks = ports.tasks ?? null;
  let assistant;
  const commitHub = createTaskCommitHub(async (boardId, info) => {
    if (typeof assistant?.notifyBoardTaskCommitted === 'function') await assistant.notifyBoardTaskCommitted(boardId, info);
  }, Number.isFinite(options?.taskNotifyDebounceMs) ? options.taskNotifyDebounceMs : 200);
  const tasks = rawTasks ? { ...rawTasks, run: (req, access) => rawTasks.run(req, access).then(res => { commitHub.observe(req, res); return res; }) } : null;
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
  assistant = ports.assistant ?? createAssistantManager({
    store, tasks, budget, hostCtx: ports.hostCtx ?? null,
    sessionController: options?.assistant?.sessionController, agents: options?.assistant?.agents,
    authorizeModel: options?.assistant?.authorizeModel ?? ports.authorizeModel,
    getLlm: options?.assistant?.getLlm ?? (() => options?.assistant?.llm ?? (ports.getLlm ? ports.getLlm() : null)),
  }, {
    limits: options?.assistant?.limits,
    now: options?.assistant?.now,
    idFactory: options?.assistant?.idFactory,
    workspaceBaseDir: options?.assistant?.workspaceBaseDir,
    workspaceFs: options?.assistant?.workspaceFs,
  });
  const playbook = ports.playbook ?? createPlaybookRunner({
    store, tasks, lifeSignal: life.signal,
    ...(options?.playbook?.now ? { now: options.playbook.now } : {}),
    ...(options?.playbook?.idFactory ? { idFactory: options.playbook.idFactory } : {}),
    resolveCatalogRoute: async () => {
      try {
        const llm = ports.getLlm ? ports.getLlm() : null;
        if (!llm) return null;
        const models = await catalog(llm);
        return models.length ? { provider: models[0].provider, model: models[0].model } : null;
      } catch { return null; }
    },
  }, {
    ...(options?.playbook?.pollMs !== undefined ? { pollMs: options.playbook.pollMs } : {}),
    ...(options?.playbook?.pumpThrottleMs !== undefined ? { pumpThrottleMs: options.playbook.pumpThrottleMs } : {}),
    ...(options?.playbook?.timer !== undefined ? { timer: options.playbook.timer } : {}),
  });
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
      case 'archive': {
        check(!jobs.activeFor(r.id).length, 'INVALID', busyMessage);
        if (r.value === true) playbook.dropBoard(r.id);
        try {
          if (tasks && r.value === true) await tasks.stopBoard(r.id, 'archive');
          const outcome = await store.run(r, authorized);
          ops.dropTarget(r.id);
          return outcome;
        } finally { if (tasks && r.value === true) tasks.releaseBoard(r.id); }
      }
      case 'purge': {
        check(!jobs.activeFor(r.id).length, 'INVALID', busyMessage);
        playbook.dropBoard(r.id);
        try {
          if (tasks) await tasks.stopBoard(r.id, 'purge');
          const outcome = await store.run(r, authorized);
          jobs.dropTarget(r.id);
          ops.dropTarget(r.id);
          if (tasks && outcome && Object.hasOwn(outcome, 'purged')) await tasks.purgeBoard(r.id);
          return outcome;
        } finally { if (tasks) tasks.releaseBoard(r.id); }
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
      default:
        if (r.action.startsWith('assistant')) return assistant.run(r, access);
        if (r.action.startsWith('playbook')) return playbook.run(r, access);
        if (tasks && tasks.actions.includes(r.action)) return tasks.run(r, access);
        return ops.actions.includes(r.action) ? ops.run(r, access) : jobs.run(r, access);
    }
  }
  async function run(request, rpc, peer, owner = () => true) {
    try {
      const signal = AbortSignal.any([life.signal, rpc, peer].filter(Boolean));
      const stable = AbortSignal.any([life.signal, peer].filter(Boolean));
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
      const result = await dispatch(r, {authorized, owner, signal, peer, stable});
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
      commitHub.dispose();
      const stopTasks = rawTasks ? rawTasks.dispose() : Promise.resolve();
      playbook.dispose();
      life.abort();
      ops.dispose();
      shutdown = Promise.all([jobs.dispose(), store.close(), stopTasks, assistant.dispose()]).then(() => { budget.dispose(); });
    }
    return shutdown;
  }
  function revoke(peer) { probe.revoke(peer); jobs.revoke(peer); ops.revoke(peer); tasks?.revoke(peer); assistant.revoke(peer); playbook.revoke(peer); }
  function cancelLegacy(ids) {
    try { jobs.cancelLegacy(ids); } catch { /* best-effort memory cleanup only */ }
  }
  return { run, revoke, dispose, cancelLegacy, triggerTick: () => ops.triggerTick() };
}
