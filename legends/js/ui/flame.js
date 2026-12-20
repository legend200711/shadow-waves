/** flame.js — Daily Flame of Shadows UI (reaction button, bursts, Daily Flame ceremony). */
import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { fmtNum } from '../core/format.js';
import { toggleFlame, hasFlamed, bestowDailyFlame, myDailyFlame, msUntilRecharge } from '../services/flames.js';
import { flamePower } from '../services/posts.js';
import { toast, errMsg } from './toast.js';
import { openSheet } from './sheet.js';

const FLAME_SVG = cls => raw(icon('flame', 30, cls));

export function burst(x, y, n = 14) {
  const b = h('div.flame-burst', { style: { left: x + 'px', top: y + 'px' } });
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n + Math.random() * .4, d = 40 + Math.random() * 50;
    b.appendChild(h('i', { style: { '--dx': Math.cos(a) * d + 'px', '--dy': Math.sin(a) * d - 30 + 'px', animationDelay: Math.random() * 80 + 'ms' } }));
  }
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 1000);
}
export function bigFlameAt(container, x, y) {
  const el = h('div.big-flame', { style: { left: x + 'px', top: y + 'px' } }, raw(icon('flame', 120)));
  container.appendChild(el); setTimeout(() => el.remove(), 950);
}

/** Rail flame button for a post. Keeps its own count in sync optimistically. */
export function flameButton(post) {
  const count = h('span.count', fmtNum(flamePower(post)));
  const btn = h('button.rail-btn.flame-btn', { 'aria-label': 'Ignite Flame of Shadows', 'aria-pressed': 'false', 'data-flame': post.id },
    h('span.rail-ico', FLAME_SVG('flame-svg')), count);
  let lit = false, busy = false;
  const paint = () => { btn.classList.toggle('lit', lit); btn.setAttribute('aria-pressed', String(lit)); count.textContent = fmtNum(flamePower(post)); };
  hasFlamed(post.id).then(v => { lit = v; paint(); });
  btn.ignite = async (fromDoubleTap = false) => {
    if (busy || (fromDoubleTap && lit)) return;
    busy = true;
    const was = lit; lit = !lit; post.flames += lit ? 1 : -1; paint();
    if (lit) {
      btn.classList.remove('igniting'); void btn.offsetWidth; btn.classList.add('igniting');
      const r = btn.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + 20);
    }
    try { await toggleFlame(post); }
    catch (e) { lit = was; post.flames += lit ? 1 : -1; paint(); toast(errMsg(e), { type: 'error' }); }
    busy = false;
  };
  // long-press opens the Daily Flame (and swallows the click that follows the release)
  let t, longPressed = false;
  btn.addEventListener('click', e => { e.stopPropagation(); if (longPressed) { longPressed = false; return; } btn.ignite(); });
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('pointerdown', () => { longPressed = false; t = setTimeout(() => { t = null; longPressed = true; dailyFlameSheet(post, () => paint()); }, 550); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, () => clearTimeout(t)));
  btn.repaint = paint;
  return btn;
}

export function dailyFlameCeremony(name) {
  const o = h('div.daily-flame-overlay', h('div.df-core', raw(icon('flame', 160)), h('div.df-title', 'DAILY FLAME OF SHADOWS'), h('div.muted', `bestowed on ${name}`)));
  document.body.appendChild(o);
  burst(innerWidth / 2, innerHeight / 2, 30);
  setTimeout(() => o.remove(), 2500);
}

function fmtRecharge(ms) {
  const hh = Math.floor(ms / 3600000), mm = Math.floor((ms % 3600000) / 60000);
  return `${hh}h ${mm}m`;
}

/** Sheet to spend today's Daily Flame on this post. */
export async function dailyFlameSheet(post, onDone) {
  const spent = await myDailyFlame();
  const body = h('div.col.gap');
  const s = openSheet({ title: 'Daily Flame of Shadows', content: body });
  if (spent) {
    body.append(h('div.daily-card.spent', h('div.df-ico', raw(icon('flame', 30))),
      h('div', h('b', 'Today\'s Daily Flame is spent'), h('div.muted.small', `It recharges in ${fmtRecharge(msUntilRecharge())}.`))));
    return;
  }
  body.append(
    h('div.daily-card', h('div.df-ico', raw(icon('flame', 30))),
      h('div', h('b', 'One Daily Flame. Once a day.'), h('div.muted.small', 'Bestow it on the one post that moved you most today. It\'s worth 10 flames and the creator is notified.'))),
    h('button.btn.btn-primary.btn-block', { 'data-bestow': '1', onclick: async ev => {
      ev.target.disabled = true;
      try {
        await bestowDailyFlame(post);
        post.dailyFlames += 1; onDone?.();
        s.close(); dailyFlameCeremony(post.creatorName);
      } catch (e) { toast(errMsg(e), { type: 'error' }); ev.target.disabled = false; }
    } }, raw(icon('flame', 18)), `Bestow on ${post.creatorName}`));
}
