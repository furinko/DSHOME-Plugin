// Provider-reported token accounting shared by Studio operations and the maker.
// Missing, malformed or partial provider data is never promoted to invented
// zeroes or a made-up cost: fields absent from the provider stay absent.
const FIELDS = Object.freeze([
  'inputTokens', 'outputTokens', 'totalTokens',
  'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens',
]);
export const USAGE_FIELDS = FIELDS;
const count = value => Number.isSafeInteger(value) && value >= 0;

export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return Object.freeze({ available: false });
  const result = { available: false };
  for (const key of FIELDS) {
    if (count(raw[key])) {
      result[key] = raw[key];
      result.available = true;
    }
  }
  return Object.freeze(result);
}

// Hard-budget accounting only. A positive provider-supplied total is
// authoritative (it may already include cached/reasoning tokens). Without a
// positive total, every reported component counts as a known lower bound, so
// an available partial usage (e.g. only inputTokens) never settles as zero.
// reasoningTokens is a subset of outputTokens (DSH TokenUsage: "Output subset"),
// so the output side counts max(outputTokens, reasoningTokens) once, never both.
const PROMPT_COMPONENTS = Object.freeze(['inputTokens', 'cacheReadTokens', 'cacheWriteTokens']);
export function usageTokens(usage) {
  const value = normalizeUsage(usage);
  if (!value.available) return null;
  if (count(value.totalTokens) && value.totalTokens > 0) return value.totalTokens;
  let sum = 0;
  for (const key of PROMPT_COMPONENTS) if (count(value[key])) sum += value[key];
  const output = count(value.outputTokens) ? value.outputTokens : 0;
  const reasoning = count(value.reasoningTokens) ? value.reasoningTokens : 0;
  sum += Math.max(output, reasoning);
  // A provider-reported total of 0 next to non-zero components is contradictory;
  // keep the reported lower bound instead of silently settling as zero.
  return count(value.totalTokens) ? Math.max(value.totalTokens, sum) : sum;
}

export function aggregateUsage(entries = []) {
  const calls = [];
  const totals = {};
  let availableCalls = 0;
  for (const [index, entry] of entries.entries()) {
    const value = entry && typeof entry === 'object' && Object.hasOwn(entry, 'usage') ? entry : { usage: entry };
    const usage = normalizeUsage(value.usage);
    const call = { index, usage };
    if (Number.isSafeInteger(value.step)) call.step = value.step;
    if (value.attempt === true) call.attempt = true;
    calls.push(call);
    if (!usage.available) continue;
    availableCalls++;
    for (const key of FIELDS) if (count(usage[key])) totals[key] = (totals[key] ?? 0) + usage[key];
  }
  return {
    available: availableCalls > 0,
    calls,
    unavailableCalls: calls.length - availableCalls,
    totals,
  };
}
