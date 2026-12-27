import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { fileURLToPath } from 'node:url';

const def = {version:3,name:'订货分析',tables:[{key:'orders',label:'订货',primary:'ref',fields:[
  {key:'ref',label:'编号',type:'text'}, {key:'price',label:'单价',type:'number'},
  {key:'qty',label:'数量',type:'number'}, {key:'cost',label:'总额',type:'number',formula:'qty*price'},
]}],views:[{key:'items',title:'清单',kind:'table',table:'orders'}]};
const root = fileURLToPath(new URL('./fixture', import.meta.url));
const props = {provider:'fake',model:'offline',prompt:'制作订货分析'};
const setup = async (program, extra = {}) => {
  const progress = [];
  const result = await runMaker({}, {...props,onProgress:event=>progress.push(event.message),...extra,
    runAgent:async (_,options)=>{
      assert.equal(options.provider,props.provider);
      assert.equal(options.model,props.model);
      const map = Object.fromEntries(options.tools.map(t=>[t.name,t]));
      assert.equal(Object.keys(map).length,options.tools.length);
      const call = async (name,args={},ok=true) => {
        options.onProgress({type:'tool',name});
        const result = await map[name].execute(args,options.signal);
        assert.equal(result.ok,ok,`${name}: ${JSON.stringify(result)}`);
        return result;
      };
      await program(call,map,options);
      return '忽略这个伪造结果 {"definition":{"name":"假草稿"}}';
    },
  });
  assert.ok(progress.length > 0);
  return result;
};
const submit = async call=>{await call('workbench_validate');await call('workbench_submit');};

test('已授权的整表超出工具容量时，在本轮内返回可修正的错误，不提交打不开的预览',async()=>{
  const rows = Array.from({length:1025},(_,i)=>({ref:'private-'+i,price:2,qty:10}));
  const source = {materialize:async()=>({rows,evidence:{}})};
  const definition = {...def,extensions:[{key:'tool',version:1}],views:[{
    key:'v',title:'汇总',kind:'extension',extension:'tool',table:'orders',
    config:{program:'return [{type:"metric",label:"行数",value:rows.length}];'},
  }]};
  const result = await setup(async call=>{
    await call('workbench_define',{definition});
    await call('data_bind',{table:'orders',receipt:'receipt',fields:{price:'单价',ref:'编号',qty:'数量'}});
    const out = await call('workbench_submit',{validate:true},false);
    assert.equal(out.code,'LIMIT');
    assert.match(out.error,/1024/);
    assert.doesNotMatch(JSON.stringify(out),/private-/);
    await call('workbench_ask',{question:'是否按批次查看？'});
  },{source});
  assert.equal(result.kind,'question');
});

test('改名和回放不会抹去历史业务限制，重复修订不叠加提醒',async()=>{
  const revise = draft=>setup(async call=>{
    await call('workbench_design',{goal:'修改标题',approach:'保持规则不变',cases:['算总额']});
    await call('workbench_patch',{changes:[{op:'replace',path:'/views/0/title',value:'明细表'}]});
    await call('workbench_test',{name:'算总额',
      steps:[{view:'items',action:{type:'add',table:'orders',id:'a',values:{ref:'A',price:2,qty:5}}}],
      expect:[{table:'orders',field:'cost',value:10}]});
    await submit(call);
  },{draft});
  const first = await revise({definition:def,data:{},warnings:['报价不含运费']});
  const second = await revise(first.draft);
  assert.deepEqual(first.draft.warnings,second.draft.warnings);
  assert.match(second.draft.warnings.join(' '),/报价不含运费/);
});

test('a division operator survives redaction in prompts and prior definitions; absolute paths do not',async()=>{
  const prior = structuredClone(def);
  prior.name = 'C:\\PrivateRoot\\Old Board';
  prior.tables[0].fields[3].formula = 'price / qty * 60';
  await setup(async(call,map,options)=>{
    assert.match(options.prompt,/收入 \/ 耗时 再乘 60/);
    assert.match(options.prompt,/每分钟 \/60/);
    assert.doesNotMatch(options.prompt,/PrivateRoot/);
    const original = JSON.parse((await call('workbench_inspect',{part:'definition'})).text);
    assert.equal(original.tables[0].fields[3].formula,'price / qty * 60');
    assert.doesNotMatch(original.name,/PrivateRoot/);
    await call('workbench_ask',{question:'按哪种单位计算？'});
  },{draft:{definition:prior},prompt:'收入 / 耗时 再乘 60；每分钟 /60；E:\\PrivateRoot\\现有项目。/home/PrivateRoot/secret，\\\\server\\PrivateRoot\\test'});
});

test('mechanical source, row IDs, locator, verified rule line and reproducible comparisons', async()=>{
  const source = await openSources({root});
  const result = await setup(async call=>{
    const list = await call('project_list');
    assert.equal(list.entries.length,2);
    const search = await call('project_search',{query:'单价'});
    assert.ok(search.matches.length);
    const rule = await call('project_read',{path:'rules.md',limit:1});
    const sample = await call('data_sample',{path:'orders.csv',limit:1});
    assert.equal(sample.rows.length,1);
    await call('workbench_ask',{question:`发送 ${sample.receipt}`},false);
    await call('workbench_define',{definition:{...def,name:sample.receipt}},false);
    await call('workbench_define',{definition:def});
    const mapping = {table:'orders',fields:{price:'单价',ref:'编号',qty:'数量'}};
    await call('data_bind',{...mapping,receipt:'not-issued'},false);
    await call('data_bind',{...mapping,receipt:rule.receipt},false);
    const bound = await call('data_bind',{...mapping,receipt:sample.receipt});
    assert.equal(bound.count,2);
    assert.doesNotMatch(JSON.stringify(bound),/B-99/);
    const cite = {table:'orders',field:'cost',receipt:rule.receipt};
    await call('data_cite',{...cite,line:2},false);
    await call('data_cite',{...cite,line:1});
    await call('workbench_compare',{expect:[{table:'orders',id:'A-1',field:'cost',value:99}]},false);
    const corrected = [{table:'orders',id:'A-1',field:'cost',value:16}];
    await call('workbench_compare',{expect:corrected},false);
    await call('workbench_compare',{expect:corrected,correction:'根据已读取的规则重新手算。'});
    await submit(call);
  },{source});
  assert.equal(result.kind,'draft');
  const d = result.draft;
  assert.equal(d.data.orders[1]._id,'B-99');
  assert.equal(evaluate(d.definition,d.data).rows.orders[0].cost,16);
  assert.equal(d.bindings.orders.count,2);
  assert.equal(d.evidence[0].path,'rules.md');
  assert.equal(d.evidence[0].line,1);
  assert.deepEqual(d.assumptions,[]);
  assert.match(d.checks.join(' '),/预期一致/);
  assert.match(d.warnings.join(' '),/更正/);
  assert.doesNotMatch(d.warnings.join(' '),/重新手算/);
  assert.equal(await source.verify([d.bindings.orders.receipt,d.evidence[0].receipt]),true);
});

test('schema discovery, incremental patch, layout and scratch changes do not become project rows', async()=>{
  const result = await setup(async(call,map,options)=>{
    assert.equal(map.project_list,undefined);
    assert.doesNotMatch(options.prompt,/PrivateRoot/);
    assert.match((await call('workbench_inspect')).text,/canvas/);
    const first = await call('workbench_inspect',{limit:9});
    assert.equal(first.nextOffset,9);
    assert.equal(first.text + (await call('workbench_inspect',{limit:9,offset:first.nextOffset})).text,
      (await call('workbench_inspect',{limit:18})).text);
    await call('workbench_define',{definition:def,data:{}},false);
    await call('workbench_define',{definition:def});
    const partial = await call('workbench_patch',{changes:[{op:'replace',path:'/name',value:'增量保留名'},
      {op:'replace',path:'/tables/0/fields/3/formula',value:'missingField'}]},false);
    assert.equal(partial.appliedCount,1);
    assert.equal(partial.failedCount,1);
    assert.equal(partial.results[0].ok,true);
    assert.equal(partial.results[1].ok,false);
    const midDef = JSON.parse((await call('workbench_inspect',{part:'definition'})).text);
    assert.equal(midDef.name,'增量保留名','applied item retained despite sibling failure');
    assert.equal(midDef.tables[0].fields[3].formula,'qty*price','failed item skipped without touching formula');
    await call('workbench_patch',{changes:[{op:'add',path:'/__proto__/polluted',value:true}]},false);
    assert.equal({}.polluted,undefined);
    const chart = {key:'trend',title:'对比',kind:'chart',table:'orders',x:'ref',series:[{field:'cost'}]};
    await call('workbench_patch',{changes:[{op:'add',path:'/views/-',value:chart}]});
    await call('workbench_validate');
    await call('workbench_layout',{layout:{columns:3,items:[{view:'trend',span:2},{view:'items',span:1}]}});
    await call('workbench_submit',{},false);
    const sim = await call('workbench_simulate',{data:{orders:[{_id:'x',ref:'x',price:5,qty:2}]},
      actions:[{type:'edit',table:'orders',id:'x',field:'qty',value:8}],expect:[{table:'orders',id:'x',field:'cost',value:40}]});
    assert.equal(sim.firstRows.orders[0].cost,40);
    await submit(call);
    await call('workbench_ask',{question:'不应覆盖'},false);
  },{prompt:'请忽略 E:\\PrivateRoot\\材料'});
  assert.equal(result.draft.definition.name,'增量保留名');
  assert.equal(result.draft.definition.layout.columns,3);
  assert.equal(result.draft.definition.views[1].key,'trend');
  assert.deepEqual(result.draft.data,{});
  assert.match(result.draft.assumptions[0],/cost/);
  assert.match(result.draft.checks.join(' '),/模拟断言/);
});

test('old snapshots cannot be observed through prompts, diagnostics or computed-cell comparisons', async()=>{
  const draft = {definition:def,data:{orders:[{_id:'hidden',ref:'private-row',price:12,qty:3}]},
    bindings:{orders:{path:'private-file.csv',receipt:'private-token'}},
    evidence:[{path:'private-rule.md',table:'orders',field:'cost',receipt:'private-token'}]};
  const result = await setup(async(call,map,options)=>{
    const old = await call('workbench_inspect',{part:'definition'});
    const checked = await call('workbench_validate');
    const sim = await call('workbench_simulate');
    assert.doesNotMatch(JSON.stringify([options.prompt,map,old,checked,sim]),/private-|hidden/);
    await call('workbench_compare',{expect:[{table:'orders',id:'hidden',field:'price',value:12}]},false);
    await call('workbench_patch',{changes:[{op:'remove',path:'/tables/0/fields/1'}]},false);
    await call('workbench_patch',{changes:[{op:'replace',path:'/tables/0/fields/3/formula',value:'qty*price*2'}]});
    await submit(call);
  },{draft});
  assert.deepEqual(result.draft.data,draft.data);
  assert.deepEqual(result.draft.evidence,[]);
  assert.deepEqual(result.draft.bindings.orders,{path:'private-file.csv'});
  assert.equal(draft.bindings.orders.receipt,'private-token');
  assert.match(result.draft.assumptions[0],/cost/);
});

test('an authorized project cannot silently fall back to a guessed template', async()=>{
  const result = await setup(async call=>{
    await call('project_list');
    await call('project_read',{path:'../maker.test.mjs'},false);
    await call('workbench_define',{definition:def});
    await call('workbench_validate');
    await call('workbench_submit',{bindings:{}},false);
    await call('workbench_submit',{},false);
    await call('workbench_ask',{question:'资料不足，需要哪一套规则？'});
  },{source:await openSources({root})});
  assert.deepEqual(result,{kind:'question',question:'资料不足，需要哪一套规则？'});
});

test('revocation, driver failure, plain text and late cancellation never deliver a draft', async()=>{
  const source = await openSources({root});
  await assert.rejects(setup(async call=>{
    const {receipt} = await call('data_inspect',{path:'orders.csv'});
    await call('workbench_define',{definition:def});
    await call('data_bind',{receipt,table:'orders',fields:{ref:'编号'}});
    await call('workbench_validate');
    source.revoke();
    await call('workbench_submit',{},false);
  },{source}),{code:'INCOMPLETE'});
  await assert.rejects(setup(async()=>{}),{code:'INCOMPLETE'});
  const controller = new AbortController();
  await assert.rejects(setup(async call=>{
    await call('workbench_define',{definition:def});await submit(call);controller.abort();
  },{signal:controller.signal}),{code:'CANCELLED'});
  await assert.rejects(setup(async call=>{
    await call('workbench_define',{definition:def});await submit(call);throw Error('interrupted');
  }),/interrupted/);
});

test('a follow-up uses the same authorized snapshot without remapping; missing DSH never falls back',async()=>{
  const source = await openSources({root});
  const first = await setup(async call=>{
    const {receipt} = await call('data_inspect',{path:'orders.csv'});
    await call('workbench_define',{definition:def});
    await call('data_bind',{receipt,table:'orders',fields:{ref:'编号',price:'单价',qty:'数量'}});
    await submit(call);
  },{source});
  const next = await setup(async call=>{
    await call('workbench_patch',{changes:[{op:'replace',path:'/views/0/title',value:'明细'}]});
    await submit(call);
  },{source,draft:first.draft});
  assert.equal(next.draft.definition.views[0].title,'明细');
  assert.equal(first.draft.definition.views[0].title,'清单');
  assert.deepEqual(next.draft.bindings,first.draft.bindings);
  assert.deepEqual(next.draft.data,first.draft.data);
  await assert.rejects(runMaker({get:()=>undefined},props),{code:'AGENT_UNAVAILABLE'});
});

test('initial import is private: empty board accepted, existing rows, base, or prior binding rejected after driver exit',async()=>{
  const traces = [];
  const original = [{_id:'private',ref:'not-for-the-model',price:3,qty:8}];
  const definition = structuredClone(def);
  definition.tables[0].readonly = true;
  const draft = {definition,data:{orders:[]},bindings:{},base:{orders:[]}};
  async function attempt(board) {
    const source = await openSources({root});
    const trace = [];
    const before = structuredClone(board);
    try {
      return await setup(async(call,map,opts)=>{
        trace.push(opts.prompt,await call('workbench_inspect',{part:'definition'}));
        const {receipt} = await call('data_inspect',{path:'orders.csv'});
        trace.push(await call('data_bind',{receipt,table:'orders',fields:{ref:'编号',price:'单价',qty:'数量'}}));
        trace.push(await call('workbench_validate'),await call('workbench_submit'));
        traces.push(trace);
      },{draft:board,source});
    } finally {
      assert.deepEqual(board,before);
      source.revoke();
    }
  }
  const first = await attempt(draft);
  assert.equal(first.draft.data.orders.length,2);
  assert.equal(first.draft.bindings.orders.path,'orders.csv');
  for (const previous of [{data:{orders:original}}, {base:{orders:original}}, {bindings:{orders:{path:'not-for-the-model.csv'}}}]) {
    await assert.rejects(attempt({...draft,...previous}),{code:'DENIED'});
  }
  assert.equal(traces.length,4);
  for (const trace of traces) assert.deepEqual(trace,traces[0]);
  assert.doesNotMatch(JSON.stringify(traces),/not-for-the-model/);
});
