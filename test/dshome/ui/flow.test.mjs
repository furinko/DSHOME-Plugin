import test from 'node:test'
import assert from 'node:assert/strict'
import * as ui from '../../../src/dshome/ui/bridge.mjs'
const { createLink, framePresentation, mainScope, offerDraft } = ui
import { createBridge } from '../../../src/dshome/entry/bridge.mjs'
import { selection, source, stores } from '../entry/support.mjs'

function page(t, size = 1280, folded = false, session) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ctx = stores(), bridge = createBridge(ctx, key => key), release = bridge.bind({})
  const stopped = [], split = Object.freeze({ width: 512, folded }), run = bridge.run
  const statuses = ctx.uiSession.sessionStatus
  const link = createLink({ generation: ctx.connection.generation.getSnapshot, available: run.available,
    owns: run.owns, scope: run.scope, session, status: id => statuses.getSnapshot().get(id), stop: id => stopped.push(id) })
  const off = run.subscribe(link.notify)
  t.after(() => { off(); link.dispose(); release(); bridge.dispose() })
  const frame = Symbol(), dock = Symbol(), entry = Symbol()
  const main = (...ids) => ctx.sessions.list.set(selection(...ids))
  const status = (id, pendingInteraction) => { statuses.set(new Map([[id, { pendingInteraction }]])); link.notify() }
  const mount = (id, token = frame, width = size, hero = false) => link.put(token, { kind: 'frame', main: true, valid: v => v === id, size: width, hero })
  const input = (id, token = frame, open = 'open') => link.put(dock, { kind: 'bridge', frame: token, id, ownerId: id,
    mainId: id, panel: null, open, retained: true, actions: { captureInsertion: () => assert.fail('obsolete editor') },
    input: { draft: '', draftRev: 1, phase: 'plain', occurrences: [], attachmentIds: [] } })
  const button = (id, token) => link.put(entry, { kind: 'entry', id, hero: !!token, frame: token })
  const view = (token = frame, width = size, main = true) => framePresentation(link.snapshot(), token, false, width, split, main)
  function gap(token, width) {
    assert.equal(link.current(), null); assert.equal(link.snapshot().binding, null)
    assert.equal(link.snapshot().active, true, 'brand + switch must stay selected')
    const v = view(token, width)
    assert.equal(v.show, true); assert.equal(v.transition, true); assert.equal(v.progressId, null)
    assert.equal(v.hidden, folded || size < 780); assert.equal(v.size, size)
  }
  mount('A'); input('A'); button('A'); assert.equal(view().show, false); link.toggle(entry)
  assert.equal(link.current().id, 'A')
  return { link, main, status, mount, input, button, view, gap, frame, dock, entry, stopped, ctx, release }
}

for (const width of [1280, 640]) for (const folded of [false, true]) {
  test(`unbroken A → vacant → cold B → warm A at ${width}, folded=${folded}`, t => {
    const { link, main, status, input, mount, button, view, gap, frame, entry, dock, stopped } = page(t, width, folded)
    const first = link.current(), next = Symbol(), before = view()
    assert.equal(view(next, 0).transition, true, 'new epoch before layout effects, stale A binding')
    assert.equal(view(next, 0, false).show, false)
    main(); gap(); assert.deepEqual(stopped, ['A'])
    link.remove(frame); link.remove(dock); link.remove(entry); gap(next, 0)
    mount('B', next, 0, true); gap(next, 0); input('B', next, 'cold'); gap(next, 0); input('B', next, 'loading'); gap(next, 0)
    main('B'); gap(next, 0); button('B', next); gap(next, 0); input('B', next); gap(next, 0)
    status('B'); gap(next, 0); mount('B', next, width, true)
    assert.equal(link.current().id, 'B'); assert.equal(view(next).hidden, before.hidden)
    main('A'); gap(next); status('A'); gap(next); input('A', next); gap(next); button('A'); gap(next)
    mount('A', next); assert.deepEqual(view(next), before); assert.notEqual(link.current().lease, first.lease)
    assert.equal(offerDraft(link.current, first, 'stale'), false); assert.deepEqual(stopped, ['A', 'B'])
  })
}

test('same frame: drop old lease now, do not wait for late B or leave C on an old callback', t => {
  const { link, main, status, input, mount, button, view, gap, entry } = page(t)
  const a = link.current(); main('B'); gap(); const b = link.snapshot()
  main('C'); gap(); status('B'); input('B'); mount('B'); button('B'); gap()
  status('C'); mount('C'); input('C'); gap(); button('C')
  link.leave(b); link.toggle(entry, a); link.close('render', false, a); t.mock.timers.tick(9000)
  assert.equal(view().progressId, 'C'); assert.equal(link.current().id, 'C')
  main('B'); gap(); link.leave(link.snapshot()); assert.equal(view().show, false)
  mount('B'); button('B'); input('B'); status('B'); assert.equal(link.snapshot().active, false)
})

test('slow only in content, bounded despite notification churn; settings, removal and disconnect yield', t => {
  const { link, main, gap, view, ctx, release } = page(t)
  main(); gap(); t.mock.timers.tick(399); assert.ok(!link.snapshot().slow)
  t.mock.timers.tick(1); assert.equal(link.snapshot().slow, true); gap()
  link.notify(); t.mock.timers.tick(7600); assert.equal(view().show, false)
  main('A'); assert.equal(view().show, true)
  main(); gap(); ctx.layout.panelInfo.set({ activePanelId: 'settings' }); assert.equal(view().show, false)
  ctx.layout.panelInfo.set({ activePanelId: null }); main('A'); assert.equal(view().show, true)
  for (const flags of [{ removed: true }, { parentId: 'P' }, { origin: 'side' }, { origin: 'subagent' }]) {
    const s = selection('B'); Object.assign(s.byId.B, flags); ctx.sessions.list.set(s)
    assert.equal(view().show, false); main('A')
  }
  main(); gap(); release(); assert.equal(link.snapshot().active, false); assert.equal(view().show, false)
})

test('native question/approval/review before entry wins even when folded and compact', t => {
  const { link, main, mount, input, status, button, view, gap } = page(t, 620, true)
  main('B'); gap(); mount('B'); input('B', undefined, 'loading')
  for (const kind of ['question', 'approval', 'plan-review']) {
    status('B', { sessionId: 'B', kind }); assert.equal(view().assist, true); assert.equal(view().solo, true)
    assert.equal(view().hidden, false); assert.equal(link.current(), null)
  }
  button('B'); input('B'); assert.equal(link.current().pending, true); status('B'); assert.equal(view().hidden, true)
})

test('dual retain and dual frames: only the matching token may reveal an outstanding request', t => {
  const { link, input, mount, button, main, status, view, gap, frame } = page(t)
  status('A', { sessionId: 'A', kind: 'question' }); assert.equal(view().assist, true)
  main('A', 'B'); gap(); assert.equal(view().assist, false)
  const next = Symbol(); mount('B', next, 620); gap()
  main('B'); gap(); assert.equal(view().assist, false)
  status('B', { sessionId: 'B', kind: 'approval' }); gap()
  assert.equal(view().assist, false); assert.equal(view(next, 620).solo, true)
  assert.equal(view(Symbol(), 0).assist, false)
  input('B', next); button('B'); gap(); link.remove(frame)
  assert.equal(link.current().id, 'B'); assert.equal(view(next, 620).solo, true)
})

test('only a confirmed new destination gets a fresh deadline; expiry and leave detach borrowed listeners', t => {
  const sessions = Object.fromEntries(['A','B','C'].map(sessionId => [sessionId, source({ sessionId, openState: 'open' })]))
  const { link, main, gap, view } = page(t, 1280, false, id => sessions[id])
  assert.equal(sessions.A.size(), 0)
  main('B'); gap(); assert.equal(sessions.B.size(), 1)
  const prior = link.snapshot(); sessions.B.set({ sessionId: 'B', openState: 'open', running: true })
  assert.equal(link.snapshot(), prior)
  t.mock.timers.tick(7999); main('B'); t.mock.timers.tick(1)
  assert.equal(view().show, false); assert.equal(sessions.B.size(), 0)
  link.notify(); assert.equal(view().show, false)
  main('C'); gap(); assert.equal(link.snapshot().slow, false); assert.equal(sessions.C.size(), 1)
  sessions.C.set({ sessionId: 'C', openState: 'error' }); assert.equal(view().show, false)
  assert.equal(sessions.C.size(), 0)
  sessions.C.set({ sessionId: 'C', openState: 'loading' }); link.notify(); gap()
  main('B'); gap(); assert.equal(sessions.C.size(), 0)
  link.leave(link.snapshot()); assert.equal(sessions.B.size(), 0); main('A'); assert.equal(view().show, false)
})

test('cache only the own byId projection; fresh retention, panel and generation revoke immediately', t => {
  let count = 0
  const row = selection('A').byId.A
  const byId = { get A() { count++; return row } }
  for (let i = 0; i < 30; i++) assert.equal(mainScope({ ids: [], byId }), 'A')
  assert.equal(count, 1)
  assert.equal(mainScope({ byId: Object.create(byId) }), null)
  assert.equal(mainScope({ byId: [row] }), false)
  const { link, ctx, gap, view } = page(t)
  const old = link.current(); ctx.sessions.list.set({ byId }); assert.equal(link.current().lease, old.lease)
  ctx.sessions.list.set({ ids: ['A'], byId: { ...byId, ...selection('B').byId } }); gap()
  ctx.sessions.list.set({ byId }); assert.notEqual(link.current().lease, old.lease)
  ctx.layout.panelInfo.set({ activePanelId: 'settings' }); assert.equal(view().show, false)
  ctx.layout.panelInfo.set({ activePanelId: null }); const prior = link.current()
  ctx.connection.generation.set({ id: 2 }); assert.equal(link.current(prior), null); assert.notEqual(link.current().lease, prior.lease)
})
