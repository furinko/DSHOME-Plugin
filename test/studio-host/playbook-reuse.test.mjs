import test from 'node:test';
import assert from 'node:assert/strict';
import {
  definitionDigest, resolvePlaybookTransition, resolveStageInputs, rowLabels,
} from '../../src/dshome/platform/studio/host/playbook-graph.mjs';
import { playbookStatus } from '../../src/dshome/platform/studio/host/playbook-status.mjs';
import { requestDigest } from '../../src/dshome/platform/studio/execution/identity.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';

function makeBoardData() {
  return {
    jobs: [
      { _id: 'j1', code: 'J-1', score: 95, div: 1 },
      { _id: 'j2', code: 'J-2', score: 40, div: 2 },
      { _id: 'j3', code: 'J-3', score: 88, div: 0 },
      { _id: 'j4', code: 'J-4', score: 20, div: 4 },
    ],
    notes: [
      { _id: 'n1', job_code: 'J-1', verdict: 'pass' },
      { _id: 'n2', job_code: 'J-2', verdict: 'fail' },
    ],
  };
}

function makeDef() {
  return validateDefinition({
    version: 3, name: '复用测试流程台',
    tables: [
      { key: 'jobs', label: '对象', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' }, { key: 'score', label: '分数', type: 'number' }, { key: 'div', label: '除数', type: 'number' },
        { key: 'high', label: '高分', type: 'boolean', formula: 'score >= 80' },
      ] },
      { key: 'notes', label: '记录', primary: 'job_code', fields: [
        { key: 'job_code', label: '对象号', type: 'text' }, { key: 'verdict', label: '结论', type: 'text' },
      ] },
    ],
    views: [{ key: 'v_jobs', title: '对象', kind: 'table', table: 'jobs' }],
    extensions: [{ key: 'execution', version: 1 }, { key: 'playbook', version: 1 }],
    execution: {
      roles: [{
        key: 'worker', label: '执行', instructions: '执行',
        grants: { read: [{ table: 'jobs', fields: ['code', 'score', 'div'] }], propose: { create: [{ table: 'jobs', fields: ['score'] }], update: [{ table: 'jobs', fields: ['score'] }] } },
      }],
      tasks: [
        { key: 't_a', label: 'A', role: 'worker', goal: 'A', inputs: [
          { key: 'one', label: '单目标', table: 'jobs', multiple: false, required: true },
          { key: 'multi', label: '多目标', table: 'jobs', multiple: true, required: true },
          { key: 'opt', label: '可选', table: 'notes', multiple: false, required: false },
        ] },
        { key: 't_b', label: 'B', role: 'worker', goal: 'B', inputs: [
          { key: 'again', label: '再选对象', table: 'jobs', multiple: false, required: true },
        ] },
        { key: 't_c', label: 'C', role: 'worker', goal: 'C' },
        { key: 't_d', label: 'D', role: 'worker', goal: 'D' },
      ],
    },
    playbook: {
      stages: [
        { key: 's_a', label: '阶段A', taskKey: 't_a', outputTable: 'jobs', next: 's_b', branches: [
          { when: 'high == true && div > 0 && score >= 90', table: 'jobs', next: 's_d' },
          { when: 'score >= 80', table: 'jobs', next: 's_c' },
        ] },
        { key: 's_b', label: '阶段B', taskKey: 't_b', outputTable: 'jobs', next: 's_c', branches: [
          { when: 'score >= 30', table: 'jobs', next: 's_d' },
        ] },
        { key: 's_c', label: '阶段C', taskKey: 't_c', outputTable: 'notes', next: 's_d', branches: [
          { when: 'verdict == "pass"', table: 'notes', next: 's_d' },
        ] },
        { key: 's_d', label: '阶段D', taskKey: 't_d', outputTable: 'jobs' },
      ],
    },
  });
}

test('rowLabels and resolveStageInputs reuse lazy per-array row index within scope and match unscoped calls', () => {
  const definition = makeDef();
  const board = { id: 'b-reuse', revision: 1, definition, data: makeBoardData() };
  const scope = { indexes: new Map() };
  const template = definition.execution.tasks[0];
  const stage = definition.playbook.stages[0];

  const cases = [
    { selected: { jobs: ['j2'] }, pins: {} },
    { selected: { jobs: ['j1'] }, pins: { jobs: ['j4'] } },
    { selected: { jobs: ['gone'] }, pins: {} },
    { selected: {}, pins: {} },
    { selected: { jobs: ['j1', 'j2', 'j3', 'j4', 'x1', 'x2', 'x3', 'x4', 'x5'] }, pins: {} },
  ];
  for (const c of cases) {
    const scoped = resolveStageInputs({ board, template, stage, ...c }, scope);
    const plain = resolveStageInputs({ board, template, stage, ...c });
    assert.deepEqual(scoped, plain);
  }

  assert.equal(scope.indexes.has(board.data.jobs), true);
  assert.equal(scope.indexes.has(board.data.notes), false, 'index built lazily only when table lookups need it');
  const jobsMap = scope.indexes.get(board.data.jobs);
  const labelsScoped = rowLabels(board, 'jobs', ['j4', 'missing-row', 'j1', 'j2'], scope);
  const labelsPlain = rowLabels(board, 'jobs', ['j4', 'missing-row', 'j1', 'j2']);
  assert.deepEqual(labelsScoped, labelsPlain);
  assert.deepEqual(labelsScoped, ['J-4', 'missing-row', 'J-1']);
  assert.equal(scope.indexes.size, 1, 'jobs index reused without new maps');
  assert.equal(scope.indexes.get(board.data.jobs), jobsMap, 'same index map instance reused');

  assert.deepEqual(rowLabels(board, 'notes', ['n1', 'missing'], scope), rowLabels(board, 'notes', ['n1', 'missing']));
  assert.equal(scope.indexes.size, 2);
  const notesMap = scope.indexes.get(board.data.notes);
  rowLabels(board, 'notes', ['n2'], scope);
  assert.equal(scope.indexes.get(board.data.notes), notesMap, 'notes index also reused');
});

test('resolvePlaybookTransition shares checkData per board.data reference within scope while keeping pins and branches independent', () => {
  const definition = makeDef();
  const stages = definition.playbook.stages;
  const data = makeBoardData();
  const board = { id: 'b-trans', revision: 1, definition, data };
  const dataSnapshot = structuredClone(data);
  const scope = { indexes: new Map() };

  const sequence = [
    { stage: stages[0], pins: { jobs: ['j1'] } },
    { stage: stages[0], pins: { jobs: ['j2'] } },
    { stage: stages[0], pins: { jobs: ['j3'] } },
    { stage: stages[0], pins: { jobs: ['missing-id'] } },
    { stage: stages[1], pins: { jobs: ['j4'] } },
    { stage: stages[1], pins: { jobs: ['j2'] } },
    { stage: stages[2], pins: { notes: ['n1'] } },
    { stage: stages[2], pins: { notes: ['n2'] } },
    { stage: stages[2], pins: {} },
    { stage: stages[0], pins: {} },
  ];
  for (const item of sequence) {
    const sharedResult = resolvePlaybookTransition({ board, stages, ...item }, scope);
    const freshResult = resolvePlaybookTransition({ board, stages, ...item });
    assert.deepEqual(sharedResult, freshResult, `transition identical for stage=${item.stage.key} pins=${JSON.stringify(item.pins)}`);
  }

  assert.equal(resolvePlaybookTransition({ board, stages, ...sequence[0] }).nextKey, 's_d');
  assert.equal(resolvePlaybookTransition({ board, stages, ...sequence[1] }).nextKey, 's_b');
  assert.equal(scope.checks.size, 1, 'one checkData cache entry per plan');
  const entry = scope.checks.values().next().value;
  assert.equal(entry.dataRef, data);
  resolvePlaybookTransition({ board, stages, ...sequence[2] }, scope);
  assert.equal(scope.checks.values().next().value, entry, 'checkData result object reused, not recomputed');
  assert.deepEqual(board.data, dataSnapshot, 'board.data never mutated by shared evaluation');
  assert.deepEqual(data, dataSnapshot, 'input data object untouched');

  // New board.data reference on the same scope must invalidate the cached checkData result.
  const nextData = structuredClone(data);
  nextData.jobs.find(r => r._id === 'j1').score = 10;
  const board2 = { ...board, data: nextData };
  const beforeChange = resolvePlaybookTransition({ board: board2, stages, ...sequence[0] }, scope);
  const freshAfterChange = resolvePlaybookTransition({ board: board2, stages, ...sequence[0] });
  assert.deepEqual(beforeChange, freshAfterChange);
  assert.equal(beforeChange.nextKey, 's_b', 'score 10 misses both score branches and falls back to s_b');
  assert.notEqual(entry.checked, scope.checks.values().next().value.checked, 'new data reference triggers fresh checkData');
});

test('resolvePlaybookTransition caches failures neither across data refs nor after checkData throws', () => {
  const definition = makeDef();
  const stages = definition.playbook.stages;
  const scope = { indexes: new Map() };

  const badData = { jobs: [{ _id: 'j1', code: 'J1', score: 'not-a-number', div: 1 }], notes: [] };
  const badBoard = { id: 'b-bad', revision: 1, definition, data: badData };
  const failed = resolvePlaybookTransition({ board: badBoard, stages, stage: stages[0], pins: { jobs: ['j1'] } }, scope);
  assert.deepEqual(failed, { nextKey: 's_b', matchedBranch: null });
  assert.equal(scope.checks.size, 0, 'failed checkData is not cached');

  const goodData = makeBoardData();
  const goodBoard = { ...badBoard, data: goodData };
  const recovered = resolvePlaybookTransition({ board: goodBoard, stages, stage: stages[0], pins: { jobs: ['j1'] } }, scope);
  assert.deepEqual(recovered, resolvePlaybookTransition({ board: goodBoard, stages, stage: stages[0], pins: { jobs: ['j1'] } }));
  assert.equal(scope.checks.size, 1);
});

test('definitionDigest matches requestDigest across board ids, revisions, eviction and fallback inputs', () => {
  const def = makeDef();
  const b1 = { id: 'digest-b1', revision: 1, definition: def };
  const b2 = { id: 'digest-b2', revision: 1, definition: { ...def, name: '另一块板' } };

  assert.equal(definitionDigest(b1), requestDigest(def));
  assert.equal(definitionDigest(b1), requestDigest(def));
  assert.equal(definitionDigest(b2), requestDigest(b2.definition));
  assert.notEqual(definitionDigest(b1), definitionDigest(b2), 'same revision across different board ids never collides');

  const defRev2 = { ...def, name: '修订二定义名' };
  const b1Rev2 = { ...b1, revision: 2, definition: defRev2 };
  assert.equal(definitionDigest(b1Rev2), requestDigest(defRev2));
  assert.notEqual(definitionDigest(b1Rev2), definitionDigest(b1));

  for (let i = 0; i < 200; i++) {
    const other = { id: `evict-${i}`, revision: 1, definition: { ...def, name: `淘汰压测台-${i}` } };
    assert.equal(definitionDigest(other), requestDigest(other.definition));
  }
  assert.equal(definitionDigest(b1), requestDigest(def), 'evicted entries recompute to identical digest');
  assert.equal(definitionDigest({ definition: def }), requestDigest(def), 'missing id/revision falls back to direct digest');
});

test('playbookStatus computes consistent stage states and labels with internal shared scope', () => {
  const definition = makeDef();
  const board = { id: 'b-status', revision: 3, definition, data: makeBoardData(), archived: false };
  const list = { tasks: [], halted: false };
  const st = {
    mode: 'step', stageTasks: new Map(), pins: Object.create(null), loopVisits: Object.create(null),
    stageSignature: definitionDigest(board),
  };
  const s1 = playbookStatus(st, board, list, { focusStageKey: 's_a', selected: { jobs: ['j2'] } });
  const s2 = playbookStatus(st, board, list, { focusStageKey: 's_a', selected: { jobs: ['j2'] } });
  assert.deepEqual(s1, s2);
  assert.equal(s1.supported, true);
  assert.equal(s1.stages.length, 4);
  const a = s1.stages[0];
  assert.equal(a.inputPreview[0].labels.length, 1);
  assert.equal(a.resolvedNextKey, 's_b');
});
