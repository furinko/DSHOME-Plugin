// Only the dock is both Session-scoped and nested inside a particular frame.
// No session id is inferred from hero state, a global selection or a DOM id alone.
export function mainSession(snapshot) {
  const candidates = Object.values(snapshot?.byId ?? {}).filter(item => item?.retainedBy?.mainView > 0)
  const id = candidates.length === 1 ? candidates[0].id : undefined
  return typeof id === 'string' && id ? id : undefined
}

export function matchMain(records, generation) {
  if (!generation || generation.signal?.aborted) return null
  const frames = records.filter(record => record.kind === 'frame' && record.main)
  if (frames.length !== 1) return null
  const frame = frames[0]
  const bridges = records.filter(record => record.kind === 'bridge' && record.frame === frame.token)
  if (bridges.length !== 1) return null
  const bridge = bridges[0]
  const id = bridge.id
  // SDK input roots are unique per Session, not per occurrence. A second
  // editable root is ambiguous even when rendered in an embedded occurrence.
  if (records.some(record => record.kind === 'bridge' && record !== bridge && record.id === id)) return null
  if (!id || !frame.valid(id) || bridge.ownerId !== id || bridge.mainId !== id || !bridge.retained ||
      bridge.open !== 'open' || bridge.panel !== null || !bridge.status || typeof bridge.status !== 'object' ||
      !('pendingInteraction' in bridge.status) || bridge.status.pendingInteraction != null) return null
  const entries = records.filter(record => record.kind === 'entry' && record.id === id &&
    (frame.hero ? record.frame === frame.token : !record.frame))
  if (entries.length !== 1 || entries[0].hero !== frame.hero) return null
  return { id, generation, frame, bridge, entry: entries[0] }
}

export const sameBinding = (a, b) => Boolean(a && b && a.id === b.id && a.generation === b.generation &&
  a.frame.token === b.frame.token && a.bridge.token === b.bridge.token && a.bridge.actions === b.bridge.actions)

export const vacant = input => input?.phase === 'plain' && input.draft === '' && !input.claim &&
  Number.isSafeInteger(input.draftRev) && Array.isArray(input.attachmentIds) && !input.attachmentIds.length &&
  Array.isArray(input.occurrences) && !input.occurrences.length

export function offerDraft(read, binding, text) {
  // Read twice and let the editor perform the final selection + draftRev CAS.
  try {
    const current = read()
    if (!sameBinding(current, binding)) return false
    const { actions, input } = current.bridge
    if (!vacant(input)) return false
    const span = actions.captureInsertion()
    if (span?.start !== 0 || span.end !== 0 || span.draftRev !== input.draftRev) return false
    const next = read()
    if (!sameBinding(next, current) || !vacant(next.bridge.input) || next.bridge.input.draftRev !== span.draftRev) return false
    return actions.insertText(text, span) === true
  } catch { return false }
}

export function createLink({ generation, available, stop }) {
  const records = new Map(), listeners = new Set()
  let selected = null, lost = false, renderFailed = false, disposed = false, handoff = false
  let receipt
  let snapshot = { binding: null, active: false, lost, renderFailed, inserted: false }
  const read = () => !disposed && available() ? matchMain([...records.values()], generation()) : null
  const notify = () => {
    const binding = read()
    // The first sent message exchanges the hero button for the header in
    // a single commit. Block all operations in the gap, then check again
    // before paint. Never defer an approval, another dock or a lost carrier.
    if (handoff && !binding && selected && generation() === selected.generation && available()) {
      const bridge = records.get(selected.bridge.token)
      const peers = [...records.values()].filter(item => item.kind === 'bridge' && item.id === selected.id)
      if (peers.length === 1 && bridge === peers[0] && bridge.mainId === selected.id &&
          bridge.panel === null && bridge.retained && bridge.status && !bridge.status.pendingInteraction) return
    }
    if (selected && !sameBinding(binding, selected)) {
      if (!available() || generation() !== selected.generation) lost = true
      const previous = selected
      selected = null
      stop(previous.id)
    } else if (selected) selected = binding
    if (receipt && (binding?.id !== receipt.id || (binding?.bridge.input && binding.bridge.input.draftRev !== receipt.rev))) receipt = null
    snapshot = { binding, active: !!selected, lost, renderFailed, inserted: !!receipt }
    for (const listener of listeners) listener()
  }
  function close(failed = false, inserted = false) {
    const previous = selected
    receipt = inserted && previous ? { id: previous.id, rev: previous.bridge.input?.draftRev } : null
    selected = null
    lost = failed === true
    renderFailed = failed === 'render'
    if (previous) stop(previous.id)
    notify()
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    put(token, data) { if (!disposed) { records.set(token, { ...data, token }); notify() } },
    remove(token) {
      if (!records.delete(token)) return
      if (selected?.entry.token === token && selected.entry.hero) {
        handoff = true
        queueMicrotask(() => { handoff = false; if (!disposed) notify() })
      }
      notify()
    },
    notify,
    toggle(entry) {
      const binding = read()
      if (binding?.entry.token !== entry) return
      if (selected) return close()
      selected = binding
      receipt = null
      lost = false
      renderFailed = false
      notify()
    },
    close,
    current() {
      const binding = read()
      return sameBinding(binding, selected) ? binding : null
    },
    dispose() {
      disposed = true
      records.clear()
      close()
      listeners.clear()
    },
  }
}

// A temporary display:none measurement is not a Session change. Keep the
// last usable width so a hidden host panel cannot tear down a pending save.
export const measuredWidth = (previous, width) => Number.isFinite(width) && width > 0 ? width : previous
export const minChat = 328
export const maxChat = width => Math.max(minChat, Math.min(820, Math.floor(width - 426)))
export const chatWidth = (width, value) => Math.max(minChat, Math.min(maxChat(width), Math.round(value)))
export const compact = width => width < 780

// Resizing is presentation only. The same decision gates the native body,
// minimap and assistant splitter without changing the lease or saved width.
export function framePresentation({ binding, active }, token, hero, size, split) {
  const owns = binding?.frame.token === token && size > 0
  const show = owns && active
  const hidden = show && (compact(size) || split.folded)
  const progressId = owns && !hero && !binding.frame.hero && !hidden ? binding.id : null
  return { show, hidden, progressId }
}

const prefKey = 'dshome-plugin.whale.split.v1'
export function loadSplit() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(prefKey))
    if (Number.isFinite(value?.width) && typeof value.folded === 'boolean') {
      return { width: chatWidth(1600, value.width), folded: value.folded }
    }
  } catch { /* Storage can be disabled. */ }
  return { width: 384, folded: false }
}
export function saveSplit({ width, folded }) {
  try { globalThis.localStorage?.setItem(prefKey, JSON.stringify({ width, folded })) } catch { /* memory only */ }
}
