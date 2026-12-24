import test from 'node:test';
import assert from 'node:assert/strict';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { catalog } from '../../src/dshome/platform/studio/maker/contract.mjs';
import { CAPABILITIES } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { createStore, prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { memory, feedbackProbe } from './probes.mjs';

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
      assert.equal(capabilities.scheduling.supported, true);
      assert.deepEqual(capabilities.scheduling.triggers, ['edit', 'interval']);
      assert.equal(capabilities.scheduling.background, false);
      assert.equal(capabilities.scheduling.autoSubmit, false);
      assert.equal(capabilities.scheduling.persistentArming, false);
      assert.equal(capabilities.writeback.autoSubmit, false);
      assert.equal(capabilities.modelExecution.toolCalling, false);
      assert.deepEqual(capabilities.modelExecution.tools, []);
      assert.equal(capabilities.operations.runPersistence, 'memory-only');
      // Mutating a returned copy cannot alter the engine manifest.
      capabilities.scheduling.triggers = ['tampered'];
      assert.deepEqual(CAPABILITIES.scheduling.triggers, ['edit', 'interval']);
      const guide = await map.get('workbench_inspect').execute({ part: 'guide' });
      inspectedGuide = guide.text;
      assert.equal(guide.ok, true);
      assert.match(guide.text, /operations@1/);
      assert.match(guide.text, /type:'edit'/);
      assert.match(guide.text, /interval/);
      assert.match(guide.text, /显式/);
      assert.match(guide.text, /不自动提交/);
      assert.doesNotMatch(guide.text, /无 triggers|不支持 triggers/);
      // The scripted assistant must not fake automation with a manual ledger.
      const asked = await map.get('workbench_ask').execute({
        kind: 'capability_gap',
        question: '该需求需要自动写回和定时调度，当前版本不支持。',
        gaps: ['运行时模型自动写回', '后台常驻进程', '模型工具调用'],
      });
      assert.equal(asked.ok, true);
      assert.equal(asked.kind, 'capability_gap');
      return '我不能假装支持自动写回或定时调度。';
    },
  });
  assert.match(inspectedGuide, /显式/);
  assert.match(inspectedGuide, /不自动提交/);
  assert.equal(result.kind, 'question');
  assert.equal(result.questionKind, 'capability_gap');
  assert.deepEqual(result.gaps, ['运行时模型自动写回', '后台常驻进程', '模型工具调用']);
  assert.equal('draft' in result, false);
});

test('scripted assistant can generate an operations@1 triggers definition and still honestly reports auto-submit gaps', async () => {
  const probe = feedbackProbe();
  const definition = structuredClone(probe.definition);
  definition.triggers = [
    { key: 'after_subject', label: '主题命中', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', label: '周期检查', operation: 'triage', on: { type: 'interval', seconds: 300 } },
  ];
  let generated;
  const made = await runMaker({}, {
    ...route, prompt: '按主题字段变化分诊，并每五分钟检查一次；只给提案，不要自动提交。',
    runAgent: async (_ctx, { tools }) => {
      const map = toolMap(tools);
      const capabilities = await map.get('workbench_capabilities').execute({});
      assert.equal(capabilities.scheduling.supported, true);
      assert.deepEqual(capabilities.scheduling.triggers, ['edit', 'interval']);
      assert.equal(capabilities.writeback.autoSubmit, false);
      const guide = await map.get('workbench_inspect').execute({ part: 'guide' });
      assert.match(guide.text, /triggers/);
      assert.match(guide.text, /type:'edit'/);
      assert.match(guide.text, /type:'interval'/);
      const defined = await map.get('workbench_define').execute({ definition });
      assert.equal(defined.ok, true, JSON.stringify(defined));
      const submitted = await map.get('workbench_submit').execute({ validate: true });
      assert.equal(submitted.ok, true, JSON.stringify(submitted));
      generated = submitted;
      return '已生成含显式武装触发器的草案预览，未自动提交。';
    },
  });
  assert.equal(made.kind, 'draft');
  assert.equal(generated.submitted, true);
  assert.deepEqual(made.draft.definition.triggers, definition.triggers);
  assert.equal(made.draft.definition.operations[0].approval, 'required');
  // Unsupported auto-submit remains an explicit capability gap; a trigger definition is not a promise to auto-run it.
  const gap = await runMaker({}, {
    ...route, prompt: '触发后未经人工确认自动写回，并常驻后台',
    runAgent: async (_ctx, { tools }) => {
      const map = toolMap(tools);
      const asked = await map.get('workbench_ask').execute({
        kind: 'capability_gap',
        question: '可以声明触发器，但必须显式武装并人工确认；当前不支持自动提交或后台常驻。',
        gaps: ['自动提交/自动审批', '后台常驻进程', '持久化武装'],
      });
      assert.equal(asked.ok, true);
      assert.equal(asked.kind, 'capability_gap');
      return '不能把触发器说成自动提交。';
    },
  });
  assert.equal(gap.kind, 'question');
  assert.equal(gap.questionKind, 'capability_gap');
  assert.deepEqual(gap.gaps, ['自动提交/自动审批', '后台常驻进程', '持久化武装']);
  assert.equal('draft' in gap, false);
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
