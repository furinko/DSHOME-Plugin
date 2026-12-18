import { themeCss } from '../theme/styles.mjs'

// One studio palette. The launcher must be styled even before a frame appears.
export const css = `
.dh-studio {
  --dh-ink:var(--dsw-alias-label-primary); --dh-muted:var(--dsw-alias-label-secondary);
  --dh-accent:var(--dsw-alias-brand-primary); --dh-hover:var(--dsw-alias-interactive-bg-hover);
  --dh-base:var(--dsw-alias-bg-base); --dh-surface:var(--dsw-alias-bg-layer-1);
  --dh-line:var(--dsw-alias-border-l1); --dh-edge:var(--dsw-alias-border-l2);
  --dh-strong:color-mix(in srgb,var(--dh-accent) 54%,var(--dh-ink));
  --dh-keyline:color-mix(in srgb,var(--dh-accent) 30%,var(--dh-line));
}
.dh-studio .dh-studio-head svg {flex:none; pointer-events:none}
.dh-studio:focus-visible {outline:2px solid var(--dh-accent); outline-offset:-2px}
.dh-studio + .dswh-gutter {background:var(--dsw-alias-bg-base)}
.dh-studio + .dswh-gutter:focus-visible {outline:2px solid var(--dsw-alias-brand-primary); outline-offset:-2px}
.dh-studio + .dswh-gutter:is(:hover,:active) {background:var(--dsw-alias-interactive-bg-hover)}
.dh-studio + .dswh-gutter::after {height:44px; top:calc(50% - 22px)}
.dh-studio .dh-studio-head,.dh-studio .dh-studio-head * {box-sizing:border-box; min-width:0; overflow-wrap:anywhere}
.dh-studio .dh-studio-head {
  flex:none; display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:6px 12px;
  padding:8px clamp(10px,1.4cqi,16px); max-height:40%; overflow:auto; scroll-padding:6px;
  border-bottom:1px solid var(--dh-line); background:var(--dh-base); color:var(--dh-ink);
}
.dh-studio .dh-studio-context,.dh-studio .dh-studio-actions {display:flex; align-items:center; gap:10px}
.dh-studio .dh-studio-picker {
  --dh-create:88px; container:dh-picker / inline-size;
  display:grid; flex:1; grid-template-columns:minmax(0,1fr) auto var(--dh-create); align-items:center; gap:4px; max-width:500px;
}
.dh-studio .dh-studio-picker:has(> .dswh-expand) {
  grid-template-columns:auto minmax(0,1fr) auto var(--dh-create);
}
.dh-studio .dh-studio-head :is(button,select) {-webkit-app-region:no-drag}
.dh-studio .dh-studio-picker :is(button,select),.dh-studio .dh-studio-tools > button,.dh-studio .dh-studio-panes button {
  min-height:30px; padding:4px 8px; font:inherit; font-size:12px; line-height:1.4; font-weight:500;
  border:1px solid transparent; border-radius:8px; cursor:pointer; background:transparent; color:var(--dh-muted);
}
.dh-studio .dh-studio-picker button {display:grid; place-items:center; min-width:30px; padding-inline:5px}
.dh-studio .dh-studio-picker .dswh-expand {
  display:inline-flex; align-items:center; justify-content:center; gap:4px; white-space:nowrap;
  color:var(--dh-strong); border-color:var(--dh-keyline);
}
@container dh-picker (max-width:349px) {
  .dh-studio .dswh-expand:has(> svg) > span {
    position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden;
  }
}
.dh-studio .dh-studio-picker .dswh-switch {
  width:100%; background:var(--dh-surface); border-color:var(--dh-edge); color:var(--dh-ink); text-overflow:ellipsis;
  font-size:13px; font-weight:600; min-height:32px;
}
.dh-studio .dh-studio-picker .dswh-create {
  width:100%; background:var(--dh-wash); border-color:var(--dh-keyline); color:var(--dh-strong); font-weight:600; min-height:32px;
}
.dh-studio .dh-studio-picker option {color:var(--dh-ink); background:var(--dh-base)}
.dh-studio .dh-studio-panes {
  display:flex; gap:2px; align-items:stretch; padding:2px; border-radius:10px; background:var(--dh-canvas);
  border:1px solid var(--dh-line); margin-inline-start:auto; max-width:100%;
}
.dh-studio .dh-studio-panes button {display:flex; align-items:center; justify-content:center; gap:5px; padding:3px 8px}
.dh-studio .dh-studio-panes button[aria-pressed=true] {
  color:var(--dh-strong); background:var(--dh-surface); font-weight:600; border-color:var(--dh-keyline);
}
.dh-studio .dh-studio-panes button[data-pending]::before {
  content:''; width:6px; height:6px; flex:none; border-radius:50%; background:var(--dh-strong);
}
.dh-studio .dh-studio-files {flex:none; max-width:100%}
.dh-studio .dh-studio-actions {flex-wrap:wrap; justify-content:space-between}
.dh-studio .dh-studio-tools {
  display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:4px;
  margin-inline-start:auto; border-inline-start:1px solid var(--dh-line); padding-inline-start:8px;
}
.dh-studio .dh-studio-tools > .dswh-back {color:var(--dh-ink); border-color:var(--dh-edge); font-weight:600; white-space:nowrap}
.dh-studio .dh-studio-tools :is(.dswh-companion,.dh-assistant-toggle) {
  position:relative; display:inline-flex; align-items:center; justify-content:center; gap:5px; min-width:30px; padding-inline:5px;
}
.dh-studio .dh-studio-tools .dswh-companion[data-notice=true] {
  color:var(--dh-strong); background:var(--dh-wash); border-color:var(--dh-keyline);
}
.dh-studio .dh-assistant-toggle[aria-expanded=false] {color:var(--dh-strong); border-color:var(--dh-keyline)}
.dh-studio .dh-studio-head :disabled {cursor:default; opacity:.55}
.dh-studio .dh-studio-picker select:enabled:hover {border-color:var(--dh-accent)}
.dh-studio .dh-studio-picker button:enabled:hover,.dh-studio .dh-studio-tools > button:enabled:hover,
.dh-studio .dh-studio-panes button[aria-pressed=false]:hover {
  color:var(--dh-ink); background:var(--dh-hover);
}
.dh-studio .dh-studio-head :focus-visible,.dh-studio .dswh-main :focus-visible {
  outline:2px solid var(--dh-strong); outline-offset:1px;
}
.dh-studio .dh-studio-panes button:focus-visible {outline-offset:-1px}
.dh-studio .dswh-stage {background:var(--dh-canvas); padding:12px clamp(10px,1.5cqi,16px) 18px}
.dh-studio .dh-studio-head:has(~ .ws-tray ~ .dswh-status) {max-height:32%}
.dh-studio .ws-tray:has(~ .dswh-status) {max-height:min(26%,244px)}
.dh-studio .ws-tray ~ .dswh-status {max-height:16%}
.dh-studio .dswh-stage h2 {font-size:16px; font-weight:600; line-height:1.45; margin-inline-end:4px}
.dh-studio .dswh-stage > .dswh-line > small {font-variant-numeric:tabular-nums}
.dh-studio .dswh-title .dswh-collapse {
  margin-inline-start:auto; font-size:12px; padding-inline:7px; background:transparent; color:var(--dh-muted);
}
.dh-studio .dswh-stage .dswh-actions {
  gap:4px; padding-block:6px; border-block:1px solid var(--dh-line);
}
.dh-studio .dswh-actions button {font-size:12px; min-height:30px; white-space:normal}
.dh-studio .dswh-actions button:not(.primary) {border-color:transparent; background:transparent}
.dh-studio .dswh-actions .primary {margin-inline-start:auto}
.dh-studio .dswh-main :is(button[aria-pressed=true],a) {background:var(--dh-wash); border-color:var(--dh-keyline); color:var(--dh-strong)}
.dh-studio .dswh-main button:enabled:hover {background:var(--dh-hover); border-color:var(--dh-keyline); color:var(--dh-ink)}
.dh-studio .dswh-main button.primary {background:var(--dh-strong); border-color:var(--dh-strong); color:var(--dh-base); font-weight:600}
.dh-studio .dswh-main button.primary:enabled:hover {
  background:color-mix(in srgb,var(--dh-strong) 82%,var(--dh-ink)); color:var(--dh-base); border-color:var(--dh-strong);
}
.dh-studio .dswh-stage > .dswh-empty {
  margin:clamp(8px,5cqi,54px) auto 0; max-width:560px; padding:clamp(4px,2cqi,16px); gap:10px;
}
.dh-studio .dswh-stage .dswh-start {gap:6px; margin-block:4px; padding-bottom:16px}
.dh-studio .dswh-start button {white-space:normal; min-height:32px}
.dh-studio .dswh-stage .dswh-empty p {font-size:13px; line-height:1.65}
.dh-studio .dswh-stage .dswh-block {
  --dh-pad:clamp(10px,2cqi,14px); padding:var(--dh-pad); gap:10px; border-radius:var(--dh-radius);
}
.dh-studio .dswh-stage .dswh-block > h3 {
  font-size:14px; line-height:1.45; gap:7px;
}
.dh-studio .dswh-stage .dswh-block > h3:before {content:none}
.dh-studio .dswh-stage .dswh-form {border-color:var(--dh-keyline)}
.dh-studio .dswh-stage .dswh-metrics > div {background:transparent; padding:4px 10px; border-inline-start:2px solid var(--dh-keyline); border-radius:0}
.dh-studio .dswh-stage .dswh-metrics dd {font-size:20px; font-weight:600; letter-spacing:-.02em; color:var(--dh-strong)}
.dh-studio .dswh-stage thead th {background:var(--dh-canvas); font-size:12px; color:var(--dh-ink); font-weight:600}
.dh-studio .dswh-stage tbody tr[data-selected=true] > :first-child {box-shadow:inset 3px 0 var(--dh-accent)}
.dh-studio .dswh-stage tbody tr:last-child > * {border-bottom:none}
.dh-studio .dswh-stage tbody tr:not([data-selected=true]):hover {background:var(--dh-hover)}
.dh-studio .dswh-stage .dswh-review {border-inline-start:3px solid var(--dh-accent); background:var(--dh-canvas)}
.dh-studio .dswh-feedback :is([role=alert],[role=status]) {border-inline-start:3px solid currentColor; padding-inline-start:8px}
.dh-studio .dswh-feedback [role=status] {color:var(--dh-strong)}
@container dswh-work (max-width:1299px) {
  .dh-studio .dswh-companion [role=status] {
    position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden; white-space:nowrap;
  }
  .dh-studio .dswh-companion[data-notice=true]::after {
    content:''; position:absolute; inset:-2px -2px auto auto; width:7px; height:7px; border-radius:50%;
    background:var(--dh-accent); border:1px solid var(--dh-base);
  }
}
@container dswh-work (max-width:999px) {
  .dh-studio .dh-studio-head {grid-template-columns:minmax(0,1fr); padding:7px 10px}
  .dh-studio .dh-studio-picker {max-width:none}
  .dh-studio .dh-studio-actions {gap:6px}
  .dh-studio .dswh-stage {padding:10px}
}
@container dswh-work (min-width:1000px) and (max-width:1269px) {
  .dh-studio .dh-studio-picker {max-width:none}
}
@container dswh-work (max-width:649px) {
  .dh-studio .dh-studio-context {flex-wrap:wrap}
  .dh-studio .dh-studio-panes {flex:1 0 100%; padding:0; border:0; background:transparent; gap:4px}
  .dh-studio .dh-studio-panes button {flex:1; border-color:var(--dh-line)}
  .dh-studio .dh-studio-panes button[aria-pressed=true] {background:var(--dh-wash); border-color:var(--dh-keyline)}
  .dh-studio .dh-studio-tools {gap:3px; padding-inline-start:5px}
  .dh-studio .dh-studio-actions {gap:3px}
  .dh-studio .dswh-companion-label {white-space:nowrap}
  .dh-studio .dh-assistant-toggle > span,.dh-studio .dswh-companion > svg {
    position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden; white-space:nowrap;
  }
}
@container dswh-work (max-width:520px) {
  .dh-studio .dh-studio-context {gap:5px}
  .dh-studio .dh-studio-picker {--dh-create:82px; gap:4px}
  .dh-studio .dh-studio-tools > button,.dh-studio .dh-studio-picker select {padding-inline:5px}
}
@container dswh-work (max-width:319px) {
  .dh-studio .dh-studio-context {flex-wrap:wrap; gap:4px}
  .dh-studio .dh-studio-picker {--dh-create:72px; gap:2px}
}
@container dswh-stage (max-width:460px) {
  .dh-studio .dswh-stage .dswh-title:has(> .dswh-collapse) {
    display:grid; grid-template-columns:minmax(0,1fr) auto; gap:2px 8px;
  }
  .dh-studio .dswh-title .dswh-collapse {grid-column:2; grid-row:1 / span 2}
  .dh-studio .dswh-stage .dswh-actions {gap:4px; display:grid; grid-template-columns:repeat(3,minmax(0,1fr))}
  .dh-studio .dswh-actions .primary {margin-inline-start:0}
  .dh-studio .dswh-actions button {padding-inline:4px}
}
@media (pointer:coarse) {
  .dh-studio .dh-studio-head :is(button,select),.dh-studio .dswh-actions button,.dh-studio .dswh-title .dswh-collapse {min-height:36px}
  .dh-studio .dh-studio-picker select {font-size:16px}
}
@media (prefers-reduced-motion:no-preference) {
  .dh-studio .dh-studio-head button,.dh-studio .dswh-main button,.dh-studio .dswh-stage .dswh-block {
    transition:background-color .14s,border-color .14s,color .14s;
  }
}
@media (forced-colors:active) {
  .dh-studio .dh-studio-head button[aria-pressed=true],.dh-studio .dswh-main button:is([aria-current=true],[aria-pressed=true]),
  .dh-studio .dswh-stage tr[data-selected=true] > :first-child {
    outline:2px solid Highlight; outline-offset:-2px; text-decoration:underline;
  }
  .dh-studio .dh-studio-panes button[data-pending]::before,.dh-studio .dswh-companion[data-notice=true]::after {border:2px solid ButtonText}
  .dh-studio .dh-studio-head :focus-visible,.dh-studio .dswh-main :focus-visible {outline:2px solid Highlight; outline-offset:1px}
  .dh-studio + .dswh-gutter:focus-visible {outline-color:Highlight}
}
` + themeCss
