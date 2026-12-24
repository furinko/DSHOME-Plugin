import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDefinition, validateData } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createStudioHost } from '../../src/dshome/platform/studio/host/index.mjs';
import { PROBES, memory, fakeLlm, createBoard, operationStart, waitRun } from './probes.mjs';

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), '../../src/dshome/platform');

function renameAll(definition, data, output) {
  const map = new Map();
  let serial = 0;
  const add = key => {
    if (!map.has(key)) map.set(key, `k${++serial}`);
    return map.get(key);
  };
  for (const table of definition.tables) {
    add(table.key);
    for (const field of table.fields) add(field.key);
  }
  for (const view of definition.views) add(view.key);
  for (const operation of definition.operations ?? []) add(operation.key);
  for (const action of definition.actions ?? []) add(action.key);
  const expression = value => value?.replace(/[A-Za-z][A-Za-z0-9_]*/g, token => map.get(token) ?? token);
  const rename = key => map.get(key) ?? key;
  const next = structuredClone(definition);
  next.name = 'Neutral workbench';
  for (const table of next.tables) {
    table.key = rename(table.key);
    if (table.primary) table.primary = rename(table.primary);
    if (table.scan) table.scan.field = rename(table.scan.field);
    for (const field of table.fields) {
      field.key = rename(field.key);
      if (field.formula) field.formula = expression(field.formula);
    }
  }
  for (const view of next.views) {
    view.key = rename(view.key);
    view.table = rename(view.table);
    if (view.fields) view.fields = view.fields.map(rename);
    if (view.labelField) view.labelField = rename(view.labelField);
    if (view.link) view.link = { ...view.link, table: rename(view.link.table), field: rename(view.link.field), target: rename(view.link.target) };
    if (view.sort) view.sort = { ...view.sort, field: rename(view.sort.field) };
    if (view.actions) view.actions = view.actions.map(rename);
    if (view.operations) view.operations = view.operations.map(rename);
    if (view.visibleWhen) view.visibleWhen = expression(view.visibleWhen);
  }
  for (const action of next.actions ?? []) {
    action.key = rename(action.key);
    action.table = rename(action.table);
    if (action.when) action.when = expression(action.when);
    for (const effect of action.effects) {
      effect.field = rename(effect.field);
      effect.formula = expression(effect.formula);
    }
  }
  for (const operation of next.operations ?? []) {
    operation.key = rename(operation.key);
    operation.table = rename(operation.table);
    if (operation.when) operation.when = expression(operation.when);
    operation.input.fields = operation.input.fields.map(rename);
    for (const item of operation.output.fields) item.field = rename(item.field);
  }
  if (next.layout) next.layout.items = next.layout.items.map(item => ({ ...item, view: rename(item.view) }));
  const nextData = {};
  for (const [table, rows] of Object.entries(data)) nextData[rename(table)] = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key === '_id' ? key : rename(key), value])));
  const nextOutput = Object.fromEntries(Object.entries(output).map(([key, value]) => [rename(key), value]));
  return { definition: next, data: nextData, output: nextOutput, map };
}

for (const [name, make] of PROBES) {
  test(`${name} domain probe: validate, run a declared operation, propose diff and confirm through the same implementation`, async t => {
    const probe = make();
    validateDefinition(probe.definition);
    validateData(probe.definition, probe.data);
    const fake = fakeLlm(probe.output);
    const host = createStudioHost({ storageDomain: memory(), get(key) { return key === 'llm' ? fake.llm : null; } });
    t.after(() => host.dispose());
    const board = await createBoard(host, probe.definition, probe.data, `create-${name}`);
    const run = await host.run(operationStart(probe, board));
    const proposed = await waitRun(host, run.runId);
    assert.equal(proposed.status, 'proposed', JSON.stringify(proposed));
    const operation = probe.definition.operations[0];
    assert.deepEqual(proposed.diff.map(item => item.field), Object.keys(probe.output));
    assert.equal(proposed.diff[0].table, operation.table);
    assert.equal(proposed.diff[0].id, probe.inputRow);
    // Only declared input fields are sent; no other row, secret or undeclared column.
    const call = fake.calls[0];
    const payload = JSON.parse(call.messages[0].content[0].text);
    assert.deepEqual(payload.input.map(item => item.key), operation.input.fields);
    assert.equal(call.messages[0].content[0].text.includes(probe.otherSecret), false);
    assert.equal(call.messages[0].content[0].text.includes(probe.otherRow), false);
    // Output whitelist violation for this domain leaves the Board unchanged.
    fake.setAnswer({ ...probe.output, hacked: 'x' });
    const badRun = await host.run({ ...operationStart(probe, board), rowId: probe.otherRow });
    const bad = await waitRun(host, badRun.runId);
    assert.equal(bad.status, 'failed');
    assert.equal(bad.error.code, 'OUTPUT_INVALID');
    assert.equal((await host.run({ action: 'get', id: board.id })).revision, board.revision);

    const before = await host.run({ action: 'get', id: board.id });
    const confirmed = await host.run({ action: 'operationConfirm', runId: run.runId, expectedRevision: before.revision, requestId: `confirm-${name}` });
    assert.equal(confirmed.revision, before.revision + 1);
    const target = confirmed.data[operation.table].find(row => row._id === probe.inputRow);
    for (const [field, value] of Object.entries(probe.output)) assert.deepEqual(target[field], value);
    const otherBefore = before.data[operation.table].find(row => row._id === probe.otherRow);
    const otherAfter = confirmed.data[operation.table].find(row => row._id === probe.otherRow);
    assert.deepEqual(otherAfter, otherBefore);
    assert.equal((await host.run({ action: 'get', id: board.id })).revision, before.revision + 1);
  });

  test(`${name} domain probe: renaming every table, field, view and operation key changes nothing but the JSON identifiers`, async t => {
    const probe = make();
    const renamed = renameAll(probe.definition, probe.data, probe.output);
    assert.notEqual(renamed.definition.name, probe.definition.name);
    const fake = fakeLlm(renamed.output);
    const host = createStudioHost({ storageDomain: memory(), get(key) { return key === 'llm' ? fake.llm : null; } });
    t.after(() => host.dispose());
    const board = await createBoard(host, renamed.definition, renamed.data, `create-renamed-${name}`);
    const operationKey = renamed.map.get(probe.operation);
    const run = await host.run({ action: 'operationStart', id: board.id, expectedRevision: 1, operation: operationKey,
      rowId: probe.inputRow, provider: 'fake', model: 'model-a', consent: true });
    const proposed = await waitRun(host, run.runId);
    assert.equal(proposed.status, 'proposed', JSON.stringify(proposed));
    assert.equal(proposed.operation, operationKey);
    assert.equal(proposed.diff.length, Object.keys(probe.output).length);
    assert.deepEqual(proposed.diff.map(item => item.field), Object.keys(renamed.output));
    assert.equal(proposed.diff.every(item => item.table === renamed.map.get(probe.definition.operations[0].table) && item.id === probe.inputRow), true);
    const payload = JSON.parse(fake.calls[0].messages[0].content[0].text);
    assert.deepEqual(payload.input.map(item => item.key), probe.definition.operations[0].input.fields.map(key => renamed.map.get(key)));
    assert.equal(payload.outputFields.map(item => item.key).join(','), Object.keys(renamed.output).join(','));
    const confirmed = await host.run({ action: 'operationConfirm', runId: run.runId, expectedRevision: 1, requestId: `confirm-renamed-${name}` });
    assert.equal(confirmed.revision, 2);
    const target = confirmed.data[renamed.map.get(probe.definition.operations[0].table)].find(row => row._id === probe.inputRow);
    for (const [field, value] of Object.entries(renamed.output)) assert.deepEqual(target[field], value);
  });
}

test('implementation modules contain no probe domain words, table names, field names or proprietary branches', async () => {
  const dirs = ['studio/engine', 'studio/host', 'studio/store', 'studio/client', 'studio/views', 'studio/maker', 'studio/portable', 'ai'];
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(mjs|js)$/.test(entry.name)) files.push(path);
    }
  }
  for (const dir of dirs) await walk(join(sourceRoot, dir));
  assert.ok(files.length > 20);
  // Distinctive probe vocabulary only. Generic engine words such as title,
  // draft, date or name legitimately exist before this feature.
  const forbidden = [
    'tickets', 'reply_draft', 'triage', 'feedbackProbe', 'manuscripts', 'draft_chapter', 'prior_summary', 'word_target',
    'sku_items', 'restock_note', 'reorder_point', 'stockProbe', 'novelProbe',
    '工单', '分诊', '回复草稿', '长篇', '雨夜', '旧站台', '库存补货', '补货点', '咖啡豆',
  ];
  const hits = [];
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    for (const token of forbidden) if (text.includes(token)) hits.push(`${file.slice(sourceRoot.length + 1)}: ${token}`);
  }
  assert.deepEqual(hits, []);
});
