// Shared synthetic fixtures for task kernel / Host / commit tests.
import { setTimeout as delay } from 'node:timers/promises';
import { sampleDefinition } from './fixtures.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { createTaskKernel } from '../../src/dshome/platform/studio/execution/kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';

export function boardA() {
  return {
    contracts: [{ _id: 'c1', code: 'C-1', title: '合成合同', counterparty: '甲', status: '待审', risk_level: '低', locked: '只读备注' }],
    reports: [],
  };
}
export function boardB() {
  return {
    items: [
      { _id: 'i1', sku: 'A', name: '阀门', stock: 1, reorder_point: 5, restock_status: '待补货' },
      { _id: 'i2', sku: 'B', name: '垫片', stock: 2, reorder_point: 4, restock_status: '待补货' },
      { _id: 'i3', sku: 'C', name: '螺栓', stock: 10, reorder_point: 2, restock_status: '待补货' },
    ],
    purchase_orders: [], reports: [],
  };
}
export { sampleDefinition };

// General in-memory storage-domain facility: every domain is a map of maps.
// It validates written records with the declared schema just like the fixture
// used by existing Host tests and is intentionally shared by store + tasks.
export function taskMemory(hooks = {}) {
  const domains = new Map();
  const opened = new Set();
  const log = [];
  const facility = {
    domains, opened, log, hooks,
    async open(spec) {
      if (opened.has(spec.name)) throw Error(`already-open:${spec.name}`);
      opened.add(spec.name);
      if (!domains.has(spec.name)) domains.set(spec.name, new Map());
      const state = domains.get(spec.name);
      return {
        async close() { opened.delete(spec.name); },
        table(key) {
          const schema = spec.tables[key].valueSchema;
          return {
            get: id => (state.has(id) ? structuredClone(state.get(id)) : undefined),
            keys: () => state.keys(),
            entries: () => state.entries(),
            size: state.size,
            async put(id, value) {
              const parsed = schema.parse(value);
              await hooks.beforePut?.(spec.name, key, id, parsed, state);
              const stored = structuredClone(parsed);
              state.set(id, stored);
              log.push({ op: 'put', domain: spec.name, table: key, id, value: structuredClone(stored) });
              await hooks.afterPut?.(spec.name, key, id, stored, state);
            },
            async delete(id) {
              await hooks.beforeDelete?.(spec.name, key, id, state);
              const existed = state.delete(id);
              log.push({ op: 'delete', domain: spec.name, table: key, id });
              return existed;
            },
            async deleteMany(ids) {
              await hooks.beforeDelete?.(spec.name, key, ids, state);
              for (const id of ids) state.delete(id);
              log.push({ op: 'deleteMany', domain: spec.name, table: key, ids: [...ids] });
            },
          };
        },
      };
    },
  };
  return facility;
}

export function waitAbort(signal, onAbort) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { onAbort?.(); reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' })); return; }
    const abort = () => { onAbort?.(); reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' })); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

// Deterministic scripted "agent": same progress/usage callbacks as the real
// adapter, no model, so kernel tests isolate ledger/tool/commit logic.
export function scriptRunner(handler) {
  return async (_ctx, options) => {
    options.onProgress?.({ type: 'started' });
    let step = 0;
    const begin = (number) => {
      step = number ?? step + 1;
      options.onProgress?.({ type: 'step', step, maxSteps: options.maxSteps, remainingSteps: options.maxSteps - step });
    };
    const usage = (raw = { available: true, inputTokens: 3, outputTokens: 2 }, at = step || 1) => {
      options.onUsage?.({ step: at, usage: raw });
    };
    const call = async (name, args = {}) => {
      if (options.signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' });
      if (!step) begin();
      const tool = options.tools.find(item => item.name === name);
      options.onProgress?.({ type: 'tool', name, step });
      if (!tool) {
        options.onProgress?.({ type: 'result', name, ok: false, code: 'UNKNOWN_TOOL', step });
        throw Object.assign(new Error('unknown tool'), { code: 'AGENT_SCOPE' });
      }
      let result;
      try { result = await tool.execute(args, options.signal); }
      catch (error) {
        options.onProgress?.({ type: 'result', name, ok: false, code: error?.code ?? 'TOOL_FAILED', step });
        throw error;
      }
      if (options.signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' });
      options.onProgress?.({
        type: 'result', name, ok: result?.ok !== false,
        ...(result?.ok === false ? { code: result.code ?? 'TOOL_FAILED' } : {}), step,
      });
      return result;
    };
    begin(1);
    let text;
    try {
      text = await handler({
        call, begin, usage, options, signal: options.signal,
        names: options.tools.map(item => item.name), tools: options.tools,
      });
    } catch (error) {
      if (process.env.T92_DEBUG) console.error('scriptRunner handler error:', error);
      throw error;
    }
    if (options.signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' });
    if (typeof text === 'string' && !text.trim() && !options.hasOutput()) {
      throw Object.assign(new Error('empty output'), { code: 'AGENT_FAILED' });
    }
    options.onProgress?.({ type: 'completed' });
    return text;
  };
}

export function waitingRunner(onInvoke, label = '') {
  return async (_ctx, options) => {
    onInvoke?.(options, label);
    return new Promise((resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' }));
      if (options.signal?.aborted) { abort(); return; }
      options.signal?.addEventListener('abort', abort, { once: true });
    });
  };
}

export async function seedBoard(store, definition, data) {
  return store.run({
    action: 'create', requestId: `seed-${Math.random().toString(36).slice(2)}`, project: '',
    draft: { definition: validateDefinition(structuredClone(definition)), data: structuredClone(data) },
  });
}

export async function createKernelHarness(t, {
  definition = sampleDefinition(), data = boardA(), runTask, facility = taskMemory(), now, execution = {}, budget,
} = {}) {
  const sharedBudget = budget ?? createModelBudget();
  const store = createStore(facility);
  let board;
  if (!execution.noBoard) board = await seedBoard(store, definition, data);
  const kernel = createTaskKernel({
    store, facility, budget: sharedBudget,
    runTask: runTask ?? scriptRunner(async () => 'DONE'),
    authorizeModel: async () => {}, openSources, ...(now ? { now } : {}), ...execution,
  });
  t.after(async () => { await kernel.dispose(); await store.close(); });
  const access = { authorized: () => true, owner: () => true };
  const run = request => kernel.run(request, access);
  const runWithAccess = (request, peer, owner = () => true) => {
    const signal = peer?.signal ?? peer ?? null;
    return kernel.run(request, {
      authorized: () => !(peer?.aborted ?? signal?.aborted ?? false) && owner() === true,
      owner, peer: signal, stable: signal, signal,
    });
  };
  return { facility, store, budget: sharedBudget, kernel, board, run, runWithAccess, access };
}

export async function createHostHarness(t, {
  definition = sampleDefinition(), data = boardA(), runTask, facility = taskMemory(), now, execution = {}, assistant, playbook,
} = {}) {
  const seed = createStore(facility);
  let board;
  if (!execution.noBoard) board = await seedBoard(seed, definition, data);
  await seed.close();
  const ctx = { storageDomain: facility, get() { return null; } };
  const host = createStudioHost(ctx, {
    ...(assistant ? { assistant } : {}),
    ...(playbook ? { playbook } : {}),
    execution: {
      runTask: runTask ?? scriptRunner(async () => 'DONE'),
      authorizeModel: async () => {}, openSources, ...(now ? { now } : {}), ...execution,
    },
  });
  t.after(() => host.dispose());
  return { host, board, facility, run: (request, peer, owner) => host.run(request, undefined, peer, owner) };
}

export async function until(fn, predicate, { timeout = 3000, message = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    last = await fn();
    if (predicate(last)) return last;
    if (Date.now() > deadline) throw Error(`timed out waiting for ${message}: ${JSON.stringify(last)?.slice(0, 500)}`);
    await delay(2);
  }
}

export async function waitTask(harness, boardId, taskId, predicate = task => ['awaiting_review', 'completed', 'failed', 'cancelled', 'paused'].includes(task.status), options) {
  return until(() => harness.run({ action: 'taskGet', id: boardId, taskId }), result => predicate(result.task ?? result),
    { message: `task ${taskId}`, ...options });
}

export function startRequest(boardId, revision, overrides = {}) {
  return {
    action: 'taskStart', id: boardId, expectedRevision: revision, requestId: overrides.requestId ?? 'start-1',
    templateKey: 'review_contract', inputs: [{ key: 'contract', rowIds: ['c1'] }],
    provider: 'fixture', model: 'model-a', consent: true, ...overrides,
  };
}

export function restockRequest(boardId, revision, overrides = {}) {
  return {
    action: 'taskStart', id: boardId, expectedRevision: revision, requestId: overrides.requestId ?? 'restock-1',
    templateKey: 'plan_restock', provider: 'fixture', model: 'model-a', consent: true, ...overrides,
  };
}

export function loseAcknowledgement(_domain, _table, id, value) {
  if (id === 'owner' && value.pending?.length === 0 && value.entries?.some(r => r.revision === 2)) {
    throw Error('simulated loss of acknowledgement');
  }
}
