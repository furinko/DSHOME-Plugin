// Run inside the packaged runtime with ELECTRON_RUN_AS_NODE=1. This deliberately
// mounts no application/profile, credentials, network adapter, or private project.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
assert.equal(sdk('./package.json').version, '0.4.0-rc.1');
const { Context } = sdk('@deepseek-ai/cordis');
const { Loader } = sdk('@deepseek-ai/cordis-plugin-loader');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { LlmAdapter } = sdk('@deepseek-ai/dsh-llm');
export const { defineTool } = sdk('@deepseek-ai/dsh-tools');
export const { createScope } = sdk('@deepseek-ai/dsh-scope');
export const { createUserMessage } = sdk('@deepseek-ai/dsh-llm');
export const { foldConsumedWork } = sdk('@deepseek-ai/dsh-agent');
export const { deriveEventMessage } = sdk('@deepseek-ai/dsh-session');
const { buildSessionHeader, checkSessionLog } = sdk('@deepseek-ai/dsh-session');
const { ArraySessionData } = sdk('@deepseek-ai/dsh-session-data');
export function transient(ctx,id,meta) {
  return new ArraySessionData(checkSessionLog(id,buildSessionHeader(id,meta),undefined,undefined,'snapshot'),ctx.sessionData);
}
export const route = { provider: 'offline-fixture', model: 'host-proof' };

export async function withKernel(answer, run, { desktop = false, usageForCall, sessionLogs } = {}) {
  const ctx = new Context();
  const root = await mkdtemp(join(tmpdir(), 'whale-sdk-proof-'));
  const logs = sessionLogs ?? join(root, 'logs');
  const requests = [], events = [], providerCalls = [];
  class Scripted extends LlmAdapter {
    async listModels(provider) {
      providerCalls.push('listModels');
      return [{ provider, id: route.model, name: 'Offline only' }];
    }
    async resolveModel(...args) { providerCalls.push('resolveModel'); return super.resolveModel(...args); }
    prepareCall(...args) { providerCalls.push('prepareCall'); return super.prepareCall(...args); }
    async *stream(options) {
      providerCalls.push('stream');
      requests.push(options);
      const reply = await answer(options, requests.length);
      const blocks = Array.isArray(reply) ? reply : [reply];
      for (const [index,block] of blocks.entries()) {
        yield { type: 'block-start', index, blockType: block.type };
        if (block.type === 'text') yield { type: 'text-delta', index, text: block.text };
        yield { type: 'block-end', index, block };
      }
      const usage = typeof usageForCall === 'function' ? usageForCall(options, requests.length, blocks) : null;
      if (usage) yield { type: 'usage', usage };
      yield { type: 'finish', reason: { kind: blocks.some(b => b.type === 'tool-call') ? 'tool-calls' : 'stop' } };
    }
  }
  try {
    new Loader(ctx, { baseUrl: import.meta.url });
    new TypertRegistry(ctx);
    async function use(id, options = {}) {
      const entry = sdk(`@deepseek-ai/dsh-${id}`);
      const fiber = ctx.plugin(entry.default ?? entry, options);
      await fiber;
      if (fiber.error) throw fiber.error;
    }
    await use('fs-local', {cwd: root});
    await use('session-persistence-jsonl', {root: logs, compression: 'none'});
    for (const name of ['llm', 'session-store', 'session-data-persisted', 'session-projection',
      'agent', 'system-prompt', 'tools', 'tool-registry-native', 'agent-loop', 'agent-preset-registry',
      'working-directory', 'working-directory-context']) {
      const config = desktop && name === 'system-prompt' ? {personaPrefix:'You are a coding agent powered by the {{model}} model.'}
        : desktop && name === 'agent-preset-registry' ? {default:'standard'} : {};
      await use(name, config);
    }
    await use('session-title', {fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80});
    for (const service of ['sessionPersistence', 'workingDirectory', 'sessionTitle', 'agentPresets', 'agentLoop']) {
      assert.ok(ctx.get(service), `Missing SDK service: ${service}`);
    }
    ctx.llm.registerAdapter([route.provider], new Scripted());
    ctx.on('session/event', (session, event) => events.push({ id: session.id, event }));
    await run({ ctx, requests, events, root, logs, use, providerCalls });
  } finally {
    try { await ctx.fiber.dispose(); }
    finally {
      assert.equal(dirname(resolve(root)), resolve(tmpdir()));
      assert.match(basename(root), /^whale-sdk-proof-[\w-]{6}$/);
      await rm(root,{recursive:true,force:true});
    }
  }
}
