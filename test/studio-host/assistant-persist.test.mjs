import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { seedBoard, taskMemory } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';

function fakeSc() {
  return { async create() { return { sessionId: 'should-not-be-called' }; }, async rename() {}, async prompt() {}, cancel() {} };
}

async function callTool(manager, sid, name, args) {
  const def = manager.hostToolDefinitions.find(d => d.name === name);
  assert.ok(def, 'tool exists ' + name);
  return JSON.parse(await def.execute(args, { agent: { session: { id: sid } } }));
}

test('confirm cards, draft refs and data drafts survive plugin/host restart via disk persistence and remain confirmable with CAS', async t => {
  const tmpBase = await mkdtemp(join(tmpdir(), 'whale-persist-test-'));
  const facility = taskMemory();
  const seed = createStore(facility);
  const seeded = await seedBoard(seed, novelDef(), seedData());
  await seed.close();
  const store1 = createStore(facility);
  const baseOpts = { workspaceBaseDir: tmpBase };
  const access = { peer: new AbortController().signal, owner: () => true, authorized: () => true };

  const m1 = createAssistantManager({ store: store1, tasks: null, hostCtx: { get: () => null } }, { sessionController: fakeSc(), ...baseOpts });
  const sid = 'persist-session-1';
  await m1.run({ action: 'assistantOpen', boardId: seeded.id, sessionId: sid }, access);

  const wd = await callTool(m1, sid, 'wb_write_draft', { action: 'create', draftId: 'd_keep', title: '正文草稿', text: '持久化后的完整正文内容' });
  assert.equal(wd.ok, true);
  const staged = await callTool(m1, sid, 'wb_propose_data_change', {
    summary: '用草稿写入第9章正文',
    actions: [{ type: 'edit', table: 'chapter', id: 'c0', field: 'content', value: { draftId: 'd_keep', revision: 1 } }],
  });
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const cid = staged.cardId;
  await m1.flushPersistence(sid);
  await m1.dispose();
  await store1.close();

  const stateFile = join(tmpBase, 'whale-assistant-workspace', '.session-state', sid + '.json');
  const rawOnDisk = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(rawOnDisk.cards.length, 1);
  assert.equal(rawOnDisk.cards[0].status, 'pending');

  // Simulate a fresh host process after restart: brand-new manager with empty memory, same store data.
  const store2 = createStore(facility);
  const m2 = createAssistantManager({ store: store2, tasks: null, hostCtx: { get: () => null } }, { sessionController: fakeSc(), ...baseOpts });
  t.after(async () => { await m2.dispose(); await store2.close(); await rm(tmpBase, { recursive: true, force: true }); });
  const reopened = await m2.run({ action: 'assistantOpen', boardId: seeded.id, sessionId: sid }, access);
  assert.equal(reopened.cards.length, 1, 'pending card restored from disk after restart');
  assert.equal(reopened.cards[0].cardId, cid);
  assert.equal(reopened.cards[0].status, 'pending');

  const readDraft = await callTool(m2, sid, 'wb_read_draft', { draftId: 'd_keep' });
  assert.equal(readDraft.text, '持久化后的完整正文内容', 'draft text also persisted and restored');

  const confirmed = await m2.run({ action: 'assistantConfirmCard', sessionId: sid, cardId: cid, requestId: 'persist-confirm-1' }, access);
  assert.equal(confirmed.cards.find(c => c.cardId === cid)?.status, 'committed');
  assert.equal(confirmed.resultRevision, undefined);
  const boardAfter = await store2.run({ action: 'get', id: seeded.id });
  assert.equal(boardAfter.data.chapter.find(r => r._id === 'c0').content, '持久化后的完整正文内容', 'restored card writes real resolved draft text via CAS');

  // Reopen once more in a third manager: committed card persists and draft entry cleaned.
  const m3 = createAssistantManager({ store: store2, tasks: null, hostCtx: { get: () => null } }, { sessionController: fakeSc(), ...baseOpts });
  const r3 = await m3.run({ action: 'assistantOpen', boardId: seeded.id, sessionId: sid }, access);
  assert.equal(r3.cards.find(c => c.cardId === cid)?.status, 'committed');
  await m3.dispose();
});

test('card left in committing state at shutdown is restored as safe pending card', async t => {
  const tmpBase = await mkdtemp(join(tmpdir(), 'whale-persist-committing-'));
  t.after(() => rm(tmpBase, { recursive: true, force: true }));
  const base = join(tmpBase, 'whale-assistant-workspace', '.session-state');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(base, { recursive: true });
  await writeFile(join(base, 'sid-c1.json'), JSON.stringify({
    version: 1, savedAt: 1,
    cards: [{ cardId: 'c_mid', kind: 'data', boardId: 'b1', boardName: '台', baseRevision: 1, title: '半途卡', summary: '', status: 'committing', previewOps: [], detailOps: [], actions: [], createdAt: 1 }],
    drafts: [], designDrafts: [], dataDrafts: [],
  }), 'utf8');

  const facility = taskMemory();
  const store = createStore(facility);
  const seeded = await seedBoard(store, novelDef(), seedData());
  const access = { peer: new AbortController().signal, owner: () => true, authorized: () => true };
  const manager = createAssistantManager({ store, tasks: null, hostCtx: { get: () => null } }, { sessionController: fakeSc(), workspaceBaseDir: tmpBase });
  t.after(async () => { await manager.dispose(); await store.close(); });
  const snap = await manager.run({ action: 'assistantOpen', boardId: seeded.id, sessionId: 'sid-c1' }, access);
  assert.equal(snap.cards[0]?.status, 'pending', 'committing card normalized back to pending for safe retry');
});
