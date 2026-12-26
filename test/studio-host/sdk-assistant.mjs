// Offline rc.5 probe: production createStudioHost + host-registered wb_* tools driven by real host AgentLoop and LlmRuntime.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withKernel, route, createUserMessage } from '../studio-hostproof/kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { taskMemory } from '../studio-execution/task-fixtures.mjs';

const textBlock = t => ({ type: 'text', text: t });
const callBlock = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
const owner = () => true;

function makeDef() {
  return validateDefinition({
    version: 3, name: '宿主会话探针小说台',
    tables: [
      { key: 'outline', label: '章纲', primary: 'ch_no', fields: [{ key: 'ch_no', label: '章号', type: 'number' }] },
      { key: 'chapter', label: '成稿', primary: 'ch_no', fields: [
        { key: 'ch_no', label: '章号', type: 'number' }, { key: 'title', label: '章名', type: 'text' }, { key: 'content', label: '正文', type: 'richtext' },
      ] },
    ],
    views: [{ key: 'v1', title: '章纲', kind: 'table', table: 'outline' }],
  });
}

function inspectTurn(options) {
  const msgs = options.messages;
  const callNames = new Map();
  for (const m of msgs) {
    for (const b of m.content ?? []) {
      if (b.type === 'tool-call') callNames.set(b.id ?? b.toolCallId, b.name);
    }
  }
  const doneTools = new Set(), toolTexts = [];
  for (const m of msgs) {
    const isTool = m.role === 'tool' || (m.content ?? []).some(b => b.type === 'tool-result' || b.type === 'tool_result');
    if (!isTool) continue;
    const cid = m.toolCallId ?? m.source?.callId;
    if (callNames.get(cid)) doneTools.add(callNames.get(cid));
    toolTexts.push(JSON.stringify(m.content));
  }
  const lastUserRpcIdx = msgs.reduce((acc, m, i) => (m.role === 'user' && m.source?.kind === 'user-rpc' ? i : acc), -1);
  const userText = lastUserRpcIdx >= 0 ? (msgs[lastUserRpcIdx].content ?? []).map(b => b.text ?? '').join('') : '';
  const sinceUser = msgs.slice(lastUserRpcIdx + 1).filter(m => {
    const cid = m.toolCallId ?? m.source?.callId;
    return m.role === 'tool' || (cid && callNames.has(cid));
  });
  const turnDone = new Set();
  for (const m of sinceUser) {
    const cid = m.toolCallId ?? m.source?.callId;
    if (callNames.get(cid)) turnDone.add(callNames.get(cid));
  }
  const systemText = msgs.filter(m => m.role === 'system').map(m => (m.content ?? []).map(b => b.text ?? '').join('')).join('\n');
  return { doneTools, turnDone, toolTexts, userText, systemText, toolNames: (options.tools ?? []).map(t => t.name) };
}

const childFacade = ctx => ({
  root: ctx,
  storageDomain: ctx.get('storageDomain'),
  get: name => ctx.get(name),
  on: (...args) => ctx.on(...args),
  effect: (fn, label) => ctx.effect(fn, label),
  inject: (names, cb) => ctx.inject(names, cb),
});

const longText = '第二章 雨夜来信\n\n' + '她拆开信封，灯火在雨声里摇晃。'.repeat(650);

function script(options, boardId) {
  const { turnDone, toolNames, userText, systemText } = inspectTurn(options);
  const isWhalePrompt = systemText.includes('你是「鲸鱼助手」') && systemText.includes('propose-only');

  if (!isWhalePrompt) {
    if (userText.includes('UNBOUND_TRY_TOOL') && !turnDone.has('wb_overview')) return callBlock('u1', 'wb_overview', { boardId });
    return textBlock('UNBOUND_DONE');
  }

  if (userText.includes('DO_DATA_STAGE')) {
    assert.ok(toolNames.includes('wb_overview') && toolNames.includes('wb_propose_data_change'),
      'host AgentLoop model request must include host-registered wb_* tools');
    if (!turnDone.has('wb_write_draft')) {
      return callBlock('s1', 'wb_write_draft', { action: 'create', draftId: 'realDraft', title: '第二章草稿', text: longText });
    }
    if (!turnDone.has('wb_propose_data_change')) {
      return callBlock('s2', 'wb_propose_data_change', {
        summary: '新增第二章成稿', actions: [{ type: 'add', table: 'chapter', values: { ch_no: 2, title: '雨夜来信', content: { draftId: 'realDraft', revision: 1 } } }],
      });
    }
    return textBlock('数据确认卡已生成，请在右侧点击确认写入。');
  }

  if (userText.includes('DO_AFTER_CONFIRM')) {
    assert.ok(systemText.includes('[系统事件]') && systemText.includes('revision=2'), 'next turn dynamic prompt carries confirmation note');
    return textBlock('确认卡已生效，基于 v2 继续。');
  }

  if (userText.includes('DO_DESIGN')) {
    if (!turnDone.has('wb_patch_definition')) return callBlock('d1', 'wb_patch_definition', { note: '改台名', changes: [{ op: 'replace', path: '/name', value: '探针小说台·修订' }] });
    if (!turnDone.has('wb_validate_definition')) return callBlock('d2', 'wb_validate_definition', {});
    if (!turnDone.has('wb_stage_design_card')) return callBlock('d3', 'wb_stage_design_card', { summary: '工作台改名为探针小说台·修订' });
    return textBlock('改台确认卡已生成，请查看后点击确认应用。');
  }
  return textBlock('普通回复完成。');
}

assert.ok(longText.length > 8192);
const def = makeDef();

// Run via withKernel with boardId captured in holder.
const boardHolder = { id: '' };
const tmpBase = await mkdtemp(join(tmpdir(), 'whale-sdk-probe-'));
try {
await withKernel(options => script(options, boardHolder.id), async ({ ctx, requests }) => {
  const facility = taskMemory();
  ctx.provide('storageDomain', facility);
  const seed = createStore(facility);
  const seeded = await seed.run({ action: 'create', requestId: 'real-asst-seed', project: '', draft: { definition: def, data: { outline: [{ _id: 'o1', ch_no: 1 }], chapter: [] } } });
  await seed.close();
  boardHolder.id = seeded.id;

  const host = createStudioHost(childFacade(ctx), { assistant: { authorizeModel: async () => {}, workspaceBaseDir: tmpBase } });
  const peer = new AbortController().signal;
  const run = (req, p = peer) => host.run(req, undefined, p, owner);

  const hBound = await ctx.agents.create({ sessionId: 'host-whale-sess-1', agentOptions: route });
  const hUnbound = await ctx.agents.create({ sessionId: 'host-ordinary-sess-2', agentOptions: route });
  const sidBound = hBound.agent.session.id;

  try {
    const opened = await run({ action: 'assistantOpen', boardId: seeded.id, sessionId: sidBound, context: { selected: { chapter: ['x'] } } });
    assert.equal(opened.sessionId, sidBound);
    assert.equal(opened.hostSession, true);
    assert.equal(opened.status, 'bound');
    assert.equal(host.run !== undefined, true);

    // 1. Unbound host session cannot read via bound wb_* session context.
    const beforeUnbound = JSON.stringify((await run({ action: 'get', id: seeded.id })).data);
    hUnbound.agent.followup(createUserMessage({ content: [textBlock('UNBOUND_TRY_TOOL')], source: { kind: 'user-rpc' } }));
    await hUnbound.agent.whenIdle();
    assert.ok((await run({ action: 'get', id: seeded.id })).revision === 1);
    assert.equal(JSON.stringify((await run({ action: 'get', id: seeded.id })).data), beforeUnbound);

    // 2. Bound host session writes draft + proposes data card via real wb_* tools in ctx.tools.
    hBound.agent.followup(createUserMessage({ content: [textBlock('DO_DATA_STAGE 请写第二章')], source: { kind: 'user-rpc' } }));
    await hBound.agent.whenIdle();

    const snap = await run({ action: 'assistantGet', sessionId: sidBound });
    const dataCards = snap.cards.filter(c => c.kind === 'data');
    assert.equal(dataCards.length, 1, 'data card staged: ' + JSON.stringify(snap.cards));
    assert.equal(dataCards[0].status, 'pending');
    const before = await run({ action: 'get', id: seeded.id });
    assert.equal(before.revision, 1, 'propose-only: board unchanged before user click');
    assert.equal(before.data.chapter.length, 0);

    await assert.rejects(
      run({ action: 'assistantConfirmCard', sessionId: sidBound, cardId: dataCards[0].cardId, requestId: 'cross-peer' }, new AbortController().signal),
      err => err.code === 'NOT_FOUND',
    );

    const confirmed = await run({ action: 'assistantConfirmCard', sessionId: sidBound, cardId: dataCards[0].cardId, requestId: 'ui-real-1' });
    assert.ok(confirmed.cards.some(c => c.status === 'committed'));
    const after = await run({ action: 'get', id: seeded.id });
    assert.equal(after.revision, 2);
    assert.equal(after.data.chapter.length, 1);
    assert.equal(after.data.chapter[0].content, longText);

    await run({ action: 'assistantConfirmCard', sessionId: sidBound, cardId: dataCards[0].cardId, requestId: 'ui-real-2' });
    assert.equal((await run({ action: 'get', id: seeded.id })).revision, 2, 'repeat confirm stays idempotent');

    // 3. Next turn sees confirmation via dynamic system prompt section.
    const reqBeforeConfirm = requests.length;
    hBound.agent.followup(createUserMessage({ content: [textBlock('DO_AFTER_CONFIRM')], source: { kind: 'user-rpc' } }));
    await hBound.agent.whenIdle();
    assert.ok(requests.length > reqBeforeConfirm);

    // 4. Cold dispose + resume: prompt section re-attaches on turn/start session/event.
    await ctx.sessions.flush(hBound.agent.session);
    await hBound.dispose();
    assert.equal(ctx.agents.get(sidBound), undefined);
    const hResumed = await ctx.agents.resume({ resumeSessionId: sidBound, agentOptions: route });
    try {
      const reqBefore = requests.length;
      hResumed.agent.followup(createUserMessage({ content: [textBlock('普通一句继续')], source: { kind: 'user-rpc' } }));
      await hResumed.agent.whenIdle();
      assert.ok(requests.length > reqBefore);
      const sysText = requests.slice(reqBefore).at(-1).messages.filter(m => m.role === 'system').map(m => m.content.map(b => b.text ?? '').join('')).join('\n');
      assert.ok(sysText.includes('你是「鲸鱼助手」'), 'resumed agent prompt section re-attached via turn/start');
      assert.ok(sysText.includes('"revision":2') || sysText.includes('revision=2') || sysText.includes('v2'), 'resumed agent sees updated board revision');
    } finally {
      await hResumed.dispose();
    }

    // 5. Design card flow through host tools + rows preserved.
    const hDesign = await ctx.agents.create({ sessionId: 'host-whale-sess-design', agentOptions: route });
    try {
      await run({ action: 'assistantOpen', boardId: seeded.id, sessionId: hDesign.agent.session.id });
      hDesign.agent.followup(createUserMessage({ content: [textBlock('DO_DESIGN')], source: { kind: 'user-rpc' } }));
      await hDesign.agent.whenIdle();
      const dsnap = await run({ action: 'assistantGet', sessionId: hDesign.agent.session.id });
      const dcard = dsnap.cards.find(c => c.kind === 'design');
      assert.ok(dcard && dcard.status === 'pending', JSON.stringify(dsnap.cards));
      await run({ action: 'assistantConfirmCard', sessionId: hDesign.agent.session.id, cardId: dcard.cardId, requestId: 'ui-design-1' });
      const board = await run({ action: 'get', id: seeded.id });
      assert.equal(board.name, '探针小说台·修订');
      assert.equal(board.revision, 3);
      assert.equal(board.data.chapter.length, 1);
    } finally {
      await hDesign.dispose();
    }

    assert.equal(ctx.tools.getAll().filter(t => t.name.startsWith('wb_')).length, 14, '14 wb_* tools registered on host ctx.tools');
  } finally {
    await hUnbound.dispose();
    await host.dispose();
    assert.equal(ctx.tools.getAll().filter(t => t.name.startsWith('wb_')).length, 0, 'host wb_* tools unregistered after host.dispose()');
  }
}, { usageForCall: () => ({ inputTokens: 30, outputTokens: 20, totalTokens: 50 }) });
} finally {
  await rm(tmpBase, { recursive: true, force: true });
}

console.log('SDK_ASSISTANT_HOST_SESSION_PASS');
