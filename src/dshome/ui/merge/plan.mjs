// Pure planning for DSHOME's process-row merge. No DOM, React, locale state or
// host internals live here: the controller feeds one descriptor per direct
// child of a flow container and receives the groups to enhance.

// The seven outer process kinds DSHOME may fold into a summary row. Everything
// else (user/assistant prose, question-reply, running status, native group
// wrappers, turn tails, retries, errors, window chrome) stays a boundary.
export const MERGE_KINDS = Object.freeze([
  'tool-call', 'context', 'system-prompt', 'command',
  'manual-compaction', 'compaction', 'turn-process',
]);

// Locale keys registered by src/dshome/entry/locale.mjs. The locale file is
// the single dictionary; the planner only names the keys it needs.
export const KIND_LABEL_KEYS = Object.freeze({
  'tool-call': 'mergeKindToolCall',
  'context': 'mergeKindContext',
  'system-prompt': 'mergeKindSystemPrompt',
  'command': 'mergeKindCommand',
  'manual-compaction': 'mergeKindManualCompaction',
  'compaction': 'mergeKindCompaction',
  'turn-process': 'mergeKindTurnProcess',
});

// Tool lifecycle states that must stay visible when a tool run folds into one
// summary. rc.4 publishes them on the ToolRow / ProgramCallRow root inside the
// tool-call seat; `ok` (and a missing state on legacy or non-tool rows) stays
// neutral. The order is both display order and severity priority, so the first
// state present is the dominant one.
export const TOOL_STATE_ORDER = Object.freeze(['error', 'stopped', 'running', 'preparing']);

// Locale keys registered by src/dshome/entry/locale.mjs, paired in zh and en.
export const TOOL_STATE_LABEL_KEYS = Object.freeze({
  error: 'mergeStateError',
  stopped: 'mergeStateStopped',
  running: 'mergeStateRunning',
  preparing: 'mergeStatePreparing',
});

const KIND_SET = new Set(MERGE_KINDS);
const STATE_SET = new Set(TOOL_STATE_ORDER);

/**
 * Whether one flow-container child can participate in a merged group.
 * A row is eligible only when it is a visible, non-empty outer process row and
 * is not a reasoning host. Reasoning (`[data-variant="think"]`) never folds.
 * @param {object} row descriptor built by the controller (or a test)
 * @returns {boolean}
 */
export function isMergeable(row) {
  if (!row || row.boundary === true) return false;
  if (row.think === true) return false;
  if (!KIND_SET.has(row.kind)) return false;
  if (row.nested === true || row.concealed === true || row.empty === true) return false;
  if (row.hidden === true || row.ariaHidden === true || row.turnProcessHidden === true) return false;
  return true;
}

/**
 * Count kinds in first-appearance order so the summary order is stable while
 * members are appended at the tail.
 * @param {readonly {kind: string}[]} rows eligible run members
 * @returns {{kind: string, count: number}[]}
 */
export function summarizeParts(rows) {
  const order = [];
  const counts = new Map();
  for (const row of rows) {
    if (!counts.has(row.kind)) { counts.set(row.kind, 0); order.push(row.kind); }
    counts.set(row.kind, counts.get(row.kind) + 1);
  }
  return order.map(kind => ({ kind, count: counts.get(kind) }));
}

/**
 * Count abnormal tool lifecycle states in priority order. Only `tool-call`
 * rows participate; other process kinds ignore `state`, and `ok`, a missing
 * state or an unknown future state stays neutral (never guessed as an error).
 * Counts feed status words in the summary only; no tool name, argument, output
 * or other native row content is read here.
 * @param {readonly {kind?: string, state?: string}[]} rows eligible run members
 * @returns {{state: string, count: number}[]}
 */
export function summarizeStates(rows) {
  const counts = new Map();
  for (const row of rows) {
    if (row.kind !== 'tool-call' || !STATE_SET.has(row.state)) continue;
    counts.set(row.state, (counts.get(row.state) ?? 0) + 1);
  }
  return TOOL_STATE_ORDER.filter(state => counts.has(state)).map(state => ({ state, count: counts.get(state) }));
}

/**
 * Structured form of summarize(): the neutral base label (item count plus kind
 * breakdown) and one token per abnormal tool state. The controller renders
 * these as separate spans so each status token can stay unbreakable while the
 * summary wraps at narrow widths; summarize() joins the very same segments, so
 * the visible text and the accessible name stay one string.
 * @param {{kind: string, count: number}[]} parts
 * @param {(key: string, fallback?: string) => string} t
 * @param {{state: string, count: number}[]} [states] from summarizeStates()
 * @returns {{base: string, states: {state: string, text: string}[], text: string}}
 */
export function summarizeSegments(parts, t, states = []) {
  const translate = typeof t === 'function' ? t : (_key, fallback) => fallback;
  const read = (key, fallback) => {
    let value;
    try { value = translate(key, fallback); } catch (_error) { value = fallback; }
    return value && value !== key ? value : fallback;
  };
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  const unit = read('mergeCountUnit', '项');
  const labels = parts.map(part => {
    const label = read(KIND_LABEL_KEYS[part.kind] ?? '', part.kind);
    return part.count > 1 ? `${label} ×${part.count}` : label;
  });
  const base = `${total} ${unit} · ${labels.join(' / ')}`;
  const tokens = (Array.isArray(states) ? states : []).map(item => {
    const label = read(TOOL_STATE_LABEL_KEYS[item.state] ?? '', item.state ?? '');
    return { state: item.state, text: `${label} ×${item.count}` };
  });
  const text = tokens.length > 0 ? `${base} · ${tokens.map(token => token.text).join(' · ')}` : base;
  return { base, states: tokens, text };
}

/**
 * Localized compact summary label: item count plus category breakdown, for
 * example `4 项 · 上下文 ×2 / 工具调用` or `4 items · Context ×2 / Tool call`.
 * Abnormal tool states are appended after the kind breakdown, for example
 * `3 items · Tool call ×3 · Failed ×1 · Running ×1`. The status words are the
 * only extra content: they make failures, stopped, running and preparing calls
 * visible while the group stays folded, without exposing native row text.
 * `t(key, fallback)` is the plugin's translator; unknown kinds fall back to
 * their raw host kind so a future host kind still reads sensibly.
 * @param {{kind: string, count: number}[]} parts
 * @param {(key: string, fallback?: string) => string} t
 * @param {{state: string, count: number}[]} [states] from summarizeStates()
 * @returns {string}
 */
export function summarize(parts, t, states = []) {
  return summarizeSegments(parts, t, states).text;
}

/**
 * Group consecutive eligible rows inside ONE flow container. Runs shorter
 * than two are ignored; every other element (including hidden rows, thinking
 * hosts, prose, running status and native group wrappers) breaks the chain.
 * @param {readonly {key: string, kind?: string}[]} rows descriptors in DOM order
 * @param {string} scope container identity (`main` or `group:<groupKey>`)
 * @returns {{scope: string, anchor: string, members: {index: number, key: string, kind: string}[], keys: string[], count: number, parts: {kind: string, count: number}[], states: {state: string, count: number}[]}[]}
 */
export function planContainer(rows, scope = 'main') {
  const groups = [];
  let run = [];
  const flush = () => {
    if (run.length < 2) { run = []; return; }
    const parts = summarizeParts(run);
    groups.push({
      scope,
      anchor: run[0].key,
      members: run.map(row => ({ index: row.index, key: row.key, kind: row.kind })),
      keys: run.map(row => row.key),
      count: run.length,
      parts,
      states: summarizeStates(run),
    });
    run = [];
  };
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (isMergeable(row)) run.push({ ...row, index, key: String(row.key), kind: row.kind });
    else flush();
  }
  flush();
  return groups;
}
