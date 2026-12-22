export const novelCss = `
.nv-desk {
  --nv-paper:var(--dsw-alias-bg-base); --nv-ink:var(--dsw-alias-label-primary);
  --nv-rule:var(--dsw-alias-border-l1); --nv-accent:var(--dsw-alias-brand-primary);
  --nv-sub:color-mix(in srgb,var(--nv-ink) 38%,var(--dsw-alias-label-secondary));
  --nv-blue:color-mix(in srgb,var(--nv-ink) 28%,var(--nv-accent));
  --nv-wash:color-mix(in srgb,var(--nv-accent) 9%,var(--nv-paper));
  --nv-side:color-mix(in srgb,var(--nv-accent) 2%,var(--dsw-alias-bg-layer-1));
  --nv-serif:'Songti SC','Noto Serif CJK SC','Source Han Serif SC','STSong','SimSun',serif;
  display:flex;flex:1 1 auto;flex-direction:column;position:relative;container:novel / inline-size;
  min-width:0;min-height:0;height:100%;width:100%;overflow:auto;overflow-wrap:anywhere;
  background:var(--nv-paper);color:var(--nv-ink);font:inherit;font-size:13px;line-height:1.6;
  font-variant-numeric:tabular-nums;-webkit-app-region:no-drag;
}
.nv-desk * {box-sizing:border-box;min-width:0}
.nv-desk :is(h1,h2,h3,p,form) {margin:0;padding:0;color:inherit}
.nv-desk :is(h1,h2,h3) {text-wrap:balance;font-weight:600;line-height:1.45}
.nv-desk h2 {font-size:15px}
.nv-desk h3 {font-size:14px}
.nv-desk :is(button,input,textarea,select) {font:inherit;color:inherit;max-width:100%;border:1px solid transparent;padding:5px 8px;border-radius:7px;line-height:1.5;min-height:32px;background:transparent}
.nv-desk button {display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;font-weight:500;touch-action:manipulation}
.nv-desk button svg {flex:none}
.nv-desk button:is(:hover,:focus-visible):not(:disabled),.nv-desk summary:hover {color:var(--nv-blue);background:var(--nv-wash)}
.nv-desk button:disabled {opacity:.62;cursor:default}
.nv-desk :is(button,summary,article,input,textarea,select):focus-visible {outline:2px solid var(--nv-blue);outline-offset:1px}
.nv-desk button.nv-primary {font-weight:600;background:var(--nv-blue);color:var(--nv-paper);padding-inline:13px}
.nv-desk button.nv-primary:is(:hover,:focus-visible):not(:disabled) {background:color-mix(in srgb,var(--nv-ink) 20%,var(--nv-blue));color:var(--nv-paper)}
.nv-desk .nv-sub {color:var(--nv-sub);font-weight:400;font-size:12px}
.nv-desk .nv-link,.nv-desk button[aria-expanded=true] {color:var(--nv-blue)}
.nv-desk :is(.nv-bar,.nv-actions,.nv-line,.nv-footer,.nv-ai,.nv-categories,.nv-scope,.nv-bookname) {display:flex;align-items:center;gap:5px}
.nv-desk :is(.nv-bar,.nv-footer,.nv-actions,.nv-categories,.nv-ai) {flex-wrap:wrap}
.nv-desk .nv-line {justify-content:space-between;gap:9px}
.nv-desk .nv-bar {flex:none;gap:3px;padding:8px 14px;border-bottom:1px solid var(--nv-rule)}
.nv-desk .nv-kind {font-size:12px;color:var(--nv-sub);border-inline-start:1px solid var(--nv-rule);padding-inline-start:15px;margin-inline-start:5px}
.nv-desk .nv-actions {margin-inline-start:auto;justify-content:flex-end}
.nv-desk .nv-skip {position:absolute;inset:5px auto auto 5px;background:var(--nv-paper);z-index:1}
.nv-desk .nv-skip:not(:focus) {clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.nv-desk .nv-feedback {flex:none;max-height:28%;overflow:auto;font-size:13px;background:var(--nv-wash);color:var(--nv-sub)}
.nv-desk .nv-feedback span:not(:empty) {display:inline-block;padding:7px 16px}
.nv-desk .nv-feedback [role=alert] {color:color-mix(in srgb,var(--nv-ink) 42%,var(--dsw-alias-state-error-primary))}
.nv-desk progress {display:block;width:100%;height:3px;accent-color:var(--nv-accent)}
.nv-desk .nv-layout {display:flex;flex:1 1 0;min-height:180px}
.nv-desk :is(.nv-shelf,.nv-notes,.nv-page) {overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;min-height:0}
.nv-desk .nv-shelf {flex:0 0 clamp(206px,20cqi,250px);background:var(--nv-side);border-inline-end:1px solid var(--nv-rule);padding:16px 14px 36px}
.nv-desk .nv-shelf>.nv-line {padding-inline:6px 0}
.nv-desk button.nv-jacket {display:flex;flex-direction:column;gap:14px;width:100%;padding:12px 4px;margin:7px auto 12px}
.nv-desk .nv-cover {position:relative;width:clamp(114px,12.8cqi,144px);box-shadow:0 2px 3px #172e5826,0 7px 16px #172e5821;border-radius:2px 5px 5px 2px;overflow:hidden}
.nv-desk .nv-cover svg {display:block;width:100%;height:auto}
.nv-desk .nv-cover span {position:absolute;writing-mode:vertical-rl;right:12%;top:8%;font:600 clamp(14px,1.4cqi,17px)/1.2 var(--nv-serif);letter-spacing:.13em;color:#fff6e5}
.nv-desk .nv-bookname {font-weight:600;font-size:15px;justify-content:center}
.nv-desk .nv-section {border-top:1px solid var(--nv-rule);padding-top:14px;margin-bottom:7px}
.nv-desk summary {cursor:pointer;min-height:32px;padding:6px;border-radius:6px;font-weight:500;color:var(--nv-sub)}
.nv-desk button.nv-chapter {display:grid;grid-template-columns:auto 1fr;width:100%;align-items:baseline;text-align:start;gap:12px;padding:10px;margin-block:2px;content-visibility:auto;contain-intrinsic-block-size:auto 42px}
.nv-desk button[aria-current] {background:var(--nv-wash);color:var(--nv-blue);font-weight:600;box-shadow:inset 3px 0 var(--nv-accent)}
.nv-desk button[aria-current] .nv-sub {color:inherit}
.nv-desk .nv-center {flex:1 1 0;display:flex;flex-direction:column;min-height:0}
.nv-desk .nv-center[hidden] {display:none}
.nv-desk .nv-page {flex:1 1 0;user-select:text;cursor:text;padding:clamp(26px,3.3cqi,54px) clamp(20px,4.5cqi,66px) 26px}
.nv-desk article.nv-page:focus-visible {outline-offset:-3px}
.nv-desk .nv-sheet {margin-inline:auto;max-width:36em;font:400 clamp(18px,1.66cqi,20px)/1.97 var(--nv-serif);letter-spacing:.025em;line-break:strict}
.nv-desk .nv-folio {display:flex;align-items:center;justify-content:center;gap:14px;font-size:14px;font-weight:600;letter-spacing:.15em;color:var(--nv-blue)}
.nv-desk .nv-folio:before,.nv-desk .nv-folio:after {content:'';width:34px;height:1px;background:color-mix(in srgb,var(--nv-blue) 38%,transparent)}
.nv-desk .nv-sheet h1 {font:600 clamp(26px,2.7cqi,34px)/1.5 var(--nv-serif);text-align:center;letter-spacing:.08em;margin:6px 0 1em}
.nv-desk .nv-sheet p {font:inherit;letter-spacing:inherit;text-indent:2em;white-space:pre-wrap;margin:0 0 .78em}
.nv-desk .nv-end {text-align:center;margin-block:2em;font:13px system-ui;color:var(--nv-blue)}
.nv-desk .nv-footer {border-top:1px solid var(--nv-rule);flex:none;padding:6px 15px;gap:10px;color:var(--nv-sub)}
.nv-desk .nv-ai {margin-inline-start:auto;color:var(--nv-blue);gap:4px}
.nv-desk .nv-empty {display:grid;align-content:center;justify-items:center;flex:1;gap:24px;text-align:center;padding:15px}
.nv-desk .nv-empty h1 {font:600 26px var(--nv-serif)}
.nv-desk .nv-notes {flex:0 0 clamp(270px,25cqi,314px);padding:20px 18px 36px;border-inline-start:1px solid var(--nv-rule);background:var(--nv-side)}
.nv-desk .nv-categories {gap:0;justify-content:space-between;margin:16px 0 10px;border-bottom:1px solid var(--nv-rule)}
.nv-desk .nv-categories button {padding:7px 5px 10px;border-radius:0;border-bottom-width:2px;color:var(--nv-sub)}
.nv-desk .nv-categories button[aria-pressed=true] {border-bottom-color:var(--nv-accent);font-weight:600;color:var(--nv-blue)}
.nv-desk .nv-scope {justify-content:flex-start;gap:0;margin-bottom:6px}
.nv-desk .nv-scope button {padding-block:3px;min-height:28px;font-size:12px;color:var(--nv-sub)}
.nv-desk .nv-scope button[aria-pressed=true] {background:var(--nv-wash);color:var(--nv-blue);font-weight:600}
.nv-desk .nv-entry {padding:15px 1px;border-bottom:1px solid var(--nv-rule);content-visibility:auto;contain-intrinsic-block-size:auto 100px;user-select:text}
.nv-desk .nv-entry h3 {margin-inline-end:auto;display:flex;align-items:center;gap:9px}
.nv-desk .nv-entry h3:before {content:'';width:3px;height:.9em;border-radius:2px;flex:none;background:var(--nv-accent)}
.nv-desk .nv-entry p {line-height:1.85;white-space:pre-wrap;color:var(--nv-sub);margin-top:6px}
.nv-desk .nv-relation {display:flex;gap:8px;margin-top:9px;color:var(--nv-blue);font-size:13px}
.nv-desk dialog {margin:auto;width:min(490px,94vw);max-height:88dvh;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;background:var(--nv-paper);color:var(--nv-ink);border:1px solid var(--nv-rule);border-radius:15px;padding:20px}
.nv-desk dialog::backdrop {background:color-mix(in srgb,var(--nv-ink) 28%,transparent)}
.nv-desk dialog>.nv-line {margin-bottom:12px}
.nv-desk dialog form {display:grid;gap:13px}
.nv-desk button.nv-option {display:grid;justify-content:stretch;width:100%;text-align:start;padding:12px;margin:4px 0;border-bottom:1px solid var(--nv-rule)}
.nv-desk .nv-hash {font-size:12px;user-select:text;overflow-wrap:anywhere;color:var(--nv-sub)}
.nv-desk label {display:grid;gap:5px;color:var(--nv-sub)}
.nv-desk :is(input,select,textarea) {display:block;width:100%;font:inherit;padding:8px 9px;background:var(--nv-paper);color:var(--nv-ink);border-color:color-mix(in srgb,var(--nv-sub) 75%,var(--nv-rule));max-height:none}
.nv-desk textarea {resize:vertical;line-height:1.75}
.nv-desk .nv-fields {display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:12px}
.nv-desk .nv-editor {display:flex;flex-direction:column;flex:1 1 0;gap:10px;width:min(100%,820px);margin-inline:auto;min-height:0;padding:16px clamp(12px,3cqi,36px) 8px;overflow:auto}
.nv-desk .nv-editor>label {display:flex;flex-direction:column;flex:1 1 0;min-height:125px}
.nv-desk .nv-editor textarea {flex:1 1 0;font:400 19px/1.9 var(--nv-serif);padding:12px 16px;resize:none;letter-spacing:.025em;min-height:80px;max-height:none}
@container novel (max-width:714px) {
  .nv-desk :is(.nv-shelf,.nv-notes) {flex:1 1 0;padding-inline:clamp(16px,6cqi,45px);border:0}
  .nv-desk .nv-bar {padding:6px 8px}
  .nv-desk .nv-bar button {padding-inline:6px}
  .nv-desk .nv-footer {padding:5px 10px;gap:5px}
  .nv-desk .nv-sheet {line-height:1.9}
}
@container novel (max-width:470px) {
  .nv-desk .nv-bar .nv-actions {width:100%;justify-content:flex-end}
  .nv-desk .nv-bar .nv-actions>:first-child {margin-right:auto}
  .nv-desk .nv-kind {margin-inline-start:auto;border:0;padding-inline:6px}
  .nv-desk .nv-editor textarea {padding:8px;font-size:17px}
}
@media (pointer:coarse) {.nv-desk button {min-height:38px}.nv-desk :is(input,textarea,select) {font-size:16px}}
@media (forced-colors:active) {
  .nv-desk :is(button[aria-current],button[aria-pressed=true],button[aria-expanded=true]) {border:2px solid Highlight;text-decoration:underline}
  .nv-desk :is(button,input,select,textarea) {border-color:ButtonText}
}
`;
