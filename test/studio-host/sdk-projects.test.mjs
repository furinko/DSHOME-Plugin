// Installed DSH, offline model. All SDK services, board writes and project files
// are real. No desktop profile, API credential, user session or web server.
import assert from 'node:assert/strict';
import test from 'node:test';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { create, latest } from '../studio-store/fixtures.mjs';
import { publication } from './project-fixture.mjs';

const supported = process.platform === 'win32' && process.versions.electron && process.env.DSH_INSTALL_DIR;
const say = text => ({ type: 'text', text });
const add = result => ({ summary: '登记交付', actions: [{ type: 'add', table: 'steps', values: { result } }] });

test('installed DSH plans, works in the bound roots, verifies, returns a proposal and resumes from disk', { skip: !supported }, async t => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'whale-project-test-'));
  const home = process.env.DSH_HOME;
  process.env.DSH_HOME = join(base, 'home');
  t.after(async () => {
    if (home) process.env.DSH_HOME = home;
    else delete process.env.DSH_HOME;
    assert.equal(await realpath(base), base);
    assert.equal(dirname(base), parent);
    assert.match(basename(base), /^whale-project-test-[\w-]{6}$/);
    await rm(base, { recursive: true });
  });
  const { withKernel, route } = await import('../studio-hostproof/kernel.mjs');
  const main = join(base, 'manuscripts'), reference = join(base, 'reviews');
  await mkdir(main);
  await mkdir(reference);
  await writeFile(join(reference, 'notes.txt'), 'Synthetic editorial requirement', {flag:'wx'});

  const script = [];
  let seq = 0;
  const call = (name, args) => ({ type: 'tool-call', id: 'call-' + ++seq, name, arguments: JSON.stringify(args) });
  const review = () => call('wb_propose_data_change', add('chapter.md'));
  const write = (file_path, content) => call('write', {file_path, content});
  const sdk = body => withKernel(() => {
    assert.ok(script.length, 'unexpected model call');
    return script.shift();
  }, async ({ctx, use, events, requests}) => {
    await use('storage');
    await use('storage-json', {root:join(base, 'storage')});
    await use('storage-domain', {backend:'json'});
    for (const name of ['client-connection','api-remote-access','api-gateway']) await use(name);
    await use('agent-default-model', route);
    await use('session-query-sqlite', {path:':memory:', openAt:'never'});
    for (const name of ['workspace','attachment-local','commands','client-file-upload','api-session-controller',
      'tool-fs','tool-present','subprocess-local','pwsh-local','shell-env','tool-pwsh']) await use(name);
    await use('timeline', {reportsEnabled:false});
    await use('tool-todo', {allowParallelInProgress:false});
    const unregister = await ctx.agentPresets.register({id:'standard', plugins:[]});
    const host = createStudioHost(ctx);
    const peer = new AbortController().signal;
    const rpc = r => host.run(r, undefined, peer, () => true);
    try {
      await body({ctx, rpc, requests, events, revoke: () => host.revoke(peer)});
      assert.equal(script.length, 0);
    } finally {
      await host.dispose();
      await unregister();
    }
  }, {sessionLogs:join(base, 'sessions')});

  let boardId, projectId, sessionId;
  const status = () => ({ action:'assistantProjects', boardId });
  await sdk(async ({ctx, rpc, requests, events}) => {
    const store = createStore(ctx.storageDomain);
    boardId = (await store.run(create(publication()))).id;
    await store.close();
    const shared = { boardId, expectedRevision:1, consent:true };
    const workspace = await ctx.workspaceRegistry.create(main, '编辑部');
    const bound = await rpc({action:'assistantBindProject', ...shared, version:0, scope:{table:'works',rowId:'a'},
      roots:[{label:'文稿',path:main},{label:'审阅',path:reference}], goal:'交付第一章及审阅记录'});
    ({id:projectId, sessionId} = bound.items[0]);
    assert.equal(requests.length, 0);
    assert.equal(ctx.agents.get(sessionId), undefined);

    async function run(mode) {
      const request = { ...shared, action:'assistantRunProject', mode, projectId, requestId:mode, version:(await rpc(status())).version };
      await rpc(request);
      const agent = ctx.agents.get(sessionId);
      await agent.whenIdle();
      assert.equal(ctx.workingDirectory.get(agent.session), main);
      assert.ok(workspace.sessionIds.includes(sessionId));
      const before = requests.length;
      const doc = await rpc(request); // Same request after a lost response, even with a stale version.
      await agent.whenIdle();
      assert.equal(requests.length, before);
      return doc.items[0];
    }

    script.push(call('wb_overview', {}), call('read',{file_path:join(reference,'notes.txt')}),
      write('premature.md','forbidden'), say('准备规划。'),
      call('timeline_tree',{action:'start',title:'审阅并交付'}),
      call('timeline_tasks',{tasks:[{id:'draft',title:'撰写第一章'}]}), say('第一步已列出。'));
    const planned = await run('plan');
    const toolsFor = request => request.tools.map(t => t.name);
    assert.ok(toolsFor(requests[0]).includes('read'));
    assert.ok(!toolsFor(requests[0]).includes('write'));
    assert.ok(!toolsFor(requests[0]).includes('pwsh'));
    assert.ok(!toolsFor(requests[0]).includes('wb_start_task'));
    assert.equal(planned.runs[0].status, 'completed');
    assert.deepEqual(planned.plan, [{id:'draft',title:'撰写第一章',status:'pending'}]);
    assert.equal(planned.nextId, 'draft');
    assert.deepEqual(planned.runs[0].evidence, [{kind:'failed',tool:'write'}]);
    await assert.rejects(readFile(join(main,'premature.md')), {code:'ENOENT'});
    assert.match(JSON.stringify(requests.at(-1).messages), /Synthetic editorial requirement/);
    assert.match(JSON.stringify(requests[0].messages), /交付第一章及审阅记录/);

    script.push(write('chapter.md','An opening'), write(join(reference,'check.txt'),'Reviewed'),
      call('pwsh',{command:"if ((Get-Content -Raw -LiteralPath 'chapter.md') -cne 'An opening') { exit 5 }"}),
      call('present',{files:[{path:'chapter.md'}]}),
      say('已完成实际工作。'), write('repeat.md','forbidden'),
      call('timeline_tasks',{tasks:[{id:'draft',status:'blocked',note:'初稿已经核对，等待登记确认'}]}), review(), say('请核对数据卡。'));
    const first = requests.length;
    const produced = await run('execute');
    assert.equal(produced.nextId, null);
    assert.equal(produced.runs[0].stepId, 'draft');
    assert.ok(requests[first].messages.some(m => m.content.some(b => b.text?.includes('"executingId":"draft"'))));
    assert.ok(requests.at(-1).messages.some(m => m.content.some(b => b.text?.includes('仍为待办'))));
    assert.ok(toolsFor(requests[first]).includes('write'));
    assert.ok(!toolsFor(requests[first]).includes('wb_patch_definition'));
    assert.ok(!toolsFor(requests.at(-1)).includes('write'));
    assert.equal(produced.plan[0].status, 'blocked');
    assert.equal(produced.reviewId, null);
    assert.equal(produced.runs[0].summary, '请核对数据卡。');
    assert.deepEqual(produced.runs[0].evidence, [
      {kind:'changed',root:0,path:'chapter.md'}, {kind:'changed',root:1,path:'check.txt'},
      {kind:'command',tool:'pwsh',exitCode:0}, {kind:'presented',root:0,path:'chapter.md'}, {kind:'failed',tool:'write'},
    ]);
    assert.equal(events.filter(e => e.event.data?.source?.kind === 'whale-project').length, 2);
    assert.equal(await readFile(join(main,'chapter.md'),'utf8'), 'An opening');
    assert.equal(await readFile(join(reference,'check.txt'),'utf8'), 'Reviewed');
    await assert.rejects(readFile(join(main,'repeat.md')), {code:'ENOENT'});
    assert.equal(produced.pending, 1);
    assert.equal((await rpc(latest(boardId))).data.steps.length, 0);
    const [card] = (await rpc({action:'assistantGet',sessionId})).cards;
    await rpc({action:'assistantConfirmCard',sessionId,cardId:card.cardId,requestId:'publish'});
    const board = await rpc(latest(boardId));
    assert.deepEqual(board.data.steps.map(row => [row.ref,row.result]), [['One','chapter.md']]);
    assert.deepEqual(evaluate(board.definition,board.data).rows.works.map(row => row.count), [1,0]);
    const [committed] = (await rpc(status())).items;
    assert.deepEqual(committed.commit, {revision:2,count:1});
    assert.equal(committed.pending, 0);
    assert.equal(committed.reviewId, 'draft');
    assert.equal(JSON.stringify(board).includes(basename(base)), false);
    assert.equal(await ctx.sessions.flush(ctx.agents.get(sessionId).session), true);
  });

  // All Cordis services have been disposed, including the native Agent.
  await sdk(async ({ctx, rpc, requests, revoke}) => {
    const [item] = (await rpc(status())).items;
    assert.equal(item.sessionId, sessionId);
    assert.equal(item.plan[0].status, 'blocked');
    assert.equal(item.runs[0].status, 'completed');
    assert.equal(item.commit.revision, 2);
    const opened = await rpc({action:'assistantOpen',boardId,projectId});
    assert.equal(opened.sessionId, sessionId);
    assert.equal(opened.approvalMode, 'manual');
    const waiting = await rpc(status());
    await assert.rejects(rpc({action:'assistantRunProject', boardId, projectId, mode:'execute', requestId:'repeat',
      consent:true, version:waiting.version, expectedRevision:2}), {code:'INVALID'});
    assert.deepEqual(await rpc(status()), waiting);
    assert.equal(requests.length, 0);

    // Only explicit reconciliation can close the original blocked step.
    const finish = {id:'draft',status:'done',note:'核对交付记录后完成'};
    script.push(call('wb_query_rows',{table:'steps'}),
      call('timeline_tasks',{tasks:[{...finish,title:'改名'}]}),
      call('timeline_tasks',{tasks:[{...finish,id:'other',title:'另立任务'}]}),
      call('timeline_tasks',{tasks:[finish]}), say('登记已确认。'));
    await rpc({action:'assistantRunProject',boardId,projectId,mode:'sync',requestId:'ack',
      consent:true,version:waiting.version,expectedRevision:2});
    await ctx.agents.get(sessionId).whenIdle();
    const allowed = requests[0].tools.map(tool => tool.name);
    assert.ok(allowed.includes('timeline_tasks'));
    assert.ok(!allowed.some(name => ['timeline_tree','write','pwsh','todo_write'].includes(name)));
    const [checked] = (await rpc(status())).items;
    assert.deepEqual(checked.plan, [{id:'draft',title:'撰写第一章',status:'done'}]);
    assert.equal(checked.reviewId, null);
    assert.equal((await rpc(latest(boardId))).data.steps.length, 1);

    const chatStart = requests.length;
    script.push(call('pwsh',{command:'exit 7'}), say('检查发现错误。'));
    await ctx.sessionController.prompt({sessionId, requestId:'direct-chat',mode:'queue',content:[say('重新检查')]}, new AbortController().signal);
    await ctx.agents.get(sessionId).whenIdle();
    const [chat] = (await rpc(status())).items[0].runs;
    assert.equal(chat.mode, 'chat');
    assert.deepEqual(chat.evidence, [{kind:'command',tool:'pwsh',exitCode:7}]);
    assert.equal((await rpc(latest(boardId))).revision, 2);
    assert.equal(requests.length - chatStart, 2);

    // Reporting uses the existing command result, never a second shell run.
    const syncStart = requests.length;
    script.push(call('wb_query_rows', { table: 'steps' }),
      call('wb_propose_data_change', add('检查退出码 7，等待核对')), say('核对已有运行结果后提出回填。'));
    await rpc({action:'assistantRunProject', boardId, projectId, mode:'sync', requestId:'sync',
      consent:true, version:(await rpc(status())).version, expectedRevision:2});
    await ctx.agents.get(sessionId).whenIdle();
    const visible = requests[syncStart].tools.map(t => t.name);
    assert.ok(visible.includes('wb_query_rows') && visible.includes('wb_propose_data_change'));
    assert.ok(!visible.some(name => ['pwsh','read','write','timeline_tasks'].includes(name)));
    const [{ runs: [synced], pending }] = (await rpc(status())).items;
    assert.equal(synced.mode, 'sync');
    assert.deepEqual(synced.evidence, []);
    assert.equal(pending, 1);
    const card = (await rpc({action:'assistantGet',sessionId})).cards.find(c => c.status === 'pending');
    await rpc({action:'assistantDismissCard', sessionId, cardId:card.cardId});
    assert.equal((await rpc(latest(boardId))).revision, 2);
    assert.equal((await rpc(status())).items[0].pending, 0);
    const beforeCancel = requests.length;

    // A cancellation during preparation returns claimed messages to the host
    // inbox. Revocation drops only this command, preserving the user's queue.
    const agent = ctx.agents.get(sessionId);
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const off = ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.agent === agent) {
        entered.resolve();
        await resume.promise;
      }
      return next();
    });
    const doc = await rpc(status());
    const queued = await rpc({action:'assistantRunProject', boardId, projectId, mode:'plan', requestId:'interrupt',
      consent:true, version:doc.version, expectedRevision:2});
    const stoppedId = queued.items[0].runs[0].id;
    await entered.promise;
    await ctx.sessionController.prompt({sessionId,requestId:'keep',mode:'queue',content:[say('保留这条消息')]}, new AbortController().signal);
    revoke();
    resume.resolve();
    await agent.whenIdle();
    off();
    const ids = () => agent.inbox.nextTurn.map(message => message.source.rpcId);
    assert.deepEqual(ids(), ['keep']);
    assert.equal((await rpc(status())).items[0].runs[0].status, 'unknown');
    await rpc({action:'assistantOpen',boardId,projectId});
    assert.equal((await rpc(status())).items[0].runs[0].status, 'unknown', 'opening the drawer cannot revive cancelled work');
    agent.inbox.remove(agent.inbox.nextTurn[0].id);
    agent.followup({role:'user',id:crypto.randomUUID(),source:{kind:'user',rpcId:stoppedId},content:[say('旧指令')]});
    await agent.whenIdle();
    assert.deepEqual(ids(), []);
    assert.equal(requests.length, beforeCancel, 'a leaked copy of the old claim cannot reach the model');
  });
});
