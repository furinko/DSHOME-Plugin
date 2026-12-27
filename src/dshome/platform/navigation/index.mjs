import { createRail } from './rail.mjs';
import { isArchived } from '../core/index.mjs';
export { navigationZh, navigationEn } from './rail.mjs';

const slot = 'sidebar.workspaces';
const noop = () => {};
const empty = { active: false, ready: false, disabled: true, home: false, items: [] };

// A composed space has a root board of the same name. Render that board
// once, not both the space and its root. Nothing from the apps crosses here.
function project(state, home) {
  const open = new Set(state.open);
  const roots = new Set(state.spaces?.map(space => space.boardId));
  return state.boards.filter(board => !isArchived(state, board)).map(board => ({
    id: board.id, name: board.name, space: roots.has(board.id), favorite: !!board.favorite,
    open: open.has(board.id), current: !home && state.active === board.id,
  }));
}

function sameRows(a, b) {
  return a.length === b.length && a.every((row, i) => {
    const next = b[i];
    return row.id === next.id && row.name === next.name && row.subtitle === next.subtitle &&
      row.space === next.space && row.favorite === next.favorite &&
      row.open === next.open && row.current === next.current;
  });
}

// Only the main owns commands and mutable work. This adapter follows the
// layout even when the user leaves through a different plugin or Session.
export function createNavigation(ctx, React, api, { panel, enter, leave }) {
  const listeners = new Set();
  const source = ctx.layout.panelInfo;
  let snapshot = empty, owner, disposed = false, region;
  function update(next) {
    if (next.active === snapshot.active && next.ready === snapshot.ready &&
      next.disabled === snapshot.disabled && next.home === snapshot.home && sameRows(snapshot.items, next.items)) return;
    snapshot = next;
    for (const notify of listeners) notify();
  }
  function publish({ state, home, disabled, onHome, onOpen, onCreate, studio, hasStudio, studioRows = [] }) {
    if (disposed || !snapshot.active) return noop;
    const ready = !!(state || hasStudio);
    const view = { active: true, ready, disabled: !ready || !!disabled, home: !!home,
      items: state ? [...studioRows, ...project(state, home || studio)] : hasStudio ? studioRows : [] };
    const lease = owner = { onHome, onOpen, onCreate, view };
    update(view);
    return () => {
      if (owner !== lease) return;
      owner = undefined;
      // Layout effects clean up before publishing fresh closures. Revoke
      // commands now but don't flash an empty sidebar between those effects.
      queueMicrotask(() => {
        if (!disposed && !owner && snapshot.active) update({ ...empty, active: true });
      });
    };
  }
  const canAct = () => !disposed && snapshot.active && !snapshot.disabled && !!owner;
  const navigation = {
    subscribe(fn) { if (!disposed) listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => snapshot,
    publish,
    enter: () => !disposed && enter(),
    leave: () => !disposed && leave(),
    create: () => canAct() && owner.onCreate(),
    home: () => canAct() && owner.onHome(),
    open: id => canAct() && snapshot.items.some(row => row.id === id) && owner.onOpen(id),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      owner = undefined;
      listeners.clear();
      snapshot = empty;
      region?.release?.();
      region = undefined;
    },
  };
  const Rail = createRail(React, ctx, api, navigation);
  function mount() {
    if (disposed || !snapshot.active) return noop;
    // A conflicting priority can fail during *later* sidebar declaration.
    // Keep this catch inside inject's callback; never break the host shell.
    try { return ctx.slots.register({ name: slot, priority: -1 }, Rail); }
    catch { return noop; }
  }
  function sync() {
    const active = source.getSnapshot().activePanelId === panel;
    if (disposed || active === snapshot.active) return;
    if (active) {
      // Either store notification or slot registration can synchronously
      // trigger a second navigation. Only this activation owns its disposer.
      const lease = region = {};
      // React can batch a leave/return into one commit with no unmount.
      // The center's effect cleanup, not layout, revokes its publication.
      update(owner?.view ?? { ...empty, active: true });
      if (region !== lease) return;
      try { lease.release = ctx.slots.inject(slot, mount); }
      catch { /* Optional region unavailable; leave the main panel usable. */ }
      if (region !== lease) lease.release?.();
    } else {
      const previous = region;
      region = undefined;
      previous?.release?.();
      update(empty);
    }
  }
  const unsubscribe = source.subscribe(sync);
  sync();
  return navigation;
}
