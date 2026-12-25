import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createAssistantDrawer, normalizeSelected } from '../../src/dshome/platform/studio/client/assistant.mjs';
import { assistantLocales } from '../../src/dshome/platform/studio/client/assistant-locale.mjs';
import { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createRuntime, wait } from '../studio-tasks/runtime.mjs';
import { taskMemory } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData, makeStepChunks as makeChunks } from '../studio-host/assistant-fixtures.mjs';

const boardDef = () => ({
  ...novelDef(),
  extensions: [{ key: 'execution', version: 1 }],
  execution: {
    roles: [{
      key: 'helper', label: '审校助手',
      instructions: '检查章节并给出建议，等待人工批准。',
      grants: { read: [{ table: 'outline', fields: ['ch_no', 'title'] }], propose: { update: [{ table: 'outline', fields: ['title'] }] } },
      limits: { maxSteps: 8, maxTokensPerRun: 32000 },
    }],
    tasks: [{ key: 't_help', label: '辅助审校', role: 'helper', goal: '检查选中章纲标题并提出建议' }],
  },
});

async function untilDom(runtime, fn, timeoutMs = 3000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    runtime.flush();
    const v = fn();
    if (v) { runtime.flush(); return v; }
    await wait(15);
  }
  runtime.flush();
  throw new Error('timeout waiting for ' + label);
}

async function mountDrawerWithHost(t, { steps, open = true, board, selected = { outline: 'o1' }, locale = 'zh', options = {} } = {}) {
  const store = createStore(taskMemory());
  const def = validateDefinition(structuredClone(boardDef()));
  const seeded = await store.run({
    action: 'create', requestId: 'seed-drawer', project: '',
    draft: { definition: def, data: structuredClone(board?.data ?? seedData()) },
  });
  let stepIdx = 0;
  const llmCalls = [];
  const fakeLlm = {
    stream(opts) {
      llmCalls.push(structuredClone({ ...opts, signal: undefined }));
      const spec = typeof steps === 'function' ? steps(stepIdx++, opts) : steps[Math.min(stepIdx++, steps.length - 1)];
      return (async function* () {
        for (const chunk of spec.chunks ?? makeChunks(spec)) {
          if (opts.signal?.aborted) return;
          yield structuredClone(chunk);
          if (spec.delayMs) await wait(spec.delayMs);
        }
      })();
    },
  };
  const budget = createModelBudget();
  const manager = createAssistantManager({
    store, tasks: null, budget, llm: fakeLlm, authorizeModel: async () => {},
  }, { limits: options.limits });
  const peer = new AbortController().signal;
  const access = { peer, owner: () => true, authorized: () => true, signal: new AbortController().signal };
  const rpcLog = [];
  const api = {
    t: (_k, fallback) => fallback,
    async ai() { return { models: [{ provider: 'fixture', model: 'm1', name: 'Model One' }, { provider: 'fixture', model: 'm2', name: 'Model Two' }] }; },
    async studio(req) {
      rpcLog.push(structuredClone(req));
      return manager.run(req, access);
    },
  };
  t.after(async () => { await manager.dispose(); await store.close(); });

  const runtime = createRuntime();
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: options.pollMs ?? 25 });
  const committed = [];
  const props = {
    api, board: board === null ? null : (board ?? seeded), selected, locale, open,
    onOpenChange: options.onOpenChange ?? (() => {}),
    onBoardCommitted: id => committed.push(id),
  };
  runtime.mount(runtime.h(Drawer, props));
  t.after(() => { try { runtime.unmount(); } catch {} });
  await runtime.settle();
  const findAll = pred => runtime.elements().filter(pred);
  const sendBtn = () => findAll(n => n.type === 'button' && n.props['data-assistant-send'] === 'true')[0];
  const inputNode = () => findAll(n => n.props['data-assistant-input'] === 'true')[0];
  return { runtime, api, store, seeded, manager, rpcLog, llmCalls, committed, sendBtn, inputNode, findAll, props };
}

test('normalizeSelected and locale dictionaries stay clean and aligned', () => {
  assert.deepEqual(normalizeSelected({ outline: 'o1', items: ['a', 'b', ''], ['__proto__']: ['x'], bad$key: ['x'], constructor: ['y'] }), { outline: ['o1'], items: ['a', 'b'] });
  assert.deepEqual(normalizeSelected(null), {});
  assert.deepEqual(Object.keys(assistantLocales.zh).sort(), Object.keys(assistantLocales.en).sort());
  for (const v of Object.values(assistantLocales.zh)) assert.equal(typeof v === 'string' && v.length > 0, true);
  for (const v of Object.values(assistantLocales.en)) assert.equal(typeof v === 'string' && v.length > 0, true);
});

test('drawer hidden when closed makes zero model/session RPCs; opens on prop change and shows bound board + selected context', async t => {
  const ctx = await mountDrawerWithHost(t, { steps: [{ text: 'hi' }], open: false });
  const aside = () => ctx.findAll(n => n.props?.['data-assistant-drawer'] === 'true')[0];
  assert.equal(aside().props.hidden, true);
  assert.equal(ctx.rpcLog.filter(r => String(r.action).startsWith('assistant')).length, 0);

  ctx.runtime.update(ctx.runtime.h(createAssistantDrawer(ctx.runtime.React, controls(ctx.runtime.React), { pollMs: 25 }), { ...ctx.props, open: true }));
  await ctx.runtime.settle();
  const drawerNode = aside();
  assert.equal(drawerNode.props.hidden, false);
  assert.match(ctx.runtime.text(), /测试小说台/);
  assert.match(ctx.runtime.text(), /已选中 1 行/);
});

test('send via drawer executes real loop, renders streaming then data card, and confirm writes once atomically via store', async t => {
  const ctx = await mountDrawerWithHost(t, {
    steps: [
      { calls: [{ id: 'd1', name: 'wb_write_draft', args: { action: 'create', draftId: 'draftA', text: '新章节正文内容'.repeat(3000) } }] },
      { calls: [{ id: 'd2', name: 'wb_propose_data_change', args: { summary: '新增一章正文', actions: [{ type: 'add', table: 'chapter', values: { ch_no: 5, title: '第五章', content: { draftId: 'draftA', revision: 1 } } }] } }] },
      { text: '确认卡已生成，请核对后点击确认写入。' },
    ],
  });

  ctx.runtime.change(ctx.inputNode(), '帮我起草一章并加到成稿表');
  await ctx.runtime.settle();
  ctx.runtime.click(ctx.sendBtn());
  await ctx.runtime.settle();

  const cardNode = await untilDom(ctx.runtime, () => ctx.findAll(n => n.props?.['data-card-kind'] === 'data' && n.props?.['data-card-status'] === 'pending')[0], 4000, 'pending data card');
  assert.ok(ctx.inputNode().props.value === '', 'input cleared after accepted send');

  const before = await ctx.store.run({ action: 'get', id: ctx.seeded.id });
  assert.equal(before.revision, 1, 'no write before confirm');
  assert.equal(before.data.chapter.length, 1);

  const confirmBtn = ctx.findAll(n => n.props?.['data-confirm-card-btn'] === cardNode.props['data-assistant-card'])[0];
  assert.ok(confirmBtn);
  ctx.runtime.click(confirmBtn);
  ctx.runtime.click(confirmBtn);

  await untilDom(ctx.runtime, () => {
    const c = ctx.findAll(n => n.props?.['data-card-status'] === 'committed')[0];
    return c;
  }, 4000, 'committed card status');

  const after = await ctx.store.run({ action: 'get', id: ctx.seeded.id });
  assert.equal(after.revision, 2, 'double click still produces exactly one atomic revision');
  assert.equal(after.data.chapter.length, 2);
  const added = after.data.chapter.find(r => r.ch_no === 5);
  assert.equal(added.content, '新章节正文内容'.repeat(3000));
  assert.deepEqual(ctx.committed, [ctx.seeded.id], 'onBoardCommitted notified parent once');
  assert.equal(ctx.rpcLog.filter(r => r.action === 'assistantConfirmCard').length, 1, 'double click sends exactly one confirm RPC');

  // Click 查看详情 on committed data card renders full text from assistantCardDetail
  const detailBtn = ctx.findAll(n => n.type === 'button' && n.props['aria-expanded'] !== undefined).find(b => ctx.runtime.textOf(b) === '查看详情');
  ctx.runtime.click(detailBtn);
  await ctx.runtime.settle();
  await untilDom(ctx.runtime, () => ctx.findAll(n => n.props?.['data-detail-ops'] === 'true')[0], 2000, 'detail ops');
  assert.ok(ctx.runtime.text().includes('新章节正文内容'.repeat(3000).slice(0, 80)));
});

test('design card renders execution permission summary inside drawer and dismiss updates card without writing', async t => {
  const ctx = await mountDrawerWithHost(t, {
    steps: [
      { calls: [{ id: 'p1', name: 'wb_patch_definition', args: { changes: [{ op: 'replace', path: '/execution/roles/0/limits/maxTokensPerRun', value: 40000 }] } }] },
      { calls: [{ id: 'p2', name: 'wb_validate_definition', args: {} }] },
      { calls: [{ id: 'p3', name: 'wb_stage_design_card', args: { summary: '把审校助手单 Run token 上限调成 40000' } }] },
      { text: '已生成改台确认卡，请查看权限摘要后决定是否应用。' },
    ],
  });

  ctx.runtime.change(ctx.inputNode(), '把审校助手 token 上限改成 40000');
  await ctx.runtime.settle();
  ctx.runtime.click(ctx.sendBtn());

  const cardNode = await untilDom(ctx.runtime, () => ctx.findAll(n => n.props?.['data-card-kind'] === 'design')[0], 4000, 'design card');
  const cardId = cardNode.props['data-assistant-card'];
  const freshCard = () => ctx.findAll(n => n.props?.['data-assistant-card'] === cardId)[0];
  // Collapsed by default: compact summary header + propose-only tag are visible, full role matrix expands on demand.
  assert.equal(ctx.findAll(n => n.props?.['data-execution-summary'] === 'true').length, 0, 'permission matrix collapsed by default');
  assert.match(ctx.runtime.textOf(freshCard()), /受控执行权限摘要（execution@1）/);
  assert.match(ctx.runtime.textOf(freshCard()), /propose-only/);
  assert.equal(ctx.findAll(n => n.props?.['data-confirm-card-btn'] === cardId).length, 1, 'confirm button immediately present without expanding permission matrix');

  const execToggle = () => ctx.findAll(n => n.props?.['data-assistant-exec-toggle'] === cardId)[0];
  assert.equal(execToggle().props['aria-expanded'], false);
  ctx.runtime.click(execToggle());
  await ctx.runtime.settle();
  assert.equal(execToggle().props['aria-expanded'], true);
  assert.ok(ctx.findAll(n => n.props?.['data-execution-summary'] === 'true').length >= 1, 'permission summary expanded inside drawer');
  assert.match(ctx.runtime.textOf(freshCard()), /40000/);

  ctx.runtime.click(execToggle());
  await ctx.runtime.settle();
  assert.equal(ctx.findAll(n => n.props?.['data-execution-summary'] === 'true').length, 0, 'permission matrix collapses again');

  const dismissBtn = ctx.findAll(n => n.type === 'button' && ctx.runtime.textOf(n) === '暂不应用')[0];
  ctx.runtime.click(dismissBtn);
  await untilDom(ctx.runtime, () => ctx.findAll(n => n.props?.['data-card-status'] === 'dismissed')[0], 2000, 'dismissed card');
  assert.equal(ctx.findAll(n => n.props?.['data-confirm-card-btn']).length, 0, 'dismissed card hides confirm button');
  const boardNow = await ctx.store.run({ action: 'get', id: ctx.seeded.id });
  assert.equal(boardNow.definition.execution.roles[0].limits.maxTokensPerRun, 32000);
});

test('running turn shows queue-send and stop, queue restores to input on stop, and IME composing Enter never sends', async t => {
  const store = createStore(taskMemory());
  const def = validateDefinition(structuredClone(boardDef()));
  const seeded = await store.run({ action: 'create', requestId: 'seed-stop-ui', project: '', draft: { definition: def, data: structuredClone(seedData()) } });
  let callNo = 0;
  const llm = {
    stream(opts) {
      callNo++;
      if (callNo === 1) {
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text: '正在生成' };
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 3000);
            opts.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '正在生成' } };
          yield { type: 'usage', usage: { totalTokens: 12 } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      }
      return (async function* () { for (const c of makeChunks({ text: '恢复后的回复' })) yield c; })();
    },
  };
  const budget = createModelBudget();
  const manager = createAssistantManager({ store, tasks: null, budget, llm, authorizeModel: async () => {} });
  t.after(async () => { await manager.dispose(); await store.close(); });
  const peer = new AbortController().signal;
  const access = { peer, owner: () => true, authorized: () => true, signal: new AbortController().signal };
  const rpcLog = [];
  const api = { t: (_k, fb) => fb, async ai() { return { models: [{ provider: 'fixture', model: 'm1', name: 'M1' }] }; }, async studio(r) { rpcLog.push(r); return manager.run(r, access); } };

  const runtime = createRuntime();
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 20 });
  runtime.mount(runtime.h(Drawer, { api, board: seeded, selected: {}, locale: 'zh', open: true, onOpenChange: () => {}, onBoardCommitted: () => {} }));
  t.after(() => { try { runtime.unmount(); } catch {} });
  await runtime.settle();

  const input = () => runtime.find(n => n.props?.['data-assistant-input'] === 'true');
  const send = () => runtime.find(n => n.props?.['data-assistant-send'] === 'true');

  // IME composition Enter must not send
  runtime.change(input(), '拼音输入中');
  await runtime.settle();
  input().props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true }, isComposing: true, preventDefault() {} });
  await runtime.settle();
  assert.equal(rpcLog.filter(r => r.action === 'assistantSend').length, 0, 'IME composing Enter did not send');

  runtime.change(input(), '第一句任务');
  await runtime.settle();
  input().props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, isComposing: false, preventDefault() {} });
  await untilDom(runtime, () => runtime.find(n => n.props?.['data-streaming'] === 'true' && runtime.textOf(n).includes('正在生成')), 2000, 'streaming bubble');

  assert.match(runtime.textOf(send()), /插话发送/);
  runtime.change(input(), '插话：主角先别出场');
  await runtime.settle();
  runtime.click(send());
  await runtime.settle();

  const stopBtn = await untilDom(runtime, () => runtime.find(n => n.props?.['data-assistant-stop'] === 'true'), 1000, 'stop button');
  runtime.click(stopBtn);

  await untilDom(runtime, () => input().props.value.includes('插话：主角先别出场') && !runtime.find(n => n.props?.['data-assistant-stop'] === 'true'), 2000, 'stop restores queued text');
  assert.ok(runtime.find(n => n.props?.['data-partial'] === 'true'), 'partial assistant output rendered with partial marker');
  assert.ok(!rpcLog.some(r => r.action === 'taskStart'), 'assistant never calls taskStart in MVP');
  runtime.unmount();
});

test('createStudio mounts Whale Assistant toggle in tab bar and toggles right drawer open/close without opening model sessions', async t => {
  const runtime = createRuntime();
  const Studio = createStudio(runtime.React, { assistantPollMs: 30 });
  const calls = [];
  const api = {
    t: (_k, fb) => fb,
    setDirty() {}, subscribe() { return () => {}; },
    async ai() { return { models: [{ provider: 'fixture', model: 'm1', name: 'M1' }] }; },
    async studio(r) {
      calls.push(r);
      if (r.action === 'list') return { boards: [] };
      if (r.action.startsWith('assistant')) throw Error('should not open session merely by toggling');
      throw Error('unexpected ' + r.action);
    },
  };
  runtime.mount(runtime.h(Studio, { api, state: {}, active: true, locale: 'zh' }));
  t.after(() => { try { runtime.unmount(); } catch {} });
  await runtime.settle();

  const toggle = runtime.find(n => n.props?.['data-assistant-toggle'] === 'true');
  assert.ok(toggle, 'tab bar has Whale Assistant toggle');
  assert.match(runtime.textOf(toggle), /鲸鱼助手/);
  const drawer = () => runtime.find(n => n.props?.['data-assistant-drawer'] === 'true');
  assert.equal(drawer().props.hidden, true);

  runtime.click(toggle);
  await runtime.settle();
  assert.equal(drawer().props.hidden, false);
  assert.equal(runtime.find(n => n.props?.['data-assistant-toggle'] === 'true').props['aria-pressed'], true);

  drawer().props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  await runtime.settle();
  assert.equal(drawer().props.hidden, true);
  assert.equal(calls.some(r => String(r.action).startsWith('assistant')), false, 'open/close drawer makes no assistant session RPC');
  runtime.unmount();
});

test('drawer renders assistant Markdown safely while user bubble stays plain text and send button never wraps', async t => {
  const ctx = await mountDrawerWithHost(t, {
    steps: [{ text: '结论：**五张表 0 行**\n\n- 先填 `project`\n- 再补角色\n\n<img src=x onerror=alert(1)>' }],
  });
  const userText = '**用户输入不渲染Markdown** <b>原样</b>';
  ctx.runtime.change(ctx.inputNode(), userText);
  await ctx.runtime.settle();
  ctx.runtime.click(ctx.sendBtn());

  await untilDom(ctx.runtime, () => ctx.findAll(n => n.props?.['data-md-body'] === 'true')[0], 4000, 'markdown body in assistant bubble');
  const aiBubble = ctx.findAll(n => n.props?.['data-msg-role'] === 'assistant')[0];
  const userBubble = ctx.findAll(n => n.props?.['data-msg-role'] === 'user')[0];
  const mdNodes = ctx.findAll(n => n.props?.['data-md-body'] === 'true');
  assert.ok(mdNodes.length >= 1 && mdNodes.every(md => md.path.startsWith(aiBubble.path + '/')), 'Markdown container rendered inside assistant bubble only');

  assert.ok(ctx.findAll(n => n.type === 'strong' && ctx.runtime.textOf(n) === '五张表 0 行').length === 1);
  assert.equal(ctx.findAll(n => n.type === 'li').length, 2);
  assert.equal(ctx.findAll(n => n.type === 'img' || n.type === 'script').length, 0);
  for (const el of ctx.findAll(() => true)) {
    assert.equal(Object.prototype.hasOwnProperty.call(el.props ?? {}, 'dangerouslySetInnerHTML'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(el.props ?? {}, 'onerror'), false);
  }
  assert.ok(ctx.runtime.textOf(aiBubble).includes('<img src=x onerror=alert(1)>'));

  assert.equal(ctx.runtime.textOf(userBubble), userText);
  assert.equal(ctx.findAll(n => n.path.startsWith(userBubble.path + '/') && (n.type === 'strong' || n.props?.['data-md-body'] === 'true')).length, 0, 'user bubble stays plain text');
  assert.equal(ctx.sendBtn().props.style.flex, 'none');
  assert.equal(ctx.sendBtn().props.style.whiteSpace, 'nowrap');
});

test('sticky context bar lives outside scroll body, smart follow scrolls to bottom and yields to user scroll-up until jump button', async t => {
  const store = createStore(taskMemory());
  const def = validateDefinition(structuredClone(boardDef()));
  const seeded = await store.run({ action: 'create', requestId: 'seed-scroll-ui', project: '', draft: { definition: def, data: structuredClone(seedData()) } });
  let releaseSecond = null;
  const gate = new Promise(resolve => { releaseSecond = resolve; });
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: '前半段' };
        await gate;
        yield { type: 'text-delta', index: 0, text: '后半段' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '前半段后半段' } };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  const budget = createModelBudget();
  const manager = createAssistantManager({ store, tasks: null, budget, llm, authorizeModel: async () => {} });
  t.after(async () => { await manager.dispose(); await store.close(); });
  const peer = new AbortController().signal;
  const access = { peer, owner: () => true, authorized: () => true, signal: new AbortController().signal };
  const api = { t: (_k, fb) => fb, async ai() { return { models: [{ provider: 'fixture', model: 'm1', name: 'M1' }] }; }, async studio(r) { return manager.run(r, access); } };

  const runtime = createRuntime();
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 20 });
  runtime.mount(runtime.h(Drawer, { api, board: seeded, selected: {}, locale: 'zh', open: true, onOpenChange: () => {}, onBoardCommitted: () => {} }));
  t.after(() => { try { runtime.unmount(); } catch {} });
  await runtime.settle();

  const bodyNode = () => runtime.find(n => n.props?.['data-assistant-body'] === 'true');
  const ctxBar = runtime.find(n => n.props?.['data-assistant-context'] === 'true');
  assert.ok(ctxBar, 'sticky context bar rendered');
  assert.match(runtime.textOf(ctxBar), /当前关联: 测试小说台 · v1/);
  assert.equal(runtime.textOf(bodyNode()).includes('当前关联'), false, 'context bar not inside scrollable message body');

  const fakeEl = { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 };
  bodyNode().props.ref.current = fakeEl;

  runtime.change(runtime.find(n => n.props?.['data-assistant-input'] === 'true'), '开始流式输出');
  await runtime.settle();
  runtime.click(runtime.find(n => n.props?.['data-assistant-send'] === 'true'));

  await untilDom(runtime, () => runtime.find(n => n.props?.['data-streaming'] === 'true' && runtime.textOf(n).includes('前半段')), 3000, 'first stream chunk visible');
  runtime.flush();
  assert.equal(fakeEl.scrollTop, fakeEl.scrollHeight, 'auto-follows bottom while streaming when near bottom');

  fakeEl.scrollTop = 0;
  fakeEl.scrollHeight = 1800;
  bodyNode().props.onScroll({ currentTarget: { scrollTop: 0, scrollHeight: 1800, clientHeight: 400 } });
  await runtime.settle();
  const jumpBtn = () => runtime.find(n => n.props?.['data-assistant-scroll-bottom'] === 'true');
  assert.ok(jumpBtn(), 'jump-to-latest button appears after user scrolls up');

  releaseSecond();
  await untilDom(runtime, () => runtime.find(n => n.props?.['data-msg-role'] === 'assistant' && runtime.textOf(n).includes('前半段后半段')), 3000, 'second stream chunk rendered');
  await runtime.settle();
  assert.equal(fakeEl.scrollTop, 0, 'new stream text does not yank scroll position while user is reading above');
  assert.ok(jumpBtn(), 'jump button still visible before user chooses to return');

  runtime.click(jumpBtn());
  await runtime.settle();
  assert.equal(fakeEl.scrollTop, fakeEl.scrollHeight, 'clicking jump button scrolls back to bottom');
  assert.equal(jumpBtn(), undefined, 'jump button hidden after returning to bottom');
});

test('jump-to-latest button uses opaque layer background styling and appears on scroll-up without model calls', async t => {
  const ctx = await mountDrawerWithHost(t, { steps: [{ text: '无需触发' }] });
  const bodyNode = () => ctx.findAll(n => n.props?.['data-assistant-body'] === 'true')[0];
  const aside = ctx.findAll(n => n.props?.['data-assistant-drawer'] === 'true')[0];
  bodyNode().props.ref.current = { scrollTop: 0, scrollHeight: 2000, clientHeight: 400 };
  bodyNode().props.onScroll({ currentTarget: { scrollTop: 0, scrollHeight: 2000, clientHeight: 400 } });
  await ctx.runtime.settle();

  const jump = () => ctx.findAll(n => n.props?.['data-assistant-scroll-bottom'] === 'true')[0];
  assert.ok(jump(), 'jump button rendered after user scrolls away from bottom');
  assert.match(jump().props.style.backgroundColor, /var\(--dsw-alias-bg-layer-1/);
  assert.equal(jump().props.style.fontWeight, '600');
  const drawerStyle = ctx.findAll(n => n.type === 'style' && n.path.startsWith(aside.path)).map(n => ctx.runtime.textOf(n)).join('\n');
  assert.match(drawerStyle, /\.wsc-asst \.wsc-asst-jump\.wsc-btn\{[^}]*background-color:var\(--dsw-alias-bg-layer-1/);

  ctx.runtime.click(jump());
  await ctx.runtime.settle();
  assert.equal(jump(), undefined, 'jump button hides after returning to bottom');
  assert.equal(ctx.llmCalls.length, 0, 'scroll interactions never call model');
});

test('assistant confirm refreshes open tab, catalog summaries and onCatalog projection used by outer rail labels', async t => {
  const store = createStore(taskMemory());
  const def = validateDefinition(structuredClone(boardDef()));
  const seeded = await store.run({ action: 'create', requestId: 'seed-catalog-sync', project: '', draft: { definition: def, data: structuredClone(seedData()) } });
  const steps = [
    { calls: [{ id: 'd1', name: 'wb_propose_data_change', args: { summary: '新增一章验证外层版本同步', actions: [{ type: 'add', table: 'chapter', values: { ch_no: 5, title: '第五章', content: '外层标签同步测试正文' } }] } }] },
    { text: '确认卡已生成，请确认。' },
  ];
  let stepIdx = 0;
  const llm = {
    stream(opts) {
      const spec = steps[Math.min(stepIdx++, steps.length - 1)];
      return (async function* () { for (const chunk of makeChunks(spec)) { if (opts.signal?.aborted) return; yield structuredClone(chunk); } })();
    },
  };
  const manager = createAssistantManager({ store, tasks: null, budget: createModelBudget(), llm, authorizeModel: async () => {} });
  const access = { peer: new AbortController().signal, owner: () => true, authorized: () => true, signal: new AbortController().signal };
  const rpcs = [];
  const api = {
    t: (_k, fb) => fb,
    setDirty() {}, subscribe() { return () => {}; },
    async ai() { return { models: [{ provider: 'fixture', model: 'm1', name: 'Model One' }] }; },
    async studio(req) {
      rpcs.push(structuredClone(req));
      if (req.action === 'list') return { boards: await store.run({ action: 'list' }, () => true) };
      if (req.action === 'get') return store.run({ action: 'get', id: req.id }, () => true);
      if (req.action.startsWith('assistant')) return manager.run(req, access);
      throw new Error('unexpected studio action in test: ' + req.action);
    },
  };
  t.after(async () => { await manager.dispose(); await store.close(); });
  const { studioSession, disposeStudio } = await import('../../src/dshome/platform/studio/client/session.mjs');
  t.after(() => { try { disposeStudio(api); } catch {} });
  const session = studioSession(api);
  await session.reload();
  const tab = session.open('desk', { id: seeded.id });
  session.select(tab);

  const catalogPushes = [];
  const runtime = createRuntime();
  const Studio = createStudio(runtime.React, { assistantPollMs: 25 });
  runtime.mount(runtime.h(Studio, {
    api, state: {}, active: true, locale: 'zh', initialMode: 'resume', navigationKey: 1,
    onCatalog: boards => catalogPushes.push(boards.map(b => ({ id: b.id, name: b.name, revision: b.revision }))),
  }));
  t.after(() => { try { runtime.unmount(); } catch {} disposeStudio(api); });
  await runtime.settle();
  await untilDom(runtime, () => tab.read().board?.revision === 1 && catalogPushes.some(p => p.some(b => b.id === seeded.id && b.revision === 1)), 3000, 'initial board open and onCatalog v1');

  // Open assistant drawer from Studio toolbar and run real loop to pending card, then confirm via button.
  const toggle = await untilDom(runtime, () => runtime.elements().find(n => n.props?.['data-assistant-toggle'] === 'true'), 2000, 'assistant toggle');
  runtime.click(toggle);
  await runtime.settle();
  await untilDom(runtime, () => runtime.elements().find(n => n.type === 'select' && n.props['aria-label'] === '助手模型' && n.props.value !== ''), 2000, 'model selected');

  const input = () => runtime.elements().find(n => n.props?.['data-assistant-input'] === 'true');
  runtime.change(input(), '帮我加一章');
  await runtime.settle();
  const send = () => runtime.elements().find(n => n.props?.['data-assistant-send'] === 'true');
  await untilDom(runtime, () => send() && !send().props.disabled, 2000, 'send enabled');
  runtime.click(send());

  const cardNode = await untilDom(runtime, () => runtime.elements().find(n => n.props?.['data-card-kind'] === 'data' && n.props?.['data-card-status'] === 'pending'), 4000, 'pending data card in Studio');
  const listCallsBeforeConfirm = rpcs.filter(r => r.action === 'list').length;
  const confirmBtn = runtime.elements().find(n => n.props?.['data-confirm-card-btn'] === cardNode.props['data-assistant-card']);
  runtime.click(confirmBtn);

  await untilDom(runtime, () => {
    const latestPush = catalogPushes.at(-1) ?? [];
    const pushed = latestPush.find(b => b.id === seeded.id);
    const listed = session.read().boards.find(b => b.id === seeded.id);
    return pushed?.revision === 2 && listed?.revision === 2 && tab.read().board?.revision === 2;
  }, 4000, 'tab board, session catalog summaries and outer onCatalog all synced to v2');

  assert.ok(rpcs.filter(r => r.action === 'list').length > listCallsBeforeConfirm, 'catalog list RPC reloaded after confirm on active clean tab');
  assert.equal((await store.run({ action: 'get', id: seeded.id }, () => true)).revision, 2, 'exactly one board revision written');
});
