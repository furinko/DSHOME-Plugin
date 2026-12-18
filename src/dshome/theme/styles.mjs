import { seatWidth } from '../switch/index.mjs';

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
/* Only the non-interactive reservation lives inside the native brand. The
   rules go away with it: absent a brand, keep the HOC control in its own row. */
@supports (position-anchor:--dh-home-switch) and (left:anchor(left)) {
  .dh-home-anchor {display:block; flex:none; width:${seatWidth}px; height:24px; anchor-name:--dh-home-switch}
  .dh-mode-seat[data-brand-seat=true] {
    position:absolute; position-anchor:--dh-home-switch; position-visibility:anchors-visible;
    left:anchor(left); top:calc(anchor(center) - 15px); z-index:1;
  }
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
// paging, sticky headers, and scroll follow. No forced click or DOM observer.
// The scope ends at embedded conversations and at the native composer.
// Match one Seat, never both the Seat and its child command/checkpoint. A
// running turn-process returns null but can still have an empty Slot anchor.
const kinds = ['tool-call', 'context', 'system-prompt', 'command', 'manual-compaction', 'compaction', 'turn-process'];
const outer = ':not([data-chat-flow-kind] [data-chat-flow-kind])';
const plate = `:is(${kinds.map(kind => `[data-chat-flow-kind="${kind}"]`).join(',')})${outer}` +
  ':not([hidden],[data-turn-process-hidden],:empty,:has(> [data-slot="conversation.chat.node"]:empty))';
const think = `[data-chat-flow-kind="assistant-step"]${outer} [data-variant="think"][data-state]`;
const cards = `:is(${plate},${think})`;
const chat = '.dswh-frame > .dswh-original [data-conversation-scroll]';
export const conversationCss = `
@scope ([data-conversation-content][data-conversation-variant="main"])
  to ([data-conversation-content],[data-composer-seat]) {
  ${chat} ${cards} {
    box-sizing:border-box; border-radius:12px;
    background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1);
  }
  ${chat} ${plate} {padding:10px 14px}
  ${chat} ${think} {padding:8px 14px}
  ${chat} ${cards}:is(:hover,:focus-within) {
    border-color:var(--dsw-alias-border-l2);
  }
  ${chat} ${cards}:focus-within {
    border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 60%,var(--dsw-alias-border-l2));
  }
  @media (forced-colors:active) {
    ${chat} ${cards}:focus-within {border-color:Highlight}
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
