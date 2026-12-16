import { chatWidth, compact, createLink, loadSplit, mainSession, maxChat, minChat, offerDraft, saveSplit, vacant } from './bridge.mjs'
import { createWorkspace } from './workspace.mjs'
import { createPanel } from './panel.mjs'
import { translator } from './locale.mjs'
import { css } from './styles.mjs'

export const slots = [
  ['conversation.hero.frame', 'whale-frame', -100],
  ['conversation.input.dock', 'whale-bridge', -100],
  ['conversation.session.header.utilities', 'whale-toggle', -52],
  ['conversation.hero.options', 'whale-hero', -52],
]

export function installWorkbench(ctx, { React, run, t }) {
  const { createElement: h, useState, useRef, useLayoutEffect, useEffect, useSyncExternalStore } = React
  const FrameContext = React.createContext(null)
  const tr = translator(t)
  const Panel = createPanel(React, tr)
  const generation = ctx.connection.generation
  const sessions = new Map()
  const link = createLink({
    generation: () => generation.getSnapshot(),
    available: () => run.available?.() !== false,
    stop: id => sessions.get(id)?.stop(),
  })
  const useLink = () => useSyncExternalStore(link.subscribe, link.snapshot)
  function useMainEntry(sessionId, hero) {
    const frame = React.useContext(FrameContext)
    const { binding } = useLink()
    return !!binding && binding.id === sessionId && binding.entry.hero === hero && binding.entry.frame === frame
  }
  function useRecord() {
    const [token] = useState(() => Symbol())
    useLayoutEffect(() => () => link.remove(token), [token])
    return token
  }

  function Bridge(props) {
    const frame = React.useContext(FrameContext)
    const token = useRecord()
    const { sessionId: id, inputActions: actions, session } = props
    const revision = vacant(props.input) ? props.input.draftRev : null
    const mainId = props.useSessions(mainSession)
    const panel = props.usePanelInfo(s => s.activePanelId)
    const retained = props.useSessionRetainInfo(id, s => s?.retainedBy?.mainView > 0)
    const status = props.useSessionStatus(s => s.get(id))
    useLayoutEffect(() => {
      // Keep no references to draft content, attachment identifiers or queued messages.
      const input = revision === null ? null : { draft: '', phase: 'plain', draftRev: revision, attachmentIds: [], occurrences: [] }
      link.put(token, { kind: 'bridge', frame, id, actions, input, mainId, panel, retained, status,
        ownerId: session?.sessionId, open: session?.openState })
    }, [frame, token, id, actions, revision, mainId, panel, retained, status, session?.sessionId, session?.openState])
    return null
  }

  function Entry({ sessionId: id, hero }) {
    const frame = React.useContext(FrameContext)
    const token = useRecord()
    const button = useRef(null)
    useLayoutEffect(() => { link.put(token, { kind: 'entry', frame, id, hero, button }) }, [token, frame, id, hero])
    const { active, binding, lost, inserted } = useLink()
    const ready = binding?.entry.token === token
    if (hero && (!frame || !ready)) return null
    const title = lost ? tr('Lost') : !ready ? tr('Missing') : inserted ? tr('Inserted') : active ? tr('Back') : tr('Open')
    return h('button', { type: 'button', className: 'dswh-toggle', ref: button, title, disabled: !ready,
      'data-whale-open': ready && active, 'aria-label': active && ready ? tr('Back') : tr('Open'),
      onClick: () => link.toggle(token) },
    h('svg', { 'aria-hidden': true, width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.7 },
    h('path', { d: 'M3 12c1-5 8-6 12-2 2 2 3 1 4 0-1-2-1-4 0-6 1 2 2 3 4 3-1 2-2 3-3 3 0 5-4 9-10 9-4 0-7-2-7-7Z M3 13c2 1 4 1 6 0 M8 5 7 3 M11 5l1-2' }),
    h('circle', { cx: 8, cy: 10.6, r: 0.7 })),
    h('span', null, ready && active ? tr('Chat') : tr('Whale')), lost && h('span', { role: 'status' }, tr('Retry')),
    ready && inserted && h('span', { role: 'status', 'aria-label': tr('Inserted') }, tr('DraftReady')))
  }

  // Isolate our work area only. Native children must not sit inside our error boundary.
  class Guard extends React.Component {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch() { link.close(true) }
    render() { return this.state.failed ? null : this.props.children }
  }

  function Gutter({ size, width, resize }) {
    const drag = useRef(null)
    const finish = () => { drag.current = null }
    return h('div', { className: 'dswh-gutter', role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
      'aria-label': tr('Resize'), 'aria-valuemin': minChat, 'aria-valuemax': maxChat(size), 'aria-valuenow': width,
      title: tr('Resize'), onDoubleClick: () => resize(384),
      onKeyDown: e => {
        const next = { ArrowRight: width - 20, ArrowLeft: width + 20, Home: minChat, End: maxChat(size) }[e.key]
        if (next == null) return
        e.preventDefault(); resize(next)
      },
      onPointerDown: e => {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, right: e.clientX + width }
      },
      onPointerMove: e => { if (drag.current?.id === e.pointerId) resize(drag.current.right - e.clientX) },
      onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish,
    })
  }

  function Workspace({ binding, size, split, setSplit, root }) {
    const { id } = binding
    const [store] = useState(() => {
      if (!sessions.has(id)) sessions.set(id, createWorkspace({ sessionId: id, run, tr,
        alive: () => link.current()?.id === id, lost: () => link.close(true) }))
      return sessions.get(id)
    })
    const small = compact(size)
    const hidden = small || split.folded
    const width = chatWidth(size, split.width)
    const update = values => setSplit(last => ({ ...last, ...values }))
    useLayoutEffect(() => {
      const node = root.current
      const win = node.ownerDocument.defaultView
      const poll = () => { if (!node.ownerDocument.hidden) void store.refresh({ quiet: true }) }
      void store.start()
      const interval = win.setInterval(poll, 4500)
      win.addEventListener('focus', poll)
      node.ownerDocument.addEventListener('visibilitychange', poll)
      return () => {
        win.clearInterval(interval)
        win.removeEventListener('focus', poll)
        node.ownerDocument.removeEventListener('visibilitychange', poll)
        store.stop()
      }
    }, [store, root])
    function back(inserted = false) {
      const button = binding.entry.button.current
      link.close(false, inserted === true)
      queueMicrotask(() => { if (button?.isConnected) button.focus({ preventScroll: true }) })
    }
    function ask(text) {
      if (offerDraft(link.current, binding, text)) {
        store.feedback('', tr('Inserted'))
        if (small) back(true)
        else update({ folded: false })
      } else store.feedback(tr('Merge'), '', text)
    }
    return h(React.Fragment, null,
      h('section', { className: 'dswh-work', tabIndex: -1, 'aria-label': tr('Whale'),
        style: { flexBasis: hidden ? '100%' : `calc(100% - ${width + 8}px)` } },
      h(Panel, { store, ask, back, small, hidden, fold: () => update({ folded: !split.folded }) })),
      !hidden && h(Gutter, { size, width, resize: value => update({ width: chatWidth(size, value) }) }))
  }

  function Frame({ children, hero }) {
    const token = useRecord()
    const root = useRef(null)
    const native = useRef(null)
    const [size, setSize] = useState(0)
    const [split, setSplit] = useState(loadSplit)
    const initial = useRef(split)
    useEffect(() => { if (initial.current !== split) saveSplit(split) }, [split])
    useLayoutEffect(() => {
      const node = root.current
      const body = node.closest('[data-conversation-content]')
      const win = node.ownerDocument.defaultView
      if (!body || !win?.ResizeObserver || !win.MutationObserver || !win.CSS?.supports('selector(:has(*))')) return
      const main = () => body.dataset.conversationVariant === 'main'
      const valid = id => {
        if (!node.isConnected || !main() || body.dataset.conversationSession !== id || !native.current) return false
        const scroll = native.current.querySelector('[data-conversation-scroll]')
        return !!scroll && scroll.closest('[data-conversation-content]') === body
      }
      function measure() {
        setSize(body.clientWidth)
        link.put(token, { kind: 'frame', main: main(), valid, hero })
      }
      const resize = new win.ResizeObserver(() => setSize(body.clientWidth))
      const observe = new win.MutationObserver(measure)
      resize.observe(body)
      observe.observe(body, { attributes: true, attributeFilter: ['data-conversation-session', 'data-conversation-variant'] })
      measure()
      return () => { resize.disconnect(); observe.disconnect() }
    }, [token, hero])
    const { binding, active } = useLink()
    const show = active && binding?.frame.token === token && size > 0
    const hidden = show && (compact(size) || split.folded)
    const entered = useRef(false)
    useLayoutEffect(() => {
      const opening = show && !entered.current
      entered.current = show
      if (!show) return
      const node = root.current
      const work = node.querySelector('.dswh-work')
      const focus = node.ownerDocument.activeElement
      if (!work || work.contains(focus)) return
      if (opening || (hidden && (focus === node.ownerDocument.body || native.current?.contains(focus)))) work.focus({ preventScroll: true })
    }, [show, hidden])
    // Keep this position and key independent of every mode, including the blank home.
    return h(FrameContext.Provider, { value: token },
      h('div', { ref: root, className: 'dswh-frame', 'data-dswh-active': show ? '' : undefined,
        style: { display: 'contents' } },
      h('style', null, css),
      show && h(Guard, { key: `whale:${binding.id}` }, h(Workspace, { binding, size, split, setSplit, root })),
      h('div', { key: 'native', className: 'dswh-original', ref: native, 'aria-hidden': hidden || undefined,
        style: { display: hidden ? 'none' : 'contents' } }, children)))
  }

  const components = [Frame, Bridge, props => h(Entry, { sessionId: props.sessionId, hero: false }),
    props => h(Entry, { sessionId: props.sessionId, hero: true })]
  const releases = [generation.subscribe(link.notify), run.subscribe?.(link.notify)]
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    link.dispose()
    for (const store of sessions.values()) store.stop()
    sessions.clear()
    for (const release of releases.reverse()) {
      if (typeof release === 'function') release()
      else release?.dispose?.()
    }
  }
  try {
    slots.forEach(([name, suffix, order], index) => {
      releases.push(ctx.slots.inject(name, () => ctx.slots.register({ name, id: `dshome-plugin.${suffix}`, order }, components[index])))
    })
    ctx.effect(() => dispose)
  } catch (error) { dispose(); throw error }
  return { dispose, useMainEntry, hasUnsaved: () => [...sessions.values()].some(store => store.dirty()) }
}
