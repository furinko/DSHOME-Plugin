import { applyWhale } from '../data/host.mjs';

export const name = 'dshome-plugin';
export const inject = ['sessions', 'typert'];

// The data layer owns both callers and optional storage/tools subscriptions.
// Do not mount a second Typert contribution for the same namespace here.
export function apply(ctx) {
  return applyWhale(ctx);
}
