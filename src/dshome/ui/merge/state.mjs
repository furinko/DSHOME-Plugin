// Pure expansion state for merged process rows. State belongs to one session
// and is deliberately keyed by member identity, not by DOM position: a group
// that grows at the tail or loses a member keeps its open/closed choice.
// Nothing here is persisted; a new session starts fully collapsed.

function overlaps(entry, scope, keys) {
  if (entry.scope !== scope) return false;
  return entry.keys.some(key => keys.includes(key));
}

/**
 * Create an empty merge state. `sessionId` is set by the first reconcile.
 * @returns {{
 *   reconcile: (sessionId: string, groups: readonly object[]) => object[],
 *   toggle: (group: {scope: string, keys: readonly string[]}) => boolean,
 *   isOpen: (group: {scope: string, keys: readonly string[]}) => boolean,
 *   reset: () => void,
 *   dispose: () => void,
 *   snapshot: () => {session: string|null, open: {scope: string, keys: string[]}[]},
 * }}
 */
export function createMergeState() {
  let session = null;
  let open = [];
  let disposed = false;

  function reset() {
    session = null;
    open = [];
  }

  function reconcile(sessionId, groups) {
    if (disposed) return [];
    if (sessionId !== session) { session = sessionId; open = []; }
    const previous = open;
    const next = [];
    const result = groups.map(group => {
      const keys = [...group.keys];
      const wasOpen = previous.some(entry => overlaps(entry, group.scope, keys));
      if (wasOpen) next.push({ scope: group.scope, keys });
      return { ...group, open: wasOpen };
    });
    open = next;
    return result;
  }

  function toggle(group) {
    if (disposed) return false;
    const keys = [...group.keys];
    const isOpen = open.some(entry => overlaps(entry, group.scope, keys));
    if (isOpen) open = open.filter(entry => !overlaps(entry, group.scope, keys));
    else open.push({ scope: group.scope, keys });
    return !isOpen;
  }

  function isOpen(group) {
    const keys = [...group.keys];
    return open.some(entry => overlaps(entry, group.scope, keys));
  }

  return {
    reconcile,
    toggle,
    isOpen,
    reset,
    dispose() { disposed = true; reset(); },
    snapshot() {
      return { session, open: open.map(entry => ({ scope: entry.scope, keys: [...entry.keys] })) };
    },
  };
}
