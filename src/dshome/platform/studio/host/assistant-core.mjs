import { normalizeUsage } from '../../ai/usage.mjs';

export const DOMAIN_CODES = new Set([
  'INVALID', 'UNAVAILABLE', 'DENIED', 'STALE', 'CANCELLED', 'NOT_FOUND', 'FAILED', 'CAPACITY',
  'UNCERTAIN', 'NO_MODEL', 'ROUTE', 'TIMEOUT', 'OUTPUT_INVALID', 'OUTPUT_TOO_LARGE', 'OVER_BUDGET', 'UNSUPPORTED',
]);

export function domainError(code, message) {
  const safeCode = DOMAIN_CODES.has(code) ? code : 'FAILED';
  const err = Error(String(message || safeMessage(safeCode)).slice(0, 400));
  err.code = safeCode;
  err.publicMessage = err.message;
  return err;
}

export function safeMessage(code, fallback) {
  const map = {
    INVALID: '输入或参数不符合要求，请修正后重试。',
    UNAVAILABLE: '当前模型服务或存储暂不可用，请稍后重试。',
    DENIED: '没有执行此操作的权限或授权已失效。',
    STALE: '工作台内容已更新，当前草案或卡片已过期，请重新读取后再试。',
    CANCELLED: '本次对话生成已停止。',
    NOT_FOUND: '未找到对应的会话、工作台或确认卡。',
    FAILED: '本次操作未完成，请检查模型连接或缩小需求范围后重试。',
    CAPACITY: '超过容量或并发上限，请减少单次内容或稍后重试。',
    OVER_BUDGET: '已达到助手预算上限，本次自动停止，未继续消耗模型。',
    NO_MODEL: '未找到可用模型，请重新选择模型。',
    ROUTE: '所选模型路线当前不可用，请更换模型。',
    TIMEOUT: '模型请求超时，请重试或缩小任务范围。',
    OUTPUT_INVALID: '模型输出格式不符合要求，已拒绝采用。',
    OUTPUT_TOO_LARGE: '模型输出超过长度限制被截断，请缩短单次内容或改用草稿工具分段写入。',
    UNSUPPORTED: '当前不支持该操作。',
  };
  return map[code] || String(fallback || '操作未完成。').slice(0, 200);
}

export function concealPaths(text, max = 400) {
  return String(text ?? '')
    .replace(/(?:file:\/\/|[a-z]:[\\/]|\\\\)[^\s"'`（）()，。；！？\n]*/giu, '〈本机路径〉')
    .replace(/(?:^|[\s"'（(])\/(?:Users|home|root|tmp|var|opt|etc|mnt)\/[^\s"'）)]*/giu, '〈本机路径〉')
    .slice(0, max);
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function abortIfNeeded(signal) {
  if (signal?.aborted) throw domainError('CANCELLED');
}

function parseToolArgs(text) {
  try {
    const value = JSON.parse(text);
    return isPlain(value) ? { value, json: JSON.stringify(value) } : null;
  } catch { return null; }
}

export async function assembleAssistantStream(stream, { signal, maxChars = 80000, onTextDelta } = {}) {
  const blocks = new Map();
  let finished = false, finishKind = '', rawUsage, usageSeen = false, textChars = 0, finishReasonRaw = null;
  const fail = (code, fallback) => {
    const err = domainError(code, fallback);
    if (usageSeen) err.usage = normalizeUsage(rawUsage);
    return err;
  };
  try {
    for await (const chunk of stream) {
      abortIfNeeded(signal);
      if (!chunk || typeof chunk !== 'object' || finished) throw fail('FAILED');
      if (chunk.type === 'usage') {
        if (usageSeen) throw fail('FAILED');
        usageSeen = true;
        rawUsage = chunk.usage;
        continue;
      }
      if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind;
        if (typeof kind !== 'string' || finished) throw fail('FAILED');
        finished = true;
        finishKind = kind;
        finishReasonRaw = chunk.reason;
        continue;
      }
      const index = chunk.index;
      if (!Number.isSafeInteger(index) || index < 0) throw fail('OUTPUT_INVALID');
      if (chunk.type === 'block-start') {
        if (blocks.has(index) || !['text', 'reasoning', 'tool-call'].includes(chunk.blockType)) throw fail('OUTPUT_INVALID');
        blocks.set(index, { type: chunk.blockType, text: '', args: '', id: '', name: '', ended: false, sawDelta: false });
        continue;
      }
      const block = blocks.get(index);
      if (!block || block.ended) throw fail('OUTPUT_INVALID');
      if (chunk.type === 'text-delta') {
        if (block.type !== 'text' || typeof chunk.text !== 'string') throw fail('OUTPUT_INVALID');
        block.sawDelta = true;
        textChars += chunk.text.length;
        if (textChars > maxChars) throw fail('OUTPUT_TOO_LARGE');
        block.text += chunk.text;
        onTextDelta?.(chunk.text);
        continue;
      }
      if (chunk.type === 'reasoning-delta') {
        if (block.type !== 'reasoning' || typeof chunk.text !== 'string') throw fail('OUTPUT_INVALID');
        continue;
      }
      if (chunk.type === 'tool-call-delta') {
        if (block.type !== 'tool-call' || typeof chunk.argumentsDelta !== 'string') throw fail('OUTPUT_INVALID');
        block.sawDelta = true;
        if (typeof chunk.id === 'string' && chunk.id) {
          if (block.id && block.id !== chunk.id) throw fail('OUTPUT_INVALID');
          block.id = chunk.id;
        }
        if (typeof chunk.name === 'string' && chunk.name && !block.name) block.name = chunk.name;
        block.args += chunk.argumentsDelta;
        continue;
      }
      if (chunk.type === 'block-end') {
        const end = chunk.block;
        if (!end || end.type !== block.type) throw fail('OUTPUT_INVALID');
        if (block.type === 'text') {
          if (typeof end.text !== 'string') throw fail('OUTPUT_INVALID');
          if (block.sawDelta) {
            if (block.text !== end.text) throw fail('OUTPUT_INVALID');
          } else {
            textChars += end.text.length;
            if (textChars > maxChars) throw fail('OUTPUT_TOO_LARGE');
            block.text = end.text;
            onTextDelta?.(end.text);
          }
        } else if (block.type === 'tool-call') {
          if (typeof end.id !== 'string' || !end.id || typeof end.name !== 'string' || !end.name || typeof end.arguments !== 'string') {
            throw fail('OUTPUT_INVALID');
          }
          if ((block.id && block.id !== end.id) || (block.name && block.name !== end.name) || (block.args && block.args !== end.arguments)) {
            throw fail('OUTPUT_INVALID');
          }
          block.id = end.id;
          block.name = end.name;
          block.args = end.arguments;
        }
        block.ended = true;
        continue;
      }
      throw fail('OUTPUT_INVALID');
    }
    abortIfNeeded(signal);
  } catch (err) {
    if (signal?.aborted && err?.code !== 'CANCELLED') throw fail('CANCELLED');
    throw err?.code && DOMAIN_CODES.has(err.code) ? err : fail('FAILED');
  }

  if (!finished) throw fail('FAILED');
  if (finishKind === 'max-tokens') throw fail('OUTPUT_TOO_LARGE');
  if (finishKind === 'aborted') throw fail('CANCELLED');
  if (!['stop', 'tool-calls'].includes(finishKind)) {
    if (process.env.WHALE_ASSISTANT_DEBUG) console.error('stream finish failure:', JSON.stringify(finishReasonRaw));
    throw fail('FAILED');
  }

  const content = [], toolCalls = [], textParts = [];
  for (const block of blocks.values()) {
    if (!block.ended) throw fail('FAILED');
    if (block.type === 'text') {
      if (block.text) content.push({ type: 'text', text: block.text });
      textParts.push(block.text);
    } else if (block.type === 'tool-call') {
      const parsed = parseToolArgs(block.args);
      if (!parsed) throw fail('OUTPUT_INVALID');
      content.push({ type: 'tool-call', id: block.id, name: block.name, arguments: parsed.json });
      toolCalls.push({ id: block.id, name: block.name, arguments: parsed.json, args: parsed.value });
    }
  }
  const usage = normalizeUsage(rawUsage);
  return { content, text: textParts.join(''), toolCalls, usage, usageSeen };
}

function slimMessage(message, maxText) {
  const content = (message.content ?? []).map(block => {
    if (block.type === 'text') {
      return block.text.length > maxText
        ? { type: 'text', text: `${block.text.slice(0, maxText)}\n…[长文本预览截断]` }
        : { type: 'text', text: block.text };
    }
    if (block.type === 'tool-call') return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments };
    return block;
  });
  return { ...message, content };
}

export function projectHistory(messages, maxChars = 100000) {
  const units = [];
  let current = null;
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!current) { current = [message]; units.push(current); }
      else current.push(message);
    } else {
      current = [message];
      units.push(current);
    }
  }
  if (!units.length) return [];
  const slimmed = units.map(unit => unit.map(m => {
    if (m.role === 'tool') {
      const copy = slimMessage(m, 6000);
      const text = copy.content.filter(b => b.type === 'text').map(b => b.text).join('');
      const textBlock = copy.content.find(b => b.type === 'text');
      return { ...copy, content: text.length ? [{ type: 'text', text }] : [{ type: 'text', text: textBlock?.text || '' }] };
    }
    return slimMessage(m, 12000);
  }));
  const sizes = slimmed.map(unit => unit.reduce((sum, m) => sum + JSON.stringify(m).length, 0));
  let start = slimmed.length - 1, used = sizes[start];
  while (start > 0 && used + sizes[start - 1] <= maxChars) {
    start--;
    used += sizes[start];
  }
  const chosen = [];
  if (start > 0) {
    chosen.push({
      role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '（上下文续接说明：更早的若干轮对话因长度限制省略，下方保留最近完整对话与工具结果，请据此继续。）' }],
    });
  }
  for (let i = start; i < slimmed.length; i++) chosen.push(...slimmed[i]);
  return chosen;
}

function normalizeLoopError(err, signal) {
  if (signal?.aborted || err?.code === 'CANCELLED') return domainError('CANCELLED');
  const code = err?.code;
  const out = (typeof code === 'string' && DOMAIN_CODES.has(code)) ? domainError(code, safeMessage(code)) : domainError('FAILED');
  try { Object.defineProperty(out, 'cause', { value: err, enumerable: false }); } catch {}
  return out;
}

async function runOneTool(toolMap, call, signal, limits) {
  const tool = toolMap.get(call.name);
  let payload, ok = false, code;
  try {
    if (!tool) {
      payload = JSON.stringify({ ok: false, code: 'UNKNOWN_TOOL', error: '该工具未在本轮提供，请只使用已声明的工具。' });
      code = 'UNKNOWN_TOOL';
    } else {
      const result = await tool.execute(call.args, signal);
      ok = result?.ok !== false;
      if (!ok) code = typeof result?.code === 'string' ? result.code : 'TOOL_FAILED';
      payload = JSON.stringify(result ?? { ok: true });
    }
  } catch (err) {
    abortIfNeeded(signal);
    ok = false;
    code = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(err.code) ? err.code : 'TOOL_FAILED';
    payload = JSON.stringify({ ok: false, code, error: concealPaths(err?.publicMessage || err?.message || '工具执行未完成', 300) });
  }
  if (payload.length > limits.maxToolResultChars) {
    ok = false;
    code = 'CAPACITY';
    payload = JSON.stringify({ ok: false, code: 'CAPACITY', error: '工具结果过大，请用 offset/limit 分页或缩小查询字段范围。' });
  }
  return { payload, ok, code };
}

export async function runAssistantLoop({
  llm, route, getSystem, history, tools, budget, limits, signal,
  beforeModelStep, onTextDelta, onToolEvent, onUsage, drainInbox,
}) {
  const toolMap = new Map(tools.map(tool => [tool.name, tool]));
  const toolSpecs = tools.map(({ name, description, parameters }) => ({
    name, description, parameters: structuredClone(parameters),
  }));
  let totalSteps = 0;
  for (let step = 1; limits.maxStepsPerTurn === null || step <= limits.maxStepsPerTurn; step++) {
    abortIfNeeded(signal);
    drainInbox?.();
    abortIfNeeded(signal);
    beforeModelStep?.(step);
    abortIfNeeded(signal);

    let reservation;
    try {
      reservation = budget.reserve('operation');
      reservation.start();
    } catch (err) {
      try { reservation?.release(); } catch {}
      throw normalizeLoopError(err, signal);
    }
    let started = false, settled = false, result;
    try {
      const stream = llm.stream({
        provider: route.provider, model: route.model,
        system: getSystem(), messages: projectHistory(history, limits.maxContextChars),
        tools: toolSpecs, signal, maxTokens: limits.maxTokensPerStep,
      });
      started = true;
      result = await assembleAssistantStream(stream, { signal, maxChars: limits.maxStreamTextChars, onTextDelta });
      reservation.settle(result.usage);
      settled = true;
      onUsage?.(result.usage);
    } catch (err) {
      if (!settled) {
        try {
          if (started) reservation.settle(err?.usage ?? null);
          else reservation.release();
        } catch {}
      }
      throw normalizeLoopError(err, signal);
    }
    totalSteps = step;

    history.push({
      role: 'assistant',
      source: { kind: 'model', provider: route.provider, model: route.model },
      content: result.content,
    });
    if (!result.toolCalls.length) {
      return { text: result.text || '（本轮未收到文字内容）', steps: totalSteps, capped: false };
    }

    for (let index = 0; index < result.toolCalls.length; index++) {
      abortIfNeeded(signal);
      const call = result.toolCalls[index];
      let outcome;
      if (index >= limits.maxToolCallsPerStep) {
        outcome = { ok: false, code: 'LIMIT', payload: JSON.stringify({ ok: false, code: 'LIMIT', error: '单步工具调用过多，请拆成多步调用。' }) };
      } else {
        onToolEvent?.({ phase: 'start', name: call.name, step });
        outcome = await runOneTool(toolMap, call, signal, limits);
      }
      onToolEvent?.({ phase: 'end', name: call.name, ok: outcome.ok, ...(outcome.code ? { code: outcome.code } : {}), step });
      history.push({
        role: 'tool', toolCallId: call.id,
        source: { kind: 'tool', callId: call.id },
        content: [{ type: 'text', text: outcome.payload }],
        ...(!outcome.ok ? { isError: true } : {}),
      });
    }
  }

  drainInbox?.();
  const pauseText = '本轮连续工具执行已达到单轮步数上限，先在这里暂停。你可以查看下方进度或确认卡，回复「继续」让我接着处理。';
  history.push({
    role: 'assistant',
    source: { kind: 'model', provider: route.provider, model: route.model },
    content: [{ type: 'text', text: pauseText }],
  });
  return { text: pauseText, steps: totalSteps, capped: true };
}

export function repairToolHistory(history) {
  const out = [];
  let i = 0;
  while (i < history.length) {
    const m = history[i];
    out.push(m);
    i++;
    if (m.role !== 'assistant') continue;
    const calls = (m.content ?? []).filter(b => b.type === 'tool-call');
    if (!calls.length) continue;
    const expected = new Set(calls.map(c => c.id));
    const seen = new Set();
    while (i < history.length && history[i].role === 'tool') {
      const tm = history[i];
      if (expected.has(tm.toolCallId) && !seen.has(tm.toolCallId)) {
        seen.add(tm.toolCallId);
        out.push(tm);
      }
      i++;
    }
    for (const c of calls) {
      if (!seen.has(c.id)) {
        out.push({
          role: 'tool', toolCallId: c.id,
          source: { kind: 'tool', callId: c.id },
          content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'CANCELLED', error: '本次工具调用因任务中止未执行完成。' }) }],
          isError: true,
        });
      }
    }
  }
  return out;
}
