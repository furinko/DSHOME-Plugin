import test from 'node:test'
import assert from 'node:assert/strict'
import { createLink, framePresentation, mainSession, offerDraft } from '../../../src/dshome/ui/bridge.mjs'
import * as ui from '../../../src/dshome/ui/index.mjs'
import { createBridge } from '../../../src/dshome/entry/bridge.mjs'
import { selection, stores } from '../entry/support.mjs'

function page(options = {}) {
  const frame = Symbol(), dock = Symbol(), entry = Symbol(), generation = {}, stopped = []
  let main = 'A', ready = true
  const link = createLink({ generation: () => generation, available: () => ready, owns: id => main === id, stop: id => stopped.push(id), ...options })
  const actions = { writes: 0, insertText() { this.writes++; return true } }
  function bind(id, pendingInteraction, extra = {}) {
    main = id
    link.put(frame, { kind: 'frame', main: true, hero: false, valid: v => v === id })
    link.put(dock, { kind: 'bridge', frame, id, ownerId: id, mainId: id, open: 'open', panel: null, retained: true,
      status: { pendingInteraction }, actions, input: { phase: 'plain', draftRev: 0, draft: '', occurrences: [], attachmentIds: [] }, ...extra })
    link.put(entry, { kind: 'entry', id, hero: false })
  }
  bind('A'); assert.equal(link.snapshot().active, false); link.toggle(entry)
  return { link, bind, frame, entry, actions, stopped, retain(id) { main = id; link.notify() }, online(v) { ready = v; link.notify() } }
}

test('page choice follows A → no main → B → A; stale same-token buttons cannot leave or reopen', () => {
  const { link, bind, entry, retain, stopped } = page()
  const first = link.current()
  retain(null); assert.equal(link.current(), null)
  bind('B'); assert.equal(link.current()?.id, 'B')
  bind('A'); const again = link.current()
  assert.notEqual(again.lease, first.lease)
  link.toggle(entry, first); assert.equal(link.current()?.id, 'A')
  link.close(false, false, first); assert.equal(link.current()?.id, 'A')
  link.toggle(entry, again); assert.equal(link.snapshot().active, false)
  link.toggle(entry, again); bind('B'); assert.equal(link.snapshot().active, false)
  assert.deepEqual(stopped, ['A', 'B', 'A'])
})

test('same-batch reactivation renews key; invalid owners, panel and transport suspend without opting out', () => {
  const { link, retain, online, bind } = page()
  let prior = link.current()
  for (const retire of [() => retain(null), () => online(false), () => bind('A', null, { removed: true }), () => bind('A', null, { panel: 'other' })]) {
    retire(); assert.equal(link.current(), null)
    online(true); bind('A'); assert.equal(link.current()?.id, 'A')
    assert.notEqual(link.current().lease, prior.lease); prior = link.current()
  }
  for (const origin of ['side', 'subagent']) assert.equal(mainSession({ byId: { A: { id: 'A', origin, retainedBy: { mainView: 1 } } } }), undefined)
})

test('question → approval → plan review stays on one lease; restore exactly, including across width thresholds', () => {
  const { link, bind, frame, stopped } = page()
  const before = link.current()
  for (const folded of [true, false]) {
    const split = Object.freeze({ folded, width: 615 })
    const at = size => framePresentation(link.snapshot(), frame, false, size, split)
    const saved = [430, 780, 1400].map(at)
    for (const kind of ['question', 'approval', 'plan-review']) {
      bind('A', { kind, sessionId: 'A' })
      assert.equal(link.snapshot().active, true)
      assert.equal(link.current().lease, before.lease)
      for (const width of [430, 780, 1400]) {
        const view = at(width)
        assert.equal(view.show, true); assert.equal(view.hidden, false); assert.equal(view.assist, true)
        assert.equal(view.solo, width < 780); assert.equal(view.progressId, null)
      }
    }
    bind('A'); assert.deepEqual([430, 780, 1400].map(at), saved)
  }
  assert.deepEqual(stopped, [])
})

test('no insertion during native work even between reads; intentional chat while pending wins', () => {
  const { link, bind, actions, entry } = page()
  actions.captureInsertion = () => { bind('A', { kind: 'question' }); return { start: 0, end: 0, draftRev: 0 } }
  assert.equal(offerDraft(link.current, link.current(), 'draft'), false)
  let captured = false
  actions.captureInsertion = () => { captured = true; return null }
  assert.equal(offerDraft(link.current, link.current(), 'draft'), false)
  assert.equal(captured, false); assert.equal(actions.writes, 0)
  link.toggle(entry, link.snapshot().binding); bind('A'); bind('B'); assert.equal(link.snapshot().active, false)
})

test('transport leads stale dock: main identity and pending status are checked at action time', () => {
  const ctx = stores(), bridge = createBridge(ctx, key => key)
  const release = bridge.bind({})
  const status = ctx.uiSession.sessionStatus
  const { link, actions } = page({ owns: bridge.run.owns, status: id => status.getSnapshot().get(id) })
  const off = bridge.run.subscribe(link.notify)
  const before = link.current()
  ctx.sessions.list.set(selection('B')); assert.equal(link.current(), null)
  ctx.sessions.list.set(selection('A')); assert.notEqual(link.current().lease, before.lease)
  link.close(true, false, before); assert.equal(link.snapshot().active, true)
  const previous = status.getSnapshot()
  actions.captureInsertion = () => {
    status.set(new Map([['A', { pendingInteraction: { kind: 'approval', sessionId: 'A' } }]]))
    return { start: 0, end: 0, draftRev: 0 }
  }
  assert.equal(offerDraft(link.current, link.current(), 'do not deliver'), false)
  assert.equal(actions.writes, 0)
  assert.equal(link.current().pending, true)
  status.set(previous); assert.equal(link.current().pending, false)
  off(); link.dispose(); release(); bridge.dispose()
})

test('temporary width can cross the pane threshold without changing any original view', () => {
  const { studioLayout } = ui
  for (const folded of [false, true]) for (const mode of ['scene', 'docs', 'both']) {
    const split = Object.freeze({ width: 350, folded }), view = Object.freeze({ narrow: false, mode })
    const normal = studioLayout(1200, split, false, view)
    assert.equal(normal.width, 350); assert.equal(normal.canvasWidth, folded ? 1200 : 842)
    const temp = studioLayout(1200, split, true, view)
    assert.equal(temp.width, 480); assert.equal(temp.canvasWidth, normal.canvasWidth)
    assert.equal(temp.shownView.mode, mode === 'both' ? 'docs' : mode)
    assert.equal(studioLayout(1200, split, true, view, true).shownView.mode, mode === 'both' ? 'scene' : mode)
    assert.deepEqual(studioLayout(1200, split, false, view), normal)
  }
})
