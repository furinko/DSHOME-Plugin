export const seatWidth = 104

// r4 "Paper Thumb + Ink Pip" mode toggle. One native button is the whole
// visible block and the whole hit area: the paper thumb, both always-visible
// labels, the 5px ink pip and the badge are decorative children of that button
// with pointer-events:none. Clicking anywhere on the button (either label, the
// thumb, inner padding or the 3px outer hit band) flips to the other mode once.
// aria-pressed is true exactly while the Whale Desk is ready and selected.
export function deriveMode(props, tr) {
  const ready = props.ready === true
  const selected = props.selected === true
  const alert = props.alert || ''
  const notice = props.notice || ''
  const lost = props.lost === true
  const renderFailed = props.renderFailed === true
  const inserted = props.inserted === true
  const deskActive = ready && selected
  const mode = deskActive ? 'desk' : 'chat'
  const disabled = !ready
  const warning = lost || renderFailed || (!selected && !!alert)
  const badge = warning ? '!' : inserted ? '✓' : ''
  const chunks = []
  // lost / renderFailed already carry the full reason and next step. When one
  // is set, the generic notice from the host is redundant; other notices
  // (missing main session, custom alerts) still surface. Duplicates collapse.
  for (const part of [alert, lost ? tr('Lost') : '', renderFailed ? tr('RenderFailed') : '',
    !lost && !renderFailed ? notice : '', inserted ? tr('Inserted') : '']) {
    if (part && !chunks.includes(part)) chunks.push(part)
  }
  const statusText = chunks.join(' ')
  const suffix = [inserted ? tr('InsertedShort') : '', statusText].filter(Boolean).join(' ')
  const withSuffix = text => suffix ? text + ' ' + suffix : text
  const descChat = withSuffix(tr('ModeChatNext'))
  const descDesk = withSuffix(tr('ModeDeskNext'))
  const statusGlyph = !statusText ? '' : (alert || lost || renderFailed || disabled || warning) ? '!'
    : inserted ? '✓' : notice ? '!' : ''
  return {
    mode, deskActive, pressed: deskActive, disabled, warning, badge, statusText, statusGlyph,
    chatPressed: mode === 'chat', deskPressed: mode === 'desk',
    chatLabel: tr('Chat'), deskLabel: tr('Desk'), name: tr('ModeLabel'),
    descChat, descDesk, desc: mode === 'desk' ? descDesk : descChat,
  }
}

function statusRegion(h, d, inline) {
  const children = d.statusText ? [
    h('span', { key: 'glyph', className: 'dh-mode-status-glyph', 'aria-hidden': true }, d.statusGlyph),
    h('span', { key: 'text', className: 'dh-mode-status-text' }, d.statusText),
  ] : []
  return h('span', {
    className: 'dh-mode-status', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true',
    'data-inline': inline ? 'true' : undefined,
  }, ...children)
}

export function createModeSwitch(React, tr) {
  const h = React.createElement
  return function ModeSwitch(props) {
    const d = deriveMode(props, tr)
    const inline = props.inline === true
    // The seat and the live status are adjacent siblings (React Fragment), so
    // in the wide wrapper they become grid items 2 (column 2, toolbar row) and
    // 3 (row 2 across both columns) of .dh-mode-session. In the inline fallback
    // the same two nodes stand alone and the status stays sr-only.
    return h(React.Fragment, null,
      h('span', {
        className: 'dh-mode-seat', 'data-inline': inline ? 'true' : undefined,
        'data-compact': props.compact || undefined,
      },
        h('style', null, modeSwitchCss),
        h('button', {
          type: 'button', className: 'dh-mode-button', ref: props.button,
          'data-mode': d.mode, 'aria-pressed': d.deskActive, 'aria-label': d.name,
          'aria-description': d.desc, title: d.desc, disabled: d.disabled,
          // Enabled and not prevented: every native click flips exactly once,
          // including clicks on the currently selected side, the thumb, the
          // inner padding and the ::before hit band. A double click is two
          // presses (two flips); holding the mouse down commits nothing.
          onClick(e) {
            e.stopPropagation()
            if (d.disabled || e.defaultPrevented) return
            props.onToggle?.(d.mode === 'desk' ? 'chat' : 'desk', e)
          },
          // Enter/Space remain native activation: one click per press. Only
          // repeats and IME composition have their keydown default suppressed;
          // propagation stops so host shortcuts never double-handle a toggle.
          // There are no arrow/Home/End options anymore: one Tab stop only.
          onKeyDown(e) {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.stopPropagation()
            if (e.repeat || e.nativeEvent?.isComposing) e.preventDefault()
          },
        },
          props.icon || h('span', { className: 'dh-mode-thumb', 'aria-hidden': true }),
          !props.compact && h('span', { className: 'dh-mode-labels' },
            h('span', { className: 'dh-mode-label', 'data-mode': 'chat' }, d.chatLabel),
            h('span', { className: 'dh-mode-label', 'data-mode': 'desk' }, d.deskLabel)),
          d.badge ? h('span', { key: 'badge', className: 'dh-mode-badge', 'aria-hidden': true }, d.badge) : null)),
      statusRegion(h, d, inline))
  }
}

export const makeCss = `
.dh-make-board {
  display:flex; align-items:center; justify-content:center; gap:5px; width:100%; min-width:0; height:38px;
  padding:0 5px; border:0; border-radius:10px; font:inherit; font-weight:500; cursor:pointer;
  background:var(--dshome-mode-field); color:var(--dsw-alias-label-primary); -webkit-app-region:no-drag;
}
.dh-make-board > span:first-child {font-size:18px; line-height:1}
.dh-make-board > span + span {overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px}
.dh-make-board:enabled:hover {background:var(--dshome-mode-hover-field)}
.dh-make-board:focus-visible {outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px}
.dh-make-board:disabled {opacity:.55; cursor:not-allowed}
/* rc.4 reserves a title-bar position only for its own New Session. No
   invisible tab stop in a zero-width column; the center keeps its actions. */
html[data-windows-titlebar] .dh-make-board[data-compact] {display:none}
`

// Production r4 component rules, migrated from the PRODUCTION COMPONENT RULES
// segment of specs/dshome-toggle-r4-20261221/preview/r4.css. Colours come only
// from the 17 paired --dshome-mode-* palette tokens or existing host tokens;
// there is no preview [data-theme] switch. The two thumb shadows live in the
// component CSS (light-dark follows the host's color-scheme) and carry no glow,
// halo, inset ring or thumb border. Sizes: seat/button 104x38, labels 48x30,
// thumb 48x30 with concentric radius 6 (outer radius 10, border 1, padding 3).
// The native button's own ::before extends the same hit target to 110x44.
export const modeSwitchCss = `
${makeCss}
/* HOC wrapper: supported sidebar.session.action composition. The native
   New Session child occupies column 1 untouched; the toggle is column 2.
   Status is row 2 across both columns only while it has content. */
.dh-mode-session {
  position: relative; flex: 1 1 auto; min-width: 0;
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  column-gap: 8px; row-gap: 6px; padding-bottom: 3px;
  --dh-mode-shadow: 0 1px 2px light-dark(rgba(26,34,51,.12), rgba(0,0,0,.38));
  --dh-mode-hover-shadow: 0 1px 3px light-dark(rgba(26,34,51,.16), rgba(0,0,0,.46));
}
.dh-mode-session > :first-child { min-width: 0; }
.dh-mode-seat {
  position: relative; display: block; flex: none; width: ${seatWidth}px; height: 38px;
  pointer-events: auto; -webkit-app-region: no-drag;
  --dh-mode-shadow: 0 1px 2px light-dark(rgba(26,34,51,.12), rgba(0,0,0,.38));
  --dh-mode-hover-shadow: 0 1px 3px light-dark(rgba(26,34,51,.16), rgba(0,0,0,.46));
}
.dh-mode-seat[data-inline="true"] { flex: none; width: ${seatWidth}px; height: 38px; }

/* The single native button IS the whole visible block and the whole hit area. */
.dh-mode-button {
  position: relative; box-sizing: border-box; display: block;
  width: ${seatWidth}px; height: 38px; margin: 0; padding: 3px;
  appearance: none; -webkit-appearance: none;
  background-color: var(--dshome-mode-field);
  border: 1px solid var(--dshome-mode-border); border-radius: 10px; corner-shape: round;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 12px; line-height: 18px; font-weight: 500;
  letter-spacing: 0.01em; text-align: center; direction: ltr;
  cursor: pointer; isolation: isolate; overflow: visible;
  touch-action: manipulation; -webkit-tap-highlight-color: transparent;
  -webkit-user-select: none; user-select: none; -webkit-app-region: no-drag;
  transition: background-color 150ms ease, border-color 150ms ease;
}
/* Invisible 3 CSS px extension beyond the border box on every side:
   hit area 110 x 44 px. It belongs to the same native button. */
.dh-mode-button::before { content: ""; position: absolute; inset: -4px; border-radius: 13px; }
.dh-mode-seat[data-compact][data-inline], .dh-mode-seat[data-compact] .dh-mode-button {
  width:32px; height:32px;
}
.dh-mode-seat[data-compact] .dh-mode-button {display:grid; place-items:center; color:var(--dsw-alias-label-primary)}
.dh-mode-seat[data-compact] .dh-mode-button::before {inset:0}
.dh-mode-seat[data-compact] .dh-mode-button[data-mode="desk"] {color:var(--dsw-alias-brand-primary)}
.dh-mode-thumb {
  position: absolute; left: 3px; top: 3px; width: calc(50% - 3px); height: calc(100% - 6px);
  box-sizing: border-box; border-radius: 6px; corner-shape: round;
  background-color: var(--dshome-mode-thumb); box-shadow: var(--dh-mode-shadow);
  pointer-events: none; z-index: 0;
  transition: transform 180ms cubic-bezier(0.22, 0.82, 0.25, 1), background-color 150ms ease, box-shadow 150ms ease;
}
.dh-mode-button[data-mode="desk"] .dh-mode-thumb { transform: translateX(100%); }
.dh-mode-labels {
  position: relative; z-index: 1; display: grid; grid-template-columns: 1fr 1fr; align-items: stretch;
  width: 100%; height: 100%; pointer-events: none;
}
.dh-mode-label {
  display: inline-flex; align-items: center; justify-content: center; min-width: 0;
  white-space: nowrap; color: var(--dsw-alias-label-secondary); font-weight: 500;
  transition: color 150ms ease;
}
/* Selected label wears the DSHOME wordmark ink. The 5px pip is the non-text
   selected indicator (ink on the raised paper thumb). */
.dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"],
.dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"] {
  color: var(--dshome-mode-ink); font-weight: 600;
}
.dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"]::before,
.dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"]::before {
  content: ""; flex: none; width: 5px; height: 5px; margin-right: 4px; border-radius: 50%; background-color: currentColor;
}

/* Whole-button hover: every surface responds, including when the pointer is
   over the currently selected label or thumb. No per-option hover exists. */
@media (hover: hover) {
  .dh-mode-button:enabled:hover {
    background-color: var(--dshome-mode-hover-field);
    border-color: var(--dshome-mode-hover-border);
  }
  .dh-mode-button:enabled:hover .dh-mode-thumb {
    background-color: var(--dshome-mode-hover-thumb);
    box-shadow: var(--dh-mode-hover-shadow);
  }
}
/* Whole-button press. The paper thumb loses its lift; no transform on the button. */
.dh-mode-button:enabled:active {
  background-color: var(--dshome-mode-active-field);
  border-color: var(--dshome-mode-active-border);
}
.dh-mode-button:enabled:active .dh-mode-thumb {
  background-color: var(--dshome-mode-active-thumb);
  box-shadow: none;
}
/* One focus ring around the single control; no inner per-option ring. */
.dh-mode-button:focus-visible {
  outline: 2px solid var(--dshome-mode-focus);
  outline-offset: 2px;
  box-shadow: none;
}
.dh-mode-button:disabled {
  background-color: var(--dshome-mode-disabled-field);
  border-color: var(--dshome-mode-disabled-border);
  cursor: not-allowed;
}
.dh-mode-button:disabled .dh-mode-thumb { background-color: var(--dshome-mode-disabled-thumb); box-shadow: none; }
.dh-mode-button:disabled .dh-mode-label { color: var(--dshome-mode-disabled-fg); }
.dh-mode-button:disabled[data-mode="chat"] .dh-mode-label[data-mode="chat"],
.dh-mode-button:disabled[data-mode="desk"] .dh-mode-label[data-mode="desk"] {
  color: var(--dshome-mode-disabled-ink); font-weight: 600;
}

/* Decorative badge docked on the top-right corner of the single button. */
.dh-mode-badge {
  position: absolute; top: -5px; right: -5px; z-index: 2; box-sizing: border-box;
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 13px; height: 13px; padding: 0 2px; border-radius: 7px; corner-shape: round;
  background-color: var(--dshome-mode-ink); color: var(--dshome-mode-on-ink);
  font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 9px; line-height: 1; font-weight: 700; text-align: center;
  box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill); pointer-events: none;
}
.dh-mode-badge[hidden] { display: none; }
/* Visible live status: its own readable row under the toolbar row. */
.dh-mode-status {
  grid-column: 1 / -1; min-width: 0; display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: 0;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 12px; line-height: 18px; letter-spacing: 0.01em; font-weight: 500;
  overflow-wrap: anywhere; white-space: normal; pointer-events: none;
}
.dh-mode-status:empty,
.dh-mode-status[data-inline="true"] {
  position: absolute; width: 1px; height: 1px; margin: 0; padding: 0; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0;
}
.dh-mode-status-glyph {
  flex: none; display: inline-flex; align-items: center; justify-content: center; width: 13px; height: 13px;
  margin-top: 2.5px; border-radius: 50%; corner-shape: round;
  background-color: var(--dshome-mode-ink); color: var(--dshome-mode-on-ink);
  font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 9px; line-height: 1; font-weight: 700;
  box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill);
}
.dh-mode-status-text { min-width: 0; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) {
  .dh-mode-thumb, .dh-mode-button, .dh-mode-label { transition: none; }
}
@media (forced-colors: active) {
  /* System colours only. Label spans opt out of forced-colour backfill so the
     selected text stays HighlightText on the Highlight thumb. State colours are
     immediate under forced colours: no colour cross-fade through intermediate
     non-system values. */
  .dh-mode-button, .dh-mode-thumb, .dh-mode-label { transition: none; }
  .dh-mode-button { background-color: ButtonFace; border-color: ButtonText; box-shadow: none; color: ButtonText; }
  .dh-mode-thumb { background-color: Highlight; box-shadow: none; }
  .dh-mode-label { forced-color-adjust: none; color: ButtonText; }
  .dh-mode-button[data-mode="chat"] .dh-mode-label[data-mode="chat"],
  .dh-mode-button[data-mode="desk"] .dh-mode-label[data-mode="desk"] { forced-color-adjust: none; color: HighlightText; }
  /* Must repeat background-color at :disabled specificity: the normal
     disabled rule would otherwise beat the plain .dh-mode-button system fill
     once the browser paints real forced-colour system colours. */
  .dh-mode-button:disabled { background-color: ButtonFace; border-color: GrayText; color: GrayText; }
  .dh-mode-button:disabled .dh-mode-thumb { background-color: GrayText; box-shadow: none; }
  .dh-mode-button:disabled .dh-mode-label { color: GrayText; }
  .dh-mode-button:disabled[data-mode="chat"] .dh-mode-label[data-mode="chat"],
  .dh-mode-button:disabled[data-mode="desk"] .dh-mode-label[data-mode="desk"] { color: Canvas; }
  .dh-mode-button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  .dh-mode-button:enabled:hover { background-color: ButtonFace; border-color: ButtonText; }
  .dh-mode-button:enabled:hover .dh-mode-thumb,
  .dh-mode-button:enabled:active .dh-mode-thumb { background-color: Highlight; box-shadow: none; }
  .dh-mode-button:enabled:active { background-color: ButtonFace; border-color: ButtonText; }
  .dh-mode-badge { background-color: ButtonFace; color: ButtonText; outline: 2px solid ButtonText; outline-offset: 0; box-shadow: none; }
  .dh-mode-status { color: ButtonText; }
  .dh-mode-status-glyph { background-color: ButtonFace; color: ButtonText; outline: 2px solid ButtonText; outline-offset: 0; box-shadow: none; }
}
`
