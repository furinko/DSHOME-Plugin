import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { createAssistantManager } from '../../src/dshome/platform/studio/host/assistant.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { createTaskLinkage, isCrudTaskProposal, cardHasRemove, cardAutoEligible } from '../../src/dshome/platform/studio/host/assistant-tasks.mjs';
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
  const staleIds = new Set();
  const errIds = new Set();
  const calls = { taskStart: [], taskGet: [], taskList: [], taskDecide: [], taskCancel: [] };

  function summary(t) {
    const pending = t.proposals.filter(p => p.status === 'pending').length;
    const lastRun = t.runs.at(-1);
    return {
      id: t.id, title: t.title, templateKey: t.templateKey, status: t.status,
      pendingProposals: pending, runCount: t.runs.length,
      ...(lastRun ? { lastRun: { status: lastRun.status } } : {}),
    };
  }

  const api = {
    actions: ['taskList', 'taskGet', 'taskDraft', 'taskStart', 'taskCancel', 'taskDecide'],
    calls, staleIds, errIds,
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
        if (!t) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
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
        if (errIds.has(p.id)) throw Object.assign(new Error('simulated storage failure'), { code: 'FAILED' });
        if (req.decision === 'reject') {
          if (p.status !== 'pending') return { ok: true, outcome: 'rejected', proposal: structuredClone(p), task: structuredClone(t) };
          p.status = 'rejected';
          t.status = 'paused';
          return { ok: true, outcome: 'rejected', proposal: structuredClone(p), task: structuredClone(t) };
        }
        if (staleIds.has(p.id) || p.status !== 'pending') {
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

test('manual 档 pump 不自动批提案，wb_decide_proposals 拒绝执行；用户 RPC 单条批准与一键全部批准走内核并产生落表回执', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const p1 = e.ft.stageProposal(st.taskId, { summary: '提案一' });
  const p2 = e.ft.stageProposal(st.taskId, { summary: '提案二' });

  await e.manager.pumpTasks(sid);
  assert.equal(e.ft.calls.taskDecide.length, 0, 'manual mode never auto-decides');

  const denied = await tool(e, sid, 'wb_decide_proposals', { proposalIds: [p1], decision: 'approve' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENIED');
  assert.equal(e.ft.calls.taskDecide.length, 0);

  const snapBefore = e.manager.snapshotForTest(sid);
  assert.equal(snapBefore.trackedTasks[0].pendingItems.length, 2, 'pending proposals visible in drawer snapshot');

  const one = await e.manager.run({ action: 'assistantTaskDecide', sessionId: sid, proposalId: p1, decision: 'approve', boardId: e.board.id, requestId: 'u-one' }, e.access);
  assert.equal(one.decisionResult.results[0].outcome, 'committed');
  assert.equal(e.ft.calls.taskDecide.length, 1);
  assert.equal(one.lastTaskCommit.seq, 1);
  assert.equal(one.approvalMode, 'manual', 'approving one does not change manual mode');

  const all = await e.manager.run({ action: 'assistantTaskDecide', sessionId: sid, decision: 'approve', allPending: true, boardId: e.board.id, requestId: 'u-all' }, e.access);
  assert.equal(all.decisionResult.results.filter(r => r.outcome === 'committed').length, 1, 'remaining proposal approved via approve-all');
  assert.equal(e.ft.calls.taskDecide.length, 2);
  assert.ok(all.items.some(it => it.role === 'notice' && /批准/.test(it.text)), 'manual approvals write receipt notice visible in drawer');
  const promptText = (await import('../../src/dshome/platform/studio/host/assistant.mjs')).buildAssistantSystemPrompt(e.managerTaskRecordForTest ? e.managerTaskRecordForTest(sid) : { boardId: e.board.id, lastKnownBoard: e.board, boardDigest: null, context: { selected: {} }, cards: new Map(), knownBoards: [], systemNotes: [] });
  assert.ok(typeof promptText === 'string');
});

test('data / all 档自动落表 CRUD 提案并唤醒模型；STALE 冲突自动切回 manual 且绝不循环重试', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  const setRes = await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'data' }, e.access);
  assert.equal(setRes.approvalMode, 'data');

  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const good = e.ft.stageProposal(st.taskId, { summary: '正常提案' });
  const stale = e.ft.stageProposal(st.taskId, { summary: '过期提案' });
  const nonCrud = e.ft.stageProposal(st.taskId, { summary: '后续非CRUD', ops: [{ op: 'remove', table: 'outline' }] });
  const errProp = e.ft.stageProposal(st.taskId, { summary: '后续异常提案' });
  e.ft.staleIds.add(stale);
  e.ft.errIds.add(errProp);

  await e.manager.pumpTasks(sid);
  const task = e.ft.getTask(st.taskId);
  assert.equal(task.proposals.find(p => p.id === good).status, 'committed');
  assert.equal(task.proposals.find(p => p.id === stale).status, 'pending', 'old-base proposal is never sent to kernel at all');
  assert.equal(task.proposals.find(p => p.id === nonCrud).status, 'pending');
  assert.equal(task.proposals.find(p => p.id === errProp).status, 'pending');

  assert.equal(e.ft.calls.taskDecide.filter(c => c.proposalId === stale).length, 0);
  assert.equal(e.ft.calls.taskDecide.filter(c => c.proposalId === nonCrud).length, 0, 'auto mode stops immediately after first non-committed result');
  assert.equal(e.ft.calls.taskDecide.filter(c => c.proposalId === errProp).length, 0);

  const wakeCalls1 = e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]'));
  assert.equal(wakeCalls1.length, 1, 'exactly one consolidated [工作台回执] wake sent for auto task commit batch');
  assert.ok(wakeCalls1[0].req.content[0].text.includes('自动批准并落表'));
  assert.equal(typeof wakeCalls1[0].source?.throwIfAborted, 'function', 'wake prompt receives real AbortSignal for host gateway');

  for (let i = 0; i < 3; i++) await e.manager.pumpTasks(sid);
  assert.equal(e.ft.calls.taskDecide.filter(c => c.proposalId === stale).length, 0, 'old-base proposal never attempted in repeated pumps');
  assert.equal(e.sc.calls.prompt.filter(x => x.req.content?.[0]?.text?.startsWith('[工作台回执]')).length, 1, 'no repeated wake messages on failure');

  const snap = e.manager.snapshotForTest(sid);
  assert.equal(snap.approvalMode, 'manual', 'auto failure/conflict reverts session approval mode to manual');
  assert.equal(snap.linkageNotice?.isError, true, 'drawer linkageNotice surfaces manual-handling reason');
  assert.ok(snap.items.some(it => it.role === 'notice' && /自动落表/.test(it.text)));
  assert.ok(snap.items.some(it => it.role === 'notice' && /手动处理/.test(it.text)));
  assert.ok(/旧版本/.test(snap.linkageNotice.text));
  assert.equal(snap.lastTaskCommit !== null, true);
});

test('非 CRUD 与 taskDecide 抛错的提案在自动档不批/不重试并切回 manual，且不投递模型唤醒', async t => {
  const e1 = await makeEnv(t);
  const s1 = await openBound(e1);
  await e1.manager.run({ action: 'assistantSetApproval', sessionId: s1, mode: 'all' }, e1.access);
  const st1 = await tool(e1, s1, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const nonCrud = e1.ft.stageProposal(st1.taskId, { summary: '非CRUD', ops: [{ op: 'remove', table: 'outline' }] });
  await e1.manager.pumpTasks(s1);
  assert.equal(e1.ft.calls.taskDecide.filter(c => c.proposalId === nonCrud).length, 0);
  assert.equal(e1.manager.snapshotForTest(s1).approvalMode, 'manual');
  assert.equal(e1.sc.calls.prompt.length, 0, 'non-CRUD rejection does not wake model to retry');

  const e2 = await makeEnv(t);
  const s2 = await openBound(e2);
  await e2.manager.run({ action: 'assistantSetApproval', sessionId: s2, mode: 'all' }, e2.access);
  const st2 = await tool(e2, s2, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const bad = e2.ft.stageProposal(st2.taskId, { summary: '存储失败' });
  e2.ft.errIds.add(bad);
  await e2.manager.pumpTasks(s2);
  for (let i = 0; i < 3; i++) await e2.manager.pumpTasks(s2);
  assert.equal(e2.ft.calls.taskDecide.filter(c => c.proposalId === bad).length, 1, 'errored proposal attempted at most once');
  assert.equal(e2.manager.snapshotForTest(s2).approvalMode, 'manual');
  assert.equal(e2.sc.calls.prompt.length, 0);

  const e3 = await makeEnv(t);
  const s3 = await openBound(e3);
  await e3.manager.run({ action: 'assistantSetApproval', sessionId: s3, mode: 'all' }, e3.access);
  const st3 = await tool(e3, s3, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const kp = e3.ft.stageProposal(st3.taskId, { summary: '内核返回stale' });
  e3.ft.staleIds.add(kp);
  await e3.manager.pumpTasks(s3);
  for (let i = 0; i < 3; i++) await e3.manager.pumpTasks(s3);
  assert.equal(e3.ft.calls.taskDecide.filter(c => c.proposalId === kp).length, 1, 'kernel stale outcome attempted once then stopped');
  assert.equal(e3.ft.getTask(st3.taskId).proposals.find(p => p.id === kp).status, 'stale');
  assert.equal(e3.manager.snapshotForTest(s3).approvalMode, 'manual');
  assert.equal(e3.sc.calls.prompt.length, 0);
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
  assert.equal(cardAutoEligible('data', dsCard), false);
  assert.equal(cardAutoEligible('all', dsCard), true);
  assert.equal(cardAutoEligible('manual', okCard), false);
});
test('assistantStopTasks 只取消本会话发起的活跃任务并切回手动档，不影响外部任务', async t => {
  const e = await makeEnv(t);
  const sid = await openBound(e);
  await e.manager.run({ action: 'assistantSetApproval', sessionId: sid, mode: 'all' }, e.access);
  const st = await tool(e, sid, 'wb_start_task', { templateKey: 'gen_ideas', provider: 'p', model: 'm' });
  const unrelatedId = e.ft.seedTask(e.board.id, { title: '外部手动任务', status: 'running' });

  const res = await e.manager.run({ action: 'assistantStopTasks', sessionId: sid }, e.access);
  assert.deepEqual(res.stoppedTasks, [st.taskId]);
  assert.equal(res.approvalMode, 'manual');
  assert.equal(e.ft.getTask(st.taskId).status, 'cancelled');
  assert.equal(e.ft.getTask(unrelatedId).status, 'running', 'unrelated task not cancelled');
});

test('新审批相关 RPC 的 peer 隔离与 wire 参数白名单校验', async t => {
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'yolo' }));
  assert.throws(() => parse({ action: 'assistantTaskDecide', sessionId: 's1', decision: 'purge' }));
  assert.throws(() => parse({ action: 'assistantTaskDecide', sessionId: 's1', decision: 'approve', proposalId: 'bad id with space' }));
  assert.throws(() => parse({ action: 'assistantTaskDecide', sessionId: 's1', decision: 'approve', hack: true }));
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'batch' }));
  assert.throws(() => parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'auto' }));
  const ok = parse({ action: 'assistantSetApproval', sessionId: 's1', mode: 'data' });
  assert.equal(ok.mode, 'data');
  const okDecide = parse({ action: 'assistantTaskDecide', sessionId: 's1', decision: 'reject', proposalId: 'p_1', feedback: '改得更紧凑' });
  assert.equal(okDecide.feedback, '改得更紧凑');

  const e = await makeEnv(t);
  const sid = await openBound(e);
  const stranger = new AbortController();
  const otherAccess = { peer: stranger.signal, owner: () => true, authorized: () => true };
  for (const req of [
    { action: 'assistantSetApproval', sessionId: sid, mode: 'all' },
    { action: 'assistantTaskDecide', sessionId: sid, decision: 'approve', proposalId: 'p_1' },
    { action: 'assistantStopTasks', sessionId: sid },
  ]) {
    await assert.rejects(e.manager.run(req, otherAccess), err => err.code === 'NOT_FOUND' || err.code === 'DENIED');
  }
});

test('unit helpers isCrudTaskProposal and projectTaskProposal pure checks', () => {
  assert.equal(isCrudTaskProposal({ operations: [{ op: 'create' }, { op: 'update' }] }), true);
  assert.equal(isCrudTaskProposal({ operations: [{ op: 'remove' }] }), false);
  assert.equal(isCrudTaskProposal({ operations: [] }), false);
  const noopLinkage = createTaskLinkage({ tasks: null, store: null, now: () => 1, idFactory: () => 'x', isAlive: () => true, notify() {}, refreshBoard() {}, resolveRoute: null });
  const dummy = { sessionId: 'x' };
  assert.equal(noopLinkage.publicState(dummy).approvalMode, 'manual');
  assert.deepEqual(noopLinkage.publicState(dummy).trackedTasks, []);
});
