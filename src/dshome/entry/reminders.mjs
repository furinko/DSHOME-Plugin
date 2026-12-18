import { mainSession } from './bridge.mjs';

const defaults = Object.freeze({ enabled: true, notifyOnTurnCompletion: true, notifyOnBackground: true,
  notifyOnApproval: true, notifyOnUserQuestion: true, sound: false });
const key = 'dshome-plugin.notify.v2';
export const switches = Object.keys(defaults);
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
    if (pending && pending.key !== old?.pendingInteraction?.key) {
      if (pending.kind === 'approval' && prefs.notifyOnApproval) return 'notifyOnApproval';
      if (['question', 'plan-review'].includes(pending.kind) && prefs.notifyOnUserQuestion) return 'notifyOnUserQuestion';
    }
    if (old?.running === true && status.running === false) {
      if (id === current && prefs.notifyOnTurnCompletion) completion = 'notifyOnTurnCompletion';
      if (id !== current && prefs.notifyOnBackground) completion ??= 'notifyOnBackground';
    }
  }
  return completion ?? null;
}

export function createReminders(ctx, browser) {
  const status = ctx.uiSession.sessionStatus, generation = ctx.connection.generation;
  let baseline = status.getSnapshot(), carrier = generation.getSnapshot();
  let state = { prefs: preferences(browser), event: null }, audio, timeout, lastSound = -Infinity;
  const listeners = new Set();
  function update(change) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function chime() {
    try {
      audio ??= new browser.AudioContext();
      if (audio.state !== 'running') { update({ muted: true }); return; }
      const gain = audio.createGain(), oscillator = audio.createOscillator(), at = audio.currentTime;
      oscillator.frequency.setValueAtTime(660, at);
      oscillator.frequency.setValueAtTime(880, at + 0.09);
      gain.gain.setValueAtTime(0.035, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at); oscillator.stop(at + 0.23);
      update({ muted: false });
    } catch { update({ muted: true }); }
  }
  function sync() {
    const next = generation.getSnapshot(), snapshot = status.getSnapshot();
    if (!next || next.signal?.aborted || next !== carrier) {
      baseline = snapshot; carrier = next;
      if (state.event) update({ event: null });
      return;
    }
    const id = mainSession(ctx.sessions.list.getSnapshot(), ctx.layout.panelInfo.getSnapshot());
    const event = notification(baseline, snapshot, id, state.prefs);
    baseline = snapshot;
    if (!event) return;
    update({ event });
    clearTimeout(timeout);
    timeout = setTimeout(() => update({ event: null }), 8000);
    if (state.prefs.sound && Date.now() - lastSound >= 5000) { lastSound = Date.now(); chime(); }
  }
  const stop = [status.subscribe(sync), generation.subscribe(sync)];
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => state,
    change(field, value) {
      if (!switches.includes(field) || typeof value !== 'boolean') return;
      const prefs = { ...state.prefs, [field]: value };
      let failed = false;
      try { browser.localStorage.setItem(key, JSON.stringify(prefs)); }
      catch { failed = true; }
      update({ prefs, failed, event: null });
      if (field === 'sound' && value && prefs.enabled) chime();
    },
    dispose() {
      for (const off of stop) off();
      clearTimeout(timeout);
      listeners.clear();
      return audio?.close().catch(() => {});
    },
  };
}
