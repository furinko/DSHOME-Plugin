import { css } from './styles.mjs'

export function createVisual(React) {
  const h = React.createElement

  // Studio header artwork from whale-native/icon.svg. The mode control uses
  // the same compact silhouette as the sidebar instead.
  function BrandMark({ size = 30 }) {
    const tide = `dh-studio-tide-${React.useId()}`
    const accent = 'var(--dsw-alias-brand-primary)', base = 'var(--dsw-alias-bg-base)'
    return h('svg', { width: size, height: size, viewBox: '3 2 30 30', fill: 'none',
      'aria-hidden': true, focusable: false },
    h('defs', null, h('linearGradient', { id: tide, x1: 15, y1: 11, x2: 19, y2: 26, gradientUnits: 'userSpaceOnUse' },
      h('stop', { stopColor: `color-mix(in srgb,${accent} 68%,${base})` }),
      h('stop', { offset: 1, stopColor: accent }))),
    h('path', { fill: `url(#${tide})`, d: 'M6 19c0-3.6 3-6.1 6.9-6.1 5.5 0 7.1 5.8 11.6 3.4-2.1-.9-3.2-2.8-3.1-5.1 2.3-.1 4 .7 5 2.4.6-1.8 2.1-3 4.1-3.3.5 2.9-.9 5.5-3.5 6.5C25.9 22.5 21.6 26 15.4 26 10 26 6 23.2 6 19Z' }),
    h('circle', { cx: 10.3, cy: 18.3, r: 1.15, fill: base }),
    h('path', { d: 'M12 10.5 10.3 9M14.5 10l1-2.3', stroke: accent, strokeWidth: 1.8, strokeLinecap: 'round' }))
  }

  // Reflow whole groups without moving, cloning or remounting their controls.
  function Header({ t, sceneTools, fileTools, children }) {
    return h('header', { className: 'dh-studio-head' },
      h('div', { className: 'dh-studio-context' },
        h('strong', { className: 'dh-studio-brand' }, h(BrandMark, { size: 26 }), t('Brand')),
        h('div', { className: 'dh-studio-picker', role: 'group', 'aria-label': t('Scenes') }, sceneTools)),
      h('div', { className: 'dh-studio-actions' },
        h('div', { className: 'dh-studio-files' }, fileTools),
        h('div', { className: 'dh-studio-tools', role: 'group', 'aria-label': t('StudioEntry') }, children)))
  }

  return { Header, css }
}
