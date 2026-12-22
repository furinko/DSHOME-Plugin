import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {bindDraft,inspectBinding} from '../../src/dshome/platform/studio/binding/host.mjs';
import {createBinding,canBind} from '../../src/dshome/platform/studio/binding/client.mjs';
import {openSources} from '../../src/dshome/platform/studio/sources/index.mjs';
import {createStudioHost} from '../../src/dshome/platform/studio/host/index.mjs';
import {evaluate} from '../../src/dshome/platform/studio/engine/index.mjs';

const table = {key:'goods',label:'货品',primary:'sku',fields:[
  {key:'sku',label:'编码',type:'text'}, {key:'price',label:'单价',required:true,type:'number'},
  {key:'note',label:'说明',type:'richtext'}, {key:'total',label:'小计',type:'number',formula:'price*3'}]};
const definition = {version:3,name:'合成测试',tables:[table],views:[{key:'g',title:'货品',kind:'table',table:'goods'}]};
const board = {id:'board',revision:1,definition,base:{},data:{},bindings:{}};
const path = 'products.json';
const contents = {商品:[{编码:'FAKE',进价:'3',说明:'合成行'}, {编码:'ZERO',进价:0}],参数:[{倍率:2}]};
const mapping = version => ({table:'goods',path,version,sheet:'商品',fields:{sku:'编码',price:'进价',note:'说明'}});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'whale-binding-'));
  t.after(async () => {
    assert.equal(dirname(root),resolve(tmpdir()));
    assert.match(basename(root),/^whale-binding-[A-Za-z0-9]{6}$/);
    await rm(root,{recursive:true});
  });
  await writeFile(join(root,path),JSON.stringify(contents));
  return root;
}

test('inspect is header-only; multiple tables and types come from trusted local materialization',async t => {
  const root = await fixture(t);
  const source = await openSources({root});
  t.after(() => source.revoke());
  const header = await inspectBinding(board,source,path);
  assert.deepEqual(Object.keys(header).sort(),['path','sheets','version']);
  assert.deepEqual(header.sheets.map(s => s.name),['商品','参数']);
  assert.doesNotMatch(JSON.stringify(header),/FAKE|合成行|receipt/);
  const second = {key:'params',label:'参数',singleton:true,fields:[{key:'rate',label:'倍率',type:'number'}]};
  const input = {...board,definition:{...definition,tables:[table,second]},checks:['不再适用']};
  const draft = await bindDraft(input,source,[mapping(header.version),
    {table:'params',sheet:'参数',version:header.version,path,fields:{rate:'倍率'}}]);
  assert.deepEqual(input.data,{});
  assert.deepEqual(draft.data.goods,[{_id:'FAKE',sku:'FAKE',price:3,note:'合成行'},{_id:'ZERO',sku:'ZERO',price:0,note:null}]);
  assert.deepEqual(draft.data.params,[{_id:'1',rate:2}]);
  assert.equal(draft.bindings.goods.types.note,'longtext');
  assert.equal(source.evidence(draft.bindings.goods.receipt).version,header.version);
  assert.deepEqual(draft.checks,[]);
  assert.deepEqual(evaluate(input.definition,draft.data).rows.goods.map(row => row.total),[9,0]);
  const independent = {...input,bindings:{params:{path:'unrelated.json',version:'previous-version'}}};
  const local = await bindDraft(independent,source,[mapping(header.version)]);
  assert.deepEqual(local.bindings.params,independent.bindings.params);
  await assert.rejects(inspectBinding(board,source,'../products.json'),{code:'DENIED'});
  for (const patch of [{version:'old'},{sheet:'未定义'},{receipt:'forged'},{types:{price:'text'}},
    {fields:{sku:'编码'}},{fields:{price:'进价'}},{fields:{...mapping('').fields,total:'进价'}}]) {
    await assert.rejects(bindDraft(board,source,[{...mapping(header.version),...patch}]));
  }
  source.revoke();
  await assert.rejects(bindDraft(board,source,[mapping(header.version)]),{code:'REVOKED'});
});

test('deleted baseline rows, current records, prior mappings and scan rows are never rebound',async () => {
  const occupied = {goods:[{_id:'existing',sku:'existing',price:6}]};
  for (const patch of [{base:occupied},{data:occupied},{bindings:{goods:{}}},
    {definition:{...definition,tables:[{...table,scan:{}}]}}]) {
    let reads = 0;
    const target = {...board,...patch};
    assert.equal(canBind(target),false);
    await assert.rejects(bindDraft(target,{run(){reads++;}},[mapping('none')]),{code:'INVALID'});
    assert.equal(reads,0);
  }
});

function memory() {
  const domains = new Map();
  return {async open({name,tables}) {
    if (!domains.has(name)) domains.set(name,new Map());
    const state = domains.get(name);
    return {close(){},table(key){
      return {get:id=>structuredClone(state.get(id)),keys:()=>state.keys(),entries:()=>state.entries(),
        async put(id,value){state.set(id,tables[key].valueSchema.parse(value));},
        async deleteMany(ids){for (const id of ids) state.delete(id);}};
    }};
  }};
}
const confirm = (job,requestId) => ({action:'confirm',confirm:true,jobId:job.jobId,revision:job.revision,requestId});
async function finish(run,request) {
  let job = await run(request);
  for (let i=0; i<500 && job.status==='running'; i++) {
    await delay(5);
    job = await run({action:'poll',jobId:job.jobId});
  }
  return job;
}
async function ready(run,request) {
  const job = await finish(run,request);
  assert.equal(job.status,'ready',job.error);
  return job;
}
test('a second binding cannot silently mix versions of the same source file with user overrides',async t => {
  const root = await fixture(t);
  const {run,dispose} = createStudioHost({storageDomain:memory()});
  t.after(dispose);
  const def = {...definition,tables:[table,{...table,key:'more'}]};
  const {id} = await run(confirm(await run({action:'manual',definition:def}),'new'));
  async function bind(table,expectedRevision,file = path) {
    const scope = {id,expectedRevision,root,consent:true};
    const {version} = await run({...scope,action:'inspectBinding',path:file});
    return finish(run,{...scope,action:'bind',bindings:[{...mapping(version),table,path:file}]});
  }
  const bound = await run(confirm(await bind('goods',1),'bind'));
  const edited = await run({action:'edit',id,expectedRevision:bound.revision,requestId:'edit',
    actions:[{type:'edit',table:'goods',id:'FAKE',field:'price',value:6}]});
  assert.equal(edited.base.goods[0].price,3);
  assert.equal(edited.data.goods[0].price,6);
  await writeFile(join(root,path),JSON.stringify({商品:[{编码:'FAKE',进价:91,说明:null}]}));
  for (const candidate of process.platform === 'win32' ? [path,path.toUpperCase()] : [path]) {
    const conflict = await bind('more',edited.revision,candidate);
    assert.equal(conflict.status,'failed');
    assert.match(conflict.error,/刷新/);
  }
  assert.deepEqual(await run({action:'get',id}),edited);
});
test('manual, imported and composed definitions: no model; explicit confirmation, source and board CAS, replay',async t => {
  const root = await fixture(t);
  const {run,dispose} = createStudioHost({storageDomain:memory(), get(){assert.fail('no model access');}});
  t.after(dispose);
  const make = async (request,key) => run(confirm(await run(request),key));
  const saved = await make({action:'manual',definition},'first');
  const {text} = await run({action:'export',id:saved.id,revision:1});
  const imported = await make({action:'import',text},'second');
  const composed = await make({action:'compose',name:'组合',selections:[{id:imported.id,revision:1}]},'third');
  for (const [index,target] of [saved,imported,composed].entries()) {
    const id = target.id;
    const scope = {id,expectedRevision:1,root,consent:true};
    const inspect = {...scope,action:'inspectBinding',path};
    const bind = async () => {
      const {version} = await run(inspect);
      return ready(run,{...scope,action:'bind',bindings:[{...mapping(version), table:target.definition.tables[0].key}]});
    };
    const initial = await bind();
    assert.doesNotMatch(JSON.stringify(initial),/receipt/);
    await writeFile(join(root,path),JSON.stringify(contents)+' '.repeat(index+1));
    await assert.rejects(run(confirm(initial,'stale-'+id)),{code:'STALE'});
    assert.equal((await run({action:'stop',jobId:initial.jobId})).status,'stopped');
    assert.deepEqual(await run({action:'get',id}),target);
    const first = await bind(), concurrent = await bind();
    const request = confirm(first,'bind-'+id);
    const done = await run(request);
    assert.deepEqual(await run(request),done);
    assert.equal(done.revision,2);
    assert.deepEqual(done.base,done.data);
    assert.equal(Object.values(done.data)[0][0].price,3);
    assert.doesNotMatch(JSON.stringify(done),/receipt/);
    await assert.rejects(run(confirm(concurrent,'other-'+id)),{code:'STALE'});
    await run({action:'stop',jobId:concurrent.jobId});
    await assert.rejects(run(inspect),{code:'STALE'});
  }
});

// Exercise the actual element handlers with a tiny in-memory renderer. No GUI
// or installed model is involved. The host source reader sees synthetic files.
test('picker requires explicit header and preview clicks, sheet and field choices; new root invalidates old grant',async t => {
  const root = await fixture(t);
  const source = await openSources({root});
  t.after(() => source.revoke());
  const hooks = [], reads = [], requests = [];
  let state = null, cursor;
  const Binding = createBinding({
    createElement:(type,props,...children) => ({type,props,children:children.flat()}),
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i],next => { hooks[i] = next; }];
    },
    useRef:() => hooks[cursor++] ??= {current:null},
    useEffect(fn) { if (!hooks[cursor]) t.after(hooks[cursor] = fn()); cursor++; },
  });
  function elements(kind) {
    cursor = 0;
    const tree = Binding({board,state,onChange:next => { state = next; },locale:'zh',onBind:r => requests.push(r),
      request(r) { reads.push(r); return inspectBinding(board,source,r.path); }});
    const scan = el => !el?.type ? [] : [...(el.type===kind ? [el] : []),...el.children.flatMap(scan)];
    return scan(tree);
  }
  const change = (type,i,value) => elements(type)[i].props.onChange({target:{value}});
  const button = label => elements('button').find(b => b.children[0]===label).props;
  const preview = () => button('授权读取并预览绑定');
  change('input',0,root);
  change('input',1,path);
  assert.equal(preview().disabled,true);
  assert.equal(reads.length,0);
  await button('授权读取表头').onClick();
  assert.deepEqual(reads,[{action:'inspectBinding',id:board.id,expectedRevision:1,consent:true,root,path}]);
  assert.equal(preview().disabled,true);
  change('select',1,'商品');
  assert.equal(preview().disabled,true);
  change('select',3,'进价');
  assert.equal(preview().disabled,false);
  assert.equal(requests.length,0);
  preview().onClick();
  const version = state.parts[0].header.version;
  assert.deepEqual(requests,[{action:'bind',id:board.id,expectedRevision:1,root,consent:true,bindings:[mapping(version)]}]);
  change('input',0,root+'-other');
  assert.equal(state.parts[0].header,undefined);
  assert.equal(preview().disabled,true);
});
