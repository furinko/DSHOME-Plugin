// $env:ELECTRON_RUN_AS_NODE='1'; $env:DSH_SDK_ROOT=$env:DSH_INSTALL_DIR; & $env:DSH_NODE_EXECUTABLE test/studio-execution/sdk-storage.mjs
// Real installed rc.5 storage-domain + JSON backend probe for the two task
// storage units, with all files in a fresh isolated temp directory.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createTaskStorage, TASKS_DOMAIN, DRAFTS_DOMAIN } from '../../src/dshome/platform/studio/execution/storage.mjs';
import { createBoardLedger, addReceipt } from '../../src/dshome/platform/studio/execution/ledger.mjs';
import { makeDraftBlob } from '../../src/dshome/platform/studio/execution/drafts.mjs';

const root = process.env.DSH_SDK_ROOT || (process.versions.electron && process.env.DSH_INSTALL_DIR);
assert.ok(root, 'DSH_SDK_ROOT or Electron runtime with DSH_INSTALL_DIR is required');
const sdk = createRequire(join(root, 'package.json'));
assert.equal(sdk('./package.json').version, '0.3.0-rc.5');
const { Context } = sdk('@deepseek-ai/cordis');
const { Storage } = sdk('@deepseek-ai/dsh-storage');
const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');

const parent = await realpath(tmpdir());
const path = await mkdtemp(join(parent, 't92-task-storage-'));
assert.equal(dirname(path), parent);
assert.match(basename(path), /^t92-task-storage-[a-zA-Z0-9]{6}$/);
try {
  async function open(fn) {
    const backend = new JsonStorageBackend(path);
    const ctx = new Context();
    new Storage(ctx);
    ctx.storage.backend.register('json', backend);
    const facility = new DomainFacility(ctx, { backend: 'json' });
    try { return await fn(facility); }
    finally {
      try { await ctx.fiber.dispose(); } finally { await backend.close(); }
    }
  }
  const boardId = 'board-real-storage';
  let ledger = createBoardLedger({ boardId });
  ledger = addReceipt(ledger, 'req-real', { digest: 'a'.repeat(64), kind: 'taskstart', at: 7, resultRef: 'task-real' });
  const blob = makeDraftBlob('真实存储域草稿正文\n第二行', { kind: 'markdown', title: '真实草稿', createdAt: 9 });
  assert.equal(TASKS_DOMAIN.name, 'dshome_tasks');
  assert.equal(DRAFTS_DOMAIN.name, 'dshome_task_drafts');
  assert.equal(TASKS_DOMAIN.layout, 'single');
  assert.equal(DRAFTS_DOMAIN.layout, 'per-record');

  await open(async facility => {
    const storage = createTaskStorage(facility);
    assert.equal(await storage.readLedger(boardId), null);
    assert.deepEqual(await storage.listLedgers(), []);
    await storage.writeLedger(ledger);
    assert.deepEqual(await storage.readLedger(boardId), ledger);
    await assert.rejects(storage.writeLedger({ ...ledger, version: 2 }), { code: 'UNAVAILABLE' });
    assert.deepEqual(await storage.readLedger(boardId), ledger, 'invalid ledger write never overwrites');
    await storage.putBlob(blob.sha256, blob);
    await storage.putBlob(blob.sha256, blob);
    assert.deepEqual(await storage.getBlob(blob.sha256), blob);
    assert.deepEqual(await storage.listBlobKeys(), [blob.sha256]);
    assert.deepEqual((await storage.listLedgers()).map(item => item.boardId), [boardId]);
    await storage.close();
  });
  console.log('PASS real storageDomain JSON: dshome_tasks/dshome_task_drafts write, validate and read back');

  await open(async facility => {
    const storage = createTaskStorage(facility);
    assert.deepEqual(await storage.readLedger(boardId), ledger, 'ledger survives cold reopen');
    assert.deepEqual(await storage.getBlob(blob.sha256), blob, 'draft blob survives cold reopen');
    assert.deepEqual(await storage.listBlobKeys(), [blob.sha256]);
    await storage.deleteLedger(boardId);
    assert.equal(await storage.readLedger(boardId), null);
    assert.deepEqual(await storage.listLedgers(), []);
    await storage.deleteBlobs([blob.sha256]);
    assert.deepEqual(await storage.listBlobKeys(), []);
    assert.equal(await storage.getBlob(blob.sha256), null);
    await storage.close();
  });
  console.log('PASS real storageDomain JSON: cold reopen persists ledger/drafts; deleteLedger/deleteBlobs clean up');
} finally {
  const target = await realpath(path);
  assert.equal(dirname(target), parent);
  await rm(target, { recursive: true, force: true });
}
