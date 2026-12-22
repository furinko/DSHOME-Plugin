import { validateScene, evaluateScene, dispatchInteraction, runCustom, resolveAction } from '../scene/index.mjs'

function curveOf(node) {
  if (node.type === 'curve') return node
  for (const child of node.children ?? []) {
    const curve = curveOf(child)
    if (curve) return curve
  }
}

function unpack(scene, id) {
  const { canUndo, rowCount, ...data } = scene
  if (scene.id !== id || rowCount !== scene.rows?.length || typeof canUndo !== 'boolean') throw new Error()
  return { ...validateScene(data), rowCount, canUndo }
}

// One workspace per session. Only in-memory drafts survive a temporary return to chat.
// Each activation owns its requests. A discarded reply cannot start a follow-up read.
export function createWorkspace({ sessionId, run, alive, lost, tr }) {
  let state = { scenes: [], scene: null, view: {}, draft: null, notice: '', error: '', busy: '',
    proposal: null, tool: false, unknown: false, ready: false, manual: '' }
  let active = false, request, program, serial = 0
  const listeners = new Set()
  // Unmounted editors leave unfinished input in this Session, keyed by the
  // physical book source; never persist it in scene storage or browser storage.
  const drafts = new Map(), operations = new Set()
  let ordinary = false
  function cancelManuscript() {
    for (const controller of operations) controller.abort()
    operations.clear()
  }
  function manuscript(source) {
    if (!drafts.has(source)) {
      const retained = { current: null }
      drafts.set(source, { retained, onDirtyChange: dirty => { retained.dirty = dirty } })
    }
    return drafts.get(source)
  }
  async function invoke(owner, source, request) {
    const valid = () => source && source === state.novelSource && active === owner && alive() && !ordinary && !state.draft
    const changed = { ok: false, code: 'STALE', error: tr('ReadFailed') }
    if (!valid()) return changed
    const token = new AbortController()
    operations.add(token)
    try {
      const reply = await run(sessionId, { action: 'manuscript', source, request }, token.signal)
      if (reply?.uncertain || !valid() || token.signal.aborted) throw Error()
      return reply
    } catch { return { ok: false, code: 'UNCERTAIN', error: tr('Unknown'), uncertain: true } }
    finally { operations.delete(token) }
  }
  const patch = change => {
    state = { ...state, ...change }
    for (const listener of listeners) listener()
  }
  const cancelProgram = () => { program?.abort(); program = undefined }
  const changed = (scene, view = state.view) => {
    cancelProgram()
    const curve = curveOf(scene.layout)
    if (view.level != null && (!curve || view.level < curve.min || view.level > curve.max)) view = { ...view, level: null }
    const result = evaluateScene(scene, view)
    const next = { ...view, selectedId: result.selectedId, level: result.level, filter: result.filter }
    if (!result.rowIds.length) delete next.compareIds
    else if (view.compareIds) next.compareIds = result.compareIds
    return { scene, view: next, result, proposal: null, manual: '' }
  }
  const current = controller => active && alive() && !controller.signal.aborted
  const stopReading = draft => draft?.reading ? { ...draft, reading: false } : draft
  const clean = () => {
    if (!state.draft) return true
    patch({ error: tr('Dirty') })
    return false
  }
  function stop() {
    active = false
    cancelManuscript()
    serial++
    request?.abort()
    request = undefined
    cancelProgram()
    const unknown = state.busy === 'write' || state.unknown
    const draft = stopReading(state.draft)
    patch({ busy: '', ready: false, novelSource: null, proposal: null, unknown, manual: '', notice: '', draft })
  }
  async function call(cmd, controller) {
    if (!current(controller)) return
    let reply
    try { reply = await run(sessionId, cmd, controller.signal) } catch { reply = { disconnected: true } }
    if (!current(controller)) return
    if (reply?.disconnected || reply?.aborted) {
      const owner = active
      stop()
      lost(owner)
      return
    }
    if (reply?.uncertain) {
      patch({ unknown: true })
      throw new Error(reply.error || tr('Failed'))
    }
    if (reply?.ok !== true) throw new Error(reply?.error || tr('Failed'))
    return reply
  }
  async function refresh({ id, force = false, quiet = false, afterError = '' } = {}) {
    if (!active || !alive() || state.busy === 'write' || (quiet && request)) return
    if (id && (state.unknown || !clean())) return
    request?.abort()
    const controller = request = new AbortController()
    if (!quiet) patch({ busy: 'read', error: afterError, notice: '', manual: '' })
    let catalog
    try {
      const list = await call({ action: 'list' }, controller)
      if (!current(controller) || !list) return
      const scenes = list.scenes
      if (!Array.isArray(scenes)) throw new Error()
      if (state.novelSource !== list.novelSource) cancelManuscript()
      catalog = { scenes, tool: list.toolAvailable === true, novelSource: list.novelSource, ordinary }
      const previous = state.scene
      const reviewId = state.unknown && state.draft?.id?.trim()
      const preferred = id ?? previous?.id ?? (list.novelSource ? 'NovelDesk' : undefined)
      const item = scenes.find(s => s.id === reviewId) ?? scenes.find(s => s.id === preferred) ?? scenes[0]
      const update = { ...catalog, ready: true }
      if (!item) {
        cancelProgram()
        Object.assign(update, { scene: null, view: {}, proposal: null, result: null, notice: '', manual: '' })
      } else if (force || item.id !== previous?.id || item.revision !== previous.revision) {
        const detail = await call({ action: 'get', id: item.id }, controller)
        if (!current(controller) || !detail) return
        const scene = unpack(detail.scene, item.id)
        const same = previous?.id === scene.id
        if (same && scene.revision < previous.revision) throw new Error(tr('Failed'))
        Object.assign(update, changed(scene, same ? state.view : {}))
        update.notice = same && scene.revision !== previous.revision ? tr('Changed') : ''
      }
      if (afterError) update.error = afterError
      else if (!state.ready) update.error = ''
      patch(update)
    } catch (error) {
      // A valid list remains navigable when an individual scene fails. Never
      // pass that failure off as a writable detail or a successful save.
      if (current(controller)) patch({ ...catalog, error: afterError || error.message || tr('Failed'),
        notice: '', manual: '', ready: false })
    } finally {
      if (request === controller) {
        request = undefined
        if (!quiet) patch({ busy: '' })
      }
    }
  }
  async function write(cmd) {
    if (!active || !alive() || state.busy || !state.ready || state.unknown || state.draft?.reading) return
    const scene = state.scene
    if (cmd.action !== 'create' && (cmd.id !== scene?.id || cmd.expectedRevision !== scene.revision)) {
      patch({ error: tr('Stale') }); return
    }
    if (cmd.action === 'create' && state.scenes.some(s => s.id === cmd.id)) {
      patch({ error: tr('Duplicate') }); return
    }
    request?.abort()
    cancelProgram()
    const controller = request = new AbortController()
    patch({ busy: 'write', proposal: null, notice: '', error: '', unknown: false })
    let failure, received = false
    try {
      const detail = await call(cmd, controller)
      if (!current(controller) || !detail) return
      received = true
      const next = unpack(detail.scene, cmd.id)
      if (next.revision !== (cmd.expectedRevision ?? 0) + 1) throw new Error(tr('Failed'))
      const { id, title, revision, rowCount, canUndo } = next
      const summary = { id, title, revision, rowCount, canUndo }
      const scenes = cmd.action === 'create' ? [summary, ...state.scenes]
        : state.scenes.map(item => item.id === id ? summary : item)
      const view = cmd.action === 'create' ? {} : cmd.action === 'append'
        ? { ...state.view, filter: '', selectedId: next.rowIds[scene.rows.length] } : state.view
      const receipt = `${tr(cmd.action === 'undo' ? 'Undone' : 'Saved')} · v${revision}`
      patch({ ...changed(next, view), scenes, draft: null,
        notice: canUndo ? `${receipt} · ${tr('CanUndo')}` : receipt })
    } catch (error) {
      // A malformed success may already have committed. Never treat inability
      // to validate/evaluate the response as an explicit business rejection.
      if (received && current(controller)) patch({ unknown: true })
      failure = error.message || tr('Failed')
    } finally {
      if (request === controller) {
        request = undefined
        patch({ busy: '' })
        if (failure) await refresh({ force: true, afterError: failure })
      }
    }
  }
  // The file itself never goes to the Host. The draft object is the read lease:
  // any replacement, cancellation, later choice or Session stop revokes it.
  async function loadFile(file) {
    if (!active || !alive() || state.busy || !file || !['Import', 'Reuse'].includes(state.draft?.kind)) return
    // Revoke preview and row opt-in now; replace text and name together only
    // after a successful read. A failed choice must never erase typing.
    const draft = { ...state.draft, preview: null, reading: true, includeRows: false }
    patch({ draft, error: '', notice: '' })
    const valid = () => active && alive() && state.draft === draft
    try {
      const limit = draft.kind === 'Reuse' ? 2 : 1
      if (file.size > limit * 1048576) throw new Error(`${tr('Check')} · ≤ ${limit} MiB`)
      const bytes = await file.arrayBuffer()
      if (!valid()) return
      // File.text() silently substitutes U+FFFD, even outside the preview.
      // Reject malformed bytes, not valid UTF-8 containing a literal U+FFFD.
      let text
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { throw new Error(tr('InvalidUtf8')) }
      // Keep only one level, never the preview, parsed rows or opt-in.
      const previous = draft.text ? { text: draft.text, fileName: draft.fileName } : undefined
      if (valid()) patch({ draft: { ...draft, text, fileName: file.name, previous, reading: false } })
    } catch (error) {
      if (valid()) patch({ draft: stopReading(draft), error: error.message || tr('Check') })
    }
  }
  async function interact(event) {
    if (!active || !alive() || state.busy || !state.ready || state.unknown || !clean()) return
    const start = state.scene
    try {
      const result = dispatchInteraction(start, state.view, event)
      if (result.command) throw new Error(tr('Invalid')) // editor drafts submit separately
      patch({ ...changed(start, result.viewState), notice: '', error: '' })
      if (!result.program) return
      const controller = program = new AbortController()
      const ticket = { source: event.source, serial: ++serial, id: start.id, revision: start.revision,
        selectedId: state.view.selectedId, loading: true }
      patch({ proposal: ticket })
      try {
        const value = await runCustom(result.program, result.input, { signal: controller.signal })
        if (!current(controller) || state.proposal !== ticket) return
        for (const action of value.actions) resolveAction(start, state.view, action)
        patch({ proposal: { ...ticket, ...value, loading: false } })
      } catch (error) {
        if (current(controller) && state.proposal === ticket) {
          patch({ proposal: { ...ticket, loading: false, error: error.message || tr('Invalid') } })
        }
      }
    } catch (error) { patch({ error: error.message || tr('Invalid') }) }
  }
  function confirm(ticket, index) {
    if (!active || !alive() || state.busy || !state.ready || state.unknown || !clean() || state.proposal !== ticket ||
        ticket.serial !== serial || ticket.id !== state.scene?.id || ticket.revision !== state.scene.revision ||
        ticket.selectedId !== state.view.selectedId || !ticket.actions?.[index]) return
    try {
      const result = resolveAction(state.scene, state.view, ticket.actions[index])
      if (result.command) return write(result.command)
      patch({ ...changed(state.scene, result.viewState), notice: tr('Applied') })
    } catch (error) { patch({ error: error.message || tr('Invalid') }) }
  }
  return {
    snapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    start(owner = true) { active = owner; return refresh({ force: true }) },
    stop, refresh, write, interact, confirm, loadFile,
    dismiss(ticket) {
      if (!active || !ticket || state.proposal !== ticket) return
      cancelProgram()
      patch({ proposal: null })
    },
    restoreInput(draft) {
      if (!active || state.busy || state.draft !== draft || draft?.reading || !draft?.previous) return
      patch({ draft: { ...draft, ...draft.previous, previous: undefined, preview: null, includeRows: false }, error: '' })
    },
    cancelFile() {
      if (active && state.draft?.reading) patch({ draft: stopReading(state.draft) })
    },
    acknowledge() {
      if (state.ready && !state.busy && state.unknown) patch({ unknown: false, error: '' })
    },
    manuscript, invoke,
    showManuscript(visible) {
      if (!active || !alive() || !state.novelSource || !state.ready || state.draft || state.unknown) return
      ordinary = !visible
      if (ordinary) cancelManuscript()
      patch({ ordinary, proposal: null, manual: '', notice: '' })
    },
    dirty: () => (!!state.draft && state.draft.kind !== 'Export') || state.busy === 'write' ||
      [...drafts.values()].some(s => s.retained.dirty || s.retained.current),
    draft(value) {
      if (state.busy === 'write') return
      cancelProgram()
      patch({ draft: value, proposal: null, notice: '', error: '', manual: '' })
    },
    feedback(error = '', notice = '', manual = '') { patch({ error, notice, manual }) },
    clearFilter() {
      // A custom card can filter a layout with no list/table to clear it.
      if (!active || !alive() || state.busy || !state.ready || state.unknown || !state.view.filter || !clean()) return
      try {
        const { viewState } = resolveAction(state.scene, state.view, { type: 'filter', value: '' })
        patch({ ...changed(state.scene, viewState), notice: '', error: '' })
      } catch (error) { patch({ error: error.message || tr('Invalid') }) }
    },
    compare(compareIds) {
      if (!active || !alive() || state.busy || !state.ready || state.unknown || !clean()) return
      const view = { ...state.view }
      if (compareIds) view.compareIds = compareIds
      else delete view.compareIds
      try { patch(changed(state.scene, view)) }
      catch (error) { patch({ error: error.message || tr('Invalid') }) }
    },
  }
}
