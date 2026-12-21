// Only mounted with the expanded name. Keep the native collapse toggle and
// logo button (including its drag region and New Session gesture) intact.
export const brandCss = `
.dh-home-signature {
  --dh-word:color-mix(in srgb,var(--dsw-alias-brand-primary) 52%,var(--dsw-alias-label-primary));
  display:inline-flex; align-items:center; gap:3px; min-width:0; max-width:100%;
  white-space:nowrap; line-height:1; letter-spacing:normal; user-select:none;
}
.dh-home-signature .dh-home-word {
  display:grid; align-items:center; flex:0 1 auto; width:74px; min-width:0; text-align:left;
  font-size:14px; font-weight:650; letter-spacing:normal;
  color:var(--dh-word);
}
.dh-home-word > .dh-home-face {
  grid-area:1/1; min-width:0; overflow:hidden; text-overflow:ellipsis; opacity:1; filter:opacity(1);
}
.dh-home-word > .dh-home-face[aria-hidden=true] {opacity:0; filter:opacity(0)}
.dh-home-word > .dh-home-face[data-compact=true] {font-size:12px}
.dh-home-signature .dh-home-version {
  flex:none; box-sizing:border-box; width:44px; text-align:center; padding:2px 0; border-radius:5px; pointer-events:auto;
  background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary);
  font:500 10.5px/1.25 ui-monospace,monospace; font-variant-numeric:tabular-nums;
}
/* Squaring each face's contribution keeps the crossover faint (25% each).
   Identical timing preserves complementary progress even on rapid reversals. */
@media (prefers-reduced-motion:no-preference) {
  .dh-home-word > .dh-home-face {transition:opacity 180ms ease-in-out, filter 180ms ease-in-out}
}
@media (hover:hover) and (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  @supports (background-clip:text) {
    .dh-home-signature:hover .dh-home-face {
      background-image:linear-gradient(100deg,var(--dh-word) 40%,var(--dsw-alias-label-primary) 50%,var(--dh-word) 60%);
      background-size:260% 100%; background-position:180% 0; background-clip:text;
      -webkit-text-fill-color:transparent; animation:dh-home-sweep 1.1s ease-out 1;
    }
  }
}
@keyframes dh-home-sweep { from {background-position:180% 0} to {background-position:17.5% 0} }
[data-slot="sidebar"]:has(.dh-home-signature) :has(> [data-slot="sidebar.footer.action"]) {
  flex-direction:column; align-items:stretch; gap:2px;
}
`;

// The host retains ownership of each row, all disclosure state, translation,
// paging, sticky headers, and scroll follow. The scope ends at embedded
// conversations and at the native composer.
// Match one Seat, never both the Seat and its child command/checkpoint. A
// running turn-process returns null but can still have an empty Slot anchor.
const kinds = ['tool-call', 'context', 'system-prompt', 'command', 'manual-compaction', 'compaction', 'turn-process'];
const kindList = `:is(${kinds.map(kind => `[data-chat-flow-kind="${kind}"]`).join(',')})`;
const outer = ':not([data-chat-flow-kind] [data-chat-flow-kind])';
const nonEmpty = ':not([hidden],[data-turn-process-hidden],:empty,:has(> [data-slot="conversation.chat.node"]:empty))';
const plate = `${kindList}${outer}${nonEmpty}`;
const think = `[data-chat-flow-kind="assistant-step"]${outer} [data-variant="think"][data-state]`;
const cards = `:is(${plate},${think})`;
const chat = '.dswh-frame > .dswh-original [data-conversation-scroll]';
// Merge enhancement is driven by attributes written by src/dshome/ui/merge:
// the controller turns each run of >=2 mergeable rows into one real summary
// button inside the head row, and marks every member. No chained :has()
// sibling selectors remain here; preview.22's shared-card chain is removed.
// The boosted selectors only raise specificity above rc.4's long :not()
// sibling-gap chains, so the overrides work without !important.
const mergeScope = `${chat} [data-chat-flow]`;
const mergeSummary = `${mergeScope} ${'[data-dshm-summary]'.repeat(6)}`;
const mergeMember = `${mergeScope} ${'[data-dshm-member]'.repeat(6)}`;
export const conversationCss = `
@scope ([data-conversation-content][data-conversation-variant="main"])
  to ([data-conversation-content],[data-composer-seat]) {
  ${chat} ${cards} {
    box-sizing:border-box; border-radius:12px;
    background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1);
  }
  ${chat} ${plate} {padding:10px 14px}
  ${chat} ${think} {padding:8px 14px}
  /* One compact summary button per merged run. The visible card is its
     ::before backdrop: it starts at the button and grows over the flat detail
     rows by --dshm-details (their measured height, 0 when collapsed), so the
     whole run is one continuous rounded card while every detail row stays
     transparent and borderless. The button isolates its own stacking context
     (z-index:0 + isolation:isolate) so the negative-z backdrop paints above
     host/page ancestor backgrounds yet below the button's own text; with
     z-index:auto an opaque rc.4 conversation root background covers it.
     The backdrop is pointer-events:none, and every non-head member plus the
     head's native content gets its own z-index:1 layer: native detail text
     and expanded bodies must paint above the backdrop, and hover/click there
     must reach the native content rather than the summary button. */
  ${mergeSummary} {
    position:relative; z-index:0; isolation:isolate; box-sizing:border-box; display:flex; align-items:center; gap:6px;
    width:calc(100% + 28px); height:34px; min-height:34px; max-height:34px;
    margin:-10px -14px 0; padding:0 14px; appearance:none; -webkit-appearance:none;
    border:0; border-radius:12px; background:none; color:var(--dsw-alias-label-secondary);
    font:inherit; font-size:var(--dsh-content-font-size-secondary,13px);
    line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));
    text-align:left; cursor:pointer; user-select:none; overflow:visible;
  }
  ${mergeSummary}::before {
    content:""; position:absolute; z-index:-1; pointer-events:none; top:0; right:0; left:0;
    height:calc(100% + var(--dshm-details,0px));
    box-sizing:border-box; border:1px solid var(--dsw-alias-border-l1); border-radius:12px;
    background:var(--dsw-alias-bg-layer-1);
  }
  ${mergeSummary} [data-dshm-arrow] {
    display:inline-flex; align-items:center; justify-content:center; flex:none; width:14px; height:14px;
    color:var(--dsw-alias-label-tertiary);
  }
  ${mergeSummary} [data-dshm-arrow] svg { display:block; width:12px; height:12px; transform-origin:50% 50%; }
  ${mergeSummary}[aria-expanded="true"] [data-dshm-arrow] svg { transform:rotate(90deg); }
  ${mergeSummary} [data-dshm-summary-text] {
    flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    font-weight:500; font-variant-numeric:tabular-nums; color:var(--dsw-alias-label-secondary);
  }
  /* Abnormal summaries (any non-ok tool state) must never lose their status
     words to the single-line ellipsis. The button and the collapsed head grow
     with the wrapped lines instead, and every status token stays on one line
     so its whole box is visible at narrow widths. Neutral summaries keep the
     compact one-line ellipsis above. */
  ${mergeSummary}[data-dshm-status] {
    height:auto; min-height:34px; max-height:none;
  }
  ${mergeSummary}[data-dshm-status] [data-dshm-summary-text] {
    overflow:visible; text-overflow:clip; white-space:normal; overflow-wrap:anywhere;
  }
  ${mergeSummary}[data-dshm-status] [data-dshm-summary-state] {
    display:inline-block; white-space:nowrap;
  }
  ${mergeMember}[data-dshm-head][data-dshm-collapsed]:has(> [data-dshm-summary][data-dshm-status]) {
    height:auto; min-height:34px; max-height:none; padding:10px 14px 0; overflow:hidden;
  }
  /* The collapsed head now takes its height from the wrapped summary button;
     its native subtree stays masked and zero-height clipped like every other
     collapsed detail row. */
  ${mergeMember}[data-dshm-head][data-dshm-collapsed]:has(> [data-dshm-summary][data-dshm-status]) > :not([data-dshm-summary]),
  ${mergeMember}[data-dshm-head][data-dshm-collapsed]:has(> [data-dshm-summary][data-dshm-status]) > :not([data-dshm-summary]) > * {
    height:0; min-height:0; max-height:0; margin:0; padding:0; border:0; overflow:hidden;
  }
  @media (hover:hover) {
    ${mergeSummary}:hover::before {
      border-color:var(--dsw-alias-border-l2);
      background-color:var(--dsw-alias-bg-layer-2);
      background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover),var(--dsw-alias-interactive-bg-hover));
    }
    ${mergeSummary}:hover [data-dshm-summary-text] { color:var(--dsw-alias-label-primary); }
  }
  /* Abnormal tool states are always spelled out in the summary text (never
     colour-only); the error tint is additional emphasis on top of that label. */
  ${mergeSummary}[data-dshm-status="error"] [data-dshm-summary-text] {
    color:var(--dsw-alias-state-error-primary);
  }
  ${mergeSummary}:focus-visible {
    outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 72%,var(--dsw-alias-label-primary));
    outline-offset:-2px;
  }
  ${mergeSummary}:focus-visible::before { border-color:var(--dsw-alias-border-l2); }
  /* Flat details: every non-head member loses its own card chrome and gap.
     The head keeps the summary button as its first child and keeps the host's
     own row gap; the button's negative margins pull it over the head padding. */
  ${mergeMember}:not([data-dshm-head]) {
    position:relative; z-index:1;
    box-sizing:border-box; margin:0; border:0; border-radius:0; background:transparent; padding:6px 14px;
  }
  ${mergeMember}[data-dshm-collapsed]:not([data-dshm-head]) {
    height:0; min-height:0; max-height:0; margin:0; padding:0; overflow:hidden;
    border:0; border-radius:0; background:transparent;
  }
  ${mergeMember}[data-dshm-head] {
    box-sizing:border-box; border:0; border-radius:0; background:transparent;
    height:auto; max-height:none; padding:10px 14px 6px; overflow:visible;
  }
  ${mergeMember}[data-dshm-head][data-dshm-collapsed] {
    height:34px; min-height:34px; max-height:34px; padding:10px 14px; overflow:hidden;
  }
  /* The button is in normal flow above the head's native content; the slot is
     display:contents, so lift both the slot's native root and any direct
     non-summary child. This keeps head details above the button's backdrop. */
  ${mergeMember}[data-dshm-head] > :not([data-dshm-summary]),
  ${mergeMember}[data-dshm-head] > :not([data-dshm-summary]) > * {
    position:relative; z-index:1;
  }
  ${chat} ${cards}:is(:hover,:focus-within) {
    border-color:var(--dsw-alias-border-l2);
  }
  ${chat} ${cards}:focus-within {
    border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 60%,var(--dsw-alias-border-l2));
  }
  @media (forced-colors:active) {
    ${chat} ${cards}:focus-within {border-color:Highlight}
    ${mergeSummary}::before {border:1px solid CanvasText; background:Canvas; background-image:none}
    ${mergeSummary}:hover::before {border-color:Highlight; background:Canvas; background-image:none}
    ${mergeSummary}:focus-visible {outline:2px solid Highlight; outline-offset:-2px}
  }
  ${chat} ${think}:not([data-expanded]) {height:auto; contain:layout}
  ${chat} ${think}[data-expanded] [data-open] > [data-disclosure-header],
  ${chat} ${plate} [data-open] > [data-disclosure-header] {
    background:var(--dsw-alias-bg-layer-1);
  }
  ${chat} ${think}[data-expanded] > [data-open] > [data-disclosure-header] + :has(> [data-slot="conversation.chat.reasoning.body"]) {
    max-height:calc(12 * (20px + var(--dsh-content-font-delta-secondary,0px)));
    overflow-y:auto; scrollbar-width:thin; padding-right:6px; margin-top:6px;
  }
}
`;

// Appended after visual/styles. Only studio surfaces participate; never change
// the Host's geometry or aliases. The scene and project share the same plate.
export const themeCss = `
.dh-studio {
  --dh-canvas:color-mix(in srgb,var(--dh-base) 97%,var(--dh-ink));
  --dh-wash:color-mix(in srgb,var(--dh-base) 90%,var(--dh-accent));
  --dh-radius:12px;
  --dh-shadow:none;
}
.dh-studio .dswh-stage .dswh-block,.dh-studio .dshome-ws .ws-card {
  background:var(--dh-surface); border-color:var(--dh-line);
}
.dh-studio .dswh-stage .dswh-block:focus-within,.dh-studio .dshome-ws .ws-card:focus-within {
  border-color:color-mix(in srgb,var(--dh-accent) 58%,var(--dh-line));
}
`;
