const defaults = Object.freeze({ enabled: true, notifyOnTurnCompletion: true, notifyOnBackground: true,
  notifyOnApproval: true, notifyOnUserQuestion: true, sound: false });
const key = 'dshome-plugin.notify.v2';
const switches = Object.keys(defaults);
export const reminderGroups = {
  endings: ['notifyOnTurnCompletion', 'notifyOnBackground'],
  requests: ['notifyOnApproval', 'notifyOnUserQuestion'],
  audioPrefs: ['sound'],
};
export function reminderStatus(prefs, muted) {
  if (!prefs.enabled) return 'paused';
  if (![...reminderGroups.endings, ...reminderGroups.requests].some(key => prefs[key])) return 'noEvents';
  if (!prefs.sound) return 'silent';
  return muted ? 'muted' : 'soundOn';
}

function preferences(browser) {
  const result = { ...defaults };
  try {
    const store = browser.localStorage;
    const saved = JSON.parse(store.getItem(key) ?? store.getItem('dshome-plugin.notify.v1') ?? '{}');
    for (const name of switches) if (typeof saved?.[name] === 'boolean') result[name] = saved[name];
  } catch { /* Keep the old key and any malformed value untouched. */ }
  return result;
}

// Compare the official projections, not message text, tool arguments or DOM.
// Never synthesize a completion from a missing row or an initial snapshot.
export function notification(before, after, current, prefs) {
  if (!prefs.enabled || !before || !after) return null;
  let completion;
  for (const [id, status] of after) {
    const old = before.get(id), pending = status.pendingInteraction;
    if (!old) continue;
    if (pending && pending.key !== old.pendingInteraction?.key) {
      if (pending.kind === 'approval' && prefs.notifyOnApproval) return 'notifyOnApproval';
      if (['question', 'plan-review'].includes(pending.kind) && prefs.notifyOnUserQuestion) return 'notifyOnUserQuestion';
    }
    if (old.running === true && status.running === false) {
      if (id === current && prefs.notifyOnTurnCompletion) completion = 'notifyOnTurnCompletion';
      if (id !== current && prefs.notifyOnBackground) completion ??= 'notifyOnBackground';
    }
  }
  return completion ?? null;
}

// rc.5 retains both rows briefly during a session switch. Only a unique
// main view in the conversation panel may report a foreground completion.
function currentSession(ctx) {
  if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) return;
  const rows = Object.values(ctx.sessions.list.getSnapshot().byId)
    .filter(row => row.retainedBy?.mainView > 0 && !row.removed);
  if (rows.length === 1) return rows[0].id;
}

export function createReminders(browser) {
  let state = { prefs: preferences(browser), event: null, connected: false };
  let audio, timeout, resuming = null, lastSound = -Infinity, disposed = false;
  const listeners = new Set();
  function update(change) {
    if (disposed) return;
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function play() {
    if (disposed || !audio || audio.state !== 'running') return;
    try {
      const gain = audio.createGain(), oscillator = audio.createOscillator(), at = audio.currentTime;
      oscillator.frequency.setValueAtTime(660, at);
      oscillator.frequency.setValueAtTime(880, at + 0.09);
      gain.gain.setValueAtTime(0.035, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at); oscillator.stop(at + 0.23);
      lastSound = Date.now();
      if (state.muted) update({ muted: false });
    } catch { update({ muted: true }); }
  }
  function chime() {
    if (disposed) return;
    try {
      audio ??= new browser.AudioContext();
      if (audio.state === 'running') { play(); return; }
      if (audio.state === 'suspended' && typeof audio.resume === 'function') {
        if (resuming) return;
        resuming = Promise.resolve(audio.resume()).then(() => {
          if (disposed || !audio) return;
          if (audio.state !== 'running') update({ muted: true });
          else if (state.prefs.sound && state.prefs.enabled) play();
        }, () => {
          update({ muted: true });
        }).finally(() => {
          resuming = null;
        });
        return;
      }
      update({ muted: true });
    } catch { update({ muted: true }); }
  }

  function observe(ctx) {
    const status = ctx.uiSession.sessionStatus, generation = ctx.connection.generation;
    let baseline, carrier;
    function sync() {
      if (disposed) return;
      const next = generation.getSnapshot(), snapshot = status.getSnapshot();
      const connected = !!next && !next.signal?.aborted;
      if (!connected || next !== carrier) {
        baseline = connected ? snapshot : null;
        carrier = next;
        browser.clearTimeout(timeout);
        update({ event: null, connected });
        return;
      }
      const event = notification(baseline, snapshot, currentSession(ctx), state.prefs);
      baseline = snapshot;
      if (!event) return;
      browser.clearTimeout(timeout);
      timeout = browser.setTimeout(() => update({ event: null }), 8000);
      update({ event });
      if (state.prefs.sound && Date.now() - lastSound >= 5000) chime();
    }
    sync();
    const offStatus = status.subscribe(sync), offGeneration = generation.subscribe(sync);
    return () => {
      offStatus();
      offGeneration();
      browser.clearTimeout(timeout);
      update({ connected: false, event: null });
    };
  }

  return {
    observe,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => state,
    change(field, value) {
      if (disposed || !switches.includes(field) || typeof value !== 'boolean') return;
      const prefs = { ...state.prefs, [field]: value };
      let failed = false;
      try { browser.localStorage.setItem(key, JSON.stringify(prefs)); }
      catch { failed = true; }
      browser.clearTimeout(timeout);
      update({ prefs, failed, event: null });
      if (field === 'sound' && value && prefs.enabled) chime();
    },
    dispose() {
      if (disposed) return Promise.resolve();
      disposed = true;
      resuming = null;
      browser.clearTimeout(timeout);
      listeners.clear();
      const old = audio;
      audio = null;
      return old?.close().catch(() => {});
    },
  };
}
