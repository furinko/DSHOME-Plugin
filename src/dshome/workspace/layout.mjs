// The only persisted workspace data. No paths, tabs, addresses or executable actions.
export const presets = Object.freeze({
  split: Object.freeze({ version: 1, side: 'left', width: 29, wrap: false }),
  review: Object.freeze({ version: 1, side: 'right', width: 34, wrap: true }),
  focus: Object.freeze({ version: 1, side: 'hidden', width: 29, wrap: true }),
});

export const layoutLimit = 1024;
export const minWidth = 22;
export const maxWidth = 45;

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
