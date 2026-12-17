import { chatWidth, compact, createLink, framePresentation, loadSplit, mainSession, maxChat, measuredWidth, minChat, offerDraft, saveSplit, vacant } from './bridge.mjs'
import { createWorkspace } from './workspace.mjs'
import { createPanel } from './panel.mjs'
import { translator } from './locale.mjs'
import { css } from './styles.mjs'
import { createModeSwitch, modeSwitchCss } from '../switch/index.mjs'
import { createProgress } from '../progress/index.mjs'
import { conversationCss } from '../theme/styles.mjs'
import { focusCss } from '../side/index.mjs'

// Chat cards are present in both modes. Only the active studio may own layout.
export const frameStyles = (visual, show) => [css, visual.css, conversationCss, show ? focusCss : ''].join('\n')

export const slots = [
  ['conversation.hero.frame', 'whale-frame', -100],
  ['conversation.input.dock', 'whale-bridge', -100],
  ['conversation.session.header.utilities', 'whale-toggle', -52],
  ['conversation.hero.options', 'whale-hero', -52],
]

// Only a deliberate fold of this particular scene survives a quiet revision.
// A draft, pending confirmation, failed read, or the last document closing
// cancels that fold. Never write the choice to a session or a preference.
export function canFold(state, docs) {
  return !!(docs && state.scene && state.ready && !state.draft && !state.proposal && !state.unknown)
}

// One tree for all widths. The presence of an editor never changes the
// identity of the scene, and scene revisions never key the document side.
export function createSurface(React, tr, visual, workspace) {
  const h = React.createElement
  const { Panel, SceneControls, Feedback } = createPanel(React, tr)
  return function surface({ sessionId, store, state, docs, ask, opening, folded, setFolded, onExternal }, ...actions) {
    const foldable = canFold(state, docs)
    const collapsed = foldable && folded === state.scene.id
    const scene = !collapsed && !!(state.scene || state.draft || !docs)
    const panel = { store, state, opening, foldable, collapsed, setFolded }
    return h(React.Fragment, null,
      h(visual.Header, { t: tr, sceneTools: h(SceneControls, panel), fileTools: h(workspace.Tools, { sessionId }) }, ...actions),
      h(workspace.Tray, { sessionId, onExternal }),
      h(Feedback, panel),
      h('div', { className: 'dswh-canvas', 'data-paired': scene && docs ? '' : undefined },
        h('div', { className: 'dswh-scene dswh-scenes', hidden: !scene }, h(Panel, { ...panel, ask })),
        h('div', { className: 'dswh-docs', hidden: !docs }, h(workspace.View, { sessionId, active: true }))))
  }
}

export function installWorkbench(ctx, { React, run, t, visual, workspace, companion }) {
  const { createElement: h, useState, useRef, useLayoutEffect, useEffect, useSyncExternalStore } = React
  const FrameContext = React.createContext(null)
  const tr = translator(t)
  const ModeSwitch = createModeSwitch(React, tr)
  const Progress = createProgress(React, t)
  const surface = createSurface(React, tr, visual, workspace)
  const generation = ctx.connection.generation
  const sessions = new Map()
  const link = createLink({
    generation: () => generation.getSnapshot(),
    available: () => run.available?.() !== false,
    stop: id => { sessions.get(id)?.stop(); workspace.session(id)?.stop() },
  })
  const useLink = () => useSyncExternalStore(link.subscribe, link.snapshot)
  const useLocale = () => useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot())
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

  function Entry({ sessionId: id, hero, useChat, useDocumentPortal }) {
    useLocale()
    const Portal = useDocumentPortal()
    const alert = companion.useNotice()
    const [open, setOpen] = useState(false)
    const frame = React.useContext(FrameContext)
    const token = useRecord()
    const button = useRef(null)
    useLayoutEffect(() => { link.put(token, { kind: 'entry', frame, id, hero, button, setOpen }) }, [token, frame, id, hero])
    const { active, binding, lost, renderFailed, inserted } = useLink()
    const ready = binding?.entry.token === token
    const selected = active && ready && binding.id === id
    useLayoutEffect(() => { setOpen(false) }, [selected, id, binding?.generation])
    if (!ready && (hero || binding)) return null
    const notice = !ready ? lost ? tr('Lost') : tr('Missing')
      : renderFailed ? tr('RenderFailed') : lost ? tr('CheckAgain') : inserted ? tr('Inserted') : ''
    return h(React.Fragment, null,
      h('style', null, modeSwitchCss),
      h(ModeSwitch, { hero, selected, ready, button, alert, notice, lost, renderFailed, inserted,
        sessionId: id, generation: binding?.generation, onToggle: () => link.toggle(token) }),
      open && selected && h(Portal, null, h(companion.Panel, { key: id, sessionId: id, useChat, close: () => setOpen(false) })))
  }

  // A minimap failure should remove only the minimap; a studio failure closes
  // the studio. Native children must not sit inside either error boundary.
  class Guard extends React.Component {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch() { if (this.props.studio) link.close('render') }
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

  function Studio({ binding, size, split, setSplit, root, hidden }) {
    useLocale()
    const { id } = binding
    const [store] = useState(() => {
      if (!sessions.has(id)) sessions.set(id, createWorkspace({ sessionId: id, run, tr,
        alive: () => link.current()?.id === id, lost: () => link.close(true) }))
      return sessions.get(id)
    })
    const state = useSyncExternalStore(store.subscribe, store.snapshot)
    const docs = workspace.useOpen(id)
    const opening = useRef(false)
    const [folded, setFolded] = useState(null)
    useLayoutEffect(() => {
      if (folded && (!canFold(state, docs) || state.scene.id !== folded)) setFolded(null)
    }, [folded, state, docs])
    const small = compact(size)
    const width = chatWidth(size, split.width)
    const update = values => setSplit(last => ({ ...last, ...values }))
    // One scene lease per mount, independent of document visibility or edits.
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
      h('section', { className: 'dswh-work dh-studio', tabIndex: -1, 'aria-label': tr('StudioEntry'),
        style: { flexBasis: hidden ? '100%' : `calc(100% - ${width + 8}px)` } },
      surface({ sessionId: id, store, state, docs, ask, opening, folded, setFolded,
        onExternal: () => { if (link.current()?.id === id) link.close() } },
        h(companion.Action, { onClick: () => {
          if (link.current()?.entry.token === binding.entry.token) binding.entry.setOpen(true)
        } }),
        !small && h('button', { type: 'button', 'aria-expanded': !hidden,
          onClick: () => update({ folded: !split.folded }) }, tr(hidden ? 'Expand' : 'Fold')),
        binding.entry.hero && h('button', { type: 'button', className: 'dswh-back', onClick: () => back() }, tr('Back')))),
      !hidden && h(Gutter, { size, width, resize: value => update({ width: chatWidth(size, value) }) }))
  }

  function Frame({ children, hero }) {
    const token = useRecord()
    const root = useRef(null)
    const native = useRef(null)
    const [size, setSize] = React.useReducer(measuredWidth, 0)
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
    const snapshot = useLink()
    const { binding } = snapshot
    const { show, hidden, progressId } = framePresentation(snapshot, token, hero, size, split)
    const entered = useRef(false)
    useLayoutEffect(() => {
      const opening = show && !entered.current
      entered.current = show
      if (!show) return
      const node = root.current
      const work = node.querySelector('.dswh-work')
      const focus = node.ownerDocument.activeElement
      if (!work || work.contains(focus) || (!binding.entry.hero && binding.entry.button.current === focus)) return
      if (opening || (hidden && (focus === node.ownerDocument.body || native.current?.contains(focus)))) work.focus({ preventScroll: true })
    }, [show, hidden])
    // Preserve the native scroll body and input through every studio update.
    return h(FrameContext.Provider, { value: token },
      h('div', { ref: root, className: 'dswh-frame', 'data-dswh-active': show ? '' : undefined,
        style: { display: 'contents' } },
      h('style', null, frameStyles(visual, show)),
      show && h(Guard, { key: `studio:${binding.id}`, studio: true }, h(Studio, { binding, size, split, setSplit, root, hidden })),
      h('div', { key: 'native', className: 'dswh-original', ref: native, 'aria-hidden': hidden || undefined,
        style: { display: hidden ? 'none' : 'contents' } }, children),
      progressId && h(Guard, { key: `map:${progressId}` },
        h(Progress, { sessionId: progressId, root, native, useLocale, studio: show }))))
  }

  const components = [Frame, Bridge, props => h(Entry, { ...props, hero: false }), props => h(Entry, { ...props, hero: true })]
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
  return { dispose, hasUnsaved: () => [...sessions.values()].some(store => store.dirty()) }
}
