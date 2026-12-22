import { createEngine, viewVisible, viewRows } from '../engine/index.mjs';
import { arrange, baselineIndex, cellInfo, draftAllows, storeDraft, tabDraft, translate } from './model.mjs';
import { createCard } from './cards.mjs';
import { css } from './style.mjs';

const issueKey = (table,id,field)=>JSON.stringify([table,id,field]);
const message = e=>String(e?.message || e);

// Normalize one immutable presentation snapshot. Do not serialize the live engine result:
// actions, visibility and selection must resolve through the same compiled definition.
export function prepare(engine,definition,data,ui) {
  const result = engine.evaluate(data,ui);
  const cards = arrange(definition).filter(({view})=>viewVisible(result,view));
  const problems = new Map(result.issues.map(i=>[issueKey(i.table,i.row,i.field),i]));
  const problem = (table,row,field)=>problems.get(issueKey(table.key,row._id,field.key));
  return {result,cards,problem};
}

export function reference(definition,baseline) {
  const index = baselineIndex(baseline);
  const originals = new Map();
  if (baseline) {
    const result = createEngine(definition).evaluate(baseline);
    for (const [key,rows] of Object.entries(result.rows)) originals.set(key,new Map(rows.map(row=>[row._id,row])));
  }
  return {originals,index};
}

export function locateIssue(engine,definition,result,issue) {
  if (!issue.table || !issue.row) return null;
  const visible = engine.evaluate(result.data,{selected:{...result.ui.selected,[issue.table]:issue.row}});
  const target = definition.views.find(view=>view.table===issue.table && viewVisible(visible,view) &&
    viewRows(visible,view).some(r=>r._id===issue.row));
  return target ? {ui:visible.ui,view:target.key,field:issue.field} : null;
}

function attempt(fn) {
  try { return fn(); } catch (e) { return {failure:message(e)}; }
}

export function createStudioViews(React) {
  const {createElement:h,useLayoutEffect,useState,useMemo,useRef} = React;
  const Card = createCard(React);
  function Notes({values,title}) {
    const messages=values?.filter(v=>typeof v==='string' && v);
    if (!messages?.length) return null;
    return h('details',{className:'wsv-inset'},h('summary',null,title,' · ',messages.length),
      h('ul',null,messages.map((text,i)=>h('li',{key:i},text))));
  }
  return function StudioViews({definition,data,ui:controlled,onUiChange,onAction,onValidityChange,locale='zh',
    busy=false,readOnly=false,baseline,compare=false,sources,extensions,draftOwner,instance}) {
    const t = translate(locale);
    const [local,saveUi] = useState(()=>tabDraft(draftOwner,instance)?.ui || {});
    const ui = controlled ?? local;
    const [error,report] = useState('');
    const [locate,setLocate] = useState(null);
    const [draft,setDraft] = useState(()=>tabDraft(draftOwner,instance));
    const root = useRef(null);
    const pending = !!draft;
    const finish = t('有未完成的输入，请先更正或取消。','Finish or cancel pending edits first.');
    function saveDraft(next) {
      storeDraft(draftOwner,instance,next && {...next,ui}); setDraft(next);
      if (!next) report('');
    }
    const engine = useMemo(()=>attempt(()=>createEngine(definition)),[definition]);
    const prepared = useMemo(()=>engine.failure ? engine : attempt(()=>prepare(engine,definition,data,ui)),[engine,definition,data,ui]);
    const {failure,result,cards,problem} = prepared;
    const original = useMemo(()=>attempt(()=>reference(definition,baseline)),[definition,baseline]);
    const valid = !failure && !pending;
    useLayoutEffect(()=>{onValidityChange?.(valid);},[valid,onValidityChange]);
    const disabled = readOnly || busy || !onAction;
    const rootProps={ref:root,className:'wsv-root','aria-busy':busy,'data-readonly':disabled};
    const styles=h('style',null,css);
    if (failure) return h('div',rootProps,styles,h('p',{role:'alert'},failure));
    function updateUi(next) { if (controlled == null) saveUi(next); onUiChange?.(next); }
    function perform(action,view) {
      if (!draftAllows(draft,action,view)) throw Error(finish);
      const write = !['select','filter'].includes(action.type);
      if (write && disabled) throw Error(t('当前只读','Read only'));
      const next = engine.applyAction(data,result.ui,action);
      if (write) onAction(action,next);
      updateUi(next.ui);
      report('');
    }
    function jump(issue) {
      try {
        const target=locateIssue(engine,definition,result,issue);
        if (!target) throw Error(t('请先调整关联记录或视图条件','Adjust the linked selection or visibility first'));
        setLocate(target); updateUi(target.ui); report('');
      } catch (e) { report(message(e)); }
    }
    const shared={definition,result,perform,locale,t,draft,saveDraft,problem,report,locate,sources,extensions,compare,readOnly:disabled,
      originals:original.originals || new Map(),
      info:(table,row,field)=>cellInfo(table,row,field,original.failure?null:baseline,sources,original.index)};
    return h('div',rootProps,styles,
      error && h('div',{className:'wsv-inset wsv-row',role:'alert'},error,h('button',{type:'button',onClick:()=>report('')},t('关闭','Dismiss'))),
      original.failure && h('p',{role:'alert'},t('原始快照不可用','Baseline unavailable'),': ',original.failure),
      pending && h('div',{className:'wsv-inset wsv-inline',role:'status'},finish,
        h('button',{type:'button',onClick:()=>root.current?.querySelector('[data-draft] :is(input,select,textarea,button):not(:disabled)')?.focus()},t('返回输入','Return to input')),
        h('button',{type:'button',onClick:()=>saveDraft(null)},t('放弃输入','Discard input'))),
      h(Notes,{values:sources?.assumptions,title:t('试算假设 · 非项目事实','Assumptions · not source facts')}),
      h(Notes,{values:sources?.warnings,title:t('待核对','Review')}),
      h(Notes,{values:sources?.checks,title:t('校验说明','Checks')}),
      result.issues.length>0 && h('details',{className:'wsv-inset wsv-problems'},
        h('summary',null,`${t('计算提示','Calculation issues')} · ${result.issues.length}`),
        h('ul',null,result.issues.map((issue,i)=>h('li',{key:i},
          `${issue.path} · ${issue.message} `,issue.row && h('button',{type:'button',disabled:pending,onClick:()=>jump(issue)},t('清除筛选并定位','Clear filters & locate')))))),
      !cards.length && h('p',{role:'status'},t('没有满足显示条件的视图','No views meet the display conditions')),
      !!Object.values(result.ui.filters || {}).some(Boolean) && h('div',{className:'wsv-inline'},
        h('small',null,t('筛选只影响视图，不改变公式统计','Filters do not change formula totals')),
        h('button',{type:'button',disabled:pending,onClick:()=>updateUi({...result.ui,filters:{}})},t('清除所有筛选','Clear all filters'))),
      h('div',{className:'wsv-grid',style:{'--wv-columns':definition.layout?.columns ?? 2}},
        cards.map(({view,span})=>h(Card,{key:view.key,shared,view,span}))));
  };
}
