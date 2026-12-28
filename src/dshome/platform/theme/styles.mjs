export const brandCss = `
.dh-home-signature {
  display:inline-flex; align-items:center; gap:7px; min-width:0; max-width:100%;
  white-space:nowrap; line-height:24px; user-select:none; cursor:pointer;
}
.dh-home-signature .dh-home-word {
  font-size:17px; font-weight:650; letter-spacing:.03em; line-height:24px;
  color:var(--dsw-alias-brand-primary); white-space:nowrap; min-width:0;
}
.dh-home-signature .dh-home-version {
  flex:none; box-sizing:border-box; padding:1px 5px; border-radius:5px; pointer-events:auto;
  background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary);
  font:500 10px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace; font-variant-numeric:tabular-nums;
  letter-spacing:0; cursor:default;
}
[data-slot="sidebar"]:has(.dh-home-signature) :has(> [data-slot="sidebar.footer.action"]) {
  flex-direction:column; align-items:stretch; gap:2px;
}
@media (hover:hover) and (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  @supports ((-webkit-background-clip:text) or (background-clip:text)) {
    .dh-home-signature:hover .dh-home-word {
      background-image:linear-gradient(105deg,var(--dsw-alias-brand-primary) 0%,var(--dsw-alias-brand-primary) 44%,color-mix(in srgb,#ffffff 72%,var(--dsw-alias-brand-primary)) 50%,var(--dsw-alias-brand-primary) 56%,var(--dsw-alias-brand-primary) 100%);
      background-size:250% 100%; background-position:0% 0; background-repeat:no-repeat;
      -webkit-background-clip:text; background-clip:text;
      -webkit-text-fill-color:transparent; color:transparent;
      animation:dh-home-sheen .62s cubic-bezier(.22,.61,.36,1) 1 both;
    }
  }
}
@keyframes dh-home-sheen { from { background-position:0% 0 } to { background-position:100% 0 } }
`;
