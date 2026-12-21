// DSHOME process-row merge controller.
//
// Scope: the main conversation inside DSHOME's own Frame. We only read host
// attributes/classes and never move, remove or reorder a host React node. The
// sole inserted element is our own real <button> summary, placed as the first
// child of the first row of each merged run. Host rows receive only our own
// data-* attributes plus id / inert / aria-hidden, all restored on expand,
// regroup, session change, DOM rebuild and dispose.
//
// Collapsed members are zero-height clipped by CSS (never display:none) so
// their boxes keep a monotone top and the scroller's scrollHeight shrinks.
import { planContainer, summarizeSegments } from './plan.mjs';
import { createMergeState } from './state.mjs';

const LABEL_FALLBACKS = Object.freeze({
  mergeExpand: '展开明细',
  mergeCollapse: '收起明细',
  mergeCountUnit: '项',
});

let serial = 0;

function inertOf(el) { return el.hasAttribute('inert'); }

function applyInert(el, desired) {
  if (desired) {
    if (!el.hasAttribute('inert')) el.setAttribute('inert', '');
    if ('inert' in el && el.inert !== true) el.inert = true;
  } else {
    if (el.hasAttribute('inert')) el.removeAttribute('inert');
    if ('inert' in el && el.inert !== false) el.inert = false;
  }
}

function toggleAttr(el, name, on) {
  if (on) { if (!el.hasAttribute(name)) el.setAttribute(name, ''); }
  else if (el.hasAttribute(name)) el.removeAttribute(name);
}

/**
 * Connect one Frame's main native conversation to the process-row merge.
 * @param {{root: HTMLElement, native: HTMLElement, t?: (key: string, fallback?: string) => string}} options
 * @returns {() => void} idempotent disposer restoring every touched node
 */
export function connect({ root, native, t } = {}) {
  const noop = () => {};
  const body = root?.closest?.('[data-conversation-content]');
  if (!root || !native || !body || body.dataset.conversationVariant !== 'main') return noop;
  const doc = root.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || typeof win.MutationObserver !== 'function' || typeof win.ResizeObserver !== 'function') return noop;

  const prefix = `dshm-${++serial}`;
  const state = createMergeState();
  const records = new Set();
  const owned = new Map(); // member element -> original id / inert / aria-hidden
  const rowIdMemo = new WeakMap();
  let rowSeq = 0, idSeq = 0;
  let dead = false, queued = false, currentSession = null;

  const label = (key, fallback = LABEL_FALLBACKS[key] ?? key) => {
    let value;
    try { value = typeof t === 'function' ? t(key, fallback) : undefined; } catch (_error) { value = undefined; }
    return value && value !== key ? value : fallback;
  };

  function rowKey(el) {
    let key = el.getAttribute('data-chat-anchor-key') || el.getAttribute('data-chat-flow-key') || el.getAttribute('data-chat-node-key');
    if (key) return key;
    if (!rowIdMemo.has(el)) { rowIdMemo.set(el, `@row${++rowSeq}`); }
    return rowIdMemo.get(el);
  }

  // Read only the lifecycle state rc.4 publishes on the row's own status root:
  // ToolRow/QuestionToolRow (`[data-inspect-scope][data-state]`) or a code
  // tool's outer ProgramCallRow (`[data-program-call][data-state]`, which is
  // matched first in tree order when expanded sub-calls also carry states).
  // Never read row text, arguments or output; non-tool and legacy rows without
  // such a root stay neutral.
  function toolState(el, kind) {
    if (kind !== 'tool-call') return '';
    const statusRoot = el.querySelector('[data-program-call][data-state], [data-inspect-scope][data-state]');
    return statusRoot?.getAttribute('data-state') || '';
  }

  function describe(el) {
    const kind = el.getAttribute('data-chat-flow-kind') || '';
    const slot = el.querySelector(':scope > [data-slot="conversation.chat.node"]');
    const empty = el.firstChild === null || (slot !== null && slot.firstChild === null);
    const hidden = el.hasAttribute('hidden');
    const ariaHidden = el.getAttribute('aria-hidden') === 'true';
    const turnProcessHidden = el.hasAttribute('data-turn-process-hidden');
    return {
      el,
      key: rowKey(el),
      kind,
      think: el.querySelector('[data-variant="think"]') !== null,
      nested: el.parentElement?.closest('[data-chat-flow-kind]') !== null,
      state: toolState(el, kind),
      hidden,
      ariaHidden,
      turnProcessHidden,
      concealed: hidden || ariaHidden || turnProcessHidden,
      empty,
    };
  }

  function scoped(el, scroller) {
    return !!el && el.closest('[data-conversation-content]') === body &&
      el.closest('[data-conversation-scroll]') === scroller && !el.closest('[data-composer-seat]');
  }

  function findContainers(scroller) {
    const out = [];
    const flows = Array.from(scroller.querySelectorAll('[data-chat-flow]')).filter(el => scoped(el, scroller));
    const column = flows.find(el => !el.matches('[data-step-process-content]') && !el.closest('[data-chat-group-key]'));
    if (column) {
      const anchor = column.querySelector(':scope > [data-slot="conversation.chat.flow"]');
      out.push({ container: anchor ?? column, scope: 'main' });
      const seen = new Set();
      for (const el of column.querySelectorAll('[data-step-process-content][data-chat-flow]')) {
        if (!scoped(el, scroller)) continue;
        const group = el.closest('[data-chat-group-key]');
        if (!group || !column.contains(group)) continue;
        const raw = group.getAttribute('data-chat-group-key') || '';
        let scope = `group:${raw}`;
        let n = 2;
        while (seen.has(scope)) scope = `group:${raw}#${n++}`;
        seen.add(scope);
        out.push({ container: el, scope });
      }
    }
    return out;
  }

  function acquire(el) {
    if (owned.has(el)) return owned.get(el);
    const saved = { inert: inertOf(el), addedId: null };
    owned.set(el, saved);
    resize.observe(el);
    return saved;
  }

  function ensureId(el, saved) {
    if (!el.hasAttribute('id')) {
      const id = `${prefix}-m${++idSeq}`;
      el.setAttribute('id', id);
      saved.addedId = id;
    }
    return el.getAttribute('id');
  }

  function releaseElement(el) {
    const saved = owned.get(el);
    if (!saved) return;
    owned.delete(el);
    resize.unobserve(el);
    el.removeAttribute('data-dshm-member');
    el.removeAttribute('data-dshm-collapsed');
    el.removeAttribute('data-dshm-head');
    applyInert(el, saved.inert);
    if (saved.addedId !== null && el.getAttribute('id') === saved.addedId) el.removeAttribute('id');
  }

  function createRecord() {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'dshm-summary';
    button.setAttribute('data-dshm-summary', '');
    button.setAttribute('aria-expanded', 'false');
    const arrow = doc.createElement('span');
    arrow.className = 'dshm-arrow';
    arrow.setAttribute('data-dshm-arrow', '');
    arrow.setAttribute('aria-hidden', 'true');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of [['viewBox', '0 0 12 12'], ['width', '12'], ['height', '12'], ['fill', 'none'],
      ['aria-hidden', 'true'], ['focusable', 'false'], ['stroke', 'currentColor'], ['stroke-width', '1.6'],
      ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(name, value);
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4.25 2.25 7.75 6l-3.5 3.75');
    svg.appendChild(path);
    arrow.appendChild(svg);
    const text = doc.createElement('span');
    text.className = 'dshm-summary-text';
    text.setAttribute('data-dshm-summary-text', '');
    button.append(arrow, text);
    const rec = {
      button, text, arrow, scope: '', keys: new Set(), members: [], head: null, parts: [], states: [], count: 0,
      open: false, masks: new Map(), container: null, onClick: null, rendered: null,
    };
    rec.onClick = () => {
      if (dead) return;
      const open = state.toggle({ scope: rec.scope, keys: [...rec.keys] });
      applyState(rec, open);
    };
    button.addEventListener('click', rec.onClick);
    return rec;
  }

  function removeRecord(rec) {
    if (rec.onClick && rec.button) rec.button.removeEventListener('click', rec.onClick);
    rec.onClick = null;
    restoreMasks(rec);
    if (rec.button?.parentNode) rec.button.parentNode.removeChild(rec.button);
    records.delete(rec);
  }

  function restoreMasks(rec) {
    for (const [el, saved] of rec.masks) {
      applyInert(el, saved.inert);
    }
    rec.masks.clear();
  }

  function syncMasks(rec) {
    const targets = rec.head ? Array.from(rec.head.children).filter(el => el !== rec.button) : [];
    for (const [el, saved] of [...rec.masks]) {
      if (targets.includes(el)) continue;
      applyInert(el, saved.inert);
      rec.masks.delete(el);
    }
    for (const el of targets) {
      if (!rec.masks.has(el)) rec.masks.set(el, { inert: inertOf(el) });
    }
  }

  // The summary text is the button's whole accessible name. A neutral summary
  // stays one plain text node (compact single-line ellipsis). An abnormal one
  // renders the neutral base plus one unbreakable span per status token so the
  // status words can wrap instead of being clipped at narrow widths. Only
  // fixed locale words and counts are written here, never native row text.
  function writeSummary(rec) {
    const segments = summarizeSegments(rec.parts, label, rec.states);
    if (rec.rendered === segments.text) return;
    rec.rendered = segments.text;
    if (segments.states.length === 0) {
      rec.text.replaceChildren(doc.createTextNode(segments.base));
      return;
    }
    const base = doc.createElement('span');
    base.setAttribute('data-dshm-summary-base', '');
    base.textContent = segments.base;
    const nodes = [base];
    for (const item of segments.states) {
      nodes.push(doc.createTextNode(' · '));
      const token = doc.createElement('span');
      token.setAttribute('data-dshm-summary-state', item.state);
      token.textContent = item.text;
      nodes.push(token);
    }
    rec.text.replaceChildren(...nodes);
  }

  function writeButton(rec) {
    const { button } = rec;
    const expanded = rec.open ? 'true' : 'false';
    if (button.getAttribute('aria-expanded') !== expanded) button.setAttribute('aria-expanded', expanded);
    writeSummary(rec);
    const status = rec.states[0]?.state ?? '';
    if (status) {
      if (button.getAttribute('data-dshm-status') !== status) button.setAttribute('data-dshm-status', status);
    } else if (button.hasAttribute('data-dshm-status')) {
      button.removeAttribute('data-dshm-status');
    }
    const hint = label(rec.open ? 'mergeCollapse' : 'mergeExpand', rec.open ? '收起明细' : '展开明细');
    if (button.title !== hint) button.title = hint;
    const controls = rec.members.map(el => el.id).filter(Boolean).join(' ');
    if (button.getAttribute('aria-controls') !== controls) button.setAttribute('aria-controls', controls);
    const firstKind = rec.members[0]?.getAttribute('data-chat-flow-kind') || '';
    if (button.getAttribute('data-dshm-first-kind') !== firstKind) button.setAttribute('data-dshm-first-kind', firstKind);
  }

  function applyCollapse(rec, collapsed) {
    for (const el of rec.members) {
      const saved = owned.get(el);
      if (!saved) continue;
      const isHead = el === rec.head;
      toggleAttr(el, 'data-dshm-collapsed', collapsed);
      if (isHead) {
        // The summary button is a descendant of the head: never make the head
        // itself inert. Mask only its native child subtree.
        continue;
      }
      if (collapsed) {
        applyInert(el, true);
      } else {
        applyInert(el, saved.inert);
      }
    }
    for (const [el, saved] of rec.masks) {
      if (collapsed) {
        applyInert(el, true);
      } else {
        applyInert(el, saved.inert);
      }
    }
  }

  function updateDetails(rec) {
    if (!rec.button) return;
    let total = 0;
    if (rec.open && rec.button.isConnected && rec.head?.isConnected) {
      const buttonHeight = rec.button.getBoundingClientRect().height;
      const headRect = rec.head.getBoundingClientRect();
      total = Math.max(0, headRect.height - buttonHeight);
      for (const el of rec.members) if (el !== rec.head) total += el.getBoundingClientRect().height;
      total = Math.round(total * 100) / 100;
    }
    const value = `${total}px`;
    if (rec.button.style.getPropertyValue('--dshm-details') !== value) rec.button.style.setProperty('--dshm-details', value);
  }

  function applyState(rec, open) {
    rec.open = open;
    writeButton(rec);
    applyCollapse(rec, !open);
    updateDetails(rec);
    if (!open && rec.button.isConnected && rec.button.ownerDocument.activeElement !== rec.button) {
      rec.button.focus({ preventScroll: true });
    }
  }

  function cleanupAll() {
    for (const rec of [...records]) removeRecord(rec);
    for (const el of [...owned.keys()]) releaseElement(el);
    state.reset();
  }

  function reconcile() {
    if (dead) return;
    const session = body.getAttribute('data-conversation-session') || '';
    const valid = root.isConnected && native.isConnected && body.dataset.conversationVariant === 'main' &&
      body.contains(root) && body.contains(native) && !!session;
    if (!valid) { cleanupAll(); currentSession = null; return; }
    if (session !== currentSession) { cleanupAll(); currentSession = session; }
    const scroller = native.querySelector('[data-conversation-scroll]');
    if (!scroller || scroller.closest('[data-conversation-content]') !== body) { cleanupAll(); return; }

    const planned = [];
    for (const { container, scope } of findContainers(scroller)) {
      const rows = Array.from(container.children).map(describe);
      for (const group of planContainer(rows, scope)) {
        planned.push({ ...group, container, members: group.members.map(member => ({ ...member, el: rows[member.index].el })) });
      }
    }
    const live = state.reconcile(session, planned);

    // Pair new groups with existing records by overlapping member keys. This
    // keeps the same button/listener (and its focus) across appends and
    // removals, and carries open/closed state through state.reconcile.
    const pairs = [];
    for (let i = 0; i < live.length; i++) {
      for (const rec of records) {
        if (rec.scope !== live[i].scope) continue;
        let overlap = 0;
        for (const key of live[i].keys) if (rec.keys.has(key)) overlap++;
        if (overlap > 0) pairs.push({ i, rec, overlap });
      }
    }
    pairs.sort((a, b) => b.overlap - a.overlap);
    const matched = new Map();
    const reused = new Set();
    for (const { i, rec } of pairs) {
      if (matched.has(i) || reused.has(rec)) continue;
      matched.set(i, rec);
      reused.add(rec);
    }
    for (const rec of [...records]) if (!reused.has(rec)) removeRecord(rec);

    const desired = new Set();
    for (let i = 0; i < live.length; i++) {
      const group = live[i];
      const rec = matched.get(i) ?? createRecord();
      if (!records.has(rec)) records.add(rec);
      rec.scope = group.scope;
      rec.keys = new Set(group.keys);
      rec.members = group.members.map(member => member.el);
      rec.parts = group.parts.map(part => ({ ...part }));
      rec.states = group.states.map(item => ({ ...item }));
      rec.count = group.count;
      rec.container = group.container;
      rec.head = rec.members[0];
      for (const el of rec.members) {
        desired.add(el);
        const saved = acquire(el);
        if (!el.hasAttribute('data-dshm-member')) el.setAttribute('data-dshm-member', '');
        toggleAttr(el, 'data-dshm-head', el === rec.head);
        ensureId(el, saved);
      }
      const button = rec.button;
      if (!(button.parentNode === rec.head && rec.head.firstChild === button)) {
        const focused = doc.activeElement === button;
        rec.head.insertBefore(button, rec.head.firstChild);
        if (focused) button.focus({ preventScroll: true });
      }
      syncMasks(rec);
      rec.open = group.open;
      writeButton(rec);
      applyCollapse(rec, !rec.open);
    }
    for (const [el] of [...owned]) if (!desired.has(el)) releaseElement(el);
    for (const rec of records) updateDetails(rec);
  }

  function run() {
    if (dead) return;
    try { reconcile(); } catch (error) { console.warn('DSHOME: process merge update skipped', error); }
  }

  function schedule() {
    if (queued || dead) return;
    queued = true;
    Promise.resolve().then(() => {
      queued = false;
      if (!dead) run();
    });
  }

  const resize = new win.ResizeObserver(() => {
    if (dead) return;
    for (const rec of records) if (rec.open) updateDetails(rec);
  });

  const nativeObserver = new win.MutationObserver(mutations => {
    if (dead) return;
    const ours = node => node.nodeType === 1 && node.hasAttribute('data-dshm-summary');
    for (const mutation of mutations) {
      // Our own summary subtree never participates in planning.
      if (mutation.target?.nodeType === 1 && mutation.target.closest?.('[data-dshm-summary]')) continue;
      if (mutation.type === 'childList') {
        const added = [...mutation.addedNodes], removed = [...mutation.removedNodes];
        // Ignore our own button insertion/move; a React removal of it has no
        // added node and must still schedule a rebuild.
        if (added.length > 0 && added.every(ours) && removed.every(ours)) continue;
      }
      schedule();
      return;
    }
  });
  const bodyObserver = new win.MutationObserver(() => { if (!dead) schedule(); });

  function dispose() {
    if (dead) return;
    dead = true;
    nativeObserver.disconnect();
    bodyObserver.disconnect();
    resize.disconnect();
    for (const rec of [...records]) removeRecord(rec);
    for (const el of [...owned.keys()]) releaseElement(el);
    state.dispose();
  }

  try {
    nativeObserver.observe(native, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'data-turn-process-hidden', 'data-chat-flow-kind',
        'data-chat-group-key', 'data-chat-group-part', 'data-chat-flow-key', 'data-chat-anchor-key',
        'data-chat-node-key', 'data-step-process-content', 'data-chat-flow', 'data-state'],
    });
    bodyObserver.observe(body, { attributes: true, attributeFilter: ['data-conversation-session', 'data-conversation-variant'] });
    reconcile();
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
