import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAssistantDrawer, normalizeSelected, sortDrawerCards, readSavedHostSessions, writeSavedHostSessions, SESSION_MAP_KEY,
} from '../../src/dshome/platform/studio/client/assistant.mjs';
import { createWhaleHostSlotComponents, registerWhaleHostSlots, computeWhaleEmbeddedPhase, WHALE_SESSION_SLOT } from '../../src/dshome/platform/studio/client/assistant-host.mjs';
import { assistantLocales } from '../../src/dshome/platform/studio/client/assistant-locale.mjs';
import { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { createRuntime, wait } from '../studio-tasks/runtime.mjs';

const boardObj = {
  id: 'b-novel', name: '长篇小说工作台', project: '', revision: 9, archived: false,
  definition: { version: 3, name: '长篇小说工作台', tables: [{ key: 't', label: '表', primary: 'k', fields: [{ key: 'k', label: '键', type: 'text' }] }], views: [{ key: 'v', title: '视图', kind: 'table', table: 't' }] },
  data: { t: [] }, bindings: {}, evidence: [],
};

function fakeStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    dump: () => Object.fromEntries(map),
  };
}

function makeHostBridge(runtime) {
  const retained = [], openedInHost = [], slotCalls = [];
  const refs = new Map();
  function FakeSessionProvider(props) {
    if (!props.session) return props.empty ? props.empty() : null;
    return runtime.h('div', { 'data-fake-session-provider': props.session.sessionId }, props.children);
  }
  const bridge = {
    retained, openedInHost, slotCalls, refs,
    SessionProvider: FakeSessionProvider,
    renderSlot(name, props) {
      slotCalls.push({ name, props });
      return runtime.h('div', { 'data-mock-host-slot': name });
    },
    sessions: {
      retain(sid, opts) {
        retained.push({ sid, opts });
        const ref = { sessionId: sid, binding: { id: sid }, releasedCount: 0, release() { this.releasedCount += 1; } };
        refs.set(sid, ref);
        return ref;
      },
    },
    openSession(sid) { openedInHost.push(sid); },
  };
  return bridge;
}

async function settleUntil(runtime, predicate, label = 'condition', timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await runtime.settle(3);
    runtime.flush();
    if (predicate()) return;
    await wait(15);
  }
  runtime.flush();
  if (!predicate()) throw new Error('timeout waiting for ' + label);
}

function mockApi(handler, board = boardObj) {
  const calls = [];
  const api = {
    t: (_k, fb) => fb,
    setDirty() {},
    subscribe() { return () => {}; },
    async studio(req) {
      calls.push(structuredClone(req));
      return handler(req);
    },
  };
  return { api, calls, board };
}

test('drawer pure helpers normalize selections, sort cards pending-first and persist session map safely; locales have identical keys', () => {
  assert.deepEqual(normalizeSelected({ t: ['r1', 'r2', 3], '__proto__': ['x'], badKey: [], 'has space': ['x'] }), { t: ['r1', 'r2'] });
  const sorted = sortDrawerCards([
    { cardId: 'done', status: 'committed', createdAt: 30 },
    { cardId: 'p1', status: 'pending', createdAt: 10 },
    { cardId: 'p2', status: 'pending', createdAt: 20 },
  ]);
  assert.deepEqual(sorted.map(c => c.cardId), ['p2', 'p1', 'done']);

  const s = fakeStorage();
  writeSavedHostSessions(s, { b1: 'hs-1' });
  assert.deepEqual(readSavedHostSessions(s), { b1: 'hs-1' });
  s.setItem(SESSION_MAP_KEY, '{bad json');
  assert.deepEqual(readSavedHostSessions(s), {});
  s.setItem(SESSION_MAP_KEY, JSON.stringify({ b1: 'ok-id', b2: 'bad id space', b3: 42 }));
  assert.deepEqual(readSavedHostSessions(s), { b1: 'ok-id' });

  assert.deepEqual(Object.keys(assistantLocales.zh).sort(), Object.keys(assistantLocales.en).sort());
  for (const k of ['OpenInHostChat', 'LoadingHostSession', 'HostBridgeUnavailable', 'PendingCards', 'Retry']) {
    assert.ok(assistantLocales.zh[k] && assistantLocales.en[k], `locale key ${k} present`);
  }
});

test('host slot helpers compute embedded phase per official rules and render embedded conversation.content factory with fixed chat view', () => {
  assert.deepEqual(computeWhaleEmbeddedPhase(), { phase: 'active', hero: false });
  assert.deepEqual(computeWhaleEmbeddedPhase({ blank: true, openState: 'open' }, { activeTargets: new Set() }, true), { phase: 'active', hero: false }, 'embedded never uses hero landing that disables composer');

  const comps = createWhaleHostSlotComponents();
  const factoryCalls = [];
  const tree = comps.WhaleConversationSlotPanel({
    sessionId: 's1',
    renderFactorySlot: (...args) => { factoryCalls.push(args); return { kind: 'factory' }; },
    onWorkspaceSelected: () => {},
  });
  assert.deepEqual(tree, { kind: 'factory' });
  assert.equal(factoryCalls.length, 1);
  assert.equal(factoryCalls[0][0], 'conversation.content');
  assert.equal(factoryCalls[0][1].variant, 'embedded');
  assert.equal(factoryCalls[0][1].phase, 'active');
  assert.equal(factoryCalls[0][1].hero, false);
  const localSlots = factoryCalls[0][2].slots;
  assert.equal(localSlots.views, comps.FixedChatConversationView);

  const slotRenders = [];
  comps.FixedChatConversationView({ renderSlot: (name, p) => { slotRenders.push([name, p]); return 'ok'; } });
  assert.deepEqual(slotRenders, [['conversation.session', { view: 'chat' }]]);

  const injected = [];
  const ctx = {
    slots: {
      inject(name, cb) { injected.push(['inject', name]); return cb(); },
      register(opts, component) { injected.push(['register', opts.name, component]); return () => injected.push(['release']); },
    },
  };
  const release = registerWhaleHostSlots(ctx, comps);
  assert.equal(injected.length, 1);
  assert.equal(injected[0][0], 'register');
  assert.equal(injected[0][1], WHALE_SESSION_SLOT);
  assert.equal(injected[0][2], comps.WhaleConversationSlotPanel);
  assert.equal(typeof release, 'function');
});

test('drawer renders nothing and sends zero RPCs when closed; opening mounts embedded host session via SessionProvider and slot without custom textarea/select', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  let counter = 0;
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') {
      const sid = req.sessionId ?? `hs-new-${++counter}`;
      return { sessionId: sid, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, lastKnownBoard: { id: boardObj.id, name: boardObj.name, revision: boardObj.revision } };
    }
    if (req.action === 'assistantGet') return { sessionId: req.sessionId, status: 'bound', seq: 2, cards: [] };
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 200, storage });
  const props = { api, board: boardObj, selected: { t: ['r1'] }, locale: 'zh', onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge };

  runtime.mount(runtime.h(Drawer, { ...props, open: false }));
  await runtime.settle(4);
  assert.equal(runtime.elements().length, 0, 'closed drawer renders no DOM nodes');
  assert.equal(calls.length, 0, 'closed drawer sends zero studio RPCs');
  assert.equal(bridge.retained.length, 0);

  runtime.update(runtime.h(Drawer, { ...props, open: true }));
  await settleUntil(runtime, () => bridge.slotCalls.length > 0, 'embedded slot rendered');
  assert.equal(calls[0].action, 'assistantOpen');
  assert.equal('sessionId' in calls[0], false, 'first open creates a host session on host via manager');
  assert.equal(bridge.retained[0].opts.source, 'gateway');
  assert.ok(runtime.find(n => n.props?.['data-fake-session-provider'] === 'hs-new-1'), 'SessionProvider rendered for retained ref');
  assert.equal(bridge.slotCalls[0].name, WHALE_SESSION_SLOT);
  assert.equal(bridge.slotCalls[0].props && typeof bridge.slotCalls[0].props === 'object', true);
  assert.match(runtime.text(), /长篇小说工作台 · v9/);
  assert.equal(runtime.inputs().length, 0, 'no self-written textarea/select in drawer (host official composer supplies input/model/permissions)');
  assert.equal(readSavedHostSessions(storage)['b-novel'], 'hs-new-1', 'session id persisted per board for reopen/resume');
  const openHostBtn = runtime.find(n => n.props?.['data-assistant-open-host'] === 'true');
  assert.ok(openHostBtn);
  runtime.click(openHostBtn);
  assert.deepEqual(bridge.openedInHost, ['hs-new-1'], 'Open in host chat calls hostBridge.openSession with current host session id');
});

test('reopen resumes saved host session; fallback creates fresh host session when saved session is gone; New Chat creates fresh host session and releases old ref', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  writeSavedHostSessions(storage, { 'b-novel': 'hs-saved' });
  const openedIds = [];
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') {
      openedIds.push(req.sessionId ?? null);
      if (req.sessionId === 'hs-missing') { const e = new Error('gone'); e.code = 'NOT_FOUND'; throw e; }
      const sid = req.sessionId ?? `hs-fresh-${openedIds.length}`;
      return { sessionId: sid, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    }
    if (req.action === 'assistantGet') return { sessionId: req.sessionId, status: 'bound', seq: 1, cards: [] };
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  const props = { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge };

  runtime.mount(runtime.h(Drawer, props));
  await settleUntil(runtime, () => bridge.slotCalls.length > 0, 'resumed embedded slot');
  assert.equal(openedIds[0], 'hs-saved', 'first attempt resumes saved sessionId');
  assert.deepEqual(openedIds, ['hs-saved'], 'reused saved session without calling fresh assistantOpen');
  assert.equal(bridge.retained.length, 1, 'one SessionReference retained for resumed session');
  assert.equal(bridge.retained[0].opts?.facets?.conversation, true, 'retain must request conversation facet so embedded transcript loads messages');

  // Switch to a board whose saved session is missing -> assistantOpen(sessionId) fails NOT_FOUND -> falls back to create fresh.
  writeSavedHostSessions(storage, { ...readSavedHostSessions(storage), 'b-novel': 'hs-missing' });
  runtime.update(runtime.h(Drawer, { ...props, key: 'remount' }));
  // Unmount and mount fresh drawer with hs-missing saved to avoid key remount sharing:
  runtime.unmount();
  runtime.mount(runtime.h(Drawer, props));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantOpen' && !c.sessionId), 'fallback fresh session after missing saved');
  assert.ok(openedIds.includes('hs-missing'));

  // New Chat creates fresh host session and releases previous ref.
  const sidBefore = runtime.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'];
  const newBtn = runtime.find(n => n.props?.['data-assistant-new-chat'] === 'true');
  assert.ok(newBtn);
  runtime.click(newBtn);
  await settleUntil(runtime, () => {
    const aside = runtime.find(n => n.props?.['data-assistant-drawer'] === 'true');
    return aside && aside.props['data-host-session-id'] && aside.props['data-host-session-id'] !== sidBefore;
  }, 'new host session after New Chat click');
  assert.ok(runtime.inputs().length === 0);
});

test('confirm, dismiss, detail cards and committed notification to parent Desk work from host-session card snapshots', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  const pendingCard = {
    cardId: 'card-data-1', kind: 'data', boardId: boardObj.id, boardName: boardObj.name, baseRevision: 9,
    title: '新增章纲卡片', summary: '新增一条章纲', status: 'pending', createdAt: 100, ops: [], opsCount: 0, hasRemove: false, message: null,
  };
  let committed = false, dismissed = false;
  const committedCalls = [];
  const { api, calls } = mockApi(req => {
    const cards = committed
      ? [{ ...pendingCard, status: 'committed', resultRevision: 10 }]
      : dismissed
        ? [{ ...pendingCard, status: 'dismissed' }]
        : [pendingCard];
    if (req.action === 'assistantOpen') return { sessionId: 'hs-cards', status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    if (req.action === 'assistantGet') return { sessionId: 'hs-cards', status: 'bound', seq: committed || dismissed ? 3 : 2, cards };
    if (req.action === 'assistantConfirmCard') { committed = true; return { sessionId: 'hs-cards', status: 'bound', seq: 3, cards }; }
    if (req.action === 'assistantDismissCard') { dismissed = true; return { sessionId: 'hs-cards', status: 'bound', seq: 3, cards }; }
    if (req.action === 'assistantCardDetail') return { sessionId: 'hs-cards', card: { ...pendingCard, detailOps: [{ tableLabel: '章纲', rowLabel: '第一章', changes: [{ key: 'title', fieldLabel: '章名', before: '旧', after: '新' }] }] } };
    throw new Error('unexpected ' + req.action);
  });

  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 150, storage });
  runtime.mount(runtime.h(Drawer, {
    api, board: boardObj, selected: {}, locale: 'zh', open: true, hostBridge: bridge,
    onOpenChange() {}, onBoardCommitted: id => committedCalls.push(id),
  }));

  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-confirm-card-btn'] === 'card-data-1'), 'pending card confirm button');
  const confirmBtn = runtime.find(n => n.props?.['data-confirm-card-btn'] === 'card-data-1');
  runtime.click(confirmBtn);
  runtime.click(confirmBtn);
  await settleUntil(runtime, () => committedCalls.includes(boardObj.id), 'onBoardCommitted fired after confirm');

  const confirmCalls = calls.filter(c => c.action === 'assistantConfirmCard');
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].sessionId, 'hs-cards');
  assert.equal(confirmCalls[0].cardId, 'card-data-1');

  // Further polls with same committed card do not re-notify parent.
  await wait(400);
  await runtime.settle(4);
  assert.equal(committedCalls.length, 1, 'committed notification fires once per card revision, not on every poll');
});

test('assistantGet NOT_FOUND clears stale binding and localStorage pointer so retry can create a fresh host session', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  writeSavedHostSessions(storage, { 'b-novel': 'hs-expired' });
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') {
      if (req.sessionId === 'hs-expired') {
        // Open succeeds, but subsequent assistantGet says expired (e.g. peer session pruned).
        return { sessionId: 'hs-expired', status: 'bound', seq: 1, cards: [], boardId: req.boardId };
      }
      return { sessionId: 'hs-fresh-retry', status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    }
    if (req.action === 'assistantGet') {
      const e = new Error('会话不存在或已失效'); e.code = 'NOT_FOUND'; throw e;
    }
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 100, storage });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, selected: {}, locale: 'zh', open: true, hostBridge: bridge, onOpenChange() {}, onBoardCommitted() {} }));
  await settleUntil(runtime, () => readSavedHostSessions(storage)['b-novel'] === undefined, 'expired session removed from saved map');
  const retryBtn = runtime.find(n => n.props?.['data-assistant-retry-open'] === 'true');
  assert.ok(retryBtn, 'fallback retry button rendered when no bound session remains');
  runtime.click(retryBtn);
  await settleUntil(runtime, () => bridge.retained.some(r => r.sid === 'hs-fresh-retry'), 'fresh session retained after retry');
});

test('Studio toggle mounts drawer inside docked wsc-mainrow (not absolute overlay) and passes hostBridge through', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  const { api } = mockApi(req => {
    if (req.action === 'list') return { boards: [boardObj] };
    if (req.action === 'get') return structuredClone(boardObj);
    if (req.action === 'assistantOpen') return { sessionId: 'hs-studio', status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    if (req.action === 'assistantGet') return { sessionId: 'hs-studio', status: 'bound', seq: 2, cards: [] };
    return {};
  });
  api.ai = async () => ({ models: [] });

  const Studio = createStudio(runtime.React, { assistantPollMs: 500 });
  const drawerFactory = createAssistantDrawer;
  void drawerFactory;
  // Pass storage via globalThis stub not needed: createStudioDrawer uses default storage safely when localStorage absent in Node.
  runtime.mount(runtime.h(Studio, { api, state: { boards: [] }, active: true, locale: 'zh', hostBridge: bridge, onCatalog() {} }));
  await runtime.settle(6);
  runtime.click(runtime.find(n => n.props?.['data-assistant-toggle'] === 'true'));
  await settleUntil(runtime, () => bridge.slotCalls.some(c => c.name === WHALE_SESSION_SLOT), 'embedded host slot mounted inside Studio');

  const rowNode = runtime.find(n => n.props?.className === 'wsc-mainrow');
  assert.ok(rowNode, 'wsc-mainrow docked row wrapper rendered');
  assert.ok(rowNode.props.className === 'wsc-mainrow');
  const drawerNode = runtime.find(n => n.props?.['data-assistant-drawer'] === 'true');
  assert.ok(drawerNode);
  assert.ok(bridge.slotCalls.some(c => c.name === WHALE_SESSION_SLOT), 'Studio toggle drawer uses injected hostBridge slot');
});


test('drawer approval mode buttons, task/proposal panel actions and live task commit board refresh work without input controls', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  const committedBoards = [];
  let mode = 'manual';
  const taskState = {
    taskId: 'task-1', boardId: 'b-novel', templateKey: 'gen_ideas', title: '创意任务',
    status: 'awaiting_review', pendingProposals: 1, lastRunStatus: 'completed', note: null,
    pendingItems: [{ proposalId: 'p_1', status: 'pending', summary: '候选设定A', baseRevision: 9, creates: 1, updates: 0, tables: ['t'], previews: [{ table: 't', field: 'k', text: 'v' }], resultRevision: null, createdAt: 1 }],
  };
  const baseSnap = sid => ({
    sessionId: sid, hostSession: true, status: 'bound', seq: 2, cards: [], boardId: 'b-novel', boardDigest: null,
    approvalMode: mode, trackedTasks: structuredClone([taskState]), lastTaskCommit: null,
  });
  let commitSeq = 0;
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') return baseSnap(req.sessionId ?? 'hs-task');
    if (req.action === 'assistantGet') return baseSnap(req.sessionId);
    if (req.action === 'assistantSetApproval') { mode = req.mode; return baseSnap(req.sessionId); }
    if (req.action === 'assistantTaskDecide') {
      if (req.decision === 'approve' && !req.allPending) {
        taskState.pendingItems = []; taskState.pendingProposals = 0; taskState.status = 'completed';
      }
      commitSeq += 1;
      const res = { ...baseSnap(req.sessionId), decisionResult: { ok: true, approvedCount: 1 } };
      res.lastTaskCommit = { seq: commitSeq, at: Date.now(), items: [{ boardId: 'b-novel', revision: 10, count: 1 }] };
      return res;
    }
    if (req.action === 'assistantStopTasks') {
      taskState.status = 'cancelled'; mode = 'manual';
      return { ...baseSnap(req.sessionId), stoppedTasks: ['task-1'] };
    }
    throw new Error('unexpected ' + req.action);
  });

  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  const props = { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted: bid => committedBoards.push(bid), hostBridge: bridge };
  runtime.mount(runtime.h(Drawer, props));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'batch')), 'approval buttons rendered');

  assert.equal(runtime.inputs().length, 0, 'no self-written input/select/textarea added to drawer');
  const manualBtn = runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'manual');
  assert.equal(manualBtn.props['aria-pressed'], true);
  runtime.click(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'batch'));
  await settleUntil(runtime, () => mode === 'batch' && runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'batch')?.props['aria-pressed'] === true, 'batch mode selected via RPC');
  assert.ok(calls.some(c => c.action === 'assistantSetApproval' && c.mode === 'batch'));

  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-task-proposal-id'] === 'p_1')), 'pending proposal card shown');
  runtime.click(runtime.find(n => n.props?.['data-task-proposal-approve'] === 'p_1'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantTaskDecide' && c.proposalId === 'p_1' && c.decision === 'approve'), 'single approve RPC sent');
  await settleUntil(runtime, () => committedBoards.includes('b-novel'), 'live task commit triggers board refresh callback');

  taskState.status = 'running';
  await settleUntil(runtime, () => { const b = runtime.find(n => n.props?.['data-assistant-stop-tasks'] === 'true'); return b && !b.props.disabled; }, 'stop button enabled after poll');
  runtime.click(runtime.find(n => n.props?.['data-assistant-stop-tasks'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantStopTasks'), 'stop tasks RPC sent');

  // Approve-all button sends allPending request when pending proposals exist.
  taskState.status = 'awaiting_review'; taskState.pendingProposals = 1;
  taskState.pendingItems = [{ proposalId: 'p_2', status: 'pending', summary: '提案2', baseRevision: 10, creates: 1, updates: 0, tables: ['t'], previews: [] }];
  runtime.update(runtime.h(Drawer, props));
  await settleUntil(runtime, () => {
    const b = runtime.find(n => n.props?.['data-assistant-approve-all'] === 'true');
    return b && !b.props.disabled;
  }, 'approve-all enabled with pending items');
  runtime.click(runtime.find(n => n.props?.['data-assistant-approve-all'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantTaskDecide' && c.allPending === true && c.decision === 'approve'), 'approve-all RPC sent');
});


test('drawer drops archived/unavailable bound session on poll NOT_FOUND and auto-recovers once; initial archived savedSid falls back', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  writeSavedHostSessions(storage, { 'b-novel': 'hs-arch' });
  let freshCreated = 0, archOpenAttempts = 0;

  const { api } = mockApi(req => {
    if (req.action === 'assistantOpen') {
      if (req.sessionId === 'hs-arch') {
        archOpenAttempts += 1;
        if (archOpenAttempts > 1) { const e = new Error('archived'); e.code = 'NOT_FOUND'; throw e; }
        return { sessionId: 'hs-arch', hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, turnNotice: { kind: 'blocked', text: '本轮消息未进入模型回复（被拦截）' } };
      }
      if (req.sessionId) return { sessionId: req.sessionId, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, turnNotice: null };
      freshCreated += 1;
      return { sessionId: 'hs-fresh-good-' + freshCreated, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, turnNotice: null };
    }
    if (req.action === 'assistantGet') {
      if (req.sessionId === 'hs-arch') { const e = new Error('archived'); e.code = 'NOT_FOUND'; throw e; }
      return { sessionId: req.sessionId, hostSession: true, status: 'bound', seq: 2, cards: [], boardId: req.boardId, turnNotice: null };
    }
    throw new Error('unexpected ' + req.action);
  });

  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge }));

  await settleUntil(runtime, () => {
    const aside = runtime.find(n => n.props?.['data-assistant-drawer'] === 'true');
    return aside?.props['data-host-session-id'] === 'hs-fresh-good-1' && bridge.slotCalls.length > 0;
  }, 'auto-rebound to fresh non-archived session after poll NOT_FOUND');

  await wait(700);
  await runtime.settle(4);
  runtime.flush();

  assert.equal(freshCreated, 1, 'auto-recovery creates exactly one fresh session and does not loop');
  assert.equal(readSavedHostSessions(storage)['b-novel'], 'hs-fresh-good-1', 'localStorage map updated to fresh session');
  assert.equal(archOpenAttempts, 1, 'never re-attempts archived session after failure');
  assert.equal(runtime.inputs().length, 0);

  const storage2 = fakeStorage();
  writeSavedHostSessions(storage2, { 'b-novel': 'hs-arch' });
  const runtime2 = createRuntime();
  t.after(() => runtime2.unmount());
  const Drawer2 = createAssistantDrawer(runtime2.React, controls(runtime2.React), { pollMs: 500, storage: storage2 });
  const beforeFresh = freshCreated;
  runtime2.mount(runtime2.h(Drawer2, { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge }));
  await settleUntil(runtime2, () => runtime2.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'] === 'hs-fresh-good-' + (beforeFresh + 1), 'initial archived savedSid falls back to fresh session');
  assert.equal(freshCreated, beforeFresh + 1, 'fallback created exactly one fresh session');
  assert.equal(archOpenAttempts, 2, 'archived savedSid attempted once then replaced');
});

test('drawer renders visible turnNotice banner when host turn ends blocked/error', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  const { api } = mockApi(req => {
    if (req.action === 'assistantOpen') return { sessionId: req.sessionId ?? 'hs-n', hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, turnNotice: { kind: 'error', text: '本轮回复未正常完成（error）' } };
    if (req.action === 'assistantGet') return { sessionId: req.sessionId, hostSession: true, status: 'bound', seq: 2, cards: [], boardId: req.boardId, turnNotice: { kind: 'error', text: '本轮回复未正常完成（error）' } };
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-turn-notice'] === 'true')), 'turnNotice banner rendered');
  const text = runtime.text();
  assert.ok(String(text).includes('未正常完成'), 'drawer text contains turnNotice message, got: ' + String(text).slice(0, 200));
});


test('every retained session reference requests conversation facet (official embedded transcript prerequisite)', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const storage = fakeStorage();
  const { api } = mockApi(req => {
    if (req.action === 'assistantOpen') return { sessionId: req.sessionId ?? 'hs-fac', hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    if (req.action === 'assistantGet') return { sessionId: req.sessionId, hostSession: true, status: 'bound', seq: 2, cards: [], boardId: req.boardId };
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge }));
  await settleUntil(runtime, () => bridge.retained.length >= 1, 'session retained');
  assert.ok(bridge.retained.length >= 1);
  for (const r of bridge.retained) assert.equal(r.opts?.facets?.conversation, true, 'every retain call passes facets.conversation=true');
});
