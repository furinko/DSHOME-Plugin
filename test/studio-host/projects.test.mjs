import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse } from 'node:path';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { memory, create, latest } from '../studio-store/fixtures.mjs';
import { publication } from './project-fixture.mjs';

const scope = { table: 'works', rowId: 'a' };
const add = (values, table = 'steps') => ({ type: 'add', table, values });
const change = (id, field, value) => ({ type: 'edit', table: 'steps', id, field, value });
const proposal = (...actions) => ({ summary: '已核对成果', actions });

async function setup(t, draft = publication()) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'whale-binder-'));
  const path = join(root, 'office');
  const db = memory();
  const store = createStore(db);
  const { id: boardId } = await store.run(create(draft));
  const agents = new Map(), events = new Map(), tools = new Map();
  const prompts = [], cancelled = [];
  const services = {
    agents, workspaceRegistry: { archivedSessionIds: [] },
    tools: {
      register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
      guard(fn) { return on('guard', fn); },
    },
    workingDirectory: { get: session => session.header.cwd },
    sessionController: {
      resolveAgent: () => ({ error: { code: 'session/not-found' } }),
      create({ sessionId, cwd }) {
        const session = { id: sessionId, header: { cwd } };
        const systemPrompt = { section(s) { this.current = s; return () => { this.current = null; }; } };
        agents.set(sessionId, { session, status: 'idle', ctx: { systemPrompt } });
        return { sessionId };
      },
      prompt(r) { prompts.push(r); return { accepted: true }; },
      cancel({ sessionId }) { cancelled.push(sessionId); },
    },
  };
  function on(key, fn) {
    assert.ok(!events.has(key), key);
    events.set(key, fn);
    return () => events.delete(key);
  }
  const host = createController({ store, hostCtx: { get: name => services[name], on } }, { assistant: { workspaceFs: {} } });
  t.after(async () => {
    await host.dispose();
    assert.equal(await realpath(root), root);
    assert.equal(dirname(root), parent);
    assert.match(basename(root), /^whale-binder-[\w-]{6}$/);
    await rm(root, { recursive: true });
    assert.equal(tools.size, 0);
    assert.equal(events.size, 0);
  });
  await mkdir(path);
  const peer = new AbortController();
  const rpc = (request, who = peer.signal, grant = () => true) => host.run(request, undefined, who, grant);
  const status = () => rpc({ action: 'assistantProjects', boardId });
  const common = { boardId, expectedRevision: 1, consent: true };
  const binding = { ...common, action: 'assistantBindProject', version: 0, scope, roots: [{ label: '本地', path }], goal: '核实交付' };

  async function bind(options) {
    const { items, version } = await rpc({ ...binding, ...options });
    const { id: projectId, sessionId } = items.at(-1);
    const open = extra => rpc({ action: 'assistantOpen', boardId, projectId, ...extra });
    const request = { action: 'assistantRunProject', ...common, projectId, version, mode: 'plan', requestId: 'test' };
    const run = extra => rpc({ ...request, ...extra });
    const agent = () => agents.get(sessionId);
    const tool = async (name, args = {}) => JSON.parse(await tools.get(name).execute(args, { agent: agent() }));
    const guard = name => events.get('guard')({ agent: agent(), name });
    const emit = (type, data) => events.get('session/event')(agent().session, { type, data });
    function admit(turn = 1) {
      emit('turn/start', { turn });
      emit('user/message', { turn, source: { kind: 'user', rpcId: prompts.at(-1).requestId } });
    }
    const end = (kind = 'completed', turn = 1) => emit('turn/end', { turn, reason: { kind } });
    const unbind = async () => rpc({ action: 'assistantUnbindProject', boardId, projectId, confirm: true,
      expectedRevision: (await rpc(latest(boardId))).revision, version: (await status()).version });
    return { projectId, sessionId, version, open, run, unbind, agent, tool, guard, emit, admit, end };
  }
  return { agents, prompts, cancelled, services, host, peer, boardId, rpc, bind, binding, status, db, path, root };
}

test('existing v3 workspace binding resolves mainDirectory and never touches removed Workspace.path', async t => {
  const { services, agents, path, root, bind } = await setup(t);
  const p = await bind();
  const mainCalls = [];
  const v3ws = { id: 'ws-v3-project', defaultEnvironmentId: 'env-v3-default', title: '已有项目空间',
    get path() { throw new Error('Workspace.path removed in v3'); } };
  services.workspaceRegistry.resolveByPath = async cwd => { assert.equal(cwd, path); return v3ws; };
  services.workspaceRegistry.environments = {
    mainDirectory(id) { mainCalls.push(id); return path; },
  };
  const createdWith = [];
  const originalCreate = services.sessionController.create;
  services.sessionController.create = request => {
    createdWith.push(request);
    return originalCreate({ ...request, cwd: request.workspaceId === v3ws.id ? path : request.cwd });
  };
  const opened = await p.open();
  assert.equal(opened.opened, true);
  assert.deepEqual(mainCalls, ['env-v3-default']);
  assert.equal(createdWith.length, 1);
  assert.deepEqual(createdWith[0], { sessionId: p.sessionId, agentPreset: 'standard', workspaceId: v3ws.id });
  assert.ok(agents.has(p.sessionId));

  // A workspace whose main directory differs from the project root must not be reused.
  const q = await bind({ version: 1, scope: { table: 'works', rowId: 'b' } });
  services.sessionController.resolveAgent = () => ({ error: { code: 'session/not-found' } });
  for (const id of agents.keys()) agents.delete(id);
  services.workspaceRegistry.environments.mainDirectory = () => root;
  await assert.rejects(q.open(), error => error.code === 'UNAVAILABLE');
});
test('only an explicit current binding is accepted and the private identity stays in the host', async t => {
  const { rpc, binding, status, agents, path, root, prompts, bind } = await setup(t);
  const [first] = binding.roots;
  for (const patch of [
    { consent: false }, { version: 1 }, { goal: ' ' }, { sessionId: 'other' },
    { scope: { ...scope, key: 'x' } }, { scope: { ...scope, rowId: 'gone' } },
    { roots: [] }, { roots: [first, { ...first, label: '别名' }] }, { roots: [first, { ...first, path: root }] },
    { roots: [{ ...first, path: parse(path).root }] }, { roots: [{ ...first, path: join(path, 'absent') }] },
  ]) await assert.rejects(rpc({ ...binding, ...patch }), e => ['INVALID', 'DENIED', 'STALE'].includes(e.code));
  assert.deepEqual(await status(), { items: [], version: 0 });
  await assert.rejects(rpc(binding, undefined, () => false), { code: 'DENIED' });
  const a = await bind();
  const doc = await status();
  assert.deepEqual(doc.items[0].roots, [first]);
  assert.deepEqual(doc.items[0].scope, scope);
  assert.equal(doc.version, 1);
  await assert.rejects(bind(), { code: 'STALE' });
  await assert.rejects(bind({ version: 1 }), { code: 'INVALID' });
  await assert.rejects(bind({ version: 1, scope: null }), { code: 'INVALID' });
  const b = await bind({ version: 1, scope: { ...scope, rowId: 'b' } });
  assert.notEqual(a.sessionId, b.sessionId);
  assert.equal(agents.size, 0);
  assert.equal(prompts.length, 0);
});

test('row, session, path and owner are checked independently, with no fallback to another working directory', async t => {
  const { rpc, boardId, bind, path, root, services, prompts } = await setup(t);
  const p = await bind();
  await assert.rejects(p.open({ cwd: root }), { code: 'INVALID' });
  await assert.rejects(p.run({ context: { selected: { works: ['b'] } } }), { code: 'STALE' });
  const snap = await p.open();
  assert.equal(snap.workspaceCwd, path);
  assert.deepEqual(snap.context.selected, { works: ['a'] });
  const other = new AbortController().signal;
  await assert.rejects(rpc({ action: 'assistantOpen', boardId, sessionId: p.sessionId }), { code: 'DENIED' });
  await assert.rejects(rpc({ action: 'assistantOpen', boardId, projectId: p.projectId }, other), { code: 'NOT_FOUND' });
  assert.doesNotMatch(p.agent().ctx.systemPrompt.current.text(), /wb_start_task|wb_patch_definition/);
  p.agent().session.header.cwd = root;
  await assert.rejects(p.run(), { code: 'STALE' });
  assert.equal((await p.tool('wb_overview')).code, 'DENIED');
  p.agent().session.header.cwd = path;
  services.workingDirectory.host = () => 'foreign';
  await assert.rejects(p.run(), { code: 'STALE' });
  delete services.workingDirectory.host;
  services.workspaceRegistry.archivedSessionIds.push(p.sessionId);
  await assert.rejects(p.run(), { code: 'NOT_FOUND' });
  services.workspaceRegistry.archivedSessionIds.pop();
  await rename(path, join(root, 'previous'));
  await mkdir(path);
  await assert.rejects(p.run(), { code: 'STALE' });
  assert.equal(prompts.length, 0);
  await p.unbind();
  assert.equal((await p.tool('wb_overview')).code, 'DENIED');
});

test('one request reserves one native turn, planning is read-only and sync cannot rerun commands', async t => {
  const { bind, prompts, status } = await setup(t);
  const p = await bind();
  await p.run();
  await p.run();
  assert.equal(prompts.length, 1);
  await assert.rejects(p.run({ mode: 'execute' }), { code: 'STALE' });
  await assert.rejects(p.unbind(), { code: 'INVALID' });
  p.admit();
  assert.equal(p.guard('read'), undefined);
  assert.equal(p.guard('timeline_tasks'), undefined);
  assert.ok(p.guard('pwsh'));
  assert.ok(p.guard('write'));
  assert.equal((await p.tool('wb_patch_definition')).code, 'DENIED');
  assert.equal((await p.tool('wb_start_task')).code, 'DENIED');
  p.end();
  const snapshot = await status();
  assert.equal(snapshot.items[0].runs[0].status, 'completed');
  await p.run({ mode: 'sync', version: snapshot.version, requestId: 'sync' });
  p.admit(2);
  for (const name of ['read', 'write', 'bash', 'todo_write', 'agent']) assert.ok(p.guard(name));
  assert.equal(p.guard('wb_propose_data_change'), undefined);
  p.end('aborted', 2);
  assert.equal((await status()).items[0].runs[0].status, 'aborted');
  assert.equal(prompts.length, 2);
});

test('an uncertain native admission is never blindly retried', async t => {
  const { services, bind, prompts, status } = await setup(t);
  const p = await bind({ scope: null });
  services.sessionController.prompt = request => { prompts.push(request); throw Error('timeout'); };
  await assert.rejects(p.run(), { code: 'UNCERTAIN' });
  assert.equal((await status()).items[0].runs[0].status, 'unknown');
  await p.run();
  assert.equal(prompts.length, 1);
});

test('an unrelated queued chat, revocation and archive cannot admit or continue project work', async t => {
  const { bind, rpc, prompts, boardId, host, peer, cancelled, status } = await setup(t);
  const p = await bind();
  await p.open();
  p.agent().inbox = { nextTurn: [{ source: { kind: 'user' } }] };
  await assert.rejects(p.run(), { code: 'INVALID' });
  p.agent().inbox.nextTurn = [];
  await p.run();
  host.revoke(peer.signal);
  assert.deepEqual(cancelled, [p.sessionId]);
  assert.equal((await status()).items[0].runs[0].status, 'unknown');
  await rpc({ action: 'archive', id: boardId, value: true, expectedRevision: 1, requestId: 'archive' });
  await assert.rejects(p.open(), { code: 'INVALID' });
  assert.equal(prompts.length, 1);
});

function linkedDraft() {
  const { definition, data } = publication();
  definition.tables[1].primary = 'result';
  data.steps = [{ _id: 's1', ref: 'One', result: 'chapter.md' }, { _id: 's2', ref: 'Two', result: 'story.md' }];
  definition.tables.push(
    { key: 'checks', label: '校验', fields: [
      { key: 'target', label: '检查对象', type: 'text', required: true },
      { key: 'note', label: '结果', type: 'text' },
    ] },
    { key: 'shared', label: '共享', fields: [{ key: 'note', label: '备忘', type: 'text' }] },
  );
  definition.views.unshift({ key: 'qa', title: '校验', kind: 'table', table: 'checks',
    link: { field: 'target', table: 'steps', target: 'result' } });
  definition.views.push({ key: 'team', title: '公共信息', kind: 'table', table: 'shared' });
  data.checks = [{ _id: 'c1', target: 'chapter.md' }, { _id: 'c2', target: 'story.md' }];
  data.shared = [];
  return { data, definition };
}

test('existing links scope reads and writes across multiple levels, even with child views first', async t => {
  const { bind, rpc, boardId, prompts, status } = await setup(t, linkedDraft());
  const p = await bind();
  const { sessionId } = await p.open();
  for (const [table, id] of [['works', 'a'], ['steps', 's1'], ['checks', 'c1']]) {
    const rows = await p.tool('wb_query_rows', { table });
    assert.deepEqual(rows.rows.map(r => r._id), [id]);
    assert.equal(rows.total, 1);
  }
  assert.equal((await p.tool('wb_overview', { boardId: 'other' })).code, 'DENIED');
  for (const action of [
    add({ ref: 'Two', result: 'report' }), change('s2', 'ref', 'One'), change('s1', 'ref', 'Two'),
    { type: 'remove', table: 'steps', id: 's2' }, { type: 'remove', table: 'works', id: 'a' },
    { type: 'edit', table: 'checks', id: 'c2', field: 'note', value: 'wrong' },
    add({ note: 'other', target: 'story.md' }, 'checks'),
  ]) {
    const res = await p.tool('wb_propose_data_change', proposal(action));
    assert.equal(res.code, 'DENIED', JSON.stringify({ action, res }));
  }
  const accepted = await p.tool('wb_propose_data_change', proposal(add({ note: '一致' }, 'checks')));
  assert.equal(accepted.ok, true);
  await rpc({ action: 'assistantSetApproval', mode: 'data', sessionId });
  assert.equal((await rpc(latest(boardId))).data.checks.at(-1).target, 'chapter.md');
  const [item] = (await status()).items;
  assert.deepEqual(item.commit, { revision: 2, count: 1 });
  assert.equal(item.pending, 0);
  assert.equal(prompts.length, 0);
});

test('shared tables and planning proposals stay manual across merges even under full auto approval', async t => {
  const { bind, rpc, boardId, status } = await setup(t, linkedDraft());
  const p = await bind();
  const { sessionId } = await p.open();
  const approve = () => rpc({ action: 'assistantSetApproval', mode: 'all', sessionId });
  for (const action of [add({ note: '须确认归属' }, 'shared'), add({ result: 'extra.md' })]) {
    assert.equal((await p.tool('wb_propose_data_change', proposal(action))).ok, true);
  }
  const [card] = (await approve()).cards;
  assert.equal(card.status, 'pending');
  assert.match(card.message, /手动/);
  assert.equal((await rpc(latest(boardId))).revision, 1);
  await rpc({ action: 'assistantDismissCard', cardId: card.cardId, sessionId });
  await p.run({ version: (await status()).version });
  p.admit();
  assert.equal((await p.tool('wb_propose_data_change', proposal(add({ result: 'plan.md' })))).ok, true);
  p.end();
  assert.match((await approve()).cards.find(c => c.status === 'pending').message, /规划/);
  assert.equal((await rpc(latest(boardId))).revision, 1);
});

test('project proposals do not copy local paths or credentials into business rows, including through a draft', async t => {
  const { bind, path, status } = await setup(t);
  const p = await bind();
  await p.open();
  const { draftId, revision } = await p.tool('wb_write_draft', { action: 'create', text: join(path, 'raw.log') });
  for (const result of [path, 'C:/home/private', '/tmp/source', 'api_key=1234567890123456789012', { draftId, revision }]) {
    assert.equal((await p.tool('wb_propose_data_change', proposal(add({ result })))).code, 'DENIED');
  }
  assert.equal((await status()).items[0].pending, 0);
  for (const result of ['review/notes.md', 'https://example.org/guide']) {
    assert.equal((await p.tool('wb_propose_data_change', proposal(add({ result })))).ok, true);
  }
});

test('a replacement with the same row ID and another primary key is orphaned and can be unbound', async t => {
  const { bind, rpc, boardId, status } = await setup(t);
  const p = await bind();
  await p.open();
  await rpc({ action: 'edit', id: boardId, expectedRevision: 1, requestId: 'replace',
    actions: [{ type: 'remove', table: 'works', id: 'a' }, { ...add({ title: 'Another' }, 'works'), id: 'a' }] });
  assert.ok((await status()).items[0].orphaned);
  await assert.rejects(p.open(), { code: 'STALE' });
  assert.equal((await p.tool('wb_overview')).code, 'STALE');
  assert.deepEqual((await p.unbind()).items, []);
});

test('a graceful shutdown preserves the last observed turn even without a client poll', async t => {
  const { bind, host, db, boardId } = await setup(t);
  const p = await bind();
  await p.run();
  p.admit();
  p.end('error');
  await host.dispose();
  assert.equal(db.projects.get(boardId).items[0].runs[0].status, 'error');
});

test('concurrent drawer and plan opens share the same agent, and stale sibling commands cannot submit twice', async t => {
  const { bind, prompts, services, status } = await setup(t);
  const p = await bind();
  const { create } = services.sessionController;
  let creations = 0;
  services.sessionController.create = async request => {
    creations++;
    await new Promise(resolve => setTimeout(resolve, 60));
    return create(request);
  };
  const [opened, ...runs] = await Promise.allSettled([p.open(), p.run(), p.run({ requestId: 'concurrent' })]);
  assert.equal(opened.status, 'fulfilled');
  assert.equal(creations, 1);
  assert.equal(prompts.length, 1);
  assert.equal(runs.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await status()).items[0].runs.length, 1);
});

test('two active projects keep their execution permissions, task trees and results separate', async t => {
  const { bind, status } = await setup(t);
  const a = await bind();
  const b = await bind({ version: 1, scope: { ...scope, rowId: 'b' } });
  await a.run({ version: b.version });
  a.admit();
  await b.run({ version: (await status()).version, mode: 'execute' });
  b.admit();
  assert.ok(a.guard('write'));
  assert.equal(b.guard('write'), undefined);
  a.emit('todo/write', { todos: [{ content: '校验第一份', status: 'in_progress' }] });
  b.emit('todo/write', { todos: [{ content: '交付第二份', status: 'completed' }] });
  const msg = text => ({ turn: 1, message: { content: [{ type: 'text', text }] } });
  b.emit('assistant/message', msg('第二份'));
  a.emit('assistant/message', msg('第一份'));
  b.end();
  a.end('aborted');
  const { items } = await status();
  assert.deepEqual(items.map(p => [p.plan[0]?.title, p.runs[0].summary, p.runs[0].status]), [
    ['校验第一份', '第一份', 'aborted'], ['交付第二份', '第二份', 'completed'],
  ]);
});

test('do not send a project command when the native reporting tool could not register', async t => {
  const { bind, services, agents, prompts } = await setup(t);
  const register = services.tools.register;
  services.tools.register = def => {
    if (def.name === 'wb_propose_data_change') throw Error('collision');
    return register(def);
  };
  const p = await bind();
  await assert.rejects(p.run({ mode: 'execute' }), { code: 'UNAVAILABLE' });
  assert.equal(agents.size, 0);
  assert.equal(prompts.length, 0);
});

test('a native acknowledgement with no admitted turn is uncertain once idle, not permanently busy', async t => {
  const { bind, prompts, status } = await setup(t);
  const p = await bind();
  await p.open();
  const idle = Promise.withResolvers();
  p.agent().whenIdle = () => idle.promise;
  await p.run();
  const seen = prompts[0].requestId;
  const inbox = p.agent().inbox = { nextTurn: [
    { id: 'project', source: { rpcId: seen } }, { id: 'chat', source: { kind: 'user' } },
  ], remove(id) { this.nextTurn = this.nextTurn.filter(m => m.id !== id); } };
  idle.resolve();
  await idle.promise;
  assert.equal((await status()).items[0].runs[0].status, 'unknown');
  assert.deepEqual(inbox.nextTurn.map(m => m.id), ['chat']);
  await p.run();
  assert.equal(prompts.length, 1);
  await p.unbind();
});
