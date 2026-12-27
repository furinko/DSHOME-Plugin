import test from 'node:test';
import assert from 'node:assert/strict';
import { activeRun, limitedEvidence, reviewStepId, startRun, trackProject } from '../../src/dshome/platform/studio/host/project-runs.mjs';

const cwd = '/work/book';
const session = { id: 'whale-project-book', header: { cwd } };
const source = rpcId => ({ source: { kind: 'user', rpcId } });
const command = exitCode => ({ kind: 'command', tool: 'pwsh', exitCode });
const failed = { kind: 'failed', tool: 'pwsh' };

function fixture() {
  const project = { roots: [{path: cwd}], runs: [], plan: [] };
  const services = {
    jobs: { get: id => ({ id, kind: 'pwsh', status: 'completed', owner: session.id, exitCode: 0 }) },
  };
  const tracker = trackProject(project, name => services[name], Date.now, () => {});
  const send = (type, data) => tracker.event(session, {type, data, seq: 5});
  const begin = turn => send('turn/start', {turn});
  const end = (turn, kind = 'completed') => send('turn/end', {turn, reason: {kind}});
  const user = id => send('user/message', source(id));
  const claim = (turn, id) => send('agent/inbox/claimed', {turn, message: source(id)});
  const call = (turn, callId) => send('tool/call', {turn, callId, name: 'pwsh'});
  const result = (callId, exitCode) => tracker.tool({name: 'pwsh', callId}, exitCode === 'denied'
    ? {isError: true} : {isError: false, value: {kind: 'foreground', cwd, exitCode}});
  const job = (jobId, callId, rootCallId = callId) => {
    const data = { jobId, owner: session.id, kind: 'pwsh', toolCall: {callId, rootCallId} };
    send('job/registered', data);
    return () => send('job/settled', {...data, status: 'completed', cause: 'producer', producerReported: true});
  };
  return { project, services, send, begin, end, claim, user, call, result, job };
}

test('原生计划没有可执行项时拒绝空目标请求，保留暂停状态和已有记录', () => {
  const { project } = fixture();
  project.plan = ['paused', 'blocked', 'done'].map(status => ({ id: status, status }));
  assert.throws(() => startRun(project, 'run', 'execute', 1), { code: 'INVALID' });
  assert.deepEqual(project.runs, []);
  project.plan.push({ id: 'go', status: 'pending' });
  assert.equal(startRun(project, 'retry', 'execute', 2).stepId, 'go');
  assert.equal(project.plan[0].status, 'paused');
});

test('只核对上次执行自身已落表的受阻步骤，旧回执和手动暂停均不可推进', () => {
  const step = { id: 'one', status: 'blocked' };
  const run = { mode: 'execute', status: 'completed', treeId: 'original', stepId: step.id, resultRevision: 4 };
  const project = { treeId: 'original', plan: [step], commit: {revision: 4}, pending: 0, runs: [run] };
  assert.equal(reviewStepId(project), 'one');
  assert.equal(reviewStepId({ ...project, treeId: 'other' }), null);
  assert.equal(reviewStepId({ ...project, pending: 1 }), null);
  assert.equal(reviewStepId({ ...project, commit: { revision: 5 } }), null);
  assert.equal(reviewStepId({ ...project, runs: [{ mode: 'plan' }, run] }), null);
  assert.equal(startRun(project, 'sync', 'sync', 2).stepId, 'one');
  step.status = 'paused';
  assert.equal(reviewStepId(project), null);
});

test('同轮原生插话先入模，迟到的项目请求仍使用原模式且只结算一次', () => {
  for (const status of ['queued', 'unknown']) {
    const { project, begin, end, claim, user } = fixture();
    const run = startRun(project, 'wp_1', 'plan', 1);
    run.status = status;
    begin(2);
    if (status === 'queued') claim(2, 'wp_1');
    assert.equal(run.status, status);
    user('steering');
    user('wp_1');
    user('more-steering');
    assert.equal(activeRun(project), run);
    assert.deepEqual(project.runs.map(r => [r.mode, r.turn]), [['plan', 2]]);
    end(1, 'aborted');
    assert.equal(run.status, 'running');
    end(2);
    assert.equal(run.status, 'completed');
    assert.equal(activeRun(project), undefined);
    begin(3);
    user('wp_1');
    user('wp_missing');
    end(3);
    assert.equal(project.runs.length, 1);
  }
});

test('待处理请求只接受本轮认领的结算，认领后未入模不能报成功', () => {
  for (const [reason, status] of [['completed', 'unknown'], ['blocked', 'blocked'], ['aborted', 'aborted'], ['error', 'error']]) {
    const { project, begin, end, claim } = fixture();
    const run = startRun(project, 'wp_1', 'sync', 1);
    begin(1);
    claim(2, 'wp_1');
    end(1, 'blocked');
    assert.equal(run.status, 'queued');
    begin(2);
    claim(2, 'wp_1');
    end(2, reason);
    assert.equal(run.turn, null);
    assert.equal(run.status, status);
  }
});

test('后台作业按注册身份归回原轮次，复用调用号不会覆盖后续命令失败', () => {
  const { project, begin, end, user, call, result, job } = fixture();
  begin(1);
  user('first');
  call(1, 'call_0');
  const finish = job('job1', 'call_0');
  end(1);
  begin(2);
  user('second');
  call(2, 'call_0');
  result('call_0', 9);
  end(2);
  finish();
  finish();
  assert.deepEqual(project.runs.map(r => r.evidence), [[command(9)], [command(0)]]);
});

test('同一调用的拒绝或异常退出优先于宿主作业的成功码，不依赖回执顺序', () => {
  for (const first of [true, false]) {
    const { project, begin, user, call, result, job } = fixture();
    begin(1);
    user('start');
    for (const [id, code] of [['a', 'denied'], ['b', 7], ['c', null]]) {
      call(1, id);
      const finish = job('job-' + id, id);
      if (first) finish();
      result(id, code);
      if (!first) finish();
    }
    assert.deepEqual(project.runs[0].evidence, [failed, command(7), command(0)]);
  }
});

test('超限作业丢弃最旧映射，嵌套工具仍沿用原轮次', () => {
  const { project, begin, user, call, job } = fixture();
  begin(1);
  user('start');
  call(1, 'root');
  const finish = Array.from({ length: 97 }, (_, i) => job('job-' + i, 'nested-' + i, 'root'));
  finish[0]();
  assert.deepEqual(project.runs[0].evidence, []);
  finish.at(-1)();
  assert.deepEqual(project.runs[0].evidence, [command(0)]);
});

test('工作区文件清单不能挤走失败证据，面板和模型上下文都保持原时间顺序', async () => {
  const { project, services, send, begin, user, call, result } = fixture();
  begin(1);
  user('start');
  call(1, 'a');
  result('a', 9);
  call(1, 'b');
  result('b', 'denied');
  send('workspace/changes', { turn: 1 });
  const files = Array.from({ length: 24 }, (_, i) => ({ path: 'src/' + i + '.ts' }));
  services.workspaceChanges = { summary: () => ({turn: 1, cwd, files}) };
  await Promise.resolve();
  const { evidence } = project.runs[0];
  assert.equal(evidence.length, 24);
  assert.deepEqual(evidence.slice(0, 2), [command(9), failed]);
  assert.deepEqual(limitedEvidence(evidence, 8), [command(9), failed, ...evidence.slice(-6)]);
});
