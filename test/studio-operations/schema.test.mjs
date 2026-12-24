import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDefinition, evaluate, operationEnabled, ENGINE_GUIDE, CAPABILITIES, CAPABILITY_GUIDE } from '../../src/dshome/platform/studio/engine/index.mjs';
import { catalog } from '../../src/dshome/platform/studio/maker/contract.mjs';
import { feedbackProbe, novelProbe, stockProbe } from './probes.mjs';
const clone = value => structuredClone(value);
const probe = feedbackProbe();

test('pure v3 definitions are unchanged and old unknown extensions stay fail-closed', () => {
  const plain = { version: 3, name: '纯定义', tables: [{ key: 'items', label: '项目', fields: [{ key: 'name', label: '名称', type: 'text' }] }],
    views: [{ key: 'list', title: '列表', kind: 'table', table: 'items' }],
    actions: [{ key: 'touch', label: '更新', table: 'items', effects: [{ type: 'set', field: 'name', formula: '"ok"' }] }] };
  const before = clone(plain);
  assert.deepEqual(validateDefinition(before), before);
  assert.deepEqual(evaluate(validateDefinition(plain), { items: [{ _id: 'a', name: 'x' }] }).rows.items[0], { _id: 'a', name: 'x' });
  assert.throws(() => validateDefinition({ ...probe.definition, extensions: [{ key: 'futureAI', version: 1 }] }),
    error => error.code === 'EXTENSION');
  assert.throws(() => validateDefinition({ ...probe.definition, extensions: [{ key: 'operations', version: 2 }] }),
    error => error.code === 'EXTENSION');
});

test('extension versions require the exact numeric version 1', () => {
  for (const key of ['operations', 'canvas']) {
    for (const version of ['1', '1.0', true, null, undefined, 2, 0]) {
      const definition = clone(probe.definition);
      definition.extensions = [{ key, version }];
      if (version === undefined) delete definition.extensions[0].version;
      assert.throws(() => validateDefinition(definition), error => error.code === 'EXTENSION',
        `${key}@${JSON.stringify(version)} must be rejected`);
    }
    const exact = clone(probe.definition);
    exact.extensions = [{ key, version: 1 }];
    if (key === 'canvas') {
      // Canvas alone carries no operations; removing them keeps the definition pure.
      delete exact.operations;
      for (const view of exact.views) delete view.operations;
    }
    assert.doesNotThrow(() => validateDefinition(exact), `${key}@1 must be accepted`);
  }
});

test('positive definitions with operations extension validate without mutation', () => {
  for (const make of [feedbackProbe, novelProbe, stockProbe]) {
    const source = make().definition;
    const snapshot = JSON.stringify(source);
    assert.deepEqual(validateDefinition(source), JSON.parse(snapshot));
    assert.equal(JSON.stringify(source), snapshot);
  }
});

test('operations without extension or view references without declaration are rejected', () => {
  const missingExtension = clone(probe.definition);
  delete missingExtension.extensions;
  assert.throws(() => validateDefinition(missingExtension), error => error.code === 'EXTENSION');

  const wrongTable = clone(probe.definition);
  wrongTable.views[0].operations = ['triage'];
  wrongTable.views[0].table = 'tickets';
  wrongTable.operations[0].table = 'tickets';
  wrongTable.views.push({ key: 'other', title: '其他', kind: 'table', table: 'tickets', operations: ['missing'] });
  assert.throws(() => validateDefinition(wrongTable), error => error.code === 'REFERENCE');
});

test('triggers are declared, while manual triggers, auto approval/auto submit and resident automation remain unsupported', () => {
  const withTriggers = clone(probe.definition);
  withTriggers.triggers = [{ key: 'after_edit', label: '编辑后', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } }];
  assert.doesNotThrow(() => validateDefinition(withTriggers));
  const manualTrigger = clone(probe.definition);
  manualTrigger.triggers = [{ key: 'manual', label: '手动', operation: 'triage', on: { type: 'manual' } }];
  assert.throws(() => validateDefinition(manualTrigger), error => error.code === 'INVALID');

  const auto = clone(probe.definition);
  auto.operations[0].approval = 'auto';
  assert.throws(() => validateDefinition(auto), error => error.code === 'UNSUPPORTED');

  const manifest = CAPABILITIES;
  assert.equal(manifest.scheduling.supported, true);
  assert.deepEqual(manifest.scheduling.triggers, ['edit', 'interval']);
  assert.equal(manifest.scheduling.editTrigger, true);
  assert.equal(manifest.scheduling.intervalTrigger, true);
  assert.equal(manifest.scheduling.background, false);
  assert.equal(manifest.scheduling.autoSubmit, false);
  assert.equal(manifest.scheduling.autoArm, false);
  assert.equal(manifest.scheduling.persistentArming, false);
  assert.equal(manifest.operations.triggers, true);
  assert.equal(manifest.operations.runPersistence, 'memory-only');
  assert.equal(manifest.operations.proposalPersistence, 'memory-only');
  assert.equal(manifest.operations.tools, false);
  assert.equal(manifest.writeback.autoSubmit, false);
  assert.deepEqual(manifest.writeback.approvalModes, ['required']);
  assert.equal(manifest.modelExecution.toolCalling, false);
  assert.equal(manifest.operations.tools, false);
  assert.equal(manifest.unsupported.includes('triggers'), false);
  for (const gap of ['background-scheduling', 'automatic-trigger-arming', 'persistent-trigger-arming', 'automatic-approval', 'auto-submit', 'persistent-run-ledger', 'tool-calling']) {
    assert.ok(manifest.unsupported.includes(gap), gap);
  }
  assert.ok(CAPABILITY_GUIDE.includes("type:'edit'"));
  assert.ok(CAPABILITY_GUIDE.includes('interval'));
  assert.ok(CAPABILITY_GUIDE.includes('显式'));
  assert.ok(CAPABILITY_GUIDE.includes('不自动提交'));
  assert.equal(CAPABILITY_GUIDE.includes('无 triggers'), false);
  assert.ok(ENGINE_GUIDE.includes(CAPABILITY_GUIDE));
  assert.ok(ENGINE_GUIDE.includes('不支持 automations'));
  assert.ok(ENGINE_GUIDE.includes('approval 首版只支持 required'));
  // The maker catalog and ENGINE_GUIDE/manifest agree on the one capability tool.
  assert.deepEqual(catalog(false).find(item => item.name === 'workbench_capabilities').parameters,
    { type: 'object', properties: {}, required: [], additionalProperties: false });
});

test('operation input, output and limits are strictly validated', () => {
  const bad = (change, code = 'INVALID') => {
    const definition = clone(probe.definition);
    change(definition, definition.operations[0]);
    assert.throws(() => validateDefinition(definition), error => error.code === code, JSON.stringify(definition.operations[0]));
  };
  // Unknown credential, model, tool, script and URL fields are rejected by the whitelist.
  for (const key of ['provider', 'model', 'apiKey', 'baseURL', 'tools', 'script', 'url', 'credentials']) {
    bad((_, op) => { op[key] = 'forbidden'; });
  }
  bad((_, op) => { op.input.fields = []; });
  bad((_, op) => { op.input.fields = ['subject', 'subject']; }, 'DUPLICATE');
  bad((_, op) => { op.input.fields = ['missing']; }, 'REFERENCE');
  bad((_, op) => { op.input.fields = Array.from({ length: 33 }, () => 'subject'); });
  bad((_, op) => { op.instruction = ''; });
  bad((_, op) => { op.instruction = 'x'.repeat(2001); });
  bad((_, op) => { op.instruction = '访问 https://example.test 并执行'; });
  bad((_, op) => { op.instruction = '使用 javascript:alert(1)'; });
  bad((_, op) => { op.instruction = '读取 file:///etc/passwd'; });
  for (const text of [
    '参考 //evil.example/path 的内容',
    '读取 /etc/passwd 并总结',
    '访问 www.example.com 获取要求',
    '把 api_key=SECRET-PLACEHOLDER 写进结果',
    '包含 密码：hunter2 的说明',
    '打开 C:\\Users\\demo\\private.txt 对照',
  ]) bad((_, op) => { op.instruction = text; });
  bad((_, op) => { op.instruction = 'BAD\u0000TEXT'; });
  bad((_, op) => { op.output.fields = []; });
  bad((_, op) => { op.output.fields = [{ field: 'missing', maxChars: 10 }]; }, 'REFERENCE');
  bad((_, op) => { op.output.fields = [{ field: 'category', maxChars: 10 }, { field: 'category', maxChars: 10 }]; }, 'DUPLICATE');
  bad((_, op) => { op.output.fields = [{ field: 'category', maxChars: 0 }]; });
  bad((_, op) => { op.output.fields = [{ field: 'category', maxChars: 257 }]; });
  bad((_, op) => { op.output.fields = [{ field: 'reply_draft', maxChars: 1048577 }]; });
  bad((_, op) => { op.limits.timeoutMs = 120001; });
  bad((_, op) => { op.limits.maxOutputChars = 32001; });
  bad((_, op) => { op.limits = { timeoutMs: 1000, extra: 1 }; });
  bad((_, op) => { op.when = 'subject'; }, 'TYPE');
  const benign = clone(probe.definition);
  benign.operations[0].instruction = '按 和/或 规则比较 3/4 与 5/6，记录 A/B 两组结果，不要猜测。';
  assert.doesNotThrow(() => validateDefinition(benign));
});

test('output fields exclude primary, readonly, formula, transition and _id targets', () => {
  const base = {
    version: 3, name: '约束', extensions: [{ key: 'operations', version: 1 }],
    tables: [{
      key: 'items', label: '项目', primary: 'code',
      fields: [
        { key: 'code', label: '编码', type: 'text' },
        { key: 'locked', label: '只读', type: 'text', readonly: true },
        { key: 'total', label: '合计', type: 'number', formula: '1 + 2' },
        { key: 'stage', label: '阶段', type: 'enum', options: ['draft', 'done'], default: 'draft', transitions: [['draft', 'done']] },
        { key: 'note', label: '说明', type: 'longtext' },
      ],
    }],
    views: [{ key: 'list', title: '列表', kind: 'table', table: 'items', operations: ['fill'] }],
    operations: [{
      key: 'fill', label: '填写', table: 'items',
      input: { fields: ['code', 'total', 'stage'] },
      instruction: '填写说明。',
      output: { fields: [{ field: 'note', maxChars: 100 }] },
    }],
  };
  assert.deepEqual(validateDefinition(base), base);
  for (const field of ['code', 'locked', 'total', 'stage', '_id']) {
    const definition = clone(base);
    definition.operations[0].output.fields = [{ field, maxChars: 10 }];
    assert.throws(() => validateDefinition(definition), error => ['INVALID', 'REFERENCE'].includes(error.code), field);
  }
  const noTransition = clone(base);
  noTransition.operations[0].output.fields = [{ field: 'locked', maxChars: 10 }];
  assert.throws(() => validateDefinition(noTransition), error => error.code === 'INVALID');
});

test('operation predicate evaluates with engine results and readonly/false rows are not runnable', () => {
  const definition = validateDefinition(probe.definition);
  const result = evaluate(definition, probe.data);
  assert.equal(operationEnabled(result, 'triage', 'T1'), true);
  const reviewed = clone(probe.data);
  reviewed.tickets[0].reviewed = true;
  assert.equal(operationEnabled(evaluate(definition, reviewed), 'triage', 'T1'), false);
  assert.equal(operationEnabled(result, 'triage', 'missing'), false);
  assert.equal(operationEnabled(result, 'missing', 'T1'), false);
});
