import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startTiming } from '../../../src/dshome/progress/timing.mjs'

// A single pending frame, including the valid handle 0. No DOM or wall clock.
function clock() {
  let now = 0, id = 0, pending = null
  const timing = startTiming({
    performance: { now: () => now },
    requestAnimationFrame(fn) {
      assert.equal(pending, null)
      pending = fn
      return id++
    },
    cancelAnimationFrame(handle) {
      assert.equal(handle, id - 1)
      pending = null
    },
  })
  return {
    timing, get pending() { return pending },
    tick(ms = 0) {
      now += ms
      const fn = pending
      pending = null
      fn()
    },
  }
}

test('callback cadence includes stalls even with only two draws; p95 is not the maximum', () => {
  const c = clock()
  c.tick(11) // wait for the first callback is not a complete frame
  c.timing.draw(2)
  for (let i = 0; i < 18; i++) c.tick(30)
  c.tick(100)
  c.tick(40)
  c.timing.draw(0.5)
  const stale = c.pending
  assert.deepEqual(c.timing.finish(), { fps: 20000 / 680, p95: 40, slow: 10, draw95: 2 })
  stale()
  assert.equal(c.pending, null)
  assert.equal(c.timing.finish(), null)
})

test('strict slow threshold, separate draw percentile and invalid durations', () => {
  const c = clock()
  c.tick()
  c.tick(33.3)
  c.tick(66.7)
  for (let i = 0; i < 18; i++) c.tick(30)
  for (const ms of [NaN, Infinity, -1]) c.timing.draw(ms)
  for (let i = 20; i > 0; i--) c.timing.draw(i)
  assert.deepEqual(c.timing.finish(), { fps: 31.25, p95: 33.3, slow: 5, draw95: 19 })
})

test('reject short and undersampled runs even with a burst of draws', () => {
  for (const gaps of [[], Array(29).fill(20), [400, 400]]) {
    const c = clock()
    c.tick()
    for (const ms of gaps) c.tick(ms)
    for (let i = 0; i < 100; i++) c.timing.draw(1)
    assert.equal(c.timing.finish(), null)
    assert.equal(c.pending, null)
  }
})

test('cancel before first callback or after a full run discards samples and stops scheduling', () => {
  for (const count of [0, 40]) {
    const c = clock()
    for (let i = 0; i < count; i++) c.tick(20)
    const stale = c.pending
    c.timing.cancel()
    c.timing.cancel()
    stale()
    assert.equal(c.pending, null)
    assert.equal(c.timing.finish(), null)
  }
})

test('a long drag stops at the sample cap without needing draw calls', () => {
  const c = clock()
  for (let i = 0; i <= 4096; i++) c.tick(10)
  assert.equal(c.pending, null)
  assert.deepEqual(c.timing.finish(), { fps: 100, p95: 10, slow: 0, draw95: 0 })
})

for (const [gap, expectedSlow] of [[33.3, 0], [33.301, 100]]) {
  test(`30 consecutive ${gap} ms intervals are ${expectedSlow}% slow`, () => {
    const c = clock()
    c.tick()
    for (let i = 0; i < 30; i++) c.tick(gap)
    assert.equal(c.timing.finish().slow, expectedSlow)
  })
}
