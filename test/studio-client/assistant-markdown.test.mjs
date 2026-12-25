import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInlineMarkdown, parseAssistantMarkdown, isNearScrollBottom, createMarkdownRenderer,
} from '../../src/dshome/platform/studio/client/assistant-markdown.mjs';
import { createRuntime } from '../studio-tasks/runtime.mjs';

const inlinePlain = nodes => nodes.map(n => n.type === 'text' ? n.text : n.type === 'code' ? n.text : inlinePlain(n.children)).join('');

test('parseInlineMarkdown handles bold, inline code, unclosed delimiters and code-like identifiers without losing text', () => {
  const basic = parseInlineMarkdown('五张表都是 **0 行**，先调用 `wb_overview` 查看');
  assert.deepEqual(basic, [
    { type: 'text', text: '五张表都是 ' },
    { type: 'bold', children: [{ type: 'text', text: '0 行' }] },
    { type: 'text', text: '，先调用 ' },
    { type: 'code', text: 'wb_overview' },
    { type: 'text', text: ' 查看' },
  ]);

  for (const raw of ['先写 `code 没有闭合', '开头 **加粗没闭合 结尾', '****', '``', '__proto__ 与 __bold__ 不解析']) {
    assert.equal(inlinePlain(parseInlineMarkdown(raw)), raw, `literal text preserved for ${raw}`);
  }
  assert.equal(inlinePlain(parseInlineMarkdown('a **b `c` d** e')), 'a b c d e');
  assert.equal(inlinePlain(parseInlineMarkdown('```inline```')), '``inline``');
  const proto = parseInlineMarkdown('__proto__');
  assert.deepEqual(proto, [{ type: 'text', text: '__proto__' }]);
});

test('parseAssistantMarkdown parses headings, lists, fenced code and paragraphs with CRLF normalization', () => {
  const md = [
    '### 结论 **重点**',
    '第一段第一行',
    '第一段第二行 **加粗**',
    '',
    '- 无序一',
    '- 无序二',
    '1. 有序一',
    '2) 有序二',
    '##### 五级标题不升级为标题',
    '```js',
    'if (a < b) { console.log("x"); }',
    '```',
    '```<script>alert(1)</script>',
    'bad lang block',
    '```',
  ].join('\r\n');
  const blocks = parseAssistantMarkdown(md);
  assert.deepEqual(blocks.map(b => b.type), ['heading', 'paragraph', 'list', 'list', 'paragraph', 'codeBlock', 'codeBlock']);
  assert.equal(blocks[0].level, 3);
  assert.equal(inlinePlain(blocks[0].children), '结论 重点');
  assert.equal(inlinePlain(blocks[1].children), '第一段第一行\n第一段第二行 加粗');
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[2].items.length, 2);
  assert.equal(inlinePlain(blocks[2].items[0]), '无序一');
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[3].items.length, 2);
  assert.equal(inlinePlain(blocks[4].children), '##### 五级标题不升级为标题');
  assert.equal(blocks[5].lang, 'js');
  assert.equal(blocks[5].text, 'if (a < b) { console.log("x"); }');
  assert.equal(blocks[6].lang, '');
  assert.equal(blocks[6].text, 'bad lang block');

  // Unclosed code fence (common mid-stream) still renders captured code instead of dropping it.
  const partial = parseAssistantMarkdown('前文\n\n```python\nprint(1)\nprint(2)');
  assert.deepEqual(partial[1], { type: 'codeBlock', lang: 'python', text: 'print(1)\nprint(2)' });
  assert.deepEqual(parseAssistantMarkdown(''), []);
  assert.deepEqual(parseAssistantMarkdown(null), []);
});

test('Markdown renderer escapes all raw HTML/script as literal text and never creates active or HTML-injection props', () => {
  const runtime = createRuntime();
  const View = createMarkdownRenderer(runtime.React);
  const payload = [
    '<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2"><a href="javascript:window.__pwn=3">点我</a>',
    '',
    '正常 **粗体内容** 与 `行内代码`',
    '',
    '- 列表项一',
    '- 列表项二',
    '',
    '```js',
    'if (a < b && c > d) alert("x");',
    '```',
  ].join('\n');
  runtime.mount(runtime.h(View, { text: payload }));

  const all = runtime.elements();
  const forbiddenTags = new Set(['script', 'img', 'a', 'iframe', 'object', 'embed', 'link', 'meta', 'style', 'form', 'input']);
  for (const el of all) {
    assert.equal(forbiddenTags.has(el.type), false, `forbidden tag rendered: ${String(el.type)}`);
    for (const key of Object.keys(el.props ?? {})) {
      assert.notEqual(key, 'dangerouslySetInnerHTML');
      assert.notEqual(key.toLowerCase(), 'onerror');
      assert.notEqual(key.toLowerCase(), 'onclick');
      assert.notEqual(key, 'src');
      assert.notEqual(key, 'href');
    }
  }
  const text = runtime.text();
  assert.ok(text.includes('<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2"><a href="javascript:window.__pwn=3">点我</a>'));
  assert.ok(runtime.all(n => n.type === 'strong' && runtime.textOf(n) === '粗体内容').length === 1);
  assert.ok(runtime.all(n => n.type === 'code' && n.props.className === 'wsc-asst-inlinecode' && runtime.textOf(n) === '行内代码').length === 1);
  assert.ok(runtime.all(n => n.type === 'pre' && runtime.textOf(n) === 'if (a < b && c > d) alert("x");').length === 1);
  assert.equal(runtime.all(n => n.props?.['data-md-list'] === 'ul').length, 1);

  runtime.update(runtime.h(View, { text: '' }));
  assert.equal(runtime.all(n => n.props?.['data-md-body'] === 'true').length, 1);
  assert.equal(runtime.text(), '');
});

test('isNearScrollBottom treats near-bottom, short content and invalid metrics as following bottom', () => {
  assert.equal(isNearScrollBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 }), true);
  assert.equal(isNearScrollBottom({ scrollTop: 550, scrollHeight: 1000, clientHeight: 400 }), true);
  assert.equal(isNearScrollBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 }), false);
  assert.equal(isNearScrollBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 }), true);
  assert.equal(isNearScrollBottom({}), true);
  assert.equal(isNearScrollBottom(null), true);
});
