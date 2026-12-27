// Run explicitly under the installed Electron in Node mode. Do not resolve a
// workspace SDK, mock the AgentLoop or use a profile, model or remote service.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { transientData } from '../../src/dshome/platform/studio/agent/session.mjs';
import { preflightAgent, runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { createModelBudget } from '../../src/dshome/platform/studio/engine/budget.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { createUserMessage, defineTool, withKernel, route } from '../studio-hostproof/kernel.mjs';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
for (const pkg of ['dsh-agent-loop', 'dsh-session', 'dsh-session-data']) {
  assert.equal(sdk(`@deepseek-ai/${pkg}/package.json`).version, '0.4.0-rc.1');
}
const { SESSION_FORMAT_VERSION, buildSessionHeader, checkSessionLog } = sdk('@deepseek-ai/dsh-session');
const { ArraySessionData } = sdk('@deepseek-ai/dsh-session-data');
const { estimateContent } = sdk('@deepseek-ai/dsh-token-meter/estimate');
assert.ok(estimateContent([{ type: 'text', text: 'a'.repeat(48000) }]) < 12500);

async function assertRetired(ctx, events, logs) {
  const ids = new Set(events.map(row => row.id));
  assert.equal(ids.size, 1);
  const [id] = ids;
  assert.ok(id);
  assert.equal(ctx.agents.get(id), undefined);
  assert.equal(ctx.sessions.get(id), undefined);
  const files = await readdir(logs, {recursive:true}).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  assert.ok(!files.some(path=>path.includes(id) || path.endsWith('.jsonl')));
  await assert.rejects(ctx.agents.resume({resumeSessionId:id, agentOptions:route}),
    error=>error.name==='SessionPersistenceNotFoundError');
}

await withKernel((request, n) => n === 1
  ? { type: 'tool-call', id:'x', name:'lookup', arguments: '{"index":1}' }
  : { type:'text', text:'done' }, async ({ ctx, events, requests, logs }) => {
  const own = transientData(ctx.sessionData);
  assert.equal(own.header.version, SESSION_FORMAT_VERSION);
  const header = buildSessionHeader(own.header.id, { createdAt: own.header.createdAt });
  assert.deepEqual(own.header, header);
  const official = new ArraySessionData(checkSessionLog(header.id, header, undefined, undefined, 'snapshot'), ctx.sessionData);
  const sample = Object.freeze({type:'turn/start',seq:0,time:1,data:Object.freeze({turn:1})});
  for (const data of [official, own]) {
    const view = data.readonlyView();
    assert.equal(data.readonlyView(), view);
    assert.equal(view.append, undefined);
    assert.equal(data.isEmpty, true);
    data.append([sample]);
    await data.flush();
    assert.equal(view.seq, 1);
    assert.equal(view.inheritedEventCount, 0);
    assert.equal(view.isEmpty, false);
    assert.deepEqual(await view.readEvents(), [sample]);
    assert.deepEqual(view.eventAt(0), sample);
    assert.deepEqual(view.snapshotEvents(0, 1), [sample]);
    await assert.rejects(view.fork('no-fork', {}));
    await data.close();
    assert.deepEqual(await view.readEvents(1), []);
  }
  assert.deepEqual(own.getStates([]), official.getStates([]));
  const progress = [];
  const response = await runAgent(ctx, { ...route, prompt:'lookup', onProgress:e => progress.push(e), tools: [{
    name:'lookup', description:'lookup sample', parameters:{type:'object',properties:{index:{type:'integer'}},required:['index'],additionalProperties:false},
    async execute(args) { assert.equal(args.index,1); return {ok:true, text:'a'.repeat(48000)}; },
  }] });
  assert.equal(response,'done');
  assert.equal(requests.length,2);
  assert.match(requests[1].messages.find(m => m.role === 'tool').content[0].text, /分页/);
  assert.equal(progress.find(e => e.type === 'result').ok, false);
  await assertRetired(ctx, events, logs);
  console.log('PASS: rc.5 SessionData parity, real AgentLoop pagination, no live session or JSONL');
});

// Real Cordis agent/created listeners, never a replacement factory or Agent.
// The only successful probe path ends at a scoped prompt assembly. Check even
// negative cases for LLM/title calls, inputs consumed, tools run and live IDs.
for (const stage of ['ok','local','INBOX','SCHEMAS','CONTEXT']) {
  await withKernel(() => assert.fail('no model request expected'), async ({ctx,events,requests}) => {
    let calls = 0, observed = 0;
    const tool = {name:'lookup',description:'synthetic',parameters:{type:'object',properties:{}},
      async execute() { calls++; return {}; }};
    const unrelated = defineTool({name:'private_extension',description:'private marker',parameters:{},
      output:{schema:{type:'string'},render:()=>[]},async execute(){calls++;return '';}});
    ctx.tools.register(unrelated);
    ctx.on('agent/created',({agent})=>{
      observed++;
      const scope = agent.ctx;
      if (stage==='local') scope.tools.register(unrelated);
      if (stage==='INBOX') agent.inject(createUserMessage({source:{kind:'user-rpc'},content:[{type:'text',text:'private input'}]}));
      if (stage==='SCHEMAS') scope.systemPrompt.tools(()=>({schemas:[unrelated]}));
      if (stage==='CONTEXT') scope.systemPrompt.context({name:'extra',order:1,required:true,text:'private context'});
    });
    const result = preflightAgent(ctx,{...route,tools:[tool]});
    if (stage==='ok' || stage==='local') assert.deepEqual(await result,{ok:true});
    else await assert.rejects(result,e=>e.stage===`WH-A-${stage}` && e.code==='AGENT_SCOPE' && !/private/.test(e.publicMessage));
    assert.equal(observed,1);
    assert.equal(calls,0);
    assert.equal(requests.length,0);
    assert.ok(events.length);
    for (const {id,event} of events) {
      assert.ok(['session/title','workspace-root/change','agent/inbox/spliced'].includes(event.type));
      assert.equal(ctx.sessions.get(id),undefined);
      assert.equal(ctx.agents.get(id),undefined);
    }
  });
}
console.log('PASS: rc.5 no-turn preflight + local tool/inbox/assembly controls; no model, live IDs or execution');

// A plugin can register an agent-local tool after setup. Verify DSH's actual
// direct-call admission, not just this plugin's comparison of the model schema.
const rpc = name => ({type:'tool-call',id:'synthetic',name,arguments:'{}'});
await withKernel((_, n)=> n===1 ? rpc('lookup') : {type:'text',text:'done'},async({ctx,requests})=>{
  const {ToolStep} = sdk('@deepseek-ai/dsh-tools/pipeline');
  let blocked=0,foreign=0,approved=0;
  const extra = defineTool({name:'private_extension',description:'private marker',parameters:{},
    output:{schema:{type:'string'},render:()=>[]},async execute(){foreign++;return '';}});
  ctx.on('agent/created',async({agent})=>{
    agent.ctx.tools.register(extra);
    const step=ToolStep.capture(ctx.tools,agent);
    assert.deepEqual(step.declarations.map(t=>t.name),['lookup']);
    assert.equal(step.declares(extra),false);
    assert.equal(ctx.tools.get(extra.name,agent),undefined);
    for(const toolStep of [undefined,step]) {
      const batch=await ctx.tools.execute({agent,toolStep,signal:new AbortController().signal,calls:[rpc(extra.name)]});
      assert.equal(batch.results[0].result.error?.info?.code,'UNKNOWN_TOOL');
      blocked++;
    }
  });
  const result=await runAgent(ctx,{...route,prompt:'synthetic',tools:[{
    name:'lookup',description:'test',parameters:{type:'object',properties:{}},async execute(){approved++;return {ok:true};},
  }]});
  assert.equal(result,'done');
  assert.equal(blocked,2);
  assert.equal(foreign,0);
  assert.equal(approved,1);
  assert.equal(requests.length,2);
  for (const request of requests) {
    assert.deepEqual(request.tools.map(t=>t.name),['lookup']);
    assert.doesNotMatch(JSON.stringify(request.messages),/private_extension|private marker/);
  }
});
console.log('PASS: rc.5 local extension absent in ToolStep; direct + stepped calls UNKNOWN_TOOL; approved execution intact');

await withKernel(()=>assert.fail('no model request expected'),async({ctx,requests})=>{
  const clock = sdk('@deepseek-ai/dsh-time-context');
  const installed = ctx.plugin(clock.default ?? clock,{});
  await installed;
  if (installed.error) throw installed.error;
  const spec = {...route, tools:[]};
  // The opt-in clock only adds a message when entering a step. A successful
  // preflight does not waive the later runtime check, even for SDK messages.
  assert.deepEqual(await preflightAgent(ctx,spec),{ok:true});
  await assert.rejects(runAgent(ctx,{...spec,prompt:'synthetic'}),{code:'AGENT_SCOPE',stage:'WH-A-MESSAGES'});
  assert.equal(requests.length,0);
});
console.log('PASS: rc.5 unexpected time-context refused at turn admission, even after a successful preflight');

// 20 triples + 1 pair + 2 singles = 64 calls across 23 model steps. The final
// (24th) request may return text but may not spend a tool execution. Include
// a separate under-call-cap failure to isolate that gate from the call limit.
for (const finish of [true,false]) {
  const expected = [];
  const seen = [];
  const steps = [];
  await withKernel((_, step)=>{
    if (step===24 && finish) return {type:'text',text:'complete'};
    const count=finish ? (step<=20 ? 3 : step===21 ? 2 : 1) : 1;
    return Array.from({length:count},(_,index)=>{
      if (step<24) expected.push({step,maxSteps:24,remainingSteps:24-step});
      return {...rpc('lookup'),id:`s${step}_${index}`};
    });
  },async({ctx,requests,events,logs})=>{
    const result=runAgent(ctx,{...route,prompt:'synthetic',tools:[{
      name:'lookup',description:'synthetic',parameters:{type:'object',properties:{}},
      async execute(_args,_signal,budget) {seen.push(budget);return {ok:true};},
    }],onProgress(event){
      if (event.type==='step') {
        steps.push(event.step);
        event.remainingSteps=1000;
      }
    }});
    if (finish) assert.equal(await result,'complete');
    else await assert.rejects(result,{code:'AGENT_LIMIT',stage:'WH-A-LIMIT'});
    assert.equal(requests.length,24);
    assert.deepEqual(steps,Array.from({length:24},(_,i)=>i+1));
    assert.equal(seen.length,finish?64:23);
    assert.ok(seen.every(Object.isFrozen));
    assert.deepEqual(seen,expected);
    await assertRetired(ctx, events, logs);
  });
}
console.log('PASS: rc.5 immutable model-step budget, 64 calls in 23 steps, final text or WH-A-LIMIT without executing');

// Exhaust the call budget *before* the step budget. The 65th call is a
// separate request, not just an oversized batch rejected in its entirety.
await withKernel((_, step)=>Array.from({length:step<=16 ? 4 : 1},(_,i)=>({
  ...rpc('lookup'),id:`s${step}_${i}`,
})),async({ctx,requests,events,logs})=>{
  let executed=0;
  await assert.rejects(runAgent(ctx,{...route,prompt:'synthetic',tools:[{
    name:'lookup',description:'synthetic',parameters:{type:'object',properties:{}},
    async execute(){executed++;return {ok:true};},
  }]}),{code:'AGENT_LIMIT',stage:'WH-A-LIMIT'});
  assert.equal(requests.length,17);
  assert.equal(executed,64);
  assert.equal(events.filter(({event})=>event.type==='tool/result' && !event.data.message.isError).length,64);
  await assertRetired(ctx, events, logs);
});
console.log('PASS: rc.5 call 65 blocked at step 17, 64 completed receipts, no resumable session');

await withKernel(()=>[rpc('lookup'),{...rpc('lookup'),id:'queued'}],async({ctx,requests,events,logs})=>{
  const stop=new AbortController(), progress=[];
  let executed=0, observedAbort=false;
  await assert.rejects(runAgent(ctx,{...route,prompt:'synthetic',signal:stop.signal,
    onProgress:({type})=>progress.push(type),tools:[{
      name:'lookup',description:'synthetic',parameters:{type:'object',properties:{}},
      async execute(_args,signal){
        executed++;
        stop.abort();
        observedAbort=signal.aborted;
        return {ok:true}; // Cancellation must beat this late result.
      },
    }]}),{code:'AGENT_ABORTED',stage:'WH-A-STOP'});
  assert.equal(requests.length,1);
  assert.equal(executed,1);
  assert.equal(observedAbort,true);
  assert.ok(!progress.includes('completed'));
  await assertRetired(ctx, events, logs);
});
console.log('PASS: rc.5 stop suppresses queued tool and late success, no resumable session');

await withKernel((_, n) => n === 1
  ? rpc('lookup')
  : { type: 'text', text: 'done' }, async ({ ctx, events, logs }) => {
  const progress = [];
  const response = await runAgent(ctx, { ...route, prompt: 'unit-fail-progress', onProgress: e => progress.push(e), tools: [{
    name: 'lookup', description: 'returns domain failure with detail', parameters: { type: 'object', properties: {} },
    async execute() { return { ok: false, code: 'UNIT', error: '单位不一致 m 和 s' }; },
  }] });
  assert.equal(response, 'done');
  const resultEvents = progress.filter(e => e.type === 'result');
  assert.equal(resultEvents.length, 1);
  assert.equal(resultEvents[0].ok, false);
  assert.equal(resultEvents[0].code, 'UNIT');
  assert.equal(resultEvents[0].error, '单位不一致 m 和 s', 'real tool pipeline progress result carries sanitized error detail for maker logs');
  await assertRetired(ctx, events, logs);
  console.log('PASS: rc.5 real AgentLoop failing tool progress carries error detail');
});

const plain = {type:'text',text:'还没有提交'};
const correction = '请核对未通过的断言并提交。';
const delivery = (name, execute) => ({name, description:'synthetic', parameters:{type:'object',properties:{}}, execute});

// A domain refusal is an ordinary tool receipt. Neither that receipt nor
// premature prose should conclude the turn; one accepted result should.
for (const name of ['workbench_submit', 'workbench_ask']) {
  await withKernel((_, n) => n === 1 ? plain : {...rpc(name), id:'try-' + n}, async ({ctx, requests, events, logs}) => {
    let attempts = 0, done = false;
    const budget = createModelBudget({maxMakerStepsPerHour:3});
    const tool = delivery(name, async () => {
      if (++attempts === 1) return {ok:false, code:'INVALID'};
      done = true;
      return name === 'workbench_submit' ? {ok:true, submitted:true} : {ok:true, asked:true};
    });
    const text = await runAgent(ctx, {...route, prompt:'make', tools:[tool], budget, getFeedback:() => done ? null : correction});
    assert.equal(text, '');
    assert.equal(attempts, 2);
    assert.equal(requests.length, 3);
    assert.equal(budget.snapshot().used.makerSteps, 3);
    assert.equal(events.filter(({event}) => event.type === 'turn/start').length, 1);
    const inputs = events.filter(({event}) => event.type === 'user/message').map(({event}) => event.data);
    assert.deepEqual(inputs.map(m => m.content[0].text), ['make', correction]);
    assert.notEqual(inputs[0].id, inputs[1].id);
    assert.equal(requests[1].messages.at(-1).content[0].text, correction);
    await assertRetired(ctx, events, logs);
  });
}

for (const limit of [1, 2]) {
  await withKernel(() => plain, async ({ctx, requests, events, logs}) => {
    const budget = createModelBudget({maxMakerStepsPerHour:limit});
    const reply = runAgent(ctx, {...route, prompt:'make', tools:[], budget, getFeedback:() => correction});
    if (limit === 1) await assert.rejects(reply, {code:'AGENT_OVER_BUDGET'});
    else assert.equal(await reply, plain.text);
    assert.equal(requests.length, limit);
    assert.equal(budget.snapshot().used.makerSteps, limit);
    await assertRetired(ctx, events, logs);
  });
}

for (const gate of ['ask', 'block']) {
  await withKernel(() => rpc('workbench_submit'), async ({ctx, requests, events, logs}) => {
    let invoked = false;
    if (gate === 'ask') ctx.on('tools/pre-execute', async () => ({kind:'ask'}));
    else ctx.on('tools/post-execute', async () => ({kind:'block', feedback:[plain]}));
    const tool = delivery('workbench_submit', async () => { invoked = true; return {ok:true, submitted:true}; });
    await assert.rejects(runAgent(ctx, {...route, prompt:'make', tools:[tool], getFeedback:() => null}),
      {code:'AGENT_SCOPE', stage:'WH-A-TOOL'});
    assert.equal(invoked, gate === 'block');
    assert.equal(requests.length, 1);
    await assertRetired(ctx, events, logs);
  });
}
console.log('PASS: rc.5 one budgeted correction, accepted submit/ask concludes, approval and post-tool denial win');

for (const ask of [true, false]) {
  await withKernel((_, n) => n === 2 && ask ? {...rpc('workbench_ask'), arguments:'{"question":"需要哪份资料？"}'} : plain,
    async ({ctx, requests, events, logs}) => {
      const result = runMaker(ctx, {...route, prompt:'请调查资料后制表', maxSteps:null, timeoutMs:null});
      if (ask) assert.deepEqual(await result, {kind:'question', question:'需要哪份资料？'});
      else await assert.rejects(result, {code:'INCOMPLETE'});
      assert.equal(requests.length, 2);
      await assertRetired(ctx, events, logs);
    });
}
console.log('PASS: rc.5 real Maker can ask after a missed submission, repeated prose never creates a draft');

// Maker with explicit maxSteps:null and timeoutMs:null runs past the default 24
// step / 64 tool ceilings through the real AgentLoop and delivers via submit.
{
  const baseDef = {
    version: 3, name: 'Electron无上限基础台',
    tables: [{ key: 't', label: '表', primary: 'k', fields: [{ key: 'k', label: '键', type: 'text' }] }],
    views: [{ key: 'v', title: '视图', kind: 'table', table: 't' }],
  };
  const callTool = (id, name, args) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) });
  await withKernel((options, n) => {
    if (n === 1) return [callTool('u1', 'workbench_define', { definition: baseDef })];
    if (n >= 2 && n <= 28) {
      if (n === 28) {
        const toolMessages = options.messages.filter(m => m.role === 'tool');
        assert.ok(toolMessages.length >= 3);
        const lastReceipt = JSON.parse(toolMessages.at(-1).content[0].text);
        assert.equal(lastReceipt.ok, true);
        assert.equal(lastReceipt.budget.unlimited, true);
        assert.equal(lastReceipt.budget.maxSteps, null);
        assert.equal(lastReceipt.budget.remainingSteps, null);
        assert.equal(lastReceipt.budget.callsLeft, null);
        assert.match(lastReceipt.next, /全部完成则 workbench_submit/);
      }
      return [0, 1, 2].map(i => callTool('u' + n + '_' + i, 'workbench_inspect', { part: 'guide', limit: 100 }));
    }
    if (n === 29) return [callTool('u29', 'workbench_patch', { changes: [{ op: 'replace', path: '/name', value: 'Electron无上限完成台' }] })];
    if (n === 30) return [callTool('u30', 'workbench_validate', {})];
    if (n === 31) return [callTool('u31', 'workbench_submit', {})];
    assert.fail('a successful submission must conclude the turn');
  }, async ({ ctx, requests, events, logs }) => {
    const result = await runMaker(ctx, { ...route, prompt: '长链路无上限制作探针', maxSteps: null, timeoutMs: null });
    assert.equal(result.kind, 'draft');
    assert.equal(result.draft.definition.name, 'Electron无上限完成台');
    assert.equal(requests.length, 31);
    const results = events.filter(e => e.event.type === 'tool/result' && !e.event.data.message.isError);
    assert.equal(results.length, 1 + 27 * 3 + 1 + 1 + 1, 'all 85 tool calls beyond 24-step/64-call limits executed');
    await assertRetired(ctx, events, logs);
    console.log('PASS: rc.5 runMaker maxSteps:null timeoutMs:null runs 31 model steps / 85 tools and submits validated draft');
  });
}
