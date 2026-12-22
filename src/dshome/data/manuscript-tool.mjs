const text = { type: 'string' }, chapter = { type: 'integer' };
const pick = (...values) => ({ type: 'string', enum: values });
const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

export function manuscriptTool(desk) {
  return {
    name: 'dshome_manuscript', host: 'independent',
    description: '仅访问当前会话明确启用的本地书库。先 open 读取书稿；其他操作须回传 source。draft 仅另存草稿，materials 整组替换资料，fork 从 @sample 建演练副本，均须最新 book.revision 作为 expectedRevision；create 需 title。handoff 只生成委托文本，不派单、不发送。失败先回读，不重复提交。不能定稿。',
    parameters: object({ action: pick('open', 'create', 'fork', 'draft', 'materials', 'handoff'),
      source: text, book: text, chapter, title: text, volume: text, body: text, expectedRevision: text,
      mode: pick('continue', 'review', 'revise'), version: text,
      items: { type: 'array', items: object({ id: text, kind: pick('character', 'relation', 'setting', 'timeline', 'thread'),
        title: text, text, from: text, to: text, chapter, status: text }, ['id', 'kind', 'title', 'text']) },
    }, ['action']),
    output: { schema: { type: 'object', additionalProperties: true }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute({ source, ...request }, exec) {
      const reply = await desk.request(exec.agent, request, source, exec.signal);
      if (!reply.ok) throw Error(`${reply.code}：${reply.error}`);
      if (Buffer.byteLength(JSON.stringify(reply)) > 24576) {
        const { book, chapter } = reply;
        return { ok: true, source: reply.source, truncated: true, notice: '回执超过 24 KiB，仅返回摘要。请在小说创作视图核对完整内容。',
          book: book && { id: book.id, title: book.title, revision: book.revision, readOnly: book.readOnly, kind: book.kind },
          chapter: chapter && { chapter: chapter.chapter, version: chapter.version, sha256: chapter.sha256, words: chapter.words } };
      }
      return reply;
    },
  };
}
