import { controls } from '../client/ui.mjs';
import { createStudioViews } from '../views/index.mjs';
import { inputValue, labelOf, recordName, textOf, translate } from '../views/model.mjs';
import { adjustable, compareInputs, updateDeltas } from './model.mjs';
import { application, persistScenario, previewData, readScenarios, reset, selectScenario } from './session.mjs';

const keyOf = s => s.normalize('NFKC').trim().toLowerCase();
function attempt(operation) {
  try { return operation(); } catch (error) { return {error:error.message}; }
}

export function createScenarios(React) {
  const {h,box,row,stack,note,btn,field,input,select,progress,Paged} = controls(React);
  const Views = createStudioViews(React);

  function Adjust({board,ui,s,patch,t}) {
    const {draft,choice = {}} = s;
    const options = board.definition.tables.filter(table => board.data[table.key]?.length && table.fields.some(f => adjustable(table,f)));
    const table = options.find(o => o.key === choice.table) ?? options[0];
    if (!table) return note(t('没有可调整的数值记录。请先在当前台添加并保存。','Add and save an editable numeric record in the workbench first.'));
    const fields = table.fields.filter(f => adjustable(table,f));
    const column = fields.find(f => f.key === choice.field) ?? fields[0];
    const rows = board.data[table.key];
    const nameOf = r => `${recordName({},table,r).slice(0,80)} · ${r._id}`;
    const search = choice.search?.toLowerCase();
    const matches = search ? rows.filter(r => nameOf(r).toLowerCase().includes(search)) : rows;
    const at = Math.max(0,matches.findIndex(r => r._id === (choice.id ?? ui?.selected?.[table.key])));
    const item = matches[at], first = Math.floor(at/100)*100;
    const key = {table:table.key,id:item?._id,field:column.key};
    const saved = draft.deltas.find(d => d.table===key.table && d.id===key.id && d.field===key.field);
    const original = item?.[column.key] ?? null;
    const value = choice.text ?? String(saved?.value ?? original ?? '');
    const change = next => patch({choice:next});
    const editing = choice.text != null;
    function setDelta() {
      try {
        const numeric = inputValue(column,value.trim(),t);
        if (numeric == null) throw Error(t('请填写假设值','Enter a trial value'));
        const deltas = updateDeltas(board,draft.deltas,{...key,value:numeric});
        patch({draft:{...draft,deltas},choice:{...key,search:choice.search},page:0});
      } catch (e) { patch({error:e.message}); }
    }
    return stack(
      row(field(t('数据表','Table'),select(table.key,options.map(o=>[o.key,o.label]),table=>change({table}),{disabled:editing})),
        field(t('调整字段','Field'),select(column.key,fields.map(f=>[f.key,labelOf(f)]),field=>change({...key,field,search:choice.search}),{disabled:editing}))),
      row(rows.length>8 && field(t('查找记录或 ID','Find record or ID'),input(choice.search,search=>change({table:table.key,field:column.key,search}),{type:'search',disabled:editing})),
        item ? field(t('记录','Record'),select(item._id,matches.slice(first,first+100).map(r=>[r._id,nameOf(r)]),id=>change({...key,id,search:choice.search}),{disabled:editing})) : note(t('未找到记录','No matching records')),
        matches.length>100 && row(btn('‹',()=>change({...key,id:matches[first-100]._id,search:choice.search}),editing || first===0,'',{'aria-label':t('上一组','Previous group')}),
          note(`${first+1}–${Math.min(first+100,matches.length)} / ${matches.length}`),
          btn('›',()=>change({...key,id:matches[first+100]._id,search:choice.search}),editing || first+100>=matches.length,'',{'aria-label':t('下一组','Next group')}))),
      item && row(field(`${t('假设值','Trial value')} · ${t('基线','Baseline')} ${original ?? '—'} ${column.unit ?? ''}`,
        input(value,text=>change({...key,text,search:choice.search}),{inputMode:'decimal',maxLength:64,onKeyDown:e=>{
          if (e.key==='Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); setDelta(); }
        }})),btn(t('试算','Recalculate'),setDelta,!value.trim(),'primary'),
        editing && btn(t('取消输入','Cancel input'),()=>change({...key,search:choice.search}))),
      draft.deltas.length>0 && box('stack',...draft.deltas.map((delta,i)=>{
        const target = board.definition.tables.find(o=>o.key===delta.table);
        const f = target.fields.find(o=>o.key===delta.field);
        const before = board.data[delta.table].find(r=>r._id===delta.id)[delta.field];
        return row(btn(`${target.label} · ${delta.id} · ${labelOf(f)}  ${before ?? '—'} → ${delta.value}`,
          ()=>change({table:delta.table,id:delta.id,field:delta.field}),editing),
          btn(t('移除','Remove'),()=>patch({draft:{...draft,deltas:draft.deltas.filter((_,index)=>i!==index)},choice:{},page:0}),editing,'plain'));
      })));
  }

  function Preview({board,s,data,ui,locale,t,patch,currentLabel}) {
    const source = s.history ?? board;
    const output = React.useMemo(()=>attempt(()=>previewData(board,s,data)),[board,data,s.draft?.deltas,s.history,s.selected,s.against,s.list]);
    const diff = React.useMemo(()=>output.error ? output : attempt(()=>compareInputs(source,output.data,output.reference,s.page*12)),[source,output,s.page]);
    if (diff.error) return h('p',{role:'alert'},diff.error);
    const format = (x,f) => x === undefined ? t('无记录','No row') : textOf(x,f,locale);
    const current = s.history ? `${t('历史基线','Saved baseline')} v${source.revision}` : currentLabel;
    const alternatives = [['original',t('原始值','Original')],['current',current],
      ...s.list.filter(item=>item.baselineRevision===source.revision).map(item=>[item.id,item.name])];
    const name = k => alternatives.find(([key])=>key===k)?.[1] ?? s.draft?.name;
    return stack(row(field(t('对比基线','Compare against'),select(s.against,alternatives.filter(([key])=>key!==s.selected),
      against=>patch({against,page:0}),{disabled:s.pending})),
      h('strong',null,`${name(s.against)} → ${name(s.selected) || t('新情景','New scenario')}`)),
    note(`${t('数值及公式变化','Value and formula changes')} · ${diff.total}  /  ${t('其中公式','Derived')} · ${diff.derived}`),
    diff.total>0 && box('grid',...diff.items.map(({table,id,field:f,unit,before,after,change})=>box('card',
      note(`${table.label} · ${id} · ${f.label} ${unit ?? ''}`),
      h('strong',null,`${format(before,f)} → ${format(after,f)}`),
      Number.isFinite(change) && note(`Δ ${change>0?'+':''}${textOf(change,null,locale)} ${unit ?? ''}`),
      f.formula && note(f.formula)))),
    diff.total>12 && row(btn(t('上一页','Previous'),()=>patch({page:s.page-1}),s.pending || !s.page),
      `${s.page+1} / ${Math.ceil(diff.total/12)}`,btn(t('下一页','Next'),()=>patch({page:s.page+1}),s.pending || (s.page+1)*12>=diff.total)),
    note(`${t('预览只读。图中虚线或空心点与“原”均指所选对比基线','Read-only preview. Dashed lines, hollow points and “Base” refer to')}: ${name(s.against)}`),
    h(Views,{key:source.revision,definition:source.definition,data:output.data,baseline:output.reference,
      ui:s.viewUi ?? (s.history ? {} : ui),onUiChange:viewUi=>{if(!s.pending)patch({viewUi});},
      locale,readOnly:true,compare:true,sources:s.against==='original'?source:undefined}));
  }

  return function Scenarios({board,data,ui,locale,state,onChange,onApply,busy=false,unsaved=false,run}) {
    const t = translate(locale);
    const s = state?.id===board.id && state.revision===board.revision ? state : {...reset(board,[]),open:false};
    const current = s.list.find(item=>item.id===s.selected);
    const patch = change => onChange({...s,error:'',confirm:'',...change});
    const locked = s.pending || busy;
    const name = t('情景试算','Scenarios');
    const runTask = async (operation,after) => {
      if (locked) return;
      patch({pending:true});
      try {
        const result = await operation();
        if (after) { patch({pending:false}); after(result); }
        else onChange(result);
      } catch (error) {
        const message = error.code==='STALE' ? t('情景或工作台已变化，请重新读取。','Scenario or workbench changed. Reload before continuing.') :
          error.code==='UNCERTAIN' ? t('未收到确认，请重新读取列表核对，不要重复保存。','No acknowledgement. Reload and check before saving again.') :
          error.publicMessage || error.message || t('情景操作失败','Scenario operation failed');
        patch({pending:false,error:message,needsCheck:['UNCERTAIN','STALE'].includes(error.code)});
      }
    };
    const load = ()=>runTask(async()=>reset(board,await readScenarios(run,board)));
    const error = s.error && h('div',{role:'alert',className:'wsc-alert'},s.error);
    if (!s.open) return row(btn(name,load,locked),s.pending && progress(name),error);
    function begin(item,copy=false) {
      const draft = item && !copy ? item : {id:crypto.randomUUID(),version:0,baselineRevision:board.revision,
        name:'',deltas:item?.deltas ?? []};
      patch({draft,dirty:true,selected:'draft',against:'current',page:0,choice:{},previous:s.selected});
    }
    const draft=s.draft, normalized = draft?.name.trim();
    const duplicate = normalized && s.list.some(o=>o.id!==draft.id && keyOf(o.name)===keyOf(normalized));
    const canAdd = s.list.length<20;
    const valid = normalized && !duplicate && draft.deltas.length && s.choice?.text==null && !s.needsCheck;
    const currentLabel = unsaved && !s.history ? t('当前值（未保存）','Current (unsaved)') : t('当前值','Current');
    const choices = [['original',t('原始值','Original')],['current',currentLabel],
      ...s.list.map(o=>[o.id,`${o.name} · v${o.baselineRevision}`])];
    return box('hero',row(h('strong',null,name),note(`v${board.revision} · ${s.list.length}/20`),box('grow'),
      !draft && btn(t('重读情景','Reload scenarios'),load,locked),
      !draft && btn(t('收起','Collapse'),()=>onChange(null),s.pending)),
    error,s.pending && progress(name),
    busy && note(t('请先处理当前台的更改或待处理请求。','Finish pending workbench edits or requests first.')),
    note(t('每个情景只保存假设值，不改项目文件。应用到当前台后仍需保存。','Each branch stores only assumptions. Applying changes stages local edits; save the workbench separately.')),
    draft ? stack(h('fieldset',{disabled:locked||s.needsCheck,style:{border:0,padding:0,margin:0,minWidth:0}},stack(
      field(t('情景名称','Scenario name'),input(draft.name,name=>patch({draft:{...draft,name}}),{maxLength:64})),
      duplicate && note(t('名称已被使用','Name already in use')),
      h(Adjust,{board,ui,s,patch,t}),s.choice?.text!=null && note(t('点击“试算”后再保存。','Recalculate before saving.')),
      btn(t('保存情景','Save scenario'),()=>runTask(()=>persistScenario(run,board,{...draft,name:normalized})),!valid,'primary'))),
      s.needsCheck && note(t('请放弃情景编辑，再重新读取情景与工作台核对。','Discard scenario edits and reload the scenarios and workbench to verify the result.')),
      row(btn(t('放弃情景编辑','Discard scenario edits'),()=>onChange(reset(board,s.list,s.previous)),s.pending))) :
      row(field(t('查看方案','View scenario'),select(s.selected,choices,key=>runTask(()=>selectScenario(run,board,s.list,key)),{disabled:locked})),
        btn(t('新建情景','New scenario'),()=>begin(),locked||!canAdd||!!s.history),
        current && !s.history && btn(t('复制试算','Duplicate'),()=>begin(current,true),locked||!canAdd),
        current && !s.history && btn(t('修改情景','Edit scenario'),()=>begin(current),locked),
        current && !s.history && btn(t('应用到当前台','Apply to workbench'),()=>patch({confirm:'apply',against:'current',page:0}),locked||!onApply,'primary'),
        current && btn(t('删除情景','Delete scenario'),()=>patch({confirm:'delete'}),locked,'danger')),
    s.history && box('flag',`${t('仅查看旧版快照，不能套用到新版','Historical snapshot only; cannot apply to another revision')} · v${s.history.revision}`),
    s.confirm && current && box('card',h('strong',null,current.name),
      s.confirm==='delete' ? t('删除此情景？','Delete this scenario?') : `${t('将以下数量的假设写入当前台本地编辑','Stage these assumptions as local edits')}: ${current.deltas.length}`,
      s.confirm==='apply' && h(Paged,{t:key=>key==='Previous'?t('上一页','Previous'):t('下一页','Next'),items:current.deltas,render:d=>{
        const table=board.definition.tables.find(o=>o.key===d.table), column=table.fields.find(o=>o.key===d.field);
        const before=board.data[d.table].find(r=>r._id===d.id)[d.field];
        return note(`${table.label} · ${d.id} · ${labelOf(column)}  ${before ?? '—'} → ${d.value}`);
      }}),
      row(btn(t('确认','Confirm'),()=>s.confirm==='delete' ? runTask(()=>persistScenario(run,board,current,true)) :
        runTask(()=>application(run,board,current),onApply),locked,'primary'),btn(t('取消','Cancel'),()=>patch({}),locked))),
    h(Preview,{board,s,data,ui,locale,t,patch,currentLabel}));
  };

}
