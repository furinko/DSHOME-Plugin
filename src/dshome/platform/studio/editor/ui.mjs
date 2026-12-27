export const css = `
.wse pre.wse-code{margin:0;max-height:16rem;overflow:auto;white-space:pre-wrap}
.wse{container-type:inline-size;display:grid;gap:12px;align-content:start;min-width:0;line-height:1.5;overflow-wrap:anywhere;color:var(--whc-ink,var(--dsw-alias-label-primary));--line:var(--whc-line,var(--dsw-alias-border-l1));--paper:var(--whc-card,var(--dsw-alias-bg-layer-1));--accent:var(--whc-blue,var(--dsw-alias-brand-primary));--soft:color-mix(in srgb,var(--accent) 9%,var(--paper))}
.wse *{min-width:0;box-sizing:border-box}.wse fieldset{padding:0;margin:0;border:0}.wse .wse-stack{display:grid;gap:12px}.wse .wse-box{display:grid;gap:10px;border:1px solid var(--line);background:var(--paper);padding:12px;border-radius:14px}
.wse .wse-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.wse .wse-row>label:not(.wse-check){flex:1 1 142px}.wse label{display:grid;gap:4px;font-size:13px}.wse .wse-check{display:inline-flex;align-items:center;cursor:pointer;gap:5px}.wse .wse-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:9px}
.wse :is(input,textarea,select,button){font:inherit;color:inherit;border:1px solid var(--line);border-radius:9px;padding:7px 9px;max-width:100%;background:var(--paper);min-height:34px}.wse :is(input:not([type=checkbox]),textarea,select){width:100%}.wse input[type=checkbox]{accent-color:var(--accent);min-height:0}.wse textarea{resize:vertical}.wse button{cursor:pointer;white-space:normal;line-height:1.35}.wse :is(button:hover,button[aria-pressed=true]){background:var(--soft);color:var(--accent);border-color:var(--accent)}.wse button[aria-pressed=true]{font-weight:600}.wse :disabled{opacity:.56;cursor:not-allowed}.wse :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.wse .wse-note{font-size:13px;color:var(--whc-muted,var(--dsw-alias-label-secondary))}.wse [role=alert]{color:var(--dsw-alias-state-error-primary);max-height:8em;overflow:auto}.wse .wse-code{font:13px/1.5 ui-monospace,monospace}.wse summary{cursor:pointer}.wse summary+*{margin-top:8px}.wse .wse-row>strong{flex:1 1 100px}.wse .wse-map{display:grid;gap:6px}.wse .wse-map>div{background:var(--soft);border-radius:8px;padding:10px;overflow:hidden;text-overflow:ellipsis}.wse .wse-tags{max-height:180px;overflow:auto;padding:3px}.wse .wse-tags button{font-size:12px;min-height:28px}.wse .wse-heading{border-bottom:1px solid var(--line);padding-bottom:10px}
@container (max-width:410px){.wse .wse-box{padding:8px}.wse .wse-row>label:not(.wse-check){flex-basis:100%}.wse .wse-row{gap:6px}}
`;
export const choices = items => items.map(i => [i.key, `${i.label ?? i.title} · ${i.key}`]);
export const pair = values => values.map(x => [x, x]);
export function ui(h, t, confirm) {
  const el = (tag, cls, ...children) => h(tag, { className: 'wse-' + cls }, ...children);
  const row = (...items) => el('div', 'row', ...items);
  const grid = (...items) => el('div', 'grid', ...items);
  const box = (...items) => el('div', 'box', ...items);
  const stack = (...items) => el('div', 'stack', ...items);
  const note = (...items) => el('div', 'note', ...items);
  const more = (title, ...items) => h('details', null, h('summary', null, title), stack(...items));
  const btn = (title, onClick, props) => h('button', { type: 'button', onClick, ...props }, title);
  const input = (title, value, set, extra = {}) => h('label', null, title, h(extra.rows ? 'textarea' : 'input', {
    value: value ?? '', onChange: e => set(e.target.value), ...extra,
  }));
  const num = (title, value, set, extra) => input(title, value, v => set(v === '' ? undefined : Number(v)), { type: 'number', step: 'any', ...extra });
  const check = (title, checked, set, props) => h('label', { className: 'wse-check', ...props },
    h('input', { type: 'checkbox', checked: !!checked, onChange: e => set(e.target.checked) }), title);
  const select = (title, value, items, set, blank, props) => {
    const options = blank ? [['', blank], ...items] : items.slice();
    if (!options.some(([k]) => k === (value ?? ''))) options.unshift([value ?? '', value ? `${value} · ${t('未匹配', 'Missing')}` : t('请选择', 'Choose…')]);
    return h('label', null, title, h('select', { value: value ?? '', onChange: e => set(e.target.value), ...props },
      options.map(([key, text], i) => h('option', { key: i, value: key }, text))));
  };
  const remove = (label, fn, disabled) => btn(label, () => confirm(label, t('删除后请检查关联引用。', 'Check dependent references after removal.'), fn), { disabled });
  const order = (index, count, onMove) => row(...[-1, 1].map(n => btn(n < 0 ? t('上移', 'Move up') : t('下移', 'Move down'),
    () => onMove(n), { key: n, disabled: index + n < 0 || index + n >= count })));
  const scalar = (field, value, set, title, disabled = false) => {
    if (field.type === 'boolean') return select(title, value == null ? '' : String(value), [['true', t('是', 'Yes')], ['false', t('否', 'No')]],
      v => set(v ? v === 'true' : undefined), t('未设置', 'Unset'), { disabled });
    if (field.type === 'enum') return select(title, value, pair(field.options), v => set(v || undefined), t('未设置', 'Unset'), { disabled });
    if (field.type === 'number') return num(title, value, set, { disabled, min: field.min, max: field.max, step: field.step ?? 'any' });
    return input(title, value, v => set(v || undefined), { disabled, type: field.type === 'date' ? 'date' : 'text', rows: ['longtext','richtext'].includes(field.type) ? 3 : undefined });
  };
  return { h, t, el, row, grid, stack, box, note, more, btn, input, num, check, select, remove, order, scalar, confirm };
}
