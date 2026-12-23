import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, writeFile, rm, link, symlink, rename, stat } from 'node:fs/promises';
import { openSources, SOURCE_LIMITS } from '../../src/dshome/platform/studio/sources/index.mjs';

async function fixture(t, options = {}) {
  const temp = await mkdtemp(join(tmpdir(),'whale-sources-'));
  t.after(async () => {
    assert.equal(dirname(resolve(temp)), resolve(tmpdir()));
    assert.match(basename(temp), /^whale-sources-[a-zA-Z0-9]+$/);
    await rm(temp,{recursive:true,force:true});
  });
  const root = join(temp,'矿工项目'), other = join(temp,'unrelated');
  await mkdir(root); await mkdir(other);
  const put = (file, body) => writeFile(join(root,file),body);
  const src = await openSources({root,...options});
  return {src,root,other,put,run:src.run};
}
const rejects = (action,code) => assert.rejects(action,{code});

test('only visible, allowed regular files are discoverable and readable; code search returns bounded evidence', async t => {
  const {src,root,run,put} = await fixture(t);
  await mkdir(join(root,'配置'));
  await mkdir(join(root,'.hidden'));
  await put('配置/price.LUA','-- 价格\r\nlocal PRICE = 5\nreturn price');
  await put('README.md','阅读资料时不要执行项目命令');
  for (const file of ['.hidden/b.txt','secret.json','.env','notes.exe','id_rsa.txt','credentials.json','password.csv']) await put(file,'price');
  assert.deepEqual((await run({action:'list'})).entries,[{path:'README.md',kind:'file'},{path:'配置',kind:'directory'}]);
  assert.equal((await run({action:'list',limit:1})).truncated,true);
  assert.deepEqual((await run({action:'find',query:'Price'})).entries,[{path:'配置/price.LUA',kind:'file'}]);
  const found = await run({action:'search',query:'price',offset:1});
  assert.deepEqual(found.matches.map(m=>[m.path,m.line,m.text]),[['配置/price.LUA',3,'return price']]);
  assert.equal(src.evidence(found.matches[0].receipt).line,3);
  const read = await run({action:'read',path:'配置/price.LUA',offset:1,limit:1});
  assert.equal(read.startLine,2); assert.equal(read.endLine,2); assert.equal(read.truncated,true);
  assert.equal(read.text,'local PRICE = 5');
  assert.equal(JSON.stringify(read).includes(JSON.stringify(root).slice(1,-1)),false);
  assert.equal(src.evidence(read.receipt).version,read.version);
  assert.deepEqual((await run({action:'inspect',path:'README.md'})).sheets,[]);
  assert.equal(await src.verify(),true);
  await rejects(src.materialize({receipt:read.receipt,fields:{value:'x'}}),'RECEIPT');
});

test('traversal, device names, alternate streams, encoded aliases, links, unsupported and secret-bearing data stay private', async t => {
  const {root,other,run,put} = await fixture(t);
  await writeFile(join(other,'ext.txt'),'out-of-scope');
  await link(join(other,'ext.txt'),join(root,'hard.txt'));
  await symlink(other,join(root,'shortcut'),'junction');
  await put('server.txt','api_key = "should-not-appear"');
  await put('passwords.json','{"key":"out-of-scope"}');
  await put('credentials.csv','user,pass\r\nadmin,123');
  await put('fallback.txt',Buffer.from([0xff,0xfe]));
  await put('nested.md',`Folder: ${root}`);
  await put('local.csv','id,Token\r\n1,abc');
  assert.deepEqual((await run({action:'search',query:'out-of-scope'})).matches,[]);
  for (const path of ['../unrelated/ext.txt','x/../../unrelated/ext.txt',other,'/etc/passwd','//share/file.txt','C:secret.txt','foo.txt:stream.txt','..\\more.txt','hard.txt','shortcut/ext.txt','.. /f.txt','aux.md','x\0.txt','SHORTC~1/ext.txt','.env','credentials.csv','passwords.json']) {
    await assert.rejects(run({action:'read',path}), error => error.code === 'DENIED' && !error.message.includes(root));
  }
  await rejects(run({action:'search',path:'shortcut',query:'scope'}),'DENIED');
  await rejects(run({action:'read',path:'server.txt'}),'CONTENT');
  await rejects(run({action:'read',path:'nested.md'}),'CONTENT');
  await rejects(run({action:'inspect',path:'local.csv'}),'CONTENT');
  await rejects(run({action:'read',path:'fallback.txt'}),'ENCODING');
  await rejects(openSources({root:join(root,'shortcut')}),'ROOT');
  const missing = join(root,'missing');
  await rejects(openSources({root:missing}),'ROOT');
  await rejects(stat(missing),'ENOENT');
  await rejects(openSources({root:'relative'}),'ROOT');
});

test('sensitive columns cannot bypass policy through code search, partial raw reads or malformed tables', async t => {
  const {run,put} = await fixture(t);
  const bad = {
    'accounts.csv':'id,Token\r\n1,NEVER_DISCLOSE',
    'stats.csv':'id,"somePrefixCredentialCode"\n1,NEVER_DISCLOSE',
    'wrapped.csv':'id,"multi\nlineAccessToken"\n1,NEVER_DISCLOSE',
    'broken.csv':'id,"not closed\n1,NEVER_DISCLOSE',
    'seeds.json':'{ "\\u0063redential":\n"NEVER_DISCLOSE" }',
    'items.json':'[\n{"id":1,"clientSECRETLabel":"NEVER_DISCLOSE"}]',
    'invalid.json':'{ "id":1,\n"credential":"NEVER_DISCLOSE"',
  };
  for (const [path,body] of Object.entries(bad)) {
    await put(path,body);
    for (const request of [{action:'inspect'},{action:'read',offset:1,limit:1},{action:'sample'}]) {
      await assert.rejects(run({...request,path}), e => ['TABLE','CONTENT'].includes(e.code));
    }
  }
  await put('normal.json','{"nested":{"table":[{"rule":"ALLOWED_CONFIG"}]}}');
  assert.match((await run({action:'read',path:'normal.json'})).text,/ALLOWED_CONFIG/);
  assert.equal((await run({action:'search',query:'ALLOWED_CONFIG'})).matches.length,1);
  assert.deepEqual((await run({action:'search',query:'NEVER_DISCLOSE'})).matches,[]);
});

test('nonzero values below float range are not recorded as real zeros in CSV or JSON', async t => {
  const {run,src,put} = await fixture(t);
  for (const n of ['1e-360','-2.01E-400']) {
    await put('cost.csv',`cost\n${n}`);
    const {receipt} = await run({action:'inspect',path:'cost.csv'});
    await rejects(src.materialize({receipt,fields:{cost:'cost'},types:{cost:'number'}}),'DATA_TYPE');
    await put('cost.json',`[{"cost":${n}}]`);
    await rejects(run({action:'sample',path:'cost.json'}),'TABLE');
  }
  await put('zero.json','[{"cost":0.000e-360}]');
  assert.equal((await run({action:'sample',path:'zero.json'})).rows[0].cost,0);
});

test('CSV quoting, zero/unknown, typed projection, sample and full map round trip with checked version', async t => {
  const {src,run,put} = await fixture(t);
  const path = 'prices.csv';
  await put(path,'\uFEFF编号,种类,单价,启用,日期,说明\r\n001,铜,0,true,2026-01-01,"a,b"\r\n002,铜,,0,2026-02-28,"line\n""quote"""\r\n003,银,6.25,1,2026-03-01,\r\n');
  const meta = await run({action:'inspect',path});
  assert.equal(meta.sheets[0].count,3);
  const query = await run({action:'query',path,columns:['种类','说明'],where:{种类:'铜'},offset:1,limit:1});
  assert.equal(query.count,2); assert.equal(query.total,3);
  assert.deepEqual(query.rows,[{种类:'铜',说明:'line\n"quote"'}]);
  assert.deepEqual(query.rowNumbers,[3]);
  const args = {receipt:query.receipt,fields:{key:'编号',cost:'单价',on:'启用',day:'日期'},types:{key:'text',cost:'number',on:'boolean',day:'date'}};
  const {rows,evidence} = await src.materialize(args);
  assert.deepEqual(rows,[{key:'001',cost:0,on:true,day:'2026-01-01'},{key:'002',cost:null,on:false,day:'2026-02-28'},{key:'003',cost:6.25,on:true,day:'2026-03-01'}]);
  assert.equal(evidence.firstRow,2); assert.equal(evidence.version,meta.version); assert.equal(evidence.count,3);
  assert.equal(evidence.path,path); assert.ok(!('receipt' in evidence));
  assert.equal(await src.verify([query.receipt,meta.receipt]),true);
  await put(path,'编号,种类,单价,启用,日期,说明\r\n001,铜,9,true,2026-01-01,a');
  await rejects(src.materialize(args),'STALE');
  await rejects(src.verify([meta.receipt]),'STALE');
  const next = await run({action:'inspect',path});
  assert.notEqual(next.version,meta.version);
  assert.equal((await src.materialize({...args,receipt:next.receipt})).rows[0].cost,9);
});

test('JSON arrays, named sheets and singleton records; cannot inject arbitrary source rows or spoof receipts', async t => {
  const {src,run,put,root} = await fixture(t);
  const path = 'data.json';
  await put(path,JSON.stringify({矿层:[{矿种:'银',数量:3},{矿种:'铜'}],售价:[{矿种:'银',价格:5}]}));
  const meta = await run({action:'inspect',path});
  assert.deepEqual(meta.sheets.map(s=>s.name),['矿层','售价']);
  const sample = await run({action:'sample',path,sheet:'矿层',limit:1});
  assert.deepEqual(sample.rows,[{矿种:'银',数量:3}]);
  assert.equal(sample.truncated,true);
  const map = {receipt:sample.receipt,fields:{ore:'矿种',qty:'数量'}};
  assert.deepEqual((await src.materialize(map)).rows,[{ore:'银',qty:3},{ore:'铜',qty:null}]);
  await rejects(src.materialize({...map,sheet:'售价'}),'RECEIPT');
  await rejects(src.materialize({...map,rows:[{ore:'fake'}]}),'INVALID');
  await rejects(src.materialize({...map,fields:{ore:'伪列'}}),'SHEET');
  await rejects(src.materialize({...map,fields:JSON.parse('{"__proto__":"数量"}')}),'INVALID');
  await rejects(src.materialize({...map,receipt:'invented'}),'RECEIPT');
  const other = await openSources({root});
  await rejects(other.materialize(map),'RECEIPT');
  assert.throws(()=>src.evidence('invented'),{code:'RECEIPT'});
  const copy = src.evidence(sample.receipt); copy.path = 'different';
  assert.equal(src.evidence(sample.receipt).path,path);
  await put('params.json','{"amount":0}');
  await put('rows.json','[{"id":1},{"id":2,"x":false}]');
  assert.deepEqual((await run({action:'sample',path:'params.json'})).rows,[{amount:0}]);
  assert.deepEqual((await run({action:'sample',path:'rows.json'})).rows,[{id:1,x:null},{id:2,x:false}]);
});

test('malformed tables, unsafe integers, unsupported workbooks, type coercion mistakes and limits fail closed', async t => {
  const {src,run,put} = await fixture(t);
  for (const [path,body] of [['bad.csv','n,n\n1,2'],['quotes.csv','k\n"a'],['wrong.csv','k\n1,2'],['dup.json','[{"x":1,"\\u0078":2}]'],['bad.json','[{"id":99007199254740993}]'],['bad2.json','[{"prototype":2}]']]) {
    await put(path,body);
    await rejects(run({action:'inspect',path}),'TABLE');
  }
  await put('prices.xlsx','not a workbook');
  await rejects(run({action:'inspect',path:'prices.xlsx'}),'XLSX');
  await put('types.csv','k\nnope');
  const {receipt} = await run({action:'inspect',path:'types.csv'});
  for (const type of ['number','boolean','date']) await rejects(src.materialize({receipt,fields:{x:'k'},types:{x:type}}),'DATA_TYPE');
  await put('amount.csv','x\n'+('1\n'.repeat(SOURCE_LIMITS.rows+1)));
  await rejects(run({action:'sample',path:'amount.csv'}),'LIMIT');
  await put('big.txt',Buffer.alloc(SOURCE_LIMITS.file+1));
  await rejects(run({action:'read',path:'big.txt'}),'FILE');
  for (const args of [{action:'read',path:'types.csv',limit:50000},{action:'search',query:''},{action:'custom'},{action:'inspect',path:'types.csv',offset:1},{action:'list',offset:-1},{action:'list',root:'other'}]) await rejects(run(args),'INVALID');
});

test('revocation, abort, changed authorization and replaced root fail closed including already issued evidence', async t => {
  const ctrl = new AbortController();
  const {src,run,root,put} = await fixture(t,{signal:ctrl.signal});
  await put('table.csv','a\n1');
  const {receipt} = await run({action:'inspect',path:'table.csv'});
  const pending = src.verify();
  ctrl.abort();
  await rejects(pending,'REVOKED');
  assert.throws(()=>src.evidence(receipt),{code:'REVOKED'});
  let ok = true;
  const current = await openSources({root,authorized:()=>ok});
  ok = false;
  await rejects(current.run({action:'list'}),'REVOKED');
  const next = await openSources({root});
  next.revoke();
  await rejects(next.verify([]),'REVOKED');
  const last = await openSources({root});
  await rename(root,root+'-old');
  await mkdir(root);
  await put('table.csv','a\n1');
  await rejects(last.run({action:'inspect',path:'table.csv'}),'DENIED');
});
