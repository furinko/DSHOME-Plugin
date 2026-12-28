import { fishPath } from './theme/fish.mjs';
import { createModeTransitionWatcher } from './motion/effects.mjs';
import { installTheme } from './theme/index.mjs';
import { createModeSwitch, makeCss } from './switch.mjs';
import { WHALE_SESSION_SLOT, createWhaleHostSlotComponents, registerWhaleHostSlots } from './studio/client/assistant-host.mjs';
import { translator } from './mode-locale.mjs';
import { createNavigation, navigationEn, navigationZh } from './navigation/index.mjs';
import { createCenter } from './center/index.mjs';
import { centerSession } from './center/session.mjs';
import { centerZh, centerEn, translator as centerTranslator } from './center/locale.mjs';
import { moduleZh, moduleEn } from './modules/index.mjs';
import { aiZh, aiEn } from './ai/client.mjs';

export const platformZh = { ...centerZh, ...moduleZh, ...aiZh, ...navigationZh,
  platformName: '鲸鱼工作台中心', platformCheck: '请先核对最新状态，不要重复提交。',
  platformLimit: '单次提交最多 1 MiB（UTF-8，章节含整本），总库最多 16 MiB。请先另存草稿，再拆分到不同模块。',
  platformFull: '保存将超过目录容量（16 MiB）。请另存草稿，并减少已保存内容。',
};
export const platformEn = { ...centerEn, ...moduleEn, ...aiEn, ...navigationEn,
  platformName: 'Whale workbench center', platformCheck: 'Check the latest state before submitting again.',
  platformLimit: 'Each save includes the entire module (all chapters): 1 MiB UTF-8 per command, 16 MiB per catalog. Keep a copy of the draft before splitting it across modules.',
  platformFull: 'Saving would exceed the 16 MiB catalog limit. Keep a separate copy of the draft and reduce the amount of stored data.',
};

export function registerPlatform(ctx, React, api, version, Studio) {
  const panel = 'dshome-whale-platform';
  const h = React.createElement, tr = translator(api.t), center = centerTranslator(api);
  const Center = createCenter(React, Studio);
  const ModeSwitch = createModeSwitch(React, tr);
  const subscribeLocale = fn => ctx.locale.subscribe(fn);
  const locale = () => ctx.locale.getSnapshot();
  // Keep navigation, controls and theme independent of the optional session
  // services. Replacing the main declaration retires even stale callbacks.
  const modeMotion = createModeTransitionWatcher({ ctx, panel, doc: globalThis.document });
  const mainLease = ctx.slots.inject('main', () => {
    let navigation, disposed = false;
    const current = () => ctx.layout.panelInfo.getSnapshot().activePanelId;
    function select(target) {
      if (disposed || (target === null && current() !== panel)) return false;
      try {
        if (current() !== target) ctx.layout.selectPanel(target);
        return current() === target;
      } catch { return false; } // The owning slot may just have collapsed.
    }
    function Mode({ children }) {
      React.useSyncExternalStore(subscribeLocale, locale);
      const view = React.useSyncExternalStore(navigation.subscribe, navigation.getSnapshot);
      const [failed, setFailed] = React.useState(false);
      return children(view.active, view, { failed, setFailed });
    }
    function Control({ active, compact, failed, setFailed }) {
      return h(ModeSwitch, { selected: active, ready: true, alert: failed ? tr('ModeFailed') : '',
        compact, inline: compact, icon: compact && h('svg', {
          width: 19, height: 19, viewBox: '-1 -4 25 25', fill: 'currentColor', 'aria-hidden': true,
        }, h('path', { d: fishPath, fillRule: 'evenodd' })),
        onToggle: (_, event) => {
          // Pointer entry may hand focus back to a retained editor. Keyboard
          // activation stays on the switch, including subsequent Space presses.
          if (!active && event.detail > 0) event.currentTarget.blur();
          const ok = active ? navigation.leave() : navigation.enter();
          setFailed?.(!ok);
        } });
    }
    function SessionAction({ wide, children }) {
      return h(Mode, null, (active, view, feedback) => {
        const label = center('Create');
        const action = active ? h('button', { className: 'dh-make-board', type: 'button', 'data-compact': !wide || undefined,
          title: label, 'aria-label': label, disabled: !view.ready || view.disabled,
          onClick: event => { event.currentTarget?.blur(); navigation.create(); } },
          h('span', { 'aria-hidden': true }, '+'), wide && h('span', null, label)) : children;
        return wide ? h('div', { className: 'dh-mode-session' }, action, h(Control, { active, ...feedback }))
          : active ? h(React.Fragment, null, h('style', null, makeCss), action) : children;
      });
    }
    function Fallback({ wide, useRemoteAccess }) {
      const hasRow = useRemoteAccess('session/create');
      return wide && hasRow ? null : h(Mode, null, (active, _, feedback) => h(Control, { active, compact: true, ...feedback }));
    }
    const whaleSlotComponents = createWhaleHostSlotComponents();
    const safeService = name => { try { return ctx.get?.(name) ?? ctx[name]; } catch { return undefined; } };
    const hostBridge = {
      renderSlot: undefined, SessionProvider: undefined,
      sessions: safeService('sessions'),
      workspaces: safeService('workspaces'),
      openSession: id => {
        try {
          const svc = safeService('uiWorkspace');
          if (!svc || typeof svc.openSession !== 'function') return 'uiWorkspace service unavailable';
          svc.openSession(id);
          return null;
        } catch (err) { return String(err?.stack || err?.message || err).slice(0, 600); }
      },
    };
    const Main = (props = {}) => {
      hostBridge.renderSlot = props.renderSlot;
      hostBridge.SessionProvider = props.SessionProvider;
      return h(Center, { api, navigation, subscribeLocale, locale, hostBridge });
    };
    const releases = [
      ctx.slots.register({
        name: 'main', key: panel,
        children: {
          [WHALE_SESSION_SLOT]: {
            kind: 'single', scope: 'session',
            inject: {
              onWorkspaceSelected: (workspaceId, adopt) => {
                try { return ctx.uiWorkspace?.openWorkspace?.(workspaceId, adopt); } catch { return undefined; }
              },
            },
          },
        },
      }, Main),
      registerWhaleHostSlots(ctx, whaleSlotComponents),
    ];
    function dispose() {
      if (disposed) return;
      if (current() === panel) select(null);
      disposed = true;
      const errors = [];
      for (const release of releases.reverse()) try { release(); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, 'Whale navigation disposal failed');
    }
    try {
      navigation = createNavigation(ctx, React, api, { panel, enter: () => select(panel), leave: () => select(null) });
      releases.push(() => navigation.dispose());
      const theme = ctx.inject(['theme'], owner => installTheme(owner, {
        React, t: api.t, version, Mode,
        onHome: () => {
          if (!navigation || !navigation.getSnapshot().active) return false;
          if (navigation.home() !== false) return true;
          try {
            centerSession(api).update({ home: true, group: 'Home', query: '', sheet: null });
            return true;
          } catch { return false; }
        },
      }));
      releases.push(() => theme.dispose());
      for (const [name, id, component] of [['sidebar.session.action', 'whale-switch', SessionAction],
        ['sidebar.footer.action', 'whale-fallback', Fallback]]) {
        releases.push(ctx.slots.inject(name, () => ctx.slots.register({ name, id: `dshome-plugin.${id}`, order: 0 }, component)));
      }
      return dispose;
    } catch (error) { dispose(); throw error; }
  });
  return () => {
    modeMotion.dispose();
    mainLease?.();
  };
}
