import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, runTaskAgent } from '../../src/dshome/platform/studio/agent/index.mjs';

const route = { provider: 'offline', model: 'scripted' };

test('maker agent timeoutMs ceiling is 600000 while task agent ceiling stays 300000', async () => {
  await assert.rejects(
    runAgent({}, { ...route, prompt: 'p', tools: [], timeoutMs: 600_001 }),
    err => err.code === 'AGENT_INPUT',
  );
  await assert.rejects(
    runAgent({}, { ...route, prompt: 'p', tools: [], timeoutMs: 600_000 }),
    err => err.code !== 'AGENT_INPUT',
  );
  await assert.rejects(
    runTaskAgent({}, { role: 'r', ...route, prompt: 'p', tools: [], timeoutMs: 300_001, hasOutput: () => true }),
    err => err.code === 'AGENT_INPUT',
  );
  await assert.rejects(
    runTaskAgent({}, { role: 'r', ...route, prompt: 'p', tools: [], timeoutMs: 300_000, hasOutput: () => true }),
    err => err.code !== 'AGENT_INPUT',
  );
});
