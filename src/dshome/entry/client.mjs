import React from 'react';
import { REMOTE_WHALE } from '../data/wire.mjs';
import { installWorkbench } from '../ui/index.mjs';
import { uiZh, uiEn } from '../ui/locale.mjs';
import { createBridge, mountRemote } from './bridge.mjs';
import { installCompanion } from './companion.mjs';
import { en, zh } from './locale.mjs';

export const name = 'dshome-plugin';
export const inject = ['slots', 'sessions', 'layout', 'uiSession', 'uiSession.sessionStatus', 'connection', 'locale'];

export function apply(ctx) {
  const dictionary = `${name}.workbench`;
  ctx.effect(function* () {
    yield ctx.locale.register(dictionary, 'zh', { ...zh, ...uiZh });
    yield ctx.locale.register(dictionary, 'en', { ...en, ...uiEn });
    const translate = ctx.locale.bind(dictionary);
    const t = (key, fallback = key) => {
      const value = translate(key);
      return value && value !== key ? value : fallback;
    };
    const bridge = createBridge(ctx, t);
    yield () => bridge.dispose();
    const remote = mountRemote(ctx, REMOTE_WHALE, bridge);
    yield () => remote.dispose();
    const whale = installWorkbench(ctx, { run: bridge.run, React, t });
    yield () => whale.dispose();
    const companion = installCompanion(ctx, { React, t, useMainEntry: whale.useMainEntry });
    yield () => companion.dispose();
    const guard = event => {
      if (whale.hasUnsaved() || companion.hasUnsaved()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    yield () => window.removeEventListener('beforeunload', guard);
  }, 'dshome: workbench, local documents and reminders');
}
