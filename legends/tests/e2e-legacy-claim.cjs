/**
 * e2e-legacy-claim.cjs — accounts created by the classic Wave app must be able to
 * claim a Legend name on first LEGENDS sign-in (onboarding), whatever shape their
 * old users/{uid} doc has.
 */
const H = require('./harness.cjs');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 250) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  return (await r.json()).localId;
}
const legacyBase = (uid, extra = {}) => ({
  uid, displayName: 'Chris Tijerina', displayNameLower: 'chris tijerina', username: '', email: 'x@test.dev',
  avatar: '', bio: '', role: 'member', followers: [], following: [], followerCount: 0, followingCount: 0,
  isLive: false, liveRoomId: null, createdAt: new Date(), updatedAt: new Date(), ...extra,
});

const CASES = [
  ['classic sign-up profile (public email)', uid => legacyBase(uid)],
  ['founder role', uid => legacyBase(uid, { role: 'founder' })],
  ['no counters, followers array', uid => { const d = legacyBase(uid, { followers: ['a', 'b', 'c'], following: ['a'] }); delete d.followerCount; delete d.followingCount; return d; }],
  ['counter drift (count ≠ array)', uid => legacyBase(uid, { followers: ['a'], followerCount: 7, following: [], followingCount: 2 })],
  ['negative drifted counter', uid => legacyBase(uid, { followerCount: -1, followingCount: -3 })],
  ['null counters', uid => legacyBase(uid, { followerCount: null, followingCount: null })],
  ['null counters with followers', uid => legacyBase(uid, { followers: ['a', 'b'], followerCount: null, followingCount: null, postCount: null, giftCoinsReceived: null })],
  ['followers not a list', uid => legacyBase(uid, { followers: null, following: null, followerCount: null })],
  ['old username set', uid => legacyBase(uid, { username: 'christijerina46' })],
  ['social-bridge profile', uid => legacyBase(uid, { shadowNexusSocialUserId: 's1', linkedToShadowNexusSocial: true, username: 'chris' })],
  ['legacy postCount / likes fields', uid => legacyBase(uid, { postCount: 4, totalLikes: 9, videos: 3 })],
  ['no role field', uid => { const d = legacyBase(uid); delete d.role; return d; }],
  ['no profile doc at all', () => null],
];

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  let i = 0;
  for (const [label, make] of CASES) {
    i++;
    const email = `legacy${i}@test.dev`;
    const uid = await signUp(email);
    const doc = make(uid);
    if (doc) await H.adminSet(`users/${uid}`, doc);
    const { ctx, page } = await H.newUser(browser, { name: `legacy${i}` });
    await page.goto(H.appUrl('/auth/login'));
    await page.fill('#loginEmail', email); await page.fill('#loginPassword', 'Legend123!');
    await page.click('button[type=submit]');
    const onb = await until(() => page.evaluate(() => location.hash.startsWith('#/onboarding')));
    if (!onb) { ok(false, `${label}: reached onboarding`); await ctx.close(); continue; }
    if (!(await page.inputValue('#obName'))) await page.fill('#obName', 'Chris Tijerina');
    await page.fill('#obUsername', `legacy_user${i}`);
    await page.waitForTimeout(700);
    await page.click('button[type=submit]');
    const home = await until(() => page.evaluate(() => location.hash.startsWith('#/home')), 10000);
    const err = home ? '' : await page.evaluate(() => document.querySelector('.error-text')?.textContent || '');
    const after = await H.adminGet(`users/${uid}`);
    ok(!!home && after?.usernameLower === `legacy_user${i}`, `${label}: claim succeeds${err ? ` (error: ${err})` : ''}`);
    if (home) ok(typeof after.followerCount === 'number' && typeof after.followingCount === 'number', `${label}: counters are numbers (${after.followerCount}/${after.followingCount})`);
    await ctx.close();
  }
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
