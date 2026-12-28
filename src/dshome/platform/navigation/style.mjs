export const css = `
.whn-rail{
  --whn-muted:var(--dsw-alias-label-secondary);--whn-accent:var(--dsw-alias-brand-primary);
  --whn-pad:var(--dsh-sidebar-row-padding,12px);--whn-inset:var(--dsh-sidebar-paint-inset,3px);
  box-sizing:border-box;max-height:100cqh;overflow-x:hidden;overflow-y:auto;scrollbar-width:thin;
  padding:8px 0 16px;min-width:0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.4
}
.whn-rail button{
  display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);border:0;border-radius:8px;
  cursor:pointer;color:inherit;font:inherit;background:transparent;box-sizing:border-box;min-width:0
}
.whn-rail .whn-link{
  width:100%;min-height:34px;padding:5px calc(var(--whn-pad) - var(--whn-inset));
  border-inline:var(--whn-inset) solid transparent;background-clip:padding-box;text-align:start
}
.whn-rail .whn-link.whn-has-sub{min-height:44px;padding-top:5px;padding-bottom:5px}
.whn-rail button:hover:not([aria-disabled=true]){background-color:var(--dsw-alias-interactive-bg-hover)}
.whn-rail button:focus-visible{outline:2px solid var(--whn-accent);outline-offset:-3px}
.whn-rail .whn-link[aria-current=page]{
  position:relative;color:var(--dsw-alias-label-primary);background-color:color-mix(in srgb,var(--whn-accent) 11%,transparent);
  font-weight:600;border-color:transparent
}
.whn-rail .whn-link[aria-current=page]::before{
  content:"";position:absolute;inset-inline-start:4px;top:9px;bottom:9px;width:3px;border-radius:3px;background:var(--whn-accent)
}
.whn-rail .whn-link[aria-current=page] svg:first-child{color:var(--whn-accent)}
.whn-rail button[aria-disabled=true]{cursor:default;color:var(--whn-muted)}
.whn-rail svg{flex:none}.whn-rail svg:not(:first-child){width:12px;color:var(--whn-muted)}
.whn-rail .whn-open{flex:none;width:6px;height:6px;border-radius:50%;background:var(--whn-accent)}
.whn-rail .whn-text{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:1px}
.whn-rail .whn-label{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35}
.whn-rail .whn-text .whn-label{flex:none;font-size:13px}
.whn-rail .whn-sub{
  display:block;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  font-size:11.5px;font-weight:400;line-height:1.25;color:var(--whn-muted)
}
.whn-rail .whn-filters{
  display:flex;flex-wrap:nowrap;gap:2px;margin:6px var(--whn-inset);padding:3px;border-radius:10px;
  border:1px solid color-mix(in srgb,var(--whn-muted) 22%,transparent);
  background:color-mix(in srgb,var(--whn-muted) 11%,transparent);color:var(--whn-muted)
}
.whn-rail .whn-filters button{flex:1 1 0;justify-content:center;padding:3px 4px;min-height:26px;font-size:11.5px;line-height:1.2;border-radius:7px;font-weight:500}
.whn-rail .whn-filters button[aria-pressed=true]{
  background:color-mix(in srgb,var(--whn-accent) 15%,transparent);color:var(--whn-accent);font-weight:650;
  box-shadow:0 1px 3px color-mix(in srgb,var(--whn-accent) 18%,transparent)
}
.whn-rail h3,.whn-rail p{margin:0;padding:10px var(--whn-pad) 4px;color:var(--whn-muted);font-size:12px}
.whn-rail h3{display:flex;align-items:center;justify-content:space-between;font-weight:550}
.whn-rail h3 span{font-weight:400;font-variant-numeric:tabular-nums}
.whn-rail.whn-slim .whn-link{justify-content:center;min-height:38px;padding-inline:0}
@media (pointer:coarse){.whn-rail .whn-link,.whn-rail .whn-filters button{min-height:42px}}
@media (forced-colors:active){.whn-rail button:is([aria-current=page],[aria-pressed=true]){text-decoration:underline}}
`;
