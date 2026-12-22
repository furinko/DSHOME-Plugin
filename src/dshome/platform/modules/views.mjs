import { calculate, runAction } from '../apps/index.mjs';
import { changeItem, focusKey, growth, initial, removeItem, scales, wordCount } from './model.mjs';
import { createMap } from './map.mjs';

const number = n => n.toLocaleString();
const ordinal = n => String(n + 1).padStart(2, '0');
export function uid() {
  return Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(36)).join('-');
}

export function createViews(React, button) {
  const { createElement: h, useLayoutEffect, useRef, useMemo, useState } = React;
  const Story = createMap(React, button, uid);
  const field = (label, value, update, props) => h('input', { 'aria-label': label, placeholder: label,
    value, onChange: e => update(e.target.value), ...props });

  function Text({ store, path, value, onEdit, label, className }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
      const area = ref.current;
      const pos = store.positions.get(path);
      if (pos) {
        area.setSelectionRange(pos.start, pos.end, pos.direction);
        area.scrollTop = pos.top;
      }
      const record = () => {
        if (area.clientWidth) store.positions.set(path, { start: area.selectionStart, end: area.selectionEnd,
          direction: area.selectionDirection, top: area.scrollTop });
      };
      area.addEventListener('select', record);
      area.addEventListener('scroll', record);
      area.addEventListener('blur', record);
      return () => {
        record();
        area.removeEventListener('select', record);
        area.removeEventListener('scroll', record);
        area.removeEventListener('blur', record);
      };
    }, [store, path]);
    return h('textarea', { ref, className, 'data-whale-focus': path, 'aria-label': label, placeholder: label, spellCheck: false,
      value, onChange: e => onEdit(e.target.value) });
  }

  function List({ data, change, t, ask, title, store, path, people }) {
    const selected = data.items.find(i => i.id === data.selected);
    const add = () => {
      const item = people ? { id: uid(), name: '', role: '', bio: '' } : { id: uid(), title: '', text: '' };
      change({ ...data, selected: item.id, items: [...data.items, item] });
    };
    const edit = patch => change(changeItem(data, patch));
    const total = useMemo(() => people ? 0 : data.items.reduce((sum, i) => sum + wordCount(i.text), 0), [data.items, people]);
    return h('div', { className: 'whm-list' },
      !people && h('div', { className: 'whm-cover' }, h('strong', null, title),
        h('small', null, data.items.length, ' ', t('chapter'), '  ·  ', number(total), ' ', t('words')),
        h('svg', { viewBox: '0 0 240 65', 'aria-hidden': true, preserveAspectRatio: 'none' },
          h('path', { d: 'M0 49 Q55 31 113 47 T240 34 V65 H0Z', fill: 'currentColor', opacity: .14 }),
          h('path', { d: 'M0 56 Q53 65 111 51 T240 48 V65 H0Z', fill: 'currentColor', opacity: .22 }),
          h('circle', { cx: 196, cy: 24, r: 13, fill: 'currentColor', opacity: .32 }))),
      h('div', { className: 'whm-row' }, button(t(people ? 'person' : 'addChapter'), '+', add, { text: true }),
        selected && button(t('delete'), '−', () => ask(t('deleteHint'), () => change(removeItem(data))))),
      data.items.map((v, i) => h('button', { type: 'button', key: v.id, className: 'whm-entry', 'aria-current': v === selected,
        onClick: () => change({ ...data, selected: v.id }) },
      h('small', { className: people ? 'whm-avatar' : '' }, people ? ([...v.name][0] || '·') : ordinal(i)),
      h('span', null, (people ? v.name : v.title) || t('unnamed')), h('small', null, people ? v.role : number(wordCount(v.text))))),
      selected && h('div', { className: 'whm-detail' }, people ? h(React.Fragment, null,
        h('div', { className: 'whm-row' },
          field(t('name'), selected.name, name => edit({ name }), { 'data-whale-focus': focusKey(path, 'name', selected.id) }),
          field(t('role'), selected.role, role => edit({ role }), { 'data-whale-focus': focusKey(path, 'role', selected.id) })),
        h(Text, { key: selected.id, store, path: focusKey(path, 'bio', selected.id), value: selected.bio, label: t('bio'), onEdit: bio => edit({ bio }) })) :
        field(t('chapterTitle'), selected.title, title => edit({ title }), { 'data-whale-focus': focusKey(path, 'title', selected.id) })));
  }

  function Editor({ data, change, t, path, store, standalone }) {
    const i = data.items.findIndex(v => v.id === data.selected);
    const c = data.items[i];
    const [format, setFormat] = useState(() => store.fonts.get(path) ?? { size: 17, serif: true });
    const style = patch => {
      const next = { ...format, ...patch };
      store.fonts.set(path, next);
      setFormat(next);
    };
    const add = () => {
      const item = { id: uid(), title: '', text: '' };
      change({ ...data, selected: item.id, items: [...data.items, item] });
    };
    const words = useMemo(() => wordCount(c?.text || ''), [c?.text]);
    if (!c) return h('div', { className: 'whm-empty' }, button(t('addChapter'), '+', add, { text: true }));
    return h('div', { className: 'whm-editor', 'data-serif': format.serif, style: { '--whm-font': format.size + 'px' } },
      h('div', { className: 'whm-row' }, h('small', null, t('chapter'), ' ', ordinal(i)),
        h('div', null, button(t('smaller'), 'A−', () => style({ size: format.size - 1 }), { disabled: format.size <= 13 }),
          button(t('larger'), 'A+', () => style({ size: format.size + 1 }), { disabled: format.size >= 30 }),
          button(t('format'), 'Aa', () => style({ serif: !format.serif }), { 'aria-pressed': format.serif }))),
      field(t('chapterTitle'), c.title, title => change(changeItem(data, { title })), { className: 'whm-title', 'data-whale-focus': focusKey(path, 'title', c.id) }),
      h(Text, { key: c.id, store, path: focusKey(path, 'prose', c.id), value: c.text, label: t('prose'), onEdit: text => change(changeItem(data, { text })) }),
      h('div', { className: 'whm-row whm-foot' }, h('small', null, number(words), ' ', t('words'), ' · ', Math.ceil(words / 400), ' ', t('minutes')),
        h('div', null, button(t('prior'), '‹', () => change({ ...data, selected: data.items[i - 1].id }), { disabled: !i }),
          button(t('after'), '›', () => change({ ...data, selected: data.items[i + 1].id }), { disabled: i === data.items.length - 1 }),
          standalone && button(t('addChapter'), '+', add))));
  }

  function Params({ data, change, t }) {
    return h('div', { className: 'whm-pad' },
      h('div', { className: 'whm-row' }, h('small', null, t('example')), button(t('example'), '↺', () => change(initial('params')))),
      scales.map(([key, min, max]) => {
        const props = { min, max, step: 1, value: data[key], 'aria-label': t(key), onChange: e => {
          const n = e.target.valueAsNumber;
          if (Number.isInteger(n) && n >= min && n <= max) change({ ...data, [key]: n });
        } };
        return h('div', { key, className: 'whm-scale' }, h('label', { className: 'whm-row' }, t(key),
          h('input', { type: 'number', ...props })), h('input', { type: 'range', ...props }),
        h('div', { className: 'whm-row' }, h('small', null, min), h('small', null, max)));
      }), h('p', { className: 'whm-help' }, t('formula')));
  }

  function Chart({ data, t }) {
    const { level, base } = data;
    const value = l => growth(data, l);
    const ceiling = Math.max(4, Math.ceil(value(100) / 4) * 4);
    const x = l => 64 + (l - 1) * 5.2;
    const y = l => 222 - value(l) * 200 / ceiling;
    const points = Array.from({ length: 100 }, (_, i) => `${x(i + 1)},${y(i + 1)}`).join(' ');
    const rows = [...new Set([1, 20, 40, level, 60, 80, 100])].sort((a, b) => a - b);
    return h('div', { className: 'whm-pad' }, h('small', null, t('example'), ' · Lv.1 – 100'),
      h('div', { className: 'whm-metrics' }, [[`Lv.${level} ${t('attack')}`, value(level)], [t('total'), value(level) - base], [t('max'), value(100)]]
        .map(([name, v]) => h('div', { key: name }, h('small', null, name), h('strong', null, number(v))))),
      h('svg', { viewBox: '0 0 610 255', className: 'whm-chart', role: 'img', 'aria-label': `${t('chart')} Lv.${level}: ${value(level)}` },
        [0, 1, 2, 3, 4].map(i => h('g', { key: i }, h('path', { d: `M64 ${222 - 50 * i}H580`, stroke: 'var(--whm-line)' }),
          h('text', { x: 52, y: 227 - 50 * i, textAnchor: 'end' }, number(i * ceiling / 4)))),
        [1, 20, 40, 60, 80, 100].map(l => h('text', { key: 'lv' + l, x: x(l), y: 247, textAnchor: 'middle' }, l)),
        h('polygon', { points: `64,222 ${points} ${x(100)},222`, fill: 'currentColor', opacity: .12 }),
        h('polyline', { points, stroke: 'currentColor', strokeWidth: 3, fill: 'none' }),
        h('path', { d: `M${x(level)} 222V${y(level)}`, stroke: 'currentColor', strokeDasharray: '4 4' }),
        h('circle', { cx: x(level), cy: y(level), r: 6, fill: 'currentColor', stroke: 'var(--whm-paper)', strokeWidth: 2 })),
      h('table', null, h('thead', null, h('tr', null, ['level', 'attack', 'increase'].map(k => h('th', { key: k }, t(k))))),
        h('tbody', null, rows.map(l => h('tr', { key: l, 'aria-current': l === level }, h('td', null, `Lv.${l}`),
          h('td', null, number(value(l))), h('td', null, l === 1 ? '—' : '+' + number(value(l) - value(l - 1))))))));
  }

  function Custom({ data, module, change, path }) {
    const { config } = module;
    const [warning, setWarning] = useState('');
    let values, error;
    try { values = calculate(config, data.values); } catch (e) { error = e.message; }
    return h('div', { className: 'whm-pad whm-form' }, config.fields.map(f => f.type === 'formula' ?
      h('div', { className: 'whm-metric', key: f.key }, h('small', null, f.label), h('output', null, values?.[f.key] ?? '—'),
        h('small', null, f.expression)) :
      h('label', { key: f.key }, f.label, field(f.label, data.values[f.key] ?? '', value => {
        setWarning(''); change({ ...data, values: { ...data.values, [f.key]: value } });
      }, { inputMode: f.type === 'number' ? 'decimal' : 'text', maxLength: 2048, 'data-whale-focus': focusKey(path, 'field', f.key) }))),
    (error || warning) && h('div', { role: 'alert' }, error || warning),
    h('div', { className: 'whm-actions' }, config.actions?.map((action, i) => button(action.label, '', () => {
      try { change({ ...data, values: runAction(config, data.values, i) }); setWarning(''); } catch (e) { setWarning(e.message); }
    }, { text: true, key: i, disabled: !!error }))));
  }

  return function View(props) {
    const { module, data, t, path, store, change } = props;
    switch (module.kind) {
      case 'chapters': return h(List, props);
      case 'cast': return h(List, { ...props, people: true });
      case 'editor': return h(Editor, { ...props, standalone: !module.config?.source });
      case 'params': return h(Params, props);
      case 'chart': return h(Chart, props);
      case 'nodes': return h(Story, props);
      case 'custom': return h(Custom, props);
      case 'notes': return h(Text, { className: 'whm-notes', store, path: focusKey(path, 'memo'), label: t('memo'), value: data.text,
        onEdit: text => change({ ...data, text }) });
      default: return null;
    }
  };
}
