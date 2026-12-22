import React from 'react';
import { NovelDesk } from '../../whale/novel-view.mjs';
import { REMOTE_WHALE } from '../data/wire.mjs';
import { installWorkbench } from '../ui/index.mjs';
import { uiZh, uiEn } from '../ui/locale.mjs';
import { createVisual } from '../visual/index.mjs';
import { installTheme } from '../theme/index.mjs';
import { createWorkspace } from '../workspace/index.mjs';
import { workspaceZh, workspaceEn } from '../workspace/locale.mjs';
import { progressZh, progressEn } from '../progress/index.mjs';
import { mountWorkspace } from '../adapters/index.mjs';
import { createBridge, mountRemote } from './bridge.mjs';
import { installCompanion } from './companion.mjs';
import { en, zh } from './locale.mjs';

export const name = 'dshome-plugin';
export const inject = ['slots', 'sessions', 'layout', 'uiSession', 'uiSession.sessionStatus', 'connection', 'locale', 'theme'];

export async function apply(ctx) {
  const dictionary = `${name}.workbench`;
  await ctx.effect(async function* () {
    yield ctx.locale.register(dictionary, 'zh', { ...zh, ...uiZh, ...workspaceZh, ...progressZh });
    yield ctx.locale.register(dictionary, 'en', { ...en, ...uiEn, ...workspaceEn, ...progressEn });
    const translate = ctx.locale.bind(dictionary);
    const t = (key, fallback = key) => {
      const value = translate(key);
      return value && value !== key ? value : fallback;
    };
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
    yield installTheme(ctx, { React, t, version: __DSHOME_VERSION__, Mode: workbench.Mode });
    const guard = event => {
      if (workbench.hasUnsaved() || workspace.hasUnsaved() || companion.hasUnsaved()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    yield () => window.removeEventListener('beforeunload', guard);
  }, 'dshome: session workbench, local documents and reminders');
}
