import React from 'react';
import { NovelDesk } from '../../whale/novel-view.mjs';
import { REMOTE_WHALE } from '../data/wire.mjs';
import { installWorkbench } from '../ui/index.mjs';
import { uiZh, uiEn } from '../ui/locale.mjs';
import { createVisual } from '../visual/index.mjs';
import { createWorkspace } from '../workspace/index.mjs';
import { workspaceZh, workspaceEn } from '../workspace/locale.mjs';
import { progressZh, progressEn } from '../progress/index.mjs';
import { mountWorkspace } from '../adapters/index.mjs';
import { createBridge, mountRemote } from './bridge.mjs';
import { installCompanion } from './companion.mjs';
import { en, zh } from './locale.mjs';
import { createApi } from '../platform/bridge.mjs';
import { REMOTE_PLATFORM, service } from '../platform/wire.mjs';
import { registerPlatform, platformZh, platformEn } from '../platform/client.mjs';
import { createStudio, disposeStudio, studioZh, studioEn } from '../platform/studio/client/index.mjs';

export const name = 'dshome-plugin';
export const inject = ['slots', 'connection', 'locale', 'layout'];
const legacy = ['sessions', 'uiSession', 'uiSession.sessionStatus'];

export async function apply(ctx) {
  const dictionary = `${name}.workbench`;
  await ctx.effect(async function* () {
    yield ctx.locale.register(dictionary, 'zh', { ...zh, ...uiZh, ...workspaceZh, ...progressZh, ...platformZh, ...studioZh });
    yield ctx.locale.register(dictionary, 'en', { ...en, ...uiEn, ...workspaceEn, ...progressEn, ...platformEn, ...studioEn });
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
    let pending;
    const guard = event => {
      if (platform.hasUnsaved() || pending?.()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    yield () => window.removeEventListener('beforeunload', guard);
    const sessions = ctx.inject(legacy, async function* sessionUI(child) {
      yield* installSessionUI(child, t, check => { pending = check; });
    });
    yield () => sessions.dispose();
    await sessions;
  }, 'dshome: independent Whale center');
}

async function* installSessionUI(ctx, t, setGuard) {
  const bridge = createBridge(ctx, t);
  yield () => bridge.dispose();
  const remote = mountRemote(ctx, REMOTE_WHALE, bridge);
  yield () => remote.dispose();
  const releaseWorkspace = mountWorkspace(ctx);
  yield releaseWorkspace;
  // The Gateway serializes $mount calls. Do not expose a partially ready
  // launcher or let the plugin's startup finish between the two leases.
  await Promise.all([remote, releaseWorkspace.ready]);
  const workspace = createWorkspace({ React, ctx, t });
  yield () => workspace.dispose();
  const companion = installCompanion(ctx, { React, t });
  yield () => companion.dispose();
  const workbench = installWorkbench(ctx, { run: bridge.run, React, t, visual: createVisual(React), workspace, companion, NovelDesk });
  yield () => workbench.dispose();
  setGuard(() => workbench.hasUnsaved() || workspace.hasUnsaved() || companion.hasUnsaved());
  yield () => setGuard(undefined);
}
