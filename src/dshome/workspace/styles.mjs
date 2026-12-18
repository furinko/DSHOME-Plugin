export const css = `
.dh-studio .ws-launchers { display:inline-flex; position:relative; align-items:center; gap:3px; min-width:0; flex-wrap:wrap }
.dh-studio .ws-launchers small { color:var(--dh-strong); font-size:12px; white-space:nowrap }
.dh-studio .ws-launchers .ws-short { display:none }
.dh-studio .ws-launchers button {
  display:inline-flex; align-items:center; justify-content:center; flex:none; gap:3px; min-height:30px;
  box-sizing:border-box; padding:4px 5px; border:1px solid transparent; border-radius:8px; background:transparent;
  color:var(--dh-ink); cursor:pointer; font:inherit; font-size:13px; white-space:nowrap; -webkit-app-region:no-drag }
.dh-studio .ws-launchers button:enabled:hover { background:var(--dh-hover); color:var(--dh-ink) }
.dh-studio .ws-launchers button:disabled { opacity:.52; cursor:default }
.dh-studio .ws-launchers button:focus-visible { outline:2px solid var(--dh-accent); outline-offset:1px }
@container dswh-work (max-width:649px) {
  .dh-studio .ws-launchers .ws-full { display:none }
  .dh-studio .ws-launchers button .ws-short { display:inline }
  .dh-studio .ws-launchers button > svg { display:none }
  .dh-studio .ws-launchers { gap:2px }
  .dh-studio .ws-launchers button { min-width:30px; padding-inline:4px; font-size:12px }
  .dh-studio .ws-launchers small { font-weight:600; padding-inline:3px; border-inline-start:2px solid currentColor }
}
.dshome-ws {
  display:flex; flex:1 1 auto; min-height:0; min-width:0; flex-direction:column;
  padding:10px; overflow:auto; container:dshome-ws / inline-size;
  color:var(--dh-ink); background:var(--dh-canvas); font-size:13px; line-height:1.5;
}
.dshome-ws * { box-sizing:border-box; min-width:0; overflow-wrap:anywhere }
.dshome-ws :is(h2,h3,p) { margin:0 }
.dshome-ws :is(p,small) { color:var(--dh-muted); font-size:12px }
.dshome-ws :is(button,input,select,textarea) {
  min-height:30px; max-width:100%; font:inherit; background:var(--dh-base); color:var(--dh-ink);
  padding:4px 8px; border:1px solid var(--dh-edge); border-radius:8px; accent-color:var(--dh-accent);
}
.dshome-ws button { display:inline-flex; align-items:center; justify-content:center; cursor:pointer;
  flex:none; gap:5px; line-height:1.3; white-space:normal; -webkit-app-region:no-drag }
.dshome-ws svg { flex:none }
.dshome-ws :is(button[aria-pressed=true],button[aria-expanded=true],button[aria-current=true],.ws-primary) {
  color:var(--dh-strong); background:var(--dh-wash); border-color:var(--dh-keyline); font-weight:550 }
.dshome-ws button:enabled:hover { background:var(--dh-hover); color:var(--dh-ink) }
.dshome-ws :disabled,.dshome-ws [aria-disabled=true] { opacity:.58; cursor:default }
.dshome-ws :focus-visible { outline:2px solid var(--dh-accent); outline-offset:1px }
.dshome-ws :is(input[type=search],input[type=range]) { flex:1; min-width:0 }
.dshome-ws input[type=range] { min-width:80px; padding:0 }
.dshome-ws input[type=checkbox] { min-height:auto; margin:0 }
.dshome-ws input[hidden] { display:none }
.dshome-ws progress { width:100%; flex:0 0 3px; accent-color:var(--dh-accent) }
.dshome-ws .ws-row,.dshome-ws label.ws-row { display:flex; align-items:center; flex-wrap:wrap; gap:5px }
.dshome-ws .ws-last { margin-inline-start:auto }
.dshome-ws .ws-expand { flex:1 1 200px }
.dshome-ws .ws-ellipsis { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.dshome-ws .ws-location { flex:1; overflow:auto; max-height:4.5em; user-select:text; white-space:pre-wrap }
.dshome-ws .ws-entries button:not([aria-current=true]),
.dshome-ws .ws-tabs button:not([aria-pressed=true]) { background:transparent; border-color:transparent; color:var(--dh-ink) }
.dshome-ws :is(.ws-entries,.ws-tabs) button:enabled:hover { color:var(--dh-ink); background:var(--dh-hover) }
.dshome-ws .ws-drawer,.dshome-ws .ws-message,.dshome-ws .ws-compare,.dshome-ws .ws-banner {
  flex:none; padding:9px; border-radius:8px; background:var(--dh-base) }
.dshome-ws .ws-drawer:not(.ws-row),.dshome-ws .ws-compare { display:grid; grid-template-columns:minmax(0,1fr); gap:8px }
.dshome-ws.ws-tray { flex:0 1 auto; max-height:min(32%,244px); padding:0; overflow:auto; background:var(--dh-base) }
.dshome-ws .ws-layout { flex:none }
.dshome-ws .ws-drawer { max-height:min(32vh,244px); overflow:auto; scroll-padding:6px }
.dshome-ws .ws-message { padding:3px 10px; border:0; border-radius:0; border-bottom:1px solid var(--dh-line); font-size:13px }
.dshome-ws .ws-message[role=alert] { border-inline-start:3px solid currentColor }
.dshome-ws .ws-banner { margin-inline:10px; background:var(--dh-surface) }
.dshome-ws [role=alert],.dshome-ws .ws-failed { color:var(--dsw-alias-state-error-primary) }
.dshome-ws .ws-switch { display:none }
.dshome-ws .ws-grid { display:grid; flex:1 1 0; min-height:90px; grid-template-columns:max(204px,var(--ws-width)) 10px minmax(0,1fr);
  grid-template-areas:'files splitter editor'; grid-template-rows:minmax(0,1fr) }
.dshome-ws .ws-grid[data-side=right] { grid-template-columns:minmax(0,1fr) 10px max(204px,var(--ws-width));
  grid-template-areas:'editor splitter files' }
.dshome-ws .ws-grid[data-side=editor] { grid-template-columns:minmax(0,1fr); grid-template-areas:'editor' }
.dshome-ws .ws-grid[data-side=files] { grid-template-columns:minmax(0,1fr); grid-template-areas:'files' }
.dshome-ws .ws-card { display:flex; flex-direction:column; min-height:0; background:var(--dh-base);
  border-radius:var(--dh-radius); border:1px solid var(--dh-line); box-shadow:var(--dh-shadow); overflow:auto }
.dshome-ws .ws-splitter { grid-area:splitter; cursor:col-resize; touch-action:none; user-select:none; display:grid; place-items:center }
.dshome-ws .ws-splitter:before { content:''; height:30px; width:3px; background:var(--dh-edge); border-radius:3px }
.dshome-ws .ws-splitter:is(:focus-visible,:hover,:active):before { background:var(--dh-accent) }
.dshome-ws .ws-explorer { grid-area:files; padding:10px; gap:7px }
.dshome-ws .ws-explorer > :not(.ws-entries) { flex-shrink:0 }
.dshome-ws .ws-head { min-height:30px }
.dshome-ws .ws-head h3 { flex:1 0 74px; font-size:14px; line-height:1.25 }
.dshome-ws .ws-intro { display:grid; justify-items:start; gap:8px; padding-top:6px }
.dshome-ws .ws-filter { flex-wrap:nowrap }
.dshome-ws input[type=search]::-webkit-search-cancel-button { display:none }
.dshome-ws .ws-entries { display:flex; flex-direction:column; gap:2px; flex:1 0 70px; overflow:auto; padding:3px }
.dshome-ws .ws-entries button { width:100%; justify-content:flex-start; text-align:start; padding-inline:6px; gap:7px }
.dshome-ws .ws-entry { display:grid; flex:1; gap:2px; white-space:pre-wrap }
.dshome-ws .ws-entry small { line-height:1.4 }
.dshome-ws .ws-entries button[aria-current=true] { border-color:transparent; box-shadow:inset 3px 0 var(--dh-accent) }
.dshome-ws .ws-explorer:focus-visible { outline-offset:-2px }
.dshome-ws .ws-editor { grid-area:editor }
.dshome-ws .ws-layout-tools { display:flex; align-items:center; padding-inline-end:9px;
  border-bottom:1px solid var(--dh-line); background:var(--dh-surface) }
.dshome-ws .ws-tabs { position:relative; display:flex; flex:1; overflow:auto; gap:4px; padding:7px 9px }
.dshome-ws .ws-tabs button { max-width:min(196px,90%) }
.dshome-ws .ws-dot { width:6px; height:6px; border-radius:50%; flex:none; background:var(--dh-accent) }
.dshome-ws .ws-document { display:flex; flex-direction:column; flex:1 0 auto; gap:7px; padding-block:7px }
.dshome-ws .ws-path,.dshome-ws .ws-tools,.dshome-ws .ws-hint { padding-inline:10px }
.dshome-ws .ws-path { font-size:12px; color:var(--dh-muted) }
.dshome-ws .ws-path [data-dirty=true] { color:var(--dh-accent) }
.dshome-ws .ws-find { flex:1 1 234px; flex-wrap:nowrap; gap:3px }
.dshome-ws :is(.ws-find,.ws-filter,.ws-path,.ws-head) button { border-color:transparent; padding-inline:5px; min-width:30px }
.dshome-ws .ws-count { font-size:12px; gap:8px }
.dshome-ws .ws-preview { flex:1 1 80px; white-space:pre-wrap }
.dshome-ws .ws-preview mark { background:var(--dh-wash); color:var(--dh-strong); text-decoration:underline }
.dshome-ws .ws-compare { margin-inline:10px; background:var(--dh-surface) }
.dshome-ws textarea { font:13px/1.6 ui-monospace,monospace; width:100%; tab-size:4; resize:none; overflow:auto }
.dshome-ws textarea.ws-text { flex:1 0 144px; min-height:144px; max-height:none; padding:12px; border-width:1px 0;
  border-color:var(--dh-line); border-radius:0; outline-offset:-2px }
.dshome-ws textarea[wrap=off] { white-space:pre; overflow-wrap:normal }
@container dshome-ws (max-width:620px) {
  .dshome-ws .ws-switch { display:flex; flex:none; gap:4px; margin-bottom:6px; flex-wrap:wrap }
  .dshome-ws .ws-switch button { flex:1 1 auto; border-color:transparent }
  .dshome-ws .ws-grid:is([data-side=left],[data-side=right]) { grid-template-columns:minmax(0,1fr); grid-template-areas:'pane' }
  .dshome-ws .ws-grid:is([data-side=left],[data-side=right]) .ws-card { grid-area:pane }
  .dshome-ws .ws-grid:is([data-side=left],[data-side=right])[data-pane=files] .ws-editor,
  .dshome-ws .ws-grid:is([data-side=left],[data-side=right])[data-pane=editor] .ws-explorer { display:none }
  .dshome-ws .ws-splitter { display:none }
  .dshome-ws .ws-explorer { padding:7px 9px; gap:4px }
}
@media (forced-colors:active) {
  .dshome-ws .ws-entries button[aria-current=true],.dshome-ws button:is([aria-current=true],[aria-pressed=true],.ws-primary),
  .dshome-ws .ws-layout-tools button[aria-expanded=true] { border-color:Highlight; text-decoration:underline }
  .dshome-ws .ws-dot,.dh-studio .ws-launchers small { border:2px solid Highlight }
  .dshome-ws :focus-visible,.dh-studio .ws-launchers button:focus-visible { outline-color:Highlight }
}
@media (prefers-reduced-motion:reduce) {
  .dshome-ws *,.dh-studio .ws-launchers button { transition:none; scroll-behavior:auto }
}
@media (pointer:coarse) {
  .dshome-ws :is(input,textarea,select) { font-size:16px }
  .dshome-ws button,.dh-studio .ws-launchers button { min-height:36px }
}
`;
