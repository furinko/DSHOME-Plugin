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
.whn-rail button:hover:not([aria-disabled=true]){background-color:var(--dsw-alias-interactive-bg-hover)}
.whn-rail button:focus-visible{outline:2px solid var(--whn-accent);outline-offset:-3px}
.whn-rail button[aria-current=page],.whn-rail button[aria-pressed=true]{
  color:var(--dsw-alias-label-primary);background-color:color-mix(in srgb,var(--whn-accent) 13%,transparent);font-weight:600
}
.whn-rail button[aria-current=page] svg:first-child,.whn-rail button[aria-pressed=true]{color:var(--whn-accent)}
.whn-rail button[aria-disabled=true]{cursor:default;color:var(--whn-muted)}
.whn-rail svg{flex:none}.whn-rail svg:not(:first-child){width:12px;color:var(--whn-muted)}
.whn-rail .whn-open{flex:none;width:6px;height:6px;border-radius:50%;background:var(--whn-accent)}
.whn-rail .whn-label{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.whn-rail .whn-filters{display:flex;flex-wrap:wrap;gap:2px;margin:6px var(--whn-inset);color:var(--whn-muted)}
.whn-rail .whn-filters button{flex:1 0 auto;justify-content:center;padding:4px 6px;min-height:28px;font-size:12px}
.whn-rail h3,.whn-rail p{margin:0;padding:10px var(--whn-pad) 4px;color:var(--whn-muted);font-size:12px}
.whn-rail h3{display:flex;align-items:center;justify-content:space-between;font-weight:550}
.whn-rail h3 span{font-weight:400;font-variant-numeric:tabular-nums}
.whn-rail.whn-slim .whn-link{justify-content:center;min-height:38px;padding-inline:0}
@media (pointer:coarse){.whn-rail .whn-link,.whn-rail .whn-filters button{min-height:42px}}
@media (forced-colors:active){.whn-rail button:is([aria-current=page],[aria-pressed=true]){text-decoration:underline}}
`;
