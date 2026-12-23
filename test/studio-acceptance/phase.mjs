import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { withRuntime } from '../platform-acceptance/runtime.mjs';
import { mine, mineData, tweak } from './cases.mjs';

const [phase,bundle]=process.argv.slice(2);
const root=await realpath(process.cwd());
assert.equal(root,await realpath(process.env.TEMP));
assert.match(basename(root),/^whale-studio-qa-[A-Za-z0-9]{6}$/);
assert.match(await readFile(join(root,'.owned'),'utf8'),/^[a-f0-9-]{36}$/);
assert.ok(['seed','create','back','check','reopen'].includes(phase));
const storage=join(root,'domains');
const save=(name,value)=>writeFile(join(root,name),JSON.stringify(value),{flag:'wx'});
const restore=async name=>JSON.parse(await readFile(join(root,name),'utf8'));
const project='QA_PRIVATE_PARTITION';
const app={name:'保留台',modules:[{kind:'notes',key:'note',title:'备注'}]};
if(phase==='seed') await mkdir(storage);
const boardOf=state=>state.boards.find(b=>b.name===app.name);
async function writeNote(api,state,text){
  const board=boardOf(state);
  const instance=board.instances.find(i=>i.key==='note');
  const part=instance.partitions.find(p=>p.project===project);
  return api.dispatch({type:'write',boardId:board.id,instanceId:instance.id,project,key:'note',epoch:instance.epoch,
    revision:part?.revision??0,data:{text}},state.revision);
}
async function upgradeCopy(api,original){
  const boardId=boardOf(original).id;
  const list=async()=> (await api.studio({action:'list'})).boards;
  const before=await list();
  const upgrade=await api.studio({action:'upgrade',boardId,project});
  assert.equal(upgrade.status,'ready');
  const {jobId,revision,draft}=upgrade;
  assert.equal(draft.definition.version,3);
  assert.ok(draft.mappings.length>0,'legacy mapping missing');
  const table=draft.definition.views.find(v=>v.kind==='text').table;
  const [note]=draft.data[table];
  assert.equal(note.text,'OLD_ONLY');
  assert.deepEqual(await list(),before,'preview created a copy before confirmation');
  assert.deepEqual(await api.load(),original,'preview changed original catalog');
  const confirm={action:'confirm',jobId,revision,requestId:randomUUID(),confirm:true};
  const copy=await api.studio(confirm);
  assert.notEqual(copy.id,boardId);
  assert.equal(copy.project,project);
  assert.deepEqual(copy.definition,draft.definition);
  assert.deepEqual(copy.data,draft.data);
  assert.equal((await list()).length,before.length+1);
  assert.deepEqual(await api.load(),original,'upgrade changed original catalog');
  const edited=await api.studio({action:'edit',id:copy.id,expectedRevision:copy.revision,requestId:randomUUID(),
    actions:[{type:'edit',table,id:note._id,field:'text',value:'CHANGED_ONLY_IN_COPY'}]});
  assert.equal(edited.data[table][0].text,'CHANGED_ONLY_IN_COPY');
  assert.deepEqual(await api.load(),original,'copy edit leaked to original');
  await save('upgraded.json',{copy,edited});
  console.log('confirmed legacy upgrade; independent v3 edit; old catalog unchanged');
}
async function publish(api){
  const call=q=>api.studio(q);
  const list=async()=> (await call({action:'list'})).boards;
  assert.deepEqual(await list(),[]);
  const manual={action:'manual',project,definition:mine,data:mineData};
  const confirm=({jobId,revision})=>({action:'confirm',jobId,revision,requestId:randomUUID(),confirm:true});
  const abandoned=await call(manual);
  assert.equal(abandoned.status,'ready');
  await call({action:'stop',jobId:abandoned.jobId});
  await assert.rejects(call(confirm(abandoned)));
  const job=await call(manual);
  assert.equal(job.status,'ready');
  assert.deepEqual(await list(),[],'draft must not commit');
  const request=confirm(job);
  await assert.rejects(call({...request,confirm:false}));
  const created=await call(request);
  const {id,revision}=created;
  assert.equal((await list()).length,1);
  assert.equal((await call({action:'receipt',requestId:request.requestId})).board.id,id);
  const edit={action:'edit',requestId:randomUUID(),id,expectedRevision:revision,actions:[tweak]};
  const updated=await call(edit);
  assert.equal(updated.revision,revision+1);
  const price=b=>b.data.ore.find(r=>r.code==='cu').unitPrice;
  assert.equal(price(created),5); assert.equal(price(updated),6);
  assert.equal(price(await call({action:'get',id,revision})),5);
  await assert.rejects(call({...edit,requestId:randomUUID()}));
  const {text}=await call({action:'export',id,revision:updated.revision});
  assert.equal(text.includes(project),false);
  assert.doesNotMatch(text,/"(?:cu|fe|ni|s1|s2|s3|s4)"/);
  const share=await call({action:'import',text});
  assert.equal(share.status,'ready');
  assert.ok(Object.values(share.draft.data).every(rows=>rows.length===0));
  await call({action:'stop',jobId:share.jobId});
  assert.equal((await list()).length,1);
  await save('v3.json',updated);
}
await withRuntime(bundle,storage,{candidate:true,standalone:true},async({api,lookups,sessions})=>{
  const initial=await api.load();
  assert.equal(sessions.size,0);
  if(phase==='seed'){
    assert.equal(initial.boards.length,0);
    const state=await api.dispatch({type:'create',app,project},initial.revision);
    await save('before.json',await writeNote(api,state,'OLD_ONLY'));
  }else{
    const after=phase==='check'||phase==='reopen';
    assert.deepEqual(initial,await restore(after?'after.json':'before.json'),'unexpected v1 mutation or v3 leak');
    if(phase==='back') await save('after.json',await writeNote(api,initial,'WRITTEN_DURING_DOWNGRADE'));
    if(phase==='create'){
      await publish(api);
      await upgradeCopy(api,initial);
      assert.deepEqual(await api.load(),initial);
    }
    if(phase==='reopen'){
      const {copy,edited}=await restore('upgraded.json');
      assert.deepEqual(await api.studio({action:'get',id:copy.id}),edited,'copy changed during downgrade');
      assert.deepEqual(await api.studio({action:'get',id:copy.id,revision:copy.revision}),copy,'initial copy revision lost');
      const old=boardOf(initial).instances.find(i=>i.key==='note').partitions.find(p=>p.project===project);
      assert.equal(old.data.text,'WRITTEN_DURING_DOWNGRADE');
      console.log('reopened both v3 copy revisions; independent v1 downgrade edit intact');
      const expected=await restore('v3.json');
      const stored=await api.studio({action:'get',id:expected.id});
      assert.deepEqual(stored,expected);
      const restored=await api.studio({action:'restore',id:stored.id,expectedRevision:stored.revision,
        revision:stored.revision-1,confirm:true,requestId:randomUUID()});
      assert.equal(restored.revision,stored.revision+1);
      assert.equal(restored.data.ore.find(r=>r.code==='cu').unitPrice,5);
      assert.deepEqual(await api.load(),initial);
    }
  }
  assert.deepEqual(lookups,[],'unrelated chat should not be required');
});
await writeFile(join(root,`${phase}.ok`),String(process.pid),{flag:'wx'});
