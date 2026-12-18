const describe = (...parts) => parts.filter(Boolean).join(' · ')
export const seatWidth = 76

// Only native click commits. Enter, Space, touch and assistive activation all
// have one path; neither the thumb nor the trough is a separate target.
export function modeButton(tr, { selected, ready, button, alert, notice, onToggle }) {
  const checked = ready === true && selected === true
  const disabled = ready !== true
  const summary = describe(alert, notice, !disabled && tr(checked ? 'Back' : 'Open'))
  return {
    type: 'button', ref: button, disabled, title: summary, className: 'dh-studio-entry dh-mode-switch',
    role: 'switch', 'aria-checked': checked, 'aria-label': tr('StudioName'), 'aria-description': summary,
    onClick(e) {
      e.stopPropagation()
      if (!disabled && !e.defaultPrevented && !e.repeat && (e.button == null || e.button === 0)) onToggle()
    },
    onKeyDown(e) {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.stopPropagation()
      if (e.repeat || e.nativeEvent?.isComposing) e.preventDefault()
    },
  }
}

export function createModeSwitch(React, tr) {
  const h = React.createElement
  return function ModeSwitch(props) {
    const { selected, alert, notice, lost, renderFailed, inserted } = props
    const warning = lost || renderFailed || (!selected && alert)
    return h('span', { className: 'dh-mode-seat', 'data-brand-seat': !props.inline, title: props.ready ? undefined : notice },
      h('style', null, modeSwitchCss),
      h('button', modeButton(tr, props),
        h('span', { className: 'dh-mode-track', 'aria-hidden': true },
          h('span', { className: 'dh-mode-caption dh-mode-chat' }, tr('Chat')),
          h('span', { className: 'dh-mode-caption dh-mode-desk' }, tr('Desk')),
          h('span', { className: 'dh-mode-grip' }, h('span', { className: 'dh-mode-lamp' }),
            (warning || inserted) && h('span', { className: 'dh-mode-badge' }, warning ? '!' : '✓')))),
      h('span', { className: 'dh-mode-status', role: 'status' }, describe(!selected && alert, notice)))
  }
}

export const modeSwitchCss = `
.dh-mode-seat {
  position:relative; display:inline-flex; flex:none; width:${seatWidth}px; height:30px;
  pointer-events:auto; -webkit-app-region:no-drag; user-select:none;
}
.dh-studio-entry.dh-mode-switch {
  --ink:var(--dsw-alias-label-primary); --paper:var(--dsw-alias-bg-layer-1);
  --blue:var(--dsw-alias-brand-primary);
  --edge:var(--dsw-alias-border-l2);
  display:grid; place-items:center; position:relative; appearance:none; box-sizing:border-box;
  width:100%; height:100%; margin:0; padding:0; background:transparent; border:none;
  border-radius:8px; cursor:pointer; touch-action:manipulation; direction:ltr;
  pointer-events:auto; -webkit-app-region:no-drag;
}
.dh-mode-switch * {pointer-events:none; box-sizing:border-box}
.dh-mode-switch .dh-mode-track {
  position:relative; display:block; width:74px; height:24px; padding:3px; border-radius:7px;
  background-color:color-mix(in srgb,var(--dsw-specific-sidebar-fill) 84%,var(--dsw-alias-border-l2));
  box-shadow:inset 0 0 0 1px var(--edge);
}
/* Stationary print. Each mask travels twice the grip distance so the old
   legend is completely gone before the other one starts to emerge. */
.dh-mode-switch .dh-mode-caption {
  position:absolute; top:3px; width:40px; height:18px; text-align:center;
  color:var(--dsw-alias-label-secondary); font:500 12px/18px system-ui,sans-serif; letter-spacing:normal;
  white-space:nowrap;
}
.dh-mode-switch .dh-mode-chat {left:3px; clip-path:inset(0 0% 0 0%)}
.dh-mode-switch .dh-mode-desk {right:3px; clip-path:inset(0 0% 0 200%)}
.dh-mode-switch[aria-checked=true] .dh-mode-chat {clip-path:inset(0 200% 0 0%)}
.dh-mode-switch[aria-checked=true] .dh-mode-desk {clip-path:inset(0 0% 0 0%)}
.dh-mode-switch .dh-mode-grip {
  display:grid; place-items:center; position:relative; width:28px; height:18px; transform:translateX(40px);
  border-radius:5px; background:var(--dsw-alias-bg-layer-2);
  box-shadow:0 1px 2px color-mix(in srgb,var(--edge) 65%,transparent),
    inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-label-tertiary) 50%,var(--edge));
}
.dh-mode-grip::before {
  content:''; width:1px; height:8px; margin-right:4px; color:var(--dsw-alias-label-tertiary);
  background:currentColor; box-shadow:-3px 0,3px 0;
}
.dh-mode-grip .dh-mode-lamp {
  position:absolute; right:4px; top:4px; width:2px; height:10px; border-radius:2px;
  background:var(--edge);
}
.dh-mode-switch[aria-checked=true] .dh-mode-grip {transform:translateX(0)}
.dh-mode-switch[aria-checked=true] .dh-mode-lamp {background:var(--blue)}
.dh-mode-switch[aria-checked=true] .dh-mode-track {background-color:color-mix(in srgb,var(--dsw-specific-sidebar-fill) 90%,var(--dsw-alias-brand-primary))}
.dh-mode-switch:enabled:hover .dh-mode-track {outline:1px solid color-mix(in srgb,var(--blue) 40%,var(--edge))}
.dh-mode-switch:enabled:active .dh-mode-grip {top:1px}
.dh-mode-switch:focus-visible {outline:2px solid var(--blue); outline-offset:-1px}
.dh-mode-switch:disabled {cursor:not-allowed; filter:grayscale(1)}
.dh-mode-switch .dh-mode-badge {
  position:absolute; top:-5px; left:-2px; width:13px; height:13px; border-radius:50%;
  font:700 12px/13px sans-serif; background:var(--ink); color:var(--paper);
}
.dh-mode-status {position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap}
@media (prefers-reduced-motion:no-preference) {
  .dh-mode-switch {--dh-slide:180ms cubic-bezier(.22,.82,.25,1)}
  .dh-mode-switch .dh-mode-grip {transition:transform var(--dh-slide)}
  .dh-mode-switch .dh-mode-caption {transition:clip-path var(--dh-slide)}
  .dh-mode-switch .dh-mode-track {transition:background-color var(--dh-slide)}
  .dh-mode-switch .dh-mode-lamp {transition:background-color var(--dh-slide)}
}
@media (forced-colors:active) {
  .dh-mode-switch .dh-mode-track,.dh-mode-switch .dh-mode-grip {outline:1px solid ButtonText}
  .dh-mode-switch .dh-mode-track,.dh-mode-switch[aria-checked=true] .dh-mode-track {forced-color-adjust:none; background:ButtonFace}
  .dh-mode-switch .dh-mode-caption {color:ButtonText; text-shadow:none}
  .dh-mode-switch .dh-mode-grip {background:ButtonText; box-shadow:none}
  .dh-mode-switch .dh-mode-grip::before {color:ButtonFace; box-shadow:-3px 0,3px 0}
  .dh-mode-switch .dh-mode-lamp {background:ButtonText; outline:1px solid ButtonFace}
  .dh-mode-switch[aria-checked=true] .dh-mode-lamp {background:ButtonFace; box-shadow:none}
  .dh-mode-switch .dh-mode-badge {color:HighlightText; background:Highlight}
  .dh-mode-switch:focus-visible {outline-color:Highlight}
}
`
