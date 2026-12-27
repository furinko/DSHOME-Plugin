import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { createStore, prepareRevision } from '../../src/dshome/platform/studio/store/index.mjs';
import { openSources } from '../../src/dshome/platform/studio/sources/index.mjs';
import { evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { emptyState, applyCommand } from '../../src/dshome/platform/core/index.mjs';

// Use a profile-free memory backend. Real store manifests, pages, engine, portable
// and source adapters are used, but no DSH profile, credential or model is touched.
function memory() {
  const domains = new Map();
  return { async open({name,tables}) {
    if (!domains.has(name)) domains.set(name,new Map());
    const state = domains.get(name);
    return { close() {}, table(key) {
      const schema = tables[key].valueSchema;
      return { get:id=>structuredClone(state.get(id)), keys:()=>state.keys(), entries:()=>state.entries(),
        async put(id,value) { state.set(id,schema.parse(value)); },
        async deleteMany(ids) { for (const id of ids) state.delete(id); } };
    } };
  } };
}
const definition = {version:3,name:'经营',tables:[{key:'orders',label:'订单',primary:'sku',fields:[
  {key:'sku',label:'货号',type:'text'}, {key:'price',label:'单价',type:'number'},
  {key:'net',label:'净收益',type:'number',formula:'price*3-4'},
]}],views:[{key:'grid',title:'明细',kind:'table',table:'orders'}]};
const data = {orders:[{_id:'A1',sku:'A1',price:5}]};
const save = ({jobId,revision},requestId) => ({action:'confirm',confirm:true,jobId,revision,requestId});
const change = (id,expectedRevision) => ({ action:'edit',id,expectedRevision,requestId:'change',
  actions:[{type:'edit',table:'orders',id:'A1',field:'price',value:6}] });
async function finish(run, r) {
  let result = await run(r);
  const deadline = Date.now() + 5000;
  while (result.status === 'running' && Date.now() < deadline) {
    await delay(2);
    result = await run({action:'poll',jobId:result.jobId});
  }
  return result;
}

test('official entry denies an unlisted model and drains even with a stuck catalog; no Agent fallback', async t => {
  const requested = [];
  const llm = {listProviders:()=>[{id:'fake'}], listModels:async()=>[{provider:'fake',id:'allowed'}]};
  const h = createStudioHost({storageDomain:memory(), get(name){requested.push(name);return name === 'llm' ? llm : null;}});
  t.after(()=>h.dispose());
  const r = {action:'start',model:'absent',prompt:'收入 / 耗时 再乘 60',provider:'fake',consent:true};
  assert.equal((await finish(h.run,r)).status,'failed');
  assert.deepEqual(requested,['llm']);
  const unavailable = await finish(h.run,{...r,model:'allowed'});
  assert.equal(unavailable.status,'failed');
  assert.match(unavailable.error,/Agent.*不可用/);
  llm.listModels = () => new Promise(()=>{});
  assert.equal((await h.run(r)).status,'running');
  await h.dispose();
  await assert.rejects(h.run({action:'list'}),{code:'DENIED'});
});

test('real host without any Agent or LLM: preview, edit with CAS, revision, reopen, share, compose, restore, legacy copy', async t => {
  const storageDomain = memory();
  const legacy = applyCommand(emptyState(), {type:'create',app:{name:'旧例',modules:[{kind:'notes',key:'notes',title:'笔记'}]}});
  const host = createStudioHost({storageDomain},{loadLegacy:async()=>legacy});
  t.after(()=>host.dispose());
  const {run} = host;
  const old = await run({action:'upgrade',boardId:legacy.boards[0].id});
  assert.ok(old.draft.mappings.length);
  const preview = await run({action:'manual',definition,data,project:'经营'});
  assert.equal((await run({action:'list'})).boards.length,0);
  const board = await run(save(preview,'new'));
  const {id} = board;
  assert.equal(evaluate(board.definition,board.data).rows.orders[0].net,11);
  const changed = await run(change(id,1));
  assert.equal(evaluate(changed.definition,changed.data).rows.orders[0].net,14);
  assert.equal(changed.base.orders[0].price,5);
  await assert.rejects(run({...change(id,1),requestId:'stale'}),{code:'STALE'});
  const next = await run({action:'manual',id,expectedRevision:2,definition:{...definition,name:'改名'}});
  assert.equal(next.draft.data.orders[0].price,6);
  assert.equal(next.draft.base.orders[0].price,5);
  const renamed = await run(save(next,'rename'));
  assert.equal(renamed.name,'改名');
  await host.dispose();
  const second = createStudioHost({storageDomain});
  t.after(()=>second.dispose());
  assert.deepEqual(await second.run({action:'get',id}),renamed);
  assert.deepEqual((await second.run({action:'receipt',requestId:'rename'})).board,renamed);
  assert.equal((await second.run({action:'history',id})).boards.length,3);
  assert.equal((await second.run({action:'restore',id,expectedRevision:3,revision:1,requestId:'restore',confirm:true})).data.orders[0].price,5);
  const {text} = await second.run({action:'export',id,revision:4});
  assert.ok(!text.includes('A1'));
  assert.deepEqual((await second.run({action:'import',text})).draft.data,{});
  const combo = await second.run({action:'compose',name:'独立',selections:[{id,revision:4,keys:['grid']}]});
  assert.equal(combo.draft.definition.views.length,1);
  assert.deepEqual(combo.draft.data,{});
});

test('real scenario storage is isolated from board versions and portable package; stale writes and deletes are rejected', async t => {
  const h = createStudioHost({storageDomain:memory()});
  t.after(()=>h.dispose());
  const {run} = h;
  const board = await run(save(await run({action:'manual',definition,data}),'board'));
  const {id} = board;
  const scenario = {id:'39a60c51-1af5-405e-8602-47039eee282f',name:'预案甲',baselineRevision:1,version:0,
    deltas:[{table:'orders',id:'A1',field:'price',value:7}]};
  const command = {action:'saveScenario',id,expectedRevision:1,scenario};
  const result = await run(command);
  assert.equal(result.scenarios[0].version,1);
  assert.deepEqual(await run({action:'scenarios',id}),result);
  assert.deepEqual(await run({action:'get',id}),board);
  assert.doesNotMatch((await run({action:'export',id,revision:1})).text,/预案甲/);
  await assert.rejects(run(command),{code:'STALE'});
  await run(change(id,1));
  await assert.rejects(run({...command,scenario:result.scenarios[0]}),{code:'STALE'});
  const remove = {action:'deleteScenario',id,expectedRevision:2,scenarioId:scenario.id,version:1};
  assert.deepEqual(await run(remove),{scenarios:[]});
  await assert.rejects(run(remove),{code:'STALE'});
});

test('amend is atomic: no provenance replacement, no reinterpretation of raw units and no stale checks', async t => {
  const h = createStudioHost({storageDomain:memory()});
  t.after(()=>h.dispose());
  const {run} = h;
  const {jobId,revision} = await run({action:'manual',definition,data});
  const amend = {action:'amend',jobId,revision,definition};
  await assert.rejects(run({...amend,evidence:[]}),{code:'INVALID'});
  const invalid = structuredClone(definition);
  invalid.tables[0].fields[1].unit = 'kg';
  await assert.rejects(run({...amend,definition:invalid}),{code:'INVALID'});
  await assert.rejects(run({...amend,definition:{...definition,tables:[]}}),{code:'INVALID'});
  const good = structuredClone(definition);
  good.tables[0].fields[2].formula = 'price*2';
  const job = await run({...amend,definition:good});
  assert.equal(job.revision,2);
  assert.deepEqual(job.draft.checks,[]);
  assert.match(job.draft.warnings.join(''),/复核/);
  await assert.rejects(run(save({jobId,revision},'stale')),{code:'STALE'});
  const board = await run(save(job,'next'));
  assert.equal(evaluate(board.definition,board.data).rows.orders[0].net,10);
});

async function syntheticRoot(t) {
  const root = await mkdtemp(join(tmpdir(),'whale-studio-host-'));
  t.after(async()=>{
    assert.equal(dirname(root),resolve(tmpdir()));
    assert.match(basename(root),/^whale-studio-host-[a-zA-Z0-9]{6}$/);
    await rm(root,{recursive:true});
  });
  return root;
}

test('manual binding: header-only consent, version check, explicit preview, amendment and empty-table guard; no model service', async t => {
  const root = await syntheticRoot(t);
  const file = join(root,'rows.csv');
  await writeFile(file,'sku,price\nPRIVATE,4\n');
  let requested = 0;
  const h = createStudioHost({storageDomain:memory(),get(){ requested++; }});
  t.after(()=>h.dispose());
  const {run} = h;
  const {id} = await run(save(await run({action:'manual',definition}),'empty'));
  const target = {id,expectedRevision:1,root,consent:true};
  const inspect = {action:'inspectBinding',path:'rows.csv',...target};
  await assert.rejects(run({...inspect,consent:false}),{code:'DENIED'});
  const head = await run(inspect);
  assert.deepEqual(head.sheets[0].columns,['sku','price']);
  assert.doesNotMatch(JSON.stringify(head),/receipt|PRIVATE/);
  const bind = ({path,version,sheets}) => ({action:'bind',...target,bindings:[{path,version,sheet:sheets[0].name,
    table:'orders',fields:{sku:'sku',price:'price'}}]});
  await writeFile(file,'sku,price\nPRIVATE,7\n');
  assert.equal((await finish(run,bind(head))).status,'failed');
  const input = bind(await run(inspect));
  const preview = await finish(run,input);
  assert.equal(preview.status,'ready',preview.error);
  assert.equal(preview.draft.base.orders[0].price,7);
  assert.equal((await run({action:'get',id})).revision,1);
  const amend = {action:'amend',jobId:preview.jobId,revision:preview.revision};
  await assert.rejects(run({...amend,definition:{...definition,tables:[]}}),{code:'INVALID'});
  const edited = await run({...amend,definition:{...definition,name:'用户命名',
    tables:[...definition.tables,{...definition.tables[0],key:'later'}]}});
  const board = await run(save(edited,'bound'));
  assert.equal(board.bindings.orders.path,'rows.csv');
  assert.equal(board.base.orders[0].price,7);
  assert.equal((await finish(run,{...input,expectedRevision:2})).status,'failed');
  // Changing only unselected columns still changes the version of the workbook.
  await writeFile(file,'sku,price,extra\nPRIVATE,7,x\n');
  const second = bind(await run({...inspect,expectedRevision:2}));
  second.bindings[0].table = 'later';
  const mixed = await finish(run,{...second,expectedRevision:2});
  assert.equal(mixed.status,'failed');
  assert.match(mixed.error,/刷新/);
  assert.deepEqual(await run({action:'get',id}),board);
  assert.equal(requested,0);
});

test('scripted maker uses real tools and only synthetic files: citation, source recheck, collision, refresh, renewal', async t => {
  const root = await syntheticRoot(t);
  const price = n=>writeFile(join(root,'rows.csv'),`sku,price\nA1,${n}\n`);
  await price(5);
  await writeFile(join(root,'logic.txt'),'net = price * 3 - 4');
  const storageDomain = memory();
  const trace = [];
  async function runAgent(ctx,{tools,prompt}) {
    assert.ok(!prompt.includes(root));
    async function invoke(name, args={}) {
      trace.push(name);
      const res = await tools.find(x=>x.name === name).execute(args);
      assert.equal(res.ok,true,JSON.stringify(res));
      return res;
    }
    const sheet = await invoke('data_inspect',{path:'rows.csv'});
    const rule = await invoke('project_read',{path:'logic.txt'});
    await invoke('workbench_design',{goal:'按规则复算净收益',approach:'对照订单单价与净收益列',cases:['首笔']});
    await invoke('workbench_define',{definition});
    await invoke('data_bind',{table:'orders',receipt:sheet.receipt,fields:{sku:'sku',price:'price'}});
    await invoke('data_cite',{table:'orders',field:'net',receipt:rule.receipt,line:1});
    await invoke('workbench_test',{name:'首笔',
      steps:[{view:'grid',action:{type:'add',table:'orders',id:'p',values:{sku:'P',price:8}}}],
      expect:[{table:'orders',id:'p',field:'net',value:20}]});
    await invoke('workbench_validate');
    await invoke('workbench_submit');
  }
  const host = createController({store:createStore(storageDomain),prepareRevision,openSources,evaluate,
    authorizeModel() {}, make:args=>runMaker({}, {...args,runAgent})});
  t.after(()=>host.dispose());
  const run = host.run;
  const input = {action:'start',root,consent:true,model:'example',provider:'example',prompt:`按 ${root} 分析`};
  const blank = await run(save(await run({action:'manual',definition}),'blank'));
  const firstBinding = await finish(run,{...input,id:blank.id,expectedRevision:1});
  assert.equal(firstBinding.status,'ready',firstBinding.error);
  assert.equal(firstBinding.review.cases[0].assertions,1);
  assert.equal(firstBinding.draft.base.orders[0].price,5);
  const hand = await run({action:'amend',jobId:firstBinding.jobId,revision:firstBinding.revision,
    definition:{...definition,name:'改名保留来源'}});
  assert.equal(hand.draft.evidence[0].line,1);
  assert.deepEqual(hand.draft.checks,[]);
  assert.equal(hand.review,undefined);
  const imported = await run(save(hand,'firstBind'));
  assert.equal(imported.id,blank.id);
  assert.equal(imported.base.orders[0].price,5);
  const result = await finish(run,input);
  assert.equal(result.status,'ready',JSON.stringify({error:result.error,trace}));
  assert.equal(result.draft.data.orders[0].price,5);
  assert.ok(!JSON.stringify(result.draft).includes('receipt'));
  assert.equal(result.draft.evidence[0].line,1);
  const board = await run(save(result,'make'));
  const {id} = board;
  assert.equal(board.bindings.orders.path,'rows.csv');
  await run(change(id,1));
  await price(7);
  const refresh = {action:'refresh',id,expectedRevision:2,root,consent:true};
  const diff = await finish(run,refresh);
  assert.equal(diff.status,'ready',diff.error);
  assert.equal(diff.refresh.conflicts.length,1);
  await price(8);
  await assert.rejects(run({...save(diff,'stale'),resolutions:{c1:'source'}}),{code:'STALE'});
  assert.equal((await run({action:'get',id})).revision,2);
  const next = await finish(run,refresh);
  assert.equal(next.refresh.data.orders[0].price,6);
  assert.equal(next.refresh.base.orders[0].price,8);
  const merged = await run({...save(next,'refresh'),resolutions:{c1:'local'}});
  assert.equal(merged.data.orders[0].price,6);
  assert.equal(merged.base.orders[0].price,8);
  await writeFile(join(root,'logic.txt'),'changed rule');
  const refused = await finish(run,{...refresh,expectedRevision:3});
  assert.equal(refused.status,'failed');
  assert.match(refused.error,/依据/);
});
