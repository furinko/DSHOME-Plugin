import { css } from './style.mjs';

export const navigationZh = {
  railTitle: '鲸鱼工作台', railHome: '启动台', railExpand: '展开工作台列表', railFilter: '筛选工作台',
  railAll: '全部', railOpen: '已打开', railFavorite: '收藏', railSpaces: '工作空间', railBoards: '工作台',
  railEmpty: '还没有工作台', railNoOpen: '暂无打开的工作台', railNoFavorite: '还没有收藏',
};
export const navigationEn = {
  railTitle: 'Whale Workbench', railHome: 'Home', railExpand: 'Show board list', railFilter: 'Filter boards',
  railAll: 'All', railOpen: 'Open', railFavorite: 'Favorites', railSpaces: 'Spaces', railBoards: 'Boards',
  railEmpty: 'No boards yet', railNoOpen: 'No open boards', railNoFavorite: 'No favorites yet',
};

const paths = {
  home: 'M3 10 12 3l9 7v10h-6v-6H9v6H3z',
  list: 'M4 5h16M4 12h16M4 19h16',
  space: 'M3 6a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 10h18',
  board: 'M4 4h16v16H4zM4 9h16M10 9v11',
  star: 'M12 2.5 15 9l7 .8-5.2 4.8 1.4 7-6.2-3.5-6.2 3.5 1.4-7L2 9.8 9 9z',
};

export function createRail(React, ctx, api, navigation) {
  const h = React.createElement;
  const subscribe = fn => ctx.locale.subscribe(fn), read = () => ctx.locale.getSnapshot();
  const t = key => api.t('rail' + key, navigationZh['rail' + key]);
  const icon = name => h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: name === 'star' ? 'currentColor' : 'none',
    stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', strokeLinecap: 'round', 'aria-hidden': true },
  h('path', { d: paths[name] }));
  return function WhaleRail({ wide, expandSidebar, useSectionScroller }) {
    const { ready, disabled, items, home } = React.useSyncExternalStore(navigation.subscribe, navigation.getSnapshot);
    React.useSyncExternalStore(subscribe, read);
    const { bindScrollerRef } = useSectionScroller();
    const [filter, setFilter] = React.useState('All');
    const rows = items.filter(item => filter === 'All' || (filter === 'Open' ? item.open : item.favorite));
    const label = name => h('span', { className: 'whn-label', dir: 'auto' }, name);
    // A native disabled button drops keyboard focus during async opens. Keep
    // it focusable and guard the action here and again in the controller.
    // Only a pointer moving to another page hands focus to the editor.
    const follow = (current, action) => ({
      'aria-disabled': disabled, 'aria-current': current ? 'page' : undefined,
      onClick(event) {
        if (disabled) return;
        if (!current && event.detail > 0) event.currentTarget.blur();
        action();
      },
    });
    function row(item) {
      const sub = wide && item.subtitle ? item.subtitle : '';
      const title = [item.name, item.subtitle, item.open && t('Open'), item.favorite && t('Favorite')].filter(Boolean).join(' · ');
      return h('button', { type: 'button', className: sub ? 'whn-link whn-has-sub' : 'whn-link', key: item.id, title,
        'aria-label': title, ...follow(item.current, () => navigation.open(item.id)) },
      icon(item.space ? 'space' : 'board'),
      sub ? h('span', { className: 'whn-text' }, label(item.name), h('span', { className: 'whn-sub', dir: 'auto' }, sub)) : label(item.name),
      item.favorite && icon('star'),
      item.open && h('span', { className: 'whn-open', 'aria-hidden': true }));
    }
    function group(name, groupRows) {
      return groupRows.length > 0 && h('section', { 'aria-label': t(name) },
        h('h3', null, t(name), h('span', null, groupRows.length)), groupRows.map(row));
    }
    return h('nav', { className: wide ? 'whn-rail' : 'whn-rail whn-slim', 'aria-label': t('Title'), ref: bindScrollerRef },
      h('style', null, css),
      h('button', { type: 'button', className: 'whn-link', title: t('Home'), 'aria-label': t('Home'),
        ...follow(home, navigation.home) }, icon('home'), wide && label(t('Home'))),
      !wide ? h('button', { type: 'button', className: 'whn-link', title: t('Expand'), 'aria-label': t('Expand'),
        onClick: expandSidebar }, icon('list')) : ready && h(React.Fragment, null,
        h('div', { className: 'whn-filters', role: 'group', 'aria-label': t('Filter') },
          ['All', 'Open', 'Favorite'].map(key => h('button', { type: 'button', key,
            'aria-pressed': filter === key, onClick: () => setFilter(key) }, t(key)))),
        group('Spaces', rows.filter(item => item.space)), group('Boards', rows.filter(item => !item.space)),
        !rows.length && h('p', { role: 'status' }, t(filter === 'All' ? 'Empty' : 'No' + filter))));
  };
}
