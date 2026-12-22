// Real rc.4 AgentLoop + production Host, Maker, Store. Only the replies are
// scripted. No credentials, network, or files from the user's projects.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { withKernel, route, foldConsumedWork } from './kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';

const definition = {version:3,name:'预算测试',tables:[{key:'sales',label:'明细',fields:[
  {key:'gross',label:'金额',type:'number'},{key:'net',label:'扣减',type:'number',formula:'gross - 1'},
]}],views:[{key:'sheet',title:'明细表',kind:'table',table:'sales'}]};
const text = {type:'text',text:'已提交，等待确认。'};
const call = (step,kind,args={}) => ({type:'tool-call',name:`workbench_${kind}`,id:`call-${step}`,arguments:JSON.stringify(args)});
const inspect = n => call(n,'inspect',{part:'definition',offset:0,limit:64});
const submit = n => call(n,'submit',{validate:true});
const simulate = n => call(n,'simulate',{data:{sales:[{_id:'sample',gross:5}]},expect:[{table:'sales',field:'net',id:'sample',value:4}]});
const define = n => call(n,'define',{definition});
const scripted = (n,mode) => {
  if (mode==='early') return text;
  if (mode==='unvalidated') return n===1 ? define(n) : n===2 ? call(n,'submit') : text;
  if (n===1) return define(n);
  if (n===2) return simulate(n);
  if (n<22) return inspect(n);
  if (n===22) return mode==='classic' ? call(n,'validate') : inspect(n);
  if (n===23) {
    if (mode==='classic') return call(n,'submit');
    if (['force','no-submit'].includes(mode)) return simulate(n);
    if (mode==='ask') return call(n,'ask',{question:'请确认税率。'});
    return submit(n);
  }
  if (n===24 && (mode==='force' || mode==='after-submit')) return submit(n);
  return text;
};

async function run(mode,expected,count) {
  const holding = Promise.withResolvers(), release = Promise.withResolvers();
  await withKernel(async (_,n)=>{
    if (mode==='stop' && n===24) { holding.resolve(); await release.promise; }
    return scripted(n,mode);
  },async({ctx,use,root,events,requests})=>{
    await use('storage');
    await use('storage-json',{root:join(root,'storage')});
    await use('storage-domain',{backend:'json'});
    await use('timeline',{reportsEnabled:false,reminderIterations:1});
    const host = createStudioHost(ctx);
    const peer = new AbortController().signal;
    const send = request => host.run(request,undefined,peer);
    const list = async () => (await send({action:'list'})).boards;
    const start = {action:'start',...route,consent:true,prompt:'制作一张可手工录入的金额表。'};
    const deadline = AbortSignal.timeout(10000);
    try {
      await assert.rejects(send({...start,maxSteps:25}),{code:'INVALID'});
      assert.equal(requests.length,0);
      let job = await send(start);
      const {jobId,revision} = job;
      const confirm = {action:'confirm',jobId,revision,requestId:'budget-commit',confirm:true};
      if (mode==='stop') {
        await holding.promise;
        try {
          await assert.rejects(send(confirm),{code:'STALE'});
          assert.equal((await send({action:'stop',jobId})).status,'stopped');
        } finally { release.resolve(); }
      }
      do {
        await setImmediate(undefined,{signal:deadline});
        job = await send({action:'poll',jobId});
      } while (job.status==='running' || ctx.agents.list().length);
      const stream = events.map(row=>row.event);
      const of = type => stream.filter(e=>e.type===type);
      const results = of('tool/result').map(e=>JSON.parse(e.data.message.content[0].text));
      const executions = of('tool/call');
      const error = `${mode}: ${job.error ?? job.status}, requests=${requests.length}, last=${JSON.stringify(results.at(-1))}`;
      assert.equal(job.status,expected,error);
      assert.equal(requests.length,count,error);
      assert.equal(of('step/start').length,count);
      assert.deepEqual(of('step/start').map(e=>e.data.step),Array.from({length:count},(_,i)=>i+1));
      assert.ok(requests.every(req=>req.purpose===undefined));
      assert.ok(executions.every(e=>e.data.step<=23));
      assert.equal(executions.length,results.length);
      assert.deepEqual(await list(),[],'no commit from any agent response or tool');
      if (count===24) {
        assert.equal(executions.length,23);
        assert.ok(results.every(r=>r.ok),error);
        assert.equal(results[1].passed,1);
        assert.equal(results.at(-1).submitted===true,['classic','inline','stop','after-submit'].includes(mode));
      }
      if (mode==='force' || mode==='after-submit') assert.match(job.error,/WH-A-LIMIT/);
      if (mode==='unvalidated') assert.equal(results.at(-1).ok,false);
      if (expected==='ready') {
        assert.equal(foldConsumedWork(stream).end.data.reason.kind,'completed');
        assert.equal(executions.at(-1).data.step,23);
        assert.equal(executions.at(-1).data.name,'workbench_submit');
        assert.equal(job.draft.definition.name,definition.name);
        assert.ok(!(job.draft.data.sales?.length),'synthetic test rows must never be published');
        await assert.rejects(send({...confirm,confirm:false}),{code:'DENIED'});
        await assert.rejects(send({...confirm,revision:revision+1}),{code:'STALE'});
        assert.deepEqual(await list(),[]);
        const written = await send(confirm);
        assert.equal(written.revision,1);
        assert.equal((await send(confirm)).id,written.id);
        assert.equal((await list()).length,1);
      } else {
        assert.equal(job.draft,undefined);
        if (expected==='question') assert.equal(job.question,'请确认税率。');
        await assert.rejects(send(confirm),{code:'STALE'});
        assert.deepEqual(await list(),[]);
      }
      console.log(`PASS ${mode}: ${requests.length} offline requests, ${executions.length} tool calls, ${job.status}`);
    } finally { release.resolve(); await host.dispose(); }
  });
}
const watchdog = setTimeout(()=>{console.error('budget test timed out');process.exit(1);},30000);
try {
  await run('early','failed',1);
  await run('unvalidated','failed',3);
  await run('no-submit','failed',24);
  await run('classic','ready',24);
  await run('inline','ready',24);
  await run('force','failed',24);
  await run('after-submit','failed',24);
  await run('ask','question',24);
  await run('stop','stopped',24);
} finally { clearTimeout(watchdog); }
