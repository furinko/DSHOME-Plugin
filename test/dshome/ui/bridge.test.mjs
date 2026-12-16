import test from 'node:test'
import assert from 'node:assert/strict'
import { chatWidth, compact, createLink, mainSession, matchMain, offerDraft } from '../../../src/dshome/ui/bridge.mjs'
import { slots } from '../../../src/dshome/ui/index.mjs'
import { css } from '../../../src/dshome/ui/styles.mjs'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'

function facts() {
  const frame = { kind: 'frame', token: Symbol(), main: true, valid: id => id === 'A', hero: false }
  const bridge = { kind: 'bridge', token: Symbol(), id: 'A', frame: frame.token, ownerId: 'A', mainId: 'A',
    retained: true, open: 'open', panel: null, status: { pendingInteraction: undefined },
    input: { draft: '', phase: 'plain', draftRev: 3, attachmentIds: [], occurrences: [] }, actions: {} }
  const entry = { kind: 'entry', token: Symbol(), id: 'A', frame: null, hero: false }
  return [frame, bridge, entry]
}

test('slot plan is additive and uses exactly the four SDK seams', () => {
  assert.deepEqual(slots.map(s => s[0]), ['conversation.hero.frame', 'conversation.input.dock',
    'conversation.session.header.utilities', 'conversation.hero.options'])
  assert.deepEqual(slots[0], ['conversation.hero.frame', 'whale-frame', -100])
  assert.equal(new Set(slots.map(s => s[1])).size, 4)
  assert.match(css, /\[data-conversation-variant="main"\]:has\(\.dswh-frame\[data-dswh-active\]\)/)
  assert.doesNotMatch(css, /#[a-f0-9]{3,8}\b|rgba?\(|hsl\(|position:\s*fixed|--dsh-chat-user-width/iu)
  assert.deepEqual(Object.keys(uiEn), Object.keys(uiZh))
  assert.equal(translator()('Back'), '返回聊天')
  assert.equal(translator(k => uiEn[k])('Back'), 'Back to chat')
  assert.equal(compact(768), true)
  assert.equal(chatWidth(790, 890), 364)
  assert.equal(chatWidth(970, -100), 328)
})

test('reject embedded, ambiguous or non-live bindings; blank hero must share its own frame', () => {
  const a = { id: 'A', retainedBy: { mainView: 1 } }, b = { ...a, id: 'B' }
  assert.equal(mainSession({ byId: { a } }), 'A')
  assert.equal(mainSession({ byId: { a, b } }), undefined)
  assert.equal(mainSession({ byId: {} }), undefined)
  const [frame, bridge, entry] = facts()
  const generation = {}
  assert.equal(matchMain([frame, bridge, entry], generation).id, 'A')
  assert.equal(matchMain([frame, bridge, entry], undefined), null)
  for (const record of [entry, bridge, frame]) assert.equal(matchMain([frame, bridge, entry, record], generation), null)
  for (const change of [{ id: 'B' }, { ownerId: 'B' }, { mainId: 'B' }, { panel: 'settings' }, { open: 'loading' },
    { retained: false }, { frame: Symbol() }, { status: {} }, { status: { pendingInteraction: { kind: 'question' } } }]) {
    assert.equal(matchMain([frame, { ...bridge, ...change }, entry], generation), null)
  }
  assert.equal(matchMain([{ ...frame, main: false }, bridge, entry], generation), null)
  const hero = { ...frame, hero: true }
  assert.equal(matchMain([hero, bridge, entry], generation), null)
  assert.equal(matchMain([hero, bridge, { ...entry, hero: true, frame: frame.token }], generation).id, 'A')
})

test('pending interactions, loss, generation changes and disposal always return to native chat', async () => {
  const [frame, bridge, entry] = facts()
  let generation = {}, available = true
  const stopped = []
  const link = createLink({ generation: () => generation, available: () => available, stop: id => stopped.push(id) })
  for (const record of [frame, bridge, entry]) link.put(record.token, record)
  link.toggle(entry.token)
  assert.equal(link.snapshot().active, true)
  link.put(bridge.token, { ...bridge, status: { pendingInteraction: { kind: 'approval' } } })
  assert.equal(link.current(), null)
  await Promise.resolve()
  assert.equal(link.snapshot().active, false)
  link.put(bridge.token, bridge)
  link.toggle(entry.token)
  generation = {}
  link.notify()
  assert.equal(link.snapshot().lost, true)
  link.toggle(entry.token)
  available = false
  link.notify()
  assert.equal(link.current(), null)
  assert.deepEqual(stopped, ['A', 'A', 'A'])
  available = true
  link.toggle(entry.token)
  link.dispose(); link.dispose()
  assert.equal(link.snapshot().binding, null)
  assert.equal(stopped.length, 4)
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
  assert.equal(link.snapshot().active, false)
  assert.deepEqual(stopped, ['A'])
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
  assert.equal(link.snapshot().active, false)
  assert.equal(link.snapshot().binding.id, 'A')
  link.toggle(entry.token)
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
