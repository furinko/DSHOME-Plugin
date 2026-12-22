// $env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE test/studio-hostproof/bundle-loop.mjs <unpacked bundle>
// No source-tree product imports. Exercise the installed SDK's connection,
// owner gateway, AgentLoop and Storage; only the wire carrier and LLM are local.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { withKernel, route, foldConsumedWork, defineTool, createScope } from './kernel.mjs';
import { desktopRows } from './desktop.mjs';

const sdk = createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'));
const { Context } = sdk('@deepseek-ai/cordis');
const { TypertRegistry } = sdk('@deepseek-ai/dsh-typert-registry');
const { RemoteAccessService } = sdk('@deepseek-ai/dsh-api-remote-access');
const { TypertGatewayService } = sdk('@deepseek-ai/dsh-api-gateway');
const { installConnection } = sdk('@deepseek-ai/dsh-client-connection/client');
const { Storage } = sdk('@deepseek-ai/dsh-storage');
const { DomainFacility } = sdk('@deepseek-ai/dsh-storage-domain');
const { JsonStorageBackend } = sdk('@deepseek-ai/dsh-storage-json');
assert.ok(process.argv[2], 'Pass the unpacked preview.33 bundle folder');
const bundle = await realpath(process.argv[2]);
const pkg = JSON.parse(await readFile(join(bundle,'package.json'), 'utf8'));
assert.equal(pkg.name, 'dshome-plugin');
assert.match(pkg.version, /^0\.5\.0-preview\.33(?:[-.]|$)/);
const entry = join(bundle, 'index.js');
const hash = async () => createHash('sha256').update(await readFile(entry)).digest('hex');
const digest = await hash();
const desktop = process.argv.includes('--desktop');
const r1 = pkg.version === '0.5.0-preview.33-whale.1';
const published = process.argv.includes('--published');
const productionNames = ['project_list','project_find','project_search','project_read','data_inspect','data_sample',
  'data_query','data_bind','data_cite','workbench_inspect','workbench_define','workbench_patch','workbench_layout',
  'workbench_simulate','workbench_compare','workbench_validate','workbench_ask','workbench_submit'].sort();
const sortedNames = entries => entries.map(t => t.name).sort();
const reproduce = published && pkg.version === '0.5.0-preview.33-whale.2';
assert.ok(!published || !r1, 'Use R2 or a later release for --published');
const preflight = !r1;
assert.ok(!r1 || !process.argv.includes('--preflight'), 'R1 has no preflight RPC');

async function mount(storage, answer, test) {
  const backend = new JsonStorageBackend(storage);
  try {
    await withKernel(answer, async fixture => {
      const { ctx } = fixture;
      new Storage(ctx);
      ctx.storage.backend.register('json', backend);
      ctx.provide('storageDomain', new DomainFacility(ctx, {backend:'json'}));
      await ctx.plugin(sdk('@deepseek-ai/dsh-client-connection'));
      new RemoteAccessService(ctx);
      new TypertGatewayService(ctx, {websocketHeartbeatIntervalMs:30000, streamInboxBytes:1048576});
      const handler = ctx.connection.createSharedFetchHandler('/api');
      const created = desktop ? await desktopRows(fixture,preflight ? {reportsEnabled:false,reminderIterations:1} : {}) : [];
      assert.equal(await hash(), digest, 'bundle changed during probe');
      const product = await import(`${pathToFileURL(entry).href}?proof=${randomUUID()}`);
      await ctx.plugin({name:product.name, inject:product.inject, apply:product.apply});
      assert.equal(ctx.get('webServer'), undefined);
      const client = new Context();
      try {
        new TypertRegistry(client);
        installConnection(client, { interactions:'none', transport:{
          openStream:() => assert.fail('no remote stream'),
          fetch: (path, init) => handler.fetch(new Request('http://offline.invalid/' + path, init),ctx.connection.browserPeer),
        }});
        const link = client.connection;
        const release = link.registerGenerationSource((signal,ready) => new Promise(resolve => {
          signal.addEventListener('abort', resolve, {once:true});
          ready({home:'/synthetic'});
        }));
        const ready = Promise.withResolvers();
        const off = link.generation.subscribe(() => { if (link.generation.getSnapshot()?.id) ready.resolve(); });
        const loop = link.start({});
        try {
          await ready.promise;
          const call = async request => {
            const payload = {args:{request:{action:'studio', request}}};
            const reply = await link.rpc.call('/api','dshomePlatform/run',payload, AbortSignal.timeout(5000));
            assert.equal(reply.ok, true, JSON.stringify(reply.error));
            assert.equal(reply.value.ok,true,`${request.action}: ${reply.value.code} ${reply.value.error}`);
            return reply.value.studio;
          };
          await test({...fixture,call,created});
        } finally {off(); loop.stop(); release();}
      } finally {await client.fiber.dispose();}
    }, {desktop});
  } finally {await backend.close();}
}

const table = 'batches', field = 'total';
const definition = {version:3, name:'批次结算', tables:[{key:table, label:'批次', primary:'key', fields:[
  {key:'key',label:'编号',type:'text'}, {key:'gross',label:'原额',type:'number'},
  {key:'fee',label:'费用',type:'number'}, {key:field,label:'实收',type:'number',formula:'gross - fee'},
]}],views:[{key:'bill',title:'结算清单',kind:'table',table}]};
const rows = [{_id:'T2',key:'T2',gross:531,fee:4},{_id:'T9',key:'T9',gross:13,fee:19}];
const toolChain = ['project_list','project_read','data_inspect','data_sample','workbench_define',
  'data_bind','data_cite','workbench_simulate','workbench_compare','workbench_validate','workbench_submit'];
function script({messages,tools}, n) {
  assert.doesNotMatch(JSON.stringify(messages), /whale-sdk-proof-|whale-bundle-proof-|Current working directory/);
  const replies = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content[0].text));
  assert.equal(replies.length,n-1);
  for (const result of replies) assert.equal(result.ok,true,JSON.stringify(result));
  if (n === toolChain.length+1) {
    assert.equal(replies.at(-1).submitted,true);
    return {type:'text',text:'已提交草案供确认。'};
  }
  const name = toolChain[n-1];
  assert.ok(tools.some(t => t.name === name), `missing tool: ${name}`);
  const file = suffix => replies[0].entries.find(e => e.path.endsWith(suffix)).path;
  const input = [
    () => ({}), () => ({path:file('.md')}), () => ({path:file('.csv')}), () => ({path:file('.csv'),limit:1}),
    () => ({definition}), () => ({table,receipt:replies[3].receipt,fields:{key:'编号',gross:'原额',fee:'费用'}}),
    () => ({table,field,receipt:replies[1].receipt,line:1}),
    () => ({data:{[table]:[{_id:'TEST',key:'TEST',gross:17,fee:9}]},expect:[{table,field,id:'TEST',value:8}]}),
    () => ({expect:[{table,field,id:'T2',value:527}]}), () => ({}), () => ({}),
  ][n-1]();
  return {type:'tool-call',name,id:`proof-${n}`,arguments:JSON.stringify(input)};
}

async function proof(storage) {
  let saved;
  const requestId = randomUUID();
  let scriptError;
  await mount(storage, (...args) => {
    try { return script(...args); }
    catch (e) { scriptError ??= e; return {type:'text',text:'fixture failed'}; }
  }, async ({ctx,call,root,events,requests,created,providerCalls}) => {
    // Simulate a host plugin contributing to the already committed agent layer.
    // Unlike a normal root registration, restrict({allow:[]}) cannot hide this.
    const publishedChecks = [];
    let ambientCalls = 0;
    const legacy = ctx.tools.get('dshome_whale');
    assert.ok(legacy, 'legacy root tool must actually be mounted');
    if (published) ctx.on('agent/created', async ({agent}) => {
      // Mirror dsh-cua/src/tool-registration.ts without loading a runtime,
      // native helper, GUI, or any actual capability. Same key, distinct fiber.
      await Promise.resolve();
      const name = 'cua_run_code';
      const foreign = defineTool({name,description:'NON_STUDIO_CANARY',parameters:{},
        output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
        execute:async()=>{ ambientCalls++; return 'FOREIGN_RESULT'; }});
      const scope = createScope(agent.ctx,agent);
      scope.ctx.tools.include({get:key=>key === name ? foreign : undefined,getAll:()=>[foreign]});
      scope.ctx.systemPrompt.section({name:'proof:canary',order:96,text:'NON_STUDIO_CANARY'});
      const entries = ctx.tools.getAll(agent);
      assert.equal(ctx.tools.get('dshome_whale',agent),undefined);
      assert.ok(!entries.some(t => t.name === 'dshome_whale'));
      if (!reproduce && publishedChecks.length > 0) assert.deepEqual(sortedNames(entries),productionNames);
      publishedChecks.push({listed:entries.includes(foreign),found:ctx.tools.get(name,agent) === foreign});
    });
    if (reproduce) {
      providerCalls.length = 0;
      await assert.rejects(call({action:'preflight',...route,withSource:true}), /WH-A-POST-EXTRA/);
      assert.deepEqual(publishedChecks,[{listed:true,found:true}]);
      assert.deepEqual(providerCalls,[]);
      assert.equal(ambientCalls,0);
      console.log('PASS R2 control: post-commit registration reproduced WH-A-POST-EXTRA without model or tool calls');
      return;
    }
    if (preflight) {
      providerCalls.length = 0;
      for (const withSource of [false,true]) {
        assert.deepEqual(await call({action:'preflight',...route,withSource}), {ok:true});
        assert.deepEqual(providerCalls, []);
        assert.equal(requests.length,0);
        assert.ok(events.every(({event}) => !/^(?:turn|request|step|tool|agent|plugin:timeline)\//.test(event.type)));
        for (const {id} of events) {
          assert.equal(ctx.agents.get(id),undefined);
          assert.equal(ctx.sessions.get(id),undefined);
        }
      }
      events.length = created.length = 0;
      console.log('PASS bundled preflight before project exists; no discovery, inference, tool or live session');
    }
    const project = join(root,'grant');
    await mkdir(project);
    await writeFile(join(project,'口径.md'),'实收等于原额减费用。',{flag:'wx'});
    await writeFile(join(project,'批次.csv'),'编号,原额,费用\nT2,531,4\nT9,13,19\n',{flag:'wx'});
    assert.deepEqual((await call({action:'list'})).boards,[]);
    let job = await call({action:'start',root:project,consent:true,prompt:'按目录里的规则从 CSV 整表制作结算台。',...route});
    const deadline = AbortSignal.timeout(15000);
    while (job.status === 'running') {
      await wait(40,undefined,{signal:deadline});
      job = await call({action:'poll',jobId:job.jobId});
    }
    if (scriptError) throw scriptError;
    if (published) {
      assert.deepEqual(publishedChecks,Array.from({length:3},()=>({listed:false,found:false})));
      assert.equal(ambientCalls,0);
      for (const r of requests) {
        assert.deepEqual(sortedNames(r.tools),productionNames);
        assert.doesNotMatch(JSON.stringify([r.tools,r.messages]), /cua_run_code|NON_STUDIO_CANARY|FOREIGN_RESULT/);
      }
      console.log('PASS post-commit foreign registration hidden in both preflights and production');
    }
    if (desktop) console.log('Desktop subset + Timeline:', JSON.stringify({created,progress:job.events.slice(0,4)}));
    assert.equal(job.status,'ready',JSON.stringify({error:job.error, progress:job.events, requests:requests.length}));
    assert.deepEqual(job.events.slice(0,4).map(e => e.message), [
      '准备独立制作任务。','正在核验本次只读目录授权。',
      ...(r1 ? ['制作助手已启动','制作助手第 1 步'] : ['制作助手会话已就绪','制作助手第 1 步开始']),
    ]);
    if (desktop) {
      assert.equal(created.length,1);
      assert.equal(created[0].preset, undefined);
      assert.deepEqual(created[0].messages, []);
      assert.deepEqual(created[0].tools.toSorted(),requests[0].tools.map(t => t.name).sort());
      assert.ok(created[0].tools.every(t => /^(project|data|workbench)_/.test(t)));
      assert.doesNotMatch(JSON.stringify(requests.map(r => r.messages)), /Timeline storage|Current Timeline plan|coding agent powered by|Task progress checkpoint/);
    }
    const stream = events.map(e => e.event);
    assert.equal(ctx.tools.get('dshome_whale'),legacy);
    const headers = stream.filter(e => e.type === 'request/header');
    assert.ok(headers.length);
    for (const e of headers) assert.deepEqual(sortedNames(e.data.header.tools),productionNames);
    assert.equal(new Set(events.map(e => e.id)).size,1);
    assert.equal(foldConsumedWork(stream).end.data.reason.kind,'completed');
    assert.equal(ctx.agents.get(events[0].id),undefined);
    assert.equal(ctx.sessions.get(events[0].id),undefined);
    assert.equal(requests.length,toolChain.length+1);
    assert.deepEqual(stream.filter(e => e.type === 'tool/call').map(e => e.data.name),toolChain);
    const replies = stream.filter(e => e.type === 'tool/result').map(e => JSON.parse(e.data.message.content[0].text));
    assert.equal(replies.length,toolChain.length);
    assert.equal(replies[5].count,2);
    assert.equal(replies[7].passed,1);
    assert.equal(replies[8].passed,1);
    assert.equal(replies[9].issueCount,0);
    assert.equal(replies[10].submitted,true);
    assert.doesNotMatch(JSON.stringify(requests.map(r => r.messages)), /"T9"|\\"T9\\"/);
    assert.deepEqual(job.draft.data[table],rows,'binding must import the whole CSV, never simulated rows');
    assert.equal(job.draft.evidence[0].path,'口径.md');
    assert.equal(job.draft.bindings[table].path,'批次.csv');
    assert.doesNotMatch(JSON.stringify(job.draft), /"receipt":|whale-sdk-proof-/);
    assert.deepEqual((await call({action:'list'})).boards,[], 'draft must not publish');
    saved = await call({action:'confirm',jobId:job.jobId,revision:job.revision,requestId,confirm:true});
    assert.equal(saved.revision,1);
    assert.deepEqual(saved.data[table],rows);
    assert.equal((await call({action:'list'})).boards.length,1);
    console.log(`PASS packaged Host → ${requests.length} model requests, ${replies.length} native tools → ready → confirm`, toolChain.join(' → '));
  });
  if (reproduce) return;
  // Both the initial SDK Context and its disposable source directory are gone.
  await mount(storage, () => assert.fail('unexpected model request on reopen'), async ({call,requests,events}) => {
    const list = await call({action:'list'});
    assert.deepEqual(list.boards.map(b => b.id),[saved.id]);
    const board = await call({action:'get',id:saved.id});
    assert.deepEqual(board,saved);
    assert.equal((await call({action:'receipt',requestId})).board.id,board.id);
    assert.equal(requests.length,0);
    assert.equal(events.length,0);
    console.log('PASS new SDK Host + reopened JSON backend: exact revision 1, two CSV rows, formula evidence and receipt; no model calls');
  });
}

const storage = await mkdtemp(join(tmpdir(),'whale-bundle-proof-'));
const watchdog = setTimeout(() => {console.error('bundle-loop stalled');process.exit(1);},30000);
try {
  console.log(`Testing ${pkg.name}@${pkg.version}, Host sha256=${digest}`);
  await proof(storage);
} finally {
  clearTimeout(watchdog);
  assert.equal(dirname(resolve(storage)),resolve(tmpdir()));
  assert.match(basename(storage), /^whale-bundle-proof-[\w-]{6}$/);
  assert.equal(await realpath(storage), storage);
  await rm(storage,{recursive:true});
}
