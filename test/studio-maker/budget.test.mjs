import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runMaker} from '../../src/dshome/platform/studio/maker/index.mjs';
import {openSources} from '../../src/dshome/platform/studio/sources/index.mjs';

const design = (formula='x*2') => ({version:3,name:'试算',tables:[{key:'points',label:'点',fields:[
  {key:'x',type:'number',label:'输入'}, {key:'y',type:'number',label:'输出',formula},
]}],views:[{key:'plot',kind:'chart',table:'points',title:'对比',x:'x',series:[{field:'y'}]}]});
const fixture = {points:[{_id:'p',x:3}]};
const expect = [{table:'points',id:'p',field:'y',value:6}];
const submit = 'workbench_submit';
const strict = {validate:true};
const project = () => openSources({root:fileURLToPath(new URL('./fixture',import.meta.url))});

// Only the transport is scripted. Use real JSON round trips and the actual
// registered tool shapes, handlers, source receipts and v3 expression engine.
function turn(script,opts={}) {
  return runMaker({}, {prompt:'帮我看变化',provider:'fixture',model:'offline',...opts,
    async runAgent(_,{tools,prompt,maxSteps,onProgress}) {
      const byName = new Map(tools.map(t=>[t.name,t]));
      const wire = value=>JSON.parse(JSON.stringify(value));
      let previous = 0;
      async function call(step,name,args={},ok=true) {
        const budget = {step,maxSteps,remainingSteps:maxSteps-step};
        if (previous !== step) onProgress({type:'step',...budget});
        previous = step;
        const result = wire(await byName.get(name).execute(wire(args),undefined,Object.freeze(budget)));
        assert.equal(result.ok,ok,`${name}: ${JSON.stringify(result)}`);
        assert.equal(result.budget.step,step);
        assert.equal(result.budget.remainingSteps,maxSteps-step);
        assert.equal(result.budget.submitBy,maxSteps-1);
        assert.ok(result.next);
        return result;
      }
      await script(call,prompt,wire(tools));
      return '这是文字，不代表已提交。';
    },
  });
}

test('real steps, not calls: multiple actions in one step, explicit deadline and one-shot delivery',async()=>{
  const result = await turn(async(call,prompt,tools)=>{
    assert.match(prompt,/第 23 步/);
    assert.match(prompt,/自主/);
    assert.equal(tools.length,10);
    assert.equal(tools.find(t=>t.name===submit).parameters.properties.validate.type,'boolean');
    const guide = await call(1,'workbench_inspect');
    assert.match(guide.text,/formula/);
    const built = await call(1,'workbench_define',{definition:design()});
    assert.equal(built.budget.callsLeft,62);
    const sim = await call(22,'workbench_simulate',{data:fixture,expect});
    assert.equal(sim.state.simulated,1);
    assert.match(sim.next,/最后.*workbench_submit/);
    const terminal = await call(23,submit,strict);
    assert.equal(terminal.submitted,true);
    assert.equal(terminal.validated,true);
    assert.match(terminal.next,/文字/);
  });
  assert.equal(result.kind,'draft');
  assert.deepEqual(result.draft.data,{});
  assert.match(result.draft.checks.join(' '),/模拟断言/);
});

test('diagnose bad grammar, fix design, diagnose an assertion and recover before classic submit',async()=>{
  const result = await turn(async call=>{
    const syntax = await call(1,'workbench_define',{definition:design('x+(')},false);
    assert.match(syntax.error,/formula|字符/);
    assert.match(syntax.next,/workbench_define/);
    await call(2,'workbench_define',{definition:design('x+2')});
    const failed = await call(3,'workbench_simulate',{data:fixture,expect},false);
    assert.match(failed.error,/5/);
    assert.equal(failed.state.simulated,0);
    await call(4,'workbench_patch',{changes:[{op:'replace',path:'/tables/0/fields/1/formula',value:'x*2'}]});
    const ok = await call(5,'workbench_simulate',{data:fixture,expect});
    assert.equal(ok.passed,1);
    const validated = await call(6,'workbench_validate');
    assert.equal(validated.validated,true);
    assert.match(validated.next,/workbench_submit/);
    await call(7,submit);
  });
  assert.equal(result.draft.definition.tables[0].fields[1].formula,'x*2');
});

test('failed trial, stale revision, opt-out, and clarification cannot masquerade as a submission',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design()});
    await call(2,'workbench_validate');
    await call(3,'workbench_patch',{changes:[{op:'replace',path:'/tables/0/fields/1/formula',value:'x+1'}]});
    await call(4,submit,{},false);
    await call(5,submit,{validate:false},false);
    await call(6,'workbench_simulate',{data:fixture,expect},false);
    await call(7,submit,strict,false);
    const asked = await call(8,'workbench_ask',{question:'请确认计算规则。'});
    assert.doesNotMatch(asked.next,/已提交/);
    await call(8,submit,strict,false);
  });
  assert.deepEqual(result,{kind:'question',question:'请确认计算规则。'});
});

test('mapped runtime errors block both submission formats; a corrected formula can be submitted',async()=>{
  const source = await project();
  try {
    const result = await turn(async(call,prompt,tools)=>{
      assert.equal(tools.length,19);
      const {receipt} = await call(1,'data_inspect',{path:'orders.csv'});
      await call(2,'workbench_define',{definition:design('1/x')});
      await call(3,'data_bind',{table:'points',receipt,fields:{x:'单价'}});
      const invalid = await call(4,submit,strict,false);
      assert.match(invalid.error,/DIV_ZERO/);
      assert.equal(invalid.state.validated,false);
      await call(5,'workbench_validate',{},false);
      const compare = await call(5,'workbench_compare',{expect:[{table:'points',id:'1',field:'y',value:0.125}]},false);
      assert.match(compare.error,/DIV_ZERO/);
      await call(6,submit,{},false);
      await call(7,'workbench_patch',{changes:[{op:'replace',path:'/tables/0/fields/1/formula',value:'x*2'}]});
      const revised = [{table:'points',id:'1',field:'y',value:16}];
      await call(8,'workbench_compare',{expect:revised});
      await call(9,submit,strict);
    },{source});
    assert.equal(result.draft.data.points.length,2);
    assert.doesNotMatch(result.draft.warnings.join(' '),/更正/);
    assert.equal(result.draft.bindings.points.receipt.length>0,true);
  } finally { source.revoke(); }
});

test('a trial calculation fault survives blank or unrelated scenarios; rerun its original inputs after repair',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design('1/(x-3)')});
    const bad = await call(2,'workbench_simulate',{data:fixture},false);
    assert.match(bad.error,/沙盘 #1.*DIV_ZERO/);
    await call(3,'workbench_simulate',{});
    await call(4,'workbench_simulate',{data:{points:[{_id:'p',x:5}]}});
    const refusal = await call(5,submit,strict,false);
    assert.match(refusal.error,/#1.*points.y.*DIV_ZERO/);
    await call(6,'workbench_define',{definition:design()});
    await call(7,submit,strict,false);
    const retest = await call(8,'workbench_simulate',{data:{points:[{x:3,_id:'p'}]},expect});
    assert.equal(retest.scenario,1);
    await call(9,submit,strict);
  });
  assert.equal(result.kind,'draft');
});

test('different action or numeric input cannot clear a mismatch; a removed target is retired, not passed',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design('x+2')});
    await call(2,'workbench_simulate',{data:fixture,expect},false);
    await call(3,'workbench_simulate',{data:{points:[{_id:'p',x:4}]},expect});
    await call(4,'workbench_simulate',{data:fixture,actions:[{type:'edit',table:'points',field:'x',id:'p',value:4}],expect});
    const refused = await call(5,submit,strict,false);
    assert.match(refused.error,/#1.*points.y.*id=p/);
    const renamed = design();
    renamed.tables[0].fields[1].key = 'fixed';
    renamed.views[0].series[0].field = 'fixed';
    await call(6,'workbench_define',{definition:renamed});
    await call(7,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/移除/);
  assert.doesNotMatch(result.draft.checks.join(' '),/断言/);
});

test('invalid sample shape does not poison the revision; missing input is not fabricated or a hard error',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design('1/x')});
    for (const invalid of [null,false,0,'',[],{}]) {
      const bad = await call(1,'workbench_simulate',{data:{points:[{_id:'p',x:0}]},expect:invalid},false);
      assert.match(bad.error,/预期单元格/);
      assert.equal(bad.state.failedTrials,undefined);
    }
    await call(2,'workbench_simulate',{data:{points:[{x:0}]}},false);
    await call(2,'workbench_simulate',{data:fixture,expect:[{...expect[0],id:'missing'}]},false);
    const missing = await call(3,'workbench_simulate',{data:{points:[{_id:'p'}]}});
    assert.equal(missing.firstRows.points[0].y,null);
    assert.equal(missing.issues[0].code,'MISSING');
    await call(4,submit,strict);
  });
  assert.deepEqual(result.draft.data,{});
});

test('no implied submission at deadline, no tools on last step, no exceeding the call limit',async()=>{
  await assert.rejects(turn(async call=>{
    await call(1,'workbench_define',{definition:design()});
    const reply = await call(2,'workbench_validate');
    assert.match(reply.next,/未提交/);
  },{maxSteps:3}),{code:'INCOMPLETE'});
  await assert.rejects(turn(async call=>{
    await call(1,'workbench_define',{definition:design()});
    await call(24,submit,strict);
  }),{code:'AGENT_LIMIT'});
  await assert.rejects(turn(async call=>{
    for (let i=0;i<64;i++) await call(1,'workbench_inspect',{limit:1});
    await call(2,'workbench_ask',{question:'不应执行'});
  }),{code:'AGENT_LIMIT'});
  await assert.rejects(turn(async call=>{
    await call(1,'workbench_define',{definition:design()});
    await call(2,submit,strict);
    throw Error('driver stopped');
  }),/driver stopped/);
});

test('only the first successful terminal action wins; repeated tools cannot overwrite its state',async()=>{
  const result = await turn(async call=>{
    const forged = await call(1,'workbench_define',{definition:design(),budget:{step:20}},false);
    assert.equal(forged.state.defined,false);
    await call(1,'workbench_define',{definition:design()});
    const delivered = await call(2,submit,strict);
    assert.equal(delivered.submitted,true);
    await call(2,'workbench_ask',{question:'请勿覆盖'},false);
    await call(2,'workbench_define',{definition:design('x+99')},false);
    await call(2,submit,strict,false);
  });
  assert.equal(result.kind,'draft');
  assert.equal(result.draft.definition.tables[0].fields[1].formula,'x*2');
});

test('combined submit cannot bypass receipt verification; clarification remains a question',async()=>{
  const source = await project();
  const result = await turn(async call=>{
    const {receipt} = await call(1,'data_sample',{path:'orders.csv'});
    await call(2,'workbench_define',{definition:design()});
    await call(3,submit,strict,false);
    await call(4,'data_bind',{table:'points',receipt,fields:{x:'单价'}});
    source.revoke();
    const denied = await call(5,submit,strict,false);
    assert.equal(denied.submitted,undefined);
    const ask = await call(6,'workbench_ask',{question:'请重新授权来源。'});
    assert.equal(ask.asked,true);
    assert.equal(ask.submitted,undefined);
  },{source});
  assert.deepEqual(result,{kind:'question',question:'请重新授权来源。'});
});

test('changing an expectation requires an explicit reason and leaves a non-sensitive user warning',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design('x+2')});
    await call(2,'workbench_simulate',{data:fixture,expect},false);
    const replacement = [{...expect[0],value:5}];
    const silent = await call(3,'workbench_simulate',{data:fixture,expect:replacement},false);
    assert.match(silent.error,/correction/);
    await call(4,'workbench_simulate',{data:fixture,expect:replacement,correction:'  '},false);
    await call(5,submit,strict,false);
    const corrected = await call(6,'workbench_simulate',{data:fixture,expect:replacement,correction:'重新核对资料代号 SYNTHETIC_5252。'});
    assert.equal(corrected.passed,1);
    await call(7,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/更正/);
  assert.doesNotMatch(JSON.stringify(result.draft),/SYNTHETIC_5252/);
});

test('rejected expectation changes block submission until the original target is rechecked',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design()});
    await call(2,'workbench_simulate',{data:fixture,expect});
    await call(3,'workbench_validate');
    await call(4,'workbench_simulate',{data:fixture,expect:[{...expect[0],value:7}]},false);
    await call(5,submit,{},false);
    await call(6,submit,strict,false);
    await call(7,'workbench_simulate',{data:fixture,expect});
    await call(8,submit,strict);
  });
  assert.doesNotMatch(result.draft.warnings.join(' '),/更正/);
});

test('truncated missing diagnostics retain a later hard fault, then permit same-scenario repair with a warning',async()=>{
  const samples = {points:Array.from({length:2002},(_,i)=>({_id:`private-${i}`,x:i === 2001 ? 0 : null}))};
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:design('1/x')});
    const bad = await call(2,'workbench_simulate',{data:samples},false);
    assert.match(bad.error,/DIV_ZERO/);
    await call(3,submit,strict,false);
    await call(4,'workbench_define',{definition:design('x-1')});
    const retest = await call(5,'workbench_simulate',{data:samples});
    assert.equal(retest.truncated,true);
    assert.equal(retest.issues.at(-1).code,'TRUNCATED');
    assert.equal(retest.state.failedTrials,undefined);
    await call(6,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/截断/);
  assert.doesNotMatch(JSON.stringify(result.draft),/private-/);
  assert.doesNotMatch(result.draft.checks.join(' '),/全量|模拟断言/);
});

function multiFault(first=true,second='6/gross') {
  const fields = [{key:'gross',label:'原值',type:'number'}];
  if (first) fields.push({key:'first',label:'一',type:'number',formula:'5/gross'});
  if (second) fields.push({key:'second',label:'二',type:'number',formula:second});
  return {version:3,name:'计算',tables:[{key:'sales',label:'输入',fields}],
    views:[{key:'results',kind:'table',table:'sales',title:'结果'}]};
}
const faultSample = (n=1) => ({sales:Array.from({length:n},(_,i)=>({_id:`test-private-${i}`,gross:i===n-1 ? 0 : null}))});
for (const n of [1,2001]) {
  test(`deleting one hard fault cannot hide a second in the same ${n}-row scenario`,async()=>{
    const data = faultSample(n);
    const result = await turn(async call=>{
      await call(1,'workbench_define',{definition:multiFault()});
      const first = await call(2,'workbench_simulate',{data},false);
      assert.match(first.error,/DIV_ZERO.*first/);
      await call(3,'workbench_patch',{changes:[{op:'remove',path:'/tables/0/fields/1'}]});
      await call(4,'workbench_simulate',{data:{sales:[{_id:'other',gross:3}]}});
      const blocked = await call(5,submit,strict,false);
      assert.match(blocked.error,/second.*DIV_ZERO/);
      assert.doesNotMatch(blocked.error,/test-private/);
      await call(6,'workbench_validate',{},false);
      await call(7,'workbench_define',{definition:multiFault(false,'gross+6')});
      await call(8,submit,strict,false);
      await call(9,'workbench_simulate',{data});
      await call(10,submit,strict);
    });
    assert.equal(result.kind,'draft');
    assert.doesNotMatch(JSON.stringify(result),/test-private/);
  });
}

test('removing all bad targets retires the scenario with a warning and no credited assertions',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:multiFault()});
    await call(2,'workbench_simulate',{data:faultSample(2001)},false);
    await call(3,'workbench_define',{definition:multiFault(false,null)});
    await call(4,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/移除/);
  assert.doesNotMatch(result.draft.checks.join(' '),/模拟断言/);
});

function withCommand(formula,max) {
  const def = multiFault(false,null);
  def.tables[0].fields.push({key:'net',label:'结果',type:'number',...(max ? {max} : {})});
  def.actions = [{key:'cut',label:'算',table:'sales',effects:[{type:'set',field:'net',formula}]}];
  return def;
}
for (const [formula,gross,max,code] of [['5/gross',0,null,'DIV_ZERO'],['gross*gross',1e300,null,'NON_FINITE'],['gross+1',4,2,'RANGE']]) {
  test(`valid run action ${code} blocks both submission forms until same-scene repair`,async()=>{
    const input = {data:{sales:[{_id:'r',gross,net:1}]},actions:[{type:'run',key:'cut',id:'r'}]};
    const result = await turn(async call=>{
      await call(1,'workbench_define',{definition:withCommand(formula,max)});
      await call(2,'workbench_validate');
      const bad = await call(3,'workbench_simulate',input,false);
      assert.match(bad.error,new RegExp(`${code}.*cut.net`));
      assert.equal(bad.state.validated,false);
      await call(4,submit,{},false);
      await call(5,submit,strict,false);
      await call(6,'workbench_simulate',{data:input.data});
      await call(7,'workbench_define',{definition:withCommand('gross*0',max)});
      await call(8,'workbench_simulate',{...input,actions:[{type:'run',key:'cut',id:'missing'}]},false);
      await call(9,submit,strict,false);
      await call(10,'workbench_simulate',input);
      await call(11,submit,strict);
    });
    assert.equal(result.kind,'draft');
  });
}

test('keeping a soft field after retiring every hard target does not lock a truncated scenario',async()=>{
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:multiFault(true,'gross+1')});
    await call(2,'workbench_simulate',{data:faultSample(2001)},false);
    await call(3,'workbench_define',{definition:multiFault(false,'gross+1')});
    await call(4,submit,strict);
  });
  assert.equal(result.kind,'draft');
});

test('a temporarily removed target is still outstanding when restored even after an empty-version retest',async()=>{
  const result = await turn(async call=>{
    const data = faultSample();
    await call(1,'workbench_define',{definition:multiFault()});
    await call(2,'workbench_simulate',{data},false);
    await call(3,'workbench_define',{definition:multiFault(false,null)});
    await call(4,'workbench_simulate',{data});
    await call(5,'workbench_define',{definition:multiFault()});
    await call(6,submit,strict,false);
    await call(7,'workbench_define',{definition:multiFault(false,'gross+6')});
    await call(8,submit,strict,false);
    await call(9,'workbench_simulate',{data});
    await call(10,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/移除/);
});

test('an action fault belongs to the whole command, including later effects not reached',async()=>{
  const def = withCommand('5/gross');
  def.tables[0].fields.push({key:'other',label:'另一个结果',type:'number'});
  def.actions[0].effects.push({type:'set',field:'other',formula:'6/gross'});
  const input = {data:{sales:[{_id:'r',gross:0,net:1,other:1}]},actions:[{type:'run',key:'cut',id:'r'}]};
  const result = await turn(async call=>{
    await call(1,'workbench_define',{definition:def});
    await call(2,'workbench_simulate',input,false);
    await call(3,'workbench_patch',{changes:[{op:'remove',path:'/actions/0/effects/0'}]});
    await call(4,submit,strict,false);
    await call(5,'workbench_simulate',input,false);
    await call(6,'workbench_patch',{changes:[{op:'remove',path:'/actions/0'}]});
    await call(7,submit,strict);
  });
  assert.match(result.draft.warnings.join(' '),/移除/);
});
