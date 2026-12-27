import { labelOf, textOf } from './model.mjs';

const left = 106, right = 578, top = 26, bottom = 214;
function scale(values,lo,hi) {
  if (!values.length) return {at:()=>lo,ticks:[]};
  let min = Infinity, max = -Infinity;
  for (const n of values) { min=Math.min(min,n); max=Math.max(max,n); }
  // Normalize before subtracting: +/- Number.MAX_VALUE must not produce Infinity.
  const mag = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const ratio = value => max === min ? .5 : (value/mag - min/mag)/(max/mag - min/mag);
  const at = value => lo + ratio(value)*(hi-lo);
  // A few distinct inputs make more useful horizontal labels than interpolated ticks.
  if (hi > lo && values.length <= 8) {
    const ticks = [...new Set(values)].sort((a,b)=>a-b).map(value=>({value,at:at(value)}));
    if (ticks.every((tick,i)=>!i || tick.at-ticks[i-1].at>=64)) return {at,ticks};
  }
  return {at, ticks:(min === max ? [0] : [0,.25,.5,.75,1]).map(t => {
    const value = min*(1-t)+max*t;
    return {value,at:at(value)};
  })};
}

// Each overview bucket keeps its extrema, boundaries and selected point. Track
// missing values separately to avoid joining lines over unplotted gaps.
export function chartModel(view, rows, units, baseline = new Map(), limit=Infinity, current) {
  if (!rows.length) return [];
  const groups = new Map();
  view.series.forEach((series,index) => {
    const unit = units[series.field] || '';
    if (!groups.has(unit)) groups.set(unit,[]);
    groups.get(unit).push({...series,index,kind:series.kind || 'line'});
  });
  const xs = rows.map(r => r[view.x]);
  const numeric = xs.every(x => x == null || Number.isFinite(x));
  const xScale = scale(numeric ? xs.filter(Number.isFinite) : xs.map((_,i)=>i),left,right);
  const atX = i => xScale.at(numeric ? xs[i] : i);
  const ticks = numeric ? xScale.ticks : [...new Set([0,Math.floor((xs.length-1)/2),xs.length-1])]
    .map(i=>({value:xs[i],at:atX(i)}));
  const axes = [];
  for (const [unit,group] of groups) {
    let min=0,max=0;
    const bars = group.filter(s => s.kind === 'bar');
    for (const s of group) for (const row of rows) {
      for (const record of [row,baseline.get(row._id)]) {
        const value=record?.[s.field];
        if (row[view.x]!=null && Number.isFinite(value) && record[view.x]===row[view.x]) {
          min=Math.min(min,value); max=Math.max(max,value);
        }
      }
    }
    const yScale = scale([min,max],bottom,top);
    const zero = yScale.at(0);
    const width = Math.min(28,(right-left)/Math.min(rows.length,limit)*.75) / Math.max(1,bars.length);
    function project(series,reference) {
      const bar = bars.indexOf(series);
      const offset = bar < 0 ? 0 : (bar-(bars.length-1)/2)*width;
      const points = [], segments = [];
      const stride = rows.length>limit ? Math.ceil(4*rows.length/limit) : 1;
      let segment, last=-1, first, low, high, end, chosen;
      const missing = new Uint8Array(rows.length);
      function flush() {
        for (const i of [...new Set([first,low,high,end,chosen])].filter(i=>i!=null).sort((a,b)=>a-b)) {
          const row=rows[i], value=(reference?baseline.get(row._id):row)[series.field];
          const point={row,x:atX(i)+offset,y:yScale.at(value),value};
          for (let j=last+1;j<i;j++) if (missing[j]) { segment=null; break; }
          if (!segment) { segment=[]; segments.push(segment); }
          points.push(point); segment.push(point); last=i;
        }
        first=low=high=end=chosen=undefined;
      }
      let floor=Infinity,ceil=-Infinity;
      rows.forEach((row,i) => {
        if (i && i%stride===0) { flush(); floor=Infinity; ceil=-Infinity; }
        const original = reference ? baseline.get(row._id) : row;
        const value = original?.[series.field];
        if (xs[i] == null || !Number.isFinite(value) || original[view.x] !== xs[i]) { missing[i]=1; return; }
        first ??= i; end=i;
        if (value<floor) { low=i; floor=value; }
        if (value>ceil) { high=i; ceil=value; }
        if (row===current) chosen=i;
      });
      flush();
      return {...series,reference,points,segments};
    }
    const items = group.map(s => project(s,false));
    if (baseline.size) items.push(...group.map(s => project(s,true)));
    axes.push({unit,ticks,levels:yScale.ticks,zero,width,series:items});
  }
  return axes;
}

const palette = ['var(--wv-accent)','var(--dsw-alias-state-success-primary, var(--wv-ink))',
  'var(--dsw-alias-state-warn-primary, var(--wv-muted))','var(--dsw-alias-state-error-primary, var(--wv-ink))'];
const short = x => String(x).length > 11 ? String(x).slice(0,10)+'…' : String(x);
function tick(x,locale) {
  if (typeof x !== 'number') return short(textOf(x,null,locale));
  return String(Number(x.toPrecision(4)));
}
function line(points) { return points.map(p=>`${p.x},${p.y}`).join(' '); }
const colorOf = series => series.color || palette[series.index % palette.length];

export function createChart(React) {
  const h = React.createElement;
  function Axis({axis,x,table,selected,select,locale,t,units}) {
    return h('div',{className:'wsv-plot'},
      h('svg',{viewBox:'0 0 648 258',role:'group','aria-label':`${x.label} · ${axis.unit || t('数值','Value')}`},
        h('text',{x:left,y:14,className:'wsv-label'},axis.unit),
        axis.levels.map(({at,value},i)=>h('g',{key:i},
          h('line',{x1:left-20,x2:right+20,y1:at,y2:at,className:'wsv-line'}),
          h('text',{x:left-29,y:at+4,textAnchor:'end',className:'wsv-label'},tick(value,locale)))),
        h('line',{x1:left-20,x2:right+20,y1:axis.zero,y2:axis.zero,stroke:'currentColor',strokeOpacity:0.3}),
        axis.ticks.map(({at,value},i)=>h('text',{key:i,x:at,y:238,textAnchor:'middle',className:'wsv-label'},tick(value,locale))),
        axis.series.map(s=>{
          const color = colorOf(s), field = table.fields.find(f=>f.key===s.field);
          const name = s.label || field.label;
          const bars = s.kind === 'bar' && !s.reference;
          return h('g',{key:`${s.index}:${s.reference}`,'data-series':s.field,opacity:s.reference ? .55 : 1,
            pointerEvents:s.reference?'none':undefined,'aria-hidden':s.reference || undefined},
            s.kind !== 'scatter' && !bars && s.segments.map((seg,i)=>h('g',{key:i},
              !s.reference && s.kind === 'area' && h('polygon',{points:`${seg[0].x},${axis.zero} ${line(seg)} ${seg.at(-1).x},${axis.zero}`,fill:color,opacity:.13}),
              h('polyline',{points:line(seg),fill:'none',stroke:color,strokeWidth:2,strokeLinejoin:'round',strokeDasharray:s.reference?'5 4':undefined}))),
            s.points.map(p=>{
              const current = selected?._id === p.row._id;
              const label = `${labelOf(x,units)}: ${textOf(p.row[x.key],x,locale)} · ${name}: ${textOf(p.value,field,locale)} ${axis.unit}`;
              const mark = bars ? h('rect',{x:p.x-axis.width/2,y:Math.min(axis.zero,p.y),width:axis.width,height:Math.max(1,Math.abs(axis.zero-p.y)),rx:1.5,fill:color,fillOpacity:current?1:.74})
                : h('circle',{cx:p.x,cy:p.y,r:s.reference?2:current?5:3,fill:s.reference?'var(--wv-paper)':color,stroke:color});
              return h('g',{key:p.row._id,'data-row':p.row._id,...s.reference ? {} : {
                role:'button','aria-label':label,'aria-pressed':current,tabIndex:current?0:-1,
                onClick:()=>select(p.row),onKeyDown:e=>{if (['Enter',' '].includes(e.key)) {e.preventDefault();select(p.row);}}
              }},h('title',null,label),mark,!s.reference&&h('circle',{cx:p.x,cy:p.y,r:7,fill:'transparent',stroke:current?'currentColor':'none'}));
            }));
        })),
      h('small',{className:'wsv-axis'},labelOf(x,units)));
  }
  return function Chart({view,table,units,rows,selected,select,t,locale,originals,compare:initial}) {
    const [showBase,setCompare] = React.useState(!!initial);
    const [overview,setOverview] = React.useState(true);
    const compare = showBase && !!originals?.size;
    const fields = new Map(table.fields.map(f => [f.key,f]));
    const x = fields.get(view.x), at = Math.max(0, rows.findIndex(r => r._id===selected?._id));
    // Preserve ordering, all series and the selected point. Do not silently sample full tables.
    const size = Math.max(24,Math.min(300,Math.floor(1800/view.series.length)));
    const start = Math.max(0,Math.min(rows.length-size,at-Math.floor(size/2)));
    const window = overview ? rows : rows.slice(start,start+size);
    const axes = chartModel(view,window,units,compare ? originals : undefined,size,selected);
    const num = (row,key) => textOf(row?.[key],fields.get(key),locale);
    return h('div',{className:'wsv-stack'},
      h('div',{className:'wsv-row'},
        h('strong',null,`${labelOf(x,units)}: ${num(selected,view.x)}`),
        !!originals?.size && h('button',{type:'button','aria-pressed':compare,onClick:()=>setCompare(v=>!v)},t('对比原值','Compare baseline'))),
      h('div',{className:'wsv-inline'},view.series.map((s,index)=>h('span',{key:index,className:'wsv-series'},
        h('i',{style:{backgroundColor:colorOf({...s,index})}}),s.label || fields.get(s.field).label,
        h('strong',null,num(selected,s.field)),units[s.field],
        compare && h('small',null,`${t('原','Base')} ${num(originals.get(selected?._id),s.field)}`)))),
      compare && h('small',null,t('虚线或空心点：相同记录、相同横轴值的原始数据','Dashed lines or hollow points: matching original rows at the same X value')),
      axes.map(axis=>axis.series.some(s=>s.points.length) ? h(Axis,{key:axis.unit,axis,x,table,units,selected,select,t,locale})
        : h('p',{key:axis.unit},axis.unit,' ',t('暂无可绘制的数据','No values to plot'))),
      rows.length > size && h('div',{className:'wsv-inline'},
        h('small',null,overview ? `${t('全局抽样，保留每段极值','Overview · sampled with extrema')} · ${rows.length}`
          : `${t('当前范围','Window')}: ${start+1}–${start+size} / ${rows.length}`),
        h('button',{type:'button',onClick:()=>setOverview(v=>!v)},overview?t('放大选区','Zoom to selection'):t('查看全局','Overview'))),
      rows.length > 1 && h('div',{className:'wsv-row'},
        h('input',{type:'range',min:0,max:rows.length-1,step:1,value:at,'aria-label':t('选择数据点','Select data point'),
          'aria-valuetext':`${at+1} · ${num(selected,view.x)}`,onChange:e=>select(rows[Number(e.target.value)])}),
        h('small',null,`${at+1}/${rows.length}`)));
  };
}
