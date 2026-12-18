import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, evaluateScene, exportScene } from '../../../src/dshome/scene/index.mjs'
import { begin, command, assistantText, changeDraft, demo, formMode, needsDiscard, newField, stale } from '../../../src/dshome/ui/forms.mjs'
import { emptyHelp, pickerPage } from '../../../src/dshome/ui/panel.mjs'
import { createWorkspace } from '../../../src/dshome/ui/workspace.mjs'
import { translator, uiEn } from '../../../src/dshome/ui/locale.mjs'

const tr = translator()
const initial = () => applyCommand(null, demo('growth', tr))
const summary = scene => ({ id: scene.id, title: scene.title, revision: scene.revision, rowCount: scene.rows.length, canUndo: scene.revision > 1 })

// Exercise the UI's data/controller boundary with the actual engine. No renderer or browser.
function fixture(localTr = tr) {
  const f = { data: initial(), calls: [], lost: 0 }
  const run = async (id, cmd, signal) => {
    assert.equal(id, 'session')
    f.calls.push(cmd)
    if (f.respond) return f.respond(cmd, signal)
    if (cmd.action === 'list') return { ok: true, scenes: [summary(f.data)], toolAvailable: true }
    if (cmd.action !== 'get') {
      try { f.data = applyCommand(f.data, cmd) }
      catch (error) { return { ok: false, error: error.message } }
    }
    return { ok: true, scene: { ...f.data, ...summary(f.data) } }
  }
  f.store = createWorkspace({ sessionId: 'session', tr: localTr, run, alive: () => true, lost: () => f.lost++ })
  f.read = f.store.snapshot
  return f
}

test('explicit empty creation, validated CSV/JSON append and formula-free raw edit', () => {
  const create = begin('NewScene', { scenes: [] })
  create.title = '采购'
  create.fields = [{ key: 'qty', label: '数量', type: 'number' }, { key: 'unit', label: '价格', type: 'number' },
    { key: 'cost', label: '金额', type: 'formula', expression: 'qty*unit' }]
  const scene = applyCommand(null, command(create, {}, tr))
  assert.deepEqual(scene.rows, [])
  assert.equal(evaluateScene(scene).level, null)
  const state = { scene, result: evaluateScene(scene) }
  const draft = begin('Import', state)
  for (const text of ['qty,unit\n2,8\n3,4', '[{"qty":2,"unit":8},{"qty":3,"unit":4}]']) {
    const append = command({ ...draft, text }, state, tr)
    assert.deepEqual(append.rows, [{ qty: 2, unit: 8 }, { qty: 3, unit: 4 }])
    const next = applyCommand(scene, append), result = evaluateScene(next, { selectedId: 'r2' })
    const edit = begin('Edit', { scene: next, result })
    edit.values = { qty: '4', cost: '999999' }
    const cmd = command(edit, { scene: next, result }, tr)
    assert.deepEqual(cmd.row, { qty: 4 })
    assert.equal(evaluateScene(applyCommand(next, cmd)).rows[1].cost, 16)
    assert.throws(() => command({ ...edit, values: { qty: '1e309' } }, { scene: next, result }, tr), /有限数字/)
  }
  assert.throws(() => command({ ...draft, text: 'qty,cost\n2,3' }, state, tr))
})

test('reuse omits raw rows unless separately selected, rejects untrusted identity/history', () => {
  const scene = initial(), text = exportScene(scene, { includeRows: true })
  const draft = { ...begin('Reuse', { scenes: [scene] }), text }
  const template = command(draft, {}, tr)
  assert.equal(template.action, 'create')
  assert.notEqual(template.id, scene.id)
  for (const key of ['rows', 'rowIds', 'history', 'revision', 'expectedRevision']) assert.ok(!(key in template))
  assert.equal(JSON.parse(exportScene(scene)).rows, undefined)
  assert.deepEqual(command({ ...draft, includeRows: true }, {}, tr).rows, scene.rows)
  for (const key of ['id', 'history', 'sessionId', 'revision', 'rowIds']) {
    const bad = JSON.stringify({ ...JSON.parse(text), [key]: 'x' })
    assert.throws(() => command({ ...draft, text: bad }, {}, tr))
  }
})

test('selection, level, comparison, filtering, controlled program preview and explicit save stay linked', async () => {
  const { store, read, calls } = fixture()
  await store.start()
  assert.equal(read().tool, true)
  assert.equal(read().result.metrics[0], 1350)
  await store.interact({ source: 'pick', event: 'select', value: 'r2' })
  await store.interact({ source: 'trend', event: 'level', value: 3 })
  assert.equal(read().result.selected.ehp, 1500)
  assert.equal(read().result.metrics[0], 1650)
  assert.deepEqual(read().result.series[0].points.slice(0, 3).map(p => p.value), [1200, 1350, 1500])
  assert.deepEqual(read().result.compareIds, ['r2', 'r1'])
  store.compare(['r2']); assert.deepEqual(read().result.compareIds, ['r2'])
  store.compare(); assert.deepEqual(read().result.compareIds, ['r2', 'r1'])
  await store.interact({ source: 'proposal', event: 'run' })
  const old = read().proposal
  assert.equal(old.actions[0].value, 55)
  await store.interact({ source: 'pick', event: 'filter', value: '云杉' })
  assert.deepEqual(read().result.rowIds, ['r1'])
  await store.confirm(old, 0)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
  await store.interact({ source: 'proposal', event: 'run' })
  const ticket = read().proposal
  await store.confirm(ticket, 0); await store.confirm(ticket, 0)
  assert.equal(read().scene.revision, 2)
  assert.equal(read().scene.rows[0].armor, 55)
  assert.equal(read().scene.rows[1].armor, 50)
  assert.equal(calls.length, 3)
  const text = assistantText(read().scene, read().result, tr)
  assert.match(text, /growth · v2 · 已选 r1/)
  assert.doesNotMatch(text, /云杉|海棠|1000|hp|armor/)
})

test('model edits retain old draft and row, reject save of stale revision, adapt to changed curve', async () => {
  const f = fixture(), { store, read } = f
  await store.start()
  await store.interact({ source: 'pick', event: 'select', value: 'r2' })
  await store.interact({ source: 'trend', event: 'level', value: 9 })
  const draft = begin('Edit', read(), { id: 'edit' })
  draft.values.armor = '20'
  store.draft(draft)
  assert.equal(command(draft, read(), tr).rowId, 'r2')
  f.data = applyCommand(f.data, { action: 'revise', id: 'growth', expectedRevision: 1, patches: [
    { op: 'replace', id: 'trend', node: { id: 'trend', type: 'curve', key: 'ehp', min: 2, max: 6 } },
  ] })
  await store.refresh({ quiet: true })
  assert.equal(read().view.level, 2)
  assert.equal(read().view.selectedId, 'r2')
  assert.equal(read().draft.values.armor, '20')
  assert.equal(stale(draft, read().scene), true)
  assert.throws(() => command(draft, read(), tr), /新修订/)
  store.draft(null)
  const edit = begin('Edit', read(), { id: 'edit' })
  edit.values.armor = '20'
  store.draft(edit)
  await store.write(command(edit, read(), tr))
  assert.equal(read().result.selected.armor, 20)
  assert.equal(read().scene.revision, 3)
  assert.equal(store.dirty(), false)
})

test('rejected stale write re-reads once, keeps draft and does not replay', async () => {
  const f = fixture(), { store, read } = f
  await store.start()
  const draft = begin('Edit', read())
  draft.values.armor = '10'; store.draft(draft)
  f.data = applyCommand(f.data, { action: 'edit', id: 'growth', expectedRevision: 1, rowId: 'r1', row: { armor: 80 } })
  await store.write(command(draft, read(), tr))
  assert.deepEqual(f.calls.map(c => c.action), ['list', 'get', 'edit', 'list', 'get'])
  assert.match(read().error, /冲突/)
  assert.equal(read().scene.rows[0].armor, 80)
  assert.equal(read().draft.values.armor, '10')
  assert.equal(read().busy, '')
})

test('one unreadable scene does not lock out valid siblings or permit writes before a trusted detail', async () => {
  const f = fixture(), { store, read, calls } = f
  const good = summary(f.data), bad = { ...good, id: 'broken' }
  f.respond = cmd => cmd.action === 'list' ? { ok: true, scenes: [bad, good] }
    : { ok: true, scene: cmd.id === bad.id ? { ...bad, rows: [] } : { ...f.data, ...good } }
  await store.start()
  assert.deepEqual(read().scenes, [bad, good]); assert.equal(read().scene, null)
  assert.equal(read().ready, false); assert.ok(read().error)
  await store.write(demo('unverified', tr))
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
  await store.refresh({ id: good.id })
  assert.equal(read().scene.id, good.id); assert.equal(read().ready, true)
  assert.equal(read().error, '')
})

test('save notices never cross into a different scene or survive a detail failure', async () => {
  const f = fixture(), { store, read } = f
  await store.start()
  await store.write({ action: 'edit', id: 'growth', expectedRevision: 1, rowId: 'r1', row: { armor: 25 } })
  assert.ok(read().notice.includes('v2'))
  const other = applyCommand(null, demo('other', tr))
  f.respond = cmd => cmd.action === 'list' ? { ok: true, scenes: [summary(f.data), summary(other)] }
    : cmd.id === 'other' ? { ok: true, scene: { ...other, ...summary(other) } } : { ok: false, error: 'unavailable' }
  await store.refresh({ id: 'other' })
  assert.equal(read().scene.id, 'other'); assert.equal(read().notice, '')
  store.feedback('', 'old receipt')
  await store.refresh({ id: 'growth' })
  assert.equal(read().error, 'unavailable'); assert.equal(read().notice, '')
  assert.equal(read().ready, false)
})

test('withdrawal aborts old reads; uncertain writes are never retried on reconnect', async () => {
  const f = fixture(), { store, read } = f
  let release, signal
  f.respond = (_, token) => new Promise(resolve => { release = resolve; signal = token })
  const old = store.start()
  store.stop()
  assert.equal(signal.aborted, true)
  f.respond = null
  await store.start()
  release({ ok: true, scenes: [] }); await old
  assert.equal(read().scene.id, 'growth')
  f.respond = () => ({ ok: false, disconnected: true, uncertain: true })
  await store.write({ action: 'undo', id: 'growth', expectedRevision: 1 })
  assert.equal(f.lost, 1)
  assert.equal(read().unknown, true)
  f.respond = null
  await store.start()
  assert.equal(f.calls.filter(c => c.action === 'undo').length, 1)
  assert.equal(read().unknown, true)
  assert.equal(read().scene.revision, 1)
})

test('empty help never advertises an unavailable tool; generated keys remain unique after column removal', () => {
  assert.ok(emptyHelp(true).includes('Guide'))
  for (const tool of [false, undefined]) {
    assert.ok(!emptyHelp(tool).includes('Guide'))
    assert.ok(emptyHelp(tool).includes('NoTool'))
  }
  const fields = [newField()]
  fields.push(newField(fields))
  assert.deepEqual(fields.map(f => f.key), ['col1', 'col2'])
  fields.shift(); fields.push(newField(fields))
  assert.deepEqual(fields.map(f => f.key), ['col2', 'col1'])
})

test('failed file choices preserve typed rows, not prior confirmation; a successful replacement needs new review', async () => {
  const { store, read, calls } = fixture()
  await store.start()
  const first = { ...begin('Import', read()), text: 'hp,armor\n1,2' }
  first.preview = command(first, read(), tr)
  for (const file of [new File([new Uint8Array(2097153)], 'large.csv'),
    { name: 'broken.csv', size: 5, arrayBuffer: async () => { throw new Error('read error') } }]) {
    store.draft(first)
    await store.loadFile(file)
    assert.equal(read().draft.preview, null)
    assert.equal(read().draft.text, first.text)
    assert.equal(formMode(read()).confirm, true)
    assert.ok(read().error)
  }
  store.draft(first)
  const pending = Promise.withResolvers()
  const reading = store.loadFile({ name: 'B.csv', size: 16, arrayBuffer: () => pending.promise })
  assert.equal(read().draft.preview, null)
  assert.equal(read().draft.text, first.text)
  assert.equal(read().draft.reading, true)
  assert.equal(formMode(read()).disabled, true)
  assert.throws(() => command(read().draft, read(), tr), /正在读取/)
  await store.write(first.preview)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
  pending.resolve(new TextEncoder().encode('hp,armor\n7,8').buffer); await reading
  assert.deepEqual(command(read().draft, read(), tr).rows, [{ hp: 7, armor: 8 }])
  assert.equal(read().draft.preview, null)
})

test('latest file wins even when earlier reads settle last; switching sessions revokes pending reads', async () => {
  const { store, read } = fixture()
  await store.start()
  store.draft({ ...begin('Reuse', read()), includeRows: true })
  const a = Promise.withResolvers()
  const first = store.loadFile({ name: 'A.json', size: 8, arrayBuffer: () => a.promise })
  const text = exportScene(read().scene, { includeRows: true })
  await store.loadFile(new File([text], 'B.json'))
  a.resolve(new TextEncoder().encode('stale').buffer); await first
  assert.equal(read().draft.text, text)
  assert.equal(read().draft.fileName, 'B.json')
  assert.equal(read().draft.includeRows, false)
  const c = Promise.withResolvers()
  const last = store.loadFile({ name: 'late.json', size: 8, arrayBuffer: () => c.promise })
  store.stop(); await store.start()
  c.resolve(new TextEncoder().encode('cross-session').buffer); await last
  assert.equal(read().draft.text, text)
  assert.equal(read().draft.fileName, 'B.json')
  assert.equal(read().draft.reading, false)
  assert.equal(read().draft.preview, null)
  assert.equal(formMode(read()).confirm, true)
})

test('cancel or switch A → B → A during import: old text survives and no late file can overwrite either draft', async () => {
  const a = fixture(), b = fixture()
  await a.store.start()
  for (const kind of ['Reuse', 'Import']) {
    const previous = { ...begin(kind, a.read()), text: `typed in A: ${kind}`, includeRows: true }
    a.store.draft(previous)
    for (const cancel of [true, false]) {
      const delayed = Promise.withResolvers()
      const read = a.store.loadFile({ name: 'late.json', size: 40, arrayBuffer: () => delayed.promise })
      assert.equal(a.read().draft.text, previous.text)
      if (cancel) a.store.cancelFile()
      else {
        a.store.stop(); await b.store.start()
        b.store.draft({ ...begin(kind, b.read()), text: 'only B' })
        b.store.stop(); await a.store.start()
      }
      delayed.resolve(new TextEncoder().encode('must never be applied').buffer); await read
      assert.equal(a.read().draft.text, previous.text)
      assert.equal(a.read().draft.preview, null)
      assert.equal(a.read().draft.reading, false)
      assert.equal(a.read().draft.includeRows, false)
      if (!cancel) assert.equal(b.read().draft.text, 'only B')
      assert.ok([...a.calls, ...b.calls].every(cmd => ['get', 'list'].includes(cmd.action)))
    }
  }
})

test('conflict targets a notice, retains copyable previous values and disables submit', async () => {
  const f = fixture(), { store, read } = f
  await store.start()
  const draft = begin('Edit', read(), { id: 'edit' })
  draft.values.armor = '19'
  store.draft(draft)
  f.data = applyCommand(f.data, { action: 'edit', id: 'growth', expectedRevision: 1, rowId: 'r1', row: { armor: 30 } })
  await store.refresh({ quiet: true })
  const mode = formMode(read())
  assert.equal(mode.focus, '[data-whale-conflict]')
  assert.equal(mode.disabled, true)
  assert.deepEqual(JSON.parse(mode.copy), { id: 'growth', revision: 1, rowId: 'r1', row: { ...draft.raw, armor: '19' } })
  assert.equal(read().result.selected.armor, 30)
  const add = begin('Add', read())
  add.values.name = '新条目'
  store.draft(add)
  f.data = applyCommand(f.data, { action: 'edit', id: 'growth', expectedRevision: 2, rowId: 'r1', row: { armor: 31 } })
  await store.refresh({ quiet: true })
  assert.equal(JSON.parse(formMode(read()).copy).row.name, '新条目')
  assert.equal(formMode(read()).focus, '[data-whale-conflict]')
})

test('invalid receipts and explicit uncertainty lock writes until successful readback AND explicit acknowledgement', async () => {
  for (const reply of [{ ok: false, uncertain: true, error: 'invalid receipt' }, { ok: true, scene: {} },
    { ok: true, scene: { ...initial(), ...summary(initial()), revision: 9 } }]) {
    const f = fixture(), { store, read } = f
    await store.start()
    const cmd = { action: 'edit', id: 'growth', expectedRevision: 1, rowId: 'r1', row: { armor: 35 } }
    f.respond = item => {
      if (item.action === 'edit') { f.data = applyCommand(f.data, item); return reply }
      return { ok: false, error: 'offline' }
    }
    await store.write(cmd)
    assert.equal(read().unknown, true)
    assert.equal(read().ready, false)
    store.acknowledge()
    assert.equal(read().unknown, true)
    f.respond = null
    await store.refresh({ force: true })
    assert.equal(read().ready, true)
    assert.equal(read().scene.revision, 2)
    assert.equal(read().result.selected.armor, 35)
    await store.write({ ...cmd, expectedRevision: 2 })
    assert.equal(f.calls.filter(c => c.action === 'edit').length, 1)
    assert.equal(read().unknown, true)
    store.acknowledge()
    assert.equal(read().unknown, false)
    assert.deepEqual(f.calls.map(c => c.action), ['list', 'get', 'edit', 'list', 'list', 'get'])
  }
})

test('file replacement can restore previous text without restoring consent or an obsolete preview', async () => {
  const { store, read, calls } = fixture()
  await store.start()
  const original = { ...begin('Import', read()), text: 'hp\n1' }
  store.draft({ ...original, preview: command(original, read(), tr) })
  await store.loadFile(new File(['hp\n2'], 'replacement.csv'))
  const after = read().draft
  assert.equal(after.text, 'hp\n2')
  assert.equal(after.preview, null)
  assert.equal(after.previous?.text, original.text)
  await store.loadFile(new File(['hp\n3'], 'next.csv'))
  assert.equal(read().draft.previous.fileName, 'replacement.csv')
  assert.equal(read().draft.previous.previous, undefined)
  store.restoreInput(after)
  assert.equal(read().draft.text, 'hp\n3', 'stale controls cannot undo a newer choice')
  store.restoreInput(read().draft)
  assert.equal(read().draft.text, 'hp\n2')
  assert.equal(read().draft.preview, null)
  assert.equal(read().draft.includeRows, false)
  assert.equal(read().draft.previous, undefined)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
})

test('dismiss only the matching proposal, never commit it; use the validated undo flag on receipts', async () => {
  const { store, read, calls } = fixture()
  await store.start()
  const run = () => store.interact({ source: 'proposal', event: 'run' })
  await run()
  const old = read().proposal
  await run()
  const latest = read().proposal
  store.dismiss(old)
  assert.equal(read().proposal, latest)
  store.dismiss(latest)
  assert.equal(read().proposal, null)
  await store.confirm(latest, 0)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
  await run()
  await store.confirm(read().proposal, 0)
  assert.match(read().notice, /已保存 · v2 · 可撤销/)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get', 'edit'])
})

test('25th row opens on page two, manual page keeps selection and linked filters recover from zero rows', async () => {
  const f = fixture(), { store, read } = f
  f.data = applyCommand(f.data, { action: 'append', id: 'growth', expectedRevision: 1,
    rows: Array.from({ length: 22 }, (_, i) => ({ name: `item-${i}`, hp: 1, armor: 0 })) })
  await store.start()
  const oldPage = { index: 0, selectedId: 'r1', filter: '' }
  assert.equal(pickerPage(read().result, oldPage).pages, 1)
  const draft = begin('Add', read())
  draft.values = { name: 'new-row', hp: '3' }
  store.draft(draft)
  await store.write(command(draft, read(), tr))
  assert.deepEqual(pickerPage(read().result, oldPage), { pages: 2, selected: 1, index: 1, offset: 24, ids: ['r25'] })
  const first = pickerPage(read().result, { ...oldPage, selectedId: 'r25' })
  assert.equal(first.index, 0); assert.equal(first.selected, 1)
  assert.equal(read().result.selectedId, 'r25')
  const filter = value => store.interact({ source: 'pick', event: 'filter', value })
  await filter('no match')
  assert.deepEqual(pickerPage(read().result), { pages: 1, selected: 0, index: 0, offset: 0, ids: [] })
  await filter('new-row')
  assert.deepEqual(pickerPage(read().result).ids, ['r25'])
  await filter('')
  assert.equal(pickerPage(read().result).index, 1)
  assert.deepEqual(f.calls.map(c => c.action), ['list', 'get', 'append'])
})

test('destructive actions are not the initial focus, changed drafts need confirmation and export remains read only', () => {
  const scene = initial(), state = { scenes: [scene], scene, result: evaluateScene(scene), ready: true }
  const mode = kind => formMode({ ...state, draft: begin(kind, state) })
  assert.equal(mode('Undo').focus, 'h3')
  assert.equal(mode('NewScene').focus, '[data-whale-title]')
  for (const kind of ['Add', 'Edit', 'NewScene', 'Example', 'Reuse', 'Import']) {
    const draft = begin(kind, state)
    assert.equal(needsDiscard(draft), false)
    assert.equal(needsDiscard({ ...draft, edited: true }), true)
  }
  assert.equal(needsDiscard({ ...begin('Edit', state, { id: 'edit' }), values: { hp: '' } }), true)
  assert.equal(needsDiscard({ ...begin('Import', state), text: 'hp\n0' }), true)
  assert.equal(needsDiscard({ ...begin('Export', state), edited: true, includeRows: true }), false)
})

test('dismissing a pending run revokes its result, even if the run completes later', async () => {
  const { store, read, calls } = fixture()
  await store.start()
  const pending = store.interact({ source: 'proposal', event: 'run' })
  const ticket = read().proposal
  assert.equal(ticket.loading, true)
  store.dismiss(ticket)
  await pending
  assert.equal(read().proposal, null)
  const draft = begin('Add', read())
  store.draft(draft)
  store.dismiss(ticket)
  assert.equal(read().draft, draft)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
})

test('oversized row files fail before reading or replacing any typed material', async () => {
  const { store, read } = fixture()
  await store.start()
  store.draft({ ...begin('Import', read()), text: 'hp\n1' })
  let reads = 0
  await store.loadFile({ name: 'large.csv', size: 1048577, arrayBuffer: () => { reads++; return new TextEncoder().encode('hp\n2').buffer } })
  assert.equal(reads, 0)
  assert.equal(read().draft.text, 'hp\n1')
  assert.match(read().error, /1 MiB/)
})

test('pasting a new template revokes the previous file opt-in and requires a fresh preview', () => {
  const scene = initial(), state = { scenes: [scene] }
  const first = { ...begin('Reuse', state), text: exportScene(scene, { includeRows: true }), includeRows: true, fileName: 'first.json' }
  const preview = command(first, state, tr)
  assert.equal(preview.rows.length, 2)
  const second = changeDraft({ ...first, preview }, { text: exportScene({ ...scene, title: 'other' }, { includeRows: true }) })
  assert.equal(second.includeRows, false)
  assert.equal(second.fileName, '')
  assert.equal(second.preview, null)
  assert.equal(command(second, state, tr).rows, undefined)
  assert.equal(command(second, state, tr).title, 'other')
})

test('custom-only scene can clear a no-match filter without writing or losing a draft', async () => {
  const f = fixture(), { store, read, calls } = f
  f.data = applyCommand(null, { ...demo('growth', tr),
    layout: { id: 'filter', type: 'custom', programId: 'narrow' }, interactions: [], metrics: [],
    fields: initial().fields.slice(0, 3), custom: [{ id: 'narrow', output: '', actions: [{ type: 'filter', value: 'none' }] }] })
  await store.start()
  await store.interact({ source: 'filter', event: 'run' })
  store.confirm(read().proposal, 0)
  assert.equal(read().result.rows.length, 0)
  const draft = begin('Add', read())
  store.draft(draft)
  store.clearFilter()
  assert.equal(read().draft, draft)
  assert.equal(read().result.filter, 'none')
  store.draft(null)
  store.clearFilter()
  assert.equal(read().result.filter, '')
  assert.equal(read().result.rows.length, 2)
  assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
})

const en = translator(key => uiEn[key])
test('empty definitions and invalid formulas report actionable English guidance after engine rejection', () => {
  const draft = begin('NewScene', { scenes: [] })
  assert.throws(() => command(draft, {}, en), /scene name and a label/)
  draft.title = 'Budget'
  draft.fields = [{ key: 'qty', label: 'Quantity', type: 'number' },
    { key: 'cost', label: 'Cost', type: 'formula', expression: 'qty*missing' }]
  assert.throws(() => command(draft, {}, en), /earlier numeric or calculated columns/)
})
for (const kind of ['Import', 'Reuse']) {
  test(`${kind}: invalid UTF-8 outside the sample keeps the prior draft; BOM and encoded U+FFFD are valid`, async () => {
    for (const local of [tr, en]) {
      const { store, read, calls } = fixture(local)
      await store.start()
      const template = exportScene({ ...read().scene, title: 'BadByte' }, { includeRows: true })
      const typed = { ...begin(kind, read()), text: kind === 'Import' ? 'name\nkeep' : template, includeRows: true }
      store.draft({ ...typed, preview: command(typed, read(), local) })
      const parts = kind === 'Import' ? ['name\na\nb\nc\n', ''] : template.split('BadByte')
      const file = byte => new File(['\uFEFF', parts[0], byte, parts[1]], kind === 'Import' ? 'bad.csv' : 'bad.json')
      await store.loadFile(file(Uint8Array.of(255)))
      assert.match(read().error, local === tr ? /不是有效的 UTF-8/ : /not valid UTF-8/)
      assert.equal(read().draft.text, typed.text)
      assert.equal(read().draft.preview, null)
      assert.equal(read().draft.includeRows, false)
      assert.equal(read().draft.reading, false)
      await store.loadFile(file('\uFFFD'))
      assert.equal(read().error, '')
      const valid = command(read().draft, read(), local)
      assert.equal(kind === 'Import' ? valid.rows[3].name : valid.title, '\uFFFD')
      assert.deepEqual(calls.map(c => c.action), ['list', 'get'])
    }
  })
}

test('append preview checks total capacity before any write even with a filter; exact fit is allowed', () => {
  const full = applyCommand(null, { action: 'create', id: 'full', title: 'Full',
    fields: [{ key: 'name', label: 'Name', type: 'text' }], rows: Array.from({ length: 2000 }, () => ({ name: 'x' })) })
  for (const remaining of [0, 1]) {
    const scene = { ...full, rows: full.rows.slice(remaining), rowIds: full.rowIds.slice(remaining) }
    const state = { scene, result: evaluateScene(scene, { filter: 'none' }) }
    const draft = begin('Import', state)
    assert.throws(() => command({ ...draft, text: 'name\na\nb' }, state, tr), new RegExp(`剩余可追加行数：${remaining}`))
    assert.throws(() => command({ ...draft, text: '[{"name":"a"},{"name":"b"}]' }, state, en), new RegExp(`Rows remaining: ${remaining}`))
    if (remaining) assert.equal(command({ ...draft, text: 'name\na' }, state, en).rows.length, 1)
    else assert.throws(() => command({ ...begin('Add', state), values: { name: 'x' } }, state, en), /Rows remaining: 0/)
  }
})
