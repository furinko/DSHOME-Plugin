import React from 'react';
import { REMOTE_WHALE } from './host-wire.mjs';
import { createWhaleBook, emptyDraftRevision, stageRequest } from './ui-model.mjs';
import { Whale, WhaleMark } from './ui.mjs';
import { dictionaries } from './ui-copy.mjs';

const h = React.createElement, KIND = 'dshome-whale', ID = `${KIND}.tools`;

// The native entry is independent of workspaces, the legacy layout and terminal
// services. The optional desktop uses the same book and never owns a second RPC.
export function installWhale(ctx, { openLegacy, getShell } = {}) {
  let book;
  const binding = ctx.inject(['uiSession', 'connection', 'sidebarRight', 'sidebarRightTabs', 'locale'], scope => {
    const right = scope.sidebarRight, connection = scope.connection.generation;
    // The documented on-screen Session source also clears for global panels.
    const current = () => right.mounted.getSnapshot();
    const locale = scope.locale, t = locale.bind(ID), inputs = new Set();
    const model = book = createWhaleBook({ current, connection: () => connection.getSnapshot(), t });
    const useLocale = () => React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot());
    const showChat = () => {
      const shell = getShell?.();
      if (shell?.getSnapshot().mode === 'workbench') shell.setNarrowPane('chat');
      if (right.isFullscreen()) right.toggleExpanded();
    };
    function Entry({ sessionId, inputActions, useInput }) {
      useLocale();
      const revision = useInput(emptyDraftRevision);
      const [failure, setFailure] = React.useState('');
      React.useLayoutEffect(() => {
        const seat = { sessionId, actions: inputActions, revision };
        inputs.add(seat); return () => inputs.delete(seat);
      }, [sessionId, inputActions, revision]);
      function open() {
        try {
          if (current() !== sessionId) throw Error(t('changed'));
          setFailure('');
          const shell = getShell?.();
          if (shell?.openWhale) shell.openWhale();
          else right.openTab(KIND);
        } catch (e) { setFailure(e.message); }
      }
      return h('button', { type: 'button', onClick: open, title: failure || t('title'), 'aria-label': t('title'),
        style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 7px', borderRadius: 7, border: 0,
          whiteSpace: 'nowrap', cursor: 'pointer', color: failure ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-brand-primary)',
          background: 'color-mix(in srgb, currentColor 9%, transparent)', font: 'inherit', fontSize: 12, fontWeight: 600, WebkitAppRegion: 'no-drag' } },
      h(WhaleMark, { size: 18 }), t('brand'), failure && h('span', { role: 'alert', style: { overflow: 'hidden', maxWidth: 130, textOverflow: 'ellipsis' } }, failure));
    }
    function Panel({ sessionId, active, legacy, extras, seat, fullscreen }) {
      useLocale();
      const state = React.useSyncExternalStore(model.subscribe, model.getSnapshot);
      const visible = active && !!state.sessionId && (!sessionId || sessionId === state.sessionId);
      React.useEffect(() => {
        if (visible && state.connected) model.refresh(state.sessionId);
      }, [visible, state.sessionId, state.connected]);
      if (!visible) return active && h('p', { role: 'status' }, t('pickSession'));
      const id = state.sessionId;
      function stage(message) {
        const input = seat || [...inputs].find(s => s.sessionId === id);
        return stageRequest(input, id, message, model.correct);
      }
      return h(Whale, { key: id, model, state, t, stage, showChat, legacy, extras, fullscreen });
    }
    function Native({ sessionId, useTabInfo, inputActions, useInput }) {
      const { tab, panel } = useTabInfo();
      const revision = useInput(emptyDraftRevision);
      return h(Panel, { sessionId, active: tab.visible, seat: { sessionId, actions: inputActions, revision },
        fullscreen: panel.isFloating ? undefined : () => right.isFullscreen() ? right.exitFullscreen() : right.enterFullscreen(),
        legacy: openLegacy && (() => {
          const result = openLegacy(sessionId);
          if (!result?.ok) model.update(sessionId, { error: result?.reason || t('changed') });
        }) });
    }
    scope.effect(function* () {
      yield locale.register(ID, 'zh', dictionaries.zh);
      yield locale.register(ID, 'en', dictionaries.en);
      yield () => { model.dispose(); if (book === model) book = undefined; };
      for (const source of [right.mounted, connection]) yield source.subscribe(model.sync);
      const guard = e => { if (model.hasUnsaved()) { e.preventDefault(); e.returnValue = ''; } };
      window.addEventListener('beforeunload', guard); yield () => window.removeEventListener('beforeunload', guard);
      yield scope.sidebarRightTabs.register({ id: ID, kind: KIND, title: () => t('title') });
      const name = 'sidebar.right.pane.tab';
      yield scope.slots.inject(name, () => scope.slots.register({ name, key: ID }, Native));
      for (const name of ['conversation.session.header.utilities', 'conversation.hero.options']) {
        yield scope.slots.inject(name, () => scope.slots.register({ name, id: ID, order: -52 }, Entry));
      }
      if (getShell) yield scope.reflect.provide('dshomeWhaleUi', { Panel });
    }, 'whale: session-bound tools and draft seats');
    scope.inject(['remote'], owner => {
      owner.effect(async function* () {
        let release;
        try { release = await owner.remote.$mount(REMOTE_WHALE); }
        catch (e) { model.bind(null, e.message); return; }
        yield release;
        const lease = owner.inject(['remote.dshomeWhale'], remote => {
          remote.effect(() => model.bind(remote.get('remote').dshomeWhale));
        });
        yield () => lease.dispose();
      }, 'whale: independent remote namespace');
    });
  });
  return { dispose: () => binding.dispose(), hasUnsaved: () => !!book?.hasUnsaved() };
}
