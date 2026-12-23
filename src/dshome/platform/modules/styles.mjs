export const styles = `
.whm-desk {
  --whm-paper:var(--dsw-alias-bg-layer-1);--whm-bg:var(--dsw-alias-bg-base);--whm-line:var(--dsw-alias-border-l1);
  --whm-ink:var(--dsw-alias-label-primary);--whm-muted:var(--dsw-alias-label-secondary);--whm-accent:var(--dsw-alias-brand-primary);
  --whm-tint:color-mix(in srgb,var(--whm-accent) 10%,var(--whm-paper));--whm-error:var(--dsw-alias-state-error-primary);
  display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;width:100%;overflow:hidden;container:whm / inline-size;
  color:var(--whm-ink);background:linear-gradient(135deg,color-mix(in srgb,var(--whm-accent) 5%,var(--whm-bg)),var(--whm-bg));
  font:inherit;font-size:13px;line-height:1.6;text-align:start;accent-color:var(--whm-accent);
}
.whm-desk * {box-sizing:border-box;min-width:0;scrollbar-width:thin}
.whm-desk [hidden]{display:none!important}
.whm-desk :where(input,select,textarea,button){font:inherit;color:inherit;max-width:100%;border-radius:8px;box-shadow:none;margin:0}
.whm-desk :is(input:not([type=range]),textarea,select){background:var(--whm-bg);border:1px solid var(--whm-line);padding:7px 9px;width:100%;caret-color:var(--whm-accent)}
.whm-desk select option{background:var(--whm-paper);color:var(--whm-ink)}
.whm-desk textarea{display:block;resize:vertical}
.whm-desk button{cursor:pointer;border:0;background:transparent;padding:5px 9px;display:inline-flex;align-items:center;justify-content:center;gap:5px;line-height:1.5;min-height:30px;overflow-wrap:anywhere}
.whm-desk button:disabled{opacity:.42;cursor:default}
.whm-desk button:not(:disabled):hover,.whm-desk [aria-current=true],.whm-desk .whm-accent {color:var(--whm-accent);background:var(--whm-tint)}
.whm-desk :focus-visible{outline:2px solid var(--whm-accent);outline-offset:-2px}
.whm-desk small{font-size:12px;color:var(--whm-muted);font-weight:400}
.whm-desk :is(.whm-danger,[role=alert]){color:var(--whm-error);overflow-wrap:anywhere}
.whm-row,.whm-actions,.whm-bar,.whm-head,.whm-foot{display:flex;align-items:center;gap:6px}
.whm-actions,.whm-bar{flex-wrap:wrap}
.whm-row{justify-content:space-between}
.whm-row>div{flex:none}
.whm-bar{padding:9px 14px;flex:none}
.whm-desk .whm-project{max-width:45%;margin-right:auto;font-weight:500}
.whm-grid{display:flex;flex-wrap:wrap;align-content:flex-start;flex:1;min-height:0;overflow:auto;padding:0 14px 14px}
.whm-break{flex:0 0 100%;height:12px}
.whm-card{flex:1 0 0;min-width:min(184px,100%);display:flex;flex-direction:column;height:100%;min-height:350px;container:whcard / inline-size;
  border:1px solid var(--whm-line);background:var(--whm-paper);border-radius:14px;overflow:hidden;box-shadow:0 5px 18px color-mix(in srgb,var(--whm-ink) 4%,transparent)}
.whm-grid:has(.whm-break) .whm-card{height:max(410px,80%)}
.whm-card[data-drop=true]{outline:2px solid var(--whm-accent);outline-offset:-2px}
.whm-split{flex:0 0 12px;cursor:col-resize;touch-action:none;display:grid;place-items:center;align-self:stretch}
.whm-split:after{content:'';width:3px;height:32px;border-radius:3px;background:var(--dsw-alias-border-l2)}
.whm-split:hover:after{height:60px;background:var(--whm-accent)}
.whm-head{border-bottom:1px solid var(--whm-line);padding:7px 8px;gap:3px;background:color-mix(in srgb,var(--whm-bg) 40%,var(--whm-paper))}
.whm-head>span,.whm-head .whm-pin{color:var(--whm-accent)}
.whm-head strong,.whm-entry>span,.whm-entry small,.whm-cover strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.whm-head strong{flex:1;font-size:14px;margin-left:5px}
.whm-head button{padding:3px 6px;color:var(--whm-muted);font-size:15px;flex:none}
.whm-head .whm-grip{cursor:grab}
.whm-body{flex:1;min-height:0;overflow:auto}
.whm-pad,.whm-empty{padding:clamp(14px,5cqw,32px)}
.whm-list{padding:12px}
.whm-cover{padding:15px 14px 36px;position:relative;background:linear-gradient(110deg,var(--whm-tint),var(--whm-paper));border-radius:12px;margin-bottom:12px}
.whm-cover strong{display:block;font-size:18px;letter-spacing:.05em}
.whm-cover svg{position:absolute;color:var(--whm-accent);bottom:0;left:0;width:100%;height:50px}
.whm-list .whm-entry{display:flex;width:100%;padding:10px 9px;gap:10px;justify-content:start;text-align:start}
.whm-entry>span{flex:1}
.whm-entry small{max-width:36%}
.whm-avatar{width:30px;height:30px;line-height:30px;text-align:center;background:var(--whm-tint);border-radius:50%}
.whm-detail{border-top:1px solid var(--whm-line);padding:12px;display:grid;gap:7px}
.whm-list .whm-detail{margin-top:15px;padding:14px 0}
.whm-list textarea{min-height:150px}
.whm-editor{height:100%;display:flex;flex-direction:column;max-width:880px;margin:auto;padding:clamp(12px,5cqw,44px) clamp(14px,7cqw,60px) 0}
.whm-editor[data-serif=true]{--whm-type:'Songti SC','STSong','SimSun',serif}
.whm-desk .whm-editor :is(input.whm-title,textarea),.whm-desk textarea.whm-notes{border:0;background:transparent;padding:6px 3px;resize:none;font-family:var(--whm-type,inherit);line-height:2;font-size:var(--whm-font,15px);letter-spacing:.03em}
.whm-desk .whm-editor input.whm-title{font-size:clamp(21px,5cqw,30px);font-weight:600}
.whm-editor textarea{flex:1;min-height:100px}
.whm-editor :is(input,textarea):focus-visible{outline:none;box-shadow:inset 2px 0 var(--whm-tint)}
.whm-foot{border-top:1px solid var(--whm-line);padding:8px 0}
.whm-desk textarea.whm-notes{height:100%;padding:20px;line-height:30px;background:repeating-linear-gradient(transparent 0 29px,var(--whm-line) 29px 30px) 0 20px}
.whm-scale{margin:20px 0}
.whm-scale input[type=range]{width:100%;margin-top:8px}
.whm-desk .whm-scale input[type=number]{width:38%;padding:4px;text-align:end}
.whm-help,.whm-metrics>div,.whm-metric{padding:12px;border-radius:10px;background:var(--whm-tint);overflow-wrap:anywhere}
.whm-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,115px),1fr));gap:9px;margin:16px 0}
.whm-metrics strong,.whm-metric output{display:block;font-size:21px;color:var(--whm-accent);font-variant-numeric:tabular-nums}
.whm-chart{width:100%;color:var(--whm-accent)}
.whm-chart text{fill:var(--whm-muted);font-size:14px}
.whm-body table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;text-align:right}
.whm-body :is(td,th){padding:7px 9px;border-bottom:1px solid var(--whm-line)}
.whm-story{display:flex;height:100%;min-height:385px;flex-direction:column}
.whm-story .whm-actions{padding:7px}
.whm-viewport{overflow:auto;flex:1;min-height:120px;background:radial-gradient(var(--whm-line) 1px,transparent 1px) 0 0/16px 16px}
.whm-desk .whm-node{touch-action:none;position:absolute;cursor:move;width:184px;height:104px;background:var(--whm-paper);border:1px solid var(--dsw-alias-border-l2);display:grid;justify-content:stretch;padding:12px;text-align:start;user-select:none;box-shadow:0 4px 12px color-mix(in srgb,var(--whm-ink) 6%,transparent)}
.whm-node>*{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.whm-desk .whm-node[aria-current=true]{border-color:var(--whm-accent);background:var(--whm-tint)}
.whm-story .whm-row select{width:33%}
.whm-desk dialog{margin:auto;width:min(380px,94vw);max-height:85vh;border-radius:16px;color:var(--whm-ink);background:var(--dsw-alias-bg-overlay);border:1px solid var(--whm-line);padding:0;overflow:auto}
.whm-desk dialog::backdrop{background:color-mix(in srgb,var(--whm-ink) 18%,transparent)}
.whm-form,.whm-form label{display:grid;gap:12px}
.whm-form label{gap:5px}
.whm-form>button{background:var(--whm-tint)}
.whm-failure{overflow:auto;max-height:40%;padding:4px 16px}
.whm-desk dialog a{color:var(--whm-accent)}
.whm-records{display:grid;gap:12px;padding:14px}
.whm-records button[aria-pressed=true],.whm-calculated{color:var(--whm-accent);font-weight:600}
.whm-records .whm-row select{width:min(46%,240px)}
.whm-lanes{display:flex;gap:10px;overflow-x:auto;padding-bottom:10px;align-items:flex-start}
.whm-lanes section{display:grid;flex:1 0 min(90%,230px);gap:10px;background:var(--whm-bg);border-radius:13px;padding:10px;overflow-wrap:anywhere}
.whm-record{padding:12px;background:var(--whm-paper);border:1px solid var(--whm-line);border-radius:10px;overflow-wrap:anywhere}
.whm-record dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,90px),1fr));gap:8px;margin:10px 0 16px}
.whm-record dt{font-size:12px;color:var(--whm-muted)}
.whm-record dd{margin:0;font-size:15px;font-variant-numeric:tabular-nums}
@container whm (max-width:600px){.whm-bar{gap:2px;padding:6px}.whm-grid{padding:0 6px 6px}.whm-bar button{padding:4px 6px}.whm-desk .whm-project{max-width:100%}}
@container whcard (max-width:250px){.whm-head>span{display:none}.whm-head button{padding:3px}.whm-head strong{font-size:12px;margin:0}.whm-detail{padding:6px}}
`;
