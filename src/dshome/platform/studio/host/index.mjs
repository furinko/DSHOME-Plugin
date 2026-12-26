import { catalog, select, service, completeTextDetailed } from '../../ai/llm.mjs';
import { runMaker, preflightMaker } from '../maker/index.mjs';
import { bindDraft, inspectBinding } from '../binding/host.mjs';
import { openSources } from '../sources/index.mjs';
import { createStore, prepareRevision } from '../store/index.mjs';
import { evaluate, operationEnabled } from '../engine/index.mjs';
import { importPackage, exportPackage, previewUpgrade, composeDefinitions } from '../portable/index.mjs';
import { createController } from './controller.mjs';
import { createModelBudget } from '../engine/budget.mjs';
import { createTaskKernel } from '../execution/kernel.mjs';

// Catalog providers do not have an AbortSignal parameter. Do not let a stuck
// discovery call keep the owner service alive, or continue to a late model run.
async function authorizeModel(ctx, route, signal) {
  signal.throwIfAborted();
  const gate = Promise.withResolvers();
  const cancel = () => gate.reject(signal.reason);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const models = await Promise.race([catalog(service(ctx)), gate.promise]);
    signal.throwIfAborted();
    select(models, route);
  } finally { signal.removeEventListener('abort', cancel); }
}

// The existing Typert owner gate is the only caller. No direct remote methods
// or global Agent tools are registered here. AI availability is checked lazily.
export function createStudioHost(ctx, {loadLegacy, operations, budget, execution, assistant, playbook} = {}) {
  const store = createStore(ctx.storageDomain);
  const budgetNow = typeof execution?.now === 'function' ? execution.now
    : typeof operations?.now === 'function' ? operations.now : Date.now;
  const sharedBudget = execution?.budgetInstance ?? createModelBudget(budget, budgetNow);
  const tasks = createTaskKernel({
    ctx, store, budget: sharedBudget, facility: ctx.storageDomain,
    authorizeModel: execution?.authorizeModel ?? ((route, signal) => authorizeModel(ctx, route, signal)),
    openSources: execution?.openSources ?? openSources,
    ...(typeof execution?.now === 'function' ? { now: execution.now } : {}),
    ...(typeof execution?.runTask === 'function' ? { runTask: execution.runTask } : {}),
    ...(typeof execution?.storage === 'object' && execution.storage ? { storage: execution.storage } : {}),
    ...(Number.isSafeInteger(execution?.maxConcurrentRuns) ? { maxConcurrentRuns: execution.maxConcurrentRuns } : {}),
    ...(Number.isSafeInteger(execution?.maxQueue) ? { maxQueue: execution.maxQueue } : {}),
    ...(Number.isSafeInteger(execution?.monitorMs) ? { monitorMs: execution.monitorMs } : {}),
    ...(typeof execution?.newId === 'function' ? { newId: execution.newId } : {}),
  });
  return createController({
    store, prepareRevision, evaluate, tasks, hostCtx: ctx,
    operationEnabled,
    importPackage, exportPackage, previewUpgrade, composeDefinitions, loadLegacy,
    openSources, bindDraft, inspectBinding,
    getLlm: () => ctx.get('llm'),
    // listModels can refresh a remote account catalog. Only a confirmed turn
    // may perform discovery; a probe checks the local provider registry only.
    hasProvider:id => service(ctx).listProviders().some(provider => provider.id === id),
    authorizeModel:(route,signal) => authorizeModel(ctx, route, signal),
    preflight:options => preflightMaker(ctx,options),
    make:options => runMaker(ctx, options),
    completeOperation:(route, request) => completeTextDetailed(service(ctx), route, request),
  }, {operations, budget, budgetInstance: sharedBudget, assistant, playbook});
}
