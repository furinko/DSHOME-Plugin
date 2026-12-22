import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { css } from '../../../src/dshome/visual/styles.mjs'
import { frameStyles, paneAction, paneSize, paneVisibility } from '../../../src/dshome/ui/index.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'
import { css as studio } from '../../../src/dshome/ui/styles.mjs'
import { modeSwitchCss } from '../../../src/dshome/switch/index.mjs'
import { css as progressCss } from '../../../src/dshome/progress/styles.mjs'
import { conversationCss, themeCss } from '../../../src/dshome/theme/styles.mjs'
import { focusCss } from '../../../src/dshome/side/index.mjs'
import { transform } from 'esbuild'
import { translator, uiEn, uiZh } from '../../../src/dshome/ui/locale.mjs'

const read = path => readFile(new URL('../../../' + path, import.meta.url), 'utf8')

test('the localized launcher has a single destination and an explicit return to chat', () => {
  for (const [dictionary, name] of [[uiZh, '工作台'], [uiEn, 'Workbench']]) {
    const tr = translator(key => dictionary[key])
    assert.equal(tr('Brand'), 'DSHOME')
    assert.equal(tr('StudioEntry'), name)
    assert.ok(tr('Open').includes(tr('StudioName')))
    assert.match(tr('Back'), /聊天|chat/i)
  }
})

test('one header keeps scene, file and chat controls in keyboard order, with no page switch', async () => {
  const source = await read('src/dshome/visual/index.mjs')
  assert.ok(!/modeKey|onMode|StudioMode|dh-studio-modes|onKeyDown|tabIndex/.test(source))
  assert.ok(!/dh-studio-modes|\.dswh-quick|\.dswh-main\s*>\s*nav/.test(css))
  const header = source.slice(source.indexOf("h('header'"))
  assert.deepEqual(header.match(/\b(?:sceneTools|paneTools|fileTools|children)\b/g), ['sceneTools', 'paneTools', 'fileTools', 'children'])
  assert.doesNotMatch(header, /t\('Brand'\)|dh-studio-brand/)
  assert.ok(!/\b(?:order|grid-area)\s*:/.test(css), 'no visual reordering of focusable controls')
})

test('pane-width CSS contract: single-pane header groups at 400/623, one row at 1180 and a visible return button', () => {
  assert.ok(/\.dh-studio-head\s*\{[^}]*grid-template-columns:minmax\(0,1fr\) auto;/.test(css))
  const twoRows = css.match(/@container dswh-work \(max-width:(\d+)px\)\s*\{\s*\.dh-studio \.dh-studio-head\s*\{[^}]*grid-template-columns:minmax\(0,1fr\);/)
  assert.ok(twoRows, 'missing compact header rule')
  for (const [width, expectedRows] of [[400, 2], [623, 2], [1060, 1], [1109, 1], [1180, 1]]) {
    assert.equal(width <= Number(twoRows[1]) ? 2 : 1, expectedRows, `pane width ${width}`)
  }
  assert.ok(!/display:\s*none/.test(css))
  assert.doesNotMatch(css, /\.dh-studio-head:has\(\.dh-studio-panes\)[^{]*\{[^}]*grid-template-columns/)
  assert.match(css, /@container dswh-work \(max-width:649px\)[^@]+\.dh-studio-panes \{flex:1 0 100%[^@]+\.dswh-companion > svg/)
  assert.doesNotMatch(css, /\.dswh-companion-label[^{}]*\{[^}]*(?:clip-path|position:absolute|visibility:hidden)/)
  assert.match(css, /\.dh-studio-head \{[^}]*max-height:40%; overflow:auto/)
  assert.match(css, /\.dh-studio-actions \{flex-wrap:wrap/)
  assert.match(studio, /\.dswh-canvas > \[hidden\] \{display:none\}/)
  for (const control of ['.dswh-switch', '.dswh-create', '.dh-studio-files', '.dh-studio-tools > .dswh-back',
    '.dswh-companion[data-notice=true]', '@container dswh-stage']) {
    assert.ok(css.includes(control), `missing ${control}`)
  }
})

test('simultaneous tray and feedback leave at least one quarter of the studio for editing', async () => {
  const { css: files } = await import('../../../src/dshome/workspace/styles.mjs')
  assert.match(files, /\.dshome-ws\.ws-tray \{[^}]*overflow:auto/)
  assert.match(studio, /\.dswh-status \{[^}]*overflow:auto/)
  const caps = [
    /\.dh-studio-head:has\(~ \.ws-tray ~ \.dswh-status\) \{max-height:(\d+)%/,
    /\.ws-tray:has\(~ \.dswh-status\) \{max-height:min\((\d+)%/,
    /\.ws-tray ~ \.dswh-status \{max-height:(\d+)%/,
  ].map(rule => Number(rule.exec(css)?.[1]))
  assert.ok(caps.every(n => n > 0) && caps.reduce((a, b) => a + b) <= 75)
})

test('bilingual scene and file controls share one pane controller', async () => {
  const ui = await read('src/dshome/ui/index.mjs'), panel = await read('src/dshome/ui/panel.mjs')
  for (const [dict, labels] of [[uiZh, ['工作区布局', '场景', '并排', '文件与便笺', '场景有未完成操作']],
    [uiEn, ['Pane layout', 'Scene', 'Both', 'Files & notes', 'Unfinished scene action']]]) {
    assert.deepEqual(['PaneLayout', 'PaneScene', 'PaneBoth', 'PaneDocs', 'PanePending'].map(translator(key => dict[key])), labels)
  }
  assert.match(ui, /'aria-label': tr\('PaneLayout'\)/)
  assert.match(ui, /scene: 'PaneScene', both: 'PaneBoth', docs: 'PaneDocs'/)
  assert.match(ui, /title: pending \? tr\('PanePending'\) : label/)
  assert.match(ui, /setFolded: view \? \(\) => reveal\('scene'\) : setFolded/)
  assert.match(panel, /className: 'dswh-switch'[^]*?setFolded\(null\)\s*void store\.refresh\(\{ id: e\.target\.value \}\)/)
  assert.match(panel, /className: 'dswh-create'[^]*?setFolded\(null\)\s*start\(store, opening, kind\)/)
  const draft = Object.freeze({ text: 'keep' }), state = Object.freeze({ draft, ready: true })
  let view = paneSize(780)
  for (const width of [320, 419, 420, 649, 780, 418]) {
    view = paneSize(width, view, null, true)
    view = paneAction(view, 'docs', true)
    assert.equal(view.mode, width < 780 ? 'docs' : 'both')
    assert.equal(paneVisibility(state, true, null, view).files, true)
    view = paneAction(view, 'scene')
    assert.equal(paneVisibility(state, true, null, view).scene, true)
  }
})

test('a single canvas preserves the focused pane on resize, and launches reveal instead of replacing a split', () => {
  const wide = paneSize(780)
  assert.deepEqual(wide, { narrow: false, mode: 'both' })
  assert.equal(paneAction(wide, 'docs', true), wide)
  assert.equal(paneAction(wide, 'scene', true), wide)
  for (const width of [320, 520, 779]) {
    assert.equal(paneSize(width, wide, null, true).mode, 'scene')
    assert.equal(paneSize(width, wide, 'docs', true).mode, 'docs')
    assert.equal(paneSize(width, wide, 'scene', false).mode, 'scene')
    const narrow = paneSize(width, wide)
    assert.equal(narrow.mode, 'docs')
    assert.equal(paneAction(narrow, 'both'), narrow)
    const scene = paneAction(narrow, 'scene', true)
    assert.equal(scene.mode, 'scene')
    assert.equal(paneSize(410, scene, null, false), scene)
    assert.deepEqual(paneAction(scene, 'docs', true), narrow)
    assert.deepEqual(paneSize(1180, scene), wide)
  }
  for (const target of ['scene', 'docs']) {
    const pinned = paneAction(wide, target)
    assert.equal(paneSize(1400, pinned), pinned)
    assert.equal(paneSize(520, pinned).mode, target)
    assert.deepEqual(paneAction(pinned, target === 'docs' ? 'scene' : 'docs', true), wide)
  }
})

test('explicit focus is temporary, never hides the only pane and is independent of quiet scene revisions', async () => {
  const state = { scene: { id: 'a' }, ready: true }
  const files = paneSize(320), scene = paneAction(files, 'scene')
  const visible = (s, docs, view) => {
    const p = paneVisibility(s, docs, 'a', view)
    assert.ok(!p.foldable && !p.collapsed)
    return [p.scene, p.files]
  }
  for (const change of [{}, { scene: { id: 'a', revision: 9 } }, { draft: {} }, { proposal: {} }, { unknown: true }]) {
    const snapshot = { ...state, ...change }
    assert.deepEqual(visible(snapshot, true, files), [false, true])
    assert.deepEqual(visible(snapshot, true, scene), [true, false])
    assert.deepEqual(visible(snapshot, false, files), [true, false])
    assert.deepEqual(visible(snapshot, true, paneSize(990)), [true, true])
  }
  assert.deepEqual(visible({}, true, scene), [false, true])
  assert.deepEqual(visible({ draft: {} }, true, scene), [true, false])
  assert.equal(paneVisibility(state, true, 'a').collapsed, true)
  assert.equal(paneVisibility({ ...state, draft: {} }, true, 'a').collapsed, false)
  const ui = await read('src/dshome/ui/index.mjs')
  assert.match(ui, /hidden: !files \}, h\(workspace.View, \{ sessionId, active: true \}\)/)
  assert.match(ui, /dedicated \? 'dswh-scene' : 'dswh-scene dswh-scenes', hidden: !scene \}, dedicated \|\| h\(Panel,/)
  assert.match(ui, /'aria-pressed': mode === view.mode/)
  assert.match(ui, /'data-pending': pending \|\| undefined/)
  assert.match(ui, /const onReveal = view && \(\(\) => reveal\('docs'\)\)/)
  assert.match(ui, /workspace.Tools, \{ sessionId, onReveal, createRef \}/)
  assert.match(ui, /onNewNote: \(\) => \{ onReveal\?\.\(\); workspace.session\(sessionId\)\?\.newNote\(\)/)
  assert.match(ui, /canvasWidth = compact\(size\) \|\| split.folded \? size : size - normal - 8/)
  assert.match(ui, /studioLayout\(size, split, assist, view, pending\)/)
  assert.match(ui, /panes.set\(store, view\)/)
  assert.match(ui, /if \(assist \|\| compact\(canvasWidth\) === view.narrow\) return/)
})

test('both palettes keep small accent text and primary buttons above 4.5:1; unmodified light blue would fail', () => {
  const accentWeight = Number(/--dh-strong:color-mix\(in srgb,var\(--dh-accent\) (\d+)%,var\(--dh-ink\)\)/.exec(css)[1]) / 100
  const mix = (a, b, weight) => a.map((v, i) => v * weight + b[i] * (1 - weight))
  function luminance(rgb) {
    const [r, g, b] = rgb.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    return .2126 * r + .7152 * g + .0722 * b
  }
  const ratio = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  for (const mode of ['light', 'dark']) {
    const rgb = key => tokens[`--dsw-alias-${key}`][mode].slice(1).match(/../g).map(byte => parseInt(byte, 16) / 255)
    const base = rgb('bg-base'), accent = rgb('brand-primary'), ink = rgb('label-primary')
    const strong = luminance(mix(accent, ink, accentWeight))
    for (const surface of [base, rgb('bg-layer-1'), mix(base, accent, .9)]) {
      assert.ok(ratio(strong, luminance(surface)) >= 4.5, mode)
    }
    if (mode === 'light') assert.ok(ratio(luminance(accent), luminance(base)) < 4.5)
  }
  assert.match(css, /button\.primary \{background:var\(--dh-strong\);[^}]*color:var\(--dh-base\)/)
})

test('only a folded scene adds a leading track, leaving the scene name flexible at either width', () => {
  const picker = css.match(/\.dh-studio-picker\s*\{([^}]+)\}/)?.[1]
  const folded = css.match(/\.dh-studio-picker:has\(> \.dswh-expand\)\s*\{([^}]+)\}/)?.[1]
  assert.ok(picker && folded, 'missing default or folded picker grid')
  const tracks = body => body.match(/grid-template-columns:([^;]+)/)?.[1]
  assert.equal(tracks(picker), 'minmax(0,1fr) auto var(--dh-create)')
  assert.equal(tracks(folded), `auto ${tracks(picker)}`)
  assert.ok(/@container dswh-work \(max-width:520px\)[^@]+--dh-create:82px/.test(css))
  assert.ok(/@container dh-picker [^@]+\.dswh-expand:has\(> svg\) > span/.test(css), 'compact label needs an accompanying icon')
  assert.ok(/@container dswh-stage [^@]+\.dswh-title \.dswh-collapse\s*\{grid-column:2; grid-row:1 \/ span 2/.test(css),
    'keep collapse next to title and metadata on narrow scenes')
})

test('the sidebar keeps the Whale vector and the studio header does not repeat the mark or name', async () => {
  const [theme, source] = await Promise.all([read('src/dshome/theme/index.mjs'), read('src/dshome/visual/index.mjs')])
  assert.match(theme, /h\('path', \{ d: fishPath \}/)
  assert.match(theme, /\[mark, Mark\], \[name, Name\]/)
  assert.match(theme, /const studio = t\('whaleStudioName'/)
  assert.match(theme, /'aria-hidden': active \}, t\('whaleBrand'/)
  assert.match(theme, /'aria-hidden': !active.*\}, studio\)/)
  assert.doesNotMatch(theme, /key: active|setTimeout|requestAnimationFrame/)
  assert.doesNotMatch(source, /BrandMark|dh-studio-brand|fishPath|<svg|h\('svg'|DSHOME|鲸鱼工作台|t\('Brand'\)/)
  assert.doesNotMatch(source, /@deepseek-ai|\b(?:fetch|window|document|innerHTML)\b|dangerouslySetInnerHTML/)
})

// A contract check on our flat rules, not a substitute for a browser layout test.
function scoped(sheet) {
  assert.doesNotMatch(sheet, /@import|url\(|#[\da-f]{3,8}\b|(?:rgb|hsl)a?\(|--dsw-[\w-]+\s*:|!important|position:\s*fixed/iu)
  for (const [, group] of sheet.matchAll(/([^{}]+)\{/g)) {
    if (/^\s*@(media|container)\b/.test(group)) continue
    for (const selector of group.replace(/\([^()]*\)/g, '').split(',')) {
      assert.match(selector.trim(), /^\.dh-studio(?:$|[\s.:>\[])/)
    }
  }
}

test('only studio surfaces receive local styles; the switch owns its styles even without a Frame', () => {
  scoped(css)
  for (const leak of ['.dh-studio button, body {margin:0}', '.dswh-original {display:none}',
    '.dh-studio {--dsw-alias-brand-primary:blue}', '.dh-studio {color:#abc}']) {
    assert.throws(() => scoped(css + leak), assert.AssertionError)
  }
  assert.doesNotMatch(css + studio, /\.dswh-toggle|\.dh-studio-entry/)
  for (const selector of ['.dh-mode-session {', '.dh-mode-seat {', '.dh-mode-button {', '.dh-mode-button::before {', '.dh-mode-thumb {', '.dh-mode-labels {', '.dh-mode-label {', '.dh-mode-badge {', '.dh-mode-status {', '.dh-mode-status-glyph {', '.dh-mode-status-text {']) {
    assert.ok(modeSwitchCss.includes(selector), `missing r4 selector ${selector}`)
  }
  assert.doesNotMatch(modeSwitchCss, /dh-mode-(control|option|pill|switch|track|grip|lamp|caption)|--dshome-seg-|aria-checked|aria-pressed|\[data-theme/)
  assert.match(css, /:focus-visible/)
  assert.match(css, /prefers-reduced-motion:\s*no-preference/)
  for (const name of ['ink', 'muted', 'accent', 'line', 'edge', 'base', 'surface', 'canvas', 'wash', 'hover', 'radius', 'shadow']) {
    assert.ok(css.includes(`--dh-${name}:`), `missing workspace token: ${name}`)
  }
})

test('chat retains native cards; only the live studio receives focus CSS; entry and assistant stay independent', async () => {
  const ui = await read('src/dshome/ui/index.mjs')
  assert.match(ui, /sheets = \[frameStyles\(visual, false\), frameStyles\(visual, true\)\]/)
  assert.match(ui, /h\('style', null, sheets\[show \? 1 : 0\]\)/)
  assert.match(ui, /const ModeSwitch = createModeSwitch\(React, tr\)/)
  assert.equal(ui.match(/h\(ModeSwitch,/g)?.length, 1)
  assert.match(ui, /return wide \? h\('div', \{ className: 'dh-mode-session' \}, children, h\(Control\)\) : children/)
  assert.match(ui, /selected: active, ready: active \|\| !!binding, button/)
  assert.match(ui, /children\(useSyncExternalStore\(link.subscribe, \(\) => link.snapshot\(\).active\)\)/)
  assert.match(ui, /onToggle: \(\) => binding \? link.toggle\(binding.entry.token, binding\) : link.leave\(snapshot\)/)
  assert.match(ui, /active && !!binding && !binding.pending/)
  assert.match(ui, /const hasRow = useRemoteAccess\('session\/create'\)/)
  assert.match(ui, /const fallback = !hasRow && binding\?\.entry.token === token && binding.id === id/)
  assert.match(ui, /fallback && h\(Control, \{ inline: true \}\)/)
  assert.match(ui, /open && selected && h\(Portal, null, h\(companion.Panel/)
  assert.match(ui, /!assist && h\('button'.*dswh-back/)
  assert.match(ui, /role: 'status' }, tr\('Assist'\)/)
  assert.match(ui, /onClick: \(\) => back\(\) }, tr\('ExitDesk'\)/)
  assert.match(ui, /!hidden && !assist && h\(Gutter/)
  assert.match(ui, /!assist && !small && h\('button'.*dh-assistant-toggle/)
  assert.match(ui, /display: solo \? 'none' : undefined/)
  assert.match(ui, /if \(!show \|\| assist \|\| transition\) return/)
  assert.match(ui, /button.current === focus/)
  assert.match(ui, /key: 'native', className: 'dswh-original'/)
  assert.match(ui, /framePresentation\(snapshot, token, hero, size, split, conversation && !parent && mainFrame\)/)
  assert.match(ui, /transition \? h\(Transfer, \{ snapshot, view, split \}\) : show && h\(Guard/)
  assert.match(ui, /const hideNative = hidden \|\| \(transition && !assist\)/)
  assert.match(ui, /display: hideNative \? 'none' : 'contents'.*children\),\s*progressId && h\(Guard, \{ key: `map:\$\{progressId\}` \},\s*h\(Progress, \{ sessionId: progressId, root, native, useLocale, studio: show/)
  const transfer = ui.slice(ui.indexOf('function Transfer('), ui.indexOf('function Frame('))
  assert.doesNotMatch(transfer, /workspace\.|binding|store\.|Progress|Studio,/)
  assert.match(transfer, /snapshot.slow \? tr\('Switching'\) : null/)
  assert.match(transfer, /onClick: \(\) => link.leave\(snapshot\)/)
  assert.equal(ui.match(/key: 'native'/g).length, 1)
  assert.match(ui, /key: `studio:\$\{binding.id\}:\$\{binding.lease\}`, studio: binding },\s*h\(Studio, \{ binding, size, split, setSplit, root, hidden, assist, solo \}/)
  assert.match(ui, /'data-dswh-active': show \? '' : undefined/)
  for (const show of [false, true, false]) {
    const sheet = frameStyles({ css }, show)
    assert.ok(sheet.includes(conversationCss) && sheet.includes(themeCss))
    assert.equal(sheet.includes(focusCss), show)
    assert.equal(sheet.includes('grid-column: 2 / -1;'), show)
    assert.doesNotMatch(sheet, /grid-template-columns:\s*0px minmax|\[data-side="sidebar"\]|shell\.leading|--dsh-windows-sidebar-width/)
  }
})

test('esbuild accepts the frame, switch and progress styles through enter and exit', async () => {
  for (const show of [false, true, false]) {
    const sheet = frameStyles({ css }, show)
    const result = await transform(sheet + modeSwitchCss + progressCss, { loader: 'css', logLevel: 'silent' })
    assert.deepEqual(result.warnings, [])
  }
})

test('all color references use the inspected light/dark aliases or locally defined variables', () => {
  const names = new Set(['label-primary', 'label-secondary', 'brand-primary', 'interactive-bg-hover',
    'bg-base', 'bg-layer-1', 'border-l1', 'border-l2'].map(name => `--dsw-alias-${name}`))
  for (const [, local] of css.matchAll(/(--dh-[\w-]+):/g)) names.add(local)
  for (const [, ref] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(names.has(ref), ref)
})
