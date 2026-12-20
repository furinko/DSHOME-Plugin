// One opt-in drag, bounded even if its end event never arrives. This measures
// main-thread rAF callback cadence, not GPU presentation or pointer frequency.
const limit = 4096

function p95(samples) {
  samples.sort((a, b) => a - b)
  return samples[Math.ceil(samples.length * 0.95) - 1] ?? 0
}

export function startTiming(win) {
  const gaps = [], draws = []
  let first, last, slow = 0
  let frame = win.requestAnimationFrame(tick)

  function tick() {
    if (frame == null) return
    const now = win.performance.now()
    // Only complete callback-to-callback intervals belong in the average.
    if (last == null) first = now
    else {
      const gap = now - last
      gaps.push(gap)
      // Compare in whole microseconds so subtraction noise at 33.3 ms isn't counted.
      if (Math.round(gap * 1000) > 33_300) slow++
    }
    last = now
    frame = gaps.length < limit ? win.requestAnimationFrame(tick) : null
  }

  function cancel() {
    if (frame != null) win.cancelAnimationFrame(frame)
    frame = null
    gaps.length = draws.length = 0
  }

  return {
    draw(ms) {
      if (frame != null && draws.length < limit && Number.isFinite(ms) && ms >= 0) draws.push(ms)
    },
    finish() {
      const count = gaps.length, span = last - first
      const result = count >= 5 && span >= 600 ? {
        fps: count * 1000 / span,
        p95: p95(gaps),
        slow: slow * 100 / count,
        draw95: p95(draws),
      } : null
      cancel()
      return result
    },
    cancel,
  }
}
