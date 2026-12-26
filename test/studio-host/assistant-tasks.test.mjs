import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { cardHasRemove, cardAutoEligible } from '../../src/dshome/platform/studio/host/assistant-cards.mjs';
import { createTaskLinkage } from '../../src/dshome/platform/studio/host/assistant-tasks.mjs';
import { isCrudTaskProposal } from '../../src/dshome/platform/studio/host/task-batch.mjs';
import { seedBoard, taskMemory } from '../studio-execution/task-fixtures.mjs';
import { novelDef, seedData } from './assistant-fixtures.mjs';

const ROLES = [{
  key: 'r1', label: '测试执行角色', instructions: '按目标提出结构化提案。',
  grants: {
    read: [{ table: 'outline', fields: ['ch_no', 'title', 'status'] }, { table: 'chapter', fields: ['ch_no', 'title', 'content'] }],
    draftWrite: true,
    propose: { create: [{ table: 'chapter', fields: ['ch_no', 'title', 'content'] }], update: [{ table: 'outline', fields: ['title'] }] },
  },
}];
const TEMPLATES = [
  { key: 'gen_ideas', label: '创意方案生成', role: 'r1', goal: '产出多方案候选提案', inputs: [{ key: 'ref', label: '参考章纲', table: 'outline', required: false, multiple: true }] },
  { key: 'audit_plan', label: '章纲审校', role: 'r1', goal: '审校既有章纲', inputs: [{ key: 'target', label: '目标章纲', table: 'outline', required: true, multiple: false }] },
];

function fakeSessionController() {
  const calls = { create: [], rename: [], prompt: [], cancel: [] };
  let n = 0;
  return {
    calls,
    async create(req) { calls.create.push(req); n += 1; return { sessionId: 'link-sess-' + n }; },
    async rename(req) { calls.rename.push(req); return { title: req.title }; },
    async prompt(req, source) { calls.prompt.push({ req, source }); return { accepted: true }; },
    cancel(req) { calls.cancel.push(req); },
  };
}

function fakeWorkspaceFs() {
  const files = new Map();
  return {
    files,
    async mkdir() {},
    async writeFile(p, content, opts = {}) {
      if (opts.flag === 'wx' && files.has(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files.set(p, String(content));
    },
  };
}

function fakeTasks(boardRev) {
  const tasksById = new Map();
  const order = [];
  let n = 0, curRev = boardRev;
  const calls = { taskStart: [], taskGet: [], taskList: [], taskDecide: [], taskCancel: [] };

  function summary(t) {
    const pending = t.proposals.filter(p => p.status === 'pending').map(p => p.id);
    const lastRun = t.runs.at(-1);
    return {
      id: t.id, title: t.title, templateKey: t.templateKey, status: t.status,
      pendingProposals: pending.length, pendingProposalIds: pending, runCount: t.runs.length,
      ...(lastRun ? { lastRun: { status: lastRun.status } } : {}),
    };
  }

  const api = {
    actions: ['taskList', 'taskGet', 'taskDraft', 'taskStart', 'taskCancel', 'taskDecide'],
    calls,
    seedTask(boardId, { title = '已有任务', templateKey = 'gen_ideas', status = 'running' } = {}) {
      const id = 't_existing_' + (++n);
      const t = { id, boardId, title, templateKey, status, proposals: [], runs: [{ status }] };
      tasksById.set(id, t); order.push(t.id);
      return id;
    },
    stageProposal(taskId, { summary = '提案摘要', ops = [{ op: 'create', table: 'outline' }], baseRevision } = {}) {
      const t = tasksById.get(taskId);
      assert.ok(t, 'task exists');
      const id = 'p_' + (++n);
      const p = {
        id, status: 'pending', summary, baseRevision: baseRevision ?? curRev,
        operations: ops, beforePreviews: [{ table: 'outline', field: 'title', preview: '候选标题' }], createdAt: Date.now() + n,
        sourceLocators: ['internal-only'],
      };
      t.proposals.push(p);
      if (t.runs.length) t.runs[t.runs.length - 1].status = 'completed';
      if (t.status === 'running' || t.status === 'queued') t.status = 'awaiting_review';
      return id;
    },
    getTask(taskId) { return tasksById.get(taskId); },
    async run(req, access) {
      assert.equal(access?.authorized?.(), true, 'kernel access must be authorized');
      if (req.action) calls[req.action]?.push(structuredClone(req));
      if (req.action === 'taskList') {
        const list = order.map(id => tasksById.get(id)).filter(t => t && t.boardId === req.id);
        return { ok: true, boardId: req.id, boardRevision: curRev, halted: false, tasks: list.map(summary) };
      }
      if (req.action === 'taskGet') {
        const t = tasksById.get(req.taskId);
        if (!t || t.boardId !== req.id) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
        return { ok: true, task: structuredClone(t), boardRevision: curRev, sourceRoot: 'SECRET_ROOT_SHOULD_NOT_LEAK' };
      }
      if (req.action === 'taskStart') {
        assert.equal(req.consent, true);
        const id = 't_' + (++n);
        const runId = 'r_' + n;
        const t = {
          id, boardId: req.id, title: req.title || req.templateKey, templateKey: req.templateKey,
          status: 'running', proposals: [], runs: [{ id: runId, status: 'running' }],
          sourceRoot: 'INTERNAL_PATH_MUST_NOT_LEAK', createdAt: 1,
        };
        tasksById.set(id, t); order.push(t.id);
        return { ok: true, task: structuredClone(t) };
      }
      if (req.action === 'taskDecide') {
        const t = [...tasksById.values()].find(item => item.proposals.some(p => p.id === req.proposalId));
        assert.ok(t, 'proposal task found');
        const p = t.proposals.find(item => item.id === req.proposalId);
        assert.ok(p, 'proposal found');
        assert.equal(req.expectedRevision, p.baseRevision, 'taskDecide uses proposal baseRevision');
        if (req.decision === 'reject') {
          if (p.status !== 'pending') return { ok: true, outcome: 'rejected', proposal: structuredClone(p), task: structuredClone(t) };
          p.status = 'rejected';
          t.status = 'paused';
          return { ok: true, outcome: 'rejected', proposal: structuredClone(p), task: structuredClone(t) };
        }
        if (p.baseRevision !== curRev || p.status !== 'pending') {
          if (p.status === 'pending') { p.status = 'stale'; t.status = t.proposals.some(x => x.status === 'pending') ? 'awaiting_review' : 'completed'; }
          return { ok: true, outcome: p.status === 'committed' ? 'committed' : 'stale', proposal: structuredClone(p), task: structuredClone(t) };
        }
        p.status = 'committed'; curRev += 1; p.resultRevision = curRev;
        t.status = t.proposals.some(x => x.status === 'pending') ? 'awaiting_review' : 'completed';
        return { ok: true, outcome: 'committed', resultRevision: p.resultRevision, proposal: structuredClone(p), task: structuredClone(t) };
      }
      if (req.action === 'taskCancel') {
        const t = tasksById.get(req.taskId);
        if (t) t.status = 'cancelled';
        return { ok: true, task: t ? structuredClone(t) : null };
      }
      throw Object.assign(new Error('unsupported fake action ' + req.action), { code: 'INVALID' });
    },
  };
  return api;
}

async function makeEnv(t, opts = {}) {
  const realStore = createStore(taskMemory());
  const baseBoard = await seedBoard(realStore, novelDef(), seedData());
  const boardRev = baseBoard.revision;
  const storeProxy = {
    ...realStore,
    async run(req, auth) {
      const r = await realStore.run(req, auth);
      if (req.action === 'get' && r?.definition && opts.noExecution !== true) {
        return { ...r, definition: { ...r.definition, extensions: [...(r.definition.extensions ?? []).filter(e => e?.key !== 'execution'), { key: 'execution', version: 1 }], execution: { roles: ROLES, tasks: TEMPLATES } } };
      }
      return r;
    },
  };
  const ft = fakeTasks(boardRev);
  const sc = fakeSessionController();
  const sections = [];
  const agentCtxs = new Map();
  const agents = { get: sid => (agentCtxs.has(sid) ? { session: { id: sid }, ctx: agentCtxs.get(sid) } : null) };
  const ensureAgent = sid => {
    if (!agentCtxs.has(sid)) {
      agentCtxs.set(sid, { systemPrompt: { section(spec) { sections.push({ sid, spec }); return () => {}; } } });
    }
  };
  const hostCtx = { get: () => null };
  const manager = createAssistantManager({ store: storeProxy, tasks: ft, hostCtx, getLlm: () => ({ listProviders: () => [{ id: 'provX' }], listModels: async () => [{ id: 'modY', provider: 'provX' }] }) }, {
    sessionController: sc, agents,
    workspaceBaseDir: 'D:/virtual-link-home', workspaceFs: fakeWorkspaceFs(),
    taskPump: { manualOnly: true, pumpThrottleMs: 0, ...(opts.taskPump ?? {}) },
  });
  const peerCtl = new AbortController();
  const access = { peer: peerCtl.signal, owner: () => true, authorized: () => !peerCtl.signal.aborted, signal: peerCtl.signal };
  t.after(async () => { await manager.dispose(); await realStore.close(); });
  return { manager, store: realStore, board: baseBoard, ft, sc, access, peerCtl, sections, ensureAgent };
}

async function openBound(e, extra = {}) {
  e.ensureAgent(extra.sessionId ?? 'link-sess-1');
  const res = await e.manager.run({ action: 'assistantOpen', boardId: e.board.id, ...extra }, e.access);
  e.ensureAgent(res.sessionId);
  return res.sessionId;
}

async function tool(e, sid, name, args = {}) {
  const def = e.manager.hostToolDefinitions.find(d => d.name === name);
  assert.ok(def, 'tool exists: ' + name);
  const raw = await def.execute(args, { agent: { session: { id: sid } }, callId: 'tc_' + Math.random() });
  return JSON.parse(raw);
}

test('wb_start_task 走内核 taskStart（幂等/版本/consent/模型路线）并净化返回与详情；trackedTasks 与 approvalMode 进入提示词上下文', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  const started = await tool(e, sid, 'wb_start_task', {
    templateKey: 'gen_ideas', title: '悬疑脑洞候选',
    inputs: [{ key: 'ref', rowIds: ['o1'] }], provider: 'p1', model: 'm1',
  });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.approvalMode, 'manual');
  assert.equal(started.provider, undefined, 'no leaked internal fields');
  const startCall = e.ft.calls.taskStart[0];
  assert.equal(startCall.templateKey, 'gen_ideas');
  assert.equal(startCall.consent, true);
  assert.equal(startCall.expectedRevision, e.board.revision);
  assert.deepEqual(startCall.inputs, [{ key: 'ref', rowIds: ['o1'] }]);

  e.ft.stageProposal(started.taskId, { summary: '梗概A' });
  const detail = await tool(e, sid, 'wb_task_detail', { taskId: started.taskId });
  assert.equal(detail.ok, true);
  assert.equal('sourceRoot' in detail, false, 'sourceRoot never leaked');
  assert.equal(JSON.stringify(detail).includes('INTERNAL_PATH'), false);
  assert.equal(detail.proposals.length, 1);
  assert.equal(detail.proposals[0].summary, '梗概A');
  assert.equal(detail.proposals[0].creates, 1);

  const snap = e.manager.snapshotForTest(sid);
  assert.equal(snap.approvalMode, 'manual');
  assert.equal(snap.trackedTasks.length, 1);
  assert.equal(snap.trackedTasks[0].taskId, started.taskId);
  const specText = e.sections.filter(x => x.sid === sid).at(-1).spec.text();
  assert.ok(specText.includes('"approvalMode":"manual"'), 'prompt context carries approvalMode');
  assert.ok(specText.includes('wb_start_task') && specText.includes('工作台生产主循环'), 'prompt carries task production loop guidance');

  await e.manager.run({ action: 'assistantOpen', boardId: e.board.id, sessionId: sid }, e.access);
  const s = await e.manager.run({ action: 'assistantGet', sessionId: sid }, e.access);
  assert.equal(s.approvalMode, 'manual');

  const unbound = await tool(e, 'not-bound-session', 'wb_start_task', { templateKey: 'gen_ideas' });
  assert.equal(unbound.ok, false);
  assert.equal(unbound.code, 'DENIED');

  const badTpl = await tool(e, sid, 'wb_start_task', { templateKey: 'nope' });
  assert.equal(badTpl.ok, false);
  assert.equal(badTpl.code, 'INVALID');
  assert.ok(String(badTpl.error).includes('gen_ideas'), 'error lists available template keys');
});

test('model route default resolution uses session taskModelRoute or injected llm catalog when args omit provider/model', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  const r1 = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(e.ft.calls.taskStart[0].provider, 'provX');
  assert.equal(e.ft.calls.taskStart[0].model, 'modY');

  const r2 = await tool(e, sid, 'wb_start_task', { templateKey: 'audit_plan', inputs: [{ key: 'target', rowIds: ['o1'] }] });
  assert.equal(r2.ok, true);
  assert.equal(e.ft.calls.taskStart[1].provider, 'provX');
});

test('B 方案：抽屉三档 pump 都不自动批任务提案、模型无 wb_decide_proposals 工具；抽屉用户手点经统一执行器落表并由统一出口去重唤醒', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  assert.ok(!e.manager.hostToolDefinitions.some(d => d.name === 'wb_decide_proposals'), 'wb_decide_proposals tool removed');

  for (const mode of ['manual', 'data', 'all']) {
    await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode }, e.access);
    await e.manager.pumpTasks(sid);
  }
  assert.equal(e.ft.calls.taskDecide.length, 0);

  await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'manual' }, e.access);
  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const p1 = e.ft.stageProposal(st.taskId, { summary: '提案一' });

  await e.manager.pumpTasks(sid);
  assert.equal(e.ft.calls.taskDecide.length, 0, 'task proposals never auto-approved by drawer pump in any card mode');

  await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'data' }, e.access);
  const one = await e.manager.run({ action: 'assistantTaskDecide', sessionId: sid, proposalId: p1, decision: 'approve', boardId: e.board.id, requestId: 'u-one' }, e.access);
  assert.equal(one.decisionResult.results[0].outcome, 'committed');
  assert.equal(one.approvalMode, 'data', 'user manual task approve does not change card approvalMode');
  assert.equal(e.ft.getTask(st.taskId).proposals.find(p => p.id === p1).status, 'committed');

  const p2 = e.ft.stageProposal(st.taskId, { summary: '提案二' });
  await tool(e, sid, 'wb_task_detail', { taskId: st.taskId });
  const expectedRevision = one.decisionResult.results[0].resultRevision;
  const batches = [{ taskId: st.taskId, proposalIds: [p2] }];
  const all = await e.manager.run({ action: 'assistantTaskDecide', sessionId: sid, decision: 'approve', batches, expectedRevision, boardId: e.board.id, requestId: 'u-all' }, e.access);
  assert.equal(all.decisionResult.approvedCount, 1);
  assert.equal(all.trackedTasks.find(w => w.taskId === st.taskId)?.pendingProposals, 0, 'tracked pending count synced exactly from task snapshot');
  assert.ok(all.linkageNotice?.text.includes('批准'), 'linkageNotice shows approve result');

  const revNow = (await e.store.run({ action: 'get', id: e.board.id })).revision;
  await e.manager.notifyBoardTaskCommitted(e.board.id, { revision: revNow + 2, count: 2, titles: ['提案一', '提案二'] });
  const wakes1 = e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]'));
  assert.equal(wakes1.length, 1, 'unified commit hook sends one [工作台回执] wake');
  assert.ok(wakes1[0].req.content[0].text.includes('已批准落表 2 项受控任务提案'));
  assert.equal(typeof wakes1[0].source?.throwIfAborted, 'function', 'wake prompt receives real non-aborted AbortSignal');
  const snapAfterNotify = e.manager.snapshotForTest(sid);
  assert.equal(snapAfterNotify.lastTaskCommit.seq, 1);
  assert.ok(snapAfterNotify.items.some(it => it.role === 'notice' && /批准/.test(it.text)));

  await e.manager.notifyBoardTaskCommitted(e.board.id, { revision: revNow + 2, count: 2, titles: ['提案一'] });
  assert.equal(e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]')).length, 1, 'same board revision dedupe never sends duplicate model wake');
});

test('抽屉仅批准本台展示的提案，跨台、未跟踪、错配任务或过期集合在整批首次落表前被拒绝', async t => {
  const e = await makeEnv(t);
  const sessionId = await openBound(e);
  const boardId = e.board.id;
  const start = async (id = boardId) => {
    const { taskId } = await tool(e, sessionId, 'wb_start_task', { boardId: id, templateKey: 'gen_ideas' });
    return { taskId, proposalIds: [e.ft.stageProposal(taskId)] };
  };
  const first = await start();
  const second = await start();
  const other = await seedBoard(e.store, novelDef(), seedData());
  const foreign = await start(other.id);
  const taskId = e.ft.seedTask(boardId);
  const unrelated = { taskId, proposalIds: [e.ft.stageProposal(taskId)] };
  await e.manager.pumpTasks(sessionId);
  const decide = selection => e.manager.run({
    action: 'assistantTaskDecide', sessionId, boardId, decision: 'approve',
    ...(selection.batches && { expectedRevision: e.board.revision }), ...selection,
  }, e.access);
  const reject = selection => assert.rejects(decide(selection), { code: 'STALE' });
  assert.equal(e.manager.snapshotForTest(sessionId).trackedTasks.some(w => w.taskId === foreign.taskId), false);
  await reject({ boardId: other.id, batches: [foreign] });
  await reject({ expectedRevision: e.board.revision + 1, batches: [first] });
  await reject({ boardId: other.id, proposalId: foreign.proposalIds[0] });
  await reject({ batches: [first, foreign] });
  await reject({ proposalId: unrelated.proposalIds[0] });
  await reject({ batches: [first, unrelated] });
  await reject({ batches: [{ ...first, proposalIds: second.proposalIds }] });
  await assert.rejects(decide({ batches: [first, second] }), { code: 'INVALID', message: /单独批准/ });
  e.ft.getTask(second.taskId).proposals[0].status = 'rejected';
  const replacement = e.ft.stageProposal(second.taskId);
  await reject({ batches: [first, second] });
  await reject({ batches: [first, { ...second, proposalIds: [replacement] }] });
  assert.equal(e.ft.calls.taskDecide.length, 0, 'even valid first task is untouched when second changed');

  const res = await decide({ batches: [first] });
  assert.equal(res.decisionResult.approvedCount, 1);
  assert.deepEqual(e.ft.calls.taskDecide.map(c => c.review), [{ ...first, boardRevision: e.board.revision }]);
  assert.equal(e.ft.getTask(second.taskId).proposals.at(-1).status, 'pending');
  assert.equal(e.ft.getTask(unrelated.taskId).proposals[0].status, 'pending');
  assert.equal(e.ft.getTask(foreign.taskId).proposals[0].status, 'pending');
});

test('同任务当前候选须单选，随后批审先关闭多项旧提案再落表唯一当前候选', async t => {
  const e = await makeEnv(t);
  const sessionId = await openBound(e);
  const start = async () => (await tool(e, sessionId, 'wb_start_task', { templateKey: 'gen_ideas' })).taskId;
  const taskId = await start();
  const proposalIds = Array.from({ length: 3 }, () => e.ft.stageProposal(taskId));
  await e.manager.pumpTasks(sessionId);
  const approve = selection => e.manager.run({
    action: 'assistantTaskDecide', sessionId, boardId: e.board.id, decision: 'approve', ...selection,
  }, e.access);
  await assert.rejects(approve({
    expectedRevision: e.board.revision, batches: [{ taskId, proposalIds }],
  }), { code: 'INVALID', message: /单独批准/ });
  assert.equal(e.ft.calls.taskDecide.length, 0);

  const [old, chosen, newer] = proposalIds;
  const one = await approve({ proposalId: chosen });
  assert.deepEqual(e.ft.getTask(taskId).proposals.map(p => p.status), ['pending', 'committed', 'pending']);
  const nextTask = await start();
  const latest = e.ft.stageProposal(nextTask);
  await e.manager.pumpTasks(sessionId);
  const result = await approve({
    expectedRevision: one.decisionResult.results[0].resultRevision,
    batches: [{ taskId: nextTask, proposalIds: [latest] }, { taskId, proposalIds: [old, newer] }],
  });
  assert.equal(result.decisionResult.approvedCount, 1);
  assert.equal(result.decisionResult.staleClosedCount, 2);
  assert.deepEqual(e.ft.calls.taskDecide.map(c => c.proposalId), [chosen, old, newer, latest]);
  assert.equal(e.ft.calls.taskDecide.some(c => c.decision === 'reject'), false);
  assert.match(result.linkageNotice.text, /关闭 2 项失效提案/);
});

test('批审预检后追加提案，执行时重新校验并停止，原提案与新增提案都留待核对', async t => {
  const e = await makeEnv(t);
  const sessionId = await openBound(e);
  const { taskId } = await tool(e, sessionId, 'wb_start_task', { templateKey: 'gen_ideas' });
  const proposalIds = [e.ft.stageProposal(taskId)];
  await e.manager.pumpTasks(sessionId);
  const run = e.ft.run;
  e.ft.run = async (req, access) => {
    const res = await run(req, access);
    if (req.action === 'taskList') {
      e.ft.stageProposal(taskId);
      e.ft.run = run;
    }
    return res;
  };
  const result = await e.manager.run({
    action: 'assistantTaskDecide', sessionId, boardId: e.board.id, decision: 'approve', expectedRevision: e.board.revision,
    batches: [{ taskId, proposalIds }],
  }, e.access);
  assert.equal(result.decisionResult.approvedCount, 0);
  assert.match(result.linkageNotice.text, /STALE/);
  assert.equal(result.trackedTasks[0].pendingProposals, 2);
  assert.equal(e.ft.calls.taskDecide.length, 0);
});

test('跟踪刷新只读且合并并发读取，自动写卡重新核对审批档位，未知回执暂停自动写入', async t => {
  const tasks = fakeTasks(1), boardId = 'board';
  const card = { cardId: 'c1', kind: 'data', title: '改标题', status: 'pending' };
  const s = { sessionId: 's1', boardId, cards: new Map([[card.cardId, card]]) };
  let confirms = 0;
  const linkage = createTaskLinkage({
    tasks, now: Date.now, isAlive: () => true,
    confirmCardById: async () => { confirms++; card.status = 'uncertain'; },
  }, { manualOnly: true, pumpThrottleMs: 0 });
  t.after(() => linkage.dispose());
  linkage.setMode(s, 'data');
  const taskId = tasks.seedTask(boardId);
  s.taskLink.watched.set(taskId, { taskId, boardId, status: 'running' });
  const proposalId = tasks.stageProposal(taskId);
  await Promise.all([linkage.refreshTasksIfDue(s), linkage.refreshTasksIfDue(s)]);
  assert.equal(tasks.calls.taskList.length, 1);
  assert.equal(linkage.publicState(s).trackedTasks[0].pendingItems[0].proposalId, proposalId);
  assert.equal(confirms, 0);
  assert.equal(tasks.calls.taskDecide.length, 0);

  const running = linkage.pumpSession(s);
  linkage.setMode(s, 'manual');
  await running;
  assert.equal(confirms, 0, 'switch to manual while refreshing cancels auto-approval');
  assert.equal(tasks.calls.taskGet.length, 1, 'unchanged IDs reuse the displayed preview');
  linkage.setMode(s, 'data');
  await linkage.pumpSession(s);
  const result = linkage.publicState(s);
  assert.equal(result.approvalMode, 'manual');
  assert.match(result.linkageNotice.text, /核对回执/);
  assert.doesNotMatch(result.linkageNotice.text, /失败|未成功|重试/);
  assert.equal(result.linkageNotice.isError, false);
  linkage.setMode(s, 'all');
  await linkage.pumpSession(s);
  assert.equal(confirms, 1, 'unknown receipts are never applied automatically');
});

test('确认卡自动写未成功时只切回确认卡手动档，不触碰任务提案', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  e.ft.stageProposal(st.taskId, { summary: '任务提案保持待批' });

  const c = await tool(e, sid, 'wb_propose_data_change', { summary: '改标题卡', actions: [{ type: 'edit', table: 'outline', id: 'o1', field: 'title', value: '外部推进后失效的新标题' }] });
  assert.equal(c.ok, true, JSON.stringify(c));
  const bNow = await e.store.run({ action: 'get', id: e.board.id });
  await e.store.run({
    action: 'edit', id: e.board.id, expectedRevision: bNow.revision, requestId: 'card-stale-ext',
    actions: [{ type: 'edit', table: 'outline', id: 'o1', field: 'title', value: '外部先改的标题' }],
  }, () => true);

  const setRes = await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'data' }, e.access);
  assert.equal(setRes.approvalMode, 'manual', 'stale card auto-apply switches card approvalMode back to manual');
  assert.equal(setRes.linkageNotice?.isError, true);
  assert.equal(e.ft.calls.taskDecide.length, 0, 'card auto failure never touches task proposals');
  assert.equal(e.ft.getTask(st.taskId).proposals.filter(p => p.status === 'pending').length, 1);
});

test('删行数据卡永不自动批（含 data/all 档）；data 档自动批普通数据卡并唤醒；manual 档全部手点', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);

  const cManual = await tool(e, sid, 'wb_propose_data_change', { summary: '手动改标题', actions: [{ type: 'edit', table: 'outline', id: 'o1', field: 'title', value: '手动标题' }] });
  assert.equal(cManual.ok, true, 'cManual failed: ' + JSON.stringify(cManual));
  await e.manager.pumpTasks(sid);
  assert.equal(e.manager.snapshotForTest(sid).cards.find(c => c.cardId === cManual.cardId).status, 'pending', 'manual mode leaves data card pending');
  assert.equal(e.sc.calls.prompt.length, 0);

  // Switch to data mode: existing non-remove card auto-commits immediately via assistantSetApproval pump.
  const setData = await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'data' }, e.access);
  assert.equal(setData.approvalMode, 'data');
  assert.equal(setData.cards.find(c => c.cardId === cManual.cardId).status, 'committed', 'switching to data mode auto-commits pending non-remove data card');
  assert.ok(setData.linkageNotice && /已自动写入/.test(setData.linkageNotice.text));
  const wakeAfterFirst = e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]')).length;
  assert.equal(wakeAfterFirst, 1);

  // Remove card must remain pending even in data mode, and does not block subsequent non-remove card eligibility.
  const cRemove = await tool(e, sid, 'wb_propose_data_change', { summary: '删除章纲', actions: [{ type: 'remove', table: 'outline', id: 'o1' }] });
  await e.manager.pumpTasks(sid);
  const snapRm = e.manager.snapshotForTest(sid);
  assert.equal(snapRm.cards.find(c => c.cardId === cRemove.cardId).status, 'pending', 'remove data card never auto-approved in data mode');
  assert.equal(snapRm.approvalMode, 'data', 'pending remove card does not cause error/revert');
  assert.equal(e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]')).length, wakeAfterFirst, 'no wake for uncommitted remove card');

  // Switch to all mode: still never auto-approves remove card.
  await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'all' }, e.access);
  await e.manager.pumpTasks(sid);
  assert.equal(e.manager.snapshotForTest(sid).cards.find(c => c.cardId === cRemove.cardId).status, 'pending', 'remove data card also stays manual in all mode');

  // Pure eligibility matrix.
  const rmCard = { kind: 'data', status: 'pending', actions: [{ type: 'remove', table: 'outline' }], previewOps: [{ op: 'remove' }] };
  const okCard = { kind: 'data', status: 'pending', actions: [{ type: 'edit', table: 'outline' }], previewOps: [{ op: 'edit' }] };
  const dsCard = { kind: 'design', status: 'pending' };
  assert.equal(cardHasRemove(rmCard), true);
  assert.equal(cardAutoEligible('all', rmCard), false);
  assert.equal(cardAutoEligible('data', rmCard), false);
  assert.equal(cardAutoEligible('data', okCard), true);
  assert.equal(cardAutoEligible('all', okCard), true);
  assert.equal(cardAutoEligible('all', { ...okCard, status: 'uncertain' }), false);
  assert.equal(cardAutoEligible('data', dsCard), false);
  assert.equal(cardAutoEligible('all', dsCard), true);
  assert.equal(cardAutoEligible('manual', okCard), false);
});
test('assistantStopTasks 只取消本会话发起的活跃任务且不重置确认卡审批档位、不影响外部任务', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'all' }, e.access);
  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const unrelatedId = e.ft.seedTask(e.board.id, { title: '外部手动任务', status: 'running' });

  const res = await e.manager.run({ action: 'assistantStopTasks', sessionId: sid }, e.access);
  assert.deepEqual(res.stoppedTasks, [st.taskId]);
  assert.equal(res.approvalMode, 'all', 'stopping tasks no longer resets card approvalMode');
  assert.equal(e.ft.getTask(st.taskId).status, 'cancelled');
  assert.equal(e.ft.getTask(unrelatedId).status, 'running', 'unrelated task not cancelled');
});

test('新审批相关 RPC 的 peer 隔离与 wire 参数白名单校验', async t => {
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'yolo' }));
  const base = { action: 'assistantTaskDecide', sessionId: 's1', boardId: 'b1', decision: 'approve' };
  const batch = { taskId: 't1', proposalIds: ['p_1', 'p_2'] };
  for (const invalid of [
    { batches: [batch], expectedRevision: '1' }, { batches: [batch], expectedRevision: -1 },
    { proposalId: 'p_1', expectedRevision: 1.5 },
    {}, { allPending: true }, { batches: [] }, { batches: [batch, batch] },
    { batches: [{ ...batch, proposalIds: [] }] }, { batches: [{ ...batch, proposalIds: ['p_1', 'p_1'] }] },
    { batches: Array.from({ length: 13 }, (_, i) => ({ ...batch, taskId: 't' + i })) },
    { batches: [{ ...batch, proposalIds: Array.from({ length: 9 }, (_, i) => 'p' + i) }] },
    { batches: [batch], proposalId: 'p_1' }, { batches: [batch], decision: 'reject' },
    { batches: [batch], boardId: '' }, { proposalId: 'p_1', boardId: '' },
    { proposalId: 'p_1', decision: 'purge' }, { proposalId: 'bad id with space' }, { proposalId: 'p_1', hack: true },
  ]) assert.throws(() => parse({ ...base, ...(invalid.batches && { expectedRevision: 1 }), ...invalid }), JSON.stringify(invalid));
  assert.throws(() => parse({ ...base, batches: [batch] }), { code: 'STALE' });
  assert.deepEqual(parse({ ...base, batches: [batch], expectedRevision: 1 }).batches, [batch]);
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'batch' }));
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'auto' }));
  const ok = parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'data' });
  assert.equal(ok.mode, 'data');
  const okDecide = parse({ ...base, decision: 'reject', proposalId: 'p_1', feedback: '改得更紧凑' });
  assert.equal(okDecide.feedback, '改得更紧凑');

  const e = await makeEnv(t);
  const sid = await openBound(e);
  const stranger = new AbortController();
  const otherAccess = { peer: stranger.signal, owner: () => true, authorized: () => true };
  for (const req of [
    { action: 'assistantSetApproval', sessionId: sid, mode: 'all' },
    { ...base, sessionId: sid, boardId: e.board.id, proposalId: 'p_1' },
    { action: 'assistantStopTasks', sessionId: sid },
  ]) {
    await assert.rejects(e.manager.run(req, otherAccess), err => err.code === 'NOT_FOUND' || err.code === 'DENIED');
  }
});

test('isCrudTaskProposal accepts only create and update operations', () => {
  assert.equal(isCrudTaskProposal({ operations: [{ op: 'create' }, { op: 'update' }] }), true);
  assert.equal(isCrudTaskProposal({ operations: [{ op: 'remove' }] }), false);
  assert.equal(isCrudTaskProposal({ operations: [] }), false);
  const noopLinkage = createTaskLinkage({ tasks: null, store: null, now: () => 1, idFactory: () => 'x', isAlive: () => true, notify() {}, refreshBoard() {}, resolveRoute: null });
  const dummy = { sessionId: 'x' };
  assert.equal(noopLinkage.publicState(dummy).approvalMode, 'manual');
  assert.deepEqual(noopLinkage.publicState(dummy).trackedTasks, []);
});
