import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditor, editorError, emptyDefinition } from '../../src/dshome/platform/studio/editor/index.mjs';
import { addView, language, newTable, removeView, syncViewExtensions, viewKind } from '../../src/dshome/platform/studio/editor/model.mjs';
import { evaluate, toolFrame, toolGesture } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

test('默认工具的输入在引擎中按记录数或手工数量重算，不生成正式记录', () => {
  const def = emptyDefinition();
  const draft = syncViewExtensions({ ...def, views: [viewKind(def.views[0], 'tool', def.tables[0])] });
  assert.deepEqual(draft.extensions, [{ key: 'tool', version: 1 }]);
  assert.equal(editorError(draft), '');
  const result = evaluate(draft, { t1: [{ _id: 'a' }, { _id: 'b' }] });
  let frame = toolFrame(result, 'v1');
  const value = () => frame.controls.get('batches').value;
  function enter(key, value) {
    const next = toolGesture(frame, { key, value });
    assert.deepEqual(next.actions, []);
    frame = toolFrame(result, 'v1', next.state);
  }
  assert.equal(value(), 1);
  enter('total', 21);
  assert.equal(value(), 3);
  enter('size', 5);
  assert.equal(value(), 5);
  enter('total', 0);
  assert.equal(value(), 0);
  enter('total', null);
  assert.equal(value(), 1);
  enter('size', null);
  assert.equal(value(), null);
  assert.equal(result.data.t1.length, 2);
  assert.deepEqual(draft.views[0].config.initial, { size: 10 });
});

function mount(t, initial) {
  const ui = createRuntime(), Editor = createEditor(ui.React);
  let def, valid;
  function Harness() {
    const [draft, update] = ui.React.useState(initial);
    def = draft;
    return ui.h(Editor, { definition: draft, locale: 'en', onChange: update, onValidityChange: value => { valid = value; } });
  }
  ui.mount(ui.h(Harness));
  t.after(() => ui.unmount());
  const input = label => ui.find(n => n.type === 'label' && n.children[0] === label)?.children[1];
  const change = (label, value) => { ui.change(input(label), value); ui.flush(); };
  const click = label => { assert.ok(ui.click(ui.button(label)), label); ui.flush(); };
  click('Views & links');
  return { ui, click, change, input, read: () => def, valid: () => valid };
}

test('手工建空表切换为工具后，工作台组件可直接试用，临时数字不写入业务表', t => {
  const editor = mount(t, emptyDefinition('en'));
  editor.change('Component', 'tool');
  editor.change('Accent color', '#007766');
  const ui = createRuntime(), Views = createStudioViews(ui.React);
  t.after(() => ui.unmount());
  const writes = [];
  ui.mount(ui.h(Views, { definition: editor.read(), data: {}, locale: 'en', onAction: action => writes.push(action) }));
  assert.equal(ui.find(n => n.props['data-tool'] === 'v1').props.style['--tool-accent'], '#007766');
  const quantity = () => ui.inputs().find(n => n.props['aria-label'] === 'Quantity');
  const batches = () => ui.textOf(ui.find(n => n.props['aria-label'] === 'Batches needed'));
  assert.equal(batches(), '0');
  ui.change(quantity(), '26');
  ui.flush();
  assert.equal(batches(), '3');
  ui.change(quantity(), '');
  ui.flush();
  assert.equal(batches(), '0');
  assert.deepEqual(writes, []);
});

test('手改程序与主题色可以撤销，换表保留原程序和初始状态，切换组件按需更新声明', t => {
  const original = emptyDefinition('en');
  const second = newTable(original, language('en'));
  original.tables.push(second);
  const { ui, click, change, input, read, valid } = mount(t, original);
  change('Component', 'tool');
  assert.equal(valid(), true);
  const config = read().views[0].config;
  assert.match(config.program, /Batches needed/);
  assert.equal(input('Tool program').type, 'textarea');
  change('Tool program', 'return [');
  assert.equal(valid(), false);
  assert.match(ui.text(), /Fix before preview/);
  click('Undo design edit');
  assert.deepEqual(read().views[0].config, config);
  const program = 'return [{type:"metric", key:"size", value:state.size}];';
  change('Tool program', program);
  change('Accent color', '#008877');
  assert.equal(valid(), true);
  assert.deepEqual(read().views[0].config, { program, initial: config.initial, accent: '#008877' });
  change('Data source', second.key);
  assert.equal(valid(), false);
  assert.match(ui.text(), /Keeps the program/);
  click('Confirm Switch table');
  assert.equal(valid(), true);
  assert.equal(read().views[0].table, second.key);
  assert.equal(read().views[0].extension, 'tool');
  assert.deepEqual(read().views[0].config, { program, initial: config.initial, accent: '#008877' });
  assert.equal(toolFrame(evaluate(read(), {}), 'v1').controls.get('size').value, 10);
  click('Use theme color');
  assert.deepEqual(read().views[0].config, { program, initial: config.initial });
  change('Component', 'canvas');
  click('Confirm Change component');
  assert.equal(valid(), true);
  assert.ok(read().views[0].config.marks.length);
  assert.deepEqual(read().extensions, [{ key: 'canvas', version: 1 }]);
  assert.equal(input('Tool program'), undefined);
  click('Undo design edit');
  assert.equal(input('Tool program').props.value, program);
  assert.deepEqual(read().extensions, [{ key: 'tool', version: 1 }]);
  assert.equal(original.views[0].kind, 'table');
});

test('仅删除最后一个工具时撤下声明，不影响画布或其它扩展', t => {
  const def = emptyDefinition();
  const table = def.tables[0];
  const mixed = addView(addView(def, table), table);
  const source = syncViewExtensions({
    ...mixed, extensions: [{ key: 'operations', version: 1 }],
    views: mixed.views.map((v, i) => viewKind(v, i < 2 ? 'tool' : 'canvas', table)),
  });
  assert.equal(editorError(source), '');
  const { click, read } = mount(t, source);
  click('Delete view');
  click('Confirm Delete view');
  assert.deepEqual(read().extensions, source.extensions);
  assert.deepEqual(read().views, source.views.slice(1));
  assert.deepEqual(removeView(read(), 0).extensions, [{ key: 'operations', version: 1 }, { key: 'canvas', version: 1 }]);
  click('Delete view');
  click('Confirm Delete view');
  assert.deepEqual(read().extensions, [{ key: 'operations', version: 1 }, { key: 'canvas', version: 1 }]);
  assert.equal(read().views[0].extension, 'canvas');
});
