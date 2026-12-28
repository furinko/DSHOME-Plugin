import { fishPath } from './fish.mjs';
import { tokens } from './palette.mjs';
import { brandCss } from './styles.mjs';

function branding({ React, t, version, Mode, onHome }) {
  const h = React.createElement;
  const badge = version ? `v${version}` : '';
  const captureHome = active => event => {
    if (!active || typeof onHome !== 'function') return;
    event.preventDefault?.();
    event.stopPropagation?.();
    onHome(event);
  };
  function Mark({ size = 24 }) {
    return h(Mode, null, active => h('span', {
      className: 'dh-home-mark', 'aria-hidden': active ? undefined : true,
      onClickCapture: captureHome(active), title: active ? t('whaleHomeTitle', '回到启动台') : undefined,
      style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, flex: 'none', verticalAlign: 'middle', cursor: active ? 'pointer' : undefined,
        color: 'var(--dsw-alias-brand-primary)' },
    }, h('svg', { width: size, height: size * 17.04 / 23.16, viewBox: '0 0 23.16 17.04',
      focusable: false, fill: 'currentColor' }, h('path', { d: fishPath }))));
  }
  function Name() {
    return h(Mode, null, active => h('span', {
      className: 'dh-home-signature', onClickCapture: captureHome(active),
      title: active ? t('whaleHomeTitle', '回到启动台') : undefined,
    },
      h('style', null, brandCss),
      h('span', { className: 'dh-home-word' }, active ? t('whaleStudioName', '鲸鱼工作台') : t('whaleBrand', 'DSHOME')),
      badge && h('span', { className: 'dh-home-version', title: badge }, badge.split(/[-+]/, 1)[0])));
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
