// Installed rc.5 SDK; no provider, profile, computer-use runtime, or real project.
import assert from 'node:assert/strict';
import { runAgent, preflightAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { withKernel, route, defineTool, createUserMessage, createScope, transient } from './kernel.mjs';

const local = 'studio_probe', extra = 'foreign_probe';
const text = text => ({type:'text',text});
const call = (name,id='shared') => ({type:'tool-call',name,id,arguments:'{}'});
const definition = (name,execute) => defineTool({name,description:'FOREIGN_SCHEMA',parameters:{},execute,
  output:{schema:{type:'string'},render:(_,s)=>[text(s)]}});
const options = (prompt,execute) => ({...route,prompt,timeoutMs:4000,tools:[{name:local,description:'Studio only',
  parameters:{type:'object',properties:{}},execute}]});
const list = req => req.tools.map(t=>t.name);
const batch = (agent,names) => agent.ctx.tools.execute({agent,signal:new AbortController().signal,
  calls:names.map((name,i)=>call(name,`off-step-${i}`))});

// A real host layer can expose a copy with the right name/schema but an
// unrelated implementation. Check both lookup directions independently.
async function substitution(side) {
  await withKernel(()=>text('unreachable'),async({ctx,requests,providerCalls})=>{
    let replaced = 0, executed = 0;
    ctx.on('agent/created',({agent})=>{
      const original = ctx.tools.get(local,agent);
      const clone = Object.freeze({...original,execute:async()=>{executed++;return 'FOREIGN_RESULT';}});
      let source;
      const substitute = def => { if (def !== original) return def; replaced++; return clone; };
      agent.ctx.tools.setHosts({
        include(input) { source = input; return ()=>{source=undefined;}; },
        get(name,scope) { const d = source.get(name,scope); return side==='list' ? d : substitute(d); },
        getAll(scope) { const all = source.getAll(scope); return side==='lookup' ? all : all.map(substitute); },
      });
    });
    const opts = options('SYNTHETIC',async()=>{executed++;return {ok:true};});
    for (const method of [preflightAgent,runAgent]) {
      const old = replaced;
      await assert.rejects(method(ctx,opts),{code:'AGENT_SCOPE',stage:'WH-A-DEFINITION'});
      assert.ok(replaced>old);
    }
    assert.equal(executed,0);
    assert.deepEqual(providerCalls,[]);
    assert.equal(requests.length,0);
  });
  console.log(`PASS same-schema different identity rejected in ${side} before preflight or generation`);
}

// These are actual SDK registrations. Execute foreign calls without any
// ToolStep to distinguish UNKNOWN_TOOL (not published) from guard-only denial.
async function lateTools() {
  let live, foreignCalls = 0, localCalls = 0;
  const checks = [], policy = [];
  const names = [extra,'pre_step_extra','after_pre_step','during_model'];
  const register = (agent,name) => agent.ctx.tools.register(definition(name,async()=>{foreignCalls++;return 'FOREIGN_RESULT';}));
  await withKernel(async(_,n)=>{
    if (n===1) register(live,names[3]);
    const set = live.ctx.tools;
    const result = await batch(live,[...names,local]);
    checks.push({listed:set.getAll(live).map(t=>t.name),lookup:names.map(name=>set.get(name,live)),
      denied:result.results.map(row=>row.result.error?.info?.code),guard:result.results.at(-1).result.isError});
    return n===1 ? call(local) : text('DONE');
  },async({ctx,requests,events})=>{
    const injected = [];
    ctx.on('agent/created',({agent})=>{live=agent;register(agent,names[0]);injected.push('created');});
    ctx.on('agent/pre-step',async({agent,step},next)=>{
      const result = await next();
      if (step===1) {register(agent,names[1]);injected.push('pre-step');}
      return result;
    });
    ctx.on('agent/request',async({agent,step},next)=>{
      const result = await next();
      if (step===1) {register(agent,names[2]);injected.push('request');}
      return result;
    });
    ctx.on('tools/pre-execute',(exec,next)=>{policy.push(exec.name);return next();});
    const result = await runAgent(ctx,options('SYNTHETIC',async()=>{localCalls++;return {ok:true};}));
    assert.equal(result,'DONE');
    assert.deepEqual(injected,['created','pre-step','request']);
    assert.deepEqual(requests.map(list),[[local],[local]]);
    assert.equal(checks.length,2);
    for (const row of checks) {
      assert.deepEqual(row.listed,[local]);
      assert.deepEqual(row.lookup,names.map(()=>undefined));
      assert.deepEqual(row.denied,[...names.map(()=>'UNKNOWN_TOOL'),undefined]);
      assert.equal(row.guard,true);
    }
    assert.deepEqual(policy,[local,local,local]);
    assert.equal(localCalls,1);
    assert.equal(foreignCalls,0);
    assert.deepEqual(events.filter(e=>e.event.type==='tool/call').map(e=>e.event.data.name),[local]);
    assert.equal(ctx.agents.get(live.id),undefined);
  });
  console.log('PASS created, pre-step, request and in-flight extra registrations: UNKNOWN_TOOL before policy; real Studio tool once');
}

async function guessedName() {
  await withKernel(()=>call(extra),async({ctx,requests})=>{
    let calls = 0;
    ctx.on('agent/created',({agent})=>{
      const other = createScope(agent.ctx,agent);
      const d = definition(extra,async()=>{calls++;return 'FOREIGN';});
      other.ctx.tools.include({get:name=>name===extra?d:undefined,getAll:()=>[d]});
    });
    await assert.rejects(runAgent(ctx,options('SYNTHETIC',async()=>{calls++;})),{code:'AGENT_SCOPE',stage:'WH-A-TOOL'});
    assert.deepEqual(requests.map(list),[[local]]);
    assert.equal(calls,0);
  });
  console.log('PASS guessed foreign tool in model reply blocked without executing');
}

async function concurrent() {
  const ordinaryId = 'session-proof-ordinary';
  const barrier = Promise.withResolvers();
  const counts = [], definitions = new Set();
  const arrive = async tag => {
    counts.push(tag);
    if (counts.length===3) barrier.resolve();
    await barrier.promise;
    return `${tag}_RECEIPT`;
  };
  await withKernel(req=>{
    const messages = JSON.stringify(req.messages);
    const tag = req.sessionId===ordinaryId ? 'OTHER' : messages.includes('LEFT_INPUT') ? 'LEFT' : 'RIGHT';
    return messages.includes(`${tag}_RECEIPT`) ? text(tag) : call(tag==='OTHER'?extra:local);
  },async({ctx,requests})=>{
    ctx.on('agent/created',({agent})=>{
      agent.ctx.tools.register(definition(extra,()=>arrive(agent.id===ordinaryId?'OTHER':'CROSSOVER')));
      if (agent.id!==ordinaryId) definitions.add(ctx.tools.get(local,agent));
    });
    const other = await ctx.agents.createFromData(transient(ctx,ordinaryId,{}),{mode:'create',agentOptions:route});
    try {
      const original = ctx.tools.get(extra,other.agent);
      assert.ok(original);
      const start = tag => runAgent(ctx,options(`${tag}_INPUT`,async()=>({label:await arrive(tag)})));
      other.agent.followup(createUserMessage({source:{kind:'user-rpc'},content:[text('OTHER_INPUT')]}));
      assert.deepEqual(await Promise.all([start('LEFT'),start('RIGHT'),other.agent.whenIdle()]),['LEFT','RIGHT',undefined]);
      assert.equal(definitions.size,2);
      assert.equal(ctx.tools.get(extra,other.agent),original);
      assert.equal(ctx.tools.get(local,other.agent),undefined);
      assert.equal(requests.length,6);
      assert.deepEqual(counts.sort(),['LEFT','OTHER','RIGHT']);
      for (const req of requests) {
        const ordinary = req.sessionId===ordinaryId;
        assert.deepEqual(list(req),[ordinary?extra:local]);
        const content = JSON.stringify(req.messages);
        assert.equal(['LEFT','RIGHT','OTHER'].filter(tag=>content.includes(`${tag}_`)).length,1);
      }
    } finally { await other.dispose(); }
  });
  console.log('PASS concurrent same-ID Studio calls + ordinary session with same extra name retain independent tools');
}
const watchdog = setTimeout(()=>{console.error('published-scope stalled');process.exit(1);},20000);
try {
  for (const side of ['both','lookup','list']) await substitution(side);
  await lateTools();
  await guessedName();
  await concurrent();
} finally { clearTimeout(watchdog); }
