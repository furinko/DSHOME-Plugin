import { createEngine, viewVisible, viewRows, waitingForInput, recordControls } from '../engine/index.mjs';
import { arrange, authoringNotes, baselineIndex, cellInfo, draftAllows, storeDraft, tabDraft, tabTools, translate, groupCardsByTable, defaultGroupSelection, scanInputs } from './model.mjs';
import { createCard } from './cards.mjs';
import { css } from './style.mjs';

const issueKey = (table,id,field)=>JSON.stringify([table,id,field]);
const message = e=>String(e?.message || e);

function summarizeResult(definition,result) {
  const cards = arrange(definition).filter(({view})=>viewVisible(result,view));
  const waiting = waitingForInput(result);
  const problems = new Map(waiting ? [] : result.issues.map(i=>[issueKey(i.table,i.row,i.field),i]));
  const problem = (table,row,field)=>problems.get(issueKey(table.key,row._id,field.key));
  return {result,cards,problem,waiting};
}

// Normalize one immutable presentation snapshot. Do not serialize the live engine result:
// actions, visibility and selection must resolve through the same compiled definition.
export function prepare(engine,definition,data,ui) {
  return summarizeResult(definition,engine.evaluate(data,ui));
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
  const {createElement:h,useLayoutEffect,useState,useMemo,useRef,useId} = React;
  const Card = createCard(React);
  function Notes({messages,title}) {
    return h('details',{className:'wsv-inset'},h('summary',null,title,' · ',messages.length),
      h('ul',null,messages.map((text,i)=>h('li',{key:i},text))));
  }
  return function StudioViews({definition,data,ui:controlled,onUiChange,onAction,onOperation,onValidityChange,locale='zh',
    busy=false,readOnly=false,baseline,compare=false,sources,hideAuthoringNotes=false,extensions,draftOwner,instance,viewFilterKeys=null,stageFilterLabel='',emptyActionForView=null}) {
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
    const lastComputed = useRef(null);
    const [toolState] = useState(()=>tabTools(draftOwner,instance));
    const prepared = useMemo(()=>{
      if (engine.failure) return engine;
      const cached = lastComputed.current;
      if (cached && cached.engine === engine && cached.data === data && cached.ui === ui) {
        return attempt(()=>summarizeResult(definition,cached.result));
      }
      return attempt(()=>prepare(engine,definition,data,ui));
    },[engine,definition,data,ui]);
    const {failure,result,cards,problem,waiting} = prepared;
    const original = useMemo(()=>attempt(()=>reference(definition,baseline)),[definition,baseline]);
    const safeCards = failure ? [] : cards;
    const groups = useMemo(()=>groupCardsByTable(safeCards,definition),[safeCards,definition]);
    const [groupSel,setGroupSel] = useState(()=>defaultGroupSelection(safeCards));
    const [collapsedViews,setCollapsedViews] = useState({});
    const [focusRequest,setFocusRequest] = useState(null);
    const uid = 'wsv' + String(useId()).replace(/[^a-zA-Z0-9_-]/g, '');
    const gridId = uid + '-grid';
    const viewBodyId = key => uid + '-view-' + String(key).replace(/[^a-zA-Z0-9_-]/g, '');
    const valid = !failure && !pending;
    useLayoutEffect(()=>{onValidityChange?.(valid);},[valid,onValidityChange]);
    const stageFilterActive = Array.isArray(viewFilterKeys) && viewFilterKeys.length > 0;
    const prevStageFilterActive = useRef(stageFilterActive);
    useLayoutEffect(()=>{
      if (prevStageFilterActive.current && !stageFilterActive) setGroupSel('all');
      prevStageFilterActive.current = stageFilterActive;
    },[stageFilterActive]);
    const disabled = readOnly || busy || !onAction;
    const rootProps={ref:root,className:'wsv-root','aria-busy':busy,'data-readonly':disabled};
    const styles=h('style',null,css);
    if (failure) return h('div',rootProps,styles,h('p',{role:'alert'},failure));
    function updateUi(next) { if (controlled == null) saveUi(next); onUiChange?.(next); }
    function perform(action,view,verify) {
      const actions = Array.isArray(action) ? action : [action];
      if (actions.some(item=>!draftAllows(draft,item,view))) throw Error(finish);
      const write = actions.some(item=>!['select','filter'].includes(item.type));
      if (write && disabled) throw Error(t('当前只读','Read only'));
      // Publish only after every edit from the same gesture has passed.
      let next = result;
      for (const item of actions) next = engine.applyAction(next.data,next.ui,item);
      verify?.(next);
      lastComputed.current = {engine,data:next.data,ui:next.ui,result:next};
      if (write) onAction(action,next);
      updateUi(next.ui);
      report('');
    }
    function jump(issue) {
      try {
        const target=locateIssue(engine,definition,result,issue);
        if (!target) throw Error(t('请先调整关联记录或视图条件','Adjust the linked selection or visibility first'));
        setGroupSel('all'); setCollapsedViews(prev=>({...prev,[target.view]:false})); setLocate(target); updateUi(target.ui); report('');
      } catch (e) { report(message(e)); }
    }
    const activeGroup = groupSel !== 'all' && groups.some(g=>g.key === groupSel) ? groupSel : 'all';
    const visibleCards = activeGroup === 'all' ? safeCards : safeCards.filter(c=>c.view.table === activeGroup);
    const stageSet = Array.isArray(viewFilterKeys) && viewFilterKeys.length ? new Set(viewFilterKeys) : null;
    const gridCards = stageSet ? safeCards.filter(c=>stageSet.has(c.view.key)) : visibleCards;
    const entryByTable = useMemo(()=>{
      const map = new Map(), keys = new Set(safeCards.map(c=>c.view.key));
      for (const {view} of safeCards) {
        if (map.has(view.table)) continue;
        if (recordControls(result,view,keys).rows) map.set(view.table,view.key);
      }
      return map;
    },[safeCards]);
    const scanInput = useMemo(()=>scanInputs(definition,result,safeCards.map(c=>c.view)),[definition,result,safeCards]);
    const toggleGroupCollapse = (key) => setCollapsedViews(prev=>({...prev,[key]:!prev[key]}));
    const setAllCollapsed = value => {
      if (!value) { setCollapsedViews({}); return; }
      const next = {};
      for (const {view} of gridCards) next[view.key] = true;
      setCollapsedViews(next);
    };
    const revealView = key => {
      setGroupSel('all');
      setCollapsedViews(prev=>prev[key]?{...prev,[key]:false}:prev);
      setFocusRequest({key,serial:Date.now()+Math.random()});
    };
    const shared={definition,result,perform,locale,t,draft,saveDraft,problem,report,locate,sources,extensions,compare,readOnly:disabled,toolState,
      openKeys:new Set(gridCards.filter(({view})=>!collapsedViews[view.key]).map(({view})=>view.key)),
      collapsedMap:collapsedViews,onToggleCollapse:toggleGroupCollapse,
      entryByTable,scanInput,focusRequest,revealView,viewBodyId,
      onOperation,emptyActionForView,
      originals:original.originals || new Map(),
      info:(table,row,field)=>cellInfo(table,row,field,original.failure?null:baseline,sources,original.index)};
    return h('div',rootProps,styles,
      error && h('div',{className:'wsv-inset wsv-row',role:'alert'},error,h('button',{type:'button',onClick:()=>report('')},t('关闭','Dismiss'))),
      original.failure && h('p',{role:'alert'},t('原始快照不可用','Baseline unavailable'),': ',original.failure),
      pending && h('div',{className:'wsv-inset wsv-inline',role:'status'},finish,
        h('button',{type:'button',onClick:()=>root.current?.querySelector('[data-draft] :is(input,select,textarea,button):not(:disabled)')?.focus()},t('返回输入','Return to input')),
        h('button',{type:'button',onClick:()=>saveDraft(null)},t('放弃输入','Discard input'))),
      authoringNotes(sources,locale,hideAuthoringNotes).map(({key,title,messages})=>h(Notes,{key,title,messages})),
      waiting ? h('small',{role:'status'},t('录入数据后将显示计算结果。','Enter data to see calculations.')) :
      result.issues.length>0 && h('details',{className:'wsv-inset wsv-problems','data-hard-faults':result.hardFaults.length>0},
        h('summary',null,`${t('计算提示','Calculation issues')} · ${result.issues.length}`),
        h('ul',null,result.issues.map((issue,i)=>h('li',{key:i},
          `${issue.path} · ${issue.message} `,issue.row && h('button',{type:'button',disabled:pending,onClick:()=>jump(issue)},t('清除筛选并定位','Clear filters & locate')))))),
      !cards.length && h('p',{role:'status'},t('没有满足显示条件的视图','No views meet the display conditions')),
      stageSet && h('div',{className:'wsv-viewbar','data-stage-view-bar':'true'},
        h('span',{style:{fontSize:'12px',color:'var(--ws-muted)'}},`${stageFilterLabel || t('本阶段视图','Stage views')} · ${gridCards.length} ${t('个聚焦视图','focused views')}`)),
      !stageSet && groups.length > 1 && h('div',{className:'wsv-viewbar','data-view-nav':'true'},
        h('div',{className:'wsv-viewtabs',role:'group','aria-label':t('视图分组','View groups')},
          h('button',{type:'button',className:'wsv-chip'+(activeGroup==='all'?' on':''),'aria-pressed':activeGroup==='all','data-view-group':'all',onClick:()=>setGroupSel('all')},`${t('全部','All')} ${safeCards.length}`),
          ...groups.map(g=>h('button',{key:g.key,type:'button',className:'wsv-chip'+(activeGroup===g.key?' on':''),'aria-pressed':activeGroup===g.key,'data-view-group':g.key,onClick:()=>setGroupSel(g.key)},`${g.label} ${g.cards.length}`))),
        (()=>{
          const openCount = gridCards.filter(c=>!collapsedViews[c.view.key]).length;
          const hasGrid = gridCards.length>0;
          const allCollapsed = hasGrid && openCount===0;
          const allOpen = !hasGrid || openCount===gridCards.length;
          return h('div',{className:'wsv-viewtools'},
            h('button',{type:'button',className:'wsv-toolbtn',disabled:allCollapsed || !hasGrid,'aria-controls':gridId,
              title:t('收起全部视图','Collapse all views'),'aria-label':t('收起全部视图','Collapse all views'),onClick:()=>setAllCollapsed(true)},t('收起全部','Collapse all')),
            h('button',{type:'button',className:'wsv-toolbtn',disabled:allOpen,'aria-controls':gridId,
              title:t('展开全部视图','Expand all views'),'aria-label':t('展开全部视图','Expand all views'),onClick:()=>setAllCollapsed(false)},t('展开全部','Expand all')));
        })()),
      !!Object.values(result.ui.filters || {}).some(Boolean) && h('div',{className:'wsv-inline'},
        h('small',null,t('筛选只影响视图，不改变公式统计','Filters do not change formula totals')),
        h('button',{type:'button',disabled:pending,onClick:()=>updateUi({...result.ui,filters:{}})},t('清除所有筛选','Clear all filters'))),
      !gridCards.length && safeCards.length > 0 && h('p',{role:'status'},t('当前分组暂无可显示视图','No views in this group')),
      h('div',{className:'wsv-grid',id:gridId,style:{'--wv-columns':definition.layout?.columns ?? 2}},
        gridCards.map(({view,span})=>h(Card,{key:view.key,shared,view,span}))));
  };
}
