import { changeItem, focusKey, moveNode, removeItem, toggleLink } from './model.mjs';

export function createMap(React, button, uid) {
  const { createElement: h, useState, useRef } = React;
  return function Story({ data, t, change, ask, path }) {
    const [zoom, setZoom] = useState(1);
    const viewport = useRef(null), drag = useRef(null);
    const { selected, nodes, links } = data;
    const lookup = new Map(nodes.map(n => [n.id, n]));
    const current = lookup.get(selected);
    const width = nodes.reduce((w, n) => Math.max(w, n.x + 220), 240);
    const height = nodes.reduce((v, n) => Math.max(v, n.y + 140), 140);
    const edit = patch => change(changeItem(data, patch));
    const add = branch => {
      const index = nodes.length;
      const position = branch ? moveNode(current, 220, links.filter(([a]) => a === selected).length * 125) :
        moveNode({ x: 24, y: 24 }, (index % 3) * 220, Math.floor(index / 3) * 130);
      while (position.y < 10000 && nodes.some(n => Math.abs(n.x - position.x) < 184 && Math.abs(n.y - position.y) < 104)) {
        position.y = Math.min(10000, position.y + 120);
      }
      const node = { id: uid(), title: '', note: '', ...position, type: index ? 2 : 0 };
      change({ ...data, nodes: [...nodes, node], links: branch ? [...links, [selected, node.id]] : links, selected: node.id });
    };
    const last = useRef(selected);
    React.useLayoutEffect(() => {
      if (!current || last.current === selected) return;
      last.current = selected;
      const el = viewport.current;
      if (current.x * zoom < el.scrollLeft || (current.x + 184) * zoom > el.scrollLeft + el.clientWidth)
        el.scrollLeft = (current.x - 20) * zoom;
      if (current.y * zoom < el.scrollTop || (current.y + 104) * zoom > el.scrollTop + el.clientHeight)
        el.scrollTop = (current.y - 20) * zoom;
    }, [selected, current, zoom]);
    function card(n, i) {
      const select = () => change({ ...data, selected: n.id });
      const shift = (dx, dy) => change(changeItem({ ...data, selected: n.id }, moveNode(n, dx, dy)));
      return h('button', { key: n.id, className: 'whm-node', type: 'button', style: { left: n.x, top: n.y },
        title: t('dragNode'), 'aria-current': n.id === selected, onClick: select,
        onKeyDown: e => {
          const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowDown: [0, 12], ArrowUp: [0, -12] }[e.key];
          if (delta) { e.preventDefault(); e.stopPropagation(); shift(...delta); }
        }, onPointerDown: e => {
          if (e.button !== 0) return;
          drag.current = { id: e.pointerId, n, x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
          select();
        }, onPointerMove: e => {
          const d = drag.current;
          if (d?.id === e.pointerId && d.n.id === n.id) change(changeItem({ ...data, selected: n.id },
            moveNode(d.n, e.clientX - d.x, e.clientY - d.y, zoom)));
        }, onLostPointerCapture: () => { drag.current = null; } },
      h('small', null, `${i + 1}  ·  ${t('type' + n.type)}`), h('strong', null, n.title || t('unnamed')), h('span', null, n.note));
    }
    const fit = () => {
      const el = viewport.current;
      setZoom(Math.max(.1, Math.min(1.35, el.clientWidth / width, el.clientHeight / height)));
    };
    return h('div', { className: 'whm-story' },
      h('div', { className: 'whm-actions' }, button(t('node'), '+', () => add(false), { text: true }),
        current && button(t('branch'), '↳', () => add(true), { text: true }), button(t('zoomOut'), '−', () => setZoom(Math.max(.1, zoom - .15))),
        h('small', null, `${Math.round(zoom * 100)}%`), button(t('zoomIn'), '+', () => setZoom(Math.min(2, zoom + .15))), button(t('fit'), '⛶', fit)),
      h('div', { className: 'whm-viewport', ref: viewport },
        h('div', { style: { width: width * zoom, height: height * zoom, overflow: 'hidden' } },
          h('div', { style: { position: 'relative', width, height, transformOrigin: '0 0', transform: `scale(${zoom})` } },
            h('svg', { width, height, 'aria-hidden': true }, links.map(([from, to], i) => {
              const a = lookup.get(from), b = lookup.get(to), dir = a.x <= b.x ? 1 : -1;
              const x = a.x + (dir > 0 ? 184 : 0), y = a.y + 52, u = b.x + (dir > 0 ? 0 : 184), v = b.y + 52;
              return h('path', { key: i, d: `M${x} ${y}C${x + dir * 62} ${y},${u - dir * 62} ${v},${u} ${v}m${-dir * 9} -6l${dir * 9} 6l${-dir * 9} 6`,
                fill: 'none', strokeWidth: 2, stroke: [from, to].includes(selected) ? 'var(--whm-accent)' : 'var(--whm-muted)' });
            })), nodes.map(card)))),
      current && h('div', { className: 'whm-detail' },
        h('div', { className: 'whm-row' }, h('select', { 'aria-label': t('type'), value: current.type,
          onChange: e => edit({ type: Number(e.target.value) }) }, [0, 1, 2, 3].map(i => h('option', { value: i, key: i }, t('type' + i)))),
        h('input', { value: current.title, 'data-whale-focus': focusKey(path, 'title', selected), placeholder: t('nodeTitle'), 'aria-label': t('nodeTitle'), onChange: e => edit({ title: e.target.value }) }),
        button(t('delete'), '−', () => ask(t('deleteHint'), () => change(removeItem(data))))),
        h('textarea', { value: current.note, 'data-whale-focus': focusKey(path, 'note', selected), rows: 2, placeholder: t('nodeBody'), 'aria-label': t('nodeBody'), onChange: e => edit({ note: e.target.value }) }),
        nodes.length > 1 && h('select', { value: '', 'aria-label': t('link'), onChange: e => change(toggleLink(data, e.target.value)) },
          h('option', { value: '', disabled: true }, t('link'), ' …'), nodes.map((n, i) => n !== current && h('option', { key: n.id, value: n.id },
            links.some(([a, b]) => a === selected && b === n.id) ? t('unlink') : t('link'), ` · ${i + 1} ${n.title || t('unnamed')}`)))));
  };
}
