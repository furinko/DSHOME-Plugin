import { failureReason } from './locale.mjs';

export function controls(React) {
  const h = React.createElement;
  const box = (kind, ...children) => h('div', { className: `wsc-${kind}` }, ...children);
  const row = (...children) => box('row', ...children);
  const stack = (...children) => box('stack', ...children);
  const note = (...children) => h('p', { className: 'wsc-note' }, ...children);
  const btn = (label, onClick, disabled = false, variant = '', options = {}) => h('button', {
    className: 'wsc-btn ' + variant, type: 'button', disabled, onClick, ...options,
  }, label);
  const field = (label, child) => h('label', { className: 'wsc-field' }, h('span', null, label), child);
  const props = (value, change, extra) => ({ className: 'wsc-input', value: value ?? '', onChange: e => change(e.target.value), ...extra });
  const input = (value, change, extra) => h('input', props(value, change, extra));
  const area = (value, change, extra) => h('textarea', props(value, change, extra));
  const select = (value, choices, change, extra) => h('select', props(value, change, extra), choices.map(([key,label]) => h('option', { value: key, key }, label)));
  const check = (label, checked, change, extra) => h('label', { className: 'wsc-check' },
    h('input', { type: 'checkbox', checked, onChange: e => change(e.target.checked), ...extra }), label);
  const heading = title => h('h2', { className: 'wsc-title' }, title);
  const summary = (title, children, open = false) => h('details', { className: 'wsc-details', open: open || undefined }, h('summary', null, title), children);
  const log = (t, events, open = false) => events.length > 0 && summary(`${t('JobLog')} · ${events.length}`,
    h('ol', { className: 'wsc-log', reversed: true }, [...events].reverse().map((e, i) => h('li', { key: events.length - i }, e.message))), open);
  const failedRun = (t, { error, code, events, replies }, previous = false, recoverable = false) => {
    const reason = failureReason(t, error);
    const tagAliases = code === 'OVER_BUDGET' ? [`[${code}]`, '[WH-A-BUDGET]'] : code === 'CAPACITY' ? [`[${code}]`, '[WH-A-CAPACITY]'] : [`[${code}]`];
    const label = code && !tagAliases.some(tag => String(reason).includes(tag)) ? `${reason} [${code}]` : reason;
    return stack(
    h('div', { role: previous ? undefined : 'alert' }, label),
    !previous && note(t(recoverable ? 'EndedRecoverable' : 'Ended')), note(t('RecordScope')),
    replies.length > 0 && summary(t('PreviousReplies'), h('ol', null, replies.map((text, i) => h('li', { className: 'wsc-text', key: i }, text))), previous),
    log(t, events, true));
  };
  const progress = text => h('progress', { className: 'wsc-progress', 'aria-label': text });
  function Paged({ t, items, render }) {
    const [index, move] = React.useState(0);
    const size = 12, total = Math.ceil(items.length / size), page = Math.min(index, total - 1);
    return stack(...items.slice(page * size, (page + 1) * size).map(render), total > 1 && row(
      btn(t('Previous'), () => move(page - 1), page === 0), `${page + 1} / ${total}`,
      btn(t('More'), () => move(page + 1), page + 1 === total)));
  }
  return { h, box, row, stack, note, btn, field, input, area, select, check, heading, summary, progress, Paged, log, failedRun };
}

export const style = `
.wsc-root{--ws-accent:var(--dsw-alias-brand-primary);--ws-paper:var(--dsw-alias-bg-layer-1);--ws-muted:var(--dsw-alias-label-secondary);--ws-line:var(--dsw-alias-border-l1);--ws-tint:color-mix(in srgb,var(--ws-accent) 8%,var(--ws-paper));--ws-danger:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);flex:1;display:flex;flex-direction:column;overflow:hidden;container:studio / inline-size;min-width:0;min-height:0;width:100%;font-size:14px;line-height:1.55}
.wsc-root [class^=wsc-]{box-sizing:border-box;min-width:0;scrollbar-width:thin;overflow-wrap:anywhere}
.wsc-root[hidden],.wsc-root [class^=wsc-][hidden]{display:none!important}
.wsc-root :is(.wsc-input,.wsc-btn){appearance:auto;max-width:100%;font:inherit;color:inherit;border:1px solid var(--ws-line);border-radius:10px;background:var(--ws-paper);padding:7px 12px;min-height:36px}
.wsc-root .wsc-input{width:100%;resize:vertical}.wsc-root select.wsc-input{white-space:nowrap;text-overflow:ellipsis}
.wsc-root .wsc-btn{appearance:none;cursor:pointer;display:inline-flex;justify-content:center;align-items:center;gap:6px;text-align:center;transition:border-color .12s,background .12s}
.wsc-root .wsc-btn.plain{color:var(--ws-muted);background:none;border-color:transparent}
.wsc-root .wsc-btn:is(.primary,[aria-pressed=true]){background:var(--ws-tint);color:var(--ws-accent);font-weight:650;border-color:color-mix(in srgb,var(--ws-accent) 28%,var(--ws-line))}
.wsc-root .wsc-btn.danger{color:var(--ws-danger)}.wsc-root .wsc-btn:not(:disabled):hover{border-color:var(--ws-accent);background:var(--dsw-alias-interactive-bg-hover)}
.wsc-root .wsc-btn:not(:disabled):active{transform:translateY(.5px);background:color-mix(in srgb,var(--ws-accent) 13%,var(--ws-paper))}
.wsc-root .wsc-btn.wsc-cta{background:var(--dsw-alias-button-primary-fill);color:#fff;border-color:transparent;font-weight:600}
.wsc-root .wsc-btn.wsc-cta:not(:disabled):hover{background:var(--dsw-alias-button-primary-hover);color:#fff;border-color:transparent}
.wsc-root .wsc-btn.wsc-cta:not(:disabled):active{background:var(--dsw-alias-button-primary-fill);transform:translateY(.5px);filter:brightness(.97)}
.wsc-root :is(.wsc-btn,.wsc-input):disabled{opacity:.52;cursor:not-allowed}
.wsc-root :is(.wsc-input,.wsc-btn,.wsc-check input,.wsc-details>summary,.wsc-more>summary,.wsc-asst-sessitem,a.wsc-btn):focus-visible{outline:2px solid var(--ws-accent);outline-offset:2px}
.wsc-stack,.wsc-panel,.wsc-card,.wsc-content,.wsc-form,.wsc-hero,.wsc-details[open]>.wsc-stack{display:flex;flex-direction:column;gap:14px}
.wsc-row,.wsc-tabs,.wsc-group,.wsc-check,.wsc-bar,.wsc-alert,.wsc-status,.wsc-confirm{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wsc-tabs{padding:5px 10px;flex:none;overflow-x:auto;flex-wrap:nowrap;border-bottom:1px solid var(--ws-line);background:var(--ws-paper)}
.wsc-panes{display:flex;flex:1;min-height:0;gap:2px;background:var(--ws-line)}.wsc-root .wsc-tabs select.wsc-input{width:140px;flex:none}.wsc-root .wsc-panel{container:studio / inline-size;background:var(--dsw-alias-bg-base)}
@container studio (max-width:820px){.wsc-panes{flex-direction:column}}
.wsc-tabs>.wsc-btn,.wsc-tabs>.wsc-group{flex:none;white-space:nowrap}.wsc-root .wsc-group{gap:0;flex-wrap:nowrap}
.wsc-root .wsc-group>.wsc-btn{display:block;max-width:185px;overflow:hidden;text-overflow:ellipsis}.wsc-root .wsc-group>.wsc-btn.plain{padding:3px 8px}
.wsc-panel,.wsc-library{flex:1;min-height:0;overflow:auto;position:relative;overscroll-behavior:contain;scroll-padding-block:64px;outline:none}
.wsc-root .wsc-panel{display:block}.wsc-library,.wsc-content{padding:clamp(12px,2cqw,28px);width:100%;margin:0 auto}
.wsc-library{max-width:1140px}.wsc-form{width:min(100%,800px);margin:0 auto;padding-block:clamp(4px,3cqw,40px)}
.wsc-hero{position:relative;overflow:hidden;isolation:isolate;padding:clamp(16px,3cqw,32px);background:linear-gradient(118deg,var(--ws-tint),color-mix(in srgb,var(--ws-accent) 4%,var(--ws-paper)) 58%,var(--ws-paper));border-radius:22px;border:1px solid var(--ws-line)}
.wsc-tide{position:absolute;right:-2%;bottom:-14%;width:52%;height:122%;color:var(--ws-accent);opacity:.16;pointer-events:none;z-index:-1}
.wsc-maker-tag{color:var(--ws-accent);font-size:13px}
.wsc-review{display:grid;gap:8px;padding:12px 14px;border-radius:12px;background:var(--ws-tint)}
.wsc-review h3,.wsc-review dl,.wsc-review dd,.wsc-review ol{margin:0}
.wsc-review h3{font-size:15px}.wsc-review dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px}
.wsc-review dt{color:var(--ws-muted)}.wsc-review dd{white-space:pre-wrap}
.wsc-review .wsc-details{padding:7px 10px;border-radius:9px}.wsc-review .wsc-details[open]>summary{margin-bottom:6px}
.wsc-review ol{padding-inline-start:22px;max-height:12rem;overflow:auto}
.wsc-review li+li{margin-top:6px}.wsc-review li strong{font-weight:550}
.wsc-root .wsc-title{font-size:clamp(18px,2.1cqw,24px);font-weight:680;line-height:1.3;letter-spacing:-.025em;margin:0}
.wsc-note,.wsc-root .wsc-code{font-size:13px;color:var(--ws-muted);margin:0;white-space:pre-wrap}.wsc-code{overflow:auto;max-height:260px;padding:10px;background:var(--dsw-alias-bg-base);border-radius:8px}
.wsc-field{display:flex;flex-direction:column;gap:5px;flex:1;min-width:min(100%,200px)!important;font-size:14px}.wsc-check{cursor:pointer;flex-wrap:nowrap;align-items:baseline}.wsc-root .wsc-check input{accent-color:var(--ws-accent);flex:none}
.wsc-card,.wsc-details{padding:14px 16px;background:var(--ws-paper);border:1px solid var(--ws-line);border-radius:14px}
.wsc-details>summary{cursor:pointer;font-weight:600}.wsc-details[open]>summary{margin-bottom:12px}
.wsc-grid,.wsc-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:12px}.wsc-cards{grid-template-columns:repeat(auto-fill,minmax(min(100%,245px),1fr))}
.wsc-root .wsc-btn.cover{padding:20px;align-items:flex-start;flex-direction:column;min-height:96px;border-radius:15px;text-align:left;background:linear-gradient(145deg,var(--ws-tint),var(--ws-paper))}
.wsc-root .wsc-item{display:flex;flex-direction:column;gap:10px}.wsc-root .wsc-item>.wsc-btn.cover{width:100%;flex:1}
.wsc-overlay{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.38)}
.wsc-dialog{width:min(100%,560px);max-height:min(90vh,720px);overflow:auto;display:flex;flex-direction:column;gap:14px;padding:20px;background:var(--ws-paper);border:1px solid var(--ws-line);border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.28)}
.wsc-dialog:focus{outline:none}.wsc-dialog .wsc-title{font-size:19px;margin:0}.wsc-dialog .wsc-row{justify-content:flex-end}
.wsc-cover small{color:var(--ws-muted)}.wsc-grow{flex:1}.wsc-bar{padding:9px 12px;background:var(--ws-paper);border-bottom:1px solid var(--ws-line)}
.wsc-alert,.wsc-status,.wsc-confirm{padding:10px 14px;background:var(--ws-tint)}.wsc-alert{color:var(--ws-danger)}.wsc-status{color:var(--ws-accent)}
.wsc-confirm{position:sticky;top:0;z-index:5;border-bottom:1px solid var(--ws-line);max-height:100%;overflow:auto}
.wsc-progress{width:100%;height:5px;accent-color:var(--ws-accent)}.wsc-stats{display:flex;flex-wrap:wrap;gap:12px 28px;color:var(--ws-muted);font-size:13px}
.wsc-log{max-height:18rem;overflow:auto;list-style-position:inside;margin:0;padding:0}.wsc-log li{padding-block:5px;border-bottom:1px solid var(--ws-line);white-space:pre-wrap}
.wsc-flag{color:var(--dsw-alias-state-warn-primary);font-size:13px}.wsc-text{white-space:pre-wrap;max-height:300px;overflow:auto}
.wsc-mainrow{display:flex;flex:1;min-height:0;min-width:0;flex-direction:row}
.wsc-maincol{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}
.wsc-desk{gap:10px}
.wsc-desk-meta{gap:8px}
.wsc-desk-hero{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;padding:8px 12px;background:var(--ws-paper);border:1px solid var(--ws-line);border-radius:12px}
.wsc-desk-titlebar{display:flex;flex:1 1 240px;align-items:center;gap:4px 8px;flex-wrap:wrap;min-width:0}
.wsc-desk-hero .wsc-title{font-size:16px;font-weight:680;letter-spacing:-.01em}
.wsc-desk-titlebar>.wsc-note{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.wsc-desk-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.wsc-desk-hero .wsc-btn{min-height:30px;padding:4px 10px;font-size:12px;border-radius:8px}
.wsc-root .wsc-btn.wsc-desk-modify{background:var(--dsw-alias-bg-layer-2,var(--ws-paper));color:var(--dsw-alias-label-primary);border-color:var(--ws-line);font-weight:550}
.wsc-root .wsc-btn.wsc-desk-modify:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--ws-accent)}
.wsc-desk-unsaved{font-size:12px}
.wsc-desk-invalid{width:fit-content;padding:4px 10px;border-radius:8px;font-size:12px;color:var(--ws-danger);background:color-mix(in srgb,var(--ws-danger) 8%,var(--ws-paper));border:1px solid color-mix(in srgb,var(--ws-danger) 24%,transparent)}
.wsc-project{min-width:0;padding:6px 12px;border:1px solid var(--ws-line);border-radius:12px;background:var(--ws-paper);overflow-wrap:anywhere;container:project / inline-size}
.wsc-project .wsc-btn{padding:4px 9px;min-height:30px;font-size:12px}
.wsc-project-name{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:46%}
.wsc-project-brief{flex:1 1 140px;color:var(--ws-muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wsc-project .wsc-details{padding:7px 10px;border-radius:8px}
@container project (max-width:520px){.wsc-project-brief{order:1;flex-basis:100%}}
.wsc-project-body,.wsc-project-activity{display:flex;flex-direction:column;gap:8px;font-size:13px;min-width:0}
.wsc-project>.wsc-project-body{padding:10px 0 6px;border-top:1px solid var(--ws-line);margin-top:5px}
.wsc-project-root{display:grid;grid-template-columns:minmax(80px,1fr) minmax(120px,3fr) auto;align-items:end;gap:6px}
.wsc-project-activity{padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-base,var(--ws-paper))}
.wsc-project :is(ol,ul){margin:4px 0;padding-inline-start:22px;max-height:14rem;overflow:auto}
.wsc-more{position:relative}
.wsc-more>summary{list-style:none;cursor:pointer;user-select:none}
.wsc-more>summary::-webkit-details-marker{display:none}
.wsc-more-menu{position:absolute;top:calc(100% + 6px);left:0;z-index:30;min-width:230px;max-width:min(360px,90vw);display:flex;flex-direction:column;gap:4px;padding:8px;background:var(--ws-paper);border:1px solid var(--ws-line);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16)}
.wsc-more-menu .wsc-btn{justify-content:flex-start;text-align:left;width:100%}
.wsc-more-danger{margin-top:4px;padding-top:6px;border-top:1px solid var(--ws-line);display:flex;flex-direction:column;gap:4px}
.wsc-details.wsc-meta-details{padding:0;border-radius:10px}
.wsc-meta-details>summary{padding:8px 12px;margin-bottom:0;font-size:12.5px;line-height:20px;font-weight:550;color:var(--dsw-alias-label-secondary,var(--ws-muted))}
.wsc-meta-details[open]>summary{margin-bottom:0;border-bottom:1px solid var(--ws-line);color:var(--dsw-alias-label-primary)}
.wsc-meta-body{padding:10px 12px 12px}
.wsc-project.wsc-project-compact{padding:2px 10px;border-radius:10px}
.wsc-project-compact>.wsc-row{gap:2px 8px;min-height:28px}
.wsc-project-compact .wsc-btn{padding:2px 6px;min-height:28px;font-size:12px}
.wsc-project-compact .wsc-note{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--ws-muted))}
.wsc-project-compact .wsc-project-brief{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--ws-muted))}
.wsc-desk-actions .wsc-more-menu{left:auto;right:0}
@container studio (max-width:570px){.wsc-content{padding:10px}.wsc-hero,.wsc-card,.wsc-details{padding:12px}.wsc-details.wsc-meta-details,.wsc-desk-hero{padding:8px 12px}.wsc-bar{gap:5px}.wsc-root .wsc-btn{padding:6px 9px}.wsc-desk-hero .wsc-btn{padding:4px 9px}.wsc-root .wsc-group>.wsc-btn{max-width:126px}.wsc-grid{grid-template-columns:1fr}.wsc-row>.wsc-field{flex-basis:100%}}
.wsc-root{box-sizing:border-box}
.wsc-root .wsc-lib-tools>input.wsc-input{width:auto;flex:1 1 220px;min-width:min(100%,150px)}
.wsc-lib-tools>.wsc-btn,.wsc-lib-tools>.wsc-seg{flex:none}
.wsc-seg{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--ws-line);border-radius:10px;background:color-mix(in srgb,var(--ws-muted) 11%,var(--ws-paper));max-width:100%}
.wsc-root .wsc-seg>.wsc-btn{border-color:transparent;background:transparent;color:var(--ws-muted);min-height:28px;padding:3px 12px;border-radius:7px;font-size:12.5px;font-weight:500}
.wsc-root .wsc-seg>.wsc-btn:not([aria-pressed=true]):hover{border-color:transparent;background:color-mix(in srgb,var(--ws-accent) 8%,var(--ws-paper));color:var(--ws-ink,var(--dsw-alias-label-primary))}
.wsc-root .wsc-seg>.wsc-btn[aria-pressed=true]{background:color-mix(in srgb,var(--ws-accent) 15%,var(--ws-paper));color:var(--ws-accent);font-weight:650;border-color:transparent;box-shadow:0 1px 3px color-mix(in srgb,var(--ws-accent) 16%,transparent)}
.wsc-root .wsc-item{gap:8px;padding:14px 16px 10px}
.wsc-root .wsc-item[data-lib-card]{transition:border-color .15s,box-shadow .15s,background .15s}
.wsc-root .wsc-item[data-lib-card]:hover{border-color:color-mix(in srgb,var(--ws-accent) 45%,var(--ws-line));box-shadow:0 4px 16px color-mix(in srgb,var(--dsw-alias-label-primary,var(--ws-ink,var(--ws-muted))) 6%,transparent)}
.wsc-root .wsc-item>.wsc-btn.cover{padding:2px;min-height:56px;border:0;border-radius:8px;background:transparent;gap:6px;width:100%;align-items:flex-start;text-align:left}
.wsc-root .wsc-item>.wsc-btn.cover:not(:disabled):hover{background:transparent;border-color:transparent}
.wsc-root .wsc-item>.wsc-btn.cover:not(:disabled):active{background:transparent;transform:none}
.wsc-root .wsc-item>.wsc-btn.cover b{font-size:14px;line-height:1.45;font-weight:650;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.wsc-root .wsc-item>.wsc-btn.cover small{font-size:12px;line-height:1.45}
.wsc-root .wsc-item>.wsc-btn.cover:hover b{color:var(--ws-accent)}
.wsc-root .wsc-item>.wsc-row:last-child{padding-top:8px;border-top:1px solid var(--ws-line);justify-content:flex-end;flex-wrap:nowrap;gap:4px}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-pill{margin-right:auto}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn{border-color:transparent;background:transparent;min-height:28px;padding:3px 9px;font-size:12px;color:var(--ws-muted)}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);border-color:transparent;color:var(--dsw-alias-label-primary,var(--ws-muted))}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn.wsc-lib-open{color:var(--ws-accent);font-weight:600;margin-left:auto}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn.wsc-lib-open:not(:disabled):hover{background:var(--ws-tint);color:var(--ws-accent)}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn.danger{color:var(--ws-danger)}
.wsc-root .wsc-item>.wsc-row:last-child>.wsc-btn.danger:not(:disabled):hover{color:var(--ws-danger);background:color-mix(in srgb,var(--ws-danger) 9%,transparent)}
.wsc-root .wsc-lib-badge{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;background:var(--ws-tint);color:var(--ws-accent);flex:none;margin-bottom:2px}
.wsc-root .wsc-lib-badge svg{display:block;width:16px;height:16px}
.wsc-root .wsc-lib-more{position:relative;display:flex;align-items:center;flex:none}
.wsc-root .wsc-lib-more>summary{list-style:none;display:inline-flex;align-items:center;justify-content:center;width:28px;min-height:28px;padding:0;border-radius:7px;color:var(--ws-muted);cursor:pointer;user-select:none}
.wsc-root .wsc-lib-more>summary::-webkit-details-marker{display:none}
.wsc-root .wsc-lib-more>summary:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wsc-root .wsc-lib-more .wsc-more-menu{left:auto;right:0;min-width:176px}
.wsc-root .wsc-lib-more .wsc-more-menu .wsc-btn{min-height:30px;padding:4px 10px;font-size:12px}
.wsc-panel-nav{gap:10px;flex-wrap:wrap}
.wsc-panel-nav>.wsc-btn:first-child{flex:none;font-weight:550}
.wsc-panel-nav>.wsc-row{gap:6px;flex-wrap:wrap}
.wsc-panel-nav>.wsc-row>.wsc-btn{min-height:30px;padding:4px 10px;font-size:12px}
.wsc-tabs>.wsc-btn[data-studio-home]{color:var(--ws-muted);font-weight:550}
.wsc-root .wsc-seg>.wsc-btn[aria-pressed=true]:disabled{opacity:1;cursor:default}
.wsc-root .wsc-newmenu-row{row-gap:6px;column-gap:10px}
.wsc-root .wsc-newmenu>.wsc-btn{white-space:nowrap;font-size:12px;min-height:30px;padding:3px 11px}
.wsc-root .wsc-project-compact{border-color:transparent;background:transparent;padding:0 4px;min-height:28px}
.wsc-root .wsc-project-compact>.wsc-row{min-height:28px;flex-wrap:nowrap}
.wsc-root .wsc-project-compact .wsc-project-brief{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wsc-root .wsc-empty-lib{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;padding:30px 20px;border:1px dashed color-mix(in srgb,var(--ws-accent) 32%,var(--ws-line));border-radius:16px;background:color-mix(in srgb,var(--ws-paper) 55%,var(--dsw-alias-bg-base,var(--ws-paper)))}
.wsc-root .wsc-empty-art{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:14px;background:var(--ws-tint);color:var(--ws-accent);flex:none}
.wsc-root .wsc-empty-art svg{display:block;width:26px;height:26px}
.wsc-root .wsc-empty-title{margin:0;font-size:16px;font-weight:660;line-height:1.4;color:var(--dsw-alias-label-primary)}
.wsc-root .wsc-empty-hint{margin:0;max-width:52ch;font-size:12.5px;line-height:1.6;color:var(--ws-muted);white-space:pre-wrap}
.wsc-root .wsc-empty-actions{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.wsc-root .wsc-empty-actions .wsc-btn{min-height:34px;padding:5px 14px;font-size:13px}
.wsc-root .wsc-empty-lib.wsc-empty-compact{padding:18px 16px;gap:6px}
.wsc-root .wsc-empty-lib.wsc-empty-compact .wsc-empty-art{display:none}
.wsc-root .wsc-empty-lib.wsc-empty-compact .wsc-empty-title{font-size:14px}
.wsc-root .wsc-pill{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:550;line-height:1.6;white-space:nowrap;background:color-mix(in srgb,var(--ws-accent) 11%,transparent);color:var(--ws-accent)}
.wsc-root .wsc-pill-muted{background:color-mix(in srgb,var(--ws-muted) 12%,transparent);color:var(--ws-muted)}
.wsc-root .wsc-task-head{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap}
.wsc-root .wsc-task-title{font-size:17px;font-weight:680;letter-spacing:-.01em;line-height:1.3;margin:0}
.wsc-root .wsc-task-rev{font-size:12px;color:var(--ws-muted);padding:1px 8px;border:1px solid var(--ws-line);border-radius:999px;white-space:nowrap;background:var(--ws-paper)}
.wsc-root .wsc-task-head-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.wsc-root .wsc-task-head-actions .wsc-btn{min-height:30px;padding:4px 10px;font-size:12px;border-radius:8px}
.wsc-root .wsc-task-hint{font-size:12.5px;color:var(--ws-muted)}
.wsc-root .wsc-task-callout{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:10px 12px;border-radius:12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 32%,var(--ws-line));background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 9%,var(--ws-paper));color:var(--dsw-alias-label-primary,var(--ws-ink,var(--ws-muted)))}
.wsc-root .wsc-task-callout .wsc-note{color:inherit;font-size:12.5px;font-weight:550}
.wsc-root .wsc-task-callout .wsc-btn{min-height:30px;padding:4px 12px;font-size:12.5px}
.wsc-root .wsc-task-status{display:inline-flex;align-items:center;gap:5px;padding:1px 9px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:1.6;white-space:nowrap;border:1px solid transparent;background:color-mix(in srgb,var(--ws-muted) 12%,var(--ws-paper));color:var(--ws-muted)}
.wsc-root .wsc-task-status[data-tone=accent]{background:var(--ws-tint);color:var(--ws-accent);border-color:color-mix(in srgb,var(--ws-accent) 30%,transparent)}
.wsc-root .wsc-task-status[data-tone=warn]{background:var(--dsw-alias-state-warn-tertiary,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 14%,var(--ws-paper)));color:var(--dsw-alias-state-warn-primary,#b45309)}
.wsc-root .wsc-task-status[data-tone=success]{background:var(--dsw-alias-state-success-tertiary,color-mix(in srgb,var(--dsw-alias-state-success-primary,#2f9e6e) 14%,var(--ws-paper)));color:var(--dsw-alias-state-success-primary,#2f9e6e)}
.wsc-root .wsc-task-status[data-tone=danger]{background:var(--dsw-alias-state-error-tertiary,color-mix(in srgb,var(--ws-danger) 12%,var(--ws-paper)));color:var(--ws-danger)}
.wsc-root .wsc-task-card{padding:12px 14px;gap:8px;border-radius:14px}
.wsc-root .wsc-task-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}
.wsc-root .wsc-task-card-title{font-size:14px;font-weight:650;line-height:1.4;overflow-wrap:anywhere}
.wsc-root .wsc-btn.wsc-task-select{flex:1 1 180px;min-width:0;min-height:0;height:auto;padding:2px 4px;border:0;border-radius:8px;background:transparent;display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:2px;text-align:left;color:inherit;font-weight:400}
.wsc-root .wsc-btn.wsc-task-select:not(:disabled):hover{background:transparent;border-color:transparent}
.wsc-root .wsc-btn.wsc-task-select:not(:disabled):hover .wsc-task-card-title{color:var(--ws-accent)}
.wsc-root .wsc-btn.wsc-task-select[aria-pressed=true]{background:transparent;border-color:transparent;color:inherit;font-weight:400}
.wsc-root .wsc-btn.wsc-task-select[aria-pressed=true] .wsc-task-select-hint{color:var(--ws-accent);font-weight:600}
.wsc-root .wsc-task-select-hint{font-size:11.5px;line-height:1.4;color:var(--ws-muted);font-weight:500}
.wsc-root .wsc-task-card .wsc-note{font-size:12.5px;line-height:1.5}
.wsc-root .wsc-task-facts{display:flex;flex-direction:column;gap:3px}
.wsc-root .wsc-task-card-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:2px;padding-top:8px;border-top:1px solid var(--ws-line)}
.wsc-root .wsc-task-card-foot .wsc-btn{min-height:30px;padding:4px 10px;font-size:12px;border-radius:8px}
.wsc-root .wsc-task-role{font-size:12px;color:var(--ws-muted);overflow-wrap:anywhere}
.wsc-root .wsc-task-detail{padding:14px 16px;gap:12px}
.wsc-root .wsc-task-detail-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wsc-root .wsc-task-detail-title{font-size:15px;font-weight:680;line-height:1.45;overflow-wrap:anywhere}
.wsc-root .wsc-task-id{margin-left:auto;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;color:var(--ws-muted);overflow-wrap:anywhere}
.wsc-root .wsc-task-goal{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-base,var(--ws-paper));border:1px solid var(--ws-line)}
.wsc-root .wsc-task-label{font-size:11.5px;font-weight:600;color:var(--ws-muted);letter-spacing:.02em}
.wsc-root .wsc-task-goal p{margin:0;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.wsc-root .wsc-task-meta{display:flex;flex-wrap:wrap;gap:6px 8px;font-size:12px;color:var(--ws-muted);overflow-wrap:anywhere}
.wsc-root .wsc-task-facts-block{display:flex;flex-direction:column;gap:4px}
.wsc-root .wsc-task-actions{display:flex;flex-wrap:wrap;gap:6px}
.wsc-root .wsc-task-section{display:flex;flex-direction:column;gap:8px}
.wsc-root .wsc-task-section-title{margin:0;font-size:12px;font-weight:650;letter-spacing:.03em;color:var(--ws-muted)}
.wsc-root .wsc-task-plan{margin:0;padding-inline-start:20px;display:flex;flex-direction:column;gap:3px;font-size:12.5px}
.wsc-root .wsc-task-run{border:1px solid var(--ws-line);border-radius:10px;padding:8px 10px;background:var(--dsw-alias-bg-base,var(--ws-paper))}
.wsc-root .wsc-task-run>summary{font-size:12.5px;font-weight:600}
.wsc-root .wsc-task-proposal{gap:10px}
.wsc-root .wsc-task-proposal-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wsc-root .wsc-task-proposal-head strong{font-size:14px;line-height:1.45}
.wsc-root .wsc-task-proposal[data-status=pending] .wsc-task-proposal-head strong{color:var(--dsw-alias-state-warn-primary,#b45309)}
.wsc-root .wsc-task-proposal[data-status=committed] .wsc-task-proposal-head strong{color:var(--dsw-alias-state-success-primary,#2f9e6e)}
.wsc-root .wsc-task-proposal[data-status=rejected] .wsc-task-proposal-head strong,.wsc-root .wsc-task-proposal[data-status=stale] .wsc-task-proposal-head strong,.wsc-root .wsc-task-proposal[data-status=withdrawn] .wsc-task-proposal-head strong{color:var(--ws-muted)}
.wsc-root .wsc-task-proposal-head .wsc-task-id{margin-left:auto}
.wsc-root .wsc-task-proposal-summary{font-size:13.5px;font-weight:600;line-height:1.5;overflow-wrap:anywhere}
.wsc-root .wsc-task-op{padding:10px 12px;gap:6px;border-radius:10px;background:var(--dsw-alias-bg-base,var(--ws-paper));border:1px solid var(--ws-line)}
.wsc-root .wsc-task-op .wsc-note{color:var(--ws-muted)}
.wsc-root .wsc-task-proposal-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.wsc-root .wsc-task-decision{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--ws-tint);border:1px solid color-mix(in srgb,var(--ws-accent) 26%,var(--ws-line));color:var(--dsw-alias-label-primary,var(--ws-ink,var(--ws-muted)))}
.wsc-root .wsc-task-decision .wsc-note{color:var(--ws-muted)}
.wsc-root .wsc-task-decision ul{margin:0;padding-inline-start:20px;display:flex;flex-direction:column;gap:3px;font-size:12.5px}
.wsc-root .wsc-task-section>.wsc-card{box-shadow:none}
@media (prefers-reduced-motion: reduce){
  .wsc-root *,.wsc-root *::before,.wsc-root *::after{transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important}
  .wsc-root .wsc-btn:not(:disabled):active{transform:none}
}
`;
