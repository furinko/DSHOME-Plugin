export function source(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { value = next; for (const fn of listeners) fn(); },
    size: () => listeners.size,
  };
}

export const selection = (...ids) => ({ byId: Object.fromEntries(ids.map(id => [id, { id, retainedBy: { mainView: 1 } }])) });
export function stores() {
  return {
    connection: { generation: source({ id: 1, host: { home: '/fixture' } }) },
    sessions: { list: source(selection('A')) },
    layout: { panelInfo: source({ activePanelId: null }) },
    uiSession: { sessionStatus: source(new Map([['A', { running: true, pendingInteraction: undefined }]])) },
  };
}
