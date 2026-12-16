// Run with the current SDK (DSH_SDK_ROOT or DSH_INSTALL_DIR), using Electron
// in Node mode for an ASAR install. No profile, workspace, model or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { applyWhale } from '../src/whale/host.mjs';
import { createGatewayCarrier } from './fixtures/gateway-carrier.mjs';

const root = process.env.DSH_SDK_ROOT || process.env.DSH_INSTALL_DIR;
if (!root) throw Error('Set DSH_SDK_ROOT to the installed DSH package for real SDK tests.');
const sdk = createRequire(join(root, 'package.json'));
const { Context } = sdk('@deepseek-ai/cordis');
const { ToolsService, assertObjectJsonSchema } = sdk('@deepseek-ai/dsh-tools');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { TypertGatewayService } = sdk('@deepseek-ai/dsh-api-gateway');
const { Storage } = sdk('@deepseek-ai/dsh-storage');
const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');
const name = 'dshome_whale', endpoint = 'dshomeWhale/run';
const fields = [{ key: 'hp', type: 'number', label: '生命' }, { key: 'armor', type: 'number', label: '护甲' }];
const create = { action: 'create', id: 'rpg', title: '面板', fields, rows: [{ hp: 12345, armor: 20 }] };
const get = { action: 'get', id: 'rpg' }, list = { action: 'list' };

async function fixture(t, { tools = true, storage = true } = {}) {
  const parent = await realpath(tmpdir()), dir = await mkdtemp(join(parent, 'whale-host-'));
  const ctx = new Context(), sessions = new Map(['A', 'B'].map(id => [id, { id }]));
  const agents = new Map([...sessions].map(([id, session]) => [id, { id, session, ctx }]));
  ctx.provide('sessions', sessions);
  new TypertRegistry(ctx);
  ctx.typert.lookups.register('agent', { parameter: 'agent', wire: 'agentId', resource: 'session',
    hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId', resolve: id => agents.get(id) });
  // Explicitly admit a non-owner at the outer layer to exercise the service's own check.
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  const carrier = createGatewayCarrier(ctx);
  new TypertGatewayService(ctx, { websocketHeartbeatIntervalMs: 30000, streamInboxBytes: 1048576 });
  const backend = new JsonStorageBackend(dir);
  t.after(async () => {
    await ctx.fiber.dispose(); await backend.close();
    const target = await realpath(dir);
    assert.equal(dirname(target), parent); assert.match(basename(target), /^whale-host-[\w-]+$/);
    await rm(target, { recursive: true });
  });
  if (storage) {
    new Storage(ctx);
    ctx.storage.backend.register('json', backend);
    ctx.provide('storageDomain', new DomainFacility(ctx, { backend: 'json' }));
  }
  if (tools) {
    ctx.provide('systemPrompt', { tools() {} });
    new ToolsService(ctx); sdk('@deepseek-ai/dsh-tool-registry-native').apply(ctx);
  }
  const mount = () => ctx.plugin({ name: 'whale-host-fixture', inject: ['sessions', 'typert'], apply: applyWhale });
  const fiber = mount(); await fiber;
  const signal = new AbortController().signal;
  const raw = (cmd, agentId = 'A', kind = 'owner') => carrier.call('/api', endpoint, { args: { agentId, cmd } }, signal,
    { id: 'peer', principal: { kind }, signal });
  const ui = async (...args) => { const result = await raw(...args); assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
  let index = 0;
  const tool = async (cmd, id = 'A') => {
    const run = await ctx.tools.execute({ signal, agent: agents.get(id), calls: [
      { id: 'test-' + ++index, type: 'tool-call', name, arguments: JSON.stringify(cmd) },
    ] });
    return run.results[0].result;
  };
  return { ctx, sessions, raw, ui, tool, fiber, mount, dir };
}

test('native tool ↔ Gateway, scoped data, durable reopen, no history or unsolicited rows in model output', async t => {
  const { ctx, ui, tool, fiber, mount, dir } = await fixture(t);
  const definition = ctx.tools.get(name);
  assert.ok(definition); assertObjectJsonSchema(definition.parameters);
  assert.deepEqual(await ui(list), { ok: true, scenes: [], toolAvailable: true });
  const made = await tool(create);
  assert.equal(made.isError, false, JSON.stringify(made));
  assert.equal(made.value.scene.revision, 1); assert.doesNotMatch(JSON.stringify(made), /12345|history/);
  assert.deepEqual(JSON.parse(made.content[0].text), made.value);
  assert.equal((await ui(get)).scene.rows[0].hp, 12345);
  assert.equal((await ui(get, 'B')).ok, false);
  assert.equal((await tool(list, 'B')).value.scenes.length, 0);
  const revised = await tool({ action: 'revise', id: 'rpg', expectedRevision: 1, fields: [...fields,
    { key: 'ehp', label: '有效生命', type: 'formula', expression: 'hp*(1+armor/100)' }] });
  assert.equal(revised.value.scene.revision, 2);
  const saved = await ui({ action: 'edit', id: 'rpg', expectedRevision: 2, rowIndex: 0, row: { armor: 25 } });
  assert.equal(saved.scene.canUndo, true); assert.equal('history' in saved.scene, false);
  assert.equal((await tool(get)).value.scene.rows, undefined);
  assert.deepEqual((await tool({ ...get, limit: 1 })).value.scene.rows, [{ hp: 12345, armor: 25 }]);
  await fiber.dispose();
  assert.equal(ctx.tools.get(name), undefined); assert.equal(ctx.get('dshomeWhale'), undefined);
  assert.equal((await readdir(dir)).length, 1);
  await mount();
  assert.deepEqual((await ui(get)).scene, saved.scene);
  assert.equal((await tool({ action: 'undo', id: 'rpg', expectedRevision: 3 })).value.scene.revision, 4);
  assert.equal((await ui(get)).scene.rows[0].armor, 20);
});

test('competing writes, stale revisions, rejected principals, malformed and out-of-scope calls', async t => {
  const { ui, tool, raw, sessions } = await fixture(t);
  assert.equal((await ui(create, 'A', 'grant')).ok, false);
  assert.equal((await raw({ ...create, sessionId: 'B' })).ok, false);
  assert.equal((await tool({ ...create, sessionId: 'B' })).isError, true);
  assert.equal((await tool(create, 'missing')).isError, true);
  assert.equal((await ui(create)).ok, true);
  const append = { action: 'append', id: 'rpg', expectedRevision: 1, rows: [{ armor: 10 }] };
  const [a, b] = await Promise.all([ui(append), tool(append)]);
  assert.equal(Number(a.ok) + Number(!b.isError), 1);
  assert.equal((await ui(get)).scene.rows.length, 2);
  assert.equal((await tool(append)).isError, true);
  assert.match((await ui(append)).error, /冲突/);
  sessions.delete('A');
  assert.equal((await ui(get)).ok, false);
});

test('damaged storage fails closed, without echoing paths or overwriting records', async t => {
  const { ui, tool, dir } = await fixture(t, { tools: true });
  assert.equal((await ui(create)).ok, true);
  const file = join(dir, (await readdir(dir))[0]);
  await writeFile(file, 'broken-fixture');
  const denied = await tool(create);
  assert.equal(denied.isError, true); assert.match(denied.error.message, /存储/);
  assert.ok(!JSON.stringify(denied).includes(dir));
  assert.equal((await ui(list)).ok, false); assert.equal(await readFile(file, 'utf8'), 'broken-fixture');
});

test('missing tools or storage never simulate a successful model operation', async t => {
  const viewer = await fixture(t, { tools: false });
  assert.equal((await viewer.ui(list)).toolAvailable, false);
  const disabled = await fixture(t, { storage: false });
  assert.equal((await disabled.ui(create)).ok, false);
  assert.equal((await disabled.tool(create)).isError, true);
});
