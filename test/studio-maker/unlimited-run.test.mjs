import test from 'node:test';
import assert from 'node:assert/strict';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

const def = validateDefinition({
  version: 3, name: '无上限制作通用台',
  tables: [{ key: 't', label: '表', primary: 'k', fields: [{ key: 'k', label: '键', type: 'text' }] }],
  views: [{ key: 'v', title: '视图', kind: 'table', table: 't' }],
});

test('runMaker with explicit maxSteps:null runs beyond old 64 tools and 24 steps and submits validated draft', async () => {
  let seenPrompt = '', inspectNext = '';
  const result = await runMaker({}, {
    prompt: '长时间多步制作', provider: 'fake', model: 'offline',
    maxSteps: null, timeoutMs: null,
    runAgent: async (_ctx, opts) => {
      seenPrompt = opts.prompt;
      assert.equal(opts.maxSteps, null);
      assert.equal(opts.timeoutMs, null);
      const map = new Map(opts.tools.map(t => [t.name, t]));
      let pos = 0;
      const stepNext = () => { pos++; return { step: pos, maxSteps: null, remainingSteps: null }; };
      await map.get('workbench_define').execute({ definition: def }, opts.signal, stepNext());
      let maxCallsLeftSeen = null;
      for (let i = 0; i < 90; i++) {
        const r = await map.get('workbench_inspect').execute({ part: 'guide', limit: 100 }, opts.signal, stepNext());
        assert.equal(r.ok, true, `inspect ${i} beyond old 64 tools must succeed`);
        maxCallsLeftSeen = r.budget.callsLeft;
        inspectNext = r.next;
      }
      assert.equal(maxCallsLeftSeen, null, 'unlimited budget exposes null callsLeft instead of negative');
      await map.get('workbench_patch').execute({ changes: [{ op: 'replace', path: '/name', value: '无上限完成台' }] }, opts.signal, stepNext());
      await map.get('workbench_validate').execute({}, opts.signal, stepNext());
      await map.get('workbench_submit').execute({}, opts.signal, stepNext());
      return '完成';
    },
  });

  assert.match(inspectNext, /全部完成则 workbench_submit/);
  assert.doesNotMatch(inspectNext, /未提交|最后工具机会/);
  assert.equal(maxStepsPromptCheck(seenPrompt), true);
  assert.equal(result.kind, 'draft');
  assert.equal(result.draft.definition.name, '无上限完成台');
});

function maxStepsPromptCheck(prompt) {
  return prompt.includes('不设固定步数、工具调用次数或墙钟超时上限') && !prompt.includes('本轮硬上限 null 步');
}

test('runMaker default (undefined maxSteps) still enforces 24 steps and 64 tool calls for unit callers', async () => {
  let completed = 0;
  await assert.rejects(runMaker({}, {
    prompt: '默认步数检查', provider: 'fake', model: 'offline',
    runAgent: async (_ctx, opts) => {
      const inspect = opts.tools.find(t => t.name === 'workbench_inspect');
      for (let i = 0; i < 65; i++) {
        await inspect.execute({ part: 'guide', limit: 100 }, opts.signal, { step: 1, maxSteps: 24, remainingSteps: 23 });
        completed++;
      }
      return 'done';
    },
  }), err => String(err.code) === 'AGENT_LIMIT' || String(err.message).includes('AGENT_LIMIT') || String(err.message).includes('制作预算已耗尽'));
  assert.equal(completed, 64, 'first 64 tool calls succeed and 65th is rejected by default numeric budget');
});

test('agent runAgent accepts explicit null maxSteps and timeoutMs while numeric 25 steps still rejected', async () => {
  await assert.rejects(runAgent({}, { provider: 'p', model: 'm', prompt: 'x', tools: [], maxSteps: null, timeoutMs: null }), err => err.code !== 'AGENT_INPUT');
  await assert.rejects(runAgent({}, { provider: 'p', model: 'm', prompt: 'x', tools: [], maxSteps: 25 }), err => err.code === 'AGENT_INPUT');
  await assert.rejects(runAgent({}, { provider: 'p', model: 'm', prompt: 'x', tools: [], timeoutMs: 600_001 }), err => err.code === 'AGENT_INPUT');
});
