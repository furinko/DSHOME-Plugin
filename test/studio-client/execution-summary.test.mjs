import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildExecutionSummaryModel } from '../../src/dshome/platform/studio/client/execution-summary.mjs';
import { renderExecutionSummaryNode, preview } from '../../src/dshome/platform/studio/client/preview.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { studioZh, studioEn } from '../../src/dshome/platform/studio/client/locale.mjs';
import { emptyDefinition } from '../../src/dshome/platform/studio/editor/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

const exampleUrl = new URL('../../examples/execution-demo/execution-demo.whale.json', import.meta.url);
const exampleDefinition = async () => JSON.parse(await readFile(exampleUrl, 'utf8')).definition;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
const textOf = node => {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
};
const mockUi = {
  h: (type, props, ...children) => ({ type, props: props || {}, children }),
  box: (kind, ...children) => ({ type: 'div', props: { className: `wsc-${kind}` }, children }),
  note: (...children) => ({ type: 'p', props: { className: 'wsc-note' }, children }),
};

test('buildExecutionSummaryModel maps grants, labels, flags and maxToolSteps without mutating frozen input', async () => {
  const def = deepFreeze(await exampleDefinition());
  const model = buildExecutionSummaryModel(def);
  assert.equal(model.roles.length, 2);
  assert.equal(model.tasks.length, 2);

  const reviewer = model.roles.find(role => role.key === 'contract_reviewer');
  assert.equal(reviewer.label, '合同审阅员');
  assert.equal(reviewer.projectRead, true);
  assert.equal(reviewer.draftWrite, true);
  assert.deepEqual(reviewer.limits, { maxSteps: 10, maxToolSteps: 9, maxCalls: 8, timeoutMs: 120000, maxTokensPerRun: 48000 });
  assert.equal(reviewer.read[0].tableLabel, '合同');
  assert.deepEqual(reviewer.update, [{ table: 'contracts', tableLabel: '合同', fields: [{ key: 'risk_level', label: '风险等级' }] }]);
  assert.equal(reviewer.create[0].tableLabel, '审阅报告');
  assert.ok(!reviewer.create[0].fields.some(field => field.key === 'score'));

  const planner = model.roles.find(role => role.key === 'replenishment_planner');
  assert.equal(planner.projectRead, false);
  assert.equal(planner.limits.maxToolSteps, planner.limits.maxSteps - 1);

  const reviewTask = model.tasks.find(task => task.key === 'review_contract');
  assert.equal(reviewTask.roleLabel, '合同审阅员');
  assert.equal(reviewTask.allowRoot, true);
  assert.deepEqual(reviewTask.inputs, [{ key: 'contract', label: '选择合同', tableLabel: '合同', required: true, multiple: false }]);
  const restockTask = model.tasks.find(task => task.key === 'plan_restock');
  assert.equal(restockTask.allowRoot, false);
  assert.deepEqual(restockTask.inputs, []);

  assert.equal(buildExecutionSummaryModel(null), null);
  assert.equal(buildExecutionSummaryModel({}), null);
  assert.equal(buildExecutionSummaryModel({ execution: { roles: [] } }), null);
});

test('buildExecutionSummaryModel honors explicit draftWrite false and defaults omitted draftWrite to true', async () => {
  const def = await exampleDefinition();
  def.execution.roles[0].grants.draftWrite = false;
  delete def.execution.roles[1].grants.draftWrite;
  const model = buildExecutionSummaryModel(def);
  assert.equal(model.roles[0].draftWrite, false);
  assert.equal(model.roles[1].draftWrite, true);
});

test('renderExecutionSummaryNode renders Chinese and English summaries without placeholders or Chinese punctuation leaks', async () => {
  const model = buildExecutionSummaryModel(await exampleDefinition());
  assert.equal(renderExecutionSummaryNode(null, mockUi, key => key), null);

  const zhNode = renderExecutionSummaryNode(model, mockUi, key => studioZh['studio' + key] ?? key);
  assert.equal(zhNode.props['data-execution-summary'], 'true');
  assert.equal(zhNode.props['aria-label'], '受控执行权限摘要（execution@1）');
  const zhText = textOf(zhNode);
  assert.match(zhText, /propose-only/);
  assert.match(zhText, /合同 \(风险等级\)/);
  assert.match(zhText, /可读本次授权目录/);
  assert.match(zhText, /不读外部文件/);
  assert.match(zhText, /工具限前 9 步/);
  assert.match(zhText, /选择合同 \(合同 · 必填\)/);
  assert.match(zhText, /发起时需单独授权只读目录/);
  assert.match(zhText, /不需要目录授权/);
  assert.doesNotMatch(zhText, /%[a-z]+%|[A-Za-z]:\\/);

  const enText = textOf(renderExecutionSummaryNode(model, mockUi, key => studioEn['studio' + key] ?? key));
  assert.match(enText, /Governed execution permissions \(execution@1\)/);
  assert.match(enText, /Tools allowed on first 9 steps/);
  assert.match(enText, /Can read authorized directory/);
  assert.match(enText, /No external file read/);
  assert.match(enText, /Separate read-only directory consent required at start/);
  assert.doesNotMatch(enText, /[（）；、]|[a-z]%|%[a-z]+%/i);
});

test('preview Job mounts execution summary for execution@1 drafts and omits it for legacy drafts', async () => {
  const runtime = createRuntime();
  const t = key => studioZh['studio' + key] ?? key;
  const tab = new Proxy({}, { get: () => () => {} });
  const makeDraft = definition => ({
    definition,
    data: Object.fromEntries(definition.tables.map(table => [table.key, []])),
    warnings: [], assumptions: [], checks: [], bindings: {}, evidence: [],
  });
  const mountJob = draft => {
    const x = {
      t, tab, locale: 'zh', validity: () => {}, ask: () => {},
      s: {
        job: { status: 'ready', events: [], draft, jobId: 'job-p1' },
        page: 'create', board: null, form: { reply: '' }, resolutions: {},
        valid: true, trial: null, stale: false, busy: false, pending: null, amendment: null,
        instance: 1, ui: {},
      },
    };
    const { Job } = preview(runtime.React, controls(runtime.React));
    runtime.mount(runtime.h(Job, { x }));
    return runtime;
  };

  const execDef = await exampleDefinition();
  const execRuntime = mountJob(makeDraft(execDef));
  const card = execRuntime.find(node => node.props?.['data-execution-summary'] === 'true');
  assert.ok(card, 'execution@1 draft preview renders execution summary card');
  assert.match(execRuntime.textOf(card), /受控执行权限摘要（execution@1）/);
  assert.match(execRuntime.textOf(card), /风险等级/);
  execRuntime.unmount();

  const legacyRuntime = createRuntime();
  const legacyJob = preview(legacyRuntime.React, controls(legacyRuntime.React)).Job;
  const legacyDef = emptyDefinition('zh');
  const legacyDraft = makeDraft(legacyDef);
  legacyRuntime.mount(legacyRuntime.h(legacyJob, {
    x: {
      t, tab, locale: 'zh', validity: () => {}, ask: () => {},
      s: {
        job: { status: 'ready', events: [], draft: legacyDraft, jobId: 'job-legacy' },
        page: 'create', board: null, form: { reply: '' }, resolutions: {},
        valid: true, trial: null, stale: false, busy: false, pending: null, amendment: null,
        instance: 1, ui: {},
      },
    },
  }));
  assert.equal(legacyRuntime.find(node => node.props?.['data-execution-summary'] === 'true'), undefined);
  legacyRuntime.unmount();
});
