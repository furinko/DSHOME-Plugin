import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAssistantDrawer, normalizeSelected, sortDrawerCards, readSavedHostSessions, writeSavedHostSessions, SESSION_MAP_KEY,
  SESSION_HISTORY_KEY, readSessionHistory, withSessionInHistory, buildSwitchableSessions,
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
    { cardId: 'check', status: 'uncertain', createdAt: 2 },
  ]);
  assert.deepEqual(sorted.map(c => c.cardId), ['check', 'p2', 'p1', 'done']);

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

function mountSavedSession(t, handler) {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const storage = fakeStorage();
  writeSavedHostSessions(storage, { [boardObj.id]: 'hs-saved' });
  storage.setItem(SESSION_HISTORY_KEY, JSON.stringify({ [boardObj.id]: ['hs-saved', 'hs-old'] }));
  const { api, calls } = mockApi(handler);
  const bridge = makeHostBridge(runtime);
  const committed = [];
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 5000, storage });
  const props = { api, board: boardObj, selected: {}, locale: 'zh', open: true, hostBridge: bridge, onBoardCommitted: id => committed.push(id) };
  const render = changes => runtime.h(Drawer, { ...props, ...changes });
  runtime.mount(render());
  return { runtime, storage, api, calls, bridge, committed, update: changes => runtime.update(render(changes)) };
}

test('恢复会话只在明确不存在时回退，连接、权限、回执及响应异常均保留历史', async t => {
  for (const code of ['UNAVAILABLE', 'DISCONNECTED', 'UNCERTAIN', 'DENIED', 'FAILED', 'EMPTY', 'MISMATCH']) {
    const { runtime, storage, calls, bridge } = mountSavedSession(t, req => {
      if (!req.sessionId) return { sessionId: 'hs-unwanted' };
      if (code === 'EMPTY') return null;
      if (code === 'MISMATCH') return { sessionId: 'hs-other' };
      throw Object.assign(new Error(code), { code });
    });
    const before = storage.dump();
    await runtime.settle();
    assert.deepEqual(calls.map(c => c.sessionId), ['hs-saved'], code);
    assert.deepEqual(storage.dump(), before, code);
    assert.equal(bridge.retained.length, 0, code);
    assert.ok(runtime.find(n => n.props?.['data-assistant-error']), code);
  }
});

test('恢复途中关闭、切台、断连或外部切换后，迟到的 NOT_FOUND 不再新建或改写会话', async t => {
  for (const change of ['close', 'board', 'offline', 'pointer']) {
    const pending = Promise.withResolvers();
    const { runtime, storage, calls, api, update } = mountSavedSession(t, req => {
      if (req.sessionId === 'hs-saved') return pending.promise;
      return { sessionId: req.sessionId ?? 'hs-fresh', boardId: req.boardId };
    });
    if (change === 'close') update({ open: false });
    if (change === 'board') update({ board: { ...boardObj, id: 'other' } });
    if (change === 'offline') api.available = () => false;
    if (change === 'pointer') writeSavedHostSessions(storage, { [boardObj.id]: 'hs-other' });
    await runtime.settle();
    const before = storage.dump();
    pending.reject(Object.assign(new Error('gone'), { code: 'NOT_FOUND' }));
    await runtime.settle();
    assert.equal(calls.filter(c => c.boardId === boardObj.id && !c.sessionId).length, 0, change);
    assert.deepEqual(storage.dump(), before, change);
  }
});

test('同台重开后旧成功响应不能覆盖新绑定，新建连点只发一次且回执未知保留原会话', async t => {
  const old = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const { runtime, storage, calls, bridge, update } = mountSavedSession(t, req => {
    if (req.sessionId === 'hs-saved') return old.promise;
    return req.sessionId ? { sessionId: req.sessionId, boardId: boardObj.id } : fresh.promise;
  });
  update({ open: false });
  writeSavedHostSessions(storage, { [boardObj.id]: 'hs-newer' });
  update({ open: true });
  await runtime.settle();
  const before = storage.dump();
  old.resolve({ sessionId: 'hs-saved', boardId: boardObj.id });
  await runtime.settle();
  assert.deepEqual(bridge.retained.map(r => r.sid), ['hs-newer']);
  assert.deepEqual(storage.dump(), before);
  const button = runtime.find(n => n.props?.['data-assistant-new-chat']);
  assert.ok(runtime.click(button));
  runtime.click(button);
  fresh.reject(Object.assign(new Error('核对宿主会话'), { code: 'UNCERTAIN' }));
  await runtime.settle();
  assert.equal(calls.filter(c => !c.sessionId).length, 1);
  assert.deepEqual(storage.dump(), before);
  assert.equal(bridge.refs.get('hs-newer').releasedCount, 0);
  assert.match(runtime.text(), /核对宿主会话/);
});

test('旧轮询不能回滚审批档位、误报落表或清除刚更新的绑定', async t => {
  for (const outcome of ['older', 'equal', 'missing']) {
    const poll = Promise.withResolvers();
    const current = { sessionId: 'hs-saved', boardId: boardObj.id, seq: 5, approvalMode: 'data' };
    const { runtime, storage, committed, bridge } = mountSavedSession(t, req => {
      if (req.action === 'assistantGet') return poll.promise;
      return req.action === 'assistantSetApproval' ? current : { ...current, approvalMode: 'manual' };
    });
    const mode = () => runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data');
    await runtime.settle();
    assert.ok(runtime.click(mode()));
    await runtime.settle();
    assert.equal(mode().props['aria-pressed'], true);
    if (outcome === 'missing') poll.reject(Object.assign(new Error('gone'), { code: 'NOT_FOUND' }));
    else poll.resolve({
      ...current, seq: outcome === 'equal' ? 5 : 4, approvalMode: 'manual',
      cards: [{ cardId: 'old', status: 'committed', boardId: boardObj.id }],
      lastTaskCommit: { seq: 1, items: [{ boardId: boardObj.id }] },
    });
    await runtime.settle();
    assert.deepEqual(committed, [], outcome);
    assert.equal(mode()?.props['aria-pressed'], true, outcome);
    assert.equal(readSavedHostSessions(storage)[boardObj.id], 'hs-saved', outcome);
    assert.equal(bridge.refs.get('hs-saved').releasedCount, 0, outcome);
  }
});

test('审批请求期间的后台读取不能吞掉同版本写入结果或回执异常', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const success of [true, false]) {
    const pending = Promise.withResolvers();
    const snap = { sessionId: 'hs-saved', boardId: boardObj.id, seq: 5, approvalMode: 'manual' };
    const { runtime } = mountSavedSession(t, req => req.action === 'assistantSetApproval' ? pending.promise : snap);
    const mode = () => runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data');
    await runtime.settle();
    assert.ok(runtime.click(mode()));
    t.mock.timers.tick(5000);
    await runtime.settle();
    if (success) pending.resolve({ ...snap, approvalMode: 'data' });
    else pending.reject(Object.assign(new Error('请核对档位'), { code: 'UNCERTAIN' }));
    await runtime.settle();
    assert.equal(mode().props['aria-pressed'], success);
    if (!success) assert.match(runtime.text(), /请核对档位/);
  }
});

test('回执未知时更早发出的失效轮询不能清空绑定，选行变化才同步上下文', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const poll = Promise.withResolvers();
  const { runtime, calls, storage, update } = mountSavedSession(t, req => {
    if (req.action === 'assistantGet') return poll.promise;
    if (req.action === 'assistantSetApproval') throw Object.assign(new Error('请核对档位'), { code: 'UNCERTAIN' });
    return { sessionId: req.sessionId, boardId: boardObj.id };
  });
  await runtime.settle();
  assert.ok(runtime.click(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data')));
  await runtime.settle();
  poll.reject(Object.assign(new Error('gone'), { code: 'NOT_FOUND' }));
  await runtime.settle();
  t.mock.timers.tick(600);
  await runtime.settle();
  assert.equal(readSavedHostSessions(storage)[boardObj.id], 'hs-saved');
  assert.equal(calls.filter(c => c.action === 'assistantOpen').length, 1);
  update({ selected: { t: ['r1'] } });
  update({ selected: { t: ['r2'] } });
  t.mock.timers.tick(450);
  await runtime.settle();
  assert.deepEqual(calls.filter(c => c.action === 'assistantOpen').map(c => c.context.selected), [{}, { t: ['r2'] }]);
  assert.match(runtime.text(), /请核对档位/);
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

test('回执未知的确认卡保留在待办，手动核对只调用一次原卡接口', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const card = { cardId: 'c1', boardId: boardObj.id, kind: 'data', status: 'uncertain', title: '标题调整', ops: [] };
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantConfirmCard') {
      card.status = 'committed';
      card.resultRevision = 10;
    }
    return {
      sessionId: 'hs-check', boardId: boardObj.id, status: 'bound', approvalMode: 'all', cards: [{ ...card }],
      turnNotice: { kind: 'persistence', text: '会话尚未保存' },
    };
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 60000, storage: fakeStorage() });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, locale: 'zh', open: true, hostBridge: makeHostBridge(runtime) }));
  const check = () => runtime.find(n => n.props?.['data-check-card-receipt'] === 'c1');
  await settleUntil(runtime, check, '核对回执按钮');
  assert.match(runtime.text(), /会话尚未保存/);
  assert.match(runtime.text(), /待核对/);
  assert.equal(runtime.textOf(check()), '核对回执');
  assert.doesNotMatch(runtime.text(), /未完成|重试|最近处理/);
  assert.equal(runtime.find(n => n.props?.['data-confirm-card-btn']), undefined);
  assert.equal(calls.some(c => c.action === 'assistantConfirmCard'), false);
  const button = check();
  runtime.click(button);
  runtime.click(button);
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-card-status'] === 'committed'), '已核对');
  assert.equal(check(), undefined);
  const actions = calls.filter(c => !['assistantOpen', 'assistantGet'].includes(c.action));
  assert.deepEqual(actions.map(c => [c.action, c.sessionId, c.cardId]), [['assistantConfirmCard', 'hs-check', 'c1']]);
});

test('assistantGet NOT_FOUND clears stale binding and localStorage pointer so retry can create a fresh host session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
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
  await runtime.settle();
  assert.equal(readSavedHostSessions(storage)['b-novel'], undefined, 'expired session removed from saved map');
  const retryBtn = runtime.find(n => n.props?.['data-assistant-retry-open'] === 'true');
  assert.ok(retryBtn, 'fallback retry button rendered when no bound session remains');
  runtime.click(retryBtn);
  await runtime.settle();
  assert.ok(bridge.retained.some(r => r.sid === 'hs-fresh-retry'), 'fresh session retained after retry');
  t.mock.timers.tick(450);
  await runtime.settle();
  assert.equal(calls.filter(c => c.action === 'assistantOpen' && !c.sessionId).length, 1, '失效的替代会话不会触发循环新建');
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
    approvalMode: mode, canStopTasks: ['running', 'awaiting_review'].includes(taskState.status),
    trackedTasks: structuredClone([taskState, { ...taskState, taskId: 'foreign', boardId: 'other' }]), lastTaskCommit: null,
  });
  let commitSeq = 0;
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') return baseSnap(req.sessionId ?? 'hs-task');
    if (req.action === 'assistantGet') return baseSnap(req.sessionId);
    if (req.action === 'assistantSetApproval') { mode = req.mode; return baseSnap(req.sessionId); }
    if (req.action === 'assistantTaskDecide') {
      if (req.decision === 'approve' && req.proposalId) {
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
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data')), 'approval buttons rendered');

  assert.equal(runtime.inputs().length, 0, 'no self-written input/select/textarea added to drawer');
  assert.ok(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'all'), 'all approval mode button present');
  assert.equal(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'batch'), undefined, 'legacy batch mode button removed');
  const manualBtn = runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'manual');
  assert.equal(manualBtn.props['aria-pressed'], true);
  runtime.click(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data'));
  await settleUntil(runtime, () => mode === 'data' && runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'data')?.props['aria-pressed'] === true, 'data mode selected via RPC');
  assert.ok(calls.some(c => c.action === 'assistantSetApproval' && c.mode === 'data'));

  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-task-proposal-id'] === 'p_1')), 'pending proposal card shown');
  assert.equal(runtime.find(n => n.props?.['data-tracked-task-id'] === 'foreign'), undefined);
  runtime.click(runtime.find(n => n.props?.['data-task-proposal-approve'] === 'p_1'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantTaskDecide' && c.proposalId === 'p_1' && c.decision === 'approve'), 'single approve RPC sent');
  assert.equal(calls.find(c => c.action === 'assistantTaskDecide').boardId, boardObj.id);
  await settleUntil(runtime, () => committedBoards.includes('b-novel'), 'live task commit triggers board refresh callback');

  taskState.status = 'running';
  await settleUntil(runtime, () => { const b = runtime.find(n => n.props?.['data-assistant-stop-tasks'] === 'true'); return b && !b.props.disabled; }, 'stop button enabled after poll');
  runtime.click(runtime.find(n => n.props?.['data-assistant-stop-tasks'] === 'true'));
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantStopTasks'), 'stop tasks RPC sent');

  const approve = () => runtime.find(n => n.props?.['data-assistant-approve-all'] === 'true');
  const toggle = () => runtime.click(runtime.find(n => n.props?.['data-todo-box-toggle'] === 'true'));
  const proposalIds = ['p_2', 'p_3', 'p_4', 'p_5', 'p_6', 'p_7'];
  taskState.status = 'awaiting_review'; taskState.pendingProposals = 7;
  taskState.pendingItems = proposalIds.map(proposalId => ({ proposalId, status: 'pending', summary: proposalId, baseRevision: 9 }));
  runtime.update(runtime.h(Drawer, props));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-task-proposal-id'] === 'p_7'), 'all six proposals rendered');
  assert.equal(approve().props.disabled, true, 'partial list cannot be approved');
  assert.match(runtime.text(), /待审列表不完整/);
  taskState.pendingProposals = proposalIds.length;
  await settleUntil(runtime, () => runtime.text().includes('请单独批准其中一项'), 'choice required for competing proposals');
  assert.equal(approve().props.disabled, true);
  assert.equal(runtime.find(n => n.props?.['data-task-proposal-approve'] === 'p_2').props.disabled, false);
  for (const item of taskState.pendingItems.slice(1)) item.baseRevision = 8;
  await settleUntil(runtime, () => !approve().props.disabled, 'complete list can be approved');
  assert.match(runtime.text(), /将落表 1 项，关闭 5 项失效提案/);
  toggle();
  await settleUntil(runtime, () => approve().props.disabled, 'hidden proposals cannot be approved');
  toggle();
  await settleUntil(runtime, () => !approve().props.disabled, 'reopened');
  assert.equal(runtime.textOf(approve()), '批准本台所示提案');
  runtime.click(approve());
  const batch = () => calls.find(c => c.action === 'assistantTaskDecide' && c.batches);
  await settleUntil(runtime, batch, 'batch RPC sent');
  assert.equal(batch().decision, 'approve');
  assert.equal(batch().boardId, boardObj.id);
  assert.equal(batch().expectedRevision, boardObj.revision);
  assert.deepEqual(batch().batches, [{ taskId: taskState.taskId, proposalIds }]);
  assert.equal('allPending' in batch(), false);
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


test('pure history helpers and buildSwitchableSessions dedupe, filter archived/subagent/stale and prioritize board history', () => {
  let m = withSessionInHistory({}, 'b1', 's1');
  m = withSessionInHistory(m, 'b1', 's2');
  m = withSessionInHistory(m, 'b1', 's1');
  assert.deepEqual(m.b1, ['s1', 's2'], 'most recent first and deduped');
  m = withSessionInHistory(m, 'b1', 's3', 2);
  assert.deepEqual(m.b1, ['s3', 's1'], 'capped at max');

  const byId = {
    s1: { id: 's1', title: '鲸鱼助手 · A', displayTitle: '鲸鱼助手 · A', updatedAt: 100, blank: false },
    s2: { id: 's2', title: '鲸鱼助手 · A', displayTitle: '鲸鱼助手 · A', updatedAt: 200, blank: false },
    s3: { id: 's3', title: '鲸鱼助手 · A', displayTitle: '鲸鱼助手 · A', updatedAt: 150, blank: false },
    sub: { id: 'sub', title: '鲸鱼助手 · sub', displayTitle: 'sub', parentId: 's1', origin: 'subagent', updatedAt: 300 },
    other: { id: 'other', title: '普通聊天', displayTitle: '普通聊天', updatedAt: 999 },
    arch: { id: 'arch', title: '鲸鱼助手 · 归档', displayTitle: '鲸鱼助手 · 归档', updatedAt: 400 },
  };
  const list = buildSwitchableSessions({
    historyIds: ['s1', 'stale-missing', 'arch'], currentSessionId: 's2',
    sessionsSnapshot: { ids: Object.keys(byId), byId }, archivedIds: ['arch'],
  });
  const ids = list.map(x => x.sessionId);
  assert.deepEqual(ids.slice(0, 2), ['s1', 's2'], 'board history first, then other whale sessions by recency');
  assert.ok(!ids.includes('sub'), 'subagent sessions excluded');
  assert.ok(!ids.includes('other'), 'unrelated non-whale sessions excluded');
  assert.ok(!ids.includes('arch'), 'archived sessions excluded');
  assert.ok(!ids.includes('stale-missing'), 'stale missing history ids excluded');
  assert.equal(list.find(x => x.sessionId === 's2').active, true);
});

test('drawer session switcher lists board history, New Chat preserves old session in switcher, and user can switch back and forth', async t => {
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const bridge = makeHostBridge(runtime);
  const sessionRows = {
    'hs-orig': { id: 'hs-orig', title: '鲸鱼助手 · 长篇小说', displayTitle: '鲸鱼助手 · 长篇小说', updatedAt: 1000, blank: false },
  };
  bridge.sessions.list = { getSnapshot: () => ({ ids: Object.keys(sessionRows), byId: sessionRows }), subscribe: () => () => {} };
  bridge.workspaces = { list: { getSnapshot: () => ({ archivedSessionIds: [] }), subscribe: () => () => {} } };

  const storage = fakeStorage();
  writeSavedHostSessions(storage, { 'b-novel': 'hs-orig' });
  let counter = 0;
  const { api, calls } = mockApi(req => {
    if (req.action === 'assistantOpen') {
      const sid = req.sessionId ?? ('hs-new-' + (++counter));
      sessionRows[sid] = { id: sid, title: '鲸鱼助手 · 长篇小说', displayTitle: '鲸鱼助手 · 长篇小说', updatedAt: 1000 + counter, blank: false };
      return { sessionId: sid, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId };
    }
    if (req.action === 'assistantGet') {
      const row = sessionRows[req.sessionId] ?? { updatedAt: 0 };
      return { sessionId: req.sessionId, hostSession: true, status: 'bound', seq: 1, cards: [], boardId: req.boardId, approvalMode: 'manual' };
    }
    throw new Error('unexpected ' + req.action);
  });
  const Drawer = createAssistantDrawer(runtime.React, controls(runtime.React), { pollMs: 500, storage });
  runtime.mount(runtime.h(Drawer, { api, board: boardObj, selected: {}, locale: 'zh', open: true, onOpenChange() {}, onBoardCommitted() {}, hostBridge: bridge }));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'] === 'hs-orig', 'initial orig session bound');

  // Click New Chat -> hs-new-1 created and bound; old session hs-orig stays in history.
  runtime.click(runtime.find(n => n.props?.['data-assistant-new-chat'] === 'true'));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'] === 'hs-new-1', 'new chat switched to hs-new-1');
  assert.equal(bridge.refs.get('hs-orig').releasedCount, 1, 'the previous session reference was released');
  assert.ok((readSessionHistory(storage)['b-novel'] ?? []).includes('hs-orig'), 'old session recorded in history after New Chat');

  // Open switcher and switch back to hs-orig.
  runtime.click(runtime.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true'));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-switch-to'] === 'hs-orig')), 'switcher lists previous hs-orig session');
  assert.ok(runtime.find(n => n.props?.['data-assistant-switch-to'] === 'hs-new-1'), 'switcher also lists current hs-new-1');
  assert.equal(runtime.inputs().length, 0, 'switcher uses buttons only, zero input/select/textarea');

  runtime.click(runtime.find(n => n.props?.['data-assistant-switch-to'] === 'hs-orig'));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'] === 'hs-orig', 'switched back to hs-orig');
  assert.equal(readSavedHostSessions(storage)['b-novel'], 'hs-orig', 'localStorage pointer updated to switched session hs-orig');
  assert.ok(calls.some(c => c.action === 'assistantOpen' && c.sessionId === 'hs-orig'), 'switch called assistantOpen with target sessionId');

  // Switch forward to hs-new-1 again -> proves switching back is repeatable.
  runtime.click(runtime.find(n => n.props?.['data-assistant-session-switcher-toggle'] === 'true'));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-switch-to'] === 'hs-new-1')), 'switcher reopened');
  runtime.click(runtime.find(n => n.props?.['data-assistant-switch-to'] === 'hs-new-1'));
  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-drawer'] === 'true')?.props['data-host-session-id'] === 'hs-new-1', 'switched forward to hs-new-1 again');
  assert.equal(readSavedHostSessions(storage)['b-novel'], 'hs-new-1');
});


test('数据卡内联预览直接显示 before→after 且不发 assistantCardDetail，点查看详情才请求完整 detailOps', async t => {
  const editCard = {
    cardId: 'c-inline-edit', kind: 'data', boardId: boardObj.id, boardName: boardObj.name, baseRevision: 9,
    title: '更新合同风险等级', summary: '调整风险与备注', status: 'pending', createdAt: 100, hasRemove: false, opsCount: 3,
    ops: [
      { op: 'edit', table: 't', tableLabel: '合同', id: 'r1', rowLabel: 'C-1001', changes: [
        { field: 'risk', fieldLabel: '风险等级', beforePreview: '低', afterPreview: '中', afterChars: 1 },
        { field: 'note', fieldLabel: '备注', beforePreview: '无', afterPreview: '补充说明', afterChars: 4 },
      ] },
      { op: 'edit', table: 't', tableLabel: '合同', id: 'r2', rowLabel: 'C-1002', changes: [
        { field: 'owner', fieldLabel: '负责人', beforePreview: '张三', afterPreview: '李四', afterChars: 2 },
        { field: 'term', fieldLabel: '账期', beforePreview: '30天', afterPreview: '45天', afterChars: 3 },
      ] },
      { op: 'edit', table: 't', tableLabel: '合同', id: 'r3', rowLabel: 'C-1003', changes: [
        { field: 'sign', fieldLabel: '签署方', beforePreview: '甲', afterPreview: '乙', afterChars: 1 },
      ] },
    ],
  };
  const addCard = {
    cardId: 'c-inline-add', kind: 'data', boardId: boardObj.id, boardName: boardObj.name, baseRevision: 9,
    title: '新增条款', summary: '补一条条款', status: 'pending', createdAt: 99, hasRemove: false, opsCount: 1,
    ops: [{ op: 'add', table: 't', tableLabel: '合同', id: 'r4', rowLabel: 'C-1004',
      fields: [{ key: 'title', label: '标题', afterPreview: '补充担保协议', afterChars: 6 }] }],
  };
  const removeCard = {
    cardId: 'c-inline-remove', kind: 'data', boardId: boardObj.id, boardName: boardObj.name, baseRevision: 9,
    title: '清理草稿行', summary: '删除失效草稿', status: 'pending', createdAt: 98, hasRemove: true, opsCount: 1,
    ops: [{ op: 'remove', table: 't', tableLabel: '合同', id: 'r9', rowLabel: 'C-1009' }],
  };
  const cards = [editCard, addCard, removeCard];
  const { runtime, calls } = mountSavedSession(t, req => {
    if (req.action === 'assistantCardDetail') {
      return { sessionId: req.sessionId, card: { ...editCard, detailOps: [{ op: 'edit', tableLabel: '合同', rowLabel: 'C-1001',
        changes: [{ key: 'risk', fieldLabel: '风险等级', before: '低', after: '中' }] }] } };
    }
    return { sessionId: req.sessionId ?? 'hs-saved', boardId: boardObj.id, status: 'bound', seq: 2, approvalMode: 'manual', cards };
  });

  await settleUntil(runtime, () => runtime.find(n => n.props?.['data-assistant-card'] === 'c-inline-edit'), 'data card rendered');

  const editNode = runtime.find(n => n.props?.['data-assistant-card'] === 'c-inline-edit');
  // Locate each card's own inline preview block.
  const inlineOf = cardNode => (function findInline(n) {
    if (!n || typeof n !== 'object') return null;
    if (n.props?.['data-inline-ops'] === 'true') return n;
    for (const ch of n.children || []) { const hit = findInline(ch); if (hit) return hit; }
    return null;
  })(cardNode);

  const editInline = inlineOf(editNode);
  assert.ok(editInline, 'edit card has inline ops block');
  const editText = runtime.textOf(editInline);
  assert.match(editText, /风险等级: 低 → 中/);
  assert.match(editText, /备注: 无 → 补充说明/);
  assert.match(editText, /负责人: 张三 → 李四/);
  assert.doesNotMatch(editText, /第四项|账期: 30天|C-1003/, 'at most 3 field lines from first 2 ops shown');
  assert.match(editText, /还有 2 项未展开，点「查看详情」核对/);

  const afterSpans = (function collect(n, out = []) {
    if (!n || typeof n !== 'object') return out;
    if (n.props?.className === 'wsc-asst-inline-after') out.push(n);
    (n.children || []).forEach(ch => collect(ch, out));
    return out;
  })(editInline);
  assert.equal(runtime.textOf(afterSpans[0]), '中', 'new value rendered in its own highlighted span');

  const wholeCardText = runtime.textOf(editNode);
  assert.ok(wholeCardText.indexOf('调整风险与备注') < wholeCardText.indexOf('风险等级: 低 → 中'), 'inline ops sit below summary');
  assert.ok(wholeCardText.indexOf('风险等级: 低 → 中') < wholeCardText.indexOf('查看详情'), 'inline ops sit above 查看详情 button');

  const addInline = inlineOf(runtime.find(n => n.props?.['data-assistant-card'] === 'c-inline-add'));
  assert.ok(addInline);
  assert.match(runtime.textOf(addInline), /标题: /);
  assert.equal(runtime.textOf(afterSpansOf(addInline)[0]), '补充担保协议');
  assert.doesNotMatch(runtime.textOf(addInline), /未展开/);

  const removeInline = inlineOf(runtime.find(n => n.props?.['data-assistant-card'] === 'c-inline-remove'));
  assert.ok(removeInline);
  assert.ok(removeTextHasFlag(removeInline, runtime), 'remove preview uses wsc-flag');
  assert.match(runtime.textOf(removeInline), /删除 · 合同 · C-1009/);

  assert.equal(calls.filter(c => c.action === 'assistantCardDetail').length, 0, 'inline preview never triggers assistantCardDetail RPC');
  assert.equal(runtime.find(n => n.props?.['data-detail-ops'] === 'true'), undefined, 'full detailOps not mounted before expanding');

  const detailBtn = (function findDetailBtn(n) {
    if (!n || typeof n !== 'object') return null;
    if (n.type === 'button' && typeof n.props?.['aria-expanded'] === 'boolean') return n;
    for (const ch of n.children || []) { const hit = findDetailBtn(ch); if (hit) return hit; }
    return null;
  })(editNode);
  assert.ok(detailBtn);
  runtime.click(detailBtn);
  await settleUntil(runtime, () => calls.some(c => c.action === 'assistantCardDetail' && c.cardId === 'c-inline-edit'), 'detail RPC sent on expand');
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-detail-ops'] === 'true')), 'detailOps block rendered');
  assert.equal(calls.filter(c => c.action === 'assistantCardDetail').length, 1, 'exactly one detail request issued');
  assert.match(runtime.text(), /低\s+→\s+中/);
});

function afterSpansOf(node) {
  const out = [];
  (function collect(n) {
    if (!n || typeof n !== 'object') return;
    if (n.props?.className === 'wsc-asst-inline-after') out.push(n);
    (n.children || []).forEach(collect);
  })(node);
  return out;
}

function removeTextHasFlag(node, runtime) {
  const stack = [node];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (typeof cur.props?.className === 'string' && cur.props.className.split(/\s+/).includes('wsc-flag') && runtime.textOf(cur).includes('删除')) return true;
    stack.push(...(cur.children || []));
  }
  return false;
}

function styleNodeOf(runtime) {
  const drawer = runtime.find(n => n.props?.['data-assistant-drawer'] === 'true');
  return (drawer.children || []).find(ch => ch?.type === 'style');
}

test('审批档显示「全自动」与当前档完整后果句（不截断），分组标签与可见上下文胶囊条清晰分家', async t => {
  assert.equal(assistantLocales.zh.Approval_all, '全自动');
  assert.equal(assistantLocales.en.Approval_all, 'All auto');
  assert.equal(assistantLocales.zh.ApprovalHint_manual, '每次改表、改台都先展示变更并等你亲手确认');
  assert.equal(assistantLocales.zh.ApprovalHint_data, '普通改表自动写入；删行、改台仍需你确认');
  assert.equal(assistantLocales.zh.ApprovalHint_all, '改表、改台自动写入；删行、删字段仍须手动确认');

  let mode = 'manual';
  const card = {
    cardId: 'c-appr', kind: 'data', boardId: boardObj.id, baseRevision: 9, title: '改表卡', status: 'pending', createdAt: 1, ops: [],
  };
  const task = {
    taskId: 'task-appr', boardId: boardObj.id, templateKey: 'gen_ideas', title: '任务1', status: 'awaiting_review',
    pendingProposals: 1, pendingItems: [{ proposalId: 'pa_1', status: 'pending', summary: '提案1', baseRevision: 9, creates: 1, updates: 0, tables: ['t'], previews: [] }],
  };
  const { runtime, update } = mountSavedSession(t, req => {
    if (req.action === 'assistantSetApproval') mode = req.mode;
    return {
      sessionId: req.sessionId ?? 'hs-saved', boardId: boardObj.id, status: 'bound', seq: 2, approvalMode: mode,
      cards: [card], trackedTasks: [task], canStopTasks: false,
    };
  });
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-approval-mode'] === 'all')), 'approval bar rendered');

  const bar = () => runtime.find(n => n.props?.['data-assistant-approval-bar'] === 'true');
  const hintText = () => {
    const found = runtime.find(n => n.props?.className === 'wsc-asst-hint-text');
    assert.ok(found, 'hint text node rendered');
    return found;
  };
  const hints = {
    manual: '每次改表、改台都先展示变更并等你亲手确认',
    data: '普通改表自动写入；删行、改台仍需你确认',
    all: '改表、改台自动写入；删行、删字段仍须手动确认',
  };
  const labels = ['手动', '数据自动', '全自动'];
  ['manual', 'data', 'all'].forEach((m, i) => {
    const b = runtime.find(n => n.props?.['data-assistant-approval-mode'] === m);
    assert.equal(runtime.textOf(b), labels[i]);
    assert.equal(b.props.title, hints[m], `title keeps full ApprovalHint_${m}`);
  });
  assert.ok(runtime.find(n => n.props?.className === 'wsc-asst-seg'), 'segmented container wraps mode buttons');
  const scopeLabel = runtime.find(n => n.props?.className === 'wsc-asst-scope');
  assert.equal(scopeLabel.props['data-label'], '确认卡');
  assert.equal(runtime.textOf(scopeLabel), '', 'visual scope label uses CSS ::before so textOf stays clean');
  assert.equal(runtime.textOf(bar()), '手动数据自动全自动' + hints.manual);
  assert.equal(runtime.textOf(hintText()), hints.manual);
  assert.notEqual(hintText().props.style?.whiteSpace, 'nowrap', 'no inline nowrap on consequence sentence');
  assert.notEqual(hintText().props.style?.overflow, 'hidden');
  assert.match(runtime.textOf(styleNodeOf(runtime)), /\.wsc-asst-hint-text\{[^}]*white-space:normal/, 'CSS allows hint sentence to wrap');

  for (const m of ['data', 'all']) {
    runtime.click(runtime.find(n => n.props?.['data-assistant-approval-mode'] === m));
    await settleUntil(runtime, () => mode === m && runtime.find(n => n.props?.['data-assistant-approval-mode'] === m)?.props['aria-pressed'] === true, `mode ${m} selected`);
    assert.equal(runtime.textOf(hintText()), hints[m], 'dynamic consequence sentence follows mode');
    assert.ok(runtime.textOf(bar()).includes(hints[m]));
  }

  const cardsGroup = runtime.find(n => n.props?.['data-assistant-cards'] === 'true');
  const tasksGroup = runtime.find(n => n.props?.['data-assistant-tasks'] === 'true');
  assert.match(runtime.textOf(cardsGroup), /助手确认卡 · 1/);
  assert.match(runtime.textOf(tasksGroup), /受控任务提案 · 1/);
  assert.match(runtime.text(), /工作台待办 · 2/);

  update({ selected: { t: ['r1', 'r2'] } });
  await runtime.settle(3);
  const ctx = runtime.find(n => n.props?.['data-assistant-context'] === 'true');
  assert.ok(ctx);
  assert.equal(ctx.props.className, 'wsc-asst-ctx');
  assert.equal(runtime.textOf(ctx), '当前关联: 长篇小说工作台 · v9 · 已选中 2 行', 'context capsule keeps exact contextText content');

  const cssText = runtime.textOf(styleNodeOf(runtime));
  assert.doesNotMatch(cssText, /\.wsc-asst-ctx\{[^}]*opacity:0/, 'context bar no longer visually hidden');
  assert.match(cssText, /\.wsc-asst-ctx\{display:block/, 'context bar styled as visible block capsule');

  const footNotice = runtime.find(n => n.props?.className === 'wsc-asst-notice' && n.props?.title === assistantLocales.zh.MemNote);
  assert.ok(footNotice, 'full MemNote kept in footer text node and title');
  assert.equal(footNotice.props.style.whiteSpace, 'normal');
  assert.equal(footNotice.props.style.overflow, 'visible');
  assert.ok(runtime.text().includes(assistantLocales.zh.MemNote));
});


test('待办两组可独立折叠且收起时子项保留在树中，内联 diff 使用正常文本流', async t => {
  const card = {
    cardId: 'c-g1', kind: 'data', boardId: boardObj.id, baseRevision: 9, title: '数据卡', status: 'pending', createdAt: 1, opsCount: 1,
    ops: [{ op: 'edit', table: 't', tableLabel: '表', id: 'r1', rowLabel: '第一行', changes: [{ field: 'k', fieldLabel: '键', beforePreview: '甲', afterPreview: '乙' }] }],
  };
  const task = {
    taskId: 'task-g1', boardId: boardObj.id, templateKey: 'gen', title: '复核任务', status: 'awaiting_review',
    pendingProposals: 1, pendingItems: [{ proposalId: 'p-g1', status: 'pending', summary: '把甲改成乙', baseRevision: 9, creates: 0, updates: 1, tables: ['表'], previews: [] }],
  };
  const { runtime } = mountSavedSession(t, req => ({
    sessionId: req.sessionId ?? 'hs-saved', boardId: boardObj.id, status: 'bound', seq: 2, approvalMode: 'manual',
    cards: [card], trackedTasks: [task], canStopTasks: false,
  }));
  await settleUntil(runtime, () => Boolean(runtime.find(n => n.props?.['data-assistant-tasks'] === 'true')), 'two groups mounted');
  const cardsGroup = () => runtime.find(n => n.props?.['data-assistant-cards'] === 'true');
  const tasksGroup = () => runtime.find(n => n.props?.['data-assistant-tasks'] === 'true');
  assert.equal(cardsGroup().type, 'details');
  assert.equal(cardsGroup().props.open, true);
  assert.equal(tasksGroup().type, 'details');
  assert.equal(tasksGroup().props.open, true);

  cardsGroup().props.onToggle({ currentTarget: { open: false } });
  await runtime.settle(2);
  assert.equal(cardsGroup().props.open, false, 'card group collapses via toggle');
  assert.ok(runtime.find(n => n.props?.['data-task-proposal-id'] === 'p-g1'), 'task proposal stays mounted while card group closed');

  tasksGroup().props.onToggle({ currentTarget: { open: false } });
  await runtime.settle(2);
  assert.equal(tasksGroup().props.open, false, 'task group collapses independently');
  assert.equal(cardsGroup().props.open, false, 'task toggle does not reopen card group');

  const cssText = runtime.textOf(styleNodeOf(runtime));
  assert.match(cssText, /\.wsc-asst-inline-item\{display:block/, 'inline field line uses normal text flow so spaces render');
  assert.match(cssText, /scrollbar-color:/, 'scrollable group body has visible scrollbar thumb');
});


test('默认对话视图不被待办遮挡，切到待办整幅展示且会话保持挂载不重开会话', async t => {
  const card = {
    cardId: 'c-view', kind: 'data', boardId: boardObj.id, baseRevision: 9, title: '改表卡', status: 'pending', createdAt: 1, opsCount: 1,
    ops: [{ op: 'edit', table: 't', tableLabel: '表', id: 'r1', rowLabel: '行1', changes: [{ field: 'k', fieldLabel: '键', beforePreview: '旧', afterPreview: '新' }] }],
  };
  const { runtime, calls, bridge } = mountSavedSession(t, req => ({
    sessionId: req.sessionId ?? 'hs-saved', boardId: boardObj.id, status: 'bound', seq: 3, approvalMode: 'manual',
    cards: [card], trackedTasks: [], canStopTasks: false,
  }));
  await settleUntil(runtime, () => runtime.all(n => n.props?.['data-fake-session-provider']).length === 1, 'embedded session provider mounted');

  const tabBtn = view => runtime.find(n => n.props?.['data-assistant-view'] === view);
  const todoBox = () => runtime.find(n => n.props?.['data-assistant-todo-panel'] === 'true');
  const conv = () => runtime.find(n => n.props?.['data-assistant-host-conversation'] === 'true');
  const providerIds = () => runtime.all(n => n.props?.['data-fake-session-provider']).map(n => n.props['data-fake-session-provider']);
  const providerCount = () => providerIds().length;
  const openCalls = () => calls.filter(c => c.action === 'assistantOpen').length;

  assert.equal(tabBtn('chat').props['aria-pressed'], true, 'chat tab active by default');
  assert.equal(tabBtn('todo').props['aria-pressed'], false);
  assert.match(runtime.textOf(tabBtn('todo')), /待办1/, 'todo tab carries pending count badge');
  assert.equal(todoBox().props.style?.display, 'none', 'todo box takes zero layout height in chat view');
  assert.notEqual(conv().props.style?.display, 'none', 'conversation visible in chat view');
  assert.equal(providerCount(), 1, 'embedded session provider mounted in chat view');

  const openBeforeSwitch = openCalls();
  runtime.click(tabBtn('todo'));
  await runtime.settle(2);
  assert.equal(tabBtn('todo').props['aria-pressed'], true);
  assert.equal(todoBox().props.style?.display, 'flex', 'todo view takes full remaining flex space');
  assert.equal(conv().props.style?.display, 'none', 'conversation hidden via CSS in todo view');
  assert.equal(providerCount(), 1, 'session provider stays mounted (not unmounted) in todo view');
  assert.ok(runtime.find(n => n.props?.['data-assistant-card'] === 'c-view'), 'cards rendered in todo view');

  runtime.click(tabBtn('chat'));
  await runtime.settle(2);
  assert.equal(todoBox().props.style?.display, 'none');
  assert.notEqual(conv().props.style?.display, 'none');
  assert.equal(providerCount(), 1, 'same provider still mounted after round trip');
  assert.equal(openCalls(), openBeforeSwitch, 'view switches never issue extra assistantOpen calls');

  // If user collapsed todo body via legacy toggle, selecting todo view restores body visibility.
  runtime.click(runtime.find(n => n.props?.['data-todo-box-toggle'] === 'true'));
  await runtime.settle(2);
  assert.equal(runtime.find(n => n.props?.['data-assistant-cards'] === 'true'), undefined, 'legacy toggle collapses body');
  runtime.click(tabBtn('todo'));
  await runtime.settle(2);
  assert.ok(runtime.find(n => n.props?.['data-assistant-cards'] === 'true'), 'selecting todo view restores collapsed body');
});
