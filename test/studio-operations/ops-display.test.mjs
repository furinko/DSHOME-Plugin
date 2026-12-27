import test from 'node:test';
import assert from 'node:assert/strict';
import { createOperations, usageText, budgetText } from '../../src/dshome/platform/studio/client/operations.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh, translator } from '../../src/dshome/platform/studio/client/locale.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime, wait } from '../studio-tasks/runtime.mjs';

const tr = key => studioZh['studio' + key] ?? key;

function makeDefinition({ withTriggers = false, labelField = 'name' } = {}) {
  return validateDefinition({
    version: 3, name: '合同台账',
    extensions: [{ key: 'operations', version: 1 }],
    tables: [
      { key: 'contracts', label: '合同台账', primary: 'code', fields: [
        { key: 'code', label: '编号', type: 'text' },
        { key: 'name', label: '名称', type: 'text' },
        { key: 'title', label: '合同标题', type: 'text' },
        { key: 'risk', label: '风险等级', type: 'text' },
      ] },
      { key: 'plain', label: '简表', fields: [
        { key: 'code', label: '编码', type: 'text' }, { key: 'memo', label: '备注', type: 'text' },
      ] },
      { key: 'bare', label: '裸表', fields: [{ key: 'memo', label: '备注', type: 'text' }] },
    ],
    views: [
      { key: 'v_contracts', title: '合同', kind: 'table', table: 'contracts', ...(labelField ? { labelField } : {}) },
      { key: 'v_plain', title: '简表', kind: 'table', table: 'plain' },
      { key: 'v_bare', title: '裸表', kind: 'table', table: 'bare' },
    ],
    operations: [
      { key: 'review', label: '起草复核意见', table: 'contracts', input: { fields: ['code', 'risk'] },
        instruction: '给出风险复核意见。', output: { fields: [{ field: 'risk' }] }, limits: { timeoutMs: 1000, maxOutputChars: 2000 }, approval: 'required' },
      { key: 'checkPlain', label: '简表核对', table: 'plain', input: { fields: ['code'] },
        instruction: '核对简表。', output: { fields: [{ field: 'code' }] }, limits: { timeoutMs: 1000, maxOutputChars: 2000 }, approval: 'required' },
      { key: 'checkBare', label: '裸表核对', table: 'bare', input: { fields: ['memo'] },
        instruction: '核对裸表。', output: { fields: [{ field: 'memo' }] }, limits: { timeoutMs: 1000, maxOutputChars: 2000 }, approval: 'required' },
    ],
    ...(withTriggers ? { triggers: [{ key: 'risk_hit', label: '风险变更', operation: 'review', on: { type: 'edit', field: 'risk', to: '高' } }] } : {}),
  });
}

function baseBoard(definition) {
  return {
    id: 'b-ops-display', name: '合同台账', revision: 3, archived: false, definition,
    data: {
      contracts: [
        { _id: 'c-1001', code: 'HT-2026-001', name: '星海传媒版权授权合同', title: '补充合同标题', risk: '低' },
        { _id: 'c-1002', code: 'HT-2026-002', name: '云帆科技技术服务协议', title: '云帆标题', risk: '高' },
      ],
      plain: [{ _id: 'p-1', code: 'P-001', memo: '简表备注' }],
      bare: [{ _id: 'b-1', memo: '只有备注字段' }],
    },
    base: {}, bindings: {}, evidence: [],
  };
}

function makeRun(overrides = {}) {
  return {
    runId: 'run-default', boardId: 'b-ops-display', operation: 'review', rowId: 'c-1001',
    baseRevision: 3, provider: 'deepseek-account', model: 'deepseek-flash', status: 'proposed',
    createdAt: 1, updatedAt: 2, elapsedMs: 10,
    events: [{ status: 'proposed', at: 2 }],
    diff: [{ table: 'contracts', id: 'c-1001', field: 'risk', old: '低', new: '中' }],
    usage: { available: true, inputTokens: 1820, outputTokens: 460, cacheReadTokens: 640, totalTokens: 2280 },
    ...overrides,
  };
}

function makeBudget(overrides = {}) {
  return {
    limits: { maxCallsPerHour: null, maxMakerStepsPerHour: null, maxTaskStepsPerHour: null, maxTokensPerHour: null },
    used: { calls: 6, makerSteps: 0, taskSteps: 0, tokens: 18400 },
    reserved: { tokens: 0 }, activeCalls: 0,
    remaining: { calls: null, makerSteps: null, taskSteps: null, tokens: null },
    ...overrides,
  };
}

async function mountOps(t, { runs = [], budget, definition, boardData, locked = false, locale = 'zh' } = {}) {
  const definitionObj = definition ?? makeDefinition();
  const board = { ...baseBoard(definitionObj), ...(boardData ? { data: boardData } : {}) };
  const calls = [];
  const api = {
    async ai() { return { models: [{ provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash' }] }; },
    async studio(req) {
      calls.push(structuredClone(req));
      if (req.action === 'operationList') return { runs: structuredClone(runs), budget: structuredClone(budget ?? makeBudget()) };
      if (req.action === 'triggerStatus') return { armed: [], budget: structuredClone(budget ?? makeBudget()), pending: { [board.id]: runs.filter(r => r.status === 'proposed').length }, runs: structuredClone(runs) };
      if (req.action === 'operationPoll') {
        const found = runs.find(r => r.runId === req.runId);
        return structuredClone(found ?? makeRun({ runId: req.runId }));
      }
      return { ok: true };
    },
  };
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const Operations = createOperations(runtime.React, controls(runtime.React), { pollMs: 60000 });
  const x = {
    t: translator(api, locale),
    api, locale, active: true, snap: { issue: null },
    tab: { lockOperation: () => true, unlockOperation() {}, read: () => ({ board }), replaceBoard: () => true, load() {} },
    session: { reload() {} },
  };
  runtime.mount(runtime.h(Operations, { x, board, locked }));
  for (let i = 0; i < 30; i++) {
    await runtime.settle(3);
    runtime.flush();
    const readyRuns = runtime.all(n => n.props?.['data-run']).length === runs.length;
    const readyBudget = budget === null ? true : Boolean(runtime.find(n => n.props?.['data-ops-budget'] === 'true'));
    if (readyRuns && readyBudget) break;
    await wait(5);
  }
  await runtime.settle(4);
  runtime.flush();
  return { runtime, calls, x, t: x.t };
}

function descendants(node) {
  const out = [];
  (function walk(n) {
    if (n == null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    out.push(n);
    walk(n.children);
  })(node);
  return out;
}

test('紧凑预算与紧凑用量：常驻一行摘要，完整 budgetText/usageText 放入 title，0 预留/并发不占位', async t => {
  const budget = makeBudget();
  const runs = [
    makeRun({ runId: 'r-ok', usage: { available: true, inputTokens: 1820, outputTokens: 460, cacheReadTokens: 640, totalTokens: 2280 } }),
    makeRun({ runId: 'r-unavail', rowId: 'c-1002', status: 'failed', diff: [], error: { code: 'OVER_BUDGET', message: 'x' }, usage: { available: false } }),
    makeRun({ runId: 'r-pending', rowId: 'c-1002', status: 'running', diff: [], usage: null }),
  ];
  const { runtime } = await mountOps(t, { runs, budget });

  const budgetEl = runtime.find(n => n.props?.['data-ops-budget'] === 'true');
  assert.ok(budgetEl, 'data-ops-budget element rendered');
  assert.equal(runtime.textOf(budgetEl), '本小时 6 次调用 · 18.4k token');
  assert.equal(budgetEl.props.title, budgetText(tr, budget));
  assert.match(budgetEl.props.title, /模型调用预算/);

  const okUsage = runtime.find(n => n.props?.['data-run-usage'] === 'r-ok');
  assert.equal(runtime.textOf(okUsage), '共 2,280 tokens');
  assert.equal(okUsage.props.title, usageText(tr, runs[0].usage));
  assert.match(okUsage.props.title, /输入 1820/);
  assert.match(okUsage.props.title, /合计 2280/);

  const unavailUsage = runtime.find(n => n.props?.['data-run-usage'] === 'r-unavail');
  assert.equal(runtime.textOf(unavailUsage), usageText(tr, runs[1].usage));
  assert.match(runtime.textOf(unavailUsage), /用量不可用（provider 未返回）/);

  const pendingUsage = runtime.find(n => n.props?.['data-run-usage'] === 'r-pending');
  assert.equal(runtime.textOf(pendingUsage), usageText(tr, null));

  // Finite limits + positive reserved/active; then zero reserved/active omitted from visible line only.
  const finite = makeBudget({
    limits: { maxCallsPerHour: 50, maxMakerStepsPerHour: null, maxTaskStepsPerHour: null, maxTokensPerHour: 50000 },
    reserved: { tokens: 500 }, activeCalls: 1,
  });
  const { runtime: rt2 } = await mountOps(t, { runs: [], budget: finite });
  const b2 = rt2.find(n => n.props?.['data-ops-budget'] === 'true');
  assert.match(rt2.textOf(b2), /6\/50 次/);
  assert.match(rt2.textOf(b2), /18\.4k\/50k token/);
  assert.match(rt2.textOf(b2), /预留 500 · 并发中 1/);
  assert.equal(b2.props.title, budgetText(tr, finite));

  const zeroRes = makeBudget({
    limits: { maxCallsPerHour: 50, maxMakerStepsPerHour: null, maxTaskStepsPerHour: null, maxTokensPerHour: 50000 },
    reserved: { tokens: 0 }, activeCalls: 0,
  });
  const { runtime: rt3 } = await mountOps(t, { runs: [], budget: zeroRes });
  const b3 = rt3.find(n => n.props?.['data-ops-budget'] === 'true');
  assert.equal(rt3.textOf(b3).includes('预留'), false, 'zero reserved omitted from compact line');
  assert.equal(rt3.textOf(b3).includes('并发中'), false, 'zero activeCalls omitted from compact line');
  assert.match(b3.props.title, /预留 0/);
  assert.match(b3.props.title, /并发中 0/);
});

test('提案卡标题使用业务标签（labelField > primary > title/name/code > rowId），状态胶囊、短模型与按钮原文保留', async t => {
  const def = makeDefinition({ labelField: 'name' });
  const runs = [
    makeRun({ runId: 'run-label-field', rowId: 'c-1001' }),
    makeRun({ runId: 'run-primary', operation: 'checkPlain', rowId: 'p-1', diff: [] }),
    makeRun({ runId: 'run-bare-fallback', operation: 'checkBare', rowId: 'b-1', diff: [] }),
    makeRun({ runId: 'run-missing-row', rowId: 'HT-404', diff: [] }),
  ];
  const { runtime } = await mountOps(t, { runs, definition: def });

  const cardOf = id => runtime.find(n => n.props?.['data-run'] === id);
  const titleIn = id => descendants(cardOf(id)).find(n => n.props?.className === 'wsc-ops-run-title');

  const t1 = titleIn('run-label-field');
  assert.equal(runtime.textOf(t1), '星海传媒版权授权合同', 'view.labelField (name) beats table.primary (code)');
  assert.equal(t1.props.title, 'c-1001', 'rowId kept in title attribute, not main heading text');
  assert.equal(runtime.textOf(t1).includes('c-1001'), false);

  const t2 = titleIn('run-primary');
  assert.equal(runtime.textOf(t2), 'P-001', 'table.primary used when view has no labelField');
  assert.equal(t2.props.title, 'p-1');

  const t3 = titleIn('run-bare-fallback');
  assert.equal(runtime.textOf(t3), 'b-1', 'falls back to rowId when row has none of label fields');
  const t4 = titleIn('run-missing-row');
  assert.equal(runtime.textOf(t4), 'HT-404', 'missing row falls back to run.rowId');

  const card1 = cardOf('run-label-field');
  const cardText = runtime.textOf(card1);
  assert.ok(cardText.includes('起草复核意见'), 'job label shown in secondary text');
  assert.ok(cardText.includes('deepseek-flash'), 'short model name shown');
  assert.ok(cardText.includes('待审提案'), 'original status text preserved in status pill');
  const modelEl = runtime.all(n => String(n.props?.className || '').includes('wsc-ops-model'))[0];
  assert.equal(modelEl.props.title, 'deepseek-account / deepseek-flash');
  assert.ok(runtime.textOf(card1).includes('确认写回') && runtime.textOf(card1).includes('丢弃提案'));
  assert.ok(runtime.textOf(card1).includes('停止'), 'active/proposed stop action retained');
});

test('run 分组顺序 proposed→active→history、历史卡不进闭合 details、diff 在 usage 前且高亮 new 列', async t => {
  const def = makeDefinition({ withTriggers: true });
  const runs = [
    makeRun({ runId: 'hist-1', status: 'confirmed', diff: [], usage: { available: true, totalTokens: 50 } }),
    makeRun({ runId: 'active-1', status: 'running', diff: [], usage: null }),
    makeRun({ runId: 'prop-b', rowId: 'c-1002', status: 'proposed' }),
    makeRun({ runId: 'hist-2', status: 'discarded', diff: [] }),
    makeRun({ runId: 'prop-a', rowId: 'c-1001', status: 'proposed' }),
  ];
  const { runtime } = await mountOps(t, { runs, definition: def });

  const runOrder = runtime.all(n => n.props?.['data-run']).map(n => n.props['data-run']);
  assert.deepEqual(runOrder, ['prop-b', 'prop-a', 'active-1', 'hist-1', 'hist-2'], 'groups ordered proposed, active, history with stable relative order');

  const groups = runtime.all(n => n.props?.['data-ops-group']).map(n => n.props['data-ops-group']);
  assert.deepEqual(groups, ['proposed', 'active', 'history']);
  assert.ok(runtime.text().includes('待确认提案 · 2'));
  assert.ok(runtime.text().includes('进行中 · 1'));
  assert.ok(runtime.text().includes('历史记录 · 2'));

  // History stays directly mounted and visible (no collapsed details wrapper hiding finished runs).
  assert.equal(runtime.find(n => n.type === 'details' && String(n.props?.className || '').includes('ops')), undefined);
  const histCard = runtime.find(n => n.props?.['data-run'] === 'hist-1');
  assert.ok(String(histCard.props.className).includes('wsc-ops-history-run'));
  assert.ok(runtime.text().includes('已确认写回'));

  // diff table appears before usage inside proposal card; new value chip wraps original .wsc-text span.
  const card = runtime.find(n => n.props?.['data-run'] === 'prop-b');
  const inside = descendants(card);
  const diffIdx = inside.findIndex(n => n.type === 'table' && n.props?.className === 'wsc-diff');
  const usageIdx = inside.findIndex(n => n.props?.['data-run-usage'] === 'prop-b');
  assert.ok(diffIdx > 0 && usageIdx > 0 && diffIdx < usageIdx, `diff (${diffIdx}) renders before usage (${usageIdx}) inside card`);
  const chip = runtime.find(n => n.props?.className === 'wsc-diff-new');
  assert.ok(chip, 'new value chip wrapper present');
  assert.equal(runtime.textOf(chip), '中');
  const innerTextSpan = runtime.all(n => n.props?.className === 'wsc-text').find(n => runtime.textOf(n) === '中');
  assert.ok(innerTextSpan, 'original wsc-text span preserved inside chip');
  assert.equal(runtime.all(n => n.type === 'table' && n.props?.className === 'wsc-diff').length, 2, 'both proposed runs render diff tables');
  const ths = descendants(card).filter(n => n.type === 'th' && n.props?.scope === 'col').map(n => runtime.textOf(n));
  assert.deepEqual(ths, ['字段', '当前值', '提案值'], 'diff column headers unchanged inside card');

  // OpsHint compact summary with full tooltip; trigger inputs and arm controls remain directly visible.
  const hint = runtime.find(n => typeof n.props?.className === 'string' && n.props.className.includes('wsc-ops-hint'));
  assert.ok(hint);
  assert.equal(runtime.textOf(hint), '仅生成提案 · 确认后写回');
  assert.equal(hint.props.title, tr('OpsHint'));
  assert.match(hint.props.title, /作业只产出字段差异提案，不会自动写回/);
  assert.equal(runtime.text().includes(tr('OpsHint')), false, 'long OpsHint paragraph no longer occupies a body line');

  assert.ok(runtime.find(n => n.props?.['data-triggers'] === 'panel'));
  assert.ok(runtime.find(n => n.props?.['data-trigger'] === 'risk_hit'));
  assert.ok(runtime.find(n => n.props?.['data-trigger-arm'] === 'risk_hit'));
  assert.ok(runtime.find(n => n.props?.['aria-label'] && String(n.props['aria-label']).startsWith(tr('OpsTriggerBudgetCalls'))));
});

test('Operations 英文 locale 下紧凑预算/用量摘要可读', async t => {
  const budget = makeBudget({ limits: { maxCallsPerHour: 50, maxTokensPerHour: null } });
  const run = makeRun({ runId: 'r-en', usage: { available: true, inputTokens: 1000, outputTokens: 280, totalTokens: 1280 } });
  const { runtime, t: enT } = await mountOps(t, { runs: [run], budget, locale: 'en' });
  const b = runtime.find(n => n.props?.['data-ops-budget'] === 'true');
  assert.match(runtime.textOf(b), /Hourly 6\/50 calls/);
  assert.match(runtime.textOf(b), /18\.4k tokens/);
  assert.equal(b.props.title, budgetText(enT, budget));
  assert.ok(b.props.title.includes('Calls 6/50'), 'English full budget tooltip');
  const u = runtime.find(n => n.props?.['data-run-usage'] === 'r-en');
  assert.equal(runtime.textOf(u), 'Total 1,280 tokens');
  assert.equal(u.props.title, usageText(enT, run.usage));
  assert.match(u.props.title, /Total 1280/);
});
