// The only persisted workspace data. No paths, tabs, addresses or executable actions.
export const presets = Object.freeze({
  split: Object.freeze({ version: 1, side: 'left', width: 29, wrap: false }),
  review: Object.freeze({ version: 1, side: 'right', width: 34, wrap: true }),
  focus: Object.freeze({ version: 1, side: 'hidden', width: 29, wrap: true }),
});

export const layoutLimit = 1024;
export const minWidth = 22;
export const maxWidth = 45;
export const paneMinWidth = 204;
export const splitBreakpoint = 620;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const percent = value => Math.round(value * 100) / 100;

// Only the integer preference is stored. The effective percentage is derived
// for the current split: below the 204px readability floor several configured
// values share the same smallest usable width, so the control must report that
// width rather than a percentage that the layout cannot honour.
export function widthRange(containerWidth = 0) {
  const total = Number(containerWidth);
  if (!(Number.isFinite(total) && total > splitBreakpoint)) return Object.freeze({ min: minWidth, max: maxWidth });
  // Round the floor up to 0.01% so the rendered width never drops below 204px.
  const floor = Math.ceil((paneMinWidth * 10000) / total - 1e-9) / 100;
  return Object.freeze({ min: clamp(floor, minWidth, maxWidth), max: maxWidth });
}

export function effectiveWidth(configured, containerWidth = 0, fitted = null) {
  const range = widthRange(containerWidth);
  const preferred = Number.isFinite(fitted) ? fitted : Number.isFinite(configured) ? configured : minWidth;
  return percent(clamp(preferred, range.min, range.max));
}

export function formatPercent(value) {
  return String(percent(value));
}

export function widthView(layout, { tree = false, selected = null, stageWidth = 0, fitted = null } = {}) {
  const split = !!(tree && selected !== null && selected !== undefined && selected !== '' && stageWidth > splitBreakpoint &&
    (layout.side === 'left' || layout.side === 'right'));
  const container = split ? stageWidth : 0;
  const range = widthRange(container);
  return Object.freeze({
    split, min: range.min, max: range.max,
    value: effectiveWidth(layout.width, container, split ? fitted : null),
  });
}

// A preset button may read pressed only while the whole effective state is
// that preset. A pointer drag or slider step can leave a fractional fit that
// rounds to the preset's integer width (28.6% stored as 29); that state is not
// the preset. Pressed therefore needs matching side, wrap and configured
// width plus either no fitted width or a fit that equals the preset integer
// exactly. Clicking a preset resets the exact integer config and clears fit.
export function presetPressed(preset, layout, fitted = null) {
  if (!preset || !layout) return false;
  if (layout.side !== preset.side || layout.wrap !== preset.wrap || layout.width !== preset.width) return false;
  return !(Number.isFinite(fitted) && fitted !== preset.width);
}

function validate(value) {
  if (!value || Array.isArray(value) || Object.keys(value).length !== 4 ||
      value.version !== 1 || !['left', 'right', 'hidden'].includes(value.side) ||
      !Number.isInteger(value.width) || value.width < minWidth || value.width > maxWidth ||
      typeof value.wrap !== 'boolean') throw Error('INVALID_LAYOUT');
  return Object.freeze({ version: 1, side: value.side, width: value.width, wrap: value.wrap });
}

export function encodeLayout(layout) {
  return JSON.stringify(validate(layout), null, 2);
}

export function decodeLayout(raw) {
  if (typeof raw !== 'string' || raw.length > layoutLimit) throw Error('INVALID_LAYOUT');
  return validate(JSON.parse(raw.replace(/^\uFEFF/, '')));
}

export function layoutStore(sessionId, storage = () => globalThis.localStorage) {
  const key = `dshome-plugin.workspace.layout.v1:${sessionId}`;
  return {
    load() {
      const raw = storage().getItem(key);
      return raw === null ? null : decodeLayout(raw);
    },
    save(layout) {
      const target = storage(), raw = encodeLayout(layout);
      target.setItem(key, raw);
      if (target.getItem(key) !== raw) throw Error('LAYOUT_NOT_SAVED');
    },
  };
}
