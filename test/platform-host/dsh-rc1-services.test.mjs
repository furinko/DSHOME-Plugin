import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerChat } from '../../src/dshome/chat/index.mjs';
import { createApi, mountRemote } from '../../src/dshome/platform/bridge.mjs';
import { REMOTE_PLATFORM, service } from '../../src/dshome/platform/wire.mjs';

const remindersSource = readFileSync(new URL('../../src/dshome/chat/reminders.mjs', import.meta.url), 'utf8');

test('manifest engines.dsh targets ^0.4.0-rc.1 and matches package version', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../bundle/dshome/manifest.json', import.meta.url), 'utf8'));
  const rootPkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.engines.dsh, '^0.4.0-rc.1');
  assert.equal(manifest.version, rootPkg.version);
  assert.equal(manifest.version, '0.5.0-preview.33-whale.32');
  assert.doesNotMatch(manifest.engines.dsh, /0\.3\.0/);
});

test('mountRemote binds through colon associated key remote:<namespace> and activates api', async () => {
  const generation = { getSnapshot: () => ({ id: 1 }), subscribe: () => () => {} };
  const bridge = createApi({ connection: { generation } });
  const remoteStub = { run: async () => ({ ok: true }) };
  let injectedKeys, disposed = false;
  const owner = {
    remote: { $mount: async info => { assert.equal(info, REMOTE_PLATFORM); return () => { disposed = true; }; } },
    inject(keys, callback) {
      injectedKeys = keys;
      // Strict 0.4 colon-only associated registry: dot keys resolve nothing.
      assert.ok(!keys.some(key => key.includes('.')));
      assert.deepEqual(keys, [`remote:${service}`]);
      const cleanup = callback({ get(name) { assert.equal(name, 'remote'); return { [service]: remoteStub }; } });
      return { dispose: () => { disposed = true; cleanup?.(); } };
    },
  };
  const yielded = [];
  const ctx = {
    connection: { generation },
    inject(keys, factory) {
      assert.deepEqual(keys, ['remote']);
      const gen = factory(owner);
      return (async () => {
        let step = await gen.next();
        while (!step.done) { yielded.push(step.value); step = await gen.next(); }
        return yielded;
      })();
    },
  };
  await mountRemote(ctx, REMOTE_PLATFORM, bridge, service);
  assert.deepEqual(injectedKeys, [`remote:${service}`]);
  assert.equal(yielded.length, 2);
  assert.equal(bridge.api.available(), true, 'bridge bound to colon-keyed remote service');
  for (const release of [...yielded].reverse()) release();
  assert.equal(disposed, true);
  assert.equal(bridge.api.available(), false);
  bridge.dispose();
});

test('registerChat injects uiSession:sessionStatus colon key and preserves dotted property access', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => null, setItem() {} }, clearTimeout, setTimeout };
  const injectedLists = [];
  const React = {
    createElement: () => ({ type: 'mock' }), Fragment: Symbol('fragment'),
    Component: class { constructor(props) { this.props = props; this.state = { failed: false }; } },
    useRef: () => ({ current: null }), useState: () => [null, () => {}], useLayoutEffect: () => {},
    useSyncExternalStore: () => ({ activePanelId: null }),
  };
  const ctx = {
    locale: { subscribe: () => () => {}, getSnapshot: () => 'zh', register: () => () => {}, bind: () => key => key },
    slots: { inject: (name, fn) => fn(), register: () => () => {} },
    effect(factory) {
      const gen = factory();
      let step = gen.next();
      while (!step.done) step = gen.next();
      return () => {};
    },
    inject(keys) {
      injectedLists.push(keys);
      assert.ok(keys.includes('uiSession:sessionStatus'), JSON.stringify(keys));
      assert.ok(!keys.includes('uiSession.sessionStatus'), 'dot associated key must not be injected');
      return { dispose() {} };
    },
  };
  try {
    registerChat(ctx, React);
    assert.equal(injectedLists.length, 1);
    assert.ok(injectedLists[0].includes('sessions') && injectedLists[0].includes('connection'));
    assert.match(remindersSource, /ctx\.uiSession\.sessionStatus/);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
