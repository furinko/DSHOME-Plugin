import assert from 'node:assert/strict';
import test from 'node:test';
import { createReminders } from '../../src/dshome/chat/reminders.mjs';

const key = 'dshome-plugin.notify.v2';
const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeBrowser(AudioContext, saved) {
  const data = new Map(Object.entries(saved ?? {}));
  const timers = new Map();
  let serial = 0;
  return {
    localStorage: {
      getItem: k => (data.has(k) ? data.get(k) : null),
      setItem(k, value) { data.set(k, String(value)); },
      removeItem(k) { data.delete(k); },
    },
    AudioContext,
    setTimeout(fn, ms) { const id = ++serial; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    timers,
  };
}

function audioClass(initialState = 'suspended', { hasResume = true } = {}) {
  class FakeAudioContext {
    static instances = [];
    constructor() {
      this.state = initialState;
      this.currentTime = 1;
      this.destination = {};
      this.resumeCalls = 0;
      this.closeCalls = 0;
      this.notes = [];
      FakeAudioContext.instances.push(this);
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() { return this; },
      };
    }
    createOscillator() {
      const self = this;
      return {
        frequency: { setValueAtTime() {} },
        connect(target) { return target; },
        start(at) { self.notes.push({ at, stopped: false }); },
        stop() { self.notes.at(-1).stopped = true; },
      };
    }
    resume() {
      this.resumeCalls++;
      return new Promise((resolve, reject) => {
        this.resolveResume = state => { if (state) this.state = state; resolve(); };
        this.rejectResume = error => reject(error);
      });
    }
    close() {
      this.closeCalls++;
      this.state = 'closed';
      return Promise.resolve();
    }
  }
  if (!hasResume) FakeAudioContext.prototype.resume = undefined;
  return FakeAudioContext;
}

function fakeCtx() {
  let status = new Map([['s1', { running: true }]]);
  const generation = { id: 1, signal: { aborted: false } };
  const listeners = new Set();
  return {
    ctx: {
      uiSession: { sessionStatus: {
        getSnapshot: () => status,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      } },
      connection: { generation: { getSnapshot: () => generation, subscribe: () => () => {} } },
      layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) } },
      sessions: { list: { getSnapshot: () => ({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } }) } },
    },
    complete() {
      status = new Map([['s1', { running: false }]]);
      for (const fn of listeners) fn();
    },
  };
}

test('suspended first chime resumes once across concurrent triggers, plays on resolve and clears muted', async () => {
  const AC = audioClass('suspended');
  const browser = fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) });
  const reminders = createReminders(browser);
  assert.equal(reminders.getSnapshot().prefs.sound, true);

  const session = fakeCtx();
  reminders.observe(session.ctx);
  reminders.change('sound', true);
  reminders.change('sound', true);
  session.complete();
  const audio = AC.instances[0];
  assert.equal(AC.instances.length, 1);
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.notes.length, 0);

  audio.resolveResume('running');
  await flush();
  assert.equal(audio.notes.length, 1);
  assert.equal(audio.notes[0].stopped, true);
  assert.ok(!reminders.getSnapshot().muted);
  assert.equal(reminders.getSnapshot().event, 'notifyOnTurnCompletion');

  // A real completion right after playing is still throttled by lastSound.
  audio.state = 'suspended';
  session.complete();
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.notes.length, 1);
  await reminders.dispose();
});

test('rejected resume marks muted, keeps lastSound unspent, and a later manual toggle plays and clears muted', async () => {
  const AC = audioClass('suspended');
  const browser = fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) });
  const reminders = createReminders(browser);
  const session = fakeCtx();
  reminders.observe(session.ctx);

  reminders.change('sound', true);
  const audio = AC.instances[0];
  assert.equal(audio.resumeCalls, 1);
  audio.rejectResume(new Error('autoplay denied'));
  await flush();
  assert.equal(reminders.getSnapshot().muted, true);
  assert.equal(audio.notes.length, 0);
  assert.equal(browser.timers.size, 0);

  // Failed resume must not spend the 5s throttle: the next completion retries immediately.
  session.complete();
  assert.equal(browser.timers.size, 1);
  assert.equal(audio.resumeCalls, 2);
  audio.resolveResume('running');
  await flush();
  assert.equal(audio.notes.length, 1);
  assert.equal(reminders.getSnapshot().muted, false);
  await reminders.dispose();
});

test('resume resolving to non-running sets muted and a suspended context without resume is muted', async () => {
  const AC = audioClass('suspended');
  const reminders = createReminders(fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) }));
  reminders.change('sound', true);
  const audio = AC.instances[0];
  audio.resolveResume('suspended');
  await flush();
  assert.equal(audio.notes.length, 0);
  assert.equal(reminders.getSnapshot().muted, true);
  await reminders.dispose();

  const NoResume = audioClass('suspended', { hasResume: false });
  const second = createReminders(fakeBrowser(NoResume, { [key]: JSON.stringify({ sound: true }) }));
  second.change('sound', true);
  assert.equal(second.getSnapshot().muted, true);
  assert.equal(NoResume.instances[0].resumeCalls, 0);
  assert.equal(second.getSnapshot().prefs.sound, true);
  await second.dispose();

  const Closed = audioClass('closed');
  const third = createReminders(fakeBrowser(Closed, { [key]: JSON.stringify({ sound: true }) }));
  third.change('sound', true);
  assert.equal(third.getSnapshot().muted, true);
  await third.dispose();

  const Broken = class { constructor() { throw new Error('blocked'); } };
  const fourth = createReminders(fakeBrowser(Broken, { [key]: JSON.stringify({ sound: true }) }));
  fourth.change('sound', true);
  assert.equal(fourth.getSnapshot().muted, true);
  await fourth.dispose();
});

test('a synchronously throwing resume sets muted and does not leave resuming stuck for later attempts', async () => {
  const AC = audioClass('suspended');
  let throwSync = true;
  const origResume = AC.prototype.resume;
  AC.prototype.resume = function () {
    if (throwSync) { this.resumeCalls++; throw new Error('sync InvalidStateError'); }
    return origResume.call(this);
  };
  const reminders = createReminders(fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) }));
  reminders.change('sound', true);
  const audio = AC.instances[0];
  assert.equal(reminders.getSnapshot().muted, true);
  assert.equal(audio.resumeCalls, 1);

  throwSync = false;
  reminders.change('sound', true);
  assert.equal(audio.resumeCalls, 2);
  audio.resolveResume('running');
  await flush();
  assert.equal(audio.notes.length, 1);
  assert.equal(reminders.getSnapshot().muted, false);
  await reminders.dispose();
});

test('resume pending while sound preference is turned off resolves without playing', async () => {
  const AC = audioClass('suspended');
  const reminders = createReminders(fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) }));
  reminders.change('sound', true);
  const audio = AC.instances[0];
  reminders.change('sound', false);
  audio.resolveResume('running');
  await flush();
  assert.equal(audio.notes.length, 0);
  assert.ok(!reminders.getSnapshot().muted);
  await reminders.dispose();
});

test('dispose during pending resume never plays or notifies, closes and releases audio, and is idempotent', async () => {
  const AC = audioClass('suspended');
  const reminders = createReminders(fakeBrowser(AC, { [key]: JSON.stringify({ sound: true }) }));
  let notifications = 0;
  reminders.subscribe(() => notifications++);
  reminders.change('sound', true);
  const audio = AC.instances[0];
  assert.equal(audio.resumeCalls, 1);
  const afterChange = notifications;

  const closed = reminders.dispose();
  assert.ok(closed instanceof Promise);
  await closed;
  assert.equal(audio.closeCalls, 1);
  assert.equal(audio.state, 'closed');
  const afterDispose = notifications;

  audio.resolveResume('running');
  await flush();
  assert.equal(audio.notes.length, 0);
  assert.equal(notifications, afterDispose);
  assert.ok(afterDispose >= afterChange);

  reminders.change('sound', true);
  assert.equal(AC.instances.length, 1);
  await reminders.dispose();
  assert.equal(audio.closeCalls, 1);

  // Rejected resume after dispose also settles quietly without unhandled rejections.
  const AC2 = audioClass('suspended');
  const second = createReminders(fakeBrowser(AC2, { [key]: JSON.stringify({ sound: true }) }));
  second.change('sound', true);
  const audio2 = AC2.instances[0];
  await second.dispose();
  audio2.rejectResume(new Error('closed while resuming'));
  await flush();
});

test('dispose without creating audio resolves and unsubscribe cleanup keeps reminders quiet', async () => {
  const AC = audioClass('running');
  const browser = fakeBrowser(AC);
  const reminders = createReminders(browser);
  assert.equal(reminders.getSnapshot().prefs.sound, false);
  const off = reminders.observe(fakeCtx().ctx);
  off();
  await reminders.dispose();
  assert.equal(AC.instances.length, 0);
});

test('preferences persist under v2, read v1 fallback, filter non-booleans and survive malformed storage', () => {
  const AC = audioClass('running');
  const storage = fakeBrowser(AC, {
    'dshome-plugin.notify.v1': JSON.stringify({ sound: true, notifyOnApproval: false }),
  }).localStorage;
  const browser = fakeBrowser(AC);
  browser.localStorage = storage;
  const first = createReminders(browser);
  assert.equal(first.getSnapshot().prefs.sound, true);
  assert.equal(first.getSnapshot().prefs.notifyOnApproval, false);

  first.change('notifyOnTurnCompletion', false);
  const saved = JSON.parse(storage.getItem(key));
  assert.equal(saved.notifyOnTurnCompletion, false);
  assert.equal(saved.notifyOnApproval, false);

  storage.setItem(key, JSON.stringify({ sound: 'loud', enabled: false, notifyOnApproval: false }));
  const second = createReminders(browser);
  assert.equal(second.getSnapshot().prefs.sound, false);
  assert.equal(second.getSnapshot().prefs.enabled, false);
  assert.equal(second.getSnapshot().prefs.notifyOnApproval, false);

  storage.setItem(key, '{broken');
  const third = createReminders(browser);
  assert.equal(third.getSnapshot().prefs.enabled, true);
  assert.equal(third.getSnapshot().prefs.sound, false);

  const throwing = fakeBrowser(AC);
  throwing.localStorage.getItem = () => { throw new Error('denied'); };
  assert.equal(createReminders(throwing).getSnapshot().prefs.enabled, true);
});


test('approval and question reminders persist without auto-dismiss timer until dismissed or opened', async () => {
  const browser = fakeBrowser(undefined);
  const opened = [];
  const reminders = createReminders(browser);
  let status = new Map([['s2', { running: true, pendingInteraction: null }]]);
  const ls = new Set();
  const generation = { id: 1, signal: { aborted: false } };
  const ctx = {
    uiSession: { sessionStatus: { getSnapshot: () => status, subscribe(fn) { ls.add(fn); return () => ls.delete(fn); } } },
    connection: { generation: { getSnapshot: () => generation, subscribe: () => () => {} } },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) } },
    sessions: { list: { getSnapshot: () => ({ byId: { s2: { id: 's2', retainedBy: { mainView: 1 } } } }) } },
    uiWorkspace: { openSession: id => opened.push(id) },
  };
  reminders.observe(ctx);

  status = new Map([['s2', { running: true, pendingInteraction: { key: 'k1', kind: 'approval' } }]]);
  for (const fn of ls) fn();

  assert.equal(reminders.getSnapshot().event, 'notifyOnApproval');
  assert.equal(reminders.getSnapshot().eventSession, 's2');
  assert.equal([...browser.timers.values()].filter(t => t.ms === 8000).length, 0, 'approval reminder has no 8s auto-dismiss timer');

  reminders.openTarget();
  assert.deepEqual(opened, ['s2'], 'openTarget opens the session that requested approval');
  assert.equal(reminders.getSnapshot().event, null, 'openTarget dismisses banner');
  assert.equal(reminders.getSnapshot().eventSession, null);

  status = new Map([['s2', { running: true, pendingInteraction: { key: 'k2', kind: 'question' } }]]);
  for (const fn of ls) fn();
  assert.equal(reminders.getSnapshot().event, 'notifyOnUserQuestion');
  reminders.dismiss();
  assert.equal(reminders.getSnapshot().event, null);
  assert.deepEqual(opened, ['s2'], 'dismiss does not navigate sessions');

  await reminders.dispose();
});
