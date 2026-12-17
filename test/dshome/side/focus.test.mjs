import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { focusCss } from '../../../src/dshome/side/index.mjs'

// CSS contract tests, not a renderer. Every rule must be scoped independently:
// an unguarded comma branch would also affect chat or a different foreground Session.
const rules = [...focusCss.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(([, selector, declarations]) => ({
  selector: selector.trim(), declarations: declarations.replace(/\s+/g, ''),
}))
const center = ' > :has(> * > [data-slot="main"])'
const frame = rules[0].selector.replace(center, '')

test('only the live, interactive main studio can affect the shell', () => {
  assert.ok(frame.startsWith('[data-slot="root"] > '))
  assert.ok(frame.includes(':has(> [data-rightbar-col] > [data-slot="rightbar"])'))
  assert.ok(frame.includes(':has(> * > * > [data-slot="main"] [data-slot="main.conversation"] [data-slot="conversation.hero.frame"] .dswh-frame[data-dswh-active] > .dswh-work)'))
  assert.ok(frame.includes(':not(:has(:is([inert],[hidden],[aria-hidden="true"]) .dswh-frame[data-dswh-active]))'))
  for (const seat of ['sidebar', 'rightbar']) assert.ok(frame.includes(`:not(:has([data-slot="${seat}"] dialog:modal))`))
  assert.doesNotMatch(frame.replace(':is([inert],[hidden],[aria-hidden="true"])', ''), /,/)
  for (const { selector } of rules) assert.ok(selector.startsWith(frame), selector)
  assert.doesNotMatch(focusCss, /:nth-|\[class|\[style|\[data-slot="(?:shell\.overlay|shell\.bottom|conversation\.input|settings)|data-document-portal|position:|opacity:/)
})

test('span the center over the right track; leave all three tracks, titlebar, drawer and left drag coordinates native', () => {
  assert.equal(rules[0].selector, frame + center)
  assert.equal(rules[0].declarations, 'grid-column:2/-1;')
  assert.doesNotMatch(focusCss, /(?:width|height):|@media|\dpx|100vw|--dsh-|grid-template|transition|shell\.leading|data-side="sidebar"/)
})

test('hide only the right column, right drag handle and the native right-panel corner', () => {
  const hidden = rules.filter(rule => rule.declarations === 'display:none!important;')
  assert.deepEqual(hidden.map(rule => rule.selector.slice(frame.length).replace(/\s+/g, ' ').trim()), [
    '> [data-rightbar-col]',
    '> [data-side="rightbar"]',
    '[data-slot="main"] [data-slot="conversation.session.header.corner"][data-plugin="@deepseek-ai/dsh-client-ui-sidebar-right"]',
  ])
  assert.equal(rules.length, hidden.length + 1)
})

test('no Host visibility mutations, shortcut interception or persistent preferences', async () => {
  const source = await readFile(new URL('../../../src/dshome/side/index.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\b(?:ctx|window|document|localStorage|sessionStorage|MutationObserver|ResizeObserver)\b|\bimport\b|\.toggle(?:Sidebar|Expanded)\(|\b(?:close|hide|addEventListener|removeChild|setAttribute)\(/)
})

// Desktop's own Electron in ELECTRON_RUN_AS_NODE mode reads the installed ASAR.
// Ordinary node --test must also work on hosts without a Desktop installation.
if (process.versions.electron && process.env.DSH_INSTALL_DIR) {
  test('installed rc.3 keeps the documented slot roots, center track, inert drawer and direct drag-handle markers', async () => {
    const root = process.env.DSH_INSTALL_DIR
    const read = (...parts) => readFile(join(root, ...parts), 'utf8')
    const pkg = JSON.parse(await read('package.json'))
    assert.equal(pkg.name, '@deepseek-ai/dsh')
    assert.equal(pkg.version, '0.3.0-rc.3')
    const render = await read('..', 'dsh-client-ui-renderer', 'src/client/scoped-slots.tsx')
    assert.match(render, /data-slot="root" style=\{ANCHOR_STYLE\}/)
    assert.match(render, /data-slot=\{slotKey\} style=\{ANCHOR_STYLE\}/)
    assert.match(render, /data-plugin=\{rootModule\} data-slot=\{slotKey\}/)
    assert.match(render, /if \(spec.kind === 'single'\)[^}]+return outlet\(guarded\(entry, entryKeyOf\(entry\)\), entry.module/)
    const right = await read('..', 'dsh-client-ui-sidebar-right', 'src/client/index.ts')
    assert.match(right, /name: 'conversation.session.header.corner'/)
    const plugin = JSON.parse(await read('..', 'dsh-client-ui-sidebar-right', 'package.json'))
    assert.ok(focusCss.includes(`[data-plugin="${plugin.name}"]`))
    const shell = await read('..', 'dsh-client-ui-layout', 'src/client/AppFrame.tsx')
    assert.match(shell, /gridTemplateColumns:\s*`\$\{cols\.sidebar\}px minmax\(.+?, 1fr\) minmax\(0px, \$\{rightbarMax\}px\)`/)
    assert.match(shell, /<CenterColumn inert=\{drawerOpen\}>\{main\}<\/CenterColumn>/)
    assert.match(shell, /className=\{css.centerCol\} [^>]*>\{props.children\}/)
    assert.match(shell, /className=\{css.mainPanel\} [^>]*>\s*\{renderSlot\('main'/)
    assert.match(shell, /className=\{css.rightbarCol\} data-rightbar-col [^>]*>\{props.children\}/)
    assert.match(shell, /<RightbarColumn inert=\{drawerOpen\}>\s*\{renderSlot\('rightbar'/)
    assert.match(shell, /'--dsh-windows-sidebar-width': `\$\{cols.sidebar\}px`/)
    assert.match(shell, /<DragHandle side="sidebar" left=\{cols.sidebar\}/)
    assert.match(shell, /data-shell-leading /)
    assert.match(shell, /data-side=\{props\.side\}/)
    for (const seat of ['sidebar', 'rightbar']) {
      assert.ok(shell.includes(`renderSlot('${seat}'`))
      assert.ok(shell.includes(`<DragHandle side="${seat}"`))
    }
    const css = await read('..', 'dsh-client-ui-layout', 'src/client/AppFrame.module.css')
    assert.match(css, /\.centerCol\s*\{[^}]*grid-column:\s*2;[^}]*min-width:\s*0;/)
    assert.match(css, /\.handle\s*\{[^}]*position:\s*absolute;/)
  })

  test('rc.3 solver: the right track drops before its center minimum can push the expanded studio offscreen', async () => {
    const { stripTypeScriptTypes } = await import('node:module')
    const src = await readFile(join(process.env.DSH_INSTALL_DIR, '..', 'dsh-client-ui-layout', 'src/client/columns.ts'), 'utf8')
    const { computeColumns, CENTER_MIN } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(src)))
    for (const viewport of [480, 767, 768, 1023, 1024, 1180, 1440]) {
      for (const [preferred, rail, half, expected] of [[0, 0, false, 0], [0, 56, false, 56], [264, 0, false, 264],
        [311, 0, false, 311], [420, 0, false, 420], [280, 0, true, viewport / 2]]) {
        for (const requested of [0, 300, 720]) {
          const { sidebar, center, rightbar } = computeColumns(viewport, preferred, requested, rail, half)
          assert.equal(sidebar, expected)
          assert.equal(center + rightbar, viewport - expected)
          assert.ok(rightbar === 0 || center >= CENTER_MIN)
        }
      }
    }
  })
}
