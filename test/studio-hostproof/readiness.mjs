// Run in the packaged Node runtime, no profile/real credentials/model/project.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { desktopRows } from './desktop.mjs';
import { withKernel, route } from './kernel.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { runAgent } from '../../src/dshome/platform/studio/agent/index.mjs';

const reply = (_, n) => n === 1 ? {type:'tool-call',id:'local-call',name:'probe',arguments:'{}'} : {type:'text',text:'done'};
for (const reportsEnabled of [true,false]) await withKernel(reply, async fixture => {
  const {ctx,events,root,use,requests,providerCalls} = fixture;
  await use('storage');
  await use('storage-json',{root:join(root,'storage')});
  await use('storage-domain',{backend:'json'});
  await use('client-connection');
  await use('api-remote-access');
  const created = await desktopRows(fixture,{reportsEnabled,intervalMs:60000,reminderIterations:1});
  const identities = [], observed = [];
  let caller, host;
  await ctx.plugin({name:'fixture-host', inject:['storageDomain'], apply(scope) {
    scope.inject(['agents'], sub => {
      caller = sub;
      host = createStudioHost(sub);
    });
  }});
  assert.ok(host && caller !== ctx);
  ctx.on('agent/created', ({agent}) => {
    const local = agent.ctx.tools.getAll(agent);
    const plugin = caller.get('tools').getAll(agent);
    const rootTools = ctx.tools.getAll(agent);
    identities.push(agent === ctx.agents.get(agent.id) && agent === caller.get('agents').get(agent.id)
      && local.length === plugin.length && local.length === rootTools.length
      && local.every((tool,i) => tool === plugin[i] && tool === rootTools[i]));
  });
  ctx.on('agent/request', (payload,next) => { observed.push('request'); return next(); },{global:true});
  ctx.on('llm/stream', (payload,next) => { observed.push('stream'); return next(); },{global:true});
  ctx.on('tools/result', () => { observed.push('tool'); },{global:true});
  try {
    const peer = new AbortController().signal;
    const probe = args => host.run({action:'preflight',...route,withSource:true,...args}, undefined, peer);
    const before = ctx.tools.getAll().map(t => t.name);
    providerCalls.length = 0;
    for (const args of [{root:'forbidden'},{prompt:'forbidden'},{provider:'missing-route'}]) {
      await assert.rejects(probe(args));
      assert.equal(created.length,0);
    }
    for (const withSource of [false,true]) {
      assert.deepEqual(await probe({withSource}),{ok:true});
      await setImmediate();
      const snapshot = created.at(-1);
      assert.equal(snapshot.preset, undefined);
      assert.deepEqual(snapshot.messages,[]);
      assert.equal(snapshot.tools.includes('project_list'),withSource);
      for (const name of ['workbench_design','workbench_test','workbench_submit']) assert.ok(snapshot.tools.includes(name));
      assert.ok(snapshot.tools.every(x => /^(project|workbench|data)_/.test(x)));
      assert.deepEqual(ctx.tools.getAll().map(t => t.name),before);
      assert.equal(requests.length,0);
      assert.deepEqual(observed,[]);
      for (const {id,event} of events) {
        assert.ok(['session/title','permission/preset','sandbox/mode','approval/policy','workspace-root/change'].includes(event.type),event.type);
        assert.equal(ctx.agents.get(id),undefined);
        assert.equal(ctx.sessions.get(id),undefined);
      }
    }
    assert.deepEqual(identities,[true,true]);
    console.log('Preflight:', {reportsEnabled,providerCalls,ephemeralEvents:[...new Set(events.map(row => row.event.type))]});
    assert.deepEqual(providerCalls,[]);
    const progress = [];
    assert.equal(await runAgent(caller,{...route,prompt:'synthetic',timeoutMs:3000,
      tools:[{name:'probe',description:'probe',parameters:{type:'object',properties:{}},execute:async()=>({ok:true})}],
      onProgress:e=>progress.push(e.type)}),'done');
    assert.deepEqual(progress,['started','step','tool','result','step','completed']);
    assert.deepEqual(identities,[true,true,true]);
    assert.equal(requests.length,2);
    assert.ok(observed.includes('stream') && observed.includes('request') && observed.includes('tool'));
    for (const request of requests) {
      assert.deepEqual(request.tools.map(t => t.name),['probe']);
      assert.doesNotMatch(JSON.stringify(request.messages),/Timeline|Task progress checkpoint|coding agent powered by/);
    }
    console.log('PASS scoped SDK identity + two local-only steps, Timeline threshold=1');
  } finally { await host.dispose(); }
}, {desktop:true});
