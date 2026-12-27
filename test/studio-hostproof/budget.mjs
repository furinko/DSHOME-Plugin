// Real rc.5 AgentLoop + production Host, Maker, Store. Only the replies are
// scripted. No credentials, network, or files from the user's projects.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { withKernel, route, foldConsumedWork } from './kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { ENGINE_LIMITS, evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';

const definition = {version:3,name:'预算测试',tables:[{key:'sales',label:'明细',fields:[
  {key:'gross',label:'金额',type:'number'},{key:'net',label:'扣减',type:'number',formula:'gross - 1'},
]}],views:[{key:'sheet',title:'明细表',kind:'table',table:'sales'}]};
const text = {type:'text',text:'已提交，等待确认。'};
const call = (step,kind,args={}) => ({type:'tool-call',name:`workbench_${kind}`,id:`call-${step}`,arguments:JSON.stringify(args)});
const inspect = n => call(n,'inspect',{part:'definition',offset:0,limit:64});
const submit = n => call(n,'submit',{validate:true});
const simulate = n => call(n,'simulate',{data:{sales:[{_id:'sample',gross:5}]},expect:[{table:'sales',field:'net',id:'sample',value:4}]});
const define = n => call(n,'define',{definition});
const design = call('design','design',{goal:'录入销售明细并计算扣减结果',approach:'逐笔录入金额，核对减一后的实收',cases:['录入金额']});
const exercise = call('test','test',{name:'录入金额',
  steps:[{view:'sheet',action:{type:'add',table:'sales',id:'trial',values:{gross:5}}}],
  expect:[{table:'sales',id:'trial',field:'net',value:4}]});
const begin = [design,define(1)];
const finish = n => [exercise,submit(n)];
const hint = 'REASON_CANARY_781 原预期加减号抄反，依定义应为减一。';
const trial = (n,value,correction) => call(n,'simulate',{...JSON.parse(simulate(n).arguments),
  expect:[{table:'sales',field:'net',id:'sample',value}],correction});
const overflow = {sales:Array.from({length:ENGINE_LIMITS.issues+1},(_,i)=>({_id:String(i),gross:null}))};
const tail = {sales:[...overflow.sales,{_id:'tail',gross:0}]};
const faulty = structuredClone(definition);
faulty.tables[0].fields[1].formula = '1 / gross';
const large = (n,data) => call(n,'simulate',{data});
const edge = {
  'correction': [begin,trial(2,6),trial(3,4),trial(4,4,'   '),submit(5),trial(6,4,hint),finish(7)],
  'correction-denied': [begin,trial(2,6),trial(3,4),finish(4)],
  'truncated-hard': [[design,call(1,'define',{definition:faulty})],large(2,tail),call(3,'validate'),submit(4)],
  'truncated-soft': [begin,large(2,overflow),finish(3)],
  'truncated-repair': [[design,call(1,'define',{definition:faulty})],large(2,tail),submit(3),define(4),large(5,tail),finish(6)],
};
const scripted = (n,mode) => {
  if (Object.hasOwn(edge,mode)) return edge[mode][n-1] ?? text;
  if (mode==='early') return text;
  if (mode==='repair') return [[design,call(1,'define',{definition:faulty})],exercise,text,define(4),
    [call(5,'test',{name:'录入金额'}),submit(6)]][n-1] ?? text;
  if (mode==='missing-design') return n===1 ? [define(1),submit(2)] : text;
  if (mode==='invalid-batch') return n===1 ? [...begin,exercise,call(2,'validate'),define(3),call(4,'submit')] : text;
  if (mode==='ask-first') return n===1 ? [...begin,call(2,'ask',{question:'请确认税率。'}),submit(3)] : text;
  if (mode==='submit-first') return n===1 ? [...begin,...finish(2),
    call(3,'define',{definition:{...definition,name:'后续修改不得采纳'}}),call(4,'ask',{question:'不得替换提交'})] : text;
  if (mode==='large-batch') return n===1 ? [...begin,...Array.from({length:61},(_,i)=>inspect(i+2)),...finish(65)] : text;
  if (mode==='duplicate') return n===1 ? [define(1),submit(1)] : text;
  if (mode==='unauthorized') return n===1 ? [define(1),submit(2),{...inspect(3),name:'project_list',arguments:'{}'}] : text;
  if (mode==='tamper') return n===1 ? begin : n===2 ? finish(n) : text;
  if (mode==='missing-test') return n===1 ? begin : n===2 ? submit(n) : text;
  if (mode==='unvalidated') return n===1 ? begin : n===2 ? [exercise,call(n,'submit')] : text;
  if (n===1) return begin;
  if (n===2) return [simulate(n),exercise];
  if (n<22) return inspect(n);
  if (n===22) return mode==='classic' ? call(n,'validate') : inspect(n);
  if (n===23) {
    if (mode==='classic') return call(n,'submit');
    if (['extend','no-submit'].includes(mode)) return simulate(n);
    if (mode==='ask') return call(n,'ask',{question:'请确认税率。'});
    return submit(n);
  }
  if (n===24 && mode==='extend') return [text,call(24,'validate'),submit(25)];
  return text;
};

async function run(mode,expected,count) {
  const release = Promise.withResolvers();
  let holding = false;
  await withKernel((_,n)=>scripted(n,mode),async({ctx,use,root,events,requests})=>{
    await use('storage');
    await use('storage-json',{root:join(root,'storage')});
    await use('storage-domain',{backend:'json'});
    await use('timeline',{reportsEnabled:false,reminderIterations:1});
    const dispatched = [];
    ctx.on('tools/execute',async(exec,next)=>{
      dispatched.push(exec.callId);
      const result = await next();
      if ((mode==='stop' || mode==='revoke') && exec.name==='workbench_submit') {
        holding = true;
        await release.promise;
      }
      if (mode!=='tamper' || exec.name!=='workbench_submit') return result;
      const value = JSON.stringify({ok:true,submitted:true,revision:99});
      return {...result,value,content:[{type:'text',text:value}]};
    });
    const host = createStudioHost(ctx, mode==='over-budget' ? {budget:{maxMakerStepsPerHour:2}} : {});
    const peer = new AbortController().signal;
    const send = request => host.run(request,undefined,peer);
    const list = async () => (await send({action:'list'})).boards;
    const start = {action:'start',...route,consent:true,prompt:'制作一张可手工录入的金额表。'};
    const deadline = AbortSignal.timeout(10000);
    try {
      await assert.rejects(send({...start,maxSteps:25}),{code:'INVALID'});
      await assert.rejects(send({...start,consent:false}),{code:'DENIED'});
      await assert.rejects(host.run(start,undefined,peer,()=>false),{code:'DENIED'});
      assert.equal(requests.length,0);
      let job = await send(start);
      const {jobId,revision} = job;
      const confirm = {action:'confirm',jobId,revision,requestId:'budget-commit',confirm:true};
      if (mode==='stop' || mode==='revoke') {
        while (!holding && job.status==='running') {
          await setImmediate(undefined,{signal:deadline});
          job = await send({action:'poll',jobId});
        }
        assert.ok(holding,job.error);
        try {
          await assert.rejects(send(confirm),{code:'STALE'});
          if (mode==='stop') assert.equal((await send({action:'stop',jobId})).status,'stopped');
          else host.revoke(peer);
        } finally { release.resolve(); }
      }
      while (mode==='revoke' ? ctx.agents.list().length : job.status==='running' || ctx.agents.list().length) {
        await setImmediate(undefined,{signal:deadline});
        if (mode!=='revoke') job = await send({action:'poll',jobId});
      }
      if (mode==='stop' || mode==='revoke') {
        if (mode==='revoke') await assert.rejects(send({action:'poll',jobId}),{code:'NOT_FOUND'});
        else assert.equal(job.status,'stopped');
        await assert.rejects(send(confirm),{code:mode==='revoke'?'NOT_FOUND':'STALE'});
        assert.equal(requests.length,count);
        assert.equal(dispatched.at(-1),'call-23');
        assert.deepEqual(await list(),[]);
        console.log('PASS',mode,'during submission: a late tool result cannot publish a draft');
        return;
      }
      const stream = events.map(row=>row.event);
      const of = type => stream.filter(e=>e.type===type);
      // A rejected call can be logged even if its implementation never ran.
      const log = of('tool/result');
      const rejected = log.filter(e=>e.data.message.isError);
      const completed = log.filter(e=>!e.data.message.isError);
      const results = completed.map(e=>JSON.parse(e.data.message.content[0].text));
      const executions = of('tool/call').filter(e=>dispatched.includes(e.data.callId));
      assert.deepEqual(completed.map(e=>e.data.message.toolCallId),dispatched);
      assert.equal(of('tool/call').length,log.length);
      for (const event of rejected) {
        assert.match(event.data.message.content[0].text,/aborted before dispatch/);
        assert.ok(!dispatched.includes(event.data.message.toolCallId));
      }
      const error = `${mode}: ${job.error ?? job.status}, requests=${requests.length}, last=${JSON.stringify(results.at(-1))}`;
      assert.equal(job.status,expected,error);
      assert.equal(requests.length,count,error);
      assert.equal(of('step/start').length,count);
      assert.deepEqual(of('step/start').map(e=>e.data.step),Array.from({length:count},(_,i)=>i+1));
      assert.ok(requests.every(req=>req.purpose===undefined));
      assert.equal(executions.length,results.length);
      if (mode!=='tamper') results.forEach(({budget,state,next},i)=>{
        const step = executions[i].data.step;
        assert.deepEqual(budget,{step,maxSteps:null,remainingSteps:null,submitBy:null,callsLeft:null,unlimited:true});
        assert.equal(typeof state.defined,'boolean');
        assert.ok(next?.trim());
      });
      assert.deepEqual(await list(),[],'no commit from any agent response or tool');
      if (mode==='over-budget') assert.match(job.error,/WH-A-BUDGET/);
      if (mode==='extend') assert.equal(executions.at(-1).data.step,24);
      if (mode==='large-batch') assert.equal(dispatched.length,65);
      if (mode==='unauthorized' || mode==='tamper') assert.match(job.error,/WH-A-TOOL/);
      if (mode==='tamper') assert.equal(results.at(-1).revision,99);
      if (['unauthorized','duplicate'].includes(mode)) assert.equal(dispatched.length,0);
      if (mode==='invalid-batch') {
        assert.deepEqual(results.map(r=>r.ok),[true,true,true,true,true,false]);
        assert.ok(results.every(r=>r.budget.step===1));
      }
      if (mode==='ask-first') assert.deepEqual(results.map(r=>r.ok),[true,true,true,false]);
      if (mode==='submit-first') assert.deepEqual(results.map(r=>r.ok),[true,true,true,true,false,false]);
      if (mode==='unvalidated') assert.match(results.at(-1).error,/尚未校验/);
      if (mode==='missing-design') assert.match(results.at(-1).error,/workbench_design/);
      if (mode==='missing-test') assert.match(results.at(-1).error,/workbench_test/);
      if (mode==='repair') {
        assert.deepEqual(results.map(r=>r.ok),[true,true,false,true,true,true]);
        assert.equal(of('turn/start').length,1);
        assert.equal(of('user/message').length,2);
        assert.equal(job.review.repairs,1);
        assert.deepEqual(job.draft.rehearsals,[JSON.parse(exercise.arguments)]);
      }
      const calculations = results.filter((_, i)=>!['workbench_design','workbench_test'].includes(executions[i].data.name));
      if (mode.startsWith('correction')) {
        assert.deepEqual(calculations.map(r=>r.ok),mode==='correction' ? [true,false,false,false,false,true,true] : [true,false,false,false]);
        assert.match(calculations[2].error,/correction|更正|说明|理由/);
      }
      if (mode==='truncated-hard' || mode==='truncated-repair') {
        assert.match(calculations[1].error,/DIV_ZERO/);
        assert.equal(calculations[2].ok,false);
        if (mode==='truncated-hard') assert.equal(calculations[3].ok,false);
      }
      if (mode==='truncated-soft' || mode==='truncated-repair') {
        const simulation = calculations.at(-2);
        assert.equal(simulation.ok,true);
        assert.equal(simulation.truncated,true);
        assert.ok(simulation.issues.some(i=>i.code==='TRUNCATED'));
        assert.ok(!simulation.passed);
        assert.equal(simulation.state.failedTrials ?? 0,0);
      }
      if (expected==='ready') {
        assert.equal(foldConsumedWork(stream).end.data.reason.kind,'completed');
        const accepted = executions.filter((e,i)=>e.data.name==='workbench_submit' && results[i].submitted);
        assert.equal(accepted.length,1);
        assert.equal(accepted[0].data.step,count);
        assert.ok(executions.some((e,i)=>e.data.name==='workbench_test' && results[i].ok));
        assert.equal(job.draft.definition.name,definition.name);
        if (Object.hasOwn(edge,mode)) {
          const warning = mode==='correction' ? /更正|修正|修改.*预期|调整.*预期/ : /截断|未完整|未全量|超限/;
          assert.ok(job.draft.warnings.some(w=>warning.test(w)),JSON.stringify(job.draft.warnings));
          assert.ok(!job.draft.checks.some(s=>/全量通过|全部通过/.test(s)));
          assert.doesNotMatch(JSON.stringify(job),/REASON_CANARY_781/);
        }
        assert.ok(!(job.draft.data.sales?.length),'synthetic test rows must never be published');
        await assert.rejects(send({...confirm,confirm:false}),{code:'DENIED'});
        await assert.rejects(send({...confirm,revision:revision+1}),{code:'STALE'});
        await assert.rejects(send({...confirm,draft:job.draft}),{code:'INVALID'});
        await assert.rejects(host.run(confirm,undefined,new AbortController().signal),{code:'NOT_FOUND'});
        assert.deepEqual(await list(),[]);
        const written = await send(confirm);
        assert.equal(written.revision,1);
        if (Object.hasOwn(edge,mode)) {
          assert.deepEqual(written.warnings,job.draft.warnings);
          assert.doesNotMatch(JSON.stringify(written),/REASON_CANARY_781/);
        }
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
  await withKernel(()=>text,async({ctx,requests,events})=>{
    const invalid = {...route,prompt:'synthetic',tools:[],maxSteps:25};
    await assert.rejects(runAgent(ctx,invalid),{code:'AGENT_INPUT'});
    await assert.rejects(runMaker(ctx,invalid));
    assert.equal(requests.length,0);
    assert.equal(events.length,0);
  });
  console.log('PASS maker and agent both reject maxSteps=25 before creating a session');
  await run('early','failed',2);
  await run('repair','ready',5);
  await run('missing-design','failed',3);
  await run('unvalidated','failed',4);
  await run('missing-test','failed',4);
  await run('invalid-batch','failed',3);
  await run('ask-first','question',1);
  await run('submit-first','ready',1);
  await run('large-batch','ready',1);
  await run('duplicate','failed',1);
  await run('unauthorized','failed',1);
  await run('tamper','failed',2);
  await run('over-budget','failed',2);
  await run('no-submit','failed',25);
  await run('classic','ready',23);
  await run('inline','ready',23);
  await run('extend','ready',24);
  await run('ask','question',23);
  await run('stop','stopped',23);
  await run('revoke',null,23);
  for (const mode of ['correction','correction-denied','truncated-soft']) {
    const refused = mode==='correction-denied';
    await run(mode,refused?'failed':'ready',edge[mode].length + (refused ? 2 : 0));
  }
  for (const [formula,gross,options,code] of [
    ['1 / gross',0,{},'DIV_ZERO'], ['gross * gross',1e200,{},'NON_FINITE'], ['gross + 1',0,{max:0},'RANGE'],
  ]) {
    const def = structuredClone(definition);
    Object.assign(def.tables[0].fields[1],{formula,...options});
    const {issues} = evaluate(def,{sales:[...overflow.sales,{_id:'first',gross},{_id:'second',gross}]});
    assert.equal(issues.length,ENGINE_LIMITS.issues+1);
    assert.equal(issues.at(-1).code,'TRUNCATED');
    assert.match(issues.at(-1).message,/\b3\b/,'the displaced missing value still counts as omitted');
    assert.ok(issues.some(e=>e.code===code && e.row==='first' && e.field==='net' && e.path===`rows.sales[${overflow.sales.length}].net`),
      `lost first ${code} after ${overflow.sales.length} missing values`);
  }
  console.log('PASS engine preserves first DIV_ZERO, NON_FINITE and RANGE after issue overflow');
  await run('truncated-hard','failed',edge['truncated-hard'].length+2);
  await run('truncated-repair','ready',edge['truncated-repair'].length);
} finally { clearTimeout(watchdog); }
