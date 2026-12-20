// Real headless-Edge probe for the r4 "Paper Thumb + Ink Pip" single-button
// mode control in the supported sidebar.session.action HOC wrapper (native
// brand row and native New Session untouched). Playwright 1.56.1 drives
// Microsoft Edge; the page renders the actual production switch, palette,
// locale and theme modules (bundled with esbuild) inside the installed rc.4
// sidebar CSS/DOM structure and reads computed styles, geometry, the AX tree
// and real pointer/keyboard/touch results. This is a browser simulation of the
// host DOM, not a real DSH window, screen reader or Windows HCM theme.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { extractHostUi, hostUiAvailability } from './host-ui.mjs'
import { deriveMode } from '../../../src/dshome/switch/index.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'
import { translator, uiZh, uiEn } from '../../../src/dshome/ui/locale.mjs'
import { zh as entryZh, en as entryEn } from '../../../src/dshome/entry/locale.mjs'

const availability = hostUiAvailability()
const skip = availability.ok ? false : availability.reason
const evidenceDir = process.env.DSHOME_R4_EVIDENCE_DIR || process.env.DSHOME_R3_EVIDENCE_DIR
  || await mkdtemp(join(tmpdir(), 'dshome-r4-toggle-probe-'))
await mkdir(evidenceDir, { recursive: true })

const rgb = value => {
  const match = String(value).match(/rgba?\(([^)]+)\)/)
  assert.ok(match, `not an rgb colour: ${value}`)
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
}
// getComputedStyle may serialise the whale's inline color-mix(...) as color(srgb ...).
const colorKey = value => {
  const text = String(value)
  const m = text.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/)
  if (!m) return text
  const [r, g, b] = [m[1], m[2], m[3]].map(v => Math.round(Number(v) * 255))
  return m[4] === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Number(m[4])})`
}
const luminance = ({ r, g, b }) => {
  const [rr, gg, bb] = [r, g, b].map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb
}
const contrast = (a, b) => {
  const [lo, hi] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => x - y)
  return (hi + 0.05) / (lo + 0.05)
}
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps
const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.01 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.01
const overlapArea = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
const round2 = n => Math.round(n * 100) / 100

// Exact 8-bit sRGB values from specs/dshome-toggle-r4-20261221/tokens.json
// (also asserted against palette.mjs in index.test.mjs).
const EXPECT = {
  light: {
    field: 'rgb(225, 231, 249)', border: 'rgb(112, 130, 166)', thumb: 'rgb(255, 255, 255)', ink: 'rgb(53, 72, 157)', onInk: 'rgb(255, 255, 255)',
    hoverField: 'rgb(215, 221, 243)', hoverBorder: 'rgb(94, 113, 163)', hoverThumb: 'rgb(247, 248, 251)',
    activeField: 'rgb(201, 209, 236)', activeBorder: 'rgb(87, 106, 162)', activeThumb: 'rgb(235, 237, 245)',
    disabledField: 'rgb(233, 237, 244)', disabledBorder: 'rgb(143, 156, 179)', disabledThumb: 'rgb(247, 248, 251)',
    disabledInk: 'rgb(82, 97, 127)', disabledFg: 'rgb(104, 122, 159)', focus: 'rgb(53, 72, 157)',
    sidebar: 'rgb(238, 242, 249)', secondary: 'rgb(74, 90, 120)', whale: 'rgb(70, 97, 226)',
    restShadow: ['rgba(26, 34, 51, 0.12)', '0px 1px 2px'], hoverShadow: ['rgba(26, 34, 51, 0.16)', '0px 1px 3px'],
    ratios: {
      selected: 8.187, unselected: 5.62, borderSidebar: 3.443, borderField: 3.129, focusSidebar: 7.292,
      hoverSelected: 7.709, hoverUnselected: 5.133, hoverBorderField: 3.555,
      activeSelected: 7.003, activeUnselected: 4.567, activeBorderField: 3.464,
      badge: 8.187, statusSidebar: 6.184, disabledSelected: 5.859, disabledUnselected: 3.67,
    },
  },
  dark: {
    field: 'rgb(22, 29, 51)', border: 'rgb(102, 123, 166)', thumb: 'rgb(35, 45, 80)', ink: 'rgb(161, 178, 248)', onInk: 'rgb(19, 26, 41)',
    hoverField: 'rgb(30, 38, 63)', hoverBorder: 'rgb(120, 140, 191)', hoverThumb: 'rgb(40, 50, 87)',
    activeField: 'rgb(41, 50, 79)', activeBorder: 'rgb(127, 146, 200)', activeThumb: 'rgb(48, 58, 97)',
    disabledField: 'rgb(19, 25, 38)', disabledBorder: 'rgb(69, 86, 116)', disabledThumb: 'rgb(28, 36, 53)',
    disabledInk: 'rgb(142, 157, 184)', disabledFg: 'rgb(120, 134, 158)', focus: 'rgb(161, 178, 248)',
    sidebar: 'rgb(12, 17, 28)', secondary: 'rgb(195, 208, 228)', whale: 'rgb(123, 145, 253)',
    restShadow: ['rgba(0, 0, 0, 0.38)', '0px 1px 2px'], hoverShadow: ['rgba(0, 0, 0, 0.46)', '0px 1px 3px'],
    ratios: {
      selected: 6.552, unselected: 10.705, borderSidebar: 4.448, borderField: 3.935, focusSidebar: 9.203,
      hoverSelected: 6.08, hoverUnselected: 9.588, hoverBorderField: 4.488,
      activeSelected: 5.379, activeUnselected: 8.094, activeBorderField: 4.117,
      badge: 8.48, statusSidebar: 12.101, disabledSelected: 5.665, disabledUnselected: 4.773,
    },
  },
}

const READ_HELPER = `
window.__read = function (selector, props) {
  const el = document.querySelector(selector)
  if (!el) return null
  const cs = getComputedStyle(el)
  const colors = new Set(['color', 'backgroundColor', 'borderTopColor', 'outlineColor'])
  const norm = value => {
    if (!value) return value
    const probe = document.createElement('span')
    probe.style.display = 'none'
    probe.style.color = value
    document.body.appendChild(probe)
    const out = getComputedStyle(probe).color
    probe.remove()
    return out
  }
  const out = {}
  for (const prop of props) out[prop] = colors.has(prop) ? norm(cs[prop]) : cs[prop]
  return out
}
window.__pseudo = function (selector, pseudo, props) {
  const el = document.querySelector(selector)
  if (!el) return null
  const cs = getComputedStyle(el, pseudo)
  const out = {}
  for (const prop of props) out[prop] = cs[prop]
  return out
}
window.__rect = function (selector) {
  const el = document.querySelector(selector)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
}
window.__ring = function (selector) {
  const el = document.querySelector(selector)
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const off = parseFloat(cs.outlineOffset), w = parseFloat(cs.outlineWidth)
  const outer = { left: r.left - (off + w), right: r.right + (off + w), top: r.top - (off + w), bottom: r.bottom + (off + w) }
  const hole = { left: r.left - off, right: r.right + off, top: r.top - off, bottom: r.bottom + off }
  const norm = value => {
    const probe = document.createElement('span')
    probe.style.display = 'none'
    probe.style.color = value
    document.body.appendChild(probe)
    const out = getComputedStyle(probe).color
    probe.remove()
    return out
  }
  return { rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }, outer, hole,
    offset: cs.outlineOffset, width: cs.outlineWidth, style: cs.outlineStyle, color: norm(cs.outlineColor),
    shadow: cs.boxShadow, outline: cs.outline, focusVisible: el.matches(':focus-visible') }
}
window.__hit = function (x, y) {
  const el = document.elementFromPoint(x, y)
  if (!el) return { tag: null, cls: '', button: null, label: null, id: null }
  const button = el.closest && el.closest('.dh-mode-button')
  const label = el.closest && el.closest('.dh-mode-label')
  return { tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '', button: button ? button.getAttribute('data-mode') : null,
    label: label ? label.getAttribute('data-mode') : null, id: el.id || null }
}
`

const LONG_ALERT = {
  zh: '鲸鱼连接不可用：工作台读取被中断，已保留原生聊天、未发送输入和附件。请恢复连接后重新打开并核对最新修订；草稿不会自动重试。',
  en: 'Whale is disconnected: the workbench read was interrupted and native chat, unsent input and attachments were kept. Reconnect, reopen and check the latest revision; drafts are not retried automatically.',
}

test('real headless Edge: r4 single-button mode control in the rc.4 sidebar', { skip }, async t => {
  const host = extractHostUi()
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./probe-app.mjs', import.meta.url))],
    bundle: true, format: 'iife', platform: 'browser', write: false, target: ['chrome120'], logLevel: 'silent',
  })
  const bundleCode = bundle.outputFiles[0].text
  const fontsCss = [
    `@font-face{font-family:'Montserrat';font-style:normal;font-weight:400;font-display:swap;src:url(data:font/woff2;base64,${host.fonts.regular}) format('woff2')}`,
    `@font-face{font-family:'Montserrat';font-style:normal;font-weight:500;font-display:swap;src:url(data:font/woff2;base64,${host.fonts.medium}) format('woff2')}`,
  ].join('\n')
  const hostCss = host.sheets
    .filter(sheet => sheet.package.endsWith('dsh-client-ui-sidebar') ? sheet.key.endsWith('SidebarRoot.module.css') : true)
    .map(sheet => `/* ${sheet.key} */\n${sheet.text}`).join('\n')
  const probeCss = `
    html,body{margin:0;padding:0;height:100%;background:#e9eef5;font-family:var(--dsw-font-family);color:var(--dsw-alias-label-primary)}
    html[data-windows-titlebar]{--dsh-windows-titlebar-height:38px}
    html[data-windows-titlebar] #frame, html[data-windows-titlebar] #native-frame{padding-top:var(--dsh-windows-titlebar-height);box-sizing:border-box}
    #frame{position:relative;width:280px;height:900px;overflow:hidden;background:var(--dsw-specific-sidebar-fill)}
    #app{height:100%}
    #frame .wtg9ga_root{height:100%}
    #native-frame{position:absolute;left:440px;top:0;width:280px;height:900px;overflow:hidden;background:var(--dsw-specific-sidebar-fill);box-sizing:border-box}
    #native-frame .wtg9ga_root{height:100%}
  `
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${fontsCss}</style><style>${hostCss}</style><style>${probeCss}</style></head><body><div id="frame"><div id="app"></div></div></body></html>`

  const browser = await chromium.launch({
    headless: true, args: ['--no-sandbox'],
    ...(process.env.DSHOME_R4_BROWSER || process.env.DSHOME_R3_BROWSER ? { executablePath: process.env.DSHOME_R4_BROWSER || process.env.DSHOME_R3_BROWSER }
      : { channel: process.env.DSHOME_R4_BROWSER_CHANNEL || process.env.DSHOME_R3_BROWSER_CHANNEL || 'msedge' }),
  })
  const readings = {
    generatedAt: new Date().toISOString(),
    browser: { version: browser.version(), channel: process.env.DSHOME_R4_BROWSER || process.env.DSHOME_R3_BROWSER || process.env.DSHOME_R4_BROWSER_CHANNEL || process.env.DSHOME_R3_BROWSER_CHANNEL || 'msedge' },
    hostSheets: host.sheets.length, colors: {}, contrast: {}, interactions: {}, geometry: {}, ax: {}, forcedColors: {}, motion: {}, checks: [], screenshots: [], pageErrors: [], consoleProblems: [],
  }
  const check = (condition, message, detail) => {
    const ok = !!condition
    readings.checks.push({ ok, message, ...(detail === undefined ? {} : { detail }) })
    assert.ok(condition, detail === undefined ? message : `${message} :: ${JSON.stringify(detail)}`)
  }
  let page, context, cdp
  try {
    context = await browser.newContext({ viewport: { width: 700, height: 760 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' })
    page = await context.newPage()
    page.on('pageerror', error => readings.pageErrors.push(String(error)))
    page.on('console', message => { if (message.type() === 'error') readings.consoleProblems.push(message.text()) })
    cdp = await context.newCDPSession(page)
    await page.setContent(html, { waitUntil: 'load' })
    await page.addScriptTag({ content: bundleCode })
    await page.waitForFunction(() => window.__probeReady === true)
    await page.addScriptTag({ content: READ_HELPER })
    await page.evaluate(() => document.fonts.ready)
    const configure = options => page.evaluate(o => window.__probe.configure(o), options)
    const setProps = props => page.evaluate(p => window.__probe.setProps(p), props)
    const state = () => page.evaluate(() => window.__probe.state())
    const read = (selector, props) => page.evaluate(([sel, list]) => window.__read(sel, list), [selector, props])
    const pseudo = (selector, which, props) => page.evaluate(([sel, p, list]) => window.__pseudo(sel, p, list), [selector, which, props])
    const rect = selector => page.evaluate(sel => window.__rect(sel), selector)
    const ring = selector => page.evaluate(sel => window.__ring(sel), selector)
    // Let real CSS transitions/animations finish instead of guessing a wall-clock delay.
    const settle = async (ms = 40) => {
      await page.waitForTimeout(ms)
      await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.playState === 'running').map(animation => animation.finished.catch(() => {}))))
    }
    const shot = async (name, selector = '#frame') => {
      const path = join(evidenceDir, `${name}.png`)
      await page.locator(selector).screenshot({ path, animations: 'disabled' })
      readings.screenshots.push(path)
      return path
    }
    const away = async () => { await page.mouse.move(4, 4); await settle(60) }
    const resetPointer = async options => {
      await configure(options)
      await away()
      await settle(120)
    }
    const readButtonSet = async () => ({
      button: await read('.dh-mode-button', ['backgroundColor', 'borderTopColor', 'borderTopWidth', 'borderRadius', 'boxShadow', 'color', 'cursor', 'outlineStyle', 'outlineWidth', 'outlineOffset', 'outlineColor', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'width', 'height', 'transform']),
      thumb: await read('.dh-mode-thumb', ['backgroundColor', 'boxShadow', 'borderRadius', 'transform', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'pointerEvents', 'zIndex', 'left', 'top', 'width', 'height']),
      chat: await read('.dh-mode-label[data-mode="chat"]', ['color', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing', 'pointerEvents', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'display', 'whiteSpace']),
      desk: await read('.dh-mode-label[data-mode="desk"]', ['color', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing', 'pointerEvents', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'display', 'whiteSpace']),
      chatPip: await pseudo('.dh-mode-label[data-mode="chat"]', '::before', ['content', 'width', 'height', 'borderRadius', 'backgroundColor', 'marginRight', 'flexGrow']),
      deskPip: await pseudo('.dh-mode-label[data-mode="desk"]', '::before', ['content', 'width', 'height', 'borderRadius', 'backgroundColor', 'marginRight', 'flexGrow']),
    })
    // Raw getComputedStyle values (no probe-span colour normalisation): needed
    // under forced-colors: active, where piping a system colour through an
    // author "color" declaration would re-map it to ButtonText.
    const readRaw = (selector, props) => page.evaluate(([sel, list]) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); const out = {}; for (const prop of list) out[prop] = cs[prop]; return out }, [selector, props])
    const readRawSet = async () => ({
      button: await readRaw('.dh-mode-button', ['backgroundColor', 'borderTopColor', 'borderTopWidth', 'borderRadius', 'boxShadow', 'color', 'cursor', 'outlineStyle', 'outlineWidth', 'outlineOffset', 'outlineColor', 'width', 'height']),
      thumb: await readRaw('.dh-mode-thumb', ['backgroundColor', 'boxShadow', 'borderRadius', 'transform', 'pointerEvents']),
      labels: await readRaw('.dh-mode-labels', ['pointerEvents', 'display']),
      chat: await readRaw('.dh-mode-label[data-mode="chat"]', ['color', 'fontWeight', 'fontSize', 'lineHeight', 'pointerEvents']),
      desk: await readRaw('.dh-mode-label[data-mode="desk"]', ['color', 'fontWeight', 'fontSize', 'lineHeight', 'pointerEvents']),
      chatPip: await pseudo('.dh-mode-label[data-mode="chat"]', '::before', ['content', 'width', 'height', 'borderRadius', 'backgroundColor', 'marginRight', 'flexGrow']),
      deskPip: await pseudo('.dh-mode-label[data-mode="desk"]', '::before', ['content', 'width', 'height', 'borderRadius', 'backgroundColor', 'marginRight', 'flexGrow']),
    })
    const tabUntilButton = async () => {
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press('Tab')
        if (await page.evaluate(() => document.activeElement?.classList.contains('dh-mode-button'))) return i + 1
      }
      throw new Error('keyboard Tab never reached the single dh-mode-button')
    }

    // ---------- A. DOM semantics, stable name, pressed mapping, descriptions & AX matrix ----------
    const states = [
      ['chat', { ready: true, selected: false }],
      ['desk', { ready: true, selected: true }],
      ['inserted', { ready: true, selected: true, inserted: true }],
      ['alert', { ready: true, selected: false }],
      ['missing', { ready: false, selected: false }],
      ['lost', { ready: false, selected: false, lost: true }],
      ['renderfailed', { ready: false, selected: false, renderFailed: true }],
      ['lost-ready', { ready: true, selected: false, lost: true }],
      ['stale-selected-not-ready', { ready: false, selected: true }],
    ]
    const matrix = []
    let axPassed = 0
    for (const lang of ['zh', 'en']) {
      const ui = lang === 'en' ? uiEn : uiZh
      const entry = lang === 'en' ? entryEn : entryZh
      const words = { Missing: ui.whaleMissing, Lost: ui.whaleLost, RenderFailed: ui.whaleRenderFailed, CheckAgain: ui.whaleCheckAgain, Inserted: ui.whaleInserted, EntryOffline: entry.entryOffline }
      const t = translator(key => (lang === 'en' ? uiEn : uiZh)[key])
      const stableName = lang === 'en' ? 'Mode: Chat / Desk' : '模式：聊天／工作台'
      for (const theme of ['light', 'dark']) for (const [stateName, base] of states) {
        const props = { ready: base.ready, selected: base.selected, inserted: !!base.inserted, lost: !!base.lost, renderFailed: !!base.renderFailed }
        if (stateName === 'inserted') props.notice = words.Inserted
        if (stateName === 'alert') props.alert = words.EntryOffline
        if (stateName === 'missing') props.notice = words.Missing
        if (stateName === 'lost') props.notice = words.Lost
        if (stateName === 'renderfailed') props.notice = words.RenderFailed
        if (stateName === 'lost-ready') props.notice = words.CheckAgain
        if (stateName === 'stale-selected-not-ready') props.notice = words.Missing
        await configure({ lang, theme, titlebar: true, inline: false, wide: true, props, reset: true })
        const model = deriveMode(props, t)
        const dom = await page.evaluate(() => {
          const q = sel => document.querySelector(sel)
          const qa = sel => [...document.querySelectorAll(sel)]
          const seat = q('.dh-mode-seat'), status = q('.dh-mode-status')
          const btn = q('.dh-mode-button'), thumb = q('.dh-mode-thumb'), labels = q('.dh-mode-labels'), badge = q('.dh-mode-badge')
          const [chat, desk] = qa('.dh-mode-label')
          const brand = q('#host-brand'), brandWord = q('.dh-home-word')
          const cs = (el, pseudo) => el ? getComputedStyle(el, pseudo || null) : null
          const packed = el => el ? { tag: el.tagName, cls: el.className, text: el.textContent, hidden: el.getAttribute('aria-hidden'), pe: cs(el).pointerEvents, display: cs(el).display } : null
          return {
            seatButtons: seat ? seat.querySelectorAll('button').length : -1,
            seatChildren: seat ? [...seat.children].map(el => el.tagName + '.' + el.className) : [],
            buttonCount: q('#app').querySelectorAll('button').length,
            forbidden: qa('.dh-mode-option, .dh-mode-control, .dh-mode-pill, [role="group"], [role="switch"], [role="radio"], [role="radiogroup"], [aria-checked], .is-hover, .is-focus').length,
            tabindexModes: qa('.dh-mode-seat [tabindex]').length,
            roleAttr: btn?.getAttribute('role'),
            type: btn?.getAttribute('type'),
            tag: btn?.tagName,
            cls: btn?.className,
            mode: btn?.getAttribute('data-mode'),
            pressed: btn?.getAttribute('aria-pressed'),
            name: btn?.getAttribute('aria-label'),
            desc: btn?.getAttribute('aria-description'),
            title: btn?.title,
            disabled: btn?.disabled,
            dataInline: seat?.getAttribute('data-inline'),
            statusInline: status?.getAttribute('data-inline'),
            statusIsPrevOfNothing: seat?.nextElementSibling === status,
            statusInsideButton: !!(status && btn && btn.contains(status)),
            statusParent: status?.parentElement?.id || status?.parentElement?.className,
            sameParent: !!seat && !!status && seat.parentElement === status.parentElement,
            status: { role: status?.getAttribute('role'), live: status?.getAttribute('aria-live'), atomic: status?.getAttribute('aria-atomic'), text: status?.querySelector('.dh-mode-status-text')?.textContent ?? '', glyph: status?.querySelector('.dh-mode-status-glyph')?.textContent ?? null, glyphHidden: status?.querySelector('.dh-mode-status-glyph')?.getAttribute('aria-hidden') ?? null, glyphCls: status?.querySelector('.dh-mode-status-glyph')?.className ?? null },
            thumb: packed(thumb),
            thumbChildren: thumb ? thumb.children.length : -1,
            labels: packed(labels),
            chat: packed(chat),
            desk: packed(desk),
            badge: packed(badge),
            thumbInButton: !!(thumb && btn && btn.contains(thumb)),
            labelsInButton: !!(labels && btn && btn.contains(labels)),
            badgeInButton: !!(badge && btn && btn.contains(badge)),
            chatInButton: !!(chat && btn && btn.contains(chat)),
            deskInButton: !!(desk && btn && btn.contains(desk)),
            face: brandWord?.querySelector('.dh-home-face:not([aria-hidden="true"])')?.textContent ?? null,
            brandPressed: brand?.getAttribute('aria-pressed'),
            brandTag: brand?.tagName,
            newTag: q('#host-new')?.tagName,
            newLabel: q('#host-new')?.textContent?.trim() ?? null,
            statusVisibleInDOM: status ? [status.getBoundingClientRect().width, status.getBoundingClientRect().height] : null,
          }
        })
        assert.equal(dom.forbidden, 0, `${lang}/${theme}/${stateName}: forbidden old structure present`)
        assert.equal(dom.seatButtons, 1); assert.equal(dom.buttonCount, 4); // host brand, host toggle, native New Session, single mode button
        assert.equal(dom.tabindexModes, 0)
        assert.equal(dom.tag, 'BUTTON'); assert.equal(dom.type, 'button'); assert.equal(dom.roleAttr, null)
        assert.equal(dom.cls, 'dh-mode-button'); assert.equal(dom.mode, model.mode); assert.equal(dom.pressed, String(model.deskActive))
        assert.equal(dom.name, stableName); assert.equal(dom.name, model.name)
        assert.equal(dom.desc, model.desc); assert.equal(dom.title, dom.desc)
        assert.equal(dom.disabled, model.disabled)
        assert.equal(dom.dataInline, null); assert.equal(dom.statusInline, null)
        assert.equal(dom.statusIsPrevOfNothing, true); assert.equal(dom.statusInsideButton, false)
        assert.equal(dom.sameParent, true); assert.equal(dom.statusParent, 'slot-control')
        assert.equal(dom.thumb.tag, 'SPAN'); assert.equal(dom.thumb.cls, 'dh-mode-thumb'); assert.equal(dom.thumb.hidden, 'true'); assert.equal(dom.thumb.pe, 'none'); assert.equal(dom.thumbChildren, 0); assert.equal(dom.thumbInButton, true)
        assert.equal(dom.labels.tag, 'SPAN'); assert.equal(dom.labels.cls, 'dh-mode-labels'); assert.equal(dom.labels.hidden, null); assert.equal(dom.labels.pe, 'none'); assert.equal(dom.labelsInButton, true)
        assert.equal(dom.chat.cls, 'dh-mode-label'); assert.equal(dom.chat.text, model.chatLabel); assert.equal(dom.chat.pe, 'none'); assert.equal(dom.chat.hidden, null); assert.equal(dom.chatInButton, true)
        assert.equal(dom.desk.cls, 'dh-mode-label'); assert.equal(dom.desk.text, model.deskLabel); assert.equal(dom.desk.pe, 'none'); assert.equal(dom.desk.hidden, null); assert.equal(dom.deskInButton, true)
        assert.equal(dom.labels.pe, 'none')
        if (model.badge) { assert.equal(dom.badge.tag, 'SPAN'); assert.equal(dom.badge.cls, 'dh-mode-badge'); assert.equal(dom.badge.hidden, 'true'); assert.equal(dom.badge.pe, 'none'); assert.equal(dom.badge.text, model.badge); assert.equal(dom.badgeInButton, true); assert.ok(['flex', 'inline-flex'].includes(dom.badge.display)) } else assert.equal(dom.badge, null)
        assert.equal(dom.status.role, 'status'); assert.equal(dom.status.live, 'polite'); assert.equal(dom.status.atomic, 'true')
        assert.equal(dom.status.text, model.statusText)
        if (model.statusText) { assert.equal(dom.status.glyph, model.statusGlyph); assert.equal(dom.status.glyphHidden, 'true'); assert.equal(dom.status.glyphCls, 'dh-mode-status-glyph') } else { assert.equal(dom.status.glyph, null); assert.equal(dom.status.text, '') }
        assert.equal(dom.brandPressed, null); assert.equal(dom.brandTag, 'BUTTON'); assert.equal(dom.newTag, 'BUTTON')
        assert.equal(dom.newLabel, lang === 'en' ? 'New session' : '新会话')
        assert.equal(dom.face, model.deskActive ? (lang === 'en' ? 'Whale Desk' : '鲸鱼工作台') : 'DSHOME')

        const { nodes } = await cdp.send('Accessibility.getFullAXTree')
        const live = nodes.filter(node => !node.ignored)
        const prop = (node, name) => node.properties?.find(entry => entry.name === name)?.value?.value
        const forbiddenRoles = live.filter(node => ['group', 'switch', 'radio', 'radiogroup', 'checkbox', 'menuitemcheckbox'].includes(node.role?.value))
        const buttons = live.filter(node => node.role?.value === 'button')
        const ours = buttons.filter(node => node.name?.value === model.name)
        const checkedNodes = live.filter(node => node.properties?.some(entry => entry.name === 'checked'))
        const issues = []
        if (forbiddenRoles.length) issues.push(`forbidden roles ${JSON.stringify(forbiddenRoles.map(n => n.role?.value + ':' + n.name?.value))}`)
        if (checkedNodes.length) issues.push(`checked props on ${checkedNodes.map(n => n.role?.value + ':' + n.name?.value).join(',')}`)
        if (ours.length !== 1) issues.push(`our button count ${ours.length} (name ${JSON.stringify(model.name)})`)
        let buttonAx = null
        if (ours.length === 1) {
          const node = ours[0]
          const pressed = prop(node, 'pressed')
          const disabled = prop(node, 'disabled')
          const desc = node.description?.value ?? prop(node, 'description')
          buttonAx = { name: node.name?.value, pressed: String(pressed), disabled: !!disabled, description: desc }
          if (String(pressed) !== String(model.deskActive)) issues.push(`pressed ${pressed} != ${model.deskActive}`)
          if (!!disabled !== model.disabled) issues.push(`disabled ${disabled} != ${model.disabled}`)
          if (desc !== model.desc) issues.push(`description ${JSON.stringify(desc)} != ${JSON.stringify(model.desc)}`)
        }
        const brandNode = buttons.find(node => node.name?.value === (lang === 'en' ? 'New session' : '新会话') && prop(node, 'pressed') === undefined)
        if (!brandNode) issues.push('no native New session button without pressed')
        const statusVisible = model.statusText ? live.some(node => node.role?.value === 'StaticText' && node.name?.value?.includes(model.statusText)) : true
        if (!statusVisible) issues.push(`status StaticText missing: ${JSON.stringify(model.statusText)}`)
        if (model.badge && live.some(node => node.name?.value === model.badge && node.role?.value === 'StaticText')) issues.push('decorative badge exposed as StaticText')
        if (issues.length) { readings.ax.failures = readings.ax.failures || []; readings.ax.failures.push({ lang, theme, stateName, issues }) } else axPassed++
        matrix.push({ lang, theme, state: stateName, ok: issues.length === 0, issues, mode: model.mode, pressed: [String(model.deskActive), model.chatPressed, model.deskPressed], disabled: model.disabled, name: model.name, desc: model.desc, button: buttonAx, statusText: model.statusText, badge: model.badge, forbiddenRoles: forbiddenRoles.length, checkedProps: checkedNodes.length })
      }
    }
    readings.ax = { combos: matrix.length, passed: axPassed, matrix, failures: readings.ax.failures || [] }
    check(matrix.length === 36 && axPassed === 36, 'AX/DOM matrix: 36 combinations (zh/en x light/dark x 9 states) pass', readings.ax.failures?.slice(0, 3))
    await configure({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
    await settle(80)

    // ---------- B. real pointer: one button, whole block, 14 sample points, 110x44 band ----------
    {
      const btn = await rect('.dh-mode-button'), seat = await rect('.dh-mode-seat'), wrap = await rect('.dh-mode-session')
      const nativeR = await rect('#host-new'), thumb = await rect('.dh-mode-thumb'), chatL = await rect('.dh-mode-label[data-mode="chat"]'), deskL = await rect('.dh-mode-label[data-mode="desk"]'), statusR = await rect('.dh-mode-status')
      readings.geometry.initial = { btn, seat, wrap, nativeR, thumb, chatL, deskL, statusR }
      check(seat.width === 104 && seat.height === 38 && btn.width === 104 && btn.height === 38 && near(seat.left, btn.left) && near(seat.top, btn.top), 'button is the whole 104x38 seat', { seat, btn })
      check(near(nativeR.width, wrap.width - 8 - 104) && near(nativeR.height, 38) && near(nativeR.top, wrap.top) && near(nativeR.right + 8, btn.left) && near(btn.right, wrap.right) && near(btn.top, wrap.top), 'toolbar row: native New Session fills the flexible column, 8px gap, 104x38 toggle right, same top/bottom', { wrap, nativeR, btn })
      check(near(wrap.height, 41), 'empty live status takes no row: wrapper height = 38 + 3 bottom padding = 41', wrap)
      check(statusR.width <= 1 && statusR.height <= 1, 'empty live status is clipped to 1x1 in layout', statusR)
      check(near(thumb.left, btn.left + 4) && near(thumb.top, btn.top + 4) && near(thumb.width, 48) && near(thumb.height, 30), 'chat paper thumb 48x30 at (4,4) inside the 104x38 button', thumb)
      check(near(chatL.left, btn.left + 4) && near(chatL.top, btn.top + 4) && near(chatL.width, 48) && near(chatL.height, 30), 'chat label cell 48x30 at (4,4)', chatL)
      check(near(deskL.left, btn.left + 52) && near(deskL.top, btn.top + 4) && near(deskL.width, 48) && near(deskL.height, 30), 'desk label cell 48x30 at (52,4)', deskL)
      check(near(statusR.left, wrap.left) || statusR.width <= 1, 'empty status does not affect grid tracks', statusR)
      await shot('light-chat-rest')

      const cx = btn.left + btn.width / 2, cy = btn.top + btn.height / 2
      const points = [
        ['selectedLabel.chat', chatL.left + chatL.width / 2, chatL.top + chatL.height / 2],
        ['otherLabel.desk', deskL.left + deskL.width / 2, deskL.top + deskL.height / 2],
        ['thumb.center', thumb.left + thumb.width / 2, thumb.top + thumb.height / 2],
        ['padding.left', btn.left + 2, cy],
        ['padding.right', btn.right - 2, cy],
        ['padding.top', cx, btn.top + 2],
        ['padding.bottom', cx, btn.bottom - 2],
        ['padding.corner', btn.left + 6, btn.top + 6],
        ['band.left', btn.left - 2.5, cy],
        ['band.right', btn.right + 2.5, cy],
        ['band.top', cx, btn.top - 2.5],
        ['band.bottom', cx, btn.bottom + 2.5],
        ['band.left.cornerish', btn.left - 2.5, btn.top + 12],
        ['band.right.cornerish', btn.right + 2.5, btn.top + 12],
      ]
      const elementAt = []
      for (const [name, x, y] of points) elementAt.push({ name, x: +x.toFixed(2), y: +y.toFixed(2), ...(await page.evaluate(([px, py]) => window.__hit(px, py), [x, y])) })
      readings.geometry.pointerElementAt = elementAt
      check(elementAt.every(entry => entry.tag === 'BUTTON' && entry.cls === 'dh-mode-button' && entry.button !== null), 'all 14 sample points resolve to the single native button.dh-mode-button', elementAt.filter(entry => entry.cls !== 'dh-mode-button'))
      const outside = []
      for (const [name, x, y] of [['left4', btn.left - 4, cy], ['right4', btn.right + 4, cy], ['top4', cx, btn.top - 4], ['bottom4', cx, btn.bottom + 4]]) {
        outside.push({ name, ...(await page.evaluate(([px, py]) => window.__hit(px, py), [x, y])) })
      }
      readings.geometry.outsideBand = outside
      check(outside.every(entry => entry.cls !== 'dh-mode-button' && entry.button === null), '4px outside the border box is outside the 110x44 hit band (no invisible infinite target)', outside)
      const bandPseudo = await pseudo('.dh-mode-button', '::before', ['content', 'position', 'top', 'right', 'bottom', 'left', 'borderRadius', 'pointerEvents'])
      readings.geometry.bandPseudo = bandPseudo
      check(bandPseudo && bandPseudo.content !== 'none' && bandPseudo.position === 'absolute' && bandPseudo.top === '-4px' && bandPseudo.right === '-4px' && bandPseudo.bottom === '-4px' && bandPseudo.left === '-4px' && bandPseudo.borderRadius === '13px', 'hit band is the button own ::before inset -4px (padding box 102x36 + 8 => 110x44; border-box extension 3px per side)', bandPseudo)
      const trials = []
      for (const [name, x, y] of points) {
        const before = await state()
        const modeBefore = await page.evaluate(() => document.querySelector('.dh-mode-button').getAttribute('data-mode'))
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.waitForTimeout(50)
        const mid = await state()
        const pressedState = await page.evaluate(() => ({ active: document.querySelector('.dh-mode-button').matches(':active'), mode: document.querySelector('.dh-mode-button').getAttribute('data-mode') }))
        await page.mouse.up()
        await settle(60)
        const after = await state()
        const modeAfter = await page.evaluate(() => document.querySelector('.dh-mode-button').getAttribute('data-mode'))
        trials.push({ name, x: +x.toFixed(2), y: +y.toFixed(2), modeBefore, modeAfter, duringDownDelta: mid.toggleCount - before.toggleCount, delta: after.toggleCount - before.toggleCount, activeDuringDown: pressedState.active, modeDuringDown: pressedState.mode })
        check(mid.toggleCount === before.toggleCount && pressedState.active && pressedState.mode === modeBefore, `mouse down without release commits nothing at ${name}`, { before, mid, pressedState })
        check(after.toggleCount - before.toggleCount === 1 && modeAfter !== modeBefore && after.toggleLog.length === after.toggleCount, `real click at ${name} flips exactly once`, { before, after, modeBefore, modeAfter })
      }
      readings.interactions.pointerTrials = trials
      check(trials.length === 14 && (await state()).toggleCount === 14, '14 sampled mouse clicks (selected label, other label, thumb, 4 paddings, corner, 6 outer-band points) each toggle exactly once', (await state()).toggleCount)

      // Double click = two independent native clicks => two flips, back to the start.
      await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
      const btn2 = await rect('.dh-mode-button')
      await page.mouse.dblclick(btn2.left + btn2.width / 2, btn2.top + btn2.height / 2)
      await settle(260)
      const dbl = await state()
      const dblMode = await page.evaluate(() => document.querySelector('.dh-mode-button').getAttribute('data-mode'))
      readings.interactions.doubleClick = { dbl, dblMode }
      check(dbl.toggleCount === 2 && dbl.toggleLog.join() === 'desk,chat' && dbl.props.selected === false && dblMode === 'chat', 'double click is two presses: two single flips (desk then chat), no extra gesture flip', { dbl, dblMode })
      await shot('light-chat-after-pointer')
    }

    // ---------- C. keyboard: one Tab stop, Enter/Space once, repeat guard, no arrow roaming ----------
    {
      await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
      await page.evaluate(() => { document.activeElement?.blur(); document.body.focus() })
      const stops = []
      let reached = false
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab')
        const stop = await page.evaluate(() => {
          const el = document.activeElement
          const seat = el.closest && el.closest('.dh-mode-seat')
          return { tag: el.tagName, id: el.id || null, cls: typeof el.className === 'string' ? el.className : '', modeButton: el.classList.contains('dh-mode-button'), inSeat: !!seat }
        })
        stops.push(stop)
        if (stop.modeButton) { reached = true; break }
      }
      readings.interactions.tabStops = stops
      check(reached && stops.filter(s => s.modeButton).length === 1 && stops.filter(s => s.inSeat).length === 1, 'Tab reaches the single mode button once; no label/thumb/pip is a separate tab stop', stops)
      check(stops.slice(0, -1).some(s => s.id === 'host-brand') && stops.slice(0, -1).some(s => s.id === 'host-new'), 'Tab encounters the host brand and native New Session before the mode button (host order untouched)', stops)
      await settle(60)
      const focusRing = await ring('.dh-mode-button')
      const focusExtra = await page.evaluate(() => {
        const cs = sel => getComputedStyle(document.querySelector(sel))
        const thumb = document.querySelector('.dh-mode-thumb'), labels = document.querySelector('.dh-mode-labels'), label = document.querySelector('.dh-mode-label[data-mode="chat"]')
        return { thumbShadow: cs('.dh-mode-thumb').boxShadow, thumbOutline: cs('.dh-mode-thumb').outlineStyle, labelsOutline: cs('.dh-mode-labels').outlineStyle, labelsShadow: cs('.dh-mode-labels').boxShadow, labelOutline: cs('.dh-mode-label[data-mode="chat"]').outlineStyle, labelShadow: cs('.dh-mode-label[data-mode="chat"]').boxShadow, focusInWrapper: document.querySelector('.dh-mode-session').querySelectorAll(':focus-visible').length, focusInSeat: document.querySelector('.dh-mode-seat').querySelectorAll(':focus-visible').length, focusablesInSlot: document.querySelectorAll('#slot-control button, #slot-control a[href], #slot-control [tabindex]').length }
      })
      readings.interactions.focusRing = { focusRing, focusExtra }
      check(focusRing.focusVisible && focusRing.style === 'solid' && focusRing.width === '2px' && focusRing.offset === '2px' && focusRing.color === EXPECT.light.focus && focusRing.shadow === 'none', 'focus-visible: one 2px solid ink ring around the whole button, offset 2px, no box-shadow/halo', focusRing)
      check(near(focusRing.outer.left, focusRing.rect.left - 4) && near(focusRing.outer.right, focusRing.rect.right + 4) && near(focusRing.outer.top, focusRing.rect.top - 4) && near(focusRing.outer.bottom, focusRing.rect.bottom + 4), 'focus ring outer box is 116x50 around the 104x38 button (2px ring + 2px offset)', focusRing)
      check(focusExtra.thumbOutline === 'none' && focusExtra.labelsOutline === 'none' && focusExtra.labelOutline === 'none' && !focusExtra.labelsShadow.includes('rgb') && focusExtra.focusInSeat === 1 && focusExtra.focusablesInSlot === 1, 'no per-label/thumb focus ring; exactly one focusable in the seat', focusExtra)
      check(focusExtra.thumbShadow.includes(EXPECT.light.restShadow[0]) && !focusExtra.thumbShadow.includes('rgb(53, 72, 157)'), 'thumb keeps only its low rest shadow while focus ring stays on the button (no halo around thumb)', focusExtra.thumbShadow)

      // Enter and Space each native activation: one flip per press; state/description update synchronously.
      const pressLog = []
      const observe = async key => {
        const before = await state()
        await page.keyboard.press(key)
        await settle(240)
        const after = await state()
        const domNow = await page.evaluate(() => { const b = document.querySelector('.dh-mode-button'); const cs = getComputedStyle(b); return { focused: document.activeElement === b, focusVisible: b.matches(':focus-visible'), mode: b.getAttribute('data-mode'), pressed: b.getAttribute('aria-pressed'), name: b.getAttribute('aria-label'), desc: b.getAttribute('aria-description'), title: b.title, thumbTransform: getComputedStyle(document.querySelector('.dh-mode-thumb')).transform, outlineColor: cs.outlineColor } })
        pressLog.push({ key, delta: after.toggleCount - before.toggleCount, modeBefore: before.props.selected ? 'desk' : 'chat', modeAfter: domNow.mode, domNow })
        return { before, after, domNow }
      }
      let r = await observe('Enter')
      check(r.after.toggleCount - r.before.toggleCount === 1 && r.domNow.mode === 'desk' && r.domNow.pressed === 'true' && r.domNow.name === '模式：聊天／工作台' && r.domNow.desc === '当前模式：鲸鱼工作台。按一下切换到聊天。' && r.domNow.title === r.domNow.desc && r.domNow.focused && r.domNow.focusVisible && r.domNow.outlineColor === EXPECT.light.focus, 'Enter flips Chat->Desk once; focus stays, name stable, pressed=true, description/title current Desk + next Chat', r)
      r = await observe('Enter')
      check(r.after.toggleCount - r.before.toggleCount === 1 && r.domNow.mode === 'chat' && r.domNow.pressed === 'false' && r.domNow.desc === '当前模式：聊天。按一下切换到鲸鱼工作台。', 'Enter again on the now-selected Chat flips back to Chat once', r)
      r = await observe('Space')
      check(r.after.toggleCount - r.before.toggleCount === 1 && r.domNow.mode === 'desk' && r.domNow.pressed === 'true', 'Space flips Chat->Desk once', r)
      r = await observe('Space')
      check(r.after.toggleCount - r.before.toggleCount === 1 && r.domNow.mode === 'chat' && r.domNow.pressed === 'false', 'Space again flips Desk->Chat once', r)
      await shot('light-focus-chat')

      // Auto-repeat: holding Enter/Space produces one activation per physical press.
      const beforeRepeat = await state()
      await page.keyboard.down('Enter')
      await page.waitForTimeout(60)
      await page.keyboard.down('Enter') // Playwright marks the second down as repeat for the held key
      await page.waitForTimeout(60)
      await page.keyboard.up('Enter')
      await settle(120)
      const afterEnterRepeat = await state()
      readings.interactions.enterRepeat = { before: beforeRepeat, after: afterEnterRepeat, log: afterEnterRepeat.toggleLog }
      check(afterEnterRepeat.toggleCount - beforeRepeat.toggleCount === 1 && afterEnterRepeat.props.selected === true, 'held/repeated Enter activates exactly once (repeat keydown default suppressed)', readings.interactions.enterRepeat)
      const beforeSpaceHold = await state()
      await page.keyboard.down('Space')
      await page.waitForTimeout(60)
      await page.keyboard.down('Space')
      await page.waitForTimeout(60)
      await page.keyboard.up('Space')
      await settle(120)
      const afterSpaceHold = await state()
      readings.interactions.spaceRepeat = { before: beforeSpaceHold, after: afterSpaceHold }
      check(afterSpaceHold.toggleCount - beforeSpaceHold.toggleCount === 1 && afterSpaceHold.props.selected === false, 'held/repeated Space activates exactly once and returns to Chat', readings.interactions.spaceRepeat)

      // No arrow/Home/End roving: keys neither flip nor move focus.
      const beforeRoving = await state()
      const rover = []
      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
        const before = await state()
        await page.keyboard.press(key)
        await settle(30)
        const after = await state()
        const domNow = await page.evaluate(() => { const b = document.querySelector('.dh-mode-button'); return { focused: document.activeElement === b, mode: b.getAttribute('data-mode'), pressed: b.getAttribute('aria-pressed'), focusVisible: b.matches(':focus-visible') } })
        rover.push({ key, delta: after.toggleCount - before.toggleCount, domNow })
      }
      readings.interactions.arrowKeys = rover
      check(rover.every(entry => entry.delta === 0 && entry.domNow.focused && entry.domNow.mode === 'chat' && entry.domNow.pressed === 'false' && entry.domNow.focusVisible) && (await state()).toggleCount === beforeRoving.toggleCount, 'ArrowLeft/Right/Up/Down, Home and End do nothing: no flip, no focus roaming, focus ring stays on the single button', rover)

      // Tab leaves the control; Shift+Tab then Tab returns to the same single stop.
      await page.keyboard.press('Tab')
      await settle(30)
      const afterTab = await page.evaluate(() => ({ active: document.activeElement.id || document.activeElement.className || document.activeElement.tagName, inSeat: !!document.activeElement.closest?.('.dh-mode-seat'), inSession: !!document.activeElement.closest?.('.dh-mode-session') }))
      await page.keyboard.press('Shift+Tab')
      await settle(30)
      const backOnButton = await page.evaluate(() => document.activeElement.classList.contains('dh-mode-button') && document.activeElement.matches(':focus-visible'))
      readings.interactions.leaveAndReturn = { afterTab, backOnButton }
      check(!afterTab.inSeat && !afterTab.inSession && backOnButton, 'Tab leaves the whole control in one step; Shift+Tab returns to the same single button stop', { afterTab, backOnButton })

      // Dark focus ring = dark ink token.
      await resetPointer({ lang: 'zh', theme: 'dark', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
      await page.evaluate(() => { document.activeElement?.blur(); document.body.focus() })
      await tabUntilButton()
      await settle(80)
      const darkRing = await ring('.dh-mode-button')
      const darkSet = await readButtonSet()
      readings.colors.darkFocus = { darkRing, darkSet }
      check(darkRing.focusVisible && darkRing.style === 'solid' && darkRing.width === '2px' && darkRing.offset === '2px' && darkRing.color === EXPECT.dark.focus && darkRing.shadow === 'none', 'dark focus-visible ring uses --dshome-mode-focus #A1B2F8, 2px, offset 2px, no shadow', darkRing)
      check(darkSet.chat.color === EXPECT.dark.ink && darkSet.chat.fontWeight === '600' && darkSet.desk.color === EXPECT.dark.secondary && darkSet.desk.fontWeight === '500', 'dark selected ink / unselected secondary while focused', { darkSet })
      await shot('dark-focus-chat')
      readings.interactions.keyboardLog = pressLog
    }

    // ---------- D. rest/hover/active/disabled colours, shadows, pips, contrast in both themes ----------
    for (const theme of ['light', 'dark']) {
      const E = EXPECT[theme]
      await resetPointer({ lang: 'zh', theme, titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
      const rest = await readButtonSet()
      const whale = await read('#slot-mark .dh-home-mark', ['color'])
      const restRect = { btn: await rect('.dh-mode-button'), thumb: await rect('.dh-mode-thumb'), chat: await rect('.dh-mode-label[data-mode="chat"]'), desk: await rect('.dh-mode-label[data-mode="desk"]') }
      check(rest.button.backgroundColor === E.field && rest.button.borderTopColor === E.border && rest.button.borderTopWidth === '1px' && rest.button.borderRadius === '10px' && rest.button.boxShadow === 'none' && rest.button.cursor === 'pointer', `${theme} rest: soft brand field, one slate 1px border, radius 10, no button shadow, pointer cursor`, rest.button)
      check(rest.button.transitionProperty === 'background-color, border-color' && rest.button.transitionDuration === '0.15s, 0.15s' && rest.button.transitionTimingFunction === 'ease, ease', `${theme} button transitions background/border 150ms ease only`, rest.button)
      check(rest.thumb.backgroundColor === E.thumb && rest.thumb.borderRadius === '6px' && rest.thumb.pointerEvents === 'none' && rest.thumb.transform === 'none', `${theme} chat: thumb uses thumb token, radius 6, pointer-events none, at left`, rest.thumb)
      check(rest.thumb.boxShadow.includes(E.restShadow[0]) && rest.thumb.boxShadow.includes(E.restShadow[1]) && !rest.thumb.boxShadow.includes('inset'), `${theme} rest thumb low shadow only (no glow/halo/inset ring)`, rest.thumb.boxShadow)
      check(rest.thumb.transitionProperty === 'transform, background-color, box-shadow' && rest.thumb.transitionDuration === '0.18s, 0.15s, 0.15s' && rest.thumb.transitionTimingFunction.startsWith('cubic-bezier(0.22, 0.82, 0.25, 1)') && rest.thumb.transitionTimingFunction.includes('ease'), `${theme} thumb transitions transform 180ms cubic-bezier(.22,.82,.25,1), colors/shadow 150ms ease`, { p: rest.thumb.transitionProperty, d: rest.thumb.transitionDuration, f: rest.thumb.transitionTimingFunction })
      check(rest.chat.color === E.ink && rest.chat.fontWeight === '600' && rest.desk.color === E.secondary && rest.desk.fontWeight === '500', `${theme} chat selected: ink 600, desk unselected secondary 500`, { chat: rest.chat, desk: rest.desk })
      check(rest.chat.fontSize === '12px' && rest.chat.lineHeight === '18px' && rest.chat.letterSpacing === '0.12px' && rest.chat.whiteSpace === 'nowrap' && ['flex', 'inline-flex'].includes(rest.chat.display), `${theme} label type 12/18, tracking .01em, nowrap flex item`, rest.chat)
      check(rest.chat.transitionProperty === 'color' && rest.chat.transitionDuration === '0.15s', `${theme} label transitions color 150ms only`, rest.chat)
      check(rest.chatPip.content === '""' && rest.chatPip.width === '5px' && rest.chatPip.height === '5px' && rest.chatPip.borderRadius === '50%' && rest.chatPip.marginRight === '4px' && rest.chatPip.backgroundColor === E.ink && rest.chatPip.flexGrow === '0', `${theme} selected label has a 5x5 round ink pip (currentColor), 4px gap; flex none`, rest.chatPip)
      check(rest.deskPip.content === 'none', `${theme} unselected label has no pip`, rest.deskPip)
      check(near(restRect.thumb.left, restRect.btn.left + 4) && near(restRect.thumb.top, restRect.btn.top + 4) && near(restRect.thumb.width, 48) && near(restRect.thumb.height, 30) && rest.button.paddingLeft === '3px' && rest.button.paddingTop === '3px', `${theme} thumb 48x30 at +4,+4 inside 104x38 border-box (border 1 + padding 3)`, restRect)
      check(colorKey(whale.color) === E.whale, `${theme} whale mark still its own brand formula (unchanged)`, whale.color)

      // Move to Desk via real state props; thumb slides exactly one 48px cell.
      await setProps({ selected: true })
      await settle(260)
      const desk = await readButtonSet()
      const deskRect = { thumb: await rect('.dh-mode-thumb'), chat: await rect('.dh-mode-label[data-mode="chat"]'), desk: await rect('.dh-mode-label[data-mode="desk"]'), btn: await rect('.dh-mode-button') }
      const deskDom = await page.evaluate(() => { const b = document.querySelector('.dh-mode-button'); return { mode: b.getAttribute('data-mode'), pressed: b.getAttribute('aria-pressed'), desc: b.getAttribute('aria-description'), title: b.title } })
      check(desk.thumb.transform === 'matrix(1, 0, 0, 1, 48, 0)' && near(deskRect.thumb.left, deskRect.btn.left + 52) && near(deskRect.thumb.top, deskRect.btn.top + 4) && near(deskRect.thumb.width, 48) && near(deskRect.thumb.height, 30), `${theme} desk: thumb translates 100% = 48px to (52,4), same 48x30`, { thumb: desk.thumb.transform, deskRect })
      check(desk.desk.color === E.ink && desk.desk.fontWeight === '600' && desk.chat.color === E.secondary && desk.chat.fontWeight === '500' && desk.deskPip.content === '""' && desk.deskPip.backgroundColor === E.ink && desk.chatPip.content === 'none', `${theme} desk selected: labels/pip swap with the thumb`, { desk: desk.desk, chat: desk.chat, deskPip: desk.deskPip, chatPip: desk.chatPip })
      check(deskDom.mode === 'desk' && deskDom.pressed === 'true' && deskDom.desc === '当前模式：鲸鱼工作台。按一下切换到聊天。' && deskDom.title === deskDom.desc, `${theme} desk DOM: data-mode desk, aria-pressed true, description/title current Desk + next Chat`, deskDom)

      // Contrast matrix from real computed colours.
      const ratios = {
        selected: contrast(desk.desk.color, desk.thumb.backgroundColor),
        unselected: contrast(desk.chat.color, desk.button.backgroundColor),
        borderSidebar: contrast(rest.button.borderTopColor, E.sidebar),
        borderField: contrast(rest.button.borderTopColor, rest.button.backgroundColor),
        focusSidebar: contrast(E.focus, E.sidebar),
        badge: contrast(E.onInk, E.ink),
        statusSidebar: contrast(E.secondary, E.sidebar),
      }
      readings.contrast[theme] = {}
      for (const [id, ratio] of Object.entries(ratios)) {
        readings.contrast[theme][id] = round2(ratio)
        assert.ok(Math.abs(ratio - E.ratios[id]) <= 0.02, `${theme} ${id}: ${ratio.toFixed(3)} vs ${E.ratios[id]}`)
        assert.ok(ratio >= (id === 'statusSidebar' || id === 'selected' || id === 'unselected' || id === 'badge' ? 4.5 : 3), `${theme} ${id} below threshold: ${ratio.toFixed(3)}`)
      }
      check(contrast(rest.thumb.backgroundColor, rest.button.backgroundColor) < 3, `${theme} white/dark paper thumb vs soft field is deliberately < 3:1 (${contrast(rest.thumb.backgroundColor, rest.button.backgroundColor).toFixed(2)}) so the ink pip + ink text + 600 weight carry the state, not the thumb alone`, contrast(rest.thumb.backgroundColor, rest.button.backgroundColor))

      // Hover: selected side, other side and padding must produce identical whole-block styles.
      await resetPointer({ props: { ready: true, selected: false }, reset: true })
      await page.mouse.move(restRect.chat.left + 20, restRect.chat.top + 15)
      await settle(260)
      const hoverSelected = await readButtonSet()
      const hoverSelectedDom = await page.evaluate(() => document.querySelector('.dh-mode-button').matches(':hover'))
      await page.mouse.move(restRect.desk.left + 24, restRect.desk.top + 15)
      await settle(260)
      const hoverOther = await readButtonSet()
      await page.mouse.move(restRect.btn.right - 2, restRect.btn.top + 19)
      await settle(260)
      const hoverPadding = await readButtonSet()
      const pickHover = set => ({ button: { backgroundColor: set.button.backgroundColor, borderTopColor: set.button.borderTopColor, cursor: set.button.cursor, boxShadow: set.button.boxShadow }, thumb: { backgroundColor: set.thumb.backgroundColor, boxShadow: set.thumb.boxShadow, transform: set.thumb.transform, pointerEvents: set.thumb.pointerEvents }, chat: { color: set.chat.color, fontWeight: set.chat.fontWeight }, desk: { color: set.desk.color, fontWeight: set.desk.fontWeight } })
      const hoverKey = set => JSON.stringify(pickHover(set))
      check(hoverSelectedDom && hoverSelected.button.backgroundColor === E.hoverField && hoverSelected.button.borderTopColor === E.hoverBorder && hoverSelected.button.cursor === 'pointer' && hoverSelected.thumb.backgroundColor === E.hoverThumb && hoverSelected.thumb.boxShadow.includes(E.hoverShadow[0]) && hoverSelected.thumb.boxShadow.includes(E.hoverShadow[1]) && hoverSelected.chat.color === E.ink && hoverSelected.desk.color === E.secondary, `${theme} hover over the selected side darkens the whole block + thumb and raises shadow; cursor pointer; selected ink unchanged`, { hoverSelected: pickHover(hoverSelected), shadow: hoverSelected.thumb.boxShadow })
      check(hoverKey(hoverOther) === hoverKey(hoverSelected) && hoverKey(hoverPadding) === hoverKey(hoverSelected), `${theme} hover over other side / padding is pixel-identical whole-block style (no per-option hover)`, { selected: pickHover(hoverSelected), other: pickHover(hoverOther), padding: pickHover(hoverPadding) })
      const hoverRatios = {
        hoverSelected: contrast(hoverSelected.chat.color, hoverSelected.thumb.backgroundColor),
        hoverUnselected: contrast(hoverSelected.desk.color, hoverSelected.button.backgroundColor),
        hoverBorderField: contrast(hoverSelected.button.borderTopColor, hoverSelected.button.backgroundColor),
      }
      readings.contrast[theme].hover = {}
      for (const [id, ratio] of Object.entries(hoverRatios)) {
        readings.contrast[theme].hover[id] = round2(ratio)
        assert.ok(Math.abs(ratio - E.ratios[id]) <= 0.02, `${theme} ${id}: ${ratio.toFixed(3)} vs ${E.ratios[id]}`)
        assert.ok(ratio >= (id === 'hoverBorderField' ? 3 : 4.5), `${theme} ${id} below threshold`)
      }

      // Active: pressed down on the other side (desk) before release.
      const beforeActive = await state()
      await page.mouse.move(restRect.desk.left + 24, restRect.desk.top + 15)
      await settle(120)
      await page.mouse.down()
      await page.waitForTimeout(230)
      await settle(30)
      const active = await readButtonSet()
      const activeDom = await page.evaluate(() => { const b = document.querySelector('.dh-mode-button'); return { active: b.matches(':active'), hover: b.matches(':hover'), transform: getComputedStyle(b).transform, inlineTransform: b.style.transform, rect: (() => { const r = b.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })() } })
      const midActive = await state()
      readings.interactions[`active-${theme}`] = { active: pickHover(active), activeDom }
      check(activeDom.active && activeDom.transform === 'none' && near(activeDom.rect.left, restRect.btn.left) && near(activeDom.rect.top, restRect.btn.top) && near(activeDom.rect.width, 104) && active.button.backgroundColor === E.activeField && active.button.borderTopColor === E.activeBorder && active.thumb.backgroundColor === E.activeThumb && active.thumb.boxShadow === 'none' && active.thumb.transform === 'none', `${theme} active: whole block darkens one step, thumb flattens (box-shadow none), no transform/scale on button/thumb`, { active: pickHover(active), activeDom })
      check(midActive.toggleCount === beforeActive.toggleCount && midActive.props.selected === false, `${theme} active (mouse still down) commits nothing`, { beforeActive, midActive })
      const activeRatios = { activeSelected: contrast(active.chat.color, active.thumb.backgroundColor), activeUnselected: contrast(active.desk.color, active.button.backgroundColor), activeBorderField: contrast(active.button.borderTopColor, active.button.backgroundColor) }
      readings.contrast[theme].active = {}
      for (const [id, ratio] of Object.entries(activeRatios)) {
        readings.contrast[theme].active[id] = round2(ratio)
        assert.ok(Math.abs(ratio - E.ratios[id]) <= 0.02, `${theme} ${id}: ${ratio.toFixed(3)} vs ${E.ratios[id]}`)
        assert.ok(ratio >= (id === 'activeBorderField' ? 3 : 4.5), `${theme} ${id} below threshold: ${ratio.toFixed(3)}`)
      }
      await page.mouse.up()
      await settle(260)
      const afterActive = await state()
      check(afterActive.toggleCount - beforeActive.toggleCount === 1 && afterActive.props.selected === true, `${theme} releasing the press flips Chat->Desk exactly once`, { beforeActive, afterActive })
      await shot(`${theme}-desk`)
      readings.colors[theme] = { rest, restRect, desk, deskRect, whale: colorKey(whale.color), hoverSelected: pickHover(hoverSelected), hoverOther: pickHover(hoverOther), hoverPadding: pickHover(hoverPadding), active: pickHover(active), focus: null }
    }

    // ---------- D2. disabled: native disabled, desaturated tokens, no hover/active, no mouse/key commitment ----------
    for (const theme of ['light', 'dark']) {
      const E = EXPECT[theme]
      await resetPointer({ lang: 'zh', theme, titlebar: true, inline: false, wide: true, props: { ready: false, selected: false, notice: uiZh.whaleMissing }, reset: true })
      const btn = await rect('.dh-mode-button')
      const dis = await readButtonSet()
      const info = await page.evaluate(() => {
        const b = document.querySelector('.dh-mode-button'), t = document.querySelector('.dh-mode-thumb'), status = document.querySelector('.dh-mode-status'), glyph = status.querySelector('.dh-mode-status-glyph')
        const cs = el => getComputedStyle(el)
        return {
          disabled: b.disabled, pressed: b.getAttribute('aria-pressed'), mode: b.getAttribute('data-mode'), name: b.getAttribute('aria-label'), desc: b.getAttribute('aria-description'), title: b.title, ariaDisabled: b.getAttribute('aria-disabled'),
          badge: !!document.querySelector('.dh-mode-badge'),
          thumbShadow: cs(t).boxShadow, thumbTransform: cs(t).transform,
          glyph: glyph ? { text: glyph.textContent, hidden: glyph.getAttribute('aria-hidden'), bg: cs(glyph).backgroundColor, color: cs(glyph).color, width: cs(glyph).width, height: cs(glyph).height, border: cs(glyph).borderRadius, shadow: cs(glyph).boxShadow } : null,
          status: { role: status.getAttribute('role'), live: status.getAttribute('aria-live'), atomic: status.getAttribute('aria-atomic'), text: status.querySelector('.dh-mode-status-text')?.textContent ?? '', color: cs(status).color, width: cs(status).width, height: cs(status).height },
          focusablesInSlot: document.querySelectorAll('#slot-control button:not([disabled]), #slot-control [tabindex]:not([tabindex="-1"])').length,
        }
      })
      readings.interactions[`disabled-${theme}`] = { dis, info }
      check(info.disabled && info.ariaDisabled === null && info.pressed === 'false' && info.mode === 'chat' && info.name === '模式：聊天／工作台' && info.desc === `当前模式：聊天。按一下切换到鲸鱼工作台。 ${uiZh.whaleMissing}` && info.title === info.desc, `${theme} disabled: native disabled attr (not aria-disabled), Chat shown with pressed=false, stable name, description current Chat + suffix`, info)
      check(dis.button.backgroundColor === E.disabledField && dis.button.borderTopColor === E.disabledBorder && dis.button.cursor === 'not-allowed' && dis.button.boxShadow === 'none', `${theme} disabled button: disabled field/border tokens, not-allowed, no shadow`, dis.button)
      check(dis.thumb.backgroundColor === E.disabledThumb && dis.thumb.boxShadow === 'none' && dis.thumb.transform === 'none' && dis.chat.color === E.disabledInk && dis.chat.fontWeight === '600' && dis.desk.color === E.disabledFg && dis.desk.fontWeight === '500' && dis.chatPip.backgroundColor === E.disabledInk && dis.deskPip.content === 'none', `${theme} disabled thumb/selected-unselected labels desaturated via paired tokens, no lift, no pip on unselected`, { thumb: dis.thumb, chat: dis.chat, desk: dis.desk, pip: dis.chatPip })
      check(!info.badge && info.glyph && info.glyph.text === '!' && info.glyph.hidden === 'true', `${theme} disabled Missing: no warning badge, visible status glyph ! (aria-hidden)`, info.glyph)
      check(info.glyph && info.glyph.bg === E.ink && info.glyph.color === E.onInk && info.glyph.width === '13px' && info.glyph.height === '13px' && info.glyph.border === '50%' && info.glyph.shadow.includes('1.5px') && info.glyph.shadow.includes(E.sidebar), `${theme} status glyph 13x13 ink circle, on-ink mark, 1.5px sidebar ring`, info.glyph)
      check(info.status.role === 'status' && info.status.live === 'polite' && info.status.atomic === 'true' && info.status.text === uiZh.whaleMissing && info.status.color === E.secondary && info.status.width !== '1px', `${theme} disabled status is visible live region with secondary ink and full text`, info.status)
      // Hover/active/click on the disabled button never change style or state.
      await page.mouse.move(btn.left + btn.width / 2, btn.top + btn.height / 2)
      await settle(200)
      const hoverDisabled = await readButtonSet()
      await page.mouse.down()
      await page.waitForTimeout(200)
      const activeDisabled = await readButtonSet()
      await page.mouse.up()
      await settle(120)
      const afterDisabledClick = await state()
      const styleKey = set => JSON.stringify({ b: [set.button.backgroundColor, set.button.borderTopColor, set.button.cursor], t: [set.thumb.backgroundColor, set.thumb.boxShadow, set.thumb.transform], chat: set.chat.color, desk: set.desk.color })
      readings.interactions[`disabledHover-${theme}`] = { rest: styleKey(dis), hover: styleKey(hoverDisabled), active: styleKey(activeDisabled), afterDisabledClick }
      check(styleKey(hoverDisabled) === styleKey(dis) && styleKey(activeDisabled) === styleKey(dis) && afterDisabledClick.toggleCount === 0 && afterDisabledClick.props.selected === false, `${theme} disabled ignores hover/active/click (styles stay disabled tokens, no toggle)`, { rest: styleKey(dis), hover: styleKey(hoverDisabled), active: styleKey(activeDisabled), afterDisabledClick })
      // Disabled is not a Tab stop and ignores keyboard.
      await page.evaluate(() => { document.activeElement?.blur(); document.body.focus() })
      await page.mouse.move(4, 4)
      const stops = []
      for (let i = 0; i < 10; i++) {
        await page.keyboard.press('Tab')
        stops.push(await page.evaluate(() => ({ tag: document.activeElement.tagName, id: document.activeElement.id || null, cls: typeof document.activeElement.className === 'string' ? document.activeElement.className : '', inSeat: !!(document.activeElement.closest && document.activeElement.closest('.dh-mode-seat')) })))
      }
      await page.keyboard.press('Enter'); await page.keyboard.press('Space'); await settle(60)
      const afterKeys = await state()
      readings.interactions[`disabledKeys-${theme}`] = { stops, afterKeys }
      check(stops.every(stop => !stop.inSeat && stop.cls !== 'dh-mode-button') && afterKeys.toggleCount === 0, `${theme} disabled button is not a Tab stop and Enter/Space never reach it (0 toggles)`, { stops, afterKeys })
      const disabledRatio = contrast(dis.chat.color, dis.thumb.backgroundColor)
      const disabledUnsel = contrast(dis.desk.color, dis.button.backgroundColor)
      readings.contrast[theme].disabled = { selected: round2(disabledRatio), unselected: round2(disabledUnsel) }
      check(Math.abs(disabledRatio - E.ratios.disabledSelected) <= 0.03 && Math.abs(disabledUnsel - E.ratios.disabledUnselected) <= 0.03, `${theme} disabled remains legible (informational, not an active-control exemption): selected ${disabledRatio.toFixed(2)}, unselected ${disabledUnsel.toFixed(2)}`, readings.contrast[theme].disabled)
      await shot(`disabled-${theme}`)
    }
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })

    // ---------- E. reduced motion, inserted receipt/badge & forced colors ----------
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await settle(120)
    const reduced = await readButtonSet()
    const reducedMotion = { button: reduced.button.transitionDuration, thumb: reduced.thumb.transitionDuration, label: reduced.chat.transitionDuration, buttonProp: reduced.button.transitionProperty, thumbProp: reduced.thumb.transitionProperty }
    readings.motion.reduced = reducedMotion
    check([reducedMotion.button, reducedMotion.thumb, reducedMotion.label].every(value => value.split(',').every(part => part.trim() === '0s')) && !/all/.test(reducedMotion.buttonProp + ' ' + reducedMotion.thumbProp), 'prefers-reduced-motion: reduce sets transition none (0s) on button/thumb/label while keeping explicit properties', reducedMotion)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await settle(120)
    const restoredMotion = await readButtonSet()
    check(restoredMotion.thumb.transitionDuration === '0.18s, 0.15s, 0.15s' && restoredMotion.button.transitionDuration === '0.15s, 0.15s', 'motion restores when reduced-motion preference is removed', { b: restoredMotion.button.transitionDuration, t: restoredMotion.thumb.transitionDuration })
    await configure({ props: { ready: true, selected: true, inserted: true, notice: uiZh.whaleInserted }, reset: true })
    await settle(200)
    const inserted = await page.evaluate(() => {
      const badge = document.querySelector('.dh-mode-badge'), btn = document.querySelector('.dh-mode-button'), status = document.querySelector('.dh-mode-status'), glyph = status.querySelector('.dh-mode-status-glyph'), text = status.querySelector('.dh-mode-status-text')
      const cs = (el, sel) => getComputedStyle(el),
        r = el => { const box = el.getBoundingClientRect(); return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height } }
      const labels = [...document.querySelectorAll('.dh-mode-label')].map(l => ({ mode: l.dataset.mode, rect: r(l), text: l.textContent }))
      const labelTexts = [...document.querySelectorAll('.dh-mode-label')].map(l => { const range = document.createRange(); range.selectNodeContents(l); return { mode: l.dataset.mode, ...r({ getBoundingClientRect: () => range.getBoundingClientRect() }) } })
      return { badge: badge ? { text: badge.textContent, hidden: badge.getAttribute('aria-hidden'), bg: cs(badge).backgroundColor, color: cs(badge).color, shadow: cs(badge).boxShadow, radius: cs(badge).borderRadius, rect: r(badge), pe: cs(badge).pointerEvents } : null,
        btn: r(btn), wrap: r(document.querySelector('.dh-mode-session')), thumb: r(document.querySelector('.dh-mode-thumb')), status: r(status), labels, labelTexts, statusRole: status.getAttribute('role'), live: status.getAttribute('aria-live'), atomic: status.getAttribute('aria-atomic'), glyph: glyph ? { text: glyph.textContent, hidden: glyph.getAttribute('aria-hidden'), bg: cs(glyph).backgroundColor, color: cs(glyph).color, rect: r(glyph) } : null, text: text?.textContent ?? '', desc: btn.getAttribute('aria-description'), title: btn.title, pressed: btn.getAttribute('aria-pressed'), mode: btn.getAttribute('data-mode'), statusColor: cs(status).color }
    })
    readings.interactions.inserted = inserted
    check(inserted.badge && inserted.badge.text === '✓' && inserted.badge.hidden === 'true' && inserted.badge.bg === EXPECT.light.ink && inserted.badge.color === EXPECT.light.onInk && inserted.badge.pe === 'none' && inserted.badge.shadow.includes('1.5px') && inserted.badge.shadow.includes(EXPECT.light.sidebar) && near(inserted.badge.rect.width, 13) && near(inserted.badge.rect.height, 13) && inserted.badge.radius === '7px', 'inserted receipt: ✓ badge 13x13 ink circle, on-ink glyph, 1.5px sidebar ring, pointer-events none', inserted.badge)
    check(near(inserted.badge.rect.right, inserted.btn.right + 4) && near(inserted.badge.rect.top, inserted.btn.top - 4) && inserted.labelTexts.every(t => overlapArea(inserted.badge.rect, t) === 0) && overlapArea(inserted.badge.rect, inserted.status) === 0, 'badge docks on the button top-right corner (top/right -5px of the padding box = -4px of the border box) without covering either label text or the status row', { badge: inserted.badge.rect, btn: inserted.btn, labelTexts: inserted.labelTexts })
    check(inserted.pressed === 'true' && inserted.mode === 'desk' && inserted.desc.endsWith('已插入。 ' + uiZh.whaleInserted) && inserted.title === inserted.desc && inserted.statusRole === 'status' && inserted.live === 'polite' && inserted.atomic === 'true' && inserted.text === uiZh.whaleInserted && inserted.glyph && inserted.glyph.text === '✓' && inserted.glyph.hidden === 'true' && inserted.glyph.bg === EXPECT.light.ink && inserted.glyph.color === EXPECT.light.onInk && near(inserted.glyph.rect.width, 13) && near(inserted.glyph.rect.height, 13), 'inserted receipt reaches aria-description/title suffix, live status text/glyph and keeps pressed=false/true mapping to Desk', inserted)
    check(inserted.status.top >= inserted.btn.bottom + 6 - 0.01 && inserted.status.left === inserted.wrap.left && inserted.status.right === inserted.wrap.right && near(inserted.status.width, inserted.wrap.width) && inserted.wrap.bottom >= inserted.status.bottom, 'visible status spans the whole wrapper row below the toolbar row (below the 38px button + 6px gap), inside the wrapper', { btn: inserted.btn, status: inserted.status, wrap: inserted.wrap })
    check(inserted.statusColor === EXPECT.light.secondary && inserted.status.width > 1, 'inserted status text uses secondary ink on its own row', inserted.statusColor)
    await shot('light-inserted')

    // Real Enter on the focused single button clears nothing by itself; real Desk click flips back to Chat and the receipt clears (harness mirrors link.toggle).
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: true, inserted: true, notice: uiZh.whaleInserted }, reset: true })
    const beforeReceiptClick = await rect('.dh-mode-button')
    await page.mouse.click(beforeReceiptClick.left + 102 - 1, beforeReceiptClick.top + 19)
    await settle(260)
    const afterReceiptClick = await state()
    const receiptGone = await page.evaluate(() => ({ badge: !!document.querySelector('.dh-mode-badge'), text: document.querySelector('.dh-mode-status-text')?.textContent ?? '', mode: document.querySelector('.dh-mode-button').getAttribute('data-mode'), pressed: document.querySelector('.dh-mode-button').getAttribute('aria-pressed'), statusHeight: document.querySelector('.dh-mode-status').getBoundingClientRect().height }))
    readings.interactions.receiptCleared = { afterReceiptClick, receiptGone }
    check(afterReceiptClick.toggleCount === 1 && afterReceiptClick.toggleLog.join() === 'chat' && afterReceiptClick.props.selected === false && afterReceiptClick.props.inserted === false && !receiptGone.badge && receiptGone.mode === 'chat' && receiptGone.pressed === 'false' && receiptGone.statusHeight <= 1, 'clicking the selected Desk side (thumb/right padding) switches back to Chat, clears the insertion receipt/badge and hides the status row', { afterReceiptClick, receiptGone })
    // The decorative badge is paint-only: clicking it hits the same native button.
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: true, inserted: true, notice: uiZh.whaleInserted }, reset: true })
    const badgeBox = await rect('.dh-mode-badge')
    const badgeHit = await page.evaluate(([x, y]) => window.__hit(x, y), [badgeBox.left + badgeBox.width / 2, badgeBox.top + badgeBox.height / 2])
    const beforeBadgeClick = await state()
    await page.mouse.click(badgeBox.left + badgeBox.width / 2, badgeBox.top + badgeBox.height / 2)
    await settle(200)
    const afterBadgeClick = await state()
    readings.interactions.badgeClick = { badgeBox, badgeHit, beforeBadgeClick, afterBadgeClick }
    check(badgeHit && badgeHit.cls === 'dh-mode-button' && afterBadgeClick.toggleCount - beforeBadgeClick.toggleCount === 1 && afterBadgeClick.props.selected === false, 'clicking the ✓ badge hits the underlying single button and flips Desk->Chat once (badge is pointer-events:none decoration, not a second target)', readings.interactions.badgeClick)

    // Forced colors: four states + system colour pairs + label span opt-out + no swallowed text/badge overlap.
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
    await page.emulateMedia({ forcedColors: 'active' })
    await page.waitForTimeout(350)
    await settle(100)
    const sys = await page.evaluate(() => {
      const hostEl = document.createElement('div')
      hostEl.style.cssText = 'position:absolute;left:-9999px;top:0'
      hostEl.innerHTML = '<span id="r0" style="color:ButtonText"></span><span id="r1" style="background-color:Highlight;color:HighlightText"></span><span id="r2" style="background-color:ButtonFace"></span><span id="r3" style="color:GrayText"></span><span id="r4" style="color:Canvas"></span><span id="r5" style="outline:2px solid Highlight"></span>'
      document.body.appendChild(hostEl)
      const get = id => getComputedStyle(hostEl.querySelector('#' + id))
      const out = { ButtonText: get('r0').color, Highlight: get('r1').backgroundColor, HighlightText: get('r1').color, ButtonFace: get('r2').backgroundColor, GrayText: get('r3').color, Canvas: get('r4').color, outlineHighlight: get('r5').outlineColor }
      hostEl.remove()
      return out
    })
    readings.forcedColors.system = sys
    const isButtonFace = value => value === sys.ButtonFace || value === 'rgb(240, 240, 240)'
    const isHighlight = value => [sys.Highlight, sys.outlineHighlight, 'rgb(0, 120, 212)'].includes(value)
    const isGray = value => value === sys.GrayText || value === 'rgb(109, 109, 109)'
    const fcRest = await readRawSet()
    const fcRestInfo = await page.evaluate(() => {
      const seat = document.querySelector('.dh-mode-seat')
      const opted = [...seat.querySelectorAll('*')].filter(el => getComputedStyle(el).forcedColorAdjust !== 'auto').map(el => ({ tag: el.tagName, cls: el.className, adjust: getComputedStyle(el).forcedColorAdjust, color: getComputedStyle(el).color }))
      const status = document.querySelector('.dh-mode-status')
      return { opted, statusColor: getComputedStyle(status).color, media: matchMedia('(forced-colors: active)').matches, pip: getComputedStyle(document.querySelector('.dh-mode-label[data-mode="chat"]'), '::before').backgroundColor, pipDeskContent: getComputedStyle(document.querySelector('.dh-mode-label[data-mode="desk"]'), '::before').content, badge: !!document.querySelector('.dh-mode-badge') }
    })
    readings.forcedColors.chat = { rest: fcRest, info: fcRestInfo }
    check(fcRestInfo.media && fcRest.button.backgroundColor === sys.ButtonFace && fcRest.button.borderTopColor === sys.ButtonText && fcRest.button.boxShadow === 'none' && fcRest.button.color === sys.ButtonText, 'FC enabled Chat: button ButtonFace fill, ButtonText border, no shadow', { rest: fcRest.button, sys })
    check(fcRest.thumb.backgroundColor === sys.Highlight && fcRest.thumb.boxShadow === 'none', 'FC enabled Chat: thumb Highlight, no shadow', fcRest.thumb)
    check(fcRest.chat.color === sys.HighlightText && fcRest.chat.fontWeight === '600' && fcRest.desk.color === sys.ButtonText && fcRest.desk.fontWeight === '500' && fcRest.chatPip.backgroundColor === sys.HighlightText && fcRest.deskPip.content === 'none', 'FC Chat labels: selected HighlightText ink 600 + HighlightText pip, unselected ButtonText 500; label spans not swallowed into invisible system backfill', { chat: fcRest.chat, desk: fcRest.desk, pip: fcRest.chatPip })
    check(fcRestInfo.opted.length === 2 && fcRestInfo.opted.every(entry => entry.tag === 'SPAN' && entry.cls === 'dh-mode-label' && entry.adjust === 'none') && fcRest.labels.pointerEvents === 'none' && fcRest.thumb.pointerEvents === 'none', 'FC: only the two label spans opt out of forced-colour adjustment; thumb/button stay adjusted', fcRestInfo.opted)
    check(fcRestInfo.statusColor === sys.ButtonText && fcRestInfo.pip === sys.HighlightText && fcRestInfo.pipDeskContent === 'none', 'FC status text ButtonText; selected pip currentColor resolves to HighlightText', fcRestInfo)
    await shot('forced-colors-chat')

    // FC focus + real Enter to Desk.
    await page.evaluate(() => { document.activeElement?.blur(); document.body.focus() })
    await page.mouse.move(4, 4)
    await tabUntilButton()
    await settle(100)
    const fcFocus = await ring('.dh-mode-button')
    readings.forcedColors.focus = fcFocus
    check(fcFocus.focusVisible && fcFocus.style === 'solid' && fcFocus.width === '2px' && fcFocus.offset === '2px' && isHighlight(fcFocus.color) && fcFocus.shadow === 'none', 'FC focus-visible: 2px Highlight outline offset 2px, no box-shadow', fcFocus)
    const beforeFcEnter = await state()
    await page.keyboard.press('Enter')
    await settle(120)
    const fcDesk = await readRawSet()
    const fcDeskInfo = await page.evaluate(() => ({ mode: document.querySelector('.dh-mode-button').getAttribute('data-mode'), pressed: document.querySelector('.dh-mode-button').getAttribute('aria-pressed'), thumbTransform: getComputedStyle(document.querySelector('.dh-mode-thumb')).transform, focusVisible: document.querySelector('.dh-mode-button').matches(':focus-visible') }))
    const afterFcEnter = await state()
    readings.forcedColors.desk = { fcDesk, fcDeskInfo, delta: afterFcEnter.toggleCount - beforeFcEnter.toggleCount }
    check(afterFcEnter.toggleCount - beforeFcEnter.toggleCount === 1 && fcDeskInfo.mode === 'desk' && fcDeskInfo.pressed === 'true' && fcDeskInfo.thumbTransform === 'matrix(1, 0, 0, 1, 48, 0)' && isHighlight(fcDesk.thumb.backgroundColor) && isButtonFace(fcDesk.button.backgroundColor) && fcDesk.thumb.boxShadow === 'none', 'FC real Enter toggles once to Desk: Highlight-family thumb slides (Edge focused accent 0,120,212 accepted), ButtonFace-family fill, pressed=true', { fcDeskInfo, fcDesk: fcDesk.thumb, buttonBg: fcDesk.button.backgroundColor, sys })
    check(fcDesk.desk.color === sys.HighlightText && fcDesk.desk.fontWeight === '600' && fcDesk.chat.color === sys.ButtonText && fcDesk.chat.fontWeight === '500' && fcDesk.deskPip.backgroundColor === sys.HighlightText && fcDesk.chatPip.content === 'none', 'FC Desk: selected desk label HighlightText 600 + pip; chat unselected ButtonText', { desk: fcDesk.desk, chat: fcDesk.chat, pip: fcDesk.deskPip })
    await shot('forced-colors-desk-focus')

    // FC hover/active keep system colours, no added background/shadow.
    const fcBtn = await rect('.dh-mode-button')
    await page.mouse.move(fcBtn.left + 20, fcBtn.top + 19)
    await settle(120)
    const fcHover = await readRawSet()
    await page.mouse.down()
    await page.waitForTimeout(120)
    const fcActive = await readRawSet()
    await page.mouse.up()
    await settle(160)
    const afterFcClick = await state()
    readings.forcedColors.hoverActive = { fcHover: { buttonBg: fcHover.button.backgroundColor, border: fcHover.button.borderTopColor, thumbBg: fcHover.thumb.backgroundColor, shadow: fcHover.thumb.boxShadow }, fcActive: { buttonBg: fcActive.button.backgroundColor, border: fcActive.button.borderTopColor, thumbBg: fcActive.thumb.backgroundColor, shadow: fcActive.thumb.boxShadow }, delta: afterFcClick.toggleCount - afterFcEnter.toggleCount }
    check(isButtonFace(fcHover.button.backgroundColor) && fcHover.button.borderTopColor === sys.ButtonText && isHighlight(fcHover.thumb.backgroundColor) && fcHover.thumb.boxShadow === 'none' && isButtonFace(fcActive.button.backgroundColor) && fcActive.button.borderTopColor === sys.ButtonText && isHighlight(fcActive.thumb.backgroundColor) && fcActive.thumb.boxShadow === 'none', 'FC hover/active: ButtonFace-family + ButtonText + Highlight-family only, no extra background/shadow', readings.forcedColors.hoverActive)
    check(afterFcClick.toggleCount - afterFcEnter.toggleCount === 1 && afterFcClick.props.selected === false, 'FC real click flips Desk->Chat once', { afterFcClick })

    // FC inserted badge + status glyph: system colours + 2px outline, no overlap, text stays readable.
    await configure({ props: { ready: true, selected: true, inserted: true, notice: uiZh.whaleInserted }, reset: true })
    await page.mouse.move(4, 4)
    await settle(160)
    const fcInserted = await page.evaluate(() => {
      const cs = el => getComputedStyle(el)
      const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
      const badge = document.querySelector('.dh-mode-badge'), glyph = document.querySelector('.dh-mode-status-glyph'), thumb = document.querySelector('.dh-mode-thumb'), status = document.querySelector('.dh-mode-status'), text = document.querySelector('.dh-mode-status-text')
      const labels = [...document.querySelectorAll('.dh-mode-label')].map(l => ({ mode: l.dataset.mode, text: l.textContent, color: cs(l).color, weight: cs(l).fontWeight, rect: box(l), adjust: cs(l).forcedColorAdjust }))
      const labelTexts = [...document.querySelectorAll('.dh-mode-label')].map(l => { const range = document.createRange(); range.selectNodeContents(l); const br = range.getBoundingClientRect(); return { mode: l.dataset.mode, left: br.left, top: br.top, right: br.right, bottom: br.bottom, width: br.width, height: br.height } })
      return { badge: badge ? { text: badge.textContent, hidden: badge.getAttribute('aria-hidden'), bg: cs(badge).backgroundColor, color: cs(badge).color, outline: cs(badge).outline, outlineColor: cs(badge).outlineColor, outlineWidth: cs(badge).outlineWidth, outlineStyle: cs(badge).outlineStyle, outlineOffset: cs(badge).outlineOffset, shadow: cs(badge).boxShadow, rect: box(badge), adjust: cs(badge).forcedColorAdjust } : null,
        glyph: glyph ? { text: glyph.textContent, hidden: glyph.getAttribute('aria-hidden'), bg: cs(glyph).backgroundColor, color: cs(glyph).color, outlineColor: cs(glyph).outlineColor, outlineWidth: cs(glyph).outlineWidth, outlineOffset: cs(glyph).outlineOffset, shadow: cs(glyph).boxShadow, rect: box(glyph) } : null,
        button: box(document.querySelector('.dh-mode-button')), thumb: box(thumb), status: { ...box(status), color: cs(status).color }, text: text?.textContent ?? '', textColor: text ? cs(text).color : null, textWidth: text ? text.scrollWidth : null, textClient: text ? text.clientWidth : null, labelTexts, labels }
    })
    readings.forcedColors.inserted = fcInserted
    check(fcInserted.badge && fcInserted.badge.text === '✓' && fcInserted.badge.hidden === 'true' && isButtonFace(fcInserted.badge.bg) && fcInserted.badge.color === sys.ButtonText && fcInserted.badge.outlineStyle === 'solid' && fcInserted.badge.outlineWidth === '2px' && fcInserted.badge.outlineColor === sys.ButtonText && fcInserted.badge.outlineOffset === '0px' && fcInserted.badge.shadow === 'none', 'FC badge: ButtonFace bg, ButtonText ✓, 2px ButtonText outline offset 0, no shadow', fcInserted.badge)
    check(fcInserted.badge && fcInserted.badge.adjust === 'auto' && fcInserted.badge.rect.width >= 13 && fcInserted.badge.rect.height === 13 && fcInserted.labelTexts.every(t => overlapArea(fcInserted.badge.rect, t) === 0) && overlapArea(fcInserted.badge.rect, fcInserted.status) === 0 && fcInserted.badge.rect.right <= fcInserted.thumb.right + 8.01 && fcInserted.badge.rect.top >= fcInserted.thumb.top - 9, 'FC badge 13x13 at top-right; distinct system colours + outline remain visible above the Highlight thumb; does not cover either label text or the status row (no swallowed glyph)', { badge: fcInserted.badge.rect, text: fcInserted.labelTexts, status: fcInserted.status })
    check(fcInserted.glyph && fcInserted.glyph.text === '✓' && fcInserted.glyph.hidden === 'true' && isButtonFace(fcInserted.glyph.bg) && fcInserted.glyph.color === sys.ButtonText && fcInserted.glyph.outlineWidth === '2px' && fcInserted.glyph.outlineColor === sys.ButtonText && fcInserted.glyph.outlineOffset === '0px' && fcInserted.glyph.shadow === 'none', 'FC status glyph: ButtonFace/ButtonText + 2px ButtonText outline, balanced against Highlight thumb', fcInserted.glyph)
    check(fcInserted.labels[1].color === sys.HighlightText && fcInserted.labels[0].color === sys.ButtonText && fcInserted.status.color === sys.ButtonText && fcInserted.text === uiZh.whaleInserted && fcInserted.textColor === sys.ButtonText && fcInserted.textWidth <= fcInserted.textClient + 1, 'FC inserted: Desk selected HighlightText on Highlight thumb, Chat ButtonText, status text ButtonText and not clipped', fcInserted)
    const fcInsertedStatusOverlap = fcInserted.status.top >= fcInserted.button.bottom + 6 - 0.01 && overlapArea(fcInserted.status, fcInserted.button) === 0 && fcInserted.status.height >= 18 && fcInserted.glyph.rect.left >= fcInserted.status.left && fcInserted.glyph.rect.right <= fcInserted.status.right
    check(fcInsertedStatusOverlap, 'FC inserted status row sits 6px below the toolbar button (no overlap) with the 13x13 status glyph inside the row', { button: fcInserted.button, status: fcInserted.status, glyph: fcInserted.glyph.rect })
    await shot('forced-colors-inserted')

    // FC disabled.
    await configure({ props: { ready: false, selected: false, notice: uiZh.whaleMissing }, reset: true })
    await page.mouse.move(4, 4)
    await settle(120)
    const fcDisabled = await readRawSet()
    const fcDisabledInfo = await page.evaluate(() => {
      const b = document.querySelector('.dh-mode-button'), status = document.querySelector('.dh-mode-status'), glyph = status.querySelector('.dh-mode-status-glyph'), cs = el => getComputedStyle(el)
      return { cursor: cs(b).cursor, disabled: b.disabled, pressed: b.getAttribute('aria-pressed'), mode: b.getAttribute('data-mode'), statusColor: cs(status).color, glyph: glyph ? { bg: cs(glyph).backgroundColor, color: cs(glyph).color, outline: cs(glyph).outlineColor } : null }
    })
    readings.forcedColors.disabled = { fcDisabled, fcDisabledInfo }
    check(fcDisabledInfo.disabled && fcDisabledInfo.pressed === 'false' && fcDisabledInfo.mode === 'chat' && fcDisabledInfo.cursor === 'not-allowed' && isButtonFace(fcDisabled.button.backgroundColor) && isGray(fcDisabled.button.borderTopColor) && isGray(fcDisabled.thumb.backgroundColor) && fcDisabled.thumb.boxShadow === 'none' && isGray(fcDisabled.button.color), 'FC disabled: ButtonFace field, GrayText border/thumb/text, not-allowed, no thumb shadow', { button: fcDisabled.button, thumb: fcDisabled.thumb, info: fcDisabledInfo })
    check(fcDisabled.chat.color === sys.Canvas && isGray(fcDisabled.desk.color), 'FC disabled: selected Chat label Canvas (kept above GrayText thumb), unselected Desk label GrayText', { chat: fcDisabled.chat.color, desk: fcDisabled.desk.color, sys })
    check(fcDisabled.chatPip.backgroundColor === sys.Canvas && fcDisabled.deskPip.content === 'none' && fcDisabledInfo.statusColor === sys.ButtonText && fcDisabledInfo.glyph && fcDisabledInfo.glyph.bg !== '' && fcDisabledInfo.glyph.color === sys.ButtonText, 'FC disabled: Canvas pip on GrayText thumb, status text ButtonText, status glyph ButtonText', fcDisabledInfo)
    await shot('forced-colors-disabled')
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' })
    await settle(120)

    // ---------- F. widths x locales x empty/long-alert layout; native New Session intact; rail / inline / unmount ----------
    const measure = () => page.evaluate(() => {
      const R = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
      const S = sel => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight } }
      const textRect = sel => { const el = document.querySelector(sel); if (!el) return null; const range = document.createRange(); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const node = walker.nextNode(); if (!node) return null; range.selectNodeContents(node); const r = range.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
      const CS = sel => { const el = document.querySelector(sel); if (!el) return null; return getComputedStyle(el) }
      const hit = (x, y) => { const el = document.elementFromPoint(x, y); if (!el) return { tag: 'NULL', cls: '', id: null, button: false, inList: false, inToggle: false, inNew: false }; const b = el.closest && el.closest('.dh-mode-button'); const t = el.closest && el.closest('#host-toggle'); const l = el.closest && el.closest('#host-list'); const n = el.closest && el.closest('#host-new'); return { tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '', id: el.id || null, button: !!b, inList: !!l, inToggle: !!t, inNew: !!n } }
      const wrap = document.querySelector('.dh-mode-session'), wrapCS = wrap ? getComputedStyle(wrap) : null
      const status = document.querySelector('.dh-mode-status'), statusCS = status ? getComputedStyle(status) : null
      const button = document.querySelector('.dh-mode-button'), btnCS = button ? getComputedStyle(button) : null
      const labels = [...document.querySelectorAll('.dh-mode-label')].map(l => ({ mode: l.dataset.mode, rect: R(`.dh-mode-label[data-mode="${l.dataset.mode}"]`), text: textRect(`.dh-mode-label[data-mode="${l.dataset.mode}"]`), scroll: S(`.dh-mode-label[data-mode="${l.dataset.mode}"]`), color: getComputedStyle(l).color, weight: getComputedStyle(l).fontWeight }))
      const toggle = document.querySelector('#host-toggle'), toggleCS = toggle ? getComputedStyle(toggle) : null
      const brand = document.querySelector('#host-brand'), brandCS = brand ? getComputedStyle(brand) : null
      const newBtn = document.querySelector('#host-new'), newCS = newBtn ? getComputedStyle(newBtn) : null
      const toggleR = R('#host-toggle'), newR = R('#host-new'), btnR = R('.dh-mode-button'), statusR = R('.dh-mode-status')
      const toggleHits = toggleR ? [['center', toggleR.left + 14, toggleR.top + 14], ['tl', toggleR.left + 2, toggleR.top + 2], ['tr', toggleR.right - 2, toggleR.top + 2], ['bl', toggleR.left + 2, toggleR.bottom - 2], ['br', toggleR.right - 2, toggleR.bottom - 2]].map(([name, x, y]) => ({ name, ...hit(x, y) })) : []
      const listR = R('#host-list')
      const statusTextEl = document.querySelector('.dh-mode-status-text'), glyphEl = document.querySelector('.dh-mode-status-glyph')
      return {
        frame: R('#frame'), wrap: R('.dh-mode-session'), newBtn: newR, newLabel: R('#host-new .wtg9ga_newSessionLabel'), newText: textRect('#host-new .wtg9ga_newSessionLabel'), btn: btnR, seat: R('.dh-mode-seat'), thumb: R('.dh-mode-thumb'), labels, status: statusR, statusGlyph: R('.dh-mode-status-glyph'), statusTextRect: R('.dh-mode-status-text'), toggle: toggleR, toggleHits, brand: R('#host-brand'), mark: R('#slot-mark .dh-home-mark'), signature: R('.dh-home-signature'), list: listR, row: R('.wtg9ga_newSessionRow'),
        scroll: { frame: S('#frame'), wrap: S('.dh-mode-session'), status: S('.dh-mode-status'), newBtn: S('#host-new'), statusText: S('.dh-mode-status-text') },
        style: { wrap: wrapCS ? { display: wrapCS.display, gridTemplateColumns: wrapCS.gridTemplateColumns, columnGap: wrapCS.columnGap, rowGap: wrapCS.rowGap, paddingBottom: wrapCS.paddingBottom, alignItems: wrapCS.alignItems, width: wrapCS.width, height: wrapCS.height } : null,
          status: statusCS ? { position: statusCS.position, display: statusCS.display, color: statusCS.color, width: statusCS.width, height: statusCS.height, overflow: statusCS.overflow, clipPath: statusCS.clipPath, whiteSpace: statusCS.whiteSpace, fontWeight: statusCS.fontWeight, fontSize: statusCS.fontSize, lineHeight: statusCS.lineHeight, overflowWrap: statusCS.overflowWrap, gridColumn: statusCS.gridColumn, pointerEvents: statusCS.pointerEvents } : null,
          button: btnCS ? { backgroundColor: btnCS.backgroundColor, borderTopColor: btnCS.borderTopColor, borderRadius: btnCS.borderRadius, cursor: btnCS.cursor } : null,
          newBtn: newCS ? { backgroundColor: newCS.backgroundColor, borderTopColor: newCS.borderTopColor, borderTopWidth: newCS.borderTopWidth, borderRadius: newCS.borderRadius, color: newCS.color, height: newCS.height, fontSize: newCS.fontSize, fontWeight: newCS.fontWeight, fontFamily: newCS.fontFamily, paddingLeft: newCS.paddingLeft, paddingRight: newCS.paddingRight, overflow: newCS.overflow } : null,
          toggle: toggleCS ? { opacity: toggleCS.opacity, visibility: toggleCS.visibility, width: toggleCS.width, height: toggleCS.height } : null,
          brand: brandCS ? { flexGrow: brandCS.flexGrow, flexShrink: brandCS.flexShrink, flexBasis: brandCS.flexBasis, overflow: brandCS.overflow, marginRight: brandCS.marginRight, outlineStyle: brandCS.outlineStyle, outlineWidth: brandCS.outlineWidth } : null },
        glyphStyle: glyphEl ? { bg: getComputedStyle(glyphEl).backgroundColor, color: getComputedStyle(glyphEl).color, shadow: getComputedStyle(glyphEl).boxShadow, radius: getComputedStyle(glyphEl).borderRadius, fontWeight: getComputedStyle(glyphEl).fontWeight, text: glyphEl.textContent } : null,
        statusRole: status ? { role: status.getAttribute('role'), live: status.getAttribute('aria-live'), atomic: status.getAttribute('aria-atomic'), dataInline: status.getAttribute('data-inline'), text: status.querySelector('.dh-mode-status-text')?.textContent ?? '', glyph: glyphEl?.textContent ?? null } : null,
        dom: { wrapperChildren: wrap ? [...wrap.children].map(el => el.id || el.className || el.tagName) : [], wrapperContainsNew: wrap ? wrap.contains(newBtn) : false, wrapperContainsButton: wrap ? wrap.contains(button) : false, brandContainsButton: brand ? brand.contains(button) : false, buttonInsideButton: !!(button && button.closest('.dh-mode-button') !== button), seatCount: document.querySelectorAll('.dh-mode-seat').length, buttonCount: document.querySelectorAll('.dh-mode-button').length, statusCount: document.querySelectorAll('.dh-mode-status').length, modeCssPresent: [...document.querySelectorAll('style')].some(s => s.textContent.includes('.dh-mode-button')), anchor: !!document.querySelector('.dh-home-anchor'), newTag: newBtn?.tagName ?? null, newClass: newBtn?.className ?? null, seatDataset: document.querySelector('.dh-mode-seat')?.getAttribute('data-inline') ?? null, seatTag: document.querySelector('.dh-mode-seat')?.tagName ?? null },
        hit: { nextListFirstPixel: listR && btnR ? { y: listR.top + 0.5, chat: hit(btnR.left + 25, listR.top + 0.5), desk: hit(btnR.left + 75, listR.top + 0.5), atListCenter: hit(listR.left + 20, listR.top + 0.5) } : null, bandTop: btnR ? hit(btnR.left + 25, btnR.top - 2.5) : null, bandTopDesk: btnR ? hit(btnR.left + 75, btnR.top - 2.5) : null, bandBottom: btnR ? hit(btnR.left + 25, btnR.bottom + 2.5) : null, newRightBoundary: btnR && newR ? hit(newR.right - 0.5, btnR.top + btnR.height / 2) : null, bandLeft: btnR ? hit(btnR.left - 2.5, btnR.top + btnR.height / 2) : null },
      }
    })
    const widths = [264, 280, 300, 340, 420]
    const geometry = { empty: {}, alert: {}, inline: {}, rail: {}, unmount: {} }
    await page.evaluate(() => window.__probe.setWidth(280))
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
    const baseline = await measure()
    readings.geometry.baseline280 = baseline
    // Native fixture comparison: our CSS must not restyle the native brand / New Session.
    const nativeCompare = await page.evaluate(() => {
      const cs = sel => getComputedStyle(document.querySelector(sel))
      const pick = prefix => ({ backgroundColor: cs(prefix).backgroundColor, borderTopColor: cs(prefix).borderTopColor, borderTopWidth: cs(prefix).borderTopWidth, borderRadius: cs(prefix).borderRadius, color: cs(prefix).color, height: cs(prefix).height, fontSize: cs(prefix).fontSize, fontWeight: cs(prefix).fontWeight, fontFamily: cs(prefix).fontFamily, paddingLeft: cs(prefix).paddingLeft, paddingRight: cs(prefix).paddingRight, overflow: cs(prefix).overflow })
      const brandPick = prefix => ({ flexGrow: cs(prefix).flexGrow, flexShrink: cs(prefix).flexShrink, flexBasis: cs(prefix).flexBasis, overflow: cs(prefix).overflow, marginRight: cs(prefix).marginRight })
      return { newHost: pick('#host-new'), newNative: pick('#native-frame .wtg9ga_newSession'), brandHost: brandPick('#host-brand'), brandNative: brandPick('#native-brand'), pluginRules: [...document.querySelectorAll('style')].some(s => /button:has\(\.dh-home-signature\)|span:has\(\.dh-home-signature\)|:is\(button,span\):has|position-anchor|dh-home-anchor/.test(s.textContent)), brandMatchesHas: document.querySelector('#native-brand').matches(':has(.dh-home-signature)') }
    })
    readings.geometry.nativeCompare = nativeCompare
    check(JSON.stringify(nativeCompare.newHost) === JSON.stringify(nativeCompare.newNative), 'native New Session computed style is byte-identical to the untouched native fixture (host DOM/CSS not restyled)', nativeCompare)
    check(JSON.stringify(nativeCompare.brandHost) === JSON.stringify(nativeCompare.brandNative) && !nativeCompare.brandMatchesHas && !nativeCompare.pluginRules, 'native brand keeps host flex/layout; no :has/anchor overrides or branded injection', nativeCompare)
    check(baseline.wrap && near(baseline.wrap.width, 256) && near(baseline.wrap.left, 12) && near(baseline.wrap.right, 268) && near(baseline.wrap.height, 41), 'W=280: HOC wrapper owns the row x12..268 (256px), empty height 41', baseline.wrap)
    check(baseline.newBtn && near(baseline.newBtn.left, 12) && near(baseline.newBtn.width, 144) && near(baseline.newBtn.height, 38) && near(baseline.newBtn.top, baseline.wrap.top) && baseline.newBtn.right < baseline.btn.left, 'W=280: native New Session is 144x38 (256-8-104) in column 1, untouched', baseline.newBtn)
    check(baseline.btn && near(baseline.btn.left, 164) && near(baseline.btn.width, 104) && near(baseline.btn.height, 38) && near(baseline.btn.right, 268) && near(baseline.btn.top, baseline.wrap.top) && near(baseline.btn.bottom, baseline.newBtn.bottom), 'W=280: single 104x38 toggle button in column 2, 8px gap, same top/bottom as New Session', baseline.btn)
    check(baseline.style.wrap && baseline.style.wrap.display === 'grid' && baseline.style.wrap.gridTemplateColumns === '144px 104px' && baseline.style.wrap.columnGap === '8px' && baseline.style.wrap.rowGap === '6px' && baseline.style.wrap.paddingBottom === '3px' && baseline.style.wrap.alignItems === 'center', 'wrapper is two-column grid minmax(0,1fr) auto, gap 8, row-gap 6, padding-bottom 3, align center', baseline.style.wrap)
    check(baseline.statusRole && baseline.statusRole.role === 'status' && baseline.statusRole.live === 'polite' && baseline.statusRole.atomic === 'true' && baseline.statusRole.text === '' && baseline.style.status.position === 'absolute' && baseline.style.status.width === '1px' && baseline.style.status.height === '1px' && baseline.style.status.overflow === 'hidden' && baseline.style.status.clipPath === 'inset(50%)' && baseline.style.status.whiteSpace === 'nowrap' && baseline.style.status.gridColumn === '1 / -1', 'empty live status stays in DOM/AX, clipped sr-only, takes no row space; grid-column 1 / -1', baseline.style.status)
    check(baseline.dom.wrapperContainsNew && baseline.dom.wrapperContainsButton && !baseline.dom.brandContainsButton && baseline.dom.seatCount === 1 && baseline.dom.buttonCount === 1 && baseline.dom.statusCount === 1 && baseline.dom.newTag === 'BUTTON' && baseline.dom.newClass === 'wtg9ga_newSession', 'wrapper holds native New Session + our seat/button/status; native New Session is not inside our button; one button/seat/status total', baseline.dom)
    check(!intersects(baseline.toggle, baseline.wrap) && !intersects(baseline.toggle, baseline.newBtn) && !intersects(baseline.toggle, baseline.btn) && !intersects(baseline.toggle, baseline.brand) && !intersects(baseline.brand, baseline.wrap) && baseline.toggleHits.every(entry => entry.inToggle === true), 'native collapse toggle box disjoint from brand, wrapper, New Session and mode button; toggle hit at center/corners (svg counts via closest #host-toggle)', { toggle: baseline.toggle, brand: baseline.brand, wrap: baseline.wrap, toggleHits: baseline.toggleHits })
    check(baseline.signature && baseline.brand && baseline.signature.right <= baseline.brand.right + 0.51 && baseline.list && near(baseline.list.top, baseline.wrap.bottom + 6), 'brand signature fits the native brand box; host list begins after wrapper + 6px host margin', { signature: baseline.signature, brand: baseline.brand, list: baseline.list, wrapBottom: baseline.wrap.bottom })
    check(baseline.hit.nextListFirstPixel && baseline.hit.nextListFirstPixel.chat && baseline.hit.nextListFirstPixel.chat.inList && !baseline.hit.nextListFirstPixel.chat.button && baseline.hit.nextListFirstPixel.desk && baseline.hit.nextListFirstPixel.desk.inList && !baseline.hit.nextListFirstPixel.desk.button && baseline.hit.bandTop && baseline.hit.bandTop.button && baseline.hit.bandTopDesk && baseline.hit.bandTopDesk.button && baseline.hit.bandBottom && baseline.hit.bandBottom.button, 'hit band stops at the wrapper bottom: 2.5px outside button is ours, next list first pixel is the host list, never the button', baseline.hit)
    check(baseline.newBtn && baseline.btn && baseline.btn.left - baseline.newBtn.right >= 7.99 && baseline.hit.newRightBoundary && baseline.hit.newRightBoundary.inNew && !baseline.hit.newRightBoundary.button && baseline.hit.bandLeft && baseline.hit.bandLeft.button && !baseline.hit.bandLeft.inNew && baseline.hit.bandTop && baseline.hit.bandTop.button && !baseline.hit.bandTop.inNew, 'the toggle only extends its hit band 3px into the 8px gap/row margin: the native New Session right pixel stays host-owned (5px clearance) and the upward band stays inside the toolbar row, never on native New Session', { newRight: baseline.newBtn.right, btnLeft: baseline.btn.left, gap: baseline.btn.left - baseline.newBtn.right, newRightBoundary: baseline.hit.newRightBoundary, bandLeft: baseline.hit.bandLeft, bandTop: baseline.hit.bandTop })

    for (const lang of ['zh', 'en']) {
      const words = lang === 'en' ? { Missing: uiEn.whaleMissing, Inserted: uiEn.whaleInserted, chat: 'Chat', desk: 'Desk', labels: ['Chat', 'Desk'] } : { Missing: uiZh.whaleMissing, Inserted: uiZh.whaleInserted, chat: '聊天', desk: '工作台', labels: ['聊天', '工作台'] }
      for (const width of widths) {
        await page.evaluate(w => window.__probe.setWidth(w), width)
        await resetPointer({ lang, theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
        await settle(80)
        const empty = await measure()
        geometry.empty[`${width}-${lang}`] = empty
        const wrapW = width - 24, nativeW = wrapW - 8 - 104
        check(near(empty.wrap.width, wrapW) && near(empty.wrap.left, 12) && near(empty.wrap.right, width - 12) && near(empty.wrap.height, 41), `W=${width} ${lang} empty: wrapper ${wrapW}px wide at x12, height 41 (toolbar 38 + 3 bottom padding)`, empty.wrap)
        check(near(empty.newBtn.width, nativeW) && near(empty.newBtn.height, 38) && near(empty.newBtn.height, empty.btn.height) && near(empty.newBtn.top, empty.btn.top) && near(empty.newBtn.left, 12) && near(empty.newBtn.right + 8, empty.btn.left) && near(empty.btn.width, 104) && near(empty.btn.height, 38) && near(empty.btn.right, empty.wrap.right), `W=${width} ${lang}: native New Session keeps ${nativeW}x38 remainder; toggle 104x38 right at 8px gap, same top/bottom`, { newBtn: empty.newBtn, btn: empty.btn, wrap: empty.wrap })
        check(empty.style.newBtn && empty.style.newBtn.backgroundColor === nativeCompare.newHost.backgroundColor && empty.style.newBtn.borderTopColor === nativeCompare.newHost.borderTopColor && empty.style.newBtn.borderTopWidth === nativeCompare.newHost.borderTopWidth && empty.style.newBtn.borderRadius === nativeCompare.newHost.borderRadius && empty.style.newBtn.color === nativeCompare.newHost.color && empty.style.newBtn.height === '38px' && empty.style.newBtn.fontWeight === nativeCompare.newHost.fontWeight, `W=${width} ${lang}: native New Session keeps the host fixture computed colours/border/radius/type + 38px height`, empty.style.newBtn)
        check(empty.btn && empty.style.button && empty.style.button.backgroundColor === EXPECT.light.field && empty.style.button.borderTopColor === EXPECT.light.border && empty.style.button.borderRadius === '10px', `W=${width} ${lang}: toggle keeps soft brand field + slate border + radius 10`, empty.style.button)
        check(empty.newText && empty.newBtn && empty.newText.left >= empty.newBtn.left - 0.01 && empty.newText.right <= empty.newBtn.right + 0.01 && empty.newText.width > 0 && empty.newBtn.width >= 128, `W=${width} ${lang}: native New Session label fits completely (button >= 128px)`, { newBtn: empty.newBtn, newText: empty.newText })
        check(empty.labels.length === 2 && empty.labels.every((l, i) => near(l.rect.width, 48) && near(l.rect.height, 30) && l.rect.left >= empty.btn.left && l.rect.right <= empty.btn.right && l.text && l.text.left >= l.rect.left - 0.01 && l.text.right <= l.rect.right + 0.01 && l.scroll.scrollWidth <= l.scroll.clientWidth + 1), `W=${width} ${lang}: both labels stay 48x30, text (${words.labels.join('/')}) fits inside its cell without clipping/overflow`, empty.labels)
        check(empty.labels[0].color === EXPECT.light.ink && empty.labels[0].weight === '600' && empty.labels[1].color === EXPECT.light.secondary && empty.labels[1].weight === '500' && empty.labels[0].text && near(empty.labels[0].text.width > 0 ? 1 : 0, 1), `W=${width} ${lang}: selected Chat ink 600, unselected Desk secondary 500`, empty.labels)
        check(empty.scroll.wrap.scrollWidth <= empty.scroll.wrap.clientWidth + 4.01 && empty.scroll.frame.scrollWidth <= empty.scroll.frame.clientWidth + 1 && empty.scroll.newBtn.scrollWidth <= empty.scroll.newBtn.clientWidth + 1, `W=${width} ${lang}: no horizontal overflow (wrapper scrollWidth may exceed only by the intentional 3px right hit band)`, empty.scroll)
        check(empty.style.status.position === 'absolute' && empty.style.status.width === '1px' && empty.style.status.height === '1px' && empty.style.status.clipPath === 'inset(50%)' && empty.style.status.overflow === 'hidden' && empty.statusRole && empty.statusRole.role === 'status' && empty.statusRole.live === 'polite' && empty.statusRole.atomic === 'true' && empty.statusRole.text === '' && empty.statusRole.dataInline === null, `W=${width} ${lang}: empty status stays clipped sr-only live region (role=status, polite, atomic), no height`, empty.style.status)
        check(empty.glyphStyle === null && empty.labels.every(l => !intersects(l.rect, empty.status)) && empty.btn.bottom <= empty.wrap.bottom + 0.01 && !intersects(empty.btn, empty.newBtn), `W=${width} ${lang}: empty row has no glyph/status box; toolbar controls are disjoint and inside wrapper`, { btn: empty.btn, newBtn: empty.newBtn, status: empty.status })

        // Non-empty long alert on its own full-width row under the toolbar.
        await configure({ props: { ready: true, selected: false, alert: LONG_ALERT[lang] } })
        await away()
        await settle(160)
        const alert = await measure()
        geometry.alert[`${width}-${lang}`] = alert
        const alertLines = Math.round(alert.status.height / 18)
        check(alert.status && alert.status.left === alert.wrap.left && alert.status.right === alert.wrap.right && near(alert.status.width, alert.wrap.width) && alert.status.top >= alert.btn.bottom + 6 - 0.01 && near(alert.status.top, alert.newBtn.bottom + 6) && alert.style.status.gridColumn === '1 / -1', `W=${width} ${lang} alert: status is its own full-width grid row (${alert.status.width}px) 6px below the toolbar`, { status: alert.status, btn: alert.btn, wrap: alert.wrap })
        check(alertLines >= 1 && near(alert.status.height, alertLines * 18) && near(alert.wrap.height, 38 + 6 + alert.status.height + 3, 0.6), `W=${width} ${lang} alert: status ${alertLines} line(s) x 18px; wrapper height = 38 + 6 + ${alert.status.height} + 3 = ${alert.wrap.height}`, { wrap: alert.wrap, status: alert.status, lines: alertLines })
        check(alert.style.status.display === 'flex' && alert.style.status.position === 'static' && alert.style.status.color === EXPECT.light.secondary && alert.style.status.fontWeight === '500' && alert.style.status.fontSize === '12px' && alert.style.status.lineHeight === '18px' && alert.style.status.whiteSpace === 'normal' && alert.style.status.overflowWrap === 'anywhere' && alert.style.status.clipPath === 'none' && alert.style.status.pointerEvents === 'none', `W=${width} ${lang} alert: visible status secondary ink 12/18 500, wraps anywhere, pointer-events none`, alert.style.status)
        check(alert.scroll.status.scrollWidth <= alert.scroll.status.clientWidth + 1 && alert.scroll.wrap.scrollWidth <= alert.scroll.wrap.clientWidth + 4.01 && alert.scroll.frame.scrollWidth <= alert.scroll.frame.clientWidth + 1 && alert.scroll.statusText.scrollWidth <= alert.scroll.statusText.clientWidth + 1, `W=${width} ${lang} alert: long message wraps inside the width; no horizontal overflow (wrapper scrollWidth may exceed only by the intentional 3px right hit band)`, { status: alert.scroll.status, wrap: alert.scroll.wrap, text: alert.scroll.statusText })
        check(alert.statusRole && alert.statusRole.text === LONG_ALERT[lang] && alert.statusRole.role === 'status' && alert.statusRole.live === 'polite' && alert.statusRole.atomic === 'true' && alert.glyphStyle && alert.glyphStyle.text === '!' && alert.glyphStyle.bg === EXPECT.light.ink && alert.glyphStyle.color === EXPECT.light.onInk && alert.glyphStyle.radius === '50%' && alert.glyphStyle.shadow.includes('1.5px') && alert.glyphStyle.shadow.includes(EXPECT.light.sidebar), `W=${width} ${lang} alert: full alert text in live region with 13x13 ink ! glyph on 1.5px sidebar ring`, alert.statusRole)
        check(alert.statusGlyph && near(alert.statusGlyph.width, 13) && near(alert.statusGlyph.height, 13) && alert.statusGlyph.left === alert.status.left && alert.statusTextRect && alert.statusTextRect.left >= alert.statusGlyph.right + 6 - 0.01 && alert.statusTextRect.right <= alert.status.right + 0.01, `W=${width} ${lang} alert: status glyph 13x13 at row start, 6px gap, text wraps within full width`, { glyph: alert.statusGlyph, text: alert.statusTextRect, status: alert.status })
        check(near(alert.btn.left, empty.btn.left) && near(alert.btn.top, empty.btn.top) && near(alert.btn.width, 104) && near(alert.btn.height, 38) && near(alert.newBtn.width, nativeW) && near(alert.newBtn.height, 38) && near(alert.newBtn.top, empty.newBtn.top) && !intersects(alert.btn, alert.status) && !intersects(alert.newBtn, alert.status), `W=${width} ${lang} alert: alert row never squeezes, moves or covers the toggle or native New Session`, { btn: alert.btn, newBtn: alert.newBtn, status: alert.status, emptyBtn: empty.btn })
        check(alert.hit.nextListFirstPixel && alert.hit.nextListFirstPixel.chat.inList && !alert.hit.nextListFirstPixel.chat.button && alert.hit.nextListFirstPixel.desk.inList && !alert.hit.nextListFirstPixel.desk.button && near(alert.list.top, alert.wrap.bottom + 6, 0.51), `W=${width} ${lang} alert: host list follows the grown wrapper + 6px margin; its first pixel is never the toggle hit band`, { list: alert.list, wrapBottom: alert.wrap.bottom, hit: alert.hit.nextListFirstPixel })
        const clickedBefore = await state()
        const alertHit = await page.evaluate(([x, y]) => window.__hit(x, y), [alert.btn.left + alert.btn.width / 2, alert.btn.top + alert.btn.height / 2])
        await page.mouse.click(alert.btn.left + alert.btn.width / 2, alert.btn.top + alert.btn.height / 2)
        await settle(240)
        const clickedAfter = await state()
        check(clickedAfter.toggleCount - clickedBefore.toggleCount === 1 && clickedAfter.props.selected === true && alertHit && alertHit.button === 'chat', `W=${width} ${lang} alert: button still fully clickable in the middle while the message is visible`, { before: clickedBefore, after: clickedAfter, alertHit })
        if ((width === 264 && lang === 'zh') || (width === 280 && lang === 'en') || (width === 420 && lang === 'zh')) await shot(`width-${width}-${lang}-alert`)
      }
    }
    readings.geometry.emptyWidths = geometry.empty
    readings.geometry.alertWidths = geometry.alert

    // Titlebar toggle hit samples at all widths, plus non-titlebar host layout (Web/macOS) untouched.
    await page.evaluate(() => window.__probe.setWidth(280))
    await resetPointer({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true })
    const nonTitle = {}
    for (const width of [264, 280, 420]) {
      await page.evaluate(w => window.__probe.setWidth(w), width)
      await settle(60)
      const titleM = await measure()
      check(near(titleM.toggle.width, 28) && near(titleM.toggle.left, 12) && near(titleM.toggle.right, 40) && near(titleM.toggle.top, 5) && near(titleM.toggle.bottom, 33) && titleM.toggleHits.every(h => h.inToggle === true), `W=${width} titlebar: native toggle stays 28x28 at x12..40 y5..33 and hit at center/corners`, { toggle: titleM.toggle, hits: titleM.toggleHits })
      check(!intersects(titleM.toggle, titleM.wrap) && !intersects(titleM.toggle, titleM.btn) && !intersects(titleM.toggle, titleM.newBtn) && !intersects(titleM.toggle, titleM.brand), `W=${width} titlebar: toggle disjoint from brand, wrapper, New Session and mode button`, { toggle: titleM.toggle, wrap: titleM.wrap, btn: titleM.btn })
      await configure({ titlebar: false })
      await settle(80)
      const rowM = await measure()
      nonTitle[width] = rowM
      check(near(rowM.toggle.width, 28) && near(rowM.toggle.left, width - 36) && near(rowM.toggle.right, width - 8) && rowM.toggleHits.every(h => h.inToggle === true), `W=${width} no titlebar: native toggle stays at right edge x=${width - 36}..${width - 8}, hit at center/corners`, { toggle: rowM.toggle, hits: rowM.toggleHits })
      check(rowM.brand && near(rowM.brand.width, width - 60) && rowM.brand.right <= rowM.toggle.left - 8 + 0.01 && rowM.signature.right <= rowM.brand.right + 0.01 && !intersects(rowM.brand, rowM.toggle) && !intersects(rowM.toggle, rowM.wrap) && !intersects(rowM.toggle, rowM.btn) && !intersects(rowM.toggle, rowM.newBtn), `W=${width} no titlebar: native brand keeps flex:1 width ${width - 60} beside toggle; toggle disjoint from plugin wrapper rows`, { brand: rowM.brand, toggle: rowM.toggle, signature: rowM.signature })
      await configure({ titlebar: true })
      await settle(60)
    }
    readings.geometry.nonTitlebar = nonTitle

    // wide=false rail: only native children, no wrapper/seat/button/status/mode CSS.
    await page.evaluate(() => window.__probe.setWidth(56))
    await configure({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: false, props: { ready: true, selected: false }, reset: true })
    await settle(120)
    const rail = await page.evaluate(() => {
      const b = document.querySelector('#host-new'), r = b.getBoundingClientRect()
      return { wrapper: !!document.querySelector('.dh-mode-session'), seat: !!document.querySelector('.dh-mode-seat'), button: !!document.querySelector('.dh-mode-button'), status: !!document.querySelector('.dh-mode-status'), modeCss: [...document.querySelectorAll('style')].some(s => s.textContent.includes('.dh-mode-button')), rootCollapsed: document.getElementById('sidebar-root').classList.contains('wtg9ga_collapsed'), newBtn: { width: r.width, height: r.height, left: r.left, top: r.top }, label: b.textContent, roleButtons: document.querySelectorAll('#slot-control button').length }
    })
    geometry.rail = rail
    readings.geometry.rail = rail
    check(!rail.wrapper && !rail.seat && !rail.button && !rail.status && !rail.modeCss && rail.rootCollapsed && near(rail.newBtn.width, 28) && near(rail.newBtn.height, 28) && near(rail.newBtn.left, 48) && near(rail.newBtn.top, 5), 'wide=false rail (Windows titlebar): only native New Session 28x28 titlebar control; no wrapper/seat/button/status or mode CSS mounted', rail)
    await page.evaluate(() => window.__probe.setWidth(280))
    await configure({ wide: true, props: { ready: true, selected: false } })
    await settle(120)
    const restored = await measure()
    check(restored.dom.wrapperChildren.length >= 2 && restored.btn && near(restored.btn.width, 104) && near(restored.btn.height, 38) && restored.statusRole && restored.dom.modeCssPresent && near(restored.wrap.width, 256) && near(restored.newBtn.width, 144), 'expanding back to wide restores the grid wrapper, 104x38 button, sr-only status and native New Session width', { wrap: restored.wrap, btn: restored.btn, newBtn: restored.newBtn, status: restored.statusRole })

    // Inline fallback: standalone same 104x38 single button + sr-only status with data-inline=true.
    await configure({ inline: true, props: { ready: true, selected: false, notice: LONG_ALERT.zh }, reset: true })
    await away()
    await settle(120)
    const inline = await measure()
    geometry.inline = inline
    readings.geometry.inline = inline
    check(inline.wrap === null && inline.newBtn === null && inline.dom.seatCount === 1 && inline.dom.buttonCount === 1 && inline.dom.statusCount === 1 && inline.seat && near(inline.seat.width, 104) && near(inline.seat.height, 38) && inline.btn && near(inline.btn.width, 104) && near(inline.btn.height, 38) && inline.dom.seatDataset === 'true', 'inline fallback: no wrapper/native New Session; standalone seat + one native 104x38 button, data-inline=true', { seat: inline.seat, btn: inline.btn, dom: inline.dom })
    check(inline.thumb && near(inline.thumb.left, inline.btn.left + 4) && near(inline.thumb.top, inline.btn.top + 4) && near(inline.thumb.width, 48) && near(inline.thumb.height, 30) && inline.labels.length === 2 && inline.labels.every(l => near(l.rect.width, 48) && near(l.rect.height, 30) && l.text.right <= l.rect.right + 0.01), 'inline fallback keeps the same 48x30 paper thumb and 48x30 label cells, no text overflow', { thumb: inline.thumb, labels: inline.labels })
    check(inline.style.status && inline.style.status.position === 'absolute' && inline.style.status.width === '1px' && inline.style.status.height === '1px' && inline.style.status.clipPath === 'inset(50%)' && inline.style.status.overflow === 'hidden' && inline.statusRole && inline.statusRole.dataInline === 'true' && inline.statusRole.text === LONG_ALERT.zh && inline.statusRole.role === 'status' && inline.statusRole.live === 'polite' && inline.statusRole.atomic === 'true', 'inline status carries data-inline=true, stays sr-only clipped 1x1 even with a long alert, and keeps its full live text', { style: inline.style.status, role: inline.statusRole })
    check(inline.glyphStyle && inline.glyphStyle.text === '!' && inline.scroll.frame.scrollWidth <= inline.scroll.frame.clientWidth + 1 && inline.seat.bottom <= inline.row.bottom + 0.01 && inline.row.height <= 42, 'inline long alert adds no visible row (seat/row stay compact) and no horizontal overflow', { seat: inline.seat, row: inline.row, scroll: inline.scroll, glyph: inline.glyphStyle })
    const beforeInlineClick = await state()
    await page.mouse.click(inline.btn.left + inline.btn.width - 1, inline.btn.top + 19)
    await settle(260)
    const afterInlineClick = await state()
    check(afterInlineClick.toggleCount - beforeInlineClick.toggleCount === 1 && afterInlineClick.props.selected === true, 'inline single button flips once from its right padding/selected Desk side', { before: beforeInlineClick, after: afterInlineClick })
    const inlineKeyDelta = await (async () => { const b = await state(); await page.evaluate(() => document.querySelector('.dh-mode-button').focus()); await page.keyboard.press('Enter'); await settle(80); const a = await state(); return a.toggleCount - b.toggleCount })()
    check(inlineKeyDelta === 1, 'inline single button still activates once with native Enter', inlineKeyDelta)
    await shot('inline-fallback')
    await configure({ inline: false, props: { ready: true, selected: false }, reset: true })
    await settle(160)

    // Unload removes signature, wrapper, button and both style sheets; native brand/New Session keep host layout. Remount restores.
    // Park the pointer away first: after unload the native New Session fills the row under the old click point.
    await away()
    const unloaded = await page.evaluate(() => window.__probe.unload())
    const afterUnload = await page.evaluate(() => {
      const brand = document.querySelector('#host-brand'), cs = getComputedStyle(brand), newBtn = document.querySelector('#host-new'), ncs = getComputedStyle(newBtn)
      return { signaturePresent: !!document.querySelector('.dh-home-signature'), flexGrow: cs.flexGrow, overflow: cs.overflow, marginRight: cs.marginRight, brandCssPresent: [...document.querySelectorAll('style')].some(s => s.textContent.includes('.dh-home-signature')), modeCssPresent: [...document.querySelectorAll('style')].some(s => s.textContent.includes('.dh-mode-button')), wrapperPresent: !!document.querySelector('.dh-mode-session'), seatPresent: !!document.querySelector('.dh-mode-seat'), buttonPresent: !!document.querySelector('.dh-mode-button'), statusPresent: !!document.querySelector('.dh-mode-status'), newBtnPresent: !!newBtn, newWidth: newBtn.getBoundingClientRect().width, newHeight: newBtn.getBoundingClientRect().height, newBg: ncs.backgroundColor, newBorder: ncs.borderTopColor, brandWidth: brand.getBoundingClientRect().width }
    })
    readings.geometry.unmount = { unloaded, ...afterUnload }
    check(unloaded.signaturePresent === false && unloaded.seatPresent === false && unloaded.wrapperPresent === false && unloaded.modeCssPresent === false && unloaded.brandCssPresent === false && afterUnload.flexGrow === '1' && afterUnload.overflow === 'hidden' && afterUnload.marginRight === '0px' && afterUnload.newBtnPresent && afterUnload.newWidth === 256 && afterUnload.newHeight === 38 && afterUnload.newBg === nativeCompare.newHost.backgroundColor && afterUnload.newBorder === nativeCompare.newHost.borderTopColor && near(afterUnload.brandWidth, 264), 'unload removes signature, wrapper, button and both style sheets; native brand/New Session remain with host layout (New Session back to 256x38)', { unloaded, afterUnload })
    await page.evaluate(() => window.__probe.remount())
    await settle(120)
    const remounted = await measure()
    check(remounted.dom.wrapperChildren.length >= 2 && remounted.btn && near(remounted.btn.width, 104) && near(remounted.btn.height, 38) && near(remounted.wrap.height, 41) && remounted.style.brand.flexGrow === '1' && remounted.dom.seatCount === 1 && remounted.dom.buttonCount === 1, 'remount restores the plugin UI (104x38 button, 41px empty wrapper) without changing host brand layout', { wrap: remounted.wrap, btn: remounted.btn, brand: remounted.style.brand })

    // ---------- G. touch context: real taps anywhere on the single button flip once; no sticky hover ----------
    const touchContext = await browser.newContext({ viewport: { width: 700, height: 760 }, hasTouch: true, isMobile: false, reducedMotion: 'reduce' })
    const touchPage = await touchContext.newPage()
    try {
      await touchPage.setContent(html, { waitUntil: 'load' })
      await touchPage.addScriptTag({ content: bundleCode })
      await touchPage.waitForFunction(() => window.__probeReady === true)
      await touchPage.addScriptTag({ content: READ_HELPER })
      await touchPage.evaluate(() => window.__probe.configure({ lang: 'zh', theme: 'light', titlebar: true, inline: false, wide: true, props: { ready: true, selected: false }, reset: true }))
      await touchPage.waitForTimeout(100)
      const tRects = await touchPage.evaluate(() => ({ btn: window.__rect('.dh-mode-button'), chat: window.__rect('.dh-mode-label[data-mode="chat"]'), desk: window.__rect('.dh-mode-label[data-mode="desk"]'), thumb: window.__rect('.dh-mode-thumb') }))
      const btn = tRects.btn, cy = btn.top + btn.height / 2, cx = btn.left + btn.width / 2
      const tPoints = [
        ['selectedLabel.chat', tRects.chat.left + tRects.chat.width / 2, tRects.chat.top + tRects.chat.height / 2],
        ['otherLabel.desk', tRects.desk.left + tRects.desk.width / 2, tRects.desk.top + tRects.desk.height / 2],
        ['thumb.center', tRects.thumb.left + tRects.thumb.width / 2, tRects.thumb.top + tRects.thumb.height / 2],
        ['padding.left', btn.left + 2, cy],
        ['padding.bottom', cx, btn.bottom - 2],
        ['band.right', btn.left + btn.width + 2.5, cy],
        ['band.bottom', cx, btn.top + btn.height + 2.5],
      ]
      const tMedia = await touchPage.evaluate(() => ({ hoverHover: matchMedia('(hover: hover)').matches, pointerCoarse: matchMedia('(pointer: coarse)').matches, anyPointerCoarse: matchMedia('(any-pointer: coarse)').matches }))
      const trials = []
      for (const [name, x, y] of tPoints) {
        const before = await touchPage.evaluate(() => window.__probe.state())
        const modeBefore = await touchPage.evaluate(() => document.querySelector('.dh-mode-button').getAttribute('data-mode'))
        await touchPage.touchscreen.tap(x, y)
        await touchPage.waitForTimeout(70)
        const after = await touchPage.evaluate(() => window.__probe.state())
        const modeAfter = await touchPage.evaluate(() => document.querySelector('.dh-mode-button').getAttribute('data-mode'))
        trials.push({ name, x: +x.toFixed(2), y: +y.toFixed(2), delta: after.toggleCount - before.toggleCount, modeBefore, modeAfter })
        check(after.toggleCount - before.toggleCount === 1 && modeAfter !== modeBefore, `touch tap at ${name} flips exactly once`, { before, after, modeBefore, modeAfter })
      }
      // Let the transient :active state of the last tap clear before reading rest colours.
      await touchPage.waitForTimeout(500)
      const touchReduced = await touchPage.evaluate(() => {
        const cs = sel => getComputedStyle(document.querySelector(sel))
        const b = document.querySelector('.dh-mode-button')
        return { button: cs('.dh-mode-button').transitionDuration, thumb: cs('.dh-mode-thumb').transitionDuration, label: cs('.dh-mode-label[data-mode="chat"]').transitionDuration, buttonProp: cs('.dh-mode-button').transitionProperty, thumbProp: cs('.dh-mode-thumb').transitionProperty, tapAction: cs('.dh-mode-button').touchAction, cursor: cs('.dh-mode-button').cursor, hoverMatched: b.matches(':hover'), bg: cs('.dh-mode-button').backgroundColor }
      })
      readings.interactions.touch = { media: tMedia, taps: trials.length, trials, reduced: touchReduced }
      check(trials.length === 7 && (await touchPage.evaluate(() => window.__probe.state())).toggleCount === 7, 'touch: 7 taps (selected label, other label, thumb, padding, outer band) each flip once', trials)
      check(tRects.thumb.left >= btn.left && tRects.thumb.right <= btn.right, 'touch geometry same single 104x38 block', tRects)
      check(touchReduced.button.split(',').every(part => part.trim() === '0s') && touchReduced.thumb.split(',').every(part => part.trim() === '0s') && touchReduced.label.split(',').every(part => part.trim() === '0s') && touchReduced.tapAction === 'manipulation' && touchReduced.cursor === 'pointer' && !/all/.test(touchReduced.buttonProp + touchReduced.thumbProp), 'touch/reduced-motion: transitions none (0s) on button/thumb/label, touch-action manipulation, pointer cursor, no transition:all', touchReduced)
      const mediaInfo = tMedia
      check(mediaInfo.hoverHover === false && touchReduced.bg === EXPECT.light.field, 'touch context has no sticky hover styling: (hover:hover) false and after :active clears the button returns to the rest field colour even if :hover matches', { mediaInfo, touchReduced })
      await touchPage.locator('#frame').screenshot({ path: join(evidenceDir, 'touch-chat.png'), animations: 'disabled' }).catch(() => {})
    } finally { await touchContext.close() }

    check(readings.pageErrors.length === 0, 'no page errors during the whole probe', readings.pageErrors)
    check(readings.consoleProblems.length === 0, 'no console errors during the whole probe', readings.consoleProblems)
    readings.summary = { checks: readings.checks.length, failed: readings.checks.filter(c => !c.ok).length, axPassed, axCombos: readings.ax.combos, evidenceDir }
  } catch (error) {
    readings.error = String(error?.stack || error)
    throw error
  } finally {
    try { await writeFile(join(evidenceDir, 'readings.json'), JSON.stringify(readings, null, 2)) } catch { /* evidence write must not mask a failure */ }
    if (context) await context.close().catch(() => {})
    await browser.close().catch(() => {})
  }
  t.diagnostic(`evidence: ${evidenceDir}`)
  t.diagnostic(`checks ${readings.checks.length} passed ${readings.checks.filter(c => c.ok).length}; AX ${readings.ax.passed}/${readings.ax.combos}`)
})
