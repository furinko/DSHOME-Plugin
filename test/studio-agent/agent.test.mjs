import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightAgent, runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { AGENT_STAGES } from '../../src/dshome/platform/studio/agent/stages.mjs';
import { transientData } from '../../src/dshome/platform/studio/agent/session.mjs';

const route = {provider:'offline',model:'scripted'};
const options = {...route, prompt:'create', tools:[]};
const tool = {name:'inspect',description:'read controlled data',parameters:{type:'object',properties:{}},execute:async()=>({})};
const done = {turn:1,reason:{kind:'completed'}};
const text = value => ({type:'text',text:value});

// Fault injection only. sdk-proof.mjs and studio-hostproof exercise the real
// factory/loop/tool pipeline; this harness can also model broken host contracts.
function host(overrides = {}) {
  const state = { disposed:0, calls:0, cancelled:0, progress:[], offered:[], hooks:{} };
  const registrations = {
    get:name=>state.offered.find(d=>d.name===name), getAll:()=>state.offered,
  };
  const registry = {
    restrict(rule) { state.rule = rule; }, guard(fn) { state.guard = fn; },
    register(def) { state.offered.push(def); },
    setRoot(root) { state.root=root; if (!overrides.skipSource) root.include(registrations); },
    get(name,agent) {
      if (!state.root && overrides.block) return undefined;
      return (state.lookup ?? state.root ?? registrations).get(name,agent);
    },
    getAll(agent) { return state.outer ?? (state.root ?? registrations).getAll(agent); },
  };
  const scope = { tools:registry, on:(name,fn)=>{state.hooks[name] = fn;}, systemPrompt:{
    section(section) {state.section = section;}, context(entry) {state.entry = entry;},
    suppressRuntimeContext() {state.suppressed = true;},
    async assemble({agent}) {
      state.assembled = true;
      return {tools:registry.getAll(agent), contexts:[],
        systemUpdates:()=>[{message:{content:[text(state.section.text)]}}],...overrides.assembly};
    },
    refreshContext(value) {return overrides.refreshed ?? value;},
  } };
  const services = { sessionData:{getState(){},getStates(){}}, agents:{
    async createFromData(data, request) {
      state.data = data;
      state.request = request;
      const session = {id:data.header.id,deriveMessages:()=>overrides.history ?? []};
      const emit = (type, payload) => state.hooks['session/event'](session, {type,data:payload});
      const pos = {turn:1,step:1};
      const agent = {session, model:{current:()=>route},inbox:{hasPending:!!overrides.inbox},
        followup(input){state.input = input;}, cancel(){state.cancelled++;},
        async whenIdle() {
          const input = state.input;
          emit('turn/start',{turn:1});
          const decision = await state.hooks['agent/pre-step']({agent,messages:[input],...pos,modelSelection:route,...overrides.proposal},
            async()=>overrides.decision ?? {kind:'enter',messages:[input]});
          if (decision.kind !== 'enter') return;
          emit('step/start',pos);
          emit('system/message',{...pos,message:{content:[text(state.section.text)]}});
          emit('user/message',overrides.user ?? input);
          emit('request/header',{header:{config:route,tools:registry.getAll(agent),...overrides.header}});
          if (request.signal.aborted) return;
          state.calls++;
          const message = {role:'assistant',source:{kind:'model',...route},content:[text('one'),{type:'reasoning',text:'hidden'},text('two')]};
          const reply = {...pos,message,...overrides.reply};
          if (overrides.drive) return overrides.drive({agent,reply,emit,request,state});
          state.hooks['session/event']({id:'foreign'}, {type:'turn/end',data:{turn:12}});
          emit('assistant/message',reply);
          emit('step/end',pos);
          emit('turn/end',overrides.end ?? done);
        },
      };
      state.agent=agent;
      if (!overrides.noSetup) {
        const setup = request.setup(scope,agent);
        overrides.beforeCommit?.(state);
        setup.commit();
      }
      overrides.beforePublish?.(state);
      return {agent,async dispose(){state.disposed++;await data.close();await overrides.dispose?.();}};
    },
  }};
  const ctx = {get:key=>services[key]};
  return {state,probe:()=>preflightAgent(ctx,{...route,tools:[tool]}),
    run:(opts={})=>runAgent(ctx,{...options,onProgress:e=>state.progress.push(e),...opts})};
}

test('preflight stops after system assembly and drains its temporary handle',async()=>{
  const {state,probe} = host();
  assert.deepEqual(await probe(),{ok:true});
  assert.equal(state.assembled,true);
  assert.equal(state.input,undefined);
  assert.equal(state.calls,0);
  assert.equal(state.disposed,1);
});

test('scoped root hides new local names from lookup and declaration; registrations remain owned',async()=>{
  const foreign = {...tool,name:'private'};
  const {state,run} = host({beforePublish:s=>s.offered.push(foreign)});
  assert.equal(await run({tools:[tool]}),'onetwo');
  const {root,agent,offered} = state;
  assert.equal(offered[1],foreign);
  assert.equal(root.get(foreign.name,agent),undefined);
  assert.equal(root.get(tool.name,agent),offered[0]);
  assert.deepEqual(root.getAll(agent),[offered[0]]);
  assert.deepEqual(root.getAll({}),[]);
  assert.equal(root.get(tool.name,{}),undefined);
  assert.throws(()=>root.register(foreign),{stage:'WH-A-REGISTER'});
  assert.throws(()=>root.include({}),{stage:'WH-A-REGISTER'});
  offered.shift();
  assert.equal(root.get(tool.name,agent),undefined);
  assert.deepEqual(root.getAll(agent),[]);
});

for(const [stage, injection] of [
  ['DEFINITION',{block:true}],
  ['REGISTER',{skipSource:true}],
  ['DEFINITION',{beforePublish:s=>{s.lookup={get:()=>({...s.offered[0]})};}}],
  ['DEFINITION',{beforePublish:s=>s.offered.push({...s.offered[0]})}],
  ['COMMIT-EXTRA',{beforeCommit:s=>{s.outer=[...s.offered,{name:'private'}];}}],
  ['COMMIT-MISSING',{beforeCommit:s=>s.offered.pop()}],
  ['POST-EXTRA',{beforePublish:s=>{s.outer=[...s.offered,{name:'private'}];}}],
  ['POST-MISSING',{beforePublish:s=>s.offered.pop()}],
  ['POST-TOOLS',{beforePublish:s=>{s.outer=[{name:'private'}];}}],
  ['DEFINITION',{beforePublish:s=>{s.offered[0]={...s.offered[0]};}}],
  ['HISTORY',{history:[{content:'private'}]}],
  ['INBOX',{inbox:true}],
  ['CONTEXT',{assembly:{contexts:[{text:'private'}]}}],
  ['CONTEXT',{refreshed:{contexts:[{text:'private'}]}}],
  ['ROLE',{assembly:{systemUpdates:()=>[]}}],
  ['SCHEMAS',{assembly:{tools:[]}}],
]) test(`fixed preflight diagnostic ${stage} and no dispatch`,async()=>{
  const {state,probe}=host(injection);
  await assert.rejects(probe(), e=>e.code==='AGENT_SCOPE' && e.stage===`WH-A-${stage}`
    && Object.hasOwn(AGENT_STAGES,e.stage) && !e.publicMessage.includes('private')
    && e.publicMessage.endsWith(`[${e.stage}]`));
  assert.equal(state.input,undefined);
  assert.equal(state.calls,0);
});

test('one exact turn, no history or preset, output omits reasoning, session closes',async()=>{
  const {state,run} = host();
  assert.equal(await run(),'onetwo');
  assert.deepEqual(state.rule,{allow:[]});
  assert.equal(state.section.complete,true);
  assert.equal(state.entry.required,false);
  assert.equal(state.suppressed,true);
  assert.equal(state.request.mode,'create');
  assert.equal(state.data.header.parentSession,undefined);
  assert.equal(state.data.header.cwd,undefined);
  assert.equal(state.data.header.isSeeded,false);
  assert.deepEqual(state.progress,[{type:'started'},{type:'step',step:1,maxSteps:24,remainingSteps:23},{type:'completed'}]);
  assert.equal(state.disposed,1);
  assert.throws(()=>state.data.append([]),/closed/);
});

test('no override can raise the model budget above 24 steps',async()=>{
  const {state,run}=host();
  await assert.rejects(run({maxSteps:25}),{code:'AGENT_INPUT'});
  assert.equal(state.data,undefined);
  assert.equal(state.calls,0);
});

test('out-of-order steps remain an isolation error, not a budget error',async()=>{
  const {state,run}=host({proposal:{step:25}});
  await assert.rejects(run(),{code:'AGENT_SCOPE',stage:'WH-A-STEP'});
  assert.equal(state.calls,0);
});

test('batch above the 64-call ceiling stops before admitting any execution',async()=>{
  const {run,state}=host({drive({emit,reply}){
    reply.message.content=Array.from({length:65},(_,i)=>({type:'tool-call',id:String(i),name:tool.name,arguments:'{}'}));
    emit('assistant/message',reply);
  }});
  await assert.rejects(run({tools:[tool]}),{code:'AGENT_LIMIT',stage:'WH-A-LIMIT'});
  assert.equal(state.cancelled,1);
  assert.equal(state.progress.some(e=>e.type==='tool'),false);
});

test('no public or private persistence capability on the readonly view', async()=>{
  const data = transientData({});
  assert.notEqual(data.header.id,transientData({}).header.id);
  assert.equal(data.readonlyView().append,undefined);
  await assert.rejects(data.readonlyView().fork('other'));
  assert.throws(()=>data.append([{seq:11}]),/sequence/);
});

test('no fallback to create, resume or model API if createFromData missing',async()=>{
  let fallback = 0;
  await assert.rejects(runAgent({get:()=>({create(){fallback++;},resume(){fallback++;}})},options),
    e=>e.code==='AGENT_UNAVAILABLE' && e.publicMessage === e.message);
  assert.equal(fallback,0);
});

for (const [label, injection] of [
  ['missing setup',{noSetup:true}],
  ['unexpected outer definition',{beforePublish:s=>{s.outer=[{name:'shell'}];}}],
  ['changed model',{proposal:{modelSelection:{...route,model:'other'}}}],
  ['runtime context inserted by middleware',{decision:{kind:'enter',messages:[{role:'user',content:[text('private')]}]}}],
  ['different admitted message',{user:{role:'user',id:'other'}}],
  ['rogue declaration',{header:{tools:[{name:'exec'}]}}],
  ['later route substitution',{header:{config:{...route,provider:'other'}}}],
]) test(`stop before dispatch: ${label}`,async()=>{
  const {run,state} = host(injection);
  await assert.rejects(run(),{code:'AGENT_SCOPE'});
  assert.equal(state.calls,0);
  assert.equal(state.disposed,1);
});

for (const kind of ['blocked','interrupted','error','aborted','max-tokens','forked']) {
  test(`never accept assistant text after ${kind}`,async()=>{
    const {state,run}=host({end:{turn:1,reason:{kind}}});
    await assert.rejects(run(),{code:kind==='aborted'?'AGENT_ABORTED':'AGENT_FAILED'});
    assert.equal(state.disposed,1);
    assert.ok(!state.progress.some(e=>e.type==='completed'));
  });
}
for(const [name,overrides] of [
  ['wrong turn',{reply:{turn:2}}],['wrong step',{reply:{step:2}}],['interrupted prefix',{reply:{interrupted:true}}],
  ['idle without a turn end',{drive:({emit,reply})=>emit('assistant/message',reply)}],
  ['second turn',{drive:({emit,reply})=>{emit('assistant/message',reply);emit('step/end',reply);emit('turn/end',done);emit('turn/start',{turn:2});}}],
  ['provider exception',{drive:()=>{throw Error('/secret/path');}}],
  ['failed disposal',{dispose(){throw Error('/secret/path');}}],
]) test(`reject ${name} without leaking internals`,async()=>{
  const {state,run}=host(overrides);
  await assert.rejects(run(),e=>!e.message.includes('/secret') && !!e.code);
  assert.equal(state.disposed,1);
});

test('an unrequested, same-name, or nested execution cannot invoke a maker tool',async()=>{
  let invoked=0, checked=false;
  const {run}=host({drive:async({agent,emit,reply,state})=>{
    const [definition]=state.offered;
    const exec={agent,definition,name:tool.name,callId:'call',toolStep:{agent,declares:()=>true}};
    assert.ok(state.guard(exec));
    reply.message.content=[{type:'tool-call',id:'call',name:tool.name,arguments:'{}'}];
    emit('assistant/message',reply);
    assert.ok(state.guard({...exec,definition:{...definition}}));
    assert.ok(state.guard({...exec,parent:{}}));
    assert.ok(state.guard({...exec,agent:{}}));
    assert.ok(state.guard({...exec,callId:'other'}));
    assert.equal(state.guard(exec),undefined);
    await assert.rejects(definition.execute({}, {...exec,parent:{}}));
    checked=true;
    emit('step/end',reply);
  }});
  // Capture assertions inside a hook independently: runAgent scrubs errors.
  await assert.rejects(run({tools:[{...tool,execute:async()=>{invoked++;}}]}),{code:'AGENT_FAILED'});
  assert.equal(checked,true);
  assert.equal(invoked,0);
});

test('caller cancellation wins even after completed output during disposal',async()=>{
  const controller=new AbortController();
  const {state,run}=host({dispose(){controller.abort();}});
  await assert.rejects(run({signal:controller.signal}),{code:'AGENT_ABORTED'});
  assert.equal(state.disposed,1);
});

test('timeout cancels and drains, not a race that leaves the agent running',async()=>{
  const {run,state}=host({drive:({request})=>new Promise(resolve=>request.signal.addEventListener('abort',resolve,{once:true}))});
  await assert.rejects(run({timeoutMs:15}),{code:'AGENT_TIMEOUT'});
  assert.equal(state.cancelled,1);
  assert.equal(state.disposed,1);
});
