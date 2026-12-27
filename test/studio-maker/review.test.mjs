import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { rehearse, reviewSuite } from '../../src/dshome/platform/studio/maker/review.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { draftOf, amendDraft } from '../../src/dshome/platform/studio/host/drafts.mjs';
import { exportPackage, importPackage } from '../../src/dshome/platform/studio/portable/index.mjs';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';
import { create, latest, memory } from '../studio-store/fixtures.mjs';

const program = [
  '// 单次输入，保留结果',
  'const y = (state.x ?? 0)*2;',
  'return [{type:"number",key:"x",label:"输入"},',
  ' {type:"metric",key:"y",label:"结果",value:y},',
  ' {type:"button",key:"save",label:"存档",disabled:!y,add:{v:y},set:{x:null}},',
  ' {type:"metric",key:"out",label:"上次结果",value:row?.v ?? null}];',
].join('\n');
const board = (code=program)=>({
  version:3, name:'计算', extensions:[{key:'tool',version:1}],
  tables:[{key:'results',label:'结果',fields:[{key:'v',label:'值',type:'number'}]}],
  views:[{key:'calc',title:'计算',table:'results',kind:'extension',extension:'tool',config:{program:code}}],
});
const plan = {goal:'输入数值后得到两倍值',approach:'输入一次，按需保留结果',cases:['计算','保存']};
const calculate = {name:'计算',steps:[{view:'calc',key:'x',value:7}],expect:[
  {view:'calc',key:'y',value:14},{view:'calc',key:'save',enabled:true},
]};
const save = {name:'保存',steps:[...calculate.steps,{view:'calc',key:'save'},{reopen:true}],expect:[
  {view:'calc',key:'out',value:14},{table:'results',field:'v',value:14},
  {view:'calc',key:'save',enabled:false},{view:'calc',key:'x',visible:true},
]};
const wrong = program.replace('*2','*3');
const patch = code=>({changes:[{op:'replace',path:'/views/0/config/program',value:code}]});

function exercise(use, options={}) {
  return runMaker({}, {provider:'test',model:'offline',prompt:'实现并核对',requireReview:true,...options,
    async runAgent(_, {tools,prompt,getFeedback}) {
      const call = async (name,args={},ok=true) => {
        const tool = tools.find(t=>t.name===name);
        const out = await tool.execute(args);
        assert.equal(out.ok,ok,name + ' · ' + JSON.stringify(out));
        return out;
      };
      assert.ok(getFeedback());
      await use(call,prompt);
      assert.equal(getFeedback(),null);
    },
  });
}

test('只生成定义不能提交，失败、修复与改后旧回执失效都经过正式工具边界', async () => {
  const {draft,review} = await exercise(async call=>{
    await call('workbench_define',{definition:board(wrong)});
    assert.match((await call('workbench_submit',{validate:true},false)).error,/design/);
    await call('workbench_design',plan);
    await call('workbench_design',plan,false);
    await call('workbench_test',calculate,false);
    await call('workbench_test',{...calculate,expect:[{view:'calc',key:'y',value:21}]},false);
    await call('workbench_patch',patch(program));
    await call('workbench_test',{name:'计算'});
    assert.match((await call('workbench_validate',{},false)).error,/保存/);
    await call('workbench_test',save);
    await call('workbench_validate');
    await call('workbench_patch',patch(wrong));
    await call('workbench_submit',{},false);
    assert.match((await call('workbench_submit',{validate:true},false)).error,/预期不符/);
    await call('workbench_patch',patch(program));
    await call('workbench_submit',{validate:true});
  });
  assert.equal(review.repairs,2);
  assert.equal(review.cases.length,2);
  assert.deepEqual(draft.data,{});
  assert.deepEqual(draft.rehearsals,[calculate,save]);
  assert.doesNotMatch(JSON.stringify(review),/trial_|"x"|14/);
});

test('不能用回显、不可用操作、静态结果或未操作的工具冒充验收', () => {
  const def = board();
  for (const expect of [[{view:'calc',key:'x',value:7}],[{view:'calc',key:'out',value:null}],
    [{view:'calc',key:'missing',visible:false}],[{table:'results',field:'v',value:14}]]) {
    assert.throws(()=>rehearse(def,{...calculate,expect}));
  }
  for (const step of [{view:'calc',key:'save'},{view:'calc',key:'out'},
    {view:'calc',key:'x',value:'7'},{view:'calc',action:{type:'add',table:'results',id:'fake',values:{v:1}}}]) {
    assert.throws(()=>rehearse(def,{...calculate,steps:[step,...calculate.steps]}),/第 1 步/);
  }
  def.views.push({...def.views[0],key:'another'});
  const suite=reviewSuite();
  suite.plan(plan);
  suite.test(def,calculate);
  suite.test(def,save);
  assert.throws(()=>suite.verify(def),/another/);
  suite.test(def,{...save,expect:[...save.expect,{view:'another',key:'out',value:14}],correction:'同时核对联动显示'});
  assert.equal(suite.verify(def).cases.length,2);
  assert.match(suite.warnings[0],/同时核对联动显示/);
});

test('重开与历史回滚保留合成回归，修改工具后必须回放，工作台原记录留在本地',async t=>{
  const db = memory(), first = createStore(db);
  const initial = {definition:board(),data:{results:[{_id:'PRIVATE',v:9123456}]},rehearsals:[calculate,save]};
  const created = await first.run(create(initial));
  await first.run({action:'edit',requestId:'change',id:created.id,expectedRevision:1,
    actions:[{type:'edit',table:'results',id:'PRIVATE',field:'v',value:9123457}]});
  await first.close();
  const store = createStore(db);
  t.after(()=>store.close());
  const prior = await store.run(latest(created.id));
  assert.deepEqual(prior.rehearsals,initial.rehearsals);
  const out = await exercise(async (call,prompt)=>{
    const cases=await call('workbench_inspect',{part:'cases'});
    const current = await call('workbench_inspect',{part:'definition'});
    assert.deepEqual(JSON.parse(cases.text).previous,plan.cases);
    assert.doesNotMatch(cases.text,/steps|expect/);
    assert.deepEqual(JSON.parse(current.text),board());
    assert.doesNotMatch(JSON.stringify({prompt,cases,current}),/PRIVATE|912345/);
    await call('workbench_design',{...plan,cases:['计算']});
    await call('workbench_patch',patch(wrong));
    const failed=await call('workbench_submit',{validate:true},false);
    assert.doesNotMatch(JSON.stringify(failed),/PRIVATE|912345/);
    await call('workbench_patch',patch(program.replace('结果",value:y','翻倍",value:y')));
    await call('workbench_submit',{validate:true});
  },{draft:draftOf(prior)});
  assert.deepEqual(out.draft.data,prior.data);
  assert.equal(out.review.cases.length,2);
  assert.deepEqual(out.draft.rehearsals,initial.rehearsals);
  const portable=exportPackage(out.draft.definition);
  assert.doesNotMatch(portable,/912345|PRIVATE|rehearsals/);
  assert.deepEqual(importPackage(portable),out.draft.definition);
  const restored=await store.run({action:'restore',id:created.id,requestId:'restore',expectedRevision:2,revision:1});
  assert.deepEqual(restored.rehearsals,initial.rehearsals);
  assert.deepEqual(restored.data,created.data);
});

test('自定义交互可引用确实阅读过的项目规则行，修改视图撤销引用',async()=>{
  const source=await openSources({root:fileURLToPath(new URL('./fixture',import.meta.url))});
  const {draft}=await exercise(async call=>{
    const {receipt}=await call('project_read',{path:'rules.md',limit:1});
    await call('workbench_design',plan);
    await call('workbench_define',{definition:board()});
    const cite={view:'calc',receipt,line:1};
    await call('data_cite',{...cite,view:'missing'},false);
    await call('data_cite',{...cite,field:'v'},false);
    await call('data_cite',{...cite,line:4},false);
    await call('data_cite',cite);
    await call('workbench_test',calculate);
    await call('workbench_test',save);
    await call('workbench_patch',patch(program.replace('存档','保留')));
    assert.match((await call('workbench_submit',{validate:true},false)).error,/引用/);
    await call('data_cite',cite);
    await call('workbench_submit',{validate:true});
  },{source});
  assert.equal(draft.evidence[0].view,'calc');
  assert.equal(draft.evidence[0].line,1);
  assert.deepEqual(amendDraft(draft,board()).evidence,[]);
});

test('满额后仍能合并覆盖旧场景，容量错误不删除原场景，不能悄悄降低标准',()=>{
  const old=Array.from({length:16},(_,i)=>({...calculate,name:'旧版'+i}));
  const suite=reviewSuite(old), def=board();
  suite.plan({...plan,cases:['保存']});
  assert.throws(()=>suite.test(def,save),/16/);
  assert.throws(()=>suite.test(def,{...save,supersedes:'旧版1'}),/correction/);
  assert.throws(()=>suite.test(def,{...save,supersedes:'不存在',correction:'说明'}));
  assert.deepEqual(suite.cases,old);
  suite.test(def,{...save,supersedes:'旧版1',correction:'扩展到存档并核对重开结果'});
  assert.equal(suite.verify(def).cases.length,16);
  assert.match(suite.warnings[0],/旧版1/);
  assert.ok(!suite.cases.some(c=>c.name==='旧版1'));
  assert.equal(old.length,16);
});

test('阶段可用性和回环使用原生装配及跳转规则，不启动模型或写入业务数据',async()=>{
  const source=new URL('../../examples/execution-demo/execution-demo.whale.json',import.meta.url);
  const def=importPackage(await readFile(source,'utf8'));
  def.extensions.push({key:'playbook',version:1});
  def.playbook={stages:[
    {key:'a',label:'核对',taskKey:'review_contract',views:['contracts_list'],outputTable:'contracts'},
    {key:'b',label:'复核',taskKey:'review_contract',views:['contracts_list'],outputTable:'contracts',
      branches:[{when:'score < 1',next:'a'}]},
  ]};
  const step={view:'contracts_list',action:{type:'add',table:'contracts',id:'input',values:{code:'T1'}}};
  const spec={name:'检查交付前提',steps:[step],expect:[
    {stage:'a',ready:true},{stage:'b',next:'a'},{view:'contracts_list',field:'code',value:'T1'},
  ]};
  assert.equal(rehearse(def,spec).assertions,3);
  assert.throws(()=>rehearse(def,{...spec,expect:[{stage:'a',ready:false}]}),/预期不符/);
  assert.throws(()=>rehearse(def,{...spec,expect:[{stage:'b',next:null}]}),/预期不符/);
  const selected={name:'选择第二份',data:{contracts:[{_id:'one',code:'A',status:'已审'},{_id:'two',code:'B',status:'待审'}]},
    steps:[{view:'contracts_list',action:{type:'select',table:'contracts',id:'two'}}],
    expect:[{view:'contracts_list',field:'code',value:'B'},{stage:'a',ready:true}]};
  assert.equal(rehearse(def,selected).steps,1);
});

function ledger() {
  return {
    version:3, name:'明细',
    tables:[{key:'lines',label:'明细',fields:[
      {key:'x',label:'输入',type:'number'}, {key:'y',label:'结果',type:'number',formula:'x * 2'},
    ]}],
    views:[{key:'grid',kind:'table',table:'lines',title:'输入',fields:['x']},
      {key:'summary',kind:'metrics',table:'lines',title:'结果',fields:['y']}],
  };
}

test('纯录入可单验保存，增加公式后整套回放须另外核对实际计算结果',()=>{
  const def=ledger(), raw=ledger();
  raw.tables[0].fields.pop();
  raw.views.pop();
  const steps=[{view:'grid',action:{type:'add',table:'lines',id:'r',values:{x:7}}}];
  const persisted={name:'保存',steps,expect:[{table:'lines',id:'r',field:'x',value:7}]};
  const suite=reviewSuite();
  suite.plan({...plan,cases:['保存']});
  suite.test(raw,persisted);
  assert.equal(suite.verify(raw).cases.length,1);
  suite.invalidate();
  assert.throws(()=>suite.verify(def),/公式结果/);
  const echo=reviewSuite();
  echo.plan({...plan,cases:['计算']});
  echo.test(def,{name:'计算',steps,expect:[{view:'grid',field:'x',value:7}]});
  assert.throws(()=>echo.verify(def),/公式结果/);
  const next=reviewSuite([persisted]);
  next.plan({...plan,cases:['计算']});
  next.test(def,{name:'计算',steps,expect:[{table:'lines',field:'y',value:14}]});
  assert.equal(next.verify(def).cases.length,2);
  next.invalidate();
  def.tables[0].fields[1].formula='x * 3';
  assert.throws(()=>next.verify(def),/预期不符/);
});

test('只读单例可用合成记录重开核对零值，不能用行数、空值或可写台原值代替',()=>{
  const def=ledger(), table=def.tables[0];
  const spec={name:'计算',steps:[{reopen:true}],data:{lines:[{_id:'one',x:0}]},expect:[{view:'summary',field:'y',value:0}]};
  assert.throws(()=>rehearse(def,spec),/结果变化/);
  table.singleton=table.readonly=true;
  const suite=reviewSuite();
  suite.plan({...plan,cases:['计算']});
  suite.test(def,spec);
  assert.equal(suite.verify(def).cases[0].assertions,1);
  assert.throws(()=>rehearse(def,{...spec,expect:[{view:'summary',count:1}]}),/结果变化/);
  assert.throws(()=>rehearse(def,{...spec,data:{lines:[{_id:'one'}]},expect:[{view:'summary',field:'y',value:null}]}),/结果变化/);
});

test('只读工具可核对从空台加载后的真实输出，静态标题不能单独过关',()=>{
  const def=board('return [{type:"metric",key:"out",value:row?.v??null},{type:"heading",key:"title",value:"周报"}];');
  def.tables[0].readonly=true;
  const test={name:'周报',steps:[{reopen:true}],data:{results:[{_id:'one',v:0}]}};
  const suite=reviewSuite();
  suite.plan({...plan,cases:[test.name]});
  assert.throws(()=>rehearse(def,{...test,expect:[{view:'calc',key:'title',value:'周报'}]}),/结果变化/);
  suite.test(def,{...test,expect:[{view:'calc',key:'out',value:0}]});
  assert.equal(suite.verify(def).cases.length,1);
});

test('表格第二行聚焦编辑后，真实组件和回放选中同一行并联动指标，重开恢复首行',t=>{
  const def=ledger(), data={lines:[{_id:'first',x:1},{_id:'second',x:2}]};
  const ui=createRuntime(), Views=createStudioViews(ui.React);
  let write;
  ui.mount(ui.h(Views,{definition:def,data,onAction:(action,next)=>{write={action,next};}}));
  t.after(()=>ui.unmount());
  ui.all(n=>n.type==='td')[1].props.onFocus();
  ui.flush();
  ui.change(ui.inputs().filter(n=>n.props['aria-label']==='输入')[1],'7');
  assert.equal(write.next.ui.selected.lines,'second');
  const spec={name:'计算',data,steps:[{view:'grid',action:write.action}],expect:[{view:'summary',field:'y',value:14}]};
  assert.equal(rehearse(def,spec).steps,1);
  const first={view:'summary',field:'y',value:2};
  const expect=[first,{table:'lines',id:'second',field:'y',value:14}];
  assert.throws(()=>rehearse(def,{...spec,expect}),/预期不符/);
  assert.equal(rehearse(def,{...spec,steps:[...spec.steps,{reopen:true}],expect}).assertions,2);
  def.views[0].visibleWhen='x < 2';
  assert.throws(()=>rehearse(def,spec),/选中目标记录后该视图不可见/);
});
