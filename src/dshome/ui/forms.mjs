import { applyCommand, dispatchInteraction, exportScene, importScene, parseRows } from '../scene/index.mjs'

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
  const focus = conflict ? '[data-whale-conflict]' : 'input:not(:disabled),textarea,button:not(:disabled)'
  const copy = conflict && ['Edit', 'Add'].includes(draft.kind)
    ? JSON.stringify({ id: draft.id, revision: draft.revision, rowId: draft.rowId, row: { ...draft.raw, ...draft.values } }, null, 2)
    : draft.text
  return { conflict, confirm, disabled, focus, copy }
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
    applyCommand(null, create)
    return create
  }
  const update = { id, expectedRevision: draft.revision }
  if (draft.kind === 'Undo') return { action: 'undo', ...update }
  if (draft.kind === 'Import') return { action: 'append', ...update, rows: parseRows(draft.text, scene.fields) }
  const row = convert(draft, tr)
  if (draft.kind === 'Add') return { action: 'append', ...update, rows: [row] }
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
  function Export({ scene, includeRows }) {
    const text = React.useMemo(() => exportScene(scene, { includeRows }), [scene, includeRows])
    const link = React.useRef(null)
    React.useLayoutEffect(() => {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
      link.current.href = url
      return () => URL.revokeObjectURL(url)
    }, [text])
    return h(React.Fragment, null, h('p', null, tr('Privacy')),
      h('textarea', { readOnly: true, value: text, rows: 4, 'aria-label': tr('Export') }),
      h('a', { ref: link, download: `${scene.id}${includeRows ? '' : '-template'}.json` }, tr('Download')))
  }
  function Inputs({ draft, set, disabled }) {
    return h('div', { className: 'dswh-fields' }, draft.fields.map(field => h('label', { key: field.key },
      h('span', null, field.label), h('input', { disabled, type: 'text', inputMode: field.type === 'number' ? 'decimal' : 'text',
        value: draft.values[field.key] ?? draft.raw[field.key] ?? '', maxLength: 2048,
        onChange: e => set({ values: { ...draft.values, [field.key]: e.target.value } }) }))))
  }
  function Definition({ draft, set }) {
    const update = (i, changes) => set({ fields: draft.fields.map((field, j) => i === j ? { ...field, ...changes } : field) })
    return h(React.Fragment, null,
      h('label', null, tr('Title'), h('input', { value: draft.title, maxLength: 80, onChange: e => set({ title: e.target.value }) })),
      draft.fields.map((field, i) => h('div', { key: i, className: 'dswh-line dswh-column' },
        ...['label', 'key'].map(key => {
          const label = tr(key === 'key' ? 'Key' : 'Column')
          return h('input', { key, value: field[key], maxLength: key === 'key' ? 48 : 64, placeholder: label,
            'aria-label': `${label} ${i + 1}`, onChange: e => update(i, { [key]: e.target.value }) })
        }),
        h('select', { value: field.type, 'aria-label': `${tr('Type')} ${i + 1}`, onChange: e => update(i, { type: e.target.value }) },
          ['Text', 'Number', 'Formula'].map(type => h('option', { value: type.toLowerCase(), key: type }, tr(type)))),
        h('button', { type: 'button', disabled: draft.fields.length < 2, 'aria-label': tr('Remove'), title: tr('Remove'),
          onClick: () => set({ fields: draft.fields.filter((_, j) => i !== j) }) }, '×'),
        field.type === 'formula' && h('input', { value: field.expression ?? '', maxLength: 256,
          'aria-label': tr('Formula'), placeholder: tr('Expression'), onChange: e => update(i, { expression: e.target.value }) }))),
      button('More', () => set({ fields: [...draft.fields, newField(draft.fields)] }), draft.fields.length >= 32))
  }
  function Form({ store, state }) {
    const { scene, draft, busy } = state
    const { kind, preview } = draft
    const writing = busy === 'write'
    const { conflict, confirm, disabled, copy } = formMode(state)
    const set = update => store.draft({ ...draft, ...update, preview: null })
    const submit = () => {
      if (disabled || store.snapshot().draft !== draft) return
      try {
        const cmd = command(draft, state, tr)
        if (confirm && !preview) { store.draft({ ...draft, preview: cmd }); return }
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
        if (kind === 'Export' || kind === 'Undo' || kind === 'Example') store.draft(null)
        else e.currentTarget.querySelector('h3')?.focus()
      } },
      h('h3', { tabIndex: -1 }, tr(kind), draft.revision && ` · v${draft.revision}`, kind === 'Edit' && ` · ${draft.rowId}`),
      conflict && h('p', { 'data-whale-conflict': '', role: 'alert', tabIndex: -1 }, tr('Stale')),
      conflict && copy && h('textarea', { rows: 5, 'aria-label': tr('OldDraft'), readOnly: true, value: copy }),
      !conflict && h('fieldset', { disabled: writing },
        draft.revision == null && h('label', null, tr('Id'), h('input', { value: draft.id, maxLength: 48, disabled: draft.reading, onChange: e => set({ id: e.target.value }) })),
        kind === 'NewScene' && h(Definition, { draft, set }),
        kind === 'Example' && h('p', null, tr('DemoNote')),
        ['Edit', 'Add'].includes(kind) && h(Inputs, { draft, set }),
        confirm && h(React.Fragment, null,
          h('p', null, tr(kind === 'Reuse' ? 'ImportNote' : 'RowsNote')),
          h('input', { type: 'file', disabled: !!busy, accept: kind === 'Reuse' ? '.json' : '.csv,.json', 'aria-label': tr(kind), onChange: file }),
          !draft.reading && draft.fileName && h('small', null, draft.fileName),
          draft.reading && h('progress', { 'aria-label': tr('Reading') }),
          h('textarea', { value: draft.text, rows: 4, maxLength: 2097152, 'aria-label': kind === 'Reuse' ? 'JSON' : 'CSV / JSON',
            disabled: draft.reading, onChange: e => set({ text: e.target.value, fileName: '' }) })),
        ['Reuse', 'Export'].includes(kind) && h('label', { className: 'dswh-line' },
          h('input', { type: 'checkbox', checked: draft.includeRows, disabled: draft.reading, onChange: e => set({ includeRows: e.target.checked }) }), tr('Include')),
        kind === 'Export' && scene && !conflict && h(Export, { scene, includeRows: draft.includeRows }),
        preview && h('div', { className: 'dswh-review' }, h('strong', null, tr('Review')), ' · ', preview.title ?? scene.title,
          ` · ${(preview.fields ?? scene.fields).length} ${tr('Fields')} · ${preview.rows?.length ?? 0} ${tr('Rows')}`,
          h('pre', null, JSON.stringify(preview.rows?.slice(0, 3) ?? preview.fields, null, 2)))),
      h('div', { className: 'dswh-line' }, kind !== 'Export' && !conflict && button(action, submit, disabled, 'primary'),
        draft.reading ? button('CancelRead', store.cancelFile) :
          button(kind === 'Edit' ? 'Discard' : 'Cancel', () => store.draft(null), writing)))
  }
  return { Inputs, Form }
}
