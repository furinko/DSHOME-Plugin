import { fishPath } from '../theme/fish.mjs';

let uidSeq = 0;

function polar(cx, cy, rx, ry, rot, deg) {
  const r = deg * Math.PI / 180, k = rot * Math.PI / 180;
  const x = rx * Math.cos(r), y = ry * Math.sin(r);
  return [cx + x * Math.cos(k) - y * Math.sin(k), cy + x * Math.sin(k) + y * Math.cos(k)];
}
function arcPath(cx, cy, rx, ry, rot, a0, a1) {
  const [x0, y0] = polar(cx, cy, rx, ry, rot, a0);
  const [x1, y1] = polar(cx, cy, rx, ry, rot, a1);
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  const sweep = a1 > a0 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${rx} ${ry} ${rot} ${large} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function parseRgb(str) {
  const s = String(str || '').trim();
  const lin = c => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map(c => c + c).join('');
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return null;
    if (hex.length === 8 && parseInt(hex.slice(6, 8), 16) < 26) return null;
    const r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i.exec(s);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) < 0.1) return null;
  const r = Number(m[1]) / 255, g = Number(m[2]) / 255, b = Number(m[3]) / 255;
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export function isDarkSurface(doc) {
  const win = doc?.defaultView;
  try {
    const rootStyle = win.getComputedStyle(doc.documentElement);
    const token = rootStyle.getPropertyValue('--dsw-alias-bg-base') || rootStyle.getPropertyValue('--dsw-alias-bg-layer-1');
    const lum = parseRgb(token.trim());
    if (lum !== null) return lum < 0.4;
  } catch {}
  try {
    const lum = parseRgb(win.getComputedStyle(doc.body || doc.documentElement).backgroundColor);
    if (lum !== null) return lum < 0.4;
  } catch {}
  try {
    const el = doc.documentElement;
    const marker = `${el.getAttribute('data-theme') || ''} ${el.getAttribute('data-color-mode') || ''} ${el.className || ''}`;
    if (/\bdark\b/i.test(marker)) return true;
    if (/\blight\b/i.test(marker)) return false;
    return !!win.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  } catch { return false; }
}
function prefersReduced(doc) {
  try { return !!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; }
}

function emblemSvg(theme, u, sizeClass) {
  const fishGrad = `dhm-fg-${u}`, rayGrad = `dhm-rg-${u}`, haloGrad = `dhm-hg-${u}`;
  const glowA = theme === 'dark' ? '#7CD4FD' : '#38B6F1';
  const glowB = theme === 'dark' ? '#7C93FF' : '#4865CE';
  const stops = theme === 'dark'
    ? `<stop offset="0" stop-color="#9BE0FF"/><stop offset=".5" stop-color="#52C4F0"/><stop offset="1" stop-color="#7C93FF"/>`
    : `<stop offset="0" stop-color="#43C2F5"/><stop offset=".5" stop-color="#3B82F6"/><stop offset="1" stop-color="#5B54D6"/>`;
  const backArc = arcPath(160, 104, 136, 45, -18, 180, 360);
  const frontArc = arcPath(160, 104, 136, 45, -18, 0, 180);
  return `<svg class="dhm-emblem-svg ${sizeClass || ''}" viewBox="0 0 320 208" aria-hidden="true">
    <defs>
      <linearGradient id="${fishGrad}" x1="0" y1="0" x2="1" y2="1">${stops}</linearGradient>
      <linearGradient id="${rayGrad}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${glowA}" stop-opacity=".1"/>
        <stop offset=".3" stop-color="${glowA}" stop-opacity=".95"/>
        <stop offset=".7" stop-color="${glowB}" stop-opacity=".95"/>
        <stop offset="1" stop-color="${glowB}" stop-opacity=".15"/>
      </linearGradient>
      <radialGradient id="${haloGrad}" cx=".5" cy=".5" r=".5">
        <stop offset="0" stop-color="${glowA}" stop-opacity=".34"/>
        <stop offset=".5" stop-color="${glowB}" stop-opacity=".13"/>
        <stop offset="1" stop-color="${glowB}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <circle class="dhm-svg-halo" cx="160" cy="104" r="136" fill="url(#${haloGrad})"/>
    <path class="dhm-orbit-back" d="${backArc}" fill="none" stroke="url(#${rayGrad})" stroke-width="1.5" stroke-linecap="round"/>
    <g transform="translate(160 104) scale(5.5) translate(-11.5 -8.55)">
      <path class="dhm-fish" d="${fishPath}" fill="url(#${fishGrad})" fill-rule="evenodd"/>
    </g>
    <path class="dhm-orbit-front" d="${frontArc}" fill="none" stroke="url(#${rayGrad})" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`;
}

function ringMarkup() {
  return '<span class="dhm-sonar s1"></span><span class="dhm-sonar s2"></span>';
}

function motesMarkup(direction) {
  const dots = direction === 'toDesk'
    ? [[-132, -96, 3.5, 0], [-68, -146, 4, 30], [92, -132, 3.5, 18], [156, -64, 4.5, 50], [-164, 28, 3, 65], [140, 88, 4, 40], [-96, 118, 3, 85], [38, -158, 3, 22], [-36, -116, 3.5, 100], [176, 18, 2.5, 95], [-176, -46, 2.5, 115]]
    : [[-142, 84, 4, 0], [-78, 134, 3.5, 28], [104, 128, 4.5, 18], [162, 52, 3.5, 55], [-156, -44, 3.5, 70], [146, -86, 4, 38], [-58, -126, 3, 90], [48, 144, 3, 48], [-178, 12, 2.5, 105], [180, -14, 3, 82]];
  const sparks = direction === 'toDesk'
    ? [[-108, -122, 13, 55], [124, -104, 15, 75], [-142, 64, 11, 95], [108, 118, 12, 40], [12, -158, 12, 85]]
    : [[-118, 110, 13, 50], [134, 96, 15, 72], [-152, -62, 11, 92], [122, -112, 12, 36], [-8, 146, 11, 88]];
  return `<div class="dhm-motes" aria-hidden="true">${dots.map(([x, y, s, d]) =>
    `<i style="--mx:${x}px;--my:${y}px;--ms:${s}px;--md:${d}ms"></i>`).join('')}${sparks.map(([x, y, s, d]) =>
    `<b class="dhm-spark" style="--mx:${x}px;--my:${y}px;--ms:${s}px;--md:${d}ms"></b>`).join('')}</div>`;
}

function ribbonSvg(u, theme) {
  const r0 = theme === 'dark' ? '#7CD4FD' : '#2FA8EC';
  const r1 = theme === 'dark' ? '#6E93FF' : '#3B6CFF';
  const r2 = theme === 'dark' ? '#9C86FF' : '#6455E8';
  return `<svg class="dhm-ribbons" viewBox="0 0 1440 800" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <filter id="dhm-soft1-${u}" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="15"/></filter>
      <filter id="dhm-soft2-${u}" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="22"/></filter>
      <linearGradient id="dhm-b1-${u}" x1="0" y1="0" x2="1" y2=".15">
        <stop offset="0" stop-color="${r0}" stop-opacity="0"/>
        <stop offset=".24" stop-color="${r0}" stop-opacity=".62"/>
        <stop offset=".58" stop-color="${r1}" stop-opacity=".7"/>
        <stop offset="1" stop-color="${r2}" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="dhm-b2-${u}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${r1}" stop-opacity="0"/>
        <stop offset=".45" stop-color="${r0}" stop-opacity=".45"/>
        <stop offset="1" stop-color="${r2}" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="dhm-ray-${u}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${r0}" stop-opacity="0"/>
        <stop offset=".32" stop-color="${r0}" stop-opacity=".95"/>
        <stop offset=".68" stop-color="${r1}" stop-opacity="1"/>
        <stop offset="1" stop-color="${r2}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path class="dhm-band band-1" filter="url(#dhm-soft2-${u})" fill="url(#dhm-b1-${u})" d="M-240 570 C 160 370, 470 690, 850 470 C 1160 290, 1390 350, 1700 180 L 1700 390 C 1390 565, 1150 505, 860 650 C 470 860, 150 565, -240 760 Z"/>
    <path class="dhm-band band-2" filter="url(#dhm-soft1-${u})" fill="url(#dhm-b2-${u})" d="M-240 455 C 200 305, 520 585, 910 405 C 1210 265, 1430 295, 1700 145 L 1700 235 C 1430 380, 1210 350, 910 485 C 520 660, 200 395, -240 540 Z"/>
    <g fill="none" stroke="url(#dhm-ray-${u})" stroke-linecap="round">
      <path class="dhm-ray r1" vector-effect="non-scaling-stroke" stroke-width="2.4" d="M-180 605 C 170 400, 475 700, 845 488 C 1145 315, 1380 375, 1680 198"/>
      <path class="dhm-ray r2" vector-effect="non-scaling-stroke" stroke-width="1.6" d="M-180 548 C 190 352, 485 638, 860 434 C 1160 272, 1390 326, 1680 166"/>
      <path class="dhm-ray r3" vector-effect="non-scaling-stroke" stroke-width="1.2" d="M-180 666 C 150 464, 465 760, 830 546 C 1130 374, 1370 426, 1680 258"/>
    </g>
  </svg>`;
}

export const motionCss = `
.dhm-stage{position:fixed;overflow:hidden;pointer-events:none;contain:layout style paint;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.dhm-stage[data-mtheme="light"]{--dhm-ink:#1f3d7a;--dhm-veil0:rgba(248,251,255,1);--dhm-veil1:rgba(233,243,255,1);--dhm-veil2:rgba(214,232,255,1);--dhm-ring:rgba(59,108,255,.45);--dhm-dot:#3b7bff;--dhm-star:#4d8dff}
.dhm-stage[data-mtheme="dark"]{--dhm-ink:#dcecff;--dhm-veil0:rgba(26,54,114,1);--dhm-veil1:rgba(14,30,66,1);--dhm-veil2:rgba(7,15,34,1);--dhm-ring:rgba(124,212,253,.45);--dhm-dot:#7cd4fd;--dhm-star:#9be0ff}
.dhm-veil{position:absolute;inset:0;background:radial-gradient(circle at 50% 46%,var(--dhm-veil0) 0%,var(--dhm-veil1) 46%,var(--dhm-veil2) 100%);animation:dhmVeil 680ms cubic-bezier(.36,0,.2,1) both;will-change:opacity,transform}
.dhm-ribbons{position:absolute;left:-10%;top:-12%;width:120%;height:124%;overflow:visible;animation:dhmRibbonsFlow 680ms cubic-bezier(.22,.7,.24,1) both;will-change:transform,opacity}
.dhm-band{opacity:0;animation:dhmBandFade 680ms ease both}
.dhm-band.band-2{animation-delay:45ms}
.dhm-ray{stroke-dasharray:1950;stroke-dashoffset:1950;opacity:0;animation:dhmRaySweep 660ms cubic-bezier(.3,.1,.2,1) both}
.dhm-ray.r2{animation-delay:50ms}.dhm-ray.r3{animation-delay:95ms}
.dhm-emblem-box{position:absolute;left:50%;top:47%;width:min(430px,62%);aspect-ratio:320/208;margin:0;transform:translate(-50%,-50%);animation:dhmEmblemLife 680ms cubic-bezier(.22,.75,.25,1) both}
.dhm-emblem-svg{width:100%;height:100%;overflow:visible;display:block}
.dhm-sonar{position:absolute;left:50%;top:50%;width:172px;height:172px;margin:-86px 0 0 -86px;border-radius:50%;border:1.5px solid var(--dhm-ring);box-sizing:border-box;animation:dhmSonar 640ms cubic-bezier(.16,.7,.3,1) both;pointer-events:none}
.dhm-sonar.s2{animation-delay:90ms;border-width:1.2px}
.dhm-svg-halo{transform-box:fill-box;transform-origin:center;animation:dhmHaloIn 460ms ease-out both}
.dhm-fish{transform-box:fill-box;transform-origin:center;animation:dhmFish 680ms cubic-bezier(.18,.8,.24,1) both;will-change:transform,opacity}
.dhm-orbit-back{stroke-dasharray:340;stroke-dashoffset:340;opacity:.55;animation:dhmBackDraw 440ms cubic-bezier(.22,.75,.25,1) both}
.dhm-orbit-front{stroke-dasharray:340;stroke-dashoffset:340;animation:dhmFrontDraw 440ms cubic-bezier(.22,.75,.25,1) 65ms both}
.dhm-motes{position:absolute;left:50%;top:50%;width:0;height:0}
.dhm-motes i,.dhm-motes b{position:absolute;left:0;top:0;width:var(--ms);height:var(--ms);margin-left:calc(var(--ms)/-2);margin-top:calc(var(--ms)/-2);background:var(--dhm-dot);opacity:0;animation:dhmMote 640ms cubic-bezier(.16,.7,.3,1) var(--md) both}
.dhm-motes i{border-radius:50%;box-shadow:0 0 8px var(--dhm-dot)}
.dhm-motes b.dhm-spark{background:var(--dhm-star);clip-path:polygon(50% 0,61% 39%,100% 50%,61% 61%,50% 100%,39% 61%,0 50%,39% 39%)}
.dhm-stage[data-direction="toDesk"]{--by0:38px;--by1:-46px;--fy0:30px;--fy1:-26px;--fr0:-8deg}
.dhm-stage[data-direction="toChat"]{--by0:-34px;--by1:42px;--fy0:-24px;--fy1:20px;--fr0:6deg}

.dhm-splash{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;cursor:pointer;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;transition:opacity 540ms cubic-bezier(.4,0,.2,1)}
.dhm-splash[data-mtheme="light"]{--dhm-ink:#1d3c78;--dhm-sub:rgba(38,74,138,.56);--dhm-ring:rgba(59,108,255,.38);--dhm-dot:#3b7bff;--dhm-star:#4d8dff;background:radial-gradient(circle at 50% 44%,#ffffff 0%,#f3f8ff 42%,#dfeeff 100%);color:var(--dhm-ink)}
.dhm-splash[data-mtheme="dark"]{--dhm-ink:#e3f0ff;--dhm-sub:rgba(180,212,255,.52);--dhm-ring:rgba(124,212,253,.36);--dhm-dot:#7cd4fd;--dhm-star:#9be0ff;background:radial-gradient(circle at 50% 44%,#183571 0%,#0d2049 46%,#060f24 100%);color:var(--dhm-ink)}
.dhm-splash-ripples{position:absolute;left:50%;top:46%;width:900px;height:900px;transform:translate(-50%,-50%);border-radius:50%;pointer-events:none;background:repeating-radial-gradient(circle at 50% 50%,transparent 0 62px,var(--dhm-ring) 62px 63px,transparent 63px 96px);opacity:.45;mask-image:radial-gradient(circle,black 0%,transparent 62%);-webkit-mask-image:radial-gradient(circle,black 0%,transparent 62%);animation:dhmRippleBg 1400ms ease-out both}
.dhm-splash-inner{position:relative;width:400px;height:380px;display:flex;flex-direction:column;align-items:center;justify-content:center;transition:transform 540ms cubic-bezier(.4,0,.2,1),opacity 480ms ease}
.dhm-splash-stage{position:relative;width:380px;height:246px;display:grid;place-items:center}
.dhm-splash-stage .dhm-emblem-svg{position:absolute;width:380px;height:247px;left:0;top:-1px}
.dhm-splash-ring{position:absolute;left:50%;top:50%;width:296px;height:296px;margin:-148px 0 0 -148px;transform-box:fill-box;transform-origin:center;animation:dhmSpin 18s linear infinite}
.dhm-splash-ring-in{transform-box:fill-box;transform-origin:center;animation:dhmFadeIn 900ms ease 60ms both}
.dhm-splash .dhm-svg-halo{animation:dhmHaloIn 950ms ease both,dhmBreathe 2.8s ease-in-out 950ms infinite}
.dhm-splash .dhm-fish{animation:dhmSplashFish 880ms cubic-bezier(.16,1,.3,1) 60ms both,dhmFloat 3.2s ease-in-out 960ms infinite}
.dhm-splash .dhm-orbit-back{stroke-dasharray:340;stroke-dashoffset:340;animation:dhmBackStay 760ms cubic-bezier(.2,.75,.25,1) 120ms both}
.dhm-splash .dhm-orbit-front{stroke-dasharray:340;stroke-dashoffset:340;animation:dhmFrontStay 820ms cubic-bezier(.2,.75,.25,1) 310ms both}
.dhm-splash .dhm-sonar{width:168px;height:168px;margin:-84px 0 0 -84px;border-color:var(--dhm-ring);animation:dhmSplashSonar 1.3s cubic-bezier(.16,.7,.3,1) 220ms both}
.dhm-splash .dhm-motes i,.dhm-splash .dhm-motes b{animation:dhmMote 1050ms cubic-bezier(.16,.7,.3,1) calc(330ms + var(--md)) both}
.dhm-splash-title{margin:14px 0 0;font-size:23px;font-weight:680;line-height:1.3;text-align:center;letter-spacing:.24em;padding-left:.24em;background:linear-gradient(92deg,#2357b8,#3b6cff 48%,#279fd6);-webkit-background-clip:text;background-clip:text;color:transparent;animation:dhmTitleIn 920ms cubic-bezier(.16,1,.3,1) 240ms both}
.dhm-splash[data-mtheme="dark"] .dhm-splash-title{background:linear-gradient(92deg,#c2e8ff,#82b2ff 50%,#6fd8ff);-webkit-background-clip:text;background-clip:text}
.dhm-splash-sub{margin-top:11px;font-size:11px;font-weight:500;letter-spacing:.32em;padding-left:.32em;color:var(--dhm-sub);animation:dhmFadeIn 860ms ease 400ms both}
.dhm-splash-bar{position:relative;margin-top:28px;width:132px;height:2.5px;border-radius:3px;overflow:hidden;background:var(--dhm-ring);animation:dhmFadeIn 600ms ease 460ms both}
.dhm-splash-bar::after{content:"";position:absolute;top:0;left:0;width:46%;height:100%;border-radius:3px;background:linear-gradient(90deg,transparent,#38bdf8,#3b6cff);box-shadow:0 0 8px rgba(59,108,255,.45);animation:dhmBarSlide 1.1s ease-in-out infinite}
.dhm-splash-leaving{opacity:0;pointer-events:none}
.dhm-splash-leaving .dhm-splash-inner{transform:translateY(-22px) scale(1.05);opacity:0}
.dhm-splash-leaving .dhm-splash-bar::after{animation-play-state:paused}

@keyframes dhmVeil{0%{opacity:1}38%{opacity:1}74%{opacity:.5}100%{opacity:0}}
@keyframes dhmEmblemLife{0%{opacity:1}58%{opacity:1}100%{opacity:0}}
@keyframes dhmRibbonsFlow{0%{transform:translate3d(0,var(--by0),0) scale(1.02);opacity:.35}28%{opacity:1}72%{opacity:.85}100%{transform:translate3d(0,var(--by1),0) scale(1.08);opacity:0}}
@keyframes dhmBandFade{0%{opacity:0}16%{opacity:1}64%{opacity:.9}100%{opacity:0}}
@keyframes dhmRaySweep{0%{stroke-dashoffset:1950;opacity:0}10%{opacity:1}78%{opacity:.95}100%{stroke-dashoffset:-1950;opacity:0}}
@keyframes dhmSonar{0%{transform:scale(.42);opacity:0}12%{opacity:1}100%{transform:scale(2.6);opacity:0}}
@keyframes dhmFish{0%{transform:translate3d(0,var(--fy0),0) scale(.8) rotate(var(--fr0));opacity:0}14%{opacity:1}33%{transform:translate3d(0,0,0) scale(1) rotate(0deg);opacity:1}58%{transform:translate3d(0,-4px,0) scale(1.01) rotate(0deg);opacity:1}100%{transform:translate3d(0,var(--fy1),0) scale(1.07);opacity:0}}
@keyframes dhmBackDraw{0%{stroke-dashoffset:340;opacity:0}10%{opacity:.55}100%{stroke-dashoffset:0;opacity:.55}}
@keyframes dhmFrontDraw{0%{stroke-dashoffset:340;opacity:0}10%{opacity:1}100%{stroke-dashoffset:0;opacity:1}}
@keyframes dhmMote{0%{transform:translate3d(0,0,0) scale(.4);opacity:0}16%{opacity:.95}100%{transform:translate3d(var(--mx),var(--my),0) scale(1.05);opacity:0}}

@keyframes dhmSpin{to{transform:rotate(360deg)}}
@keyframes dhmRippleBg{0%{opacity:0;transform:translate(-50%,-50%) scale(.82)}100%{opacity:.45;transform:translate(-50%,-50%) scale(1)}}
@keyframes dhmHaloIn{0%{opacity:0;transform:scale(.7)}100%{opacity:1;transform:scale(1)}}
@keyframes dhmBreathe{0%,100%{opacity:.88;transform:scale(1)}50%{opacity:1;transform:scale(1.07)}}
@keyframes dhmSplashFish{0%{transform:translate3d(0,36px,0) scale(.78) rotate(-7deg);opacity:0}18%{opacity:1}100%{transform:translate3d(0,0,0) scale(1) rotate(0deg);opacity:1}}
@keyframes dhmFloat{0%,100%{transform:translate3d(0,0,0)}50%{transform:translate3d(0,-5px,0)}}
@keyframes dhmFadeIn{from{opacity:0}to{opacity:1}}
@keyframes dhmBackStay{0%{stroke-dashoffset:340;opacity:0}10%{opacity:.55}100%{stroke-dashoffset:0;opacity:.55}}
@keyframes dhmFrontStay{0%{stroke-dashoffset:340;opacity:0}10%{opacity:1}100%{stroke-dashoffset:0;opacity:1}}
@keyframes dhmSplashSonar{0%{transform:scale(.45);opacity:0}20%{opacity:1}100%{transform:scale(2.3);opacity:0}}
@keyframes dhmTitleIn{0%{opacity:0;letter-spacing:.38em;transform:translateY(12px)}100%{opacity:1;letter-spacing:.24em;transform:translateY(0)}}
@keyframes dhmBarSlide{0%{transform:translateX(-110%)}100%{transform:translateX(330%)}}

.dhm-stage[data-reduced="true"] *,.dhm-splash[data-reduced="true"] *,.dhm-stage[data-reduced="true"],.dhm-splash[data-reduced="true"]{animation-duration:1ms!important;animation-delay:0ms!important;transition-duration:1ms!important}
`;

function veilBackground(dark) {
  return dark
    ? 'radial-gradient(circle at 50% 46%, rgba(26,54,114,1) 0%, rgba(14,30,66,1) 46%, rgba(7,15,34,1) 100%)'
    : 'radial-gradient(circle at 50% 46%, rgba(248,251,255,1) 0%, rgba(233,243,255,1) 46%, rgba(214,232,255,1) 100%)';
}

function measureStageRect(doc) {
  const win = doc.defaultView || globalThis.window || {};
  const vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
  const mainDiv = Array.from(doc.querySelectorAll('div')).find(d =>
    /(^|\s)[\w-]*_?mainPanel(\s|$)/.test(String(d.className || '')));
  let top = 0;
  if (mainDiv) {
    const r = mainDiv.getBoundingClientRect();
    if (r.width > 200 && r.height >= 200 && r.top >= 0 && r.top <= vh * 0.2) top = Math.round(r.top);
  }
  return { left: 0, top, width: vw, height: Math.max(0, vh - top) };
}

export function playModeTransition({ direction = 'toDesk', rect, doc } = {}) {
  doc = doc || globalThis.document;
  const u = ++uidSeq;
  const reduced = prefersReduced(doc);
  const dark = isDarkSurface(doc);
  const host = doc.body || doc.documentElement;
  const win = doc.defaultView || globalThis.window;
  const el = doc.createElement('div');
  el.className = 'dhm-stage';
  el.setAttribute('data-mtheme', dark ? 'dark' : 'light');
  el.setAttribute('data-direction', direction);
  el.setAttribute('data-dhm-motion', direction);
  el.setAttribute('data-phase', rect ? 'play' : 'prelude');
  if (reduced) el.setAttribute('data-reduced', 'true');
  el.setAttribute('aria-hidden', 'true');
  const r0 = rect || measureStageRect(doc);
  el.style.left = r0.left + 'px';
  el.style.top = r0.top + 'px';
  el.style.width = r0.width + 'px';
  el.style.height = r0.height + 'px';
  el.style.zIndex = '10050';
  el.style.background = veilBackground(dark);
  const style = doc.createElement('style');
  style.textContent = motionCss;
  el.append(style);
  host.append(el);

  let gone = false, started = !!rect, phase2Timer = null, fallbackTimer = null, rafId = null, rafCount = 0;
  const targetMode = direction === 'toDesk' ? 'desk' : 'chat';
  const raf = cb => typeof win?.requestAnimationFrame === 'function'
    ? win.requestAnimationFrame(cb)
    : setTimeout(() => cb(Date.now()), 16);

  const startPhase2 = () => {
    if (gone || started) return;
    started = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    const r = rect || measureStageRect(doc);
    el.style.left = r.left + 'px';
    el.style.top = r.top + 'px';
    el.style.width = r.width + 'px';
    el.style.height = r.height + 'px';
    const body = doc.createElement('div');
    body.innerHTML = `<div class="dhm-veil"></div>${ribbonSvg(u, dark ? 'dark' : 'light')}
      <div class="dhm-emblem-box">${ringMarkup()}${emblemSvg(dark ? 'dark' : 'light', u)}${motesMarkup(direction)}</div>`;
    while (body.firstChild) el.append(body.firstChild);
    el.style.background = 'none';
    el.setAttribute('data-phase', 'play');
    phase2Timer = setTimeout(dismiss, reduced ? 120 : 900);
  };

  function dismiss() {
    if (gone) return;
    gone = true;
    for (const t of [phase2Timer, fallbackTimer]) if (t) clearTimeout(t);
    if (rafId !== null) {
      if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(rafId);
      else clearTimeout(rafId);
    }
    el.remove();
  }

  if (!started) {
    const tick = () => {
      if (gone || started) return;
      rafCount++;
      let modeNow = null;
      try { modeNow = doc.querySelector('.dh-mode-button')?.dataset.mode || null; } catch {}
      if (rafCount >= 2 && (modeNow === targetMode || rafCount >= 90)) {
        startPhase2();
        return;
      }
      rafId = raf(tick);
    };
    rafId = raf(tick);
    fallbackTimer = setTimeout(startPhase2, reduced ? 80 : 1800);
  }
  return { el, dismiss, startPhase2 };
}

export function createModeTransitionWatcher({ ctx, panel, doc } = {}) {
  doc = doc || globalThis.document;
  let disposed = false, active = null;
  const source = ctx?.layout?.panelInfo;
  if (!source || typeof source.subscribe !== 'function' || typeof source.getSnapshot !== 'function') {
    return { dispose() {} };
  }
  let prev = source.getSnapshot()?.activePanelId ?? null;
  const unsubscribe = source.subscribe(() => {
    if (disposed) return;
    const next = source.getSnapshot()?.activePanelId ?? null;
    if (next === prev) return;
    const before = prev;
    prev = next;
    const direction = before === null && next === panel ? 'toDesk' : before === panel && next === null ? 'toChat' : null;
    if (!direction) return;
    try {
      active?.dismiss();
      active = playModeTransition({ direction, doc });
    } catch (err) { active = null; }
  });
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      try { unsubscribe?.(); } catch {}
      try { active?.dismiss(); } catch {}
      active = null;
    },
  };
}

export function mountStartupSplash({ doc, minMs = 1150, force = false } = {}) {
  doc = doc || globalThis.document;
  const win = doc?.defaultView;
  if (!doc) return { dismiss() {} };
  if (!force && win?.__dhmSplash?.el?.isConnected) return win.__dhmSplash;
  if (!force && win?.__dhmSplashDone) return { dismiss() {} };
  const u = ++uidSeq;
  const reduced = prefersReduced(doc);
  const zh = /^zh\b/i.test(doc.documentElement?.lang || win?.navigator?.language || 'zh');
  const dark = isDarkSurface(doc);
  const host = doc.body || doc.documentElement;
  const el = doc.createElement('div');
  el.className = 'dhm-splash';
  el.setAttribute('data-mtheme', dark ? 'dark' : 'light');
  el.setAttribute('data-dhm-motion', 'startup');
  if (reduced) el.setAttribute('data-reduced', 'true');
  el.setAttribute('aria-hidden', 'true');
  const style = doc.createElement('style');
  style.textContent = motionCss;
  el.append(style);
  const inner = doc.createElement('div');
  inner.className = 'dhm-splash-inner';
  inner.innerHTML = `
    <div class="dhm-splash-ripples"></div>
    <div class="dhm-splash-stage">
      ${ringMarkup()}
      <svg class="dhm-splash-ring" viewBox="0 0 296 296" aria-hidden="true">
        <g class="dhm-splash-ring-in">
          <circle cx="148" cy="148" r="144" fill="none" stroke="var(--dhm-ring)" stroke-width="1" stroke-dasharray="1.5 7" stroke-linecap="round"/>
          <circle cx="148" cy="4" r="3" fill="var(--dhm-dot)"/>
          <circle cx="148" cy="4" r="7" fill="var(--dhm-dot)" opacity=".18"/>
        </g>
      </svg>
      ${emblemSvg(dark ? 'dark' : 'light', u)}
      ${motesMarkup('toDesk')}
    </div>
    <div class="dhm-splash-title">${zh ? '鲸鱼工作台' : 'Whale Workbench'}</div>
    <div class="dhm-splash-sub">DSHOME · WHALE WORKBENCH</div>
    <div class="dhm-splash-bar"></div>`;
  el.append(inner);
  host.append(el);

  let gone = false, leaving = false, poll = null, leaveTimer = null, hardTimer = null;
  const cleanupListeners = () => {
    el.removeEventListener('pointerdown', onSkip);
    try { win?.removeEventListener('keydown', onKey); } catch {}
  };
  const removeNow = () => {
    if (gone) return;
    gone = true;
    for (const t of [poll, leaveTimer, hardTimer]) if (t) clearTimeout(t);
    cleanupListeners();
    el.remove();
    if (win && win.__dhmSplash?.el === el) {
      win.__dhmSplashDone = true;
      win.__dhmSplash = null;
    }
  };
  const startLeave = () => {
    if (gone || leaving) return;
    leaving = true;
    if (poll) { clearTimeout(poll); poll = null; }
    el.classList.add('dhm-splash-leaving');
    leaveTimer = setTimeout(removeNow, reduced ? 60 : 600);
  };
  function onSkip() { startLeave(); }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); startLeave(); } }
  el.addEventListener('pointerdown', onSkip);
  try { win?.addEventListener('keydown', onKey); } catch {}

  const startAt = Date.now();
  const effectiveMin = reduced ? 150 : minMs;
  const ready = () => {
    try {
      if (doc.querySelector('.dh-mode-button, [data-conversation-scroll], [data-desk-canvas], .wsc-root, .whc-root')) return true;
      return !!doc.querySelector('main, [role="main"]');
    } catch { return false; }
  };
  poll = setTimeout(function check() {
    if (gone || leaving) return;
    const elapsed = Date.now() - startAt;
    if (elapsed >= effectiveMin && (ready() || elapsed >= 2100)) { startLeave(); return; }
    poll = setTimeout(check, 50);
  }, Math.min(50, effectiveMin));
  hardTimer = setTimeout(removeNow, 3400);

  const handle = { el, dismiss: startLeave, removeNow };
  if (win) win.__dhmSplash = handle;
  return handle;
}
