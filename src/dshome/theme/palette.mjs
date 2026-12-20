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
  // r4 Paper Thumb + Ink Pip mode toggle: 17 paired --dshome-mode-* tokens.
  // Paired literals are the 8-bit sRGB results of the formulas recorded in
  // specs/dshome-toggle-r4-20261221/SPEC.md §5 and tokens.json. The ink pair
  // uses the same brand 52% + label-primary 48% formula as the DSHOME
  // wordmark colour in theme/index.mjs; nothing above this block changes.
  '--dshome-mode-field': pair('#E1E7F9', '#161D33'),
  '--dshome-mode-border': pair('#7082A6', '#667BA6'),
  '--dshome-mode-thumb': pair('#FFFFFF', '#232D50'),
  '--dshome-mode-ink': pair('#35489D', '#A1B2F8'),
  '--dshome-mode-on-ink': pair('#FFFFFF', '#131A29'),
  '--dshome-mode-hover-field': pair('#D7DDF3', '#1E263F'),
  '--dshome-mode-hover-border': pair('#5E71A3', '#788CBF'),
  '--dshome-mode-hover-thumb': pair('#F7F8FB', '#283257'),
  '--dshome-mode-active-field': pair('#C9D1EC', '#29324F'),
  '--dshome-mode-active-border': pair('#576AA2', '#7F92C8'),
  '--dshome-mode-active-thumb': pair('#EBEDF5', '#303A61'),
  '--dshome-mode-disabled-field': pair('#E9EDF4', '#131926'),
  '--dshome-mode-disabled-border': pair('#8F9CB3', '#455674'),
  '--dshome-mode-disabled-thumb': pair('#F7F8FB', '#1C2435'),
  '--dshome-mode-disabled-ink': pair('#52617F', '#8E9DB8'),
  '--dshome-mode-disabled-fg': pair('#687A9F', '#78869E'),
  '--dshome-mode-focus': pair('#35489D', '#A1B2F8'),
});
