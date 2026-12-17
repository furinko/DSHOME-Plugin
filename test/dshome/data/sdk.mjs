import { createRequire } from 'node:module';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createGatewayCarrier } from '../../fixtures/gateway-carrier.mjs';

const sdk = createRequire(join(process.env.DSH_SDK_ROOT, 'package.json'));
const { Context } = sdk('@deepseek-ai/cordis');
const { ToolsService, assertObjectJsonSchema } = sdk('@deepseek-ai/dsh-tools');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { TypertGatewayService } = sdk('@deepseek-ai/dsh-api-gateway');
const { Storage } = sdk('@deepseek-ai/dsh-storage');
const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');
const parent = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const name = 'dshome_whale';

// SDK Gateway over an in-process carrier. Synthetic live authorities, no DSH
// profile, browser, model, network, or pre-existing store is opened.
export async function fixture(t, apply, { tools = true, storage = true } = {}) {
  const dir = await mkdtemp(join(parent, '.fixture-'));
  const ctx = new Context(), backend = new JsonStorageBackend(dir);
  t.after(async () => {
    await ctx.fiber.dispose(); await backend.close();
    const target = await realpath(dir);
    assert.equal(target, dir); assert.equal(dirname(target), parent);
    assert.match(basename(target), /^\.fixture-[a-zA-Z0-9]{6}$/);
    await rm(target, { recursive: true });
  });
  const sessions = new Map(['A', 'B'].map(id => [id, { id }]));
  const agents = new Map([...sessions].map(([id, session]) => [id, { id, session, ctx }]));
  ctx.provide('sessions', sessions);
  new TypertRegistry(ctx);
  ctx.typert.lookups.register('agent', { parameter: 'agent', wire: 'agentId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId', resolve: id => agents.get(id) });
  // Bypass only the *fixture's outer policy* to test the plugin's own denial.
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  const carrier = createGatewayCarrier(ctx);
  new TypertGatewayService(ctx, { websocketHeartbeatIntervalMs: 30000, streamInboxBytes: 1048576 });
  if (storage) {
    new Storage(ctx);
    ctx.storage.backend.register('json', backend);
    ctx.provide('storageDomain', new DomainFacility(ctx, { backend: 'json' }));
  }
  if (tools) {
    ctx.provide('systemPrompt', { tools() {} });
    new ToolsService(ctx); sdk('@deepseek-ai/dsh-tool-registry-native').apply(ctx);
  }
  const mount = (implementation = apply) => ctx.plugin({ name: 'whale-data-fixture', inject: ['sessions', 'typert'], apply: implementation });
  const fiber = mount(); await fiber;
  if (tools) assertObjectJsonSchema(ctx.tools.get(name).parameters);
  const signal = new AbortController().signal;
  const raw = (cmd, agentId = 'A', kind = 'owner', peerSignal = signal) => carrier.call('/api', 'dshomeWhale/run',
    { args: { agentId, cmd } }, signal, { id: 'local', principal: { kind }, signal: peerSignal });
  async function ui(...args) {
    const result = await raw(...args);
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.value;
  }
  let index = 0;
  async function tool(cmd, id = 'A') {
    const batch = await ctx.tools.execute({ signal, agent: agents.get(id), calls: [
      { id: 'test-' + ++index, type: 'tool-call', name, arguments: JSON.stringify(cmd) },
    ] });
    return batch.results[0].result;
  }
  async function model(...args) {
    const result = await tool(...args);
    assert.equal(result.isError, false, result.error?.message);
    assert.deepEqual(JSON.parse(result.content[0].text), result.value);
    return result.value;
  }
  return { ctx, sessions, agents, carrier, raw, ui, tool, model, fiber, mount, dir, backend };
}
