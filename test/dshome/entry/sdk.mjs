// Called by package.mjs using the installation's Node/ASAR reader. No DOM,
// renderer, live profile, model, user store or network is involved.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { withRuntime } from '../../support/runtime.mjs';

const trial = process.argv[2], bundle = join(trial, 'A');

test('packaged host and client mount Whale Workbench and Studio without session services', async () => {
  const data = await mkdtemp(join(trial, 'sdk-'));
  await withRuntime(bundle, data, {}, async ({ host, api, raw }) => {
    assert.equal(host.get('sessions'), undefined);
    const loaded = await api.load();
    assert.equal(loaded.revision, 0);
    const state = await api.dispatch({ type: 'create', project: 'QA',
      app: { name: 'Trial', modules: [{ key: 'memo', kind: 'notes', title: 'Memo' }] } }, loaded.revision);
    assert.equal(state.revision, 1);
    assert.equal(state.boards[0].name, 'Trial');
    assert.deepEqual((await api.studio({ action: 'list' })).boards, []);
    const reply = await raw({ request: { action: 'load' } });
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    assert.equal(reply.value.ok, true, JSON.stringify(reply.value));
    assert.equal(reply.value.state.revision, 1);
    await assert.rejects(raw({ agentId: 'retired', cmd: { action: 'list' } }, 'dshomeWhale/run'));
  });
});
