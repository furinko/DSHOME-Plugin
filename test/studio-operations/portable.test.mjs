import test from 'node:test';
import assert from 'node:assert/strict';
import { exportPackage, importPackage, composeDefinitions } from '../../src/dshome/platform/studio/portable/index.mjs';
import { addInputViews, missingInputs } from '../../src/dshome/platform/studio/portable/inputs.mjs';
import { previewUpgrade } from '../../src/dshome/platform/studio/portable/upgrade.mjs';
import { validateDefinition, validateData } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createStore } from '../../src/dshome/platform/studio/store/index.mjs';
import { emptyState, applyCommand } from '../../src/dshome/platform/core/index.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { feedbackProbe, memory, fakeLlm, createBoard, operationStart, waitRun } from './probes.mjs';

const probe = feedbackProbe();
const clone = value => structuredClone(value);

test('export/import round-trips operations definitions without data, credentials, model bindings or run records', async t => {
  const exported = exportPackage(probe.definition);
  assert.equal(typeof exported, 'string');
  const pkg = JSON.parse(exported);
  assert.deepEqual([pkg.format, pkg.version], ['whale-app', 3]);
  assert.deepEqual(Object.keys(pkg).sort(), ['definition', 'format', 'version']);
  assert.deepEqual(importPackage(exported), validateDefinition(probe.definition));
  assert.equal(exported.includes('无法登录后台'), false);
  assert.equal(exported.includes('SECRET-OTHER-ROW'), false);
  assert.equal(exported.includes('provider'), false);
  assert.equal(exported.includes('model-a'), false);

  // After a real operation run, exporting the board still contains only the definition.
  const { host } = (() => {
    const fake = fakeLlm(probe.output);
    const ctx = { storageDomain: memory(), get(name) { return name === 'llm' ? fake.llm : null; } };
    const h = createStudioHost(ctx);
    t.after(() => h.dispose());
    return { host: h, fake };
  })();
  const board = await createBoard(host, probe.definition, probe.data);
  const run = await host.run(operationStart(probe, board));
  const proposed = await waitRun(host, run.runId);
  assert.equal(proposed.status, 'proposed');
  await host.run({ action: 'operationConfirm', runId: run.runId, expectedRevision: 1, requestId: 'portable-confirm' });
  const shared = await host.run({ action: 'export', id: board.id, revision: 2 });
  assert.deepEqual(JSON.parse(shared.text), pkg);
  for (const forbidden of ['无法登录后台', 'SECRET-OTHER-ROW', 'model-a', 'fake', run.runId, 'confirm-1']) {
    assert.equal(shared.text.includes(forbidden), false, forbidden);
  }
  const importedJob = await host.run({ action: 'import', text: shared.text });
  assert.equal(importedJob.status, 'ready', importedJob.error);
  assert.deepEqual(importedJob.draft.definition.operations, probe.definition.operations);
  assert.deepEqual(importedJob.draft.data, {});
});

test('unsupported capability versions, invalid trigger/armed payloads, credential fields and script/URL instructions are rejected explicitly', () => {
  const future = clone(probe.definition);
  future.extensions = [{ key: 'operations', version: 2 }];
  assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: future })),
    error => error.code === 'EXTENSION');

  const triggers = clone(probe.definition);
  triggers.triggers = [
    { key: 'after_subject', operation: 'triage', on: { type: 'edit', field: 'subject', to: '需要分诊' } },
    { key: 'periodic', operation: 'triage', on: { type: 'interval', seconds: 60 } },
  ];
  const withTriggers = importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: triggers }));
  assert.deepEqual(withTriggers.triggers, triggers.triggers);
  for (const tampered of [
    { ...triggers, armed: true },
    { ...triggers, runs: [{ runId: 'r1' }] },
    { ...triggers, triggers: [{ key: 'manual', label: '手动', operation: 'triage', on: { type: 'manual' } }] },
  ]) {
    assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: tampered })), error => error.code === 'INVALID');
  }
  const armedInJson = JSON.parse(JSON.stringify({ format: 'whale-app', version: 3, definition: triggers }));
  armedInJson.armed = true;
  assert.throws(() => importPackage(JSON.stringify(armedInJson)), /纯定义|格式|需要/);

  for (const patch of [
    operation => { operation.provider = 'fake'; },
    operation => { operation.model = 'model-a'; },
    operation => { operation.apiKey = 'secret'; },
    operation => { operation.tools = ['read']; },
    operation => { operation.instruction = 'http://example.test'; },
    operation => { operation.instruction = 'javascript:alert(1)'; },
    operation => { operation.instruction = '参考 //evil.example/path'; },
    operation => { operation.instruction = '读取 /etc/passwd'; },
    operation => { operation.instruction = '访问 www.example.com'; },
    operation => { operation.instruction = 'api_key=SECRET-PLACEHOLDER'; },
  ]) {
    const bad = clone(probe.definition);
    patch(bad.operations[0]);
    assert.throws(() => exportPackage(bad));
    assert.throws(() => importPackage(JSON.stringify({ format: 'whale-app', version: 3, definition: bad })));
  }
  // Secrets in public labels/defaults are still rejected by portable scanning.
  const leak = clone(probe.definition);
  leak.tables[0].fields[0].label = 'api_key=secret-value';
  assert.throws(() => exportPackage(leak), /凭据|凭据/);
});

test('composition rejects operations explicitly instead of silently dropping them; input helper preserves them', () => {
  const definition = clone(probe.definition);
  definition.tables.push({ key: 'extra', label: '附加', fields: [{ key: 'note', label: '说明', type: 'text' }] });
  assert.deepEqual(missingInputs(validateDefinition(definition)).map(table => table.key), ['extra']);
  const added = addInputViews(definition);
  assert.deepEqual(added.operations, definition.operations);
  assert.deepEqual(added.views.find(view => view.key === 'inbox').operations, ['triage']);
  assert.ok(added.extensions.some(ext => ext.key === 'operations' && ext.version === 1));
  assert.ok(added.views.some(view => view.table === 'extra'));
  assert.throws(() => composeDefinitions('组合', [{ definition }]), /AI 作业|operations/);
  assert.throws(() => composeDefinitions('组合', [{ definition, keys: ['inbox'] }]), /AI 作业|operations/);
});

test('legacy upgrade never invents operations or triggers', () => {
  const legacy = applyCommand(emptyState(), { type: 'create', app: { name: '旧例', modules: [{ kind: 'notes', key: 'notes', title: '笔记' }] } });
  const upgraded = previewUpgrade(legacy, legacy.boards[0].id);
  assert.equal('operations' in upgraded.definition, false);
  assert.equal('triggers' in upgraded.definition, false);
  assert.equal(upgraded.definition.extensions, undefined);
});

test('store validates strict definitions: operations boards persist, malformed operations are rejected', async () => {
  const store = createStore(memory());
  const board = await store.run({ action: 'create', requestId: 'store-create-1',
    draft: { definition: probe.definition, data: probe.data } });
  assert.deepEqual(board.definition.operations, probe.definition.operations);
  assert.deepEqual(board.definition.extensions, probe.definition.extensions);
  const invalid = clone(probe.definition);
  invalid.operations[0].output.fields = [{ field: 'primaryMissing', maxChars: 10 }];
  await assert.rejects(store.run({ action: 'create', requestId: 'store-create-2',
    draft: { definition: invalid, data: {} } }), error => error.code === 'INVALID');
  const unextended = clone(probe.definition);
  delete unextended.extensions;
  await assert.rejects(store.run({ action: 'create', requestId: 'store-create-3',
    draft: { definition: unextended, data: {} } }), error => error.code === 'INVALID');
  // The saved operations definition is still valid data for the engine.
  validateData(board.definition, board.data);
  await store.close();
});
