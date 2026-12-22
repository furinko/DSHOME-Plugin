import { controls } from '../client/ui.mjs';
import { emptyTables, needed } from './tables.mjs';

export const canBind = board => !!board?.definition && emptyTables(board).length > 0;
const columns = table => table.fields.filter(f => !f.formula);
const blank = (table, path = '') => ({table, path, fields:{}});
const selected = part => part.header?.sheets.find(s => s.name === part.sheet);
function choose(table, part, sheet) {
  const fields = {};
  for (const f of columns(table)) {
    const matches = sheet.columns.filter(c => c === f.label || c === f.key);
    if (matches.length === 1) fields[f.key] = matches[0];
  }
  return {...part, sheet:sheet.name, fields};
}
function ready(table, part) {
  const sheet = selected(part);
  return !!sheet && (!table.singleton || sheet.count <= 1) && Object.keys(part.fields).length > 0 &&
    columns(table).every(f => !needed(table,f) || sheet.columns.includes(part.fields[f.key]));
}

export function createBinding(React) {
  const {h,box,stack,row,btn,field,select,input,note,progress} = controls(React);
  return function Binding({board,locale,request,state,onChange,disabled,onBind}) {
    const tr = (zh,en) => locale === 'en' ? en : zh;
    const [busy,setBusy] = React.useState(null);
    const [error,setError] = React.useState('');
    const task = React.useRef(null);
    React.useEffect(() => {
      setBusy(null);
      setError('');
      return () => { task.current?.abort(); task.current = null; };
    }, [board.id,board.revision,disabled]);
    const tables = emptyTables(board);
    if (!tables.length) return note(tr('没有可绑定的空表。','No eligible empty tables.'));
    const id = board.id, expectedRevision = board.revision;
    const same = state?.id === id && state.expectedRevision === expectedRevision;
    const {root,parts} = same ? state : {root:'',parts:[blank(tables[0].key)]};
    const locked = !!disabled || !!busy;
    const remaining = tables.filter(t => !parts.some(p => p.table === t.key));
    const tableOf = part => tables.find(t => t.key === part.table);
    function update(parts, nextRoot = root) {
      setError('');
      onChange({id,expectedRevision,root:nextRoot,parts});
    }
    const replace = (old,next) => update(parts.map(p => p === old ? next : p));
    async function inspect(part) {
      if (locked || task.current) return;
      const controller = task.current = new AbortController();
      setBusy(part.table);
      setError('');
      try {
        const header = await request({action:'inspectBinding',id,expectedRevision,root:root.trim(),
          path:part.path.trim().replaceAll('\\','/'),consent:true}, controller.signal);
        if (controller.signal.aborted) return;
        const fresh = {...blank(part.table,header.path),header};
        replace(part, header.sheets.length === 1 ? choose(tableOf(part),fresh,header.sheets[0]) : fresh);
      } catch (e) {
        if (controller.signal.aborted) return;
        replace(part, blank(part.table,part.path));
        setError(e.message || tr('读取失败，请检查目录和文件。','Could not inspect the file. Check the folder and path.'));
      } finally {
        if (task.current === controller) { task.current = null; setBusy(null); }
      }
    }
    function card(part) {
      const table = tableOf(part), sheet = selected(part), header = part.header;
      return h('section',{className:'wsc-card',key:table.key},
        row(field(tr('空表','Empty table'),select(table.key,[table,...remaining].map(t => [t.key, `${t.label} · ${t.key}`]),
          key => replace(part,blank(key,part.path)),{disabled:locked})),
        parts.length > 1 && btn(tr('移除映射','Remove mapping'),() => update(parts.filter(p => p !== part)),locked)),
        !table.primary && !table.singleton && box('flag',tr('无主键：绑定后整台将无法刷新来源。建议先在设计中设置主键。',
          'No primary key: this binding prevents refreshing the entire board. Consider adding a key first.')),
        row(field(tr('文件相对路径','Relative file path'),input(part.path,path => replace(part,blank(table.key,path)),
          {placeholder:'data/items.csv',disabled:locked,maxLength:1024})),
        btn(tr('授权读取表头','Allow header inspection'),() => inspect(part),locked || !root.trim() || !part.path.trim())),
        busy === table.key && row(progress(tr('读取表头','Checking headers')),btn(tr('取消读取','Cancel read'),() => {
          task.current?.abort(); task.current = null; setBusy(null);
        })),
        header && field(tr('来源工作表','Source sheet'),select(part.sheet ?? '',
          [['',tr('请选择工作表','Choose a sheet')], ...header.sheets.map(s => [s.name,`${s.name} · ${s.count} ${tr('行','rows')}`])],
          key => replace(part,key ? choose(table,part,header.sheets.find(s => s.name === key)) : {...blank(table.key,part.path),header}),
          {disabled:locked})),
        sheet && stack(
          note(tr('已按同名列预选，请核对每个字段、类型和单位。* 必选；公式列自动计算。',
            'Exact names are preselected. Review each field, type and unit. * Required. Formulas are computed.')),
          !!sheet.formulaCount && box('flag',tr('含公式，请核对缓存值，不执行公式。','Contains formulas. Verify cached values; formulas are not executed.')),
          !!table.singleton && sheet.count > 1 && box('alert',tr('单例表不能接收多行。','Singleton tables accept at most one row.')),
          box('grid',...columns(table).map(f => field(`${f.label}${needed(table,f) ? ' *' : ''} · ${f.key} (${f.type}${f.unit ? ' · '+f.unit : ''})`,
            select(part.fields[f.key] ?? '',[['',tr('不映射','Not mapped')],...sheet.columns.map(c => [c,c])],value => {
              const fields = {...part.fields};
              if (value) fields[f.key] = value; else delete fields[f.key];
              replace(part,{...part,fields});
            },{disabled:locked}))))));
    }
    const valid = !locked && !!root.trim() && parts.every(p => ready(tableOf(p),p));
    return stack(note(tr('仅在本机只读解析指定的 CSV、JSON 或 XLSX，不调用模型。读取表头后即撤权，预览时重新授权读取这些文件，确认保存前会复核版本。',
      'Read only the specified CSV, JSON or XLSX locally, without a model. Header access expires immediately. Preview grants a new read, with version checks before saving.')),
      field(tr('资料目录（绝对路径）','Source folder (absolute path)'),input(root,
        value => update(parts.map(p => blank(p.table,p.path)),value),{disabled:locked,maxLength:2048})),
      ...parts.map(card), error && h('div',{className:'wsc-alert',role:'alert'},error),
      row(remaining.length > 0 && btn(tr('再绑定一张表','Add a table'),() => update([...parts,blank(remaining[0].key)]),locked),
        btn(tr('授权读取并预览绑定','Allow read and preview'),() => {
          if (valid) onBind({action:'bind',id,expectedRevision,root:root.trim(),consent:true,
            bindings:parts.map(({table,header,sheet,fields}) => ({table,path:header.path,version:header.version,sheet,fields}))});
        },!valid,'primary')));
  };
}
