import { css } from './styles.mjs'

export function createVisual(React) {
  const h = React.createElement

  // Reflow whole groups without moving, cloning or remounting their controls.
  function Header({ t, sceneTools, paneTools, fileTools, children }) {
    return h('header', { className: 'dh-studio-head' },
      h('div', { className: 'dh-studio-context' },
        h('div', { className: 'dh-studio-picker', role: 'group', 'aria-label': t('Scenes') }, sceneTools),
        paneTools),
      h('div', { className: 'dh-studio-actions' },
        h('div', { className: 'dh-studio-files' }, fileTools),
        h('div', { className: 'dh-studio-tools', role: 'group', 'aria-label': t('StudioEntry') }, children)))
  }

  return { Header, css }
}
