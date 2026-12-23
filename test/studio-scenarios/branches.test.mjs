import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initial, create, edit, memory, preview } from '../studio-store/fixtures.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { createStudioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { createScenarios } from '../../src/dshome/platform/studio/scenarios/index.mjs';
import { scenarioActions, trialData, updateDeltas, compareInputs } from '../../src/dshome/platform/studio/scenarios/model.mjs';
import { reset, selectScenario, readScenarios, persistScenario, previewData, application } from '../../src/dshome/platform/studio/scenarios/session.mjs';
import { evaluate, applyAction } from '../../src/dshome/platform/studio/engine/index.mjs';
import { reference } from '../../src/dshome/platform/studio/views/index.mjs';
import { chartModel } from '../../src/dshome/platform/studio/views/chart.mjs';
import { exportPackage } from '../../src/dshome/platform/studio/portable/index.mjs';

const stale = {code:'STALE'}, invalid = {code:'INVALID'};
const delta = (value=7) => ({table:'prices',id:'one',field:'value',value});
const branch = (name,value,baselineRevision=1) => ({id:randomUUID(),name,baselineRevision,version:0,deltas:[delta(value)]});
const record = () => {
  const {definition,data} = initial();
  return {id:'project',revision:1,definition,data,base:structuredClone(data)};
};

test('stable keys follow reordered records, edits coalesce, reset and do not mutate the board', () => {
  const board = record();
  board.data.prices.reverse();
  const before = structuredClone(board);
  const item = branch('甲',0);
  const values = trialData(board,item);
  assert.deepEqual(values.prices.map(r=>r.value),[10,0]);
  const actions = scenarioActions(board,item);
  assert.deepEqual(actions,[{type:'edit',...delta(0)}]);
  assert.deepEqual(applyAction(board.definition,board.data,{},actions[0]).data,values);
  assert.deepEqual(updateDeltas(board,item.deltas,delta(10)),[delta(10)]);
  assert.deepEqual(updateDeltas(board,item.deltas,delta(5)),[]);
  assert.deepEqual(board,before);
  assert.equal(typeof createScenarios,'function');
});

test('cross-table computations, plot series and scan points all reflect the same branch and baseline', () => {
  const board = record(), {definition,data} = board;
  definition.tables.push({key:'scan',label:'产量',scan:{field:'qty',min:1,max:30,step:1},fields:[
    {key:'qty',label:'件数',type:'number'},
    {key:'net',label:'收益',type:'number',formula:'qty * lookup(prices.ore, "x", prices.value) - 4'},
  ]});
  const view = {key:'plot',kind:'chart',title:'试算',table:'scan',x:'qty',series:[{field:'net'}]};
  definition.views.push(view);
  const branchB = branch('乙',8), branchA = branch('甲',6);
  const s = reset(board,[branchA,branchB],branchA.id);
  const trial = previewData(board,s,data);
  const diff = compareInputs(board,trial.data,trial.reference);
  assert.equal(diff.derived,31);
  assert.equal(diff.total,32);
  assert.equal(diff.items.length,12);
  assert.equal(compareInputs(board,trial.data,trial.reference,24).items.length,8);
  const third = diff.items.find(i=>i.table.key==='scan' && i.id==='scan:2');
  assert.deepEqual([third.before,third.after,third.change],[11,14,3]);
  const calculated = evaluate(definition,trial.data);
  const baseline = reference(definition,trial.reference);
  const [axis] = chartModel(view,calculated.rows.scan,calculated.units.scan,baseline.originals.get('scan'));
  assert.deepEqual(axis.series.map(series=>series.points[2].value),[14,11]);
  const comparison = previewData(board,{...s,against:branchB.id},data);
  assert.equal(evaluate(definition,comparison.reference).rows.scan[2].net,20);
  assert.equal(evaluate(definition,data).rows.scan[2].net,11);
});

test('original and current are distinct; an absent value, a true zero and an absent row stay distinct', () => {
  const board = record();
  board.base.prices[0].value=null;
  board.base.prices.pop();
  const data=trialData(board,branch('zero',0));
  const result=compareInputs(board,data,board.base);
  assert.deepEqual(result.items.map(i=>[i.before,i.after,i.change]),[[null,0,null],[null,-4,null],[undefined,10,null],[undefined,26,null]]);
  const selection=previewData(board,reset(board,[],'original'),board.data);
  assert.equal(selection.data.prices[0].value,null);
  assert.equal(selection.reference.prices[0].value,5);
});

test('forbidden and invalid numeric writes fail closed before storing or applying a branch', () => {
  const board = record(), item = branch('bad',7);
  const schema=board.definition.tables[0];
  schema.fields[1].min=0;
  for (const patch of [{field:'result'},{id:'missing'},{table:'missing'},{field:'ore'},{type:'edit'},
    ...[5,-1,null,'5',NaN,Infinity,false].map(value=>({value}))]) {
    assert.throws(()=>scenarioActions(board,{...item,deltas:[{...delta(),...patch}]}),invalid);
  }
  for (const deltas of [[],[delta(),delta(9)],Array(101).fill(delta())]) assert.throws(()=>scenarioActions(board,{...item,deltas}),invalid);
  for (const patch of [{readonly:true},{primary:'value'},{scan:{}}]) {
    const broken=structuredClone(board); Object.assign(broken.definition.tables[0],patch);
    assert.throws(()=>scenarioActions(broken,item),invalid);
  }
  schema.fields[1].readonly=true;
  assert.throws(()=>scenarioActions(board,item),invalid);
  assert.throws(()=>scenarioActions(board,{...item,baselineRevision:2}),stale);
  assert.throws(()=>scenarioActions(board,{...item,boardId:'other'}),stale);
});

test('create, edit, reload, explicit apply and save; no branch or runtime values enter portable definitions', async () => {
  const db=memory();
  const store=createStore(db), run=request=>store.run(request);
  const board=await run(create());
  const first=await persistScenario(run,board,branch('private-one',86429));
  const second=await persistScenario(run,board,branch('private-two',9));
  const updated=await persistScenario(run,board,{...second.list[1],name:'private-renamed'});
  assert.equal(updated.list[1].version,2);
  await assert.rejects(application(run,board,second.list[1]),stale);
  await store.close();
  const fresh=createStore(db), read=r=>fresh.run(r);
  const reopened=await read({action:'get',id:board.id});
  assert.deepEqual(reopened,board);
  const list=await readScenarios(read,reopened);
  assert.deepEqual(list,updated.list);
  const selected=await selectScenario(read,reopened,list,first.selected);
  assert.equal(previewData(reopened,selected,reopened.data).data.prices[0].value,86429);
  assert.doesNotMatch(exportPackage(reopened.definition),/private-|86429|prices\.xlsx/);
  const actions=await application(read,reopened,list[0]);
  assert.deepEqual(await read({action:'get',id:board.id}),board);
  const applied=await read({...edit(board),actions});
  assert.equal(applied.data.prices[0].value,86429);
  assert.equal(applied.base.prices[0].value,5);
  assert.doesNotMatch(exportPackage(applied.definition),/private-|86429/);
  await assert.rejects(application(read,board,list[0]),stale);
  await assert.rejects(application(read,applied,list[0]),stale);
  assert.equal((await persistScenario(read,applied,list[0],true)).list.length,1);
  await fresh.close();
});

test('source refresh leaves historical branches inspectable against exact old values but not applicable',async()=>{
  const store=createStore(memory()), run=r=>store.run(r);
  const board=await run(create());
  const {list,selected}=await persistScenario(run,board,branch('snapshot',7));
  const next=await run({...preview(board,[{_id:'new',ore:'x',value:15}]),action:'refresh',requestId:'refresh-1'});
  const s=await selectScenario(run,next,list,selected);
  assert.equal(s.history.revision,board.revision);
  const trial=previewData(next,s,next.data);
  assert.deepEqual([trial.reference.prices[0].value,trial.data.prices[0].value,next.data.prices[0].value],[5,7,15]);
  await assert.rejects(application(run,next,list[0]),stale);
  await assert.rejects(persistScenario(run,next,list[0]),stale);
  await store.close();
});

test('lost acknowledgement is reconciled once by exact UUID/version and contents, never re-sent',async()=>{
  const db=memory(), store=createStore(db), board=await store.run(create()), calls=[];
  db.after = name => { if(name==='experiments') throw Error('ack lost'); };
  const run=request=>{ calls.push(request.action); return store.run(request); };
  const result=await persistScenario(run,board,branch('lost',8));
  assert.deepEqual(calls,['saveScenario','scenarios']);
  assert.equal(result.list[0].version,1);
  const removed=await persistScenario(run,board,result.list[0],true);
  assert.deepEqual(removed.list,[]);
  assert.deepEqual(calls.slice(2),['deleteScenario','scenarios']);
  await store.close();
});

test('client tab owns trial state across selection; an explicit apply stages edits before the separate save',async()=>{
  const store=createStore(memory()), board=await store.run(create());
  const run=request=>store.run(parse(request));
  const app=createStudioSession({studio:run});
  try {
    const tab=app.open('desk',{id:board.id});
    await new Promise(resolve=>{
      const unsubscribe=tab.subscribe(()=>{
        if (!tab.read().busy) { unsubscribe(); resolve(); }
      });
    });
    const {instance}=tab.read(), item=branch('unpublished',7);
    tab.scenario(instance,{...reset(board,[]),dirty:true,draft:item});
    app.select(null); app.select(tab);
    assert.equal(tab.read().scenario.draft.name,item.name);
    assert.throws(()=>tab.applyScenario(instance,scenarioActions(board,item)),/STALE/);
    const result=await persistScenario(run,board,item);
    tab.scenario(instance,result);
    assert.deepEqual(tab.read().data,board.data);
    const edits=await application(run,board,result.list[0]);
    tab.applyScenario(instance,edits);
    assert.equal(tab.read().data.prices[0].value,7);
    assert.equal((await run({action:'get',id:board.id})).data.prices[0].value,5);
    await tab.edit();
    const saved=await run({action:'get',id:board.id});
    assert.equal(saved.data.prices[0].value,7);
    assert.equal(saved.base.prices[0].value,5);
    assert.equal(saved.revision,2);
    assert.equal(tab.read().scenario,null);
    tab.scenario(instance,result);
    assert.equal(tab.read().scenario,null);
  } finally { app.dispose(); await store.close(); }
});
