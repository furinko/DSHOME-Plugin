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
`;
