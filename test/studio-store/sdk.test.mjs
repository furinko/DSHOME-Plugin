import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { create, edit, latest, receipt } from './fixtures.mjs';

// Run under the installed desktop Electron in Node mode, or point DSH_SDK_ROOT
// at the offline SDK. All storage lives inside a fresh isolated temp directory.
const root = process.env.DSH_SDK_ROOT || (process.versions.electron && process.env.DSH_INSTALL_DIR);
test('real DSH storageDomain + JSON backend: isolated cold reopen, replay, revisions and rollback', {skip: !root}, async t => {
  const sdk = createRequire(join(root, 'package.json'));
  const { Context } = sdk('@deepseek-ai/cordis');
  const { Storage } = sdk('@deepseek-ai/dsh-storage');
  const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
  const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');
  const parent = await realpath(tmpdir());
  const path = await mkdtemp(join(parent, 'studio-store-'));
  t.after(async () => {
    const target = await realpath(path);
    assert.equal(path, target);
    assert.equal(dirname(target), parent);
    assert.match(basename(target), /^studio-store-[a-zA-Z0-9]{6}$/);
    await rm(target, { recursive: true });
  });
  async function open(fn) {
    const backend = new JsonStorageBackend(path);
    const ctx = new Context();
    new Storage(ctx);
    ctx.storage.backend.register('json', backend);
    const store = createStore(new DomainFacility(ctx, { backend: 'json' }));
    try { return await fn(store); }
    finally { await store.close(); await ctx.fiber.dispose(); await backend.close(); }
  }
  const board = await open(store => store.run(create()));
  const trial = { id:randomUUID(), name:'本地试算', baselineRevision:1, version:0,
    deltas:[{ table:'prices', id:'one', field:'value', value:22 }] };
  const changed = await open(async store => {
    assert.deepEqual(await store.run(latest(board.id)), board);
    await store.run({ action:'saveScenario', id:board.id, expectedRevision:1, scenario:trial });
    return store.run(edit(board));
  });
  await open(async store => {
    assert.equal(changed.data.prices[0].value, 6);
    assert.deepEqual(await store.run(receipt('create-1')), board);
    assert.deepEqual(await store.run(latest(board.id)), changed);
    assert.deepEqual(await store.run({action:'scenarios',id:board.id}),{scenarios:[{...trial,version:1}]});
    assert.deepEqual(await store.run(edit(board)), changed);
    const restored = await store.run({ action:'restore', id:board.id, expectedRevision:2, requestId:'restore', revision:1 });
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.data, board.data);
  });
  assert.equal((await open(store => store.run(latest(board.id)))).revision, 3);
});
