// Run explicitly with `node --test test/studio-acceptance/cross-check.mjs`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projects, withScratch, checkIndependent } from './fixtures.mjs';
import { mine, mineData, press, tweak } from './cases.mjs';

const engine = () => import('../../src/dshome/platform/studio/engine/index.mjs');
const run = fn => withScratch(async root => {
  const {openSources} = await import('../../src/dshome/platform/studio/sources/index.mjs');
  const f = await projects(root, process.env.STUDIO_QA_PYTHON);
  const active = [];
  const open = async dir => {
    const src = await openSources({root:dir,signal:AbortSignal.timeout(15000),authorized:()=>true});
    active.push(src);
    return src;
  };
  try { return await fn(f,open); } finally { for (const src of active) src.revoke(); }
});
async function collect(src,path,sheet,fields,types) {
  const sample = await src.run({action:'sample',path,sheet,limit:1});
  assert.equal(sample.rows.length,1);
  const {rows,evidence} = await src.materialize({receipt:sample.receipt,sheet,fields,types});
  assert.equal(rows.length,sample.total,'sample silently used as full dataset');
  assert.equal(evidence.path,path); assert.equal(evidence.sheet,sheet);
  assert.equal(evidence.version,sample.version);
  assert.equal(evidence.count,rows.length);
  return rows;
}

test('XLSX → mapped rows → price edit → source and chart; blank ≠ zero',()=>run(async(f,open)=>{
  const {evaluate,applyAction,viewRows,selectedRow}=await engine();
  const src=await open(f.mine), path='核算.xlsx';
  const info=await src.run({action:'inspect',path});
  assert.equal(info.sheets.find(s=>s.name==='未发布').formulaCount,1);
  const stale=await src.run({action:'sample',path,sheet:'未发布'});
  assert.equal(stale.rows[0].手工试算,null,'stale formula cache must not become a source value');
  const rows=await collect(src,path,'矿层',{depth:'深度',oreId:'矿种',pieces:'件数',cost:'成本'},
    {depth:'number',oreId:'text',pieces:'number',cost:'number'});
  const ore=await collect(src,path,'售价',{code:'代码',unitPrice:'单价'},{code:'text',unitPrice:'number'});
  const data={layer:rows.map((row,i)=>({...row,_id:`s${i+1}`})),ore:ore.map(row=>({...row,_id:row.code}))};
  assert.deepEqual(JSON.parse(JSON.stringify(data)),mineData);
  const original=evaluate(mine,data);
  const values=result=>viewRows(result,mine.views[3]).map(row=>row.net);
  assert.deepEqual(values(original),[11,-1,33,null]);
  const edited=applyAction(mine,original.data,original.ui,tweak);
  assert.deepEqual(values(edited),[14,-1,40,null]);
  assert.deepEqual(values(original),[11,-1,33,null]);
  const chosen=applyAction(mine,edited.data,edited.ui,{type:'select',table:'layer',id:'s3'});
  assert.equal(selectedRow(chosen,mine.views[2]).net,40);
  const missing=applyAction(mine,edited.data,edited.ui,{...tweak,value:null});
  assert.deepEqual(values(missing),[null,-1,null,null]);
  assert.throws(()=>evaluate(mine,{...data,ore:[...data.ore,{...data.ore[0],_id:'another'}]}));
  const mismatch=structuredClone(mine);
  mismatch.tables[0].fields[1].unit='币/千克';
  assert.throws(()=>evaluate(mismatch,data));
  assert.equal(await src.verify(),true);
}));

test('CSV and JSON → linked editorial board, allow valid transition only',()=>run(async(f,open)=>{
  const {evaluate,applyAction,viewRows,selectedRow}=await engine();
  const src=await open(f.press);
  const texts=await collect(src,'稿件.csv','data',{code:'稿号',ref:'作者编号',title:'标题',body:'正文',stage:'审稿'},
    {code:'text',ref:'text',title:'text',body:'text',stage:'text'});
  const people=await collect(src,'作者.json','data',{ref:'编号',name:'姓名'},{ref:'text',name:'text'});
  const start=evaluate(press,{people:people.map(r=>({...r,_id:r.ref})),articles:texts.map(r=>({...r,_id:r.code}))});
  const act=(prev,action)=>applyAction(press,prev.data,prev.ui,action);
  const filtered=act(start,{type:'select',table:'people',id:'A9'});
  assert.deepEqual(viewRows(filtered,press.views[1]).map(r=>[r.code,r.author]),[['T1','青熙']]);
  const selected=act(filtered,{type:'select',table:'articles',id:'T1'});
  assert.equal(selectedRow(selected,press.views[2]).body,'他写道："回港"。');
  const step={type:'transition',table:'articles',id:'T2',field:'stage',value:'通过'};
  assert.throws(()=>act(start,step));
  assert.throws(()=>act(start,{...step,type:'edit'}));
  const next=act(act(start,{...step,value:'待审'}),step);
  const reviewed=viewRows(next,press.views[3]).find(row=>row.code==='T2');
  assert.deepEqual([reviewed.title,reviewed.body,reviewed.author,reviewed.stage],['雪,灯','首行\n第二行','夏羽','通过']);
}));

test('source boundaries, stale receipts, denied aliases and cross-job replay',()=>run(async(f,open)=>{
  const src=await open(f.mine), other=await open(f.mine);
  const fresh=await src.run({action:'read',path:'规则.md'});
  assert.equal(src.evidence(fresh.receipt).path,'规则.md');
  assert.throws(()=>other.evidence(fresh.receipt));
  assert.throws(()=>src.evidence('invented'));
  await symlink(f.press,join(f.mine,'linked'),process.platform==='win32'?'junction':'dir');
  for(const path of ['../outside.txt','.env',join(f.root,'outside.txt'),'linked/规范.md']) {
    await assert.rejects(src.run({action:'read',path}));
  }
  const search=await src.run({action:'search',query:'越级'});
  assert.deepEqual(search.matches,[]);
  const canary=await src.run({action:'search',query:'CANARY'});
  assert.deepEqual(canary.matches,[]);
  const file=join(f.mine,'规则.md');
  const before=await readFile(file,'utf8');
  await writeFile(file,before+'\n修订', 'utf8');
  await assert.rejects(src.verify([fresh.receipt]));
  src.revoke();
  await assert.rejects(src.run({action:'list'}));
}));

test('independent oracle catches a stale edit and wrong total',async()=>withScratch(async dir=>{
  const {reference:r}=await projects(dir,process.env.STUDIO_QA_PYTHON);
  const good={rows:r.expected,total:r.total,after:r.changed,afterTotal:r.changed.reduce((s,v)=>s+v.net,0)};
  checkIndependent(r,good);
  assert.throws(()=>checkIndependent(r,{...good,after:r.expected}),/selected row/);
  assert.throws(()=>checkIndependent(r,{...good,total:r.total+1}),/wrong total/);
}));

test('scripted maker tools: real mapped workbook, invalid citation, unconfirmed and revised drafts',()=>run(async(f,open)=>{
  const {runMaker}=await import('../../src/dshome/platform/studio/maker/index.mjs');
  const source=await open(f.mine);
  const runAgent=async(_ctx,{tools,prompt,signal})=>{
    assert.ok(!prompt.includes(f.root));
    const call=async(name,input={},ok=true)=>{
      const result=await tools.find(t=>t.name===name).execute(input,signal);
      assert.equal(result.ok,ok,`${name}: ${result.error??'unexpected result'}`);
      assert.ok(!JSON.stringify(result).includes(f.root));
      return result;
    };
    const doc=await call('project_read',{path:'规则.md'});
    const table=await call('data_inspect',{path:'核算.xlsx'});
    await call('workbench_define',{definition:mine,data:mineData},false);
    await call('workbench_define',{definition:mine});
    await call('data_bind',{table:'ore',sheet:'售价',fields:{code:'代码',unitPrice:'单价'},receipt:'fabricated'},false);
    await call('data_bind',{table:'ore',sheet:'售价',fields:{code:'代码',unitPrice:'单价'},receipt:table.receipt});
    await call('data_bind',{table:'layer',sheet:'矿层',fields:{depth:'深度',pieces:'件数',oreId:'矿种',cost:'成本'},receipt:table.receipt});
    const cite={table:'layer',field:'net',receipt:doc.receipt,line:1};
    await call('data_cite',{...cite,line:999},false);
    await call('data_cite',cite);
    await call('workbench_validate');
    await call('workbench_patch',{changes:[{op:'replace',path:'/views/3/title',value:'净收益曲线'}]});
    await call('workbench_submit',{},false);
    await call('workbench_simulate',{data:mineData,actions:[tweak],expect:[{table:'layer',id:'s1',field:'net',value:14}]});
    await call('workbench_compare',{expect:[{table:'layer',id:'5',field:'net',value:14}]},false);
    const expect=[{table:'layer',id:'5',field:'net',value:11}];
    const missing=await call('workbench_compare',{expect},false);
    assert.match(missing.error,/correction/);
    const correction='误将模拟调价后的试算值作为源记录预期，按未调价原始单价重新手算。';
    const corrected=await call('workbench_compare',{expect,correction});
    assert.equal(corrected.passed,1);
    await call('workbench_validate');
    await call('workbench_submit');
  };
  const req={source,prompt:f.requests[0],provider:'fixture',model:'offline',signal:AbortSignal.timeout(9000)};
  await assert.rejects(runMaker({}, {...req,runAgent:async()=>({text:'done'})}),{code:'INCOMPLETE'});
  const {kind,draft}=await runMaker({}, {...req,runAgent});
  assert.equal(kind,'draft');
  assert.ok(draft.warnings.some(w=>/更正.*预期.*独立核对/.test(w)),'corrected expectation must remain visible for independent review');
  assert.equal(draft.definition.views[3].title,'净收益曲线');
  assert.equal(draft.evidence[0].line,1);
  assert.equal(draft.bindings.ore.sheet,'售价');
  const {evaluate}=await engine();
  assert.deepEqual(evaluate(draft.definition,draft.data).rows.layer.map(r=>r.net),[11,-1,33,null]);
}));

test('refresh A accepts only an owned pristine fixture and invalidates the original source',()=>run(async(f,open)=>{
  const refresh=root=>{
    const child=spawnSync(process.env.STUDIO_QA_PYTHON,['-I','-B','-X','utf8',join(import.meta.dirname,'workbook.py'),'--refresh-a',root],{
      cwd:f.root,timeout:20000,windowsHide:true,stdio:'inherit',
    });
    if(child.error) throw child.error;
    return child.status;
  };
  const src=await open(f.mine), path='核算.xlsx';
  const original=await src.run({action:'inspect',path});
  assert.equal(refresh(f.mine),2,'must pass the scratch root, not an arbitrary directory');
  await withScratch(async empty=>{ assert.equal(refresh(empty),2,'ownership marker alone is insufficient'); });
  assert.equal(await src.verify(),true);
  assert.equal(refresh(f.root),0);
  await assert.rejects(src.verify([original.receipt]),{code:'STALE'});
  const fresh=await open(f.mine);
  const result=await fresh.run({action:'sample',path,sheet:'售价'});
  assert.deepEqual(result.rows,[{代码:'cu',单价:7},{代码:'ni',单价:null},{代码:'fe',单价:1}]);
  assert.equal(refresh(f.root),2,'must refuse to replace an already changed source');
  assert.equal(await fresh.verify(),true);
}));
