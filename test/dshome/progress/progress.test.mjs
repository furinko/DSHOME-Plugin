import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createProgress, progressZh, progressEn, locationText } from '../../../src/dshome/progress/index.mjs'
import { batch, category, geometry, hit, jump, keyTarget, position, project, rollback, scrub, wheelPixels } from '../../../src/dshome/progress/model.mjs'
import { css } from '../../../src/dshome/progress/styles.mjs'
import { tokens } from '../../../src/dshome/theme/palette.mjs'

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} != ${expected}`)
}

test('reject missing layout, allow a real remeasurement, keep a fitting transcript stationary', () => {
  for (const values of [[0, 0, 0], [800, 1, 100], [200, 200, 160], [700, 800, -1], [400, NaN, 80]]) {
    assert.equal(geometry(...values), null)
  }
  const map = geometry(800, 800, 120)
  assert.equal(map.thumb, map.strip)
  assert.equal(map.strip, 0.08 * (800 - 120 - 16))
  assert.deepEqual(position(map, 300), { top: 0, offset: 0, percent: 0 })
  assert.equal(scrub(map, 70, 4), 0)
  assert.equal(jump(map, 0, 12), 0)
})

test('one ruler for the sticky composer, physical range, loaded picture and projected row', () => {
  const map = geometry(900, 3800, 180)
  assert.equal(map.view, 720)
  assert.equal(map.range, 2900)
  assert.equal(map.strip, map.picture)
  const end = position(map, 3000)
  near(end.top + map.thumb, map.strip)
  assert.equal(end.offset, 0)
  const row = project({ top: 2700, height: 180, label: 'mapAnswer', turn: 5 }, map, 38)
  near(row.top, 2700 * map.scale)
  near(jump(map, 0, row.top), 2700 - 360)
  assert.equal(hit([row], row.top).turn, 5)
  assert.equal(hit([row], row.bottom + 5), null)
  assert.equal(hit([], 0), null)
})

test('long-session click stays local, drag reaches both ends; taller input and prepends update the same coordinates', () => {
  const m = geometry(1200, 610000, 200)
  assert.equal(m.strip, 760)
  near(m.thumb, 60.8)
  assert.ok(m.picture > 32767)
  const middle = position(m, m.range / 2)
  near(middle.top, m.travel / 2)
  near(middle.offset, (m.picture - m.strip) / 2)
  const down = jump(m, middle.offset, m.strip)
  assert.ok(down > m.range / 2 && down < m.range * 0.52)
  assert.equal(scrub(m, 5, 5), 0)
  assert.equal(scrub(m, m.travel + 5, 5), m.range)
  assert.equal(position(m, -30).percent, 0)
  assert.equal(position(m, m.range + 30).percent, 100)
  const expanded = geometry(1200, 610130, 330)
  near(expanded.range, m.range + 130)
  near(expanded.range + expanded.view, m.range + m.view)
  const prepended = geometry(1200, 612130, 330)
  assert.equal(prepended.range, expanded.range + 2000)
  const item = 350123
  near(jump(expanded, 0, item * expanded.scale) + 2000, jump(prepended, 0, (item + 2000) * prepended.scale))
})

test('paint, hover, click and captured drag agree at varied zoom, dimensions and fractional positions', () => {
  for (const [height, total, footer] of [[240, 480, 112], [1000, 2300, 180.125], [876, 9376, 160], [1175, 9012345, 212]]) {
    const m = geometry(height, total, footer)
    for (const fraction of [0, 0.0125, 0.22, 0.5, 0.99, 1]) {
      const top = m.range * fraction
      const pos = position(m, top)
      near(pos.top + pos.offset, top * m.scale)
      near(jump(m, pos.offset, pos.top + m.thumb / 2), top)
      near(scrub(m, pos.top + 3.125, 3.125), top)
      assert.ok(pos.top >= 0 && pos.top <= m.travel)
      assert.ok(pos.offset >= 0 && pos.offset <= m.picture - m.strip)
    }
  }
})

test('only measured seats are drawn; privacy-safe roles and turn labels distinguish reasoning and replies', () => {
  const m = geometry(720, 7200, 120)
  const row = { label: 'mapYou', turn: 10, top: 250, height: 100, text: 'should not be included', id: 'private' }
  for (const part of [{ height: 0 }, { top: NaN }, { top: -500 }, { top: m.view + m.range }]) {
    assert.equal(project({ ...row, ...part }, m, 30), null)
  }
  assert.equal(category('steering'), 'mapYou')
  assert.equal(category('assistant-step', 'reasoning'), 'mapThinking')
  assert.equal(category('assistant-step', 'response'), 'mapAnswer')
  assert.equal(category('tool-call'), 'mapTool')
  assert.equal(category('private'), 'mapActivity')
  const bars = ['user', 'assistant-step', 'tool-call'].map((kind, i) =>
    project({ ...row, label: category(kind), top: 250 + 200 * i }, m, 36))
  assert.deepEqual(bars.map(bar => bar.lane), [2, 1, 0])
  assert.doesNotMatch(JSON.stringify(bars), /private|should not|NaN|Infinity/)
  for (const bar of bars) {
    assert.equal(hit(bars, (bar.top + bar.bottom) / 2), bar)
    assert.match(bar.path, /^M[0-9 .qhv-]+Z$/)
  }
})

test('viewport reads measured midpoint, hover names only its own hit and gaps never invent turns', () => {
  const m = geometry(920, 610000, 120), pos = position(m, m.range / 2)
  const center = pos.top + m.thumb / 2
  const bars = [project({ top: m.range / 2 + 350, height: 100, label: 'mapAnswer', turn: 11 }, m, 24)]
  for (const dict of [progressZh, progressEn]) {
    const t = key => dict[key]
    assert.equal(locationText(t, m, bars, pos), `${dict.mapScroll} 50% · ${dict.mapTurn} 11 · ${dict.mapAnswer}`)
    assert.equal(locationText(t, m, bars, pos, center), `${dict.mapTurn} 11 · ${dict.mapAnswer}`)
    assert.equal(locationText(t, m, bars, pos, center + 8), '')
    assert.equal(locationText(t, m, [], pos), `${dict.mapScroll} 50%`)
    assert.equal(locationText(t, m, bars, position(m, m.range)), `${dict.mapScroll} 100%`)
    assert.equal(locationText(t, m, [{ ...bars[0], turn: null }], pos, center), dict.mapAnswer)
    assert.equal(locationText(t, geometry(920, 920, 120), [], { top: 0, offset: 0, percent: 0 }), dict.mapFits)
  }
})

test('cancel can restore the original scrollTop only on the original coordinate system', () => {
  const map = geometry(800, 9200, 140)
  for (const top of [0, 1234.5, map.range]) {
    const start = { range: map.range, view: map.view, top }
    assert.equal(rollback(start, map, map.range), top)
    assert.equal(rollback(start, geometry(800, 9200, 200), map.range), null, 'taller input')
    assert.equal(rollback(start, geometry(800, 9600, 140), map.range + 400), null, 'prepend')
    assert.equal(rollback(start, map, map.range + 400), null, 'pending measurement')
  }
})

test('wheel units, browser zoom, keyboard paging, home/end and unrelated keys', () => {
  const m = geometry(800, 3000, 190)
  for (const [extra, expected] of [[{}, 2], [{ deltaMode: 1 }, 42], [{ deltaMode: 2 }, 1220],
    [{ ctrlKey: true }, 0], [{ metaKey: true }, 0], [{ deltaY: NaN }, 0], [{ deltaY: -4 }, -4]]) {
    assert.equal(wheelPixels({ deltaY: 2, ...extra }, m.view, 21), expected)
  }
  assert.equal(wheelPixels({ deltaY: -2, deltaMode: 1 }, 300, NaN), -32)
  assert.equal(wheelPixels({ deltaY: 2, deltaMode: 2 }, 0, 24), 0)
  assert.equal(keyTarget('ArrowUp', 42, m), 2)
  assert.equal(keyTarget('ArrowDown', m.range - 3, m), m.range)
  assert.equal(keyTarget('PageUp', 50, m), 0)
  assert.equal(keyTarget('PageDown', 500, m), 1110)
  assert.equal(keyTarget('Home', 120, m), 0)
  assert.equal(keyTarget('End', 120, m), 2200)
  assert.equal(keyTarget('Tab', 120, m), null)
})

test('only dirty batches measure; no idle animation or stale callbacks after disposal', () => {
  const scheduled = [], cancelled = [], draws = []
  const q = batch(fn => scheduled.push(fn) - 1, id => cancelled.push(id), (...args) => draws.push(args))
  for (let i = 0; i < 100; i++) q.request()
  assert.equal(scheduled.length, 1)
  scheduled[0]()
  assert.deepEqual(draws, [[Infinity, false]])
  assert.equal(scheduled.length, 1)
  q.request(233); q.request(231); q.request()
  scheduled[1]()
  assert.deepEqual(draws[1], [231, false])
  q.request(25); q.request(0, true); q.request()
  scheduled[2]()
  assert.deepEqual(draws[2], [0, true])
  q.request(0, true); q.dispose(); q.dispose(); q.request()
  scheduled[3]()
  assert.deepEqual(cancelled, [3])
  assert.equal(draws.length, 3)
  assert.equal(scheduled.length, 4)
})

test('main width controls retain their 24px clearance after the lane shifts the scrollport', () => {
  for (const [side, sign] of [['left', '-'], ['right', '+']]) {
    const rule = css.split(`:scope:has(.dswh-frame > .dh-turn-map[data-live]:not([data-studio])) > [data-width-handle="${side}"] {`)[1]?.split('}')[0]
    assert.equal(rule?.trim(), `max-width:max(0px,calc((100% - var(--dh-turn-lane) ${sign} var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));`)
    for (const [body, column, inset] of [[788, 680, 0], [820, 680, 0], [850, 680, 0], [1090, 680, 260], [1640, 880, 0]]) {
      const lane = Math.max(30, Math.min(64, body * 0.05))
      const gutter = (body - lane + (side === 'left' ? -inset : inset) - column) / 2
      const width = Math.max(0, Math.min(10, gutter - 48))
      assert.ok(!width || gutter - 24 - width >= 24)
      if (body === 788) assert.equal(width, 0)
      if (body === 820) assert.equal(width, 1.5)
      if (body === 1640) assert.equal(width, 10)
    }
  }
})

test('static viewport outline against the rail and viewport wash in both palettes', t => {
  const mix = (a, b, p) => a.map((v, i) => v * p + b[i] * (1 - p))
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], .05)
  const contrast = (a, b) => Math.max(luminance(a) / luminance(b), luminance(b) / luminance(a))
  const [, pct] = /--dh-map-edge:color-mix\(in srgb,var\(--dsw-alias-brand-primary\) (\d+)%,var\(--dsw-alias-label-primary\)\)/.exec(css)
  assert.match(css, /background:color-mix\(in srgb,currentColor 9%,transparent\); border:1px solid var\(--dh-map-edge\)/)
  assert.match(css, /background:color-mix\(in srgb,var\(--dsw-alias-label-tertiary\) 5%,transparent\)/)
  for (const mode of ['light', 'dark']) {
    const [accent, ink, muted, base] = ['brand-primary', 'label-primary', 'label-tertiary', 'bg-base']
      .map(key => tokens[`--dsw-alias-${key}`][mode].slice(1).match(/../g).map(v => parseInt(v, 16)))
    const edge = mix(accent, ink, pct / 100), rail = mix(muted, base, .05), wash = mix(accent, rail, .09)
    const min = Math.min(contrast(edge, rail), contrast(edge, wash))
    t.diagnostic(`${mode} minimum ${min.toFixed(2)}:1`)
    assert.ok(min >= 3)
  }
})

test('integration source contract: no global observers, content scraping, private classes, theme literals or hidden controls', async () => {
  const src = await readFile(new URL('../../../src/dshome/progress/index.mjs', import.meta.url), 'utf8')
  assert.equal(typeof createProgress, 'function')
  assert.deepEqual(Object.keys(progressZh), Object.keys(progressEn))
  assert.match(progressZh.mapName, /已加载/)
  assert.match(progressEn.mapName, /loaded/)
  assert.match(src, /changes\.observe\(native,/)
  assert.match(src, /body\.dataset\.conversationSession !== sessionId/)
  assert.match(src, /box\?\.querySelector\(`:scope > \$\{composer\}`\)/)
  assert.match(src, /box\.querySelectorAll\(column\)\)\.find\(el =>\s+el\.closest\(content\) === body && el\.closest\(scroller\) === box/)
  assert.match(src, /\[data-step-process-body\]/)
  assert.match(src, /const members = groups\.get\(e\.target\)/)
  assert.match(src, /native\.contains\(port\) && port\.contains\(flow\)/)
  assert.match(src, /queue\.dispose\(\); changes\.disconnect\(\); abort\.abort\(\); detach\(\)/)
  assert.match(src, /'aria-label': t\('mapName'\)/)
  assert.match(src, /rail\.setAttribute\('aria-valuetext', value\)/)
  assert.match(src, /if \(name === 'pointercancel'\) cancelDrag\(\)/)
  assert.match(src, /win\.clearTimeout\(keyTimer\)/)
  assert.match(css, /\.dh-turn-map::before \{content:''; position:absolute; inset:0 -3px\}/)
  assert.match(css, /\.dh-turn-map\[data-locate\]::after[^}]*pointer-events:none/)
  assert.doesNotMatch(src, /document\.|window\.|\.innerHTML|\.innerText|\.textContent(?! =)|setInterval|localStorage|fetch\(|\.click\(|dispatchEvent|\.chat\.aside/)
  assert.match(css, /@scope .*data-conversation-variant="main".* to \(\[data-conversation-content\]\)/)
  assert.match(css, /margin-right:var\(--dh-turn-lane\)/)
  assert.match(css, /\[data-width-handle\] \{\s*margin-left:calc\(var\(--dh-turn-lane\) \/ -2\); margin-right:calc\(var\(--dh-turn-lane\) \/ 2\)/)
  assert.doesNotMatch(css, /#[a-f\d]{3}|!important|position:fixed|animation:|\[class\*|\bnav\b/)
})

// Real ASAR source contract, not a simulation of layout or user gestures.
if (process.versions.electron && process.env.DSH_INSTALL_DIR) {
  test('rc.4 owns the main scrollport, direct footer, width handles, ChatAside, flow and nested row anchors', async () => {
    const read = name => readFile(join(process.env.DSH_INSTALL_DIR, '..', `dsh-client-ui-${name}.tsx`), 'utf8')
    const conversation = name => read(`conversation/src/client/skeleton/${name}`)
    const chat = name => read(`chat/src/client/chat/${name}`)
    const body = await conversation('ConversationContent')
    assert.match(body, /data-conversation-content=""\s+data-conversation-variant=\{props\.variant\}\s+data-conversation-session=\{sessionId\}/)
    assert.match(body, /data-conversation-scroll="">\s*\{sessionId === undefined \? null : <Views \/>\}\s*\{composerSeat\}/)
    assert.match(body, /data-composer-seat=""/)
    assert.match(await conversation('ConversationWidthControls'), /data-width-handle=\{props\.side\}/)
    assert.match(await chat('ChatView'), /<ChatAside [^>]*\/>[\s\S]*?data-chat-flow=""/)
    const node = await chat('ChatNodeSeat')
    for (const marker of ['flow-key', 'flow-kind', 'group-part', 'turn']) assert.ok(node.includes(`data-chat-${marker}=`))
    assert.match(node, /data-turn-process-hidden=\{processHidden/)
    const group = await chat('ChatGroupSeat')
    assert.match(group, /data-chat-group-key=\{groupKey\}[\s\S]*?data-chat-paging-anchor=\{grouped && !open/)
    assert.match(group, /data-step-process-body[\s\S]*?data-step-process-content data-chat-flow=""/)
  })
}
