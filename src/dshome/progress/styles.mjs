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
  display:none; position:absolute; right:3px; top:8px; z-index:2; width:calc(var(--dh-turn-lane,6px) - 6px);
  box-sizing:border-box; border-radius:5px; user-select:none; touch-action:none;
  -webkit-app-region:no-drag; cursor:pointer; color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 5%,transparent);
}
.dh-turn-map[data-live] {display:block}
.dh-turn-map[aria-disabled=true] {cursor:default}
.dh-turn-map:focus-visible {outline:2px solid currentColor; outline-offset:1px}
.dh-turn-map svg {display:block; width:100%; height:100%; overflow:hidden; border-radius:inherit; pointer-events:none}
.dh-turn-map .dh-map-quiet {fill:var(--dshome-minimap-bar-quiet,var(--dsw-alias-label-tertiary)); opacity:.40}
.dh-turn-map .dh-map-answer {fill:var(--dsw-alias-label-secondary); opacity:.46}
.dh-turn-map .dh-map-you {fill:currentColor; opacity:.69}
.dh-turn-map .dh-map-thumb {
  position:absolute; inset:0 0 auto; box-sizing:border-box; border-radius:4px; cursor:grab;
  background:color-mix(in srgb,currentColor 12%,transparent);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 49%,transparent);
}
.dh-turn-map[aria-disabled=true] .dh-map-thumb {cursor:default}
.dh-turn-map:is(:hover,:focus-visible,[data-drag]) .dh-map-thumb {
  background:color-mix(in srgb,currentColor 19%,transparent);
  box-shadow:inset 0 0 0 1px currentColor,inset 0 0 9px color-mix(in srgb,currentColor 23%,transparent);
}
.dh-turn-map[data-drag],.dh-turn-map[data-drag] .dh-map-thumb {cursor:grabbing}
.dh-turn-map .dh-map-tip {
  position:absolute; right:calc(100% + 8px); transform:translateY(-50%); z-index:1; pointer-events:none;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-overlay);
  padding:4px 8px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2);
  font-size:12px; line-height:18px; white-space:nowrap; font-variant-numeric:tabular-nums;
}
@media (forced-colors:active) {
  .dh-turn-map .dh-map-thumb {border:1px solid Highlight}
  .dh-turn-map .dh-map-you {fill:Highlight; opacity:1}
  .dh-turn-map .dh-map-answer,.dh-turn-map .dh-map-quiet {fill:CanvasText}
}
`
