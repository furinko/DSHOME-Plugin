import React from 'react';
import { registerChat } from '../chat/index.mjs';
import { createApi, mountRemote } from '../platform/bridge.mjs';
import { REMOTE_PLATFORM, service } from '../platform/wire.mjs';
import { registerPlatform, platformZh, platformEn } from '../platform/client.mjs';
import { modeZh, modeEn } from '../platform/mode-locale.mjs';
import { createStudio, disposeStudio, studioZh, studioEn } from '../platform/studio/client/index.mjs';
import { mountStartupSplash } from '../platform/motion/effects.mjs';

export const name = 'dshome-plugin';
export const inject = ['slots', 'connection', 'locale', 'layout'];

export async function apply(ctx) {
  let splash = null;
  try { splash = mountStartupSplash({ doc: globalThis.document }); } catch {}
  ctx.inject(['slots', 'locale'], function chat(owner) { registerChat(owner, React); });
  const dictionary = `${name}.workbench`;
  await ctx.effect(async function* () {
    yield () => { try { splash?.dismiss(); } catch {} };
    yield ctx.locale.register(dictionary, 'zh', { ...modeZh, ...platformZh, ...studioZh });
    yield ctx.locale.register(dictionary, 'en', { ...modeEn, ...platformEn, ...studioEn });
    const translate = ctx.locale.bind(dictionary);
    const t = (key, fallback = key) => {
      const value = translate(key);
      return value && value !== key ? value : fallback;
    };
    const platform = createApi(ctx, t);
    yield () => platform.dispose();
    const lease = mountRemote(ctx, REMOTE_PLATFORM, platform, service);
    yield () => lease.dispose();
    await lease;
    yield () => disposeStudio(platform.api);
    yield registerPlatform(ctx, React, platform.api, __DSHOME_VERSION__, createStudio(React));
    const guard = event => {
      if (platform.hasUnsaved()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    yield () => window.removeEventListener('beforeunload', guard);
  }, 'dshome: Whale Workbench and Studio');
}
