import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { createEngine, toolFrame, toolGesture } from '../../src/dshome/platform/studio/engine/index.mjs';
import { importPackage, exportPackage, missingInputs } from '../../src/dshome/platform/studio/portable/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';
import { rehearse } from '../../src/dshome/platform/studio/maker/review.mjs';

const definition = (program,initial={})=>({
  version:3,name:'交互',extensions:[{key:'tool',version:1}],
  tables:[{key:'items',label:'数据',fields:[{key:'size',label:'尺寸',type:'text'},{key:'n',label:'数量',type:'number'}]}],
  views:[{key:'main',table:'items',title:'操作',kind:'extension',extension:'tool',config:{program,initial}}],
});
const sample = 'return ['+
  '{type:"select",key:"size",label:"尺寸",options:["S","L"]},'+
  '{type:"range",key:"n",label:"数量",min:2,max:10,step:2},'+
  '{type:"button",key:"save",label:"新增",add:{size:state.size??null,n:state.n??null}}];';

test('实际显示的默认选择和滑块值与写入、回放一致，越界和未对齐步长不通过',()=>{
  const def=definition(sample),engine=createEngine(def);
  assert.deepEqual(missingInputs(def),[]);
  const frame=toolFrame(engine.evaluate({}),'main');
  assert.equal(frame.controls.get('size').value,'S');
  assert.equal(frame.controls.get('n').value,2);
  assert.deepEqual(toolGesture(frame,{key:'save'},()=> 'row').actions[0].values,{size:'S',n:2});
  for (const value of [0,3,11,null]) assert.throws(()=>toolGesture(frame,{key:'n',value}));
  const fractional=definition(sample.replace('min:2,max:10,step:2','min:0,max:1,step:0.1'));
  const slider=toolFrame(createEngine(fractional).evaluate({}),'main');
  assert.equal(toolGesture(slider,{key:'n',value:0.3}).state.n,0.3);
  assert.throws(()=>toolFrame(engine.evaluate({}),'main',{n:5}));
});

test('工具只读投影，邻表搜索不改变全集，选中长记录不重复占用容量',()=>{
  const def=definition('return [{type:"metric",key:"sum",value:rows.length},{type:"text",key:"v",value:row?.n??null}];');
  def.views[0].fields=['size'];
  def.views.push({key:'list',kind:'table',table:'items',title:'数据'});
  def.tables[0].fields[0].type='longtext';
  const data={items:[{_id:'large',size:'甲'.repeat(110000),n:100},{_id:'other',size:'乙',n:20}]};
  const engine=createEngine(def);
  const filtered=engine.applyAction(data,{},{type:'filter',table:'items',value:'甲'});
  const frame=toolFrame(filtered,'main');
  assert.equal(frame.controls.get('sum').value,2);
  assert.equal(frame.controls.get('v').value,null);
  const invalid = definition(sample);
  invalid.views[0].fields=['n'];
  assert.throws(()=>toolFrame(createEngine(invalid).evaluate({}),'main'),/不可写/);
});

function mount(t,def,data={}) {
  const ui=createRuntime(), Views=createStudioViews(ui.React), history=[];
  const open=(owner={},instance=1,readOnly=false)=>{
    ui.unmount();
    ui.mount(ui.h(Views,{definition:def,data,draftOwner:owner,instance,readOnly,onAction:(actions,next)=>history.push({actions,next})}));
  };
  open();
  t.after(()=>ui.unmount());
  return {ui,history,open,
    change:(name,raw)=>{ui.change(ui.inputs().find(n=>n.props['aria-label']===name),raw);ui.flush();},
    click:name=>{const ok=ui.click(ui.button(name));ui.flush();return ok;}};
}

test('临时输入可更正，半截数字不能保存旧值，切标签不串台或丢失当前内容',t=>{
  const def=definition('return [{type:"number",key:"n",label:"输入",min:10},'+
    '{type:"button",key:"save",label:"写入",add:{n:state.n??null}}];',{n:40});
  const {ui,history,open,click,change}=mount(t,def);
  const tab={};
  open(tab);change('输入','1');
  assert.equal(ui.inputs()[0].props.value,'1');
  assert.equal(ui.inputs()[0].props['aria-invalid'],true);
  assert.equal(click('写入'),false);
  change('输入','12');open(tab);
  assert.equal(ui.inputs()[0].props.value,12);
  click('写入');
  assert.equal(history.length,1);
  assert.equal(history[0].next.data.items[0].n,12);
  open({});assert.equal(ui.inputs()[0].props.value,40);
  open(tab,2,true);assert.equal(ui.inputs()[0].props.value,40);
  assert.equal(click('写入'),false);
});

test('后续一帧失败不清空输入、不提交按钮的副作用，组合字段整组通过后才交付',t=>{
  const def=definition('return [{type:"number",key:"n",label:"分母"},'+
    '{type:"metric",key:"out",value:100/state.n},'+
    '{type:"button",key:"wrong",label:"错误",edit:{n:7},set:{n:0}},'+
    '{type:"button",key:"ok",label:"修改",edit:{n:state.n,size:"L"}}];',{n:10});
  const {ui,history,change,click}=mount(t,def,{items:[{_id:'x',n:2,size:'S'}]});
  change('分母','0');
  assert.equal(ui.inputs()[0].props.value,'0');
  assert.equal(click('修改'),false);
  change('分母','20');click('错误');
  assert.equal(ui.inputs()[0].props.value,20);
  assert.equal(history.length,0);
  click('修改');
  assert.equal(history.length,1);
  assert.deepEqual(history[0].actions.map(a=>a.field),['n','size']);
  assert.deepEqual(history[0].next.data.items,[{_id:'x',size:'L',n:20}]);
});

test('工具管理录入时列表只供浏览，隐藏工具不会暴露增删入口，显式表单仍可录入',t=>{
  const def=definition(sample);
  def.views.push({key:'history',kind:'list',table:'items',title:'历史'});
  const {ui,open}=mount(t,def,{items:[{_id:'a',size:'S',n:3},{_id:'b',size:'L',n:6}]});
  const check=()=>{
    assert.ok(ui.all(n=>n.props?.type==='search').length);
    assert.equal(ui.button('＋ 新增'),undefined);
    assert.equal(ui.button('删除选中项'),undefined);
  };
  check();
  ui.click(ui.find(n=>n.props?.['data-view-collapse']==='main'));ui.flush();
  check();
  assert.throws(()=>rehearse(def,{name:'不可直改',steps:[
    {view:'history',action:{type:'add',table:'items',id:'a',values:{size:'S',n:3}}},
  ],expect:[{view:'history',count:1}]}),/没有增删入口/);
  def.views.push({key:'entry',kind:'form',title:'录入',table:'items'});
  open();
  assert.ok(ui.button('＋ 新增'));
});

test('看板显式推进分组时只展示声明的状态入口，手动选择与验收保持一致',t=>{
  const def=definition(sample);
  def.tables[0].fields.push({key:'state',label:'状态',type:'enum',options:['A','B'],default:'A',transitions:[['A','B']]});
  def.actions=[{key:'advance',label:'推进',table:'items',effects:[
    {type:'transition',field:'state',formula:"'B'"},{type:'set',field:'n',formula:'n+1'},
  ]}];
  const view={key:'flow',kind:'board',table:'items',title:'流程',fields:['n'],group:'state',actions:['advance']};
  def.views=[view];
  const data={items:[{_id:'a',size:'S',state:'A',n:1}]};
  const {ui,open,click,history}=mount(t,def,data);
  const trial={name:'手动选择',data,steps:[{view:'flow',action:{type:'transition',table:'items',id:'a',field:'state',value:'B'}}],
    expect:[{table:'items',field:'state',value:'B'}]};
  assert.equal(ui.all(n=>n.type==='select').length,0);
  assert.throws(()=>rehearse(def,trial),/可编辑视图/);
  click('推进');
  assert.equal(history[0].next.data.items[0].n,2);
  view.fields.push('state');
  open();
  assert.equal(ui.all(n=>n.type==='select').length,1);
  assert.equal(rehearse(def,trial).assertions,1);
});

test('长输入在回放边界展开，保存的用例不变，展开前校验次数和上限',()=>{
  const def=definition('return [{type:"textarea",key:"x",label:"输入"},{type:"metric",key:"n",value:size(state.x??"")}];');
  const step={view:'main',key:'x',value:'甲乙',repeat:8192};
  const run=input=>rehearse(def,{name:'长文本',steps:[input],expect:[{view:'main',key:'n',value:16384}]});
  assert.equal(run(step).steps,1);
  for (const repeat of [0,-1,0.5,'3',8193,Number.MAX_SAFE_INTEGER]) assert.throws(()=>run({...step,repeat}),/repeat/);
  for (const value of ['',null,12]) assert.throws(()=>run({...step,value}),/repeat/);
  assert.equal(step.value,'甲乙');
});

test('分享检查解析程序中的转义，换行符可移植，本地路径与凭据仍被拒绝',()=>{
  const minimal = expr=>definition('return [{type:"text",value:'+expr+'}];');
  const split=minimal('state.raw?.split("\\r\\n").length??0');
  assert.deepEqual(importPackage(exportPackage(split)),split);
  for (const expr of ['1 + "/" + 6','`页 ${1}/${6}`','1 /* 除法 */ / 2']) {
    assert.deepEqual(importPackage(exportPackage(minimal(expr))),minimal(expr));
  }
  for (const expr of ['1 /* /home/me/file.txt */','`/opt/hidden/${1}`','"\\u002fprivate/abc"','"\\u202e"', '"secret=abc"']) {
    const raw = {format:'whale-app',version:3,definition:minimal(expr)};
    assert.throws(()=>exportPackage(raw.definition),/分享/);
    assert.throws(()=>importPackage(JSON.stringify(raw)),/分享/);
  }
  for (const expr of ['"C:\\\\work\\\\local.txt"','"C:\\u005cwork\\u005clocal.txt"','"api_\\u006bey=redacted"','"https://example.invalid/"']) {
    assert.throws(()=>exportPackage(minimal(expr)),/分享/);
  }
});

test('同一次点击的字段改动只校验最终结果，硬错误或联动工具异常不落表',t=>{
  const def=definition('return [{type:"button",key:"ok",label:"正确",edit:{n:3,d:7}},'+
    '{type:"button",key:"bad",label:"错误",edit:{n:3}},'+
    '{type:"button",key:"link",label:"联动",edit:{n:4}}];');
  def.tables[0].fields.push({key:'d',label:'基准',type:'number'},
    {key:'value',label:'值',type:'number',formula:'12/(d-n)'});
  def.views.push({...def.views[0],key:'other',config:{program:'return [{type:"metric",value:8/(4-(row?.n??0))}];'}});
  const data={items:[{_id:'a',size:'S',n:2,d:3}]};
  const {history,click}=mount(t,def,data);
  click('错误');click('联动');
  assert.equal(history.length,0);
  click('正确');
  assert.equal(history.length,1);
  assert.equal(history[0].next.rows.items[0].value,3);
  const trial = key=>rehearse(def,{name:'多字段联动',data,steps:[{view:'main',key}],
    expect:[{table:'items',field:'value',value:3}]});
  assert.throws(()=>trial('bad'),/DIV_ZERO/);
  assert.throws(()=>trial('link'),/第 1 步/);
  assert.equal(trial('ok').assertions,1);
});

test('空白首屏中直接录入、分栏和工具不会遮挡原生阶段入口', t=>{
  const def=definition(sample);
  def.tables[0].fields[0]={key:'size',label:'尺寸',type:'enum',options:['S','L']};
  def.views.push({key:'form',kind:'form',table:'items',title:'填写'},
    {key:'board',kind:'board',table:'items',title:'进展',group:'size'});
  const ui=createRuntime(), Views=createStudioViews(ui.React);
  t.after(()=>ui.unmount());
  ui.mount(ui.h(Views,{definition:def,data:{},onAction:()=>{},
    emptyActionForView:()=>({label:'开始',onClick(){}})}));
  for (const {key} of def.views) assert.ok(ui.find(n=>n.props?.['data-empty-stage-run']===key));
});
