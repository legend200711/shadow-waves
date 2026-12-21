/**
 * daily-flame-ui.js — THE DAILY FLAME inside the LIVE room.
 *  • dailyFlameButton()      the animated flame button (level, progress ring, today's status)
 *  • openDailyFlamePanel()   the viewer panel: level, XP, streak, rewards, history, send
 *  • crestSvg / levelChip / framedAvatar / styleName   level identity, chat badges, frames, name colours
 *  • celebrateSent / celebrateLevelUp / flameArrival / levelUpBanner   animations
 *  • renderCommunity / openCommunitySheet   the creator's Daily Flame community
 * Nothing taken from the database is ever put into markup: levels are clamped numbers and
 * names / reward texts are text nodes.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar, empty, loader } from './components.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { fmtNum, timeAgo, toDate } from '../core/format.js';
import * as DF from '../../shared/daily-flame.js';
import * as S from '../services/daily-flame.js';

const lvlOf = v => Math.max(1, Math.min(DF.MAX_LEVEL, parseInt(v, 10) || 1));

/* ── Shared SVG gradients (one copy per page) ── */
let defsDone = false;
function ensureDefs() {
  if (defsDone) return; defsDone = true;
  // A tab opened before the Daily Flame update still has the older stylesheet: add the current one.
  if (!getComputedStyle(document.documentElement).getPropertyValue('--df-styles').trim()) {
    document.head.appendChild(h('link', { rel: 'stylesheet', href: `${new URL('../../css/legends.css', import.meta.url).href}?v=${Date.now()}` }));
  }
  const stops = cs => cs.map((c, i) => `<stop offset="${(cs.length < 2 ? 0 : i / (cs.length - 1)).toFixed(2)}" stop-color="${c}"/>`).join('');
  document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
<linearGradient id="dfFlameGrad" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#1f5fff"/><stop offset=".5" stop-color="#3aa8ff"/><stop offset="1" stop-color="#b6f4ff"/></linearGradient>
<linearGradient id="dfCoreGrad" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#8ff0ff"/></linearGradient>
${DF.TIERS.map(t => `<linearGradient id="dfT-${t.id}" x1="0" y1="0" x2="1" y2="1">${stops(t.colors)}</linearGradient>`).join('')}
</defs></svg>`);
}

const FLAME_D = 'M12 21c-4 0-6.5-2.7-6.5-6.3 0-3.2 2.2-5.3 3.6-7.4.4 1.7 1.2 2.7 2.3 3.2C11 7.4 12.3 4.6 14.6 3c-.3 3.1.9 5 2.3 6.8 1 1.3 1.6 2.9 1.6 4.9C18.5 18.3 16 21 12 21z';
const CORE_D = 'M12 21c-1.7 0-2.8-1.2-2.8-2.8 0-1.5 1-2.4 1.7-3.6.4.9.9 1.3 1.5 1.5.2-1.2.8-2.2 1.6-2.9.1 1.2.6 2 1.2 2.8.4.6.6 1.2.6 2C15.8 19.8 14.2 21 12 21z';
/** The electric-blue holographic flame. */
export function flameSvg(size = 28, cls = '') {
  ensureDefs();
  return `<svg class="df-flame ${cls}" width="${size}" height="${size}" viewBox="4 2 16 20" aria-hidden="true"><path class="df-fo" d="${FLAME_D}" fill="url(#dfFlameGrad)"/><path class="df-fc" d="${CORE_D}" fill="url(#dfCoreGrad)"/></svg>`;
}

/** Hexagonal level crest: tier colours, the level number, and one ring segment per level of the tier. */
export function crestSvg(level, size = 64) {
  ensureDefs();
  level = lvlOf(level);
  const t = DF.tierFor(level), span = t.to - t.from + 1, pos = level - t.from + 1;
  const cx = 24, cy = 27, r = 15.6;
  const pt = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)].map(v => v.toFixed(2)).join(' ');
  let ring = '';
  if (t.id === 'legend') ring = `<circle class="df-seg on" cx="${cx}" cy="${cy}" r="${r}"/>`;
  else for (let i = 0; i < span; i++) {
    const a0 = -90 + i * 360 / span + 6, a1 = -90 + (i + 1) * 360 / span - 6;
    ring += `<path class="df-seg${i < pos ? ' on' : ''}" d="M${pt(a0)}A${r} ${r} 0 0 1 ${pt(a1)}"/>`;
  }
  const crown = t.id === 'legend' ? '<path class="df-crest-crown" d="M16.5 4.5 19.8 7l4.2-4.6L28.2 7l3.3-2.5-1.4 6H17.9z"/>' : '';
  return `<svg class="df-crest t-${t.id}" width="${size}" height="${Math.round(size * 52 / 48)}" viewBox="0 0 48 52" role="img" aria-label="Level ${level}, ${t.name}">`
    + `<path class="df-hex" d="M24 2 45 14v24L24 50 3 38V14z" fill="url(#dfT-${t.id})"/>`
    + `<path class="df-hex-in" d="M24 6.4 41.2 16.2v19.6L24 45.6 6.8 35.8V16.2z"/>`
    + `<g class="df-ring" stroke="url(#dfT-${t.id})">${ring}</g>`
    + `<text class="df-num" x="24" y="${level > 9 ? 32.2 : 32.6}" text-anchor="middle">${level}</text>${crown}</svg>`;
}

/** Small level badge for chat lines and lists. */
export function levelChip(level) {
  level = lvlOf(level);
  const t = DF.tierFor(level);
  return h(`span.df-chip.t-${t.id}`, { title: `Daily Flame Level ${level} · ${t.name}`, 'data-df-chip': String(level) }, raw(flameSvg(11)), String(level));
}

/** Avatar inside an unlocked profile frame (keeper / legendary / legend). */
export function framedAvatar(user, size, frame) {
  const av = avatar(user, size);
  if (!['keeper', 'legendary', 'legend'].includes(frame)) return av;
  return h(`div.df-frame.f-${frame}`, av, frame === 'legend' ? h('span.df-frame-crown', raw(icon('crown', 12))) : null);
}

/** Apply an unlocked name colour ('holo' = holographic) to a name element. */
export function styleName(el, color) {
  if (!color) return el;
  if (color === 'holo') el.classList.add('df-holo-text'); else el.style.color = color;
  return el;
}

function rewardIcon(r) {
  if (r.type === 'badge') return h('span.df-ri', raw(crestSvg(r.n, 26)));
  if (r.type === 'name-color') return h('span.df-ri.df-ri-name', h(`b${r.color === 'holo' ? '.df-holo-text' : ''}`, { style: r.color === 'holo' ? {} : { color: r.color } }, 'Aa'));
  if (r.type === 'frame') return h(`span.df-ri.df-ri-frame.f-${r.frame || 'keeper'}`, raw(icon('legend', 16)));
  if (r.type === 'effect') return h(`span.df-ri.df-ri-fx.fx-${r.fx || 'ember'}`, raw(flameSvg(20)));
  if (r.type === 'chat-badge') return h('span.df-ri', raw(icon('comment', 18)));
  if (r.type === 'milestone') return h('span.df-ri.df-ri-ms', raw(icon('crown', 18)));
  return h('span.df-ri.df-ri-streak', raw(flameSvg(16)), h('em', String(r.n)));
}
const reqText = r => (r.kind === 'level' ? `Level ${r.n}` : `${r.n}-day streak`);

/* ═══════════ The live button ═══════════ */
export function dailyFlameButton({ onOpen }) {
  ensureDefs();
  const R = 26, CIRC = 2 * Math.PI * R;
  const btn = h('button.df-btn', { type: 'button', 'data-df-btn': '1', 'aria-label': 'Daily Flame', onclick: () => onOpen() });
  btn.update = ({ member, cfg, today, enabled = true }) => {
    const p = DF.progressOf(member, cfg);
    const ready = enabled && DF.canSendToday(member, today);
    const sent = !!member && !DF.canSendToday(member, today);
    btn.className = `df-btn${ready ? ' ready' : ''}${sent ? ' sent' : ''}${p.isMax ? ' max' : ''}`;
    btn.dataset.dfState = ready ? 'ready' : sent ? 'sent' : 'off';
    btn.dataset.dfLevel = String(p.level);
    mount(btn,
      raw(`<svg class="df-btn-ring" viewBox="0 0 60 60" aria-hidden="true"><circle class="trk" cx="30" cy="30" r="${R}"/><circle class="fil" cx="30" cy="30" r="${R}" stroke="url(#dfT-${DF.tierFor(p.level).id})" stroke-dasharray="${CIRC.toFixed(1)}" stroke-dashoffset="${(CIRC * (1 - p.pct)).toFixed(1)}"/></svg>`),
      raw(flameSvg(26, 'df-flicker')),
      h('span.df-btn-lvl', `LV ${p.level}`),
      ready ? h('span.df-btn-dot', { 'aria-hidden': 'true' }) : sent ? h('span.df-btn-done', { 'aria-hidden': 'true' }, raw(icon('check', 10))) : null);
    btn.setAttribute('aria-label', `Daily Flame: Level ${p.level}${p.isMax ? ', maximum level' : `, ${p.toNext} XP to Level ${p.level + 1}`}. ${ready ? 'Today\'s Daily Flame is ready to send.' : sent ? 'Today\'s Daily Flame is sent.' : ''}`);
  };
  return btn;
}

/* ═══════════ The viewer panel ═══════════ */
function fmtWait(ms) {
  const hh = Math.floor(ms / 3600000), mm = Math.max(0, Math.ceil((ms % 3600000) / 60000));
  return hh ? `${hh}h ${mm}m` : `${mm}m`;
}
const localTime = ms => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayLabel = day => new Date(day * DF.DAY_MS).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * creator = { uid, name, username, avatar }
 * getState() → { live: bool, muted: bool } — whether a Daily Flame can be sent right now.
 */
export function openDailyFlamePanel({ creator, getState = () => ({ live: true, muted: false }), onSent }) {
  const me = store.get().user.uid;
  const body = h('div.df-panel', loader());
  let member, cfg = S.config(), tab = 'overview', sending = false, readError = null;
  let records = null, history = null, levels = null, loading = false, backfilled = false;
  const sheet = openSheet({ title: 'Daily Flame', cls: 'sheet-tall df-sheet', content: body, onClose: () => { unsub(); clearInterval(tick); } });
  sheet.panel.dataset.dfPanel = '1';
  const unsub = S.watchMember(creator.uid, me, (m, err) => { member = m; readError = err || null; paint(); });
  S.loadConfig().then(c => { cfg = c; paint(); });
  const tick = setInterval(() => paint(), 30000);

  async function loadExtras() {
    if (loading) return; loading = true;
    try {
      [records, history, levels] = await Promise.all([
        S.rewardRecords(creator.uid, me), S.claimHistory(creator.uid, me), S.levelHistory(creator.uid, me)]);
      if (member && !backfilled) { // rewards added to the catalog later get their unlock record now
        backfilled = true;
        if (await S.backfillRewards(creator.uid, member, records).catch(() => 0)) records = await S.rewardRecords(creator.uid, me);
      }
    } catch (e) { console.warn('[daily-flame] history', e.code || e.message); records ||= new Map(); history ||= []; levels ||= []; }
    loading = false; paint();
  }

  async function send() {
    if (sending) return; sending = true; paint();
    try {
      const st = getState();
      const summary = await S.sendDailyFlame(creator, { announce: !st.muted });
      records = history = levels = null;
      celebrateSent(summary);
      if (summary.leveledUp) setTimeout(() => celebrateLevelUp(summary, creator), 1500);
      onSent?.(summary);
    } catch (e) { toast(errMsg(e), { type: 'error' }); }
    sending = false; paint();
  }

  function paint() {
    if (member === undefined) return;
    const today = S.today(), st = getState();
    const p = DF.progressOf(member, cfg), t = DF.tierFor(p.level);
    const ready = cfg.enabled && DF.canSendToday(member, today);
    const streakNow = DF.activeStreak(member, today), nextStreak = DF.nextStreak(member, today);
    const perks = DF.perksFor(p.level, cfg);
    const resetAt = DF.nextResetAt(S.serverNow());

    // status / action card
    let status;
    if (readError) status = h('div.notice.error', { 'data-df-error': readError.code || '1' }, readError.code === 'permission-denied' ? S.NOT_CONFIGURED : errMsg(readError));
    else if (!cfg.enabled) status = h('div.df-status.off', h('div.grow', h('b', 'The Daily Flame is paused'), h('div.small.muted', 'Check back soon.')));
    else if (ready && st.live) status = h('div.df-status.ready', raw(flameSvg(38, 'df-flicker')),
      h('div.grow', h('b', 'Today\'s Daily Flame is ready'),
        h('div.small.muted', `Free · +${DF.awardFor(nextStreak, cfg)} XP${nextStreak > 1 ? ` · day ${nextStreak} of your streak` : member && member.lastDay < today - 1 ? ' · starts a new streak' : ''}`)),
      h('button.btn.btn-primary.df-send', { 'data-df-send': '1', disabled: sending, onclick: send }, raw(flameSvg(18)), sending ? 'Sending…' : 'Send'));
    else if (ready) status = h('div.df-status.off', h('div.grow', h('b', 'Today\'s Daily Flame is ready'), h('div.small.muted', `You can send it while ${creator.name} is live.`)));
    else status = h('div.df-status.sent', { 'data-df-sent-today': '1' }, h('span.df-status-ico', raw(icon('check', 20))),
      h('div.grow', h('b', 'Sent today'),
        h('div.small.muted', `Next Daily Flame in ${fmtWait(resetAt - S.serverNow())} · ${localTime(resetAt)} your time (00:00 UTC)`)));

    const levelReward = DF.nextReward(p.level, cfg), streakReward = DF.nextStreakReward(member?.bestStreak || 0, cfg);
    const sections = { overview: overview, rewards: rewardsTab, history: historyTab }[tab]();

    mount(body,
      h('div.df-creator', avatar({ displayName: creator.name, avatar: creator.avatar }, 'sm'),
        h('div.grow', h('div.df-creator-name.truncate', creator.name), creator.username ? h('div.tiny.muted', `@${creator.username}`) : null),
        h('span.pill.pill-blue', 'YOUR DAILY FLAME')),
      h(`div.df-hero.t-${t.id}`,
        h('div.df-hero-crest', raw(crestSvg(p.level, 88))),
        h('div.grow',
          h('div.df-hero-lvl', { 'data-df-level': String(p.level) }, `Level ${p.level}`),
          h('div.df-hero-tier', t.name),
          h('div.df-hero-xp', `${fmtNum(p.xp)} XP`, p.isMax ? h('span.df-max', 'MAX LEVEL') : null))),
      h('div.df-prog', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(p.pct * 100)), 'aria-label': 'Progress to next level' },
        h('div.df-bar', h('i', { style: { width: `${(p.pct * 100).toFixed(1)}%` } })),
        h('div.row.between.small', p.isMax
          ? [h('span', 'Level 60 reached'), h('span.muted', 'Maximum level')]
          : [h('span', { 'data-df-xp': '1' }, `${fmtNum(p.intoLevel)} / ${fmtNum(p.levelSpan)} XP`), h('span.muted', `${fmtNum(p.toNext)} XP to Level ${p.level + 1}`)])),
      status,
      h('div.df-stats',
        h('div', h('b', { 'data-df-streak': String(streakNow) }, String(streakNow)), h('span', streakNow === 1 ? 'day streak' : 'day streak'), member?.bestStreak ? h('em', `best ${member.bestStreak}`) : null),
        h('div', h('b', fmtNum(member?.total || 0)), h('span', 'Daily Flames')),
        h('div', h('b', member ? dayLabel(member.firstDay).replace(/, \d{4}$/, '') : '—'), h('span', 'member since'))),
      h('div.seg.df-tabs', [['overview', 'Overview'], ['rewards', 'Rewards'], ['history', 'History']].map(([k, l]) =>
        h(`button${tab === k ? '.active' : ''}`, { type: 'button', 'data-df-tab': k, onclick: () => { tab = k; paint(); } }, l))),
      sections,
      h('p.tiny.muted.df-foot', `One free Daily Flame per creator per day. Everyone's day resets at 00:00 UTC (${localTime(resetAt)} your time). Levels, streaks and rewards count with ${creator.name} only and are cosmetic.`));

    function overview() {
      const badge = perks.badge;
      return h('div.df-rows',
        h('div.df-row', { 'data-df-badge': badge?.id || '' }, badge ? rewardIcon(badge) : h('span.df-ri', raw(crestSvg(1, 26))),
          h('div.grow', h('div.df-row-k', 'Unlocked badge'), h('b', badge ? badge.name : 'Send your first Daily Flame to earn your badge'))),
        h('div.df-row', { 'data-df-next': levelReward?.id || 'none' }, levelReward ? rewardIcon(levelReward) : h('span.df-ri', raw(icon('crown', 18))),
          h('div.grow', h('div.df-row-k', 'Next reward'),
            levelReward ? [h('b', `${levelReward.name}`), h('div.small.muted', `${reqText(levelReward)} · ${levelReward.desc || ''}`)] : h('b', 'Every reward unlocked'))),
        h(`div.df-row.df-legend${p.level >= DF.MAX_LEVEL ? '.done' : ''}`, { 'data-df-legend': p.level >= DF.MAX_LEVEL ? 'done' : 'todo' }, h('span.df-ri', raw(crestSvg(60, 26))),
          h('div.grow', h('div.df-row-k', 'Level 60 · maximum'), h('b.df-holo-text', 'LEGEND OF THE FLAME'),
            p.level >= DF.MAX_LEVEL ? h('div.small', 'Achieved. You are a Legend of the Flame.')
              : h('div.df-mini', h('div.df-mini-bar', h('i', { style: { width: `${Math.min(100, (p.xp / cfg.levelXp[DF.MAX_LEVEL - 1]) * 100).toFixed(1)}%` } })), h('span.tiny.muted', `${fmtNum(p.toMax)} XP to go`)))),
        h('div.df-row-k', { style: { margin: '14px 0 6px' } }, 'Streak achievements'),
        h('div.df-streaks', cfg.rewards.filter(r => r.kind === 'streak').map(r => {
          const got = (member?.bestStreak || 0) >= r.n;
          return h(`span.df-streak${got ? '.got' : ''}`, { title: r.desc || '', 'data-df-streak-badge': r.id }, raw(flameSvg(13)), `${r.n}d · ${r.name}`);
        })),
        streakReward ? h('p.tiny.muted', `Next streak achievement: ${streakReward.name} (${streakReward.n} days in a row).`) : null);
    }
    function rewardsTab() {
      if (!records) { loadExtras(); return loader(); }
      return h('div.df-rewards', cfg.rewards.map(r => {
        const got = DF.isUnlocked(r, p.level, member?.bestStreak || 0);
        const at = records.get(r.id);
        return h(`div.df-reward${got ? '.got' : ''}`, { 'data-df-reward': r.id, 'data-unlocked': got ? '1' : '0' }, rewardIcon(r),
          h('div.grow', h('b', r.name), h('div.tiny.muted', r.desc || '')),
          h('span.df-reward-req', got ? (at ? `✓ ${toDate(at)?.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '✓') : reqText(r)));
      }));
    }
    function historyTab() {
      if (!history) { loadExtras(); return loader(); }
      return h('div',
        h('div.df-row-k', 'Level history'),
        levels.length ? h('div.df-hist', levels.map(l => h('div.df-hist-row', { 'data-df-levelup-row': String(l.level) }, levelChip(l.level),
          h('div.grow', h('b', `Level ${l.level}`), h('span.muted', ` · ${DF.tierFor(l.level).name}`)), h('span.tiny.muted', timeAgo(l.at)))))
          : h('p.small.muted', 'Your level-ups with this creator will appear here.'),
        h('div.df-row-k', { style: { marginTop: '14px' } }, 'XP history'),
        history.length ? h('div.df-hist', history.map(c => h('div.df-hist-row', { 'data-df-claim': String(c.day) }, raw(flameSvg(16)),
          h('div.grow', h('b', `+${c.award} XP`), h('span.muted', ` · ${dayLabel(c.day)}${c.streak > 1 ? ` · ${c.streak}-day streak` : ''}`)),
          c.levelAfter > c.levelBefore ? levelChip(c.levelAfter) : null)))
          : h('p.small.muted', 'Each Daily Flame you send is recorded here.'));
    }
  }
  return sheet;
}

/* ═══════════ Celebrations ═══════════ */
export function celebrateSent(summary) {
  const o = h('div.df-sent-fx', { 'data-df-sent-fx': '1' },
    h('div.df-sent-core', raw(flameSvg(120, 'df-rise')),
      h('div.df-sent-title', 'DAILY FLAME SENT'),
      h('div.df-sent-xp', `+${summary.award} XP`),
      summary.streak > 1 ? h('div.df-sent-streak', `${summary.streak}-day streak`) : null));
  document.body.appendChild(o);
  setTimeout(() => o.remove(), 2400);
}
export function celebrateLevelUp(summary, creator) {
  const level = lvlOf(summary.level), t = DF.tierFor(level), big = DF.isMilestone(level);
  const o = h(`div.df-levelup.t-${t.id}${big ? '.milestone' : ''}${level === DF.MAX_LEVEL ? '.legend' : ''}`, { 'data-df-levelup': String(level), role: 'status', onclick: () => close() },
    h('div.df-lu-core',
      h('div.df-lu-rays'),
      h('div.df-lu-crest', raw(crestSvg(level, big ? 150 : 118))),
      h('div.df-lu-kicker', level === DF.MAX_LEVEL ? 'MAXIMUM LEVEL REACHED' : big ? 'MILESTONE' : 'LEVEL UP'),
      h('div.df-lu-level', `Level ${level}`),
      h(`div.df-lu-tier${level === DF.MAX_LEVEL ? '.df-holo-text' : ''}`, t.name),
      summary.newRewards?.length ? h('div.df-lu-rewards', summary.newRewards.slice(0, 3).map(r => h('span.df-lu-reward', rewardIcon(r), r.name))) : null,
      creator ? h('div.df-lu-hint', `with ${creator.name}`) : null));
  document.body.appendChild(o);
  let closed = false;
  const close = () => { if (closed) return; closed = true; o.classList.add('out'); setTimeout(() => o.remove(), 320); };
  setTimeout(close, big ? 5200 : 3800);
  return o;
}

/** Someone's Daily Flame lands in the live (with their unlocked effect, if any). */
export function flameArrival(container, line, cfg = S.config()) {
  const fx = DF.perksFor(lvlOf(line.level), cfg).effect;
  const el = h(`div.df-arrival${fx ? `.fx-${fx}` : ''}`, { 'aria-hidden': 'true' }, raw(flameSvg(fx ? 50 : 38)), h('span', line.name || 'Legend'));
  if (fx) for (let i = 0; i < 10; i++) el.appendChild(h('i.df-ember', { style: { '--dx': `${Math.round(Math.random() * 80 - 40)}px`, '--dy': `${-40 - Math.round(Math.random() * 60)}px`, animationDelay: `${i * 60}ms` } }));
  container.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/** "X reached Level N" banner for everyone in the live; one at a time. */
const bannerQueue = [];
let bannerBusy = false;
export function levelUpBanner(container, line) {
  bannerQueue.push({ container, line });
  if (!bannerBusy) nextBanner();
}
function nextBanner() {
  const item = bannerQueue.shift();
  if (!item) { bannerBusy = false; return; }
  bannerBusy = true;
  const { container, line } = item;
  const level = lvlOf(line.level), t = DF.tierFor(level), big = DF.isMilestone(level);
  const el = h(`div.df-banner.t-${t.id}${big ? '.milestone' : ''}`, { role: 'status', 'data-df-banner': String(level) },
    raw(crestSvg(level, big ? 40 : 32)),
    h('div.grow', h('div.df-banner-t', h('b', line.name || 'A Legend'), ` reached Level ${level}`), h('div.tiny', t.name)));
  if (!container.isConnected) { bannerBusy = false; bannerQueue.length = 0; return; }
  container.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => { el.remove(); nextBanner(); }, 350); }, big ? 4600 : 3400);
}

/** The live chat line for a Daily Flame (and level-ups). */
export function dfChatLine(m, cfg, onName) {
  const level = lvlOf(m.level), up = level > (parseInt(m.fromLevel, 10) || level);
  const perks = DF.perksFor(level, cfg);
  return h(`div.chat-line.df-line${up ? '.df-up' : ''}`, { 'data-chat': m.id, 'data-df-line': String(level) },
    raw(flameSvg(14)), levelChip(level), styleName(h('b', { onclick: onName }, m.name || 'Legend'), perks.nameColor),
    up ? `reached Level ${level} · ${DF.tierFor(level).name}` : 'sent their Daily Flame',
    m.streak > 1 ? h('span.df-line-streak', ` · ${m.streak}-day streak`) : null);
}

/* ═══════════ Creator management: my Daily Flame community ═══════════ */
// A creator can always read their own community, so a refusal means the rules aren't published yet.
const communityErr = e => (e?.code === 'permission-denied' ? S.NOT_CONFIGURED : errMsg(e));
export function renderCommunity(container, creatorId) {
  let sort = 'recent', alive = true, seq = 0;
  const stats = h('div.df-cstats', loader());
  const seg = h('div.seg.df-csort');
  const list = h('div.df-clist');
  mount(container, h('div.df-community',
    h('p.small.muted', 'Viewers send you one free Daily Flame a day while you\'re live. Each one builds their level (1–60) and streak with you. Only you can see this.'),
    stats, seg, list));
  const t = S.today();
  (async () => {
    try {
      const [s, top, streaks] = await Promise.all([S.communityStats(creatorId), S.communityMembers(creatorId, 'level', 1), S.communityMembers(creatorId, 'streak', 1)]);
      if (!alive) return;
      mount(stats,
        h('div', { 'data-df-stat': 'members' }, h('b', fmtNum(s.members)), h('span', 'Members')),
        h('div', { 'data-df-stat': 'today' }, h('b', fmtNum(s.today)), h('span', 'Daily Flames today')),
        h('div', { 'data-df-stat': 'top' }, h('b', top[0] ? `Lv ${top[0].level}` : '—'), h('span', 'Highest level')),
        h('div', { 'data-df-stat': 'streak' }, h('b', streaks[0]?.active ? `${streaks[0].active}d` : '—'), h('span', 'Longest active streak')));
    } catch (e) { if (alive) mount(stats, h('p.small.muted', { 'data-df-error': e.code || '1' }, communityErr(e))); }
  })();
  const paintSeg = () => mount(seg, [['recent', 'Activity'], ['level', 'Top levels'], ['streak', 'Streaks'], ['levelups', 'Level-ups']].map(([k, l]) =>
    h(`button${sort === k ? '.active' : ''}`, { type: 'button', 'data-df-sort': k, onclick: () => { sort = k; load(); } }, l)));
  async function load() {
    paintSeg(); mount(list, loader());
    const my = ++seq;
    try {
      if (sort === 'levelups') {
        const ups = await S.recentLevelUps(creatorId);
        if (!alive || my !== seq) return;
        if (!ups.length) return mount(list, empty({ icon: 'crown', title: 'No level-ups yet', text: 'When a viewer reaches a new level, it shows up here.' }));
        mount(list, ...ups.map(u => h('div.list-item.df-crow', { 'data-df-levelup-item': u.viewerId, onclick: () => navigate(`/legend/${u.viewerId}`) },
          avatar({ displayName: u.name, avatar: u.avatar }, 'md'),
          h('div.meta', h('div.name.truncate', u.name), h('div.sub', `Level ${u.fromLevel} → ${u.level} · ${DF.tierFor(lvlOf(u.level)).name}`)),
          levelChip(u.level), h('span.tiny.muted', timeAgo(u.at)))));
        return;
      }
      const members = await S.communityMembers(creatorId, sort);
      if (!alive || my !== seq) return;
      if (!members.length) return mount(list, empty({ icon: 'flame', title: 'No Daily Flames yet', text: 'Go live and your viewers can send their free Daily Flame. They appear here with their level and streak.' }));
      const cfg = S.config();
      mount(list, ...members.map(m => {
        const active = DF.activeStreak(m, t), perks = DF.perksFor(lvlOf(m.level), cfg);
        return h('div.list-item.df-crow', { 'data-df-member': m.viewerId, onclick: () => navigate(`/legend/${m.viewerId}`) },
          framedAvatar({ displayName: m.name, avatar: m.avatar }, 'md', perks.frame),
          h('div.meta',
            h('div.name.truncate', styleName(h('span', m.name), perks.nameColor), m.username ? h('span.muted', ` @${m.username}`) : null),
            h('div.sub', `${DF.tierFor(lvlOf(m.level)).name} · ${fmtNum(m.xp)} XP · ${m.total} Daily Flame${m.total === 1 ? '' : 's'}`),
            h('div.sub', { 'data-df-activity': '1' }, m.lastDay >= t ? 'Sent today' : m.lastDay === t - 1 ? 'Sent yesterday' : `Last sent ${dayLabel(m.lastDay)}`,
              active ? ` · ${active}-day streak` : '', m.bestStreak > 1 ? ` · best ${m.bestStreak}` : '')),
          levelChip(m.level));
      }));
    } catch (e) { if (alive && my === seq) mount(list, empty({ icon: 'shield', title: 'Couldn\'t load your community', text: communityErr(e) })); }
  }
  load();
  return () => { alive = false; };
}
export function openCommunitySheet(creatorId) {
  const body = h('div');
  let stop = () => {};
  const s = openSheet({ title: 'Daily Flame community', cls: 'sheet-tall df-sheet', content: body, onClose: () => stop() });
  s.panel.dataset.dfCommunity = '1';
  stop = renderCommunity(body, creatorId);
  return s;
}
