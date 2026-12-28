// Browser-side synthetic chat. Only the shell data and native row markup
// are fixtures. React, Cordis, SlotRegistry, CSS and both plugin features
// underneath the test come from the installed SDK and the production build.
export async function mount({ cordis, cosmokit, classes }) {
  const url = text => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  const lib = await import(url(cordis.replace('@deepseek-ai/cosmokit', url(cosmokit))));
  const modules = new Map([['@deepseek-ai/cordis', lib]]);
  function require(id) {
    if (!modules.has(id)) modules.set(id, window.chunks.get(id).factory(require));
    return modules.get(id);
  }
  for (const name of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']) {
    modules.set(name, require('./client.' + name.replaceAll('/', '-') + '.js'));
  }
  const React = require('react'), h = React.createElement;
  const { createPortal } = require('react-dom');
  const { createRoot } = require('react-dom/client');
  const { SlotRegistry } = require('@deepseek-ai/dsh-client-ui-renderer/client');
  const client = new lib.Context();
  new SlotRegistry(client);
  const children = {};
  const slot = (name, kind, scope = 'root') => { children[name] = { kind, scope }; };
  slot('main', 'keyed');
  slot('sidebar.session.action', 'hoc');
  slot('sidebar.footer.action', 'list');
  slot('sidebar.workspaces', 'single');
  slot('conversation.hero.frame', 'hoc');
  slot('conversation.session.header.utilities', 'list', 'session');
  slot('conversation.hero.options', 'list', 'session');
  slot('settings.section', 'list');
  client.slots.register({ name: 'root', children }, () => null);

  function source(value) {
    const listeners = new Set();
    const store = {
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      getSnapshot: () => value,
      set(next) { value = next; for (const fn of listeners) fn(); },
      use: select => select(React.useSyncExternalStore(store.subscribe, store.getSnapshot)),
    };
    return store;
  }
  const language = source('zh'), panelInfo = source({ activePanelId: null });
  const generation = source({ id: 1 });
  const status = source(new Map([['s1', { running: true }]]));
  const dict = {};
  client.provide('locale', {
    ...language,
    register(key, lang, words) { (dict[key] ??= {})[lang] = words; return () => delete dict[key][lang]; },
    bind: key => word => dict[key][language.getSnapshot()][word] ?? word,
  });
  client.provide('connection', { generation });
  client.provide('layout', { panelInfo, selectPanel: id => panelInfo.set({ activePanelId: id }) });
  client.provide('sessions', { list: source({ byId: { s1: { id: 's1', retainedBy: { mainView: 1 } } } }) });
  client.provide('uiSession', { sessionStatus: status });
  client.provide('uiSession:sessionStatus', status);
  const plugin = require('dshome-plugin');
  const fiber = client.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply });
  await fiber;
  const component = slot => client.slots.entriesOfSlot(slot)[0].component;
  const Frame = component('conversation.hero.frame');
  const Entry = component('conversation.session.header.utilities');
  const Welcome = component('conversation.hero.options');
  const Switch = component('sidebar.session.action');
  const Portal = ({ children }) => createPortal(children, document.body);
  const { ConversationRoot: c, ChatView: v, ReasoningRow: r, TurnNavigator: n } = classes;

  const items = Array.from({ length: 74 }, (_, i) => ({
    turn: i + 1, anchorKey: 't' + i, prompt: '核对工作计划 ' + (i + 1), response: '已完成第 ' + (i + 1) + ' 次检查',
  }));
  function row(key, kind, child, turn = 1) {
    return h('div', { key, className: v.flowItem, 'data-chat-flow-key': key, 'data-chat-flow-kind': kind,
      'data-chat-anchor-key': key, 'data-chat-turn': turn },
    h('div', { 'data-slot': 'conversation.chat.node' }, child));
  }
  function nativeGroupRow(key, kind, label) {
    return h('div', { key, 'data-chat-flow-key': key, 'data-chat-anchor-key': key,
      'data-chat-flow-kind': kind, 'data-chat-turn': 2 },
    h('div', { 'data-slot': 'conversation.chat.node' }, h('button', { 'data-program-call': '', 'data-state': 'ok' }, label)));
  }
  function NativeProcessGroup() {
    return h('div', { 'data-chat-group-key': 'g1', 'data-chat-flow-key': 'g1', 'data-chat-anchor-key': 'group:g1',
      'data-chat-turn': 2, 'data-step-process': '', 'data-chat-paging-anchor': '' },
      h('div', { 'data-group-header': '' }, h('button', { type: 'button', 'aria-expanded': 'false' }, '原生过程组')),
      h('div', { 'data-step-process-body': '',
        ref: el => { if (el && !el.hasAttribute('hidden')) el.setAttribute('hidden', 'until-found'); } },
        h('div', { 'data-step-process-content': '', 'data-chat-flow': '' },
          nativeGroupRow('g1-a', 'tool-call', '组内工具一'),
          nativeGroupRow('g1-b', 'tool-call', '组内工具二'),
          nativeGroupRow('g1-c', 'command', '组内命令'))));
  }

  function Transcript({ state, nativeGroup }) {
    const actions = ['tool-call', 'command', 'context', 'tool-call'].map((kind, i) =>
      row('step' + i, kind, h('button', { 'data-program-call': '', 'data-state': i === 0 ? state : 'ok' }, kind)));
    const reasoning = h('div', { className: r.root, 'data-variant': 'think', 'data-state': 'done', 'data-expanded': '' },
      h('div', { 'data-open': '' }, h('div', { 'data-disclosure-header': '' }, '分析过程'),
        h('div', null, h('div', { 'data-slot': 'conversation.chat.reasoning.body' },
          Array.from({ length: 35 }, (_, i) => h('div', { key: i }, '核对验收条件 ' + (i + 1)))))));
    const column = h('div', { className: v.column, 'data-chat-flow': '' },
      h('div', { 'data-slot': 'conversation.chat.flow' }, row('first', 'user', '请核对计划。'), actions,
        row('thought', 'assistant-step', reasoning),
        items.map(({ turn, response, anchorKey }) => row(anchorKey, 'assistant-step', response, turn)),
        nativeGroup && h(NativeProcessGroup, { key: 'native-process-group' })));
    return h('div', { className: c.viewArea }, h('div', { className: v.frame },
      h('div', { className: n.slot }, h('nav', { className: n.frame, 'aria-label': '轮次导航', 'data-host-rail': '' },
        h('div', null, h('div', null,
          h('button', { className: n.mark, title: '历史', 'data-index': 0, 'aria-current': 'true' }, '1'),
          h('button', { className: n.mark, title: '历史 2', 'data-index': 1 }, '2'))))),
      h('div', { className: v.asideSlot, 'data-chat-aside': '' }),
      h('div', { className: v.root }, h('div', { className: v.scroll }, column))));
  }

  const surface = source({ id: 's1', phase: 'active', state: 'error', variant: 'main', chat: true, nativeGroup: false });
  function App() {
    const { id, phase, state, variant, chat, nativeGroup } = surface.use(s => s);
    const hero = phase === 'hero';
    const hooks = {
      sessionId: id, useChat: select => select({ navigation: { items: () => id === 's1' ? items : [] } }),
      usePanelInfo: panelInfo.use, useDocumentPortal: () => Portal,
    };
    return h('div', { className: c.root, 'data-phase': phase },
      h('div', { id: 'controls' }, h(Switch, { wide: true }, h('button', null, '新建会话')),
        h('div', { className: c.headerUtilities }, h(hero ? Welcome : Entry, hooks))),
      h('div', { className: c.body, 'data-conversation-content': '', 'data-conversation-variant': variant,
        'data-conversation-session': id, 'data-content-phase': phase },
      h('nav', { 'data-decoy-rail': '', 'aria-label': '面板辅助导航', style: { position: 'absolute', left: 0, top: 0, width: 20, height: 20, overflow: 'hidden', pointerEvents: 'none' } },
        h('button', { 'data-index': 0 }, '0')),
      h(Frame, { usePanelInfo: panelInfo.use, hero },
        h('div', { className: c.scrollBody, 'data-conversation-scroll': '' },
          chat && h(Transcript, { state, nativeGroup }),
          h('div', { className: c.composerSeat, 'data-composer-seat': '' }, h('textarea', { placeholder: '输入' }))))));
  }
  const root = createRoot(document.querySelector('#mount'));
  root.render(h(App));
  window.fixture = {
    change: patch => surface.set({ ...surface.getSnapshot(), ...patch }),
    language, status, panelInfo, generation,
    async close() { root.unmount(); await fiber.dispose(); await client.fiber.dispose(); },
  };
}
