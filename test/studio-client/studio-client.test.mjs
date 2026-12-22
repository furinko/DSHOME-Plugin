import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudio, disposeStudio, studioZh, studioEn } from '../../src/dshome/platform/studio/client/index.mjs';
import { createStudioSession, studioSession, isDirty } from '../../src/dshome/platform/studio/client/session.mjs';
import { preflightStage } from '../../src/dshome/platform/studio/client/locale.mjs';
import { definitionChanges, measure, request, review, suggestFolder } from '../../src/dshome/platform/studio/client/forms.mjs';
import { emptyDefinition } from '../../src/dshome/platform/studio/editor/index.mjs';
import { applyAction, evaluate } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createController } from '../../src/dshome/platform/studio/host/controller.mjs';
import { editData } from '../../src/dshome/platform/studio/store/model.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { AGENT_STAGES } from '../../src/dshome/platform/studio/agent/stages.mjs';

const definition = emptyDefinition('zh');
const table = definition.tables[0].key, field = definition.tables[0].fields[0].key;
const data = { [table]: [{ _id: 'A', [field]: 'test' }] };
const draft = { definition, data };
const board = { ...draft, base: data, name: definition.name, id: 'alice', revision: 1, project: '区 1' };
const edit = value => ({ type: 'edit', table, id: 'A', field, value });
const job = (status, revision = 1) => ({ status, jobId: 'job1', revision, events: [], ...(status === 'ready' && { draft }) });
const model = { provider: 'fixture', model: 'test' };
const start = { action: 'start', ...model, prompt: 'make', consent: true };
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(t, handlers = {}, options = {}) {
  const calls = [], dirty = [];
  let interrupt;
  const api = {
    setDirty: (_, value) => dirty.push(value), subscribe: fn => { interrupt = fn; },
    async studio(input, signal) {
      const r = parse(input);
      calls.push(r);
      if (handlers[r.action]) return handlers[r.action](r, signal);
      if (r.action === 'list') return { boards: [board] };
      if (r.action === 'stop') return job('stopped');
      if (r.action === 'get') return { ...board, id: r.id };
      if (r.action === 'confirm') return board;
      throw Error(`Unexpected request: ${JSON.stringify(r)}`);
    },
  };
  const session = createStudioSession(api, { newId: () => 'request-1', ...options });
  t.after(() => session.dispose());
  return { session, calls, dirty, interrupt: () => interrupt() };
}

test('studio loads against real components and provides matching locale keys', () => {
  assert.equal(typeof createStudio, 'function');
  assert.deepEqual(Object.keys(studioEn), Object.keys(studioZh));
  assert.ok(Object.keys(studioZh).length >= 120);
  const api = {};
  const one = studioSession(api);
  assert.equal(one, studioSession(api));
  disposeStudio(api);
  assert.notEqual(one, studioSession(api));
  disposeStudio(api);
});
test('preflight is optional, sends only the model route and source flag and cannot launch jobs', async t => {
  const waiting = Promise.withResolvers();
  const { session, calls } = setup(t, { preflight: () => waiting.promise, start: () => job('question') });
  const tab = session.open('create', { prompt: 'private', project: 'private label' });
  const checking = { ...model, root: 'D:\\private', prompt: 'private', token: 'never send' };
  await tab.preflight(); assert.deepEqual(calls, []);
  tab.set({ checking }); assert.deepEqual(calls, []);
  const pending = tab.preflight();
  await tab.preflight(); await tab.run(request(tab.read()));
  assert.equal(tab.read().busy, 'preflight');
  assert.deepEqual(calls, [{ action: 'preflight', ...model, withSource: true }]);
  waiting.resolve({ ok: true }); await pending;
  assert.equal(tab.read().readiness?.ok, true); assert.equal(tab.read().job, null);
  assert.equal(calls.length, 1);
  tab.clearPreflight(); assert.equal(tab.read().readiness, null);
  tab.set({ checking: { ...model, prompt: 'no source' } });
  await tab.preflight(); assert.equal(calls.at(-1).withSource, false);
  tab.clearPreflight(); await tab.run(start); assert.equal(calls.at(-1).action, 'start');
});
test('preflight diagnostics are restricted to explicit stage labels in both languages', () => {
  for (const key of ['ROUTE', 'CHECK', 'BUSY', 'CANCELLED', 'TIMEOUT', 'INPUT']) {
    const stage = `WH-H-${key}`;
    assert.equal(preflightStage({ publicMessage: `[${stage}] reason` }), stage);
    assert.ok(studioZh['studio' + stage] && studioEn['studio' + stage]);
  }
  for (const [stage, text] of Object.entries(AGENT_STAGES)) {
    assert.equal(preflightStage(Error(`reason [${stage}]`)), stage);
    assert.equal(studioZh['studio' + stage], text);
    assert.ok(studioEn['studio' + stage]);
  }
  assert.equal(preflightStage(Error('[WH-H-UNKNOWN] private')), null);
  assert.equal(preflightStage(Error('private [WH-A-TOKEN]')), null);
});
test('client and Host preflight agree without creating a job or disclosing the description', async t => {
  const probes = [];
  const host = createController({ store: { close() {} }, hasProvider: provider => provider === model.provider,
    preflight({ signal, ...info }) { probes.push(info); return { ok: true }; } });
  const session = createStudioSession({ studio: host.run });
  t.after(async () => { session.dispose(); await host.dispose(); });
  const tab = session.open('create');
  tab.set({ checking: { ...model, provider: 'unavailable', prompt: 'private' } });
  await tab.preflight(); assert.deepEqual(tab.read().readiness, { ok: false, stage: 'WH-H-ROUTE' });
  tab.set({ checking: { ...model, root: 'D:\\private', prompt: 'do not send' } });
  assert.equal(tab.read().readiness, null);
  await tab.preflight(); assert.deepEqual(probes, [{ ...model, withSource: true }]);
  assert.deepEqual(tab.read().readiness, { ok: true }); assert.equal(tab.read().job, null);
});
test('scope changes abort preflight; late successes cannot replace failures or expose raw provider messages', async t => {
  const waiting = Promise.withResolvers();
  let first;
  const { session } = setup(t, { preflight: (r, signal) => {
    if (!first) { first = signal; return waiting.promise; }
    throw Object.assign(Error('private provider error'), { code: 'UNAVAILABLE' });
  } });
  const tab = session.open('create');
  tab.set({ checking: { ...model, prompt: 'first' } });
  const pending = tab.preflight();
  tab.set({ checking: false });
  assert.equal(first.aborted, true); assert.equal(tab.read().busy, '');
  tab.set({ checking: { ...model, model: 'other', prompt: 'second' } });
  await tab.preflight();
  const result = tab.read().readiness;
  assert.equal(result.ok, false); assert.doesNotMatch(JSON.stringify(result), /private/);
  waiting.resolve({ ok: true }); await pending;
  assert.equal(tab.read().readiness, result);
  tab.set({ checking: false }); assert.equal(tab.read().readiness, null);
});
test('embedded path is local; review and an explicit grant are separate from model input', () => {
  const root = 'E:\\示例 根\\项目(甲)', prompt = '做一个数值工作台' + root + '，对比成本';
  assert.equal(suggestFolder(prompt), root);
  assert.equal(suggestFolder('读取 “' + root + '” 的配置'), root);
  assert.equal(suggestFolder('不用项目文件'), '');
  const form = { prompt, root, project: '测试', model };
  const t = x => x;
  const checking = review(form, t);
  assert.equal(checking.prompt, '做一个数值工作台ProjectAlias，对比成本');
  assert.equal(checking.consent, undefined);
  assert.throws(() => request({ page: 'create', form }), /Consent/);
  assert.deepEqual(parse(request({ page: 'create', form, checking })), { action: 'start', project: '测试', ...checking, consent: true });
  assert.throws(() => review({ ...form, prompt: prompt + ' 和 D:\\秘密' }, t), /OtherPath/);
  assert.throws(() => review({ ...form, root: 'relative/folder' }, t), /BadRoot/);
  assert.throws(() => review({ ...form, root: '' }, t), /OtherPath/);
  const noRoot = review({ ...form, root: '', prompt: '做一个录入表' }, t);
  assert.ok(!('root' in noRoot));
});
test('manual revisions never overwrite rows; compose keeps whole definitions unless subset selected', () => {
  const form = { ...draft, project: 'p' };
  assert.deepEqual(parse(request({ page: 'manual', form, board })), { action: 'manual', id: board.id, expectedRevision: board.revision, definition });
  assert.deepEqual(parse(request({ page: 'manual', form })), { action: 'manual', project: 'p', definition, data });
  const part = { id: 'A', revision: 1, keys: ['x'], views: [{ key: 'x' }] };
  const select = () => parse(request({ page: 'compose', form: { ...form, name: 'copy', parts: [part] } })).selections[0];
  assert.deepEqual(select(), { id: 'A', revision: 1 });
  part.views.push({ key: 'y' });
  assert.deepEqual(select().keys, ['x']);
  assert.equal(measure(draft).records, 1);
  const changed = structuredClone(definition); changed.tables[0].fields = [];
  assert.equal(definitionChanges(definition, changed)[0].kind, 'remove');
});
test('external navigation deduplicates remounts; split panes retain independent work and focus', async t => {
  const { session, calls, dirty } = setup(t);
  const nav = { navigationKey: 1, initialMode: 'create' };
  session.navigate(nav); session.navigate(nav);
  const [first] = session.read().tabs;
  first.amend({ prompt: 'my unsaved draft' });
  const second = session.open('desk', { id: board.id });
  await tick();
  const change = edit('B');
  second.action(second.read().instance, change, applyAction(definition, data, {}, change));
  session.compare(first);
  assert.equal(session.read().beside, first.key);
  session.select(first);
  assert.equal(session.read().beside, second.key);
  assert.equal(session.open('desk', { id: board.id }), second);
  assert.deepEqual(calls.map(r => r.action), ['get']);
  assert.equal(first.read().form.prompt, 'my unsaved draft');
  assert.ok(isDirty(second.read()));
  second.close(); assert.equal(session.read().active, first.key);
  assert.equal(dirty.at(-1), true); first.close(); assert.equal(dirty.at(-1), false);
});
test('stop waits for the in-flight ticket, never claims success early and revokes it', async t => {
  const defer = Promise.withResolvers();
  const { session, calls } = setup(t, { start: () => defer.promise });
  const tab = session.open('create');
  const inFlight = tab.run(start); tab.stop();
  assert.equal(tab.read().busy, 'stopping'); assert.equal(tab.read().notice, '');
  defer.resolve(job('running')); await inFlight;
  assert.equal(tab.read().job, null);
  assert.deepEqual(calls.map(r => r.action), ['start', 'stop']);
});
test('poll can be retried; stop failure keeps a stable handle and prevents confirmation', async t => {
  let failed = true;
  const { session, calls } = setup(t, {
    start: () => job('running'), poll: () => { throw Error('gone'); },
    stop: () => { if (failed) throw Error('gone'); return job('stopped'); },
  });
  const tab = session.open('create'); await tab.run(start); await tab.poll();
  assert.equal(tab.read().stalled, true); await tab.stop();
  assert.equal(tab.read().stopFailed, true); assert.equal(tab.read().job.jobId, 'job1');
  failed = false; await tab.stop(); assert.equal(tab.read().job, null);
  assert.deepEqual(calls.map(r => r.action), ['start', 'poll', 'stop', 'stop']);
});
test('question → revision → trial edits do not leak to confirm; duplicate submit is blocked', async t => {
  const { session, calls } = setup(t, { start: () => job('running'), poll: () => job('question'), revise: () => job('ready', 2) });
  const tab = session.open('create'); await tab.run(start); await tab.poll(); await tab.revise('test');
  assert.deepEqual(calls.at(-1), { action: 'revise', jobId: 'job1', revision: 1, prompt: 'test' });
  const instance = tab.read().instance;
  tab.action(instance, edit('B'), { data: {} });
  tab.confirm(); assert.equal(calls.length, 3); tab.untrial();
  assert.throws(() => tab.action(instance, edit('B'), { data: {} }), /STALE/);
  await Promise.all([tab.confirm(), tab.confirm()]);
  assert.deepEqual(calls.filter(r => r.action === 'confirm'), [{ action: 'confirm', jobId: 'job1', revision: 2, confirm: true, requestId: 'request-1' }]);
  assert.equal(tab.read().page, 'desk'); assert.equal(tab.read().data, board.data);
});
test('all refresh conflicts require choices before submission', async t => {
  const { session, calls } = setup(t, { refresh: () => ({ ...job('ready'), refresh: { conflicts: [{ conflictId: 'x' }, { conflictId: 'y' }] } }) });
  const tab = session.open('desk', { id: board.id }); await tick();
  tab.begin('refresh', { root: 'D:\\test' }); await tab.run(request(tab.read()));
  tab.resolve('x', 'local'); await tab.confirm(); assert.equal(calls.length, 2);
  tab.resolve('y', 'source'); await tab.confirm();
  assert.deepEqual(calls.find(r => r.action === 'confirm').resolutions, { x: 'local', y: 'source' });
});
test('unknown writes require a receipt; reconnect does not replay, close, or overwrite', async t => {
  let verified = false;
  const { session, calls, interrupt } = setup(t, {
    manual: () => job('ready'), confirm: () => { throw Object.assign(Error('lost'), { code: 'UNCERTAIN' }); },
    receipt: () => ({ board: verified ? board : null }),
  });
  session.connect();
  const tab = session.open('manual', draft); await tab.run(request(tab.read())); await tab.confirm();
  interrupt(); tab.close(); assert.ok(session.read().tabs.includes(tab));
  await tab.verify(); assert.equal(tab.read().pending, 'request-1');
  await tab.confirm(); verified = true; await tab.verify();
  assert.equal(tab.read().pending, null); assert.equal(tab.read().board, board);
  assert.equal(calls.filter(r => r.action === 'confirm').length, 1);
});
test('long text is one undoable host edit, but no compression across command boundaries', async t => {
  const { session } = setup(t);
  const tab = session.open('desk', { id: board.id }); await tick();
  const id = tab.read().instance;
  for (let i = 0; i < 550; i++) tab.action(id, edit(String(i)), { data });
  assert.equal(tab.read().changes.length, 1);
  assert.equal(editData(board, tab.read().changes)[table][0][field], '549');
  for (let i = 0; i < 511; i++) tab.action(id, { type: 'run', key: 'A', id: 'A' }, { data });
  assert.throws(() => tab.action(id, edit('new'), { data }), /512/);
  assert.equal(tab.read().changes.length, 512);
});
test('upgrade flush is mandatory before requesting a Host draft; rejection or close cannot race through it', async t => {
  const { session, calls } = setup(t);
  const tab = session.open('upgrade', { boardId: 'b1' });
  await tab.run(request(tab.read()), () => { throw Error('blocked'); }); assert.equal(tab.read().issue.message, 'blocked');
  const delayed = Promise.withResolvers(); const waiting = tab.run(request(tab.read()), () => delayed.promise);
  tab.close(); delayed.resolve(); await waiting; assert.deepEqual(calls, []);
});
test('background heartbeat covers running, question and ready; expiry keeps draft and disables writes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let alive = true;
  const { session, calls } = setup(t, { start: () => job('running'), poll: () => job('question'), revise: () => job('ready', 2), renew: () => ({ alive }) });
  const tab = session.open('create'); await tab.run(start); session.select(null);
  const beat = async () => { t.mock.timers.tick(25000); await tick(); };
  await beat(); await tab.poll(); await beat(); await tab.revise('answer'); await beat();
  assert.equal(calls.filter(r => r.action === 'renew').length, 3);
  alive = false; await beat(); assert.equal(tab.read().expired, true); assert.equal(tab.read().job.draft, draft);
  await tab.confirm(); await tab.revise('new text'); await beat();
  assert.equal(calls.filter(r => r.action === 'renew').length, 4);
  assert.equal(calls.filter(r => r.action === 'confirm').length, 0);
  await tab.stop(); assert.equal(tab.read().stale, false);
});
test('manual draft → amend → confirm through actual Host jobs with no model or file access', async t => {
  let saved;
  const host = createController({ evaluate, store: {
    close() {}, run(r) {
      if (r.action === 'list') return [saved];
      assert.equal(r.action, 'create');
      saved = { ...board, ...r.draft, name: r.draft.definition.name };
      return saved;
    },
  } });
  const session = createStudioSession({ studio: host.run });
  t.after(async () => { session.dispose(); await host.dispose(); });
  const tab = session.open('manual', draft); await tab.run(request(tab.read()));
  assert.equal(tab.read().job?.status, 'ready');
  tab.editDraft(); tab.set({ amendment: { ...definition, tables: [] } });
  await tab.previewAmendment(); assert.equal(tab.read().job.revision, 1); assert.ok(tab.read().issue);
  tab.set({ amendment: { ...definition, name: '手工修改' } });
  await tab.previewAmendment(); assert.equal(tab.read().job.revision, 2); assert.equal(saved, undefined);
  await tab.confirm(); assert.equal(saved.name, '手工修改'); assert.deepEqual(saved.data, board.data);
});
test('scenario changes are version-local and all-or-nothing. Applying never saves automatically', async t => {
  const { session, calls } = setup(t);
  const tab = session.open('desk', { id: board.id }); await tick();
  const instance = tab.read().instance;
  tab.scenario(instance, { dirty: true }); tab.begin('manual'); assert.equal(tab.read().page, 'desk');
  assert.throws(() => tab.action(instance, edit('x'), { data }), /STALE/);
  tab.scenario(instance, { pending: true }); tab.close(); assert.ok(session.read().tabs.includes(tab));
  tab.scenario(instance, { dirty: false, pending: false });
  assert.throws(() => tab.applyScenario(instance, [edit('x'), { ...edit('y'), field: 'missing' }]));
  assert.deepEqual(tab.read().changes, []); assert.deepEqual(tab.read().data, data);
  tab.applyScenario(instance, [edit('y')]); assert.equal(tab.read().data[table][0][field], 'y');
  assert.deepEqual(calls.map(c => c.action), ['get']);
  tab.reset(); tab.scenario(instance, { dirty: true }); assert.equal(tab.read().scenario, null);
});
test('manual binding requires separate consent per read, scoped board and fresh tab; no model is invoked', async t => {
  const { session, calls } = setup(t, { inspectBinding: () => ({ sheets: [] }), bind: () => job('ready') });
  const tab = session.open('desk', { id: board.id }); await tick();
  tab.begin('bind');
  const instance = tab.read().instance;
  const target = { id: board.id, expectedRevision: 1, root: 'D:\\fixture', consent: true };
  const inspect = { action: 'inspectBinding', ...target, path: 'a.csv' };
  const bind = { action: 'bind', ...target, bindings: [{ table, path: 'a.csv', version: 'v1', fields: { [field]: 'name' } }] };
  assert.throws(() => tab.binding(instance, 'inspectBinding', { ...inspect, consent: false }), /DENIED/);
  assert.throws(() => tab.binding(instance, 'inspectBinding', bind), /DENIED/);
  assert.throws(() => tab.binding(instance, 'bind', { ...bind, id: 'other' }), /STALE/);
  await tab.binding(instance, 'inspectBinding', inspect);
  assert.throws(() => tab.binding(instance, 'bind', { ...bind, consent: false }), /DENIED/);
  await tab.binding(instance, 'bind', bind);
  assert.equal(tab.read().job.status, 'ready');
  assert.deepEqual(calls.map(r => r.action), ['get', 'inspectBinding', 'bind']);
  assert.throws(() => tab.binding(instance, 'bind', bind), /STALE/);
});
