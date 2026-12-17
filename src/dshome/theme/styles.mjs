// Only mounted with the expanded name. Keep the native collapse toggle and
// logo button (including its drag region and New Session gesture) intact.
export const brandCss = `
.dh-home-signature {
  display:inline-flex; align-items:baseline; gap:6px; min-width:0; max-width:100%;
  white-space:nowrap; line-height:1; letter-spacing:normal; user-select:none;
}
.dh-home-signature .dh-home-word {
  flex:none; font-size:18px; font-weight:600; letter-spacing:.04em;
  color:var(--dsw-alias-brand-primary);
}
.dh-home-signature .dh-home-version {
  min-width:0; padding:2px 6px; border-radius:999px; overflow:hidden; text-overflow:ellipsis;
  background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary);
  font:500 10px/1 ui-monospace,monospace;
}
@media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  @supports (background-clip:text) {
    .dh-home-signature .dh-home-word {
      background-image:linear-gradient(100deg,var(--dsw-alias-brand-primary) 40%,
        rgba(214,228,255,.95) 50%,var(--dsw-alias-brand-primary) 60%);
      background-size:260% 100%; background-position:180% 0; background-clip:text;
      -webkit-text-fill-color:transparent; animation:dh-home-sweep 3.5s linear infinite;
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
    box-sizing:border-box; border-radius:16px;
    background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l2);
    box-shadow:var(--dsw-elevation-soft,none);
  }
  ${chat} ${plate} {padding:10px 14px}
  ${chat} ${think} {padding:8px 14px}
  ${chat} ${cards}:is(:hover,:focus-within) {
    box-shadow:var(--dsw-elevation-soft,0 0 0 transparent),
      0 0 0 1px color-mix(in srgb,var(--dsw-alias-brand-primary) 36%,transparent),
      0 0 18px color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);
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
  --dh-canvas:color-mix(in srgb,var(--dh-base) 95%,var(--dh-ink));
  --dh-wash:color-mix(in srgb,var(--dh-base) 88%,var(--dh-accent));
  --dh-radius:16px;
  --dh-shadow:0 2px 7px color-mix(in srgb,var(--dh-ink) 4%,transparent);
}
.dh-studio .dh-studio-brand {letter-spacing:.04em; color:var(--dh-strong)}
.dh-studio .dh-studio-brand svg {background:var(--dh-wash); border-radius:8px}
.dh-studio .dswh-stage .dswh-block,.dh-studio .dshome-ws .ws-card,.dh-studio .dswh-stage > .dswh-empty {
  background:var(--dh-surface); border-color:var(--dh-edge);
}
.dh-studio .dswh-stage .dswh-block:focus-within,.dh-studio .dshome-ws .ws-card:focus-within {
  border-color:color-mix(in srgb,var(--dh-accent) 58%,var(--dh-line));
}
.dh-studio .dswh-stage .dswh-block:hover,.dh-studio .dshome-ws .ws-card:hover {
  box-shadow:var(--dh-shadow),0 0 0 1px color-mix(in srgb,var(--dh-accent) 36%,transparent),
    0 0 18px color-mix(in srgb,var(--dh-accent) 14%,transparent);
}
`;
