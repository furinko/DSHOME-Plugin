import { foldEn, foldZh, processKinds, reconcile, runs, summary } from './model.mjs';
export { foldEn, foldZh };
export { foldCss } from './style.mjs';

const content = '[data-conversation-content]';
const toolRoot = '[data-program-call],[data-inspect-scope]';
const marker = '[data-dshm-summary]';
const hiddenTree = '[hidden],[aria-hidden="true"]';
let serial = 0;

// Only direct seats in a chat flow count. A native process group separates its
// neighbours and owns a separate flow with its own stable key space.
function collect(native, body, focused) {
  const port = native.querySelector('[data-conversation-scroll]');
  let column;
  for (const el of port?.querySelectorAll('[data-chat-flow]:not([data-step-process-content])') ?? []) {
    if (el.closest(content) === body && !el.closest('[data-composer-seat],[data-chat-flow-kind]')) {
      column = el;
      break;
    }
  }
  if (!column) return [];
  const main = column.querySelector(':scope > [data-slot="conversation.chat.flow"]') ?? column;

  function scan(flow, scope) {
    return runs(Array.from(flow.children, el => {
      const { chatFlowKind: kind, chatTurn: turn, chatFlowKey, chatAnchorKey } = el.dataset;
      // Folded rows carry our own `inert`; only native hiding removes a row.
      if (!processKinds.includes(kind) || el.matches('[data-turn-process-hidden]') || el.closest(hiddenTree)) return null;
      const slot = el.querySelector(':scope > [data-slot="conversation.chat.node"]') ?? el;
      if (!slot.firstChild || (slot.childNodes.length === 1 && slot.firstChild.matches?.(marker))) return null;
      if (slot.querySelector('[data-variant="think"],[data-conversation-content],[data-composer-seat]')) return null;
      const id = chatAnchorKey || chatFlowKey;
      const key = id ? JSON.stringify([scope, id]) : el;
      const state = kind === 'tool-call' ? slot.querySelector(toolRoot)?.dataset.state : undefined;
      return { el, key, kind, turn, state, focused: el.contains(focused) && !focused.matches(marker) };
    }));
  }

  const groups = scan(main, null);
  for (const child of main.children) {
    if (!child.hasAttribute('data-chat-group-key')) continue;
    const processBody = child.querySelector(':scope > [data-step-process-body]');
    if (child.matches(hiddenTree) || processBody?.matches(hiddenTree)) continue;
    const nested = processBody?.querySelector(':scope > [data-step-process-content][data-chat-flow]');
    if (nested) groups.push(...scan(nested, child.dataset.chatGroupKey));
  }
  return groups;
}

function writeSummary(button, rows, t) {
  const { base, tokens } = summary(rows, t);
  const label = [base, ...tokens.map(token => token.text)].join(' · ');
  if (button.textContent === label) return;
  if (tokens.length) button.dataset.dshmStatus = tokens[0].key;
  else delete button.dataset.dshmStatus;
  const text = button.ownerDocument.createElement('span');
  text.dataset.dshmSummaryText = '';
  text.textContent = base;
  for (const token of tokens) {
    const span = button.ownerDocument.createElement('span');
    span.dataset.dshmSummaryState = token.key;
    span.textContent = token.text;
    text.append(' · ', span);
  }
  button.replaceChildren(text);
}

// One lease per main session and language. Never reparent a React child or
// own its disclosure state. Inert and ID restoration only cover our additions.
export function connectFold({ root, native, sessionId, locale, t }) {
  const body = root.closest(content), doc = root.ownerDocument, win = doc.defaultView;
  const Observer = win?.MutationObserver;
  const current = () => root.isConnected && root.contains(native) && root.hasAttribute('data-dh-chat') &&
    body?.dataset.conversationVariant === 'main' && body.dataset.conversationSession === sessionId;
  if (!Observer || !sessionId || !current()) return () => {};

  const dictionary = String(locale).startsWith('en') ? foldEn : foldZh;
  const labels = Object.fromEntries(Object.entries(dictionary).map(([key, fallback]) => {
    const value = t?.(key);
    return [key, value && value !== key ? value : fallback];
  }));
  const translate = key => labels[key];
  const owned = new Map(), inert = new Set();
  let records = new Map(), frame = null, disposed = false;

  function render() {
    const members = new Set(), mask = new Set();
    for (const [button, { rows, open }] of records) {
      const head = rows[0].el;
      if (button !== head.firstChild) head.prepend(button);
      for (const { el } of rows) {
        members.add(el);
        if (!owned.has(el)) {
          const id = el.hasAttribute('id') ? null : `dshm-${++serial}`;
          if (id) el.id = id;
          owned.set(el, id);
        }
        el.toggleAttribute('data-dshm-member', true);
        el.toggleAttribute('data-dshm-head', el === head);
        el.toggleAttribute('data-dshm-tail', el === rows.at(-1).el);
        el.toggleAttribute('data-dshm-collapsed', !open);
        if (!open && el !== head) mask.add(el);
      }
      if (!open) for (const child of head.children) if (child !== button) mask.add(child);
      writeSummary(button, rows, translate);
      if (button.getAttribute('aria-expanded') !== String(open)) {
        button.title = translate(open ? 'mergeCollapse' : 'mergeExpand');
        button.setAttribute('aria-expanded', String(open));
      }
      const controls = rows.map(row => row.el.id).join(' ');
      if (button.getAttribute('aria-controls') !== controls) button.setAttribute('aria-controls', controls);
    }
    for (const [el, id] of owned) {
      if (members.has(el)) continue;
      if (id && el.id === id) el.removeAttribute('id');
      for (const attr of ['member', 'head', 'tail', 'collapsed']) el.removeAttribute('data-dshm-' + attr);
      owned.delete(el);
    }
    for (const el of inert) {
      if (mask.has(el)) continue;
      el.removeAttribute('inert');
      inert.delete(el);
    }
    for (const el of mask) {
      if (el.hasAttribute('inert')) continue;
      el.setAttribute('inert', '');
      inert.add(el);
    }
  }

  function update() {
    const focused = doc.activeElement;
    const groups = reconcile(collect(native, body, focused), records.values(), focused);
    const next = new Map();
    for (const group of groups) {
      if (!group.button) {
        group.button = doc.createElement('button');
        group.button.type = 'button';
        group.button.dataset.dshmSummary = '';
      }
      next.set(group.button, group);
    }
    for (const button of records.keys()) if (!next.has(button)) button.remove();
    records = next;
    render();
    if (records.has(focused) && doc.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  function toggle(event) {
    const button = event.target.closest?.(marker);
    const group = records.get(button);
    if (disposed || !group || !current()) return;
    if (group.open) button.focus({ preventScroll: true });
    group.open = !group.open;
    render();
    if (group.open) {
      const failed = group.rows.find(row => row.state === 'error');
      if (failed) win.requestAnimationFrame(() => {
        if (!disposed && current() && records.get(button)?.open) failed.el.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      });
    }
  }

  function schedule() {
    if (disposed || frame != null) return;
    frame = win.requestAnimationFrame(() => {
      frame = null;
      if (disposed) return;
      if (!current()) return dispose();
      update();
    });
  }
  function relevant({ target, attributeName, addedNodes }) {
    if (target.closest('[data-composer-seat],[data-dshm-summary],[data-chat-aside],[data-text-interaction-surface]') ||
        target.closest(content) !== body) return false;
    if (attributeName !== 'hidden' && target.closest(hiddenTree)) return false;
    if (attributeName === 'data-state') return target.matches(toolRoot);
    if (addedNodes.length === 1 && records.has(addedNodes[0])) return false;
    const seat = target.closest('[data-chat-flow-kind]');
    if (!seat) return attributeName === 'hidden' || !!target.closest('[data-chat-flow]');
    return seat === target || processKinds.includes(seat.dataset.chatFlowKind);
  }
  const observer = new Observer(changes => {
    if (disposed) return;
    if (!current()) return dispose();
    if (changes.some(relevant)) schedule();
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (frame != null) win.cancelAnimationFrame(frame);
    frame = null;
    observer.disconnect();
    native.removeEventListener('click', toggle);
    for (const button of records.keys()) button.remove();
    records.clear();
    render();
  }

  try {
    update();
    native.addEventListener('click', toggle);
    observer.observe(native, { childList: true, subtree: true, attributeFilter: [
      'hidden', 'aria-hidden', 'data-turn-process-hidden', 'data-chat-flow-kind', 'data-chat-turn',
      'data-chat-flow-key', 'data-chat-anchor-key', 'data-chat-group-key', 'data-step-process-content', 'data-slot',
      'data-conversation-scroll', 'data-chat-flow', 'data-variant', 'data-inspect-scope', 'data-program-call', 'data-state',
    ] });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
