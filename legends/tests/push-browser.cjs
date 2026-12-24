/**
 * push-browser.cjs — a browser that really shows notifications, for the e2e-push suites.
 *
 * Chromium hands each notification to the desktop's notification centre; here that is a stand-in on a
 * message bus of its own (notification-centre.py). What it is asked to show is what a person would see, and
 * tap() is a real tap: the browser wakes sw.js, which may then open LEGENDS or bring it to the front.
 * The browser is started here and Playwright only connects to it: a page it launches itself is told that it is
 * always in front, and whether LEGENDS is in front decides who shows a notification.
 *
 * Replaced is only what needs the internet or a person: the address a push service gives a browser comes from
 * the stand-in service (push-kit.cjs), which checks and opens what the Worker sends there and hands it to the
 * browser as a push message; and the browser's question "allow notifications?" gets the answer the test chose.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');
const { chromium } = require('playwright');
const H = require('./harness.cjs'), { prepare, APP_URL } = H;
const { pushService } = require('./push-kit.cjs');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const ORIGIN = new URL(APP_URL).origin, wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) { for (const t = Date.now(); ;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() - t > ms) return null; await wait(step); } }
/** What Safari on an iPhone calls itself, from iOS a.b. */
const IPHONE = (a, b) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${a}_${b} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${a}.${b} Mobile/15E148 Safari/604.1`;

/** The first python3 that has what notification-centre.py needs. */
const python = () => ['python3', '/usr/bin/python3', 'python3.13', 'python3.12', 'python3.11'].find(p => spawnSync(p, ['-c', 'import dbus.service; from gi.repository import GLib'], { stdio: 'ignore' }).status === 0);

/** A program that ends when the suite does, however that ends: the pipe to it closes then. */
const tied = (command, args, { env = process.env, out = 'ignore' } = {}) =>
  spawn('sh', ['-c', '"$@" < /dev/null & p=$!; cat > /dev/null; kill -9 $p', 'tied', command, ...args], { env, stdio: ['pipe', out, 'ignore'] });

async function notificationCentre() {
  const bus = tied('dbus-daemon', ['--session', '--nofork', '--print-address=1'], { out: 'pipe' });
  const address = await new Promise((yes, no) => { bus.stdout.once('data', d => yes(String(d).trim())); setTimeout(() => no(new Error('dbus-daemon did not start')), 10000).unref(); });
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: address };
  const p = spawn(python(), [path.join(__dirname, 'notification-centre.py')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const all = [], open = new Map(); let rest = '', ready = false;
  p.stdout.on('data', d => {
    rest += d;
    for (let i; (i = rest.indexOf('\n')) >= 0; rest = rest.slice(i + 1)) {
      const e = JSON.parse(rest.slice(0, i));
      if (e.event === 'ready') ready = true;
      else if (e.event === 'closed') open.delete(e.id);
      // The first line of the text is the site's address, which Chromium adds.
      else { const n = { id: e.id, title: e.title, body: e.body.split('\n').slice(1).join('\n').trim() }; all.push(n); open.set(n.id, n); }
    }
  });
  for (let i = 0; !ready && i < 100; i++) await wait(50);
  if (!ready) throw new Error('the notification centre did not start');
  return {
    env,
    /** Everything it was ever asked to show; what is there now. */
    all, open: () => [...open.values()],
    tap: n => p.stdin.write(`tap ${n.id}\n`),
    dismiss: n => { open.delete(n.id); p.stdin.write(`dismiss ${n.id}\n`); },
    close() { p.kill(); bus.stdin.end(); },
  };
}

/** Runs in every page before LEGENDS does. */
function inThePage({ worker }) {
  if (location.hostname !== '127.0.0.1') return;
  // Also a window that a notification opens talks to the emulators.
  sessionStorage.setItem('legends.emulator', '1'); sessionStorage.setItem('legends.push', '1'); sessionStorage.setItem('legends.worker', worker);
  const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const subscription = s => s && { endpoint: s.endpoint, options: { userVisibleOnly: true, applicationServerKey: bytes(s.key).buffer },
    toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: s.keys }), unsubscribe: () => window.__push('unsubscribe') };
  PushManager.prototype.getSubscription = async () => subscription(await window.__push('get'));
  PushManager.prototype.subscribe = async o => {
    const s = await window.__push('subscribe', { key: b64u(o.applicationServerKey), visible: o.userVisibleOnly });
    if (s.error) throw new DOMException(s.error[1], s.error[0]);
    return subscription(s);
  };
  Notification.requestPermission = async cb => { const answer = await window.__push('ask', { tapped: navigator.userActivation.isActive }); cb?.(answer); return answer; };
  // The number on the app's icon: headless Chromium has no icon to put it on.
  window.__icon = null;
  navigator.setAppBadge = async n => { window.__icon = n; }; navigator.clearAppBadge = async () => { window.__icon = 0; };
}

/**
 * A browser of its own (a profile of its own, as on a phone). answer: what the person says when the browser
 * asks. apple: its push service is Apple's. userAgent: what it says it is, also to sw.js.
 */
async function notifiedBrowser({ service, name, viewport = { width: 390, height: 844 }, answer = 'granted', apple = false, userAgent = null, standalone = false }) {
  const centre = await notificationCentre(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legends-profile-'));
  const program = tied(chromium.executablePath(), ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--password-store=basic', '--mute-audio', '--force-color-profile=srgb',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...(userAgent ? [`--user-agent=${userAgent}`] : []), 'about:blank'], { env: centre.env });
  const port = await until(() => fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0], 15000);
  if (!port) throw new Error(`the browser of ${name} did not start`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true }), ctx = browser.contexts()[0];
  const me = { ctx, centre, name, answer, device: null, asked: [], subscribed: [], fail: null, dropped: 0, viewport, errors: [] };
  // This tab stays open and empty: LEGENDS can be closed, and the browser still runs.
  const desk = ctx.pages()[0] || await ctx.newPage(), cdp = await ctx.newCDPSession(desk), registrations = new Map();
  ctx.on('page', p => {
    p.setViewportSize(me.viewport).catch(() => {});
    p.on('pageerror', e => me.errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error') me.errors.push(m.text()); });
  });
  cdp.on('ServiceWorker.workerRegistrationUpdated', e => e.registrations.forEach(r => (r.isDeleted ? registrations.delete(r.registrationId) : registrations.set(r.registrationId, r.scopeURL))));
  await cdp.send('ServiceWorker.enable');
  const allow = setting => cdp.send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'notifications' }, setting });
  me.allow = allow;
  me.deliver = async raw => {
    const id = [...registrations].find(([, scope]) => scope === `${ORIGIN}/`)?.[0];
    if (!id) { me.dropped++; return; }
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId: id, data: raw });
  };
  await ctx.exposeBinding('__push', async (_, what, o = {}) => {
    const sub = d => ({ ...d.sub, key: d.key });
    if (what === 'ask') { me.asked.push(o); if (me.answer !== 'default') await allow(me.answer); return me.answer; }
    if (what === 'get') return me.device && sub(me.device);
    if (what === 'unsubscribe') { const d = me.device; me.device = null; if (d) d.answer = 410; return !!d; }
    if (me.fail) return { error: me.fail };
    me.subscribed.push(o);
    me.device = service.browser(name, o.key, { apple });
    me.device.onMessage = raw => me.deliver(raw).catch(e => console.log(`[${name}] not delivered:`, e.message));
    return sub(me.device);
  });
  await ctx.addInitScript(inThePage, { worker: WORKER });
  // On iPhones the Firebase SDK loads this at the start; without internet it would wait for a minute.
  await ctx.route('https://apis.google.com/**', r => r.abort());
  if (standalone) await ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  // A size of its own for every page, also for one that a notification opens.
  me.open = async () => { me.page = (await prepare(ctx, name)).page; await me.page.setViewportSize(me.viewport); return me.page; };
  /** What went wrong in LEGENDS, without what a computer without internet and without a live server brings with it. */
  me.wrong = () => me.errors.filter(e => !/net::ERR|Failed to load resource|WebSocket|LiveKit|signal|livekit/i.test(e));
  await me.open();
  me.desk = desk;
  /** Waits until a notification is on show (or was): title and body as text or patterns. */
  me.sees = (title, body = null, ms = 8000) => {
    const like = (have, want) => want === null || (want instanceof RegExp ? want.test(have) : have === want);
    return until(() => centre.open().findLast(x => like(x.title, title) && like(x.body, body)), ms);
  };
  me.close = async () => {
    await browser.close().catch(() => {});
    const ended = new Promise(r => program.once('exit', r)); program.stdin.end(); await Promise.race([ended, wait(3000)]);
    centre.close();
    await until(() => { fs.rmSync(dir, { recursive: true, force: true }); return true; }, 5000, 200); // its helpers may still be writing
  };
  return me;
}
/** Someone whose own device doesn't matter here: their app tells others, as on the website, and shows nothing. */
async function sender(browser, name, viewport = { width: 390, height: 844 }) {
  const x = await prepare(await browser.newContext({ viewport, permissions: ['camera', 'microphone'], serviceWorkers: 'block' }), name);
  await x.ctx.addInitScript(() => { if (location.hostname === '127.0.0.1') sessionStorage.setItem('legends.push', '1'); });
  return x;
}

/** Everything a suite about notifications needs: people with phones, and what they do and see. */
async function kit() {
  let passes = 0, fails = 0;
  await H.resetEmulators();
  const service = await pushService(), others = await H.launch(), phones = [];
  const hash = p => p.evaluate(() => location.hash);
  const K = {
    ok: (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); c ? passes++ : fails++; return !!c; },
    section: t => console.log(`\n── ${t}`),
    service, others, hash,
    /** A phone or computer that really shows notifications: a browser of its own. username: signs up there. */
    async phone(name, username, opts = {}) {
      const x = await notifiedBrowser({ service, name, ...opts }); phones.push(x);
      if (username) { await H.register(x.page, { name, username, email: `${username}@test.dev` }); x.uid = await H.uidOf(x.page); }
      return x;
    },
    /** Someone whose own device doesn't matter. */
    async person(name, username, viewport) {
      const x = Object.assign(await sender(others, name, viewport), { name });
      await H.register(x.page, { name, username, email: `${username}@test.dev` });
      return Object.assign(x, { uid: await H.uidOf(x.page) });
    },
    /** Turns notifications on, by the offer on the Home page. */
    async turnOn(x) { await x.page.waitForSelector('[data-push-offer]'); await x.page.click('[data-push-yes]'); return x.sees('Notifications are on'); },
    /** Writes in the conversation, the way a person does. */
    async write(from, to, text) {
      if (await hash(from.page) !== `#/messages/${to.uid}`) await H.go(from.page, `/messages/${to.uid}`);
      await from.page.fill('#chatInput', text); await from.page.click('[data-send]');
      await from.page.waitForFunction(t => [...document.querySelectorAll('.bubble-row.me .bubble')].some(b => b.textContent === t), text);
    },
    /** Their list under the bell, as the database has it. */
    notices: who => H.adminList(`notifications/${who.uid}/items`),
    /** LEGENDS' own banner at the top: { type, title, body }, or null. */
    banner: p => p.evaluate(() => { const b = document.querySelector('.nban.in'); return b && { type: b.dataset.noticeBanner, title: b.querySelector('b').textContent, body: b.querySelector('.nban-t span').textContent }; }),
    /** A short message at the bottom that says this. */
    toast: (p, text, ms = 5000) => until(() => p.evaluate(t => [...document.querySelectorAll('.toast')].some(x => x.textContent.includes(t)), text), ms),
    /** What the Worker knows of somebody's devices. */
    devices: async who => (await H.adminList('pushDevices')).filter(d => d.uid === who.uid),
    async end() {
      K.section('Afterwards');
      K.ok(!service.problems.length, `the push service had nothing to complain about (${service.problems})`);
      const wrong = phones.flatMap(x => x.wrong().map(e => `${x.name}: ${e}`));
      K.ok(!wrong.length, `no errors in the apps (${wrong.slice(0, 3).join(' | ').slice(0, 400)})`);
      await Promise.all([...phones.map(x => x.close()), others.close()]); service.close();
      console.log(`\n${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
    },
  };
  return K;
}
/** Runs a suite; if it stops halfway, that counts as a failure. */
const suite = fn => kit().then(fn).catch(e => { console.error('FAIL the suite stopped:', e); process.exit(1); });
module.exports = { suite, until, wait, IPHONE };
