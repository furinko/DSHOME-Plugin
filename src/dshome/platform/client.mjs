import { fishPath } from '../theme/fish.mjs';
import { createCenter } from './center/index.mjs';
import { centerZh, centerEn } from './center/locale.mjs';
import { moduleZh, moduleEn } from './modules/index.mjs';
import { aiZh, aiEn } from './ai/client.mjs';

export const platformZh = { ...centerZh, ...moduleZh, ...aiZh,
  platformName: '鲸鱼工作台中心', platformCheck: '请先核对最新状态，不要重复提交。',
  platformLimit: '单次提交最多 1 MiB（UTF-8，章节含整本），总库最多 16 MiB。请先另存草稿，再拆分到不同模块。',
  platformFull: '保存将超过目录容量（16 MiB）。请另存草稿，并减少已保存内容。',
};
export const platformEn = { ...centerEn, ...moduleEn, ...aiEn,
  platformName: 'Whale workbench center', platformCheck: 'Check the latest state before submitting again.',
  platformLimit: 'Each save includes the entire module (all chapters): 1 MiB UTF-8 per command, 16 MiB per catalog. Keep a copy of the draft before splitting it across modules.',
  platformFull: 'Saving would exceed the 16 MiB catalog limit. Keep a separate copy of the draft and reduce the amount of stored data.',
};

export function registerPlatform(ctx, React, api) {
  const panel = 'dshome-whale-platform';
  const Center = createCenter(React);
  const Main = () => React.createElement(Center, { api });
  const Icon = ({ size }) => React.createElement('svg', {
    width: size, height: size, viewBox: '-1 -4 25 25', fill: 'currentColor', 'aria-hidden': true,
  }, React.createElement('path', { d: fishPath, fillRule: 'evenodd' }));
  // Never advertise a button before its corresponding main exists. Each
  // declaration may independently collapse and return while the plugin lives.
  return ctx.slots.inject('main', () => {
    const main = ctx.slots.register({ name: 'main', key: panel }, Main);
    try {
      const icon = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: panel, order: 35, label: () => api.t('platformName', '鲸鱼工作台中心'),
      }, Icon));
      return () => { icon(); main(); };
    } catch (error) { main(); throw error; }
  });
}
