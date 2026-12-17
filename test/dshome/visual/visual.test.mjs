import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { css } from '../../../src/dshome/visual/styles.mjs'
import { frameStyles } from '../../../src/dshome/ui/index.mjs'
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
    assert.match(tr('Open'), /DSHOME/)
    assert.doesNotMatch(tr('Open'), /鲸鱼|工作区|Whale|Workspace/i)
    assert.match(tr('Back'), /聊天|chat/i)
  }
})

test('one header keeps scene, file and chat controls in keyboard order, with no page switch', async () => {
  const source = await read('src/dshome/visual/index.mjs')
  assert.ok(!/modeKey|onMode|StudioMode|dh-studio-modes|onKeyDown|tabIndex/.test(source))
  assert.ok(!/dh-studio-modes|\.dswh-quick|\.dswh-main\s*>\s*nav/.test(css))
  const header = source.slice(source.indexOf("h('header'"))
  assert.deepEqual(header.match(/\b(?:sceneTools|fileTools|children)\b/g), ['sceneTools', 'fileTools', 'children'])
  assert.equal(header.match(/t\('Brand'\)/g)?.length, 1)
  assert.ok(!/\b(?:order|grid-area)\s*:/.test(css), 'no visual reordering of focusable controls')
})

test('pane-width CSS contract: group rows at 400/623, one row at 1180 and a visible return button', () => {
  assert.ok(/\.dh-studio-head\s*\{[^}]*grid-template-columns:minmax\(0,1fr\) auto;/.test(css))
  const twoRows = css.match(/@container dswh-work \(max-width:(\d+)px\)\s*\{\s*\.dh-studio \.dh-studio-head\s*\{[^}]*grid-template-columns:minmax\(0,1fr\);/)
  assert.ok(twoRows, 'missing compact header rule')
  for (const [width, expectedRows] of [[400, 2], [623, 2], [1180, 1]]) {
    assert.equal(width <= Number(twoRows[1]) ? 2 : 1, expectedRows, `pane width ${width}`)
  }
  assert.ok(!/display:\s*none/.test(css))
  for (const control of ['.dswh-switch', '.dswh-create', '.dh-studio-files', '.dh-studio-tools > .dswh-back',
    '.dswh-companion[data-notice=true]', '@container dswh-stage']) {
    assert.ok(css.includes(control), `missing ${control}`)
  }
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

test('the studio header retains its original Whale vector without fetching an image or a client package', async () => {
  const [icon, source] = await Promise.all([read('whale-native/icon.svg'), read('src/dshome/visual/index.mjs')])
  const paths = Array.from(icon.matchAll(/<path [^>]*\bd="([^"]+)"/g), match => match[1])
  assert.equal(paths.length, 2)
  for (const d of paths) assert.ok(source.includes(d), d)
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
  assert.match(modeSwitchCss, /\.dh-studio-entry\.dh-mode-switch/)
  assert.match(css, /:focus-visible/)
  assert.match(css, /prefers-reduced-motion:\s*no-preference/)
  for (const name of ['ink', 'muted', 'accent', 'line', 'edge', 'base', 'surface', 'canvas', 'wash', 'hover', 'radius', 'shadow']) {
    assert.ok(css.includes(`--dh-${name}:`), `missing workspace token: ${name}`)
  }
})

test('chat retains native cards; only the live studio receives focus CSS; entry and assistant stay independent', async () => {
  const ui = await read('src/dshome/ui/index.mjs')
  assert.match(ui, /h\('style', null, frameStyles\(visual, show\)\)/)
  assert.match(ui, /const ModeSwitch = createModeSwitch\(React, tr\)/)
  assert.match(ui, /h\('style', null, modeSwitchCss\),\s+h\(ModeSwitch, \{ hero, selected, ready, button/)
  assert.match(ui, /sessionId: id, generation: binding\?\.generation, onToggle: \(\) => link.toggle\(token\)/)
  assert.match(ui, /binding\.entry\.hero && h\('button'.*dswh-back/)
  assert.match(ui, /!binding.entry.hero && binding.entry.button.current === focus/)
  assert.match(ui, /key: 'native', className: 'dswh-original'/)
  assert.match(ui, /\{ show, hidden, progressId \} = framePresentation\(snapshot, token, hero, size, split\)/)
  assert.match(ui, /display: hidden \? 'none' : 'contents'.*children\),\s*progressId && h\(Guard, \{ key: `map:\$\{progressId\}` \},\s*h\(Progress, \{ sessionId: progressId, root, native, useLocale, studio: show/)
  assert.match(ui, /key: `studio:\$\{binding.id\}`, studio: true.*h\(Studio, \{ binding, size, split, setSplit, root, hidden \}/)
  assert.match(ui, /'data-dswh-active': show \? '' : undefined/)
  for (const show of [false, true, false]) {
    const sheet = frameStyles({ css }, show)
    assert.ok(sheet.includes(conversationCss) && sheet.includes(themeCss))
    assert.equal(sheet.includes(focusCss), show)
    assert.equal(sheet.includes('grid-column: 2 / -1;'), show)
    assert.doesNotMatch(sheet, /grid-template-columns:\s*0px minmax|\[data-side="sidebar"\]|shell\.leading|--dsh-windows-sidebar-width/)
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
