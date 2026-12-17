import { fishPath } from '../theme/fish.mjs'

// The hit boundary is the centre of the *button*, not of an icon or label.
// The two resting positions are the centres of its equal, inset segments.
const inset = 2
const reveal = position => `inset(0 ${50 - position * 50}% 0 ${position * 50}% round 6px)`

export function createSlide(preview) {
  let hand = null, tap = null, handled = false
  function cancel(id) {
    if ((!hand && tap == null) || (id != null && id !== hand?.id)) return
    hand = null
    tap = null
    handled = true
    preview(null)
  }
  function move({ pointerId, clientX, clientY }) {
    if (!hand || hand.id !== pointerId) return
    const dx = Math.abs(clientX - hand.x), dy = Math.abs(clientY - hand.y)
    if (dy > 8 && (dy > dx || dy > hand.height)) return cancel(pointerId)
    if (!hand.dragging && dx < 5) return
    hand.dragging = true
    hand.position = Math.min(1, Math.max(0, .5 + (clientX - hand.middle) / hand.travel))
    preview(hand.position)
  }
  return {
    start({ pointerId, button, isPrimary, clientX, clientY, currentTarget }) {
      if (hand || button !== 0 || !isPrimary) return false
      const { left, top, width, height } = currentTarget.getBoundingClientRect()
      if (width <= 2 * inset) return false
      handled = false
      tap = null
      hand = { id: pointerId, x: clientX, y: clientY, left, top, width, height,
        middle: left + width / 2, travel: width / 2 - inset }
      return true
    },
    move, cancel,
    finish(event, checked) {
      move(event)
      if (!hand || hand.id !== event.pointerId) return false
      const { dragging, position, x, middle, left, top, width, height } = hand
      const { clientX, clientY } = event
      // Capture also delivers pointerup outside the button. A tap needs the
      // same destination at both ends, not just a rounded click coordinate.
      if (clientY < top || clientY >= top + height || (!dragging &&
          (clientX < left || clientX >= left + width || (clientX >= middle) !== (x >= middle)))) {
        cancel(event.pointerId)
        return false
      }
      hand = null
      if (!dragging) {
        tap = x >= middle
        return false // Commit on native click only, after capture is released.
      }
      handled = true
      preview(null)
      return (position >= .5) !== checked
    },
    click({ detail, currentTarget, clientX, button }, checked) {
      // Keyboard and assistive technology have no pointer destination. Never
      // swallow these clicks when a captured drag or cancellation just ended.
      if (detail === 0) { cancel(); return true }
      if (handled || hand || (button != null && button !== 0)) return false
      if (tap != null) {
        const change = tap !== checked
        tap = null
        return change
      }
      const { left, width } = currentTarget.getBoundingClientRect()
      const x = clientX - left
      return x >= 0 && x < width && (x >= width / 2) !== checked
    },
  }
}

const describe = (...parts) => parts.filter(Boolean).join(' · ')

export function modeButton(tr, { hero, selected, ready, button, alert, notice, onToggle }, slide) {
  const checked = ready === true && selected === true
  const disabled = ready !== true || (hero && checked)
  const summary = describe(alert, notice, !disabled && tr(checked ? 'Back' : 'Open'))
  const common = {
    type: 'button', ref: button, disabled, title: summary, 'data-whale-open': checked,
    'aria-description': summary || undefined,
  }
  // The hero is inside native content. Keep its ref for Back's return focus,
  // without adding a second switch or making a hidden action operable.
  if (hero) return {
    ...common, className: 'dswh-toggle dh-studio-entry dh-mode-launch', hidden: checked,
    'aria-label': tr('Open'), onClick: () => { if (!disabled) onToggle() },
  }
  return {
    ...common, className: 'dswh-toggle dh-studio-entry dh-mode-switch', role: 'switch',
    'aria-checked': checked, 'aria-label': `${tr('Brand')} ${tr('StudioEntry')}`,
    onClick: e => { if (!disabled && !e.defaultPrevented && slide.click(e, checked)) onToggle() },
    onKeyDown: e => {
      if (disabled || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return // Native Enter / Space.
      e.preventDefault()
      slide.cancel()
      if (!e.repeat && (e.key === 'ArrowRight') !== checked) onToggle()
    },
    onPointerDown: e => {
      if (!disabled && !e.defaultPrevented && slide.start(e)) e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: slide.move,
    onPointerUp: e => { if (slide.finish(e, checked) && !disabled) onToggle() },
    onPointerCancel: e => slide.cancel(e.pointerId),
    onLostPointerCapture: e => slide.cancel(e.pointerId),
    onBlur: () => slide.cancel(),
  }
}

export function createModeSwitch(React, tr) {
  const h = React.createElement
  const fish = h('svg', { viewBox: '0 0 23.16 17.04', width: 16, height: 12,
    'aria-hidden': true, focusable: false, fill: 'currentColor' }, h('path', { d: fishPath }))
  const bubble = h('svg', { viewBox: '0 0 16 16', width: 15, height: 15,
    'aria-hidden': true, focusable: false, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinejoin: 'round', strokeLinecap: 'round' },
  h('path', { d: 'M5.5 2h5A4 4 0 0 1 14.5 6v2.5a4 4 0 0 1-4 4H7L3 14.5l.5-2.7a4 4 0 0 1-2-3.3V6a4 4 0 0 1 4-4ZM5 6h6M5 8.8h3.5' }))

  function segments(attrs, position, alert, notice) {
    const checked = attrs['aria-checked']
    const option = (work, icon, label) => h('span', {
      className: 'dh-mode-option', 'data-current': work === checked,
      title: !attrs.disabled && work === checked ? describe(alert, notice, tr(work ? 'StudioEntry' : 'Chat')) : attrs.title,
    }, icon, h('span', { className: 'dh-mode-label' }, label))
    const pair = h(React.Fragment, null, option(false, bubble, tr('Chat')), option(true, fish, tr('StudioShort')))
    // A single moving cutout paints the inverse ink and its background together.
    // Even midway through a drag, no light glyph sits on a light surface. Only
    // the base layer receives hover; neither paint layer is an accessible action.
    return h('span', { className: 'dh-mode-track', 'aria-hidden': true },
      h('span', { className: 'dh-mode-row' }, pair),
      h('span', { className: 'dh-mode-row dh-mode-plate', style: position == null ? undefined
        : { clipPath: reveal(position), transition: 'none' } }, pair))
  }

  return function ModeSwitch(props) {
    const { hero, selected, ready, sessionId, generation, alert, notice, lost, renderFailed, inserted } = props
    const [position, preview] = React.useState(null)
    const [slide] = React.useState(() => createSlide(preview))
    React.useLayoutEffect(() => { slide.cancel() }, [slide, hero, selected, ready, sessionId, generation])
    const attrs = modeButton(tr, props, slide)
    const receipt = ready && inserted
    const warning = lost || renderFailed || (!selected && alert)
    const body = hero ? h(React.Fragment, null, fish, h('span', { className: 'dh-mode-label' }, tr('StudioEntry')))
      : segments(attrs, position, alert, notice)
    return h(React.Fragment, null,
      h('button', attrs, body, (warning || receipt) && h('span', {
        className: 'dh-mode-badge', 'aria-hidden': true, 'data-receipt': receipt && !warning,
      }, warning ? '!' : '✓')),
      h('span', { className: 'dh-mode-status', role: 'status' }, describe(!selected && alert, notice)))
  }
}

export const modeSwitchCss = `
.dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch) {
  --mode-ink:var(--dsw-alias-label-primary); --mode-paper:var(--dsw-alias-bg-layer-1);
  --mode-accent:var(--dsw-alias-brand-primary);
  --mode-wash:color-mix(in srgb,var(--mode-accent) 9%,var(--mode-paper));
  --mode-blue:color-mix(in srgb,var(--mode-accent) 84%,var(--mode-ink));
  display:inline-flex; position:relative; align-items:stretch; justify-content:center;
  box-sizing:border-box; flex:0 1 auto; margin:0; min-height:30px; padding:${inset}px;
  appearance:none; border:0; border-radius:9px; corner-shape:round; background:var(--mode-wash);
  color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; font-weight:500; line-height:1.25;
  letter-spacing:normal; white-space:nowrap; cursor:pointer; user-select:none; -webkit-app-region:no-drag;
}
.dh-studio-entry.dh-mode-switch {
  container:dh-mode / inline-size; inline-size:128px; min-inline-size:48px; max-inline-size:100%;
  touch-action:pan-y pinch-zoom; direction:ltr;
}
.dh-mode-switch .dh-mode-track {display:grid; flex:1; min-width:0}
.dh-mode-switch .dh-mode-row {
  grid-area:1 / 1; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); min-width:0;
}
.dh-mode-switch .dh-mode-option {display:flex; align-items:center; justify-content:center; gap:3px; min-width:0}
.dh-mode-switch .dh-mode-option[data-current=true] {cursor:default}
.dh-mode-switch .dh-mode-plate {
  background:var(--mode-blue); color:var(--mode-paper);
  clip-path:${reveal(0)}; pointer-events:none;
}
.dh-mode-switch[aria-checked=true] .dh-mode-plate {clip-path:${reveal(1)}}
.dh-studio-entry.dh-mode-launch {
  align-items:center; gap:5px; padding:2px 9px; font-weight:600;
  color:color-mix(in srgb,var(--mode-accent) 60%,var(--mode-ink));
}
.dh-studio-entry.dh-mode-launch[hidden] {display:none}
.dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch) svg {display:block; flex:none; pointer-events:none}
.dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch):focus-visible {outline:2px solid var(--mode-blue); outline-offset:1px}
.dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch):disabled {cursor:not-allowed; opacity:.62}
.dh-mode-switch:disabled .dh-mode-option {cursor:inherit}
.dh-studio-entry .dh-mode-badge {
  position:absolute; top:0; left:0; display:grid; place-items:center; width:11px; height:11px; pointer-events:none;
  font-size:10px; font-weight:700; line-height:1; border-radius:50%; background:var(--mode-ink); color:var(--mode-paper);
  box-shadow:0 0 0 1px var(--mode-paper);
}
.dh-studio-entry .dh-mode-badge[data-receipt=true] {background:var(--mode-blue)}
.dh-mode-switch:has(.dh-mode-badge) .dh-mode-option:first-child {padding-inline-start:4px}
.dh-mode-launch:has(.dh-mode-badge) {padding-inline-start:13px}
.dh-mode-status {position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap}
@media (hover:hover) {
  .dh-mode-switch:enabled .dh-mode-row:not(.dh-mode-plate) .dh-mode-option:hover,
  .dh-studio-entry.dh-mode-launch:enabled:hover {color:var(--mode-ink)}
}
@container dh-mode (max-width:117px) {
  .dh-mode-switch .dh-mode-label {display:none}
  .dh-mode-switch:has(.dh-mode-badge) .dh-mode-option:first-child {padding-top:4px}
}
@container (max-width:700px) {
  .dh-studio-entry.dh-mode-switch {max-inline-size:48px}
}
@media (max-width:1100px) {
  .dh-studio-entry.dh-mode-switch {max-inline-size:48px}
}
@media (max-width:560px) {
  .dh-mode-launch .dh-mode-label {display:none}
}
@media (pointer:coarse) {
  .dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch) {min-height:36px}
}
@media (prefers-reduced-motion:no-preference) {
  .dh-mode-switch .dh-mode-plate {transition:clip-path 170ms cubic-bezier(.22,.82,.25,1)}
}
@media (forced-colors:active) {
  .dh-mode-switch .dh-mode-plate {forced-color-adjust:none; background:Highlight; color:HighlightText}
  .dh-studio-entry:is(.dh-mode-switch,.dh-mode-launch):disabled {opacity:1}
  .dh-studio-entry .dh-mode-badge {outline:1px solid currentColor}
}
`
