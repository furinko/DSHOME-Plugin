import { createHash } from 'node:crypto';

// Stable across wire property order. Keep the existing receipt encoding.
function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).sort().filter(key => value[key] !== undefined);
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}
export function requestDigest(value) {
  return createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex');
}
