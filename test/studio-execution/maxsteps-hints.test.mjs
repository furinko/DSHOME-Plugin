import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createKernelHarness, restockRequest, waitTask, boardB,
} from './task-fixtures.mjs';
import { sampleDefinition } from './fixtures.mjs';

test('board_describe and run prompt state exact tool step window 1..maxSteps-1 and maxToolSteps', async t => {
  let described, describeDescription, prompt;
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps });
      prompt = options.prompt;
      const describe = options.tools.find(tool => tool.name === 'board_describe');
      describeDescription = describe.description;
      described = await describe.execute({}, options.signal);
      return '已读取说明并收尾';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id, task => ['completed', 'failed', 'cancelled'].includes(task.status));
  assert.equal(done.task.status, 'completed', JSON.stringify(done.task.runs.map(run => ({ status: run.status, error: run.error }))));
  assert.equal(described.ok, true);
  assert.equal(described.limits.maxSteps, 16);
  assert.equal(described.limits.maxToolSteps, described.limits.maxSteps - 1);
  assert.equal(described.limits.maxToolSteps, 15);
  assert.match(describeDescription, /maxSteps includes the final text-only reply step/);
  assert.match(describeDescription, /steps 1\.\.maxToolSteps = maxSteps-1/);
  assert.match(prompt, /maxSteps=16（含最后 1 步纯文本收尾：工具只能在第 1–15 步发起（第 16 步为纯文本收尾不可调工具），提案最晚须在第 15 步（含）暂存成功）/);
});

test('maxSteps=1 role limit yields maxToolSteps=0 and an explicit no-tool prompt', async t => {
  const definition = sampleDefinition();
  definition.execution.roles.find(role => role.key === 'replenishment_planner').limits = { maxSteps: 1 };
  let described, prompt;
  const h = await createKernelHarness(t, {
    definition, data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps });
      prompt = options.prompt;
      const describe = options.tools.find(tool => tool.name === 'board_describe');
      described = await describe.execute({}, options.signal);
      return '纯文本收尾';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id, task => ['completed', 'failed', 'cancelled'].includes(task.status));
  assert.equal(done.task.status, 'completed');
  assert.equal(described.ok, true);
  assert.equal(described.limits.maxSteps, 1);
  assert.equal(described.limits.maxToolSteps, 0);
  assert.match(prompt, /maxSteps=1（含最后 1 步纯文本收尾：本次仅 1 步纯文本回复，不可调用任何工具）/);
});
