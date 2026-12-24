/**
 * push-ui.js — notifications on the screen: the switches in Settings, the offer to turn them on, the steps
 * for an iPhone, and what goes on in the background once LEGENDS is open (startPush, called by app.js).
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { toggle } from './components.js';
import { openSheet, confirmSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { timeAgo } from '../core/format.js';
import { navigate, currentPath } from '../core/router.js';
import { pushOnHere } from '../core/push-open.js';
import { PUSH_KINDS } from '../../shared/push-kinds.js';
import * as P from '../services/push.js';
import { startNoticeBanner } from './notice-banner.js';

const { DEVICE, IOS } = P;

/** Turns them on, straight from a tap, and says how it went. */
async function turnOn({ offerChoices = false } = {}) {
  try {
    await P.turnOn();
    toast(`Notifications are on for this ${DEVICE}.`, { type: 'success', ms: 6000, action: offerChoices ? { label: 'Choose', onClick: () => navigate('/settings?show=notifications') } : null });
    return true;
  } catch (e) {
    if (e.code === 'blocked') blockedSheet(); else toast(errMsg(e), { type: e.code === 'not_yet' ? 'info' : 'error', ms: 6000 });
    return false;
  }
}

/* ═══════════════ Steps only the Legend can do ═══════════════ */
const steps = list => h('ol.push-steps', list.map(([ic, text]) => h('li', raw(icon(ic, 20)), h('span', text))));
const done = sheet => h('button.btn.btn-primary.btn-block', { onclick: () => sheet().close() }, 'Got it');
/** Apple only lets websites on the Home Screen send notifications. */
export function homeScreenSheet() {
  const s = openSheet({ title: `Notifications on your ${DEVICE}`, content: [
    h('p.muted', `On an ${DEVICE}, only apps on the Home Screen can notify you. It takes a few seconds:`),
    steps([
      ['share', 'Tap the Share button of your browser. In newer versions of Safari it is behind the ••• button.'],
      ['plus', 'Choose “Add to Home Screen”, then “Add”.'],
      ['bell', 'Open LEGENDS from its new icon, sign in there, and turn notifications on.'],
    ]),
    h('p.tiny.muted', 'Did you open LEGENDS inside another app? Then open it in Safari first.'),
    done(() => s)] });
  return s;
}
function blockedSheet() {
  const how = IOS ? [['settings', 'Open the Settings app of your ' + DEVICE + '.'], ['bell', 'Notifications → LEGENDS → Allow Notifications.']]
    : /Android/.test(navigator.userAgent) ? (P.installed()
      ? [['menu', 'Hold the LEGENDS icon on your home screen and open its App info (ⓘ).'], ['bell', 'Notifications → allow them.']]
      : [['lock', 'Tap the icon to the left of the address, then Permissions.'], ['bell', 'Notifications → Allow.']])
      : P.APPLE ? [['settings', 'In Safari: Settings → Websites → Notifications.'], ['bell', 'Choose Allow for LEGENDS.']]
        : [['lock', 'Click the icon to the left of the address.'], ['bell', 'Notifications → Allow.']];
  const s = openSheet({ title: 'Notifications are blocked', content: [
    h('p.muted', `This ${DEVICE} doesn't let LEGENDS notify you. Only you can change that:`),
    steps([...how, ['check', 'Come back here and turn them on.']]), done(() => s)] });
}

/* ═══════════════ The offer (a strip under the top bar, a card on the Notifications page) ═══════════════ */
/** close: called once it has served its purpose. */
function offer({ close, dismissible }) {
  const install = P.support() === 'install';
  const yes = h('button.btn.btn-primary.btn-sm', { 'data-push-yes': '1', onclick: async () => {
    if (install) { homeScreenSheet(); P.notNow(); close(); return; }
    yes.disabled = true;
    if (await turnOn({ offerChoices: true }) || P.support() !== 'ok') close();
    yes.disabled = false;
  } }, install ? 'Show me how' : 'Turn on');
  return h('div.ann.ann-info.push-offer', { 'data-push-offer': '1' },
    h('span.ann-ico', raw(icon('bell', 16))),
    h('div.ann-t', h('b', `Get notified on this ${DEVICE}`), h('p', 'Messages, lives, invitations and more reach you even when LEGENDS is closed.'),
      h('div.row.gap-sm', yes, dismissible ? h('button.btn.btn-ghost.btn-sm', { 'data-push-later': '1', onclick: () => { P.notNow(); close(); } }, 'Not now') : null)));
}
/** On the Notifications page, while they are off on this device. Returns a stop function. */
export function pushCard(box) {
  const paint = () => {
    const s = P.support(), show = !pushOnHere() && (s === 'ok' || s === 'install');
    if (show === !!box.firstChild) return;
    mount(box, show ? offer({ dismissible: false, close: () => { if (s === 'ok') paint(); } }) : null);
  };
  paint();
  return P.watchPush(paint);
}

/* ═══════════════ Settings ═══════════════ */
const row = (ic, title, sub, right, attrs = {}) => h('div.set-row', attrs, raw(icon(ic, 20)), h('div.grow', h('div', title), sub ? h('div', sub) : null), right);
/** A switch that shows the change at once and goes back if it couldn't be kept. */
function choice(on, save, label, more = {}) {
  const el = toggle(on, async v => {
    const box = el.querySelector('input'); box.disabled = true;
    try { await save(v); } catch (e) { box.checked = !v; toast(errMsg(e), { type: 'error', ms: 5000 }); }
    box.disabled = false;
  }, label);
  Object.assign(el.dataset, more);
  return el;
}
const lastHere = at => { const t = timeAgo(at); return t === 'now' ? 'Used just now' : `Last used ${/^\d+[mhd]$/.test(t) ? `${t} ago` : t}`; };
/** The "Notifications" group in Settings. Returns { el, stop }. */
export function pushSettings() {
  const el = h('div.set-group', { 'data-push-settings': '1' });
  let mine = P.knownChoices(), devices = [], gone = false, queue = Promise.resolve();
  const STATE = {
    ok: 'Messages, lives, invitations and more, even when LEGENDS is closed',
    blocked: 'Blocked for LEGENDS. Tap to see how to allow them.',
    install: 'First add LEGENDS to your Home Screen. Tap to see how.',
    update: `Your ${DEVICE} needs iOS 16.4 or newer for this: Settings → General → Software Update`,
    none: 'This browser can\'t get notifications from websites. Try Chrome, Edge, Firefox or Safari.',
  };
  function paint() {
    if (gone) return;
    const { support, on, busy } = P.pushState();
    const sub = busy === 'asking' ? 'Answer the question your browser shows…' : busy ? 'One moment…' : on ? 'On, even when LEGENDS is closed' : STATE[support];
    const sheet = { blocked: blockedSheet, install: homeScreenSheet }[support];
    const box = support === 'ok' ? toggle(on, v => (v ? turnOn() : P.turnOff().catch(e => toast(errMsg(e), { type: 'error' }))).finally(paint), `Notifications on this ${DEVICE}`) : null;
    if (box) box.querySelector('input').disabled = !!busy;
    const off = mine.off.length, others = devices.filter(d => !d.here);
    mount(el,
      row('bell', `On this ${DEVICE}`, sub, box || (sheet ? raw(icon('back', 16, 'flip-x')) : null), { 'data-push-here': on ? 'on' : support, ...(sheet ? { role: 'button', onclick: sheet } : {}) }),
      row('menu', 'What you hear about', off ? `${PUSH_KINDS.length - off} of ${PUSH_KINDS.length} on` : 'Everything', raw(icon('back', 16, 'flip-x')), { role: 'button', 'data-push-kinds': '1', onclick: kindsSheet }),
      row('eye', 'Show the text of messages', 'Off: a notification only says who wrote to you', choice(mine.preview, v => save(() => ({ preview: v })), 'Show the text of messages', { pushPreview: '1' })),
      row('live', 'Tell my Legends when I go live', 'Whoever follows you gets a notification', choice(mine.tell, v => save(() => ({ tell: v })), 'Tell my Legends when I go live', { pushTell: '1' })),
      on ? row('send', 'Send a test', `To see how it looks on this ${DEVICE}`, null, { role: 'button', 'data-push-test': '1', onclick: test }) : null,
      others.length ? row('users', 'Your other devices', others.map(d => d.name).slice(0, 3).join(', '), raw(icon('back', 16, 'flip-x')), { role: 'button', 'data-push-devices': '1', onclick: devicesSheet }) : null);
  }
  // One after the other, so that two quick changes don't undo each other. change(mine) → what to save.
  const inTurn = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  const save = change => inTurn(async () => { mine = await P.saveChoices(change(mine)); paint(); });
  function kindsSheet() {
    openSheet({ title: 'What you hear about', onClose: paint, content: [
      h('p.muted.small', 'For all your devices. Whatever is off here still waits in your list under the bell.'),
      h('div', PUSH_KINDS.map(k => row(k.icon, k.label, k.desc, choice(!mine.off.includes(k.id),
        v => save(({ off }) => ({ off: v ? off.filter(x => x !== k.id) : [...off, k.id] })), k.label, { pushKind: k.id }))))] });
  }
  function devicesSheet() {
    const list = h('div');
    const draw = () => mount(list, devices.filter(d => !d.here).map(d => row(/phone|iPad|tablet/i.test(d.name) ? 'legend' : 'globe', d.name, lastHere(d.seen),
      h('button.btn.btn-xs', { 'data-push-remove': d.id, onclick: async e => {
        if (!await confirmSheet({ title: `Remove ${d.name}?`, message: 'It gets no more notifications from LEGENDS until you turn them on there again.', confirm: 'Remove' })) return;
        e.target.disabled = true;
        try { await P.removeDevice(d.id); devices = devices.filter(x => x.id !== d.id); draw(); paint(); } catch (x) { e.target.disabled = false; toast(errMsg(x), { type: 'error' }); }
      } }, 'Remove'))));
    draw();
    openSheet({ title: 'Your other devices', content: [h('p.muted.small', 'They get your notifications too.'), list] });
  }
  async function test() {
    try { await P.sendTest(); toast('On its way. It should show up in a moment.', { type: 'success' }); }
    catch (e) { toast(errMsg(e), { type: 'error', ms: 6000 }); }
  }
  const load = () => inTurn(async () => { const r = await P.loadChoices(); mine = r; devices = r.devices; paint(); }).catch(() => {}); // else the last known ones stay
  paint(); load();
  let was = pushOnHere();
  const stopWatch = P.watchPush(s => { paint(); if (s.on !== was && !s.busy) { was = s.on; load(); } });
  const back = () => { if (document.visibilityState === 'visible') paint(); }; // allowed or blocked in the browser's settings meanwhile
  document.addEventListener('visibilitychange', back);
  return { el, stop() { gone = true; stopWatch(); document.removeEventListener('visibilitychange', back); } };
}

/* ═══════════════ While LEGENDS is open ═══════════════ */
/** What a page shows needs no notification any more. */
async function clearShown() {
  if (!pushOnHere() || document.visibilityState !== 'visible') return;
  const path = currentPath(), reg = await navigator.serviceWorker.getRegistration('/').catch(() => null);
  for (const n of await reg?.getNotifications?.().catch(() => []) || []) {
    if (path === '/notifications' || String(n.data?.path || '').split('?')[0] === path) n.close();
  }
}
/**
 * Once per sign-in, after the first screen: gives this browser to the right Legend, offers to turn
 * notifications on (strip(el): app.js shows it under the top bar; null takes it away), and runs the banner.
 */
export function startPush({ strip }) {
  const off = [startNoticeBanner()];
  let offered = false;
  P.syncPush().catch(e => console.warn('[push]', e.code || e.message)).then(() => {
    if (offered === null || !P.worthOffering()) return;
    offered = true;
    strip(offer({ dismissible: true, close: () => { offered = false; strip(null); } }));
  });
  off.push(P.watchPush(s => { if (s.on && offered) { offered = false; strip(null); } }));
  document.addEventListener('legends:route', clearShown);
  document.addEventListener('visibilitychange', clearShown);
  clearShown();
  return () => {
    offered = null; strip(null); off.forEach(f => f());
    document.removeEventListener('legends:route', clearShown); document.removeEventListener('visibilitychange', clearShown);
  };
}
