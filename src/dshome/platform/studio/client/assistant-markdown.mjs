const INLINE_MAX_DEPTH = 4;

export function parseInlineMarkdown(text, depth = 0) {
  const src = String(text ?? '');
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ type: 'text', text: buf }); buf = ''; } };
  let i = 0;
  while (i < src.length) {
    if (src[i] === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (depth < INLINE_MAX_DEPTH && src[i] === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: 'bold', children: parseInlineMarkdown(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }
    buf += src[i];
    i += 1;
  }
  flush();
  return out;
}

const FENCE_OPEN = /^\s{0,3}```([^\n`]*)\s*$/;
const FENCE_CLOSE = /^\s{0,3}```\s*$/;
const HEADING = /^(#{1,4})\s+(\S.*)$/;
const UL_ITEM = /^\s{0,3}[-*+]\s+(\S.*)$/;
const OL_ITEM = /^\s{0,3}\d{1,3}[.)]\s+(\S.*)$/;

function isBlockStart(line) {
  return FENCE_OPEN.test(line) || HEADING.test(line) || UL_ITEM.test(line) || OL_ITEM.test(line);
}

function cleanLang(raw) {
  const first = String(raw ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[A-Za-z0-9_+#-]{1,24}$/.test(first) ? first : '';
}

export function parseAssistantMarkdown(source) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];
  const lines = text.split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const lang = cleanLang(fence[1]);
      const buf = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) { buf.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'codeBlock', lang, text: buf.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const content = heading[2].replace(/\s+#+\s*$/, '').trim();
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInlineMarkdown(content) });
      i += 1;
      continue;
    }

    const ul = UL_ITEM.exec(line);
    if (ul) {
      const items = [];
      while (i < lines.length) {
        const m = UL_ITEM.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1].trim()));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    const ol = OL_ITEM.exec(line);
    if (ol) {
      const items = [];
      while (i < lines.length) {
        const m = OL_ITEM.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1].trim()));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const para = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInlineMarkdown(para.join('\n')) });
  }
  return blocks;
}

export function isNearScrollBottom(metrics, threshold = 80) {
  const m = metrics ?? {};
  const top = Number(m.scrollTop), height = Number(m.scrollHeight), view = Number(m.clientHeight);
  if (!Number.isFinite(top) || !Number.isFinite(height) || !Number.isFinite(view) || view <= 0) return true;
  if (height <= view) return true;
  return (height - view) - top <= threshold;
}

export function createMarkdownRenderer(React) {
  const h = React.createElement;
  function renderInline(nodes) {
    return nodes.map((node, idx) => {
      if (node.type === 'bold') return h('strong', { key: `b${idx}` }, ...renderInline(node.children));
      if (node.type === 'code') return h('code', { key: `c${idx}`, className: 'wsc-asst-inlinecode' }, node.text);
      return node.text;
    });
  }
  function renderBlock(block, idx) {
    if (block.type === 'heading') return h('div', { key: `h${idx}`, className: 'wsc-asst-h', 'data-md-heading': String(block.level) }, ...renderInline(block.children));
    if (block.type === 'list') {
      return h(block.ordered ? 'ol' : 'ul', { key: `l${idx}`, className: 'wsc-asst-list', 'data-md-list': block.ordered ? 'ol' : 'ul' },
        ...block.items.map((item, j) => h('li', { key: `li${j}` }, ...renderInline(item))));
    }
    if (block.type === 'codeBlock') {
      return h('div', { key: `cb${idx}`, className: 'wsc-asst-codeblock', 'data-md-codeblock': 'true' },
        block.lang ? h('div', { className: 'wsc-asst-codelang' }, block.lang) : null,
        h('pre', { className: 'wsc-asst-code' }, h('code', null, block.text)));
    }
    return h('p', { key: `p${idx}`, className: 'wsc-asst-p' }, ...renderInline(block.children));
  }
  return function AssistantMarkdown({ text }) {
    const blocks = React.useMemo(() => parseAssistantMarkdown(text), [text]);
    return h('div', { className: 'wsc-asst-md', 'data-md-body': 'true' }, ...blocks.map(renderBlock));
  };
}
