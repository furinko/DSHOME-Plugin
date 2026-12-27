import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEngine, toolFrame, toolGesture } from '../../src/dshome/platform/studio/engine/index.mjs';
import { importPackage, exportPackage } from '../../src/dshome/platform/studio/portable/index.mjs';
import { rehearse } from '../../src/dshome/platform/studio/maker/review.mjs';

async function portable(name) {
  const raw = await readFile(new URL('../../examples/workbenches/'+name+'.whale.json',import.meta.url),'utf8');
  const def = importPackage(raw);
  assert.deepEqual(JSON.parse(exportPackage(def)),JSON.parse(raw));
  return def;
}

// The public packages contain no rehearsal data. Replay the maker's complete
// original cases against the imported definitions, without a model or SDK.
for (const name of ['writing','reservations','pricing','review','cleanup']) {
  const def = await portable(name);
  const {default:cases} = await import('./products/'+name+'.mjs');
  for (const spec of cases) test(name+' · '+spec.name,()=>rehearse(def,spec));
}

// Independent oracles do not consult the maker's expectations or fixtures.
async function open(name) {
  const def = await portable(name);
  const engine = createEngine(def), state = new Map();
  let run = engine.evaluate({}), serial = 0;
  const frame = view=>toolFrame(run,view,state.get(view));
  const control = (view,key)=>frame(view).controls.get(key);
  function apply(action) {
    run = engine.applyAction(run.data,run.ui,action);
    assert.deepEqual(run.hardFaults,[]);
  }
  function use(view,key,value) {
    const change = toolGesture(frame(view),value===undefined?{key}:{key,value},()=>String(++serial));
    for (const action of change.actions) apply(action);
    state.set(view,change.state);
  }
  return {
    apply, use, control, value:(view,key)=>control(view,key).value,
    get data(){return run.data;}, get rows(){return run.rows;},
    reopen() { state.clear(); run=createEngine(def).evaluate(JSON.parse(JSON.stringify(run.data))); },
  };
}

test('写作室按码点统计长文，重开后旧稿只能另存',async()=>{
  const app = await open('writing'), write = (...args)=>app.use('desk',...args);
  const body = '甲\n　𠮷'.repeat(3000);
  write('title','观察记录');
  write('body',body);
  write('target',6000);
  assert.equal(app.value('desk','chars'),6000);
  assert.equal(app.value('desk','minutes'),20);
  assert.equal(app.value('desk','gap'),'正好达标');
  write('publish');
  app.reopen();
  write('library'); write('open_1'); write('restore');
  const previous = app.data.editions[0].body;
  write('body',previous+'🐋'); write('publish');
  assert.deepEqual(app.data.editions.map(r=>[r.version,r.body,r.chars,r.minutes]),
    [[1,body,6000,20],[2,previous+'🐋',6001,21]]);
});

test('订座按行排列，满座重开后禁止覆盖，取消再订只改一处',async()=>{
  const app=await open('reservations'), click=(...args)=>app.use('hall',...args);
  for (let i=1;i<=24;i++) {
    click('seat'+i);
    assert.equal(app.control('hall','book').disabled,true);
    click('visitor','访客'+i);
    click('book');
  }
  app.reopen();
  assert.equal(app.value('hall','remaining'),0);
  click('seat15');
  assert.equal(app.value('hall','location'),'3排3座');
  assert.throws(()=>click('book'),{code:'CONDITION'});
  click('cancel'); click('keep');
  assert.equal(app.value('hall','holder'),'访客15');
  click('cancel'); click('release');
  assert.equal(app.value('hall','remaining'),1);
  click('visitor','新访客'); click('book'); app.reopen();
  assert.equal(app.data.tickets.length,24);
  for(let i=1;i<=24;i++) assert.equal(app.value('hall','owner'+i),i===15?'新访客':'访客'+i);
});

test('打样成本的每个扫描点都与独立计算一致，参数可复用',async()=>{
  const app=await open('pricing');
  app.apply({type:'add',table:'pricing',id:'one',values:{setup:75,material:1.5,loss:12}});
  for(const fixed of [75,0,134.25]) {
    app.apply({type:'edit',table:'pricing',id:'one',field:'setup',value:fixed});
    app.reopen();
    assert.deepEqual(app.rows.batches.map(r=>r.qty),[50,100,150,200,250,300]);
    for(const r of app.rows.batches) {
      const total=fixed+1.68*r.qty;
      assert.equal(r.total,Number(total.toFixed(6)));
      assert.equal(r.each,Number((total/r.qty).toFixed(6)));
    }
  }
  assert.deepEqual(Object.keys(app.data),['pricing']);
});

test('稿件退修后必须重新送审，终态无法再次退修',async()=>{
  const app=await open('review'), values={title:'远方',author:'海风'};
  const add={type:'add',table:'papers',id:'one',values};
  const run=key=>app.apply({type:'run',key,id:'one'});
  assert.throws(()=>app.apply({...add,values:{...values,status:'通过'}}),{code:'TRANSITION'});
  app.apply(add);
  run('returnForRevision'); app.reopen();
  assert.throws(()=>run('approve'),{code:'CONDITION'});
  run('resubmit'); run('approve'); app.reopen();
  assert.throws(()=>run('returnForRevision'),{code:'CONDITION'});
  assert.equal(app.data.papers[0].status,'通过');
});

test('批量清洗支持混合换行、前导零、重复项回查，保存内容独立于筛选',async()=>{
  const app=await open('cleanup'), use=(...args)=>app.use('clean',...args);
  const input=Array.from({length:2500},(_,i)=>i===2499?' X10 ':i===23?' x05 ':'X'+String(i).padStart(2,'0'));
  const expected=[...new Set(input.map(s=>s.toUpperCase().trim()))].join('\n');
  use('raw',input.join('\n'));
  use('duplicatesOnly',true);
  assert.equal(app.value('clean','result'),'X05\nX10');
  use('title','往期'); use('save'); use('clear');
  use('raw',' a-1\n  \rZ b\r\nA-1 ');
  use('title','本期'); use('save'); app.reopen();
  assert.equal(app.value('archive','result'),'A-1\nZ B');
  app.use('archive','batch','往期');
  assert.equal(app.value('archive','result'),expected);
  assert.equal(app.value('archive','removed'),2);
});
