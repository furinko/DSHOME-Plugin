import test from 'node:test';
import assert from 'node:assert/strict';
import { cellInfo, fieldAction, inputValue, isWritable, mutableRows, initialValues, richLines, route, textOf, pages, arrange, tabDraft, storeDraft, draftAllows, lanes } from '../../src/dshome/platform/studio/views/model.mjs';
import { chartModel } from '../../src/dshome/platform/studio/views/chart.mjs';

const number = { key: 'n', type: 'number', label: 'N', min: -1, max: 3, step: 0.5 };
const status = { key: 's', type: 'enum', label: 'S', options: ['open','done'], default: 'open', transitions: [['open','done']] };
const table = { key: 't', fields: [number, status] };
const row = { _id: '3', n: 0, s: 'open' };

test('field conversion preserves false, zero, missing and blocks non-decimals', () => {
  assert.equal(inputValue(number, ''), null);
  assert.equal(inputValue(number, '0'), 0);
  assert.equal(inputValue(number, '-.5'), -.5);
  assert.equal(inputValue({type:'boolean'}, 'false'), false);
  assert.equal(inputValue({type:'text'}, '  '), '  ');
  for (const n of ['1e999','Inf','0xff','--1','-','   ', '4']) assert.throws(() => inputValue(number,n));
  assert.equal(textOf('', number, 'en'), '');
  assert.notEqual(textOf(null, number, 'en'), textOf(0, number, 'en'));
  assert.deepEqual(initialValues(table), {s:'open'});
  assert.deepEqual(fieldAction(table,row,status,'done'), {type:'transition',table:'t',id:'3',field:'s',value:'done'});
  assert.ok(!isWritable(table,{...number, formula:'v'}));
  assert.ok(!isWritable({...table,readonly:true},number));
  assert.ok(!mutableRows({...table,fields:[{...number,readonly:true}]}));
  assert.ok(!mutableRows({...table,scan:{}}));
});

test('cell sources follow stable IDs, not array indices in the edited data', () => {
  const base = {t:[{_id:'first',n:8},{...row,n:3}]};
  const sources = {bindings:{t:{path:'prices.xlsx',version:'v1',sheet:'P',firstRow:4,fields:{n:'Price'},columns:['A','Price']}}};
  const it = cellInfo(table,row,number,base,sources);
  assert.equal(it.line,5); assert.equal(it.original,3); assert.equal(it.column,'Price'); assert.equal(it.changed,true);
  assert.equal(cellInfo(table,{...row,_id:'new'},number,base,sources).line,undefined);
  assert.equal(cellInfo(table,row,status,base,sources).path,undefined);
  assert.equal(cellInfo(table,row,number,base,{}).path,undefined);
  Object.assign(sources.bindings.t,{kind:'xlsx',columns:[...Array(26).fill('X'),'Price'],formulaCells:['AA5']});
  const formula = cellInfo(table,row,number,base,sources);
  assert.equal(formula.cell,'AA5'); assert.equal(formula.fromFormula,true);
});

test('unfinished inputs and new records survive remount but cannot cross board or tab boundaries', () => {
  const owner={}, other={};
  const draft={kind:'input',view:'grid',table:'t',id:'3',field:'n',raw:'-'}, command=fieldAction(table,row,number,-1);
  storeDraft(owner,0,draft);
  assert.equal(tabDraft(owner,0),draft);
  assert.equal(tabDraft(owner,1),null);
  assert.equal(tabDraft(other,0),null);
  assert.equal(draftAllows(draft,command,'grid'),true);
  assert.equal(draftAllows(draft,command,'other'),false);
  for (const action of [{...command,id:'4'},{...command,field:'s'},{...command,table:'other'},
      ...['select','filter','remove','run','add'].map(type=>({...command,type}))]) assert.equal(draftAllows(draft,action,'grid'),false);
  const pending={kind:'add',table:'t',view:'form',values:{n:'1'}};
  storeDraft(owner,0,pending);
  assert.equal(tabDraft(owner,0).values.n,'1');
  assert.equal(draftAllows(pending,{type:'add',table:'t'},'form'),true);
  assert.equal(draftAllows(pending,command,'form'),false);
  storeDraft(owner,0,null);
  assert.equal(tabDraft(owner,0),null);
  assert.ok(draftAllows(null,command,'grid'));
});

test('board lane counts distinguish the current page from the full filtered group',()=>{
  const rows=[...Array(26).fill(row),{...row,s:null}];
  const groups=lanes(status,rows,pages(rows,0,25).items);
  assert.equal(groups.get('open').items.length,25); assert.equal(groups.get('open').total,26);
  assert.equal(groups.get('done').total,0); assert.equal(groups.get(null).total,1);
});

test('rich text only generates whitelisted token kinds and literal content', () => {
  const lines = richLines('# Title\n**bold** <img src=x> `code` [link](data:x)\n- entry');
  assert.deepEqual(lines.map(l => l.kind), ['h4','p','li']);
  const flat = lines.flatMap(line => line.tokens);
  assert.ok(flat.every(t => ['strong','code','em','span'].includes(t.kind)));
  assert.ok(flat.some(t => t.text.includes('<img src=x>')));
  assert.ok(flat.some(t => t.text.includes('data:x')));
});

test('layout order, external action gates and page containing active row', () => {
  const views = [{key:'a'},{key:'b'}];
  assert.deepEqual(arrange({views,layout:{columns:3,items:[{view:'b',span:2},{view:'a',span:1}]}}).map(i=>[i.view.key,i.span]),[['b',2],['a',1]]);
  const rows = Array.from({length:60},(_,i)=>({_id:String(i)}));
  assert.equal(pages(rows,30,25).items[0]._id, '50');
  assert.equal(pages(rows,1,25).count,3);
  const view = {table:'t',actions:['ok']};
  assert.ok(route(view,{type:'select',table:'t',id:'3'},true));
  assert.ok(!route(view,{type:'remove',table:'t',id:'3'},true));
  assert.ok(!route(view,{type:'edit',table:'other'},false));
  assert.ok(!route(view,{type:'run',key:'bad'},false));
  assert.ok(route(view,{type:'run',key:'ok'},false));
});

test('line segments break at gaps; numeric x stays proportional; units do not share an axis', () => {
  const rows = [0,1,3,9].map((x,i)=>({_id:`r${i}`, x, n:[-2,null,5,0][i], k:i}));
  const view = {x:'x',series:[{field:'n'},{field:'k',kind:'bar'}]};
  const axes = chartModel(view,rows,{n:'m',k:'kg'});
  assert.equal(axes.length,2); const s = axes[0].series[0];
  assert.deepEqual(s.segments.map(seg=>seg.length), [1,2]);
  assert.equal(s.points[2].row._id,'r3');
  assert.ok(Math.abs((s.points[1].x-s.points[0].x)/(s.points[2].x-s.points[0].x)-1/3)<1e-6);
  assert.ok(axes[0].zero > s.points[1].y && axes[0].zero < s.points[0].y);
  assert.deepEqual(chartModel(view,[],{}),[]);
  for (const n of [0,Number.MAX_VALUE,Number.MIN_VALUE,-1]) {
    const a = chartModel({x:'x',series:[{field:'n'}]},[{x:1,n},{x:1,n:-n}],{})[0];
    assert.ok(a.series[0].points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }
});

test('small series label actual horizontal samples when they fit and avoid overlapping neighbours',()=>{
  const labels = xs=>chartModel({x:'x',series:[{field:'n'}]},xs.map((x,i)=>({_id:String(i),x,n:2})),{})[0].ticks.map(t=>t.value);
  assert.deepEqual(labels([40,20,30,20,10,0]),[0,10,20,30,40]);
  assert.deepEqual(labels([0,1,100]),[0,25,50,75,100]);
});

test('chart overview preserves spikes, selection and multiple null gaps inside a single bucket',()=>{
  const rows=Array.from({length:4096},(_,i)=>({_id:String(i),x:i,n:i===11 || i===24 ? null : i===20 ? 100000 : i}));
  const series=chartModel({x:'x',series:[{field:'n'}]},rows,{},new Map(),80,rows[55])[0].series[0];
  assert.ok(series.points.length<=81);
  assert.equal(series.segments.length,3);
  for(const i of [0,20,55,4095]) assert.ok(series.points.some(p=>p.row===rows[i]));
});
