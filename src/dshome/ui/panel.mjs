import { begin, command, createForms, assistantText, formMode, stale } from './forms.mjs'

const value = cell => cell == null ? '—' : String(cell)
const color = i => `var(--dsw-alias-${['brand-primary', 'state-success-primary', 'state-warn-primary',
  'label-primary', 'state-error-primary', 'state-idle-primary'][i]})`
const label = node => node.type === 'list' ? 'Entry' : node.type[0].toUpperCase() + node.type.slice(1)
const pageSize = 24
export const emptyHelp = tool => tool === true ? ['Guide', 'DemoNote'] : ['Manual', 'NoTool', 'DemoNote']

export function createPanel(React, tr) {
  const h = React.createElement
  const button = (key, onClick, disabled = false, cls, props = {}) => h('button', {
    type: 'button', className: cls, disabled: !!disabled, onClick, ...props,
  }, tr(key))
  const { Form, Inputs } = createForms(React, tr, button)

  function Picker({ node, state, store, fields, locked, name }) {
    const { result } = state
    const [page, setPage] = React.useState(0)
    const pages = Math.max(1, Math.ceil(result.rows.length / pageSize))
    const index = Math.min(pages - 1, page)
    const ids = result.rowIds.slice(index * pageSize, (index + 1) * pageSize)
    const select = id => store.interact({ source: node.id, event: 'select', value: id })
    const filter = text => { setPage(0); void store.interact({ source: node.id, event: 'filter', value: text }) }
    const pick = id => h('button', { type: 'button', key: id, 'aria-pressed': result.selectedId === id,
      disabled: locked, title: `${tr('Select')} · ${id}`, onClick: () => select(id) }, name(id, node.labelKey))
    return h(React.Fragment, null,
      h('div', { className: 'dswh-line' }, h('input', { type: 'search', 'aria-label': tr('Filter'), maxLength: 128,
        disabled: locked, value: result.filter, placeholder: tr('Filter'), onChange: e => filter(e.target.value) }),
      result.filter && button('Clear', () => filter(''), locked), h('small', null, `${result.rows.length} ${tr('Rows')}`)),
      ids.length === 0 ? h('p', null, tr(result.filter ? 'NoMatch' : 'None')) : node.type === 'list'
        ? h('div', { className: 'dswh-line dswh-picks' }, ids.map(pick))
        : h('div', { className: 'dswh-scroll', tabIndex: 0 }, h('table', null,
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, tr('Select')),
            fields.map(f => h('th', { key: f.key, scope: 'col', title: f.expression ?? f.key }, f.label)))),
          h('tbody', null, ids.map((id, i) => h('tr', { key: id, 'data-selected': id === result.selectedId },
            h('td', null, pick(id)), fields.map(field => h('td', { key: field.key,
              title: field.type === 'formula' ? `${tr('Computed')} · ${field.expression}` : undefined },
            value(result.rows[index * pageSize + i][field.key])))))))),
      pages > 1 && h('div', { className: 'dswh-line' }, button('Previous', () => setPage(index - 1), index === 0),
        h('small', null, `${index + 1} / ${pages}`), button('Next', () => setPage(index + 1), index === pages - 1)))
  }

  function Compare({ fields, state, store, name, locked }) {
    const { result } = state
    const ids = result.compareIds
    const remaining = result.rowIds.filter(id => !ids.includes(id))
    return h(React.Fragment, null,
      h('div', { className: 'dswh-line' },
        h('select', { 'aria-label': tr('Compare'), disabled: locked || ids.length >= 6 || !remaining.length,
          value: '', onChange: e => store.compare([...ids, e.target.value]) },
        h('option', { value: '' }, `+ ${tr('Compare')} · ${ids.length}/6`),
        remaining.map(id => h('option', { key: id, value: id }, `${name(id)} · ${id}`))),
        button('Reset', () => store.compare(), locked || !state.view.compareIds)),
      h('div', { className: 'dswh-scroll', tabIndex: 0 }, h('table', null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, tr('Editor')), ids.map((id, i) =>
          h('th', { scope: 'col', key: id }, h('span', { style: { color: color(i) } }, '● '), name(id),
            i > 0 && h('button', { type: 'button', disabled: locked, 'aria-label': `${tr('RemoveCompare')} ${name(id)}`,
              onClick: () => store.compare(ids.filter(item => item !== id)) }, '×'))))),
        h('tbody', null, fields.map(f => h('tr', { key: f.key }, h('th', { scope: 'row' }, f.label),
          ids.map(id => h('td', { key: id }, value(result.rows[result.rowIds.indexOf(id)][f.key])))))))))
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
      !points.length ? h('p', null, tr('None')) : h('svg', { className: 'dswh-plot', viewBox: '0 0 380 116',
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
          h('path', { d, strokeWidth: i ? 1.5 : 2.5, strokeDasharray: i % 2 ? '5 3' : undefined }),
          Number.isFinite(current) && h('circle', { cx: x(level), cy: y(current), r: 3.2, fill: 'var(--dsw-alias-bg-base)', strokeWidth: 2 }))
      })),
      h('div', { className: 'dswh-line' }, h('small', { title: field.expression }, field.label),
        series.map((line, i) => h('span', { key: line.rowId }, h('span', { style: { color: color(i) } }, '● '),
          `${name(line.rowId)}  `, h('b', null, value(line.points[level - node.min]?.value))))))
  }

  function Proposal({ store, state, ticket, locked }) {
    if (ticket.loading) return h('progress', { 'aria-label': tr('Run') })
    if (ticket.error) return h('p', { role: 'alert' }, ticket.error)
    return h('div', { className: 'dswh-review' }, h('output', null, value(ticket.output)),
      ticket.actions.map((action, i) => {
        const field = state.scene.fields.find(f => f.key === action.key)
        const actionName = tr({ edit: 'Edit', filter: 'Filter', select: 'Select', level: 'Level' }[action.type])
        const target = field ? `${field.label} · ${value(state.result.selected?.[field.key])} → ` : ''
        return h('div', { key: i, className: 'dswh-line' },
          h('small', null, `${tr('Proposal')} · ${actionName} · ${ticket.selectedId ?? ''}`),
          h('strong', null, target, value(action.value)), button('Apply', () => store.confirm(ticket, i), locked, 'primary'))
      }))
  }

  function Editor({ node, state, store, name }) {
    if (!state.result.selected) return h('p', null, tr('None'))
    const owned = state.draft?.source === node.id && !stale(state.draft, state.scene)
    const draft = owned ? state.draft : begin('Edit', state, node)
    const disabled = !!state.busy || !state.ready || state.unknown || (!!state.draft && !owned)
    const save = () => {
      try { void store.write(command(draft, state, tr)) }
      catch (error) { store.feedback(error.message || tr('Check')) }
    }
    return h(React.Fragment, null,
      h('small', null, `${tr('Selected')} · ${name(draft.rowId)} · ${draft.rowId}`),
      h(Inputs, { draft, set: changes => store.draft({ ...draft, ...changes }), disabled }),
      h('div', { className: 'dswh-line' }, button('Save', save, disabled || !owned, 'primary'),
        owned && button('Discard', () => store.draft(null), !!state.busy)))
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
      case 'metrics': content = scene.metrics.length === 0 ? h('small', null, tr('None')) :
        h('dl', { className: 'dswh-metrics' }, scene.metrics.map((metric, i) => h('div', { key: i },
          h('dt', null, metric.label), h('dd', null, value(result.metrics[i]))))); break
      case 'custom': content = button('Run', () => store.interact({ source: node.id, event: 'run' }), locked); break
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

  function SceneControls({ store, state, opening, collapsed, setFolded }) {
    const { scenes, scene, busy } = state
    const locked = lockedFor(state)
    const current = scenes.some(s => s.id === scene?.id) ? scene.id : ''
    return h(React.Fragment, null,
      collapsed && h('button', { type: 'button', className: 'dswh-expand', title: tr('ExpandScene'),
        'aria-label': tr('ExpandScene'), onClick: () => setFolded(null) },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 4h18v16H3zM9 4v16M13 9l3 3-3 3' })), h('span', null, tr('ExpandScene'))),
      h('select', { className: 'dswh-switch', value: current,
        disabled: !!busy || !!state.draft || state.unknown || !scenes.length,
        'aria-label': tr('Scenes'), onChange: e => {
          if (e.target.value && e.target.value !== current) {
            setFolded(null)
            void store.refresh({ id: e.target.value })
          }
        } },
      !current && h('option', { value: '', disabled: true }, tr('Scenes')),
      scenes.map(s => h('option', { key: s.id, value: s.id }, `${s.title} · ${s.id} · v${s.revision}`))),
      h('button', { type: 'button', title: tr('Refresh'), 'aria-label': tr('Refresh'), disabled: !!busy,
        onClick: () => store.refresh({ force: true }) },
      h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M20 5v6h-6M20 11a8.2 8.2 0 1 0-1.9 6.3' }))),
      h('select', { className: 'dswh-create', title: tr('NewScene'), 'aria-label': tr('NewScene'), value: '',
        disabled: locked, onChange: e => { if (creation.includes(e.target.value)) start(store, opening, e.target.value) } },
      h('option', { value: '', disabled: true }, `+ ${tr('New')}`),
      creation.map(key => h('option', { key, value: key }, tr(key)))))
  }

  function Feedback({ store, state }) {
    const { busy, ready, error, notice, unknown, manual } = state
    if (!busy && !error && !notice && !unknown && ready) return null
    return h('div', { className: 'dswh-scenes dswh-status' },
      busy && h('progress', { className: 'dswh-progress', 'aria-label': tr(busy === 'read' ? 'Loading' : 'Save') }),
      (error || notice || unknown || !ready) && h('div', { className: 'dswh-feedback' },
        !ready && h('small', null, tr(busy === 'read' ? 'Loading' : 'Readonly')),
        unknown && h('div', { className: 'dswh-line' }, h('p', { role: 'alert' }, tr('Unknown')),
          button('Reviewed', store.acknowledge, !ready || !!busy)),
        error && h('p', { role: 'alert' }, error),
        manual && h('textarea', { readOnly: true, 'aria-label': tr('Ask'), value: manual }),
        notice && h('p', { role: 'status' }, notice)))
  }

  function Panel({ store, ask, state, opening, foldable, setFolded }) {
    const { scene, ready, draft, result } = state
    const locked = lockedFor(state)
    const area = React.useRef(null)
    const defaultKey = scene?.fields.find(f => f.type === 'text')?.key ?? scene?.fields[0].key
    const rows = React.useMemo(() => new Map(result?.rowIds.map((id, i) => [id, result.rows[i]])), [result])
    const name = (id, key = defaultKey) => String(rows.get(id)?.[key] ?? '') || id
    const open = kind => start(store, opening, kind)
    const conflict = stale(draft, scene)
    const showForm = draft && (!draft.source || conflict)
    React.useLayoutEffect(() => {
      if (!showForm) return
      const form = area.current?.querySelector('.dswh-form')
      const active = form?.ownerDocument.activeElement
      // Never move focus from the document editor on polling or a conflict.
      const requested = opening.current
      opening.current = false
      if (!requested && !form?.contains(active) && !(conflict && active === form?.ownerDocument.body)) return
      form?.querySelector(formMode(state).focus)?.focus()
    }, [!!showForm, draft?.kind, conflict])
    return h('div', { className: 'dswh-main' },
        h('div', { className: 'dswh-stage', ref: area },
          showForm && h(Form, { store, state }),
          !scene && ready && !draft && h('section', { className: 'dswh-empty' },
            h('h2', null, tr('Empty')), h('p', null, tr('StartFiles')),
            h('div', { className: 'dswh-line dswh-start' }, creation.map(key => button(key, () => open(key), locked,
              key === 'NewScene' ? 'primary' : undefined, { key }))),
            emptyHelp(state.tool).map(key => h('p', { key }, tr(key)))),
          scene && h(React.Fragment, null,
            h('div', { className: 'dswh-line dswh-title' }, h('h2', null, scene.title),
              h('small', null, `${scene.id} · v${scene.revision} · ${scene.rowCount} ${tr('Rows')}`),
              foldable && button('CollapseScene', () => setFolded(scene.id), locked, 'dswh-collapse')),
            h('div', { className: 'dswh-line dswh-actions' },
              button('Add', () => open('Add'), locked), button('Edit', () => open('Edit'), locked || !result.selected),
              button('Import', () => open('Import'), locked), button('Undo', () => open('Undo'), locked || !scene.canUndo),
              button('Export', () => open('Export'), locked),
              button('Ask', () => ask(assistantText(scene, result, tr)), locked || !state.tool, 'primary', { title: tr('AskHint') })),
            h('small', null, tr(state.tool ? 'AskHint' : 'NoTool')),
            h(Block, { key: scene.id, node: scene.layout, store, state, name, locked }),
            scene.fields.some(f => f.type === 'formula') && h('details', null,
              h('summary', null, tr('Computed')), scene.fields.filter(f => f.type === 'formula').map(field =>
                h('p', { key: field.key }, `${field.label} = `, h('code', null, field.expression)))))))
  }
  return { Panel, SceneControls, Feedback }
}
