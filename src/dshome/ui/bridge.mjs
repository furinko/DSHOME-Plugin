// Only the dock is both Session-scoped and nested inside a particular frame.
// No session id is inferred from hero state, a global selection or a DOM id alone.
// rc.4 retains the destination before releasing the source. Both overlap
// and absence mean no writer (null); false is an explicit non-main route.
// publishRetention/projectList publish a new byId in rc.4. Only memoize the
// projection, never a panel, session binding, generation or permission.
const scopes = new WeakMap()
export function mainScope(snapshot) {
  const rows = snapshot?.byId
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) return false
  if (!scopes.has(rows)) scopes.set(rows, project(rows))
  return scopes.get(rows)
}
function project(rows) {
  let id = null
  for (const row of Object.values(rows)) {
    if (!(row?.retainedBy?.mainView > 0)) continue
    if (row.removed || row.origin === 'subagent' || row.origin === 'side' || row.parentId != null ||
        typeof row.id !== 'string' || !row.id) return false
    if (id) return null
    id = row.id
  }
  return id
}
export const mainSession = snapshot => mainScope(snapshot) || undefined

const nativeRequest = (pending, id) => (pending.sessionId == null || pending.sessionId === id) &&
  ['question', 'approval', 'plan-review'].includes(pending.kind)

export function matchMain(records, generation) {
  if (!generation || generation.signal?.aborted) return null
  const frames = records.filter(record => record.kind === 'frame' && record.main)
  if (frames.length !== 1) return null
  const frame = frames[0]
  if (frame.size === 0) return null
  const bridges = records.filter(record => record.kind === 'bridge' && record.frame === frame.token)
  if (bridges.length !== 1) return null
  const bridge = bridges[0]
  const id = bridge.id
  // SDK input roots are unique per Session, not per occurrence. A second
  // editable root is ambiguous even when rendered in an embedded occurrence.
  if (records.some(record => record.kind === 'bridge' && record !== bridge && record.id === id)) return null
  if (!id || !frame.valid(id) || bridge.ownerId !== id || bridge.mainId !== id || !bridge.retained ||
      bridge.open !== 'open' || bridge.panel !== null || !bridge.status || typeof bridge.status !== 'object' ||
      bridge.removed || !('pendingInteraction' in bridge.status)) return null
  const pending = bridge.status.pendingInteraction
  if (pending != null && !nativeRequest(pending, id)) return null
  const entries = records.filter(record => record.kind === 'entry' && record.id === id &&
    (frame.hero ? record.frame === frame.token : !record.frame))
  if (entries.length !== 1 || entries[0].hero !== frame.hero) return null
  return { id, generation, frame, bridge, entry: entries[0], pending: pending != null }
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
    if (!sameBinding(current, binding) || current.lease !== binding.lease || current.pending || binding.pending) return false
    const { actions, input } = current.bridge
    if (!vacant(input)) return false
    const span = actions.captureInsertion()
    if (span?.start !== 0 || span.end !== 0 || span.draftRev !== input.draftRev) return false
    const next = read()
    if (!sameBinding(next, current) || next.lease !== current.lease || next.pending ||
        !vacant(next.bridge.input) || next.bridge.input.draftRev !== span.draftRev) return false
    return actions.insertText(text, span) === true
  } catch { return false }
}

export function createLink({ generation, available, stop, owns = () => true, status, scope, session, panel }) {
  const records = new Map(), listeners = new Set()
  // The page choice outlives every individual mount. The lease never does.
  let wanted = false, lease = 0, failed = null
  let selected = null, lost = false, renderFailed = false, disposed = false, handoff = false
  let receipt, wait, lastSize, target, timedOut = false
  let borrowed, release
  function watch(source) {
    if (source === borrowed) return
    release?.()
    borrowed = source
    if (!source) { release = undefined; return }
    let { openState, removed } = source.getSnapshot()
    release = source.subscribe(() => {
      if (borrowed !== source) return
      const next = source.getSnapshot()
      if (next.openState === openState && next.removed === removed) return
      openState = next.openState
      removed = next.removed
      notify()
    })
  }
  function waiting(enabled) {
    if (!enabled && wait) {
      clearTimeout(wait.hint); clearTimeout(wait.deadline); wait = null
    }
    if (!enabled || wait) return
    // Neither timer gates paint, authority or exit. Notifications never
    // renew a stalled handoff. Old callbacks cannot affect a later wait.
    const ticket = wait = { slow: false }
    ticket.hint = setTimeout(() => {
      if (wait === ticket) { ticket.slow = true; notify() }
    }, 400)
    ticket.deadline = setTimeout(() => {
      if (wait === ticket) { timedOut = true; notify() }
    }, 8000)
  }
  function transition(id, source) {
    const carrier = generation()
    if (id === false || !carrier || carrier.signal?.aborted || !available()) return null
    const live = source?.getSnapshot()
    if (live?.openState === 'error' || live?.removed) return null
    const rows = [...records.values()]
    const frames = rows.filter(r => r.kind === 'frame' && r.main)
    const docks = rows.filter(r => r.kind === 'bridge')
    let pendingFrame
    for (const frame of frames) {
      const dock = docks.find(d => d.frame === frame.token)
      if (dock && docks.some(d => d !== dock && d.id === dock.id)) return null
      const owner = scope ? id : dock?.id
      if (!owner || !frame.valid(owner)) continue
      if (dock && (dock.id !== owner || dock.ownerId !== owner)) continue
      if (dock && (dock.panel != null || dock.removed || !['open', 'cold', 'loading'].includes(dock.open))) return null
      const request = (status ? status(owner) : dock?.status)?.pendingInteraction
      if (request == null) continue
      if (!nativeRequest(request, owner)) return null
      pendingFrame = frame.token
    }
    return { pendingFrame }
  }
  let snapshot = { binding: null, active: false, lost, renderFailed, inserted: false }
  const read = () => {
    if (disposed || !available() || (panel && panel.getSnapshot().activePanelId !== null)) return null
    const rows = [...records.values()]
    const binding = matchMain(status ? rows.map(row => row.kind === 'bridge' ? { ...row, status: status(row.id) } : row) : rows, generation())
    if (!binding || !owns(binding.id)) return null
    if (session) {
      const live = session(binding.id)?.getSnapshot()
      if (live?.sessionId !== binding.id || live.openState !== 'open' || live.removed) return null
    }
    return { ...binding, lease }
  }
  const accepts = (binding, expected) => sameBinding(binding, expected) && binding.lease === expected.lease &&
    binding.entry.token === expected.entry.token
  const notify = () => {
    const binding = read()
    // The first sent message exchanges the hero button for the header in
    // a single commit. Block all operations in the gap, then check again
    // before paint. Never defer another dock or a lost carrier.
    if (wanted && handoff && !binding && selected && owns(selected.id) && generation() === selected.generation && available()) {
      const bridge = records.get(selected.bridge.token)
      const peers = [...records.values()].filter(item => item.kind === 'bridge' && item.id === selected.id)
      if (peers.length === 1 && bridge === peers[0] && bridge.mainId === selected.id &&
          !bridge.removed && bridge.open === 'open' && bridge.panel === null && bridge.retained && bridge.status) return
    }
    if (!sameBinding(binding, failed)) failed = null
    const previous = selected
    selected = wanted && !failed ? binding : null
    if (!sameBinding(snapshot.binding, binding) || !!previous !== !!selected) lease++
    if (binding) binding.lease = lease
    if (selected) lost = renderFailed = timedOut = false
    else if (previous && (!available() || generation() !== previous.generation)) lost = true
    if (previous && !sameBinding(previous, selected)) stop(previous.id)
    if (receipt && (binding?.id !== receipt.id || (binding?.bridge.input && binding.bridge.input.draftRev !== receipt.rev))) receipt = null
    if (binding) lastSize = measuredWidth(lastSize, binding.frame.size)
    const id = wanted && !disposed ? scope?.() : undefined
    if (id && target !== id) {
      target = id
      timedOut = false
      waiting(false)
    }
    // Borrow only during handoff; before the dock exists, history can fail
    // without changing either the list or the interaction status.
    const source = !binding && id && available() && !timedOut ? session?.(id) : undefined
    const gap = !binding && wanted && !lost && !renderFailed && !timedOut && transition(id, source)
    watch(gap ? source : undefined)
    waiting(gap)
    snapshot = { binding, active: !!selected || !!gap, lastSize, pendingFrame: gap?.pendingFrame, slow: !!wait?.slow,
      lost, renderFailed, inserted: !!receipt }
    for (const listener of listeners) listener()
  }
  function close(reason = false, inserted = false, expected) {
    if (expected && (!selected || !accepts(read(), expected))) return
    const previous = selected
    receipt = inserted && previous ? { id: previous.id, rev: previous.bridge.input?.draftRev } : null
    // Never loop on a failed read/render; retry on a new owner or explicit click.
    failed = reason ? previous : null
    if (!reason) wanted = false
    lost = reason === true
    renderFailed = reason === 'render'
    notify()
  }
  // Panel switches can unmount all three carriers before a new one exists.
  // Retire the intent even in that gap. stop() keeps per-session drafts; a
  // return to Conversation never silently reopens the old split view.
  const offPanel = panel?.subscribe(() => {
    if (wanted && panel.getSnapshot().activePanelId !== null) close()
  })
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
    leave(expected) { if (expected === snapshot && snapshot.active && !snapshot.binding) close() },
    toggle(entry, expected) {
      const binding = read()
      if (!binding || binding.entry.token !== entry || (expected && !accepts(binding, expected))) return
      if (selected) return close()
      wanted = true
      failed = null
      receipt = null
      lost = false
      renderFailed = false
      notify()
    },
    close,
    current(expected) {
      const binding = read()
      return sameBinding(binding, selected) && (!expected || accepts(binding, expected)) ? binding : null
    },
    dispose() {
      if (disposed) return
      disposed = true
      offPanel?.()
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
export function framePresentation({ binding, active, lastSize, pendingFrame }, token, hero, size, split, main = true) {
  const owns = main && binding?.frame.token === token && size > 0
  if (main && active && !owns) {
    size = measuredWidth(lastSize ?? 0, size)
    const assist = pendingFrame === token || (binding?.frame.token === token && binding.pending)
    return { show: true, transition: true, size, hidden: !assist && (compact(size) || split.folded),
      assist, solo: assist && compact(size), progressId: null }
  }
  const show = owns && active
  if (show && binding.pending) return { show, hidden: false, progressId: null, assist: true, solo: compact(size) }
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
