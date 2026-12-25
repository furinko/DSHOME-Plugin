import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace } from '../../src/dshome/platform/studio/maker/draft.mjs';
import { runMaker } from '../../src/dshome/platform/studio/maker/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

const unitBoard = () => ({
  version: 3, name: '量纲通用测试台',
  tables: [{ key: 't1', label: '数据表', primary: 'k', fields: [
    { key: 'k', label: '键', type: 'text' },
    { key: 'a', label: '甲', type: 'number', unit: 'm' },
    { key: 'b', label: '乙', type: 'number', unit: 's' },
    { key: 'c', label: '丙', type: 'number', formula: 'a', unit: 'm' },
  ] }],
  views: [{ key: 'v1', title: '视图一', kind: 'table', table: 't1' }],
});

const makeSpace = (draftExtra = {}, seedDefinition) => workspace({
  source: undefined,
  draft: { definition: validateDefinition(unitBoard()), data: {}, ...draftExtra },
  active: () => {},
  seedDefinition,
});

test('workbench_patch settles item-by-item: valid items commit and survive sibling failures; submit gate still requires validation', async () => {
  const space = makeSpace();
  const res = space.workbench_patch({ changes: [
    { op: 'replace', path: '/name', value: '新名称' },
    { op: 'replace', path: '/tables/0/fields/3/formula', value: 'a + b' },
    { op: 'replace', path: '/views/0/title', value: '新标题' },
    { op: 'replace', path: '/tables/0/fields/3/formula', value: 'a + 1' },
    { op: 'replace', path: '/views/0/title', value: '再改标题' },
    { op: 'add', path: '/__proto__/polluted', value: true },
  ] });

  assert.equal(res.ok, false);
  assert.equal(res.partial, true);
  assert.equal(res.appliedCount, 3);
  assert.equal(res.failedCount, 3);
  assert.deepEqual(res.results.map(r => r.ok), [true, false, true, false, true, false]);
  assert.equal(res.results[1].code, 'UNIT');
  assert.ok(res.results[1].error.includes('单位不一致'), 'unit error detail surfaced to model: ' + res.results[1].error);
  assert.equal(res.results[1].path, '/tables/0/fields/3/formula');
  assert.ok(res.results[3].error.includes('单位不一致'));
  assert.equal({}.polluted, undefined);

  assert.equal(space.definition.name, '新名称');
  assert.equal(space.definition.views[0].title, '再改标题');
  assert.equal(space.definition.tables[0].fields[3].formula, 'a', 'failed formulas skipped, original formula intact');
  assert.doesNotThrow(() => validateDefinition(space.definition), 'workspace draft itself remains valid after partial batch');

  await assert.rejects(space.workbench_submit({}), /尚未校验/);

  const repair = space.workbench_patch({ changes: [
    { op: 'replace', path: '/tables/0/fields/3/formula', value: 'a * 2' },
  ] });
  assert.equal(repair.ok, true);
  assert.equal(repair.failedCount, 0);
  assert.equal(repair.appliedCount, 1);
  assert.equal(space.definition.tables[0].fields[3].formula, 'a * 2');

  const val = space.workbench_validate();
  assert.equal(val.validated, true);
  const sub = await space.workbench_submit({});
  assert.equal(sub.submitted, true);
  const finished = space.finish();
  assert.equal(finished.kind, 'draft');
  assert.equal(finished.draft.definition.name, '新名称');
  assert.equal(finished.draft.definition.views[0].title, '再改标题');
  assert.equal(finished.draft.definition.tables[0].fields[3].formula, 'a * 2');
});

test('in-batch order dependencies preserved because earlier valid items commit before later items are validated', () => {
  const space = makeSpace();
  const res = space.workbench_patch({ changes: [
    { op: 'add', path: '/tables/0/fields/-', value: { key: 'd', label: '丁', type: 'number', formula: 'a', unit: 'm' } },
    { op: 'replace', path: '/tables/0/fields/3/formula', value: 'd' },
  ] });
  assert.equal(res.ok, true);
  assert.equal(res.appliedCount, 2);
  assert.equal(res.failedCount, 0);
  assert.equal(space.definition.tables[0].fields[3].formula, 'd');
  assert.equal(space.workbench_validate().validated, true);
});

test('preserves protection applies per item without discarding valid siblings; workbench_define stays atomic', () => {
  const space = makeSpace();
  const res = space.workbench_patch({ changes: [
    { op: 'replace', path: '/views/0/title', value: '保留的标题' },
    { op: 'replace', path: '/tables/0/fields/1/unit', value: 's' },
    { op: 'replace', path: '/name', value: '保留的名字' },
  ] });
  assert.equal(res.appliedCount, 2);
  assert.equal(res.failedCount, 1);
  assert.equal(res.results[1].ok, false);
  assert.equal(space.definition.tables[0].fields[1].unit, 'm', 'non-formula original unit protected');
  assert.equal(space.definition.views[0].title, '保留的标题');
  assert.equal(space.definition.name, '保留的名字');

  const before = space.definition;
  assert.throws(() => space.workbench_define({ definition: { ...unitBoard(), name: '原子包', tables: [{ key: 'broken' }] } }));
  assert.equal(space.definition, before, 'failed define leaves definition reference untouched');
});

test('seedDefinition initializes valid working draft under original prior preserves and snapshotForResume is isolated clone', () => {
  const priorDef = validateDefinition(unitBoard());
  const seed = structuredClone(priorDef);
  seed.views[0].title = '续改种子标题';
  seed.name = '续改种子名';
  const space = makeSpace({}, seed);
  assert.equal(space.definition.views[0].title, '续改种子标题');
  assert.equal(space.definition.name, '续改种子名');
  assert.equal(space.definition.tables[0].fields[3].formula, 'a');

  const snap = space.snapshotForResume();
  snap.views[0].title = '外部篡改';
  assert.equal(space.definition.views[0].title, '续改种子标题', 'snapshot is deep-cloned');

  const badSeed = structuredClone(priorDef);
  badSeed.tables[0].fields[1].unit = 's';
  badSeed.tables[0].fields[3].unit = 's';
  assert.doesNotThrow(() => validateDefinition(badSeed), 'badSeed passes unit validation by itself');
  assert.throws(() => makeSpace({}, badSeed), /保留/, 'seed still enforces original prior preserves');
});

test('runMaker forwards timeoutMs and resume seed, emits onDraft snapshots and formats log failure reason details', async () => {
  const priorDef = validateDefinition(unitBoard());
  const seed = structuredClone(priorDef);
  seed.views[0].title = '预置续改标题';
  const drafts = [], logs = [];
  let seenRunOpts = null;
  const result = await runMaker({}, {
    prompt: '继续改完这张表',
    provider: 'fake', model: 'offline',
    draft: { definition: priorDef, data: {} },
    seedDefinition: seed, resuming: true, timeoutMs: 600_000,
    onDraft: d => drafts.push(d), onProgress: e => logs.push(e.message),
    runAgent: async (_ctx, opts) => {
      seenRunOpts = opts;
      const map = new Map(opts.tools.map(t => [t.name, t]));
      const inspected = await map.get('workbench_inspect').execute({ part: 'definition' }, opts.signal);
      assert.equal(JSON.parse(inspected.text).views[0].title, '预置续改标题');
      opts.onProgress({ type: 'result', name: 'workbench_patch', ok: false, code: 'UNIT', error: '单位不一致 m 和 s' });
      await map.get('workbench_patch').execute({ changes: [{ op: 'replace', path: '/views/0/title', value: '最终标题' }] }, opts.signal);
      await map.get('workbench_validate').execute({}, opts.signal);
      await map.get('workbench_submit').execute({}, opts.signal);
      return '已完成';
    },
  });

  assert.equal(seenRunOpts.timeoutMs, 600_000, 'timeoutMs forwarded to agent run');
  assert.ok(seenRunOpts.prompt.includes('小批推进') && seenRunOpts.prompt.includes('续改任务'), 'prompt contains batch & resume guidance');
  assert.ok(seenRunOpts.prompt.includes('不要为技术写法问题中途提问打断用户'), 'prompt discourages technical interruption');
  assert.ok(drafts.length >= 3 && drafts.at(-1).views[0].title === '最终标题', 'onDraft emitted latest working definition');
  assert.ok(logs.includes('修订草案未完成 [UNIT]：单位不一致 m 和 s'), 'log shows failure detail: ' + JSON.stringify(logs));
  assert.equal(result.kind, 'draft');
  assert.equal(result.draft.definition.views[0].title, '最终标题');
});
