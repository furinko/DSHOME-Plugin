import { fishPath } from './fish.mjs';
import { tokens } from './palette.mjs';
import { brandCss } from './styles.mjs';

function branding({ React, t, version, Mode }) {
  const h = React.createElement;
  const badge = version ? `v${version}` : '';
  function Mark({ size = 24 }) {
    return h('span', {
      className: 'dh-home-mark', 'aria-hidden': true,
      style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, flex: 'none', verticalAlign: 'middle',
        color: 'color-mix(in srgb,var(--dsw-alias-brand-primary) 86%,var(--dsw-alias-label-primary))' },
    }, h('svg', { width: size, height: size * 17.04 / 23.16, viewBox: '0 0 23.16 17.04',
      focusable: false, fill: 'currentColor' }, h('path', { d: fishPath })));
  }
  function Name() {
    return h(Mode, null, active => {
      const studio = t('whaleStudioName', '鲸鱼工作台');
      return h('span', { className: 'dh-home-signature' },
        h('style', null, brandCss),
        h('span', { className: 'dh-home-word' },
          h('span', { className: 'dh-home-face', 'aria-hidden': active }, t('whaleBrand', 'DSHOME')),
          h('span', { className: 'dh-home-face', 'aria-hidden': !active, 'data-compact': studio.length > 6 }, studio)),
        badge && h('span', { className: 'dh-home-version', title: badge }, badge.split(/[-+]/, 1)[0]),
        h('span', { className: 'dh-home-anchor', 'aria-hidden': true }));
    });
  }
  return { Mark, Name };
}

// Always give the theme layer back, even if a slot owner fails to release.
function cleanup(releases) {
  return () => {
    const errors = [];
    for (const release of releases.splice(0).reverse()) {
      try { release(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'DSHOME: theme disposal failed');
  };
}

// Official sidebar marks have priority 0; single cells render the lowest rank.
// Never bid again if another theme already uses -1. Withdraw the sidebar pair
// together (including when either declaration collapses) to avoid a mixed logo.
function registerBrand(slots, entries) {
  const releases = [], dispose = cleanup(releases);
  try {
    for (const [name, component] of entries) {
      releases.push(slots.register({ name, priority: -1 }, component));
    }
  } catch (error) {
    dispose();
    if (!/already has a registration at priority/.test(error?.message)) throw error;
    console.warn('DSHOME: leaving existing brand in place', error.message);
  }
  return dispose;
}

/** Call inside the Client's apply effect and yield the returned disposer. */
export function installTheme(ctx, options) {
  const { Mark, Name } = branding(options);
  const { slots } = ctx;
  const mark = 'sidebar.brand.mark', name = 'sidebar.brand.name', hero = 'conversation.hero.brand.mark';
  const releases = [], dispose = cleanup(releases);
  try {
    releases.push(ctx.theme.overrideTokens('dshome-plugin', tokens));
    releases.push(slots.inject(mark, () => slots.inject(name, () =>
      registerBrand(slots, [[mark, Mark], [name, Name]]))));
    releases.push(slots.inject(hero, () => registerBrand(slots, [[hero, Mark]])));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
