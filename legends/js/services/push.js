/**
 * push.js — notifications on this phone or computer, also while LEGENDS is closed: turning them on and
 * off, what to hear about, and telling my Legends that I'm live.
 *
 * The browser gives this device an address at its own push service (Google's, Apple's, Mozilla's or
 * Microsoft's). The Worker keeps it and sends there (legends/worker/push-api.js); sw.js shows what arrives.
 *
 * A browser belongs to one Legend at a time. Signing out ends it, and so does somebody else signing in;
 * whoever had turned it on gets it back when they sign in again, as long as the browser still allows it.
 *
 * localStorage legends.push (PUSH_KEY):
 *   here   { uid, endpoint, key, at }            whose notifications this browser gets; when the Worker last heard
 *   wants  { uid: 1 | 0 }                        who turned them on, or off, in this browser
 *   told   { uid, at, off[], preview, tell }     the choices as last known
 *   later  { uid: time }                         "Not now": don't offer it before then
 */
import { auth } from '../core/firebase.js';
import { PUSH, WORKER_URL } from '../core/config.js';
import { myUid } from '../core/store.js';
import { PUSH_KEY, pushMemory, pushOnHere } from '../core/push-open.js';

const DAY = 864e5;
const say = (code, userMessage) => Object.assign(new Error(code), { code, userMessage });
const remember = patch => { try { localStorage.setItem(PUSH_KEY, JSON.stringify({ ...pushMemory(), ...patch })); } catch { /* private mode */ } changed(); };
const wants = (uid, v) => remember({ wants: { ...pushMemory().wants, [uid]: v } });

/* ═══════════════ This device ═══════════════ */
const UA = navigator.userAgent;
/** An iPhone or iPad (an iPad calls itself a Mac). */
export const IOS = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
export const APPLE = IOS || (/Macintosh/.test(UA) && /Safari/.test(UA) && !/Chrom|Edg|OPR|Firefox/.test(UA));
/** Opened from its own icon, not in a browser tab. */
export const installed = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
/** What to call it: 'phone', 'iPhone', 'computer', … */
export const DEVICE = /iPhone|iPod/.test(UA) ? 'iPhone' : IOS ? 'iPad' : /Android/.test(UA) ? (/Mobile/.test(UA) ? 'phone' : 'tablet') : 'computer';
/** Its name in my list of devices, e.g. "Windows · Edge". */
export function deviceName() {
  if (IOS) return DEVICE;
  const has = list => list.find(([re]) => re.test(UA))?.[1];
  return [has([[/Android.*Mobile/, 'Android phone'], [/Android/, 'Android tablet'], [/Windows/, 'Windows'], [/CrOS/, 'Chromebook'], [/Macintosh/, 'Mac'], [/Linux/, 'Linux']]) || 'Device',
    has([[/SamsungBrowser/, 'Samsung Internet'], [/Edg/, 'Edge'], [/OPR/, 'Opera'], [/Firefox/, 'Firefox'], [/Chrom/, 'Chrome'], [/Safari/, 'Safari']])].filter(Boolean).join(' · ');
}
const iosTooOld = () => { const m = /OS (\d+)_(\d+)/.exec(UA) || /Version\/(\d+)\.(\d+)/.exec(UA); return !!m && m[1] * 100 + Number(m[2]) < 1604; };
/**
 * 'ok'       it can be turned on (or is)
 * 'blocked'  this Legend told the browser no: only its settings can change that
 * 'install'  an iPhone or iPad: Apple only allows it for apps on the Home Screen
 * 'update'   an iPhone or iPad older than iOS 16.4
 * 'none'     the browser can't
 */
export function support() {
  if (!PUSH) return 'none';
  if (IOS && !installed()) return iosTooOld() ? 'update' : 'install';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return IOS ? 'update' : 'none';
  return Notification.permission === 'denied' ? 'blocked' : 'ok';
}

/* ═══════════════ State for the screens ═══════════════ */
const watchers = new Set();
let busy = null; // 'asking' (the browser's question is open) | 'on' | 'off'
/** { support, on, busy }: on = this browser gets my notifications. */
export const pushState = () => ({ support: support(), on: pushOnHere(), busy });
export const watchPush = fn => { watchers.add(fn); return () => watchers.delete(fn); };
function changed() { watchers.forEach(fn => { try { fn(pushState()); } catch (e) { console.error('[push]', e); } }); }
const setBusy = v => { busy = v; changed(); };

/* ═══════════════ The Worker ═══════════════ */
const WHY = {
  unauthenticated: 'Sign in again to change your notifications.',
  rate_limited: 'That was a lot at once. Try again in a minute.',
  bad_endpoint: 'This browser uses a notification service LEGENDS doesn\'t know.',
  bad_keys: 'This browser didn\'t give LEGENDS what it needs to send notifications.',
  not_configured: 'Notifications aren\'t set up on the LEGENDS server yet.',
  not_found: 'The LEGENDS server doesn\'t know notifications yet. Try again in a few minutes.',
};
async function call(op, body = {}) {
  const user = auth.currentUser;
  if (!user) throw say('unauthenticated', WHY.unauthenticated);
  const go = async fresh => {
    const idToken = await user.getIdToken(fresh);
    return fetch(`${WORKER_URL}/legends/push/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, idToken }) });
  };
  let res;
  try { res = await go(false); if (res.status === 401) res = await go(true); }
  catch { throw say('network', 'LEGENDS can\'t be reached right now. Check your connection.'); }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) { const code = d.error || (res.status === 404 ? 'not_found' : 'server'); throw Object.assign(say(code, WHY[code] || 'Something went wrong on the LEGENDS server. Try again in a moment.'), { status: res.status }); }
  return d;
}
/** Some browsers never answer when their notification service can't be reached. */
const within = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(say('slow', 'The notification service of your browser didn\'t answer. Check your connection and try again.')), ms))]);

/* ═══════════════ On and off ═══════════════ */
let line = Promise.resolve(); // one change at a time
const inLine = fn => { const p = line.then(fn, fn); line = p.catch(() => {}); return p; };
const bytes = b64u => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const sameKey = (sub, key) => {
  const used = sub.options?.applicationServerKey;
  return used ? String(new Uint8Array(used)) === String(bytes(key)) : pushMemory().here?.key === key;
};
const registration = async () => { await navigator.serviceWorker.register('/sw.js'); return navigator.serviceWorker.ready; };
const quietly = p => Promise.resolve(p).catch(() => null);
const current = async () => { const reg = await quietly(navigator.serviceWorker?.getRegistration('/')); return { reg, sub: await quietly(reg?.pushManager?.getSubscription()) }; };

/** This browser's address goes to the Worker, for uid. key: the server's (asked for when not given). */
async function subscribe(uid, key = null) {
  const reg = await registration();
  key ||= (await call('status')).key;
  const before = await quietly(reg.pushManager.getSubscription());
  let sub = before;
  if (sub && !sameKey(sub, key)) { await quietly(sub.unsubscribe()); sub = null; }
  if (!sub) {
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); }
    catch (e) {
      if (e.name === 'NotAllowedError') throw say('blocked', 'Notifications are blocked for LEGENDS in this browser.');
      throw say('service', `Your browser couldn't reach its notification service. ${navigator.brave ? 'In Brave, turn on "Use Google services for push messaging" in Settings → Privacy.' : 'Check your connection, or try another browser.'}`);
    }
  }
  const old = pushMemory().here, r = await call('device', { sub: sub.toJSON(), name: deviceName(), app: IOS, ...(old?.uid === uid && old.endpoint !== sub.endpoint ? { old: old.endpoint } : {}) });
  if (myUid() !== uid) { await quietly(sub.unsubscribe()); return; } // signed out in the meantime
  remember({ here: { uid, endpoint: sub.endpoint, key, at: Date.now() }, told: told(uid, r), wants: { ...pushMemory().wants, [uid]: 1 } });
}
const told = (uid, r) => ({ uid, at: Date.now(), off: r.off || [], preview: r.preview !== false, tell: r.tell !== false });

/** Nothing arrives here any more, whoever sends it; and what is still on show goes away. */
async function giveUp() {
  if (pushMemory().here) remember({ here: null });
  const { reg, sub } = await current();
  await quietly(sub?.unsubscribe());
  (await quietly(reg?.getNotifications?.()) || []).forEach(n => n.close());
  navigator.clearAppBadge?.().catch(() => {});
}

const ask = () => new Promise(r => { const p = Notification.requestPermission(r); p?.then?.(r, () => r('default')); }); // old Safari: only the callback
/** Call it straight from the tap: browsers only ask right after one. Throws what to tell the Legend. */
export async function turnOn() {
  const uid = myUid();
  if (!uid) throw say('unauthenticated', WHY.unauthenticated);
  if (support() !== 'ok') throw say('blocked', 'Notifications are blocked for LEGENDS in this browser.');
  if (Notification.permission !== 'granted') {
    setBusy('asking');
    const answer = await ask();
    if (answer !== 'granted') { setBusy(null); throw say(answer === 'denied' ? 'blocked' : 'not_yet', answer === 'denied' ? 'Notifications stay off: your browser blocks them now.' : 'Notifications stay off. You can turn them on whenever you like.'); }
  }
  setBusy('on');
  try {
    await inLine(() => within(subscribe(uid), 30000));
    quietly(call('test', { endpoint: pushMemory().here?.endpoint })); // the first one, so they see it works
  } finally { setBusy(null); }
}
export async function turnOff() {
  const uid = myUid(), { here } = pushMemory();
  setBusy('off');
  try {
    if (uid) wants(uid, 0);
    await inLine(() => within(Promise.all([here?.uid === uid ? quietly(call('device/remove', { endpoint: here.endpoint })) : null, giveUp()]), 15000));
  } finally { setBusy(null); }
}
/** Before signing out: this browser is nobody's. (Whoever signs in again and had it on gets it back.) */
export const signOutHere = () => {
  const { here } = pushMemory();
  return inLine(() => Promise.all([here ? quietly(call('device/remove', { endpoint: here.endpoint })) : null, giveUp()]));
};
/**
 * After signing in, and when LEGENDS starts: ends what belongs to somebody else, brings back what this Legend
 * had turned on, and once a day tells the Worker that this browser is still here.
 */
export const syncPush = () => inLine(async () => {
  const uid = myUid(), { here, wants: w = {} } = pushMemory();
  if (here && here.uid !== uid) await giveUp();
  if (!uid || support() !== 'ok' || Notification.permission !== 'granted') { if (pushMemory().here) remember({ here: null }); return; }
  if (!w[uid]) return;
  const { sub } = await current(), mine = here?.uid === uid ? here : null;
  if (!mine || sub?.endpoint !== mine.endpoint) return within(subscribe(uid), 30000);
  if (Date.now() - mine.at < DAY) return;
  const r = await call('device', { sub: sub.toJSON(), name: deviceName(), app: IOS, renew: true });
  if (r.key !== mine.key) return within(subscribe(uid, r.key), 30000);
  if (r.gone) { wants(uid, 0); return giveUp(); } // removed from another device
  if (myUid() === uid) remember({ here: { ...mine, at: Date.now() }, told: told(uid, r) });
});

/* ═══════════════ Choices ═══════════════ */
/** { off[], preview, tell } as last known on this device; everything on when nothing is known. */
export const knownChoices = () => { const t = pushMemory().told; return t && t.uid === myUid() ? t : { at: 0, off: [], preview: true, tell: true }; };
/** The choices and my devices, from the Worker: { off, preview, tell, devices: [{ id, name, at, seen, here }] }. */
export async function loadChoices() {
  const uid = myUid(), { here } = pushMemory(), r = await call('status', here?.uid === uid ? { endpoint: here.endpoint } : {});
  if (myUid() === uid) remember({ told: told(uid, r) });
  if (here?.uid === uid && !r.devices.some(d => d.here) && pushMemory().here?.endpoint === here.endpoint) { wants(uid, 0); await inLine(giveUp); } // removed from another device
  return r;
}
export async function saveChoices(patch) {
  const uid = myUid(), r = await call('prefs', patch);
  if (myUid() === uid) remember({ told: told(uid, r) });
  return r;
}
export const removeDevice = id => call('device/remove', { id });
/** Sends this browser a test. Throws what to tell the Legend when it didn't go out. */
export async function sendTest() {
  const { result } = await call('test', { endpoint: pushMemory().here?.endpoint || '' });
  if (result === 'gone') { await inLine(giveUp); throw say('gone', 'This browser stopped taking notifications. Turn them on again.'); }
  if (result !== 'sent') throw say('service', 'The notification service of your browser didn\'t take it. Try again in a few minutes.');
}

/* ── Offering it (ui/push-ui.js) ── */
/** Worth offering: it can be turned on here (or after a step on an iPhone), and they haven't said no. */
export function worthOffering() {
  const uid = myUid(), s = support(), { wants: w = {}, later = {} } = pushMemory();
  if (!uid || pushOnHere() || !['ok', 'install'].includes(s) || Date.now() < (later[uid] || 0)) return false;
  return w[uid] === undefined || (w[uid] === 1 && s === 'ok' && Notification.permission === 'default'); // had it on, and the browser forgot
}
export const notNow = (days = 30) => remember({ later: { ...pushMemory().later, [myUid()]: Date.now() + days * DAY } });

/* ═══════════════ I'm live ═══════════════ */
const pause = ms => new Promise(r => setTimeout(r, ms));
/**
 * Tells everyone who follows me, on their phones and in their list. The Worker does a page per call and keeps
 * where it is, so nobody hears it twice, also after a reload. still(): the live is on. It gives up after
 * six failures in a row (about half a minute without a connection).
 */
export async function tellFollowers(still) {
  if (!PUSH) return;
  for (let calls = 0, misses = 0; calls < 2000 && misses < 6 && still(); calls++) {
    let wait = 600;
    try { if ((await call('live')).done) return; misses = 0; }
    catch (e) {
      if (e.status === 403) return;
      misses++; wait = e.code === 'rate_limited' ? 20000 : 5000; // 409: the live isn't there yet
    }
    await pause(wait);
  }
}
