export const css = `
.whc-root{--whc-bg:var(--dsw-alias-bg-base);--whc-card:var(--dsw-alias-bg-layer-1);--whc-ink:var(--dsw-alias-label-primary);--whc-muted:var(--dsw-alias-label-secondary);--whc-line:var(--dsw-alias-border-l1);--whc-blue:var(--dsw-alias-brand-primary);--whc-tint:color-mix(in srgb,var(--whc-blue) 10%,var(--whc-card));position:relative;isolation:isolate;container-type:inline-size;height:100%;width:100%;min-height:0;min-width:0;overflow:hidden;display:flex;flex-direction:column;color:var(--whc-ink);background:var(--whc-bg);font-size:14px;line-height:1.5}
.whc-root [class^=whc-]{box-sizing:border-box;min-width:0;scrollbar-width:thin}
.whc-root [class^=whc-][hidden]{display:none!important}
.whc-root :is(.whc-hub,.whc-sheet) :is(h1,h2,h3,p){margin:0;overflow-wrap:anywhere;line-height:1.45}
.whc-root h1{font-size:21px;letter-spacing:-.04em}.whc-root :is(.whc-hub,.whc-sheet) h2{font-size:18px}.whc-root :is(.whc-hub,.whc-sheet) h3{font-size:15px}
.whc-root :is(.whc-btn,.whc-input){font:inherit;color:inherit;border:1px solid var(--whc-line);border-radius:10px;min-height:36px;padding:7px 12px;max-width:100%;background:var(--whc-card)}
.whc-root .whc-btn{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-decoration:none;transition:background .15s,border-color .15s}
.whc-root .whc-btn:is(.plain,.icon){background:transparent;border-color:transparent;color:var(--whc-muted)}
.whc-root .whc-btn.icon{padding:0;min-width:31px;min-height:31px;font-size:17px}
.whc-root .whc-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--whc-ink)}
.whc-root .whc-btn[aria-pressed=true]{background:var(--whc-tint);color:var(--whc-blue);border-color:color-mix(in srgb,var(--whc-blue) 28%,transparent);font-weight:650}
.whc-root .whc-btn.primary{appearance:none;min-height:36px;padding:6px 14px;background:var(--dsw-alias-button-primary-fill,var(--whc-blue));color:#fff;border-color:transparent;font-weight:600}
.whc-root .whc-btn.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--whc-blue));color:#fff;border-color:transparent}
.whc-root .whc-btn.danger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent)}
.whc-root .whc-btn.danger:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.whc-root .whc-btn:disabled{cursor:not-allowed;opacity:.5}.whc-root :is(.whc-btn,.whc-input,summary):focus-visible{outline:2px solid var(--whc-blue);outline-offset:2px}
.whc-root .whc-input{flex:1;min-width:110px}.whc-root textarea.whc-input{width:100%;resize:vertical;flex:none}.whc-root input[type=checkbox]{accent-color:var(--whc-blue)}
.whc-stack,.whc-canvas,.whc-prompt,.whc-list{display:flex;flex-direction:column;gap:14px}.whc-grow{flex:1}.whc-row,.whc-bar,.whc-nav,.whc-tab,.whc-tabs,.whc-module,.whc-project,.whc-status,.whc-check,.whc-cap{display:flex;align-items:center;gap:8px}
.whc-row,.whc-project,.whc-status,.whc-module{flex-wrap:wrap;overflow-wrap:anywhere}.whc-note,.whc-btn small{font-size:13px;color:var(--whc-muted)}.whc-field{display:flex;flex-direction:column;gap:5px;flex:1}.whc-project{flex:1;min-width:min(100%,205px)!important}.whc-check{cursor:pointer;padding:4px 0}
.whc-hub,.whc-work{overflow:auto;flex:1;min-height:0}.whc-canvas{width:min(100%,1190px);margin:auto;padding:clamp(16px,4cqw,48px);gap:22px}.whc-nav,.whc-tabs{overflow-x:auto;flex-wrap:nowrap;padding:3px}.whc-nav .whc-btn,.whc-tab,.whc-bar>.whc-btn{flex:none}
.whc-hero{position:relative;overflow:hidden;isolation:isolate;padding:clamp(20px,4cqw,44px);background:linear-gradient(120deg,var(--whc-tint),color-mix(in srgb,var(--whc-blue) 18%,var(--whc-card)));border-radius:23px}
.whc-hero small{color:var(--whc-blue);font-weight:600}.whc-root .whc-hero h2{font-size:clamp(22px,3.4cqw,35px);margin:0 0 12px;max-width:65%;letter-spacing:-.04em}.whc-root .whc-hero>small+h2{margin-top:6px}.whc-tide{position:absolute;right:0;bottom:0;height:100%;width:54%;color:var(--whc-blue);z-index:-1}
.whc-templates,.whc-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,235px),1fr));gap:15px}
.whc-card,.whc-prompt,.whc-source,.whc-drop{padding:14px;border:1px solid var(--whc-line);border-radius:16px;background:var(--whc-card)}.whc-card{display:flex;flex-direction:column;gap:5px}.whc-card>.whc-row{justify-content:flex-end}.whc-list .whc-card{flex-direction:row;align-items:center;padding:9px 14px}
.whc-root .whc-btn:is(.cardLink,.template){padding:0;border:none;text-align:left;align-items:stretch;flex:1;flex-direction:column;white-space:normal;overflow-wrap:anywhere}.whc-root .whc-btn.template{border:1px solid var(--whc-line);padding:15px;flex:auto}.whc-card:hover{border-color:var(--whc-blue)}
.whc-cover{display:flex;gap:6px;padding:14px;min-height:96px;background:var(--whc-tint);border-radius:12px;overflow:hidden}.whc-mini{flex:1;background:var(--whc-card);border-radius:6px;padding:8px;color:var(--whc-muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.whc-mini.editor{flex:2}.whc-mini i{display:block;height:4px;margin-top:6px;border-radius:4px;background:color-mix(in srgb,var(--whc-blue) 18%,transparent)}.whc-mini i:last-child{width:65%}
.whc-work{display:flex;flex-direction:column;overflow:hidden}.whc-bar{padding:5px 8px;border-bottom:1px solid var(--whc-line);background:var(--whc-card)}.whc-tabs{flex:1}.whc-tab{gap:0}.whc-root .whc-tab .plain{display:block;max-width:185px}.whc-desk{flex:1;min-height:0;height:100%;position:relative;overflow:auto;outline:none}
.whc-shade{position:absolute;inset:0;z-index:20;display:grid;place-items:center;padding:clamp(6px,2cqw,24px);background:color-mix(in srgb,var(--whc-ink) 18%,transparent)}
.whc-sheet{width:min(680px,100%);max-height:100%;overflow:auto;background:var(--whc-card);border:1px solid var(--whc-line);border-radius:20px;padding:0 clamp(14px,3cqw,25px) 22px;box-shadow:0 18px 64px color-mix(in srgb,var(--whc-ink) 15%,transparent);overflow-wrap:anywhere}.whc-ai{width:min(590px,100%);padding-top:18px}.whc-cap{position:sticky;top:0;z-index:2;padding:16px 0;justify-content:space-between;background:var(--whc-card)}.whc-sheet summary{cursor:pointer;padding:8px 0}
.whc-module code{width:100%;overflow-wrap:anywhere;color:var(--whc-muted)}.whc-root .whc-code{font:12px/1.5 monospace;min-height:160px;max-height:310px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}.whc-sources{display:grid;gap:9px;overflow:auto;max-height:36vh}.whc-source [draggable]{cursor:grab}.whc-drop{display:flex;gap:10px;flex-wrap:wrap;border:1px dashed var(--whc-blue);color:var(--whc-blue)}.whc-drop.over{background:var(--whc-tint)}
.whc-status{padding:8px 14px;justify-content:space-between;background:var(--whc-tint);max-height:40%;overflow:auto}.whc-status[role=alert],.whc-error{color:var(--dsw-alias-state-error-primary)}.whc-progress{position:absolute;top:0;left:0;width:100%;height:3px;z-index:25;accent-color:var(--whc-blue)}
.whc-collection{width:100%;display:grid;gap:8px}.whc-samples{display:grid;gap:6px}.whc-samples.board{grid-template-columns:repeat(auto-fit,minmax(min(100%,110px),1fr))}.whc-samples b{background:var(--whc-tint);border-radius:8px;padding:9px 12px}.whc-samples.board b{min-height:62px;border-top:2px solid var(--whc-blue)}
.whc-shade{grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr)}.whc-sheet>.whc-status{position:sticky;top:60px;z-index:1}.whc-ai>.whc-status{top:0}
.whc-titlebar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.whc-titlebar>h1{flex:none}
.whc-titlebar>.whc-btn{min-height:28px;padding:3px 8px;font-size:12px;border-radius:7px}
.whc-title-actions{margin-left:auto;display:flex;align-items:center;gap:6px;flex-wrap:nowrap}
.whc-title-actions .whc-btn{min-height:30px;padding:4px 11px;font-size:12px;border-radius:8px}
.whc-more-menu{position:relative;flex:none;display:flex;align-items:center}
.whc-more-menu>summary{box-sizing:border-box;list-style:none;display:inline-flex;align-items:center;justify-content:center;min-width:36px;width:36px;height:36px;min-height:36px;padding:0;border:1px solid var(--whc-line);border-radius:10px;background:var(--whc-card);color:var(--whc-muted);font-size:16px;line-height:1;cursor:pointer;user-select:none}
.whc-more-menu>summary::-webkit-details-marker{display:none}
.whc-more-menu>summary:hover{color:var(--whc-ink);background:var(--dsw-alias-interactive-bg-hover)}
.whc-more-menu[open]>summary{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,var(--whc-line));color:var(--dsw-alias-brand-primary);background:var(--whc-tint)}
.whc-more-pop{position:absolute;inset-inline-end:0;top:calc(100% + 6px);z-index:20;width:236px;padding:6px;display:flex;flex-direction:column;gap:2px;background:var(--dsw-alias-bg-layer-1,var(--whc-card));border:1px solid var(--whc-line);border-radius:12px;box-shadow:0 12px 32px color-mix(in srgb,var(--whc-ink) 16%,transparent)}
.whc-more-item{display:flex;flex-direction:column;gap:1px;padding:4px 6px;border-radius:8px}
.whc-more-item:hover{background:color-mix(in srgb,var(--whc-muted) 8%,transparent)}
.whc-root .whc-more-item>.whc-btn{justify-content:flex-start;text-align:left;padding:3px 2px;min-height:24px;font-size:12.5px;font-weight:550;color:var(--whc-ink);background:transparent}
.whc-more-item>small{font-size:11px;line-height:1.4;color:var(--whc-muted);padding:0 2px}
.whc-sec-title{display:flex;align-items:center;gap:8px}
.whc-count{font-size:11px;font-weight:500;color:var(--whc-muted);background:color-mix(in srgb,var(--whc-muted) 12%,transparent);border-radius:6px;padding:1px 6px;line-height:1.4}
.whc-root .whc-cards{gap:14px}
.whc-card.whc-studio-card{padding:15px 16px 12px;transition:border-color .15s,box-shadow .15s}
.whc-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);box-shadow:0 4px 16px color-mix(in srgb,var(--whc-ink) 6%,transparent)}
.whc-card-top{display:flex;align-items:center;margin-bottom:2px}
.whc-card-badge{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;background:var(--whc-tint);color:var(--dsw-alias-brand-primary);flex:none}
.whc-studio-card b{font-size:13.5px;line-height:1.4;font-weight:650;color:var(--whc-ink)}
.whc-studio-card small{font-size:12px;color:var(--whc-muted)}
.whc-card-foot{display:flex;align-items:center;gap:8px;width:100%;margin-top:6px;padding-top:9px;border-top:1px solid var(--whc-line);font-size:11.5px;line-height:1.3;color:var(--whc-muted)}
.whc-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);color:var(--dsw-alias-brand-primary);font-size:11px;font-weight:550}
.whc-open-go{margin-left:auto;color:var(--whc-muted);white-space:nowrap}
.whc-card:hover .whc-open-go{color:var(--dsw-alias-brand-primary)}
.whc-root .whc-btn.cardLink{gap:5px;height:100%}.whc-root .whc-btn.cardLink:hover{background:transparent}
.whc-root .whc-btn.whc-create-card{
  appearance:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;
  width:100%;height:100%;min-height:152px;padding:18px 16px;text-align:center;white-space:normal;
  border:1.5px dashed color-mix(in srgb,var(--whc-muted) 38%,transparent);border-radius:16px;
  background:color-mix(in srgb,var(--whc-card) 45%,transparent);color:var(--whc-muted);cursor:pointer;transition:border-color .15s,background .15s
}
.whc-create-plus{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9px;background:var(--whc-tint);color:var(--dsw-alias-brand-primary);font-size:18px;font-weight:400;line-height:1}
.whc-create-card b{font-size:13px;font-weight:600;color:var(--whc-ink)}
.whc-create-card small{font-size:11.5px;color:var(--whc-muted)}
.whc-root .whc-btn.whc-create-card:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);background:var(--whc-tint);color:var(--dsw-alias-brand-primary)}
.whc-root .whc-btn.whc-create-card:hover:not(:disabled) b{color:var(--dsw-alias-brand-primary)}
.whc-list .whc-create-card{min-height:56px;flex-direction:row;gap:10px;width:min(100%,480px);height:auto;padding:10px 14px}
@container (max-width:580px){.whc-canvas{gap:14px}.whc-canvas>.whc-row>.whc-input{flex-basis:100%}.whc-tide{opacity:.25}.whc-root .whc-hero h2{max-width:100%}.whc-bar{gap:2px;padding:4px}.whc-root .whc-bar>.whc-btn{padding-inline:4px}.whc-root .whc-tab .plain{max-width:110px}.whc-sheet{border-radius:13px}.whc-card .whc-row{flex-wrap:nowrap}.whc-root .whc-project{flex-basis:100%}}
.whc-card-foot{margin-top:auto}
.whc-card>.whc-row:last-child{margin-top:auto}
.whc-seg{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--whc-line);border-radius:10px;background:color-mix(in srgb,var(--whc-muted) 11%,var(--whc-card));flex:none}
.whc-root .whc-seg>.whc-btn{min-height:28px;padding:3px 12px;font-size:12.5px;border-radius:7px;border-color:transparent;background:transparent;color:var(--whc-muted);font-weight:500}
.whc-root .whc-seg>.whc-btn:not([aria-pressed=true]):hover{background:color-mix(in srgb,var(--whc-blue) 8%,var(--whc-card));color:var(--whc-ink);border-color:transparent}
.whc-root .whc-seg>.whc-btn[aria-pressed=true]{background:color-mix(in srgb,var(--whc-blue) 14%,var(--whc-card));color:var(--whc-blue);font-weight:650;border-color:transparent;box-shadow:0 1px 3px color-mix(in srgb,var(--whc-ink) 12%,transparent)}
`;
