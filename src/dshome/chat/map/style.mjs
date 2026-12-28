export const mapCss = `
/* Keep the native scrollbar, session panel and composer inside the scrollport.
   The two width handles remain centered on that same, slightly narrower box. */
@scope ([data-conversation-content][data-conversation-variant="main"]) to ([data-conversation-content]) {
  :scope:has(.dh-chat-frame > .dh-turn-map[data-live]) {--dh-turn-lane:clamp(30px,5%,64px)}
  :scope:has(.dh-chat-frame > .dh-turn-map[data-live]) > [data-width-handle] {
    margin-left:calc(var(--dh-turn-lane) / -2); margin-right:calc(var(--dh-turn-lane) / 2);
    max-width:max(0px,calc((100% - var(--dh-turn-lane) - var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));
  }
  :scope:has(.dh-chat-frame > .dh-turn-map[data-live]) > [data-width-handle="right"] {
    max-width:max(0px,calc((100% - var(--dh-turn-lane) + var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));
  }
  .dh-chat-frame:has(> .dh-turn-map[data-live]) > .dh-chat-native [data-conversation-scroll] {
    box-sizing:border-box; margin-right:var(--dh-turn-lane); max-width:calc(100% - var(--dh-turn-lane));
    scrollbar-width:none; scrollbar-color:transparent transparent;
  }
  .dh-chat-frame:has(> .dh-turn-map[data-live]) > .dh-chat-native [data-conversation-scroll]::-webkit-scrollbar {
    display:none; width:0; height:0;
  }
}
/* Host TurnNavigator <nav> sits in ChatView's first slot beside [data-chat-aside]. Keying off the
   live, scrollable minimap (never tick buttons or cached nodes) survives virtualizer unmounts and extra navs. */
.dh-chat-frame:has(> .dh-turn-map[data-live][aria-disabled="false"]) > .dh-chat-native div:has(> [data-chat-aside]) > div:not([data-chat-aside]):not([data-chat-flow]) > nav {display:none !important}
.dh-turn-map {
  --dh-map-edge:color-mix(in srgb,var(--dsw-alias-brand-primary) 76%,var(--dsw-alias-label-primary));
  display:none; position:absolute; right:3px; top:8px; z-index:2; width:calc(var(--dh-turn-lane,6px) - 6px);
  box-sizing:border-box; border-radius:5px; user-select:none; touch-action:none; contain:layout style;
  -webkit-app-region:no-drag; cursor:pointer; color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 5%,transparent);
}
.dh-turn-map[data-live] {display:block}
.dh-turn-map::before {content:''; position:absolute; inset:0 -3px}
.dh-turn-map:focus-visible {outline:2px solid var(--dh-map-edge); outline-offset:1px}
.dh-turn-map .dh-map-clip {height:100%; overflow:clip; contain:paint; border-radius:inherit; pointer-events:none}
.dh-turn-map svg {display:block; width:100%; height:300%; pointer-events:none}
.dh-turn-map .dh-map-quiet {fill:var(--dsw-alias-label-tertiary); opacity:.62}
.dh-turn-map .dh-map-answer {fill:var(--dsw-alias-label-secondary); opacity:.58}
.dh-turn-map .dh-map-you {fill:currentColor; opacity:.88}
.dh-turn-map .dh-map-thumb {
  position:absolute; inset:0 0 auto; box-sizing:border-box; border-radius:4px; cursor:grab;
  background:color-mix(in srgb,currentColor 6%,transparent);
  border:1px solid color-mix(in srgb,var(--dh-map-edge) 45%,transparent);
}
.dh-turn-map[aria-disabled=true],.dh-turn-map[aria-disabled=true] .dh-map-thumb {cursor:default; touch-action:auto}
.dh-turn-map[aria-disabled=false]:is(:hover,:focus-visible,[data-drag]) .dh-map-thumb {
  background:color-mix(in srgb,currentColor 14%,transparent);
  border-color:var(--dh-map-edge); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dh-map-edge) 45%,transparent);
}
.dh-turn-map[data-drag],.dh-turn-map[data-drag] .dh-map-thumb {cursor:grabbing}
.dh-turn-map[data-drag] :is(svg,.dh-map-thumb,.dh-map-line) {will-change:transform}
.dh-turn-map .dh-map-line {
  position:absolute; inset:0 -2px auto; pointer-events:none;
  border-top:1px solid var(--dh-map-edge); box-shadow:0 1px var(--dsw-alias-bg-layer-1);
}
.dh-turn-map .dh-map-tip {
  position:absolute; right:calc(100% + 18px); top:-14px; white-space:nowrap; font-size:12px; line-height:18px;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-overlay);
  padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2);
  box-sizing:border-box; max-width:var(--dh-map-tip-limit); width:max-content; overflow:hidden; text-overflow:ellipsis;
}
body[data-ds-dark-theme] .dh-turn-map .dh-map-quiet {fill:var(--dsw-alias-label-tertiary); opacity:.2}
body[data-ds-dark-theme] .dh-turn-map .dh-map-answer {fill:var(--dsw-alias-label-tertiary); opacity:.28}
body[data-ds-dark-theme] .dh-turn-map .dh-map-you {fill:var(--dsw-alias-brand-primary); opacity:.9}
body[data-ds-dark-theme] .dh-turn-map .dh-map-thumb {
  border-color:color-mix(in srgb,var(--dh-map-edge) 68%,transparent); background:color-mix(in srgb,currentColor 5%,transparent);
}
@media (forced-colors:active) {
  .dh-turn-map:focus-visible {outline-color:Highlight}
  .dh-turn-map .dh-map-thumb {border:2px solid Highlight}
  .dh-turn-map .dh-map-line {border-color:CanvasText; border-top-style:dashed}
  .dh-turn-map svg {forced-color-adjust:none}
  .dh-turn-map .dh-map-you {fill:Highlight; opacity:1}
  .dh-turn-map .dh-map-answer {fill:CanvasText; opacity:1}
  .dh-turn-map .dh-map-quiet {fill:GrayText; opacity:1}
  .dh-turn-map .dh-map-tip {border-color:CanvasText}
}
`;
