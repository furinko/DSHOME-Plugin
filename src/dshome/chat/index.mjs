import { connectFold, foldCss, foldEn, foldZh } from './fold/index.mjs';
import { createMinimap, mapCss, mapEn, mapZh } from './map/index.mjs';
import { toolsEn, toolsZh } from './locale.mjs';
import { createReminders } from './reminders.mjs';
import { createTools } from './tools.mjs';

const content = '[data-conversation-content]';
const contents = { display: 'contents' };

// rc.5 shares the frame across the main chat, hero and embeds. A session
// can change in place, without the host remounting the React tree.
function observeMain(root, update) {
  const body = root.closest(content);
  const Observer = root.ownerDocument.defaultView?.MutationObserver;
  if (!body || !Observer || body.parentElement?.closest(content)) return;
  function read() {
    const { conversationVariant, conversationSession, contentPhase } = body.dataset;
    const main = conversationVariant === 'main' && contentPhase === 'active' && !body.hidden && !body.inert;
    update(main && conversationSession ? conversationSession : null);
  }
  const observer = new Observer(read);
  observer.observe(body, { attributeFilter: [
    'data-conversation-variant', 'data-conversation-session', 'data-content-phase', 'hidden', 'inert',
  ] });
  read();
  return () => observer.disconnect();
}

function createFrame(React, { t, useLocale }) {
  const { createElement: h, useRef, useState, useLayoutEffect } = React;
  const Minimap = createMinimap(React, t);
  const style = h('style', null, foldCss + '\n' + mapCss);

  // Only the optional controls live inside this boundary. The host owns
  // the same transcript and composer through every mode and locale change.
  class Guard extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? null : this.props.children; }
  }

  function Enhancements({ root, native, sessionId }) {
    const locale = useLocale();
    useLayoutEffect(() => connectFold({ root, native, sessionId, locale, t }), [root, native, sessionId, locale]);
    return h(React.Fragment, null, style, h(Minimap, { root, native, sessionId, locale }));
  }

  return function Frame({ children, hero, usePanelInfo }) {
    const active = usePanelInfo(state => state.activePanelId === null);
    const root = useRef(null), native = useRef(null);
    const [id, setId] = useState(null);
    useLayoutEffect(() => observeMain(root.current, setId), []);
    const sessionId = active && !hero ? id : null;
    return h('div', { className: 'dh-chat-frame', style: contents, ref: root, 'data-dh-chat': sessionId ? '' : undefined },
      h('div', { className: 'dh-chat-native', style: contents, ref: native }, children),
      sessionId && h(Guard, { key: sessionId }, h(Enhancements, { root: root.current, native: native.current, sessionId })));
  };
}

export function registerChat(ctx, React) {
  const dictionary = 'dshome-plugin.chat';
  const subscribe = listener => ctx.locale.subscribe(listener);
  const language = () => ctx.locale.getSnapshot();
  const useLocale = () => React.useSyncExternalStore(subscribe, language);
  const slot = (name, id, component, options) => ctx.slots.inject(name, () =>
    ctx.slots.register({ name, id: `dshome-plugin.chat-${id}`, ...options }, component));

  ctx.effect(function* () {
    yield ctx.locale.register(dictionary, 'zh', { ...toolsZh, ...mapZh, ...foldZh });
    yield ctx.locale.register(dictionary, 'en', { ...toolsEn, ...mapEn, ...foldEn });
    const t = ctx.locale.bind(dictionary);
    const reminders = createReminders(window);
    yield () => reminders.dispose();
    const { Entry, Settings } = createTools(React, { useLocale, t, reminders });
    yield slot('conversation.hero.frame', 'frame', createFrame(React, { useLocale, t }), { order: -100 });
    yield slot('conversation.session.header.utilities', 'tools', Entry, { order: -52 });
    yield slot('conversation.hero.options', 'welcome', Entry, { order: -52 });
    yield slot('settings.section', 'reminders', Settings, { order: 90, label: () => `DSHOME · ${t('notices')}` });

    // Losing a status service disables alerts, never chat and navigation.
    ctx.inject(['sessions', 'uiSession', 'uiSession:sessionStatus', 'connection', 'layout'], function alerts(owner) {
      owner.effect(() => reminders.observe(owner), 'dshome: session status');
    });
  }, 'dshome: chat navigation');
}
