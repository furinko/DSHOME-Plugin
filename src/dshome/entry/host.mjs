import { applyPlatform } from '../platform/host.mjs';
import { createStudioHost } from '../platform/studio/host/index.mjs';

export const name = 'dshome-plugin';
export const inject = ['typert'];

// One Typert service owns the platform catalog, Studio host and AI jobs.
export function apply(ctx) {
  applyPlatform(ctx, createStudioHost);
}
