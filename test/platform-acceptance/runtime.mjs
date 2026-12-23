// Real packaged libraries. No WebServer, profile loader, DOM, model provider or socket.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { selection, source } from '../dshome/entry/support.mjs';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
assert.equal(sdk('./package.json').version, '0.3.0-rc.5');
const { Context } = sdk('@deepseek-ai/cordis');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { RemoteAccessService } = sdk('@deepseek-ai/dsh-api-remote-access');
const { TypertGatewayService } = sdk('@deepseek-ai/dsh-api-gateway');
const gateway = sdk('@deepseek-ai/dsh-api-gateway/client');
const { installConnection } = sdk('@deepseek-ai/dsh-client-connection/client');
const { Storage } = sdk('@deepseek-ai/dsh-storage');
const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');
export const { LlmRuntime, LlmAdapter } = sdk('@deepseek-ai/dsh-llm');
export const panel = 'dshome-whale-platform';
const endpoint = 'dshomePlatform/run';

function load(path, target = {}) {
  const rows = [];
  target.__ModuleLoader__ = { load: row => rows.push(row) };
  compileFunction(readFileSync(path, 'utf8'), ['window'], { filename: path })(target);
  assert.equal(rows.length, 1);
  return rows[0];
}

// Slot declarations, localization and layout snapshots are fixture inputs. The actual
// package's main registration supplies the production api; don't mount or emulate UI.
async function mountClient(client, bundle, candidate, standalone) {
  const face = sdk.resolve('@deepseek-ai/dsh-client-ui-react/client');
  const chunk = id => load(resolve(dirname(face), id)).factory(chunk);
  const React = load(face).provides.react(chunk);
  const { SlotCore } = load(sdk.resolve('@deepseek-ai/dsh-client-ui-slots/client')).factory();
  const core = new SlotCore();
  const children = { main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.footer.action': { kind: 'list', scope: 'root' }, 'sidebar.workspaces': { kind: 'single', scope: 'root' },
    'conversation.hero.frame': { kind: 'hoc', scope: 'root' }, 'sidebar.session.action': { kind: 'hoc', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' } };
  for (const id of ['conversation.input.dock', 'conversation.session.header.utilities', 'conversation.hero.options'])
    children[id] = { kind: 'list', scope: 'session' };
  for (const id of ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.hero.brand.mark'])
    children[id] = { kind: 'single', scope: 'root' };
  core.register({ name: 'root', children }, () => null);
  const conversation = () => null;
  core.register({ name: 'main', key: 'conversation' }, conversation);
  client.provide('slots', { register: core.register.bind(core), inject(name, fn) { assert.ok(children[name], name); return fn(); } });
  client.provide('locale', { register: () => () => {}, bind: () => key => key });
  if (!standalone) {
    client.provide('theme', { overrideTokens: () => () => {} });
    client.provide('sessions', { list: source(selection()) });
    const sessionStatus = source(new Map());
    client.provide('uiSession', { sessionStatus });
    client.provide('uiSession.sessionStatus', sessionStatus);
  }
  const panelInfo = source({ activePanelId: candidate ? panel : null });
  client.provide('layout', { panelInfo, selectPanel: activePanelId => panelInfo.set({ activePanelId }) });
  const registration = load(join(bundle, 'client.js'), new EventTarget());
  assert.equal(registration.id, 'dshome-plugin');
  const plugin = registration.factory(id => { assert.equal(id, 'react'); return React; });
  const fiber = client.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply });
  await fiber;
  const entries = (slot, key) => core.entriesOfSlot(slot).filter(e => e.options[key] === panel);
  const main = () => entries('main', 'key'), sidebar = () => entries('sidebar.panellist', 'id');
  assert.equal(main().length, Number(candidate), 'packed main slot');
  assert.equal(sidebar().length, 0, 'no panel-list shortcut');
  assert.equal(core.entriesOfSlot('sidebar.session.action').length, 1, 'one switch, independent of Session in candidate');
  assert.equal(core.entriesOfSlot('sidebar.workspaces').length, Number(candidate));
  assert.equal(core.entriesOfSlot('main').find(e => e.options.key === 'conversation')?.component, conversation);
  const getApi = () => main()[0].component({}).props.api;
  const api = candidate ? getApi() : undefined;
  if (candidate) {
    assert.equal(typeof api.load, 'function');
    client.layout.selectPanel(null);
    assert.equal(core.entriesOfSlot('sidebar.workspaces').length, 0);
    client.layout.selectPanel(panel);
    assert.equal(getApi(), api, 'shared api must outlive a panel change');
  }
  return { api, async unload() {
    await fiber.dispose(); assert.equal(main().length + sidebar().length, 0);
    assert.equal(client.get('remote.dshomePlatform'), undefined);
  } };
}

export async function withRuntime(bundle, dir, { candidate, standalone, mount = mountClient }, verify) {
  const host = new Context(), client = new Context(), backend = new JsonStorageBackend(dir);
  const sessions = new Map(), calls = [], lookups = [];
  try {
    if (!standalone) host.provide('sessions', sessions);
    new TypertRegistry(host); new TypertRegistry(client);
    if (!standalone) host.typert.lookups.register('agent', { parameter: 'agent', wire: 'agentId', resource: 'session',
      hostTypeSymbol: '@deepseek-ai/dsh-agent#Agent', wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
      resolve(id) { lookups.push(id); return sessions.has(id) ? { id, session: sessions.get(id), ctx: host } : undefined; } });
    new Storage(host); host.storage.backend.register('json', backend);
    host.provide('storageDomain', new DomainFacility(host, { backend: 'json' }));
    await host.plugin(sdk('@deepseek-ai/dsh-client-connection'));
    new RemoteAccessService(host);
    new TypertGatewayService(host, { websocketHeartbeatIntervalMs: 30000, streamInboxBytes: 1048576 });
    const handler = host.connection.createSharedFetchHandler('/api');
    const product = await import(pathToFileURL(join(bundle, 'index.js')));
    await host.plugin({ name: product.name, inject: product.inject, apply: product.apply });
    const control = { peer: host.connection.browserPeer, afterCommit: undefined };
    // Both real Connection halves do RPC IDs, JSON framing, argument validation
    // and result decoding. Only the carrier and the ready event source are synthetic.
    installConnection(client, { interactions: 'none', transport: {
      openStream: () => assert.fail('unexpected streaming carrier'),
      async fetch(path, init) {
        const msg = JSON.parse(init.body);
        calls.push(msg);
        const response = await handler.fetch(new Request('http://qa.invalid/' + path, init), control.peer);
        if (control.afterCommit && msg.method === endpoint && msg.payload.args.request.action === 'dispatch') {
          const done = control.afterCommit; control.afterCommit = undefined;
          await done(response.clone());
        }
        return response;
      },
    } });
    const link = client.connection;
    const ready = id => new Promise(resolve => {
      const off = link.generation.subscribe(() => { if (link.generation.getSnapshot()?.id === id) { off(); resolve(); } });
    });
    const release = link.registerGenerationSource((signal, onReady) => new Promise(resolve => {
      signal.addEventListener('abort', resolve, { once: true }); onReady({ home: '/synthetic' });
    }));
    const connected = ready(1), loop = link.start({}); await connected;
    await client.plugin({ name: 'qa-gateway', inject: gateway.inject, apply: gateway.apply });
    const { api, unload } = await mount(client, bundle, candidate, standalone);
    const raw = (args, method = endpoint) => link.rpc.call('/api', method, { args }, AbortSignal.timeout(3000));
    await verify({ host, client, api, raw, sessions, control, calls, lookups, ready });
    await unload(); loop.stop(); release();
    assert.equal(host.get('webServer'), undefined);
  } finally {
    try { await client.fiber.dispose(); } finally { try { await host.fiber.dispose(); } finally { await backend.close(); } }
  }
}
