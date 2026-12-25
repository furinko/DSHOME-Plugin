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
  assert.ok(ctx.findAll(n => n.props?.['data-execution-summary'] === 'true').length >= 1, 'permission summary rendered inside design card');
  const cardText = ctx.runtime.textOf(cardNode);
  assert.match(cardText, /受控执行权限摘要（execution@1）/);
  assert.match(cardText, /propose-only/);
  assert.match(cardText, /40000/);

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
