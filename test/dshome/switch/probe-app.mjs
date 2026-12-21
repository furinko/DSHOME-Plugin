// Browser-side harness for the r4 single-button mode-control probe. Bundled by
// esbuild and loaded into a real headless Edge page. It imports the production
// component, theme registration, palette, locale and CSS, renders them with a
// tiny createElement/patch shim (the component uses no hooks/state), and lays
// them into the rc.4 host sidebar DOM structure whose real compiled CSS is
// injected by browser.test.mjs. No product behaviour is reimplemented here:
// the single native button's clicks/keydowns reach the production handlers,
// which call onToggle; the harness only mimics the host's link bookkeeping
// (an accepted toggle flips selected to the requested side and clears any
// insertion receipt, exactly like link.toggle).
import { createModeSwitch } from '../../../src/dshome/switch/index.mjs'
import { installTheme } from '../../../src/dshome/theme/index.mjs'
import { tokens as palette } from '../../../src/dshome/theme/palette.mjs'
import { uiZh, uiEn, translator } from '../../../src/dshome/ui/locale.mjs'

const FRAGMENT = Symbol('fragment')
const SVG_NS = 'http://www.w3.org/2000/svg'
const UNITLESS = new Set(['flex', 'flexGrow', 'flexShrink', 'opacity', 'fontWeight', 'lineHeight', 'zIndex', 'order'])

function createElement(type, props, ...children) {
  const next = { ...(props || {}) }
  if (children.length === 1) next.children = children[0]
  else if (children.length > 1) next.children = children
  return { type, props: next }
}
const React = { createElement, Fragment: FRAGMENT }

const harness = {
  lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, rowKey: null,
  props: { ready: true, selected: false },
  toggleCount: 0, toggleLog: [],
}

const captured = {}
const brandT = (key, fallback) => {
  if (key === 'whaleStudioName') return harness.lang === 'en' ? 'Whale Desk' : '鲸鱼工作台'
  if (key === 'whaleBrand') return 'DSHOME'
  return fallback
}
const themeCtx = {
  theme: { overrideTokens(id, value) { captured.tokens = value; return () => { delete captured.tokens } } },
  slots: {
    register({ name }, component) { captured[name] = component; return () => { delete captured[name] } },
    inject(name, fn) { return fn() },
  },
}
installTheme(themeCtx, {
    React, t: brandT, version: '0.5.0-preview.29',
  Mode({ children }) { return children(harness.props.ready === true && harness.props.selected === true) },
})
const tr = translator(key => (harness.lang === 'en' ? uiEn : uiZh)[key])
const ModeSwitch = createModeSwitch(React, tr)
const buttonRef = { current: null }

// ---- tiny vnode -> DOM patcher (real DOM, real events, stable nodes) ----
const isEvent = key => /^on[A-Z]/.test(key)
const styleKey = key => key.startsWith('--') ? key : key.replace(/[A-Z]/g, m => '-' + m.toLowerCase())
function applyStyle(el, value) {
  if (typeof value === 'string') { el.setAttribute('style', value); return }
  el.removeAttribute('style')
  if (!value || typeof value !== 'object') return
  for (const [key, raw] of Object.entries(value)) {
    if (raw == null) continue
    const text = typeof raw === 'number' && !UNITLESS.has(key) ? `${raw}px` : String(raw)
    el.style.setProperty(styleKey(key), text)
  }
}
function removeAttr(el, key) {
  el.removeAttribute(key === 'className' ? 'class' : key)
}
function setAttr(el, key, value) {
  const name = key === 'className' ? 'class' : key
  if (name.startsWith('aria-') || name.startsWith('data-')) {
    if (value == null) el.removeAttribute(name)
    else el.setAttribute(name, String(value))
    return
  }
  if (value == null || value === false) { el.removeAttribute(name); return }
  if (value === true) { el.setAttribute(name, ''); return }
  el.setAttribute(name, String(value))
}
function updateHandler(el, key, value) {
  const event = key.slice(2).toLowerCase()
  el.__handlers ||= {}
  el.__handlers[event] = typeof value === 'function' ? value : null
  el.__attached ||= new Set()
  if (el.__attached.has(event)) return
  el.__attached.add(event)
  el.addEventListener(event, nativeEvent => {
    const handler = el.__handlers[event]
    if (!handler) return
    const synthetic = new Proxy(nativeEvent, {
      get(target, prop) {
        if (prop === 'nativeEvent') return target
        if (prop === 'currentTarget') return el
        if (prop === 'persist' || prop === 'isPersistent') return () => {}
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    handler(synthetic)
  })
}
function applyProps(el, oldProps, newProps) {
  for (const key of Object.keys(oldProps)) {
    if (key === 'children' || key === 'key') continue
    if (key === 'ref') {
      const prev = oldProps.ref
      if (prev !== newProps.ref) {
        if (prev && typeof prev === 'object' && prev.current === el) prev.current = null
        else if (typeof prev === 'function') prev(null)
      }
      continue
    }
    if (key in newProps) continue
    if (isEvent(key)) { el.__handlers && (el.__handlers[key.slice(2).toLowerCase()] = null) }
    else if (key === 'style') el.removeAttribute('style')
    else removeAttr(el, key)
  }
  for (const [key, value] of Object.entries(newProps)) {
    if (key === 'children' || key === 'key') continue
    if (key === 'ref') {
      if (value && typeof value === 'object') value.current = el
      else if (typeof value === 'function') value(el)
    } else if (key === 'style') applyStyle(el, value)
    else if (isEvent(key)) updateHandler(el, key, value)
    else setAttr(el, key, value)
  }
}
function resolve(vnode) {
  if (vnode == null || vnode === false || vnode === true) return []
  if (typeof vnode === 'string' || typeof vnode === 'number') return [{ kind: 'text', text: String(vnode) }]
  if (Array.isArray(vnode)) return vnode.flatMap(resolve)
  if (typeof vnode.type === 'function') return resolve(vnode.type(vnode.props))
  if (vnode.type === FRAGMENT) return resolve(vnode.props.children)
  return [{ kind: 'el', type: vnode.type, props: vnode.props, children: resolve(vnode.props.children) }]
}
function createDom(node) {
  if (node.kind === 'text') {
    const text = document.createTextNode(node.text)
    node.el = text
    return text
  }
  const el = node.type === 'svg' || node.type === 'path'
    ? document.createElementNS(SVG_NS, node.type) : document.createElement(node.type)
  node.el = el
  applyProps(el, {}, node.props)
  for (const child of node.children) el.appendChild(createDom(child))
  return el
}
function patchNode(oldNode, newNode, parent) {
  if (oldNode.kind !== newNode.kind || (newNode.kind === 'el' && oldNode.type !== newNode.type)) {
    const el = createDom(newNode)
    parent.replaceChild(el, oldNode.el)
    return
  }
  if (newNode.kind === 'text') {
    if (oldNode.el.nodeValue !== newNode.text) oldNode.el.nodeValue = newNode.text
    newNode.el = oldNode.el
    return
  }
  newNode.el = oldNode.el
  applyProps(newNode.el, oldNode.props, newNode.props)
  patchChildren(newNode.el, oldNode.children, newNode.children)
}
function patchChildren(parent, oldChildren, newChildren) {
  const count = Math.max(oldChildren.length, newChildren.length)
  for (let i = 0; i < count; i++) {
    const oldNode = oldChildren[i], newNode = newChildren[i]
    if (!newNode) { if (oldNode && oldNode.el && oldNode.el.parentNode === parent) parent.removeChild(oldNode.el); continue }
    if (!oldNode) { parent.appendChild(createDom(newNode)); continue }
    patchNode(oldNode, newNode, parent)
  }
}
function renderRoot(vnode, container) {
  const next = resolve(vnode)
  if (!container.__nodes) {
    container.replaceChildren()
    for (const node of next) container.appendChild(createDom(node))
    container.__nodes = next
    return
  }
  patchChildren(container, container.__nodes, next)
  container.__nodes = next
}

// ---- host sidebar fixture (rc.4 DOM classes, slots as display:contents) ----
function mountShell() {
  const app = document.getElementById('app')
  app.innerHTML = [
    '<div class="wtg9ga_root wtg9ga_wide" id="sidebar-root">',
      '<div class="wtg9ga_logoRow">',
        '<button type="button" class="wtg9ga_brand wtg9ga_wide" id="host-brand">',
          '<span class="wtg9ga_brandIdentity" aria-hidden="true">',
            '<span class="wtg9ga_brandMark" id="slot-mark"></span>',
            '<span class="wtg9ga_brandName" id="slot-name"></span>',
          '</span>',
        '</button>',
        '<button type="button" class="wtg9ga_iconButton wtg9ga_toggle" id="host-toggle"><svg width="16" height="16" aria-hidden="true"><rect x="3" y="4" width="10" height="8" rx="1" fill="none" stroke="currentColor"/></svg></button>',
      '</div>',
      '<div class="wtg9ga_newSessionRow" id="new-session-row"></div>',
      '<div class="wtg9ga_panelList" id="host-list" aria-hidden="true">',
        '<div class="wtg9ga_wsSession wtg9ga_ws-session"><span class="wtg9ga_ws-name">示例会话 A</span></div>',
        '<div class="wtg9ga_wsSession wtg9ga_ws-session"><span class="wtg9ga_ws-name">示例会话 B</span></div>',
      '</div>',
    '</div>',
  ].join('')
  const native = document.createElement('div')
  native.id = 'native-frame'
  native.innerHTML = [
    '<div class="wtg9ga_root wtg9ga_wide" id="native-root">',
      '<div class="wtg9ga_logoRow">',
        '<button type="button" class="wtg9ga_brand wtg9ga_wide" id="native-brand" aria-label="新会话">',
          '<span class="wtg9ga_brandIdentity" aria-hidden="true">',
            '<span class="wtg9ga_brandMark"><span class="dh-home-mark" style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px"><svg width="24" height="17" aria-hidden="true"><rect width="23" height="17" rx="3" fill="currentColor"/></svg></span></span>',
            '<span class="wtg9ga_brandName"><span style="display:inline-flex;align-items:center;height:24px;font-size:18px;font-weight:600;letter-spacing:0.04em">DSHOME</span></span>',
          '</span>',
        '</button>',
      '</div>',
      '<div class="wtg9ga_newSessionRow"><button type="button" class="wtg9ga_newSession"><span class="wtg9ga_newSessionLabel">新会话</span></button></div>',
    '</div>',
  ].join('')
  document.body.appendChild(native)
}

function applyTheme(theme) {
  document.documentElement.style.colorScheme = theme
  document.documentElement.setAttribute('data-ds-theme-source', theme)
  if (theme === 'dark') document.body.setAttribute('data-ds-dark-theme', '')
  else document.body.removeAttribute('data-ds-dark-theme')
  for (const [name, pair] of Object.entries(palette)) document.body.style.setProperty(name, pair[theme])
}

// Mirrors ui/index.mjs SessionAction + Entry fallback:
// - wide => our own grid wrapper is the single direct grid item of the host
//   .newSessionRow (native New Session in column 1; the single toggle button
//   in column 2; live status on row 2 when non-empty);
// - wide=false (rail) => only the native New Session children, no wrapper,
//   no toggle button and no status;
// - inline fallback => the host has no session/create row, so the Control's
//   Fragment (seat + sr-only status) is mounted standalone without a wrapper
//   and without a native New Session button.
function buildSessionRow() {
  const row = document.getElementById('new-session-row')
  if (!harness.wide) {
    row.innerHTML = '<button type="button" class="wtg9ga_newSession" id="host-new"><span class="wtg9ga_newSessionLabel">新会话</span></button>'
    harness.rowKey = 'rail'
  } else if (harness.inline) {
    row.innerHTML = '<span data-slot="sidebar.session.action" id="slot-control" style="display:contents"></span>'
    harness.rowKey = 'inline'
  } else {
    row.innerHTML = '<div class="dh-mode-session" id="session-wrap"><button type="button" class="wtg9ga_newSession" id="host-new"><span class="wtg9ga_newSessionLabel">新会话</span></button><span data-slot="sidebar.session.action" id="slot-control" style="display:contents"></span></div>'
    harness.rowKey = 'wide'
  }
}

function render() {
  const en = harness.lang === 'en'
  document.documentElement.lang = en ? 'en' : 'zh-CN'
  if (harness.titlebar) document.documentElement.setAttribute('data-windows-titlebar', '')
  else document.documentElement.removeAttribute('data-windows-titlebar')
  document.getElementById('sidebar-root').classList.toggle('wtg9ga_collapsed', !harness.wide)
  applyTheme(harness.theme)
  const rowKey = harness.wide ? (harness.inline ? 'inline' : 'wide') : 'rail'
  if (harness.rowKey !== rowKey) buildSessionRow()
  renderRoot(captured['sidebar.brand.name']({}), document.getElementById('slot-name'))
  renderRoot(captured['sidebar.brand.mark']({ size: 24 }), document.getElementById('slot-mark'))
  document.getElementById('host-brand').setAttribute('aria-label', en ? 'New session' : '新会话')
  const newLabel = document.querySelector('#host-new .wtg9ga_newSessionLabel')
  if (newLabel) newLabel.textContent = en ? 'New session' : '新会话'
  document.getElementById('host-toggle').setAttribute('aria-label', en ? 'Collapse sidebar' : '收起侧栏')
  if (!harness.wide) return
  renderRoot(ModeSwitch({
    ...harness.props, inline: harness.inline, button: buttonRef,
    onToggle(target) {
      harness.toggleCount++
      harness.toggleLog.push(target)
      // The host link.toggle clears any insertion receipt; Control.recompute
      // then drops the Inserted notice, while unrelated alerts/notices stay.
      // Refusal/disabled cases never reach here.
      const ui = harness.lang === 'en' ? uiEn : uiZh
      if (harness.props.inserted && harness.props.notice === ui.whaleInserted) harness.props.notice = ''
      harness.props.selected = target === 'desk'
      harness.props.inserted = false
      render()
    },
  }), document.getElementById('slot-control'))
}

mountShell()
render()

window.__probe = {
  configure(options = {}) {
    if (options.lang) harness.lang = options.lang
    if (options.theme) harness.theme = options.theme
    if ('titlebar' in options) harness.titlebar = !!options.titlebar
    if ('inline' in options) harness.inline = !!options.inline
    if ('wide' in options) harness.wide = !!options.wide
    if (options.props) harness.props = { ready: true, selected: false, ...options.props }
    if (options.reset) { harness.toggleCount = 0; harness.toggleLog = [] }
    render()
    return this.state()
  },
  setProps(partial) {
    harness.props = { ...harness.props, ...partial }
    render()
    return this.state()
  },
  reset() { harness.toggleCount = 0; harness.toggleLog = [] },
  state() { return { props: { ...harness.props }, toggleCount: harness.toggleCount, toggleLog: [...harness.toggleLog], lang: harness.lang, theme: harness.theme, titlebar: harness.titlebar, inline: harness.inline, wide: harness.wide } },
  setWidth(width) {
    document.getElementById('frame').style.width = `${width}px`
    return document.getElementById('frame').getBoundingClientRect().width
  },
  unload() {
    const signature = document.querySelector('#slot-name .dh-home-signature')
    if (signature) signature.remove()
    const row = document.getElementById('new-session-row')
    row.innerHTML = '<button type="button" class="wtg9ga_newSession" id="host-new"><span class="wtg9ga_newSessionLabel">新会话</span></button>'
    harness.rowKey = 'native'
    return {
      signaturePresent: !!document.querySelector('.dh-home-signature'),
      seatPresent: !!document.querySelector('.dh-mode-seat'),
      wrapperPresent: !!document.querySelector('.dh-mode-session'),
      modeCssPresent: [...document.querySelectorAll('style')].some(style => style.textContent.includes('.dh-mode-button')),
      brandCssPresent: [...document.querySelectorAll('style')].some(style => style.textContent.includes('.dh-home-signature')),
    }
  },
  remount() {
    for (const id of ['slot-name', 'slot-mark']) document.getElementById(id).__nodes = null
    harness.wide = true
    harness.inline = false
    harness.rowKey = null
    render()
    return true
  },
}
window.__probeReady = true
