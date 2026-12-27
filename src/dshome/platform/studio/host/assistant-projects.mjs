import { createHash, randomUUID } from 'node:crypto';
import { isSensitive, samePath } from '../sources/project.mjs';
import { check, problem } from './requests.mjs';
import { inProject, projectInstructions, projectRoots, projectScope, publicProject } from './project-context.mjs';
import { activeRun, reviewStepId, startRun, trackProject } from './project-runs.mjs';
import { needsReview } from './assistant-cards.mjs';

const stale = '项目或工作台已经变化，请核对最新进度后再操作。';
const busy = '项目会话正在处理，请先等待本轮结束或在原生对话中停止。';
const wrongDirectory = '原生会话的工作目录与项目不一致，已停止关联。请核对目录后重新绑定。';
const boardTools = new Set(['wb_write_draft', 'wb_overview', 'wb_read_definition', 'wb_query_rows', 'wb_task_list',
  'wb_task_detail', 'wb_guide', 'wb_read_draft', 'wb_propose_data_change']);
const timeline = new Set(['timeline_tasks', 'timeline_pull', 'timeline_read']);
const progressTools = new Set([...timeline, 'work_plan', 'todo_write']);
const planTools = new Set([...progressTools, 'read', 'read_image', 'glob', 'grep', 'timeline_tree', 'ask_user_question']);

function toolDenial(name, mode) {
  if (name.startsWith('wb_')) return boardTools.has(name) ? undefined : '改台和受控任务请在普通对话中操作。';
  if (mode === 'review' && !progressTools.has(name)) return '本轮只核对计划和工作台回填。';
  if (mode === 'sync' || (mode === 'reconcile' && !timeline.has(name))) return '整理回填只允许核对计划和工作台数据。';
  if (mode === 'plan' && !planTools.has(name)) return '规划阶段仅允许调查、更新计划和提出工作台数据修改。';
}

function toolMode(s) {
  const run = activeRun(s.project);
  if (run?.mode === 'sync' && run.stepId) return 'reconcile';
  return run?.mode === 'execute' && s.reviewTurn === run.turn ? 'review' : run?.mode;
}

function reviewPatch(project, args) {
  const id = reviewStepId(project);
  const task = args?.tasks?.[0];
  return id && id === activeRun(project)?.stepId && task?.id === id && task.status === 'done'
    && args.tree === undefined && Array.isArray(args.tasks) && args.tasks.length === 1
    && Object.keys(task).every(key => ['id', 'status', 'note'].includes(key));
}

export const isProjectSession = id => id?.startsWith('whale-project-');
const projectInput = message => message.source?.kind === 'whale-project' || /^wp_[0-9a-f]{64}$/.test(message.source?.rpcId);
const inbox = agent => [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])];

// The native cancel command keeps the inbox, and an interrupted pre-step can
// return its claim later. Remove only this request and its own review notice.
function discard(agent, id) {
  for (const message of inbox(agent)) {
    if (message.source?.rpcId === id || message.source?.projectRequest === id) agent.inbox.remove(message.id);
  }
}

function find(doc, id) {
  const item = doc.items.find(p => p.id === id);
  check(item && item.sessionId === 'whale-project-' + item.id, 'STALE', stale);
  return item;
}

function checkVersion(request, doc, board) {
  check(request.version === doc.version && request.expectedRevision === board.revision, 'STALE', stale);
}

// Session identity is minted once per binding. Never take the board drawer's
// last-used chat as authority for a directory, even after a cold resume.
export function createAssistantProjects({ store, now, sessions, get, alive, owned, archived, attach, close }) {
  const resolving = new Map();
  const agentFor = id => get('agents')?.get?.(id);
  const controller = () => get('sessionController');
  const matches = (agent, p) => inProject(agent?.session, p, get('workingDirectory'));
  function reconcile(p) {
    const run = activeRun(p);
    const s = sessions.get(p.sessionId);
    if (run && !(s?.project && alive(s) && activeRun(s.project)?.id === run.id)) run.status = 'unknown';
    return p;
  }

  function view({ document: doc, board }) {
    return { version: doc.version, items: doc.items.map(p => {
      reconcile(p);
      let orphaned = false;
      try { projectScope(board, p.scope); } catch { orphaned = true; }
      return { ...publicProject(p), id: p.id, sessionId: p.sessionId, updatedAt: p.updatedAt, runs: p.runs, orphaned };
    }) };
  }

  function changed(s) {
    if (!alive(s)) return;
    s.project.updatedAt = now();
    s.dirtyProject = true;
    if (s.savingProject) return;
    // Fold bursts of tool/plan events while one durable write is in flight.
    s.savingProject = Promise.resolve().then(async () => {
      try {
        while (owned(s) && s.dirtyProject) {
          s.dirtyProject = false;
          await store.projects(s.boardId, () => owned(s), doc => {
            const target = find(doc, s.project.id);
            Object.assign(target, structuredClone(s.project));
          }, { summaryOnly: true });
          s.projectError = null;
        }
      } catch {
        s.projectError = '项目进度未能保存，请以宿主对话和工作台回执为准。';
      } finally { s.savingProject = null; }
    });
  }

  function cards(s) {
    if (!s.project) return;
    const items = [...s.cards.values()].filter(c => c.boardId === s.boardId);
    const pending = items.filter(needsReview).length;
    const committed = items.filter(c => c.status === 'committed').sort((a, b) => b.resultRevision - a.resultRevision)[0];
    const p = s.project;
    const newer = committed?.resultRevision > (p.commit?.revision ?? 0);
    if (!newer && pending === p.pending) return;
    p.pending = pending;
    if (newer) {
      p.commit = { revision: committed.resultRevision, count: committed.actions?.length ?? 0 };
      const run = p.runs.find(r => r.id === committed.projectRunId);
      if (run) run.resultRevision = committed.resultRevision;
    }
    changed(s);
  }

  function observe(s) {
    s.tracker = trackProject(s.project, get, now, () => changed(s));
    s.tracker.readPlan(agentFor(s.sessionId)?.session);
    cards(s);
  }

  function stop(s) {
    s.releaseTools?.();
    const run = activeRun(s.project);
    if (!run || run.mode === 'chat') return;
    const agent = agentFor(s.sessionId);
    try {
      controller()?.cancel({ sessionId: s.sessionId });
      discard(agent, run.id);
      agent?.whenIdle?.().then(() => discard(agent, run.id)).catch(() => {});
    } catch { /* The admission gate also rejects any remaining input. */ }
  }

  // A persisted prompt is not a fresh grant. Recheck before the host admits
  // it, including after a native restart or a delayed return to the inbox.
  async function preStep({ agent, messages, signal, turn }, next) {
    if (!isProjectSession(agent.session.id)) return next();
    const s = sessions.get(agent.session.id);
    const commands = messages.filter(projectInput);
    const reject = { kind: 'reject' };
    if (!s?.project) return commands.length ? reject : next();
    const run = activeRun(s.project);
    if (commands.some(({ source }) => !run || (source.kind === 'whale-project'
      ? run.id !== source.projectRequest || s.reviewTurn !== turn
      : run.id !== source.rpcId || run.status !== 'queued'))) return reject;
    if (!alive(s) || !matches(agent, s.project) || archived(s.sessionId)) return reject;
    if (commands.length || messages.some(m => m.source?.kind === 'user')) {
      try {
        await projectRoots(s.project.roots);
        const { board, document } = await store.projects(s.boardId, () => alive(s) && !signal.aborted);
        if (board.archived) return reject;
        projectScope(board, find(document, s.project.id).scope);
      } catch { return reject; }
    }
    return alive(s) && !signal.aborted && matches(agent, s.project) ? next() : reject;
  }

  function guard({ agent, name, arguments: args }, s = sessions.get(agent?.session?.id)) {
    if (!s?.project) return;
    if (!alive(s) || archived(s.sessionId) || !matches(agent, s.project)) return wrongDirectory;
    const mode = toolMode(s);
    if (mode === 'reconcile' && name === 'timeline_tasks' && !reviewPatch(s.project, args)) {
      return '只能核对当前树里上次受阻的步骤。确认该项已验收时，仅用 id、status 和 note 标记完成。';
    }
    return toolDenial(name, mode);
  }

  // DSH captures tool availability before assembling the prompt. Narrow only
  // this agent's inherited tools. The dispatch guard also covers late tools.
  function selectTools(s) {
    s.releaseTools?.();
    s.releaseTools = null;
    try {
      const agent = agentFor(s.sessionId);
      const tools = agent?.ctx?.tools;
      if (!tools?.restrict) return;
      const mode = toolMode(s);
      const deny = tools.getAll(agent).map(t => t.name).filter(name => name !== 'run_code' && toolDenial(name, mode));
      if (deny.length) s.releaseTools = tools.restrict({ deny });
    } catch { /* Hosts without a scoped registry still enforce the guard. */ }
  }

  // Stay within the user's current turn. One missing handoff can prompt a
  // read-only follow-up; it must never spawn a second executor or repeat work.
  function beforeStop({ agent, turn, signal }) {
    const s = sessions.get(agent.session?.id);
    if (!s?.project || !alive(s) || signal.aborted || s.reviewTurn === turn || !matches(agent, s.project)) return;
    const p = s.project, run = activeRun(p);
    if (run?.turn !== turn || s.steeredTurn === turn) return;
    const reminders = [];
    if (run.mode === 'plan' && !p.plan.length && s.proposedTurn !== turn) {
      reminders.push('尚未收到可复用的步骤。请用宿主计划工具记录下一步，或按已有表结构提出计划卡。');
    }
    if (run.mode === 'execute' && run.evidence.length) {
      if (p.plan.some(step => step.id === run.stepId && step.status === 'pending')) {
        reminders.push('本轮目标在原生计划中仍为待办。请按已有证据更新进度，未通过验收不要标记完成。');
      }
      if (s.proposedTurn !== turn) reminders.push('还没有本轮回填。请核对已有行，将实际产出、验证结果或阻塞提交为 wb_propose_data_change。');
    }
    if (!reminders.length) return;
    s.reviewTurn = turn;
    selectTools(s);
    agent.steer({ id: randomUUID(), role: 'user', source: { kind: 'whale-project', projectRequest: run.id, form: 'notice', summary: '核对项目回填' },
      content: [{ type: 'text', text: reminders.join('') + '只整理已有事实，禁止重复执行或修改文件。不适合落表时请说明原因并结束。' }] });
  }

  function event(s, session, event) {
    if (!s.tracker) return;
    if (!inProject(session, s.project, get('workingDirectory'))) {
      close(s);
      return;
    }
    const current = activeRun(s.project);
    if (event.type === 'user/message' && current && current.turn === event.data.turn) {
      const source = event.data.source;
      if (['user', 'user-rpc'].includes(source?.kind) && source.rpcId !== current.id) s.steeredTurn = event.data.turn;
    }
    const pending = event.type === 'turn/end' && current;
    s.tracker.event(session, event);
    if (pending) selectTools(s);
    if (pending && pending.mode !== 'chat' && ['aborted', 'error', 'blocked'].includes(pending.status)) {
      queueMicrotask(() => discard(agentFor(s.sessionId), pending.id));
    }
  }

  function subscribe(tools, events, preStepInstalled) {
    const subscriptions = [];
    function dispose() {
      for (const off of subscriptions.splice(0)) { try { off(); } catch {} }
    }
    try {
      subscriptions.push(tools.guard(guard));
      if (!preStepInstalled) subscriptions.push(events.on('agent/pre-step', preStep));
      subscriptions.push(events.on('tools/result', (exec, value) => {
        const s = sessions.get(exec.agent?.session?.id);
        if (s?.tracker && alive(s)) s.tracker.tool(exec, value);
      }));
      subscriptions.push(events.on('agent/inbox/claimed', ({ agent, message, turn }) => {
        const s = sessions.get(agent.session.id);
        if (s?.tracker && alive(s)) event(s, agent.session, { type: 'agent/inbox/claimed', data: { message, turn } });
      }));
      subscriptions.push(events.on('agent/turn-stopping', beforeStop));
      return dispose;
    } catch {
      dispose();
      throw problem('UNAVAILABLE', '无法订阅原生工具结果。');
    }
  }

  async function bind(r, access) {
    check(!isSensitive(r.goal), 'INVALID', '请移除项目目标中的凭据。');
    const roots = await projectRoots(r.roots);
    const id = randomUUID();
    const result = await store.projects(r.boardId, access.authorized, (doc, board) => {
      checkVersion(r, doc, board);
      const scope = projectScope(board, r.scope);
      check(doc.items.every(p => p.scope && scope && p.scope.table === scope.table && p.scope.rowId !== scope.rowId),
        'INVALID', '请绑定同一张表中的其他记录，或先解除已有绑定。');
      doc.items.push({ id, sessionId: 'whale-project-' + id, scope, roots, goal: r.goal.trim(),
        updatedAt: now(), plan: [], runs: [], pending: 0, commit: null });
    });
    return view(result);
  }

  async function unbind(r, access) {
    let session;
    const result = await store.projects(r.boardId, access.authorized, (doc, board) => {
      checkVersion(r, doc, board);
      const p = find(doc, r.projectId);
      session = sessions.get(p.sessionId);
      check(!session || session.peer === (access.peer ?? null), 'DENIED');
      check(!resolving.has(p.id) && !session?.opening && !(session && activeRun(session.project)) && agentFor(p.sessionId)?.status !== 'running'
        && ![...session?.cards.values() ?? []].some(c => c.promise), 'INVALID', busy);
      doc.items.splice(doc.items.indexOf(p), 1);
    });
    if (session) close(session);
    return view(result);
  }

  async function resolveAgent(p, access) {
    const { sessionId, roots } = p;
    check(!archived(sessionId), 'NOT_FOUND', '项目会话已归档，请先在宿主恢复或重新绑定。');
    let agent = agentFor(sessionId);
    const sc = controller();
    if (!agent) {
      try {
        const found = await sc.resolveAgent(sessionId);
        if (found.error && found.error.code !== 'session/not-found') throw found.error;
        agent = found.agent;
        if (!agent && !p.runs.length && access.authorized()) {
          const cwd = roots[0].path;
          const registry = get('workspaceRegistry');
          const workspace = await registry?.resolveByPath?.(cwd);
          const mainDir = workspace
            ? (registry?.environments?.mainDirectory?.(workspace.defaultEnvironmentId) ?? cwd)
            : cwd;
          if (workspace && !samePath(mainDir, cwd)) throw problem('STALE');
          if (!access.authorized()) throw problem('DENIED');
          const target = workspace?.id ? { workspaceId: workspace.id } : { cwd };
          const created = await sc.create({ sessionId, agentPreset: 'standard', ...target });
          if (created?.sessionId === sessionId) agent = agentFor(sessionId);
          if (agent && sc.rename) {
            try { await sc.rename({ sessionId, title: '项目 · ' + roots[0].label }); } catch {}
          }
        }
      } catch { throw problem('UNAVAILABLE', '无法开启项目原生会话，请核对工作区和宿主会话服务。'); }
    }
    check(agent, 'NOT_FOUND', '未找到原生项目会话，请核对宿主历史或重新绑定。');
    check(matches(agent, p), 'STALE', wrongDirectory);
    return agent;
  }

  async function open(r, access, snapshot) {
    const { document: doc, board } = snapshot ?? await store.projects(r.boardId, access.authorized);
    const p = find(doc, r.projectId);
    check(!board.archived, 'INVALID', '工作台已归档。');
    if (r.version !== undefined) checkVersion(r, doc, board);
    const scope = projectScope(board, p.scope);
    const selected = scope ? r.context?.selected?.[scope.table] : undefined;
    if (selected !== undefined) check(Array.isArray(selected) && selected.length === 1 && selected[0] === scope.rowId, 'STALE', stale);
    await projectRoots(p.roots);
    // The drawer can open while a bind-and-plan request is still creating
    // its session. Share only native resolution, never a caller's grant.
    if (!resolving.has(p.id)) {
      resolving.set(p.id, resolveAgent(p, access).finally(() => resolving.delete(p.id)));
    }
    await resolving.get(p.id);
    const latest = await store.projects(r.boardId, access.authorized);
    const current = find(latest.document, p.id);
    check(!latest.board.archived && access.authorized(), 'DENIED');
    projectScope(latest.board, current.scope);
    reconcile(current);
    return attach({ ...r, sessionId: p.sessionId }, access, current, latest.board);
  }

  // An SDK acknowledgement can also mean "already seen". If the driver has
  // stopped with no terminal event, never leave the board locked or replay it.
  function unconfirmed(s, id) {
    const run = activeRun(s.project);
    if (!alive(s) || run?.id !== id) return;
    run.status = 'unknown';
    selectTools(s);
    changed(s);
    discard(agentFor(s.sessionId), id);
  }

  async function run(r, access) {
    const id = 'wp_' + createHash('sha256').update(r.projectId + ':' + r.requestId).digest('hex');
    const initial = await store.projects(r.boardId, access.authorized);
    const prior = find(initial.document, r.projectId).runs.find(run => run.id === id);
    if (prior) {
      check(prior.mode === r.mode, 'STALE', stale);
      return status(r, access);
    }
    const { sessionId } = await open(r, access, initial);
    const s = sessions.get(sessionId);
    check(s && alive(s) && s.project?.id === r.projectId, 'DENIED');
    const p = s.project;
    const sc = controller();
    check(sc?.prompt && s.sectionAgentCtx && s.tracker, 'UNAVAILABLE', '宿主缺少项目会话、工具门禁或事件服务。');
    await s.savingProject;
    const reserved = await store.projects(r.boardId, access.authorized, (doc, board) => {
      checkVersion(r, doc, board);
      const target = find(doc, p.id);
      projectScope(board, p.scope);
      check(alive(s) && matches(agentFor(sessionId), p), 'STALE', wrongDirectory);
      const agent = agentFor(sessionId);
      check(!activeRun(p) && agent.status === 'idle' && !inbox(agent).some(m => projectInput(m) || m.source?.kind === 'user'), 'INVALID', busy);
      target.updatedAt = now();
      const abandoned = activeRun(target);
      if (abandoned) abandoned.status = 'unknown';
      startRun(target, id, r.mode, target.updatedAt);
    });
    Object.assign(p, structuredClone(find(reserved.document, p.id)));
    try {
      check(access.authorized() && alive(s) && matches(agentFor(sessionId), p), 'STALE', wrongDirectory);
      selectTools(s);
      const receipt = await sc.prompt({ sessionId, requestId: id, mode: 'queue',
        content: [{ type: 'text', text: projectInstructions[r.mode] }] }, access.signal);
      if (!alive(s)) {
        discard(agentFor(sessionId), id);
        throw problem('DENIED');
      }
      if (receipt?.accepted !== true) throw problem('UNCERTAIN');
      const idle = () => unconfirmed(s, id);
      agentFor(sessionId)?.whenIdle?.().then(idle, idle);
    } catch {
      if (activeRun(p)?.status === 'queued') unconfirmed(s, id);
      throw problem('UNCERTAIN', '无法确认原生会话是否收到请求，请检查项目对话，不要重复执行。');
    }
    return !s.savingProject && activeRun(p)?.status === 'queued' ? view(reserved) : status(r, access);
  }

  async function status(r, access) {
    const open = [...sessions.values()].filter(s => s.project && s.boardId === r.boardId);
    await Promise.all(open.map(s => s.savingProject));
    return view(await store.projects(r.boardId, access.authorized));
  }

  return { actions: { assistantProjects: status, assistantBindProject: bind, assistantUnbindProject: unbind, assistantRunProject: run },
    open, observe, selectTools, guard, preStep, subscribe, stop, event, cards };
}
