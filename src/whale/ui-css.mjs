export const css = `
.dshome-whale {
  --wh-ink:var(--dsw-alias-label-primary); --wh-sub:var(--dsw-alias-label-secondary);
  --wh-bg:var(--dsw-alias-bg-base); --wh-fill:var(--dsw-alias-bg-layer-1);
  --wh-edge:var(--dsw-alias-border-l1); --wh-accent:var(--dsw-alias-brand-primary);
  --wh-tint:color-mix(in srgb,var(--wh-accent) 9%,var(--wh-bg));
  --wh-pad:clamp(12px,3.5cqi,32px); container:whale / inline-size;
  display:flex; flex-flow:column; width:100%; height:100%; min-height:0; min-width:0;
  color:var(--wh-ink); background:var(--wh-bg); font:inherit; font-size:13px; line-height:1.55;
  overflow:auto; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; -webkit-app-region:no-drag;
}
.dshome-whale * {box-sizing:border-box; min-width:0}
.dshome-whale :is(button,input,textarea,select) {font:inherit;color:inherit;background:var(--wh-bg);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 9px;max-width:100%}
.dshome-whale button {border:1px solid transparent;cursor:pointer;font-size:12px;line-height:18px;font-weight:500;min-height:30px;padding:5px 9px}
.dshome-whale button:hover:not(:disabled) {background:var(--wh-fill);border-color:var(--wh-edge)}
.dshome-whale button:disabled {opacity:.46;cursor:default}
.dshome-whale :focus-visible {outline:2px solid var(--wh-accent);outline-offset:1px}
.dshome-whale .wh-main {color:var(--wh-bg);background:var(--wh-accent);font-weight:600;padding-inline:14px}
.dshome-whale .wh-main:hover:not(:disabled) {background:color-mix(in srgb,var(--wh-accent) 85%,var(--wh-ink));border-color:transparent}
.dshome-whale .wh-row {display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dshome-whale .wh-nav {flex:none;border-bottom:1px solid var(--wh-edge);padding:8px var(--wh-pad);gap:2px}
.dshome-whale .wh-nav>:first-child {margin-right:auto}
.dshome-whale .wh-nav>button:first-child {color:var(--wh-accent);padding-left:0}
.dshome-whale .wh-muted {color:var(--wh-sub);font-size:12px}
.dshome-whale .wh-row>.wh-muted:first-child {margin-right:auto}
.dshome-whale .wh-notices {display:grid;gap:4px;font-size:12px;color:var(--wh-sub);flex:none;max-height:33%;overflow:auto}
.dshome-whale .wh-notices:not(:empty) {padding:8px var(--wh-pad);background:var(--wh-fill)}
.dshome-whale progress {width:100%;height:4px;accent-color:var(--wh-accent)}
.dshome-whale [role=alert] {color:var(--dsw-alias-state-error-primary)}
.dshome-whale .wh-content {flex:1;min-height:130px;overflow:auto;padding:var(--wh-pad);overscroll-behavior:contain}
.dshome-whale .wh-home {max-width:830px;margin:clamp(8px,5cqi,58px) auto 0}
.dshome-whale h1 {display:flex;gap:10px;align-items:center;font-size:clamp(18px,4.8cqi,25px);font-weight:600;line-height:1.35;margin:0}
.dshome-whale h1 svg {color:var(--wh-accent);flex:none}
.dshome-whale h2 {display:flex;gap:8px;align-items:center;font-size:14px;font-weight:600;margin:28px 0 10px}
.dshome-whale textarea {width:100%;display:block;resize:vertical;line-height:1.6;min-height:36px}
.dshome-whale :is(textarea,input)::placeholder {color:var(--wh-sub);opacity:.82}
.dshome-whale .wh-prompt {padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;margin-top:16px}
.dshome-whale .wh-prompt:focus-within {border-color:var(--wh-accent)}
.dshome-whale .wh-prompt>textarea {padding:0 2px;border:0;outline:0;border-radius:0;font-size:14px;min-height:72px}
.dshome-whale .wh-prompt>.wh-row {margin-top:12px;justify-content:flex-end;gap:9px}
.dshome-whale .wh-prompt .wh-muted {flex:1 1 190px}
.dshome-whale .wh-fallback textarea {min-height:110px}
.dshome-whale .wh-item {display:grid;grid-template-columns:1fr auto auto;align-items:center;width:100%;gap:10px;padding:14px 4px;text-align:left;font-size:14px;border-radius:0;border-top-color:var(--wh-edge)}
.dshome-whale .wh-item strong {font-weight:500}
.dshome-whale .wh-detail {display:flex;flex-direction:column;gap:16px;min-height:100%}
.dshome-whale .wh-detail>.wh-row:first-child {justify-content:space-between;gap:8px}
.dshome-whale .wh-tools {gap:6px}
.dshome-whale .wh-tools button:not(.wh-main) {border-color:var(--wh-edge)}
.dshome-whale .wh-overview {display:grid;gap:18px;align-items:start}
.dshome-whale dl {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr));gap:12px;margin:0;padding-block:12px;border-block:1px solid var(--wh-edge)}
.dshome-whale dt {color:var(--wh-sub);font-size:12px}
.dshome-whale dd {margin:2px 0 0;font-size:19px;font-weight:600;letter-spacing:-.025em}
.dshome-whale .wh-chart select {font-size:12px;padding:4px 8px}
.dshome-whale .wh-chart>.wh-row {justify-content:space-between;margin-bottom:8px}
.dshome-whale .wh-bar {display:grid;grid-template-columns:minmax(0,25%) 1fr minmax(0,22%);gap:8px;align-items:center;font-size:12px;line-height:23px}
.dshome-whale .wh-bar span {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshome-whale .wh-bar span:last-child {text-align:right}
.dshome-whale .wh-bar div {position:relative;height:8px;background:var(--wh-tint);border-radius:2px}
.dshome-whale .wh-bar :is(i,b) {position:absolute;top:0;height:100%;background:var(--wh-accent);border-radius:2px}
.dshome-whale .wh-bar b {width:1px;background:var(--wh-sub);height:14px;top:-3px}
.dshome-whale .wh-bar i[data-negative=true] {background:var(--dsw-alias-state-warn-primary)}
.dshome-whale .wh-scroll {overflow:auto;max-height:64vh;border:1px solid var(--wh-edge);border-radius:9px}
.dshome-whale table {font-size:13px;line-height:1.5;width:100%;border-collapse:separate;border-spacing:0;text-align:left}
.dshome-whale :is(th,td) {min-width:74px;padding:8px 10px;max-width:32ch;border-bottom:1px solid var(--wh-edge);white-space:pre-wrap;vertical-align:top}
.dshome-whale th {font-size:12px;color:var(--wh-sub);font-weight:500}
.dshome-whale th:first-child {min-width:32px}
.dshome-whale thead th {position:sticky;top:0;background:var(--wh-fill);white-space:nowrap;z-index:1}
.dshome-whale tbody tr:hover {background:var(--wh-tint)}
.dshome-whale td:has(button) {width:52px;min-width:52px;padding:3px 4px}
.dshome-whale td button {color:var(--wh-accent)}
.dshome-whale .wh-num {text-align:right}
.dshome-whale fieldset {margin:0;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}
.dshome-whale legend {font-size:14px;font-weight:600;padding:0 6px}
.dshome-whale .wh-import,.dshome-whale .wh-fields {display:grid;gap:12px}
.dshome-whale .wh-fields {margin:6px 0 12px;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr))}
.dshome-whale label {display:grid;gap:5px;align-content:start}
@container whale (min-width:820px) {.dshome-whale .wh-overview:has(dl):has(.wh-chart) {grid-template-columns:1fr 1fr;gap:36px}}
@container whale (max-width:380px) {.dshome-whale .wh-prompt {padding:10px}.dshome-whale button {padding-inline:7px}.dshome-whale .wh-prompt .wh-muted {flex-basis:100%}.dshome-whale .wh-tools {gap:4px}}
@media(pointer:coarse) {.dshome-whale :is(textarea,input),.dshome-whale .wh-prompt>textarea {font-size:16px}.dshome-whale button {min-height:38px}}
`;
