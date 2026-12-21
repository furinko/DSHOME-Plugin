// Isomorphic rc.4 DOM fixture for the merge probe. Every attribute/class shape
// below was checked against the installed rc.4 sources:
//   ChatView.tsx        .column[data-chat-flow] with the flow slot anchor
//   ChatNodeSeat.tsx    .flowItem + data-chat-flow-kind/key/anchor-key/turn/group-part
//   ChatGroupSeat.tsx   .root[data-chat-group-key] + .content[data-step-process-content][data-chat-flow]
//   ReasoningRow.tsx    [data-variant="think"][data-state] inside AssistantMarkdown
//   ToolRow.tsx:459     [data-inspect-scope][data-variant][data-tool][data-state] root,
//                       optional visually hidden status, then DisclosureRow
//   ToolCallTree.tsx    .callRow wrapper; ProgramCallRow.tsx:99 [data-program-call][data-state]
//                       root for code tools, with nested ToolRow sub-calls when open
//   ContextInjectionRow / SystemPromptRow / DisclosureRow primitive markup
// The class names come from the real compiled rc.4 CSS extracted at test time;
// native disclosure/think toggles are emulated in the page runtime.

export const TOKENS = `
:root{
  --dsw-alias-bg-base:#fbfcff; --dsw-alias-bg-layer-1:#ffffff; --dsw-alias-bg-layer-2:#ffffff;
  --dsw-alias-bg-overlay:#ffffff; --dsw-alias-border-l1:#e3e9f3; --dsw-alias-border-l2:#d3dcea;
  --dsw-alias-brand-primary:#4D6BFE; --dsw-alias-state-business-primary:#4D6BFE;
  --dsw-alias-interactive-bg-hover:rgba(77,107,254,0.08);
  --dsw-alias-label-primary:#1a2233; --dsw-alias-label-secondary:#4a5a78; --dsw-alias-label-tertiary:#6b7a99;
  --dsw-alias-label-caption:#8b96a8; --dsw-alias-label-dimmed:#9aa5b8; --dsw-alias-state-error-primary:#d92d20;
  --dsw-alias-markdown-code-block:#f5f8ff; --dsw-specific-menu:#ffffff; --dsw-specific-input-major:#ffffff;
  --dsw-radius-sm:6px; --dsw-radius-md:8px; --dsw-radius-lg:12px; --dsw-radius-xl:16px; --dsw-radius-panel:16px;
  --dsw-elevation-panel:none; --dsw-elevation-soft:none;
  --dsh-chat-content-width:748px; --dsh-chat-user-width:748px; --dsh-composer-side-clearance:16px; --dsh-composer-height:152px;
  --dsh-content-font-size:14px; --dsh-content-font-size-secondary:13px; --dsh-content-font-delta:0px; --dsh-content-font-delta-secondary:0px;
  --ds-font-family-code:"Cascadia Mono","Consolas",monospace; --dsw-font-family:"Segoe UI",sans-serif;
}
html,body{margin:0;padding:0;background:#e9eef5;font-family:"Segoe UI",sans-serif;}
.probe-scenario{margin:14px 24px;width:940px;}
.probe-label{font:12px "Cascadia Mono",monospace;color:#24324a;margin:2px 0 4px;}
.probe-scroll{display:block;}
`;

const DEFAULT_TITLES = {
  'tool-call': '工具调用',
  context: '上下文注入',
  'system-prompt': '系统提示词',
  command: '命令',
  'manual-compaction': '手动压缩',
  compaction: '压缩',
  'turn-process': '处理过程',
};

const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export const slotAnchor = inner => `<div data-plugin="dshome-plugin" data-slot="conversation.chat.node" style="display: contents">${inner}</div>`;

function plateDisc(kind, id, title) {
  const context = kind === 'context' || kind === 'system-prompt';
  const label = title || DEFAULT_TITLES[kind] || kind;
  const icon = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  return `<div class="WnIAvG_root${context ? ' iFrn8G_root' : ''}" data-probe-disclosure="plate">` +
    `<div class="WnIAvG_header" data-disclosure-header>` +
    `<div class="WnIAvG_row" data-disclosure-row data-expandable role="button" tabindex="0" aria-expanded="false">` +
    `<span class="WnIAvG_leading" aria-hidden="true">${icon}</span>` +
    `<span class="WnIAvG_title">${esc(label)}</span>` +
    (context && title === undefined ? '<span class="iFrn8G_sep" aria-hidden="true"></span><span class="iFrn8G_source">fixture-producer</span>' : '') +
    `</div></div></div>`;
}

export function plate(kind, id, opts = {}) {
  const { hidden = false, turnHidden = false, ariaHidden = false, emptySeat = false, title } = opts;
  const attrs = `class="V4vHZW_flowItem" data-probe-id="${id}" data-probe-kind="plate" data-chat-anchor-key="${id}" data-chat-flow-key="${id}" data-chat-node-key="${id}" data-chat-flow-kind="${kind}" data-chat-turn="1"` +
    (hidden ? ' hidden' : '') + (turnHidden ? ' data-turn-process-hidden=""' : '') +
    (ariaHidden ? ' aria-hidden="true"' : '') + (emptySeat ? ' data-probe-empty="1"' : '');
  return `<div ${attrs}>${slotAnchor(emptySeat ? '' : plateDisc(kind, id, title))}</div>`;
}

const TOOL_HOST_STATUS = { preparing: '正在准备', running: '运行中', error: '失败', stopped: '已停止' };
const disclosureIcon = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function toolDisclosure(title, summary, body) {
  return `<div class="WnIAvG_root" data-probe-disclosure="plate"${body === null ? '' : ` data-probe-body="${esc(body)}"`}>` +
    `<div class="WnIAvG_header" data-disclosure-header>` +
    `<div class="WnIAvG_row" data-disclosure-row data-expandable role="button" tabindex="0" aria-expanded="false">` +
    `<span class="WnIAvG_leading" aria-hidden="true">${disclosureIcon}</span>` +
    `<span class="WnIAvG_title">${esc(title)}</span>` +
    `<span class="iFrn8G_sep" aria-hidden="true"></span>` +
    `<span class="iFrn8G_source" data-probe-native-summary>${esc(summary)}</span>` +
    `</div></div></div>`;
}

// Real rc.4 ToolRow root inside the standard ChatNodeSeat flow item. `summary`
// is native row text (for errors rc.4 shows the first output line there); the
// merge summary must never copy it. `output` is mounted only when the native
// disclosure opens, like ToolRow's lazily rendered expanded content.
export function toolPlate(id, opts = {}) {
  const { state = 'ok', tool = 'read', variant = 'others', title = '工具调用', summary = '读取配置', output = null } = opts;
  const status = TOOL_HOST_STATUS[state];
  const root = `<div class="probe-toolrow" style="display:flex;flex-direction:column" data-inspect-scope data-variant="${esc(variant)}" data-tool="${esc(tool)}" data-state="${esc(state)}">` +
    (status ? `<span class="probe-visually-hidden">${esc(status)}</span>` : '') +
    toolDisclosure(title, summary, output) +
    `</div>`;
  const attrs = `class="V4vHZW_flowItem" data-probe-id="${esc(id)}" data-probe-kind="plate" data-probe-toolrow="1" data-chat-anchor-key="${esc(id)}" data-chat-flow-key="${esc(id)}" data-chat-node-key="${esc(id)}" data-chat-flow-kind="tool-call" data-chat-turn="1"`;
  return `<div ${attrs}>${slotAnchor(`<div class="probe-call-row" data-chat-anchor-key="call:${esc(id)}" data-chat-call-id="${esc(id)}">${root}</div>`)}</div>`;
}

// Real rc.4 code-tool shape: the outer ProgramCallRow root owns the row state;
// its nested sub-call ToolRows carry their own data-state when mounted. The
// nested row here is intentionally `ok` while the outer root may be non-ok so
// the controller must read the row's outer status root, not the first nested
// toolview.
export function programPlate(id, opts = {}) {
  const { state = 'running', tool = 'run_code', title = '工具调用', summary = '运行代码 ARG-CODE-801', nestedState = 'ok' } = opts;
  const status = TOOL_HOST_STATUS[state];
  const nestedStatus = TOOL_HOST_STATUS[nestedState];
  const nested = `<div data-probe-subcalls hidden><div class="probe-toolrow" data-inspect-scope data-variant="others" data-tool="read" data-state="${esc(nestedState)}">` +
    (nestedStatus ? `<span class="probe-visually-hidden">${esc(nestedStatus)}</span>` : '') +
    toolDisclosure(title, '嵌套读取', null) + `</div></div>`;
  const root = `<div class="probe-program-call" data-program-call="${esc(tool)}" data-state="${esc(state)}">` +
    (status ? `<span class="probe-visually-hidden">${esc(status)}</span>` : '') +
    toolDisclosure(title, summary, '程序输出正文 PROGRAM-OUTPUT-SECRET-802') + nested + `</div>`;
  const attrs = `class="V4vHZW_flowItem" data-probe-id="${esc(id)}" data-probe-kind="plate" data-probe-program="1" data-chat-anchor-key="${esc(id)}" data-chat-flow-key="${esc(id)}" data-chat-node-key="${esc(id)}" data-chat-flow-kind="tool-call" data-chat-turn="1"`;
  return `<div ${attrs}>${slotAnchor(`<div class="probe-call-row" data-chat-anchor-key="call:${esc(id)}" data-chat-call-id="${esc(id)}">${root}</div>`)}</div>`;
}

function thinkBodyHtml(id, lines = 36) {
  const text = Array.from({ length: lines }, (_, i) => `推理正文第 ${i + 1} 行：检查相邻行合并、展开恢复与滚动可读性 READABLE-${id}-${i + 1}`).join('\n');
  return `<div class="VJlF5q_thinkBody" data-probe-thinkbody><div data-plugin="dshome-plugin" data-slot="conversation.chat.reasoning.body" style="display: contents"><div data-probe-readtext style="white-space:pre-wrap">${text}</div></div></div>`;
}

function thinkRoot(id, { expanded = false, lines = 36 } = {}) {
  return `<div class="xMeOpW_reasoning" data-probe-reasoning="1">` +
    `<div class="VJlF5q_root" data-probe-id="${id}" data-probe-kind="think" data-variant="think" data-state="ok" data-preview${expanded ? ' data-expanded="true"' : ''}>` +
    `<div class="WnIAvG_root" data-probe-disclosure="think"${expanded ? ' data-open="true"' : ''}>` +
    `<div class="WnIAvG_header" data-disclosure-header>` +
    `<div class="WnIAvG_row VJlF5q_row" data-disclosure-row data-expandable role="button" tabindex="0" aria-expanded="${expanded ? 'true' : 'false'}">` +
    `<span class="WnIAvG_leading VJlF5q_leading" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span>` +
    `<span class="WnIAvG_title VJlF5q_title">思考</span>` +
    `<span class="VJlF5q_separator" aria-hidden="true"></span>` +
    `<span class="VJlF5q_summary"><span class="VJlF5q_summaryText">正在分析相邻卡片合并的边界…</span></span>` +
    `</div></div>${expanded ? thinkBodyHtml(id, lines) : ''}</div></div></div>`;
}

export function thinkRow(id, opts = {}) {
  const count = opts.count || 1;
  const thinks = Array.from({ length: count }, (_, i) => thinkRoot(count > 1 ? `${id}-b${i + 1}` : id, { expanded: !!opts.expanded, lines: opts.lines || 36 })).join('');
  const groupPart = opts.groupPart || 'reasoning';
  return `<div class="V4vHZW_flowItem" data-probe-id="${id}-host" data-probe-kind="think-host" data-chat-anchor-key="${id}" data-chat-flow-key="${id}" data-chat-node-key="${id}" data-chat-flow-kind="assistant-step" data-chat-group-part="${groupPart}" data-chat-turn="1">${slotAnchor(`<div class="xMeOpW_root"><div class="xMeOpW_body">${thinks}</div></div>`)}</div>`;
}

export function group(id, members, { expanded = true } = {}) {
  return `<div class="BE0jCW_root" data-probe-id="group-${id}" data-probe-kind="group" data-chat-group-key="${id}" data-chat-flow-key="${id}" data-chat-anchor-key="group:${id}" data-chat-turn="1" data-step-process${expanded ? ' data-group-expanded-mode' : ''}>` +
    `<div><button type="button" class="BE0jCW_title" aria-expanded="${expanded}" aria-controls="body-${id}" data-process-activity="tools"><span class="BE0jCW_leading" aria-hidden="true"></span><span>处理步骤</span></button></div>` +
    `<div id="body-${id}" class="BE0jCW_body" data-step-process-body><div class="BE0jCW_content" data-step-process-content data-chat-flow="">${members}</div></div></div>`;
}

export function userRow(id, text = '用户消息：优化一下会话区显示，将这些合并一下') {
  return `<div class="V4vHZW_flowItem" data-probe-id="${id}" data-probe-kind="user" data-chat-anchor-key="${id}" data-chat-flow-key="${id}" data-chat-node-key="${id}" data-chat-flow-kind="user" data-chat-turn="1">${slotAnchor(`<div class="LOmM4q_userRow" style="min-height:24px">${esc(text)}</div>`)}</div>`;
}

export function responseRow(id, text = '助手回答正文（非折叠 reasoning）：这是最终答复文本。') {
  const inner = `<div class="xMeOpW_root" data-probe-kind="response-root"><div class="xMeOpW_body"><div data-probe-response style="min-height:24px;white-space:nowrap">${esc(text)}</div></div></div>`;
  return `<div class="V4vHZW_flowItem" data-probe-id="${id}" data-probe-kind="response-row" data-chat-anchor-key="${id}" data-chat-flow-key="${id}" data-chat-node-key="${id}" data-chat-flow-kind="assistant-step" data-chat-group-part="response" data-chat-turn="1">${slotAnchor(inner)}</div>`;
}

export function questionRow(id) {
  return `<div class="V4vHZW_flowItem" data-probe-id="${id}" data-probe-kind="question-reply" data-chat-anchor-key="${id}" data-chat-flow-key="${id}" data-chat-node-key="${id}" data-chat-flow-kind="question-reply" data-chat-turn="1">${slotAnchor('<div style="min-height:24px">问题回复：选择 A</div>')}</div>`;
}

export function runningRow(id) {
  return `<div class="V4vHZW_running" data-probe-id="${id}" data-probe-kind="running"><div class="V4vHZW_runningDivider"></div><div class="V4vHZW_runningContent"><span class="V4vHZW_runningText">运行中…</span></div></div>`;
}

export function flowColumn(inner) {
  return `<div data-plugin="dshome-plugin" data-slot="conversation.chat.flow" style="display: contents">${inner}</div>` +
    `<div class="V4vHZW_textInteraction" data-text-interaction-surface="" aria-hidden="true"></div>`;
}

export function mainFrame(inner) {
  return `<div class="V4vHZW_frame"><div class="V4vHZW_root"><div class="V4vHZW_scroll"><div class="V4vHZW_column" data-chat-flow="">${flowColumn(inner)}</div></div></div></div>`;
}

const frameWrappers = inner => `<div class="dswh-frame" style="display:contents"><div class="dswh-original" style="display:contents"><div data-conversation-scroll="" class="probe-scroll">${inner}</div></div></div>`;

export const mainContent = (inner, { session = 's-main', variant = 'main' } = {}) =>
  `<div data-conversation-content="" data-conversation-variant="${variant}" data-conversation-session="${session}">${frameWrappers(inner)}</div>`;

export const section = (id, html) => `<section class="probe-scenario" data-scenario="${id}"><div class="probe-label">${id}</div>${html}</section>`;

function embeddedDecoy(session = 's-embedded') {
  const rows = plate('context', 'em-1', { title: '内嵌会话行 1' }) + plate('tool-call', 'em-2', { title: '内嵌会话行 2' });
  return `<div class="probe-embed-host" style="margin:12px 0">` +
    `<div data-conversation-content="" data-conversation-variant="embedded" data-conversation-session="${session}">` +
    `<div class="dswh-frame" style="display:contents"><div class="dswh-original" style="display:contents"><div data-conversation-scroll="" class="probe-scroll">${mainFrame(rows)}</div></div></div>` +
    `</div></div>`;
}

function composerDecoy() {
  const rows = plate('context', 'co-1', { title: 'composer 内行 1' }) + plate('tool-call', 'co-2', { title: 'composer 内行 2' });
  return `<div data-composer-seat="" data-conversation-region="composer"><div class="dswh-frame" style="display:contents"><div class="dswh-original" style="display:contents"><div data-conversation-scroll="" class="probe-scroll">${mainFrame(rows)}</div></div></div></div>`;
}

export function buildFixture() {
  const scenarios = [];
  // User's original four-row example, at main-column level.
  scenarios.push(section('original', mainContent(mainFrame(
    plate('system-prompt', 'o-sp', { title: '系统提示词更新 · mind:catalog' }) +
    plate('context', 'o-removed', { title: '已移除工具' }) +
    plate('tool-call', 'o-tool', { title: '工具调用 · plugin_manager' }) +
    plate('context', 'o-added', { title: '已添加工具' })
  ), { session: 's-original' })));
  // [tool, context, think, tool, tool]: first group + untouched thinking card + second group.
  scenarios.push(section('think-middle', mainContent(mainFrame(
    plate('tool-call', 'tm-t1', { title: '工具调用 · read' }) +
    plate('context', 'tm-c1', { title: '上下文注入' }) +
    thinkRow('tm-think') +
    plate('tool-call', 'tm-t2', { title: '工具调用 · search' }) +
    plate('tool-call', 'tm-t3', { title: '工具调用 · edit' })
  ), { session: 's-think-middle' })));
  // Lone rows stay ordinary cards.
  scenarios.push(section('lone', mainContent(mainFrame(plate('context', 'lo-1', { title: '独立上下文行' })), { session: 's-lone' })));
  // Each boundary type breaks the chain into lone rows.
  scenarios.push(section('b-hidden', mainContent(mainFrame(
    plate('context', 'bh-a') + plate('context', 'bh-h', { hidden: true }) + plate('context', 'bh-b')
  ), { session: 's-b-hidden' })));
  scenarios.push(section('b-turn', mainContent(mainFrame(
    plate('context', 'bt-a') + plate('context', 'bt-h', { turnHidden: true }) + plate('context', 'bt-b')
  ), { session: 's-b-turn' })));
  scenarios.push(section('b-aria', mainContent(mainFrame(
    plate('context', 'ba-a') + plate('context', 'ba-h', { ariaHidden: true }) + plate('context', 'ba-b')
  ), { session: 's-b-aria' })));
  scenarios.push(section('b-empty', mainContent(mainFrame(
    plate('context', 'be-a') + plate('context', 'be-e', { emptySeat: true }) + plate('context', 'be-b')
  ), { session: 's-b-empty' })));
  scenarios.push(section('b-user', mainContent(mainFrame(
    plate('context', 'bu-a') + userRow('bu-u') + plate('context', 'bu-b')
  ), { session: 's-b-user' })));
  scenarios.push(section('b-response', mainContent(mainFrame(
    plate('context', 'br-a') + responseRow('br-r') + plate('context', 'br-b')
  ), { session: 's-b-response' })));
  scenarios.push(section('b-question', mainContent(mainFrame(
    plate('context', 'bq-a') + questionRow('bq-q') + plate('context', 'bq-b')
  ), { session: 's-b-question' })));
  scenarios.push(section('b-running', mainContent(mainFrame(
    plate('context', 'bn-a') + runningRow('bn-run') + plate('context', 'bn-b')
  ), { session: 's-b-running' })));
  // Native group wrapper is a boundary; its own child flow merges like main.
  scenarios.push(section('b-group', mainContent(mainFrame(
    plate('context', 'bg-a', { title: '组外上' }) +
    group('gmid', plate('tool-call', 'bg-m1', { title: '组内工具 1' }) + plate('context', 'bg-m2', { title: '组内上下文 2' }) + plate('tool-call', 'bg-m3', { title: '组内工具 3' })) +
    plate('context', 'bg-b', { title: '组外下' })
  ), { session: 's-b-group' })));
  // Embedded conversation and composer subtree are isolated from the main flow.
  scenarios.push(section('boundary-isolation', mainContent(
    mainFrame(plate('context', 'iso-a', { title: '主流程 1' }) + plate('tool-call', 'iso-b', { title: '主流程 2' })) +
    embeddedDecoy() + composerDecoy(),
    { session: 's-isolation' }
  )));
  // Dynamic append/remove scenario starts with two rows.
  scenarios.push(section('dynamic', mainContent(mainFrame(
    plate('tool-call', 'dy-a', { title: '动态工具 1' }) + plate('context', 'dy-b', { title: '动态上下文 2' })
  ), { session: 's-dynamic' })));
  // Session switch / variant change scenario.
  scenarios.push(section('session', mainContent(mainFrame(
    plate('tool-call', 'ss-a', { title: '会话工具 1' }) + plate('context', 'ss-b', { title: '会话上下文 2' })
  ), { session: 'S1' })));
  // DOM rebuild scenario.
  scenarios.push(section('rebuild', mainContent(mainFrame(
    plate('tool-call', 'rb-a', { title: '重建工具 1' }) + plate('context', 'rb-b', { title: '重建上下文 2' })
  ), { session: 's-rebuild' })));
  // Locale reconnect scenario.
  scenarios.push(section('locale', mainContent(mainFrame(
    plate('context', 'lc-a', { title: '本地化上下文 1' }) + plate('tool-call', 'lc-b', { title: '本地化工具 2' })
  ), { session: 's-locale' })));
  // Real rc.4 ToolRow roots carrying every lifecycle state, mixed with a
  // neutral context row. Native row text/output must never leak into a summary.
  scenarios.push(section('tool-states', mainContent(mainFrame(
    toolPlate('ts-ok1', { state: 'ok', tool: 'read', summary: '读取配置 ARG-READ-771' }) +
    toolPlate('ts-run', { state: 'running', tool: 'bash', summary: '执行检查命令 ARG-RUN-772' }) +
    toolPlate('ts-err1', { state: 'error', tool: 'edit', summary: 'ENOENT-SECRET-ERROR-LINE 找不到目标文件', output: 'TOOL-OUTPUT-SECRET-7731' }) +
    toolPlate('ts-stop', { state: 'stopped', tool: 'bash', summary: '已中断的命令 ARG-STOP-774' }) +
    toolPlate('ts-prep', { state: 'preparing', tool: 'search', summary: '准备搜索 ARG-PREP-775' }) +
    toolPlate('ts-ok2', { state: 'ok', tool: 'read', summary: '读取结果 ARG-READ-776' }) +
    plate('context', 'ts-ctx', { title: '上下文注入' })
  ), { session: 's-tool-states' })));
  // Starts with one running tool row (lone rows never fold); the browser test
  // appends partners dynamically and flips only data-state attributes.
  scenarios.push(section('tool-dynamic', mainContent(mainFrame(
    toolPlate('td-a', { state: 'running', tool: 'bash', summary: '正在运行命令 ARG-DYN-A', output: 'DYN-OUTPUT-A' })
  ), { session: 's-tool-dynamic' })));
  // Code-tool ProgramCallRow root with a nested ok ToolRow sub-call.
  scenarios.push(section('tool-program', mainContent(mainFrame(
    programPlate('tp-code', { state: 'running', nestedState: 'ok' }) +
    toolPlate('tp-other', { state: 'ok', tool: 'read', summary: '读取配置 ARG-PROG-803' })
  ), { session: 's-tool-program' })));
  return scenarios.join('\n');
}

// Emulates the rc.4 React disclosure toggles for native rows and thinking rows.
export function pageRuntime() {
  function thinkBody(id, count) {
    var lines = [];
    for (var i = 0; i < count; i++) lines.push('推理正文第 ' + (i + 1) + ' 行：检查相邻行合并、展开恢复与滚动可读性 READABLE-' + id + '-' + (i + 1));
    return '<div class="VJlF5q_thinkBody" data-probe-thinkbody><div data-plugin="dshome-plugin" data-slot="conversation.chat.reasoning.body" style="display: contents"><div data-probe-readtext style="white-space:pre-wrap">' + lines.join('\n') + '</div></div></div>';
  }
  function toggleThink(root) {
    var expanded = root.hasAttribute('data-expanded');
    var disc = root.querySelector(':scope > [data-probe-disclosure="think"]');
    var row = disc.querySelector(':scope > [data-disclosure-header] > [data-disclosure-row]');
    if (expanded) {
      root.removeAttribute('data-expanded'); disc.removeAttribute('data-open'); row.setAttribute('aria-expanded', 'false');
      disc.querySelectorAll(':scope > [data-probe-thinkbody]').forEach(function (n) { n.remove(); });
    } else {
      root.setAttribute('data-expanded', 'true'); disc.setAttribute('data-open', 'true'); row.setAttribute('aria-expanded', 'true');
      disc.insertAdjacentHTML('beforeend', thinkBody(root.getAttribute('data-probe-id'), 36));
    }
  }
  function togglePlate(rootEl, row) {
    var open = rootEl.hasAttribute('data-open');
    if (open) {
      rootEl.removeAttribute('data-open'); row.setAttribute('aria-expanded', 'false');
      rootEl.querySelectorAll(':scope > [data-probe-platebody]').forEach(function (n) { n.remove(); });
      return;
    }
    rootEl.setAttribute('data-open', 'true'); row.setAttribute('aria-expanded', 'true');
    if (rootEl.classList.contains('iFrn8G_root')) {
      var lines = [];
      for (var i = 0; i < 16; i++) lines.push('上下文正文第 ' + (i + 1) + ' 行：可读的注入内容 CONTEXT-BODY-LINE-' + (i + 1));
      rootEl.insertAdjacentHTML('beforeend', '<div class="iFrn8G_body" data-probe-platebody data-context-injection-body><div style="white-space:pre-wrap">' + lines.join('\n') + '</div></div>');
    } else {
      var box = document.createElement('div');
      box.setAttribute('data-probe-platebody', '');
      box.setAttribute('data-probe-toolbody', '');
      box.style.cssText = 'box-sizing:border-box;min-height:96px;padding:4px 0 0 22px;overflow:hidden';
      box.textContent = rootEl.getAttribute('data-probe-body') || '工具输出正文：命令执行完成 TOOL-BODY-VISIBLE';
      rootEl.appendChild(box);
    }
  }
  function handle(row) {
    var think = row.closest('[data-probe-kind="think"]');
    if (think) { toggleThink(think); return; }
    var plateRoot = row.closest('[data-probe-disclosure="plate"]');
    if (plateRoot) togglePlate(plateRoot, row);
  }
  document.addEventListener('click', function (e) {
    var row = e.target.closest ? e.target.closest('[data-disclosure-row]') : null;
    if (row) handle(row);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var row = e.target.closest ? e.target.closest('[data-disclosure-row]') : null;
    if (!row) return;
    e.preventDefault();
    if (e.repeat) return;
    handle(row);
  });
}
