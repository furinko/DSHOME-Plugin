import { toolFrame, toolGesture, checkToolViews, isDisplay } from '../engine/index.mjs';
import { freshRowId, textOf, inputValue } from './model.mjs';

export function createTool(React) {
  const {createElement:h, useState} = React;
  return function Tool({ctx}) {
    const {result,view,readOnly,t,dispatch,toolState,locale} = ctx;
    const state = toolState.get(view.key);
    const [typed, setTyped] = useState(null);
    const [error, report] = useState('');
    const [, refresh] = useState(0);
    const disabled = readOnly || !!ctx.draft;

    function update(next) {
      toolState.set(view.key,next);
      refresh(n=>n+1);
      setTyped(null);
      report('');
    }
    let frame;
    try { frame = toolFrame(result,view.key,state); }
    catch (e) {
      return h('div',{role:'alert'},e.message,
        state && h('button',{type:'button',onClick:()=>update(undefined)},t('重置临时输入','Reset local inputs')));
    }

    function send(event,raw) {
      try {
        if (raw !== undefined) event.value = inputValue(frame.controls.get(event.key),raw,t);
        const change = toolGesture(frame,event,freshRowId);
        const {actions} = change;
        function verify(next) {
          const fault = next.hardFaults[0];
          if (fault) throw Error(fault.table+'.'+fault.field+' ['+fault.code+']');
          checkToolViews(next,ctx.definition.views,new Map(toolState).set(view.key,change.state));
        }
        if (actions.length) {
          if (!dispatch(actions.length===1 ? actions[0] : actions,verify)) return;
        } else toolFrame(result,view.key,change.state);
        update(change.state);
        if (raw !== undefined && raw !== String(event.value ?? '')) setTyped({key:event.key,raw});
      } catch (e) {
        if (raw !== undefined || typeof event.value === 'string') setTyped({key:event.key,raw:raw ?? event.value,invalid:true});
        report(e.message);
      }
    }

    function render(node, index) {
      const {type,key,label,value,children,color,tone} = node;
      const props = {key:key ?? index,'data-control':key,'data-tone':tone,
        className:'wsv-tool-' + type, ...(color && {style:{'--tone':color}})};
      const typing = typed?.key === key && !!typed;
      const locked = disabled || node.disabled || (typed?.invalid && !typing);
      if (children) {
        const style = type==='grid' ? {'--columns':node.columns} : undefined;
        return h('div',{...props,style},label && h('strong',null,label),children.map(render));
      }
      if (type==='button') return h('button',{...props,type:'button',disabled:locked,onClick:()=>send({key})},label);
      if (type==='progress') return h('label',props,label,h('progress',{value,max:node.max,'aria-label':label || view.title}));
      if (type==='output') return h('label',props,h('span',null,label),
        h('textarea',{readOnly:true,value:value ?? '',rows:node.rows ?? 7,'aria-label':label,onFocus:e=>e.target.select()}));
      if (isDisplay(node)) {
        const content = textOf(value,null,locale);
        const tag = type==='heading' ? 'h4' : type==='note' ? 'small' : type==='metric' ? 'output' : 'span';
        return h('div',props,label && h('small',null,label),h(tag,{'aria-label':label},content));
      }
      const input = {disabled:locked, value:typing ? typed.raw : value ?? '', placeholder:node.placeholder, 'aria-label':label,
        'aria-invalid':typing && typed.invalid || undefined,
        onBlur:()=>{ if (typing && !typed.invalid) setTyped(null); },
        onKeyDown:e=>{ if (typing && e.key==='Escape') {e.stopPropagation();update(state);} },
        onChange:e => send({key,value:e.target.value})};
      const field = () => {
        if (type==='select') return h('select',input,node.options.map(v=>h('option',{value:v,key:v},v)));
        if (type==='textarea') return h('textarea',{...input,rows:node.rows ?? 7});
        if (type==='toggle') return h('input',{type:'checkbox',disabled:locked,checked:value,onChange:e=>send({key,value:e.target.checked})});
        if (type==='input') return h('input',{...input,type:'text'});
        if (type==='date') return h('input',{...input,type});
        if (type==='number') return h('input',{...input,type:'text',inputMode:'decimal',onChange:e=>send({key},e.target.value)});
        return h('input',{...input,type,min:node.min,max:node.max,step:node.step ?? 'any',
          onChange:e=>send({key,value:e.target.value==='' ? null : Number(e.target.value)})});
      };
      return h('label',props,h('span',null,label,type==='range' && h('b',null,value)),field());
    }
    return h('div',{className:'wsv-tool','data-tool':view.key,style:{'--tool-accent':view.config.accent}},
      frame.nodes.map(render), error && h('div',{role:'alert'},error,' ',
        h('button',{type:'button',onClick:()=>update(state)},t('撤销输入','Revert input'))));
  };
}
