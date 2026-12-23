import test from 'node:test';
import assert from 'node:assert/strict';
import { createAI } from '../../src/dshome/platform/ai/index.mjs';
import { assistantDraft, assistantTarget, designApp } from '../../src/dshome/platform/ai/client.mjs';
import { excerpt } from '../../src/dshome/platform/ai/route.mjs';
import { emptyState, applyCommand, readModule } from '../../src/dshome/platform/core/index.mjs';

const model = { provider: 'mock', model: 'text' };
const app = { name: '札记', modules: [{ key: 'memo', title: '笔记', kind: 'notes' },
  { key: 'more', title: '更多', kind: 'notes' }] };
const catalog = { listProviders: () => [{ id: model.provider, name: 'test' }],
  listModels: async provider => [{ id: model.model, name: 'Text', provider }] };
const step = endpoint => ({ endpoint, ...model, includeData: false, role: '助手', when: '' });

function fixture(t, answer = n => `answer ${n}`, kind = 'stop') {
  const calls = [];
  const llm = { ...catalog, async *stream(options) {
    calls.push(options);
    const text = await answer(calls.length);
    yield { type: 'block-start', index: 0, blockType: 'reasoning' };
    yield { type: 'reasoning-delta', index: 0, text: 'not public' };
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'not public' } };
    yield { type: 'block-start', index: 1, blockType: 'text' };
    yield { type: 'text-delta', index: 1, text };
    yield { type: 'block-end', index: 1, block: { type: 'text', text } };
    if (kind) yield { type: 'finish', reason: { kind, failure: { message: 'test-sensitive' } } };
  } };
  const host = createAI({ get: key => key === 'llm' ? llm : undefined });
  t.after(() => host.dispose());
  let state = emptyState(), count = 0;
  const load = async () => state;
  const change = command => { state = applyCommand(state, command); };
  const boards = [1, 2, 3].map(() => { change({ type: 'create', app, project: 'A' }); return state.active; });
  const a = { boardId: boards[0] }, b = { boardId: boards[1], key: 'memo' }, c = { boardId: boards[2] };
  const run = (request, signal) => host.run({ userId: 'owner', request, load, signal });
  const grant = async (steps, other) => (await run({ action: 'grant', steps, revision: state.revision, ...other })).grantId;
  const ask = (grantId, signal) => run({ action: 'ask', grantId, taskId: 't' + ++count, prompt: 'question', revision: state.revision }, signal);
  const write = ({ boardId, key = 'memo' }, text) => change({ type: 'write', boardId, key, ...readModule(state, boardId, key), data: { text } });
  return { host, load, change, run, calls, grant, ask, write, a, b, c, llm };
}

test('a local draft survives remount without grants, sends or crossing a rebound peer', async t => {
  const { load, change, calls, a, b } = fixture(t);
  const draft = assistantDraft({});
  const steps = [step(a), { ...step(b), model: '', role: '待修改' }];
  draft.edit(await load(), steps, '未提交问题');
  const input = draft.read(await load(), a);
  assert.deepEqual(Object.keys(input).sort(), ['binding', 'prompt', 'steps']);
  assert.deepEqual(input.steps, steps);
  assert.equal(input.prompt, '未提交问题');
  assert.equal(draft.read(await load(), b), undefined);
  for (const project of ['B', 'A']) {
    change({ type: 'bind', ...b, project });
    assert.equal(draft.read(await load(), a), undefined);
  }
  draft.edit(await load(), steps, '二');
  const before = readModule(await load(), b.boardId, b.key);
  change({ type: 'revise', boardId: b.boardId, app: { ...app, modules: [{ key: 'memo', title: '参数', kind: 'params' }] } });
  assert.notEqual(readModule(await load(), b.boardId, b.key).instanceId, before.instanceId);
  assert.equal(draft.read(await load(), a), undefined);
  assert.equal(calls.length, 0);
});

test('design only returns an allowlisted preview; no implicit state or tools', async t => {
  const { run, calls, load } = fixture(t, () => JSON.stringify(app));
  const before = await load();
  assert.deepEqual(await designApp({ ai: run }, '整理笔记'), app);
  assert.equal(await load(), before);
  assert.deepEqual(calls[0].messages, [{ role: 'user', content: [{ type: 'text', text: '整理笔记' }] }]);
  assert.equal('sessionId' in calls[0] || 'tools' in calls[0], false);
  assert.ok(calls[0].signal instanceof AbortSignal);
  await assert.rejects(run({ action: 'design', ...model, model: 'missing', prompt: 'x' }), { code: 'AI_SELECTION' });
  assert.equal(calls.length, 1);
});

test('design rejects duplicate keys, unauthorized fields and executable output', async t => {
  for (const value of ['{"name":"shadow",' + JSON.stringify(app).slice(1), JSON.stringify({ ...app, grants: [] }),
    JSON.stringify({ ...app, modules: [{ ...app.modules[0], kind: 'script' }] }), 'not JSON']) {
    await assert.rejects(designApp({ ai: fixture(t, () => value).run }, 'x'), { code: 'AI_APP' });
  }
});

test('model can design an original collection workflow, never an executable action', async t => {
  const config = { view: 'board', fields: [{ key: 'sample', type: 'text', label: '样片' }],
    status: { label: '处理', initial: 'draft', options: [{ key: 'draft', label: '待剪' }, { key: 'cut', label: '已剪' }] },
    transitions: [{ label: '剪辑完成', from: 'draft', to: 'cut' }] };
  const definition = { name: '样片审看', modules: [{ key: 'reel', title: '样片', kind: 'collection', config }] };
  const { run, calls, load } = fixture(t, () => JSON.stringify(definition));
  const before = await load();
  assert.deepEqual(await designApp({ ai: run }, '我要管理样片'), definition);
  for (const word of ['collection', 'fields', 'transitions', 'status']) assert.ok(calls[0].system.includes(word));
  config.transitions[0].to = 'missing';
  await assert.rejects(designApp({ ai: run }, 'x'), { code: 'AI_APP' });
  Object.assign(config.transitions[0], { to: 'cut', script: 'anything' });
  await assert.rejects(designApp({ ai: run }, 'x'), { code: 'AI_APP' });
  assert.equal(await load(), before);
});

test('no disclosure to a model removed from the catalog after the first hop', async t => {
  const { grant, ask, llm, calls, a, b } = fixture(t);
  llm.listModels = async provider => (calls.length ? ['text'] : ['text', 'other']).map(id => ({ provider, id, name: id }));
  const id = await grant([step(a), { ...step(b), model: 'other', includeData: true }]);
  await assert.rejects(ask(id), { code: 'AI_SELECTION' });
  assert.deepEqual(calls.map(call => call.model), ['text']);
});

test('standalone → linked: stale recipe and proxy blocked; board sends visible source exactly once', async t => {
  const { a, b, change, run, ask, grant, calls, load } = fixture(t);
  const boardId = b.boardId, editor = { boardId, key: 'ed' }, source = { boardId, key: 'chap' };
  const modules = [{ key: 'ed', kind: 'editor', title: '编辑' }, { key: 'chap', kind: 'chapters', title: '章节' }];
  const revise = () => change({ type: 'revise', boardId, app: { name: '项目', modules } });
  revise();
  for (const [point, text] of [[editor, 'OLD-PRIVATE'], [source, 'VISIBLE']]) {
    change({ type: 'write', ...point, ...readModule(await load(), boardId, point.key),
      data: { items: [{ id: 'c1', title: '', text }], selected: 'c1', hidden: 'METADATA-PRIVATE' } });
  }
  const steps = [step(a), { ...step(editor), includeData: true }];
  const oldGrant = await grant(steps);
  modules[0].config = { source: 'chap' };
  revise();
  assert.equal(assistantTarget(await load(), boardId, editor.key), null);
  await assert.rejects(ask(oldGrant));
  await assert.rejects(grant(steps, { previousId: oldGrant }), { code: 'AI_LINK' });
  const linkedState = await load();
  assert.throws(() => excerpt(linkedState, steps[1]), { code: 'AI_LINK' });
  assert.equal(calls.length, 0);
  assert.equal((await run({ action: 'status', endpoint: a })).grant, null);
  for (const point of [{ boardId }, source]) {
    const grantId = await grant([step(a), { ...step(point), includeData: true }]);
    await ask(grantId);
    assert.equal(JSON.stringify(calls.at(-1)).split('VISIBLE').length, 2);
    assert.doesNotMatch(JSON.stringify(calls), /PRIVATE/);
    await run({ action: 'revoke', grantId });
  }
});

test('reload invalidates assistant target on close, epoch change, removal and archive', async t => {
  const { b, change, load } = fixture(t);
  const { boardId, key } = b, current = async () => assistantTarget(await load(), boardId, key);
  const initial = await current();
  change({ type: 'close', boardId });
  assert.equal(await current(), null);
  change({ type: 'open', boardId });
  assert.notEqual((await current()).key, initial.key);
  change({ type: 'revise', boardId, app: { ...app, modules: [app.modules[1]] } });
  assert.equal(await current(), null);
  change({ type: 'archive', boardId, value: true });
  assert.equal(assistantTarget(await load(), boardId), null);
  assert.equal(assistantTarget(await load(), 'missing'), null);
});

test('late status read cannot cancel a new grant after the target reopened', async t => {
  const { a, b, host, run, grant, load, change } = fixture(t);
  const old = await grant([step(a), step(b)]);
  const request = { action: 'status', endpoint: a };
  const before = await load(), pending = Promise.withResolvers();
  const stale = assert.rejects(host.run({ userId: 'owner', request, load: () => pending.promise }), { code: 'AI_STALE' });
  for (const type of ['close', 'open']) change({ type, boardId: b.boardId });
  const replacement = await grant([step(a), step(b)], { previousId: old });
  pending.resolve(before);
  await stale;
  assert.equal((await run(request)).grant.grantId, replacement);
});

test('source changes during second model lookup: never dispatch either version of its content', { timeout: 4000 }, async t => {
  const { a, b, change, load, llm, calls, grant, ask } = fixture(t);
  change({ type: 'revise', boardId: b.boardId, app: { name: '关联台', modules: [app.modules[0],
    { key: 'p', kind: 'params', title: '参数' }, { key: 'trend', kind: 'chart', title: '曲线', config: { source: 'p' } }] } });
  const source = { boardId: b.boardId, key: 'p' };
  const save = async base => change({ type: 'write', ...source, ...readModule(await load(), source.boardId, source.key),
    data: { base, gain: 1, rate: 1, level: 1 } });
  await save(713);
  const grantId = await grant([step(a), { ...step(source), includeData: true }]);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  llm.listModels = async provider => {
    if (calls.length) { entered.resolve(); await resume.promise; }
    return catalog.listModels(provider);
  };
  const rejected = assert.rejects(ask(grantId), { code: 'AI_STALE' });
  await entered.promise;
  await save(814);
  resume.resolve();
  await rejected;
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(calls), /713|814/);
});

test('model unavailable, adapter failure, malformed and truncated streams fail closed', async t => {
  const request = { action: 'design', prompt: 'ok' };
  await assert.rejects(createAI({ get: () => undefined }).run({ userId: 'owner', request }), { code: 'AI_NO_MODEL' });
  for (const [kind, code] of [['error', 'MODEL'], ['aborted', 'ABORTED'], ['max-tokens', 'INCOMPLETE'],
    ['tool-calls', 'INCOMPLETE'], [null, 'INCOMPLETE']]) {
    await assert.rejects(fixture(t, () => JSON.stringify(app), kind).run(request), e =>
      e.code === 'AI_' + code && !e.publicMessage.includes('test-sensitive'));
  }
  await assert.rejects(fixture(t, () => { throw Object.assign(Error('test-sensitive'), { publicMessage: 'test-sensitive' }); }).run(request),
    e => e.code === 'AI_MODEL' && !e.publicMessage.includes('test-sensitive'));
});

test('interleaved blocks preserve first-seen order, reject missing, conflicting or reopened blocks', async t => {
  const { run, llm, ask, grant, a } = fixture(t);
  const start = index => ({ type: 'block-start', index, blockType: 'text' });
  const delta = (index, text) => ({ type: 'text-delta', index, text });
  const end = (index, text) => ({ type: 'block-end', index, block: { type: 'text', text } });
  const finish = { type: 'finish', reason: { kind: 'stop' } };
  const stream = parts => { llm.stream = async function* () { yield* parts; yield finish; }; };
  const id = await grant([step(a)]);
  stream([start(0), delta(0, 'A'), start(1), delta(1, 'B'), delta(0, 'C'), end(1, 'B'), end(0, 'AC')]);
  assert.equal((await ask(id)).results[0].text, 'ACB');
  const prefix = '{"name":"A', suffix = 'B","modules":' + JSON.stringify(app.modules) + '}';
  stream([start(0), delta(0, prefix), start(1), delta(1, 'B'), delta(0, 'C'), delta(1, suffix.slice(1)),
    end(0, prefix + 'C'), end(1, suffix)]);
  assert.equal((await designApp({ ai: run }, 'x')).name, 'ACB');
  for (const parts of [
    [start(0), delta(0, 'x')], [start(0), delta(0, 'x'), end(0, 'y')],
    [start(0), end(0, 'x'), end(0, 'x')], [start(0), end(0, 'x'), delta(0, 'x')],
    [start(0), start(0), end(0, 'x')], [start(-1), end(-1, 'x')], [start(0), end(0, 'x'), finish],
  ]) {
    stream(parts);
    await assert.rejects(ask(id), { code: 'AI_INCOMPLETE' });
  }
});

test('owner-only authorization; arbitrary routes, stale revision and cross-project relays blocked before stream', async t => {
  const { host, run, grant, ask, change, a, b, calls } = fixture(t);
  for (const action of ['grant', 'ask', 'stop', 'revoke']) {
    await assert.rejects(host.run({ userId: 'tool', request: { action } }), { code: 'AI_OWNER' });
  }
  await assert.rejects(run({ action: 'grant', steps: [step(a)], revision: 1 }), { code: 'AI_STALE' });
  await assert.rejects(grant([step(a), step(b), step(a)]), { code: 'AI_LOOP' });
  await assert.rejects(grant(Array(6).fill(step(a))), { code: 'AI_INPUT' });
  await assert.rejects(grant([{ ...step(a), tools: [] }]), { code: 'AI_INPUT' });
  await assert.rejects(ask('fake-grant'), { code: 'AI_STALE' });
  change({ type: 'bind', ...b, project: 'B' });
  await assert.rejects(grant([step(a), step(b)]), { code: 'AI_PROJECT' });
  assert.equal(calls.length, 0);
});

test('three-step directed relay: excerpts scoped by project and module, role and condition, no writes', async t => {
  const { run, load, change, write, grant, ask, a, b, c, calls } = fixture(t);
  change({ type: 'bind', ...a, key: 'more', project: 'B' });
  write(a, 'allowed'); write({ ...a, key: 'more' }, 'secret1');
  write(b, 'editor'); write({ ...b, key: 'more' }, 'secret2'); write(c, 'secret3');
  const before = await load();
  const steps = [{ ...step(a), includeData: true }, { ...step(b), role: '复核', includeData: true, when: 'answer 1' }, step(c)];
  const id = await grant(steps);
  steps[1].endpoint = a; // even mutation by a direct caller does not alter the grant
  const { results } = await ask(id);
  assert.deepEqual(results.map(item => item.endpoint), [a, b, c]);
  assert.deepEqual(results.map(item => item.text), ['answer 1', 'answer 2', 'answer 3']);
  assert.equal(await load(), before);
  assert.doesNotMatch(JSON.stringify(calls), /secret/);
  const payloads = calls.map(call => JSON.parse(call.messages[0].content[0].text));
  assert.match(payloads[0].excerpt, /allowed/);
  assert.match(payloads[1].excerpt, /editor/);
  assert.match(calls[1].system, /复核/);
  assert.deepEqual(payloads[2], { prompt: 'question', previous: 'answer 2' });
  const replacement = await grant([step(a), { ...step(c), when: 'never' }], { previousId: id });
  assert.equal((await ask(replacement)).results.length, 1);
  const status = await run({ action: 'status', endpoint: a });
  assert.equal(status.tasks[0].steps[1].status, 'skipped');
  assert.doesNotMatch(JSON.stringify(status), /question|answer 2|secret/);
  await assert.rejects(ask(id), { code: 'AI_STALE' });
});

for (const mode of ['stop', 'abort', 'dispose', 'regrant', 'source revision', 'target revision', 'roundtrip', 'reopen']) {
  test(`pending relay discarded: ${mode}`, { timeout: 4000 }, async t => {
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    const { host, run, grant, ask, change, write, a, b, calls } = fixture(t, () => { entered.resolve(); return gate.promise; });
    const id = await grant([step(a), step(b)]);
    const ctrl = new AbortController();
    const result = assert.rejects(ask(id, ctrl.signal), e => ['AI_STALE', 'AI_STOPPED'].includes(e.code));
    await entered.promise;
    await assert.rejects(ask(id), { code: 'AI_BUSY' });
    switch (mode) {
      case 'stop': assert.deepEqual(await run({ action: 'stop', taskId: 't1' }), { stopped: true }); break;
      case 'abort': ctrl.abort(); break;
      case 'dispose': host.dispose(); break;
      case 'regrant':
        await run({ action: 'revoke', grantId: id });
        assert.notEqual(await grant([step(a), step(b)]), id); break;
      case 'source revision': write(a, 'changed'); break;
      case 'target revision': write(b, 'changed'); break;
      case 'roundtrip': for (const project of ['B', 'A']) change({ type: 'bind', ...b, project }); break;
      case 'reopen': for (const type of ['close', 'open']) change({ type, ...a }); break;
    }
    if (['stop', 'abort', 'dispose', 'regrant'].includes(mode)) {
      await result;
      assert.equal(calls[0].signal.aborted, true);
    }
    gate.resolve('late answer');
    await result;
    assert.equal(calls.length, 1);
  });
}
