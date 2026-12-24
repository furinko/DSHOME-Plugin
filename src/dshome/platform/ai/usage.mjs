// Provider-reported token accounting shared by Studio operations and the maker.
// Missing, malformed or partial provider data is never promoted to invented
// zeroes or a made-up cost: fields absent from the provider stay absent.
const FIELDS = Object.freeze([
  'inputTokens', 'outputTokens', 'totalTokens',
  'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens',
]);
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

// Hard-budget accounting only. A provider-supplied total is authoritative;
// otherwise DSH's input tokens are disjoint from cache read/write tokens.
// Partial usage without both input and output is not silently treated as zero.
export function usageTokens(usage) {
  const value = normalizeUsage(usage);
  if (!value.available) return null;
  if (count(value.totalTokens)) return value.totalTokens;
  if (!count(value.inputTokens) || !count(value.outputTokens)) return null;
  return value.inputTokens + value.outputTokens +
    (count(value.cacheReadTokens) ? value.cacheReadTokens : 0) +
    (count(value.cacheWriteTokens) ? value.cacheWriteTokens : 0);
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
