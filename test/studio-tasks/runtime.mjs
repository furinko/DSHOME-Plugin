// Minimal deterministic React hooks runtime for the Studio client tests.
// It exercises the actual component functions (state, refs, effects, cleanup,
// functional updates) without a DOM, browser or packaged profile.
export const tick = async (n = 1) => {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve));
};
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createRuntime() {
  const Fragment = Symbol('Fragment');
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const instances = new Map(), typeIds = new WeakMap();
  let nextTypeId = 1, nextId = 1, active = null, seen = new Set(), root = null, rendered = null;
  let pending = [], dirty = false;
  const typeId = type => {
    if (!typeIds.has(type)) typeIds.set(type, nextTypeId++);
    return typeIds.get(type);
  };
  function cleanupInstance(inst) {
    for (const hook of inst.hooks) {
      if (typeof hook?.cleanup === 'function') {
        try { hook.cleanup(); } catch { /* test runtime */ }
        hook.cleanup = null;
      }
    }
  }
  function renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${path}/${index}`)).filter(child => child !== null);
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (typeof node !== 'object') return null;
    if (node.type === Fragment) return renderNode(node.children, path);
    if (typeof node.type === 'function') {
      const key = `${path}:${typeId(node.type)}`;
      let inst = instances.get(key);
      if (!inst) { inst = { hooks: [] }; instances.set(key, inst); }
      seen.add(key);
      inst.hook = 0;
      const previous = active;
      active = inst;
      try {
        return renderNode(node.type({ ...node.props, children: node.children }), key);
      } finally {
        active = previous;
      }
    }
    const children = renderNode(node.children, `${path}/c`);
    return {
      type: node.type, props: node.props || {}, path,
      children: Array.isArray(children) ? children : (children === null ? [] : [children]),
    };
  }
  const slot = () => {
    const inst = active, index = inst.hook++;
    return [inst, index];
  };
  const React = {
    Fragment, createElement: h,
    useState(initial) {
      const [inst, index] = slot();
      if (!(index in inst.hooks)) inst.hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
      const state = inst.hooks[index];
      if (!state.setter) {
        state.setter = value => {
          const next = typeof value === 'function' ? value(state.value) : value;
          if (!Object.is(next, state.value)) { state.value = next; dirty = true; }
        };
      }
      return [state.value, state.setter];
    },
    useRef(initial) {
      const [inst, index] = slot();
      if (!(index in inst.hooks)) inst.hooks[index] = { current: initial };
      return inst.hooks[index];
    },
    useEffect(fn, deps) {
      const [inst, index] = slot();
      const effect = inst.hooks[index] || (inst.hooks[index] = { deps: undefined, cleanup: null });
      const changed = effect.deps === undefined || deps === undefined || deps.length !== effect.deps.length
        || deps.some((value, i) => !Object.is(value, effect.deps[i]));
      if (changed) pending.push({ effect, fn, deps });
    },
    useLayoutEffect(fn, deps) { return React.useEffect(fn, deps); },
    useCallback(fn) { slot(); return fn; },
    useMemo(fn) { slot(); return fn(); },
    useId() {
      const [inst, index] = slot();
      if (!(index in inst.hooks)) inst.hooks[index] = { id: `r${nextId++}` };
      return inst.hooks[index].id;
    },
    useSyncExternalStore(_subscribe, read) { slot(); return read(); },
  };
  function flushOnce() {
    dirty = false;
    seen = new Set();
    pending = [];
    rendered = root ? renderNode(root, 'root') : null;
    for (const [key, inst] of [...instances]) {
      if (!seen.has(key)) {
        cleanupInstance(inst);
        instances.delete(key);
      }
    }
    const jobs = pending;
    pending = [];
    for (const job of jobs) {
      if (typeof job.effect.cleanup === 'function') {
        try { job.effect.cleanup(); } catch { /* test runtime */ }
        job.effect.cleanup = null;
      }
      job.effect.deps = job.deps;
      const cleanup = job.fn();
      if (typeof cleanup === 'function') job.effect.cleanup = cleanup;
    }
  }
  function flush(limit = 30) {
    let count = 0;
    do { flushOnce(); count++; } while (dirty && count < limit);
    return rendered;
  }
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.children);
  };
  const elements = () => {
    const out = [];
    (function walk(node) {
      if (node == null || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      out.push(node);
      walk(node.children);
    })(rendered);
    return out;
  };
  return {
    React, h,
    mount(element) { root = element; flush(); return rendered; },
    update(element) { root = element; flush(); return rendered; },
    flush,
    async settle(n = 6) {
      for (let i = 0; i < n; i++) { flush(); await tick(1); }
      flush();
    },
    unmount() {
      for (const inst of instances.values()) cleanupInstance(inst);
      instances.clear();
      root = null;
      rendered = null;
      pending = [];
    },
    all(predicate) { return elements().filter(predicate); },
    find(predicate) { return elements().find(predicate); },
    elements,
    textOf,
    text: () => textOf(rendered),
    button(label) { return elements().find(node => node.type === 'button' && textOf(node).trim() === label); },
    buttonAria(label) { return elements().find(node => node.type === 'button' && node.props['aria-label'] === label); },
    buttons() { return elements().filter(node => node.type === 'button'); },
    inputs() { return elements().filter(node => ['input', 'select', 'textarea'].includes(node.type)); },
    click(node) {
      if (!node || node.props.disabled) return false;
      node.props.onClick?.({ preventDefault() {}, stopPropagation() {} });
      return true;
    },
    change(node, value) {
      if (node.props.type === 'checkbox') node.props.onChange({ target: { checked: value } });
      else node.props.onChange({ target: { value } });
    },
  };
}
