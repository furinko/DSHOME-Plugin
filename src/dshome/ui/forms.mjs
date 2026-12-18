import { applyCommand, dispatchInteraction, exportScene, importScene, parseRows } from '../scene/index.mjs'
import { MAX_ROWS } from '../../whale/data.mjs'

export function demo(id, tr) {
  return {
    action: 'create', id, title: tr('Demo'),
    fields: [
      { key: 'name', label: tr('Name'), type: 'text' }, { key: 'hp', label: tr('Hp'), type: 'number' },
      { key: 'armor', label: tr('Armor'), type: 'number' },
      { key: 'ehp', label: tr('Ehp'), type: 'formula', expression: '(hp+100*($level-1))*(1+armor/100)' },
    ],
    rows: [{ name: '云杉', hp: 1000, armor: 50 }, { name: '海棠', hp: 800, armor: 50 }],
    metrics: [{ label: tr('Avg'), key: 'ehp', op: 'avg' }],
    layout: { id: 'root', type: 'group', children: [
      { id: 'pick', type: 'list', labelKey: 'name' },
      { id: 'pair', type: 'grid', columns: 2, children: [{ id: 'edit', type: 'editor' }, { id: 'stats', type: 'metrics' }] },
      { id: 'trend', type: 'curve', key: 'ehp', min: 1, max: 10 },
      { id: 'cmp', type: 'compare', keys: ['name', 'hp', 'armor', 'ehp'] },
      { id: 'proposal', type: 'custom', programId: 'boost', title: tr('Boost') },
    ] },
    interactions: [{ id: 'pickRole', source: 'pick', event: 'select', action: 'select' }],
    custom: [{ id: 'boost', output: { op: 'concat', args: [tr('Boost') + ' · ', { field: 'name' }] },
      actions: [{ type: 'edit', key: 'armor', value: { op: 'add', args: [{ field: 'armor' }, 5] } }] }],
  }
}

export function newField(fields = []) {
  const used = new Set(fields.map(field => field.key.trim()))
  let i = 1
  while (used.has(`col${i}`)) i++
  return { key: `col${i}`, label: '', type: 'text' }
}
export function begin(kind, { scene, result, scenes }, node) {
  if (['NewScene', 'Example', 'Reuse'].includes(kind)) {
    const prefix = kind === 'Example' ? 'growth' : 'scene'
    let i = 1
    while (scenes.some(s => s.id === `${prefix}_${i}`)) i++
    return { kind, id: `${prefix}_${i}`, title: '', text: '', fields: [newField()], includeRows: false }
  }
  const fields = scene.fields.filter(f => f.type !== 'formula' && (!node?.keys || node.keys.includes(f.key)))
  return { kind, id: scene.id, revision: scene.revision, text: '', includeRows: false, fields, source: node?.id,
    rowId: result.selectedId, values: {}, raw: kind === 'Edit' ? scene.rows[result.selectedIndex] : {} }
}

export const stale = (draft, scene) => draft?.revision != null &&
  (draft.id !== scene?.id || draft.revision !== scene?.revision)

export function formMode({ scene, draft, ready, busy, unknown }) {
  const conflict = stale(draft, scene)
  const confirm = ['Import', 'Reuse'].includes(draft.kind)
  const disabled = !!busy || !ready || conflict || !!unknown || !!draft.reading || (confirm && !draft.text.trim())
  // A revision arriving under an inline editor must not put keyboard focus on Discard.
  const focus = conflict ? '[data-whale-conflict]' : draft.kind === 'Undo' ? 'h3'
    : draft.kind === 'NewScene' ? '[data-whale-title]' : 'input:not(:disabled),textarea:not(:disabled)'
  const copy = conflict && ['Edit', 'Add'].includes(draft.kind)
    ? JSON.stringify({ id: draft.id, revision: draft.revision, rowId: draft.rowId, row: { ...draft.raw, ...draft.values } }, null, 2)
    : draft.text
  return { conflict, confirm, disabled, focus, copy }
}

export function needsDiscard(draft) {
  if (draft.kind === 'Export' || draft.kind === 'Undo') return false
  return !!(draft.edited || draft.text || draft.previous || draft.fileName || Object.keys(draft.values ?? {}).length)
}

export function changeDraft(draft, update) {
  const next = { ...draft, ...update, preview: null, edited: true }
  // A pasted replacement must not inherit permission to import another file's rows.
  if (Object.hasOwn(update, 'text')) return { ...next, includeRows: false, fileName: '', previous: undefined }
  return next
}

function convert(draft, tr) {
  const row = {}
  for (const field of draft.fields) {
    if (!Object.hasOwn(draft.values, field.key)) continue
    const text = draft.values[field.key]
    let value = text
    if (field.type === 'number') {
      value = text.trim() === '' ? null : Number(text)
      if (value !== null && !Number.isFinite(value)) throw new Error(`${field.label} · ${tr('BadNumber')}`)
    }
    if (draft.raw[field.key] !== value) row[field.key] = value
  }
  if (!Object.keys(row).length) throw new Error(tr('NoChanges'))
  return row
}

export function command(draft, { scene, view, result }, tr) {
  if (draft.reading) throw new Error(tr('Reading'))
  if (stale(draft, scene)) throw new Error(tr('Stale'))
  const id = draft.id.trim()
  if (draft.kind === 'Reuse') {
    const create = importScene(draft.text, id)
    if (draft.includeRows !== true) delete create.rows
    return create
  }
  if (draft.kind === 'Example' || draft.kind === 'NewScene') {
    const create = draft.kind === 'Example' ? demo(id, tr) : {
      action: 'create', id, title: draft.title.trim(), fields: draft.fields.map(field => ({
        key: field.key.trim(), label: field.label.trim(), type: field.type,
        ...(field.type === 'formula' ? { expression: (field.expression ?? '').trim() } : {}),
      })),
    }
    try { applyCommand(null, create) }
    catch (error) {
      // The scene engine remains the validator; localize its common form errors.
      const message = error.message ?? ''
      if (/公式|\$level/.test(message)) throw new Error(tr('CheckFormula'))
      if (/标题|列名不能为空/.test(message)) throw new Error(tr('CheckLabels'))
      if (/重复或冲突/.test(message)) throw new Error(tr('CheckDuplicate'))
      if (/场景标识|字段 key/.test(message)) throw new Error(tr('KeyHint'))
      throw error
    }
    return create
  }
  const update = { id, expectedRevision: draft.revision }
  if (draft.kind === 'Undo') return { action: 'undo', ...update }
  if (draft.kind === 'Import' || draft.kind === 'Add') {
    const remaining = MAX_ROWS - scene.rows.length
    const rows = draft.kind === 'Import' ? parseRows(draft.text, scene.fields) : [convert(draft, tr)]
    if (rows.length > remaining) throw new Error(`${tr('RemainingRows')}${remaining} · ${tr('RequestedRows')}${rows.length}`)
    return { action: 'append', ...update, rows }
  }
  const row = convert(draft, tr)
  if (draft.kind !== 'Edit' || !draft.rowId || draft.rowId !== result.selectedId) throw new Error(tr('Stale'))
  if (draft.source) return dispatchInteraction(scene, view, { source: draft.source, event: 'submit', value: row }).command
  return { action: 'edit', ...update, rowId: draft.rowId, row }
}

export function assistantText(scene, result, tr) {
  const row = result.selectedId ? ` · ${tr('Selected')} ${result.selectedId}` : ''
  return `${tr('Whale')} ${scene.id} · v${scene.revision}${row}\n${tr('Request')}`
}

export function createForms(React, tr, button) {
  const h = React.createElement
  function Cancel({ store, draft, disabled }) {
    const [pending, setPending] = React.useState(null)
    const confirming = pending === draft
    const keep = React.useRef(null)
    const trigger = React.useRef(null)
    React.useLayoutEffect(() => {
      if (confirming) keep.current?.focus()
      else if (pending) setPending(null)
    }, [confirming, pending])
    const close = () => { if (!disabled && store.snapshot().draft === draft) store.draft(null) }
    const back = () => {
      setPending(null)
      queueMicrotask(() => trigger.current?.focus())
    }
    if (!confirming) return button(draft.kind === 'Export' ? 'Close' : needsDiscard(draft) ? 'Discard' : 'Cancel',
      () => needsDiscard(draft) ? setPending(draft) : close(), disabled, undefined, { ref: trigger })
    return h('div', { className: 'dswh-line dswh-discard', onKeyDown: e => {
      if (e.key === 'Escape' && !e.nativeEvent?.isComposing) { e.stopPropagation(); back() }
    } }, h('p', { role: 'alert' }, tr('DiscardCheck')),
    button('Keep', back, disabled, undefined, { ref: keep }), button('DiscardConfirm', close, disabled))
  }
  function Export({ scene, includeRows }) {
    const text = React.useMemo(() => exportScene(scene, { includeRows }), [scene, includeRows])
    const link = React.useRef(null)
    const area = React.useRef(null)
    const [unavailable, setUnavailable] = React.useState(false)
    const fileName = `${scene.id}${includeRows ? '' : '-template'}.json`
    React.useLayoutEffect(() => {
      let url
      try { url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' })) }
      catch { setUnavailable(true); return }
      setUnavailable(false)
      link.current.href = url
      return () => URL.revokeObjectURL(url)
    }, [text])
    return h(React.Fragment, null,
      h('strong', null, `${fileName} · ${scene.fields.length} ${tr('Fields')} · ${includeRows ? `${scene.rowCount} ${tr('Rows')}` : tr('NoData')}`),
      includeRows && h('p', null, tr('AllRows')), h('p', null, tr('Privacy')),
      h('textarea', { ref: area, readOnly: true, value: text, rows: 4, 'aria-label': tr('Export') }),
      h('div', { className: 'dswh-line' }, h('a', { ref: link, hidden: unavailable, download: fileName }, tr('Download')),
        unavailable && h('p', { role: 'alert' }, `${tr('Download')} · ${tr('Unavailable')}`),
        button('SelectText', () => { area.current.focus(); area.current.select() })))
  }
  function Inputs({ draft, set, disabled }) {
    return h('div', { className: 'dswh-fields' }, draft.fields.map(field => {
      const text = field.type === 'text'
      const value = draft.values[field.key] ?? draft.raw[field.key] ?? ''
      const long = text && (value.length > 45 || /[\n\r]/.test(value))
      return h('label', { key: field.key, 'data-long': long || undefined },
        h('span', null, field.label, ' · ', tr(text ? 'Text' : 'Number'),
          Object.hasOwn(draft.values, field.key) && h('b', null, ` · ${tr('ChangedValue')}`)),
        h(text ? 'textarea' : 'input', { disabled, value, maxLength: 2048,
          ...(text ? { rows: long ? 3 : 1 } : { type: 'text', inputMode: 'decimal' }),
          onChange: e => set({ values: { ...draft.values, [field.key]: e.target.value } }) }))
    }))
  }
  function Definition({ draft, set }) {
    const update = (i, changes) => set({ fields: draft.fields.map((field, j) => i === j ? { ...field, ...changes } : field) })
    const root = React.useRef(null)
    const focusIndex = React.useRef(null)
    React.useLayoutEffect(() => {
      if (focusIndex.current == null) return
      root.current?.querySelectorAll('.dswh-column')[focusIndex.current]?.querySelector('input')?.focus()
      focusIndex.current = null
    }, [draft.fields.length])
    return h('div', { className: 'dswh-definition', ref: root },
      h('label', null, tr('Title'), h('input', { 'data-whale-title': '', value: draft.title, maxLength: 80, onChange: e => set({ title: e.target.value }) })),
      draft.fields.map((field, i) => h('div', { key: i, className: 'dswh-line dswh-column' },
        ...['label', 'key'].map(key => {
          const label = tr(key === 'key' ? 'Key' : 'Column')
          return h('label', { key }, `${label} ${i + 1}`, h('input', { value: field[key], maxLength: key === 'key' ? 48 : 64,
            onChange: e => update(i, { [key]: e.target.value }) }))
        }),
        h('label', null, `${tr('Type')} ${i + 1}`, h('select', { value: field.type, onChange: e => update(i, { type: e.target.value }) },
          ['Text', 'Number', 'Formula'].map(type => h('option', { value: type.toLowerCase(), key: type }, tr(type))))),
        h('button', { type: 'button', disabled: draft.fields.length < 2, 'aria-label': `${tr('Remove')} ${i + 1}`, title: tr('Remove'),
          onClick: () => { focusIndex.current = Math.min(i, draft.fields.length - 2); set({ fields: draft.fields.filter((_, j) => i !== j) }) } }, '×'),
        field.type === 'formula' && h('label', null, `${tr('Formula')} ${i + 1} · ${tr('Expression')}`,
          h('input', { value: field.expression ?? '', maxLength: 256, onChange: e => update(i, { expression: e.target.value }) })))),
      button('More', () => { focusIndex.current = draft.fields.length; set({ fields: [...draft.fields, newField(draft.fields)] }) }, draft.fields.length >= 32))
  }
  function Preview({ preview, scene, root }) {
    const fields = preview.fields ?? scene.fields
    const raw = fields.filter(f => f.type !== 'formula')
    const rows = preview.rows ?? []
    return h('div', { className: 'dswh-review', ref: root, tabIndex: -1, role: 'group', 'aria-label': tr('Review') },
      h('strong', null, tr('Review')),
      h('span', null, `${tr('Target')} · ${preview.title ?? scene.title} · ${preview.id}`),
      h('span', null, `${fields.length} ${tr('Fields')} · ${rows.length} ${tr('Rows')}`,
        preview.action === 'append' && ` · ${tr('MoreRows')} ${scene.rowCount + rows.length} ${tr('Rows')}`),
      preview.fields && h('details', { open: !rows.length }, h('summary', null, tr('ReviewFields')),
        fields.map(f => h('p', { key: f.key }, `${f.label} · ${f.key} · ${tr({ text: 'Text', number: 'Number', formula: 'Formula' }[f.type])}`,
          f.expression && h('code', null, ` = ${f.expression}`)))),
      rows.length > 0 && h('div', { className: 'dswh-scroll', tabIndex: 0 }, h('table', null,
        h('caption', null, tr('Sample')),
        h('thead', null, h('tr', null, raw.map(f => h('th', { key: f.key, scope: 'col' }, f.label)))),
        h('tbody', null, rows.slice(0, 3).map((row, i) => h('tr', { key: i }, raw.map(f =>
          h('td', { key: f.key, 'data-type': f.type }, row[f.key] == null ? '—' : String(row[f.key])))))))))
  }
  function Form({ store, state }) {
    const { scene, draft, busy } = state
    const { kind, preview } = draft
    const writing = busy === 'write'
    const { conflict, confirm, disabled, copy } = formMode(state)
    const review = React.useRef(null)
    const old = React.useRef(null)
    const requested = React.useRef(false)
    React.useLayoutEffect(() => {
      if (requested.current) review.current?.focus()
      requested.current = false
    }, [preview])
    const set = update => store.draft(changeDraft(draft, update))
    const submit = () => {
      if (disabled || store.snapshot().draft !== draft) return
      try {
        const cmd = command(draft, state, tr)
        if (confirm && !preview) { requested.current = true; store.draft({ ...draft, preview: cmd }); return }
        void store.write(cmd)
      } catch (error) { store.feedback(error.message || tr('Check')) }
    }
    const action = confirm && !preview ? 'Preview' : ({ Edit: 'Save', Add: 'Add', Undo: 'UndoConfirm', Import: 'Append' })[kind] ?? 'Confirm'
    const file = e => {
      const selected = e.currentTarget.files?.[0]
      e.currentTarget.value = ''
      if (selected) void store.loadFile(selected)
    }
    return h('form', { className: 'dswh-block dswh-form', 'aria-label': tr(kind), onSubmit: e => { e.preventDefault() },
      onKeyDown: e => {
        if (e.key !== 'Escape' || e.nativeEvent?.isComposing || writing) return
        e.stopPropagation()
        if (!needsDiscard(draft) && !draft.reading) store.draft(null)
        else e.currentTarget.querySelector('h3')?.focus()
      } },
      h('h3', { tabIndex: -1 }, tr(kind), draft.revision && ` · ${draft.id} · v${draft.revision}`, kind === 'Edit' && ` · ${draft.rowId}`,
        needsDiscard(draft) && ` · ${tr('Draft')}`),
      conflict && h('p', { 'data-whale-conflict': '', role: 'alert', tabIndex: -1 }, tr('Stale')),
      conflict && copy && h(React.Fragment, null,
        h('label', null, tr('OldDraft'), h('textarea', { ref: old, rows: 5, readOnly: true, value: copy })),
        button('SelectText', () => { old.current.focus(); old.current.select() })),
      !conflict && h('fieldset', { disabled: writing },
        ['Import', 'Add'].includes(kind) && h('small', null, `${tr('RemainingRows')}${MAX_ROWS - scene.rows.length}`),
        kind === 'Undo' && h('p', null, `${scene.title} · ${scene.rowCount} ${tr('Rows')} · ${tr('UndoNote')}`),
        kind === 'NewScene' && h('p', null, tr('BlankNote')),
        draft.revision == null && h('label', null, tr('Id'), h('input', { value: draft.id, maxLength: 48, disabled: draft.reading, onChange: e => set({ id: e.target.value }) })),
        draft.revision == null && h('small', null, tr('KeyHint')),
        kind === 'NewScene' && h(Definition, { draft, set }),
        kind === 'Example' && h('p', null, tr('DemoNote')),
        ['Edit', 'Add'].includes(kind) && h(Inputs, { draft, set }),
        confirm && h(React.Fragment, null,
          h('p', null, tr(kind === 'Reuse' ? 'ImportNote' : 'RowsNote')),
          kind === 'Import' && h('details', null, h('summary', null, `${tr('Raw')} · ${draft.fields.length}`),
            draft.fields.map(f => h('p', { key: f.key }, `${f.label} · ${f.key} · ${tr(f.type === 'text' ? 'Text' : 'Number')}`))),
          h('input', { type: 'file', disabled: !!busy, accept: kind === 'Reuse' ? '.json' : '.csv,.json', 'aria-label': tr(kind), onChange: file }),
          !draft.reading && draft.fileName && h('small', null, draft.fileName),
          draft.reading && h('progress', { 'aria-label': tr('Reading') }),
          h('label', null, kind === 'Reuse' ? 'JSON · ≤ 2 MiB' : 'CSV / JSON · ≤ 1 MiB',
            h('textarea', { value: draft.text, rows: 4, maxLength: 2097152, spellCheck: false,
              disabled: draft.reading, onChange: e => set({ text: e.target.value }) })),
          !draft.reading && draft.previous && button('RestoreText', () => store.restoreInput(draft), !!busy)),
        ['Reuse', 'Export'].includes(kind) && h('label', { className: 'dswh-line' },
          h('input', { type: 'checkbox', checked: draft.includeRows, disabled: draft.reading, onChange: e => set({ includeRows: e.target.checked }) }), tr('Include')),
        kind === 'Export' && scene && !conflict && h(Export, { scene, includeRows: draft.includeRows }),
        preview && h(Preview, { preview, scene, root: review })),
      h('div', { className: 'dswh-line' }, kind !== 'Export' && !conflict && button(action, submit, disabled, 'primary', { key: action }),
        draft.reading ? button('CancelRead', store.cancelFile) :
          h(Cancel, { store, draft, disabled: writing })))
  }
  return { Inputs, Form, Cancel }
}
