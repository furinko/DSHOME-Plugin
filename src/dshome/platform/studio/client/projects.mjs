import { projectSelection, projectAt } from './selection.mjs';
import { isDirty } from './session.mjs';
import { usePageVisible } from './visibility.mjs';

const running = item => ['queued', 'running'].includes(item.runs[0]?.status);
const states = {
  queued: 'ProjectQueued', running: 'ProjectRunning', completed: 'ProjectCompleted', aborted: 'ProjectAborted',
  blocked: 'TaskPlan_blocked', error: 'TaskStatus_failed', unknown: 'ProjectUnknown',
  pending: 'TaskPlan_pending', active: 'TaskPlan_in_progress', done: 'TaskPlan_done', paused: 'TaskStatus_paused',
};
const paths = text => text.split(/\r?\n/).map(line => line.trim().replace(/^"(.+)"$/, '$1')).filter(Boolean);
const emptyRoot = () => ({ label: '', path: '' });

// Two different workspaces often have the same leaf name. Only derive
// disambiguating labels for unnamed folders. Preserve the user's own labels.
function foldersFor(roots) {
  const folders = roots.map(root => {
    const path = paths(root.path)[0] ?? '';
    const parts = path.split(/[\\/]/).filter(Boolean);
    return { path, parent: parts.at(-2), name: parts.at(-1) ?? '', label: root.label.trim() };
  });
  return folders.map(({ path, parent, name, label }) => {
    const sameName = folders.filter(f => f.name === name);
    const value = sameName.length > 1 && parent ? parent + ' · ' + name : name;
    return { path, label: label || value.slice(0, 48) };
  });
}

export function createProjectPanel(React, ui, { projectPollMs = 2500 } = {}) {
  const { h, row, box, note, field, input, area, select, btn, summary } = ui;

  function Connect({ t, disabled, submit, scope }) {
    const [roots, setRoots] = React.useState([emptyRoot()]);
    const [goal, setGoal] = React.useState('');
    const [overflow, setOverflow] = React.useState(false);
    React.useLayoutEffect(() => {
      setRoots([emptyRoot()]); setGoal(''); setOverflow(false);
    }, [scope?.table, scope?.rowId]);
    const update = (i, patch) => setRoots(list => list.map((item, j) => i === j ? { ...item, ...patch } : item));
    function paste(event, i) {
      const values = paths(event.clipboardData.getData('text/plain'));
      if (!values.length) return;
      event.preventDefault();
      const over = roots.length - 1 + values.length > 6;
      setOverflow(over);
      if (over) return;
      const next = [...roots];
      next.splice(i, 1, ...values.map((path, j) => ({ path, label: j ? '' : roots[i].label })));
      setRoots(next);
    }
    const folders = foldersFor(roots);
    const duplicate = folders.some((r, i) => folders.slice(0, i).some(p => (r.label && r.label === p.label) || (r.path && r.path === p.path)));
    const invalid = disabled || overflow || duplicate || !goal.trim() || folders.some(r => !r.path || !r.label || r.path.length > 2048);
    const bind = plan => { if (!invalid) submit(folders, goal.trim(), plan); };
    return h('div', { className: 'wsc-project-body' },
      note(t('ProjectRootHint')),
      ...roots.map((root, i) => h('div', { key: i, className: 'wsc-project-root' },
        field(t(i ? 'ProjectExtra' : 'ProjectMain') + (i ? ' ' + i : ''), input(root.label, label => update(i, { label }), {
          maxLength: 48, disabled, placeholder: folders[i].label || t('ProjectLabel'), 'aria-label': t('ProjectLabel') + ' ' + (i + 1),
        })),
        field(t('ProjectPath'), input(root.path, path => { setOverflow(false); update(i, { path }); }, {
          maxLength: 2048, disabled, 'aria-label': t('ProjectPath') + ' ' + (i + 1), onPaste: e => paste(e, i),
        })),
        roots.length > 1 && btn('×', () => { setOverflow(false); setRoots(roots.filter((_, j) => i !== j)); }, disabled, 'plain',
          { 'aria-label': t('Remove') + ' ' + (i + 1) }))),
      overflow && h('div', { role: 'alert', className: 'wsc-flag' }, t('ProjectRootLimit')),
      duplicate && h('div', { role: 'alert', className: 'wsc-flag' }, t('ProjectRootDuplicate')),
      roots.length < 6 && row(btn('＋ ' + t('ProjectAddRoot'), () => setRoots([...roots, emptyRoot()]), disabled, 'plain')),
      field(t('ProjectGoal'), area(goal, setGoal, { rows: 2, disabled, maxLength: 2000, placeholder: t('ProjectGoalHint'), 'aria-label': t('ProjectGoal') })),
      note(t('ProjectPermission')),
      row(btn(t('ProjectBindPlan'), () => bind(true), invalid, 'primary'), btn(t('ProjectBind'), () => bind(false), invalid, '')));
  }

  function Detach({ t, item, disabled, remove }) {
    const [ask, setAsk] = React.useState(null);
    if (ask !== item.id) return btn(t('ProjectDetach'), () => setAsk(item.id), disabled, 'plain');
    return row(note(item.roots[0].label + ' · ' + t('ProjectDetachHint')),
      btn(t('ProjectConfirmDetach'), () => remove(item), disabled, 'danger'),
      btn(t('Cancel'), () => setAsk(null), false, 'plain'));
  }

  function activity(t, item, run) {
    const evidence = run.evidence.map(e => {
      if (e.kind === 'command') return e.tool + ' · ' + t('ProjectExit') + ' ' + (e.exitCode ?? '—');
      if (e.kind === 'failed') return t('ProjectToolFailed') + ' · ' + e.tool;
      return [t(e.kind === 'changed' ? 'ProjectChanged' : 'ProjectPresented'), item.roots[e.root]?.label, e.path].join(' · ');
    });
    return h('div', { className: 'wsc-project-activity', key: run.id },
      h('strong', null, t('ProjectRun_' + run.mode) + ' · ' + t(states[run.status])),
      run.summary && h('div', { className: 'wsc-text' }, run.summary),
      evidence.length ? summary(t('ProjectEvidence') + ' · ' + evidence.length,
        h('ul', null, ...evidence.map((text, i) => h('li', { key: i }, text))))
        : run.status === 'completed' && ['execute', 'chat'].includes(run.mode) && note(t('ProjectNoEvidence')));
  }

  function Project({ t, item, focus, progress, disabled, run, open, remove }) {
    const [latest, ...history] = item.runs;
    const locked = disabled || running(item);
    const primary = item.reviewId ? 'sync' : item.nextId ? 'execute' : 'plan';
    return h('div', { className: 'wsc-project-body' },
      h('div', { className: 'wsc-text' }, item.goal),
      focus && h('strong', null, focus),
      row(...['plan', 'execute', 'sync'].map(mode => btn(t('ProjectRun_' + mode), () => run(item, mode),
        locked || (mode === 'execute' && item.plan.length > 0 && !item.nextId),
        mode === primary ? 'primary' : '', { key: mode, 'data-project-run': mode })),
      btn(t('ProjectChat'), open, false, 'plain')),
      item.reviewId && note(t('ProjectReview')),
      latest?.status === 'unknown' && box('flag', t('ProjectCheckFirst')),
      latest?.status === 'completed' && latest.stepId && latest.stepId === item.nextId && !!latest.evidence.length &&
        box('flag', t('ProjectStepOpen')),
      latest && activity(t, item, latest),
      progress && summary(progress,
        h('ol', null, ...item.plan.map(step => h('li', { key: step.id }, [step.priority, t(states[step.status]), step.title].filter(Boolean).join(' · '))))),
      history.length > 0 && summary(t('ProjectRecent'), history.map(entry => activity(t, item, entry))),
      summary(t('ProjectMain') + ' · ' + item.roots[0].label + (item.roots.length > 1 ? ' +' + (item.roots.length - 1) : ''),
        h('div', null, ...item.roots.map((root, i) => note(root.label + ' · ' + root.path)),
          note(t('ProjectPermission')), h(Detach, { t, item, disabled: locked, remove }))));
  }

  return function ProjectPanel({ x, locked }) {
    const { tab, s, api, t, session, active, openAssistant } = x;
    const { board, projects: doc } = s;
    const items = doc?.items ?? [];
    const [expanded, setExpanded] = React.useState(false);
    const [choice, choose] = React.useState('');
    const [issue, setIssue] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const bodyId = 'wsc-project-' + String(React.useId()).replace(/[^a-zA-Z0-9_-]/g, '');
    const flight = React.useRef(null);
    const refreshed = React.useRef(0);
    const table = items[0]?.scope?.table ?? (!items.length && expanded ? choice : '');
    const target = React.useMemo(() => projectSelection(s, table), [s.data, s.ui, board.definition, table]);
    const match = target && projectAt(items, target.scope);
    const project = match?.orphaned ? null : match;
    const offline = x.snap?.issue?.code === 'DISCONNECTED';
    const pageVisible = usePageVisible(React);
    const live = active && pageVisible && !offline;
    const editing = s.changes.length > 0 || !s.valid;
    const disabled = !live || busy || !doc || s.projectReadError || board.archived || locked;
    const pollMs = items.some(item => running(item) || item.pending) ? projectPollMs : projectPollMs * 4;
    const maxCommit = Math.max(0, ...items.map(item => item.commit?.revision ?? 0));

    function accept(ctrl, next) {
      if (ctrl.signal.aborted) return false;
      if (!Number.isSafeInteger(next?.version) || !Array.isArray(next.items)) throw Error(t('ProjectReadError'));
      const current = tab.read().projects;
      if (current && next.version < current.version) return false;
      // A host restart can make an in-flight turn unknown without a new disk version.
      if (!current || current.version !== next.version || tab.read().projectReadError ||
        next.items.some((item, i) => item.orphaned !== current.items[i]?.orphaned ||
          item.runs[0]?.status !== current.items[i]?.runs[0]?.status)) {
        tab.set({ projects: next, projectReadError: false });
      }
      return true;
    }

    async function refresh() {
      if (!live || flight.current) return;
      const ctrl = new AbortController();
      flight.current = { ctrl };
      try {
        accept(ctrl, await api.studio({ action: 'assistantProjects', boardId: board.id }, ctrl.signal));
      } catch {
        if (!ctrl.signal.aborted && !tab.read().projectReadError) tab.set({ projectReadError: true });
      } finally { if (flight.current?.ctrl === ctrl) flight.current = null; }
    }
    React.useEffect(() => {
      setBusy(false);
      if (live) void refresh();
      return () => {
        flight.current?.ctrl.abort();
        flight.current = null;
      };
    }, [live, board.id, api]);
    React.useEffect(() => { setIssue(''); }, [board.id, table, target?.scope?.rowId]);
    React.useEffect(() => {
      if (!live || !items.length) return;
      const timer = setInterval(refresh, pollMs);
      return () => clearInterval(timer);
    }, [live, board.id, api, items.length, pollMs]);
    React.useEffect(() => {
      if (editing) refreshed.current = 0;
      if (!live || locked || maxCommit <= Math.max(board.revision, refreshed.current)) return;
      refreshed.current = maxCommit;
      void tab.reloadSaved();
      void session.reload();
    }, [live, maxCommit, board.revision, locked, editing]);

    async function submit(action, payload, plan = false) {
      const now = tab.read();
      if (disabled || isDirty(now) || now.stale || busy || flight.current?.writing
        || now.ui !== s.ui || now.board !== board || now.projects !== doc) return;
      if (session.read().active !== tab.key) session.select(tab);
      flight.current?.ctrl.abort();
      const ctrl = new AbortController();
      flight.current = { ctrl, writing: true };
      setBusy(true);
      setIssue('');
      const base = { boardId: board.id, expectedRevision: board.revision };
      const send = (req, version) => api.studio({ ...base, ...req, version }, ctrl.signal);
      const run = (projectId, mode) => ({
        action: 'assistantRunProject', projectId, mode, context: { selected: target.selected },
        requestId: crypto.randomUUID(), consent: true,
      });
      const stillHere = () => !ctrl.signal.aborted && session.read().active === tab.key
        && tab.read().board === board && tab.read().ui === s.ui;
      try {
        const request = action === 'assistantRunProject' ? run(payload.projectId, payload.mode) : { action, ...payload };
        const next = await send(request, doc.version);
        if (!accept(ctrl, next)) return;
        if (plan) {
          const linked = projectAt(next.items, payload.scope);
          if (!linked || !stillHere() || isDirty(tab.read())) return;
          if (!accept(ctrl, await send(run(linked.id, 'plan'), next.version))) return;
        }
        if ((plan || action === 'assistantRunProject') && stillHere()) openAssistant(tab);
      } catch (err) {
        if (!stillHere()) return;
        setIssue(err?.code === 'STALE' ? t('ProjectStale') : err?.code === 'UNCERTAIN'
          ? t('ProjectCheckFirst') : err?.message || t('TaskErrorGeneric'));
        flight.current = null;
        void refresh();
      } finally {
        if (flight.current?.ctrl === ctrl) flight.current = null;
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }

    const remove = item => submit('assistantUnbindProject', { projectId: item.id, confirm: true });
    const orphaned = items.filter(item => item.orphaned);
    const scopeLabel = target?.label ?? (table ? t('ProjectNoRow') : t('ProjectBoard'));
    const latest = project?.runs[0];
    const next = project?.plan.find(s => s.id === project.nextId);
    const step = next ?? project?.plan.find(s => s.status === 'blocked' || s.status === 'paused');
    const focus = step && [step.priority, t(next ? 'ProjectNext' : states[step.status]), step.title].filter(Boolean).join(' · ');
    const progress = project?.plan.length ? t('TaskPlan') + ' · ' + project.plan.filter(s => s.status === 'done').length + '/' + project.plan.length : '';
    const brief = latest && latest.status !== 'completed' ? t(states[latest.status]) : focus || progress || (latest && t('ProjectCompleted'));
    return h('section', { className: expanded ? 'wsc-project' : 'wsc-project wsc-project-compact', 'data-project-panel': board.id, 'aria-label': t('ProjectHub') },
      row(btn((expanded ? '▾ ' : '▸ ') + t(!items.length && doc && !board.archived ? 'ProjectConnect' : 'ProjectHub'), () => setExpanded(v => !v), false, 'plain',
        { 'aria-expanded': expanded, 'aria-controls': bodyId, 'data-project-toggle': 'true' }),
      !expanded && s.projectReadError && note(t('ProjectReadError')),
      project && h('strong', { className: 'wsc-project-name', title: project.goal }, project.roots[0].label),
      project?.scope && note(scopeLabel),
      !!items.length && !project && note(t(target ? 'ProjectNoMatch' : 'ProjectNoRow')),
      !expanded && brief ? h('span', { className: 'wsc-project-brief', title: brief }, brief) : box('grow'),
      project?.commit && note(t('ProjectCommitted') + ' v' + project.commit.revision),
      !!project?.pending && btn(t('ProjectPending') + ' ' + project.pending, () => openAssistant(tab), false, 'primary'),
      project && !expanded && !project.pending && btn(t('ProjectChat'), () => openAssistant(tab), false, 'plain'),
      expanded && btn(t('ProjectCheck'), () => { setIssue(''); void refresh(); }, !live || busy, 'plain')),
      expanded ? h('div', { className: 'wsc-project-body', id: bodyId },
        !items.length && doc && field(t('ProjectScope'), select(choice,
          [['', t('ProjectBoard')], ...board.definition.tables.filter(source => !source.scan).map(source => [source.key, (source.label || source.key) + ' · ' + t('ProjectRow')])],
          choose, { 'aria-label': t('ProjectScope'), disabled })),
        !project && table && note(scopeLabel),
        (s.projectReadError || issue) && h('div', { role: 'alert', className: 'wsc-alert' }, issue || t('ProjectReadError')),
        !doc && !s.projectReadError && note(t('Loading')),
        editing && box('flag', t('ProjectSaveFirst')),
        project ? h(Project, { key: project.id, t, item: project, focus, progress, disabled,
          run: (item, mode) => submit('assistantRunProject', { projectId: item.id, mode }),
          open: () => openAssistant(tab), remove })
          : target && !match && doc && !board.archived && h(Connect, { scope: target.scope, t, disabled,
            submit: (roots, goal, plan) => submit('assistantBindProject', { scope: target.scope, roots, goal, consent: true }, plan) }),
        ...orphaned.map(item => h('div', { key: item.id, className: 'wsc-row' },
          note(t('ProjectMissing') + ' · ' + item.roots[0].label), h(Detach, { t, item, disabled, remove }))))
        : h('div', { id: bodyId, hidden: true }));
  };
}
