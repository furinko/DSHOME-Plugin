import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createController} from '../../src/dshome/platform/studio/host/controller.mjs';
import {createStudioHost} from '../../src/dshome/platform/studio/host/index.mjs';

const r = {action:'preflight',provider:'example',model:'open/test',withSource:false};
const error = (code,stage) => e => {
  assert.equal(e.code,code);
  assert.ok(e.publicMessage.includes(`[${stage}]`),e.publicMessage);
  assert.doesNotMatch(e.publicMessage,/private|TOKEN|foo\.csv/);
  return true;
};
function host(t, ports = {}, options = {}) {
  const seen = [];
  const unexpected = () => {seen.push('unexpected'); throw Error('private');};
  const h = createController({store:{run:unexpected,close(){}},openSources:unexpected,make:unexpected,
    authorizeModel:unexpected,
    hasProvider:provider => {seen.push(provider);return true;},
    preflight:({signal,...options}) => {
      assert.ok(!signal.aborted);
      seen.push(options);
      return {ok:true,debug:'private'};
    }, ...ports},options);
  t.after(()=>h.dispose());
  return {...h,seen};
}

test('explicit static probe admits no paths, prompts, authority or private context; no job or project access',async t => {
  const {run,seen} = host(t);
  await assert.rejects(run(r,undefined,undefined,()=>false),{code:'DENIED'});
  for (const extra of [{root:'C:/private'},{path:'foo.csv'},{prompt:'TOKEN'},{consent:true},{project:'a'},
    {source:{}},{tools:[]},{provider:'  '},{model:''},{model:'C:/foo.csv'},{model:'//private/dir'},
    {model:'dir/../private'},{provider:'/tmp/test'},{provider:'~/.dsh'},{withSource:'false'}]) {
    await assert.rejects(run({...r,...extra}),error('INVALID','WH-H-INPUT'));
  }
  const {withSource,...missing} = r;
  await assert.rejects(run(missing),error('INVALID','WH-H-INPUT'));
  assert.deepEqual(seen,[]);
  for (const withSource of [false,true]) {
    assert.deepEqual(await run({...r,withSource}),{ok:true});
    const {provider,model} = r;
    assert.deepEqual(seen.splice(0),[provider,{provider,model,withSource}]);
  }
});

test('one probe at a time; late results cannot start a second stage, survive revoke or publish success',async t=>{
  const gate = Promise.withResolvers();
  const peer = new AbortController();
  const h = host(t,{hasProvider:()=>gate.promise});
  const pending = h.run(r,undefined,peer.signal);
  await assert.rejects(h.run(r),error('CAPACITY','WH-H-BUSY'));
  h.revoke(peer.signal);
  await assert.rejects(pending,error('CANCELLED','WH-H-CANCELLED'));
  gate.resolve();
  assert.deepEqual(h.seen,[]);
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  const probe = host(t,{preflight:({signal})=>{ entered.resolve(signal); return late.promise; }});
  const rpc = new AbortController();
  const result = probe.run(r,rpc.signal);
  const signal = await entered.promise;
  rpc.abort();
  assert.ok(signal.aborted);
  await assert.rejects(result,error('CANCELLED','WH-H-CANCELLED'));
  await assert.rejects(probe.run(r),error('CAPACITY','WH-H-BUSY'));
  late.resolve({ok:true});
  await late.promise;
  assert.deepEqual(await probe.run(r),{ok:true});
});

test('hard timeout and owner loss cancel a delayed provider check',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100000});
  const pending = new Promise(()=>{});
  const h = host(t,{hasProvider:()=>pending},{preflightTimeout:1000});
  const slow = h.run(r);
  t.mock.timers.tick(1000);
  await assert.rejects(slow,error('UNAVAILABLE','WH-H-TIMEOUT'));
  let owner = true;
  const lost = h.run(r,undefined,undefined,()=>owner);
  owner = false;
  t.mock.timers.tick(500);
  await assert.rejects(lost,error('CANCELLED','WH-H-CANCELLED'));
  const last = h.run(r);
  await h.dispose();
  await assert.rejects(last,error('CANCELLED','WH-H-CANCELLED'));
  assert.deepEqual(h.seen,[]);
});

test('only known agent stages escape; neither raw publicMessage nor unchecked stage names are reflected',async t=>{
  for (const stage of ['WH-A-POST-TOOLS','WH-A-PRIVATE','constructor','WH-A-SERVICE']) {
    const fail = () => {throw Object.assign(Error('private'),{stage,publicMessage:'TOKEN foo.csv'});};
    const h = host(t,{preflight:fail});
    const expected = ['WH-A-POST-TOOLS','WH-A-SERVICE'].includes(stage) ? stage : 'WH-H-CHECK';
    await assert.rejects(h.run(r),error('UNAVAILABLE',expected));
  }
  const failure = host(t,{hasProvider:()=>{throw Object.assign(Error('TOKEN'),{stage:'WH-A-ASSEMBLE'});}});
  await assert.rejects(failure.run(r),error('UNAVAILABLE','WH-H-ROUTE'));
});

test('a delayed callback cannot succeed after the wall deadline before timer delivery',async t=>{
  t.mock.timers.enable({apis:['Date'],now:50000});
  const h = host(t,{preflight:()=>{t.mock.timers.tick(20_001);return {ok:true};}});
  await assert.rejects(h.run(r),error('UNAVAILABLE','WH-H-TIMEOUT'));
});

test('actual maker job reports exactly the same isolated stage and never repeats an adapter exception',async t=>{
  const h = host(t,{authorizeModel(){},make(){throw Object.assign(Error('TOKEN'),{publicMessage:'private',stage:'WH-A-POST-TOOLS'});}});
  const {jobId} = await h.run({action:'start',prompt:'输入',model:r.model,provider:r.provider,consent:true});
  const failed = await h.run({action:'poll',jobId});
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/\[WH-A-POST-TOOLS\]/);
  assert.doesNotMatch(failed.error,/private|TOKEN/);
});

test('probe uses only the local provider registry; the actual start still checks the model catalog',async t=>{
  const asked = [];
  let discoveries = 0;
  const h = createStudioHost({get(key){
    asked.push(key);
    if (key === 'llm') return {listProviders:()=>[{id:'example'}],listModels:async()=>{
      discoveries++; return [{provider:'example',id:'open/test'}];
    }};
    return null;
  }});
  t.after(()=>h.dispose());
  await assert.rejects(h.run({...r,provider:'missing'}),error('UNAVAILABLE','WH-H-ROUTE'));
  assert.deepEqual(asked,['llm']);
  await assert.rejects(h.run({...r,model:'unlisted',withSource:true}),error('UNAVAILABLE','WH-A-SERVICE'));
  assert.equal(discoveries,0);
  assert.ok(asked.includes('agents'));
  const {jobId} = await h.run({action:'start',provider:r.provider,model:'unlisted',consent:true,prompt:'输入'});
  await new Promise(resolve=>setImmediate(resolve));
  const failed = await h.run({action:'poll',jobId});
  assert.equal(discoveries,1);
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/WH-H-ROUTE/);
});
