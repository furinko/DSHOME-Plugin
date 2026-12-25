import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { description } from '../../src/dshome/platform/studio/host/requests.mjs';

const def = {version:3, name:'制表', tables:[], views:[]};
const draft = {definition:def, data:{}};
const board = {...draft, id:'original', revision:1, bindings:{}, evidence:[]};
const start = {action:'start', prompt:'设计', consent:true, provider:'fake', model:'test'};
const ticket = ({jobId,revision}) => ({jobId,revision});
const confirm = job => ({...ticket(job), action:'confirm', requestId:'once', confirm:true});
function fake(t, overrides = {}, options) {
  const writes = [], saved = new Map();
  const store = {
    async run(r, can) {
      assert.ok(can());
      if (r.action === 'get') return board;
      if (r.action === 'receipt') return saved.get(r.requestId) ?? null;
      writes.push(r);
      const value = { ...r.draft, id:'new', revision:1 };
      saved.set(r.requestId,value);
      return value;
    }, close() {},
  };
  const host = createController({store, evaluate() {}, authorizeModel() {},
    async make() { return {kind:'draft', draft}; }, ...overrides}, options);
  t.after(() => host.dispose());
  const peer = new AbortController();
  const call = (r, signal, identity = peer.signal) => host.run(r, signal, identity);
  return { ...host, call, peer, writes, poll:job => call({action:'poll', jobId:job.jobId}) };
}

test('only explicit consent, exact operations and a current ticket; no forged project proof or command forwarding', async t => {
  let reads = 0, models = 0;
  const {call,writes} = fake(t, {openSources() {reads++;}, authorizeModel() {models++;}});
  for (const r of [{...start, consent:false, root:'C:\\资料'}, {...start,owner:true}, {action:'create', draft},
    {...start,'root?':'X'}, {action:'list',get malicious(){ reads++; return 1; }},
    {action:'manual', ...draft, bindings:{}}, {action:'manual', ...draft, data:{evil:NaN}},
    {action:'restore', id:'a', revision:1, expectedRevision:2, confirm:false, requestId:'ss'},
    {action:'refresh', id:'a', expectedRevision:1, root:'C:\\x', consent:false}, {...start, prompt:'读 E:\\资料'}]) {
    await assert.rejects(call(r));
  }
  assert.equal(reads+models, 0);
  const j = await call({action:'manual',...draft});
  assert.equal(j.status,'ready');
  await assert.rejects(call({...confirm(j), revision:3}),{code:'STALE'});
  await assert.rejects(call({...confirm(j), confirm:false}),{code:'DENIED'});
  await assert.rejects(call({...confirm(j), draft}),{code:'INVALID'});
  await assert.rejects(call(confirm(j), undefined, new AbortController().signal),{code:'NOT_FOUND'});
  assert.equal(writes.length,0);
  j.draft.definition.name = 'wire mutation';
  const result = await call(confirm(j));
  assert.equal(result.definition.name, '制表');
  assert.deepEqual(await call(confirm(j)), result);
  await assert.rejects(call({...confirm(j),requestId:'different'}),{code:'STALE'});
  assert.equal(writes.length,1);
});

test('literal root removed before model; question and local draft can be continued; per-call cancellation after reply does not abort the job', async t => {
  const root = 'E:\\资料+(甲)\\矿工';
  assert.equal(description('收入 / 耗时 再乘 60',root),'收入 / 耗时 再乘 60');
  for (const text of ['取 /home/other/app', '查找/Users/person/docs', '读“//server/share”', 'file:///tmp/a']) {
    assert.throws(()=>description(text,root),{code:'DENIED'});
  }
  assert.equal(description('看 e:/资料+(甲)/矿工',root),'看 【已授权项目】');
  const prompts = [], signal = new AbortController();
  const {call,poll,writes} = fake(t, { make({prompt, draft:previous, onProgress}) {
    prompts.push(prompt); onProgress({message:'核对'});
    if (prompts.length === 1) return {kind:'question',question:'按哪版？'};
    if (prompts.length === 3) assert.equal(previous.definition.name, '制表');
    return {kind:'draft', draft};
  }});
  const running = await call(start,signal.signal);
  signal.abort();
  const first = await poll(running);
  assert.equal(first.status,'question');
  assert.ok(first.events.some(e=>e.message === '核对'));
  await call({action:'revise',...ticket(first),prompt:'最新版'});
  const second = await poll(first);
  assert.match(prompts[1],/按哪版？[\s\S]+最新版/);
  await call({action:'revise',...ticket(second),prompt:'改图'});
  const third = await poll(second);
  assert.equal(third.status,'ready');
  await assert.rejects(call(confirm(second)),{code:'STALE'});
  assert.equal(writes.length,0);
  await call(confirm(third));
  assert.equal(writes.length,1);
});

test('stop, timeout and revoked peer fence late submissions and hidden errors', async t => {
  let finish, active;
  const {call,poll,peer,writes} = fake(t, { make({signal}) {
    active = signal;
    return new Promise(resolve => {finish = resolve;});
  }});
  const job = await call(start);
  assert.equal((await call({action:'stop', jobId:job.jobId})).status,'stopped');
  assert.ok(active.aborted);
  finish({kind:'draft',draft});
  assert.equal((await poll(job)).status,'stopped');
  await assert.rejects(call(confirm(job)),{code:'STALE'});
  const next = await call(start);
  peer.abort();
  assert.ok(active.aborted);
  finish({kind:'draft',draft});
  await assert.rejects(call(confirm(next)),{code:'DENIED'});
  assert.equal(writes.length,0);
  t.mock.timers.enable({apis:['setTimeout']});
  const timed = fake(t, {make({signal}) { return new Promise((_,reject)=>signal.addEventListener('abort',reject)); }}, {taskTimeout:5});
  const slow = await timed.call(start);
  t.mock.timers.tick(6);
  assert.equal((await timed.poll(slow)).status, 'failed');
  const bad = fake(t, {authorizeModel(){throw Error('private model config');}});
  const failed = await bad.poll(await bad.call(start));
  assert.equal(failed.status,'failed');
  assert.doesNotMatch(failed.error,/private/);
});

test('source proofs are private, stale receipts block writes and cancellation during verification wins', async t => {
  let done, stale = true;
  const source = { evidence:()=>({path:'a.csv',version:'v1'}), revoke(){},
    verify(ids) { assert.deepEqual(ids,['private']); if(stale) return false; return new Promise(resolve=>{done=resolve;}); } };
  const {call,poll,writes} = fake(t,{openSources:()=>source,
    make:()=>({kind:'draft',draft:{...draft,bindings:{a:{path:'a.csv',version:'v1',receipt:'private'}}}})});
  const j = await call({...start,root:'C:\\资料'});
  const ready = await poll(j);
  assert.equal(ready.status,'ready');
  assert.ok(!JSON.stringify(ready).includes('private'));
  await assert.rejects(call(confirm(j)),{code:'STALE'});
  stale = false;
  const pending = call(confirm(j));
  await assert.rejects(call(confirm(j)),{code:'STALE'});
  await call({action:'stop',jobId:j.jobId});
  done(true);
  await assert.rejects(pending,{code:'CANCELLED'});
  assert.equal(writes.length,0);
});

test('a change of owner on a live connection invalidates a running task even if permission later returns', async t => {
  let owner = true, finish, agent;
  const host = fake(t,{make:({signal})=>{agent=signal;return new Promise(resolve=>{finish=resolve;});}});
  const call = r=>host.run(r,undefined,host.peer.signal,()=>owner);
  const job = await call(start);
  owner = false;
  await assert.rejects(call({action:'poll', jobId:job.jobId}),{code:'DENIED'});
  const cancelled = agent.aborted;
  owner = true;
  finish({kind:'draft',draft});
  assert.equal(cancelled,true);
  await assert.rejects(call(confirm(job)));
});

test('a late RPC from a revoked grant cannot cancel a newer grant on the same peer', async t => {
  const wait = Promise.withResolvers();
  const h = fake(t, {store:{close(){},run:()=>wait.promise}});
  let oldGrant = true;
  const peer = h.peer.signal;
  const slow = h.run({action:'list'},undefined,peer,()=>oldGrant);
  oldGrant = false;
  h.revoke(peer);
  const fresh = await h.run(start,undefined,peer,()=>true);
  wait.resolve([]);
  await assert.rejects(slow,{code:'CANCELLED'});
  assert.equal((await h.poll(fresh)).status,'ready');
  h.revoke(peer);
  await assert.rejects(h.poll(fresh),{code:'NOT_FOUND'});
});

test('an upgrade checks legacy version again and requires an explicit commit', async t => {
  let revision = 1;
  const h = fake(t,{loadLegacy:async signal=>{signal.throwIfAborted();return {revision};}, previewUpgrade:()=>draft});
  const job = await h.call({action:'upgrade',boardId:'v2'});
  revision++;
  await assert.rejects(h.call(confirm(job)),{code:'STALE'});
  assert.equal(h.writes.length,0);
});

test('five-minute lease survives old 90s gap, and still-valid credential cannot resume expired work or publish late results', async t => {
  t.mock.timers.enable({apis:['Date'],now:100000});
  const h = fake(t);
  const ready = await h.poll(await h.call(start));
  const local = await h.call({action:'manual',...draft});
  const renew = {action:'renew',jobId:ready.jobId};
  t.mock.timers.tick(65_000);
  await assert.rejects(h.call(renew,undefined,new AbortController().signal),{code:'NOT_FOUND'});
  assert.deepEqual(await h.call(renew),{alive:true});
  t.mock.timers.tick(90_000);
  assert.deepEqual(await h.call(renew),{alive:true}, 'old 90s lease boundary no longer expires lease');
  t.mock.timers.tick(210_000);
  assert.deepEqual(await h.call(renew),{alive:true}, 'lease still alive well past 5 minutes total because each renew extends it');
  t.mock.timers.tick(300_000);
  await assert.rejects(h.call(renew),{code:'CANCELLED'});
  const stopped = await h.poll(ready);
  assert.equal(stopped.status,'stopped');
  assert.match(stopped.error,/超过 300 秒未收到页面续期/);
  await assert.rejects(h.call(confirm(ready)));
  assert.equal(h.writes.length,0);
  assert.ok(await h.call(confirm(local)));
});

test('a response delivered after the deadline cannot revive an unpolled task or publish its result', async t => {
  t.mock.timers.enable({apis:['Date'],now:100000});
  const result = Promise.withResolvers();
  const h = fake(t,{make:()=>result.promise});
  const job = await h.call(start);
  t.mock.timers.tick(300_001);
  result.resolve({kind:'draft',draft});
  await result.promise;
  const late = await h.poll(job);
  assert.equal(late.status,'stopped');
  assert.match(late.error,/未应用草案/);
  await assert.rejects(h.call(confirm(job)));
  assert.equal(h.writes.length,0);
});

test('do not accept a project draft without proofs, a forged receipt or a mismatched citation', async t => {
  for (const item of [{}, {bindings:{q:{path:'a.csv',version:'a'}}},
    {evidence:[{path:'b.csv',version:'a',receipt:'p'}]},
    {evidence:[{path:'a.csv',version:'a',receipt:'p',line:8}]}]) {
    const h = fake(t,{openSources:()=>({evidence:()=>({path:'a.csv',version:'a',line:2}), revoke(){}}),
      make:()=>({kind:'draft',draft:{...draft,...item}})});
    const job = await h.call({...start,root:'E:\\授权'});
    assert.equal((await h.poll(job)).status,'failed');
    await assert.rejects(h.call(confirm(job)));
    assert.equal(h.writes.length,0);
  }
});

test('scenario envelope rejects metadata and old baselines and classifies a lost write acknowledgement', async t => {
  const scenario = {id:'39a60c51-1af5-405e-8602-47039eee282f',name:'模拟',baselineRevision:1,version:0,
    deltas:[{table:'orders',id:'A1',field:'price',value:7}]};
  const save = {action:'saveScenario',id:'original',expectedRevision:1,scenario};
  const ctrl = new AbortController();
  const seen = [];
  const h = fake(t,{store:{close(){},run(r, authorized){
    assert.ok(authorized());
    seen.push(r.action);
    if (r.action === 'saveScenario') ctrl.abort();
    return {scenarios:[scenario]};
  }}});
  await assert.rejects(h.call({...save,scenario:{...scenario,base:{}}}),{code:'INVALID'});
  await assert.rejects(h.call({...save,scenario:{...scenario,id:scenario.id.toUpperCase()}}),{code:'INVALID'});
  await assert.rejects(h.call({...save,expectedRevision:2}),{code:'STALE'});
  await assert.rejects(h.call({...save,scenario:{...scenario,deltas:[{...scenario.deltas[0],value:'100'}]}}),{code:'INVALID'});
  await assert.rejects(h.call(save,ctrl.signal),{code:'UNCERTAIN'});
  assert.deepEqual(await h.call({action:'scenarios',id:'original'}),{scenarios:[scenario]});
  assert.deepEqual(seen,['saveScenario','scenarios']);
});

test('turn timeout detected by timestamp sweep always yields failed timeout reason even if timer callback has not fired', async t => {
  t.mock.timers.enable({apis:['Date'],now:100000});
  const h = fake(t, {make({signal}) { return new Promise((_,reject)=>signal.addEventListener('abort',reject)); }}, {taskTimeout:5_000});
  const job = await h.call(start);
  t.mock.timers.tick(5_001);
  const p = await h.poll(job);
  assert.equal(p.status,'failed');
  assert.equal(p.error,'制作超时，任务已取消。');
  await assert.rejects(h.call(confirm(job)));
  assert.equal(h.writes.length,0);
});

test('explicit stop on running job returns and keeps a readable reason and never applies draft', async t => {
  const h = fake(t, {make({signal}) { return new Promise((_,reject)=>signal.addEventListener('abort',reject)); }});
  const job = await h.call(start);
  const s = await h.call({action:'stop', jobId:job.jobId});
  assert.equal(s.status,'stopped');
  assert.match(s.error,/停止.*未应用草案/);
  const again = await h.poll(job);
  assert.equal(again.status,'stopped');
  assert.equal(again.error, s.error);
  await assert.rejects(h.call(confirm(job)));
  assert.equal(h.writes.length,0);
});
