// Host-level synchronous model-call budget. Every reservation is checked and
// deducted in one turn; callers activate it immediately before the provider
// request and settle actual provider usage (or release an unused reservation).
import { normalizeUsage, usageTokens } from '../../ai/usage.mjs';

export const MODEL_BUDGET_DEFAULTS = Object.freeze({
  maxCallsPerHour: null,
  maxMakerStepsPerHour: null,
  maxTaskStepsPerHour: null,
  maxTokensPerHour: null,
  maxTokensPerCall: 16_384,
  maxActiveCalls: 4,
});
const ZERO_OK = new Set(['maxCallsPerHour', 'maxMakerStepsPerHour', 'maxTaskStepsPerHour', 'maxTokensPerHour']);
const POSITIVE = new Set(['maxTokensPerCall', 'maxActiveCalls']);
const MESSAGES = {
  OVER_BUDGET: '模型调用预算已耗尽，已停止且不会自动重试。',
  CAPACITY: '当前模型调用并发已达上限，已停止且不会自动重试。',
  CANCELLED: '模型调用预算已关闭。',
};
function budgetError(code) {
  return Object.assign(new Error(MESSAGES[code]), { code, publicMessage: MESSAGES[code] });
}
function normalize(options) {
  if (options === undefined) return { ...MODEL_BUDGET_DEFAULTS };
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw budgetError('INVALID');
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(MODEL_BUDGET_DEFAULTS, key)) throw budgetError('INVALID');
  }
  const result = { ...MODEL_BUDGET_DEFAULTS };
  for (const [key, fallback] of Object.entries(MODEL_BUDGET_DEFAULTS)) {
    if (!Object.hasOwn(options, key)) { result[key] = fallback; continue; }
    const value = options[key];
    const ok = (value === null && ZERO_OK.has(key)) || (Number.isSafeInteger(value) && value >= 0 && (ZERO_OK.has(key) || (POSITIVE.has(key) && value >= 1)));
    if (!ok) throw budgetError('INVALID');
    result[key] = value;
  }
  return result;
}

export function createModelBudget(options, now = Date.now) {
  const limits = Object.freeze(normalize(options));
  const slots = [];
  let disposed = false;
  const clock = () => {
    const value = now();
    return Number.isFinite(value) ? value : Date.now();
  };
  function prune() {
    const cutoff = clock() - 3600000;
    for (let index = slots.length - 1; index >= 0; index--) {
      const slot = slots[index];
      if (!slot.active && slot.state !== 'reserved' && slot.at <= cutoff) slots.splice(index, 1);
    }
  }
  function totals() {
    let calls = 0, makerSteps = 0, taskSteps = 0, tokens = 0, reservedTokens = 0, activeCalls = 0;
    for (const slot of slots) {
      if (slot.state === 'released') continue;
      calls++;
      if (slot.maker) makerSteps++;
      if (slot.task) taskSteps++;
      tokens += slot.tokens;
      if (slot.state === 'reserved' || slot.state === 'active') reservedTokens += slot.tokensReserved;
      if (slot.active) activeCalls++;
    }
    return { calls, makerSteps, taskSteps, tokens, reservedTokens, activeCalls };
  }
  function reserve(kind, arm = null) {
    if (disposed) throw budgetError('CANCELLED');
    if (!['operation', 'trigger', 'maker', 'task'].includes(kind)) throw budgetError('INVALID');
    prune();
    const current = totals();
    if (limits.maxCallsPerHour !== null && (current.calls + 1 > limits.maxCallsPerHour)) throw budgetError('OVER_BUDGET');
    if (kind === 'maker' && limits.maxMakerStepsPerHour !== null && (current.makerSteps + 1 > limits.maxMakerStepsPerHour)) {
      throw budgetError('OVER_BUDGET');
    }
    if (kind === 'task' && limits.maxTaskStepsPerHour !== null && (current.taskSteps + 1 > limits.maxTaskStepsPerHour)) {
      throw budgetError('OVER_BUDGET');
    }
    const reserveTokens = limits.maxTokensPerHour === null ? limits.maxTokensPerCall : Math.min(limits.maxTokensPerCall, limits.maxTokensPerHour);
    if (limits.maxTokensPerHour !== null && (limits.maxTokensPerHour === 0 || current.tokens + current.reservedTokens + reserveTokens > limits.maxTokensPerHour)) throw budgetError('OVER_BUDGET');
    let armReserve = 0;
    if (arm) {
      const counters = arm.counters;
      if (arm.budget.maxCalls <= 0 || counters.callsUsed + counters.callsReserved + 1 > arm.budget.maxCalls) {
        throw budgetError('OVER_BUDGET');
      }
      const armRemaining = arm.budget.maxTokens - counters.tokensUsed - counters.tokensReserved;
      if (arm.budget.maxTokens <= 0 || armRemaining <= 0) throw budgetError('OVER_BUDGET');
      const unit = Math.min(reserveTokens, armRemaining);
      armReserve = unit;
      counters.callsReserved++;
      counters.tokensReserved += armReserve;
    }
    const slot = {
      at: clock(), kind, maker: kind === 'maker', task: kind === 'task', arm,
      tokens: 0, tokensReserved: limits.maxTokensPerHour === null ? 0 : reserveTokens, armTokensReserved: armReserve,
      active: false, state: 'reserved',
    };
    slots.push(slot);
    let settled = false;
    return {
      get active() { return slot.active; },
      get state() { return slot.state; },
      start() {
        if (slot.state === 'released') throw budgetError('CANCELLED');
        if (settled || slot.active) return;
        const currentActive = totals().activeCalls;
        if (currentActive >= limits.maxActiveCalls) throw budgetError('CAPACITY');
        slot.active = true;
        slot.state = 'active';
        slot.at = clock();
      },
      settle(rawUsage) {
        if (settled || slot.state === 'released') return null;
        settled = true;
        const usage = normalizeUsage(rawUsage);
        const tokens = usageTokens(usage) ?? 0;
        const armTokensReserved = slot.armTokensReserved;
        slot.tokens = tokens;
        slot.active = false;
        slot.state = 'done';
        slot.tokensReserved = 0;
        slot.armTokensReserved = 0;
        slot.at = clock();
        if (slot.arm) {
          const counters = slot.arm.counters;
          counters.callsReserved = Math.max(0, counters.callsReserved - 1);
          counters.callsUsed++;
          counters.tokensReserved = Math.max(0, counters.tokensReserved - armTokensReserved);
          counters.tokensUsed += tokens;
        }
        const current = totals();
        const arm = slot.arm;
        const overBudget = (limits.maxTokensPerHour !== null && current.tokens + current.reservedTokens > limits.maxTokensPerHour) ||
          Boolean(arm && (arm.counters.callsUsed > arm.budget.maxCalls || arm.counters.tokensUsed > arm.budget.maxTokens));
        return { usage, tokens, overBudget, budget: snapshot() };
      },
      release() {
        if (settled || slot.state === 'released') return;
        settled = true;
        slot.active = false;
        slot.state = 'released';
        slot.tokens = 0;
        slot.tokensReserved = 0;
        slot.at = clock();
        if (slot.arm) {
          const counters = slot.arm.counters;
          counters.callsReserved = Math.max(0, counters.callsReserved - 1);
          counters.tokensReserved = Math.max(0, counters.tokensReserved - (slot.armTokensReserved || 0));
        }
        slot.arm = null;
        slot.armTokensReserved = 0;
      },
    };
  }
  function snapshot() {
    prune();
    const current = totals();
    return {
      limits: { ...limits },
      used: { calls: current.calls, makerSteps: current.makerSteps, taskSteps: current.taskSteps, tokens: current.tokens },
      reserved: { tokens: current.reservedTokens },
      activeCalls: current.activeCalls,
      remaining: {
        calls: limits.maxCallsPerHour === null ? null : Math.max(0, limits.maxCallsPerHour - current.calls),
        makerSteps: limits.maxMakerStepsPerHour === null ? null : Math.max(0, limits.maxMakerStepsPerHour - current.makerSteps),
        taskSteps: limits.maxTaskStepsPerHour === null ? null : Math.max(0, limits.maxTaskStepsPerHour - current.taskSteps),
        tokens: limits.maxTokensPerHour === null ? null : Math.max(0, limits.maxTokensPerHour - current.tokens - current.reservedTokens),
      },
    };
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const slot of slots) {
      if (slot.state === 'released' || slot.state === 'done') continue;
      slot.arm = null;
      slot.state = 'released';
      slot.active = false;
      slot.tokens = 0;
      slot.tokensReserved = 0;
    }
  }
  return {
    limits,
    reserve,
    snapshot,
    dispose,
    get disposed() { return disposed; },
  };
}

export function newArmCounters() {
  return { callsReserved: 0, callsUsed: 0, tokensReserved: 0, tokensUsed: 0 };
}
