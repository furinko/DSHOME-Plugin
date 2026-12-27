import { processKinds } from './model.mjs';

const flow = '[data-conversation-scroll] :is([data-chat-flow],[data-slot="conversation.chat.flow"])';
const outer = ':not([data-chat-flow-kind] [data-chat-flow-kind])';
const kinds = processKinds.map(kind => `[data-chat-flow-kind="${kind}"]`).join(',');
const seat = `${flow} > :is(${kinds})${outer}:not([hidden],[aria-hidden="true"],[data-turn-process-hidden],:empty,:has(> [data-slot="conversation.chat.node"]:empty))`;
const think = `${flow} > [data-chat-flow-kind="assistant-step"]${outer} [data-variant="think"][data-state]`;
const card = `:is(${seat}:not([data-dshm-member]),${think})`;

export const foldCss = `
@scope (.dh-chat-frame[data-dh-chat] > .dh-chat-native) to ([data-conversation-content],[data-composer-seat]) {
  ${card}, [data-dshm-member] {
    box-sizing:border-box; border:1px solid var(--dsw-alias-border-l1); border-radius:12px;
    background:var(--dsw-alias-bg-layer-1); padding:10px 14px;
  }
  ${card}:hover {border-color:var(--dsw-alias-border-l2)}
  ${card}:focus-within {
    border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 60%,var(--dsw-alias-border-l2));
  }
  ${think} {padding:8px 14px}
  ${think}:not([data-expanded]) {height:auto; contain:layout}
  :is(${think},${seat}) [data-open] > [data-disclosure-header] {background:var(--dsw-alias-bg-layer-1)}
  ${think}[data-expanded] > [data-open] > [data-disclosure-header] + :has(> [data-slot="conversation.chat.reasoning.body"]) {
    max-height:calc(12 * (20px + var(--dsh-content-font-delta-secondary,0px)));
    overflow-y:auto; scrollbar-width:thin; padding-inline-end:6px; margin-top:6px;
  }

  /* Each native seat paints its part of one continuous card. No measured
     backdrop, extra scroll container or observer for expanded heights. */
  [data-dshm-member][data-dshm-head] {padding-block:0}
  [data-dshm-head]:not([data-dshm-collapsed]) {
    border-bottom:0; border-radius:12px 12px 0 0; padding-bottom:6px;
  }
  [data-dshm-member]:not([data-dshm-head]) {
    /* Override the rc.5 sibling gap, including the native 16px turn override. */
    margin-top:0 !important; transition:none; padding-block:6px;
    border-block:0; border-radius:0;
  }
  [data-dshm-member][data-dshm-tail]:not([data-dshm-collapsed]) {
    border-bottom:1px solid var(--dsw-alias-border-l1); border-radius:0 0 12px 12px;
  }
  [data-dshm-head][data-dshm-collapsed] {
    display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:auto; grid-auto-rows:0; overflow:clip;
  }
  [data-dshm-member][data-dshm-collapsed]:not([data-dshm-head]) {
    height:0; min-height:0; max-height:0; padding:0; border:0; overflow:clip;
  }
  [data-dshm-summary] {
    display:flex; align-items:center; gap:8px; box-sizing:border-box; min-height:32px;
    width:calc(100% + 28px); margin:0 -14px; padding:5px 14px;
    appearance:none; border:0; border-radius:11px; background:none; color:var(--dsw-alias-label-secondary);
    font:inherit; font-size:var(--dsh-content-font-size-secondary,13px);
    line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px)); font-weight:500;
    text-align:start; cursor:pointer; user-select:none; font-variant-numeric:tabular-nums;
  }
  [data-dshm-summary]::before {
    content:""; flex:none; width:6px; height:6px; margin-inline:1px 3px;
    border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(-45deg);
  }
  [data-dshm-summary][aria-expanded="true"]::before {transform:rotate(45deg)}
  [data-dshm-summary-text] {min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
  [data-dshm-status] [data-dshm-summary-text] {white-space:normal; overflow-wrap:anywhere; overflow:visible}
  [data-dshm-summary-state] {display:inline-block; white-space:nowrap}
  @media (hover:hover) {
    [data-dshm-summary]:hover {background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary)}
  }
  [data-dshm-summary][data-dshm-status="error"] {color:var(--dsw-alias-state-error-primary)}
  [data-dshm-summary]:focus-visible {outline:2px solid var(--dsw-alias-brand-primary); outline-offset:-2px}
  @media (forced-colors:active) {
    ${card}:focus-within {border-color:Highlight}
    [data-dshm-summary]:focus-visible {outline-color:Highlight}
  }
}
`;
