import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparison, createWhaleBook, display, emptyDraftRevision, requestText, rowFromInputs, stageRequest } from '../src/whale/ui-model.mjs';
import { dictionaries } from '../src/whale/ui-copy.mjs';
import { applyCommand, evaluateScene } from '../src/whale/engine.mjs';
import { parseRows } from '../src/whale/data.mjs';

const t = key => dictionaries.zh[key];
const fields = [{ key: 'name', label: '角色', type: 'text' }, { key: 'hp', label: '生命', type: 'number' },
  { key: 'armor', label: '护甲', type: 'number' }, { key: 'effective', label: '有效生命', type: 'formula', expression: 'hp * (1 + armor / 100)' }];
const initial = applyCommand(null, { action: 'create', title: '生存分析', id: 'heroes', fields, metrics: [{ op: 'avg', key: 'effective', label: '平均值' }] });
const response = value => ({ ok: true, value: { ok: true, ...value } });
const listed = response({ scenes: [{ id: initial.id, title: initial.title, revision: 1, rowCount: 0 }], toolAvailable: true });
function book(run) {
  let current = 'A', generation = {};
  const model = createWhaleBook({ current: () => current, connection: () => generation, t });
  model.bind({ run });
  return { model, state: model.getSnapshot, select(id) { current = id; model.sync(); }, reconnect() { generation = {}; model.sync(); } };
}

test('draft guard refuses attachments, selection, stale revision or a changed Session; never submits', () => {
  const empty = { phase: 'plain', attachmentIds: [], occurrences: [], draft: '', draftRev: 0 };
  assert.equal(emptyDraftRevision(empty), 0);
  for (const patch of [{ draft: ' ' }, { phase: 'claimed' }, { attachmentIds: ['a'] }, { occurrences: [{}] }]) {
    assert.equal(emptyDraftRevision({ ...empty, ...patch }), null);
  }
  const writes = [], span = { start: 0, end: 0, draftRev: 0 };
  const seat = { sessionId: 'A', revision: 0, actions: { captureInsertion: () => span, insertText(text) { writes.push(text); return true; } } };
  const message = requestText(t, '增加指标', initial);
  assert.match(message, /dshome_whale.*revise.*id="heroes".*expectedRevision=1/);
  assert.match(requestText(t, '制作工具'), /dshome_whale.*create/);
  assert.equal(stageRequest(seat, 'B', message, () => true), false);
  assert.equal(stageRequest(seat, 'A', message, () => false), false);
  assert.equal(stageRequest({ ...seat, revision: 1 }, 'A', message, () => true), false);
  span.end = 1; assert.equal(stageRequest(seat, 'A', message, () => true), false);
  span.end = 0; assert.equal(stageRequest(seat, 'A', message, () => true), true);
  assert.deepEqual(writes, [message]);
});

test('import and edit go through revision checks, undo recomputes the original metrics', async () => {
  let scene = initial;
  const { model, state } = book((id, cmd) => {
    assert.equal(id, 'A');
    if (cmd.action === 'list') return listed;
    if (cmd.action !== 'get') scene = applyCommand(scene, cmd);
    return response({ scene });
  });
  await model.refresh('A', initial.id);
  const rows = parseRows('角色,生命,护甲\n甲,100,20\n乙,200,10', fields);
  model.update('A', { edit: { kind: 'import' } });
  await model.save('A', { action: 'append', rows });
  const snapshot = evaluateScene(state().scene);
  assert.equal(display(snapshot.metrics[0]), '170');
  assert.equal(display(0.1 + 0.2), '0.3');
  assert.equal(comparison(snapshot.rows, fields[3], fields[0])[0].label, '乙');
  const row = rowFromInputs(fields, { ...rows[0], armor: '-0', effective: '999' });
  assert.deepEqual(row, { name: '甲', hp: 100, armor: 0 });
  assert.throws(() => rowFromInputs(fields, { hp: '1e309' }, '有限数值'), /有限数值/);
  model.update('A', { edit: { kind: 'edit' } });
  await model.save('A', { action: 'edit', rowIndex: 0, row });
  assert.equal(evaluateScene(state().scene).rows[0].effective, 100);
  model.update('A', { edit: { kind: 'undo' } });
  await model.save('A', { action: 'undo' });
  assert.equal(state().scene.revision, 4); assert.deepEqual(evaluateScene(state().scene), snapshot);
  assert.equal(model.hasUnsaved(), false);
});

test('A → B → A refuses a late save, keeps local edit and checks a conflicting revision without replay', async () => {
  const late = Promise.withResolvers(); let signal, writes = 0, scene = initial;
  const { model, select, state, reconnect } = book((id, cmd, life) => {
    if (cmd.action === 'list') return listed;
    if (cmd.action === 'get') return response({ scene });
    signal = life; writes++; return late.promise;
  });
  await model.refresh('A', initial.id);
  const edit = { kind: 'append', values: { name: '待保存' } }, cmd = { action: 'append', rows: [edit.values] };
  model.update('A', { edit });
  const saving = model.save('A', cmd); select('B');
  assert.equal(signal.aborted, true); assert.equal(state().scene, null); assert.equal(state().edit, null);
  assert.equal(model.update('A', { intent: 'late' }), false);
  select('A'); scene = applyCommand(initial, { ...cmd, id: initial.id, expectedRevision: 1 });
  late.resolve(response({ scene })); await saving;
  assert.equal(state().scene.revision, 1); assert.equal(state().error, t('uncertain'));
  await model.refresh('A'); await model.verify('A');
  assert.equal(state().latest.revision, 2); assert.deepEqual(state().edit, edit);
  await model.save('A', cmd); assert.equal(writes, 1);
  reconnect(); assert.equal(state().scene, null); assert.match(state().recovery, /待保存/);
  select('B'); assert.equal(state().recovery, undefined);
});

test('transport and business errors remain distinct, failed write keeps the edit', async () => {
  const { model, state } = book((_, cmd) => cmd.action === 'list' ? listed : cmd.action === 'get' ? response({ scene: initial }) :
    { ok: true, value: { ok: false, error: '版本冲突' } });
  await model.refresh('A', initial.id);
  model.update('A', { edit: { kind: 'undo' } }); await model.save('A', { action: 'undo' });
  assert.match(state().error, /版本冲突/); assert.equal(state().edit.kind, 'undo');
  model.bind({ run: () => ({ ok: false, error: { message: '接口撤回' } }) });
  await model.verify('A'); assert.match(state().error, /接口撤回/);
  assert.equal(state().notice, ''); assert.equal(state().scene.revision, 1);
});

test('discard and adopt both clear conflict state before the next tool is edited', async () => {
  for (const adopt of [false, true]) {
    let change = false;
    const other = { ...initial, id: 'other' };
    const { model, state } = book((_, cmd) => {
      if (cmd.action === 'list') return listed;
      if (cmd.action === 'get') return response({ scene: cmd.id === other.id ? other : { ...initial, revision: change ? 2 : 1 } });
      return response({ scene: applyCommand(other, cmd) });
    });
    await model.refresh('A', initial.id);
    model.update('A', { edit: { kind: 'append' } }); change = true;
    await model.verify('A'); assert.equal(state().latest.id, initial.id);
    model.update('A', adopt ? { scene: state().latest, edit: null } : { edit: null });
    assert.equal(state().latest, null);
    assert.equal(state().scene.revision, adopt ? 2 : 1);
    model.update('A', { scene: null }); await model.refresh('A', other.id);
    model.update('A', { edit: { kind: 'append' } });
    await model.save('A', { action: 'append', rows: [{ name: '乙' }] });
    assert.equal(state().scene.id, other.id); assert.equal(state().scene.revision, 2);
    assert.equal(state().scene.rows[0].name, '乙');
  }
});
