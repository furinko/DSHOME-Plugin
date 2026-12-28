import { normalizeSelected as normalizeStageSelected } from './selection.mjs';
import { isLiveView, usePageVisible } from './visibility.mjs';

const uid = () => `pb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export function stageStateLabel(state, locale = 'zh') {
  const zh = { idle: '未开始', queued: '排队中', no_change: '无新提案', needs_input: '缺输入', needs_reconcile: '待对账', running: '运行中', needs_review: '待审批', done: '已完成', paused: '已暂停', error: '已停止' };
  const en = { idle: 'Idle', queued: 'Queued', no_change: 'No new items', needs_input: 'Needs input', needs_reconcile: 'Reconcile', running: 'Running', needs_review: 'Review', done: 'Done', paused: 'Paused', error: 'Stopped' };
  return (locale === 'en' ? en : zh)[state] ?? state;
}

function resolvePanelNotice({ errMsg = '', data, dirty = false, dirtyHintText = '', staleInfo = null, focusStage = null, actionMsg = '', locale = 'zh' } = {}) {
  const t2 = (zh, en) => (locale === 'en' ? en : zh);
  if (data?.halted) return {
    kind: 'halted', role: 'status',
    text: t2('本台任务已紧急停止，请到任务面板解除停止。', 'Tasks are halted. Re-enable them in the Tasks panel.'),
  };
  if (dirty) return { kind: 'dirty', text: dirtyHintText, role: 'status' };
  if (errMsg) return { kind: 'error', text: errMsg, role: 'alert' };
  if (data?.error?.message) return { kind: 'error', text: data.error.message, role: 'status' };
  if (staleInfo?.message) return { kind: 'stale', text: staleInfo.message, role: 'status', actions: 'stale' };
  if (data?.loopPause) {
    return {
      kind: 'loop',
      text: data.notice || t2('已达返修轮次上限，自动推进已安全暂停，可再从目标阶段跑一轮或就此打住保持手动。', 'Loop visit limit reached; auto pipeline paused safely.'),
      role: 'status', actions: 'loop',
    };
  }
  if (focusStage) {
    if (focusStage.transitionBlocked && focusStage.state === 'no_change') {
      return { kind: 'needs_input', text: focusStage.transitionBlocked, role: 'status' };
    }
    const missingLabels = (focusStage.missingInputs ?? []).map(m => m.label);
    const reason = missingLabels.length
      ? focusStage.runDisabledReason || t2('缺少必填输入：', 'Missing required inputs: ') + missingLabels.join(locale === 'en' ? ', ' : '、')
      : (focusStage.state !== 'needs_review' && focusStage.state !== 'running' ? focusStage.runDisabledReason : null);
    if (reason) return { kind: focusStage.state === 'needs_input' ? 'needs_input' : 'reason', text: reason, role: 'status' };
    if ((focusStage.stalePendingCount ?? 0) > 0 && focusStage.state !== 'needs_review') {
      return {
        kind: 'stale-pending',
        text: t2(`有 ${focusStage.stalePendingCount} 项基于旧版本的失效提案（不阻塞运行，可重新运行本阶段生成新提案或关闭过期提案）。`, `${focusStage.stalePendingCount} stale proposal(s) from older revisions (do not block running).`),
        role: 'status',
      };
    }
  }
  const notice = data?.notice || actionMsg;
  if (notice && notice !== data?.error?.message) return { kind: 'notice', text: notice, role: 'status' };
  return null;
}

function buildPanelContextText(data, focusStage, locale = 'zh') {
  const t2 = (zh, en) => (locale === 'en' ? en : zh);
  const stages = Array.isArray(data?.stages) ? data.stages : [];
  const labelOf = k => stages.find(s => s.key === k)?.label ?? k ?? '';
  const parts = [];
  if (focusStage?.inputPreview?.length) {
    parts.push(t2('自动输入：', 'Inputs: ') + focusStage.inputPreview.map(i => `${i.label}×${i.count}${i.labels?.length ? `（${i.labels.join('、')}）` : ''}`).join(' · '));
  }
  if (data?.targets?.length) {
    parts.push(t2('锁定目标：', 'Targets: ') + data.targets.map(tp => `${tp.tableLabel} ${(tp.labels ?? []).join('、')}`).join('；'));
  }
  if (focusStage?.branchTargets?.length) {
    parts.push(t2('分支可去：', 'Branches: ') + focusStage.branchTargets.map(labelOf).join(' / ')
      + (focusStage.resolvedNextKey ? `（${t2('预计下一跳：', 'Next: ')}${labelOf(focusStage.resolvedNextKey)}）` : ''));
  }
  return parts.join(' ｜ ');
}

const css = `
.wsc-pb{display:flex;flex-direction:column;gap:7px;padding:9px 12px;background:var(--ws-paper);border:1px solid var(--ws-line);border-radius:12px}
.wsc-pb-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wsc-pb-title{font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary)}
.wsc-pb-tag{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--ws-tint);color:var(--dsw-alias-label-primary);white-space:nowrap}
.wsc-pb-mode{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));white-space:nowrap}
.wsc-pb .wsc-btn.wsc-pb-auto{padding:2px 10px;min-height:26px;font-size:11.5px;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,var(--ws-muted));border-color:var(--ws-line);font-weight:500}
.wsc-pb .wsc-btn.wsc-pb-auto[aria-pressed=true]{background:var(--ws-tint);color:var(--dsw-alias-label-primary);border-color:color-mix(in srgb,var(--ws-accent) 32%,var(--ws-line));font-weight:600}
.wsc-pb .wsc-btn.wsc-pb-auto:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);border-color:var(--ws-accent)}
.wsc-pb .wsc-btn.wsc-pb-view{padding:2px 8px;min-height:26px;font-size:11px;white-space:nowrap}
.wsc-pb-grid{display:flex;align-items:center;gap:14px;overflow-x:auto;padding:2px 0}
.wsc-pb-cell{position:relative;appearance:none;display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:8px;flex:1 1 0;min-width:172px;max-width:380px;height:32px;padding:0 11px;border:1px solid var(--ws-line);border-radius:999px;background:var(--dsw-alias-bg-base,var(--ws-paper));cursor:pointer;text-align:left;color:var(--dsw-alias-label-primary);font:inherit;white-space:nowrap;transition:border-color .12s,background .12s}
.wsc-pb-cell:not(:last-child)::after{content:'→';position:absolute;right:-12px;top:50%;transform:translateY(-50%);font-size:10px;line-height:1;color:var(--dsw-alias-label-tertiary,var(--ws-muted));pointer-events:none}
.wsc-pb-cell:hover{border-color:var(--ws-accent)}
.wsc-pb-cell.on{border-color:color-mix(in srgb,var(--ws-accent) 55%,var(--ws-line));background:var(--ws-tint)}
.wsc-pb-cell-top{display:flex;align-items:center;gap:5px;min-width:0;flex:0 1 auto;overflow:hidden}
.wsc-pb-num{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));flex:none;font-weight:500}
.wsc-pb-lbl{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.wsc-pb-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));white-space:nowrap;flex:none;margin-left:auto;overflow:hidden;text-overflow:ellipsis}
.wsc-pb-cell[data-stage-state=done] .wsc-pb-meta{color:var(--dsw-alias-state-success-primary,var(--ws-accent))}
.wsc-pb-cell[data-stage-state=running] .wsc-pb-meta,.wsc-pb-cell[data-stage-state=queued] .wsc-pb-meta{color:var(--ws-accent);font-weight:600}
.wsc-pb-cell[data-stage-state=no_change] .wsc-pb-meta{color:var(--dsw-alias-state-warn-primary,#b45309);font-weight:600}
.wsc-pb-cell[data-stage-state=needs_review] .wsc-pb-meta{color:var(--dsw-alias-state-warn-primary,#b45309);font-weight:600}
.wsc-pb-cell[data-stage-state=needs_reconcile] .wsc-pb-meta,.wsc-pb-cell[data-stage-state=needs_input] .wsc-pb-meta,.wsc-pb-cell[data-stage-state=error] .wsc-pb-meta{color:var(--ws-danger)}
.wsc-pb-ctrls{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.wsc-pb .wsc-pb-ctrls .wsc-btn{padding:4px 11px;min-height:30px;font-size:12px;white-space:nowrap;border-radius:8px}
.wsc-pb .wsc-btn.wsc-pb-stop{color:var(--dsw-alias-label-tertiary,var(--ws-muted));background:transparent;border-color:transparent}
.wsc-pb .wsc-btn.wsc-pb-stop:not(:disabled):hover{color:var(--ws-danger);background:color-mix(in srgb,var(--ws-danger) 8%,transparent);border-color:transparent}
.wsc-pb-context{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));overflow-wrap:anywhere;line-height:1.45}
.wsc-pb-status{display:flex;flex-direction:column;gap:5px;padding:6px 10px;border:1px solid var(--ws-line);border-radius:9px;background:var(--dsw-alias-bg-base,var(--ws-paper));font-size:12px}
.wsc-pb-info{font-size:12px;color:var(--ws-muted);overflow-wrap:anywhere}
.wsc-pb-warn{font-size:12px;color:var(--dsw-alias-state-warn-primary,#b45309);overflow-wrap:anywhere}
.wsc-pb-err{font-size:12px;color:var(--ws-danger);overflow-wrap:anywhere}
.wsc-pb-props{display:flex;flex-direction:column;gap:3px;padding:6px 10px;border:1px solid var(--ws-line);border-radius:10px;background:var(--dsw-alias-bg-base,var(--ws-paper))}
.wsc-pb-list-head{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,var(--ws-muted));padding-bottom:2px}
.wsc-pb-badge{font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:999px;background:var(--ws-tint);color:var(--dsw-alias-label-primary);white-space:nowrap}
.wsc-pb-list-count{font-size:11.5px;color:var(--dsw-alias-label-secondary,var(--ws-muted));white-space:nowrap}
.wsc-pb-prop{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;padding:1px 0}
.wsc-pb-prop-sum{flex:1;min-width:160px;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.wsc-pb-delta{font-size:11px;padding:1px 7px;border-radius:6px;background:color-mix(in srgb,var(--ws-muted) 10%,transparent);color:var(--dsw-alias-label-secondary,var(--ws-muted));white-space:nowrap;flex:none}
.wsc-pb .wsc-pb-prop .wsc-btn{padding:2px 9px;min-height:26px;font-size:11.5px;white-space:nowrap;border-radius:7px}
.wsc-pb-batch{display:flex;align-items:center;gap:6px;flex-wrap:wrap;border-top:1px solid var(--ws-line);padding-top:5px;margin-top:1px}
.wsc-pb-batch .wsc-pb-info{font-size:11.5px;line-height:1.4;flex:1 1 220px}
.wsc-pb .wsc-pb-batch .wsc-btn{padding:2px 10px;min-height:26px;font-size:11.5px;white-space:nowrap;border-radius:7px}
.wsc-pb{padding:8px 12px;gap:6px}
.wsc-pb-status:not(:has(button)){padding:2px 2px;border-color:transparent;background:transparent}
`;

export function createPlaybookPanel(React, ui, options = {}) {
  const { h, btn } = ui;
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs >= 100 ? options.pollMs : 2500;

  return function PlaybookPanel({ api, board, selected = {}, locale = 'zh', active = true, onStageFocusChange, onBoardRevisionChange, runStageRef, dirty = false }) {
    const t2 = (zh, en) => (locale === 'en' ? en : zh);
    const [preview, setPreview] = React.useState(null);
    const selection = normalizeStageSelected(selected);
    const inputKey = JSON.stringify([board?.id, board?.revision, selection]);
    const data = preview?.id === board?.id ? preview?.data : null;
    const ready = preview?.inputKey === inputKey && data?.revision === board?.revision;
    const halted = data?.halted === true;
    const [focusKey, setFocusKey] = React.useState(null);
    const [showAll, setShowAll] = React.useState(false);
    const [busy, setBusy] = React.useState('');
    const [errMsg, setErrMsg] = React.useState('');
    const [actionMsg, setActionMsg] = React.useState('');
    const [staleInfo, setStaleInfo] = React.useState(null);
    const prevAutoStageRef = React.useRef(null);
    const ctrlRef = React.useRef(null);
    const command = React.useRef(null);
    const dirtyRef = React.useRef(dirty);
    dirtyRef.current = Boolean(dirty);
    const revChangeRef = React.useRef(onBoardRevisionChange);
    revChangeRef.current = onBoardRevisionChange;
    const pageVisible = usePageVisible(React);
    const liveView = isLiveView(active, pageVisible);
    const liveRef = React.useRef(liveView);
    liveRef.current = liveView;
    const supportedRef = React.useRef(data?.supported);
    supportedRef.current = data?.supported;

    const stages = Array.isArray(data?.stages) ? data.stages : [];
    const effectiveKey = focusKey && stages.some(s => s.key === focusKey)
      ? focusKey : (data?.activeStageKey && stages.some(s => s.key === data.activeStageKey) ? data.activeStageKey : (stages[0]?.key ?? null));
    const focusStage = stages.find(s => s.key === effectiveKey) ?? null;
    const branchFocus = focusStage?.branchTargets?.length ? effectiveKey : null;
    const statusContext = { selected: selection, ...(effectiveKey && { focusStageKey: effectiveKey }) };

    function display(result) {
      if (typeof result?.supported === 'boolean') {
        supportedRef.current = result.supported;
        setPreview({ id: board.id, inputKey, data: result });
      }
    }

    React.useEffect(() => {
      const ak = data?.activeStageKey;
      if (ak && prevAutoStageRef.current !== ak) {
        prevAutoStageRef.current = ak;
        setFocusKey(ak);
      }
    }, [data?.activeStageKey]);

    async function loadStatus() {
      if (!api?.studio || !board?.id || command.current || ctrlRef.current || !liveRef.current) return;
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      try {
        const res = await api.studio({ action: 'playbookStatus', id: board.id, ...statusContext }, ctrl.signal);
        if (ctrl.signal.aborted) return;
        display(res);
        setErrMsg('');
        if (!dirtyRef.current && Number.isSafeInteger(res?.revision) && res.revision !== board.revision) revChangeRef.current?.(res.revision);
      } catch (err) {
        if (!ctrl.signal.aborted && err?.name !== 'AbortError') setErrMsg(String(err?.message || ''));
      } finally {
        if (ctrlRef.current === ctrl) ctrlRef.current = null;
      }
    }
    const loadRef = React.useRef(loadStatus);
    loadRef.current = loadStatus;

    React.useEffect(() => {
      setBusy('');
      setFocusKey(null);
      setErrMsg('');
      setActionMsg('');
      setStaleInfo(null);
      prevAutoStageRef.current = null;
      return () => { command.current = null; };
    }, [board?.id]);

    React.useEffect(() => {
      if (!liveView) return undefined;
      let cancelled = false, timer = null;
      const schedule = () => {
        if (cancelled) return;
        timer = setTimeout(tick, supportedRef.current === false ? Math.max(pollMs, 15000) : pollMs);
      };
      const tick = async () => {
        if (cancelled) return;
        await loadRef.current();
        if (!cancelled) schedule();
      };
      if (command.current) {
        command.current.refresh = true;
        schedule();
      } else void tick();
      return () => { cancelled = true; clearTimeout(timer); ctrlRef.current?.abort(); ctrlRef.current = null; };
    }, [inputKey, branchFocus, pollMs, liveView]);

    const filterKeys = !showAll && focusStage?.views?.length ? focusStage.views : null;
    const viewsSig = JSON.stringify(focusStage?.views ?? []);
    React.useEffect(() => {
      if (!onStageFocusChange) return;
      if (!data?.supported || !focusStage) { onStageFocusChange(null); return; }
      onStageFocusChange({
        stageKey: focusStage.key,
        keys: filterKeys,
        label: focusStage.label,
        showAll,
        emptyActionForView: view => (view && focusStage.outputTable && view.table === focusStage.outputTable) ? {
          label: t2('▶ 运行本阶段生成', '▶ Run stage to generate'),
          disabled: !!command.current || !ready || halted || dirtyRef.current || data.pipelineActive || !focusStage.canRun,
          onClick: () => { void runStageRef?.current?.(focusStage.key, 'step'); },
        } : null,
      });
    }, [ready, halted, data?.pipelineActive, data?.supported, focusStage?.key, focusStage?.state, focusStage?.canRun, focusStage?.outputTable, showAll, viewsSig, busy, locale, dirty]);

    React.useEffect(() => () => { onStageFocusChange?.(null); }, [board?.id]);

    async function invoke(tag, req) {
      if (!board?.id || (command.current && !(tag === 'stop' && command.current.tag === 'run'))) return;
      if (req.enabled && (dirtyRef.current || halted)) return;
      // A response issued before this command may have the very same board revision.
      ctrlRef.current?.abort();
      ctrlRef.current = null;
      const ticket = { tag, refresh: false };
      command.current = ticket;
      setBusy(tag);
      setErrMsg('');
      try {
        const control = tag === 'autoApprove' || tag === 'stop';
        const res = await api.studio(control ? { ...req, ...statusContext } : req);
        if (command.current !== ticket) return;
        display(res);
        const la = res?.lastAction;
        if (la?.outcome === 'stale_closed') setStaleInfo({
          message: String(la.message || la.next?.message || ''), stageKey: req.stageKey, taskId: req.taskId, inputKey,
        });
        else setStaleInfo(null);
        if (la?.next?.message) setActionMsg(String(la.next.message));
        else if (la?.message && la.outcome !== 'started') setActionMsg(String(la.message));
        else setActionMsg('');
        revChangeRef.current?.(Number.isSafeInteger(res?.revision) ? res.revision : board.revision);
        return res;
      } catch (err) {
        if (command.current === ticket) setErrMsg(String(err?.publicMessage || err?.message || t2('操作未完成', 'Action failed')));
        return null;
      } finally {
        if (command.current === ticket) {
          command.current = null;
          setBusy('');
          if (ticket.refresh) void loadRef.current();
        }
      }
    }

    async function triggerRun(stageKey, mode) {
      if (!ready || halted || data.pipelineActive || dirtyRef.current) return;
      await invoke('run', {
        action: 'playbookRun', id: board.id, expectedRevision: board.revision, stageKey, mode, consent: true, requestId: uid(), selected: selection,
      });
    }
    if (runStageRef) runStageRef.current = (stageKey, mode = 'step') => triggerRun(stageKey || focusStage?.key, mode);

    async function decideStage(opts) {
      if (!focusStage || reviewDisabled || ((dirtyRef.current || halted) && opts.decision === 'approve')) return;
      if (!opts.proposalId && batchDisabled) return;
      await invoke('decide', {
        action: 'playbookDecide', id: board.id, expectedRevision: data.revision, stageKey: focusStage.key,
        taskId: focusStage.taskId, requestId: uid(), selected: selection, ...opts,
        ...(!opts.proposalId && { proposalIds: focusStage.pendingItems.map(item => item.proposalId) }),
      });
    }

    if (!data || data.supported !== true) return null;

    const dirtyHintText = t2('请先保存或还原未保存修改后再运行或批准阶段提案：阶段任务只读取已保存的工作台数据，当前标签未保存的改动不会传给模型。', 'Save or revert unsaved edits before running stages or approving proposals: tasks read saved board data.');
    const anyRunning = stages.some(s => s.state === 'running' || s.state === 'queued');
    const busyNow = Boolean(busy);
    const runDisabled = !ready || dirty || halted || busyNow || anyRunning || data.pipelineActive || !focusStage?.canRun;
    const pending = focusStage?.pendingItems ?? [];
    const stale = focusStage?.stalePendingCount ?? 0;
    const reviewDisabled = !ready || busyNow || data.pipelineActive || focusStage?.state === 'needs_reconcile';
    const needsChoice = pending.length - stale > 1;
    const approveDisabled = reviewDisabled || dirty || halted;
    const batchDisabled = approveDisabled || focusStage?.state !== 'needs_review' || needsChoice
      || !pending.length || pending.length !== focusStage?.pendingProposals;
    const loopPause = data.loopPause ?? null;
    const noChangeNextKey = focusStage?.resolvedNextKey;
    const staleHere = staleInfo?.inputKey === inputKey && staleInfo.stageKey === effectiveKey && staleInfo.taskId === focusStage?.taskId;
    const notice = resolvePanelNotice({ errMsg, data, dirty, dirtyHintText, staleInfo: staleHere ? staleInfo : null, focusStage, actionMsg, locale });
    const contextText = buildPanelContextText(data, focusStage, locale);

    return h('section', { className: 'wsc-pb', 'data-playbook-panel': 'true', 'aria-label': t2('阶段流程', 'Stage flow') },
      h('style', null, css),

      h('div', { className: 'wsc-pb-top' },
        h('strong', { className: 'wsc-pb-title' }, t2('阶段流程', 'Stage flow')),
        h('span', { className: 'wsc-pb-tag' }, data.hasPlaybook ? t2('阶段托管', 'Playbook') : t2('默认阶段', 'Templates')),
        h('span', { className: 'wsc-pb-mode', 'data-playbook-mode-label': data.pipelineActive ? 'auto-running' : data.mode },
          data.pipelineActive ? t2('托管推进中…', 'Auto pipeline running…') : data.mode === 'auto' ? t2('托管待命', 'Auto ready') : t2('手动步进', 'Manual step')),
        h('span', { style: { flex: '1' } }),
        btn(data.autoApprove ? t2('自动批准提案：开', 'Auto-approve: on') : t2('自动批准提案：关', 'Auto-approve: off'),
          () => { void invoke('autoApprove', { action: 'playbookAutoApprove', id: board.id, enabled: !data.autoApprove, requestId: uid() }); },
          busyNow || ((dirty || halted) && !data.autoApprove), '', {
            className: 'wsc-btn wsc-pb-auto',
            'data-playbook-auto-approve': 'true', 'aria-pressed': Boolean(data.autoApprove),
            title: t2('自动处理本台受控任务已结束的提案。关闭过期项，只落表一份当前版本的增改提案，有多份时暂停等你选择。不会自动跳到下一阶段。', 'Close stale proposals and apply a single current proposal from settled tasks. Multiple choices require manual review. Does not advance stages.'),
          }),
        focusStage && focusStage.views?.length > 0
          ? btn(showAll ? t2('看本阶段视图', 'Stage views only') : t2('看全部视图', 'All views'), () => setShowAll(v => !v), false, 'plain', {
              className: 'wsc-btn plain wsc-pb-view',
              'data-playbook-view-toggle': 'true', 'aria-pressed': showAll,
            })
          : null),

      h('div', { className: 'wsc-pb-grid', 'data-playbook-stages': 'true', role: 'group', 'aria-label': t2('阶段列表', 'Stages') },
        ...stages.map((s, idx) => h('button', {
          key: s.key, type: 'button',
          className: 'wsc-pb-cell' + (focusStage && s.key === focusStage.key ? ' on' : ''),
          'data-playbook-stage': s.key, 'data-stage-state': s.state,
          'aria-pressed': focusStage ? s.key === focusStage.key : false,
          title: s.label + ' · ' + stageStateLabel(s.state, locale)
            + (s.branchTargets?.length ? '\n分支去向：' + s.branchTargets.join(' / ') : '')
            + (s.loopMaxVisits ? '\n单链运行上限：' + s.loopMaxVisits + ' 次' : '')
            + ((s.visits ?? 0) > 0 ? '\n本链已运行 ' + s.visits + ' 次' : ''),
          onClick: () => { setFocusKey(s.key); setShowAll(false); },
        },
          h('span', { className: 'wsc-pb-cell-top' },
            h('b', { className: 'wsc-pb-num' }, String(idx + 1)),
            h('span', { className: 'wsc-pb-lbl' }, s.label)),
          h('span', { className: 'wsc-pb-meta' },
            stageStateLabel(s.state, locale)
            + ((s.visits ?? 0) > 1 ? ` · 第${s.visits}轮` : '')
            + (s.pendingProposals ? ` ${s.pendingProposals}` : '')
            + (s.rowCount !== null ? ` · ${s.rowCount}${locale === 'en' ? ' rows' : ' 行'}` : ''))))),

      focusStage ? h('div', { className: 'wsc-pb-ctrls' },
        btn(t2('▶ 运行本阶段', '▶ Run stage'), () => { void triggerRun(focusStage.key, 'step'); },
          runDisabled, 'wsc-cta', {
            'data-playbook-run-stage': focusStage.key, title: focusStage.runDisabledReason || t2('手动步进：只运行本阶段，提案待你批准', 'Run this stage once; proposals await your approval'),
          }),
        btn(t2('⚡ 托管推进', '⚡ Auto pipeline'), () => { void triggerRun(focusStage.key, 'auto'); },
          runDisabled, '', {
            'data-playbook-run-auto': focusStage.key,
            title: t2('自动批准受控任务 CRUD 提案并按阶段流程接力推进；遇版本冲突或失败即停并切回手动', 'Auto-approves CRUD task proposals and chains stages; stops on conflict or failure'),
          }),
        focusStage.state === 'no_change' && noChangeNextKey
          ? btn(t2('▶ 继续下一阶段', '▶ Next stage'), () => { void triggerRun(noChangeNextKey, 'step'); }, runDisabled, '', { 'data-playbook-next-stage': noChangeNextKey })
          : null,
        btn(t2('■ 停止', '■ Stop'), () => { void invoke('stop', { action: 'playbookStop', id: board.id, requestId: uid() }); },
          busy !== 'run' && (busyNow || (!data.pipelineActive && !anyRunning)), 'plain', { 'data-playbook-stop': 'true', className: 'wsc-btn plain wsc-pb-stop' })) : null,

      contextText ? h('div', { className: 'wsc-pb-context', 'data-playbook-context': 'true' }, contextText) : null,

      notice ? h('div', {
        className: 'wsc-pb-status',
        'data-playbook-status': 'true', 'data-kind': notice.kind, role: notice.role,
      },
        h('div', { className: notice.kind === 'error' ? 'wsc-pb-err' : (notice.kind === 'dirty' || notice.kind === 'needs_input' || notice.kind === 'loop' || notice.kind === 'stale' || notice.kind === 'reason' ? 'wsc-pb-warn' : 'wsc-pb-info') }, notice.text),
        notice.actions === 'stale'
          ? h('div', { className: 'wsc-pb-ctrls' },
              btn(t2('▶ 按最新版本重新生成本阶段', '▶ Re-run stage on latest version'),
                () => { setStaleInfo(null); void triggerRun(staleInfo.stageKey, 'step'); }, runDisabled, 'primary', { 'data-playbook-stale-rerun': 'true' }),
              btn(t2('知道了', 'Got it'), () => setStaleInfo(null), false, 'plain', { 'data-playbook-stale-dismiss': 'true' }))
          : null,
        notice.actions === 'loop'
          ? h('div', { className: 'wsc-pb-ctrls' },
              btn(t2('▶ 从「' + (stages.find(s => s.key === loopPause?.attemptedStageKey)?.label ?? loopPause?.attemptedStageKey ?? '') + '」继续自动推进', '▶ Resume auto from ' + (loopPause?.attemptedStageKey ?? '')),
                () => { void triggerRun(loopPause.attemptedStageKey, 'auto'); }, busyNow || dirty, 'primary', { 'data-playbook-loop-continue': 'true' }),
              btn(t2('就此打住（保持手动）', 'Stop here (stay manual)'),
                () => { void invoke('stop', { action: 'playbookStop', id: board.id, requestId: uid() }); }, busyNow, 'plain', { 'data-playbook-loop-dismiss': 'true' }))
          : null,
      ) : null,

      focusStage && pending.length > 0
        ? h('div', { className: 'wsc-pb-props', 'data-playbook-proposals': 'true' },
            h('div', { className: 'wsc-pb-list-head' },
              h('span', { className: 'wsc-pb-badge' }, t2('阶段提案', 'Stage proposals')),
              h('span', { className: 'wsc-pb-list-count' }, t2(`${pending.length} 份待确认`, `${pending.length} to review`))),
            ...pending.map(p => h('div', { key: p.proposalId, className: 'wsc-pb-prop', 'data-playbook-prop': p.proposalId },
              h('span', { className: 'wsc-pb-prop-sum' }, p.summary || p.proposalId),
              h('span', { className: 'wsc-pb-delta' },
                t2(`增${p.creates} 改${p.updates}`, `+${p.creates} ~${p.updates}`)),
              btn(p.baseRevision < data.revision ? t2('关闭过期提案', 'Close stale proposal') : t2('批准', 'Approve'),
                () => { void decideStage({ proposalId: p.proposalId, decision: 'approve', continueNext: false }); },
                approveDisabled, 'primary', { 'data-playbook-prop-approve': p.proposalId }),
              btn(t2('驳回', 'Reject'), () => { void decideStage({ proposalId: p.proposalId, decision: 'reject', continueNext: false }); },
                reviewDisabled, 'plain', { 'data-playbook-prop-reject': p.proposalId }))),
            h('div', { className: 'wsc-pb-batch' },
              h('span', { className: 'wsc-pb-info', 'data-playbook-batch-plan': true },
                needsChoice ? t2('多份提案基于同一版本，请逐项核对并选择一份。', 'Choose one proposal for this revision.')
                  : t2(`批量将落表 ${pending.length - stale} 项，关闭 ${stale} 项过期提案`,
                    `Batch will apply ${pending.length - stale} and close ${stale} stale proposals.`)),
              btn(t2('仅批准落表', 'Approve only'), () => { void decideStage({ decision: 'approve', continueNext: false }); },
                batchDisabled, '', { 'data-playbook-approve-only': 'true' }),
              btn((focusStage.nextKey || focusStage.branchTargets?.length) ? t2('批准并继续下一阶段', 'Approve & next stage') : t2('批准并完成', 'Approve & finish'),
                () => { void decideStage({ decision: 'approve', continueNext: true }); },
                batchDisabled, 'primary', { 'data-playbook-approve-next': 'true' })))
        : null,

      data.isFallback ? h('div', { className: 'wsc-pb-context' },
        t2('当前阶段由任务模板自动生成；在定义中配置 playbook 可定制阶段名、聚焦视图与空表参考输入。',
          'Stages derived from task templates. Configure playbook in the definition to customize labels, focus views and empty reference inputs.')) : null);
  };
}
