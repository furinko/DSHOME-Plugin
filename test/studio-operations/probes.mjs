import { setTimeout as delay } from 'node:timers/promises';

// Synthetic acceptance probes only. None of these names may appear in the
// implementation modules; they are passed purely as JSON definitions.
export function feedbackProbe() {
  return {
    definition: {
      version: 3, name: '反馈分诊',
      extensions: [{ key: 'operations', version: 1 }],
      tables: [{
        key: 'tickets', label: '工单',
        fields: [
          { key: 'subject', label: '主题', type: 'text' },
          { key: 'message', label: '正文', type: 'longtext' },
          { key: 'product', label: '产品', type: 'text' },
          { key: 'category', label: '分类', type: 'enum', options: ['billing', 'technical', 'account', 'other'] },
          { key: 'priority', label: '优先级', type: 'enum', options: ['low', 'normal', 'high', 'urgent'] },
          { key: 'reply_draft', label: '回复草稿', type: 'longtext' },
          { key: 'reviewed', label: '已复核', type: 'boolean', default: false },
        ],
      }],
      views: [{ key: 'inbox', title: '收件箱', kind: 'table', table: 'tickets', operations: ['triage'] }],
      operations: [{
        key: 'triage', label: '分诊起草', table: 'tickets', when: 'reviewed != true',
        input: { fields: ['subject', 'message', 'product'] },
        instruction: '按用户问题归纳分类与优先级，并起草一段回复。',
        output: { fields: [{ field: 'category', maxChars: 32 }, { field: 'priority', maxChars: 16 }, { field: 'reply_draft', maxChars: 800 }] },
        limits: { timeoutMs: 1000, maxOutputChars: 4000 },
        approval: 'required',
      }],
    },
    data: {
      tickets: [
        { _id: 'T1', subject: '无法登录后台', message: '从今早开始提示密码错误，试了重置...', product: 'Console',
          category: 'other', priority: 'low', reply_draft: '', reviewed: false },
        { _id: 'T2', subject: '账单重复扣款', message: 'SECRET-OTHER-ROW 同一笔订单出现两次扣款', product: 'Billing',
          category: 'other', priority: 'low', reply_draft: '', reviewed: false },
      ],
    },
    inputRow: 'T1', inputField: 'message', otherRow: 'T2', otherSecret: 'SECRET-OTHER-ROW',
    operation: 'triage', output: { category: 'account', priority: 'high', reply_draft: '请先重置密码，如仍失败请联系支持。' },
  };
}

export function novelProbe() {
  return {
    definition: {
      version: 3, name: '长篇小说工作台',
      extensions: [{ key: 'operations', version: 1 }],
      tables: [{
        key: 'manuscripts', label: '书稿',
        fields: [
          { key: 'title', label: '标题', type: 'text' },
          { key: 'outline', label: '大纲', type: 'longtext' },
          { key: 'prior_summary', label: '前情摘要', type: 'longtext' },
          { key: 'word_target', label: '目标字数', type: 'number', min: 100, max: 20000 },
          { key: 'draft', label: '正文草稿', type: 'longtext' },
          { key: 'accepted', label: '已采纳', type: 'boolean', default: false },
        ],
      }],
      views: [{ key: 'desk', title: '写作台', kind: 'table', table: 'manuscripts', operations: ['draft_chapter'] }],
      operations: [{
        key: 'draft_chapter', label: '起草章节', table: 'manuscripts', when: 'accepted != true',
        input: { fields: ['title', 'outline', 'prior_summary', 'word_target'] },
        instruction: '根据标题、大纲、前情摘要与目标字数起草章节正文。',
        output: { fields: [{ field: 'draft', maxChars: 1200 }] },
        limits: { timeoutMs: 1000, maxOutputChars: 3000 },
        approval: 'required',
      }],
    },
    data: {
      manuscripts: [
        { _id: 'C1', title: '雨夜的旧站台', outline: '主角在雨夜回到旧站台，发现一封没有署名的信。',
          prior_summary: '上一章主角离开故乡。', word_target: 300, draft: '', accepted: false },
        { _id: 'C2', title: '未读章节', outline: 'OTHER-SECRET 不应发给模型', prior_summary: '秘密',
          word_target: 500, draft: '', accepted: false },
      ],
    },
    inputRow: 'C1', inputField: 'outline', otherRow: 'C2', otherSecret: 'OTHER-SECRET',
    operation: 'draft_chapter', output: { draft: '雨敲打着旧站台的铁皮棚，她看见那封没有署名的信。' },
  };
}

export function stockProbe() {
  return {
    definition: {
      version: 3, name: '库存补货台',
      extensions: [{ key: 'operations', version: 1 }],
      tables: [{
        key: 'sku_items', label: '货品',
        fields: [
          { key: 'name', label: '名称', type: 'text' },
          { key: 'stock', label: '现有库存', type: 'number', min: 0, max: 100000 },
          { key: 'reorder_point', label: '补货点', type: 'number', min: 0, max: 100000 },
          { key: 'note', label: '补货说明', type: 'longtext' },
          { key: 'flagged', label: '已标注', type: 'boolean', default: false },
        ],
      }],
      views: [{ key: 'shelf', title: '货架', kind: 'table', table: 'sku_items', operations: ['restock_note'] }],
      operations: [{
        key: 'restock_note', label: '补货建议', table: 'sku_items', when: 'flagged != true',
        input: { fields: ['name', 'stock', 'reorder_point'] },
        instruction: '根据库存与补货点写一段简短补货说明。',
        output: { fields: [{ field: 'note', maxChars: 200 }] },
        limits: { timeoutMs: 1000, maxOutputChars: 1000 },
      }],
    },
    data: {
      sku_items: [
        { _id: 'S1', name: '咖啡豆', stock: 3, reorder_point: 10, note: '', flagged: false },
        { _id: 'S2', name: '滤纸', stock: 50, reorder_point: 20, note: 'HOLD-OTHER', flagged: false },
      ],
    },
    inputRow: 'S1', inputField: 'stock', otherRow: 'S2', otherSecret: 'HOLD-OTHER',
    operation: 'restock_note', output: { note: '库存低于补货点，建议补货 12 件。' },
  };
}

export const PROBES = [
  ['feedback', feedbackProbe],
  ['novel', novelProbe],
  ['stock', stockProbe],
];

export function memory() {
  const domains = new Map();
  return {
    async open({ name, tables }) {
      if (!domains.has(name)) domains.set(name, new Map());
      const state = domains.get(name);
      return {
        close() {},
        table(key) {
          const schema = tables[key].valueSchema;
          return {
            get: id => structuredClone(state.get(id)),
            keys: () => state.keys(),
            entries: () => state.entries(),
            async put(id, value) { state.set(id, schema.parse(value)); },
            async deleteMany(ids) { for (const id of ids) state.delete(id); },
          };
        },
      };
    },
  };
}

function chunksFor(text) {
  const middle = Math.ceil(text.length / 2);
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: text.slice(0, middle) },
    { type: 'text-delta', index: 0, text: text.slice(middle) },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
}

export function fakeLlm(answer = '{}', options = {}) {
  const calls = [];
  let current = answer;
  let usage = options.usage;
  const llm = {
    listProviders() { return [{ id: 'fake' }]; },
    async listModels(provider) { return [{ id: 'model-a', name: 'Model A', provider }]; },
    async *stream(options) {
      calls.push(options);
      let value = typeof current === 'function' ? await current(options, calls.length) : await current;
      if (value && typeof value === 'object' && Array.isArray(value.chunks)) {
        for (const chunk of value.chunks) {
          options.signal?.throwIfAborted?.();
          yield chunk;
        }
        return;
      }
      if (value === 'hang') {
        await new Promise((resolve, reject) => {
          if (options.signal?.aborted) return reject(Object.assign(Error('aborted'), { name: 'AbortError' }));
          options.signal?.addEventListener('abort', () => reject(Object.assign(Error('aborted'), { name: 'AbortError' })), { once: true });
        });
        return;
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      for (const chunk of chunksFor(text)) {
        options.signal?.throwIfAborted?.();
        if (usage && chunk.type === 'finish') yield { type: 'usage', usage };
        yield chunk;
      }
    },
  };
  return {
    llm, calls,
    setAnswer(next) { current = next; },
    setUsage(next) { usage = next; },
    reset() { calls.length = 0; },
  };
}

export async function waitRun(host, runId, done = ['proposed', 'failed', 'cancelled', 'discarded', 'expired', 'confirmed'], timeout = 3000, peer, owner) {
  const deadline = Date.now() + timeout;
  let run;
  while (Date.now() < deadline) {
    run = await host.run({ action: 'operationPoll', runId }, undefined, peer, owner);
    if (done.includes(run.status)) return run;
    await delay(5);
  }
  return run;
}

export async function createBoard(host, definition, data, requestId = 'board-create') {
  const job = await host.run({ action: 'manual', definition, data });
  if (job.status !== 'ready') throw Error(`manual preview failed: ${job.error || job.status}`);
  return host.run({ action: 'confirm', jobId: job.jobId, revision: job.revision, requestId, confirm: true });
}

export function operationStart(probe, board, runId = 'op-1') {
  return {
    action: 'operationStart', id: board.id, expectedRevision: board.revision,
    operation: probe.operation, rowId: probe.inputRow, provider: 'fake', model: 'model-a', consent: true,
  };
}

export function triggerArm(board, trigger, budget = { maxCalls: 5, maxTokens: 100000 }, route = { provider: 'fake', model: 'model-a' }) {
  return {
    action: 'triggerArm', id: board.id, expectedRevision: board.revision, trigger,
    provider: route.provider, model: route.model, consent: true, budget,
  };
}
