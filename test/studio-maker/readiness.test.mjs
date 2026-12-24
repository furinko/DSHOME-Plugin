import {test} from 'node:test';
import assert from 'node:assert/strict';
import {preflightMaker,runMaker} from '../../src/dshome/platform/studio/maker/index.mjs';
import {catalog} from '../../src/dshome/platform/studio/maker/contract.mjs';

const route = {provider:'offline',model:'synthetic/test'};
for (const withSource of [false,true]) {
  test(`preflight declarations match production exactly (withSource=${withSource})`,async()=>{
    const schemas = catalog(withSource);
    assert.equal(schemas.length,withSource ? 19 : 10);
    assert.deepEqual(schemas,JSON.parse(JSON.stringify(schemas)));
    assert.equal(schemas.some(t=>t.name==='data_bind'),withSource);
    for (const s of schemas) assert.deepEqual(Object.keys(s),['name','description','parameters']);
    const events = [];
    const source = withSource ? new Proxy({},{get(){throw Error('must not access any source');}}) : undefined;
    const result = await runMaker({}, {...route,source,prompt:'离线测试',onProgress:event=>events.push(event),
      runAgent:async(_,{tools,onProgress})=>{
        assert.deepEqual(tools.map(({execute,...spec})=>spec),schemas);
        onProgress({type:'started',prompt:'must not be emitted'});
        onProgress({type:'step',step:1,model:'must not be emitted'});
        onProgress({type:'step',step:'must not be emitted'});
        await tools.find(t=>t.name==='workbench_ask').execute({question:'请确认。'});
        return 'ok';
      },
    });
    assert.equal(result.kind,'question');
    assert.deepEqual(events,[{type:'started',message:'制作助手会话已就绪'},
      {type:'step',step:1,message:'制作助手第 1 步开始'}]);
  });
}

test('preflight refuses sources, project paths, messages and extra hooks before any service call',async()=>{
  let calls = 0;
  const ctx = {get(){calls++;}};
  for (const bad of [{prompt:'secret'},{source:{}},{draft:{}},{root:'C:\\private'},{withSource:'true'},
    {model:'/home/person/test'},{provider:'C:\\secret'},{runAgent:()=>{calls++;}}]) {
    await assert.rejects(preflightMaker(ctx,{...route,withSource:true,...bad}),{code:'INVALID'});
  }
  assert.equal(calls,0);
});

test('maker → agent readiness passes both catalogs, without followup, and redacts a failed assembly',async()=>{
  const registered = [], effects = [];
  let role, stale = false, disposed = 0;
  const scope = {
    on(){},
    tools:{
      restrict(){},guard(){},register(t){registered.push(t);},
      get(name){return registered.find(t=>t.name === name);},
      getAll(){return registered;},
      setRoot(root){root.include({get:name=>this.get(name),getAll:()=>this.getAll()});},
    },
    systemPrompt:{
      section(s){role=s.text;},context(){},suppressRuntimeContext(){},
      assemble(){
        return {tools:registered,contexts:stale ? [{text:'C:\\private\\project'}] : [],
          systemUpdates:()=>[{message:{content:[{type:'text',text:role}]}}]};
      },
      refreshContext:()=>({contexts:[]}),
    },
  };
  const services = {
    sessionData:{getState(){},getStates(){}},
    agents:{async createFromData(data,options){
      registered.length = 0;
      const agent = {session:{id:data.header.id,deriveMessages:()=>[]},model:{current:()=>route},inbox:{hasPending:false},
        followup(){effects.push('followup');},whenIdle(){effects.push('whenIdle');},cancel(){}};
      const {commit} = options.setup(scope,agent);
      commit();
      return {agent,dispose(){disposed++;}};
    }},
  };
  const ctx = {get:key=>services[key]};
  for (const withSource of [false,true]) {
    assert.deepEqual(await preflightMaker(ctx,{...route,withSource}),{ok:true});
    assert.deepEqual(registered.map(({name,description,parameters})=>({name,description,parameters})),catalog(withSource));
  }
  stale = true;
  await assert.rejects(preflightMaker(ctx,{...route,withSource:true}),error=>{
    assert.equal(error.code,'AGENT_SCOPE');
    assert.equal(error.stage,'WH-A-CONTEXT');
    assert.match(error.publicMessage,/\[WH-A-CONTEXT\]$/);
    assert.doesNotMatch(error.publicMessage,/private|project/);
    return true;
  });
  assert.equal(disposed,3);
  assert.deepEqual(effects,[]);
});
