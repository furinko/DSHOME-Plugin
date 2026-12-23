import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, selectedRow, viewRows, actionEnabled } from '../../src/dshome/platform/studio/engine/index.mjs';
import { prepare, reference, locateIssue, createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { authoringNotes, fieldAction, cellInfo, outputProps } from '../../src/dshome/platform/studio/views/model.mjs';
import { chartModel } from '../../src/dshome/platform/studio/views/chart.mjs';

const table={key:'lines',label:'Lines',primary:'key',fields:[
  {key:'key',label:'Key',type:'text'},
  {key:'qty',label:'Qty',type:'number',unit:'kg'},
  {key:'cost',label:'Cost',type:'number',unit:'USD'},
  {key:'unitCost',label:'Unit cost',type:'number',formula:'cost/qty'},
  {key:'stage',label:'State',type:'enum',options:['A','B'],default:'A',transitions:[['A','B']]},
  {key:'notes',label:'Notes',type:'richtext'},
]};
const scan = {key:'sweep',label:'Sweep',scan:{field:'x',min:0,max:10,step:5},fields:[
  {key:'x',type:'number',label:'X'}, {key:'y',type:'number',label:'Y',formula:'x * sum(lines.cost)'},
]};
const views = [
  {key:'grid',kind:'table',title:'Grid',table:table.key,sort:{field:'key',desc:true}},
  {key:'board',kind:'board',title:'Board',table:table.key,group:'stage',actions:['advance']},
  {key:'details',kind:'text',title:'Details',table:table.key,fields:['notes'],visibleWhen:`stage == 'B'`},
  {key:'curve',kind:'chart',title:'Curve',table:scan.key,x:'x',series:[{field:'y',kind:'area'}]},
];
const definition = {version:3,name:'Sandbox',tables:[table,scan],views,actions:[
  {key:'advance',table:table.key,label:'Move',when:`stage == 'A'`,effects:[{type:'transition',field:'stage',formula:`'B'`}]},
]};
const data = {lines:[{_id:'第 1 行',key:'a',cost:4,qty:0,stage:'A'},{_id:'<b>',key:'b',cost:2,qty:1,stage:'A'}]};

test('engine-linked visibility, command gate, transition, filtering, error location and stable provenance', () => {
  assert.equal(typeof createStudioViews,'function');
  const engine = createEngine(definition);
  const initial = prepare(engine,definition,data,{filters:{lines:'b'}});
  assert.deepEqual(initial.cards.map(c=>c.view.key),['grid','board','curve']);
  const {result} = initial;
  assert.equal(viewRows(result,views[0]).length,1);
  assert.equal(selectedRow(result,views[0]).key,'b');
  const issue = initial.problem(table,data.lines[0],table.fields[3]);
  assert.equal(issue.code,'DIV_ZERO');
  const focus = locateIssue(engine,definition,result,issue);
  const row = selectedRow(engine.evaluate(data,focus.ui),views[0]);
  assert.equal(row._id,'第 1 行');
  assert.equal(focus.field,'unitCost');
  assert.equal(focus.view,'grid');
  assert.ok(actionEnabled(result,'advance',row._id));
  const moved=engine.applyAction(data,focus.ui,{type:'run',key:'advance',id:row._id});
  assert.ok(!actionEnabled(moved,'advance',row._id));
  assert.ok(prepare(engine,definition,moved.data,moved.ui).cards.some(c=>c.view.key==='details'));
  assert.throws(()=>engine.applyAction(moved.data,moved.ui,fieldAction(table,row,table.fields[4],'A')), {code:'TRANSITION'});
  const {index}=reference(definition,data);
  const binding={bindings:{lines:{fields:{cost:'Amount'},firstRow:2,path:'data.csv'}}};
  assert.equal(cellInfo(table,row,table.fields[2],data,binding,index).line,2);
});

test('baseline and derived units follow a parameter sweep without adding generated rows to raw data', () => {
  const engine = createEngine(definition);
  const {originals}=reference(definition,data);
  const current=engine.applyAction(data,{},fieldAction(table,data.lines[1],table.fields[2],5));
  const axes = chartModel(views[3],current.rows.sweep,current.units.sweep,originals.get('sweep'));
  assert.equal(axes[0].unit,'USD');
  assert.deepEqual(axes[0].series.map(s=>s.points.map(p=>p.value)),[[0,45,90],[0,30,60]]);
  assert.equal(current.data.sweep,undefined);
  assert.equal(data.lines[1].cost,2);
  assert.deepEqual(prepare(engine,definition,current.data,current.ui).result.rows.sweep,current.rows.sweep);
});

test('unsupported extension and executable definition fields are rejected before presentation', () => {
  for(const d of [{...definition,extensions:[{key:'canvas',version:3}]},{...definition,script:'bad'}]) {
    assert.throws(()=>createEngine(d));
  }
  assert.throws(()=>prepare(createEngine(definition),definition,{...data,sweep:[]},{}),{code:'READONLY'});
});

test('formula output names include derived units and displayed values without changing visible text or help', () => {
  const f={key:'net',label:'净收益',type:'number',precision:2,formula:'qty * price - cost'};
  const def={version:3,name:'Output',tables:[{key:'t',label:'Records',fields:[
    {key:'qty',label:'Quantity',type:'number'}, {key:'price',label:'Price',type:'number',unit:'币'},
    {key:'cost',label:'Cost',type:'number',unit:'币'},f,
  ]}],views:[{key:'grid',kind:'table',table:'t',title:'Grid'}]};
  const {rows,units}=createEngine(def).evaluate({t:[2,0,1,null].map((qty,i)=>({_id:String(i),qty,price:3,cost:3}))});
  assert.deepEqual(rows.t.map(row=>outputProps(row.net,f,units.t,'zh-CN')),
    ['3.00','-3.00','0.00','—'].map(children=>({children,title:f.formula,'aria-label':`净收益 · 币: ${children==='—'?'空值':children}`})));
  assert.equal(outputProps(null,f,units.t,'en')['aria-label'],'净收益 · 币: No value');
  assert.equal(outputProps(false,{key:'ok',label:'OK'},null,'en')['aria-label'],'OK: No');
});

test('only static authoring notes are optional; standalone labels distinguish them from live issues and sources',()=>{
  const sources={assumptions:['A'],warnings:['W'],checks:['C'],evidence:[{path:'rules.md'}],
    bindings:{lines:{fields:{cost:'Amount'},firstRow:2,path:'data.csv'}}};
  const notes=authoringNotes(sources,'zh');
  assert.deepEqual(notes.map(n=>n.messages),[['A'],['W'],['C']]);
  assert.ok(notes.every(n=>n.title.includes('制作时说明，非实时')));
  assert.ok(authoringNotes(sources,'en').every(n=>n.title.includes('not live')));
  assert.deepEqual(authoringNotes(sources,'zh',true),[]);
  assert.equal(cellInfo(table,data.lines[0],table.fields[2],data,sources).path,'data.csv');
  assert.deepEqual(sources.evidence,[{path:'rules.md'}]);
  assert.equal(prepare(createEngine(definition),definition,data,{}).result.issues[0].code,'DIV_ZERO');
});
