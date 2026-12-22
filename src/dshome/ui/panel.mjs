import { begin, command, createForms, assistantText, formMode, stale } from './forms.mjs'

const value = cell => cell == null ? '—' : String(cell)
const color = i => `var(--dsw-alias-${['brand-primary', 'state-success-primary', 'state-warn-primary',
  'label-primary', 'state-error-primary', 'state-idle-primary'][i]})`
const label = node => node.type === 'list' ? 'Entry' : node.type[0].toUpperCase() + node.type.slice(1)
const pageSize = 24
// Manual paging never changes the selected row. New selections, appends or
// filters from another block should reveal the selection in every picker.
export function pickerPage({ rowIds, selectedId, filter }, page) {
  const pages = Math.max(1, Math.ceil(rowIds.length / pageSize))
  const selected = Math.floor(Math.max(0, rowIds.indexOf(selectedId)) / pageSize)
  const index = page && page.selectedId === selectedId && page.filter === filter
    ? Math.min(page.index, pages - 1) : selected
  const offset = index * pageSize
  return { pages, index, selected, offset, ids: rowIds.slice(offset, offset + pageSize) }
}
const dashes = [undefined, '6 3', '2 2', '9 3 2 3', '10 4', '4 2 1 2']
const rowLabel = (id, name) => name === id ? id : `${id} · ${name}`
const inlineControl = '[data-whale-inline] + .dswh-fields :is(input,textarea)'
export const emptyHelp = tool => tool === true ? ['Guide', 'DemoNote'] : ['Manual', 'NoTool', 'DemoNote']

export function createPanel(React, tr) {
  const h = React.createElement
  const button = (key, onClick, disabled = false, cls, props = {}) => h('button', {
    type: 'button', className: cls, disabled: !!disabled, onClick, ...props,
  }, tr(key))
  const { Form, Inputs, Cancel } = createForms(React, tr, button)

  function Picker({ node, state, store, fields, locked, name, open }) {
    const { result, scene } = state
    const [page, setPage] = React.useState(null)
    const [composition, setComposition] = React.useState(null)
    const composing = React.useRef(false)
    const scroll = React.useRef(null)
    const search = React.useRef(null)
    const { pages, index, ids, selected, offset } = pickerPage(result, page)
    const go = index => setPage({ index, filter: result.filter, selectedId: result.selectedId })
    React.useLayoutEffect(() => { setPage(null) }, [result.selectedId, result.filter])
    React.useLayoutEffect(() => {
      const box = scroll.current
      if (!box) return
      const row = box.querySelector('tr[data-selected=true]')
      if (!row) { box.scrollTop = 0; return }
      // Keep linked tables aligned without scrolling the document or stealing focus.
      const bounds = box.getBoundingClientRect(), item = row.getBoundingClientRect()
      const top = bounds.top + box.querySelector('thead').offsetHeight
      if (item.top < top) box.scrollTop += item.top - top
      else if (item.bottom > bounds.top + box.clientHeight) box.scrollTop += item.bottom - bounds.top - box.clientHeight
    }, [index, result.selectedId, result.filter, scene.revision])
    const select = id => store.interact({ source: node.id, event: 'select', value: id })
    const filter = text => {
      setComposition(null)
      if (locked || store.snapshot().result?.filter === text) return
      setPage(null)
      void store.interact({ source: node.id, event: 'filter', value: text })
    }
    const pick = id => {
      const text = rowLabel(id, name(id, node.labelKey))
      return h('button', { type: 'button', key: id, 'aria-pressed': result.selectedId === id,
        disabled: locked, title: text, 'aria-label': `${tr('Select')} · ${text}`, onClick: () => select(id) },
      result.selectedId === id && h('span', { 'aria-hidden': true }, '✓'),
      h('span', { className: 'dswh-truncate' }, node.type === 'list' ? text : id))
    }
    const title = node.title ?? tr(label(node))
    return h(React.Fragment, null,
      h('div', { className: 'dswh-line dswh-filter' }, h('input', { ref: search, type: 'search', 'aria-label': `${title} · ${tr('Filter')}`, maxLength: 128,
        disabled: locked, value: composition ?? result.filter, placeholder: tr('Filter'),
        onCompositionStart: e => { composing.current = true; setComposition(e.currentTarget.value) },
        onCompositionEnd: e => { composing.current = false; filter(e.currentTarget.value) },
        onBlur: () => { composing.current = false; setComposition(null) },
        onChange: e => e.nativeEvent?.isComposing || composing.current ? setComposition(e.target.value) : filter(e.target.value) }),
      result.filter && button('Clear', () => { filter(''); search.current?.focus() }, locked),
      h('small', null, `${result.rows.length}/${scene.rowCount} ${tr('Rows')}`)),
      result.selected && h('div', { className: 'dswh-line dswh-summary' },
        h('small', null, `${tr('Selected')} · ${result.selectedId}`),
        selected !== index && button('Locate', () => go(selected)),
        button('Edit', () => open('Edit'), locked, undefined, { 'aria-label': `${tr('Edit')} ${result.selectedId}` }),
        h('details', { className: 'dswh-inspect' }, h('summary', null, tr('Inspect')),
          h('dl', null, scene.fields.map(f => h('div', { key: f.key }, h('dt', null, f.label), h('dd', null, value(result.selected[f.key]))))))),
      ids.length === 0 ? h('p', null, tr(result.filter ? 'NoMatch' : 'None')) : node.type === 'list'
        ? h('div', { className: 'dswh-line dswh-picks' }, ids.map(pick))
        : h('div', { className: 'dswh-scroll', ref: scroll, tabIndex: 0, role: 'region', 'aria-label': title }, h('table', null,
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, tr('Select')),
            fields.map(f => h('th', { key: f.key, scope: 'col', 'data-type': f.type, title: f.expression ?? f.key }, f.label, f.type === 'formula' && ' ƒ')))),
          h('tbody', null, ids.map((id, i) => h('tr', { key: id, 'data-selected': id === result.selectedId },
            h('th', { scope: 'row' }, pick(id)), fields.map(field => h('td', { key: field.key, 'data-type': field.type,
              title: value(result.rows[offset + i][field.key]) }, value(result.rows[offset + i][field.key])))))))),
      pages > 1 && h('div', { className: 'dswh-line dswh-page' }, button('Previous', () => go(index - 1), index === 0),
        h('select', { 'aria-label': `${title} · ${tr('Page')}`, value: index, onChange: e => go(Number(e.target.value)) },
          Array.from({ length: pages }, (_, i) => h('option', { key: i, value: i }, `${i + 1} / ${pages}`))),
        button('Next', () => go(index + 1), index === pages - 1)))
  }

  function Compare({ fields, state, store, name, locked }) {
    const { result } = state
    const ids = result.compareIds
    if (!ids.length) return h('p', null, tr(result.filter ? 'NoMatch' : 'None'))
    const remaining = result.rowIds.filter(id => !ids.includes(id))
    return h(React.Fragment, null,
      h('div', { className: 'dswh-line' },
        h('select', { 'aria-label': tr('Compare'), disabled: locked || ids.length >= 6 || !remaining.length,
          value: '', onChange: e => store.compare([...ids, e.target.value]) },
        h('option', { value: '' }, `+ ${tr('Compare')} · ${ids.length}/6`),
        remaining.map(id => h('option', { key: id, value: id }, rowLabel(id, name(id))))),
        button('Reset', () => store.compare(), locked || !state.view.compareIds)),
      h('small', null, tr(ids.length >= 6 && remaining.length ? 'CompareFull' : 'CompareHint')),
      h('div', { className: 'dswh-scroll dswh-compare', tabIndex: 0, role: 'region', 'aria-label': tr('Compare') }, h('table', null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, tr('Editor')), ids.map((id, i) =>
          h('th', { scope: 'col', key: id, title: rowLabel(id, name(id)) },
            h('div', { className: 'dswh-line' }, h('span', { style: { color: color(i) }, 'aria-hidden': true }, '●'), id,
            i === 0 ? h('small', null, tr('Selected')) : h('button', { type: 'button', disabled: locked, 'aria-label': `${tr('RemoveCompare')} ${rowLabel(id, name(id))}`,
              onClick: () => store.compare(ids.filter(item => item !== id)) }, '×')), h('div', { className: 'dswh-truncate' }, name(id)))))),
        h('tbody', null, fields.map(f => h('tr', { key: f.key }, h('th', { scope: 'row' }, f.label),
          ids.map(id => h('td', { key: id, 'data-type': f.type }, value(result.rows[result.rowIds.indexOf(id)][f.key])))))))))
  }

  function Chart({ node, state, name, store, locked }) {
    const { result, scene } = state
    const { level, series } = result
    const points = series.flatMap(line => line.points.map(point => point.value).filter(Number.isFinite))
    const low = Math.min(...points), high = Math.max(...points)
    const scale = Math.max(1, Math.abs(high), Math.abs(low))
    const x = n => 8 + ((n - node.min) / (node.max - node.min)) * 364
    const y = n => high === low ? 58 : 108 - (n / scale - low / scale) / (high / scale - low / scale) * 100
    const change = n => store.interact({ source: node.id, event: 'level', value: n })
    const field = scene.fields.find(f => f.key === node.key)
    return h(React.Fragment, null,
      h('div', { className: 'dswh-line' }, h('strong', null, `${tr('Level')} ${level}`),
        h('span', null, node.min), h('input', { type: 'range', min: node.min, max: node.max, step: 1, value: level,
          disabled: locked, 'aria-label': tr('Level'), onChange: e => change(Number(e.target.value)) }), h('span', null, node.max)),
      !!points.length && h('small', null, `${field.label} · ${tr('Range')} ${low} — ${high}`),
      !points.length ? h('p', null, tr(result.filter && !result.rows.length ? 'NoMatch' : 'None')) : h('svg', { className: 'dswh-plot', viewBox: '0 0 380 116',
        role: 'img', 'aria-label': `${field.label} · ${low} — ${high} · ${tr('Level')} ${level}` },
      [8, 58, 108].map(n => h('line', { key: n, x1: 8, y1: n, x2: 372, y2: n, stroke: 'var(--dsw-alias-border-l1)' })),
      h('line', { x1: x(level), x2: x(level), y1: 4, y2: 112, stroke: 'currentColor', opacity: 0.4, strokeDasharray: '2 3' }),
      series.map((line, i) => {
        let gap = true, d = ''
        for (const point of line.points) {
          if (point.value === null) { gap = true; continue }
          d += `${gap ? 'M' : 'L'}${x(point.level)},${y(point.value)}`
          gap = false
        }
        const current = line.points[level - node.min]?.value
        return h('g', { key: line.rowId, stroke: color(i), fill: 'none' },
          h('path', { d, strokeWidth: i ? 1.5 : 2.5, strokeDasharray: dashes[i], vectorEffect: 'non-scaling-stroke' }),
          Number.isFinite(current) && h('circle', { cx: x(level), cy: y(current), r: 3.2, fill: 'var(--dsw-alias-bg-base)', strokeWidth: 2 }))
      })),
      h('div', { className: 'dswh-legend' }, series.map((line, i) => h('div', { key: line.rowId },
        h('svg', { width: 32, height: 8, 'aria-hidden': true }, h('line', { x1: 0, x2: 32, y1: 4, y2: 4,
          stroke: color(i), strokeWidth: i ? 1.5 : 2.5, strokeDasharray: dashes[i] })),
        h('span', null, !i && `${tr('Selected')} · `, rowLabel(line.rowId, name(line.rowId))),
        h('b', null, value(line.points[level - node.min]?.value))))))
  }

  function Proposal({ store, state, ticket, locked }) {
    const close = e => {
      const block = e.currentTarget.closest('.dswh-block')
      const source = block?.querySelector('[data-whale-trigger], input[type=range], [aria-pressed=true]')
        ?? block?.querySelector('input[type=search]')
      store.dismiss(ticket)
      source?.focus()
    }
    return h('div', { className: 'dswh-review' },
      ticket.loading ? h('progress', { 'aria-label': tr('Run') }) : ticket.error ? h('p', { role: 'alert' }, ticket.error)
        : h('output', null, value(ticket.output)),
      ticket.actions?.map((action, i) => {
        const field = state.scene.fields.find(f => f.key === action.key)
        const actionName = tr({ edit: 'Edit', filter: 'Filter', select: 'Select', level: 'Level' }[action.type])
        const target = field ? `${field.label} · ${value(state.result.selected?.[field.key])} → ` : ''
        return h('div', { key: i, className: 'dswh-line' },
          h('small', null, [tr('Proposal'), actionName, ticket.selectedId, `v${ticket.revision}`].filter(Boolean).join(' · ')),
          h('strong', null, target, value(action.value)),
          button(action.type === 'edit' ? 'ApplySave' : 'Apply', () => store.confirm(ticket, i), locked, 'primary'))
      }), button('Dismiss', close))
  }

  function Editor({ node, state, store, name }) {
    if (!state.result.selected) return h('p', null, tr(state.result.filter ? 'NoMatch' : 'None'))
    const owned = state.draft?.source === node.id && !stale(state.draft, state.scene)
    const draft = owned ? state.draft : begin('Edit', state, node)
    const disabled = !!state.busy || !state.ready || state.unknown || (!!state.draft && !owned)
    const save = () => {
      try { void store.write(command(draft, state, tr)) }
      catch (error) { store.feedback(error.message || tr('Check')) }
    }
    return h(React.Fragment, null,
      h('small', { 'data-whale-inline': owned || undefined }, `${tr('Selected')} · ${rowLabel(draft.rowId, name(draft.rowId))}`),
      h(Inputs, { draft, set: changes => store.draft({ ...draft, ...changes }), disabled }),
      h('div', { className: 'dswh-line' }, button('Save', save, disabled || !owned, 'primary'),
        owned && h(Cancel, { store, draft, disabled: !!state.busy })))
  }

  function Block({ node, ...props }) {
    const { state, store, locked } = props
    const { scene, result, proposal } = state
    const title = node.title ?? tr(label(node))
    if (node.children) return h('div', { className: `dswh-${node.type}`, 'data-whale-node': node.id,
      style: { '--columns': node.columns } }, node.title && h('h3', null, node.title),
    node.children.map(child => h(Block, { ...props, node: child, key: child.id })))
    const fields = node.keys?.map(key => scene.fields.find(f => f.key === key)) ?? scene.fields
    const child = { ...props, fields, node }
    let content
    switch (node.type) {
      case 'table': case 'list': content = h(Picker, child); break
      case 'editor': content = h(Editor, child); break
      case 'curve': content = h(Chart, child); break
      case 'compare': content = h(Compare, child); break
      case 'metrics': content = scene.metrics.length === 0 ? h('small', null, tr('NoMetrics')) :
        h(React.Fragment, null,
          h('small', null, `${tr('Visible')} · ${result.rows.length}/${scene.rowCount} ${tr('Rows')}`,
            result.level != null && ` · ${tr('Level')} ${result.level}`),
          h('dl', { className: 'dswh-metrics' }, scene.metrics.map((metric, i) => h('div', { key: i },
            h('dt', null, metric.label), h('dd', null, value(result.metrics[i])))))); break
      case 'custom': content = h(React.Fragment, null, h('small', null, tr('RunHint')),
        button('Run', () => store.interact({ source: node.id, event: 'run' }), locked, undefined, { 'data-whale-trigger': '' })); break
    }
    return h('section', { className: 'dswh-block', 'data-whale-node': node.id, 'aria-label': title },
      h('h3', null, title), content, proposal?.source === node.id && h(Proposal, { ...props, ticket: proposal }))
  }

  const creation = ['NewScene', 'Reuse', 'Example']
  const lockedFor = state => !!state.busy || !state.ready || !!state.draft || state.unknown
  function start(store, opening, kind) {
    const state = store.snapshot()
    if (lockedFor(state)) return
    opening.current = true
    store.draft(begin(kind, state))
  }

  function SceneControls({ store, state, opening, collapsed, setFolded, createRef, noteLabel, onNewNote, dedicated }) {
    const { scenes, scene, busy } = state
    const locked = lockedFor(state)
    const current = scenes.some(s => s.id === scene?.id) ? scene.id : ''
    return h(React.Fragment, null,
      collapsed && h('button', { type: 'button', className: 'dswh-expand', title: tr('ExpandScene'),
        'aria-label': tr('ExpandScene'), onClick: () => setFolded(null) },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 4h18v16H3zM9 4v16M13 9l3 3-3 3' })), h('span', null, tr('ExpandScene'))),
      h('select', { className: 'dswh-switch', value: dedicated ? '@writing' : current,
        title: dedicated ? tr('Writing') : current ? `${scene.title} · ${current} · v${scene.revision}` : tr('Scenes'),
        disabled: !!busy || !!state.draft || state.unknown || (!scenes.length && !state.novelSource),
        'aria-label': tr('Scenes'), onChange: e => {
          if (state.novelSource) {
            const writing = e.target.value === '@writing'
            store.showManuscript(writing)
            setFolded(null)
            if (writing || e.target.value === '@ordinary') return
          }
          if (e.target.value && e.target.value !== current) {
            setFolded(null)
            void store.refresh({ id: e.target.value })
          }
        } },
      state.novelSource && h('option', { value: '@writing' }, tr('Writing')),
      dedicated && !scenes.length && h('option', { value: '@ordinary' }, tr('OtherScenes')),
      !current && !dedicated && h('option', { value: '', disabled: true }, tr('Scenes')),
      scenes.map(s => h('option', { key: s.id, value: s.id }, state.novelSource && s.id === 'NovelDesk'
        ? tr('Index') : `${s.title} · ${s.id} · v${s.revision} · ${s.rowCount} ${tr('Rows')}`))),
      h('button', { type: 'button', title: tr('Refresh'), 'aria-label': tr('Refresh'), disabled: !!busy,
        onClick: () => store.refresh({ force: true }) },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M20 5v6h-6M20 11a8.2 8.2 0 1 0-1.9 6.3' }))),
      h('select', { className: 'dswh-create', ref: createRef, title: tr(dedicated ? 'NewSceneOrNote' : 'New'),
        'aria-label': tr(dedicated ? 'NewSceneOrNote' : 'New'), value: '',
        onChange: e => {
          const kind = e.target.value
          if (kind === 'NewNote') return onNewNote()
          if (locked || !creation.includes(kind)) return
          if (dedicated) store.showManuscript(false)
          setFolded(null)
          start(store, opening, kind)
        } },
      h('option', { value: '', disabled: true }, `+ ${tr('New')}`),
      [creation[0], 'NewNote', ...creation.slice(1)].map(key => h('option', {
        key, value: key, disabled: key !== 'NewNote' && locked,
      }, key === 'NewNote' ? noteLabel : tr(key)))))
  }

  function Feedback({ store, state }) {
    const { busy, ready, error, notice, unknown, manual } = state
    const request = React.useRef(null)
    if (!busy && !error && !notice && !unknown && ready) return null
    const operation = tr(busy === 'read' ? 'Loading' : 'Saving')
    return h('div', { className: 'dswh-scenes dswh-status' },
      busy && h('progress', { className: 'dswh-progress', 'aria-label': operation }),
      h('div', { className: 'dswh-feedback' },
        busy && h('small', { 'aria-live': 'polite' }, operation),
        !ready && !busy && h('div', { className: 'dswh-line' }, h('small', null, tr('Readonly'), ' · ', tr('ReadFailed')),
          button('Retry', () => store.refresh({ force: true }))),
        unknown && h('div', { className: 'dswh-line' }, h('p', { role: 'alert' }, tr('Unknown')),
          button('Reviewed', store.acknowledge, !ready || !!busy)),
        error && h('p', { role: 'alert' }, error),
        manual && h('div', { className: 'dswh-line dswh-manual' },
          h('textarea', { ref: request, readOnly: true, rows: 2, 'aria-label': tr('Ask'), value: manual }),
          button('SelectText', () => { request.current.focus(); request.current.select() }),
          button('Close', () => store.feedback())),
        notice && h('p', { role: 'status' }, notice)))
  }

  function Panel({ store, ask, state, opening, foldable, setFolded }) {
    const { scene, ready, draft, result } = state
    const locked = lockedFor(state)
    const area = React.useRef(null)
    const returnTo = React.useRef(null)
    const hadDraft = React.useRef(false)
    const defaultKey = scene?.fields.find(f => f.type === 'text')?.key ?? scene?.fields[0].key
    const rows = React.useMemo(() => new Map(result?.rowIds.map((id, i) => [id, result.rows[i]])), [result])
    const name = (id, key = defaultKey) => String(rows.get(id)?.[key] ?? '') || id
    const open = kind => {
      returnTo.current = area.current?.ownerDocument.activeElement
      start(store, opening, kind)
    }
    const conflict = stale(draft, scene)
    const showForm = draft && (!draft.source || conflict)
    React.useLayoutEffect(() => {
      if (draft) {
        if (!hadDraft.current && draft.source) returnTo.current = area.current?.querySelector(inlineControl)
        hadDraft.current = true
        return
      }
      if (!hadDraft.current || state.busy) return
      hadDraft.current = false
      const target = returnTo.current
      returnTo.current = null
      const doc = area.current?.ownerDocument
      if (!doc || doc.activeElement !== doc.body) return
      if (target?.isConnected && !target.disabled && area.current.contains(target)) target.focus()
      else area.current.querySelector('h2')?.focus()
    }, [!!draft, state.busy])
    React.useLayoutEffect(() => { if (area.current) area.current.scrollTop = 0 }, [scene?.id])
    React.useLayoutEffect(() => {
      if (!showForm) return
      const form = area.current?.querySelector('.dswh-form')
      const active = form?.ownerDocument.activeElement
      // Never move focus from the document editor on polling or a conflict.
      const requested = opening.current
      opening.current = false
      if (!requested && !form?.contains(active) && !(conflict && active === form?.ownerDocument.body)) return
      const target = form?.querySelector(formMode(state).focus) ?? form?.querySelector('h3')
      target?.focus()
    }, [!!showForm, draft?.kind, conflict])
    return h('div', { className: 'dswh-main' },
        h('div', { className: 'dswh-stage', ref: area },
          showForm && h(Form, { store, state }),
          !scene && ready && !draft && h('section', { className: 'dswh-empty' },
            h('h2', { tabIndex: -1 }, tr('Empty')), h('p', null, tr(emptyHelp(state.tool)[0])),
            h('div', { className: 'dswh-line dswh-start' }, creation.map(key => button(key, () => open(key), locked,
              key === 'NewScene' ? 'primary' : undefined, { key }))),
            emptyHelp(state.tool).slice(1).map(key => h('p', { key }, tr(key))), h('p', null, tr('StartFiles'))),
          scene && h(React.Fragment, null,
            h('div', { className: 'dswh-line dswh-title' }, h('h2', { tabIndex: -1 }, scene.title),
              h('small', { 'aria-live': 'polite', 'aria-atomic': true }, `${scene.id} · v${scene.revision} · ${scene.rowCount} ${tr('Rows')}`,
                result.filter && ` · ${tr('Visible')} ${result.rows.length}`, result.selectedId && ` · ${tr('Selected')} ${result.selectedId}`),
              foldable && button('CollapseScene', () => setFolded(scene.id), locked, 'dswh-collapse')),
            h('div', { className: 'dswh-line dswh-actions', hidden: !!draft },
              button('Add', () => open('Add'), locked), button('Edit', () => open('Edit'), locked || !result.selected),
              button('Import', () => open('Import'), locked), button('Undo', () => open('Undo'), locked || !scene.canUndo),
              button('Export', () => open('Export'), locked),
              button('Ask', () => ask(assistantText(scene, result, tr)), locked || !state.tool, 'primary', { title: tr('AskHint') })),
            draft ? h('div', { className: 'dswh-line dswh-draft' }, h('small', null, tr(draft.kind),
              !['Undo', 'Export'].includes(draft.kind) && ` · ${tr('Draft')}`),
            button('ReturnDraft', () => area.current?.querySelector(showForm ? '.dswh-form h3' : inlineControl)?.focus(), !!state.busy))
              : h('small', null, tr(state.tool ? 'AskHint' : 'NoTool')),
            result.filter && h('div', { className: 'dswh-line dswh-summary' },
              h('small', null, `${tr('Filter')} · ${result.filter}`), button('Clear', store.clearFilter, locked)),
            scene.rowCount === 0 && !draft && h('p', { className: 'dswh-zero' }, tr('EmptyRows')),
            h(Block, { key: scene.id, node: scene.layout, store, state, name, locked, open }),
            scene.fields.some(f => f.type === 'formula') && h('details', null,
              h('summary', null, tr('Computed')), scene.fields.filter(f => f.type === 'formula').map(field =>
                h('p', { key: field.key }, `${field.label} = `, h('code', null, field.expression)))))))
  }
  return { Panel, SceneControls, Feedback }
}
