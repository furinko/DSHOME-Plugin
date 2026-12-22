import { chatWidth, compact, createLink, framePresentation, loadSplit, mainSession, maxChat, measuredWidth, minChat, offerDraft, saveSplit, vacant } from './bridge.mjs'
import { createWorkspace } from './workspace.mjs'
import { createPanel } from './panel.mjs'
import { translator } from './locale.mjs'
import { css } from './styles.mjs'
import { createModeSwitch } from '../switch/index.mjs'
import { createProgress } from '../progress/index.mjs'
import { connect as connectMerge } from './merge/index.mjs'
import { conversationCss } from '../theme/styles.mjs'
import { focusCss } from '../side/index.mjs'

// Chat cards are present in both modes. Only the active studio may own layout.
export const frameStyles = (visual, show) => [css, visual.css, conversationCss, show ? focusCss : ''].join('\n')

export const slots = [
  ['conversation.hero.frame', 'whale-frame', -100],
  ['conversation.input.dock', 'whale-bridge', -100],
  ['conversation.session.header.utilities', 'whale-entry', -52],
  ['conversation.hero.options', 'whale-hero', -52],
  ['sidebar.session.action', 'whale-switch', 0],
]

// Only a deliberate fold of this particular scene survives a quiet revision.
// A draft, pending confirmation, failed read, or the last document closing
// cancels that fold. Never write the choice to a session or a preference.
export function canFold(state, docs) {
  return !!(docs && state.scene && state.ready && !state.draft && !state.proposal && !state.unknown)
}

// The canvas width excludes the assistant and its separator. On a resize keep
// the pane that owns focus, then any unfinished scene work. No persisted mode.
export function paneSize(width, previous, focused, pending) {
  const narrow = compact(width)
  if (previous?.narrow === narrow) return previous
  const single = previous?.mode === 'both' ? null : previous?.mode
  return { narrow, mode: narrow ? focused || single || (pending ? 'scene' : 'docs') : 'both' }
}

export function paneAction(view, target, reveal = false) {
  // Launching a file or choosing a scene need not destroy an existing split.
  if (view.mode === target || (reveal && view.mode === 'both') || (view.narrow && target === 'both')) return view
  return { ...view, mode: reveal && !view.narrow ? 'both' : target }
}

// The saved view tracks normal width. A temporary assistant can narrow it
// without changing either the saved split or the user's last pane choice.
export function studioLayout(size, split, assist, view, pending) {
  const normal = chatWidth(size, split.width)
  const width = assist ? chatWidth(size, Math.max(480, split.width)) : normal
  const canvasWidth = compact(size) || split.folded ? size : size - normal - 8
  const shownView = assist && !compact(size) && compact(size - width - 8) && view?.mode === 'both'
    ? { narrow: true, mode: pending ? 'scene' : 'docs' } : view
  return { width, canvasWidth, shownView }
}

// Retain the standalone fold contract for surfaces without a pane controller.
// In Studio a single control owns visibility; never offer a second hide button.
export function paneVisibility(state, docs, folded, view) {
  const paired = !!(view && docs && (state.scene || state.draft || writingView(state)))
  const foldable = !paired && canFold(state, docs)
  const collapsed = foldable && folded === state.scene.id
  const scene = paired ? view.mode !== 'docs' : !collapsed && !!(state.scene || state.draft || !docs || writingView(state))
  const files = docs && (!paired || view.mode !== 'scene')
  return { paired, foldable, collapsed, scene, files }
}

export const writingView = state => !!(state.novelSource && !state.ordinary && !state.draft && !state.unknown)

// One tree for all widths. The presence of an editor never changes the
// identity of the scene, and scene revisions never key the document side.
export function createSurface(React, tr, visual, workspace) {
  const h = React.createElement
  const { Panel, SceneControls, Feedback } = createPanel(React, tr)
  return function surface({ sessionId, store, state, docs, ask, opening, folded, setFolded, createRef, view, setView, dedicated }, ...actions) {
    const { paired, foldable, collapsed, scene, files } = paneVisibility(state, docs, folded, view)
    const reveal = target => setView(last => paneAction(last, target, true))
    const onReveal = view && (() => reveal('docs'))
    const panel = { store, state, opening, foldable, collapsed, createRef, dedicated: !!dedicated,
      noteLabel: workspace.noteLabel(),
      onNewNote: () => { onReveal?.(); workspace.session(sessionId)?.newNote() },
      setFolded: view ? () => reveal('scene') : setFolded }
    const paneTools = paired && h('div', { className: 'dh-studio-panes', role: 'group', 'aria-label': tr('PaneLayout') },
      ['scene', 'both', 'docs'].map(mode => {
        if (view.narrow && mode === 'both') return null
        const pending = mode === 'scene' && !!(state.draft || state.proposal || state.unknown)
        const label = tr({ scene: 'PaneScene', both: 'PaneBoth', docs: 'PaneDocs' }[mode])
        return h('button', { type: 'button', key: mode, 'aria-pressed': mode === view.mode,
          'data-pending': pending || undefined, title: pending ? tr('PanePending') : label,
          'aria-label': pending ? `${label} · ${tr('PanePending')}` : label,
          onClick: () => setView(last => paneAction(last, mode)) }, label)
      }))
    return h(React.Fragment, null,
      h(visual.Header, { t: tr, paneTools, sceneTools: h(SceneControls, panel),
        fileTools: h(workspace.Tools, { sessionId, onReveal, createRef }) }, ...actions),
      h(workspace.Tray, { sessionId }),
      h(Feedback, panel),
      h('div', { className: 'dswh-canvas', 'data-paired': scene && files ? '' : undefined },
        h('div', { className: dedicated ? 'dswh-scene' : 'dswh-scene dswh-scenes', hidden: !scene }, dedicated || h(Panel, { ...panel, ask })),
        h('div', { className: 'dswh-docs', hidden: !files }, h(workspace.View, { sessionId, active: true }))))
  }
}

export function installWorkbench(ctx, { React, run, t, visual, workspace, companion, NovelDesk }) {
  const { createElement: h, useState, useRef, useLayoutEffect, useSyncExternalStore } = React
  const sheets = [frameStyles(visual, false), frameStyles(visual, true)]
  let preference = loadSplit()
  const splitListeners = new Set()
  function subscribeSplit(fn) { splitListeners.add(fn); return () => splitListeners.delete(fn) }
  function setSplit(update) {
    preference = update(preference)
    saveSplit(preference)
    for (const fn of splitListeners) fn()
  }
  const FrameContext = React.createContext(null)
  const tr = translator(t)
  const ModeSwitch = createModeSwitch(React, tr)
  const Progress = createProgress(React, t)
  const surface = createSurface(React, tr, visual, workspace)
  const generation = ctx.connection.generation
  const statuses = ctx.uiSession?.sessionStatus
  const sessions = new Map()
  const panes = new WeakMap()
  const link = createLink({
    generation: () => generation.getSnapshot(),
    available: () => run.available?.() !== false,
    owns: run.owns,
    scope: run.scope,
    session: ctx.sessions?.binding && (id => ctx.sessions.binding(id)?.session),
    status: statuses && (id => statuses.getSnapshot().get(id)),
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
        ownerId: session?.sessionId, open: session?.openState, removed: session?.removed })
    }, [frame, token, id, actions, revision, mainId, panel, retained, status, session?.sessionId, session?.openState, session?.removed])
    return null
  }

  // Keep the session-scoped carrier and its portal even when navigation is
  // collapsed. If access omits the entire New Session row, the current
  // session's existing carrier alone hosts the same switch instead.
  const button = React.createRef()
  function Entry({ sessionId: id, hero, useChat, useDocumentPortal, useRemoteAccess }) {
    const hasRow = useRemoteAccess('session/create')
    const Portal = useDocumentPortal()
    const [open, setOpen] = useState(false)
    const frame = React.useContext(FrameContext)
    const token = useRecord()
    useLayoutEffect(() => { link.put(token, { kind: 'entry', frame, id, hero, setOpen }) }, [token, frame, id, hero])
    const { active, binding } = useLink()
    const selected = active && !!binding && !binding.pending && binding.entry.token === token && binding.id === id
    useLayoutEffect(() => { setOpen(false) }, [selected, id, binding?.lease])
    const fallback = !hasRow && binding?.entry.token === token && binding.id === id
    if (!fallback && !(open && selected)) return null
    return h(React.Fragment, null,
      fallback && h(Control, { inline: true }),
      open && selected && h(Portal, null, h(companion.Panel, { key: id, sessionId: id, useChat, close: () => setOpen(false) })))
  }

  function Mode({ children }) {
    useLocale()
    return children(useSyncExternalStore(link.subscribe, () => link.snapshot().active))
  }

  function Control({ inline }) {
    useLocale()
    const alert = companion.useNotice()
    const snapshot = useLink()
    const { active, binding, lost, renderFailed, inserted } = snapshot
    const notice = active ? '' : !binding ? lost ? tr('Lost') : tr('Missing')
      : renderFailed ? tr('RenderFailed') : lost ? tr('CheckAgain') : inserted ? tr('Inserted') : ''
    return h(ModeSwitch, { inline, selected: active, ready: active || !!binding, button, alert, notice, lost, renderFailed, inserted,
      onToggle: () => binding ? link.toggle(binding.entry.token, binding) : link.leave(snapshot) })
  }

  // The brand is itself a New Session button. Use a separate, sibling seat
  // so even a disabled switch is never inside that button's event path.
  // The action slot is a supported HOC extension point: in wide mode our own
  // wrapper is one grid item — native New Session keeps the flexible first
  // column untouched and the single 104x38 toggle button sits beside it in
  // column 2 (8px gap, same 38px top/bottom). The status region is a sibling
  // grid item on row 2 only while it has text. The collapsed rail (wide=false)
  // renders only the native children; no host CSS/DOM is changed.
  function SessionAction({ wide, children }) {
    return wide ? h('div', { className: 'dh-mode-session' }, children, h(Control)) : children
  }

  // A minimap failure should remove only the minimap; a studio failure closes
  // the studio. Native children must not sit inside either error boundary.
  class Guard extends React.Component {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch() { if (this.props.studio) link.close('render', false, this.props.studio) }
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

  function Studio({ binding, size, split, setSplit, root, hidden, assist, solo }) {
    useLocale()
    const { id } = binding
    const [store] = useState(() => {
      if (!sessions.has(id)) sessions.set(id, createWorkspace({ sessionId: id, run, tr,
        alive: () => link.current()?.id === id, lost: lease => {
          const current = link.current()
          if (current?.id === id && current.lease === lease) link.close(true, false, current)
        } }))
      return sessions.get(id)
    })
    const state = useSyncExternalStore(store.subscribe, store.snapshot)
    const docs = workspace.useOpen(id)
    const opening = useRef(false)
    const createRef = useRef(null)
    const small = compact(size)
    const pending = !!(state.draft || state.proposal || state.unknown)
    const [view, setView] = useState(() => paneSize(studioLayout(size, split).canvasWidth, panes.get(store), null, pending))
    const { width, canvasWidth, shownView } = studioLayout(size, split, assist, view, pending)
    useLayoutEffect(() => { panes.set(store, view) }, [store, view])
    useLayoutEffect(() => {
      if (assist || compact(canvasWidth) === view.narrow) return
      // Read before hiding either pane. Never move the caret on resize or poll.
      const active = root.current.querySelector(':scope > .dh-studio .dswh-canvas > :focus-within')
      const focused = active && (active.classList.contains('dswh-docs') ? 'docs' : 'scene')
      setView(last => paneSize(canvasWidth, last, focused, pending))
    }, [canvasWidth, view.narrow, pending, root, assist])
    const update = values => {
      if (link.current(binding)?.pending === false) setSplit(last => ({ ...last, ...values }))
    }
    // One scene lease per mount, independent of document visibility or edits.
    useLayoutEffect(() => {
      const node = root.current
      const win = node.ownerDocument.defaultView
      const poll = () => { if (!node.ownerDocument.hidden && link.current()?.pending === false) void store.refresh({ quiet: true }) }
      void store.start(binding.lease)
      const interval = win.setInterval(poll, 4500)
      win.addEventListener('focus', poll)
      node.ownerDocument.addEventListener('visibilitychange', poll)
      return () => {
        win.clearInterval(interval)
        win.removeEventListener('focus', poll)
        node.ownerDocument.removeEventListener('visibilitychange', poll)
        store.stop()
      }
    }, [store, root, binding.lease])
    function back(inserted = false) {
      if (!link.current(binding)) return
      const trigger = button.current
      link.close(false, inserted === true, binding)
      const after = link.snapshot().binding?.lease
      queueMicrotask(() => { if (trigger?.isConnected && link.snapshot().binding?.lease === after) trigger.focus({ preventScroll: true }) })
    }
    function ask(text) {
      if (link.current(binding)?.pending !== false) return
      if (offerDraft(link.current, binding, text)) {
        store.feedback('', tr('Inserted'))
        if (small) back(true)
        else update({ folded: false })
      } else if (link.current(binding)?.pending === false) store.feedback(tr('Merge'), '', text)
    }
    const source = state.novelSource
    const invoke = React.useCallback(request => link.current(binding)?.pending === false
      ? store.invoke(binding.lease, source, request)
      : Promise.resolve({ ok: false, code: 'STALE', error: tr('ReadFailed') }), [binding.lease, store, source])
    const fillDraft = async text => {
      const current = store.snapshot()
      if (source !== current.novelSource || !writingView(current) || !offerDraft(link.current, binding, text)) return false
      if (small) back(true)
      else update({ folded: false })
      return true
    }
    const dedicated = NovelDesk && writingView(state) && h(NovelDesk, { key: source, sessionId: id,
      ...store.manuscript(source), call: invoke, active: !assist && state.ready, lang: tr('ViewLanguage'), fillDraft })
    // A later studio gesture supersedes a pending handoff. Capture runs before
    // the initiating click creates its ticket; native focus changes do not count.
    const stay = workspace.session(id)?.cancelAutoLeave
    const bar = assist && h('div', { className: 'dswh-assist-bar' }, h('span', { role: 'status' }, tr('Assist')),
      h('button', { type: 'button', onClick: () => back() }, tr('ExitDesk')))
    return h(React.Fragment, null,
      solo && bar,
      h('section', { className: 'dswh-work dh-studio', tabIndex: -1, 'aria-label': tr('StudioEntry'),
        onPointerDownCapture: stay, onKeyDownCapture: stay,
        style: { display: solo ? 'none' : undefined, flexBasis: hidden ? '100%' : `calc(100% - ${width + 8}px)` } },
      !solo && bar,
      h('div', { style: { display: 'contents' }, inert: !!assist },
      surface({ sessionId: id, store, state, docs, ask, opening, createRef, view: shownView, setView, dedicated },
        h(companion.Action, { onClick: () => {
          if (link.current(binding)?.pending === false) binding.entry.setOpen(true)
        } }),
        !assist && !small && h('button', { type: 'button', className: 'dh-assistant-toggle', 'aria-expanded': !hidden,
          title: tr(hidden ? 'Expand' : 'Fold'), onClick: () => update({ folded: !split.folded }) },
          h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true,
            stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
            h('rect', { x: 2, y: 3, width: 16, height: 14, rx: 2 }),
            h('path', { d: hidden ? 'M12 3v14M9 7.5 6.5 10 9 12.5' : 'M12 3v14M6 7.5 8.5 10 6 12.5' })),
          h('span', null, tr(hidden ? 'Expand' : 'Fold'))),
        !assist && h('button', { type: 'button', className: 'dswh-back', onClick: () => back() }, tr('Back'))))),
      !hidden && !assist && h(Gutter, { size, width, resize: value => update({ width: chatWidth(size, value) }) }))
  }

  // No session store, editor, drafts, old transcript or minimap in this branch.
  function Transfer({ snapshot, view, split }) {
    useLocale()
    const { size, hidden, assist, solo } = view
    const { width } = studioLayout(size, split, assist)
    const back = h('button', { type: 'button', className: 'dswh-back', onClick: () => link.leave(snapshot) }, tr('Back'))
    return h(React.Fragment, null,
      solo && h('div', { className: 'dswh-assist-bar' }, h('span', { role: 'status' }, tr('Assist')), back),
      h('section', { className: 'dswh-work dh-studio', 'aria-label': tr('StudioEntry'),
        style: { display: solo ? 'none' : undefined, flexBasis: hidden ? '100%' : `calc(100% - ${width + 8}px)` } },
        !solo && h(visual.Header, { t: tr, sceneTools: h('span', { className: 'dswh-transfer-title' }, tr('StudioEntry')) }, back),
        h('div', { className: 'dswh-canvas dswh-transfer', role: 'status' }, assist ? tr('Assist') : snapshot.slow ? tr('Switching') : null)),
      !hidden && !assist && h('div', { className: 'dswh-gutter', inert: true }),
      !hidden && !assist && h('div', { 'aria-hidden': true, style: { flex: '1 1 0' } }))
  }

  function Frame({ children, hero, usePanelInfo }) {
    const token = useRecord()
    const locale = useLocale()
    const parent = React.useContext(FrameContext)
    const conversation = usePanelInfo(s => s.activePanelId === null)
    const [{ main: mainFrame, size }, setFrame] = useState({ main: true, size: 0 })
    const root = useRef(null)
    const native = useRef(null)
    const width = useRef(0)
    const split = useSyncExternalStore(subscribeSplit, () => preference)
    useLayoutEffect(() => {
      const node = root.current
      const body = node.closest('[data-conversation-content]')
      const win = node.ownerDocument.defaultView
      if (!body || !win?.ResizeObserver || !win.MutationObserver || !win.CSS?.supports('selector(:has(*))')) {
        setFrame({ main: false, size: 0 }); return
      }
      const main = () => body.dataset.conversationVariant === 'main'
      const valid = id => {
        if (!node.isConnected || !main() || body.dataset.conversationSession !== id || !native.current) return false
        const scroll = native.current.querySelector('[data-conversation-scroll]')
        return !!scroll && scroll.closest('[data-conversation-content]') === body
      }
      function measure(raw) {
        const size = measuredWidth(width.current, raw ?? body.clientWidth)
        if (raw != null && size === width.current) return
        width.current = size
        const measurement = { main: main(), size }
        setFrame(measurement)
        link.put(token, { kind: 'frame', ...measurement, valid, hero })
      }
      const resize = new win.ResizeObserver(([entry]) => measure(Math.round(entry.contentRect.width)))
      const observe = new win.MutationObserver(() => measure())
      resize.observe(body)
      observe.observe(body, { attributes: true, attributeFilter: ['data-conversation-session', 'data-conversation-variant'] })
      measure()
      return () => { resize.disconnect(); observe.disconnect() }
    }, [token, hero])
    // Native process-row merge lives only inside this Frame's own subtree and
    // is fully restored by the returned disposer on unmount, reflow or locale
    // change. The locale snapshot is a dependency so labels follow zh/en.
    useLayoutEffect(() => {
      const node = root.current, host = native.current
      if (!node || !host) return
      return connectMerge({ root: node, native: host, t, locale })
    }, [root, native, t, locale])
    const snapshot = useLink()
    const { binding } = snapshot
    const view = framePresentation(snapshot, token, hero, size, split, conversation && !parent && mainFrame)
    const { show, hidden, progressId, assist, solo, transition } = view
    const hideNative = hidden || (transition && !assist)
    const entered = useRef(false)
    useLayoutEffect(() => {
      const opening = show && !entered.current
      entered.current = show && !transition
      if (!show || assist || transition) return
      const node = root.current
      const work = node.querySelector('.dswh-work')
      const focus = node.ownerDocument.activeElement
      if (!work || work.contains(focus) || button.current === focus || button.current?.parentElement?.contains(focus)) return
      if ((opening && focus === node.ownerDocument.body) || (hidden && native.current?.contains(focus))) work.focus({ preventScroll: true })
    }, [show, hidden, assist, transition])
    // Preserve the native scroll body and input through every studio update.
    return h(FrameContext.Provider, { value: token },
      h('div', { ref: root, className: 'dswh-frame', 'data-dswh-active': show ? '' : undefined,
        style: { display: 'contents' } },
      h('style', null, sheets[show ? 1 : 0]),
      transition ? h(Transfer, { snapshot, view, split }) : show && h(Guard, { key: `studio:${binding.id}:${binding.lease}`, studio: binding },
        h(Studio, { binding, size, split, setSplit, root, hidden, assist, solo })),
      h('div', { key: 'native', className: 'dswh-original', ref: native, 'aria-hidden': hideNative || undefined,
        style: { display: hideNative ? 'none' : 'contents' } }, children),
      progressId && h(Guard, { key: `map:${progressId}` },
        h(Progress, { sessionId: progressId, root, native, useLocale, studio: show }))))
  }

  const components = [Frame, Bridge, props => h(Entry, { ...props, hero: false }), props => h(Entry, { ...props, hero: true }), SessionAction]
  const releases = [generation.subscribe(link.notify), run.subscribe?.(link.notify)]
  // A native request may precede the dock that normally watches this status.
  if (statuses && run.scope) releases.push(statuses.subscribe(() => {
    const { active, binding, pendingFrame } = link.snapshot()
    if (active && !binding && !!statuses.getSnapshot().get(run.scope())?.pendingInteraction !== !!pendingFrame) link.notify()
  }))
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
  return { Mode, dispose, hasUnsaved: () => [...sessions.values()].some(store => store.dirty()) }
}
