// Offline rc.5 probe: real host LlmRuntime + local scripted LlmAdapter (no network, no real model, no profile).
// Exercises the Whale Assistant multi-turn llm.stream tool loop through the production ports.getLlm path.
import assert from 'node:assert/strict';
import { withKernel } from '../studio-hostproof/kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { taskMemory } from '../studio-execution/task-fixtures.mjs';

const textBlock = t => ({ type: 'text', text: t });
const callBlock = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const owner = () => true;

async function scenarioDataLoop() {
  const longText = '第二章 雨夜来信\n\n' + '她拆开信封，灯火在雨声里摇晃。'.repeat(650);
  assert.ok(longText.length > 8192);
  const plan = (options, n) => {
    assert.ok(Array.isArray(options.tools) && options.tools.length >= 10, 'llm.stream receives tool declarations');
    assert.ok(options.tools.every(t => t.name && t.description && t.parameters), 'tool declaration shape');
    if (n === 1) return callBlock('s1', 'wb_overview', {});
    if (n === 2) {
      const roles = options.messages.map(m => m.role);
      assert.ok(roles.includes('assistant'), 'turn 1 step 2 history has assistant role: ' + JSON.stringify(options.messages.map(m => ({ role: m.role, blockTypes: (m.content ?? []).map(b => b.type), toolCallId: m.toolCallId ?? m.source?.callId }))));
      const toolMsgs = options.messages.filter(m => m.role === 'tool' || (m.content ?? []).some(b => b.type === 'tool-result' || b.type === 'tool_result'));
      assert.ok(toolMsgs.length > 0, 'tool result present in adapter messages: ' + JSON.stringify(options.messages.map(m => ({ role: m.role, blockTypes: (m.content ?? []).map(b => b.type) }))));
      const toolMsg = options.messages.find(m => m.role === 'tool');
      assert.ok(toolMsg && Array.isArray(toolMsg.content) && toolMsg.content[0].type === 'text');
      return callBlock('s2', 'wb_write_draft', { action: 'create', draftId: 'realDraft', title: '第二章草稿', text: longText });
    }
    if (n === 3) return callBlock('s3', 'wb_propose_data_change', {
      summary: '新增第二章成稿', actions: [{ type: 'add', table: 'chapter', values: { ch_no: 2, title: '雨夜来信', content: { draftId: 'realDraft', revision: 1 } } }],
    });
    if (n === 4) return textBlock('数据确认卡已生成，请核对后点击确认写入。');
    if (n === 5) {
      const hasSourceAssistant = options.messages.some(m => m.role === 'assistant' && m.source?.kind === 'model');
      assert.ok(hasSourceAssistant, 'history assistant messages carry model source accepted by real LlmRuntime');
      const joined = JSON.stringify(options.messages);
      assert.ok(joined.includes('[系统事件]') && joined.includes('确认写入'), 'follow-up turn sees trusted host confirmation note');
      return textBlock('收到，已确认上一张卡生效。');
    }
    throw Error(`unexpected provider call ${n}`);
  };

  await withKernel(plan, async ({ ctx, requests }) => {
    const facility = taskMemory();
    ctx.provide('storageDomain', facility);
    const def = validateDefinition({
      version: 3, name: '真实探针小说台',
      tables: [
        { key: 'outline', label: '章纲', primary: 'ch_no', fields: [{ key: 'ch_no', label: '章号', type: 'number' }] },
        { key: 'chapter', label: '成稿', primary: 'ch_no', fields: [
          { key: 'ch_no', label: '章号', type: 'number' }, { key: 'title', label: '章名', type: 'text' }, { key: 'content', label: '正文', type: 'richtext' },
        ] },
      ],
      views: [{ key: 'v1', title: '章纲', kind: 'table', table: 'outline' }],
    });
    const seed = createStore(facility);
    const seeded = await seed.run({ action: 'create', requestId: 'real-asst-seed', project: '', draft: { definition: def, data: { outline: [{ _id: 'o1', ch_no: 1 }], chapter: [] } } });
    await seed.close();

    const host = createStudioHost(ctx, { assistant: { authorizeModel: async () => {} } });
    const peer = new AbortController().signal;
    const run = (req, p = peer) => host.run(req, undefined, p, owner);
    try {
      const opened = await run({ action: 'assistantOpen', boardId: seeded.id, provider: 'offline-fixture', model: 'host-proof' });
      const sid = opened.sessionId;
      await run({ action: 'assistantSend', sessionId: sid, text: '把第二章草稿写进成稿并生成确认卡' });
      let snap;
      for (let i = 0; i < 500; i++) {
        await sleep(20);
        snap = await run({ action: 'assistantGet', sessionId: sid });
        if (snap.status === 'idle') break;
      }
      assert.equal(snap.status, 'idle', JSON.stringify(snap.items.slice(-3)));
      assert.ok(snap.items.some(it => it.role === 'assistant' && it.text === '数据确认卡已生成，请核对后点击确认写入。'), JSON.stringify(snap.items));
      assert.equal(snap.usage.calls, 4);
      assert.equal(snap.usage.totalTokens, 200, '4 model calls x 50 totalTokens via real LlmRuntime usage chunk');

      const cards = snap.items.filter(it => it.role === 'card' && it.card.kind === 'data').map(it => it.card);
      assert.equal(cards.length, 1);
      const before = await run({ action: 'get', id: seeded.id });
      assert.equal(before.revision, 1);
      assert.equal(before.data.chapter.length, 0);

      const confirmed = await run({ action: 'assistantConfirmCard', sessionId: sid, cardId: cards[0].cardId, requestId: 'ui-real-1' });
      assert.ok(confirmed.items.some(it => it.role === 'card' && it.card.status === 'committed'));
      const after = await run({ action: 'get', id: seeded.id });
      assert.equal(after.revision, 2);
      assert.equal(after.data.chapter[0].content, longText, '8000+ char draft ref committed via single atomic store.edit');

      await run({ action: 'assistantSend', sessionId: sid, text: '刚才那张卡生效了吗？' });
      for (let i = 0; i < 300; i++) {
        await sleep(20);
        snap = await run({ action: 'assistantGet', sessionId: sid });
        if (snap.status === 'idle') break;
      }
      assert.ok(snap.items.some(it => it.role === 'assistant' && it.text === '收到，已确认上一张卡生效。'), JSON.stringify(snap.items.slice(-4)));
      assert.equal(snap.usage.calls, 5);
      assert.equal(snap.usage.totalTokens, 250);
      assert.equal(requests.length, 5);
    } finally {
      await host.dispose();
    }
  }, { usageForCall: () => ({ inputTokens: 30, outputTokens: 20, totalTokens: 50 }) });
}

async function scenarioDesignRevise() {
  const plan = (options, n) => {
    if (n === 1) return callBlock('d1', 'wb_patch_definition', { note: '改台名', changes: [{ op: 'replace', path: '/name', value: '探针小说台·修订' }] });
    if (n === 2) return callBlock('d2', 'wb_validate_definition', {});
    if (n === 3) return callBlock('d3', 'wb_stage_design_card', { summary: '工作台改名为探针小说台·修订' });
    if (n === 4) return textBlock('改台确认卡已生成，请查看后点击确认应用。');
    throw Error(`unexpected design provider call ${n}`);
  };
  await withKernel(plan, async ({ ctx }) => {
    const facility = taskMemory();
    ctx.provide('storageDomain', facility);
    const def = validateDefinition({
      version: 3, name: '原名台',
      tables: [{ key: 'items', label: '条目', primary: 'code', fields: [{ key: 'code', label: '编码', type: 'text' }] }],
      views: [{ key: 'v', title: '列表', kind: 'table', table: 'items' }],
    });
    const seed = createStore(facility);
    const seeded = await seed.run({ action: 'create', requestId: 'real-design-seed', project: '', draft: { definition: def, data: { items: [{ _id: 'i1', code: 'SKU-1' }] } } });
    await seed.close();
    const host = createStudioHost(ctx, { assistant: { authorizeModel: async () => {} } });
    const peer = new AbortController().signal;
    const run = req => host.run(req, undefined, peer, owner);
    try {
      const opened = await run({ action: 'assistantOpen', boardId: seeded.id, provider: 'offline-fixture', model: 'host-proof' });
      const sid = opened.sessionId;
      await run({ action: 'assistantSend', sessionId: sid, text: '把台名改一下并发确认卡' });
      let snap;
      for (let i = 0; i < 300; i++) {
        await sleep(20);
        snap = await run({ action: 'assistantGet', sessionId: sid });
        if (snap.status === 'idle') break;
      }
      const cardItem = snap.items.find(it => it.role === 'card');
      assert.ok(cardItem, JSON.stringify(snap.items));
      assert.equal(cardItem.card.status, 'pending');
      await run({ action: 'assistantConfirmCard', sessionId: sid, cardId: cardItem.card.cardId, requestId: 'ui-design-1' });
      const board = await run({ action: 'get', id: seeded.id });
      assert.equal(board.name, '探针小说台·修订');
      assert.equal(board.revision, 2);
      assert.deepEqual(board.data.items, [{ _id: 'i1', code: 'SKU-1' }], 'rows preserved through real store revise');
    } finally {
      await host.dispose();
    }
  });
}

await scenarioDataLoop();
await scenarioDesignRevise();
console.log(JSON.stringify({ ok: true, scenarios: ['real-LlmRuntime-multi-turn-draft-card-confirm-followup', 'real-LlmRuntime-design-revise-confirm'], modelCalls: 'local scripted adapter only, zero network/real model' }));
