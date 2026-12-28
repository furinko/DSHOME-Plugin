import { fieldAction, freshRowId, initialValues, inputValue, isHardIssueCode, isWritable, labelOf, outputProps, richLines, textOf } from './model.mjs';

export function createInputs(React) {
  const {createElement:h,useState} = React;
  function Rich({value,t}) {
    // A source can contain a megabyte of newlines; avoid a million child nodes.
    const [page,move] = useState(0);
    const size = 8192, count = Math.ceil(value.length/size), current = Math.max(0,Math.min(page,count-1));
    const out = [];
    let list;
    for (const {kind,tokens} of richLines(value.slice(current*size,(current+1)*size))) {
      const children = tokens.map((token,i)=>h(token.kind,{key:i},token.text));
      if (kind === 'li') {
        if (!list) { list=[]; out.push(list); }
        list.push(h('li',{key:list.length},children));
      } else { list=null; out.push(h(kind,{key:out.length},children)); }
    }
    return h('div',null,count>1 && h('div',{className:'wsv-row'},
      h('button',{type:'button',disabled:!current,onClick:()=>move(current-1)},t('上一段','Previous part')),
      h('small',null,`${current+1} / ${count}`),
      h('button',{type:'button',disabled:current+1===count,onClick:()=>move(current+1)},t('下一段','Next part'))),
      h('div',{className:'wsv-rich',key:current},out.map((part,i)=>Array.isArray(part)?h('ul',{key:i},part):part)));
  }

  function Control({field,value,raw,change,t,disabled,invalid,label,compact,required,onBlur,onKeyDown}) {
    const props = {value:raw, onChange:e=>change(e.target.value),disabled,'aria-invalid':invalid||undefined,
      'aria-label':label,'aria-required':required||undefined,title:compact&&raw?raw:undefined,onBlur,onKeyDown};
    if (field.type === 'enum' || field.type === 'boolean') {
      const values = field.type === 'boolean' ? [true,false] : field.options;
      return h('select', props,
        h('option',{value:'',disabled:!!field.transitions},t('未填写','Unset')),
        values.map(option=>h('option',{value:String(option),key:String(option),
          disabled:option!==value && field.transitions && !field.transitions.some(([a,b])=>a===value && b===option)},
          textOf(option,field,t('zh','en')))));
    }
    if (field.type === 'longtext' || field.type === 'richtext') return h('textarea',{...props,rows:compact?2:8});
    return h('input',{...props,type:field.type==='date'?'date':'text',inputMode:field.type==='number'?'decimal':undefined,
      placeholder:field.type==='number'?'—':undefined});
  }

  function Editor({ctx,row,field,compact=false,slider=false}) {
    const {table,units,t,locale,readOnly,perform,saveDraft,info,problem,view} = ctx;
    const value = row[field.key], label = labelOf(field,units);
    const [typed,setTyped] = useState(null);
    const draft = ctx.draft?.kind==='input' && ctx.draft.view===view.key && ctx.draft.field===field.key && ctx.draft.id===row._id ? ctx.draft : null;
    const locked = !!ctx.draft && !draft;
    // Keep incomplete signed/fractional input in the field, not in the data model.
    const reset = () => { setTyped(null); if (draft) saveDraft(null); };
    function change(raw) {
      try {
        const next = inputValue(field,raw,t);
        if (next !== value) perform(fieldAction(table,row,field,next),view.key);
        if (draft) saveDraft(null);
        setTyped(field.type==='number' && raw !== String(next ?? '') ? {raw,next} : null);
      } catch (e) { saveDraft({kind:'input',view:view.key,table:table.key,id:row._id,field:field.key,raw,error:e.message || t('无效内容','Invalid value')}); }
    }
    const {changed,original} = info(row,field);
    const issue = problem(row,field), writable = isWritable(table,field) && !readOnly;
    const error = draft?.error;
    const raw = draft ? draft.raw : typed && typed.next===value ? typed.raw : String(value ?? '');
    const required = field.required || field.key===table.primary;
    const hasRange = slider && field.type==='number' && Number.isFinite(field.min) && Number.isFinite(field.max) && field.max>field.min;
    return h('div',{className:'wsv-field','data-field':field.key,'data-change':changed||undefined,'data-draft':draft?true:undefined},
      !compact && h('div',{className:'wsv-row'},h('span',null,label,required?' *':''),field.formula && h('small',{title:field.formula},'ƒx')),
      writable ? h(Control,{field,value,raw,change,t,disabled:locked,invalid:!!error,label,compact,required,
        onBlur:()=>{if(!error) reset();},onKeyDown:e=>{if(e.key==='Escape' && draft){e.stopPropagation();reset();}}})
        : field.type==='richtext' && !compact && value!=null ? null : h('output',outputProps(value,field,units,locale)),
      writable && hasRange && h('div',{className:'wsv-row'},h('small',null,field.min),
        h('input',{type:'range',disabled:locked,min:field.min,max:field.max,step:field.step || 'any',value:value??field.min,
          'aria-label':`${label} · ${t('滑杆','Slider')}`,'aria-valuetext':value==null?t('未填写','Unset'):String(value),onChange:e=>change(e.target.value)}),h('small',null,field.max)),
      error && h('div',{role:'alert'},error,' ',h('button',{type:'button',onClick:reset},t('放弃输入','Discard input'))),
      issue && h('small',{className:isHardIssueCode(issue.code)?'wsv-error':'wsv-softnote'},issue.message),
      changed && h('small',{className:'wsv-change'},t('原值','Original'),': ',textOf(original,field,locale)),
      field.type==='richtext' && !compact && value!=null && h(Rich,{value,t}));
  }

  function newRecord({table,view,parent}) {
    const values = initialValues(table);
    if (view.link) {
      const {field,target} = view.link;
      if (parent?.[target]!=null && !table.fields.find(f=>f.key===field).transitions) values[field]=parent[target];
    }
    return {kind:'add',view:view.key,table:table.key,values};
  }
  const openAdd = ctx=>ctx.saveDraft(newRecord(ctx));
  function AddRecord({ctx}) {
    const {table,t,perform,units,saveDraft,view} = ctx;
    const draft = ctx.draft ?? newRecord(ctx), {values} = draft;
    const params = table.singleton && view.kind==='controls';
    const close = ()=>saveDraft(null);
    const [error,setError] = useState('');
    const fields = table.fields.filter(f=>!f.formula);
    function submit() {
      try {
        const input = Object.fromEntries(fields.map(f => [f.key,inputValue(f,String(values[f.key]??''),t)]));
        const id = freshRowId();
        perform({type:'add',table:table.key,id,values:input},view.key);
        close();
      } catch (e) { setError(e.message || t('添加失败','Could not add record')); }
    }
    return h('section',{className:params?'wsv-stack':'wsv-inset wsv-stack','data-draft':!!ctx.draft || undefined,
      'aria-label':params?view.title:t('新记录','New record')},
      !params && h('strong',null,t('新记录','New record')),
      fields.filter(f=>!f.transitions).map(f=>h('div',{className:'wsv-field',key:f.key},labelOf(f,units),f.required||f.key===table.primary?' *':'',
        h(Control,{field:f,value:values[f.key],raw:String(values[f.key]??''),disabled:ctx.readOnly,
          change:raw=>saveDraft({...draft,values:{...values,[f.key]:raw}}),label:labelOf(f,units),t,required:f.required||f.key===table.primary}))),
      error && h('span',{role:'alert'},error),
      h('div',{className:'wsv-inline'},h('button',{type:'button',onClick:submit,disabled:ctx.readOnly,className:'wsv-primary'},
        params?t('应用参数','Apply values'):t('添加记录','Add record')),
        !!ctx.draft && h('button',{type:'button',onClick:close},t('取消','Cancel'))));
  }
  return {Editor,AddRecord,openAdd};
}
