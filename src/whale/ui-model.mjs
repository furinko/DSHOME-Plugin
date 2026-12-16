// A UI session owns its draft. Neither remounting a pane nor changing the
// selected DSH session gives an old network reply a new destination.
export function createWhaleBook({ current, connection, t }) {
  const sessions = new Map(), listeners = new Set();
  let selected, generation, remote, task, disposed = false, unavailable = '';
  const blank = () => ({ scenes: [], scene: null, edit: null, intent: '', error: '', notice: '', busy: '' });
  let state = blank();
  function publish(change) {
    state = { ...state, ...change, sessionId: selected, connected: !!remote && !!generation && !generation.signal?.aborted };
    for (const f of listeners) f();
  }
  const dirty = s => !!(s.intent || s.edit || s.busy === 'saving' || s.recovery);
  function interrupt() {
    const previous = task; task = null; previous?.abort();
    if (state.busy) state = { ...state, busy: '', error: state.busy === 'saving' ? t('uncertain') : '' };
  }
  function sync() {
    if (disposed) return;
    const id = current(), next = connection();
    if (id === selected && next === generation && state.connected === (!!remote && !!next && !next.signal?.aborted)) return;
    interrupt();
    if (selected) {
      if (dirty(state)) sessions.set(selected, state);
      else sessions.delete(selected);
    }
    generation?.signal?.removeEventListener('abort', sync);
    if (generation && generation !== next) {
      // Never attach retained edits to a different transport generation.
      // A user may manually recover their input in the same Session, not replay it.
      for (const [key, old] of sessions) sessions.set(key, { ...blank(), recovery: old.recovery || JSON.stringify({
        intent: old.intent, id: old.scene?.id, revision: old.scene?.revision, edit: old.edit,
      }, null, 2) });
    }
    generation = next; selected = id;
    generation?.signal?.addEventListener('abort', sync, { once: true });
    state = sessions.get(id) || blank(); sessions.delete(id);
    publish({ unavailable });
  }
  function bind(namespace, reason = '') {
    if (disposed) return;
    interrupt(); remote = namespace; unavailable = reason; publish({ unavailable });
    return () => { if (remote === namespace) bind(null); };
  }
  const correct = id => !disposed && !!id && id === selected && id === current() && generation === connection() && !generation?.signal?.aborted;
  function update(id, change) {
    if (!correct(id) || state.busy) return false;
    publish({ error: '', notice: '', ...(change.edit === null ? { latest: null } : {}), ...change }); return true;
  }
  async function run(id, busy, work) {
    if (!correct(id) || task || state.recovery) return;
    const token = task = new AbortController();
    const valid = () => task === token && correct(id) && !token.signal.aborted;
    const check = () => { if (!valid()) throw Error(t('changed')); };
    async function request(command) {
      check();
      if (!remote) throw Error(unavailable || t('offline'));
      const response = await remote.run(id, command, token.signal);
      check();
      if (response?.ok !== true) throw Error(response?.error?.message || t('invalidReply'));
      const value = response.value;
      if (value?.ok !== true) throw Error(value?.error || t('invalidReply'));
      if (command.action === 'list') {
        if (!Array.isArray(value.scenes)) throw Error(t('invalidReply'));
      } else if (!value.scene || value.scene.id !== command.id ||
          (command.expectedRevision !== undefined && !(value.scene.revision > command.expectedRevision))) throw Error(t('invalidReply'));
      return value;
    }
    publish({ busy, error: '', notice: '' });
    try {
      const patch = await work(request); check(); task = null;
      publish({ busy: '', ...patch });
    } catch (e) {
      if (!valid()) return;
      task = null;
      publish({ busy: '', error: [e.message || t('invalidReply'), busy === 'saving' && t('verify')].filter(Boolean).join(' ') });
    }
  }
  function refresh(id, sceneId = state.scene?.id) {
    if (state.edit || state.recovery) return;
    return run(id, 'loading', async request => {
      const { scenes, toolAvailable } = await request({ action: 'list' });
      const scene = sceneId ? (await request({ action: 'get', id: sceneId })).scene : null;
      return { scenes, scene, toolAvailable, loaded: true };
    });
  }
  function save(id, command) {
    const { edit, scene } = state;
    if (!edit || !scene || state.latest || (edit.kind !== command.action && !(edit.kind === 'import' && command.action === 'append'))) return;
    return run(id, 'saving', async request => {
      const { scene: next } = await request({ ...command, id: scene.id, expectedRevision: scene.revision });
      const scenes = state.scenes.map(item => item.id === scene.id ? { id: next.id, title: next.title, revision: next.revision, rowCount: next.rows.length } : item);
      return { scene: next, scenes, edit: null, notice: t('saved') };
    });
  }
  function verify(id) {
    const { edit, scene } = state;
    if (!edit || !scene) return;
    return run(id, 'loading', async request => {
      const { scene: latest } = await request({ action: 'get', id: scene.id });
      return latest.revision === scene.revision ? { latest: null, notice: t('unchanged') } : { latest };
    });
  }
  function readFile(id, file) {
    if (state.edit?.kind !== 'import') return;
    return run(id, 'reading', async () => {
      if (file.size > 1024 * 1024) throw Error(t('tooLarge'));
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      return { edit: { kind: 'import', text } };
    });
  }
  sync();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, getSnapshot: () => state,
    sync, bind, correct, update, refresh, save, verify, readFile,
    hasUnsaved: () => dirty(state) || sessions.size > 0,
    dispose() { disposed = true; interrupt(); generation?.signal?.removeEventListener('abort', sync); listeners.clear(); sessions.clear(); },
  };
}

// Return only a revision, never mirror host draft text in plugin state.
export function emptyDraftRevision(input) {
  return input.phase === 'plain' && input.draft === '' && !input.attachmentIds.length && !input.occurrences.length ? input.draftRev : null;
}

export function stageRequest(seat, sessionId, message, current) {
  if (!current(sessionId) || seat?.sessionId !== sessionId || !seat.actions?.captureInsertion || !seat.actions?.insertText) return false;
  if (!Number.isSafeInteger(seat.revision)) return false;
  const span = seat.actions.captureInsertion();
  if (span.start !== 0 || span.end !== 0 || span.draftRev !== seat.revision || !current(sessionId)) return false;
  return seat.actions.insertText(message, span) === true;
}

export function requestText(t, text, scene) {
  const target = scene ? `${t('revisePrompt')} id=${JSON.stringify(scene.id)}, expectedRevision=${scene.revision}.` : t('createPrompt');
  return `${target}\n${text.trim()}`;
}

export function display(value) {
  if (value == null) return '—';
  return typeof value === 'number' && !Number.isSafeInteger(value) ? String(Number(value.toPrecision(12))) : String(value);
}

export function rowFromInputs(fields, values, invalidNumber) {
  return Object.fromEntries(fields.filter(f => f.type !== 'formula').map(({ key, label, type }) => {
    const raw = values[key] ?? '';
    if (type === 'text') return [key, raw];
    const text = String(raw).trim();
    if (!text) return [key, null];
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) || !Number.isFinite(Number(text))) throw Error(`${label} · ${invalidNumber}`);
    return [key, Number(text) || 0];
  }));
}

// Rank real observations, rather than treating row order as a time series.
// Bars share a zero baseline, including mixed positive/negative measures.
export function comparison(rows, field, dimension) {
  const items = rows.map((row, i) => ({ i, label: dimension && row[dimension.key], value: row[field.key] }))
    .filter(item => Number.isFinite(item.value)).sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 6);
  const values = items.map(item => item.value), min = Math.min(0, ...values), max = Math.max(0, ...values);
  const scale = Math.max(-min, max) || 1, span = max / scale - min / scale || 1;
  const zero = -min / scale / span * 100;
  return items.map(item => {
    const width = Math.abs(item.value / scale) / span * 100;
    return { ...item, zero, width, left: item.value < 0 ? zero - width : zero };
  });
}
