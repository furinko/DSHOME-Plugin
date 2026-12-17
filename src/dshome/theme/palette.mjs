// Original DSHOME (0.4.0-preview.1 and workbench-next) theme, not a new
// registry theme. rc.3 composes the appropriate half above the current theme.
const pair = (light, dark) => Object.freeze({ light, dark });
const blue = pair('#4D6BFE', '#6B84FF');
const paper = pair('#ffffff', '#131a29');
const chip = pair('#eef3ff', '#1c2740');

export const tokens = Object.freeze({
  '--dsw-alias-brand-primary': blue,
  '--dsw-alias-state-business-primary': blue,
  '--dsw-alias-button-primary-fill': pair(blue.light, blue.light),
  '--dsw-alias-button-primary-hover': pair('#3E5BF0', '#5B7BFF'),
  '--dsw-alias-bg-base': pair('#fbfcff', '#0f1420'),
  '--dsw-alias-bg-layer-1': paper,
  '--dsw-alias-bg-layer-2': pair('#ffffff', '#172032'),
  '--dsw-alias-bg-overlay': pair('#ffffff', '#1a2338'),
  '--dsw-alias-bg-module-platform': paper,
  '--dsw-alias-markdown-code-block': pair('#f5f8ff', '#101827'),
  '--dsw-alias-markdown-code-block-banner': pair('#edf2fe', '#162034'),
  '--dsw-alias-markdown-inline-code': chip,
  '--dsw-alias-markdown-tag': chip,
  '--dsw-alias-markdown-code-segment-unselected': chip,
  '--dsw-specific-sidebar-fill': pair('#eef2f9', '#0c111c'),
  '--dsw-alias-border-l1': pair('#e3e9f3', '#1e2a44'),
  '--dsw-alias-border-l2': pair('#d3dcea', '#2a3a5c'),
  '--dshome-minimap-bar-quiet': pair('#8b96a8', '#5b687a'),
  '--dsw-alias-label-primary': pair('#1a2233', '#dbe4f0'),
  '--dsw-alias-label-secondary': pair('#4a5a78', '#c3d0e4'),
  '--dsw-alias-label-tertiary': pair('#6b7a99', '#8fa3c0'),
  '--dsw-alias-interactive-bg-hover': pair('rgba(77,107,254,0.08)', 'rgba(107,132,255,0.10)'),
});
