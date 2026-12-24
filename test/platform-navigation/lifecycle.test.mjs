import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigation } from '../../src/dshome/platform/navigation/index.mjs';

const panel = 'dshome-whale-platform';

function fixture(state) {
  const listeners = new Set(), seats = new Set(), opened = [];
  let activePanelId = panel, declaration;
  const panelInfo = {
    getSnapshot: () => ({ activePanelId }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const slots = {
    inject(name, mount) { declaration = () => { declaration = mount(); }; declaration(); return () => { declaration?.(); declaration = undefined; }; },
    register(options) { seats.add(options); return () => seats.delete(options); },
  };
  const nav = createNavigation({ layout: { panelInfo }, slots }, {}, {}, {
    panel, enter: () => { activePanelId = panel; for (const fn of listeners) fn(); return true; },
    leave: () => { activePanelId = null; for (const fn of listeners) fn(); return true; },
  });
  nav.enter();
  const publish = patch => nav.publish({ state, home: false, disabled: false, onHome() {}, onOpen() {}, onCreate() {}, ...patch });
  return { nav, publish, seats, opened };
}

const base = {
  boards: [
    { id: 'b1', name: 'Root', favorite: false, spaceId: 's1', app: { modules: [] } },
    { id: 'b2', name: 'Child', favorite: true, spaceId: 's1', app: { modules: [] } },
    { id: 'b3', name: 'Solo', favorite: false, spaceId: null, app: { modules: [] } },
    { id: 'b4', name: 'Flagged', favorite: true, spaceId: null, archived: true, app: { modules: [] } },
  ],
  spaces: [{ id: 's1', name: 'Root', boardId: 'b1', project: 'P' }],
  open: ['b3'], active: 'b3',
};

test('侧栏按有效归档过滤：归档台、单独归档子台与归档空间全部成员均不出现', () => {
  const { nav, publish, opened } = fixture(structuredClone(base));
  publish();
  assert.deepEqual(nav.getSnapshot().items.map(item => item.id), ['b1', 'b2', 'b3']);
  // 单独归档子台
  const child = structuredClone(base);
  child.boards[1].archived = true;
  publish({ state: child });
  assert.deepEqual(nav.getSnapshot().items.map(item => item.id), ['b1', 'b3']);
  // 空间归档：根台与未单独归档的子台都不显示，侧栏不出空间条目
  const space = structuredClone(base);
  space.spaces[0].archived = true;
  publish({ state: space });
  assert.deepEqual(nav.getSnapshot().items.map(item => item.id), ['b3']);
  // 恢复空间后，之前单独归档的子台仍不显示
  const restored = structuredClone(space);
  restored.boards[1].archived = true;
  restored.spaces[0].archived = false;
  publish({ state: restored });
  assert.deepEqual(nav.getSnapshot().items.map(item => item.id), ['b1', 'b3']);
  // 打开命令不会把已归档对象带进来
  assert.equal(nav.open('b4'), false);
  nav.publish({ state: structuredClone(base), home: false, disabled: false, onHome() {}, onCreate() {}, onOpen: id => { opened.push(id); return true; } });
  assert.equal(nav.open('b4'), false);
  assert.equal(nav.open('b1'), true);
  assert.deepEqual(opened, ['b1']);
  nav.dispose();
});
