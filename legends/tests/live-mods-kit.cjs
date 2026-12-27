/**
 * live-mods-kit.cjs — shared by the browser suites about LIVE MODERATORS (e2e-live-mods.cjs,
 * e2e-live-mods-shutdown.cjs, e2e-live-mods-screens.cjs): people on their own phones, going live,
 * and using the moderator dashboard by tapping what is on the screen, as a person does.
 *
 * `server()` and `direct()` are the opposite: what somebody could send with a changed app, past
 * every button, to check that the server and the security rules refuse it.
 */
const H = require('./harness.cjs');
const { feed, launchWith, upright, link, OUT } = require('./stage-check.cjs');

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 120) { const t = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() - t > ms) return null; await wait(step); } }
const PHONE = { width: 412, height: 915 };

/** In every page: keep the text of each short message shown. */
const noteToasts = () => {
  window.__toasts = [];
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('toast')) window.__toasts.push(n.textContent); }).observe(document, { childList: true, subtree: true });
};

async function kit() {
  const score = { passes: 0, fails: 0 };
  const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? score.passes++ : score.fails++; return !!c; };
  const section = t => console.log(`\n── ${t}`);
  await H.resetEmulators();
  const browser = await launchWith(feed('cohost-phone-cam', 360, 640)), people = [];

  async function mk(name, username, viewport = PHONE) {
    const x = await H.newUser(browser, { name: username, viewport });
    await x.ctx.addInitScript(upright); await x.ctx.addInitScript(noteToasts);
    await H.register(x.page, { name, username, email: `${username}@test.dev` }).catch(async e => {
      const says = await x.page.evaluate(() => `${location.hash} · ${document.querySelector('.error-text')?.textContent || 'no message'} · ${document.querySelector('button[type=submit]')?.textContent || 'no button'}`).catch(() => '?');
      await x.page.screenshot({ path: `${OUT}/sign-up-${username}.png` }).catch(() => {});
      throw new Error(`${name} couldn't sign up (${says}; ${JSON.stringify(x.page.errors).slice(0, 400)}): ${e.message.split('\n')[0]}`);
    });
    x.page.setDefaultTimeout(10000);
    Object.assign(x, { uid: await H.uidOf(x.page), name, username });
    people.push(x); return x;
  }
  const roomDoc = host => H.adminGet(`liveRooms/${host.uid}`);
  const messages = host => H.adminList(`liveRooms/${host.uid}/liveMessages`);
  const team = (host, rest = '') => `liveTeams/${host.uid}${rest && `/${rest}`}`;
  const liveKey = async host => Date.parse((await roomDoc(host)).startedAt);
  const inLive = async (host, rest) => team(host, `lives/${await liveKey(host)}/${rest}`);
  const log = async host => (await H.adminList(team(host, 'log'))).sort((a, b) => b.atMs - a.atMs);

  /** The host goes live from the Go Live page. */
  async function startLive(host, title, { record = false } = {}) {
    await H.go(host.page, '/go-live');
    await host.page.fill('#liveTitle', title);
    await host.page.evaluate(want => { const sw = document.querySelector('[data-record-row] input'); if (sw && sw.checked !== want) sw.click(); }, record);
    await host.page.click('[data-start-live]');
    await host.page.waitForFunction(uid => location.hash === `#/live/${uid}`, host.uid, { timeout: 20000 });
    return until(async () => (await roomDoc(host))?.status === 'live' && roomDoc(host), 15000);
  }
  async function join(host, ...who) {
    await Promise.all(who.map(async x => { await H.go(x.page, '/home'); await H.go(x.page, `/live/${host.uid}`);
      await x.page.waitForSelector('#liveChatInput').catch(async e => {
        const says = await x.page.evaluate(() => `${location.hash} · ${document.querySelector('#view, main')?.innerText.replace(/\s+/g, ' ').slice(0, 300) || 'nothing'}`).catch(() => '?');
        throw new Error(`${x.name} couldn't open the live (${says}; ${JSON.stringify(x.page.errors).slice(0, 500)}): ${e.message.split('\n')[0]}`);
      });
    }));
    await until(async () => { const seen = await host.page.evaluate(() => Number(document.querySelector('[data-viewers]')?.textContent)); return seen >= who.length; }, 15000);
  }
  /** Writes in the live's chat, and waits until everybody could have seen it. */
  async function say(x, host, text) {
    await x.page.fill('#liveChatInput', text); await x.page.press('#liveChatInput', 'Enter');
    return until(async () => (await messages(host)).find(m => m.text === text && m.userId === x.uid), 6000);
  }
  const toasts = x => x.page.evaluate(() => window.__toasts);
  const told = (x, text, ms = 8000) => until(async () => (await toasts(x)).some(t => t.includes(text)), ms);
  const forget = (...who) => Promise.all(who.map(x => x.page.evaluate(() => { window.__toasts = []; })));
  const has = (x, sel) => x.page.evaluate(s => !!document.querySelector(s), sel);
  const text = (x, sel) => x.page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
  const chatOf = x => x.page.evaluate(() => [...document.querySelectorAll('.room-chat .chat-line')].map(l => ({ id: l.dataset.chat || '', name: l.querySelector('b')?.textContent || '', badge: l.querySelector('[data-badge]')?.dataset.badge || null, text: l.textContent })));
  const sheets = x => x.page.evaluate(() => document.querySelectorAll('.scrim.open').length);
  /** The text of the sheet on top. */
  const topSheet = x => x.page.evaluate(() => [...document.querySelectorAll('.scrim.open')].pop()?.textContent.replace(/\s+/g, ' ').trim() || '');
  async function closeSheets(x) { for (let i = 0; i < 40 && await has(x, '.scrim'); i++) { if (await sheets(x)) await x.page.keyboard.press('Escape'); await wait(110); } }
  const shot = (x, name) => x.page.screenshot({ path: `${OUT}/${name}.png` });

  /* ── The dashboard ── */
  async function dash(x, tab) {
    if (!await has(x, '.mod-dash')) { await closeSheets(x); await x.page.click('[data-mod-open]'); await x.page.waitForSelector('.mod-dash [data-mod-tab]'); }
    if (tab) await x.page.click(`[data-mod-tab="${tab}"]`);
  }
  /** Taps the person's name in the live's chat, and waits for their sheet to know the latest. */
  async function openPerson(x, who, message = null) {
    await closeSheets(x);
    await x.page.locator('.room-chat .chat-line', { hasText: message || who.name }).last().locator('b').click();
    await x.page.waitForSelector(`[data-person="${who.uid}"]`);
    await wait(350);
  }
  /** What the open sheet offers: moderation buttons, then the list below them. */
  const actions = x => x.page.evaluate(() => [...([...document.querySelectorAll('.scrim.open')].pop()?.querySelectorAll('[data-act]') || [])].map(b => b.dataset.act + (b.disabled ? ' (off)' : '')));
  const act = (x, key) => x.page.click(`[data-act="${key}"]`);
  /** Fills in a form and sends it. choice: a mute's length; pick: one of the ready reasons. */
  async function send(x, form, { reason = '', pick = '', choice = null } = {}) {
    const f = x.page.locator(`[data-form="${form}"]`); await f.waitFor();
    if (choice != null) await f.locator(`[data-choice="${choice}"]`).click();
    if (pick) await f.locator('.chip', { hasText: pick }).click();
    if (reason) await f.locator('[data-mod-reason]').fill(reason);
    await f.locator('[data-confirm]').click();
  }
  const gone = (x, form) => until(async () => !(await has(x, `[data-form="${form}"]`)), 9000);
  const yes = x => x.page.locator('.sheet-confirm .btn-danger, .sheet-confirm .btn-primary').last().click();
  /** The host makes somebody a moderator, from the list of who is watching or by searching. */
  async function addMod(host, who, { search = false, role = 'mod', saved = false, all = false } = {}) {
    await dash(host, 'team');
    if (!await host.page.isVisible('[data-mod-search]')) await host.page.click('[data-mod-add-open]');
    if (search) await host.page.fill('[data-mod-search]', who.username);
    await host.page.locator(`.mod-add [data-mod-add="${who.uid}"]`).first().click();
    const f = host.page.locator('[data-form="add-mod"]'); await f.waitFor();
    if (role !== 'mod') await f.locator(`[data-role-pick="${role}"]`).click();
    if (saved && await f.locator('[data-saved-pick="true"]').count()) await f.locator('[data-saved-pick="true"]').click();
    if (all) await setPerms(host, '[data-form="add-mod"]', { all: true });
    await f.locator('[data-confirm]').click();
    return until(() => H.adminGet(team(host, `mods/${who.uid}`)), 9000);
  }
  /** Flips permission switches inside a form or a moderator's panel: { pin: true, mute: false } or { all: true }. */
  async function setPerms(host, inside, want) {
    if (inside.includes('add-mod') && !await host.page.$(`${inside} [data-perm]`)) await host.page.click(`${inside} [data-add-perms] .mod-fold-head`);
    await host.page.evaluate(({ inside, want }) => {
      for (const row of document.querySelectorAll(`${inside} [data-perm]`)) { const box = row.querySelector('input'), v = want.all ?? want[row.dataset.perm]; if (v !== undefined && box.checked !== v) box.click(); }
    }, { inside, want });
  }
  async function emergency(host, who, on) {
    await dash(host, 'team');
    if (!await has(host, '[data-emergency]')) await host.page.click('[data-emergency-panel] .mod-fold-head');
    const sw = host.page.locator(`[data-emergency="${who.uid}"] .switch`); await sw.waitFor(); await sw.click();
    await host.page.locator('.sheet-confirm').waitFor(); const asked = await text(host, '.sheet-confirm');
    await yes(host);
    await until(async () => ((await H.adminGet(team(host, `mods/${who.uid}`)))?.emergency === true) === on, 9000);
    return asked;
  }

  /* ── Past the buttons ── */
  /** The same request the app sends, from this person's own sign-in, whatever their screen offers. */
  const server = (x, host, op, args = {}, live = null) => liveKey(host).then(now => x.page.evaluate(async ({ op, args, host, live }) => {
    const { auth } = await import('/legends/js/core/firebase.js'), { WORKER_URL } = await import('/legends/js/core/config.js');
    const r = await fetch(`${WORKER_URL}/legends/live/mod/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: await auth.currentUser.getIdToken(), host, live, id: crypto.randomUUID(), ...args }) });
    return { status: r.status, ...(await r.json().catch(() => ({}))) };
  }, { op, args, host: host.uid, live: live || now }));
  /** Runs database code in this person's app → 'ok' or the error's code. */
  const direct = (x, code, args = {}) => x.page.evaluate(async ({ code, args }) => {
    const fb = await import('/legends/js/core/fb.js'), { db } = await import('/legends/js/core/firebase.js'), L = await import('/legends/js/services/live.js');
    try { await new Function('fb', 'db', 'L', 'args', `return (async () => { ${code} })()`)(fb, db, L, args); return 'ok'; } catch (e) { return e.code || e.message; }
  }, { code, args });
  /** Pictures this phone really receives and plays, by person. */
  const playing = x => x.page.evaluate(() => [...document.querySelectorAll('.stage .tile-live')].filter(t => { const v = t.querySelector(':scope > video:not(.tl-blur)'); return v && v.readyState >= 2 && v.videoWidth > 0 && !v.paused; }).map(t => t.dataset.seat));
  /** Whether the host's phone (or a guest's) has a video connection to this person. */
  const linkedTo = (x, uid) => x.page.evaluate(uid => (window.__legendsStages || []).some(s => s.active && s.conns.has(uid)), uid);

  async function finish(what) {
    // Expected noise: requests that fail while a phone is offline, and the Realtime Database's fallback
    // connection after it, whose own frame adds an unload listener that Chrome reports.
    const strange = people.map(x => [x.name, x.page.errors.filter(e => !/net::ERR|favicon|404|Failed to load resource|WebSocket|permission_denied at|\[emergency\]|Could not reach Cloud Firestore|transport errored|Permissions policy violation: unload/i.test(e))]).filter(([, l]) => l.length);
    ok(!strange.length, `no errors on anybody's screen${strange.length ? `: ${JSON.stringify(strange).slice(0, 600)}` : ''}`);
    await browser.close();
    console.log(`\n${what}: ${score.passes} passed, ${score.fails} failed`);
    process.exit(score.fails ? 1 : 0);
  }
  return { ok, section, until, wait, mk, people, browser, roomDoc, messages, team, liveKey, inLive, log, startLive, join, say, toasts, told, forget, has, text, chatOf, sheets, topSheet, closeSheets, shot, dash, openPerson, actions, act, send, gone, yes, addMod, setPerms, emergency, server, direct, playing, linkedTo, finish };
}
module.exports = { kit, H, OUT, link, PHONE, until, wait };
