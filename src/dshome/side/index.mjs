// Mount in the existing Frame style only while `show` is true. A layout toggle
// forgets the user's sidebar width; collapsing the dock writes per-Session state.
// Instead, let ordinary host actions (including shortcuts and remote opens) run
// behind this presentation. Leaving the studio reveals the current host state.
const studio = '[data-slot="main"] [data-slot="main.conversation"] [data-slot="conversation.hero.frame"] .dswh-frame[data-dswh-active] > .dswh-work'

// rc.3 AppFrame owns all three seats. Never hide a modal navigation drawer:
// when it opens, the host makes the center inert and owns Escape/focus return.
// A native modal in a column must also remain accessible until it is dismissed.
const frame = '[data-slot="root"] > :has(> [data-rightbar-col] > [data-slot="rightbar"])' +
  `:has(> * > * > ${studio}):not(:has(:is([inert],[hidden],[aria-hidden="true"]) .dswh-frame[data-dswh-active]))` +
  ':not(:has([data-slot="sidebar"] dialog:modal)):not(:has([data-slot="rightbar"] dialog:modal))'

// The center's child is MainPanel, which renders the main slot. Span the center
// across both tracks; never replace the inline grid or measure the left edge.
// The right panel is edge-anchored even without a track. Hide its whole column
// (including its fullscreen layer), handle and opener, not the mounted trees.
export const focusCss = `
${frame} > :has(> * > [data-slot="main"]) { grid-column: 2 / -1; }
${frame} > [data-rightbar-col] { display: none !important; }
${frame} > [data-side="rightbar"] { display: none !important; }
${frame} [data-slot="main"] [data-slot="conversation.session.header.corner"][data-plugin="@deepseek-ai/dsh-client-ui-sidebar-right"] { display: none !important; }
`
