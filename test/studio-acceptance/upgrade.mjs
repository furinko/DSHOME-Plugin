// No installation. Execute only audited unpacked builds in TEMP, one new process per phase.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { withScratch } from './fixtures.mjs';

const [base, next]=process.argv.slice(2);
const smoke=next==='--smoke32';
assert.ok(base && next && process.argv.length===4,'Pass absolute paths to audited TEMP 32 and candidate builds, or 32 and --smoke32');
const {DSH_INSTALL_DIR:sdk,DSH_NODE_EXECUTABLE:exe}=process.env;
assert.ok(exe && sdk && /[\\/]app\.asar[\\/]/.test(sdk),'Installed Desktop SDK required');
const temp=await realpath(tmpdir());
async function check(dir, baseline){
  assert.ok(isAbsolute(dir));
  const actual=await realpath(dir), rel=relative(temp,actual);
  assert.ok(rel && !isAbsolute(rel) && !rel.split(sep).includes('..'),'Not an audited TEMP build');
  for(const file of ['package.json','index.js','client.js']) assert.equal(await realpath(join(actual,file)),join(actual,file));
  const meta=JSON.parse(await readFile(join(actual,'package.json'),'utf8'));
  assert.equal(meta.name,'dshome-plugin');
  const hash=async name=>createHash('sha256').update(await readFile(join(actual,name))).digest('hex');
  const host=await hash('index.js'), client=await hash('client.js');
  console.log(meta.version,host,client);
  if(baseline){
    assert.equal(meta.engines.dsh,'0.3.0-rc.4');
    assert.equal(meta.version,'0.5.0-preview.32-whale.1');
    assert.equal(host,'e28bcdf1278e5a07c175c7af8a176a80bda7dd9d6f7787a7550d353a406544b1');
    assert.equal(client,'6ac98a8ed7d4baa7d470bc7261c806b289e218bd579f2d16ddb9c9763cbd1356');
  } else {
    assert.equal(meta.engines.dsh,'0.3.0-rc.5');
    assert.notEqual(meta.version,'0.5.0-preview.32-whale.1');
  }
  return actual;
}
const old=await check(base,true), candidate=smoke ? null : await check(next,false);
const phases=smoke ? [['seed',old],['back',old],['check',old]] : [['seed',old],['create',candidate],['back',old],['reopen',candidate]];
await withScratch(async work=>{
  for(const [name,bundle] of phases){
    const child=spawnSync(exe,[join(import.meta.dirname,'phase.mjs'),name,bundle],{
      cwd:work,windowsHide:true,timeout:45000,stdio:'inherit',
      env:{SystemRoot:process.env.SystemRoot,TEMP:work,TMP:work,ELECTRON_RUN_AS_NODE:'1',DSH_INSTALL_DIR:sdk},
    });
    if(child.error) throw child.error;
    assert.equal(child.status,0,`failed: ${name}, signal ${child.signal}`);
    assert.equal(await readFile(join(work,`${name}.ok`),'utf8'),String(child.pid),'worker did not finish');
    console.log('finished',name,child.pid);
  }
});
console.log(smoke?'PASS 32-only restart; NOT a candidate upgrade test':'PASS packed 32 → candidate → 32 → candidate; isolated SDK, synthetic storage/transport; NOT a live model or GUI');
