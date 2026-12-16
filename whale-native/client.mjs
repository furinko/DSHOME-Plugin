import { installWhale } from '../src/whale/client.mjs';

export const inject = ['slots'];

export function apply(ctx) {
  const whale = installWhale(ctx);
  ctx.effect(() => () => whale.dispose());
}
