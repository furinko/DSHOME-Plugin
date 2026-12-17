import { applyWhale } from '../data/host.mjs';
import { applyWorkspace } from '../adapters/host.mjs';

export const name = 'dshome-plugin';
export const inject = ['sessions', 'typert'];

// The data layer owns both callers and optional storage/tools subscriptions.
// Do not mount a second Typert contribution for the same namespace here.
export function apply(ctx) {
  applyWorkspace(ctx);
  return applyWhale(ctx);
}
