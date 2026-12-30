export const css = `
.wsv-root {
  --wv-paper:var(--dsw-alias-bg-layer-1);--wv-bg:var(--dsw-alias-bg-base);--wv-ink:var(--dsw-alias-label-primary);
  --wv-edge:var(--dsw-alias-border-l1);--wv-muted:var(--dsw-alias-label-secondary);--wv-accent:var(--dsw-alias-brand-primary);
  --wv-error:var(--dsw-alias-state-error-primary);--wv-tint:color-mix(in srgb,var(--wv-accent) 9%,var(--wv-paper));
  --wv-surface:color-mix(in srgb,var(--wv-paper) 57%,var(--wv-bg));
  display:flex;flex-direction:column;gap:12px;width:100%;max-width:100%;min-width:0;container:wsv / inline-size;
  color:var(--wv-ink);font:inherit;font-size:13px;line-height:1.55;accent-color:var(--wv-accent);text-align:start;
  overflow-wrap:anywhere;font-variant-numeric:tabular-nums;
}
.wsv-root [hidden]{display:none!important}
.wsv-root *{box-sizing:border-box;min-width:0;scrollbar-width:thin}
.wsv-root .wsv-viewbar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;margin-bottom:2px}
.wsv-root .wsv-viewtabs{display:inline-flex;align-items:center;flex-wrap:nowrap;gap:2px;overflow-x:auto;max-width:100%;padding:3px;border:1px solid var(--wv-edge);border-radius:10px;background:color-mix(in srgb,var(--wv-muted) 10%,var(--wv-paper))}
.wsv-root .wsv-chip{font:inherit;font-size:12px;line-height:1.4;min-height:26px;padding:2px 11px;border-radius:7px;white-space:nowrap;flex:none;border-color:transparent;background:transparent;color:var(--wv-muted);font-weight:500}
.wsv-root .wsv-viewtabs .wsv-chip:enabled:hover{background:color-mix(in srgb,var(--wv-accent) 9%,var(--wv-paper));color:var(--wv-ink);border-color:transparent}
.wsv-root .wsv-chip.on,.wsv-root .wsv-viewtabs .wsv-chip[aria-pressed=true]{color:var(--wv-accent);background:color-mix(in srgb,var(--wv-accent) 15%,var(--wv-paper));border-color:transparent;font-weight:650;box-shadow:0 1px 3px color-mix(in srgb,var(--wv-accent) 16%,transparent)}
.wsv-root .wsv-viewtools{display:inline-flex;align-items:center;gap:2px;margin-left:auto;padding-left:8px;border-left:1px solid var(--wv-edge)}
.wsv-root .wsv-toolbtn{font:inherit;font-size:12px;line-height:1.4;min-height:26px;padding:2px 8px;border-radius:7px;white-space:nowrap;flex:none;border-color:transparent;background:transparent;color:var(--wv-muted)}
.wsv-root .wsv-toolbtn:enabled:hover{background:var(--wv-tint);border-color:transparent;color:var(--wv-accent)}
.wsv-root .wsv-toolbtn:disabled{opacity:.45;cursor:not-allowed;background:transparent;border-color:transparent}
.wsv-root .wsv-fold{min-height:26px;min-width:28px;padding:1px 7px;line-height:1;font-size:14px;color:var(--wv-muted)}
.wsv-root .wsv-grid{display:grid;grid-template-columns:repeat(var(--wv-columns),minmax(0,1fr));gap:12px;align-items:start}
.wsv-root .wsv-card{grid-column:span var(--wv-span);border:1px solid var(--wv-edge);border-radius:16px;background:var(--wv-paper);
 box-shadow:0 3px 14px color-mix(in srgb,var(--wv-ink) 4%,transparent);container:wsvcard / inline-size}
.wsv-root .wsv-card>header{padding:12px 16px;border-bottom:1px solid var(--wv-edge);flex-wrap:wrap;gap:6px 10px}
.wsv-root .wsv-card>header h3{font:inherit;font-weight:650;font-size:15px;line-height:1.45;margin:0;display:flex;align-items:flex-start;gap:8px;flex:1 1 auto;min-width:0}
.wsv-root .wsv-card>header h3:before{margin-top:.28em}
.wsv-root .wsv-card>header h3:before{content:'';width:4px;height:1em;border-radius:4px;background:var(--wv-accent);flex:none}
.wsv-root .wsv-pad{padding:14px}
.wsv-root .wsv-stack,.wsv-root .wsv-field{display:flex;flex-direction:column;gap:10px}
.wsv-root .wsv-field{gap:5px}
.wsv-root .wsv-inline,.wsv-root .wsv-row{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.wsv-root .wsv-row{justify-content:space-between;flex-wrap:nowrap}
.wsv-root .wsv-row>button,.wsv-root .wsv-row>small{flex-shrink:0;max-width:48%}
.wsv-root :where(button,input,textarea,select,summary){font:inherit;color:inherit;line-height:1.5;margin:0;max-width:100%}
.wsv-root :is(select,textarea,input:not([type=range])){width:100%;border:1px solid var(--wv-edge);padding:6px 9px;
  border-radius:8px;background:var(--wv-bg);caret-color:var(--wv-accent);min-height:32px}
.wsv-root textarea{display:block;resize:vertical;line-height:1.7}
.wsv-root input[type=range]{width:100%;accent-color:var(--wv-accent);cursor:pointer}
.wsv-root :is(button,summary){cursor:pointer;border-radius:8px}
.wsv-root button{border:1px solid var(--wv-edge);padding:5px 10px;line-height:1.45;background:var(--wv-paper);min-height:30px;overflow-wrap:anywhere}
.wsv-root button:is(:hover:not(:disabled),[aria-pressed=true],.wsv-primary){color:var(--wv-accent);background:var(--wv-tint);border-color:color-mix(in srgb,var(--wv-accent) 35%,var(--wv-edge))}
.wsv-root button:not(:disabled):active{transform:translateY(1px);background:color-mix(in srgb,var(--wv-accent) 14%,var(--wv-paper))}
.wsv-root button:disabled{opacity:.55;cursor:not-allowed}
.wsv-root :focus-visible,.wsv-root .wsv-card:focus{outline:2px solid var(--wv-accent);outline-offset:-2px}
.wsv-root small,.wsv-root summary{color:var(--wv-muted);font-size:12px}
.wsv-root :is([role=alert],.wsv-error,.wsv-problems summary){color:var(--wv-error)}
.wsv-root small.wsv-softnote,.wsv-root .wsv-softnote,.wsv-root .wsv-problems[data-hard-faults=false] summary{color:var(--wv-muted)}
.wsv-root [aria-invalid=true]{border-color:var(--wv-error)!important}
.wsv-root .wsv-inset{padding:10px 12px;border-radius:12px;background:var(--wv-surface);border:1px solid var(--wv-edge)}
.wsv-root summary{padding:5px 0}.wsv-root summary:hover{color:var(--wv-accent)}
.wsv-root .wsv-evidence{border-top:1px solid var(--wv-edge)}
.wsv-root .wsv-evidence .wsv-field{padding:7px 10px;border-radius:8px;background:var(--wv-bg)}
.wsv-root .wsv-change{color:var(--wv-accent);max-height:5em;overflow:auto}
.wsv-root .wsv-empty{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;color:var(--wv-muted);margin:0;padding:22px 14px;border:1px dashed color-mix(in srgb,var(--wv-accent) 32%,var(--wv-edge));border-radius:12px;background:color-mix(in srgb,var(--wv-paper) 55%,var(--wv-bg))}
.wsv-root .wsv-empty-mark{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:11px;background:var(--wv-tint);color:var(--wv-accent);flex:none}
.wsv-root .wsv-empty-mark svg{display:block;width:22px;height:22px}
.wsv-root .wsv-empty-title{font-size:13.5px;font-weight:650;color:var(--wv-ink);line-height:1.45}
.wsv-root .wsv-empty-hint{max-width:48ch;font-size:12.5px;line-height:1.6;color:var(--wv-muted);overflow-wrap:anywhere;text-wrap:balance}
.wsv-root .wsv-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px}
.wsv-root .wsv-empty-actions button{min-height:32px;padding:5px 12px}
.wsv-root .wsv-empty-actions button.wsv-primary{background:color-mix(in srgb,var(--wv-accent) 82%,var(--wv-ink));color:var(--wv-bg);border-color:transparent;font-weight:600}
.wsv-root .wsv-empty-actions button.wsv-primary:enabled:hover{background:color-mix(in srgb,var(--wv-accent) 68%,var(--wv-ink));color:var(--wv-bg)}
.wsv-root .wsv-empty-compact{padding:14px 12px;gap:4px}
.wsv-root .wsv-empty-compact .wsv-empty-mark{display:none}
.wsv-root .wsv-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,135px),1fr));gap:8px}
.wsv-root .wsv-metric{background:var(--wv-tint);border-radius:12px;display:flex;flex-direction:column;padding:11px;gap:2px}
.wsv-root .wsv-metric output{font-size:clamp(18px,5cqi,26px);letter-spacing:-.03em;font-weight:650;color:var(--wv-ink)}
.wsv-root .wsv-scroll{overflow:auto;max-height:min(62vh,640px);overscroll-behavior:contain}
.wsv-root table{width:100%;border-spacing:0;border-collapse:separate;font-size:13px;color:inherit;text-align:start}
.wsv-root :is(td,th){border:0;border-bottom:1px solid var(--wv-edge);padding:5px 8px;vertical-align:middle;text-align:start}
.wsv-root td{min-width:120px;max-width:360px}.wsv-root td:has(textarea){min-width:205px}
.wsv-root th{background:var(--wv-paper);font-weight:550;color:var(--wv-muted)}
.wsv-root thead th{position:sticky;top:0;background:var(--wv-paper);z-index:1}
.wsv-root thead th:first-child{left:0;z-index:3;width:46px;min-width:46px;max-width:46px;text-align:center;padding-inline:5px;box-shadow:inset -1px 0 0 var(--wv-edge)}
.wsv-root tbody th{position:sticky;left:0;z-index:2;width:46px;min-width:46px;max-width:46px;background:var(--wv-paper);text-align:center;padding-inline:5px;box-shadow:inset -1px 0 0 var(--wv-edge)}
.wsv-root tbody th>button{width:100%;padding-inline:2px;white-space:nowrap;font-variant-numeric:tabular-nums}
.wsv-root tr[aria-current=true]>*{background:var(--wv-tint)}
.wsv-root td :is(input:not([type=range]),select){border-color:transparent;background:transparent;min-height:28px;padding:3px 6px;border-radius:6px;text-overflow:ellipsis}
.wsv-root td :is(input:not([type=range]),select):enabled:hover{border-color:var(--wv-edge);background:var(--wv-paper)}
.wsv-root td :is(input:not([type=range]),select):enabled:focus{border-color:var(--wv-accent);background:var(--wv-paper)}
.wsv-root td :is(input:not([type=range]),select)[aria-invalid=true]{border-color:var(--wv-error)}
.wsv-root td input[inputmode=decimal]{text-align:end}
.wsv-root .wsv-row>input[type=search]{flex:0 1 248px;width:248px;background-color:var(--wv-paper);padding-inline-start:28px;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%237c89a6' stroke-width='1.6' stroke-linecap='round'><circle cx='7' cy='7' r='4.6'/><path d='m10.4 10.4 3 3'/></svg>");background-repeat:no-repeat;background-position:9px center;background-size:13px 13px}
.wsv-root td output{max-height:9em;overflow:auto;white-space:pre-wrap}
.wsv-root .wsv-board{display:flex;gap:10px;align-items:flex-start}
.wsv-root .wsv-lane{flex:1 0 min(91%,190px);background:var(--wv-bg);padding:10px;border-radius:12px}
.wsv-root .wsv-tile{display:flex;flex-direction:column;gap:7px;padding:10px;border:1px solid var(--wv-edge);background:var(--wv-paper);border-radius:10px}
.wsv-root .wsv-tile[aria-current=true]{border-color:var(--wv-accent);background:var(--wv-tint)}
.wsv-root .wsv-tile>button{display:flex;align-items:flex-start;text-align:start;flex-direction:column;background:none;border:0;padding:3px;gap:3px}
.wsv-root .wsv-plot{overflow:auto}.wsv-root .wsv-plot svg{display:block;width:100%;min-width:410px}
.wsv-root .wsv-plot [role=button]{cursor:pointer}.wsv-root .wsv-plot [role=button]:hover{stroke:currentColor}
.wsv-root .wsv-label{font-size:14px;fill:var(--wv-muted)}.wsv-root .wsv-line{stroke:var(--wv-edge);stroke-dasharray:4 3}
.wsv-root .wsv-axis{display:block;text-align:center}
.wsv-root .wsv-series{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.wsv-root .wsv-series i{width:.65em;height:.65em;border-radius:999px;flex:none}
.wsv-root .wsv-rich{white-space:pre-wrap;line-height:1.75;max-height:50vh;overflow:auto}
.wsv-root .wsv-rich :is(h4,h5,h6,p,ul){margin:.35em 0}.wsv-root .wsv-rich h4{font-size:1.4em}
.wsv-root .wsv-rich h5{font-size:1.2em}.wsv-root .wsv-rich h6{font-size:1em}
.wsv-root .wsv-rich blockquote{padding-inline-start:12px;border-inline-start:3px solid var(--wv-accent);margin:5px 0;color:var(--wv-muted)}
.wsv-root code{white-space:pre-wrap;font:12px/1.6 monospace;background:var(--wv-bg);padding:2px 4px;border-radius:5px}
.wsv-tool{--accent:var(--tool-accent,var(--wv-accent));accent-color:var(--accent)}
.wsv-tool,.wsv-tool :where(.wsv-tool-stack,.wsv-tool-panel,label){display:flex;flex-direction:column;gap:14px}
.wsv-tool .wsv-tool-grid{display:grid;grid-template-columns:repeat(var(--columns),minmax(42px,1fr));gap:12px 8px;overflow-x:auto}
.wsv-tool-grid>.wsv-tool-stack{gap:4px;text-align:center}
.wsv-tool-grid>strong{grid-column:1/-1}
.wsv-tool .wsv-tool-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wsv-tool-row>label:not(.wsv-tool-toggle){flex:1 1 130px}
.wsv-tool label{gap:6px}.wsv-tool label>span{display:flex;justify-content:space-between;gap:6px;font-weight:550}
.wsv-root .wsv-tool textarea{padding:12px 14px;line-height:1.8;font-size:14px;tab-size:4}
.wsv-root .wsv-tool-output textarea{background:var(--wv-paper)}
.wsv-root .wsv-tool :focus-visible{outline-color:var(--accent)}
.wsv-tool label.wsv-tool-toggle{flex-direction:row-reverse;align-items:center;justify-content:flex-end;gap:8px}
.wsv-root .wsv-tool-toggle input[type=checkbox]{min-height:0;width:16px;height:16px;flex:none}
.wsv-root .wsv-tool :is(input[type=range],progress){width:100%;accent-color:var(--accent)}
.wsv-tool [data-tone=accent]{--tone:var(--accent)}.wsv-tool [data-tone=positive]{--tone:#16846b}
.wsv-tool [data-tone=negative]{--tone:var(--wv-error)}.wsv-tool [data-tone=warning]{--tone:#bf7c19}
.wsv-tool [data-tone=muted]{--tone:var(--wv-muted)}
.wsv-tool h4{font:inherit;font-weight:680;font-size:1.35em;margin:0}
.wsv-tool :is(.wsv-tool-heading,.wsv-tool-text,.wsv-tool-note,.wsv-tool-metric,.wsv-tool-badge){display:flex;flex-direction:column;gap:2px;white-space:pre-wrap;
  color:color-mix(in srgb,var(--tone,var(--wv-ink)) 55%,var(--wv-ink))}
.wsv-tool :is(.wsv-tool-metric,.wsv-tool-panel,.wsv-tool-badge){
  padding:14px;border-radius:12px;background:color-mix(in srgb,var(--tone,var(--accent)) 6%,var(--wv-paper));
  border:1px solid color-mix(in srgb,var(--tone,var(--wv-edge)) 45%,var(--wv-edge))}
.wsv-tool .wsv-tool-badge{width:fit-content;max-width:100%;border-radius:20px;padding:3px 10px;font-size:12px}
.wsv-tool-metric output{font-size:1.7em;font-weight:630;line-height:1.35}
.wsv-tool button.wsv-tool-button{min-height:36px;white-space:normal;overflow-wrap:anywhere;text-wrap:balance}
.wsv-tool button.wsv-tool-button:is([data-tone],[style]){background:color-mix(in srgb,var(--tone,var(--accent)) 11%,var(--wv-paper));
  border-color:color-mix(in srgb,var(--tone,var(--accent)) 50%,var(--wv-edge));font-weight:600}
.wsv-tool button.wsv-tool-button:enabled:hover{border-color:var(--tone,var(--accent));background:color-mix(in srgb,var(--tone,var(--accent)) 18%,var(--wv-paper))}
.wsv-tool button.wsv-tool-button[data-tone=accent]:enabled{background:color-mix(in srgb,var(--accent) 78%,var(--wv-ink));color:var(--wv-bg)}
.wsv-tool button.wsv-tool-button[data-tone=accent]:enabled:hover{background:color-mix(in srgb,var(--accent) 64%,var(--wv-ink))}
.wsv-tool button.wsv-tool-button:focus-visible{outline-offset:2px}
@container wsvcard (max-width:620px){.wsv-root .wsv-board{flex-direction:column;align-items:stretch}.wsv-root .wsv-lane{flex:none}}
@container wsvcard (max-width:520px){.wsv-tool .wsv-tool-grid{gap:4px}.wsv-tool :is(.wsv-tool-panel,.wsv-tool-metric){padding:9px}
  .wsv-tool .wsv-tool-grid button{padding-inline:3px}.wsv-tool-metric output{font-size:1.3em}}
@container wsv (max-width:740px){.wsv-root .wsv-grid{display:flex;flex-direction:column;align-items:stretch}}
@container wsvcard (max-width:290px){.wsv-root .wsv-pad{padding:8px}.wsv-root .wsv-row:not(.wsv-picker){flex-wrap:wrap}.wsv-root .wsv-row>button{max-width:100%}}
.wsv-root td:has(input[inputmode=decimal]){width:108px;min-width:96px}
@media (prefers-reduced-motion: reduce){
  .wsv-root *,.wsv-root *::before,.wsv-root *::after{transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important}
  .wsv-root button:not(:disabled):active{transform:none}
}
`;
