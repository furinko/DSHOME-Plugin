const labels = {
  'tool-call': 'mergeKindToolCall', context: 'mergeKindContext', 'system-prompt': 'mergeKindSystemPrompt',
  command: 'mergeKindCommand', 'manual-compaction': 'mergeKindManualCompaction',
  compaction: 'mergeKindCompaction', 'turn-process': 'mergeKindTurnProcess',
};
const states = {
  error: 'mergeStateError', stopped: 'mergeStateStopped',
  running: 'mergeStateRunning', preparing: 'mergeStatePreparing',
};
export const processKinds = Object.keys(labels);
export const foldZh = {
  mergeCountUnit: '项', mergeKindToolCall: '工具调用', mergeKindContext: '上下文', mergeKindSystemPrompt: '系统提示词',
  mergeKindCommand: '命令', mergeKindManualCompaction: '手动压缩', mergeKindCompaction: '压缩', mergeKindTurnProcess: '回合过程',
  mergeStateError: '失败', mergeStateStopped: '已停止', mergeStateRunning: '运行中', mergeStatePreparing: '准备中',
  mergeExpand: '展开明细', mergeCollapse: '收起明细',
};
export const foldEn = {
  mergeCountUnit: 'items', mergeKindToolCall: 'Tool call', mergeKindContext: 'Context', mergeKindSystemPrompt: 'System prompt',
  mergeKindCommand: 'Command', mergeKindManualCompaction: 'Manual compaction', mergeKindCompaction: 'Compaction',
  mergeKindTurnProcess: 'Turn process', mergeStateError: 'Failed', mergeStateStopped: 'Stopped',
  mergeStateRunning: 'Running', mergeStatePreparing: 'Preparing', mergeExpand: 'Show details', mergeCollapse: 'Hide details',
};

// Category order follows the transcript. Tool states always follow severity,
// including after a streaming update. No native text enters the summary.
export function summary(rows, t) {
  const counts = new Map(), status = new Map();
  for (const { kind, state } of rows) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (kind === 'tool-call' && Object.hasOwn(states, state)) status.set(state, (status.get(state) ?? 0) + 1);
  }
  const parts = [...counts].map(([kind, n]) => t(labels[kind]) + (n > 1 ? ` ×${n}` : ''));
  const base = `${rows.length} ${t('mergeCountUnit')} · ${parts.join(' / ')}`;
  const tokens = Object.keys(states).filter(key => status.has(key)).map(key => ({
    key, text: `${t(states[key])} ×${status.get(key)}`,
  }));
  return { base, tokens };
}

// The host omits turn metadata for some context rows. They can still join a
// run, but two explicit turns must never share a summary.
export function runs(seats) {
  const result = [];
  let run = [], turn;
  for (const seat of seats) {
    if (!seat) { run = []; turn = undefined; continue; }
    if (seat.turn != null && turn != null && seat.turn !== turn) run = [];
    turn = seat.turn ?? turn;
    run.push(seat);
    if (run.length === 2) result.push(run);
  }
  return result;
}

// Previous and next runs can split, join or replace their DOM nodes. Preserve
// openness by scoped seat key and assign each button at most once.
export function reconcile(groups, previous, focused) {
  const owners = new Map(), used = new Set();
  for (const group of previous) for (const row of group.rows) owners.set(row.key, group);
  return groups.map(rows => {
    const related = rows.map(row => owners.get(row.key)).filter(Boolean);
    const open = related.some(group => group.open) || rows.some(row => row.focused);
    const available = related.filter(group => !used.has(group));
    const owner = available.find(group => group.button === focused) ?? available[0];
    if (owner) used.add(owner);
    return { rows, open, button: owner?.button };
  });
}
