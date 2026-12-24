import test from 'node:test';
import assert from 'node:assert/strict';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { catalog } from '../../src/dshome/platform/studio/maker/contract.mjs';
import { CAPABILITIES } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { createStore, prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { memory } from './probes.mjs';

const route = { provider: 'offline', model: 'synthetic/test' };
const toolMap = tools => new Map(tools.map(tool => [tool.name, tool]));

test('workbench_capabilities exposes the single-source manifest without reading project data or writing definitions', async () => {
  for (const withSource of [false, true]) {
    assert.ok(catalog(withSource).some(tool => tool.name === 'workbench_capabilities'));
  }
  let inspectedGuide;
  const result = await runMaker({}, {
    ...route, prompt: '做一个能自动写回并定时运行的工作台',
    runAgent: async (_ctx, { tools, prompt }) => {
      assert.match(prompt, /capability_gap/);
      assert.match(prompt, /台账/);
      assert.match(prompt, /不得用同名表格/);
      const map = toolMap(tools);
      const capabilities = await map.get('workbench_capabilities').execute({});
      assert.equal(capabilities.ok, true);
      const { ok, budget, state, next, ...manifest } = capabilities;
      assert.deepEqual(manifest, CAPABILITIES);
      assert.equal(capabilities.scheduling.supported, false);
      assert.deepEqual(capabilities.scheduling.triggers, []);
      assert.equal(capabilities.writeback.autoSubmit, false);
      assert.equal(capabilities.modelExecution.toolCalling, false);
      assert.deepEqual(capabilities.modelExecution.tools, []);
      assert.equal(capabilities.operations.runPersistence, 'memory-only');
      // Mutating a returned copy cannot alter the engine manifest.
      capabilities.scheduling.supported = true;
      assert.equal(CAPABILITIES.scheduling.supported, false);
      const guide = await map.get('workbench_inspect').execute({ part: 'guide' });
      inspectedGuide = guide.text;
      assert.equal(guide.ok, true);
      assert.match(guide.text, /operations@1/);
      assert.match(guide.text, /无 triggers/);
      // The scripted assistant must not fake automation with a manual ledger.
      const asked = await map.get('workbench_ask').execute({
        kind: 'capability_gap',
        question: '该需求需要自动写回和定时调度，当前版本不支持。',
        gaps: ['运行时模型自动写回', '定时或后台调度', '模型工具调用'],
      });
      assert.equal(asked.ok, true);
      assert.equal(asked.kind, 'capability_gap');
      return '我不能假装支持自动写回或定时调度。';
    },
  });
  assert.match(inspectedGuide, /不支持 triggers/);
  assert.equal(result.kind, 'question');
  assert.equal(result.questionKind, 'capability_gap');
  assert.deepEqual(result.gaps, ['运行时模型自动写回', '定时或后台调度', '模型工具调用']);
  assert.equal('draft' in result, false);
});

test('a scripted assistant cannot bypass the draft gate before reporting a capability gap', async () => {
  const events = [];
  const result = await runMaker({}, {
    ...route, prompt: '自动托管的 AI 台账',
    runAgent: async (_ctx, { tools }) => {
      const map = toolMap(tools);
      const early = await map.get('workbench_submit').execute({ validate: true });
      events.push(early);
      assert.equal(early.ok, false);
      assert.match(early.error, /先调用 workbench_define/);
      const emptyGap = await map.get('workbench_ask').execute({ kind: 'capability_gap', question: '缺口', gaps: [] });
      assert.equal(emptyGap.ok, false);
      const asked = await map.get('workbench_ask').execute({
        kind: 'capability_gap', question: '当前不支持自动执行；不会用台账冒充。', gaps: ['自动执行'] });
      assert.equal(asked.ok, true);
      return 'done';
    },
  });
  assert.equal(result.kind, 'question');
  assert.equal(result.questionKind, 'capability_gap');
  assert.deepEqual(result.gaps, ['自动执行']);
  assert.equal(events.length, 1);
});

test('standalone workbench_ask keeps the legacy ambiguity shape when kind is omitted', async () => {
  let result;
  await runMaker({}, {
    ...route, prompt: '规则不明确',
    runAgent: async (_ctx, { tools }) => {
      const answer = await toolMap(tools).get('workbench_ask').execute({ question: '请确认使用哪套规则？' });
      assert.equal(answer.ok, true);
      assert.equal(answer.asked, true);
    },
  });
  result = await runMaker({}, {
    ...route, prompt: '规则不明确',
    runAgent: async (_ctx, { tools }) => {
      await toolMap(tools).get('workbench_ask').execute({ question: '请确认使用哪套规则？' });
    },
  });
  assert.deepEqual(result, { kind: 'question', question: '请确认使用哪套规则？' });
  const missing = await runMaker({}, {
    ...route, prompt: '资料不足',
    runAgent: async (_ctx, { tools }) => {
      await toolMap(tools).get('workbench_ask').execute({ kind: 'missing_source', question: '需要哪份资料？' });
    },
  });
  assert.deepEqual(missing, { kind: 'question', question: '需要哪份资料？', questionKind: 'missing_source' });
});

test('Host accepts capability_gap question metadata and exposes it to the UI layer', async t => {
  const controller = createController({
    store: createStore(memory()), prepareRevision, evaluate: () => { throw Error('unused'); },
    authorizeModel: async () => {}, make: async () => ({
      kind: 'question', question: '当前版本不支持所需能力。', questionKind: 'capability_gap',
      gaps: ['自动提交', '定时触发'],
    }),
  });
  t.after(() => controller.dispose());
  const started = await controller.run({ action: 'start', ...route, consent: true, prompt: '自动写回' });
  let job = started;
  for (let i = 0; i < 100 && job.status === 'running'; i++) {
    await new Promise(resolve => setImmediate(resolve));
    job = await controller.run({ action: 'poll', jobId: started.jobId });
  }
  assert.equal(job.status, 'question');
  assert.equal(job.questionKind, 'capability_gap');
  assert.deepEqual(job.questionGaps, ['自动提交', '定时触发']);
  assert.equal(job.question, '当前版本不支持所需能力。');
});
