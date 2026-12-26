import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

const exampleUrl = new URL('../../examples/execution-demo/execution-demo.whale.json', import.meta.url);
const exampleDefinition = async () => JSON.parse(await readFile(exampleUrl, 'utf8')).definition;

async function runScript(program, extra = {}) {
  const { assertAgent, ...rest } = extra;
  const progress = [];
  const result = await runMaker({}, {
    provider: 'fixture', model: 'model-a', prompt: '做一个合同审阅与补货计划工作台',
    onProgress: event => progress.push(event.message),
    ...rest,
    runAgent: async (_ctx, options) => {
      assertAgent?.(options);
      options.onProgress?.({ type: 'started' });
      options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps });
      const map = new Map(options.tools.map(tool => [tool.name, tool]));
      const call = async (name, args = {}) => {
        const tool = map.get(name);
        assert.ok(tool, `tool ${name} exists`);
        const response = await tool.execute(args, options.signal);
        assert.equal(response.budget?.step, 1);
        assert.equal(response.budget?.remainingSteps, options.maxSteps - 1);
        return response;
      };
      await program(call, map, options);
      return '已完成';
    },
  });
  return { result, progress };
}

test('maker builds and patches execution@1 blueprints with accurate capability guidance', async () => {
  const blueprint = await exampleDefinition();
  const { result, progress } = await runScript(async (call, map) => {
    const caps = await call('workbench_capabilities', {});
    assert.equal(caps.ok, true);
    assert.equal(caps.execution.toolCalling, true);
    assert.equal(caps.execution.newRecords, true);
    assert.equal(caps.execution.crossTable, true);
    assert.equal(caps.writeback.appliesTo, 'operations@1');
    assert.equal(caps.execution.autoSubmit, false);
    assert.match(caps.unsupportedNote, /execution@1/);
    assert.match(map.get('workbench_capabilities').description, /operations@1/);
    assert.match(map.get('workbench_capabilities').description, /execution@1/);
    assert.match(map.get('workbench_define').parameters.properties.definition.description, /execution\?/);

    const guide = await call('workbench_inspect', { part: 'guide', limit: 7000 });
    assert.equal(guide.ok, true);
    assert.match(guide.text, /execution@1/);

    const bad = structuredClone(blueprint);
    bad.execution.autonomy = 'auto';
    const rejected = await call('workbench_define', { definition: bad });
    assert.equal(rejected.ok, false);
    const empty = await call('workbench_inspect', { part: 'definition' });
    assert.equal(JSON.parse(empty.text), null, 'failed define leaves no partial definition');

    const noExtension = structuredClone(blueprint);
    noExtension.extensions = [];
    assert.equal((await call('workbench_define', { definition: noExtension })).ok, false);

    const defined = await call('workbench_define', { definition: blueprint });
    assert.equal(defined.ok, true, JSON.stringify(defined));
    const patched = await call('workbench_patch', {
      changes: [{ op: 'replace', path: '/execution/roles/0/limits/maxTokensPerRun', value: 32000 }],
    });
    assert.equal(patched.ok, true, JSON.stringify(patched));
    const validated = await call('workbench_validate', {});
    assert.equal(validated.ok, true, JSON.stringify(validated));
    const submitted = await call('workbench_submit', {});
    assert.equal(submitted.ok, true, JSON.stringify(submitted));
    assert.equal(submitted.submitted, true);
  }, {
    assertAgent(options) {
      assert.match(options.prompt, /按结构选择正确的 AI 机制/);
      assert.match(options.prompt, /不要仅因需要 AI 新建记录、跨表提案、固定只读工具或持久任务台账就误判为 capability_gap/);
      assert.match(options.prompt, /不得用同名表格、台账或手工步骤冒充自动执行/);
      assert.match(options.prompt, /execution@1/);
      assert.match(options.prompt, /maxTokensPerRun 默认 null/);
      assert.match(options.prompt, /非公式 readonly/);
      assert.match(options.prompt, /第 1 至 maxSteps-1 步发起，第 maxSteps 步纯文本收尾不可调工具/);
      assert.doesNotMatch(options.prompt, /新建记录[^\n。]{0,16}一律[^\n。]{0,12}capability_gap/);
    },
  });
  assert.equal(result.kind, 'draft');
  assert.ok(progress.length > 0);
  const def = result.draft.definition;
  assert.equal(def.execution.roles[0].limits.maxTokensPerRun, 32000);
  assert.equal(def.execution.roles[1].limits.maxTokensPerRun, 36000);
  assert.deepEqual(def.execution.tasks.map(task => task.key), ['review_contract', 'plan_restock']);
  assert.equal(Object.hasOwn(def, 'data'), false);
  assert.deepEqual(validateDefinition(def), def);
});

test('free-text trigger words never trigger keyword intent review for propose-only execution@1', async () => {
  const blueprint = await exampleDefinition();
  const { result } = await runScript(async call => {
    assert.equal((await call('workbench_define', { definition: blueprint })).ok, true);
    assert.equal((await call('workbench_submit', { validate: true })).ok, true);
  }, {
    prompt: '做一个全自动、无人值守、托管运行的台，像编剧一样自动跑，定时也不用管，机器人自己看着办。',
  });
  assert.equal(result.kind, 'draft');
  assert.equal(result.draft.definition.execution.tasks.length, 2);

  const asked = await runScript(async call => {
    const askedResult = await call('workbench_ask', {
      kind: 'capability_gap', question: '需求要求不经批准自动审批并后台常驻运行',
      gaps: ['自动审批', '后台常驻自动执行'],
    });
    assert.equal(askedResult.ok, true);
    assert.equal(askedResult.asked, true);
  }, { prompt: '帮我做一个自动审阅台' });
  assert.equal(asked.result.kind, 'question');
  assert.equal(asked.result.questionKind, 'capability_gap');
});

test('execution@1 grants never allow formula or readonly fields and create targets reject readonly tables', async () => {
  const blueprint = await exampleDefinition();
  await runScript(async call => {
    const formulaCreate = structuredClone(blueprint);
    formulaCreate.execution.roles[0].grants.propose.create[0].fields.push('score');
    const badCreate = await call('workbench_define', { definition: formulaCreate });
    assert.equal(badCreate.ok, false);

    const primaryUpdate = structuredClone(blueprint);
    primaryUpdate.execution.roles[0].grants.propose.update[0].fields.push('code');
    assert.equal((await call('workbench_define', { definition: primaryUpdate })).ok, false);

    assert.equal((await call('workbench_define', { definition: blueprint })).ok, true);
    assert.equal((await call('workbench_patch', {
      changes: [{ op: 'replace', path: '/execution/roles/0/grants/propose/update/0/fields', value: ['status'] }],
    })).ok, true);
    assert.equal((await call('workbench_submit', { validate: true })).ok, true);
  });
});
