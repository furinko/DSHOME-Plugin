import test from 'node:test';
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTaskTools } from '../../src/dshome/platform/studio/execution/tools.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import {
  createKernelHarness, boardB, boardA, restockRequest, startRequest, waitTask,
} from './task-fixtures.mjs';
import { sampleDefinition } from './fixtures.mjs';

const SAFE_RESULT_CODES = new Set([
  'INVALID', 'FORBIDDEN', 'REFERENCE', 'STALE', 'LIMIT', 'CAPACITY', 'DUPLICATE', 'READONLY',
  'TRANSITION', 'TYPE', 'RANGE', 'MISSING', 'CONDITION', 'UNAVAILABLE', 'UNCERTAIN', 'CANCELLED',
  'DENIED', 'TOOL_FAILED', 'CONTENT', 'FILE', 'ENCODING', 'TABLE', 'EMPTY', 'REVOKED', 'RECEIPT',
  'OVER_BUDGET', 'INTERRUPTED',
]);

function assertModelVisibleFailure(result) {
  assert.equal(result.ok, false);
  assert.equal(typeof result.code, 'string');
  assert.match(result.code, /^[A-Z_]{2,32}$/u, 'code must survive the real adapter regex unchanged');
  assert.ok(SAFE_RESULT_CODES.has(result.code), `outward code must be in SAFE: ${result.code}`);
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0 && result.error.length <= 400);
  assert.doesNotMatch(result.error, /[A-Za-z]:[\\/]|\\\\/u, 'error text must not contain local paths');
}

function findCall(task, name) {
  const calls = task.runs.flatMap(run => run.steps).flatMap(step => step.toolCalls).filter(call => call.name === name);
  return calls;
}

test('proposal_stage schema and description expose operation shapes, sources receipt rule and value draft refs', async t => {
  const tools = createTaskTools({
    role: { grants: { read: [], draftWrite: true, projectRead: false, propose: { create: [{ table: 'reports', fields: ['report_code'] }], update: [{ table: 'contracts', fields: ['risk_level'] }] } } },
    board: { definition: sampleDefinition() }, baseRevision: 1,
    limits: { maxSteps: 8, maxCalls: 8, timeoutMs: 60000, maxTokensPerRun: 80000 },
    callbacks: { hasProjectSource: () => false, evaluate: () => ({ rows: {} }), readDraft: async () => ({}), writeDraft: async () => ({ ok: true }), stageProposal: async () => ({ ok: true }), updatePlan: async () => ({ ok: true }) },
    hasProjectSource: false, alive: () => true,
  });
  const stage = tools.find(tool => tool.name === 'proposal_stage');
  assert.ok(stage);
  assert.equal(stage.parameters.required.join(','), 'summary,operations');
  assert.equal(stage.parameters.properties.sources.items.type, 'string');
  assert.match(stage.parameters.properties.sources.description, /project_read/);
  assert.match(stage.parameters.properties.sources.description, /Omit|省略/);
  const item = stage.parameters.properties.operations.items;
  assert.equal(item.type, 'object');
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.properties.op.enum, ['create', 'update']);
  for (const key of ['op', 'table', 'fields', 'id', 'field', 'value']) assert.ok(item.properties[key], `schema declares ${key}`);
  assert.deepEqual(item.required, ['op', 'table']);
  assert.doesNotMatch(stage.description, /op "transition" is supported/);
  assert.match(stage.description, /never op "transition"/);
  assert.match(stage.description, /sources/);

  const draftWrite = tools.find(tool => tool.name === 'draft_write');
  assert.match(draftWrite.parameters.properties.draftId.description, /A-Za-z0-9/);
  assert.match(draftWrite.description, /expectedRevision/);
});

test('board_describe exposes enum options, transitions, primary, required, min/max/default without ungranted fields or paths', async t => {
  const definition = sampleDefinition();
  let described;
  const h = await createKernelHarness(t, {
    definition,
    data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress?.({ type: 'step', step: 1, maxSteps: options.maxSteps });
      const describe = options.tools.find(tool => tool.name === 'board_describe');
      described = await describe.execute({}, options.signal);
      return '已读取说明';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id, task => ['completed', 'failed', 'cancelled'].includes(task.status));
  assert.equal(done.task.status, 'completed', JSON.stringify(done.task.runs.map(r => ({ status: r.status, error: r.error }))));
  assert.equal(done.task.runs[0].status, 'completed');
  assert.ok(described && described.ok === true);
  const itemsRead = described.read.find(entry => entry.table === 'items');
  assert.ok(itemsRead);
  assert.equal(itemsRead.primary, 'sku');
  const statusField = itemsRead.fields.find(field => field.key === 'restock_status');
  assert.deepEqual(statusField.options, ['待补货', '已下单']);
  assert.deepEqual(statusField.transitions, [['待补货', '已下单']]);
  assert.equal(statusField.default, '待补货');
  const poCreate = described.create.find(entry => entry.table === 'purchase_orders');
  const qty = poCreate.fields.find(field => field.key === 'qty');
  assert.equal(qty.min, 1);
  assert.ok(!poCreate.fields.some(field => field.key === 'shortage' || field.key === 'locked'));
  assert.equal(JSON.stringify(described).includes('sourceRoot'), false);
});

test('board_query allows _id in fields and where while keeping ungranted business fields FORBIDDEN', async t => {
  const seen = {};
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      const query = options.tools.find(tool => tool.name === 'board_query');
      seen.eq = await query.execute({
        table: 'items', fields: ['_id', 'sku'], where: [{ field: '_id', op: 'eq', value: 'i2' }],
      });
      seen.in = await query.execute({
        table: 'items', fields: ['sku'], where: [{ field: '_id', op: 'in', value: ['i1', 'i3'] }],
      });
      seen.badWhere = await query.execute({ table: 'items', where: [{ field: 'secret_field', op: 'eq', value: 'x' }] });
      seen.dupFields = await query.execute({ table: 'items', fields: ['sku', 'sku'] });
      return 'done';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id);
  assert.equal(done.task.status, 'completed');
  assert.equal(seen.eq.ok, true);
  assert.deepEqual(seen.eq.rows, [{ _id: 'i2', sku: 'B' }]);
  assert.equal(seen.in.ok, true);
  assert.deepEqual(seen.in.rows.map(row => row._id), ['i1', 'i3']);
  assert.deepEqual([seen.badWhere.ok, seen.badWhere.code], [false, 'FORBIDDEN']);
  assertModelVisibleFailure(seen.dupFields);
  assert.equal(seen.dupFields.code, 'INVALID');
  assert.equal(seen.dupFields.path, 'fields');
});

test('proposal_stage returns SAFE codes with exact field paths and actionable reasons recorded identically in ledger', async t => {
  const results = [];
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress({ type: 'step', step: 1, maxSteps: options.maxSteps });
      const stage = options.tools.find(tool => tool.name === 'proposal_stage');
      const run = async args => {
        options.onProgress({ type: 'tool', name: 'proposal_stage', step: 1 });
        const r = await stage.execute(args, options.signal);
        options.onProgress({ type: 'result', name: 'proposal_stage', ok: r.ok !== false, ...(r.ok === false ? { code: r.code } : {}), step: 1 });
        results.push(r);
        return r;
      };
      // Deliberate model mistakes that previously produced bare INVALID / RECEIPT or TOOL_FAILED.
      await run({
        summary: '表名当回执', sources: ['items', 'purchase_orders'],
        operations: [{ op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-1', sku: 'A', qty: 4 } }],
      });
      await run({
        summary: 'update 误传 fields', operations: [
          { op: 'create', table: 'purchase_orders', fields: { po_code: 'PO-1', sku: 'A', qty: 4 } },
          { op: 'update', table: 'items', id: 'i1', fields: { restock_status: '已下单' } },
        ],
      });
      await run({ summary: '误用 transition 操作', operations: [{ op: 'transition', table: 'items', id: 'i1', field: 'restock_status', to: '已下单' }] });
      await run({ summary: 'create 漏主键 po_code', operations: [{ op: 'create', table: 'purchase_orders', fields: { sku: 'A', qty: 4 } }] });
      await run({ summary: '非法状态迁移', operations: [{ op: 'update', table: 'items', id: 'i1', field: 'restock_status', value: '已收货' }] });
      await run({ summary: '越权更新字段', operations: [{ op: 'update', table: 'items', id: 'i1', field: 'sku', value: 'Z' }] });
      return '已根据错误提示总结';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id, task => task.runs[0].steps.length > 0 && task.proposals.length === 0 && task.runs[0].status === 'completed');
  assert.equal(results.length, 6);
  for (const r of results) assertModelVisibleFailure(r);

  const [receipt, wrongFields, wrongOp, missingPrimary, badTransition, forbidden] = results;
  assert.equal(receipt.code, 'RECEIPT');
  assert.equal(receipt.path, 'sources');
  assert.match(receipt.error, /project_read/);
  assert.match(receipt.error, /省略 sources/);

  assert.equal(wrongFields.code, 'INVALID');
  assert.ok(wrongFields.path.startsWith('operations[1]'), wrongFields.path);
  assert.ok(wrongFields.error.includes(wrongFields.path));

  assert.equal(wrongOp.code, 'INVALID');
  assert.equal(wrongOp.path, 'operations[0].op');

  assert.equal(missingPrimary.code, 'MISSING');
  assert.match(missingPrimary.path, /po_code/);
  assert.match(missingPrimary.error, /主键/);

  assert.equal(badTransition.code, 'TRANSITION');
  assert.ok(badTransition.error.length > 10);

  assert.equal(forbidden.code, 'FORBIDDEN');
  assert.equal(forbidden.path, 'operations[0].field');

  // Ledger timeline codes equal the codes returned to the model (no collapse to TOOL_FAILED).
  const ledgerFailed = findCall(done.task, 'proposal_stage');
  assert.equal(ledgerFailed.length, 6);
  assert.deepEqual(ledgerFailed.map(call => call.code), results.map(r => r.code));
  assert.ok(ledgerFailed.every(call => call.code !== 'TOOL_FAILED'));
});

test('draft_write validation surfaces draftId format, expectedRevision rules and draft existence reasons', async t => {
  const out = [];
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      const dw = options.tools.find(tool => tool.name === 'draft_write');
      for (const args of [
        { action: 'create', draftId: '中文 草稿', text: '正文' },
        { action: 'create', draftId: 'ok_id', expectedRevision: 1, text: '正文' },
        { action: 'append', draftId: 'ok_id', text: '追加' },
        { action: 'append', draftId: 'not_here', expectedRevision: 1, text: '追加' },
        { action: 'create', draftId: 'dup_id', title: 't', text: '一' },
        { action: 'create', draftId: 'dup_id', title: 't', text: '二' },
      ]) out.push(await dw.execute(args, options.signal));
      return 'done';
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision));
  const done = await waitTask(h, h.board.id, started.task.id, task => ['completed', 'failed', 'cancelled'].includes(task.status));
  assert.equal(done.task.status, 'completed');
  assert.equal(out.length, 6);
  assert.equal(out[4].ok, true);
  for (const i of [0, 1, 2, 3, 5]) assertModelVisibleFailure(out[i]);
  assert.equal(out[0].code, 'INVALID');
  assert.equal(out[0].path, 'draftId');
  assert.match(out[0].error, /字母或数字/);
  assert.equal(out[1].code, 'INVALID');
  assert.equal(out[1].path, 'expectedRevision');
  assert.equal(out[2].code, 'INVALID');
  assert.equal(out[2].path, 'expectedRevision');
  assert.equal(out[3].code, 'REFERENCE');
  assert.match(out[3].error, /草稿不存在/);
  assert.equal(out[5].code, 'DUPLICATE');
  assert.match(out[5].error, /草稿 ID 已存在/);
});

test('project_read explains DENIED path policy (not connection auth), guides list-first, and receipts stage sources', async t => {
  const root = await realpath(fileURLToPath(new URL('../../examples/execution-demo/sample-files', import.meta.url)));
  const results = {};
  let rootLeaked = false;
  const h = await createKernelHarness(t, {
    definition: sampleDefinition(), data: boardA(),
    runTask: async (_ctx, options) => {
      const pr = options.tools.find(tool => tool.name === 'project_read');
      results.dotPath = await pr.execute({ action: 'read', path: './contracts/c-1001-review-notes.md' }, options.signal);
      results.absPath = await pr.execute({ action: 'read', path: 'D:/elsewhere/x.md' }, options.signal);
      results.noPath = await pr.execute({ action: 'read' }, options.signal);
      results.missingFile = await pr.execute({ action: 'read', path: 'contracts/no-such-file.md' }, options.signal);
      results.rootList = await pr.execute({ action: 'list' }, options.signal);
      results.listed = await pr.execute({ action: 'list', path: 'contracts' }, options.signal);
      const entry = results.listed.entries.find(item => item.path === 'contracts/c-1001-review-notes.md');
      assert.ok(entry, 'nested list finds contracts/c-1001-review-notes.md');
      results.read = await pr.execute({ action: 'read', path: entry.path }, options.signal);
      results.staged = await (async () => {
        const ps = options.tools.find(tool => tool.name === 'proposal_stage');
        return ps.execute({
          summary: '依据只读资料调整风险等级', sources: [results.read.receipt],
          operations: [{ op: 'update', table: 'contracts', id: 'c1', field: 'risk_level', value: '中' }],
        }, options.signal);
      })();
      return '完成资料审阅';
    },
  });
  const started = await h.run(startRequest(h.board.id, h.board.revision, { root, consent: true, templateKey: 'review_contract', inputs: [{ key: 'contract', rowIds: ['c1'] }] }));
  assert.equal(started.ok, true, JSON.stringify(started));
  const done = await waitTask(h, h.board.id, started.task.id);
  assert.equal(done.task.status, 'awaiting_review', JSON.stringify(done.task.runs.map(r => ({ status: r.status, error: r.error }))));

  for (const key of ['dotPath', 'absPath', 'missingFile']) {
    assertModelVisibleFailure(results[key]);
    assert.equal(results[key].code, 'DENIED');
    if (key !== 'missingFile') assert.equal(results[key].path, 'path');
    assert.doesNotMatch(results[key].error, /当前连接没有本次操作的授权/);
    assert.match(results[key].error, /相对/);
    assert.equal(JSON.stringify(results[key]).includes(root), false);
  }
  assert.match(results.missingFile.error, /授权目录内允许的相对路径/);
  assertModelVisibleFailure(results.noPath);
  assert.equal(results.noPath.code, 'INVALID');
  assert.equal(results.noPath.path, 'path');

  assert.ok(results.rootList.entries.some(item => item.path === 'contracts' && item.kind === 'directory'), 'root list is non-recursive and lists directories');
  assert.ok(Array.isArray(results.listed.entries), JSON.stringify(results.listed).slice(0, 200));
  assert.equal('receipt' in results.listed, false, 'list returns no receipts');
  assert.notEqual(results.read.ok, false, JSON.stringify(results.read).slice(0, 200));
  assert.equal(typeof results.read.receipt, 'string');
  assert.equal(results.staged.ok, true, JSON.stringify(results.staged));
  assert.equal(done.task.proposals.length, 1);
  assert.equal(done.task.proposals[0].status, 'pending');
  assert.equal(done.task.proposals[0].sourceLocators[0].path, 'contracts/c-1001-review-notes.md');
  for (const loc of done.task.proposals[0].sourceLocators) assert.equal(JSON.stringify(loc).includes(root), false);
  assert.equal(JSON.stringify(done.task.proposals).includes(root), false);
});

test('tool failure normalization blocks non-SAFE codes, numeric codes, paths and control characters from model output', async () => {
  const cases = [
    { ret: { ok: false, code: 'SHEET' }, expectCode: 'TABLE' },
    { ret: { ok: false, code: 'CYCLE' }, expectCode: 'INVALID' },
    { ret: { ok: false, code: 'WEIRD_INTERNAL_CODE' }, expectCode: 'TOOL_FAILED' },
    { ret: { ok: false, code: 'lowercase-leak' }, expectCode: 'TOOL_FAILED' },
    { ret: { ok: false, code: 25 }, expectCode: 'TOOL_FAILED' },
    { ret: { ok: false, code: 'FORMULA', path: 'operations[0].value', reason: 'operations[0].value: 失败于 C:\\Users\\kuro\\secret.md' }, expectCode: 'INVALID', path: 'operations[0].value' },
    { ret: { ok: false, code: 'INVALID', path: 'operations[0].bad key!; DROP', reason: '含\x07控制符的路径 /home/kuro/x' }, expectCode: 'INVALID' },
    { throwErr: Object.assign(new Error('operations[0].fields: 越界尝试读 \\\\server\\share'), { code: 'FORBIDDEN', path: 'operations[0].fields' }), expectCode: 'FORBIDDEN', path: 'operations[0].fields' },
  ];
  for (const c of cases) {
    const tools = createTaskTools({
      role: { grants: { read: [], draftWrite: true, projectRead: false, propose: { create: [{ table: 'reports', fields: ['report_code'] }], update: [] } } },
      board: { definition: sampleDefinition() }, baseRevision: 1,
      limits: { maxSteps: 8, maxCalls: 8, timeoutMs: 60000, maxTokensPerRun: 80000 },
      callbacks: {
        hasProjectSource: () => false, evaluate: () => ({ rows: {} }),
        writeDraft: async () => { throw c.throwErr ?? new Error('unused'); },
        stageProposal: async () => { if (c.throwErr) throw c.throwErr; return c.ret; },
        readDraft: async () => ({}), updatePlan: async () => ({ ok: true }), markOutput: () => {},
      },
      hasProjectSource: false, alive: () => true,
    });
    const stage = tools.find(tool => tool.name === 'proposal_stage');
    const r = await stage.execute({ summary: 's', operations: [{ op: 'create', table: 'reports', fields: { report_code: 'R' } }] });
    assertModelVisibleFailure(r);
    assert.equal(r.code, c.expectCode);
    if (c.path) assert.equal(r.path, c.path);
    assert.doesNotMatch(JSON.stringify(r), /kuro|server|\\\\|\x07|C:\\/u);
  }
});

test('budget and disconnect aborts record run outcome code on unexecuted tool calls instead of TOOL_FAILED', async t => {
  // Reproduces real adapter ordering: usage settles on assistant/message before tools,
  // persistUsage crosses maxTokensPerRun and aborts signal; adapter finally emits result with no code.
  let sawBudgetAbort = false;
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress({ type: 'step', step: 1, maxSteps: options.maxSteps });
      options.onUsage({ step: 1, usage: { available: true, inputTokens: 9200, cacheReadTokens: 9000, outputTokens: 200, totalTokens: 18400 } });
      options.onProgress({ type: 'tool', name: 'proposal_stage', step: 1 });
      await new Promise(resolve => setTimeout(resolve, 20));
      if (options.signal.aborted) sawBudgetAbort = true;
      // Adapter catch sees signal.aborted and rethrows without setting a tool code; finally emits result.
      options.onProgress({ type: 'result', name: 'proposal_stage', ok: false, step: 1 });
      throw Object.assign(new Error('over budget'), { code: 'AGENT_OVER_BUDGET' });
    },
  });
  const started = await h.run(restockRequest(h.board.id, h.board.revision, { limits: { maxTokensPerRun: 9000 } }));
  const done = await waitTask(h, h.board.id, started.task.id, task => task.runs[0] && !['queued', 'running'].includes(task.runs[0].status));
  assert.equal(done.task.runs[0].maxTokens, 9000);
  assert.equal(sawBudgetAbort, true, 'usage settlement aborted run signal while tool step was starting');
  assert.equal(done.task.runs[0].status, 'budget_exhausted');
  assert.equal(done.task.runs[0].error.code, 'OVER_BUDGET');
  const calls = findCall(done.task, 'proposal_stage');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, 'failed');
  assert.equal(calls[0].code, 'OVER_BUDGET', 'aborted tool call must be attributed to OVER_BUDGET, not TOOL_FAILED');
});

test('disconnect abort without adapter code labels running tool call INTERRUPTED rather than TOOL_FAILED', async t => {
  const peer = new AbortController();
  let startedTool = false;
  const h = await createKernelHarness(t, {
    data: boardB(),
    runTask: async (_ctx, options) => {
      options.onProgress({ type: 'step', step: 1, maxSteps: options.maxSteps });
      options.onProgress({ type: 'tool', name: 'draft_write', step: 1 });
      startedTool = true;
      await new Promise(resolve => {
        if (options.signal.aborted) resolve();
        else options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      await new Promise(resolve => setTimeout(resolve, 10));
      options.onProgress({ type: 'result', name: 'draft_write', ok: false, step: 1 });
      throw Object.assign(new Error('aborted'), { code: 'AGENT_ABORTED' });
    },
  });
  const started = await h.runWithAccess(restockRequest(h.board.id, h.board.revision), peer.signal);
  await waitTask(h, h.board.id, started.task.id, task => startedTool && task.runs[0].steps.some(s => s.toolCalls.length === 1));
  peer.abort();
  const done = await waitTask(h, h.board.id, started.task.id, task => task.runs[0] && !['queued', 'running'].includes(task.runs[0].status));
  const calls = findCall(done.task, 'draft_write');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].code, 'INTERRUPTED');
});
