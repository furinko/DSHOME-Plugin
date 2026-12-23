import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigation } from '../../src/dshome/platform/navigation/index.mjs';

const panel = 'dshome-whale-platform';
const catalog = {
  boards: [
    { id: 'b1', name: 'Outline', favorite: true, spaceId: 's1', project: 'private', instances: [{ text: 'private' }] },
    { id: 'b2', name: 'Draft', favorite: false, spaceId: null, app: { prompt: 'private' } },
    { id: 'b3', name: 'Retired', favorite: true, archived: true },
  ],
  spaces: [{ id: 's1', name: 'Outline', boardId: 'b1' }], open: ['b2', 'b1'], active: 'b1',
};

// Headless contract fixture. No React/DOM simulation or remote state.
function fixture({ initial = null, conflict = false, missing = false, fault = false } = {}) {
  const listeners = new Set(), calls = [], seats = new Set();
  let activePanelId = initial, installs = 0, declaration;
  function select(id) {
    activePanelId = id;
    for (const listener of listeners) listener();
    return true;
  }
  const panelInfo = {
    getSnapshot: () => ({ activePanelId }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const slots = {
    inject(name, mount) {
      if (fault) throw Error('unavailable');
      installs++;
      let release;
      declaration = () => { release?.(); release = mount(); };
      if (!missing) declaration();
      return () => { release?.(); declaration = undefined; };
    },
    register(options) {
      if (conflict) throw Error('slot occupied');
      seats.add(options);
      return () => seats.delete(options);
    },
  };
  const nav = createNavigation({ layout: { panelInfo }, slots }, {}, {}, {
    panel, enter: () => select(panel), leave: () => select(null),
  });
  const publish = patch => nav.publish({ state: catalog, home: false, disabled: false,
    onHome: () => calls.push('home'), onOpen: id => calls.push(id), onCreate: () => calls.push('create'), ...patch });
  return { nav, publish, calls, select, seats, listeners, installs: () => installs, declare: () => declaration?.() };
}

test('only the selected main claims the browser, leaving for any panel restores it', () => {
  const { nav, seats, select, installs, listeners } = fixture();
  assert.equal(installs(), 0);
  assert.equal(nav.enter(), true);
  assert.equal(nav.getSnapshot().active, true);
  assert.deepEqual([...seats], [{ name: 'sidebar.workspaces', priority: -1 }]);
  select(panel);
  assert.equal(installs(), 1);
  select('settings');
  assert.equal(seats.size, 0);
  assert.equal(nav.getSnapshot().active, false);
  select(panel);
  assert.equal(nav.leave(), true);
  assert.equal(seats.size, 0);
  select(panel);
  nav.dispose(); nav.dispose();
  assert.equal(seats.size, 0);
  assert.equal(listeners.size, 0);
  assert.equal(nav.enter(), false);
  select(panel);
  assert.equal(seats.size, 0);
});

test('cold active panel survives late or repeated declarations; teardown cancels waits', () => {
  const { nav, seats, declare } = fixture({ initial: panel, missing: true });
  assert.equal(seats.size, 0);
  declare(); declare();
  assert.equal(seats.size, 1);
  nav.leave(); declare();
  assert.equal(seats.size, 0);
  nav.dispose();
});

test('a conflicting or unavailable slot cannot break other navigation actions', () => {
  for (const options of [{ conflict: true }, { missing: true, conflict: true }, { fault: true }]) {
    const { nav, publish, declare, calls, seats } = fixture(options);
    nav.enter(); declare(); publish();
    nav.create(); nav.home(); nav.open('b1');
    assert.deepEqual(calls, ['create', 'home', 'b1']);
    assert.equal(seats.size, 0);
    assert.equal(nav.leave(), true);
    nav.dispose();
  }
});

test('a single compact row per live board, never business data or retired boards', () => {
  const { nav, publish, calls } = fixture({ initial: panel });
  publish();
  const { items } = nav.getSnapshot();
  assert.deepEqual(items, [
    { id: 'b1', name: 'Outline', space: true, favorite: true, open: true, current: true },
    { id: 'b2', name: 'Draft', space: false, favorite: false, open: true, current: false },
  ]);
  publish({ home: true });
  assert.ok(nav.getSnapshot().items.every(item => !item.current));
  nav.open('b3'); nav.open('unknown'); nav.open('b2');
  assert.deepEqual(calls, ['b2']);
  nav.dispose();
});

test('a board inside a space is not a second workspace shortcut', () => {
  const { nav, publish } = fixture({ initial: panel });
  publish({ state: { ...catalog, boards: [...catalog.boards, { id: 'b4', name: 'Child', spaceId: 's1' }] } });
  assert.deepEqual(nav.getSnapshot().items.filter(item => item.space).map(item => item.name), ['Outline']);
  nav.dispose();
});

test('a subscriber leaving on activation cannot leak a pending sidebar injection', () => {
  const { nav, installs, seats } = fixture();
  nav.subscribe(() => { if (nav.getSnapshot().active) nav.leave(); });
  nav.enter();
  assert.equal(installs(), 0);
  assert.equal(seats.size, 0);
  nav.dispose();
});

test('commands honor readiness, blocking dialogs, unmount, leaving, and disposal', async () => {
  const { nav, publish, calls, select } = fixture({ initial: panel });
  const tryAll = () => { nav.home(); nav.open('b1'); nav.create(); };
  tryAll(); publish({ state: null }); tryAll();
  publish({ disabled: true }); tryAll();
  const release = publish(); release(); tryAll();
  await Promise.resolve();
  assert.equal(nav.getSnapshot().ready, false);
  const unmount = publish(); select('other'); tryAll();
  assert.equal(nav.getSnapshot().items.length, 0);
  unmount();
  select(panel); tryAll();
  publish(); nav.dispose(); publish(); tryAll();
  assert.deepEqual(calls, []);
});

test('a batched leave and return needs no re-publish if the center never unmounted', () => {
  const { nav, publish, calls, select } = fixture({ initial: panel });
  const unmount = publish();
  select(null); nav.create();
  select(panel); nav.create();
  assert.equal(nav.getSnapshot().ready, true);
  assert.deepEqual(calls, ['create']);
  unmount(); nav.dispose();
});

test('effect cleanup followed by re-publish does not churn snapshots or drop new callbacks', async () => {
  const { nav, publish, calls } = fixture({ initial: panel });
  let updates = 0;
  const off = nav.subscribe(() => updates++);
  const first = publish(), snapshot = nav.getSnapshot();
  first();
  const second = publish({ state: structuredClone(catalog) });
  publish({ onCreate: () => calls.push('new') });
  second();
  await Promise.resolve();
  assert.equal(snapshot, nav.getSnapshot());
  assert.equal(updates, 1);
  nav.create();
  assert.deepEqual(calls, ['new']);
  off(); nav.dispose();
  assert.equal(updates, 1);
});
