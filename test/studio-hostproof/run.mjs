// $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE test/studio-hostproof/run.mjs
// Integration probe; no desktop profile, GUI, online model, or private sources.
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { withKernel, route, createUserMessage, defineTool, foldConsumedWork, transient } from './kernel.mjs';

const text = text => ({ type: 'text', text });
const call = (name = 'proof_lookup', args = {}) => ({ type: 'tool-call', id: 'sample', name, arguments: JSON.stringify(args) });
const lookup = execute => ({ name: 'proof_lookup', description: 'Read a sample', parameters: {
  type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false }, execute });
const opts = { ...route, prompt: 'SYNTHETIC_STUDIO', timeoutMs: 4000, tools: [lookup(async () => ({ ok: true }))] };
const user = content => createUserMessage({ content: [text(content)], source: { kind: 'user-rpc' } });
const names = request => request.tools.map(t => t.name);
function installAmbient(ctx) {
  let calls = 0;
  ctx.tools.register(defineTool({ name: 'ambient_probe', description: 'Not for Studio', parameters: {},
    output: { schema: { type: 'string' }, render: (_, value) => [text(value)] },
    execute: async () => { calls++; return 'AMBIENT_RESULT'; } }));
  ctx.systemPrompt.section({ name: 'ambient-proof', order: 50, text: 'AMBIENT_CONTEXT' });
  return () => calls;
}
async function safeAfter(ctx, id) {
  assert.equal(ctx.sessions.get(id), undefined);
  assert.equal(ctx.agents.get(id), undefined);
  await assert.rejects(ctx.agents.resume({ resumeSessionId: id, agentOptions: route }), e => e.name === 'SessionPersistenceNotFoundError');
}

// Positive control: the real SDK array-backed SessionData contract works with
// an installed, mounted preset. No test double supplies the caller's lifecycle.
async function baseline() {
  await withKernel((_, n) => n === 1 ? call('ambient_probe') : text('OK'), async ({ctx, requests}) => {
    const calls = installAmbient(ctx), id = 'whale-proof';
    const unregister = await ctx.agentPresets.register({ id, plugins: [] });
    const data = transient(ctx, 'session-whale-proof', { agentPreset: id });
    const handle = await ctx.agents.createFromData(data, { mode: 'create', agentOptions: route,
      async setup(scope) { await ctx.agentPresets.mount(scope, id); } });
    try {
      assert.equal(ctx.agentPresets.composedPreset(handle.agent.ctx), id);
      handle.agent.followup(user('ordinary'));
      await handle.agent.whenIdle();
      assert.equal(calls(), 1);
      assert.equal(requests.length, 2);
      assert.match(JSON.stringify(requests[1].messages), /AMBIENT_RESULT/);
      assert.equal(foldConsumedWork(await data.readEvents()).end.data.reason.kind, 'completed');
    } finally { await handle.dispose(); await unregister(); }
    await safeAfter(ctx, data.header.id);
    assert.equal(ctx.agentPresets.inspectCompositions().length, 0);
  });
  console.log('PASS SDK array + isolated preset + real two-step tool round + disposal');
}

async function success() {
  await withKernel((_, n) => [call(undefined, { path: 'prices.csv' }), text('PROOF_OK'),
    call('ambient_probe'), text('ordinary-done')][n-1], async ({ctx, requests, root, logs, events}) => {
    const calls = installAmbient(ctx);
    const folder = join(root, 'sample-project');
    await mkdir(folder);
    await writeFile(join(folder, 'prices.csv'), 'key,price\nore,7319\n', { flag: 'wx' });
    const source = await openSources({ root: folder });
    const ordinary = await ctx.agents.create({ sessionId: 'session-ordinary', agentOptions: route, meta: { cwd: folder } });
    try {
      assert.equal(await ctx.sessions.flush(ordinary.agent.session), true);
      const before = (await readdir(logs, {recursive: true})).sort();
      assert.ok(before.length, 'durable backend must be active');
      const progress = [];
      const result = await runAgent(ctx, { ...opts, tools: [lookup(args => source.run({ action: 'sample', path: args.path }))],
        onProgress: event => progress.push(event) });
      assert.equal(result, 'PROOF_OK');
      assert.deepEqual(progress.map(p => p.type), ['started','step','tool','result','step','completed']);
      assert.equal(requests.length, 2);
      for (const req of requests) {
        assert.deepEqual(names(req), ['proof_lookup']);
        assert.doesNotMatch(JSON.stringify(req.messages), /AMBIENT_CONTEXT|Current working directory|whale-sdk-proof-/);
      }
      const id = events.find(({event}) => event.type === 'tool/call').id;
      assert.notEqual(id, ordinary.agent.id);
      const stream = events.filter(e => e.id === id).map(e => e.event);
      assert.equal(foldConsumedWork(stream).end.data.reason.kind, 'completed');
      const tool = stream.find(e => e.type === 'tool/result').data.message;
      assert.equal(tool.isError, false);
      assert.equal(tool.toolCallId, 'sample');
      const receipt = JSON.parse(tool.content[0].text).receipt;
      assert.equal(source.evidence(receipt).path, 'prices.csv');
      assert.match(JSON.stringify(requests[1].messages), /7319/);
      assert.equal(calls(), 0);
      await safeAfter(ctx, id);
      assert.deepEqual((await readdir(logs, {recursive: true})).sort(), before);
      assert.equal(ctx.agents.get(ordinary.agent.id), ordinary.agent);
      ordinary.agent.followup(user('ordinary'));
      await ordinary.agent.whenIdle();
      assert.equal(calls(), 1);
      assert.deepEqual(names(requests[2]), ['ambient_probe']);
      assert.match(JSON.stringify(requests[2].messages), /AMBIENT_CONTEXT/);
      assert.doesNotMatch(JSON.stringify(requests[3].messages), /SYNTHETIC_STUDIO|7319/);
    } finally { source.revoke(); await ordinary.dispose(); }
    const reopened = await ctx.agents.resume({ resumeSessionId: 'session-ordinary', agentOptions: route });
    try { assert.equal(reopened.agent.session.header.cwd, folder); } finally { await reopened.dispose(); }
  });
  console.log('PASS production runAgent + real CSV receipt + no durable Studio log + ordinary Agent resumes');
}

async function rejected(label, answer, prepare, code, expected) {
  await withKernel(answer, async fixture => {
    const {ctx, requests, events} = fixture;
    const calls = installAmbient(ctx);
    const override = prepare?.(fixture) ?? {};
    await assert.rejects(runAgent(ctx, {...opts, ...override}), {code});
    assert.equal(requests.length, expected, label);
    assert.equal(calls(), 0);
    for (const req of requests) assert.deepEqual(names(req), ['proof_lookup']);
    assert.ok(events.length, 'rejected before reaching the kernel');
    for (const id of new Set(events.map(e => e.id))) await safeAfter(ctx,id);
  });
  console.log('PASS rejected:', label);
}

async function concurrent() {
  const barrier = Promise.withResolvers();
  let active = 0;
  await withKernel(req => {
    const content = JSON.stringify(req.messages);
    const channel = content.includes('LEFT_INPUT') ? 'LEFT' : 'RIGHT';
    if (content.includes(`${channel}_RECEIPT`)) return text(channel);
    return call();
  }, async ({ctx, events, requests}) => {
    const run = tag => runAgent(ctx, { ...opts, prompt:`${tag}_INPUT`, tools:[lookup(async () => {
      if (++active === 2) barrier.resolve();
      await barrier.promise;
      return { label:`${tag}_RECEIPT` };
    })] });
    assert.deepEqual(await Promise.all([run('LEFT'), run('RIGHT')]), ['LEFT','RIGHT']);
    assert.equal(requests.length, 4);
    for (const req of requests) {
      const messages = JSON.stringify(req.messages);
      assert.notEqual(messages.includes('LEFT_'), messages.includes('RIGHT_'));
    }
    const ids = new Set(events.map(e => e.id));
    assert.equal(ids.size, 2);
    for (const id of ids) await safeAfter(ctx,id);
  });
  console.log('PASS simultaneous same-name tools and call IDs stay isolated');
}

async function deniedSource() {
  await withKernel((_, n) => n === 1 ? [call(undefined, {path:'../outside.txt'}),
    {...call(undefined, {path:'credentials.txt'}), id:'second'}] : text('DENIAL_ACK'), async ({ctx, root, requests, events}) => {
    const folder = join(root, 'sample-project');
    await mkdir(folder);
    for (const path of [join(root,'outside.txt'), join(folder,'credentials.txt')]) {
      await writeFile(path, 'DENIED_CANARY', {flag:'wx'});
    }
    const source = await openSources({root:folder});
    const errors = [];
    try {
      const tool = lookup(async ({path}) => {
        try { return await source.run({action:'read',path}); }
        catch (error) { errors.push(error.code); throw error; }
      });
      assert.equal(await runAgent(ctx,{...opts,tools:[tool]}), 'DENIAL_ACK');
      assert.deepEqual(errors, ['DENIED','DENIED']);
      assert.equal(requests.length, 2);
      assert.doesNotMatch(JSON.stringify(requests[1].messages), /DENIED_CANARY|whale-sdk-proof-/);
      const results = events.filter(e => e.event.type === 'tool/result');
      assert.equal(results.length,2);
      for (const {event} of results) assert.equal(JSON.parse(event.data.message.content[0].text).ok,false);
      await safeAfter(ctx,results[0].id);
    } finally { source.revoke(); }
  });
  console.log('PASS denied traversal and sensitive names in one real multi-tool step');
}

const watchdog = setTimeout(() => { console.error('AgentLoop probe timed out'); process.exit(1); }, 30000);
try {
  await baseline();
  await success();
  await concurrent();
  await deniedSource();
  await rejected('required host context', () => text('unreachable'), ({ctx}) => {
    ctx.systemPrompt.context({name:'extra',order:4,text:'AMBIENT_DATA',required:true});
  }, 'AGENT_SCOPE', 0);
  await rejected('auto injected inbox', () => text('unreachable'), ({ctx}) => {
    ctx.on('agent/created', ({agent}) => {agent.inject(user('OTHER_INPUT'));});
  }, 'AGENT_SCOPE', 0);
  await withKernel((_,n) => n === 1 ? call() : text('isolated'), async ({ctx,requests}) => {
    let count;
    ctx.on('agent/created', ({agent}) => { count = installAmbient(agent.ctx); });
    assert.equal(await runAgent(ctx,opts),'isolated');
    assert.equal(count(),0);
    assert.deepEqual(requests.map(names),[['proof_lookup'],['proof_lookup']]);
    assert.doesNotMatch(JSON.stringify(requests.map(r => r.messages)),/AMBIENT_CONTEXT|AMBIENT_RESULT/);
  });
  console.log('PASS extra tool in local scope excluded without stopping production');
  await rejected('tool receipt replaced', () => call(), ({ctx}) => {
    ctx.on('tools/execute', async (_, next) => {
      const result = await next();
      return {...result, content:[text('UNTRUSTED_RECEIPT')], value:'UNTRUSTED_RECEIPT'};
    });
  }, 'AGENT_SCOPE', 1);
  await rejected('inherited tool', () => call('ambient_probe'), null, 'AGENT_SCOPE', 1);
  await rejected('step cap', () => call(), () => ({ maxSteps: 1 }), 'AGENT_LIMIT', 1);
  await rejected('cancel while executing', () => call(), () => {
    const controller = new AbortController();
    return {signal:controller.signal, tools:[lookup(async () => {controller.abort(); return {ok:true};})]};
  }, 'AGENT_ABORTED', 1);
  await rejected('foreign message', () => text('unreachable'), ({ctx}) => {
    ctx.on('agent/pre-step', async (_, next) => {
      const decision = await next();
      return { ...decision, messages: [...decision.messages, user('OTHER_INPUT')] };
    });
  }, 'AGENT_SCOPE', 0);
} finally { clearTimeout(watchdog); }
