import test from 'node:test';
import assert from 'node:assert/strict';
import { actionEnabled, applyAction, createEngine, ENGINE_LIMITS, evaluate, formulaTables,
  renameFormulaTables, selectedRow, validateData, validateDefinition, viewRows, viewVisible } from '../../src/dshome/platform/studio/engine/index.mjs';
const field = (key,type='number',props={}) => ({key,label:key,type,...props});
const formula = (key,formula,props={}) => field(key,'number',{formula,...props});
const table = (key,fields,props={}) => ({key,label:key,fields,...props});
const view = (key,table,kind='table',props={}) => ({key,title:key,kind,table,...props});
const definition = (tables,views = [view('page',tables[0].key)],props={}) => ({version:3,name:'测试',tables,views,...props});
const bad = (fn,code) => assert.throws(fn,e => !!e.path && e.code === code);
const demoRows = () => ({prices:[{_id:'p',ore:'铜',price:5},{_id:'q',ore:'铁',price:0}],
  layers:[{_id:'first',ore:'铜',quantity:3,cost:4},{_id:'next',ore:'铁',quantity:2,cost:1}]});
function demo() {
  return definition([
    table('layers',[field('ore','text'),field('quantity','number',{unit:'件'}),field('cost','number',{unit:'币'}),
      formula('net','quantity*lookup(prices.ore, ore, prices.price)-cost'),formula('square','quantity^2')]),
    table('prices',[field('ore','text'),field('price','number',{unit:'币/件'}),formula('volume','sum(layers.quantity,layers.ore,ore)'),
      formula('total','sum(layers.net,layers.ore,ore)')],{primary:'ore'}),
  ],[view('graph','layers','chart',{x:'ore',series:[{field:'net',kind:'bar',color:'#aaff33'}]}),view('rates','prices','form')],
  {layout:{columns:3,items:[{view:'rates',span:1},{view:'graph',span:2}]}});
}

test('lookup + grouped sum + quantity dimensions, price 5→6 updates linked results only',()=>{
  const input = demoRows(), d = demo(), engine = createEngine(d);
  const result = engine.evaluate(input);
  assert.deepEqual(result.rows.layers.map(r => r.net),[11,-1]);
  assert.equal(result.units.layers.net,'币'); assert.equal(result.units.layers.square,'件^2');
  assert.deepEqual(result.rows.prices.map(r => r.total),[11,-1]);
  assert.equal(result.issues.length,0);
  const changed = engine.applyAction(input,{}, {type:'edit',table:'prices',id:'p',field:'price',value:6});
  assert.equal(changed.rows.layers[0].net,14);
  assert.equal(changed.rows.prices[0].total,14);
  assert.ok(changed.stats.reused >= 4);
  assert.equal(input.prices[0].price,5); assert.equal(result.rows.layers[0].net,11);
  assert.equal(Object.hasOwn(changed.data.layers[0],'net'),false);
  assert.equal(engine.evaluate(changed.data).stats.computed,0);
  input.prices.reverse(); input.prices[1].price=8;
  assert.deepEqual(engine.evaluate(input).rows,evaluate(d,input).rows);
});
test('unknowns never become zero, grouped holes, duplicate primary and unit mismatch',()=>{
  const data = demoRows(); data.prices.shift();
  const result = evaluate(demo(),data);
  assert.equal(result.rows.layers[0].net,null); assert.equal(result.issues[0].code,'LOOKUP');
  assert.equal(result.issues[0].row,'first');
  data.prices.push({_id:'z',ore:'铁',price:1});
  bad(()=>evaluate(demo(),data),'DUPLICATE');
  const wrong = demo(); wrong.tables[1].fields[1].unit='币/公斤';
  bad(()=>validateDefinition(wrong),'UNIT');
});
test('strict aggregates, both arities of min/max, empty groups and missing values',()=>{
  const d = definition([table('raw',[field('n'),field('key','text')]),table('stats',[
    field('key','text'), ...['min','max','sum','avg','count'].map(op => formula(op,`${op}(raw.n,raw.key,key)`)),
    formula('limit','min(4,max(0,sum(raw.n)))'),formula('all','count(raw.n)')])]);
  const stats = [{_id:'a',key:'x'},{_id:'b',key:'y'}],raw = [{_id:'a',key:'x',n:2},{_id:'b',key:'x',n:3}];
  const r = evaluate(d,{raw,stats}).rows.stats;
  assert.deepEqual(r[0],{...stats[0],min:2,max:3,sum:5,avg:2.5,count:2,limit:4,all:2});
  assert.equal(r[1].count,0); assert.equal(r[1].sum,null);
  raw[1].n = null;
  const partial = evaluate(d,{raw,stats}).rows.stats;
  assert.equal(partial[0].sum,null); assert.equal(partial[0].count,null); assert.equal(partial[1].count,0);
  assert.equal(partial[0].all,null); assert.equal(partial[0].limit,null);
  assert.equal(evaluate(d,{stats}).rows.stats[0].all,0);
});
test('bounded fractional scan, singleton dependencies, immutable virtual rows',()=>{
  const d = definition([table('scan',[field('x'),formula('value','round(x * p.y, 2)')],{scan:{field:'x',min:0,max:0.3,step:0.1}}),
    table('p',[field('y')],{singleton:true})]);
  const data={p:[{_id:'1',y:3}]};
  const e=createEngine(d), r=e.evaluate(data);
  assert.deepEqual(r.rows.scan.map(x=>x.value),[0,0.3,0.6,0.9]);
  assert.equal(Object.hasOwn(r.data,'scan'),false);
  bad(()=>e.applyAction(data,{}, {type:'edit',table:'scan',id:r.rows.scan[0]._id,field:'x',value:3}),'READONLY');
  bad(()=>e.evaluate({...data,scan:[]}),'READONLY');
  data.p[0].y=6; assert.equal(e.evaluate(data).rows.scan.at(-1).value,1.8);
  d.tables[0].scan.max=100000; bad(()=>validateDefinition(d),'LIMIT');
});
test('formula interpreter is lazy and typed; conversion, precision, power, text, overflow',()=>{
  const d=definition([table('t',[
    field('v','number',{unit:'米'}),formula('cm','convert(v,100,"厘米")',{unit:'厘米',precision:1}),
    formula('a','if(!false && 1<2, round(1.005,2), 1/0)'),formula('b','-2^2+2^3^2'),
    formula('c','abs(-3)+ceil(.2)+floor(1.99)'),formula('d','1/(2-2)'),formula('big','1e300*1e100'),
    formula('missing','coalesce(m,8)'),field('m'),field('msg','text',{formula:`if(missing >= 7, 'good', "bad")`})])]);
  const r=evaluate(d,{t:[{_id:'x',v:1.234}]});
  assert.deepEqual(r.rows.t[0],{_id:'x',v:1.234,cm:123.4,a:1.01,b:508,c:5,d:null,big:null,missing:8,m:null,msg:'good'});
  assert.deepEqual(r.issues.map(i=>i.code),['DIV_ZERO','NON_FINITE']);
});
function publication() {
  return definition([table('authors',[field('name','text')]),table('chapters',[field('author','text'),field('body','richtext'),
    field('status','enum',{options:['稿件','待审','通过'],default:'稿件',transitions:[['稿件','待审'],['待审','通过']]}),field('rank'),field('prior')])],
    [view('authorsView','authors','list'),view('detail','chapters','text',{link:{table:'authors',field:'author',target:'name'},visibleWhen:"status != '通过'"}),
      view('board','chapters','board',{group:'status',actions:['publish'],sort:{field:'rank',desc:true}})],
    {actions:[{key:'publish',label:'通过',table:'chapters',when:`status == '待审'`,effects:[
      {type:'transition',field:'status',formula:`'通过'`},{type:'set',field:'rank',formula:'rank+1'},{type:'set',field:'prior',formula:'rank'}]}]});
}
test('editorial: one record, many views; linked selection, filtering and action guard',()=>{
  const d=publication(),engine=createEngine(d);
  const data = {authors:[{_id:'a',name:'甲'},{_id:'b',name:'乙'}],chapters:[{_id:'one',body:'# 文字',author:'甲',status:'稿件',rank:1},{_id:'two',author:'乙',status:'待审',rank:2}]};
  const [authors,detail,board] = d.views;
  let r=engine.evaluate(data);
  assert.equal(selectedRow(r,detail)._id,'one'); assert.equal(viewRows(r,board)[0]._id,'two');
  assert.equal(actionEnabled(r,'publish','one'),false); assert.equal(actionEnabled(r,'publish','two'),true);
  bad(()=>engine.applyAction(data,{}, {type:'run',key:'publish',id:'one'}),'CONDITION');
  for (const [type,code] of [['edit','TRANSITION'],['transition','TRANSITION']]) bad(()=>engine.applyAction(data,{}, {type,table:'chapters',id:'one',field:'status',value:'通过'}),code);
  r=engine.applyAction(data,{}, {type:'select',table:'authors',id:'b'});
  assert.equal(selectedRow(r,detail)._id,'two'); assert.equal(viewVisible(r,detail),true);
  r=engine.applyAction(data,r.ui,{type:'run',key:'publish',id:'two'});
  assert.equal(viewVisible(r,detail),false); assert.equal(viewRows(r,board)[0].rank,3);
  assert.equal(viewRows(r,board)[0].prior,2); assert.equal(viewRows(r,board)[0].status,'通过');
  r=engine.applyAction(r.data,r.ui,{type:'filter',table:'authors',value:'甲'});
  assert.equal(selectedRow(r,authors)._id,'a'); assert.equal(viewRows(r,detail)[0].body,'# 文字');
  assert.equal(data.chapters[1].status,'待审');
});
test('new row respects initial status, immutable inputs, stale selection removed',()=>{
  const d=publication();
  const add={type:'add',table:'chapters',id:'new',values:{body:'abc'}};
  const r=applyAction(d,{}, {},add);
  assert.equal(r.data.chapters[0].status,'稿件');
  bad(()=>applyAction(d,{}, {},{...add,values:{status:'通过'}}),'TRANSITION');
  const r2=applyAction(d,r.data,r.ui,{type:'transition',table:'chapters',id:'new',field:'status',value:'待审'});
  assert.equal(r2.rows.chapters[0].status,'待审');
  const r3=applyAction(d,r2.data,r2.ui,{type:'remove',table:'chapters',id:'new'});
  assert.deepEqual(r3.ui.selected,{}); assert.deepEqual(r3.data.chapters,[]);
});
test('rename tables preserves literals, locals and spacing during composition',()=>{
  const input = `if(a == 't.y', sum( t . x ), lookup(tt.id,a,tt.x))`;
  assert.deepEqual(formulaTables(input),['t','tt']);
  assert.equal(renameFormulaTables(input,{t:'t2',tt:'z'}),`if(a == 't.y', sum( t2 . x ), lookup(z.id,a,z.x))`);
});
test('reject executable syntax, dependency cycles, invalid types, forged data, unsafe descriptors',()=>{
  const expr = formulaText => validateDefinition(definition([table('t',[field('a'),formula('b',formulaText)])]));
  for (const input of ['a.toString()', 'a[0]', '`bad`', '(()=>0)()', 'constructor(1)', 'Math.random()', 'a;0', 'a?.x', 'foo(2)', 'a=5', 'a+']) assert.throws(()=>expr(input),e=>!!e.code && !!e.path);
  bad(()=>expr('b+1'),'CYCLE'); bad(()=>expr('a+true'),'TYPE'); bad(()=>expr('t.a'),'RELATION');
  bad(()=>expr('('.repeat(60)+'a'+')'.repeat(60)),'LIMIT');
  const mutual=definition([table('a',[formula('x','sum(b.y)')]),table('b',[formula('y','sum(a.x)')])]);
  bad(()=>validateDefinition(mutual),'CYCLE');
  const d=demo(),data=demoRows();
  bad(()=>validateData(d,JSON.parse('{"__proto__":{"poison":true}}')),'INVALID');
  bad(()=>validateData(d,{get layers(){throw Error('getter invoked');}}),'INVALID');
  bad(()=>validateData(d,{layers:[{_id:'x',net:42}]}),'INVALID');
  bad(()=>applyAction(d,data,{}, {type:'edit',table:'layers',id:'first',field:'net',value:123}),'READONLY');
  bad(()=>applyAction(d,data,{}, {type:'run',key:'unknown',id:'first',table:'layers'}),'INVALID');
  const cyclic={}; cyclic.loop=cyclic; bad(()=>validateData(d,cyclic),'INVALID');
});
test('reject bad layout, chart, extension/version, missing keys and extra keys',()=>{
  const invalid = change => { const d=demo(); change(d); assert.throws(()=>validateDefinition(d),e=>!!e.code && !!e.path); };
  invalid(d=>d.layout.items[1].view='rates'); invalid(d=>d.layout.items[1].span=4);
  invalid(d=>d.views[0].series[0].field='ore'); invalid(d=>d.views[0].series[0].color='url(x)');
  invalid(d=>d.views[0].click='script'); invalid(d=>d.extensions=[{key:'canvas',version:2}]);
  invalid(d=>d.extensions=[{key:'runtime',version:1}]); invalid(d=>d.tables[0].fields.push(field('ore')));
  invalid(d=>d.tables[0].primary='net'); invalid(d=>d.tables[1].primary='price');
  invalid(d=>d.tables[1].fields[1].unit='kg*'); invalid(d=>d.name='x'.repeat(ENGINE_LIMITS.definitionBytes));
});
test('linked views honor parent sort, upstream constraints, stale selection, filters, cycles',()=>{
  const keys=['A','B','C'];
  const views=keys.map((k,i)=>view(k,k,'table',i ? {link:{table:keys[i-1],field:'num',target:'num'}} : {sort:{field:'num'}}));
  const d=definition(keys.map(k=>table(k,[field('num')])),views);
  const data=Object.fromEntries(keys.map(k=>[k,[{_id:'r2',num:2},{_id:'r1',num:1}]]));
  const selected=ui=>{const r=evaluate(d,data,ui);return views.map(v=>selectedRow(r,v)?.num);};
  assert.deepEqual(selected({}),[1,1,1]);
  assert.deepEqual(selected({selected:{A:'r1',B:'r2'}}),[1,1,1]);
  assert.deepEqual(selected({filters:{A:'2'}}),[2,2,2]);
  assert.deepEqual(selected({filters:{B:'2'}}),[1,undefined,undefined]);
  views.push(view('Asecond','A','list',{sort:{field:'num',desc:true}}));
  assert.deepEqual(selected({}),[1,1,1,1]);
  views[0].link={table:'C',field:'num',target:'num'};
  bad(()=>validateDefinition(d),'CYCLE');
});
test('coalesce cannot hide arithmetic faults; round ties away from zero',()=>{
  const d=definition([table('raw',[field('n'),formula('direct','coalesce(1/n,99)'),formula('dependent','coalesce(direct,1)'),formula('negative','round(-1.5)'),formula('decimal','round(-1.005,2)'),formula('precision','-2.5',{precision:0})])]);
  const r=evaluate(d,{raw:[{_id:'x',n:0},{_id:'y',n:null}]});
  assert.deepEqual(r.rows.raw[0],{_id:'x',n:0,direct:null,dependent:null,negative:-2,decimal:-1.01,precision:-3});
  assert.equal(r.rows.raw[1].direct,99);
  assert.deepEqual(r.issues.map(i=>i.code),['DIV_ZERO','DIV_ZERO']);
});

test('registered extension references validated local fields, unknown bindings rejected',()=>{
  const d=demo(); d.extensions=[{key:'canvas',version:1}];
  d.views[0]=view('graph','layers','extension',{extension:'canvas',config:{width:160,height:160,marks:[{type:'circle',x:{field:'quantity'},y:20,r:4}]}});
  assert.deepEqual(validateDefinition(d),d);
  d.views[0].config.marks[0].x.field='price'; assert.throws(()=>validateDefinition(d));
});

test('decimal ticks cross true zero, preserve tiny values and infer negative unit powers',()=>{
  const d=definition([table('points',[field('x'),formula('inv','1/x'),formula('flag','if(x==0,1,0)')],{scan:{field:'x',min:-0.3,max:0.3,step:0.1}}),
    table('tiny',[field('n','number',{unit:'米'}),formula('square','n^2',{unit:'米^2'}),formula('inv','n^-1')],{scan:{field:'n',min:1e-17,max:3e-17,step:1e-17}})]);
  const r=evaluate(d,{});
  assert.deepEqual(r.rows.points.map(p=>p.x),[-0.3,-0.2,-0.1,0,0.1,0.2,0.3]);
  assert.equal(r.rows.points[3].inv,null); assert.equal(r.rows.points[3].flag,1);
  assert.equal(r.issues[0].code,'DIV_ZERO'); assert.equal(r.units.tiny.inv,'1/米');
  assert.deepEqual(r.rows.tiny.map(x=>x.n),[1e-17,2e-17,3e-17]);
});
test('same null value with distinct error invalidates local and aggregate caches',()=>{
  const d=definition([table('t',[field('n'),formula('base','1/n'),formula('out','coalesce(base,9)')]),
    table('summary',[formula('total','coalesce(sum(t.base),3)')],{singleton:true})]);
  const e=createEngine(d), data={t:[{_id:'a',n:null}],summary:[{_id:'s'}]};
  const first=e.evaluate(data);
  assert.equal(first.rows.t[0].out,9); assert.equal(first.rows.summary[0].total,3);
  data.t[0].n=0;
  const second=e.evaluate(data);
  assert.equal(second.rows.t[0].out,null); assert.equal(second.rows.summary[0].total,null);
  assert.deepEqual(second.issues.map(i=>i.code),['DIV_ZERO','DIV_ZERO','DIV_ZERO']);
  data.t[0].n=null;
  assert.deepEqual(e.evaluate(data).rows,first.rows);
});

test('truncated missing-only diagnostics stay bounded without inventing a hard fault',()=>{
  const limit = ENGINE_LIMITS.issues;
  const d = definition([table('t',[field('n'),formula('value','1/n')])]);
  const t = Array.from({length:limit+1},(_,i)=>({_id:`source-${i}`}));
  const {issues,hardFaults} = evaluate(d,{t});
  assert.deepEqual(hardFaults,[]);
  assert.equal(issues.length,limit+1);
  assert.ok(issues.slice(0,limit).every((issue,i)=>issue.code==='MISSING' && issue.row===t[i]._id));
  assert.deepEqual(issues.at(-1),{code:'TRUNCATED',path:'issues',message:'另有 1 条问题未展示'});
});

test('truncation retains first hard fault location even after a full page of missing values',()=>{
  const limit = ENGINE_LIMITS.issues;
  const engine = createEngine(definition([table('t',[field('n'),formula('value','1/n',{min:0})])]));
  const t = Array.from({length:limit},(_,i)=>({_id:`source-${i}`}));
  t.push({_id:'first',n:0});
  const initial = engine.evaluate({t});
  assert.equal(initial.issues.length,limit+1);
  assert.deepEqual(initial.issues.at(-2),{code:'DIV_ZERO',message:'除数为零',table:'t',row:'first',field:'value',path:`rows.t[${limit}].value`});
  assert.equal(initial.issues.at(-1).code,'TRUNCATED');
  t.push({_id:'later',n:-1},{_id:'last',n:0});
  for (const [n,code] of [[0,'DIV_ZERO'],[-1,'RANGE'],[Number.MIN_VALUE,'NON_FINITE']]) {
    t[limit].n = n;
    const {issues} = engine.evaluate({t});
    assert.equal(issues.length,limit+1);
    assert.equal(issues.at(-2).code,code);
    assert.equal(issues.at(-2).row,'first');
    assert.deepEqual(issues.at(-1),{code:'TRUNCATED',path:'issues',message:'另有 3 条问题未展示'});
  }
});

test('hardFaults reports each formula column once across truncation, cache hits and repairs',()=>{
  const engine = createEngine(definition([
    table('a',[field('n'),formula('inverse','1/n',{min:0}),formula('limited','n+1',{max:0})]),
    table('b',[field('n'),formula('inverse','1/n')]),
  ]));
  const a = Array.from({length:ENGINE_LIMITS.issues},(_,i)=>({_id:String(i)}));
  a.push({_id:'zero',n:0},{_id:'low',n:-1});
  const data = {a,b:[{_id:'tiny',n:Number.MIN_VALUE},{_id:'zero',n:0}]};
  const expected = [{table:'a',field:'inverse',code:'DIV_ZERO'},{table:'a',field:'limited',code:'RANGE'},
    {table:'b',field:'inverse',code:'NON_FINITE'}];
  const first = engine.evaluate(data);
  assert.deepEqual(first.hardFaults,expected);
  assert.equal(first.issues.filter(i=>i.code!=='MISSING' && i.code!=='TRUNCATED').length,1);
  first.hardFaults.length = 0;
  const cached = engine.evaluate(data);
  assert.equal(cached.stats.computed,0);
  assert.deepEqual(cached.hardFaults,expected);
  const edited = engine.applyAction(data,{}, {type:'edit',table:'a',id:'zero',field:'n',value:null});
  assert.deepEqual(edited.hardFaults,[{table:'a',field:'inverse',code:'RANGE'},expected[2]]);
  assert.deepEqual(engine.evaluate({a:a.slice(0,-2)}).hardFaults,[]);
});

test('run constraint failure names the effect target but edit keeps its own type contract',()=>{
  const d = definition([table('t',[field('n'),field('target','number',{max:2})])],undefined,
    {actions:[{key:'copy',label:'copy',table:'t',effects:[{type:'set',field:'n',formula:'1'},{type:'set',field:'target',formula:'n'}]}]});
  const engine = createEngine(d), data = {t:[{_id:'r',n:3,target:0}]};
  const edit = {type:'edit',table:'t',id:'r',field:'target',value:3};
  assert.throws(()=>engine.applyAction(data,{}, {type:'run',key:'copy',id:'r'}),{code:'RANGE',path:'action.target'});
  assert.deepEqual(data.t[0],{_id:'r',n:3,target:0});
  assert.throws(()=>engine.applyAction(data,{},edit),{code:'TYPE',path:'action.value'});
  assert.equal(engine.applyAction(data,{}, {...edit,value:2}).data.t[0].target,2);
});
