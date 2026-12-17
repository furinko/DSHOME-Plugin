export const css = `
.dh-studio .ws-launchers { display:inline-flex; align-items:center; gap:6px; min-width:0 }
.dh-studio .ws-launchers small { color:var(--dh-strong); font-size:12px; white-space:nowrap }
.dh-studio .ws-launchers button {
  display:inline-flex; align-items:center; justify-content:center; flex:none; gap:3px; min-height:30px;
  padding:4px 7px; border:1px solid transparent; border-radius:7px; background:transparent;
  color:var(--dh-ink); cursor:pointer; font:inherit; font-size:12px; white-space:nowrap; -webkit-app-region:no-drag }
.dh-studio .ws-launchers button[aria-expanded=true] {
  color:var(--dh-strong); background:var(--dh-wash); border-color:var(--dh-keyline) }
.dh-studio .ws-launchers button:enabled:hover { background:var(--dh-hover); color:var(--dh-ink) }
.dh-studio .ws-launchers button:disabled { opacity:.52; cursor:default }
.dh-studio .ws-launchers button:focus-visible { outline:2px solid var(--dh-accent); outline-offset:1px }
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
  padding:4px 8px; border:1px solid var(--dh-edge); border-radius:7px; accent-color:var(--dh-accent);
}
.dshome-ws button { display:inline-flex; align-items:center; justify-content:center; cursor:pointer;
  flex:none; gap:5px; line-height:1.3; white-space:normal; -webkit-app-region:no-drag }
.dshome-ws svg { flex:none }
.dshome-ws :is(button[aria-pressed=true],button[aria-expanded=true],button[aria-current=true],.ws-primary) {
  color:var(--dh-strong); background:var(--dh-wash); border-color:var(--dh-keyline); font-weight:550 }
.dshome-ws button:enabled:hover { background:var(--dh-hover); color:var(--dh-ink) }
.dshome-ws :disabled { opacity:.52; cursor:default }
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
.dshome-ws .ws-entries button:not([aria-current=true]),
.dshome-ws .ws-tabs button:not([aria-pressed=true]) { background:transparent; border-color:transparent; color:var(--dh-muted) }
.dshome-ws :is(.ws-entries,.ws-tabs) button:enabled:hover { color:var(--dh-ink); background:var(--dh-hover) }
.dshome-ws .ws-drawer,.dshome-ws .ws-message,.dshome-ws .ws-compare,.dshome-ws .ws-banner {
  flex:none; padding:9px; border-radius:9px; background:var(--dh-base); border:1px solid var(--dh-line) }
.dshome-ws .ws-drawer:not(.ws-row),.dshome-ws .ws-compare { display:grid; grid-template-columns:minmax(0,1fr); gap:8px }
.dshome-ws.ws-tray { flex:0 1 auto; max-height:min(32%,244px); padding:0; overflow:auto; background:var(--dh-base) }
.dshome-ws .ws-tray-body { display:flex; align-items:flex-start; flex:none; gap:6px; padding:6px 10px;
  border-bottom:1px solid var(--dh-line); outline-offset:-2px }
.dshome-ws .ws-drawer { flex:1; padding:0; border:0 }
.dshome-ws .ws-message { padding:3px 10px; border:0; border-radius:0; border-bottom:1px solid var(--dh-line); font-size:12px }
.dshome-ws .ws-banner { margin-inline:10px; background:var(--dh-surface) }
.dshome-ws [role=alert],.dshome-ws .ws-failed { color:var(--dsw-alias-state-error-primary) }
.dshome-ws .ws-grid { display:grid; flex:1 0 260px; grid-template-columns:max(184px,var(--ws-width)) 10px minmax(0,1fr);
  grid-template-areas:'files splitter editor'; grid-template-rows:minmax(0,1fr) }
.dshome-ws .ws-grid[data-side=right] { grid-template-columns:minmax(0,1fr) 10px max(184px,var(--ws-width));
  grid-template-areas:'editor splitter files' }
.dshome-ws .ws-grid[data-side=editor] { grid-template-columns:minmax(0,1fr); grid-template-areas:'editor' }
.dshome-ws .ws-grid[data-side=files] { grid-template-columns:minmax(0,1fr); grid-template-areas:'files' }
.dshome-ws .ws-card { display:flex; flex-direction:column; min-height:0; background:var(--dh-base);
  border-radius:var(--dh-radius); border:1px solid var(--dh-line); box-shadow:var(--dh-shadow); overflow:auto }
.dshome-ws .ws-splitter { grid-area:splitter; cursor:col-resize; touch-action:none; user-select:none; display:grid; place-items:center }
.dshome-ws .ws-splitter:before { content:''; height:30px; width:3px; background:var(--dh-edge); border-radius:3px }
.dshome-ws .ws-splitter:is(:focus-visible,:hover,:active):before { background:var(--dh-accent) }
.dshome-ws .ws-explorer { grid-area:files; padding:10px; gap:7px }
.dshome-ws .ws-head { min-height:30px }
.dshome-ws .ws-head h3 { flex:1; font-size:13px }
.dshome-ws .ws-intro { display:grid; justify-items:start; gap:8px; padding-top:6px }
.dshome-ws .ws-filter { flex-wrap:nowrap }
.dshome-ws .ws-entries { display:flex; flex-direction:column; gap:2px; flex:1 0 70px; overflow:auto; padding:3px }
.dshome-ws .ws-entries button { width:100%; justify-content:flex-start; text-align:start; padding-inline:6px }
.dshome-ws .ws-editor { grid-area:editor }
.dshome-ws .ws-tabs { position:relative; display:flex; flex:none; overflow:auto; gap:4px;
  border-bottom:1px solid var(--dh-line); background:var(--dh-surface); padding:7px 9px }
.dshome-ws .ws-tabs button { max-width:min(196px,90%) }
.dshome-ws .ws-dot { width:6px; height:6px; border-radius:50%; flex:none; background:var(--dh-accent) }
.dshome-ws .ws-document { display:flex; flex-direction:column; flex:1 0 auto; gap:7px; padding-block:7px }
.dshome-ws .ws-path,.dshome-ws .ws-tools,.dshome-ws .ws-hint { padding-inline:10px }
.dshome-ws .ws-path { font-size:12px; color:var(--dh-muted) }
.dshome-ws .ws-path [data-dirty=true] { color:var(--dh-accent) }
.dshome-ws .ws-find { flex:1 1 176px; flex-wrap:nowrap; gap:3px }
.dshome-ws .ws-find button,.dshome-ws .ws-path button,.dshome-ws .ws-head button { border-color:transparent; padding-inline:5px }
.dshome-ws .ws-compare { margin-inline:10px; background:var(--dh-surface) }
.dshome-ws textarea { font:13px/1.6 ui-monospace,monospace; width:100%; tab-size:4; resize:none; overflow:auto }
.dshome-ws textarea.ws-text { flex:1 0 144px; min-height:144px; max-height:none; padding:12px; border-width:1px 0;
  border-color:var(--dh-line); border-radius:0; outline-offset:-2px }
.dshome-ws textarea[wrap=off] { white-space:pre; overflow-wrap:normal }
@container dshome-ws (max-width:620px) {
  .dshome-ws .ws-grid:is([data-side=left],[data-side=right]) { grid-template-columns:minmax(0,1fr); grid-template-areas:'files' 'editor';
    grid-template-rows:minmax(188px,34%) minmax(0,1fr); gap:8px; flex-basis:490px }
  .dshome-ws .ws-splitter { display:none }
  .dshome-ws .ws-explorer { padding:7px 9px; gap:4px }
}
@media (pointer:coarse) {
  .dshome-ws :is(input,textarea,select) { font-size:16px }
  .dshome-ws button,.dh-studio .ws-launchers button { min-height:36px }
}
`;
