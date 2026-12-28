export const toolsCss = `
.dh-chat-trigger {
  display:inline-grid; place-items:center; position:relative; flex:none; width:30px; height:30px;
  -webkit-app-region:no-drag; border:0; padding:0; color:var(--dsw-alias-label-secondary); background:transparent;
  border-radius:8px; cursor:pointer;
}
.dh-chat-trigger:is(:hover,[data-notice],[aria-expanded=true]) {
  color:var(--dsw-alias-brand-primary); background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);
}
.dh-chat-trigger[data-notice]::after {
  content:""; position:absolute; top:-2px; right:-2px; width:8px; height:8px; box-sizing:border-box;
  border-radius:50%; background:var(--dsw-alias-brand-primary); border:1.5px solid var(--dsw-alias-bg-layer-1);
}
.dh-chat-trigger[data-notice="notifyOnApproval"]::after,
.dh-chat-trigger[data-notice="notifyOnUserQuestion"]::after { background:var(--dsw-alias-state-warn-primary,#d97706) }
.dh-chat-trigger span {position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden}
dialog.dh-chat-tools {
  -webkit-app-region:no-drag; margin:auto; padding:0; width:min(600px,calc(100vw - 32px));
  max-height:85dvh; overflow:auto; overscroll-behavior:contain; text-align:start; color:var(--dsw-alias-label-primary);
  font:inherit; font-size:14px; line-height:1.5; background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));
  border:1px solid var(--dsw-alias-border-l2); border-radius:16px; box-shadow:0 15px 70px #0002;
}
.dh-chat-tools::backdrop {background:#11192c40}
.dh-chat-tools header {
  display:flex; align-items:center; gap:8px; padding:12px 16px; border-bottom:1px solid var(--dsw-alias-border-l1);
  position:sticky; z-index:1; top:0; background:inherit;
}
.dh-chat-seg {
  display:inline-flex; align-items:center; gap:2px; padding:3px; border-radius:10px;
  background:color-mix(in srgb,var(--dsw-alias-label-secondary) 11%,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1)));
  border:1px solid var(--dsw-alias-border-l1);
}
.dh-chat-tools :is(button,input[type=search]) {
  appearance:none; min-width:0; font:inherit; color:inherit; padding:6px 12px; border-radius:8px;
  border:1px solid var(--dsw-alias-border-l2); background:transparent;
}
.dh-chat-tools button {cursor:pointer; white-space:nowrap}
.dh-chat-tools button:disabled {cursor:default; opacity:.5}
.dh-chat-tools header > button {border-color:transparent}
.dh-chat-tools header > button:last-child {margin-inline-start:auto; font-size:21px; line-height:1}
.dh-chat-tools :is(button:enabled:hover,button[aria-pressed=true],summary:hover) {
  color:var(--dsw-alias-brand-primary); background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent);
}
.dh-chat-tools .dh-chat-seg button {
  border-color:transparent; min-height:28px; padding:3px 12px; font-size:12.5px; border-radius:7px; color:var(--dsw-alias-label-secondary);
}
.dh-chat-tools .dh-chat-seg button[aria-pressed=true] {
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1)));
  color:var(--dsw-alias-brand-primary); font-weight:650;
  box-shadow:0 1px 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);
}
.dh-chat-trigger:focus-visible,.dh-chat-tools :focus-visible {outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px}
.dh-chat-query {display:flex; gap:8px}
.dh-chat-query input {flex:1}
.dh-chat-tools section {padding:16px 20px 20px}
.dh-chat-tools :is(p,small),.dh-chat-notices :is(p,legend) {font-size:13px; color:var(--dsw-alias-label-secondary); margin:6px 0}
.dh-chat-match-bar {display:flex; align-items:center; gap:6px; margin:4px 0 6px}
.dh-chat-match-bar button {min-height:26px; padding:2px 9px; font-size:13px; line-height:1.2}
.dh-chat-match-bar p {margin:0 0 0 4px; font-size:12px}
.dh-chat-tools details {padding-block:3px; border-bottom:1px solid var(--dsw-alias-border-l1)}
.dh-chat-tools summary {
  display:flex; align-items:center; gap:10px; padding:8px 6px; border-radius:6px; cursor:pointer; scroll-margin-top:75px;
}
.dh-chat-tools summary .dh-turn-excerpt {flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis}
.dh-chat-tools summary strong {font-size:12px; font-variant-numeric:tabular-nums; color:var(--dsw-alias-brand-primary)}
.dh-chat-tools summary .dh-turn-jump {
  flex:none; min-height:26px; padding:2px 9px; font-size:12px; border-radius:7px;
}
.dh-chat-bars {display:grid; flex:0 0 28px; gap:3px}
.dh-chat-bars i {background:currentColor; height:3px; border-radius:3px; opacity:.4}
.dh-chat-bars i:first-child {color:var(--dsw-alias-brand-primary); opacity:.9}
.dh-chat-tools details[open] summary {font-weight:600}
.dh-chat-tools pre {font:inherit; white-space:pre-wrap; overflow-wrap:anywhere; margin:2px 0 10px; user-select:text}
.dh-chat-tools details + button {margin-top:14px}
.dh-chat-jump-miss {color:var(--dsw-alias-state-error-primary)}
.dh-chat-notices fieldset {min-width:0; border:0; border-top:1px solid var(--dsw-alias-border-l1); padding:0; margin:18px 0 0}
.dh-chat-notices legend {padding-inline-end:10px}
.dh-chat-notices label {display:flex; justify-content:space-between; align-items:center; gap:8px; min-height:36px; cursor:pointer}
.dh-chat-notices input {appearance:auto; width:17px; height:17px; accent-color:var(--dsw-alias-brand-primary)}
.dh-chat-notices [role=alert] {color:var(--dsw-alias-state-error-primary)}
.dh-chat-notice {
  position:fixed; bottom:96px; left:50%; transform:translateX(-50%); z-index:30;
  display:inline-flex; align-items:center; gap:10px; max-width:min(560px,calc(100vw - 48px)); box-sizing:border-box;
  padding:7px 10px 7px 14px; border-radius:999px; font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));
  border:1px solid var(--dsw-alias-border-l2); box-shadow:0 8px 28px color-mix(in srgb,#000 14%,transparent);
  -webkit-app-region:no-drag;
}
.dh-chat-notice-dot {flex:none; width:8px; height:8px; border-radius:50%; background:var(--dsw-alias-brand-primary)}
.dh-chat-notice[data-kind=blocking] .dh-chat-notice-dot {background:var(--dsw-alias-state-warn-primary,#d97706)}
.dh-chat-notice[data-kind=blocking] {border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 40%,var(--dsw-alias-border-l2))}
.dh-chat-notice-text {white-space:normal; overflow-wrap:anywhere}
.dh-chat-notice button {
  appearance:none; font:inherit; cursor:pointer; white-space:nowrap; border-radius:8px;
}
.dh-chat-notice-view {
  border:0; padding:4px 11px; font-size:12px; font-weight:600; color:#fff; background:var(--dsw-alias-brand-primary);
}
.dh-chat-notice-close {
  border:0; padding:2px 6px; font-size:16px; line-height:1.2; color:var(--dsw-alias-label-secondary); background:transparent;
}
.dh-chat-notice button:focus-visible {outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px}
@keyframes dhJumpFlash {
  0% { background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 20%,transparent) }
  100% { background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 4%,transparent) }
}
[data-conversation-content] [data-dh-jump-flash] {
  border-radius:10px;
  box-shadow:inset 3px 0 0 var(--dsw-alias-brand-primary);
  background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);
  animation:dhJumpFlash 1.15s ease-out both;
}
`;
