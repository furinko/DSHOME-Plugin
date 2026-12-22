// 0.3.0-rc.4 only. No host class names or saved host width overrides. Both
// the slot anchors and our two wrappers are display:contents flex pass-throughs.
const body = '[data-conversation-content][data-conversation-variant="main"]:has(.dswh-frame[data-dswh-active])'
export const css = `
.dh-legacy-entry {flex:none; white-space:nowrap; font:inherit; font-size:12px; padding:5px 8px; border-radius:7px;
  color:var(--dsw-alias-label-secondary); background:transparent; border:0; cursor:pointer; -webkit-app-region:no-drag}
.dh-legacy-entry:is(:hover,[aria-pressed=true]) {color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-1)}
.dh-legacy-entry:focus-visible {outline:2px solid var(--dsw-alias-brand-primary)}
${body} {flex-direction:row; min-width:0}
${body}:has(.dswh-frame[data-dswh-active] > .dswh-assist-bar) {flex-direction:column}
.dswh-assist-bar {display:flex; flex:none; justify-content:space-between; align-items:center; padding:4px 12px;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); font-size:13px}
.dswh-assist-bar button {flex:none; font:inherit; color:var(--dsw-alias-brand-primary); padding:4px; cursor:pointer}
${body} > [data-width-handle] {display:none}
${body} .dswh-frame[data-dswh-active] .dswh-original [data-conversation-scroll]:not([data-conversation-scroll] [data-conversation-scroll]) {
  flex:1 1 0; min-width:0; --dsh-chat-content-width:min(calc(100% - 32px),880px);
  --dsh-composer-card-max-width:min(calc(100% - 16px),912px); --dsh-composer-side-clearance:8px;
  --dsh-chat-end-inset:0px;
}
.dswh-work,.dswh-gutter {
  --ink:var(--dsw-alias-label-primary); --muted:var(--dsw-alias-label-secondary);
  --line:var(--dsw-alias-border-l1); --edge:var(--dsw-alias-border-l2);
  --base:var(--dsw-alias-bg-base); --surface:var(--dsw-alias-bg-layer-1);
  --tint:var(--dsw-alias-bg-layer-2); --accent:var(--dsw-alias-brand-primary);
  --wash:color-mix(in srgb,var(--accent) 10%,var(--base)); color:var(--ink);
  font-size:13px; line-height:1.5; font-family:inherit; box-sizing:border-box;
}
.dswh-work {display:flex; flex-direction:column; flex-grow:0; flex-shrink:0; min-width:0; min-height:0;
  container:dswh-work / inline-size; background:var(--base); overflow:hidden; font-variant-numeric:tabular-nums}
.dswh-canvas {display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr);
  flex:1 1 0; min-width:0; min-height:0; overflow:auto}
.dswh-canvas[data-paired] {grid-template-columns:minmax(0,1.2fr) minmax(350px,1fr)}
.dswh-transfer-title {grid-column:1/-1; line-height:32px}
.dswh-transfer {place-items:center; color:var(--muted)}
.dswh-scene,.dswh-docs {display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden}
.dswh-canvas > [hidden] {display:none}
.dswh-canvas[data-paired] > .dswh-docs {border-inline-start:1px solid var(--line)}
.dswh-status {flex:none; max-height:25%; overflow:auto}
.dswh-scenes * {box-sizing:border-box; min-width:0; overflow-wrap:anywhere}
.dswh-gutter {position:relative; flex:0 0 8px; cursor:col-resize; touch-action:none; user-select:none; outline:none}
.dswh-gutter:before,.dswh-gutter:after {content:''; position:absolute; inset:0 auto 0 3px; width:1px; background:var(--edge)}
.dswh-gutter:after {height:38px; top:calc(50% - 19px); width:3px; border-radius:4px; left:2px; background:var(--muted)}
.dswh-gutter:is(:hover,:focus-visible,:active):after {width:4px; background:var(--accent)}
.dswh-gutter:is(:focus-visible,:active):before {background:var(--accent)}
.dswh-scenes button,.dswh-scenes input,.dswh-scenes select,.dswh-scenes textarea,.dswh-scenes a {
  border:1px solid var(--edge); border-radius:8px; padding:4px 9px; min-height:32px; max-width:100%;
  background:var(--base); color:var(--ink); font:inherit; line-height:1.45; accent-color:var(--accent);
}
.dswh-scenes :is(button,select,a,summary) {cursor:pointer}
.dswh-scenes :is(button,a) {display:inline-flex; gap:5px; align-items:center; justify-content:center;
  white-space:normal; text-decoration:none; flex-shrink:0; -webkit-app-region:no-drag}
.dswh-scenes a[hidden],.dswh-scenes .dswh-stage .dswh-actions[hidden] {display:none}
.dswh-scenes :is(.subtle,a) {border-color:transparent; color:var(--muted); background:transparent}
.dswh-scenes button:enabled:hover,.dswh-scenes a:hover {background:var(--tint); color:var(--ink)}
.dswh-scenes [aria-pressed=true],.dswh-scenes [aria-current=true],.dswh-scenes .primary,.dswh-scenes a {
  border-color:color-mix(in srgb,var(--accent) 34%,transparent); background:var(--wash); color:var(--accent); font-weight:550}
.dswh-scenes :disabled {cursor:default; opacity:.53}
.dswh-scenes input[readonly],.dswh-scenes textarea[readonly] {background:var(--surface); color:var(--muted)}
.dswh-scenes :focus-visible {outline:2px solid var(--accent); outline-offset:1px}
.dswh-scenes .dswh-line {display:flex; flex-wrap:wrap; align-items:center; gap:6px}
.dswh-progress {width:100%; flex:0 0 2px; height:2px; accent-color:var(--accent)}
.dswh-main {display:flex; min-height:0; flex:1}
.dswh-scenes .dswh-truncate {display:block; text-overflow:ellipsis; overflow:hidden; white-space:nowrap}
.dswh-scenes .dswh-picks {align-items:stretch; gap:5px}
.dswh-scenes .dswh-picks button {max-width:min(100%,240px); min-height:30px}
.dswh-scenes .dswh-page {justify-content:center}
.dswh-scenes .dswh-filter small {font-variant-numeric:tabular-nums; white-space:nowrap}
.dswh-scenes .dswh-summary {column-gap:9px}
.dswh-scenes .dswh-summary > small {color:var(--ink); font-weight:550}
.dswh-scenes .dswh-summary button {font-size:12px; min-height:30px}
.dswh-scenes .dswh-inspect[open] {flex:1 0 100%}
.dswh-scenes .dswh-inspect dl > div {display:grid; grid-template-columns:minmax(64px,30%) minmax(0,1fr);
  gap:8px; padding:5px 0; border-bottom:1px solid var(--line)}
.dswh-scenes .dswh-inspect dd,.dswh-scenes output {white-space:pre-wrap; font-size:13px}
.dswh-scenes .dswh-manual textarea {flex:1 1 240px}
.dswh-scenes .dswh-draft small,.dswh-scenes .dswh-fields b {color:var(--ink); font-weight:600}
.dswh-scenes .dswh-zero {padding:8px 10px; background:var(--wash); border-radius:8px; color:var(--ink)}
.dswh-scenes .dswh-start {gap:4px; padding-bottom:9px; margin-bottom:4px; border-bottom:1px solid var(--line)}
.dswh-scenes :is(.dswh-start,.dswh-actions) button {padding-inline:7px}
.dswh-stage {flex:1; overflow:auto; overscroll-behavior:contain; padding:16px clamp(12px,2.3cqi,24px) 32px;
  container:dswh-stage / inline-size; scroll-padding-top:12px}
.dswh-scenes .dswh-stage > * + * {margin-top:10px}
.dswh-scenes .dswh-stage > small {display:block; margin-top:5px}
.dswh-scenes h2,.dswh-scenes h3,.dswh-scenes p,.dswh-scenes dl,.dswh-scenes dd {margin:0}
.dswh-scenes h2 {font-size:16px; line-height:24px; font-weight:600}
.dswh-scenes h3 {font-size:14px; line-height:20px; font-weight:600}
.dswh-scenes small,.dswh-scenes dt,.dswh-scenes summary,.dswh-scenes p {font-size:12px; color:var(--muted)}
.dswh-scenes .dswh-empty {padding:clamp(24px,10cqi,80px) 0; max-width:440px; margin-inline:auto; display:grid; gap:7px}
.dswh-scenes .dswh-block,.dswh-scenes .dswh-group,.dswh-scenes .dswh-grid {display:grid; gap:10px; align-content:start}
.dswh-scenes .dswh-group {grid-template-columns:minmax(0,1fr)}
.dswh-scenes .dswh-grid {grid-template-columns:repeat(auto-fit,minmax(min(100%,max(204px,calc((100% + 10px) / var(--columns) - 10px))),1fr))}
.dswh-scenes .dswh-grid > h3 {grid-column:1/-1}
.dswh-scenes .dswh-block {grid-template-columns:minmax(0,1fr); background:var(--base); border:1px solid var(--line); border-radius:12px; padding:12px}
.dswh-scenes .dswh-block h3 {display:flex; align-items:center; gap:6px}
.dswh-scenes .dswh-block h3:before {content:''; flex:0 0 3px; height:12px; border-radius:4px; background:var(--accent)}
.dswh-scenes .dswh-block > button {justify-self:start}
.dswh-scenes .dswh-feedback,.dswh-scenes .dswh-review {display:grid; grid-template-columns:minmax(0,1fr); gap:6px; padding:9px 11px; border-radius:8px; background:var(--surface)}
.dswh-scenes .dswh-review > button {justify-self:start}
.dswh-scenes > .dswh-feedback {border-radius:0; border-bottom:1px solid var(--line)}
.dswh-scenes [role=alert] {color:var(--dsw-alias-state-error-primary)}
.dswh-scenes [role=status] {color:var(--dsw-alias-state-success-primary)}
.dswh-scenes .dswh-form {border-color:var(--edge); background:var(--surface)}
.dswh-scenes fieldset {margin:0; padding:0; border:0; display:grid; gap:8px; grid-template-columns:minmax(0,1fr)}
.dswh-scenes fieldset > :is(button,a) {justify-self:start}
.dswh-scenes label:not(.dswh-line) {display:grid; gap:3px; font-size:12px; color:var(--muted)}
.dswh-scenes label input {font-size:13px}
.dswh-scenes .dswh-fields {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,136px),1fr)); align-items:end; gap:8px}
.dswh-scenes :is(input[type=range],input[type=search]) {flex:1; min-width:88px}
.dswh-scenes input[type=range] {padding:0}
.dswh-scenes input[type=checkbox] {margin:0; min-height:auto}
.dswh-scenes .dswh-definition {display:grid; gap:8px; grid-template-columns:minmax(0,1fr)}
.dswh-scenes .dswh-definition > button {justify-self:start}
.dswh-scenes .dswh-column {align-items:flex-end; border-block-start:1px solid var(--line); padding-block-start:7px}
.dswh-scenes .dswh-column label {flex:1 1 90px}
.dswh-scenes .dswh-column label:nth-child(5),.dswh-scenes .dswh-discard {flex-basis:100%}
.dswh-scenes .dswh-discard {padding-block-start:4px}
.dswh-scenes input[type=file] {border:none; padding-inline:0; background:transparent}
.dswh-scenes textarea,.dswh-scenes pre {font-family:ui-monospace,monospace; font-size:12px; width:100%; max-height:180px; overflow:auto; resize:vertical}
.dswh-scenes .dswh-fields textarea {font-family:inherit; font-size:13px; color:var(--ink)}
.dswh-scenes .dswh-fields label[data-long] {grid-column:1/-1}
.dswh-scenes .dswh-scroll {overflow:auto; max-height:clamp(156px,40vh,340px); scrollbar-gutter:stable; scroll-padding:44px 8px 8px}
.dswh-scenes table {width:100%; border-collapse:separate; border-spacing:0; white-space:nowrap; color:var(--ink); font:inherit}
.dswh-scenes :is(th,td) {border-bottom:1px solid var(--line); text-align:start; padding:6px 9px; max-width:260px;
  text-overflow:ellipsis; overflow:hidden; background:transparent}
.dswh-scenes th {font-weight:500; color:var(--muted)}
.dswh-scenes thead th {position:sticky; top:0; background:var(--surface); z-index:2}
.dswh-scenes .dswh-scroll tbody th {position:sticky; inset-inline-start:0; background:var(--base); z-index:1; max-width:120px}
.dswh-scenes .dswh-scroll tbody tr[data-selected=true] th {background:var(--wash)}
.dswh-scenes .dswh-scroll thead th:first-child {inset-inline-start:0; z-index:3}
.dswh-scenes .dswh-review .dswh-scroll thead th:first-child {inset-inline-start:auto}
.dswh-scenes .dswh-scroll :is(th,td):is([data-type=number],[data-type=formula]) {text-align:end; font-variant-numeric:tabular-nums}
.dswh-scenes .dswh-scroll :is(th,td):not(:first-child) {min-width:68px}
.dswh-scenes .dswh-compare thead th:not(:first-child) {min-width:128px; max-width:176px}
.dswh-scenes .dswh-compare tbody th,.dswh-scenes .dswh-compare td,.dswh-scenes .dswh-review :is(td,th) {
  white-space:pre-wrap; overflow-wrap:anywhere; min-width:90px; max-width:184px; vertical-align:top}
.dswh-scenes .dswh-scroll caption {text-align:start; font-size:12px; padding:5px; color:var(--muted)}
.dswh-scenes tr[data-selected=true] {background:var(--wash)}
.dswh-scenes table button {padding:2px 6px; min-height:30px; min-width:30px}
.dswh-scenes .dswh-metrics {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,126px),1fr)); gap:6px}
.dswh-scenes .dswh-metrics > div {padding:9px 11px; border-radius:8px; background:var(--surface)}
.dswh-scenes .dswh-metrics dd {font-size:21px; font-weight:550; line-height:1.45}
.dswh-scenes .dswh-plot {width:100%; height:auto; max-height:195px; color:var(--muted)}
.dswh-scenes .dswh-legend {display:grid; gap:4px}
.dswh-scenes .dswh-legend > div {display:grid; align-items:baseline; gap:7px;
  grid-template-columns:32px minmax(0,1fr) fit-content(48%); font-size:12px}
.dswh-scenes .dswh-legend b {text-align:end; font-size:13px}
.dswh-scenes .dswh-legend > div:first-child {font-weight:600}
@container dswh-work (max-width:779px) {
  .dswh-canvas[data-paired] {grid-template-columns:minmax(0,1fr); grid-template-rows:repeat(2,minmax(0,1fr))}
  .dswh-canvas[data-paired] > .dswh-docs {border-inline-start:0; border-block-start:1px solid var(--line)}
  .dswh-canvas[data-paired] .dswh-stage {overscroll-behavior:auto}
}
@container dswh-work (max-width:389px) {
  .dswh-scenes .dswh-block {padding:9px}
}
@container dswh-stage (max-width:320px) {
  .dswh-scenes .dswh-scroll tbody th,.dswh-scenes .dswh-scroll thead th:first-child {inset-inline-start:auto}
  .dswh-scenes .dswh-column label:is(:first-child,:nth-child(5)) {flex-basis:100%}
  .dswh-scenes .dswh-scroll :is(th,td) {padding:5px}
}
@media (forced-colors:active) {
  .dswh-scenes [aria-pressed=true],.dswh-scenes tr[data-selected=true] > * {border-block-end:2px solid Highlight}
  .dswh-scenes :disabled {opacity:1; color:GrayText}
  .dswh-scenes :focus-visible {outline:2px solid Highlight}
  .dswh-scenes .dswh-legend line,.dswh-scenes .dswh-plot :is(path,circle) {stroke:CanvasText}
}
@media (prefers-reduced-motion:reduce) {
  .dswh-scenes .dswh-stage,.dswh-scenes .dswh-scroll {scroll-behavior:auto}
  .dswh-scenes :is(button,input,select,a,summary) {transition:none; animation:none}
}
@media (pointer:coarse) {
  .dswh-scenes :is(input,textarea,select),.dswh-scenes .dswh-fields textarea,.dswh-scenes label input {font-size:16px}
  .dswh-scenes button {min-height:34px}
}
`
