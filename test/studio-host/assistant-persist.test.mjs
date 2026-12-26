import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { seedBoard, taskMemory } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';

const edit = { type: 'edit', table: 'chapter', id: 'c0', field: 'content', value: '核对' };
const sid = 'persist-session-1';

async function sandbox(t, options = {}) {
  const home = await fs.mkdtemp(join(tmpdir(), 'whale-persist-test-'));
  const dir = join(home, 'whale-assistant-state');
  const legacy = join(home, 'whale-assistant-workspace', '.session-state');
  const access = { peer: new AbortController().signal, owner: () => true, authorized: () => true };
  const facility = taskMemory();
  let manager, store;
  async function close() {
    await manager?.dispose();
    await store?.close();
  }
  t.after(async () => {
    try { await close(); }
    finally { await fs.rm(home, { recursive: true, force: true }); }
  });
  store = createStore(facility);
  const { id } = await seedBoard(store, novelDef(), seedData());
  async function invoke(name, args) {
    const def = manager.hostToolDefinitions.find(d => d.name === name);
    return JSON.parse(await def.execute(args, { agent: { session: { id: sid } } }));
  }
  return {
    dir, legacy, id, invoke,
    async open(sessionId = sid) {
      await close();
      store = createStore(facility);
      manager = createAssistantManager({ store }, { workspaceBaseDir: home, ...options });
      return manager.run({ action: 'assistantOpen', boardId: id, sessionId }, access);
    },
    run: (action, args) => manager.run({ action, sessionId: sid, ...args }, access),
    board: () => store.run({ action: 'get', id }),
    flush: () => manager.flushPersistence(sid),
    async tool(name, args) {
      const result = await invoke(name, args);
      assert.equal(result.ok, true, result.error);
      return result;
    },
    async file() {
      const files = await fs.readdir(dir);
      assert.equal(files.length, 1);
      assert.match(files[0], /^[a-f0-9]{64}\.json$/);
      return join(dir, files[0]);
    },
  };
}

test('确认卡和草稿跨进程恢复，存放在助手工作区之外，人工确认后以原版本写入一次', async t => {
  const h = await sandbox(t);
  await h.open();
  const text = '持久化后的完整正文内容';
  await h.tool('wb_write_draft', { action: 'create', draftId: 'd_keep', text });
  const value = { draftId: 'd_keep', revision: 1 };
  const { cardId } = await h.tool('wb_propose_data_change', { summary: '用草稿写入第9章正文', actions: [{ ...edit, value }] });
  await h.flush();
  const saved = JSON.parse(await fs.readFile(await h.file(), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.sessionId, sid);
  assert.equal(saved.cards.length, 1);
  assert.equal(saved.cards[0].status, 'pending');
  assert.ok(!('dataDrafts' in saved));
  await assert.rejects(fs.stat(h.legacy), { code: 'ENOENT' });

  const reopened = await h.open();
  assert.equal(reopened.cards.length, 1);
  const approvalId = reopened.cards[0].cardId;
  assert.notEqual(approvalId, cardId);
  assert.equal(reopened.cards[0].status, 'pending');
  assert.equal((await h.tool('wb_read_draft', { draftId: 'd_keep' })).text, text);
  await h.run('assistantSetApproval', { mode: 'all' });
  assert.equal((await h.board()).revision, 1);
  const confirmed = await h.run('assistantConfirmCard', { cardId: approvalId, requestId: 'persist-confirm-1' });
  assert.equal(confirmed.cards[0].status, 'committed');
  assert.equal(confirmed.resultRevision, undefined);
  assert.equal((await h.board()).data.chapter.find(r => r._id === 'c0').content, text);
  assert.equal((await h.open()).cards.find(c => c.cardId === approvalId)?.status, 'committed');
  assert.equal((await h.board()).revision, 2);
});

test('旧 committing 卡无回执且基线未变时仅允许人工复核，旧文件保持原样', async t => {
  const h = await sandbox(t);
  const file = join(h.legacy, sid + '.json');
  const old = JSON.stringify({
    version: 1, savedAt: 1,
    cards: [{ cardId: 'c_mid', kind: 'data', boardId: h.id, boardName: '台', baseRevision: 1, title: '半途卡',
      summary: '', status: 'committing', previewOps: [], detailOps: [], actions: [edit], createdAt: 1 }],
    drafts: [], designDrafts: [], dataDrafts: [],
  });
  await fs.mkdir(h.legacy, { recursive: true });
  await fs.writeFile(file, old);
  const snap = await h.open();
  assert.equal(snap.cards[0]?.status, 'pending');
  assert.equal(snap.cards[0].ops[0].changes[0].afterPreview, edit.value);
  assert.equal((await h.run('assistantSetApproval', { mode: 'all' })).cards[0].status, 'pending');
  await h.tool('wb_propose_data_change', { summary: '追加', actions: [{ ...edit, value: '新内容' }] });
  assert.equal((await h.run('assistantSetApproval', { mode: 'all' })).cards[0].status, 'pending');
  assert.equal((await h.board()).revision, 1);
  await h.run('assistantReset');
  assert.equal((await h.open()).cards.length, 0);
  assert.equal(await fs.readFile(file, 'utf8'), old);
});

test('早期误报失败的卡按原命令查回执，精简历史时仍保留待审卡', async t => {
  const h = await sandbox(t);
  await h.open();
  const { cardId } = await h.tool('wb_propose_data_change', { summary: '编辑', actions: [edit] });
  await h.flush();
  const file = await h.file();
  const [card] = JSON.parse(await fs.readFile(file, 'utf8')).cards;
  await h.run('assistantConfirmCard', { cardId, requestId: 'confirm' });
  await h.open('other');
  const cards = [
    { ...card, cardId: 'pending', baseRevision: 2, actions: [{ ...edit, value: '新修改' }] },
    ...Array.from({ length: 65 }, (_, i) => ({ ...card, cardId: 'history_' + i, status: 'dismissed' })),
    { ...card, status: 'failed' },
  ];
  await fs.mkdir(h.legacy, { recursive: true });
  await fs.writeFile(join(h.legacy, sid + '.json'), JSON.stringify({ version: 1, cards }));
  await fs.rm(file);
  const restored = await h.open();
  assert.equal(restored.cards.find(c => c.cardId === cardId).status, 'committed');
  const pending = restored.cards.find(c => c.status === 'pending');
  assert.notEqual(pending.cardId, 'pending');
  await h.flush();
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.cards.length, 61);
  assert.equal(saved.cards.find(c => c.cardId === pending.cardId).commandId, 'pending');
  assert.equal((await h.board()).revision, 2);
});

test('旧文件名有歧义或大小写不符时不读取，损坏的旧快照不影响新会话', async t => {
  const h = await sandbox(t);
  await fs.mkdir(h.legacy, { recursive: true });
  const old = JSON.stringify({ version: 1, cards: [], drafts: [{ draftId: 'secret', revision: 1, text: 'other session' }] });
  const long = 'x'.repeat(120);
  for (const name of ['a_b', sid.toUpperCase(), long]) await fs.writeFile(join(h.legacy, name + '.json'), old);
  await fs.writeFile(join(h.legacy, 'broken.json'), '{');
  for (const id of ['a:b', 'a_b', sid, long, long + 'x', 'broken']) {
    const snap = await h.open(id);
    assert.equal(snap.turnNotice?.kind, 'persistence');
    assert.equal(snap.cards.length, 0);
  }
  await assert.rejects(fs.stat(h.dir), { code: 'ENOENT' });
});

test('v2 身份不符或内容损坏时不恢复且不覆盖原件，即便存在旧快照也不回退', async t => {
  const h = await sandbox(t);
  await h.open();
  await h.tool('wb_propose_data_change', { summary: '编辑', actions: [edit] });
  await h.flush();
  const file = await h.file();
  const data = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.mkdir(h.legacy, { recursive: true });
  await fs.writeFile(join(h.legacy, sid + '.json'), JSON.stringify({ ...data, version: 1 }));
  // Finish the current writer before simulating an interruption on disk.
  await h.open('other');
  for (const raw of [JSON.stringify({ ...data, sessionId: 'other' }), '{', '']) {
    await fs.writeFile(file, raw);
    const snap = await h.open();
    assert.equal(snap.cards.length, 0);
    assert.equal(snap.turnNotice?.kind, 'persistence');
    await h.run('assistantReset');
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  }
});

test('同目录替换失败保留完整旧档，超出 UTF-8 容量的草稿在修改前拒绝，成功后清除告警', async t => {
  const stateFs = { ...fs };
  const maxDraftChars = 2 * 1024 * 1024;
  const h = await sandbox(t, { stateFs, limits: { maxDraftChars, maxDraftWriteChars: maxDraftChars } });
  await h.open();
  const draft = (action, text) => h.tool('wb_write_draft', { action, text, draftId: 'body' });
  await draft('create', '已保存');
  await h.flush();
  const file = await h.file();
  const before = await fs.readFile(file, 'utf8');
  stateFs.rename = async () => { throw Error('simulated interruption'); };
  await draft('replace', '写入中');
  await h.flush();
  assert.equal((await h.run('assistantGet')).turnNotice?.kind, 'persistence');
  assert.equal(await fs.readFile(await h.file(), 'utf8'), before);
  stateFs.rename = fs.rename;
  const refused = await h.invoke('wb_write_draft', { action: 'replace', draftId: 'body', text: '字'.repeat(maxDraftChars) });
  assert.equal(refused.code, 'CAPACITY');
  assert.match(refused.error, /6 MiB/);
  assert.equal((await h.tool('wb_read_draft', { draftId: 'body' })).text, '写入中');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  await draft('replace', '修改后');
  await h.flush();
  assert.equal((await h.run('assistantGet')).turnNotice, null);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).drafts[0].text, '修改后');
});

test('接近 6 MiB 时拒绝超限追加与合并卡，保留旧预览，仍可撤销、确认和重开', async t => {
  const maxDraftChars = 2 * 1024 * 1024;
  const h = await sandbox(t, { limits: { maxDraftChars, maxDraftWriteChars: maxDraftChars } });
  await h.open();
  const { cardId } = await h.tool('wb_propose_data_change', { summary: '编辑', actions: [edit] });
  const draftId = 'body';
  const text = '字'.repeat(maxDraftChars - 3000);
  await h.tool('wb_write_draft', { action: 'create', draftId, text });
  await h.flush();
  const append = await h.invoke('wb_write_draft', { action: 'append', draftId, text: '字'.repeat(3000) });
  assert.equal(append.code, 'CAPACITY');
  const merge = await h.invoke('wb_propose_data_change', { summary: '过大', actions: [{ ...edit, value: '字'.repeat(3000) }] });
  assert.equal(merge.code, 'CAPACITY');
  const reloaded = await h.open();
  assert.deepEqual(reloaded.cards.map(c => c.status), ['pending']);
  assert.notEqual(reloaded.cards[0].cardId, cardId);
  const saved = await h.tool('wb_read_draft', { draftId });
  assert.equal(saved.revision, 1);
  assert.equal(saved.chars, text.length);
  assert.equal((await h.run('assistantDismissCard', { cardId: reloaded.cards[0].cardId })).turnNotice, null);
  assert.equal((await h.open()).cards[0].status, 'dismissed');
  const next = await h.tool('wb_propose_data_change', { summary: '另一次编辑', actions: [edit] });
  const committed = await h.run('assistantConfirmCard', { cardId: next.cardId, requestId: 'approve' });
  assert.equal(committed.turnNotice, null);
  assert.equal((await h.open()).cards[0].status, 'committed');
  assert.equal((await h.board()).revision, 2);
});

test('已落表的历史卡仍在等待通知时，新接收的草稿也能保存和重开', { timeout: 10000 }, async t => {
  const sending = Promise.withResolvers(), resume = Promise.withResolvers();
  const maxDraftChars = 2 * 1024 * 1024;
  const h = await sandbox(t, {
    limits: { maxDraftChars, maxDraftWriteChars: maxDraftChars },
    sessionController: { async prompt() { sending.resolve(); await resume.promise; } },
  });
  await h.open();
  const { cardId } = await h.tool('wb_propose_data_change', { summary: '编辑', actions: [{ ...edit, value: '改'.repeat(5000) }] });
  const confirm = h.run('assistantConfirmCard', { cardId, requestId: 'approve' });
  const text = '字'.repeat(maxDraftChars - 1000);
  try {
    await sending.promise;
    await h.tool('wb_write_draft', { action: 'create', draftId: 'body', text });
    await h.flush();
    const saved = JSON.parse(await fs.readFile(await h.file(), 'utf8'));
    assert.equal(saved.drafts[0]?.text.length, text.length);
  } finally { resume.resolve(); await confirm; }
  await h.open();
  assert.equal((await h.tool('wb_read_draft', { draftId: 'body' })).chars, text.length);
});
