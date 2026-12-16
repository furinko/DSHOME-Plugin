// 0.3.0-rc.3 only. No host class names or saved host width overrides. Both
// the slot anchors and our two wrappers are display:contents flex pass-throughs.
const body = '[data-conversation-content][data-conversation-variant="main"]:has(.dswh-frame[data-dswh-active])'
export const css = `
${body} {flex-direction:row; min-width:0}
${body} [data-width-handle]:not([data-conversation-scroll] [data-width-handle]) {display:none}
${body} .dswh-frame[data-dswh-active] .dswh-original [data-conversation-scroll]:not([data-conversation-scroll] [data-conversation-scroll]) {
  flex:1 1 0; min-width:0; --dsh-chat-content-width:min(calc(100% - 32px),880px);
  --dsh-composer-card-max-width:min(calc(100% - 16px),912px); --dsh-composer-side-clearance:8px;
  --dsh-chat-end-inset:0px;
}
.dswh-toggle,.dswh-work,.dswh-gutter {
  --ink:var(--dsw-alias-label-primary); --muted:var(--dsw-alias-label-secondary);
  --line:var(--dsw-alias-border-l1); --edge:var(--dsw-alias-border-l2);
  --base:var(--dsw-alias-bg-base); --surface:var(--dsw-alias-bg-layer-1);
  --tint:var(--dsw-alias-bg-layer-2); --accent:var(--dsw-alias-brand-primary);
  --wash:color-mix(in srgb,var(--accent) 10%,var(--base)); color:var(--ink);
  font-size:13px; line-height:1.5; font-family:inherit; box-sizing:border-box;
}
.dswh-work {display:flex; flex-direction:column; flex-grow:0; flex-shrink:0; min-width:0; min-height:0;
  container:dswh-work / inline-size; background:var(--base); overflow:hidden; font-variant-numeric:tabular-nums}
.dswh-work * {box-sizing:border-box; min-width:0; overflow-wrap:anywhere}
.dswh-gutter {position:relative; flex:0 0 8px; cursor:col-resize; touch-action:none; user-select:none; outline:none}
.dswh-gutter:before,.dswh-gutter:after {content:''; position:absolute; inset:0 auto 0 3px; width:1px; background:var(--edge)}
.dswh-gutter:after {height:38px; top:calc(50% - 19px); width:3px; border-radius:4px; left:2px; background:var(--muted)}
.dswh-gutter:is(:hover,:focus-visible,:active):after {width:4px; background:var(--accent)}
.dswh-gutter:is(:focus-visible,:active):before {background:var(--accent)}
.dswh-toggle,.dswh-work button,.dswh-work input,.dswh-work select,.dswh-work textarea,.dswh-work a {
  border:1px solid var(--edge); border-radius:7px; padding:4px 9px; min-height:29px; max-width:100%;
  background:var(--base); color:var(--ink); font:inherit; line-height:1.45; accent-color:var(--accent);
}
.dswh-work :is(button,select,a,summary),.dswh-toggle {cursor:pointer}
.dswh-work :is(button,a),.dswh-toggle {display:inline-flex; gap:5px; align-items:center; justify-content:center;
  white-space:nowrap; text-decoration:none; flex-shrink:0; -webkit-app-region:no-drag}
.dswh-work :is(.subtle,a),.dswh-toggle {border-color:transparent; color:var(--muted); background:transparent}
.dswh-toggle {padding:3px 7px; margin-inline:2px; font-weight:500; white-space:nowrap}
.dswh-toggle span[role=status] {color:var(--dsw-alias-state-warn-primary)}
.dswh-toggle:enabled:hover,.dswh-work button:enabled:hover,.dswh-work a:hover {background:var(--tint); color:var(--ink)}
.dswh-toggle[data-whale-open=true],.dswh-work [aria-pressed=true],.dswh-work [aria-current=true],.dswh-work .primary,.dswh-work a {
  border-color:color-mix(in srgb,var(--accent) 34%,transparent); background:var(--wash); color:var(--accent); font-weight:550}
.dswh-work :disabled,.dswh-toggle:disabled {cursor:default; opacity:.53}
.dswh-work input[readonly],.dswh-work textarea[readonly] {background:var(--surface); color:var(--muted)}
.dswh-toggle:focus-visible,.dswh-work :focus-visible {outline:2px solid var(--accent); outline-offset:1px}
.dswh-work .dswh-line {display:flex; flex-wrap:wrap; align-items:center; gap:6px}
.dswh-work .dswh-top {padding:8px 13px; border-bottom:1px solid var(--line); flex:none}
.dswh-work .dswh-top strong {font-size:14px; margin-inline-end:auto; letter-spacing:.03em}
.dswh-work .dswh-top button {background:transparent; border-color:transparent; color:var(--muted)}
.dswh-work .dswh-top button:enabled:hover {background:var(--surface); color:var(--ink)}
.dswh-progress {width:100%; flex:0 0 2px; height:2px; accent-color:var(--accent)}
.dswh-main {display:flex; min-height:0; flex:1}
.dswh-work nav {flex:0 0 clamp(150px,23%,208px); overflow:auto; padding:14px 9px; background:var(--surface);
  border-right:1px solid var(--line); display:flex; flex-direction:column; gap:5px}
.dswh-work nav h3 {padding:0 6px}
.dswh-work nav > button {align-items:stretch; text-align:left; flex-direction:column; gap:2px; padding:7px 9px}
.dswh-work nav > button:not([aria-current=true]) {background:transparent; border-color:transparent}
.dswh-work nav > button span,.dswh-work .dswh-picks button {text-overflow:ellipsis; overflow:hidden; white-space:nowrap}
.dswh-work .dswh-start {gap:4px; padding-bottom:9px; margin-bottom:4px; border-bottom:1px solid var(--line)}
.dswh-work :is(.dswh-start,.dswh-actions) button {padding-inline:7px}
.dswh-work .dswh-quick,.dswh-work .dswh-switch {display:none}
.dswh-stage {flex:1; overflow:auto; overscroll-behavior:contain; padding:16px clamp(12px,2.3cqi,24px) 32px;
  container:dswh-stage / inline-size; scroll-padding-top:12px}
.dswh-work .dswh-stage > * + * {margin-top:10px}
.dswh-work .dswh-stage > small {display:block; margin-top:5px}
.dswh-work h2,.dswh-work h3,.dswh-work p,.dswh-work dl,.dswh-work dd {margin:0}
.dswh-work h2 {font-size:17px; line-height:24px; font-weight:600}
.dswh-work h3 {font-size:13px; line-height:20px; font-weight:600}
.dswh-work small,.dswh-work dt,.dswh-work summary,.dswh-work p {font-size:12px; color:var(--muted)}
.dswh-work .dswh-empty {padding:clamp(24px,10cqi,80px) 0; max-width:440px; margin-inline:auto; display:grid; gap:7px}
.dswh-work .dswh-block,.dswh-work .dswh-group,.dswh-work .dswh-grid {display:grid; gap:10px; align-content:start}
.dswh-work .dswh-group {grid-template-columns:minmax(0,1fr)}
.dswh-work .dswh-grid {grid-template-columns:repeat(auto-fit,minmax(min(100%,max(204px,calc((100% + 10px) / var(--columns) - 10px))),1fr))}
.dswh-work .dswh-grid > h3 {grid-column:1/-1}
.dswh-work .dswh-block {grid-template-columns:minmax(0,1fr); background:var(--base); border:1px solid var(--line); border-radius:10px; padding:12px}
.dswh-work .dswh-block h3 {display:flex; align-items:center; gap:6px}
.dswh-work .dswh-block h3:before {content:''; flex:0 0 3px; height:12px; border-radius:4px; background:var(--accent)}
.dswh-work .dswh-block > button {justify-self:start}
.dswh-work .dswh-feedback,.dswh-work .dswh-review {display:grid; gap:6px; padding:9px 11px; border-radius:8px; background:var(--surface)}
.dswh-work > .dswh-feedback {flex:none; max-height:30%; overflow:auto; border-radius:0; border-bottom:1px solid var(--line)}
.dswh-work [role=alert] {color:var(--dsw-alias-state-error-primary)}
.dswh-work [role=status] {color:var(--dsw-alias-state-success-primary)}
.dswh-work .dswh-form {border-color:var(--edge); background:var(--surface)}
.dswh-work fieldset {margin:0; padding:0; border:0; display:grid; gap:8px; grid-template-columns:minmax(0,1fr)}
.dswh-work fieldset > :is(button,a) {justify-self:start}
.dswh-work label:not(.dswh-line) {display:grid; gap:3px; font-size:12px; color:var(--muted)}
.dswh-work label input {font-size:13px}
.dswh-work .dswh-fields {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,112px),1fr)); gap:8px}
.dswh-work :is(input[type=range],input[type=search]) {flex:1; min-width:88px}
.dswh-work input[type=range] {padding:0}
.dswh-work input[type=checkbox] {margin:0; min-height:auto}
.dswh-work .dswh-column input {flex:1 1 90px}
.dswh-work .dswh-column input:nth-child(5) {flex-basis:100%}
.dswh-work input[type=file] {border:none; padding-inline:0; background:transparent}
.dswh-work textarea,.dswh-work pre {font-family:ui-monospace,monospace; font-size:12px; width:100%; max-height:180px; overflow:auto; resize:vertical}
.dswh-work .dswh-scroll {overflow:auto; max-height:320px; scrollbar-gutter:stable}
.dswh-work table {width:100%; border-collapse:separate; border-spacing:0; white-space:nowrap; color:var(--ink); font:inherit}
.dswh-work :is(th,td) {border-bottom:1px solid var(--line); text-align:start; padding:6px 9px; max-width:260px;
  text-overflow:ellipsis; overflow:hidden; background:transparent}
.dswh-work th {font-weight:500; color:var(--muted)}
.dswh-work thead th {position:sticky; top:0; background:var(--surface)}
.dswh-work tr[data-selected=true] {background:var(--wash)}
.dswh-work table button {padding:2px 6px; min-height:23px}
.dswh-work .dswh-metrics {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,126px),1fr)); gap:6px}
.dswh-work .dswh-metrics > div {padding:9px 11px; border-radius:8px; background:var(--surface)}
.dswh-work dd {font-size:21px; font-weight:550; line-height:1.45}
.dswh-work .dswh-plot {width:100%; height:auto; max-height:195px; color:var(--muted)}
@container dswh-work (max-width:640px) {
  .dswh-work nav {display:none}
  .dswh-work .dswh-quick {display:block}
  .dswh-work .dswh-switch {display:block; flex:1 1 84px; max-width:200px}
  .dswh-work .dswh-top {padding:6px 9px; gap:3px}
  .dswh-work .dswh-top button {padding:4px 6px}
}
@container dswh-work (max-width:389px) {
  .dswh-work .dswh-top strong {display:none}
  .dswh-work .dswh-block {padding:9px}
}
@container (max-width:470px) { .dswh-toggle span:not([role]) {display:none} }
@media (pointer:coarse) {
  .dswh-work :is(input,textarea,select) {font-size:16px}
  .dswh-work button,.dswh-toggle {min-height:34px}
}
`
