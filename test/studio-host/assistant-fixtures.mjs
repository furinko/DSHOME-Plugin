export function novelDef() {
  return {
    version: 3, name: '测试小说台',
    tables: [
      { key: 'outline', label: '章纲', primary: 'ch_no', fields: [
        { key: 'ch_no', label: '章号', type: 'number' },
        { key: 'title', label: '章名', type: 'text' },
        { key: 'status', label: '状态', type: 'enum', options: ['待写', '在写', '已成稿'], default: '待写', transitions: [['待写', '在写'], ['在写', '已成稿'], ['待写', '已成稿']] },
      ] },
      { key: 'chapter', label: '成稿', primary: 'ch_no', fields: [
        { key: 'ch_no', label: '章号', type: 'number' },
        { key: 'title', label: '章名', type: 'text' },
        { key: 'content', label: '正文', type: 'richtext' },
        { key: 'lockedNote', label: '公式标记', type: 'text', formula: 'title' },
      ] },
    ],
    views: [{ key: 'v1', title: '章纲', kind: 'table', table: 'outline' }],
  };
}

export const seedData = () => ({
  outline: [{ _id: 'o1', ch_no: 1, title: '第一章', status: '待写' }],
  chapter: [{ _id: 'c0', ch_no: 9, title: '旧章', content: '旧正文' }],
});

function textChunks(text, blockOffset = 0) {
  const out = [{ type: 'block-start', index: blockOffset, blockType: 'text' }];
  for (let i = 0; i < text.length; i += 5) out.push({ type: 'text-delta', index: blockOffset, text: text.slice(i, i + 5) });
  out.push({ type: 'block-end', index: blockOffset, block: { type: 'text', text } });
  return out;
}

function callChunks(call, index) {
  const json = JSON.stringify(call.args ?? {});
  const mid = Math.ceil(json.length / 2);
  return [
    { type: 'block-start', index, blockType: 'tool-call' },
    { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: json.slice(0, mid) },
    { type: 'tool-call-delta', index, argumentsDelta: json.slice(mid) },
    { type: 'block-end', index, block: { type: 'tool-call', id: call.id, name: call.name, arguments: json } },
  ];
}

export function makeStepChunks(step) {
  const chunks = [];
  if (step.text) chunks.push(...textChunks(step.text, 0));
  (step.calls ?? []).forEach((c, i) => chunks.push(...callChunks(c, (step.text ? 1 : 0) + i)));
  chunks.push({ type: 'usage', usage: step.usage ?? { inputTokens: 50, outputTokens: 20, totalTokens: 70 } });
  chunks.push({ type: 'finish', reason: { kind: step.finish ?? (step.calls?.length ? 'tool-calls' : 'stop') } });
  return chunks;
}

export function scriptedLlm(steps, log = []) {
  let cursor = 0;
  const llm = {
    calls: log,
    stream(opts) {
      const callIndex = cursor++;
      log.push({ callIndex, options: structuredClone({ ...opts, signal: undefined }) });
      const spec = typeof steps === 'function' ? steps(callIndex, opts) : steps[Math.min(callIndex, steps.length - 1)];
      const chunks = spec?.chunks ?? makeStepChunks(spec ?? { text: '默认回复' });
      return (async function* () {
        for (const c of chunks) {
          if (opts.signal?.aborted) return;
          yield structuredClone(c);
          if (spec?.delayMs) await new Promise(r => setTimeout(r, spec.delayMs));
        }
      })();
    },
  };
  return llm;
}
