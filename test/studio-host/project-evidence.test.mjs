import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eventEvidence, nextStepId, projectPlan, projectSummary, toolEvidence,
} from '../../src/dshome/platform/studio/host/project-evidence.mjs';

const roots = ['D:\\My Project', '/work/app', '/work/app/ui'].map((path, i) => ({ label: 'source', path, identity: String(i) }));
const session = { id: 'bound-session', header: { cwd: roots[0].path } };
const changed = (root, path) => ({ kind: 'changed', root, path });
const tool = (name, value, exec) => toolEvidence(roots, { name, ...exec }, { isError: false, value });
const projections = (values, meta) => ({ getProjections: () => ({ values, meta, asOfSeq: 4 }) });
const tree = {
  id: 'first',
  tasks: [
    { id: 'parent', title: '父任务', status: 'active' },
    { id: 'first-child', parent: 'parent', title: '执行检查', status: 'blocked', details: 'private' },
    { id: 'retired', title: '已撤回', status: 'retired' },
    { id: 'second-child', parent: 'parent', title: '交付结果', status: 'pending' },
  ],
};
const timeline = { activeTreeId: 'first', trees: [tree, { id: 'other', tasks: [{ id: 'task', title: '发布', status: 'done' }] }] };
const todos = [{ content: '编写', status: 'completed' }, { content: '检查', status: 'in_progress' }];

test('原生计划优先取当前时间线叶任务，选择事件与完整树记录按会话和序号生效', () => {
  const service = { getProjections(current, keys) {
    assert.equal(current, session);
    assert.deepEqual(keys, ['timeline', 'todos']);
    return { values: { timeline, todos }, asOfSeq: 4 };
  } };
  const expected = { treeId: 'first', plan: [
    { id: 'first-child', title: '执行检查', status: 'blocked' },
    { id: 'second-child', title: '交付结果', status: 'pending' },
  ] };
  const select = { type: 'plugin:timeline/select', ignorable: true, seq: 5,
    data: { version: 1, sessionId: session.id, treeId: 'other' } };
  assert.deepEqual(projectPlan(service, session), expected);
  assert.deepEqual(projectPlan(service, session, select), { treeId: 'other', plan: timeline.trees[1].tasks });
  assert.deepEqual(projectPlan(service, session, { ...select, seq: 4 }), expected);
  assert.deepEqual(projectPlan(service, session, { ...select, seq: 2 }), expected);
  assert.deepEqual(projectPlan(service, session, { ...select, data: { ...select.data, sessionId: 'other' } }), expected);
  const update = { ...select, type: 'plugin:timeline/tree', data: { version: 1, sessionId: session.id, tree } };
  assert.deepEqual(projectPlan(null, session, update), expected);
  const empty = { ...update, data: { ...update.data, tree: { id: 'empty', tasks: [] } } };
  assert.deepEqual(projectPlan(service, session, empty), { treeId: 'empty', plan: [] });
});

test('无可用时间线时读完整 todo 快照，空值、过期投影或读取失败不覆盖有效计划', () => {
  const expected = { treeId: null, plan: [
    { id: 'todo-1', title: '编写', status: 'done' },
    { id: 'todo-2', title: '检查', status: 'active' },
  ] };
  assert.deepEqual(projectPlan(projections({ timeline, todos }, { timeline: { error: true } }), session), expected);
  assert.deepEqual(projectPlan(null, session, { type: 'todo/write', data: { todos } }), expected);
  assert.equal(projectPlan(projections({ todos }, { todos: { error: true } }), session), undefined);
  assert.equal(projectPlan(projections({ todos: [] }), session), undefined);
  assert.equal(projectPlan({ getProjections() { throw Error(); } }, session), undefined);
  const tasks = [{ content: 'token=private', status: 'pending' }, { content: '读取 /var/log/messages', status: 'active' },
    ...Array(36).fill({ content: '方案'.repeat(200), status: 'pending' })];
  const { plan } = projectPlan(projections({ todos: tasks }), session);
  assert.equal(plan.length, 32);
  assert.ok(plan.every(item => item.title.length === 240));
});

test('工具只保留受限的实际效果，忽略工具入参、原文、未变内容和远端执行', () => {
  const value = { path: 'd:/my project/src/main.ts', before: 'private', after: 'new text' };
  assert.deepEqual(tool('write', value, { arguments: { file_path: '/work/app/not-used' } }), [changed(0, 'src/main.ts')]);
  assert.deepEqual(tool('edit', { ...value, after: value.before }), []);
  assert.deepEqual(tool('write', value, { host: { id: 'remote' } }), []);
  assert.deepEqual(tool('read', value), []);
  assert.deepEqual(tool('write', { path: '/work/app/ui/src/report.html' }), [changed(2, 'src/report.html')]);
  assert.deepEqual(toolEvidence(roots, { name: 'edit' }, { isError: true, error: { message: value.path } }),
    [{ kind: 'failed', tool: 'edit' }]);
});

test('部分失败的补丁保留已确认的文件变化，未知、跳过和重复路径不算新成果', () => {
  const patch = { phase: 'commit', cancelled: true, operations: [
    { status: 'completed', changes: [{ path: '/work/app/add' }, { path: '/work/app/add' }] },
    { status: 'completed', changes: [{ path: '/work/app/unchanged', before: 'same', after: 'same' }] },
    { status: 'failed', kind: 'move', changes: [{ path: '/work/app/destination' }] },
    { status: 'unknown', changes: [{ path: '/work/app/unknown' }] },
    { status: 'skipped', path: '/work/app/not-written' },
  ] };
  assert.deepEqual(tool('apply_patch', patch), [{ kind: 'failed', tool: 'apply_patch' }, changed(1, 'add'), changed(1, 'destination')]);
});

test('清单序号与回合必须匹配，只接受根内文件，不以显示文本或文件内容作为路径', () => {
  const event = { type: 'workspace/changes', seq: 17, data: { turn: 3 } };
  let summary;
  const read = () => eventEvidence(roots, session, event, name => name === 'workspaceChanges' ? {
    summary: (id, seq) => id === session.id && seq === 17 ? summary : undefined,
  } : null);
  assert.deepEqual(read(), []);
  summary = { turn: 2, cwd: '/work/app', files: [{ path: 'src/main.mjs' }] };
  assert.deepEqual(read(), []);
  summary.turn = 3;
  summary.files.push({ display: 'no-path' }, { path: 'ui/styles.css' }, { path: '/work/other/project' });
  assert.deepEqual(read(), [changed(1, 'src/main.mjs'), changed(2, 'styles.css')]);
  summary.files = Array.from({ length: 30 }, (_, i) => ({ path: 'part-' + i }));
  assert.equal(read().length, 24);
});

test('交付引用使用当前目录，拒绝根目录、相似前缀、越界、盘符相对、设备和敏感路径', () => {
  const paths = [
    '/work/app', '/work/app/ui', '/work/application/doc', '/WORK/app/case', 'D:\\My Project',
    'D:report', 'C:/outside', '../bad', '/work/app/../app/hidden', '\\root', '\\\\?\\D:\\My Project\\report',
    '//server/docs', 'file:///work/app/a', 'nested/../../x', '%2e%2e/escape', 'safe.txt:stream',
    'NUL.txt', '.env', '.git/config', 'secret.key', 'src/credentials.json', 'PRIVAT~1.txt', 'path\u202e.exe', 'a'.repeat(513),
    'report.pdf', 'D:\\My Project\\reports\\results.xlsx',
  ];
  const event = { type: 'deliverables/presented', data: { files: paths.map(path => ({ path, description: 'untrusted' })) } };
  const get = host => name => name === 'workingDirectory' ? { get: () => '/work/app', host: () => host } : null;
  assert.deepEqual(eventEvidence(roots, session, event, get()), [
    { kind: 'presented', root: 1, path: 'report.pdf' },
    { kind: 'presented', root: 0, path: 'reports/results.xlsx' },
  ]);
  assert.deepEqual(eventEvidence(roots, session, event, get({ id: 'remote' })), []);
});

test('命令退出、异常中止和未结算作业分开记录，输出文本不能证明命令成功', () => {
  const run = extra => tool('pwsh', {
    kind: 'foreground', cwd: '/work/app', exitCode: 0, signal: null, timedOut: false, aborted: false,
    stdout: { text: 'passed' }, ...extra,
  });
  for (const exitCode of [0, 9, null]) assert.deepEqual(run({ exitCode }), [{ kind: 'command', tool: 'pwsh', exitCode }]);
  for (const extra of [{ aborted: true }, { signal: 'SIGTERM' }, { timedOut: true }, { stopped: 'user' },
    { sandbox: { denied: true } }, { sandbox: { runnerFailed: true } }]) {
    assert.deepEqual(run(extra), [{ kind: 'failed', tool: 'pwsh' }]);
  }
  for (const kind of ['background', 'promoted']) assert.deepEqual(run({ kind, jobId: 'job' }), []);
  assert.deepEqual(run({ cwd: '/unrelated' }), []);
  assert.deepEqual(tool('bash', 'Tests passed. Exit code 0'), [{ kind: 'command', tool: 'bash', exitCode: null }]);
});

test('后台作业 completed 仍须向同会话查询结构化退出码，拒绝跨会话和未知结果', () => {
  const data = {
    jobId: 'job', owner: session.id, kind: 'bash', status: 'completed', cause: 'producer', producerReported: true,
    detail: 'exit code: 0', label: 'private command',
  };
  const job = { id: 'job', owner: session.id, kind: 'bash', status: 'completed', exitCode: 5 };
  const settle = (change, view = job) => eventEvidence(roots, session, { type: 'job/settled', data: { ...data, ...change } },
    name => name === 'jobs' ? { get: (id, caller) => id === 'job' && caller === session.id ? view : undefined } : null);
  assert.deepEqual(settle(), [{ kind: 'command', tool: 'bash', exitCode: 5 }]);
  assert.deepEqual(settle({}, { ...job, exitCode: undefined }), [{ kind: 'command', tool: 'bash', exitCode: null }]);
  assert.deepEqual(settle({ owner: 'other' }), []);
  assert.deepEqual(settle({}, { ...job, owner: 'other' }), []);
  assert.deepEqual(settle({}, null), []);
  for (const change of [{ status: 'killed' }, { status: 'failed' }, { cause: 'teardown' }, { producerReported: false }]) {
    assert.deepEqual(settle(change), [{ kind: 'failed', tool: 'bash' }]);
  }
});

test('报告限最终可见文本，不保留思维、工具调用、流片段、凭据、代码和本机路径', () => {
  const answer = (content, extra) => projectSummary({
    type: 'assistant/message', data: { message: { role: 'assistant', content }, stream: ['hidden'], ...extra },
  });
  const text = text => ({ type: 'text', text });
  assert.equal(answer([
    { type: 'reasoning', text: 'private' },
    text('完成检查。\nD:\\Private Files\\work.txt\n/work/app/index.ts\nsrc/main.mjs\nBearer abcdef123\n'),
    text('api_key = secret\n~~~\nnot a report\n~~~\n请核对结果。'),
  ]), '完成检查。\nsrc/main.mjs\n请核对结果。');
  assert.equal(answer([text('**已核对。**\n### 清单\n| 名称 | 状态 |\n|---|---|\n| 示例 | 通过 |\n文件 `result.json` 已登记。')]),
    '已核对。\n文件 result.json 已登记。');
  assert.equal(answer([text('**密钥**：\n`private`\n检查结束')]), '检查结束');
  assert.equal(answer([text('starting'), { type: 'tool-call', name: 'write', arguments: '{}' }]), undefined);
  assert.equal(answer([text('partial')], { interrupted: true }), undefined);
  assert.equal(answer([text('Bearer abcdefg')]), undefined);
  assert.equal(answer([text('凭据：\n  private\n检查结束')]), '检查结束');
  assert.equal(answer([text('x'.repeat(900))]).length, 600);
  assert.equal(projectSummary({ type: 'user/message', data: { message: { content: [text('fake')] } } }), undefined);
});

test('计划和报告保留项目相对引用，拦截绝对路径、越界、网址和带凭据的语句', () => {
  const title = '更新 src/foo.ts 和 ./docs/user/guide.md，完成 1/2';
  const lines = [title, '已生成 /var/local/app/report.md', '源文件在D:/work/src/foo.ts',
    '输出位置：/root/plan', '路径 \\\\server\\home\\file', '回到 ../src/foo.ts', '打开 ~/src/main.ts',
    '打开 https://example.com/src/foo.ts', '详情 www.example.com/src/foo.ts', 'src/foo.ts 中的 token=private'];
  const todos = lines.map(content => ({ content, status: 'in_progress' }));
  assert.deepEqual(projectPlan(projections({ todos }), session).plan, [{ id: 'todo-1', title, status: 'active' }]);
  const message = { role: 'assistant', content: [{ type: 'text', text: lines.join('\n') }] };
  assert.equal(projectSummary({ type: 'assistant/message', data: { message } }), title);
});

test('原生任务树继承用户优先级，显示和执行都排除受阻项，保留超出截断位置的待办', () => {
  const tasks = [
    ...Array.from({ length: 38 }, (_, i) => ({ id: 'old-' + i, status: 'done', title: '完成' })),
    { id: 'group', title: '交付组', status: 'active', priority: 'P1' },
    { id: 'lower', title: '初稿', parent: 'group', status: 'active', priority: 'P2' },
    { id: 'stalled', title: '待定', status: 'blocked', priority: 'P0' },
    { id: 'check', title: '检查', parent: 'group', status: 'pending' },
  ];
  const { plan } = projectPlan(projections({ timeline: { activeTreeId: 't', trees: [{ id: 't', tasks }] } }), session);
  assert.equal(plan.length, 32);
  assert.deepEqual(plan.slice(-3).map(s => s.priority), ['P2', 'P0', 'P1']);
  assert.equal(nextStepId(plan), 'check');
  assert.equal(nextStepId(plan.filter(s => s.id !== 'check')), 'lower');
  assert.equal(nextStepId(plan.filter(s => s.status === 'blocked')), null);
});
