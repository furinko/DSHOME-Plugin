import test from 'node:test';
import assert from 'node:assert/strict';
import { isLiveView, isPageVisible, usePageVisible } from '../../src/dshome/platform/studio/client/visibility.mjs';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

function fakeDocument(hidden = false) {
  const listeners = new Set();
  return {
    hidden, visibilityState: hidden ? 'hidden' : 'visible',
    listeners,
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn); },
    emit() { for (const fn of [...listeners]) fn(); },
  };
}

test('isLiveView 与 isPageVisible 纯函数契约', () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(isPageVisible(), true);
  assert.equal(isLiveView(true, true), true);
  assert.equal(isLiveView(undefined, true), true);
  assert.equal(isLiveView(false, true), false);
  assert.equal(isLiveView(true, false), false);
  assert.equal(isLiveView(true, undefined), true);
});

test('usePageVisible 监听 visibilitychange 并在卸载时移除监听', async t => {
  const doc = fakeDocument(false);
  globalThis.document = doc;
  t.after(() => { delete globalThis.document; });
  const runtime = createRuntime();
  t.after(() => runtime.unmount());
  const { React, h } = runtime;
  function Probe() {
    const visible = usePageVisible(React);
    return h('span', { 'data-visible': String(visible) }, String(visible));
  }
  runtime.mount(h(Probe, {}));
  await runtime.settle(2);
  assert.equal(runtime.text(), 'true');
  assert.equal(doc.listeners.size, 1);

  doc.hidden = true; doc.visibilityState = 'hidden'; doc.emit();
  await runtime.settle(3);
  assert.equal(runtime.text(), 'false');

  doc.hidden = false; doc.visibilityState = 'visible'; doc.emit();
  await runtime.settle(3);
  assert.equal(runtime.text(), 'true');

  runtime.unmount();
  assert.equal(doc.listeners.size, 0, 'listener removed on unmount');
});

test('ProjectPanel 把 document.hidden 并入 live：隐藏停项目轮询，恢复可见立即刷新 assistantProjects', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const doc = fakeDocument(false);
  globalThis.document = doc;
  t.after(() => { delete globalThis.document; });

  const definition = validateDefinition({
    version: 3, name: '项目可见性',
    tables: [{ key: 'items', label: '事项', primary: 'name', fields: [{ key: 'name', label: '名称', type: 'text' }] }],
    views: [{ key: 'v', title: '事项', table: 'items', kind: 'table' }],
  });
  const board = { id: 'pb-vis', name: '项目可见性', project: '', revision: 1, archived: false,
    definition, data: { items: [] }, base: { items: [] }, bindings: {}, evidence: [] };
  const projectItem = { id: 'proj-1', sessionId: 'sess-1', scope: null,
    roots: [{ label: '目录', path: 'C:/work' }], goal: '检查', plan: [], runs: [], pending: 0, commit: null, orphaned: false };
  let projectReads = 0;
  const api = {
    t: (_, fallback) => fallback, setDirty() {}, subscribe: () => () => {},
    async studio(req) {
      if (req.action === 'list') return { boards: [board] };
      if (req.action === 'get') return structuredClone(board);
      if (req.action === 'scenarios') return { scenarios: [] };
      if (req.action === 'assistantProjects') { projectReads += 1; return { version: 1, items: [structuredClone(projectItem)] }; }
      throw Error(`Unexpected ${req.action}`);
    },
  };
  const ui = createRuntime();
  t.after(() => { ui.unmount(); disposeStudio(api); });
  const Studio = createStudio(ui.React, { projectPollMs: 100, assistantPollMs: 60000 });
  ui.mount(ui.h(Studio, { api, state: {}, locale: 'zh', active: true, initialMode: 'open', initialBoardId: board.id }));
  await ui.settle(10);
  assert.equal(projectReads, 1, 'visible mount reads assistantProjects once');

  t.mock.timers.tick(400);
  await ui.settle(4);
  assert.equal(projectReads, 2, 'visible interval polls project status');

  doc.hidden = true; doc.visibilityState = 'hidden'; doc.emit();
  await ui.settle(4);
  t.mock.timers.tick(5000);
  await ui.settle(4);
  assert.equal(projectReads, 2, 'hidden document stops project polling');

  doc.hidden = false; doc.visibilityState = 'visible'; doc.emit();
  await ui.settle(4);
  assert.equal(projectReads, 3, 'returning to visible immediately refreshes assistantProjects');
});
