import { category, windowRows } from './model.mjs';

const seat = '[data-chat-flow-key][data-chat-flow-kind], [data-chat-group-key]';
const hidden = '[hidden],[inert],[aria-hidden="true"],[data-turn-process-hidden],[data-dshm-collapsed]:not([data-dshm-head])';

function measure(row) {
  if (!row.matches(seat) || row.matches(hidden)) return;
  const rect = row.getBoundingClientRect();
  if (rect.height && rect.width) return rect;
}

const px = n => Math.round(n * 100) / 100;
function shape(x, y, width, height) {
  const radius = Math.min(2, height / 2);
  const r = px(radius), dx = px(width - 2 * radius), dy = px(height - 2 * radius);
  return `M${px(x + radius)} ${px(y)}h${dx}q${r} 0 ${r} ${r}v${dy}q0 ${r} ${-r} ${r}` +
    `h${-dx}q${-r} 0 ${-r} ${-r}v${-dy}q0 ${-r} ${r} ${-r}Z`;
}

// Three local strips keep coordinates small on very long transcripts. The
// clip moves between pages without reading any rows on an ordinary scroll.
export function picture(rows, origin, { scale, strip, picture }, offset, width) {
  const start = Math.max(0, offset - strip);
  const end = Math.min(picture, start + 3 * strip);
  const paths = ['', '', ''], marks = [], observed = new Set();
  function draw(row, rect, clip = rect) {
    const from = Math.max(clip.top, rect.top), to = Math.min(clip.bottom, rect.bottom);
    const top = Math.max(start, (from - origin) * scale), bottom = Math.min(end, (to - origin) * scale);
    if (bottom <= top) return;
    const { chatFlowKind, chatGroupPart, chatTurn } = row.dataset;
    const label = row.hasAttribute('data-dshm-collapsed') ? 'mapActivity' : category(chatFlowKind, chatGroupPart);
    const lane = label === 'mapYou' ? 2 : label === 'mapAnswer' ? 1 : 0;
    const turn = Number(chatTurn);
    const w = Math.max(Math.min(10, width * .5), Math.min(width * .86, width * (lane === 2 ? .72 : .86) * (.62 + (to - from) / 2600)));
    const h = Math.max(1, bottom - top - 1);
    paths[lane] += shape(lane === 2 ? width - w - 3 : 3, top - start, w, h);
    marks.push({ top, bottom: top + h, label, turn: Number.isSafeInteger(turn) && turn > 0 ? turn : null });
    observed.add(row);
  }
  function measureWindow(items, top, bottom, visit) {
    const cache = new Map();
    windowRows(items, top, bottom, row => {
      if (!cache.has(row)) cache.set(row, measure(row));
      return cache.get(row);
    }, visit);
  }
  const page = { top: origin + start / scale, bottom: origin + end / scale };
  measureWindow(rows.children, page.top, page.bottom, (row, rect) => {
    if (!row.hasAttribute('data-chat-group-key') || row.hasAttribute('data-chat-paging-anchor')) {
      return draw(row, rect);
    }
    // An open group owns a second scrollport. Its hidden continuation must
    // never paint over the next message. Descendant conversations stay out.
    const body = row.querySelector(':scope > [data-step-process-body]');
    const members = body?.querySelector(':scope > [data-step-process-content]');
    if (!members || body.matches(hidden) || members.matches(hidden)) return;
    const clip = body.getBoundingClientRect();
    const from = Math.max(clip.top, page.top), to = Math.min(clip.bottom, page.bottom);
    if (to > from) {
      observed.add(body);
      measureWindow(members.children, from, to, (child, box) => draw(child, box, clip));
    }
  });
  return { start, end, paths, marks, observed };
}
