// Installed SDK + real Maker and Agent. The only model is the in-memory
// adapter; all examples here are synthetic, including the bound CSV.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withKernel, route } from './kernel.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';

const call = (name,args={}) => ({name:`workbench_${name}`,args});
function define(formula='gross - 1',options={}) {
  return call('define',{definition:{version:3,name:'复测',tables:[{key:'sales',label:'明细',fields:[
    {key:'gross',label:'原值',type:'number'},{key:'net',type:'number',label:'结果',formula,...options},
  ]}],views:[{key:'sheet',title:'明细',kind:'table',table:'sales'}]}});
}
const expect = (value,field='net',id='r') => [{table:'sales',id,field,value}];
const trial = (value,gross=5,field='net',id='r') => call('simulate',{
  data:{sales:[{_id:'r',gross}]},expect:expect(value,field,id),
});
const submit = call('submit',{validate:true});
const ask = call('ask',{question:'请核对原预期。'});
const bind = {name:'data_bind',args:{table:'sales',fields:{gross:'原值'}}};
const inspect = {name:'data_inspect',args:{path:'sales.csv'}};
const compare = value => call('compare',{expect:expect(value,'net','1')});
const sameCell = value => call('simulate',{data:{sales:[{_id:'1',gross:5}]},expect:expect(value,'net','1')});

async function check(label,steps,expected,kind='draft',verify=()=>{}) {
  const bound = steps.includes(bind);
  await withKernel(({messages},n)=>{
    const action = steps[n-1];
    if (!action) return {type:'text',text:'本轮结束。'};
    let args = action.args;
    if (action===bind) {
      const token = messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text)).find(r=>r.receipt);
      args = {...args,receipt:token?.receipt};
    }
    return {type:'tool-call',name:action.name,id:`recheck-${n}`,arguments:JSON.stringify(args)};
  },async({ctx,root,events,requests})=>{
    let source;
    if (bound) {
      const project = join(root,'fixture');
      await mkdir(project);
      await writeFile(join(project,'sales.csv'),'原值\n5\n',{flag:'wx'});
      source = await openSources({root:project});
    }
    try {
      const maker = runMaker(ctx,{...route,prompt:'制作一个可复测的金额表。',source});
      const result = await maker.catch(error=>({kind:error.code}));
      const bodies = events.filter(e=>e.event.type==='tool/result').map(e=>JSON.parse(e.event.data.message.content[0].text));
      const trace = `${label}: ${result.kind} ${JSON.stringify(bodies.map(r=>r.error||r.ok))}`;
      assert.equal(requests.length,steps.length+1,trace);
      assert.equal(ctx.agents.list().length,0);
      assert.deepEqual(bodies.map(r=>Number(r.ok)).join(''),expected,trace);
      assert.equal(result.kind,kind,trace);
      if (kind==='draft') {
        assert.equal(bodies.at(-1).submitted,true,trace);
        assert.equal(result.draft.data.sales?.length??0,Number(bound));
      }
      verify(bodies,result);
      console.log(`PASS ${label}: ${expected} → ${kind}`);
    } finally {source?.revoke();}
  });
}

await check('malformed id does not poison a corrected test',
  [define(),trial(4,5,'net','wrong-id'),trial(4),submit],'1011');
const malformed = [null,false,0,'',[],{}].map(expect=>call('simulate',{data:{sales:[{_id:'r',gross:0}]},expect}));
await check('omitting expect is permitted; explicit invalid expect must fail before ledger updates',
  [define('5 / gross'),...malformed,call('simulate',{data:{sales:[{_id:'r',gross:5}]}}),submit],'100000011','draft',
  r=>assert.ok(r.slice(1,7).every(result=>!result.state.failedTrials && !result.error.includes('DIV_ZERO'))));
await check('missing value is a warning, not a computation error',
  [define(),trial(null,null),submit],'111','draft',r=>assert.equal(r[1].issues[0].code,'MISSING'));
await check('wrong expectation, unrelated fixture, submit refused, ask allowed',
  [define(),trial(6),trial(9,10),submit,ask],'10101','question');
await check('same fixture and target recover after formula repair',
  [define(),trial(6),submit,define('gross + 1'),trial(6),submit],'100111');
await check('retired field cannot lock the task forever',
  [define(),trial(6),define('gross + 1',{key:'fixed'}),trial(6,5,'fixed'),submit],'10111','draft',
  (_,result)=>assert.ok(result.draft.warnings.some(w=>/移除|替代/.test(w))));
const duplicates = trial(9);
duplicates.args.expect.push(...expect(4));
await check('duplicate targets rejected without inventing an assertion failure',
  [define(),duplicates,trial(4),submit],'1011','draft',r=>assert.match(r[1].error,/重复/));
const corrected = trial(6);
corrected.args.data.sales[0] = {gross:5,_id:'r'};
await check('plain submit cannot reuse validation after a failed assertion; object order is irrelevant on retest',
  [define(),call('validate'),trial(6),call('submit'),define('gross + 1'),corrected,submit],'1100111');
const mixed = trial(4);
mixed.args.expect.push(...expect(20,'gross'));
await check('success for another target in the same scene cannot erase the actual mismatch',
  [define(),mixed,trial(4),submit,ask],'10101','question');
await check('real comparison not cleared by successful simulation of the same cell',
  [inspect,define(),bind,compare(6),sameCell(4),submit,define('gross + 1'),compare(6),submit],'111010111');
await check('simulation not cleared by successful real comparison',
  [inspect,define(),bind,sameCell(6),compare(4),submit,define('gross + 1'),sameCell(6),submit],'111010111');
await check('bound divide by zero blocks compare, validation and submission until repair',
  [inspect,define('gross / 0'),bind,compare(null),call('validate'),submit,define(),compare(4),submit],'111000111','draft',
  r=>{
    for (const entry of r.slice(3,6)) assert.match(entry.error,/DIV_ZERO/);
    assert.equal(r[7].passed,1);
  });
await check('bound zero repaired and original expectation verified',
  [inspect,define('gross / 0'),bind,compare(4),define(),compare(4),submit],'1110111','draft',
  r=>assert.equal(r[5].passed,1));
await check('number and string expectations are not interchangeable',
  [inspect,define(),bind,compare('4'),submit,ask],'111001','question');
const correction = 'CORRECTION_TOKEN_1333 原预期把减一写成了加一。';
const revise = (action,reason=correction) => ({...action,args:{...action.args,correction:reason}});
for (const real of [true,false]) {
  const start = real ? [inspect,define(),bind] : [define()];
  const test = real ? compare : trial;
  const prefix = [...start,test(6),define('gross / 0'),test(6),define(),test(4),submit];
  const bits = '1'.repeat(start.length)+'010100';
  const label = real ? 'mapped data' : 'synthetic data';
  await check(`${label}: hard error cannot erase earlier valid mismatch or justify changing its expectation`,
    [...prefix,ask],bits+'1','question',r=>{
      assert.match(r.at(-5).error,/DIV_ZERO/);
      assert.match(r.at(-3).error,/correction/);
      assert.equal(r.at(-2).ok,false);
    });
  await check(`${label}: explicit correction still works after intervening hard error`,
    [...prefix,revise(test(4)),submit],bits+'11','draft',(r,result)=>{
      assert.equal(r.at(-2).passed,1);
      assert.ok(result.draft.warnings.some(w=>w.includes('更正')));
      assert.doesNotMatch(JSON.stringify(result),/CORRECTION_TOKEN_1333/);
    });
}
await check('only explicit correction clears a changed real expectation and the draft does not echo the reason',
  [inspect,define(),bind,compare(6),compare(4),revise(compare(4),'  '),submit,revise(compare(4)),submit],'111000011','draft',
  (r,result)=>{
    assert.match(r[4].error,/correction/);
    assert.ok(result.draft.warnings.some(w=>w.includes('更正')));
    assert.doesNotMatch(JSON.stringify([r,result]),/CORRECTION_TOKEN_1333/);
  });
await check('a correction is not an override of a second failed assertion',
  [define(),trial(6),revise(trial(7)),submit,trial(4),submit,ask],'1000001','question');
await check('correction on a different fixture cannot clear the original failure',
  [define(),trial(6),revise(trial(5,6)),submit,ask],'10101','question');
await check('reason alone cannot claim success without expectations',
  [define(),trial(6),revise(call('simulate',{data:{sales:[{_id:'r',gross:5}]}})),submit,ask],'10001','question');
for (const [code,invalid,gross,fixed,value] of [
  ['DIV_ZERO',define('gross / 0'),5,define(),4],
  ['NON_FINITE',define('gross * gross'),1e200,define('gross / gross'),1],
  ['RANGE',define('gross - 1',{max:3}),5,define(),4],
]) {
  await check(`${code} in synthetic run must not disappear on empty-table validation`,
    [invalid,trial(value,gross),submit,fixed,trial(value,gross),submit],'100111','draft',
    r=>assert.match(r[1].error,new RegExp(code)));
}

// A sandbox has no production rows. Re-validating the empty production table
// cannot prove that the second broken formula in the same scenario is sound.
const dual = define('gross / 0');
dual.args.definition.tables[0].fields.push({key:'second',type:'number',label:'第二结果',formula:'gross / 0'});
const remaining = define('gross / 0',{key:'second'});
const repaired = define('gross - 1',{key:'second'});
const verifySecond = trial(4,5,'second');
// Run both regressions even when one fails, without altering earlier cases.
const regressions = [];
async function regression(...args) {
  try { await check(...args); }
  catch (err) { regressions.push(err); }
}
await regression('removing the first of two hard faults must leave the second blocking submission',
  [dual,verifySecond,remaining,submit,ask],'10101','question',r=>{
    assert.match(r[1].error,/DIV_ZERO/);
    assert.ok(r[3].state.failedTrials>0);
    assert.equal(r[3].submitted,undefined);
  });
await regression('after removing the first fault, repair and retest the surviving field in the original scene',
  [dual,verifySecond,remaining,call('validate'),verifySecond,repaired,verifySecond,submit],'10100111','draft',(r,result)=>{
    assert.match(r[4].error,/DIV_ZERO/);
    assert.equal(r[6].passed,1);
    assert.equal(r[6].state.failedTrials??0,0);
    assert.equal(result.draft.definition.tables[0].fields.at(-1).formula,'gross - 1');
  });

// An action formula can throw from applyAction before an evaluation result
// and its issue list reach the maker. It must still block both submission paths.
function withCut(formula) {
  const spec = define();
  delete spec.args.definition.tables[0].fields[1].formula;
  spec.args.definition.actions = [{key:'cut',label:'结算',table:'sales',effects:[{type:'set',field:'net',formula}]}];
  return spec;
}
const cut = call('simulate',{data:{sales:[{_id:'r',gross:0,net:1}]},actions:[{type:'run',key:'cut',id:'r'}],expect:expect(5)});
const brokenAction = withCut('5 / gross');
const fixedAction = withCut('5 / (gross + 1)');
for (const strategy of [call('submit'),submit]) {
  await regression(`action division by zero blocks ${strategy.args.validate ? 'inline' : 'previously validated'} submission`,
    [brokenAction,call('validate'),cut,strategy,ask],'11001','question',r=>{
      assert.match(r[2].error,/DIV_ZERO/);
      assert.ok(r[2].state.failedTrials>0);
      assert.equal(r[3].submitted,undefined);
    });
}
await regression('fix the action formula and rerun the same action and input before submitting',
  [brokenAction,call('validate'),cut,submit,fixedAction,cut,submit],'1100111','draft',(r,result)=>{
    assert.equal(r[5].passed,1);
    assert.equal(r[5].state.failedTrials??0,0);
    assert.equal(result.draft.definition.actions[0].effects[0].formula,'5 / (gross + 1)');
  });
// A thrown first effect prevents later effects from running. Removing only
// that effect must not mark the untested rest of the action as safe.
const twoEffects = withCut('5 / gross');
twoEffects.args.definition.tables[0].fields.push({key:'second',type:'number',label:'第二结果'});
twoEffects.args.definition.actions[0].effects.push({type:'set',field:'second',formula:'5 / gross'});
const oneEffect = structuredClone(twoEffects);
oneEffect.args.definition.actions[0].effects.shift();
const safeEffect = structuredClone(oneEffect);
safeEffect.args.definition.actions[0].effects[0].formula = '5 / (gross + 1)';
const runBoth = call('simulate',{data:{sales:[{_id:'r',gross:0,net:1,second:1}]},
  actions:[{type:'run',key:'cut',id:'r'}],expect:expect(5,'second')});
await regression('deleting a throwing effect cannot clear an untested sibling in the same action',
  [twoEffects,runBoth,oneEffect,submit,runBoth,safeEffect,runBoth,submit],'10100111','draft',r=>{
    assert.match(r[1].error,/DIV_ZERO/);
    assert.match(r[4].error,/DIV_ZERO/);
    assert.equal(r[6].passed,1);
  });
const noFormula = define();
noFormula.args.definition.tables[0].fields.splice(1);
await regression('restoring deleted failing fields revives the requirement to retest',
  [dual,verifySecond,noFormula,dual,submit,ask],'101101','question',r=>{
    assert.match(r[1].error,/DIV_ZERO/);
    assert.equal(r[4].submitted,undefined);
  });
// The first column alone fills the display page. No displayed diagnostic
// mentions the second one; the maker must use the engine's complete summary.
const {ENGINE_LIMITS,evaluate} = await import('../../src/dshome/platform/studio/engine/index.mjs');
const crowded = call('simulate',{data:{sales:Array.from({length:ENGINE_LIMITS.issues+1},(_,i)=>({_id:`r${i}`,gross:5}))},
  expect:expect(4,'second','r0')});
const page = evaluate(dual.args.definition,crowded.args.data);
assert.equal(page.issues.at(-1).code,'TRUNCATED');
assert.ok(!page.issues.some(i=>i.field==='second'));
assert.deepEqual(page.hardFaults.map(e=>e.field).sort(),['net','second']);
await regression('hidden second formula beyond display cap blocks submit until original large fixture is sound',
  [dual,crowded,remaining,submit,repaired,crowded,submit],'1010111','draft',r=>{
    assert.equal(r[1].state.failedTrials,2);
    assert.equal(r[3].state.failedTrials,1);
    assert.equal(r[5].passed,1);
    assert.equal(r[5].state.failedTrials??0,0);
  });
const outOfRange = withCut('gross + 6');
outOfRange.args.definition.tables[0].fields[1].max = 5;
const withinRange = structuredClone(outOfRange);
withinRange.args.definition.actions[0].effects[0].formula = 'gross + 5';
await regression('a numeric action above the field maximum blocks both submit paths until rerun at the limit',
  [outOfRange,call('validate'),cut,call('submit'),submit,withinRange,cut,submit],'11000111','draft',r=>{
    assert.match(r[2].error,/RANGE/);
    assert.ok(r[2].state.failedTrials>0);
    assert.equal(r[6].passed,1);
    assert.equal(r[6].state.failedTrials??0,0);
  });
if (regressions.length) throw new AggregateError(regressions,'SDK hard-fault regressions');
