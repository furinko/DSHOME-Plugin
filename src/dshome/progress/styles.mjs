// The native track, Session panel and composer stay inside the real scrollport.
// Make room outside that box, never on top of its scrollbar. Embedded bodies
// (including side conversations) and Views other than Chat get no reserve.
export const css = `
@scope ([data-conversation-content][data-conversation-variant="main"]) to ([data-conversation-content]) {
  :scope:has(.dswh-frame > .dh-turn-map[data-live]) {position:relative; --dh-turn-lane:clamp(30px,5%,64px)}
  :scope:has(.dswh-frame > .dh-turn-map[data-live][data-studio]) {--dh-turn-lane:24px}
  /* Handle centers follow the body, not the narrower scrollport. Opposite
     margins move either physical anchor left, resolving % against the body. */
  :scope:has(.dswh-frame > .dh-turn-map[data-live]:not([data-studio])) > [data-width-handle] {
    margin-left:calc(var(--dh-turn-lane) / -2); margin-right:calc(var(--dh-turn-lane) / 2);
  }
  /* The host still sets the nominal width. Limit it only when the reduced
     gutter cannot leave 24px clear on both sides of the drag target. */
  :scope:has(.dswh-frame > .dh-turn-map[data-live]:not([data-studio])) > [data-width-handle="left"] {
    max-width:max(0px,calc((100% - var(--dh-turn-lane) - var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));
  }
  :scope:has(.dswh-frame > .dh-turn-map[data-live]:not([data-studio])) > [data-width-handle="right"] {
    max-width:max(0px,calc((100% - var(--dh-turn-lane) + var(--dsh-chat-end-inset,0px) - var(--dsh-chat-content-width)) / 2 - 48px));
  }
  .dswh-frame:has(> .dh-turn-map[data-live]) > .dswh-original [data-conversation-scroll] {
    box-sizing:border-box; margin-right:var(--dh-turn-lane); max-width:calc(100% - var(--dh-turn-lane));
  }
}
.dh-turn-map {
  --dh-map-edge:color-mix(in srgb,var(--dsw-alias-brand-primary) 76%,var(--dsw-alias-label-primary));
  display:none; position:absolute; right:3px; top:8px; z-index:2; width:calc(var(--dh-turn-lane,6px) - 6px);
  box-sizing:border-box; border-radius:5px; user-select:none; touch-action:none;
  -webkit-app-region:no-drag; cursor:pointer; color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 5%,transparent);
}
.dh-turn-map[data-live] {display:block}
/* Hit-test all 24px in Studio without borrowing a pixel of the scrollport. */
.dh-turn-map::before {content:''; position:absolute; inset:0 -3px}
.dh-turn-map[data-locate]::after {
  content:''; position:absolute; inset:var(--dh-map-y) -2px auto; pointer-events:none;
  border-top:1px solid var(--dh-map-edge); box-shadow:0 1px var(--dsw-alias-bg-layer-1);
}
.dh-turn-map[aria-disabled=true] {cursor:default; touch-action:auto}
.dh-turn-map:focus-visible {outline:2px solid var(--dh-map-edge); outline-offset:1px}
.dh-turn-map svg {display:block; width:100%; height:100%; overflow:hidden; border-radius:inherit; pointer-events:none}
.dh-turn-map .dh-map-quiet {fill:var(--dshome-minimap-bar-quiet,var(--dsw-alias-label-tertiary)); opacity:.62}
.dh-turn-map .dh-map-answer {fill:var(--dsw-alias-label-secondary); opacity:.58}
.dh-turn-map .dh-map-you {fill:currentColor; opacity:.88}
.dh-turn-map .dh-map-thumb {
  position:absolute; inset:0 0 auto; box-sizing:border-box; border-radius:4px; cursor:grab;
  background:color-mix(in srgb,currentColor 9%,transparent); border:1px solid var(--dh-map-edge);
}
.dh-turn-map[aria-disabled=true] .dh-map-thumb {cursor:default}
.dh-turn-map[aria-disabled=false]:is(:hover,:focus-visible,[data-drag]) .dh-map-thumb {
  background:color-mix(in srgb,currentColor 16%,transparent);
  box-shadow:inset 0 0 0 1px var(--dh-map-edge);
}
.dh-turn-map[data-drag],.dh-turn-map[data-drag] .dh-map-thumb {cursor:grabbing}
.dh-turn-map .dh-map-tip {
  position:absolute; right:calc(100% + 24px); margin-top:-14px; z-index:1; pointer-events:none;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-overlay);
  padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2);
  box-sizing:border-box; max-width:var(--dh-map-tip-limit); overflow:hidden; text-overflow:ellipsis;
  font-size:12px; line-height:18px; white-space:nowrap; font-variant-numeric:tabular-nums;
}
@media (forced-colors:active) {
  .dh-turn-map:focus-visible {outline-color:Highlight}
  .dh-turn-map .dh-map-thumb {border:2px solid Highlight}
  .dh-turn-map[data-locate]::after {border-color:CanvasText; border-top-style:dashed}
  .dh-turn-map svg {forced-color-adjust:none}
  .dh-turn-map .dh-map-you {fill:Highlight; opacity:1}
  .dh-turn-map .dh-map-answer {fill:CanvasText; opacity:1}
  .dh-turn-map .dh-map-quiet {fill:GrayText; opacity:1}
  .dh-turn-map .dh-map-tip {border-color:CanvasText}
}
`
