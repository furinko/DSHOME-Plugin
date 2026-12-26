import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../../src/dshome/platform/bridge.mjs';
import { seedBoard, taskMemory, loseAcknowledgement } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';

const edit = { type: 'edit', table: 'chapter', id: 'c0', field: 'content', value: 'Reviewed' };
const remove = { type: 'remove', table: 'outline', id: 'o1' };

async function assistant(t, sessionId = 'review') {
  const facility = taskMemory();
  const store = createStore(facility);
  const { id } = await seedBoard(store, novelDef(), seedData());
  const files = new Map(), prompts = [];
  const stateFs = {
    async mkdir() {},
    async readFile(path) { return files.get(path) ?? ''; },
    async writeFile(path, text) { files.set(path, text); },
  };
  const sessionController = { async prompt(r) { prompts.push(r.content[0].text); } };
  const access = { peer: new AbortController().signal, owner: () => true, authorized: () => true };
  const create = () => createAssistantManager(
    { store, tasks: null, hostCtx: { get: () => null } },
    { stateFs, workspaceBaseDir: 'memory', sessionController },
  );
  const manager = create();
  t.after(async () => { await manager.dispose(); await store.close(); });
  const run = (action, args = {}, target = manager) => target.run({ action, sessionId, ...args }, access);
  const open = (sid = sessionId, target) => run('assistantOpen', { boardId: id, sessionId: sid }, target);
  const get = (boardId = id) => store.run({ action: 'get', id: boardId });
  const flush = () => manager.flushPersistence(sessionId);
  const revoke = () => manager.revoke(access.peer);
  const confirm = (cardId, target) => run('assistantConfirmCard', { cardId, requestId: 'confirm-1' }, target);
  async function invoke(name, args = {}) {
    const def = manager.hostToolDefinitions.find(d => d.name === name);
    return JSON.parse(await def.execute(args, { agent: { session: { id: sessionId } } }));
  }
  async function tool(name, args) {
    const out = await invoke(name, args);
    assert.equal(out.ok, true, JSON.stringify(out));
    return out;
  }
  async function propose(action, boardId = id) {
    return (await tool('wb_propose_data_change', { boardId, summary: 'Review change', actions: [action] })).cardId;
  }
  await open();
  return { facility, store, files, prompts, stateFs, sessionController, create, manager, run, open, get, flush, revoke, confirm, propose, invoke, tool };
}

test('C1 对照 · 启用数据自动档前已含删行的卡保持待审', async t => {
  const h = await assistant(t);
  await h.propose(remove);
  const result = await h.run('assistantSetApproval', { mode: 'data' });
  assert.equal(result.cards[0].status, 'pending');
  assert.equal((await h.get()).data.outline.length, 1);
});

test('A1 数据自动档处理队列时，后加的删行必须留待手动确认', async t => {
  const h = await assistant(t);
  const second = await seedBoard(h.store, novelDef(), seedData());
  await h.propose(edit);
  const queued = await h.propose(edit, second.id);
  const firstReceipt = Promise.withResolvers(), resume = Promise.withResolvers();
  h.sessionController.prompt = async () => { firstReceipt.resolve(); await resume.promise; };
  const pending = h.run('assistantSetApproval', { mode: 'data' });
  await firstReceipt.promise;
  let replacement;
  try { replacement = await h.propose(remove, second.id); } finally { resume.resolve(); }
  const result = await pending;
  assert.notEqual(replacement, queued);
  assert.equal(result.cards.find(c => c.cardId === replacement).status, 'pending');
  assert.equal((await h.get()).revision, 2);
  assert.equal((await h.get(second.id)).data.outline.length, 1);
});

test('自动写卡在保存提交状态期间切回手动，恢复执行前再次核对审批档', async t => {
  const h = await assistant(t);
  await h.propose(edit);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const write = h.stateFs.writeFile;
  h.stateFs.writeFile = async (path, text) => {
    if (JSON.parse(text).cards[0].status === 'committing') {
      entered.resolve();
      await resume.promise;
    }
    await write(path, text);
  };
  const pending = h.run('assistantSetApproval', { mode: 'data' });
  await entered.promise;
  try { await h.run('assistantSetApproval', { mode: 'manual' }); }
  finally { resume.resolve(); }
  assert.equal((await pending).cards[0].status, 'pending');
  assert.equal((await h.get()).revision, 1);
});

for (const phase of ['打开清单', '暂存数据块', '发布修订', '发布后回执不可读']) {
  test(`自动批准在${phase}期间撤回，只按实际提交结果结算`, async t => {
    const h = await assistant(t);
    const id = await h.propose(edit);
    const receipts = [], run = h.store.run;
    h.store.run = (request, authorized) => {
      if (request.action === 'receipt') {
        receipts.push(request.requestId);
        if (phase === '发布后回执不可读' && receipts.length === 1) throw Error('temporarily unavailable');
      }
      return run(request, authorized);
    };
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    if (phase === '打开清单') {
      const open = h.facility.open;
      h.facility.open = async spec => {
        h.facility.open = open;
        entered.resolve();
        await resume.promise;
        return open(spec);
      };
    } else {
      h.facility.hooks.afterPut = async (_name, key, _id, value) => {
        const hit = phase === '暂存数据块' ? key === 'chunks'
          : key === 'manifests' && value.entries.at(-1)?.revision === 2;
        if (!hit) return;
        entered.resolve();
        await resume.promise;
      };
    }
    const auto = h.run('assistantSetApproval', { mode: 'data' });
    await entered.promise;
    let renewed;
    try {
      const manual = await h.run('assistantSetApproval', { mode: 'manual' });
      assert.equal(manual.approvalMode, 'manual');
      if (phase === '暂存数据块') renewed = h.run('assistantSetApproval', { mode: 'data' });
    } finally { resume.resolve(); }
    const [result] = await Promise.all([auto, renewed]);
    if (phase.startsWith('发布')) {
      assert.deepEqual(receipts, ['asrc_' + id]);
      if (phase === '发布后回执不可读') {
        assert.equal(result.cards[0].status, 'uncertain');
        assert.equal(h.prompts.length, 0);
        await h.confirm(id);
      }
      const [card] = (await h.run('assistantGet')).cards;
      assert.equal(card.status, 'committed');
      assert.equal(card.resultRevision, 2);
      assert.equal(h.prompts.length, 1);
    } else {
      assert.equal(result.cards[0].status, 'pending');
      const toConfirm = renewed ? await h.propose({ ...edit, value: 'Updated review' }) : id;
      await h.manager.pumpTasks('review');
      assert.match((await h.run('assistantGet')).cards[0].message, /自动审批已撤回/);
      assert.equal((await h.get()).revision, 1);
      assert.equal(h.prompts.length, 0);
      assert.equal((await h.confirm(toConfirm)).cards[0].status, 'committed');
    }
    assert.equal((await h.get()).revision, 2);
  });
}

test('A2 从旧预览确认一项编辑，不能同时提交后来追加的删行', async t => {
  const h = await assistant(t);
  await h.propose(edit);
  const preview = (await h.run('assistantGet')).cards[0];
  assert.equal(preview.hasRemove, false);
  const id = await h.propose(remove);
  await assert.rejects(h.confirm(preview.cardId), err => ['STALE', 'NOT_FOUND'].includes(err.code));
  assert.equal((await h.get()).data.outline.length, 1);
  const updated = (await h.run('assistantGet')).cards[0];
  assert.equal(updated.cardId, id);
  assert.equal(updated.hasRemove, true);
  await h.confirm(id);
  const board = await h.get();
  assert.equal(board.data.outline.length, 0);
  assert.equal(board.data.chapter[0].content, edit.value);
  assert.equal(board.revision, 2);
});

test('A3 正式表已发布但应答丢失，卡片应能通过回执核实结果', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  h.facility.hooks.afterPut = loseAcknowledgement;
  const result = await h.confirm(cardId);
  const receipt = await h.store.run({ action: 'receipt', requestId: 'asrc_' + cardId });
  assert.equal(receipt.revision, 2);
  assert.equal((await h.get()).data.chapter[0].content, edit.value);
  assert.deepEqual([result.cards[0].status, h.prompts.some(s => s.includes('未被本卡覆盖'))], ['committed', false]);
});

test('A4 恢复到落表前最后一份快照，已发布的卡应按回执对账', async t => {
  const h = await assistant(t);
  const id = await h.propose(edit);
  await h.flush();
  const before = structuredClone(h.files);
  await h.confirm(id);
  await h.manager.dispose();
  h.files.clear();
  for (const [key, value] of before) h.files.set(key, value);
  const next = h.create();
  t.after(() => next.dispose());
  const opened = await h.open('review', next);
  assert.equal(opened.cards[0].status, 'committed');
  const result = await h.confirm(id, next);
  assert.equal((await h.get()).revision, 2);
  assert.equal(result.cards[0].status, 'committed');
  assert.equal(h.prompts.length, 1);
});

test('应答丢失后查不到回执时保留未决，重复点击只核对，不重新写入或虚报失败', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  const run = h.store.run;
  let writes = 0, hidden = true;
  h.store.run = (req, authorized) => {
    if (req.action === 'edit') writes++;
    if (req.action === 'receipt' && hidden) return null;
    return run(req, authorized);
  };
  h.facility.hooks.afterPut = loseAcknowledgement;
  const check = async () => {
    const snap = await h.confirm(cardId);
    assert.equal(snap.cards[0].status, 'uncertain');
    assert.match(snap.cards[0].message, /核对/);
    assert.equal(h.prompts.length, 0);
    assert.equal(writes, 1);
  };
  await check();
  await h.run('assistantSetApproval', { mode: 'all' });
  await check();
  hidden = false;
  assert.equal((await h.confirm(cardId)).cards[0].status, 'committed');
  assert.equal((await h.get()).revision, 2);
  assert.equal(writes, 1);
  assert.equal(h.prompts.length, 1);
});

test('核对出尚未发布的修改须重新确认，重放核对请求不能变成写入，原写入号跨重开保留', async t => {
  for (const reopen of [false, true]) {
    const h = await assistant(t, reopen ? 'verify-reopen' : 'verify');
    const id = await h.propose(edit);
    const run = h.store.run;
    const writes = [];
    let offline = true;
    h.store.run = (req, authorized) => {
      if (req.action === 'edit') writes.push(req.requestId);
      if (offline && ['edit', 'receipt'].includes(req.action)) throw Object.assign(Error(), { code: 'FAILED' });
      return run(req, authorized);
    };
    assert.equal((await h.confirm(id)).cards[0].status, 'uncertain');
    offline = false;
    const verify = () => h.run('assistantConfirmCard', { cardId: id, requestId: 'verify-only' });
    if (reopen) h.revoke();
    const checked = reopen ? await h.open() : await verify();
    const replacement = checked.cards[0];
    assert.equal(replacement.status, 'pending');
    assert.notEqual(replacement.cardId, id);
    await assert.rejects(verify(), { code: 'NOT_FOUND' });
    await h.run('assistantSetApproval', { mode: 'all' });
    h.revoke();
    const [restored] = (await h.open()).cards;
    assert.equal(restored.status, 'pending');
    assert.notEqual(restored.cardId, replacement.cardId);
    await assert.rejects(verify(), { code: 'NOT_FOUND' });
    await assert.rejects(h.confirm(replacement.cardId), { code: 'NOT_FOUND' });
    assert.equal((await h.get()).revision, 1);
    assert.equal(writes.length, 1);
    assert.equal((await h.confirm(restored.cardId)).cards[0].status, 'committed');
    assert.deepEqual(writes, ['asrc_' + id, 'asrc_' + id]);
    assert.equal((await h.get()).revision, 2);
  }
});

test('未决状态未能落盘，重开旧待审快照后，重放核对请求不得写入', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  await h.flush();
  const { writeFile } = h.stateFs, { run } = h.store;
  h.stateFs.writeFile = async () => { throw Error('disk full'); };
  h.store.run = (req, authorized) => {
    if (['edit', 'receipt'].includes(req.action)) throw Error('offline');
    return run(req, authorized);
  };
  const verify = target => h.run('assistantConfirmCard', { cardId, requestId: 'verify-only' }, target);
  assert.equal((await h.confirm(cardId)).cards[0].status, 'uncertain');
  assert.equal((await verify()).turnNotice.kind, 'persistence');
  await h.manager.dispose();
  h.stateFs.writeFile = writeFile;
  h.store.run = run;
  const next = h.create();
  t.after(() => next.dispose());
  const [restored] = (await h.open('review', next)).cards;
  assert.equal(restored.status, 'pending');
  await assert.rejects(verify(next), { code: 'NOT_FOUND' });
  assert.equal((await h.get()).revision, 1);
  await h.confirm(restored.cardId, next);
  assert.equal((await h.store.run({ action: 'receipt', requestId: 'asrc_' + cardId })).revision, 2);
});

for (const [label, change] of [
  ['删除表', { op: 'remove', path: '/tables/1' }],
  ['整组替换后缺少字段', { op: 'replace', path: '/tables/1/fields', value: novelDef().tables[1].fields.slice(0, 2) }],
  ['存储字段改为公式', { op: 'add', path: '/tables/0/fields/1/formula', value: '"新标题"' }],
]) {
  test(`全托管遇到${label}仍须用户核对改台卡`, async t => {
    const h = await assistant(t);
    await h.tool('wb_patch_definition', { changes: [change] });
    await h.tool('wb_validate_definition');
    const { cardId } = await h.tool('wb_stage_design_card', { summary: '修改定义' });
    const { cards } = await h.run('assistantSetApproval', { mode: 'all' });
    assert.equal(cards[0].status, 'pending');
    assert.match(cards[0].message, /手动确认/);
    assert.equal((await h.get()).revision, 1);
    await h.confirm(cardId);
    assert.equal((await h.get()).revision, 2);
  });
}

test('改台卡详情只返回副本，改动读取结果不能改变待确认命令', async t => {
  const h = await assistant(t);
  await h.tool('wb_patch_definition', { changes: [{ op: 'replace', path: '/name', value: '已预览' }] });
  await h.tool('wb_validate_definition');
  const { cardId } = await h.tool('wb_stage_design_card', { summary: '改名' });
  const detail = await h.run('assistantCardDetail', { cardId });
  const snap = await h.run('assistantGet');
  snap.cards[0].stats.tables = 0;
  detail.card.definition.name = '未预览';
  const again = await h.run('assistantCardDetail', { cardId });
  assert.equal(again.card.definition.name, '已预览');
  assert.equal(again.card.stats.tables, novelDef().tables.length);
  await h.confirm(cardId);
  assert.equal((await h.get()).name, '已预览');
});

test('改台卡丢失应答也按原 revise 请求核对，回执唤醒只投递一次', async t => {
  const h = await assistant(t);
  await h.tool('wb_patch_definition', { changes: [{ op: 'replace', path: '/name', value: '改名后' }] });
  await h.tool('wb_validate_definition');
  const { cardId } = await h.tool('wb_stage_design_card', { summary: '改名' });
  h.facility.hooks.afterPut = loseAcknowledgement;
  const result = await h.confirm(cardId);
  assert.equal(result.cards[0].status, 'committed');
  assert.equal((await h.get()).name, '改名后');
  await h.confirm(cardId);
  assert.equal(h.prompts.length, 1);
  assert.match(h.prompts[0], /revision=2/);
});

test('相同写入号但目标或内容不同的回执，恢复后只准核对，拒绝认领', async t => {
  for (const anotherBoard of [false, true]) {
    const h = await assistant(t);
    const cardId = await h.propose(edit);
    await h.manager.dispose();
    const target = anotherBoard ? await seedBoard(h.store, novelDef(), seedData()) : await h.get();
    await h.store.run({
      action: 'edit', id: target.id, expectedRevision: 1, requestId: 'asrc_' + cardId,
      actions: [anotherBoard ? edit : { ...edit, value: 'Other' }],
    });
    const next = h.create();
    t.after(() => next.dispose());
    const opened = await h.open('review', next);
    assert.equal(opened.cards[0].status, 'uncertain');
    assert.equal((await h.confirm(cardId, next)).cards[0].status, 'uncertain');
    assert.equal(h.prompts.length, 0);
    assert.equal((await h.get()).revision, anotherBoard ? 1 : 2);
    const reset = await h.run('assistantReset', {}, next);
    assert.equal(reset.cards.length, 0);
    assert.match(reset.turnNotice.text, /写入结果仍未确定/);
  }
});

test('默认容量下连续追加大草稿，超限不丢待核对卡、待审卡和已接受的草稿', async t => {
  const h = await assistant(t);
  const unknown = await h.propose(edit);
  const run = h.store.run;
  h.store.run = (req, authorized) => {
    if (req.requestId === 'asrc_' + unknown) throw Object.assign(Error(), { code: 'FAILED' });
    return run(req, authorized);
  };
  assert.equal((await h.confirm(unknown)).cards[0].status, 'uncertain');
  const pending = await h.propose({ ...edit, value: 'second' });
  const text = '字'.repeat(60000);
  let last;
  for (let i = 0; i < 36; i++) {
    const draftId = 'body-' + Math.floor(i / 3);
    last = await h.invoke('wb_write_draft', { action: i % 3 ? 'append' : 'create', draftId, text });
    if (!last.ok) break;
  }
  assert.equal(last.code, 'CAPACITY');
  h.revoke();
  const reopened = await h.open();
  assert.equal(reopened.turnNotice, null);
  assert.deepEqual(reopened.cards.map(c => c.status), ['pending', 'uncertain']);
  assert.notEqual(reopened.cards[0].cardId, pending);
  assert.equal(reopened.cards[1].cardId, unknown);
  assert.equal((await h.tool('wb_read_draft', { draftId: 'body-0' })).chars, 180000);
  assert.equal((await h.get()).revision, 1);
});

test('第九份改台草案明确拒绝，不静默丢弃最早的草案', async t => {
  const h = await assistant(t);
  const changes = [{ op: 'replace', path: '/name', value: '草案名' }];
  await h.tool('wb_patch_definition', { changes });
  for (let i = 1; i <= 8; i++) {
    const { id } = await seedBoard(h.store, novelDef(), seedData());
    const result = await h.invoke('wb_patch_definition', { changes, boardId: id });
    if (i === 8) assert.equal(result.code, 'CAPACITY');
    else assert.equal(result.ok, true);
  }
  assert.equal((await h.tool('wb_validate_definition')).draftRevision, 1);
});

test('A5 较慢的旧快照不能把已撤销卡片恢复成待审', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  await h.flush();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const write = h.stateFs.writeFile;
  h.stateFs.writeFile = async (path, text) => {
    h.stateFs.writeFile = write;
    entered.resolve();
    await resume.promise;
    await write(path, text);
  };
  const old = h.flush();
  await entered.promise;
  const newer = h.run('assistantDismissCard', { cardId });
  // 允许串行实现等待前一个写入结束。
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  await Promise.all([old, newer]);
  assert.equal(JSON.parse([...h.files.values()][0]).cards[0].status, 'dismissed');
});

test('断连后立即重开会话会等待旧记录落盘，两个打开请求获得同一张待审卡', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const write = h.stateFs.writeFile;
  h.stateFs.writeFile = async (path, text) => {
    entered.resolve();
    await resume.promise;
    await write(path, text);
  };
  h.revoke();
  await entered.promise;
  const reopened = Promise.all([h.open(), h.open()]);
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  const [first, second] = await reopened;
  assert.equal(first.cards.length, 1);
  assert.notEqual(first.cards[0].cardId, cardId);
  assert.equal(first.cards[0].status, 'pending');
  assert.deepEqual(first.cards, second.cards);
  assert.equal((await h.get()).revision, 1);
});

test('A6 合法但不同的会话 ID 应持久化到不同位置', async t => {
  const h = await assistant(t, 's:one');
  await h.propose(edit);
  await h.flush();
  assert.equal((await h.open('s_one')).cards.length, 0);
});

test('U2 助手确认卡丢失响应时，桥接层应追踪在途写入并报告结果不明', async t => {
  const h = await assistant(t);
  const cardId = await h.propose(edit);
  const generation = { getSnapshot: () => 1, subscribe: () => () => {} };
  const bridge = createApi({ connection: { generation } });
  t.after(() => bridge.dispose());
  bridge.bind({
    async run({ request }) {
      await h.run(request.action, request);
      throw Error('simulated lost RPC reply');
    },
  });
  const pending = bridge.api.studio({ action: 'assistantConfirmCard', sessionId: 'review', cardId, requestId: 'confirm' });
  const tracked = bridge.hasUnsaved();
  const code = await pending.catch(err => err.code);
  assert.equal((await h.get()).revision, 2);
  assert.deepEqual([tracked, code], [true, 'UNCERTAIN']);
});
