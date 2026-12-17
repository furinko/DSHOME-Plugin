import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceAdapter } from '../../../src/dshome/adapters/index.mjs';
import { commandSchema, resultSchema } from '../../../src/dshome/adapters/wire.mjs';
import { selection, source, stores } from '../entry/support.mjs';

// Only a dispatch contract double. These tests do not render a sidebar or
// run a terminal, open a URL, or exercise the Host. See run-sdk.mjs for I/O.
function setup() {
  const ctx = stores(), opens = [];
  const session = Object.assign(source({ sessionId: 'A', openState: 'open', removed: false }), { sessionId: 'A' });
  const state = { mounted: source('A'), isExpanded: () => true,
    openTab: (...args) => opens.push(args), active: () => ({ kind: opens.at(-1)?.[0] }) };
  const providers = { sidebarRight: state, sidebarRightTabs: { get: kind => ({ id: '@deepseek-ai/dsh-client-ui-sidebar-' + kind }) } };
  ctx.sessions.binding = id => id === 'A' ? { sessionId: id, session } : undefined;
  ctx.get = key => providers[key];
  return { api: createWorkspaceAdapter(ctx, 'A'), opens, state, providers, ctx, session };
}

test('dispatches terminal and normalized URL to native sidebar, without fake success on missing or shadowed tabs', async () => {
  const { api, providers, opens, state } = setup();
  await api.openTerminal();
  await api.openWeb('HTTPS://EXAMPLE.test:443/test?lang=zh#fragment');
  await api.openWeb('http://127.0.0.1:9000');
  assert.deepEqual(opens, [
    ['terminal'], ['browser', { params: { url: 'https://example.test/test?lang=zh#fragment' } }],
    ['browser', { params: { url: 'http://127.0.0.1:9000/' } }],
  ]);
  state.mounted.set('B');
  await assert.rejects(api.openTerminal(), { code: 'STALE' });
  state.mounted.set('A');
  providers.sidebarRightTabs.get = () => ({ id: 'extension' });
  await assert.rejects(api.openWeb('https://example.test'), { code: 'UNAVAILABLE' });
  delete providers.sidebarRight;
  await assert.rejects(api.openTerminal(), { code: 'UNAVAILABLE' });
  assert.equal(opens.length, 3);
});

test('strict HTTP(S) parser does not repair ambiguous, credentialed, same-origin or local-file URLs', async t => {
  const { api, opens } = setup();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin: 'https://host.test' }, configurable: true });
  t.after(() => { if (prior) Object.defineProperty(globalThis, 'location', prior); else delete globalThis.location; });
  for (const url of ['file:///C:/private', 'data:text/html,', 'javascript:alert(0)', '//example.test',
    'http:example.test', 'https:///path', 'http://', 'https://a@site.test', 'https://user:pw@site.test',
    'http://@site.test/', 'https://x\\z.test', 'https://bad host.test', 'https://host.test:443/path',
    'https://site.test/\n', 'http://\t1.2.3.4', 'https://site.test/\ud800', {}, null]) {
    await assert.rejects(api.openWeb(url), { code: 'INVALID_URL' });
  }
  assert.deepEqual(opens, []);
});

test('a non-visible, ambiguous or closed Session cannot dispatch, even with tab services present', async () => {
  for (const alter of [
    ({ ctx }) => ctx.sessions.list.set(selection('A', 'B')),
    ({ ctx }) => ctx.sessions.list.set(selection('B')),
    ({ ctx }) => ctx.layout.panelInfo.set({ activePanelId: 'settings' }),
    ({ ctx }) => ctx.uiSession.sessionStatus.set(new Map([['A', { pendingInteraction: { kind: 'approval' } }]])),
    ({ ctx }) => { ctx.sessions.binding = () => undefined; },
    ({ session }) => session.set({ ...session.getSnapshot(), removed: true }),
    ({ session }) => session.set({ ...session.getSnapshot(), openState: 'loading' }),
    ({ session }) => session.set({ ...session.getSnapshot(), sessionId: 'B' }),
    ({ api }) => api.dispose(),
  ]) {
    const f = setup();
    alter(f);
    await assert.rejects(f.api.openTerminal(), { code: 'STALE' });
    await assert.rejects(f.api.openWeb('https://example.test'), { code: 'STALE' });
    assert.equal(f.opens.length, 0);
  }
});

test('explicit failure if a dispatch throws or the requested tab is not active and expanded', async () => {
  const { api, state } = setup();
  state.active = () => ({ kind: 'guide' });
  await assert.rejects(api.openTerminal(), { code: 'UNAVAILABLE' });
  state.active = () => ({ kind: 'terminal' });
  state.isExpanded = () => false;
  await assert.rejects(api.openTerminal(), { code: 'UNAVAILABLE' });
  state.openTab = () => { throw Error('internal stack'); };
  await assert.rejects(api.openTerminal(), { code: 'UNAVAILABLE', message: 'UNAVAILABLE' });
  await assert.rejects(api.list(), { code: 'UNAVAILABLE' });
});

test('strict command and result codecs reject absolute and ambiguous paths or a caller-supplied policy', async () => {
  const { api } = setup();
  const request = { action: 'read', projectId: 'file:///dir', path: '子目录/文档.txt' };
  assert.equal(commandSchema.safeParse(request).success, true);
  for (const path of ['', 'a//b', '..', './nested', 'a/../b', 'a/', '/home/file', '~/private', 'file:///dir/file',
    '\\host\\share', 'C:/private', 'C:local', 'doc:stream', 'NUL', 'folder/COM1.log', 'x./z', '\0', '\ud800']) {
    assert.equal(commandSchema.safeParse({ ...request, path }).success, false, path);
    await assert.rejects(api.read(path), { code: 'INVALID_PATH' });
  }
  for (const extra of [{ mode: 'danger-full-access' }, { owner: true }, { absolutePath: '/tmp' }, { sessionId: 'A' }]) {
    assert.equal(commandSchema.safeParse({ ...request, ...extra }).success, false);
  }
  assert.equal(resultSchema.safeParse({ ...request, ok: true, sessionId: 'A', root: '/dir', text: 'mock', readOnly: false }).success, false);
  assert.equal(resultSchema.safeParse({ ok: false, code: 'DENIED', stack: 'details' }).success, false);
});
