import { actionEnabled, selectedRow, viewRows, cellFocusAction, recordControls } from '../engine/index.mjs';
import { fieldAction, isHardIssueCode, isWritable, labelOf, lanes, mutableRows, outputProps, pages, recordName, route, textOf } from './model.mjs';
import { createInputs } from './inputs.mjs';
import { createChart } from './chart.mjs';
import { createCanvas } from '../canvas/render.mjs';
import { createTool } from './tool.mjs';

export function createCard(React) {
  const {createElement:h, useState, useEffect, useRef} = React;
  const {Editor,AddRecord,openAdd} = createInputs(React);
  const Chart = createChart(React), Canvas = createCanvas(React), Tool = createTool(React);
  const button = (label,onClick,props={})=>h('button',{type:'button',onClick,...props},label);
  const note = text=>h('small',null,text);
  const Mark = () => h('span',{className:'wsv-empty-mark','aria-hidden':'true'},
    h('svg',{viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:'1.8',strokeLinecap:'round'},
      h('path',{d:'M3 9.5c3-2.4 6-2.4 9 0s6 2.4 9 0'}),
      h('path',{d:'M3 15c3-2.4 6-2.4 9 0s6 2.4 9 0'})));
  function EmptyState({title,hint,actions=[]}) {
    return h('div',{className:'wsv-empty'},
      h(Mark,null),
      h('strong',{className:'wsv-empty-title'},title),
      hint && h('span',{className:'wsv-empty-hint'},hint),
      actions.length>0 && h('div',{className:'wsv-empty-actions'},...actions.map((action,index)=>
        button(action.label,action.onClick,{key:index,className:action.primary?'wsv-primary':'',disabled:!!action.disabled,'aria-label':action.aria}))));
  }

  function Picker({ctx}) {
    const {rows,view,selected,table,select,t} = ctx;
    const i = rows.indexOf(selected);
    if (!rows.length || (rows.length === 1 && selected)) return null;
    const start = Math.max(0,Math.min(rows.length-100,i-50));
    return h('div',{className:'wsv-row wsv-picker'},
      button('‹',()=>select(rows[i-1]),{disabled:i<=0,'aria-label':t('上一条','Previous record')}),
      h('select',{value:selected?._id ?? '','aria-label':t('当前记录','Current record'),onChange:e=>select(rows.find(r=>r._id===e.target.value))},
        !selected && h('option',{value:'',disabled:true},t('选择记录','Select a record')),
        rows.slice(start,start+100).map((r,j)=>h('option',{key:r._id,value:r._id},`${start+j+1} · ${recordName(view,table,r).slice(0,100)}`))),
      button('›',()=>select(rows[i+1]),{disabled:i>=rows.length-1,'aria-label':t('下一条','Next record')}));
  }

  function Table({ctx,items,offset}) {
    const {units,fields,selected,select,t,view,table} = ctx;
    const focus = row => {
      const action = cellFocusAction(ctx.result,view,row._id);
      if (action) ctx.dispatch(action);
    };
    return h('div',{className:'wsv-scroll',tabIndex:0,role:'region','aria-label':view.title},
      h('table',{'aria-label':view.title},
        h('thead',null,h('tr',null,h('th',{scope:'col'},'#'),fields.map(f=>h('th',{key:f.key,scope:'col',title:f.formula},
          labelOf(f,units),f.formula?' ƒx':'')))),
        h('tbody',null,items.map((row,i)=>h('tr',{key:row._id,'data-row':row._id,'aria-current':selected===row,
          onClick:e=>{ if(e.target.tagName==='TD') select(row); }},
          h('th',{scope:'row'},button(offset+i+1,()=>select(row),{'aria-label':`${t('选中','Select')} ${recordName(view,table,row)}`,'aria-pressed':selected===row})),
          fields.map(f=>h('td',{key:f.key,onFocus:()=>focus(row)},h(Editor,{ctx,field:f,row,compact:true}))))))));
  }

  function Tile({ctx,row,status}) {
    const {fields,selected,select,view,table,units,locale} = ctx;
    const label = recordName(view,table,row);
    return h('div',{className:'wsv-tile','data-row':row._id,'aria-current':row===selected},
      button(h(React.Fragment,null,h('strong',null,label),
        fields.filter(f=>f.key!==status?.key && f.key!==view.labelField).map(f=>h('small',{key:f.key},
          `${labelOf(f,units)}: ${textOf(row[f.key],f,locale).slice(0,160)}`))),()=>select(row),{'aria-pressed':selected===row}),
      status && ctx.picker && h(Editor,{ctx,field:status,row,compact:true}));
  }
  function Collection({ctx}) {
    const {rows,selected,table,view,t} = ctx;
    const [page,jump] = useState(0), size = 25;
    const {current,count,items} = pages(rows,page,size);
    const at = ctx.draft?.view===view.key && ctx.draft.kind==='input'
      ? rows.findIndex(row=>row._id===ctx.draft.id) : rows.indexOf(selected);
    useEffect(()=>{jump(Math.max(0,Math.floor(at/size)));},[selected?._id,at]);
    let content;
    if (view.kind==='table') content = h(Table,{ctx,items,offset:current*size});
    if (view.kind==='list') content = h('div',{className:'wsv-stack wsv-scroll'},items.map(row=>h(Tile,{ctx,row,key:row._id})));
    if (view.kind==='board') {
      const status = table.fields.find(f=>f.key===view.group);
      const groups = lanes(status,rows,items);
      content = h('div',{className:'wsv-board wsv-scroll',tabIndex:0,role:'region','aria-label':view.title},
        [...groups].map(([name,{items:group,total}],i)=>h('div',{className:'wsv-lane wsv-stack',key:i},
          h('div',{className:'wsv-row'},h('strong',null,name??t('未分类','Unassigned')),note(count>1?`${t('本页','Page')} ${group.length} / ${t('共','Total')} ${total}`:total)),
          group.map(row=>h(Tile,{ctx,row,status,key:row._id})))));
    }
    return h(React.Fragment,null,content,count>1 && h('div',{className:'wsv-inline'},
      button(t('上一页','Previous'),()=>jump(current-1),{disabled:!!ctx.draft || current===0}),
      note(`${current+1} / ${count} · ${t('每页','Page size')} ${size}`),
      button(t('下一页','Next'),()=>jump(current+1),{disabled:!!ctx.draft || current+1===count})));
  }

  function Metrics({ctx}) {
    const {fields,units,selected,originals,locale,problem,t} = ctx;
    const base = originals?.get(selected._id);
    return h('div',{className:'wsv-metrics'},fields.map(f=>{
      const issue = problem(selected,f);
      return h('div',{key:f.key,className:'wsv-metric','data-field':f.key},note(labelOf(f,units)),
        h('output',outputProps(selected[f.key],f,units,locale)),
        base && selected[f.key] !== base[f.key] && note(`${t('原值','Original')}: ${textOf(base[f.key],f,locale)}`),
        issue && h('span',{className:isHardIssueCode(issue.code)?'wsv-error':'wsv-softnote'},issue.message));
    }));
  }
  function Evidence({ctx}) {
    const {table,selected,info,readOnly,dispatch,locale,t,problem,units,view,sources} = ctx;
    if (!sources?.bindings?.[table.key] && !table.fields.some(f=>f.formula || info(selected,f).changed)) return null;
    return h('details',{className:'wsv-evidence'},
      h('summary',null,t('来源与计算','Sources & calculations'),' · ',recordName(view,table,selected).slice(0,100)),
      h('div',{className:'wsv-stack'},table.fields.map(field=>{
        const it=info(selected,field), issue=problem(selected,field);
        const refs=(sources?.evidence || []).filter(e=>e.table===table.key && e.field===field.key);
        return h('div',{className:'wsv-field',key:field.key},
          h('strong',null,labelOf(field,units),' · ',textOf(selected[field.key],field,locale)),
          field.formula ? h('code',null,field.formula) : it.path ? note([it.path,it.sheet,it.column,it.cell || (it.line==null?null:`${t('行','Row')} ${it.line}`),it.version].filter(Boolean).join(' · ')) :
            note(table.scan?t('参数扫描','Parameter sweep'):t('无文件绑定','No file binding')),
          it.fromFormula && note(t('原表为公式格，未执行源公式','Original formula cell; source formula not executed')),
          refs.map((e,i)=>h('small',{key:i},[e.path,e.sheet,e.cell,e.line??e.startLine,e.endLine,e.version].filter(Boolean).join(' · '))),
          it.changed && h('div',{className:'wsv-inline'},note(`${t('原值','Original')}: ${textOf(it.original,field,locale)}`),
            !readOnly && !field.transitions && isWritable(table,field) && button(t('恢复原值','Restore original'),()=>dispatch(fieldAction(table,selected,field,it.original)))),
          issue && h('span',{className:isHardIssueCode(issue.code)?'wsv-error':'wsv-softnote'},issue.message));
      })));
  }

  function Extension({ctx}) {
    const {view,definition,extensions,t} = ctx;
    if (view.extension==='tool') return h(Tool,{ctx});
    const version = definition.extensions?.find(e=>e.key===view.extension)?.version;
    const dep = view.extension==='canvas' ? {version:1,Component:Canvas} : extensions?.get(view.extension);
    if (!dep?.Component || version!==dep.version) return h('p',{role:'alert'},t('缺少受信扩展','Missing trusted extension'),` ${view.extension}@${version}`);
    const {table,fields,rows,selected,units,readOnly,dispatch,locale,canRun} = ctx;
    return h(dep.Component,{view,definition,table,fields,rows,selected,units,readOnly,dispatch,locale,canRun});
  }
  function Body({ctx}) {
    const {view,selected,fields,rows,t} = ctx;
    if (view.kind==='extension') return h(Extension,{ctx});
    if (!rows.length && view.kind!=='board') {
      return h('div',{className:'wsv-empty wsv-empty-compact'},
        h('span',{className:'wsv-empty-hint'},ctx.result.rows[view.table].length?
          t('当前筛选或关联没有匹配项','Nothing matches this filter or linked selection'):t('还没有数据','No records yet')));
    }
    if (!selected && !['chart','table','list','board'].includes(view.kind)) {
      return h('div',{className:'wsv-empty wsv-empty-compact'},h('span',{className:'wsv-empty-hint'},t('请从关联范围中选择记录','Select a matching record')));
    }
    switch (view.kind) {
      case 'board': case 'list': case 'table': return h(Collection,{ctx});
      case 'metrics': return h(Metrics,{ctx});
      case 'chart': return h(Chart,ctx);
      default: return h('div',{className:'wsv-stack','data-row':selected._id,key:selected._id},
        fields.map(field=>h(Editor,{key:field.key,ctx,field,row:selected,slider:view.kind==='controls'})));
    }
  }

  return function Card({shared,view,span}) {
    const {definition,result,t,readOnly,perform,report,locate} = shared;
    const adding = shared.draft?.kind==='add' && shared.draft.view===view.key;
    const [deleting,setDeleting] = useState(null);
    const table = definition.tables.find(f=>f.key===view.table);
    const rows = viewRows(result,view), selected = selectedRow(result,view);
    const fields = view.fields?.map(k=>table.fields.find(f=>f.key===k)) ?? table.fields;
    const units = result.units[table.key];
    const filter = result.ui.filters?.[table.key] || '';
    const actions = (view.actions || []).filter(key=>view.extension!=='canvas' || !view.config.marks.some(m=>m.action===key));
    const operations = (view.operations || []).map(key => definition.operations?.find(item => item.key === key)).filter(Boolean);
    const controls = recordControls(result,view,shared.openKeys);
    const canChangeRows = controls.rows && !shared.draft && !readOnly && mutableRows(table);
    const showInputs = (view.kind==='form' || view.kind==='controls' && table.singleton) &&
      !view.link && !result.rows[table.key].length && (adding || canChangeRows);
    const start = !rows.length && shared.emptyActionForView?.(view);
    const tableRows = result.rows[table.key] || [];
    const tableEmpty = tableRows.length === 0;
    const scan = table.scan ? shared.scanInput?.get(table.key) ?? null : null;
    const scanEmpty = Boolean(scan?.empty);
    const emptyKinds = ['table','list','board','chart','metrics','detail','form','controls'];
    const showEmpty = !showInputs && (rows.length === 0 || scanEmpty) && emptyKinds.includes(view.kind);
    const canWrite = !readOnly && !shared.draft;
    const entryKey = shared.entryByTable?.get(table.key);
    const entryView = entryKey && entryKey !== view.key ? definition.views.find(v=>v.key===entryKey) : null;
    const entryAvailable = Boolean(entryView && canWrite && shared.revealView);
    const clearFilter = () => dispatch({type:'filter',table:table.key,value:''});
    let empty = null;
    if (showEmpty) {
      if (table.scan && scanEmpty && !filter.trim() && !view.link) {
        const param = scan?.view ?? null;
        empty = { title:t('还没有结果','No results yet'),
          hint:t('这张表由参数、公式或来源扫描生成；填写上游参数或来源数据后，这里会自动出现结果。','This table is generated from parameters, formulas or a source scan. Fill in the upstream inputs or source data and results will appear here.'),
          actions:param && canWrite && shared.revealView?[{label:t('去填写参数','Go to inputs'),onClick:()=>shared.revealView(param.key),primary:true,aria:t('去填写参数','Go to inputs')+' · '+param.title}]:[] };
      } else if (tableEmpty && !table.scan) {
        if (canChangeRows) {
          const hint = view.kind==='board'
            ? t('新增第一条记录后，它会按分组出现在对应的栏里。','Add the first record and it will appear in its lane.')
            : view.kind==='chart' || view.kind==='metrics'
              ? t('录入第一条记录后，这里会按当前设置自动汇总。','Add the first record and this view will summarise it automatically.')
              : t('新增第一条记录，开始积累你的业务数据。','Add the first record to start building your data.');
          empty = { title:t('还没有数据','No records yet'), hint,
            actions:[{label:t('＋ 新增','＋ Add'),onClick:()=>openAdd(ctx),primary:true,aria:t('新增第一条记录','Add first record')}] };
        } else if (entryAvailable) {
          empty = { title:t('还没有数据','No records yet'),
            hint:t('在「'+entryView.title+'」中录入第一条记录后，这里会自动显示。','Add the first record in “'+entryView.title+'” and it will show up here.'),
            actions:[{label:t('去录入','Go to entry'),onClick:()=>shared.revealView(entryKey),primary:true,aria:t('去录入','Go to entry')+' · '+entryView.title}] };
        } else {
          empty = { title:t('还没有数据','No records yet'),
            hint:readOnly
              ? t('当前为只读视图，无法在这里录入。打开可编辑版本后再添加记录。','This view is read-only. Open an editable version to add records.')
              : t('这张工作台还没有可用于录入数据的表格或表单视图。可在「改版工作台」添加录入视图，或让制作助手补充数据。','This workbench has no table or form view for data entry yet. Add an entry view via “Modify workbench” or ask the assistant to add data.'),
            actions:[] };
        }
      } else if (filter.trim()) {
        empty = { title:t('当前筛选没有匹配项','Nothing matches this filter'),
          hint:t('当前筛选或关联没有匹配项。清除筛选可查看全部记录。','Nothing matches this filter or linked selection. Clear the filter to see all records.'),
          actions:[{label:t('清除筛选','Clear filter'),onClick:clearFilter,primary:true}] };
      } else if (view.link) {
        empty = { title:t('关联范围为空','Linked range is empty'),
          hint:t('当前所选记录在这个视图中没有匹配项，请切换或补充关联记录。','The selected record has no matching rows here. Switch or add a linked record.'),
          actions:[] };
      } else {
        empty = { title:t('当前视图没有可显示的记录','No records to show'),
          hint:t('记录可能被视图条件隐藏或筛选，调整筛选或切换记录后再试。','Records may be hidden by view conditions or filters. Adjust them and try again.'),
          actions:[] };
      }
      if (start) empty = {...empty, actions:[]};
    }
    const citations = shared.sources?.evidence?.filter(e=>e.view===view.key);
    function dispatch(action,verify) {
      try {
        const list = Array.isArray(action) ? action : [action];
        if (!list.every(a=>route(view,a,readOnly))) throw Error(t('当前视图不允许该操作','Operation not permitted here'));
        perform(action,view.key,verify); return true;
      } catch(e) { report(e.message); return false; }
    }
    const select = row => row && dispatch({type:'select',table:table.key,id:row._id});
    const canRun = (key,id)=>!shared.draft && !readOnly && !!view.actions?.includes(key) && actionEnabled(result,key,id);
    const ctx={...shared,view,table,rows,selected,fields,units,dispatch,select,canRun,picker:controls.picker,
      parent:view.link && selectedRow(result,definition.views.find(v=>v.table===view.link.table) || {table:view.link.table}),
      problem:(row,f)=>shared.problem(table,row,f),info:(row,f)=>shared.info(table,row,f),originals:shared.originals.get(table.key)};
    const collapsed = Boolean(shared.collapsedMap?.[view.key]);
    const bodyId = shared.viewBodyId?.(view.key);
    const card = useRef(null);
    useEffect(()=>{
      if (!locate || locate.view!==view.key || !card.current) return;
      card.current.focus(); card.current.scrollIntoView({block:'nearest'});
    },[locate,view.key]);
    useEffect(()=>{
      if (!shared.focusRequest || shared.focusRequest.key!==view.key || !card.current) return;
      card.current.scrollIntoView?.({block:'nearest'});
      const target = card.current.querySelector?.('[data-draft] :is(input,select,textarea,button):not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), .wsv-primary:not(:disabled)');
      target?.focus?.({preventScroll:true});
    },[shared.focusRequest?.serial,view.key]);
    return h('section',{className:'wsv-card','data-view':view.key,'aria-label':view.title,ref:card,tabIndex:-1,
      style:{'--wv-span':span}},
      h('header',{className:'wsv-row'},h('h3',null,view.title),
        h('div',{className:'wsv-inline',style:{gap:'8px'}},view.extension!=='tool' && note(`${table.label} · ${rows.length}`),
          h('button',{type:'button',className:'wsv-fold','aria-expanded':String(!collapsed),'data-view-collapse':view.key,
            'aria-controls':bodyId,
            title:collapsed?t('展开此视图','Expand view'):t('收起此视图','Collapse view'),'aria-label':(collapsed?t('展开此视图','Expand view'):t('收起此视图','Collapse view'))+' · '+view.title,
            onClick:e=>{e.stopPropagation();shared.onToggleCollapse?.(view.key);}},collapsed?'▸':'▾'))),
      h('div',{id:bodyId,className:collapsed?undefined:'wsv-stack wsv-pad',hidden:collapsed||undefined},
        !collapsed && h(React.Fragment,null,
        controls.search &&
          h('div',{className:'wsv-row'},h('input',{type:'search',value:filter,disabled:!!shared.draft,maxLength:512,placeholder:`${t('筛选','Filter')} · ${table.label}`,
            'aria-label':`${t('筛选','Filter')} ${view.title}`,onChange:e=>dispatch({type:'filter',table:table.key,value:e.target.value})}),
            filter && button(t('清除','Clear'),()=>dispatch({type:'filter',table:table.key,value:''}))),
        view.link && note(`${t('跟随','Linked to')} ${definition.tables.find(t=>t.key===view.link.table).label}`),
        !['chart','table','board','list','extension'].includes(view.kind) && h(Picker,{ctx}),
        !showInputs && (showEmpty ? h(EmptyState,empty) : h(Body,{ctx})),
        start && button(start.label,start.onClick,{'data-empty-stage-run':view.key,disabled:!!start.disabled,className:'wsv-primary'}),
        selected && actions.length>0 && h('div',{className:'wsv-inline'},actions.map(key=>{
          const a=definition.actions.find(a=>a.key===key);
          return button(a.label,()=>dispatch({type:'run',key,id:selected._id}),{key,disabled:!canRun(key,selected._id),title:a.when});
        })),
        selected && operations.length>0 && h('div',{className:'wsv-inline',role:'group','aria-label':t('AI 作业','AI operations')},
          operations.map(op=>button(op.label,()=>shared.onOperation?.(op.key,selected._id),{key:op.key,'data-operation':op.key,
            disabled:!shared.onOperation || readOnly || !!shared.draft || !!shared.busy, title:op.instruction}))),
        !!citations?.length && h('details',{className:'wsv-evidence'},
          h('summary',null,t('设计依据','Design sources')),
          citations.map((e,i)=>h('div',{key:i},[e.path,e.line,e.version].join(' · ')))),
        selected && (view.extension!=='tool' || shared.sources?.bindings?.[table.key]) && h(Evidence,{ctx}),
        adding || showInputs ? h(AddRecord,{ctx}) : canChangeRows && h('div',{className:'wsv-inline'},
          (!table.singleton || !result.rows[table.key].length) && !showEmpty && button(t('＋ 新增','＋ Add'),()=>openAdd(ctx),{className:'wsv-primary'}),
          selected && (deleting===selected._id ? h(React.Fragment,null,note(`${t('确认移除','Remove')} ${recordName(view,table,selected)}?`),
            button(t('确认删除','Delete now'),()=>{ if(dispatch({type:'remove',table:table.key,id:selected._id})) setDeleting(null); },{className:'wsv-error'}),
            button(t('取消','Cancel'),()=>setDeleting(null))) : button(t('删除选中项','Remove selected'),()=>setDeleting(selected._id))))))
        );
  };
}
