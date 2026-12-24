import { catalog, select, service, completeTextDetailed } from '../../ai/llm.mjs';
import { runMaker, preflightMaker } from '../maker/index.mjs';
import { bindDraft, inspectBinding } from '../binding/host.mjs';
import { openSources } from '../sources/index.mjs';
import { createStore, prepareRevision } from '../store/index.mjs';
import { evaluate, operationEnabled } from '../engine/index.mjs';
import { importPackage, exportPackage, previewUpgrade, composeDefinitions } from '../portable/index.mjs';
import { createController } from './controller.mjs';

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
export function createStudioHost(ctx, {loadLegacy, operations, budget} = {}) {
  return createController({
    store:createStore(ctx.storageDomain), prepareRevision, evaluate,
    operationEnabled,
    importPackage, exportPackage, previewUpgrade, composeDefinitions, loadLegacy,
    openSources, bindDraft, inspectBinding,
    // listModels can refresh a remote account catalog. Only a confirmed turn
    // may perform discovery; a probe checks the local provider registry only.
    hasProvider:id => service(ctx).listProviders().some(provider => provider.id === id),
    authorizeModel:(route,signal) => authorizeModel(ctx, route, signal),
    preflight:options => preflightMaker(ctx,options),
    make:options => runMaker(ctx, options),
    completeOperation:(route, request) => completeTextDetailed(service(ctx), route, request),
  }, {operations, budget});
}
