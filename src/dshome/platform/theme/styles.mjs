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
