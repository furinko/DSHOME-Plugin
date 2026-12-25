import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDefinition, createEngine } from '../../src/dshome/platform/studio/engine/index.mjs';
import {
  compileProposal, stageProposal, materializeProposalActions,
} from '../../src/dshome/platform/studio/execution/proposals.mjs';
import { writeDraftRevision } from '../../src/dshome/platform/studio/execution/drafts.mjs';
import { validateTask, validateProposalForTask } from '../../src/dshome/platform/studio/execution/ledger.mjs';
import { sampleDefinition, memoryStorage, makeTask, makeRun, makeProposal, NOW } from './fixtures.mjs';

const clone = value => structuredClone(value);

function boardA() {
  return {
    contracts: [{ _id: 'c1', code: 'C-1', title: '合成合同', counterparty: '甲', status: '待审', risk_level: '低', locked: '只读备注' }],
    reports: [],
  };
}
function boardB() {
  return {
    items: [
      { _id: 'i1', sku: 'A', name: '阀门', stock: 1, reorder_point: 5, restock_status: '待补货' },
      { _id: 'i2', sku: 'B', name: '垫片', stock: 2, reorder_point: 4, restock_status: '待补货' },
      { _id: 'i3', sku: 'C', name: '螺栓', stock: 10, reorder_point: 2, restock_status: '待补货' },
    ],
    purchase_orders: [],
    reports: [],
  };
}

async function fixtureA(text = '# 审阅报告\n\n合成条款审阅结论：可控。') {
  const definition = validateDefinition(sampleDefinition());
  let task = makeTask({
    id: 'task-1', templateKey: 'review_contract', roleKey: 'contract_reviewer', status: 'running',
    title: '审阅 C-1', goalSnapshot: '阅读合同并起草审阅报告。',
    inputs: [{ key: 'contract', table: 'contracts', rowIds: ['c1'] }],
    runs: [makeRun({ id: 'run-1', taskId: 'task-1', baseRevision: 3, status: 'running' })],
  });
  const storage = memoryStorage();
  const written = await writeDraftRevision(task, {
    action: 'create', draftId: 'draft-report', kind: 'markdown', title: '审阅报告', text,
  }, { storage, runId: 'run-1', now: () => NOW - 10, newId: () => 'unused' });
  task = written.task;
  return { definition, board: boardA(), task, storage, draftText: text, baseRevision: 3 };
}

async function fixtureB(text = '# 补货计划\n\nA 补 4 件，B 补 2 件。') {
  const definition = validateDefinition(sampleDefinition());
  let task = makeTask({
    id: 'task-b', templateKey: 'plan_restock', roleKey: 'replenishment_planner', status: 'running',
    title: '补货计划', goalSnapshot: '按库存缺口制定补货计划。',
    runs: [makeRun({ id: 'run-1', taskId: 'task-b', baseRevision: 5, status: 'running' })],
  });
  const storage = memoryStorage();
  const written = await writeDraftRevision(task, {
    action: 'create', draftId: 'plan-draft', kind: 'markdown', title: '补货计划', text,
  }, { storage, runId: 'run-1', now: () => NOW - 10 });
  task = written.task;
  return { definition, board: boardB(), task, storage, draftText: text, baseRevision: 5 };
}

function depsFor(fx, overrides = {}) {
  return {
    readDraftBlob: sha => fx.storage.get(sha),
    now: () => NOW,
    newId: () => 'proposal-0001',
    ...overrides,
  };
}

function rowIds(prefix = 'r_row_') {
  let n = 0;
  return () => `${prefix}${++n}`;
}

async function compileA(fx, operations, extras = {}, deps = {}) {
  return compileProposal({
    definition: fx.definition, data: fx.board, baseRevision: fx.baseRevision, task: fx.task, runId: 'run-1',
    summary: '更新合同并起草报告', reason: '依据合成条款', operations, ...extras,
  }, depsFor(fx, { newRowId: rowIds(), ...deps }));
}

test('scenario A compiles create/edit/transition, pins draft content and baseRevision, and never mutates the board', async () => {
  const fx = await fixtureA();
  const boardBefore = JSON.stringify(fx.board), taskBefore = JSON.stringify(fx.task), defBefore = JSON.stringify(fx.definition);
  const ops = [
    { op: 'create', table: 'reports', fields: {
      report_code: 'R-1', contract_code: 'C-1', summary: '审阅摘要',
      content: { draftId: 'draft-report', revision: 1 },
    } },
    { op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' },
    { op: 'update', table: 'contracts', id: 'c1', field: 'status', value: '已审' },
  ];
  const proposal = await compileA(fx, ops, {
    sourceLocators: [{ path: 'contracts/acme-nda.md', version: 'v1:abc', action: 'read', line: 12 }],
  });
  assert.equal(JSON.stringify(fx.board), boardBefore);
  assert.equal(JSON.stringify(fx.task), taskBefore);
  assert.equal(JSON.stringify(fx.definition), defBefore);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.id, 'proposal-0001');
  assert.equal(proposal.taskId, 'task-1');
  assert.equal(proposal.runId, 'run-1');
  assert.equal(proposal.baseRevision, 3);
  assert.equal(proposal.createdAt, NOW);
  assert.equal(proposal.updatedAt, NOW);
  assert.equal(proposal.summary, '更新合同并起草报告');
  assert.equal(proposal.reason, '依据合成条款');
  assert.deepEqual(proposal.sourceLocators, [{ path: 'contracts/acme-nda.md', version: 'v1:abc', action: 'read', line: 12 }]);
  assert.deepEqual(proposal.operations, [
    { op: 'create', table: 'reports', rowId: 'r_row_1', fields: {
      report_code: 'R-1', contract_code: 'C-1', summary: '审阅摘要',
      content: { draftId: 'draft-report', revision: 1 },
    } },
    { op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中', actionType: 'edit' },
    { op: 'update', table: 'contracts', id: 'c1', field: 'status', value: '已审', actionType: 'transition' },
  ]);
  const revision = fx.task.drafts[0].revisions[0];
  assert.deepEqual(proposal.draftRefs, [{
    draftId: 'draft-report', revision: 1, sha256: revision.sha256, chars: revision.chars,
  }]);
  assert.deepEqual(proposal.beforePreviews, [
    { table: 'contracts', id: 'c1', field: 'risk_level', preview: '低', chars: 1 },
    { table: 'contracts', id: 'c1', field: 'status', preview: '待审', chars: 2 },
  ]);
  assert.equal(JSON.stringify(proposal).includes(fx.draftText), false, 'the draft body is not copied into the ledger');
  assert.equal(JSON.stringify(proposal).includes('locked'), false);
  assert.doesNotThrow(() => validateProposalForTask(proposal, fx.task));

  const staged = await stageProposal({
    definition: fx.definition, data: fx.board, baseRevision: fx.baseRevision, task: fx.task, runId: 'run-1',
    summary: '更新合同并起草报告', operations: ops,
  }, depsFor(fx, { newRowId: rowIds() }));
  assert.equal(fx.task.proposals.length, 0, 'staging never mutates the original task');
  assert.equal(staged.task.proposals.length, 1);
  assert.equal(staged.task.proposals[0].id, proposal.id);
  assert.doesNotThrow(() => validateTask(staged.task));
  const actions = await materializeProposalActions(staged.proposal, staged.task, { storage: fx.storage });
  assert.deepEqual(actions, [
    { type: 'add', table: 'reports', id: 'r_row_1', values: {
      report_code: 'R-1', contract_code: 'C-1', summary: '审阅摘要', content: fx.draftText,
    } },
    { type: 'edit', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' },
    { type: 'transition', table: 'contracts', id: 'c1', field: 'status', value: '已审' },
  ]);
  const engine = createEngine(fx.definition);
  let result = engine.evaluate(fx.board, {});
  for (const action of actions) result = engine.applyAction(result.data, result.ui, action);
  assert.equal(result.data.reports.length, 1);
  assert.equal(result.data.reports[0].report_code, 'R-1');
  assert.equal(result.data.reports[0].content, fx.draftText);
  assert.equal(result.data.contracts[0].risk_level, '中');
  assert.equal(result.data.contracts[0].status, '已审');
  assert.equal(result.rows.contracts[0].score, 1);
  assert.equal(fx.board.reports.length, 0, 'rehearsal works on copies only');
  assert.equal(fx.board.contracts[0].status, '待审');
});

test('scenario B compiles two creates, two transitions and one draft-backed report with stable unique row ids', async () => {
  const fx = await fixtureB();
  const boardBefore = JSON.stringify(fx.board);
  const ops = [
    { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-A', sku: 'A', qty: 4 } },
    { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-B', sku: 'B', qty: 2 } },
    { op: 'update', table: 'items', id: 'i1', field: 'restock_status', value: '已下单' },
    { op: 'update', table: 'items', id: 'i2', field: 'restock_status', value: '已下单' },
    { op: 'create', table: 'reports', fields: { report_code: 'PLAN-1', summary: '补货计划', content: { draftId: 'plan-draft', revision: 1 } } },
  ];
  const proposal = await compileProposal({
    definition: fx.definition, data: fx.board, baseRevision: fx.baseRevision, task: fx.task, runId: 'run-1',
    summary: '补货计划与采购单', operations: ops,
  }, depsFor(fx, { newId: () => 'proposal-plan', newRowId: rowIds('po_row_') }));
  assert.equal(JSON.stringify(fx.board), boardBefore);
  assert.equal(proposal.baseRevision, 5);
  assert.deepEqual(proposal.operations.map(op => op.op === 'create' ? op.rowId : op.actionType),
    ['po_row_1', 'po_row_2', 'transition', 'transition', 'po_row_3']);
  assert.deepEqual(proposal.operations[4].fields.content, { draftId: 'plan-draft', revision: 1 });
  assert.equal(proposal.beforePreviews.length, 2);
  const value = await materializeProposalActions(proposal, fx.task, { storage: fx.storage });
  assert.deepEqual(value.map(action => action.type), ['add', 'add', 'transition', 'transition', 'add']);
  assert.deepEqual(value.map(action => action.table), ['purchase_orders', 'purchase_orders', 'items', 'items', 'reports']);
  assert.equal(value[0].values.qty, 4);
  assert.equal(value[4].values.content, fx.draftText);
  const engine = createEngine(fx.definition);
  let result = engine.evaluate(fx.board, {});
  for (const action of value) result = engine.applyAction(result.data, result.ui, action);
  assert.equal(result.data.purchase_orders.length, 2);
  assert.deepEqual(result.data.items.map(item => item.restock_status), ['已下单', '已下单', '待补货']);
  assert.equal(result.rows.items[0].shortage, 4);
  assert.equal(result.rows.items[1].shortage, 2);
  assert.equal(result.rows.items[2].shortage, 0);
  assert.equal(result.data.reports[0].content, fx.draftText);
});

test('compile rejects unauthorized tables/fields including primary, formula and readonly targets', async () => {
  const fx = await fixtureA();
  const attempts = [
    [{ op: 'create', table: 'contracts', fields: { title: 'x' } }],
    [{ op: 'create', table: 'reports', fields: { report_code: 'R-1', title: 'not granted' } }],
    [{ op: 'create', table: 'reports', fields: { report_code: 'R-1', computed: 1 } }],
    [{ op: 'create', table: 'reports', fields: { report_code: 'R-1', sealed: 'x' } }],
    [{ op: 'update', table: 'items', id: 'i1', field: 'name', value: 'x' }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'title', value: 'x' }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'code', value: 'C-2' }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'score', value: 1 }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'locked', value: 'x' }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: '_id', value: 'x' }],
  ];
  for (const operations of attempts) {
    await assert.rejects(compileA(fx, operations), error => ['FORBIDDEN', 'REFERENCE', 'READONLY'].includes(error.code), JSON.stringify(operations));
  }
  assert.equal(JSON.stringify(fx.board), JSON.stringify(boardA()));
});

test('engine rehearsal rejects bad types, transitions and missing primary at staging without board side effects', async () => {
  const fx = await fixtureA();
  const reviewed = clone(fx.board);
  reviewed.contracts[0].status = '已审';
  const reverse = await compileA({ ...fx, board: reviewed }, [
    { op: 'update', table: 'contracts', id: 'c1', field: 'status', value: '待审' },
  ]).then(() => null, error => error);
  assert.equal(reverse.code, 'TRANSITION');
  for (const [operations, code] of [
    [[{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '超高' }], 'TYPE'],
    [[{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: 2 }], 'TYPE'],
    [[{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: false }], 'TYPE'],
    [[{ op: 'create', table: 'reports', fields: { summary: '缺主键', content: 'x' } }], 'MISSING'],
    [[{ op: 'create', table: 'reports', fields: { report_code: 'R-1', summary: 42 } }], 'TYPE'],
  ]) {
    await assert.rejects(compileA(fx, operations), { code }, JSON.stringify(operations));
  }
  const fxB = await fixtureB();
  await assert.rejects(compileProposal({
    definition: fxB.definition, data: fxB.board, baseRevision: 5, task: fxB.task, runId: 'run-1',
    summary: '错误类型', operations: [{ op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-X', sku: 'A', qty: '4' } }],
  }, depsFor(fxB, { newRowId: rowIds() })), { code: 'TYPE' });
  await assert.rejects(compileProposal({
    definition: fxB.definition, data: fxB.board, baseRevision: 5, task: fxB.task, runId: 'run-1',
    summary: '越界', operations: [{ op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-X', sku: 'A', qty: 0 } }],
  }, depsFor(fxB, { newRowId: rowIds() })), { code: 'TYPE' });
  assert.equal(JSON.stringify(fx.board), JSON.stringify(boardA()));
  assert.equal(JSON.stringify(fxB.board), JSON.stringify(boardB()));
});

test('new row ids are stable, unique and must not collide or be malformed', async () => {
  const fx = await fixtureA();
  let n = 0;
  const deps = depsFor(fx, { newBuild: undefined, newRowId: () => `r_fixed_${++n}` });
  const ops = [
    { op: 'create', table: 'reports', fields: { report_code: 'R-1', content: 'a' } },
    { op: 'create', table: 'reports', fields: { report_code: 'R-2', content: 'b' } },
  ];
  const first = await compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: fx.task, runId: 'run-1', summary: '两行', operations: ops }, deps);
  assert.deepEqual(first.operations.map(op => op.rowId), ['r_fixed_1', 'r_fixed_2']);
  assert.deepEqual(await materializeProposalActions(first, fx.task, { storage: fx.storage }), [
    { type: 'add', table: 'reports', id: 'r_fixed_1', values: { report_code: 'R-1', content: 'a' } },
    { type: 'add', table: 'reports', id: 'r_fixed_2', values: { report_code: 'R-2', content: 'b' } },
  ]);
  await assert.rejects(compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: fx.task, runId: 'run-1', summary: '冲突', operations: ops },
    depsFor(fx, { newRowId: () => 'r_same' })), { code: 'DUPLICATE' });
  await assert.rejects(compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: fx.task, runId: 'run-1', summary: '坏 ID', operations: [ops[0]] },
    depsFor(fx, { newRowId: () => 'bad id' })), { code: 'INVALID' });
  await assert.rejects(compileA(fx, [{ op: 'create', table: 'reports', fields: {} }]), { code: 'INVALID' });
});

test('operation structure, counts, targets and bounds fail closed', async () => {
  const fx = await fixtureA();
  const update = { op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' };
  const invalid = [
    [],
    Array.from({ length: 17 }, () => update),
    [{ op: 'delete', table: 'contracts', id: 'c1' }],
    [{ ...update, extra: true }],
    [{ op: 'update', table: 'contracts', id: 'missing', field: 'risk_level', value: '中' }],
    [update, update],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '低' }],
    [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level' }],
    [{ op: 'create', table: 'reports', fields: [] }],
  ];
  for (const operations of invalid) {
    await assert.rejects(compileA(fx, operations), error => ['INVALID', 'LIMIT', 'REFERENCE'].includes(error.code), JSON.stringify(operations).slice(0, 300));
  }
});

test('values allow only bounded literals or this task draft references with verified sha', async () => {
  const fx = await fixtureA();
  const update = value => [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value }];
  for (const [value, code] of [
    ['x'.repeat(8193), 'LIMIT'],
    [{ foo: 1 }, 'INVALID'],
    [[1], 'INVALID'],
    [{ draftId: 'draft-report', revision: 99 }, 'STALE'],
    [{ draftId: 'other-task-draft', revision: 1 }, 'FORBIDDEN'],
    [{ draftId: 'draft-report', revision: 1, extra: 1 }, 'INVALID'],
    [{ draftId: 'draft-report' }, 'INVALID'],
    [undefined, 'INVALID'],
  ]) {
    const operations = update(value);
    await assert.rejects(compileA(fx, operations), { code }, JSON.stringify(value));
  }
  await assert.rejects(compileProposal({
    definition: fx.definition, data: fx.board, baseRevision: 4, task: fx.task, runId: 'run-1', summary: '重复修订', operations: update('中'),
  }, depsFor(fx)), { code: 'STALE' });
  const tampered = memoryStorage();
  let task = makeTask({
    id: 'task-t', templateKey: 'review_contract', roleKey: 'contract_reviewer', status: 'running',
    runs: [makeRun({ id: 'run-1', taskId: 'task-t', baseRevision: 3, status: 'running' })],
  });
  task = (await writeDraftRevision(task, { action: 'create', draftId: 'draft-report', text: '原文' },
    { storage: tampered, runId: 'run-1', now: () => NOW - 10 })).task;
  const sha = task.drafts[0].revisions[0].sha256;
  tampered.map.set(sha, { ...tampered.map.get(sha), content: '被篡改' });
  await assert.rejects(compileProposal({
    definition: fx.definition, data: fx.board, baseRevision: 3, task, runId: 'run-1', summary: '草稿被篡改',
    operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R-1', content: { draftId: 'draft-report', revision: 1 } } }],
  }, { readDraftBlob: key => tampered.get(key), now: () => NOW, newId: () => 'proposal-bad', newRowId: rowIds() }), { code: 'STALE' });
  // The same reference may be used by more than one field and is recorded once.
  const fx2 = await fixtureA();
  const proposal = await compileA(fx2, [
    { op: 'create', table: 'reports', fields: { report_code: 'R-1', content: { draftId: 'draft-report', revision: 1 } } },
    { op: 'create', table: 'reports', fields: { report_code: 'R-2', summary: '摘要', content: { draftId: 'draft-report', revision: 1 } } },
  ]);
  assert.equal(proposal.draftRefs.length, 1);
  const actions = await materializeProposalActions(proposal, fx2.task, { storage: fx2.storage });
  assert.equal(actions.length, 2);
  assert.equal(actions[0].values.content, fx2.draftText);
  assert.equal(actions[1].values.content, fx2.draftText);
});

test('summary/reason/locators/task/run preconditions are strict', async () => {
  const fx = await fixtureA();
  const update = [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }];
  for (const extras of [
    { summary: '' }, { summary: 'x'.repeat(1001) }, { summary: undefined },
    { reason: 'x'.repeat(2001) }, { reason: 5 },
    { sourceLocators: [{ path: '/etc/passwd' }] },
    { sourceLocators: [{ path: '../outside.md' }] },
    { sourceLocators: [{ path: 'a', receipt: 'r' }] },
    { sourceLocators: [{ path: 'a', root: '/tmp' }] },
    { sourceLocators: Array.from({ length: 65 }, () => ({ path: 'a.md' })) },
  ]) {
    await assert.rejects(compileA(fx, update, extras), error => ['INVALID', 'LIMIT'].includes(error.code), JSON.stringify(extras).slice(0, 200));
  }
  const paused = clone(fx.task); paused.status = 'paused';
  await assert.rejects(compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: paused, runId: 'run-1', summary: 'x', operations: update }, depsFor(fx)), { code: 'INVALID' });
  const ended = clone(fx.task); ended.runs[0].status = 'completed'; ended.runs[0].endedAt = NOW;
  await assert.rejects(compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: ended, runId: 'run-1', summary: 'x', operations: update }, depsFor(fx)), { code: 'INVALID' });
  await assert.rejects(compileProposal({ definition: fx.definition, data: fx.board, baseRevision: 3, task: fx.task, runId: 'missing', summary: 'x', operations: update }, depsFor(fx)), { code: 'REFERENCE' });
  const plain = sampleDefinition(); delete plain.extensions; delete plain.execution;
  await assert.rejects(compileProposal({ definition: plain, data: fx.board, baseRevision: 3, task: fx.task, runId: 'run-1', summary: 'x', operations: update }, depsFor(fx)), { code: 'INVALID' });
  const noRole = clone(fx.definition); noRole.execution.tasks = noRole.execution.tasks.filter(task => task.key !== 'review_contract');
  await assert.rejects(compileProposal({ definition: noRole, data: fx.board, baseRevision: 3, task: fx.task, runId: 'run-1', summary: 'x', operations: update }, depsFor(fx)), { code: 'STALE' });
});

test('stage enforces four open proposals and retains only eight terminal history entries', async () => {
  const fx = await fixtureA();
  const update = [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }];
  const full = clone(fx.task);
  full.proposals = Array.from({ length: 4 }, (_, i) => makeProposal(full, `open-${i}`));
  assert.doesNotThrow(() => validateTask(full));
  const input = { definition: fx.definition, data: fx.board, baseRevision: 3, task: full, runId: 'run-1', summary: '第五个', operations: update };
  await assert.rejects(stageProposal(input, depsFor(fx, { newRowId: rowIds() })), { code: 'CAPACITY' });
  assert.equal(full.proposals.length, 4);

  const history = clone(fx.task);
  history.proposals = Array.from({ length: 8 }, (_, i) => makeProposal(history, `old-${i}`, {
    status: 'rejected', createdAt: 1000 + i, updatedAt: 1000 + i,
  }));
  assert.doesNotThrow(() => validateTask(history));
  const staged = await stageProposal({
    definition: fx.definition, data: fx.board, baseRevision: 3, task: history, runId: 'run-1', summary: '新提案', operations: update,
  }, depsFor(fx, { newRowId: rowIds() }));
  assert.equal(history.proposals.length, 8, 'input task is not mutated');
  assert.equal(staged.task.proposals.length, 8);
  assert.equal(staged.task.proposals.some(item => item.id === 'old-0'), false);
  assert.equal(staged.task.proposals.filter(item => item.status === 'rejected').length, 7);
  assert.equal(staged.task.proposals.filter(item => item.status === 'pending').length, 1);
  assert.equal(staged.proposal.status, 'pending');
  assert.doesNotThrow(() => validateTask(staged.task));
});

test('materialize rebuilds the same actions but rejects tampered proposal or blob references', async () => {
  const fx = await fixtureA();
  const ops = [
    { op: 'create', table: 'reports', fields: { report_code: 'R-1', content: { draftId: 'draft-report', revision: 1 } } },
    { op: 'update', table: 'contracts', id: 'c1', field: 'status', value: '已审' },
  ];
  const proposal = await compileA(fx, ops);
  const first = await materializeProposalActions(proposal, fx.task, { storage: fx.storage });
  const second = await materializeProposalActions(proposal, fx.task, { readDraftBlob: sha => fx.storage.get(sha) });
  assert.deepEqual(first, second);
  const wrongSha = clone(proposal);
  wrongSha.draftRefs[0].sha256 = 'f'.repeat(64);
  await assert.rejects(materializeProposalActions(wrongSha, fx.task, { storage: fx.storage }), { code: 'STALE' });
  const wrongOps = clone(proposal);
  wrongOps.operations[0].fields.content.revision = 2;
  await assert.rejects(materializeProposalActions(wrongOps, fx.task, { storage: fx.storage }), { code: 'INVALID' });
  const wrongDraft = clone(proposal);
  wrongDraft.draftRefs[0].chars += 1;
  await assert.rejects(materializeProposalActions(wrongDraft, fx.task, { storage: fx.storage }), { code: 'STALE' });
  const fx2 = await fixtureA();
  const proposal2 = await compileA(fx2, ops);
  const sha = proposal2.draftRefs[0].sha256;
  fx2.storage.map.set(sha, { ...fx2.storage.map.get(sha), content: 'tampered' });
  await assert.rejects(materializeProposalActions(proposal2, fx2.task, { storage: fx2.storage }), { code: 'STALE' });
});

test('materialize accepts only pending, committing or uncertain proposals', async () => {
  const fx = await fixtureA();
  const proposal = await compileA(fx, [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }]);
  const commit = { requestId: `tc_${proposal.id}`, payloadDigest: 'a'.repeat(64), startedAt: NOW };
  for (const status of ['pending', 'committing', 'uncertain']) {
    const candidate = { ...proposal, status, ...(status === 'pending' ? {} : { commit }) };
    const actions = await materializeProposalActions(candidate, fx.task, { storage: fx.storage });
    assert.equal(actions.length, 1);
  }
  for (const status of ['committed', 'rejected', 'stale', 'withdrawn']) {
    const candidate = {
      ...proposal, status,
      ...(status === 'committed'
        ? { commit, resultRevision: fx.baseRevision + 1 }
        : status === 'stale' ? {} : {}),
    };
    await assert.rejects(materializeProposalActions(candidate, fx.task, { storage: fx.storage }), { code: 'INVALID' });
  }
});
