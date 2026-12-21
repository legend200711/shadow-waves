/**
 * daily-flame-rules.cjs — THE DAILY FLAME without a browser.
 *  A. the 60-level math in shared/daily-flame.js
 *  B. the real Firestore rules in the emulator, through the Firebase SDK: atomic claims, one per
 *     viewer per creator per UTC day (also under concurrency), streaks, every level 1→60, the
 *     Level 60 cap, rewards, tampering, privacy, independence of creators, config overrides,
 *     persistence across sign-out / sign-in.
 * Run: TOOLS_DIR=… node legends/tests/daily-flame-rules.cjs   (emulators must be running)
 */
const path = require('path');
const fs = require('fs');
const H = require('./harness.cjs');
const NM = path.join(process.env.TOOLS_DIR || '', 'node_modules');
const { initializeApp, deleteApp } = require(`${NM}/firebase/app`);
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } = require(`${NM}/firebase/auth`);
const F = require(`${NM}/firebase/firestore`);
F.setLogLevel('silent'); // the denials below are expected

let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const CONFIG = { apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com', appId: '1:1:web:1' };
const C = 'dailyFlameCommunities';
let appN = 0, creatorN = 0;
const outcome = p => p.then(() => 'ok', e => (e.code === 'permission-denied' ? 'denied' : `${e.code || 'error'}: ${e.message}`));

async function connect(email, create, name) {
  const app = initializeApp(CONFIG, `app${++appN}`);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = F.getFirestore(app); F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const cred = await (create ? createUserWithEmailAndPassword : signInWithEmailAndPassword)(auth, email, 'Legend123!');
  return { app, auth, db, uid: cred.user.uid, name, email };
}
const user = name => connect(`${name.toLowerCase().replace(/\W/g, '')}${appN + 1}@test.dev`, true, name);

(async () => {
  const DF = await import('../shared/daily-flame.js');
  const cfg = DF.normalizeConfig(null);
  const T = DF.LEVEL_XP;
  const today = DF.dayOf(Date.now());
  if (DF.nextResetAt(Date.now()) - Date.now() < 120000) { console.log('Too close to 00:00 UTC — the day would change mid-test. Run again in 2 minutes.'); process.exit(2); }

  /* ══════════ A. The 60-level math ══════════ */
  ok(T.length === 60 && T[0] === 0, 'exactly 60 levels, Level 1 at 0 XP');
  const steps = T.slice(1).map((x, i) => x - T[i]);
  ok(steps.every((s, i) => s > 0 && (i === 0 || s >= steps[i - 1])), `every level costs at least as much as the one before (${steps[0]} → ${steps.at(-1)} XP)`);
  ok(T.every((x, i) => DF.levelForXp(x, cfg) === i + 1 && (i === 0 || DF.levelForXp(x - 1, cfg) === i)), 'each level starts exactly at its XP threshold (all 60 boundaries)');
  ok(DF.levelForXp(1e9, cfg) === 60 && DF.progressOf({ xp: 1e9, level: 60 }, cfg).isMax, 'XP beyond the table stays at Level 60 (max)');
  ok([[1, 10], [2, 11], [5, 14], [11, 20], [12, 20], [365, 20]].every(([s, x]) => DF.awardFor(s, cfg) === x), 'XP per Daily Flame: 10, +1 per streak day, capped at 20');
  const p1 = DF.planClaim(null, { day: today, cfg, creatorId: 'c', viewer: { uid: 'v', name: 'V' }, now: 0 });
  ok(p1.member.xp === 10 && p1.member.level === 2 && p1.member.streak === 1 && p1.summary.leveledUp, 'first Daily Flame: 10 XP, Level 2, streak 1');
  let threw = null; try { DF.planClaim(p1.member, { day: today, cfg, creatorId: 'c', viewer: { uid: 'v' }, now: 0 }); } catch (e) { threw = e.code; }
  ok(threw === 'df/already-sent', 'a second Daily Flame on the same day is refused');
  const next = DF.planClaim({ ...p1.member, bestStreak: 9 }, { day: today + 1, cfg, creatorId: 'c', viewer: { uid: 'v' }, now: 0 });
  ok(next.member.streak === 2 && next.summary.award === 11 && next.member.bestStreak === 9, 'next day continues the streak (+1 XP) and keeps the best streak');
  const gap = DF.planClaim({ ...p1.member, streak: 7, bestStreak: 7 }, { day: today + 2, cfg, creatorId: 'c', viewer: { uid: 'v' }, now: 0 });
  ok(gap.member.streak === 1 && gap.summary.award === 10 && gap.member.bestStreak === 7, 'missing a day resets the streak to 1, best streak preserved');
  ok(DF.activeStreak({ lastDay: today - 1, streak: 4 }, today) === 4 && DF.activeStreak({ lastDay: today - 2, streak: 4 }, today) === 0, 'a streak is shown as broken once a day is missed');
  const harder = DF.normalizeConfig({ levelXp: T.map(x => x * 3) });
  ok(DF.levelForXp(200, harder, 10) === 10, 'a later, harder table never demotes anyone');
  const got = DF.unlockedRewards(15, 7, cfg).map(r => r.id);
  ok(got.includes('L15-ember-burst') && !got.includes('L18-cyan-name') && got.includes('S7-week-of-flame') && !got.includes('S14-unbroken'), 'rewards unlock by level and by best streak');
  const pk = l => DF.perksFor(l, cfg);
  ok(!pk(2).chatBadge && pk(3).chatBadge && pk(6).nameColor === '#4fb4ff' && pk(48).nameColor === '#ffc861' && pk(25).frame === 'keeper' && pk(60).frame === 'legend' && pk(15).effect === 'ember' && pk(60).badge.id === 'L60-legend-badge',
    'perks: chat badge from L3, name colours, frames, effects, the Level 60 legendary badge');
  ok(DF.nextReward(15, cfg)?.id === 'L18-cyan-name' && DF.nextReward(60, cfg) === null, 'next reward / none left at Level 60');
  const added = DF.normalizeConfig({ rewards: [{ id: 'L7-test-glow', type: 'name-color', name: 'Test glow', color: '#fff' }, { id: 'L6-electric-name', enabled: false }, { id: 'bogus' }] });
  ok(added.rewards.some(r => r.id === 'L7-test-glow' && r.n === 7) && !added.rewards.some(r => r.id === 'L6-electric-name' || r.id === 'bogus'), 'rewards are configurable: add, hide, malformed ids ignored');
  ok(DF.normalizeConfig({ levelXp: [1, 2, 3] }).levelXp.length === 60, 'an invalid level table falls back to the default (as the rules do)');
  ok(DF.TIERS.map(t => `${t.from}-${t.to}:${t.name}`).join('|') === '1-10:Flame Starter|11-20:Rising Flame|21-30:Flame Keeper|31-40:Shadow Flame|41-50:Legendary Flame|51-59:Eternal Flame|60-60:LEGEND OF THE FLAME', 'level titles match the spec');
  const rules = fs.readFileSync(path.join(__dirname, '../../firestore-wave.rules'), 'utf8');
  const rulesTable = JSON.parse('[' + /function dfLevels\(cfg\) \{[\s\S]*?: \[([\d,\s]+)\];/.exec(rules)[1] + ']');
  const num = k => Number(new RegExp(`cfg\\.get\\('${k}', (\\d+)\\)`).exec(rules)[1]);
  ok(JSON.stringify(rulesTable) === JSON.stringify(T) && num('baseXp') === DF.DEFAULTS.baseXp && num('streakBonusXp') === DF.DEFAULTS.streakBonusXp && num('streakBonusCap') === DF.DEFAULTS.streakBonusCap,
    'the server rules use exactly the same level table and XP numbers as the app');

  /* ══════════ B. The server ══════════ */
  await H.resetEmulators();
  const room = id => H.adminSet(`liveRooms/${id}`, { hostId: id, hostName: `Creator ${id.slice(0, 4)}`, status: 'live', engine: 'livekit', title: 'Test live', seats: {}, mutedUids: [], viewers: 0, flames: 0 });
  const freshCreator = async () => { const id = `creator${++creatorN}`; await room(id); return id; };
  const memberRef = (u, c, v = u.uid) => F.doc(u.db, C, c, 'members', v);
  const viewer = u => ({ uid: u.uid, name: u.name, username: u.name.toLowerCase().replace(/\W/g, ''), avatar: '' });
  /** One Daily Flame, written exactly like services/daily-flame.js (tamper() edits it before writing). */
  async function claim(u, creatorId, { tamper, skip = {}, announce = true, conf = cfg } = {}) {
    const have = new Set((await F.getDocs(F.collection(u.db, C, creatorId, 'members', u.uid, 'rewards')).catch(() => ({ docs: [] }))).docs.map(d => d.id));
    return F.runTransaction(u.db, async tx => {
      const ref = memberRef(u, creatorId);
      const snap = await tx.get(ref);
      const plan = DF.planClaim(snap.exists() ? snap.data() : null, { day: DF.dayOf(Date.now()), cfg: conf, creatorId, viewer: viewer(u), now: F.serverTimestamp(), have });
      tamper?.(plan);
      if (!skip.member) tx.set(ref, plan.member);
      if (!skip.claim) tx.set(F.doc(u.db, C, creatorId, 'members', u.uid, 'claims', String(plan.claim.day)), plan.claim);
      if (plan.levelUp && !skip.levelUp) tx.set(F.doc(u.db, C, creatorId, 'levelUps', plan.levelUpId), plan.levelUp);
      if (!skip.rewards) for (const id of plan.rewards) tx.set(F.doc(u.db, C, creatorId, 'members', u.uid, 'rewards', id), { rewardId: id, at: F.serverTimestamp() });
      if (announce) tx.set(F.doc(F.collection(u.db, 'liveRooms', creatorId, 'liveMessages')), plan.announce);
      return plan.summary;
    });
  }
  async function seed(creatorId, u, m) {
    await H.adminSet(`${C}/${creatorId}/members/${u.uid}`, {
      creatorId, viewerId: u.uid, name: u.name, username: viewer(u).username, avatar: '',
      xp: 0, level: 1, prevLevel: 1, streak: 1, bestStreak: 1, lastDay: today - 1, firstDay: today - 40, total: 1, lastAward: 10,
      lastAt: new Date(Date.now() - 86400000), createdAt: new Date(Date.now() - 40 * 86400000), ...m,
    });
  }
  const read = async (u, p) => { const s = await F.getDoc(F.doc(u.db, p)); return s.exists() ? s.data() : null; };

  const A = await user('Creator Ari'), B = await user('Creator Bo');
  await room(A.uid); await room(B.uid);
  const V = [];
  for (let i = 1; i <= 8; i++) V.push(await user(`Viewer ${i}`));
  const [V1, V2] = V;

  // 1. A Daily Flame
  const s1 = await claim(V1, A.uid);
  const m1 = await read(V1, `${C}/${A.uid}/members/${V1.uid}`);
  ok(m1 && m1.xp === 10 && m1.level === 2 && m1.streak === 1 && m1.total === 1 && m1.lastDay === today && s1.leveledUp, 'Daily Flame accepted: 10 XP, Level 2, streak 1');
  const c1 = await read(V1, `${C}/${A.uid}/members/${V1.uid}/claims/${today}`);
  ok(c1 && c1.award === 10 && c1.xpBefore === 0 && c1.xpAfter === 10 && c1.levelBefore === 1 && c1.levelAfter === 2 && c1.at, 'participation record: day, time, XP before/after, levels');
  ok(!!(await read(A, `${C}/${A.uid}/levelUps/${V1.uid}_02`)), 'level history record for Level 2');
  ok(!!(await read(V1, `${C}/${A.uid}/members/${V1.uid}/rewards/L1-starter-badge`)), 'reward unlocked: Flame Starter badge');
  const line = (await H.adminList(`liveRooms/${A.uid}/liveMessages`)).find(m => m.type === 'dailyFlame' && m.userId === V1.uid);
  ok(line && line.level === 2 && line.fromLevel === 1 && line.award === 10, 'the live chat gets a Daily Flame line with the level-up');

  // 2. Duplicates: the app refuses, and so does the server when the app is bypassed
  ok((await outcome(claim(V1, A.uid))).includes('df/already-sent'), 'second Daily Flame the same day: refused by the app');
  const rawDup = await outcome(F.runTransaction(V1.db, async tx => {
    const m = (await tx.get(memberRef(V1, A.uid))).data();
    tx.set(memberRef(V1, A.uid), { ...m, xp: m.xp + 11, streak: 2, bestStreak: 2, total: 2, lastAward: 11, prevLevel: m.level, lastAt: F.serverTimestamp() });
    tx.set(F.doc(V1.db, C, A.uid, 'members', V1.uid, 'claims', String(today) + 'b'), { creatorId: A.uid });
  }));
  ok(rawDup === 'denied', `second Daily Flame the same day: refused by the server (${rawDup})`);

  // 3. Simultaneous duplicate requests from one viewer: exactly one wins
  const dup = await Promise.all(Array.from({ length: 5 }, () => outcome(claim(V2, A.uid))));
  const m2 = await read(V2, `${C}/${A.uid}/members/${V2.uid}`);
  const claims2 = await F.getDocs(F.collection(V2.db, C, A.uid, 'members', V2.uid, 'claims'));
  ok(dup.filter(x => x === 'ok').length === 1 && m2.total === 1 && m2.xp === 10 && claims2.size === 1, `5 simultaneous requests → 1 Daily Flame (${dup.join(', ')})`);

  // 4. Many viewers at the same moment
  const many = await Promise.all(V.slice(2).map(u => outcome(claim(u, A.uid))));
  ok(many.every(x => x === 'ok'), `${many.length} viewers send at the same moment: all accepted (${[...new Set(many)].join(', ')})`);
  ok((await F.getCountFromServer(F.collection(A.db, C, A.uid, 'members'))).data().count === 8, 'creator\'s community counts 8 members');

  // 5. Creators are independent
  await claim(V1, B.uid);
  const mA = await read(V1, `${C}/${A.uid}/members/${V1.uid}`), mB = await read(V1, `${C}/${B.uid}/members/${V1.uid}`);
  ok(mA.xp === 10 && mA.total === 1 && mB.xp === 10 && mB.total === 1, 'Daily Flame to creator B is separate from creator A (same day allowed, A unchanged)');
  const cIndep = await freshCreator();
  await seed(cIndep, V1, { xp: T[24] + 3, level: 25, prevLevel: 24, lastDay: today - 1, streak: 3, bestStreak: 3, total: 40 });
  await claim(V1, cIndep);
  ok((await read(V1, `${C}/${cIndep}/members/${V1.uid}`)).level === 25 && (await read(V1, `${C}/${B.uid}/members/${V1.uid}`)).level === 2, 'Level 25 with one creator, Level 2 with another');

  // 6. Eligibility
  const notLive = `creator${++creatorN}`;
  await H.adminSet(`liveRooms/${notLive}`, { hostId: notLive, status: 'ended', engine: 'livekit', seats: {}, mutedUids: [] });
  ok(await outcome(claim(V1, notLive)) === 'denied', 'refused while the creator is not live');
  ok(await outcome(claim(V1, `creator${++creatorN}`)) === 'denied', 'refused for a creator with no live room');
  ok(await outcome(claim(A, A.uid)) === 'denied', 'a creator can\'t send a Daily Flame to themselves');
  const blocked = await freshCreator();
  await H.adminSet(`waveBlocks/${blocked}_${V2.uid}`, { blockerId: blocked, blockedId: V2.uid });
  ok(await outcome(claim(V2, blocked)) === 'denied', 'refused when the creator has blocked the viewer');

  // 7. Streaks
  const cs = await freshCreator();
  await seed(cs, V1, { xp: 100, level: DF.levelForXp(100, cfg), prevLevel: 7, streak: 4, bestStreak: 6, lastDay: today - 1, total: 9 });
  const st1 = await claim(V1, cs);
  let ms = await read(V1, `${C}/${cs}/members/${V1.uid}`);
  ok(st1.streak === 5 && st1.award === 14 && ms.xp === 114 && ms.bestStreak === 6 && ms.total === 10, 'consecutive day: streak 4 → 5, +14 XP, best stays 6');
  const cs2 = await freshCreator();
  await seed(cs2, V1, { xp: 300, level: DF.levelForXp(300, cfg), prevLevel: 13, streak: 9, bestStreak: 9, lastDay: today - 3, total: 30 });
  const st2 = await claim(V1, cs2);
  ms = await read(V1, `${C}/${cs2}/members/${V1.uid}`);
  ok(st2.streak === 1 && st2.award === 10 && ms.bestStreak === 9 && ms.xp === 310, 'missed days: streak resets to 1, best 9 kept, +10 XP');
  const cs3 = await freshCreator();
  await seed(cs3, V1, { xp: 2000, level: DF.levelForXp(2000, cfg), prevLevel: 34, streak: 13, bestStreak: 13, lastDay: today - 1, total: 120 });
  await claim(V1, cs3);
  ms = await read(V1, `${C}/${cs3}/members/${V1.uid}`);
  ok(ms.streak === 14 && ms.lastAward === 20 && ms.bestStreak === 14, 'long streak: bonus capped (20 XP), new best streak 14');
  ok(!!(await read(V1, `${C}/${cs3}/members/${V1.uid}/rewards/S14-unbroken`)), 'streak achievement unlocked: Unbroken (14 days)');

  // 8. Every level, 1 → 60 (and staying put just below each threshold)
  const t0 = Date.now();
  const levelResults = [];
  for (let L = 1; L < 60; L += 6) { // 6 creators at a time
    await Promise.all(Array.from({ length: Math.min(6, 60 - L) }, (_, k) => L + k).map(async lv => {
      const up = await freshCreator(), stay = await freshCreator();
      await seed(up, V2, { xp: T[lv] - 10, level: lv, prevLevel: Math.max(1, lv - 1), lastDay: today - 2, streak: 3, bestStreak: 3 });
      await seed(stay, V2, { xp: T[lv] - 11, level: lv, prevLevel: Math.max(1, lv - 1), lastDay: today - 2, streak: 3, bestStreak: 3 });
      const [a, b] = await Promise.all([outcome(claim(V2, up)), outcome(claim(V2, stay))]);
      const [mu, mst] = await Promise.all([read(V2, `${C}/${up}/members/${V2.uid}`), read(V2, `${C}/${stay}/members/${V2.uid}`)]);
      const lu = await read(V2, `${C}/${up}/levelUps/${V2.uid}_${String(lv + 1).padStart(2, '0')}`);
      levelResults[lv] = a === 'ok' && b === 'ok' && mu.level === lv + 1 && mu.xp === T[lv] && mst.level === lv && lu?.fromLevel === lv && lu?.level === lv + 1;
      if (!levelResults[lv]) console.log(`   level ${lv}: up=${a} stay=${b} → ${mu?.level}/${mst?.level} levelUp=${!!lu}`);
    }));
  }
  const bad = levelResults.map((x, i) => (i >= 1 && !x ? i : null)).filter(Boolean);
  ok(bad.length === 0, `all 60 levels: each threshold reaches the next level, 1 XP short stays (${Date.now() - t0} ms)${bad.length ? ' failed at ' + bad : ''}`);

  // 9. Level 60 is the maximum
  const cmax = await freshCreator();
  await seed(cmax, V1, { xp: T[59] + 500, level: 60, prevLevel: 60, lastDay: today - 1, streak: 20, bestStreak: 20, total: 400 });
  const smax = await claim(V1, cmax);
  const mmax = await read(V1, `${C}/${cmax}/members/${V1.uid}`);
  ok(smax.level === 60 && mmax.level === 60 && mmax.xp === T[59] + 520 && !smax.leveledUp, 'Level 60: XP still counts, level stays 60');
  const c61 = await freshCreator();
  await seed(c61, V1, { xp: T[59] + 500, level: 60, prevLevel: 60, lastDay: today - 1, streak: 20, bestStreak: 20, total: 400 });
  ok(await outcome(claim(V1, c61, { tamper: p => { p.member.level = 61; p.claim.levelAfter = 61; p.announce.level = 61; } })) === 'denied', 'Level 61 is refused by the server');

  // 10. Rewards
  const crw = await freshCreator();
  await seed(crw, V1, { xp: T[14] - 10, level: 14, prevLevel: 13, lastDay: today - 2, streak: 2, bestStreak: 2 });
  await Promise.all(DF.unlockedRewards(14, 2, cfg).map(r => H.adminSet(`${C}/${crw}/members/${V1.uid}/rewards/${r.id}`, { rewardId: r.id, at: new Date() })));
  const srw = await claim(V1, crw);
  const recs = (await F.getDocs(F.collection(V1.db, C, crw, 'members', V1.uid, 'rewards'))).docs.map(d => d.id);
  ok(srw.level === 15 && srw.newRewards.map(r => r.id).join() === 'L15-ember-burst' && recs.includes('L15-ember-burst') && !recs.includes('L18-cyan-name'), 'reaching Level 15 unlocks exactly Ember Burst');
  const rw = id => outcome(F.setDoc(F.doc(V1.db, C, crw, 'members', V1.uid, 'rewards', id), { rewardId: id, at: F.serverTimestamp() }));
  ok(await rw('L18-cyan-name') === 'denied' && await rw('L60-legend-badge') === 'denied' && await rw('S7-week-of-flame') === 'denied', 'rewards above your level or best streak are refused');
  ok(await rw('L12-anything') === 'ok', 'a reward you have reached can be recorded (backfill)');
  ok(await outcome(F.setDoc(F.doc(V1.db, C, crw, 'members', V1.uid, 'rewards', 'L1-starter-badge'), { rewardId: 'L1-starter-badge', at: F.serverTimestamp() })) === 'denied', 'unlock records can\'t be rewritten');

  // 11. Tampering: every number is checked by the server
  const tamperCases = [
    ['inflated XP', p => { p.member.xp += 50; p.claim.xpAfter += 50; p.claim.xpBefore += 50; }],
    ['inflated award', p => { p.member.lastAward = 30; p.member.xp += 20; }],
    ['level too high', p => { p.member.level += 1; p.claim.levelAfter += 1; p.announce.level += 1; if (p.levelUp) p.levelUp.level += 1; }],
    ['level not raised when XP crosses', p => { p.member.level = p.member.prevLevel; p.claim.levelAfter = p.member.prevLevel; }],
    ['forged streak', p => { p.member.streak = 10; p.member.bestStreak = 10; p.claim.streak = 10; p.announce.streak = 10; }],
    ['forged best streak', p => { p.member.bestStreak = 99; }],
    ['forged total', p => { p.member.total = 50; }],
    ['future day', p => { p.member.lastDay += 1; p.claim.day += 1; }],
    ['wrong creator in the record', p => { p.member.creatorId = 'someone-else'; }],
    ['extra field', p => { p.member.vip = true; }],
    ['history record with other numbers', p => { p.claim.xpAfter += 5; }],
    ['level-up record that misstates the level', p => { if (p.levelUp) p.levelUp.fromLevel = 0; else p.levelUp = { x: 1 }; }],
    ['chat line claiming another level', p => { p.announce.level = 55; }],
    ['chat line under another name', p => { p.announce.name = 'Creator Ari'; }],
  ];
  for (const [label, tamper] of tamperCases) {
    const ct = await freshCreator();
    ok(await outcome(claim(V1, ct, { tamper })) === 'denied', `tampering refused: ${label}`);
  }
  const ctSkip = await freshCreator();
  ok(await outcome(claim(V1, ctSkip, { skip: { claim: true } })) === 'denied', 'tampering refused: progress without its daily record');
  ok(await outcome(claim(V1, ctSkip, { skip: { member: true } })) === 'denied', 'tampering refused: a daily record without progress');
  ok(await outcome(claim(V1, ctSkip)) === 'ok', '…and the honest Daily Flame then goes through');
  ok(await outcome(F.setDoc(F.doc(V1.db, C, ctSkip, 'levelUps', `${V1.uid}_05`), { creatorId: ctSkip, viewerId: V1.uid, name: V1.name, avatar: '', fromLevel: 2, level: 5, at: F.serverTimestamp() })) === 'denied', 'a level-up can\'t be invented later');
  ok(await outcome(F.addDoc(F.collection(V1.db, 'liveRooms', A.uid, 'liveMessages'), { type: 'dailyFlame', userId: V1.uid, name: V1.name, avatar: '', level: 2, fromLevel: 1, streak: 1, award: 10, text: '', createdAt: F.serverTimestamp() })) === 'denied', 'a "sent their Daily Flame" line can\'t be posted without sending one');
  ok(await outcome(F.updateDoc(memberRef(V1, A.uid), { xp: 9999 })) === 'denied', 'progress can\'t be edited');
  ok(await outcome(F.deleteDoc(memberRef(V1, A.uid))) === 'denied', 'progress can\'t be deleted');
  ok(await outcome(F.setDoc(memberRef(V2, B.uid, V1.uid), { x: 1 })) === 'denied', 'nobody can write another viewer\'s progress');

  // 12. Chat badge level must be real
  const chat = (u, extra) => outcome(F.addDoc(F.collection(u.db, 'liveRooms', A.uid, 'liveMessages'), { type: 'chat', userId: u.uid, name: u.name, avatar: '', text: 'hi', createdAt: F.serverTimestamp(), ...extra }));
  ok(await chat(V1, { dfLevel: 2 }) === 'ok', 'chat with your real Daily Flame level → allowed');
  ok(await chat(V1, { dfLevel: 40 }) === 'denied', 'chat claiming a higher level → refused');
  ok(await chat(V1, {}) === 'ok', 'plain chat unchanged');

  // 13. Privacy: viewers see their own progress, creators their own community
  ok(await outcome(F.getDoc(memberRef(V2, A.uid, V1.uid))) === 'denied', 'a viewer can\'t read another viewer\'s progress');
  ok(await outcome(F.getDocs(F.collection(V2.db, C, A.uid, 'members'))) === 'denied', 'a viewer can\'t list the creator\'s community');
  ok(await outcome(F.getDocs(F.collection(A.db, C, A.uid, 'members'))) === 'ok', 'the creator can list their community');
  ok(await outcome(F.getDocs(F.collection(B.db, C, A.uid, 'members'))) === 'denied', 'another creator can\'t read it');
  ok(await outcome(F.getDocs(F.collection(V2.db, C, A.uid, 'members', V1.uid, 'claims'))) === 'denied', 'participation history is private');
  ok(await outcome(F.getDocs(F.query(F.collection(V1.db, C, A.uid, 'levelUps'), F.where('viewerId', '==', V1.uid)))) === 'ok'
    && await outcome(F.getDocs(F.collection(V1.db, C, A.uid, 'levelUps'))) === 'denied', 'level history: your own yes, everyone\'s no');
  ok(await outcome(F.getDocs(F.query(F.collection(A.db, C, A.uid, 'members'), F.orderBy('xp', 'desc'), F.limit(5)))) === 'ok'
    && await outcome(F.getDocs(F.query(F.collection(A.db, C, A.uid, 'levelUps'), F.orderBy('at', 'desc'), F.limit(5)))) === 'ok', 'creator dashboard queries run (single-field, no index needed)');

  // 14. Persistence across sign-out / sign-in
  await signOut(V1.auth); await deleteApp(V1.app);
  const V1b = await connect(V1.email, false, V1.name);
  const again = await read(V1b, `${C}/${A.uid}/members/${V1b.uid}`);
  ok(V1b.uid === V1.uid && again && again.xp === 10 && again.level === 2 && again.lastDay === today, 'progress is still there after signing out and back in');
  ok((await outcome(claim(V1b, A.uid))).includes('df/already-sent'), '…and today still counts as sent');

  // 15. Configurable without code: siteSettings/dailyFlame
  const cfgDoc = 'siteSettings/dailyFlame';
  await H.adminSet(cfgDoc, { baseXp: 25, streakBonusXp: 5, streakBonusCap: 2 });
  const cc = await freshCreator();
  const conf25 = DF.normalizeConfig({ baseXp: 25, streakBonusXp: 5, streakBonusCap: 2 });
  ok(await outcome(claim(V2, cc)) === 'denied', 'after a config change, the old XP numbers are refused');
  const sc = await claim(V2, cc, { conf: conf25 });
  ok(sc.award === 25 && sc.level === 3, 'the new numbers from siteSettings/dailyFlame apply (25 XP → Level 3)');
  await H.adminSet(cfgDoc, { levelXp: T.map((x, i) => i * 5) });
  const cl = await freshCreator();
  const sl = await claim(V2, cl, { conf: DF.normalizeConfig({ levelXp: T.map((x, i) => i * 5) }) });
  ok(sl.level === 3, 'a custom level table from siteSettings/dailyFlame applies (10 XP → Level 3)');
  await H.adminSet(cfgDoc, { enabled: false });
  ok(await outcome(claim(V2, await freshCreator())) === 'denied', 'enabled: false pauses the Daily Flame');
  await H.adminDelete(cfgDoc);
  ok(await outcome(claim(V2, await freshCreator())) === 'ok', 'removing the override restores the defaults');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
