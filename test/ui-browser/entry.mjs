// Browser-side entry of the isolated UI consistency audit. Built by run.mjs
// with esbuild from the same source tree that is under test.
export { createStudio } from '../../src/dshome/platform/studio/client/index.mjs';
export { studioZh, studioEn } from '../../src/dshome/platform/studio/client/locale.mjs';
export { createStudioViews } from '../../src/dshome/platform/studio/views/index.mjs';
export { createCenter } from '../../src/dshome/platform/center/index.mjs';
export { centerSession } from '../../src/dshome/platform/center/session.mjs';
export { centerZh, centerEn } from '../../src/dshome/platform/center/locale.mjs';
export { applyCommand, emptyState } from '../../src/dshome/platform/core/index.mjs';
export { templates } from '../../src/dshome/platform/apps/index.mjs';
export { tokens } from '../../src/dshome/platform/theme/palette.mjs';
export * as fixture from './fixture.mjs';
