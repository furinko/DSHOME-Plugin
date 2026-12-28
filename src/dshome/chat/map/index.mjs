import { geometry, jump, keyTarget, locationText, position, wheelPixels } from './model.mjs';
import { picture } from './page.mjs';
export { mapCss } from './style.mjs';

export const mapZh = {
  mapName: '聊天缩略图 · 已加载内容', mapHint: '点击定位，拖动视口框浏览，在图上滚动定位，Esc 取消拖动。方向键滚动，Page Up 和 Page Down 翻页，Home 和 End 到首尾。',
  mapScroll: '滚动位置', mapFits: '已加载内容全部可见',
  mapTurn: '回合', mapYou: '你', mapAnswer: '助手', mapThinking: '思考', mapTool: '工具调用', mapActivity: '过程',
};
export const mapEn = {
  mapName: 'Chat minimap · loaded content', mapHint: 'Click to jump, drag the viewport to browse, scroll on the map to move, Esc to cancel a drag. Use arrows to scroll, Page Up and Page Down to page, Home and End for the edges.',
  mapScroll: 'Scroll position', mapFits: 'All loaded content is visible',
  mapTurn: 'Turn', mapYou: 'You', mapAnswer: 'Assistant', mapThinking: 'Reasoning', mapTool: 'Tool call', mapActivity: 'Activity',
};

const content = '[data-conversation-content]';
const scroller = '[data-conversation-scroll]';
const hidden = '[hidden],[inert],[aria-hidden="true"]';
const column = '[data-chat-flow]:not([data-step-process-content])';

// The scrollport outlives a View change. Embedded chats in a Session panel,
// message, or composer can precede the actual transcript in DOM order.
function transcript(native, body) {
  const port = native.querySelector(scroller);
  const footer = port?.querySelector(':scope > [data-composer-seat]');
  if (!footer || port.closest(content) !== body) return;
  for (const flow of port.querySelectorAll(column)) {
    if (flow.closest(content) !== body || flow.closest(scroller) !== port ||
        flow.closest(`${hidden},[data-composer-seat],[data-chat-aside],[data-chat-flow-key]`)) continue;
    const rows = flow.querySelector(':scope > [data-slot="conversation.chat.flow"]') ?? flow;
    return { port, footer, flow, rows };
  }
}

const SCROLL = 0, MEASURE = 1, DISCOVER = 2;
const move = (el, y) => { el.style.transform = `translateY(${y}px)`; };

// Host TurnNavigator <nav> carries data-index turn buttons outside the message
// flow. Identify by structure, never by hashed CSS-module class names.
function nativeRailNav(body) {
  if (!body) return null;
  for (const nav of body.querySelectorAll('nav')) {
    if (nav.classList.contains('dh-turn-map') || nav.closest('[data-chat-flow],[data-composer-seat],dialog')) continue;
    if (nav.querySelector('button[data-index]')) return nav;
  }
  return null;
}

export function connect({ root, native, sessionId, rail, t }) {
  const body = root?.closest(content), win = body?.ownerDocument.defaultView;
  if (!sessionId || !native || !rail || !win?.ResizeObserver || !win.MutationObserver) return;
  const svg = rail.querySelector('svg'), thumb = rail.querySelector('.dh-map-thumb');
  const tip = rail.querySelector('.dh-map-tip'), line = rail.querySelector('.dh-map-line');
  const controller = new win.AbortController();
  const { signal } = controller;
  let view, map, page, pageOrigin = null, nativeRail = null, trackTop, drag, hover, timer, frame, pending = DISCOVER;
  let observed = new Set();
  const current = () => view && root.isConnected && root.contains(native) &&
    body.dataset.conversationSession === sessionId && body.dataset.conversationVariant === 'main' &&
    native.contains(view.port) && view.port.contains(view.flow) && view.port.contains(view.footer) &&
    view.flow.contains(view.rows) && !view.rows.closest(hidden);
  const ready = () => map?.range > 0 && current();

  function queue(kind = SCROLL) {
    if (signal.aborted) return;
    pending = Math.max(pending, kind);
    if (frame == null) frame = win.requestAnimationFrame(draw);
  }
  const justObserved = new Set();
  const sizes = new win.ResizeObserver(entries => {
    let real = 0;
    for (const entry of entries) {
      // Newly observed boxes were just measured while building this page.
      if (justObserved.has(entry.target)) justObserved.delete(entry.target);
      else real++;
    }
    if (real) queue(MEASURE);
  });
  function observe(nodes) {
    const next = new Set(nodes);
    for (const el of observed) if (!next.has(el)) {
      sizes.unobserve(el);
      justObserved.delete(el);
    }
    for (const el of next) if (!observed.has(el)) {
      sizes.observe(el);
      justObserved.add(el);
    }
    observed = next;
  }
  const changes = new win.MutationObserver(records => {
    for (const { target, type } of records) {
      if (target.closest('[data-composer-seat],[data-chat-aside]')) continue;
      if (!view || target.contains(view.flow)) return queue(DISCOVER);
      // Text streaming, syntax highlighting and embedded widgets do not
      // invalidate the map until the measured boxes actually change.
      if (target === view.rows || target.matches('[data-step-process-content],[data-step-process-body]') ||
          (type === 'attributes' && target.matches('[data-chat-flow-key]'))) queue(MEASURE);
    }
  });
  changes.observe(native, { subtree: true, childList: true, attributeFilter: [
    'hidden', 'inert', 'aria-hidden', 'data-chat-flow-kind', 'data-chat-group-part', 'data-chat-turn',
    'data-chat-paging-anchor', 'data-turn-process-hidden', 'data-dshm-collapsed', 'data-dshm-head',
  ] });
  native.addEventListener('scroll', ({ target }) => {
    if (target === view?.port) queue();
    else if (page?.observed.has(target) && target.matches('[data-step-process-body]')) queue(MEASURE);
  }, { capture: true, passive: true, signal });

  function clearTip() {
    if (timer != null) win.clearTimeout(timer);
    timer = hover = null;
    line.hidden = true;
  }
  function release() {
    const id = drag?.id;
    drag = null;
    clearTip();
    rail.removeAttribute('data-drag');
    if (id != null && rail.hasPointerCapture(id)) rail.releasePointerCapture(id);
  }
  function markNativeRail(on) {
    if (nativeRail && !nativeRail.isConnected) nativeRail = null;
    if (!on) {
      if (nativeRail) nativeRail.removeAttribute('data-dh-native-rail');
      nativeRail = null;
      return;
    }
    // Cache the nav node once. Virtualized tick buttons unmount while hidden;
    // never re-query them to decide whether to keep the node hidden.
    if (!nativeRail) nativeRail = nativeRailNav(body);
    if (nativeRail && !nativeRail.hasAttribute('data-dh-native-rail')) nativeRail.setAttribute('data-dh-native-rail', '');
  }
  function hide(nodes) {
    release();
    map = page = null;
    pageOrigin = null;
    markNativeRail(false);
    rail.removeAttribute('data-live');
    observe(nodes);
  }
  function render(pos) {
    move(svg, page.start - pos.offset);
    move(thumb, pos.top);
    const value = locationText(t, map, page.marks, pos);
    rail.setAttribute('aria-valuenow', String(pos.percent));
    rail.setAttribute('aria-valuetext', value);
    if (!drag && hover == null && timer == null) return;
    const pointer = hover == null ? null : hover - trackTop;
    const y = pointer ?? pos.top + map.thumb / 2;
    const text = pointer == null ? value : locationText(t, map, page.marks, pos, y);
    line.hidden = false;
    move(line, Math.max(0, Math.min(map.strip - 1, y)));
    tip.hidden = !text;
    if (text) {
      move(tip, Math.max(14, Math.min(map.strip - 14, y)) - y);
      if (!tip.firstChild) tip.textContent = text;
      else if (tip.firstChild.data !== text) tip.firstChild.data = text;
    }
  }

  function ruler() {
    return geometry(view.port.clientHeight, view.port.scrollHeight, view.footer.getBoundingClientRect().height);
  }
  function seek(top) {
    view.port.scrollTo({ top, behavior: 'instant' });
  }
  function signalReaderIntent() {
    const port = view?.port;
    if (!port || typeof win?.WheelEvent !== 'function') return;
    // Host reading-intent listener lives on scroller in capture phase. A zero-delta
    // synthetic wheel event never scrolls the page but releases paging preservation.
    port.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true }));
  }
  function dragTarget() {
    if (!map.travel || !map.range) return 0;
    const next = drag.baseTop + (drag.y - drag.startY) * (map.range / map.travel);
    return Math.max(0, Math.min(map.range, next));
  }

  function draw() {
    const kind = pending;
    frame = null;
    pending = SCROLL;
    if (signal.aborted) return;
    if (kind === DISCOVER || !current()) {
      const next = transcript(native, body);
      if (next?.rows !== view?.rows || next?.port !== view?.port) release();
      view = next;
    }
    if (!current()) return hide([]);
    const { port, flow, rows, footer } = view;
    const top = port.scrollTop;
    if (!map || kind !== SCROLL || port.scrollHeight - port.clientHeight !== map.range) {
      const nodes = [body, port, footer, flow];
      if (!flow.clientWidth || !flow.clientHeight || !rows.children.length) return hide(nodes);
      rail.toggleAttribute('data-live', true);
      map = ruler();
      if (!map || rail.clientWidth < 8) return hide(nodes);
      if (!map.range) release();
      const rect = port.getBoundingClientRect();
      trackTop = rect.top + 8;
      const hostEl = rail.offsetParent ?? body;
      const hostTop = hostEl.getBoundingClientRect().top + (hostEl.clientTop || 0);
      rail.style.top = `${trackTop - hostTop}px`;
      rail.style.height = `${map.strip}px`;
      rail.style.setProperty('--dh-map-tip-limit', `${Math.max(0, rect.width - 32)}px`);
      rail.tabIndex = map.range ? 0 : -1;
      rail.setAttribute('aria-disabled', String(!map.range));
      thumb.style.height = `${map.thumb}px`;
      page = null;
      pageOrigin = null;
    }
    markNativeRail(map.range > 0);
    const target = drag ? dragTarget() : null;
    const pos = position(map, target ?? top);
    const origin = port.getBoundingClientRect().top + port.clientTop - top;
    if (!page || origin !== pageOrigin || pos.offset < page.start || pos.offset + map.strip > page.end + .001) {
      page = picture(rows, origin, map, pos.offset, rail.clientWidth);
      pageOrigin = origin;
      if (!page.marks.length && page.start === 0 && page.end === map.picture) return hide([body, port, footer, flow]);
      observe([body, port, footer, flow, ...page.observed]);
      page.paths.forEach((path, i) => {
        const lane = svg.children[i];
        if (lane.getAttribute('d') !== path) lane.setAttribute('d', path);
      });
    }
    // While dragging, thumb and seek share the exact same target; never redraw
    // thumb from a readback scrollTop on the same gesture (prevents ping-pong).
    if (target != null && Math.abs(target - top) >= 0.5) seek(target);
    render(pos);
  }

  function cancel() {
    if (drag && ready()) {
      const next = ruler();
      if (next?.range === drag.range && next.view === drag.view) seek(drag.top);
    }
    release();
  }
  function keyFeedback() {
    clearTip();
    timer = win.setTimeout(clearTip, 1800);
    queue();
  }
  const on = (name, listener) => rail.addEventListener(name, listener, { signal });
  on('pointerdown', e => {
    if (drag || !e.isPrimary || e.button !== 0 || !ready()) return;
    signalReaderIntent();
    const top = view.port.scrollTop, y = e.clientY - rail.getBoundingClientRect().top;
    const pos = position(map, top);
    const target = y < pos.top || y > pos.top + map.thumb ? jump(map, pos.offset, y) : top;
    rail.setPointerCapture(e.pointerId);
    rail.focus({ preventScroll: true });
    clearTip();
    drag = { id: e.pointerId, top, view: map.view, range: map.range, startY: e.clientY, y: e.clientY, baseTop: target };
    rail.setAttribute('data-drag', '');
    if (target !== top) seek(target);
    queue();
  });
  on('pointermove', e => {
    if (!e.isPrimary || !map) return;
    if (drag) {
      if (e.pointerId !== drag.id || drag.y === e.clientY) return;
      drag.y = e.clientY;
    } else {
      if (e.pointerType === 'touch') return;
      if (timer != null) clearTip();
      hover = e.clientY;
    }
    queue();
  });
  on('pointerup', e => {
    if (e.pointerId !== drag?.id) return;
    drag.y = e.clientY;
    if (map?.range) {
      const target = dragTarget();
      if (Math.abs(target - view.port.scrollTop) >= 0.5) seek(target);
    }
    release();
    queue(MEASURE);
  });
  on('pointercancel', e => { if (e.pointerId === drag?.id) cancel(); });
  on('lostpointercapture', e => { if (e.pointerId === drag?.id) release(); });
  on('pointerleave', () => { if (hover != null) clearTip(); });
  on('blur', release);
  on('focus', () => { if (ready() && rail.matches(':focus-visible')) keyFeedback(); });
  on('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape' && (drag || !line.hidden || hover != null)) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return;
    }
    if (drag || !ready() || e.altKey || e.ctrlKey || e.metaKey) return;
    const top = view.port.scrollTop, target = keyTarget(e.key, top, ruler() ?? map);
    if (target == null) return;
    e.preventDefault();
    e.stopPropagation();
    signalReaderIntent();
    if (target !== top) seek(target);
    keyFeedback();
  });
  rail.addEventListener('wheel', e => {
    if (!ready() || drag || e.defaultPrevented) return;
    const { port } = view;
    const line = e.deltaMode === 1 ? parseFloat(win.getComputedStyle(port).lineHeight) : 0;
    const delta = wheelPixels(e, map.view, line);
    if (!delta) return;
    e.preventDefault();
    signalReaderIntent();
    const top = port.scrollTop;
    if (delta < 0 ? top > 0 : top < port.scrollHeight - port.clientHeight) seek(top + delta);
  }, { passive: false, signal });

  function dispose() {
    controller.abort();
    if (frame != null) win.cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
    observed.clear();
    justObserved.clear();
    release();
    markNativeRail(false);
    rail.removeAttribute('data-live');
  }
  try { draw(); } catch (error) { dispose(); throw error; }
  return dispose;
}

export function createMinimap(React, t) {
  const h = React.createElement;
  return function Minimap({ root, native, sessionId, locale }) {
    const rail = React.useRef(null);
    React.useLayoutEffect(() => connect({ root, native, sessionId, rail: rail.current, t }),
      [root, native, sessionId, locale]);
    return h('div', { className: 'dh-turn-map', ref: rail, role: 'slider', 'aria-orientation': 'vertical',
      'aria-label': t('mapName'), 'aria-description': t('mapHint'), 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('div', { className: 'dh-map-clip', 'aria-hidden': true },
      h('svg', { focusable: false }, h('path', { className: 'dh-map-quiet' }),
        h('path', { className: 'dh-map-answer' }), h('path', { className: 'dh-map-you' }))),
    h('div', { className: 'dh-map-thumb', 'aria-hidden': true }),
    h('span', { className: 'dh-map-line', hidden: true, 'aria-hidden': true }, h('span', { className: 'dh-map-tip' })));
  };
}
