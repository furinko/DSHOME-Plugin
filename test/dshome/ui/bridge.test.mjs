import test from 'node:test'
import assert from 'node:assert/strict'
import { chatWidth, compact, createLink, framePresentation, mainSession, matchMain, measuredWidth, offerDraft } from '../../../src/dshome/ui/bridge.mjs'
import { slots } from '../../../src/dshome/ui/index.mjs'
import { css } from '../../../src/dshome/ui/styles.mjs'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'
import { createSessions } from '../../../src/dshome/workspace/model.mjs'
import { source } from '../entry/support.mjs'

function facts() {
  const frame = { kind: 'frame', token: Symbol(), main: true, valid: id => id === 'A', hero: false }
  const bridge = { kind: 'bridge', token: Symbol(), id: 'A', frame: frame.token, ownerId: 'A', mainId: 'A',
    retained: true, open: 'open', panel: null, status: { pendingInteraction: undefined },
    input: { draft: '', phase: 'plain', draftRev: 3, attachmentIds: [], occurrences: [] }, actions: {} }
  const entry = { kind: 'entry', token: Symbol(), id: 'A', frame: null, hero: false }
  return [frame, bridge, entry]
}

test('legacy desk uses only the four session seams, never the global mode switch', () => {
  assert.deepEqual(slots.map(s => s[0]), ['conversation.hero.frame', 'conversation.input.dock',
    'conversation.session.header.utilities', 'conversation.hero.options'])
  assert.deepEqual(slots[0], ['conversation.hero.frame', 'whale-frame', -100])
  assert.equal(new Set(slots.map(s => s[1])).size, 4)
  assert.match(css, /\[data-conversation-variant="main"\]:has\(\.dswh-frame\[data-dswh-active\]\)/)
  assert.match(css, / > \[data-width-handle\] \{display:none\}/)
  assert.doesNotMatch(css, /\.dswh-work (button|input|select|nav|textarea)/)
  assert.doesNotMatch(css, /#[a-f0-9]{3,8}\b|rgba?\(|hsl\(|position:\s*fixed|--dsh-chat-user-width/iu)
  assert.deepEqual(Object.keys(uiEn), Object.keys(uiZh))
  assert.equal(translator()('StudioEntry'), '工作台')
  assert.equal(translator(k => uiEn[k])('StudioEntry'), 'Workbench')
  assert.equal(translator()('Open'), '打开鲸鱼工作台')
  assert.equal(uiZh.whaleDestination, undefined)
  assert.match(css, /@container dswh-work \(max-width:779px\)/)
  assert.match(css, /\.dswh-canvas\[data-paired\]/)
  assert.equal(translator()('Back'), '返回聊天')
  assert.equal(translator(k => uiEn[k])('Back'), 'Back to chat')
  assert.equal(compact(768), true)
  assert.equal(chatWidth(790, 890), 364)
  assert.equal(chatWidth(970, -100), 328)
})

test('a zero-width observation neither opens an unmeasured frame nor unmounts an active one', () => {
  let size = 0
  const widths = [0, 1180, 0, 0, 623, 400, 0, 980].map(raw => (size = measuredWidth(size, raw)))
  assert.deepEqual(widths, [0, 1180, 1180, 1180, 623, 400, 400, 980])
  assert.deepEqual(widths.map(compact), [true, false, false, false, true, true, true, false])
})

test('left drag crosses 780px both ways: keep the studio lease and preference; remove the map with the assistant', () => {
  const [frame, bridge, entry] = facts()
  const generation = {}, stopped = []
  const link = createLink({ generation: () => generation, available: () => true, stop: id => stopped.push(id) })
  for (const record of [frame, bridge, entry]) link.put(record.token, record)
  const split = Object.freeze({ folded: false, width: 384 })
  const folded = Object.freeze({ ...split, folded: true })
  const at = (width, preference = split, token = frame.token, hero = false) =>
    framePresentation(link.snapshot(), token, hero, width, preference)
  assert.equal(at(900, folded).progressId, 'A', 'studio preference never hides the map in normal chat')
  assert.equal(at(900, split, Symbol()).progressId, null, 'embedded frame')
  assert.equal(at(900, split, frame.token, true).progressId, null, 'blank hero')
  assert.equal(at(0).progressId, null, 'unmeasured')
  link.toggle(entry.token)
  const lease = link.snapshot().binding
  const positions = [280, 400, 401, 420, 401, 400, 280]
  for (const left of positions) {
    const width = 1180 - left, hidden = left > 400
    assert.deepEqual(at(width), { show: true, hidden, progressId: hidden ? null : 'A' })
    assert.deepEqual(at(width, folded), { show: true, hidden: true, progressId: null })
    assert.equal(link.snapshot().binding, lease)
    assert.equal(link.current().id, 'A')
  }
  assert.deepEqual(stopped, [])
  link.put(bridge.token, { ...bridge, status: { pendingInteraction: { kind: 'approval' } } })
  assert.deepEqual(at(900), { show: true, hidden: false, progressId: null, assist: true, solo: false })
  for (const item of [{ ...frame, valid: id => id === 'B' }, { ...bridge, id: 'B', ownerId: 'B', mainId: 'B' }]) {
    link.put(item.token, item)
    assert.equal(at(900).progressId, null, 'do not reuse the previous map during handoff')
  }
  link.put(entry.token, { ...entry, id: 'B' })
  assert.deepEqual(at(900), { show: true, hidden: false, progressId: 'B' })
  link.dispose()
  assert.equal(at(900).progressId, null)
})

test('reject embedded, ambiguous or non-live bindings; blank hero must share its own frame', () => {
  const a = { id: 'A', retainedBy: { mainView: 1 } }, b = { ...a, id: 'B' }
  assert.equal(mainSession({ byId: { a } }), 'A')
  assert.equal(mainSession({ byId: { a, b } }), undefined)
  assert.equal(mainSession({ byId: {} }), undefined)
  assert.equal(mainSession({ byId: { a: { ...a, id: 42 } } }), undefined)
  const [frame, bridge, entry] = facts()
  const generation = {}
  assert.equal(matchMain([frame, bridge, entry], generation).id, 'A')
  assert.equal(matchMain([frame, bridge, entry], undefined), null)
  for (const record of [entry, bridge, frame]) assert.equal(matchMain([frame, bridge, entry, record], generation), null)
  for (const change of [{ id: 'B' }, { ownerId: 'B' }, { mainId: 'B' }, { panel: 'settings' }, { open: 'loading' },
    { retained: false }, { frame: Symbol() }, { status: {} }, { status: { pendingInteraction: { kind: 'unknown' } } },
    { status: { pendingInteraction: { kind: 'question', sessionId: 'B' } } }]) {
    assert.equal(matchMain([frame, { ...bridge, ...change }, entry], generation), null)
  }
  assert.equal(matchMain([{ ...frame, main: false }, bridge, entry], generation), null)
  const hero = { ...frame, hero: true }
  assert.equal(matchMain([hero, bridge, entry], generation), null)
  assert.equal(matchMain([hero, bridge, { ...entry, hero: true, frame: frame.token }], generation).id, 'A')
})

test('pending retains the native owner, carrier changes renew it, disposal tears it down', async () => {
  const [frame, bridge, entry] = facts()
  let generation = {}, available = true
  const stopped = []
  const link = createLink({ generation: () => generation, available: () => available, stop: id => stopped.push(id) })
  for (const record of [frame, bridge, entry]) link.put(record.token, record)
  link.toggle(entry.token)
  assert.equal(link.snapshot().active, true)
  link.put(bridge.token, { ...bridge, status: { pendingInteraction: { kind: 'approval' } } })
  assert.equal(link.current().pending, true)
  await Promise.resolve()
  assert.equal(link.snapshot().active, true)
  link.put(bridge.token, bridge)
  const old = link.current()
  generation = {}
  link.notify()
  assert.notEqual(link.current().lease, old.lease)
  available = false
  link.notify()
  assert.equal(link.snapshot().lost, true)
  assert.equal(link.current(), null)
  assert.deepEqual(stopped, ['A', 'A'])
  available = true
  link.notify(); assert.equal(link.snapshot().active, true)
  link.dispose(); link.dispose()
  assert.equal(link.snapshot().binding, null)
  assert.equal(stopped.length, 3)
})

test('one session binding, without a mode switch; approval preserves draft, switching retires edits', () => {
  const [frame, bridge, entry] = facts()
  const generation = {}, stopped = []
  const projects = createSessions(() => assert.fail('notes must not touch project files'), () => ({ getItem: () => null }))
  const link = createLink({ generation: () => generation, available: () => true,
    stop: id => { stopped.push(id); projects.session(id).stop() } })
  const bind = id => {
    link.put(frame.token, { ...frame, valid: value => value === id })
    link.put(bridge.token, { ...bridge, id, ownerId: id, mainId: id })
    link.put(entry.token, { ...entry, id })
    if (!stopped.length) link.toggle(entry.token)
    assert.equal(link.current().id, id)
  }
  bind('A')
  assert.ok(!('mode' in link.snapshot()))
  assert.ok(!('setMode' in link))
  const store = projects.session(link.current().id)
  store.start()
  store.newNote()
  store.edit(store.snapshot().selected, 'A: keep this note')
  assert.deepEqual(stopped, [])
  link.put(bridge.token, { ...bridge, status: { pendingInteraction: { kind: 'approval' } } })
  assert.equal(link.current().pending, true)
  assert.deepEqual(stopped, [])
  bind('B')
  assert.deepEqual(stopped, ['A'])
  store.edit(store.snapshot().selected, 'stale edit')
  assert.equal(projects.hasUnsaved(), true)
  assert.equal(projects.hasUnsaved('B'), false)
  assert.deepEqual(projects.session('B').snapshot().tabs, [])
  bind('A')
  assert.equal(projects.session('A').snapshot().tabs[0].text, 'A: keep this note')
  link.close('render')
  assert.equal(link.snapshot().renderFailed, true)
  assert.equal(link.snapshot().lost, false)
  assert.equal(link.snapshot().active, false)
  link.toggle(entry.token)
  assert.equal(link.snapshot().renderFailed, false)
  link.dispose(); projects.dispose()
  assert.equal(projects.hasUnsaved(), false)
})

test('global navigation retires the session desk even during a lost-carrier gap; draft stays with A', () => {
  for (const gap of [false, true]) {
    const [frame, bridge, entry] = facts(), generation = {}, panel = source({ activePanelId: null })
    const projects = createSessions(() => assert.fail('note must stay local'), () => ({ getItem: () => null }))
    const link = createLink({ generation: () => generation, available: () => true, panel,
      stop: id => projects.session(id).stop() })
    for (const row of [frame, bridge, entry]) link.put(row.token, row)
    link.toggle(entry.token)
    const lease = link.current(), store = projects.session(lease.id)
    store.start(); store.newNote(); store.edit(store.snapshot().selected, 'A only')
    if (gap) link.remove(bridge.token)
    panel.set({ activePanelId: 'dshome-whale-platform' })
    link.put(bridge.token, bridge); link.toggle(entry.token, lease)
    assert.equal(link.current(), null); assert.equal(link.snapshot().active, false)
    panel.set({ activePanelId: null }); link.notify()
    assert.equal(link.snapshot().active, false)
    assert.equal(projects.hasUnsaved('A'), true); assert.equal(projects.hasUnsaved('B'), false)
    link.toggle(entry.token, link.snapshot().binding)
    assert.equal(link.current().id, 'A'); assert.equal(store.snapshot().tabs[0].text, 'A only')
    link.dispose(); projects.dispose(); assert.equal(panel.size(), 0)
  }
})

test('committing the first message exchanges hero for header without dropping the same bridge', async () => {
  const [frame, bridge, entry] = facts()
  const generation = {}, stopped = []
  const link = createLink({ generation: () => generation, available: () => true, stop: id => stopped.push(id) })
  const hero = { ...entry, token: Symbol(), hero: true, frame: frame.token }
  link.put(frame.token, { ...frame, hero: true })
  link.put(bridge.token, bridge)
  link.put(hero.token, hero)
  link.toggle(hero.token)
  link.remove(hero.token)
  assert.equal(link.current(), null, 'no writes during the gap')
  link.put(entry.token, entry)
  link.put(frame.token, frame)
  await Promise.resolve()
  assert.equal(link.snapshot().active, true)
  assert.equal(link.current().entry.token, entry.token)
  assert.deepEqual(stopped, [])
  link.remove(bridge.token)
  await Promise.resolve()
  assert.equal(link.snapshot().active, true, 'only the empty surface remains')
  assert.equal(link.current(), null)
  assert.equal(link.snapshot().binding, null)
  assert.deepEqual(stopped, ['A'])
  link.dispose()
})

test('a second dock of the same session invalidates an active binding even inside an embedded frame', () => {
  const [frame, bridge, entry] = facts()
  const embedded = { ...frame, main: false, token: Symbol() }
  const second = { ...bridge, token: Symbol(), frame: embedded.token }
  const generation = {}, stopped = []
  const link = createLink({ generation: () => generation, available: () => true, stop: id => stopped.push(id) })
  for (const record of [frame, bridge, entry, embedded]) link.put(record.token, record)
  link.toggle(entry.token)
  link.put(second.token, { ...second, id: 'B', ownerId: 'B' })
  assert.equal(link.snapshot().active, true)
  link.put(second.token, second)
  assert.equal(link.current(), null)
  assert.equal(link.snapshot().active, false)
  assert.deepEqual(stopped, ['A'])
  link.remove(second.token)
  assert.equal(link.snapshot().active, true)
  assert.equal(link.snapshot().binding.id, 'A')
  assert.equal(link.current().id, 'A')
})

test('offer is a single guarded insertion, never a replacement or submission', () => {
  const records = facts(), generation = {}, binding = matchMain(records, generation)
  const written = [], span = { draftRev: 3, start: 0, end: 0 }
  const actions = binding.bridge.actions
  actions.captureInsertion = () => span
  actions.insertText = (text, token) => { written.push([text, token]); return true }
  const read = () => matchMain(records, generation)
  const input = binding.bridge.input
  for (const change of [{ phase: 'sending' }, { draftRev: 4 }, { draft: ' ' }, { claim: {} },
    { attachmentIds: ['attachment'] }, { occurrences: [{ source: 'quote' }] }]) {
    binding.bridge.input = { ...input, ...change }
    assert.equal(offerDraft(read, binding, 'ask'), false)
  }
  binding.bridge.input = input
  assert.equal(offerDraft(() => matchMain(records, {}), binding, 'ask'), false)
  actions.captureInsertion = () => ({ ...span, end: 1 })
  assert.equal(offerDraft(read, binding, 'ask'), false)
  actions.captureInsertion = () => { binding.bridge.input = { ...input, attachmentIds: ['late'] }; return span }
  assert.equal(offerDraft(read, binding, 'ask'), false)
  assert.deepEqual(written, [])
  binding.bridge.input = input
  actions.captureInsertion = () => span
  assert.equal(offerDraft(read, binding, 'ask'), true)
  assert.deepEqual(written, [['ask', span]])
})
