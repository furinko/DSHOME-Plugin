import { applyWhale } from '../data/host.mjs';
import { applyWorkspace } from '../adapters/host.mjs';
import { applyPlatform } from '../platform/host.mjs';

export const name = 'dshome-plugin';
export const inject = ['typert'];

// The data layer owns both callers and optional storage/tools subscriptions.
// Do not mount a second Typert contribution for the same namespace here.
export function apply(ctx) {
  applyPlatform(ctx);
  ctx.inject(['sessions'], child => {
    applyWorkspace(child);
    return applyWhale(child);
  });
}
