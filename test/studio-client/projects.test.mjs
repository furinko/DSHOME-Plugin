import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudio, disposeStudio } from '../../src/dshome/platform/studio/client/index.mjs';
import { studioSession } from '../../src/dshome/platform/studio/client/session.mjs';
import { createAssistantDrawer, SESSION_HISTORY_KEY, SESSION_MAP_KEY } from '../../src/dshome/platform/studio/client/assistant.mjs';
import { controls } from '../../src/dshome/platform/studio/client/ui.mjs';
import { validateDefinition } from '../../src/dshome/platform/studio/engine/index.mjs';
import { parse } from '../../src/dshome/platform/studio/host/requests.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

function workbench() {
  const field = key => ({ key, label: key, type: 'text' });
  const definition = validateDefinition({
    version: 3, name: '项目册',
    tables: [
      { key: 'teams', label: '团队', primary: 'name', fields: [field('name')] },
      { key: 'work', label: '项目', primary: 'name', fields: [field('name'), field('team')] },
    ],
    views: [
      { key: 'parents', title: '团队', table: 'teams', kind: 'table' },
      { key: 'children', title: '项目', table: 'work', kind: 'table', sort: { field: 'name' },
        link: { table: 'teams', field: 'team', target: 'name' } },
    ],
  });
  const data = {
    teams: [{ _id: 'A', name: 'A' }, { _id: 'B', name: 'B' }],
    work: [{ _id: 'b', team: 'B', name: 'Beta' }, { _id: 'c', team: 'A', name: 'Charlie' }, { _id: 'a', team: 'A', name: 'Alpha' }],
  };
  return { id: 'desk', name: '项目册', revision: 3, project: '', archived: false, definition, data, base: data, bindings: {}, evidence: [] };
}

function project(rowId, patch = {}) {
  const id = crypto.randomUUID();
  return {
    id, sessionId: 'whale-project-' + id, scope: rowId ? { table: 'work', rowId } : null,
    roots: [{ label: rowId || 'Root', path: 'C:/docs/' + (rowId || 'root') }], goal: '准备交付',
    plan: [], runs: [], pending: 0, commit: null, orphaned: false, ...patch,
  };
}

function bridge(h) {
  const retained = [], released = [];
  return {
    retained, released, sessions: { retain(sid) {
      retained.push(sid);
      return { sessionId: sid, release() { released.push(sid); } };
    } },
    SessionProvider: ({ children }) => children,
    renderSlot: name => h('div', { 'data-native': name }),
  };
}

async function mount(t, items = [], { handle, locale = 'zh', pollMs = 60000 } = {}) {
  const ui = createRuntime();
  const state = { board: workbench(), doc: { version: 0, items } };
  const calls = [];
  const hostBridge = bridge(ui.h);
  const api = {
    t: (_, fallback) => fallback, setDirty() {}, subscribe: () => () => {},
    async studio(req, signal) {
      calls.push(structuredClone(req));
      const custom = await handle?.(req, state, signal);
      if (custom !== undefined) return custom;
      const { board, doc } = state;
      switch (req.action) {
        case 'list': return { boards: [board] };
        case 'get': return structuredClone(board);
        case 'scenarios': return { scenarios: [] };
        case 'assistantProjects': return structuredClone(doc);
        case 'assistantBindProject': {
          const { roots, goal, scope } = req;
          doc.items.push(project(scope?.rowId, { roots, goal, scope }));
          doc.version++;
          return structuredClone(doc);
        }
        case 'assistantUnbindProject':
          doc.items = doc.items.filter(p => p.id !== req.projectId);
          doc.version++;
          return structuredClone(doc);
        case 'assistantRunProject':
          doc.items.find(p => p.id === req.projectId).runs.unshift({ id: req.requestId, mode: req.mode, status: 'queued', evidence: [] });
          doc.version++;
          return structuredClone(doc);
        case 'assistantOpen': {
          const sessionId = req.projectId ? doc.items.find(p => p.id === req.projectId).sessionId : 'ordinary';
          return { sessionId, boardId: req.boardId, cards: [], seq: 0 };
        }
        case 'assistantGet': return { sessionId: req.sessionId, boardId: board.id, cards: [], seq: 0 };
        default: throw Error(req.action);
      }
    },
  };
  const Studio = createStudio(ui.React, { projectPollMs: pollMs, assistantPollMs: 60000 });
  const props = { api, state: {}, locale, hostBridge, initialMode: 'open', initialBoardId: state.board.id };
  const render = changes => ui.update(ui.h(Studio, { ...props, ...changes }));
  ui.mount(ui.h(Studio, props));
  t.after(() => { ui.unmount(); disposeStudio(api); });
  await ui.settle(10);
  const session = studioSession(api), tab = session.read().tabs[0];
  const find = (name, value = 'true') => ui.find(node => node.props?.['data-' + name] === value);
  const field = label => ui.find(node => node.props?.['aria-label'] === label);
  const click = async node => {
    if (typeof node === 'string') node = ui.button(node);
    assert.ok(ui.click(node), 'enabled control');
    await ui.settle();
  };
  const select = async (selected, filters = {}) => { tab.set({ ui: { selected, filters } }); await ui.settle(); };
  const actions = name => calls.filter(c => c.action === name);
  return { ui, calls, state, actions, hostBridge, find, field, click, select, tab, session, render };
}

test('普通台仅绑定多个本机目录，无原生会话和模型调用，规划后打开同一项目', async t => {
  const { ui, actions, find, field, click, state, hostBridge } = await mount(t);
  assert.ok(find('project-panel', 'desk'));
  assert.equal(actions('assistantProjects').length, 1);
  await click(find('project-toggle'));
  const event = { clipboardData: { getData: () => '"C:\\Repo\\Main"\r\nD:\\Docs\\Notes' }, preventDefault() {} };
  field('本机绝对路径 1').props.onPaste(event);
  await ui.settle();
  ui.change(field('目录名称 2'), '资料');
  ui.change(field('项目目标'), '核实交付文件');
  await ui.settle();
  await click('仅绑定');
  const [binding] = actions('assistantBindProject');
  assert.deepEqual(parse(binding), binding);
  assert.deepEqual(binding, {
    action: 'assistantBindProject', boardId: 'desk', expectedRevision: 3, version: 0, consent: true, scope: null,
    roots: [{ path: 'C:\\Repo\\Main', label: 'Main' }, { path: 'D:\\Docs\\Notes', label: '资料' }], goal: '核实交付文件',
  });
  assert.equal(actions('assistantRunProject').length, 0);
  assert.equal(actions('assistantOpen').length, 0);
  await click('规划下一步');
  const [run] = actions('assistantRunProject');
  const [open] = actions('assistantOpen');
  assert.deepEqual(parse(run), run);
  assert.deepEqual(parse(open), open);
  assert.equal(run.mode, 'plan');
  assert.equal(run.version, 1);
  assert.equal(run.projectId, state.doc.items[0].id);
  assert.equal(open.projectId, run.projectId);
  assert.equal(open.sessionId, undefined);
  assert.deepEqual(hostBridge.retained, [state.doc.items[0].sessionId]);
  assert.ok(find('native', 'whale.assistant.session'));
  assert.match(ui.text(), /已排队/);
  assert.equal(find('project-run', 'execute').props.disabled, true);
  assert.equal(find('assistant-new-chat'), undefined);
  assert.equal(actions('assistantSend').length, 0);
});

test('按行绑定与助手共享排序、上游联动和过滤后的实际行，空选区不会新建普通会话', async t => {
  const a = project('a'), b = project('b');
  const { ui, actions, find, click, select, hostBridge } = await mount(t, [a, b]);
  await click(find('assistant-toggle'));
  assert.deepEqual(hostBridge.retained, [a.sessionId], '默认首行必须跟随主视图排序和上游联动');
  await select({ teams: 'B', work: 'a' });
  assert.deepEqual(hostBridge.retained, [a.sessionId, b.sessionId]);
  assert.deepEqual(actions('assistantOpen').at(-1).context.selected, { teams: ['B'], work: ['b'] });
  await select({ teams: 'A', work: 'a' }, { work: 'Charlie' });
  assert.match(ui.text(), /当前行尚未绑定/);
  assert.deepEqual(hostBridge.released, [a.sessionId, b.sessionId]);
  await select({}, { work: 'missing' });
  assert.equal(actions('assistantOpen').length, 2);
  await click('普通对话');
  assert.equal(hostBridge.retained.at(-1), 'ordinary');
  await select({ teams: 'A' });
  assert.equal(hostBridge.retained.at(-1), a.sessionId);
  assert.equal(actions('assistantOpen').length, 4);
});

test('绑定并规划使用实际行和刚返回的版本，六个目录上限不截断，后续项目不能混用整台绑定', async t => {
  const { ui, actions, find, field, click, state, select } = await mount(t);
  await click(find('project-toggle'));
  ui.change(field('关联范围'), 'work');
  await ui.settle();
  assert.match(ui.text(), /项目 · Alpha/);
  const paste = async count => {
    field('本机绝对路径 1').props.onPaste({ preventDefault() {}, clipboardData: {
      getData: () => Array.from({ length: count }, (_, i) => 'C:/work/part-' + i).join('\n'),
    } });
    await ui.settle();
  };
  await paste(7);
  assert.match(ui.text(), /最多绑定 6 个目录/);
  assert.equal(field('本机绝对路径 1').props.value, '');
  await paste(6);
  assert.ok(field('本机绝对路径 6'));
  assert.equal(field('本机绝对路径 7'), undefined);
  ui.change(field('项目目标'), '核对需求，列出风险');
  ui.change(field('目录名称 6'), 'part-0');
  await ui.settle();
  assert.match(ui.text(), /目录名称和路径都不能重复/);
  assert.equal(ui.button('绑定并规划').props.disabled, true);
  ui.change(field('目录名称 6'), '资料');
  await ui.settle();
  await click('绑定并规划');
  const [binding] = actions('assistantBindProject');
  const [run] = actions('assistantRunProject');
  assert.deepEqual(binding.scope, { table: 'work', rowId: 'a' });
  assert.equal(binding.roots.length, 6);
  assert.equal(run.version, 1);
  assert.deepEqual(run.context.selected, { work: ['a'] });
  assert.equal(run.projectId, state.doc.items[0].id);
  assert.equal(run.consent, true);
  assert.equal(actions('assistantOpen').length, 1);
  await select({ teams: 'B' });
  assert.equal(field('关联范围'), undefined);
  assert.equal(field('项目目标').props.value, '');
  assert.match(ui.text(), /项目 · Beta/);
  assert.equal(actions('assistantOpen').length, 1);
});

test('切行后迟到的绑定保留原关联，不继续规划或抢占新行的抽屉', async t => {
  const wait = Promise.withResolvers();
  const { ui, field, actions, click, find, select } = await mount(t, [], {
    handle: req => req.action === 'assistantBindProject' ? wait.promise : undefined,
  });
  await click(find('project-toggle'));
  ui.change(field('关联范围'), 'work');
  await ui.settle();
  ui.change(field('项目目标'), '交付');
  ui.change(field('本机绝对路径 1'), 'C:/Work/Source');
  await ui.settle();
  await click('绑定并规划');
  await select({ teams: 'B' });
  wait.resolve({ version: 1, items: [project('a')] });
  await ui.settle();
  assert.equal(actions('assistantRunProject').length, 0);
  assert.equal(actions('assistantOpen').length, 0);
  assert.equal(find('assistant-drawer'), undefined);
  assert.match(ui.text(), /项目 · Beta/);
  assert.equal(field('项目目标').props.value, '');
});

test('收起项目栏后显示计划计数，空分区不会误报未绑定', async t => {
  const item = project(null, {
    plan: [{ id: '1', status: 'done', title: '核对结果' }],
    runs: [{ id: 'r', status: 'completed', mode: 'sync', evidence: [] }],
    commit: { count: 1, revision: 3 },
  });
  const { ui, click, find } = await mount(t, [item]);
  assert.match(ui.text(), /计划 · 1\/1/);
  assert.match(ui.text(), /已写入 v3/);
  assert.doesNotMatch(ui.text(), /不关联项目|本轮对话结束/);
  await click(find('project-toggle'));
  assert.equal(find('project-run', 'execute').props.disabled, true);
});

test('暂停项显示实际状态且不能作为下一步执行，允许重新规划', async t => {
  const item = project(null, { plan: [{ id: 'wait', status: 'paused', title: '等待选题' }] });
  const { ui, click, find } = await mount(t, [item]);
  assert.match(ui.text(), /已暂停 · 等待选题/);
  await click(find('project-toggle'));
  assert.equal(find('project-run', 'execute').props.disabled, true);
  assert.equal(find('project-run', 'plan').props.disabled, false);
});

test('项目执行和回填绑定当前项目，原生计划、证据和文字按普通文本呈现', async t => {
  const active = project('b', {
    nextId: '2', plan: [{ id: '1', status: 'done', title: '检查文件' }, { id: '2', status: 'active', title: '验证文档' }],
    runs: [{ id: 'r1', status: 'completed', mode: 'plan', summary: '<script>不要执行</script>', evidence: [
      { kind: 'changed', root: 0, path: 'src/app.mjs' }, { kind: 'command', tool: 'shell', exitCode: 0 },
      { kind: 'failed', tool: 'lint' }, { kind: 'presented', root: 0, path: 'docs/report.md' },
    ] }], commit: { count: 2, revision: 3 }, pending: 1,
  });
  const { ui, field, click, state, actions, find, select } = await mount(t, [project('a'), active]);
  await select({ teams: 'B' });
  await click(find('project-toggle'));
  const panel = () => ui.textOf(find('project-panel', 'desk'));
  for (const text of ['待确认 1', '已写入 v3', '本轮对话结束', '下一步 · 验证文档', '已修改 · b · src/app.mjs',
    '已展示 · b · docs/report.md', 'shell · 退出码 0', '工具未完成 · lint', '<script>不要执行</script>']) {
    assert.ok(panel().includes(text), text);
  }
  assert.equal(ui.find(n => n.type === 'script'), undefined);
  assert.equal(field('项目目标'), undefined);
  await click(find('project-run', 'execute'));
  active.runs[0].status = 'completed';
  state.doc.version++;
  await click('刷新项目状态');
  assert.match(panel(), /本轮未收到文件或工具记录/);
  await click(find('project-run', 'sync'));
  const commands = actions('assistantRunProject');
  assert.deepEqual(commands.map(c => [c.mode, c.version]), [['execute', 0], ['sync', 2]]);
  assert.notEqual(commands[0].requestId, commands[1].requestId);
  for (const req of commands) {
    assert.deepEqual(parse(req), req);
    assert.equal(req.projectId, active.id);
    assert.deepEqual(req.context.selected, { teams: ['B'], work: ['b'] });
  }
});

test('核对旧行优先于解除绑定，无需该行仍在画布上，保留本机文件与宿主历史', async t => {
  const missing = project('gone', { orphaned: true });
  const { ui, actions, click, find } = await mount(t, [missing, project('a')]);
  await click(find('project-toggle'));
  assert.match(ui.text(), /原记录已移除/);
  await click(ui.buttons().filter(b => ui.textOf(b) === '解除绑定').at(-1));
  assert.equal(actions('assistantUnbindProject').length, 0);
  assert.match(ui.text(), /保留项目文件和宿主对话/);
  await click('确认解除绑定');
  const [removed] = actions('assistantUnbindProject');
  assert.deepEqual(parse(removed), removed);
  assert.deepEqual(removed, { action: 'assistantUnbindProject', version: 0, boardId: 'desk', projectId: missing.id, expectedRevision: 3, confirm: true });
  assert.doesNotMatch(ui.text(), /原记录已移除/);
  assert.equal(actions('assistantOpen').length, 0);
});

test('项目切换丢弃迟到响应，收起重开恢复当前项目，会话失效不另开对话', async t => {
  const first = project('a'), second = project('b');
  const old = Promise.withResolvers();
  let gone = false;
  const { ui, actions, click, find, select, hostBridge } = await mount(t, [first, second], {
    handle(req) {
      if (req.action !== 'assistantOpen') return;
      if (req.projectId === first.id) return old.promise;
      if (gone) throw Object.assign(Error('已归档'), { code: 'NOT_FOUND' });
    },
  });
  await click(find('assistant-toggle'));
  await select({ teams: 'B' });
  old.resolve({ sessionId: first.sessionId, boardId: 'desk', cards: [] });
  await ui.settle();
  assert.deepEqual(hostBridge.retained, [second.sessionId]);
  await click(find('assistant-toggle'));
  await click('查看项目对话');
  assert.deepEqual(hostBridge.retained, [second.sessionId, second.sessionId]);
  await click(find('assistant-toggle'));
  gone = true;
  await click('查看项目对话');
  assert.match(ui.text(), /已归档/);
  assert.deepEqual(actions('assistantOpen').map(c => c.projectId), [first.id, second.id, second.id, second.id]);
  assert.equal(find('assistant-drawer').props['data-host-session-id'], '');
});

test('项目抽屉忽略普通对话指针，失效轮询不回退、不中断原有历史', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const ui = createRuntime(), item = project('a'), board = workbench();
  const history = { [SESSION_MAP_KEY]: '{"desk":"chat"}', [SESSION_HISTORY_KEY]: '{"desk":["chat"]}' };
  const writes = [], calls = [];
  const storage = { getItem: key => history[key], setItem: (...args) => writes.push(args) };
  const hostBridge = bridge(ui.h);
  const api = { t: (_, text) => text, async studio(req) {
    calls.push(req);
    if (req.action === 'assistantGet') throw Object.assign(Error('已失效'), { code: 'NOT_FOUND' });
    return { boardId: board.id, sessionId: item.sessionId, cards: [] };
  } };
  const Drawer = createAssistantDrawer(ui.React, controls(ui.React), { pollMs: 200, storage });
  t.after(() => ui.unmount());
  ui.mount(ui.h(Drawer, { api, board, selected: {}, locale: 'zh', open: true, hostBridge, project: item }));
  await ui.settle();
  t.mock.timers.tick(1000);
  await ui.settle();
  assert.deepEqual(writes, []);
  assert.deepEqual(calls.map(c => c.action), ['assistantOpen', 'assistantGet']);
  assert.deepEqual(calls[0], { action: 'assistantOpen', boardId: board.id, projectId: item.id, context: { selected: {} } });
  assert.deepEqual(hostBridge.released, [item.sessionId]);
  assert.match(ui.text(), /已失效/);
  assert.equal(ui.inputs().length, 0);
});

test('回填只刷新干净工作台，保留筛选和选择，未保存编辑不得被覆盖', async t => {
  const item = project('b');
  const { ui, state, actions, tab, click, find, select } = await mount(t, [item]);
  await select({ teams: 'B' }, { work: 'Beta' });
  await click(find('project-toggle'));
  const draft = structuredClone(tab.read().data);
  draft.work[0].name = '用户未保存的内容';
  tab.set({ changes: [{ type: 'edit' }], data: draft });
  state.board.revision = 4;
  state.doc.version++;
  item.commit = { revision: 4, count: 2 };
  await ui.settle();
  await click('刷新项目状态');
  assert.equal(actions('get').length, 1);
  assert.equal(tab.read().data.work[0].name, '用户未保存的内容');
  tab.set({ changes: [], data: tab.read().board.data });
  await ui.settle();
  assert.equal(actions('get').length, 2);
  assert.equal(tab.read().board.revision, 4);
  assert.deepEqual(tab.read().ui, { selected: { teams: 'B' }, filters: { work: 'Beta' } });
  assert.match(ui.textOf(find('project-panel', 'desk')), /已写入 v4/);
  await click('刷新项目状态');
  assert.equal(actions('get').length, 2);
});

test('在途请求单飞，重启后同版本可从排队转为待核对，隐藏后停轮询', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const item = project(null, { runs: [{ id: 'turn', mode: 'execute', status: 'queued', evidence: [] }] });
  const pending = Promise.withResolvers();
  let reads = 0;
  const { ui, render, state, actions, find } = await mount(t, [item], {
    pollMs: 100,
    handle(req) { if (req.action === 'assistantProjects' && ++reads === 2) return pending.promise; },
  });
  t.mock.timers.tick(1000);
  await ui.settle();
  assert.equal(reads, 2);
  item.runs[0].status = 'unknown';
  pending.resolve(structuredClone(state.doc));
  await ui.settle();
  assert.match(ui.textOf(find('project-panel', 'desk')), /待核对/);
  render({ active: false });
  t.mock.timers.tick(3000);
  await ui.settle();
  assert.equal(reads, 2);
  assert.equal(actions('assistantRunProject').length, 0);
});

test('并排工作台只发送一次指令，切到另一侧后迟到结果不得抢焦点', async t => {
  const wait = Promise.withResolvers();
  const item = project();
  const { ui, actions, click, session, tab, find } = await mount(t, [item], {
    handle(req) {
      if (req.action === 'get' && req.id === 'other') return { ...workbench(), id: 'other', name: '文档' };
      if (req.action === 'assistantProjects' && req.boardId === 'other') return { version: 0, items: [] };
      if (req.action === 'assistantRunProject') return wait.promise;
    },
  });
  const other = session.open('desk', { id: 'other' });
  session.compare(tab);
  await ui.settle();
  await click(find('project-toggle'));
  const execute = find('project-run', 'execute');
  execute.props.onClick();
  execute.props.onClick();
  await ui.settle();
  assert.equal(session.read().active, tab.key);
  assert.equal(actions('assistantRunProject').length, 1);
  assert.equal(actions('assistantRunProject')[0].boardId, 'desk');
  session.select(other);
  await ui.settle();
  item.runs.unshift({ id: 'result', mode: 'execute', status: 'running', evidence: [] });
  wait.resolve({ version: 1, items: [item] });
  await ui.settle();
  assert.equal(session.read().active, other.key);
  assert.equal(actions('assistantOpen').length, 0);
  assert.match(ui.textOf(find('project-panel', 'desk')), /执行中/);
});

test('解绑当前项目会释放原生抽屉，只有明确选择普通对话才恢复普通模式', async t => {
  const item = project();
  const { ui, actions, click, find, hostBridge } = await mount(t, [item], { locale: 'en' });
  await click('Open project chat');
  await click(find('project-toggle'));
  await click('Disconnect project');
  await click('Confirm disconnect');
  assert.deepEqual(hostBridge.released, [item.sessionId]);
  assert.match(ui.text(), /Project disconnected/);
  assert.equal(actions('assistantOpen').length, 1);
  await click('Regular chat');
  assert.deepEqual(hostBridge.retained, [item.sessionId, 'ordinary']);
  assert.equal(find('assistant-switch-mode'), undefined);
  assert.deepEqual(actions('assistantOpen')[1], { action: 'assistantOpen', boardId: 'desk', context: { selected: {} } });
});

test('刷新在途时若又有编辑，迟到的工作台数据不覆盖输入，还原后可以重新同步', async t => {
  const wait = Promise.withResolvers();
  const item = project();
  let gets = 0;
  const { ui, tab, click, state, find } = await mount(t, [item], {
    handle(req) { if (req.action === 'get' && ++gets === 2) return wait.promise; },
  });
  await click(find('project-toggle'));
  state.board.revision = 5;
  state.doc.version++;
  item.commit = { revision: 5, count: 1 };
  await click('刷新项目状态');
  assert.equal(gets, 2);
  const draft = structuredClone(tab.read().data);
  draft.work[0].name = '正在编辑';
  tab.set({ changes: [{ type: 'edit' }], data: draft });
  wait.resolve(structuredClone(state.board));
  await ui.settle();
  assert.equal(tab.read().data.work[0].name, '正在编辑');
  assert.equal(tab.read().board.revision, 3);
  tab.set({ changes: [], data: tab.read().board.data });
  await ui.settle();
  assert.equal(gets, 3);
  assert.equal(tab.read().board.revision, 5);
});

test('离开后返回同一行恢复对应项目，执行响应不重新打开用户刚关闭的抽屉', async t => {
  const a = project('a'), b = project('b');
  const wait = Promise.withResolvers();
  const { ui, find, select, click, actions, hostBridge } = await mount(t, [a, b], {
    handle: req => req.action === 'assistantRunProject' ? wait.promise : undefined,
  });
  await click('查看项目对话');
  await click('普通对话');
  await select({ teams: 'B' });
  await select({ teams: 'A' });
  assert.deepEqual(hostBridge.retained, [a.sessionId, 'ordinary', b.sessionId, a.sessionId]);
  await click(find('project-toggle'));
  await click('执行下一步');
  await click(find('assistant-toggle'));
  assert.equal(find('assistant-drawer'), undefined);
  a.runs.unshift({ id: 'task', mode: 'execute', status: 'running', evidence: [] });
  wait.resolve({ version: 1, items: [a, b] });
  await ui.settle();
  assert.equal(find('assistant-drawer'), undefined);
  assert.equal(actions('assistantOpen').length, 4);
  assert.match(ui.textOf(find('project-panel', 'desk')), /执行中/);
});

test('同名目录默认以父目录区分，完整保留不同盘符的路径和空格', async t => {
  const { ui, click, find, field, actions } = await mount(t);
  await click(find('project-toggle'));
  field('本机绝对路径 1').props.onPaste({ preventDefault() {}, clipboardData: {
    getData() { return '"E:\\Content Team\\Annual"\r\nD:\\Delivery\\Annual'; },
  } });
  ui.change(field('项目目标'), '按标准交付');
  await ui.settle();
  await click('仅绑定');
  assert.deepEqual(actions('assistantBindProject')[0].roots, [
    { path: 'E:\\Content Team\\Annual', label: 'Content Team · Annual' },
    { path: 'D:\\Delivery\\Annual', label: 'Delivery · Annual' },
  ]);
  assert.equal(actions('assistantRunProject').length, 0);
});

test('折叠的项目栏显示下一步和待审入口，查看待审不会启动新一轮', async t => {
  const item = project('a', { pending: 1, nextId: '1', plan: [{ id: '1', status: 'active', title: '二次复核' }] });
  const { ui, click, find, actions } = await mount(t, [item]);
  assert.match(ui.textOf(find('project-panel', 'desk')), /下一步 · 二次复核/);
  await click('待确认 1');
  assert.equal(actions('assistantOpen').at(-1).projectId, item.id);
  assert.equal(actions('assistantRunProject').length, 0);
});
