/**
 * daily-flame.js — THE DAILY FLAME: a creator-specific viewer loyalty system with 60 levels.
 *
 * Every viewer can send ONE free Daily Flame per day to each creator, inside that creator's
 * live. It earns XP with that creator only: a viewer can be Level 25 with one creator and
 * Level 8 with another. Consecutive days build a streak, and the streak adds bonus XP.
 * This is not a battle, a competition or a leaderboard.
 *
 * This file is pure data and math. It is shared by the app (services/daily-flame.js,
 * ui/daily-flame-ui.js) and the tests. The Firestore rules (the "THE DAILY FLAME" section of
 * firestore-wave.rules) enforce the same numbers on the server. DEFAULTS are copied there,
 * and tests/e2e-daily-flame.cjs checks that the two copies match.
 *
 * Adjusting without code changes: a founder can create the Firestore document
 * siteSettings/dailyFlame with any of these fields. The app and the rules both read it.
 *   enabled         false pauses Daily Flame everywhere
 *   baseXp          XP for a Daily Flame                         (default 10)
 *   streakBonusXp   extra XP per consecutive day                 (default 1)
 *   streakBonusCap  maximum number of bonus days                 (default 10, so 20 XP/day max)
 *   levelXp         60 increasing numbers starting at 0: the total XP needed for levels 1–60
 *   rewards         array of { id, type, name, desc, color, fx, enabled } merged over REWARDS
 *                   by id (add new rewards, rename them, or hide one with enabled: false)
 *
 * Daily reset: every day starts at 00:00 UTC for everyone (the server's clock decides), so
 * time zones can't be used to send twice. The app shows the reset in the viewer's local time.
 */

export const DAY_MS = 86400000;
export const MAX_LEVEL = 60;

/**
 * LEVEL_XP[i] = total XP needed to reach level i + 1 (so LEVEL_XP[0] = 0: everyone starts at Level 1).
 * Curve: the step from level L to L+1 costs round(10 + 2·(L−1) + 0.05·(L−1)²) XP, from 10 XP
 * at the start to 294 XP for the final level. With a Daily Flame every day (streak bonus included)
 * that is Level 10 in ~12 days, Level 20 in ~5 weeks, Level 40 in ~5 months and Level 60 in about a year.
 */
export const LEVEL_XP = [
  0, 10, 22, 36, 52, 71, 92, 116, 142, 171,
  203, 238, 276, 317, 361, 409, 460, 515, 573, 635,
  701, 771, 845, 923, 1005, 1092, 1183, 1279, 1379, 1484,
  1594, 1709, 1829, 1954, 2084, 2220, 2361, 2508, 2660, 2818,
  2982, 3152, 3328, 3510, 3698, 3893, 4094, 4302, 4516, 4737,
  4965, 5200, 5442, 5691, 5947, 6211, 6482, 6761, 7047, 7341,
];

/** Level groups (titles) and their colours. */
export const TIERS = [
  { id: 'starter',   name: 'Flame Starter',       from: 1,  to: 10, colors: ['#8fd3ff', '#2e7dff'] },
  { id: 'rising',    name: 'Rising Flame',        from: 11, to: 20, colors: ['#b8f3ff', '#25b9ff'] },
  { id: 'keeper',    name: 'Flame Keeper',        from: 21, to: 30, colors: ['#9dffd9', '#14b88a'] },
  { id: 'shadow',    name: 'Shadow Flame',        from: 31, to: 40, colors: ['#cdc4ff', '#5b3dff'] },
  { id: 'legendary', name: 'Legendary Flame',     from: 41, to: 50, colors: ['#ffe7a3', '#ff9f3d'] },
  { id: 'eternal',   name: 'Eternal Flame',       from: 51, to: 59, colors: ['#7fe3ff', '#a99bff', '#3ee6a8'] },
  { id: 'legend',    name: 'LEGEND OF THE FLAME', from: 60, to: 60, colors: ['#fff3c4', '#7fe3ff', '#a99bff', '#3ee6a8'] },
];

/**
 * Rewards are cosmetic and only count with the creator they were earned with.
 * The id says what unlocks it: "L15-…" unlocks at Level 15, "S7-…" at a 7-day best streak.
 * The server reads the requirement from the id, so new rewards need no rules change.
 * Types: badge · chat-badge · name-color · effect · frame · milestone · streak
 */
export const REWARDS = [
  { id: 'L1-starter-badge',     type: 'badge',      name: 'Flame Starter badge',       desc: 'Your first Daily Flame badge with this creator.' },
  { id: 'L3-chat-badge',        type: 'chat-badge', name: 'LIVE chat badge',            desc: 'Your Daily Flame level shows beside your name in this creator\'s LIVE chat.' },
  { id: 'L6-electric-name',     type: 'name-color', name: 'Electric name',              desc: 'Your name glows electric blue in this creator\'s chat.', color: '#4fb4ff' },
  { id: 'L10-milestone',        type: 'milestone',  name: 'Level 10 celebration',       desc: 'A milestone animation the whole live sees.' },
  { id: 'L11-rising-badge',     type: 'badge',      name: 'Rising Flame badge',         desc: 'The Rising Flame badge.' },
  { id: 'L15-ember-burst',      type: 'effect',     name: 'Ember Burst',                desc: 'Your Daily Flame lands with an ember burst everyone in the live can see.', fx: 'ember' },
  { id: 'L18-cyan-name',        type: 'name-color', name: 'Cyan glow name',             desc: 'Your name glows cyan in this creator\'s chat.', color: '#7fe3ff' },
  { id: 'L20-milestone',        type: 'milestone',  name: 'Level 20 celebration',       desc: 'A milestone animation the whole live sees.' },
  { id: 'L21-keeper-badge',     type: 'badge',      name: 'Flame Keeper badge',         desc: 'The Flame Keeper badge.' },
  { id: 'L25-keeper-frame',     type: 'frame',      name: 'Keeper frame',               desc: 'A neon frame around your profile picture in this creator\'s Daily Flame.', frame: 'keeper' },
  { id: 'L28-neon-name',        type: 'name-color', name: 'Neon name',                  desc: 'Your name glows neon green in this creator\'s chat.', color: '#3ee6a8' },
  { id: 'L30-milestone',        type: 'milestone',  name: 'Level 30 celebration',       desc: 'A milestone animation the whole live sees.' },
  { id: 'L31-shadow-badge',     type: 'badge',      name: 'Shadow Flame badge',         desc: 'The Shadow Flame badge.' },
  { id: 'L35-shadow-blaze',     type: 'effect',     name: 'Shadow Blaze',               desc: 'Your Daily Flame arrives in a violet shadow blaze.', fx: 'shadow' },
  { id: 'L38-shadow-name',      type: 'name-color', name: 'Shadow violet name',         desc: 'Your name glows shadow violet in this creator\'s chat.', color: '#b4a8ff' },
  { id: 'L40-milestone',        type: 'milestone',  name: 'Level 40 celebration',       desc: 'A milestone animation the whole live sees.' },
  { id: 'L41-legendary-badge',  type: 'badge',      name: 'Legendary Flame badge',      desc: 'The Legendary Flame badge.' },
  { id: 'L45-legendary-frame',  type: 'frame',      name: 'Legendary frame',            desc: 'A golden animated frame around your profile picture.', frame: 'legendary' },
  { id: 'L48-gold-name',        type: 'name-color', name: 'Legendary gold name',        desc: 'Your name shines gold in this creator\'s chat.', color: '#ffc861' },
  { id: 'L50-milestone',        type: 'milestone',  name: 'Level 50 celebration',       desc: 'A milestone animation the whole live sees.' },
  { id: 'L51-eternal-badge',    type: 'badge',      name: 'Eternal Flame badge',        desc: 'The Eternal Flame badge.' },
  { id: 'L55-eternal-inferno',  type: 'effect',     name: 'Eternal Inferno',            desc: 'Your Daily Flame erupts in a holographic inferno.', fx: 'eternal' },
  { id: 'L58-holo-name',        type: 'name-color', name: 'Holographic name',           desc: 'Your name shimmers holographic in this creator\'s chat.', color: 'holo' },
  { id: 'L60-legend-badge',     type: 'badge',      name: 'LEGEND OF THE FLAME badge',  desc: 'The legendary Level 60 badge. The highest honour in a creator\'s Daily Flame.' },
  { id: 'L60-legend-frame',     type: 'frame',      name: 'Legend crown frame',         desc: 'A holographic crowned frame around your profile picture.', frame: 'legend' },
  { id: 'L60-milestone',        type: 'milestone',  name: 'Legend of the Flame celebration', desc: 'The Level 60 celebration the whole live sees.' },
  { id: 'S3-spark',             type: 'streak',     name: 'Spark',                      desc: 'A 3-day Daily Flame streak.' },
  { id: 'S7-week-of-flame',     type: 'streak',     name: 'Week of Flame',              desc: 'A 7-day Daily Flame streak.' },
  { id: 'S14-unbroken',         type: 'streak',     name: 'Unbroken',                   desc: 'A 14-day Daily Flame streak.' },
  { id: 'S30-month-of-flame',   type: 'streak',     name: 'Month of Flame',             desc: 'A 30-day Daily Flame streak.' },
  { id: 'S60-devoted',          type: 'streak',     name: 'Devoted',                    desc: 'A 60-day Daily Flame streak.' },
  { id: 'S100-hundred-flames',  type: 'streak',     name: 'Hundred Flames',             desc: 'A 100-day Daily Flame streak.' },
  { id: 'S365-year-of-flame',   type: 'streak',     name: 'Year of Flame',              desc: 'A 365-day Daily Flame streak.' },
];

/** Defaults, mirrored in firestore-wave.rules. */
export const DEFAULTS = Object.freeze({ enabled: true, baseXp: 10, streakBonusXp: 1, streakBonusCap: 10, levelXp: LEVEL_XP });

const REWARD_ID = /^([LS])([0-9]{1,3})-[a-z0-9-]{1,40}$/;
/** What unlocks a reward, read from its id: { kind: 'level' | 'streak', n } (null if the id is malformed). */
export function rewardRequirement(id) {
  const m = REWARD_ID.exec(String(id || ''));
  return m ? { kind: m[1] === 'L' ? 'level' : 'streak', n: Number(m[2]) } : null;
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);
/** Merge siteSettings/dailyFlame (or null) over DEFAULTS, using the same fallbacks as the rules. */
export function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const levelXp = Array.isArray(r.levelXp) && r.levelXp.length === MAX_LEVEL && r.levelXp.every(isNum) ? r.levelXp.slice() : LEVEL_XP.slice();
  const byId = new Map(REWARDS.map(x => [x.id, { ...x }]));
  for (const x of Array.isArray(r.rewards) ? r.rewards : []) {
    if (!x || !rewardRequirement(x.id)) continue;
    byId.set(x.id, { ...(byId.get(x.id) || { type: 'badge', name: x.id, desc: '' }), ...x });
  }
  const rewards = [...byId.values()].filter(x => x.enabled !== false)
    .map(x => ({ ...x, ...rewardRequirement(x.id) }))
    .sort((a, b) => (a.kind === b.kind ? a.n - b.n : a.kind === 'level' ? -1 : 1));
  return {
    enabled: r.enabled !== false,
    baseXp: isNum(r.baseXp) ? r.baseXp : DEFAULTS.baseXp,
    streakBonusXp: isNum(r.streakBonusXp) ? r.streakBonusXp : DEFAULTS.streakBonusXp,
    streakBonusCap: isNum(r.streakBonusCap) ? r.streakBonusCap : DEFAULTS.streakBonusCap,
    levelXp,
    rewards,
  };
}

/** UTC day number (days since 1970-01-01) for a server-time instant. */
export const dayOf = ms => Math.floor(ms / DAY_MS);
/** The instant the next Daily Flame becomes available (next 00:00 UTC). */
export const nextResetAt = ms => (dayOf(ms) + 1) * DAY_MS;

/** XP for a Daily Flame sent on the given streak day (1 = first day). */
export function awardFor(streak, cfg = DEFAULTS) {
  return cfg.baseXp + cfg.streakBonusXp * Math.min(Math.max(0, streak - 1), cfg.streakBonusCap);
}

/** The level an XP total reaches. A level is never lost (even if the table is changed later). */
export function levelForXp(xp, cfg = DEFAULTS, prevLevel = 1) {
  const T = cfg.levelXp;
  let lvl = 1;
  while (lvl < T.length && xp >= T[lvl]) lvl++;
  return Math.min(T.length, Math.max(prevLevel, lvl));
}

export function tierFor(level) {
  return TIERS.find(t => level >= t.from && level <= t.to) || TIERS[0];
}

/** Progress of a member doc (or null: not started) towards the next level. */
export function progressOf(member, cfg = DEFAULTS) {
  const T = cfg.levelXp, max = T.length;
  const xp = member?.xp || 0;
  const level = member?.level || levelForXp(xp, cfg);
  const isMax = level >= max;
  const start = T[level - 1] ?? 0;
  const next = isMax ? null : T[level];
  const into = Math.max(0, xp - start);
  const span = isMax ? 1 : Math.max(1, next - start);
  return {
    level, xp, isMax, maxLevel: max, levelStartXp: start, nextLevelXp: next,
    intoLevel: into, levelSpan: isMax ? 0 : span,
    toNext: isMax ? 0 : Math.max(0, next - xp),
    pct: isMax ? 1 : Math.min(1, into / span),
    toMax: Math.max(0, T[max - 1] - xp),
  };
}

/** The streak that is still alive today (a missed UTC day breaks it). */
export function activeStreak(member, today) {
  if (!member) return 0;
  return member.lastDay >= today - 1 ? member.streak || 0 : 0;
}
export const canSendToday = (member, today) => !member || !(member.lastDay >= today);
/** Streak the next Daily Flame would make. */
export const nextStreak = (member, today) => (member && member.lastDay === today - 1 ? (member.streak || 0) + 1 : 1);

export function isUnlocked(reward, level, bestStreak) {
  return reward.kind === 'level' ? level >= reward.n : (bestStreak || 0) >= reward.n;
}
export function unlockedRewards(level, bestStreak, cfg = DEFAULTS) {
  return rewardsOf(cfg).filter(r => isUnlocked(r, level, bestStreak));
}
/** The next level reward after `level` (null at the top). */
export function nextReward(level, cfg = DEFAULTS) {
  return rewardsOf(cfg).find(r => r.kind === 'level' && r.n > level) || null;
}
export function nextStreakReward(bestStreak, cfg = DEFAULTS) {
  return rewardsOf(cfg).find(r => r.kind === 'streak' && r.n > (bestStreak || 0)) || null;
}
function rewardsOf(cfg) {
  return cfg.rewards || normalizeConfig(null).rewards;
}

/** Cosmetics a level grants with a creator: the latest unlocked of each kind. */
export function perksFor(level, cfg = DEFAULTS) {
  const got = unlockedRewards(level || 0, 0, cfg).filter(r => r.kind === 'level');
  const last = type => got.filter(r => r.type === type).at(-1) || null;
  return {
    badge: last('badge'),
    chatBadge: !!last('chat-badge'),
    nameColor: last('name-color')?.color || null,
    frame: last('frame')?.frame || null,
    effect: last('effect')?.fx || null,
  };
}

const clip = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');
/**
 * Everything one Daily Flame writes, given the viewer's current member doc (or null).
 * `now` is the value for timestamp fields (serverTimestamp() in the app); `have` is the set of
 * reward ids already recorded. Throws { code: 'df/already-sent' } if today's is already sent.
 * Returns { member, claim, levelUp, levelUpId, rewards, announce, summary }.
 */
export function planClaim(prev, { day, cfg = DEFAULTS, creatorId, viewer, now, have = new Set() }) {
  if (prev && prev.lastDay >= day) throw Object.assign(new Error('Daily Flame already sent today'), { code: 'df/already-sent' });
  const streak = nextStreak(prev, day);
  const award = awardFor(streak, cfg);
  const prevLevel = prev ? prev.level : 1;
  const xp = (prev ? prev.xp : 0) + award;
  const level = levelForXp(xp, cfg, prevLevel);
  const bestStreak = Math.max(prev?.bestStreak || 0, streak);
  const name = clip(viewer.name, 60) || 'Legend';
  const avatar = viewer.avatar && viewer.avatar.length <= 600 ? viewer.avatar : '';
  const member = {
    creatorId, viewerId: viewer.uid, name, username: clip(viewer.username, 40), avatar,
    xp, level, prevLevel, streak, bestStreak, lastDay: day, firstDay: prev ? prev.firstDay : day,
    total: (prev ? prev.total : 0) + 1, lastAward: award, lastAt: now, createdAt: prev ? prev.createdAt : now,
  };
  const claim = {
    creatorId, viewerId: viewer.uid, day, award, streak,
    xpBefore: xp - award, xpAfter: xp, levelBefore: prevLevel, levelAfter: level, at: now,
  };
  const leveledUp = level > prevLevel;
  const levelUp = leveledUp ? { creatorId, viewerId: viewer.uid, name, avatar, fromLevel: prevLevel, level, at: now } : null;
  const unlocked = unlockedRewards(level, bestStreak, cfg);
  const before = new Set(prev ? unlockedRewards(prevLevel, prev.bestStreak || 0, cfg).map(r => r.id) : []);
  const announce = { type: 'dailyFlame', userId: viewer.uid, name, avatar, level, fromLevel: prevLevel, streak, award, text: '', createdAt: now };
  return {
    member, claim, levelUp, levelUpId: leveledUp ? `${viewer.uid}_${String(level).padStart(2, '0')}` : null,
    // unlock records still missing: what this Daily Flame unlocked first, then older ones
    // (at most MAX_REWARD_WRITES per Daily Flame; the rest are backfilled later)
    rewards: [...unlocked.filter(r => !before.has(r.id)), ...unlocked.filter(r => before.has(r.id))]
      .filter(r => !have.has(r.id)).slice(0, MAX_REWARD_WRITES).map(r => r.id),
    announce,
    summary: {
      day, award, streak, bestStreak, xp, levelBefore: prevLevel, level, leveledUp,
      newRewards: unlocked.filter(r => !before.has(r.id)), // unlocked by this Daily Flame
      isMax: level >= cfg.levelXp.length,
    },
  };
}
/** Reward records written per transaction (keeps each request well inside Firestore's rules limits). */
export const MAX_REWARD_WRITES = 6;

/** Milestone levels get a bigger celebration (and notify the creator). */
export const isMilestone = level => level % 10 === 0 || level === MAX_LEVEL;
