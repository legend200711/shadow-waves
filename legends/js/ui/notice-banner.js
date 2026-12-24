/**
 * notice-banner.js — while LEGENDS is open, a new notice shows for a few seconds at the top: who, and what;
 * a tap opens it. It is in the list under the bell either way. Not shown:
 *   on the Notifications page, or for what is open already (that conversation or the list of them, that live, that post);
 *   while I host or am on a stage; to someone watching a live, only messages, lives and invitations;
 *   for a kind that is switched off, or from someone I blocked;
 *   where the device shows it itself: LEGENDS isn't in front, or an iPhone, iPad or Safari on a Mac (they always do).
 */
import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { store, myUid } from '../core/store.js';
import { navigate, currentPath } from '../core/router.js';
import { pushOnHere } from '../core/push-open.js';
import { watchNewest, markRead } from '../services/notifications.js';
import { getUser } from '../services/users.js';
import { giftById } from '../services/gifts.js';
import { toDate } from '../core/format.js';
import { pushType, pushText, pushPath, PUSH_KINDS } from '../../shared/push-kinds.js';
import { APPLE, knownChoices, loadChoices } from '../services/push.js';

const SHOWN = 6000, FRESH = 120e3;
const WHILE_WATCHING = ['messages', 'live', 'invites'];
/** The list keeps only this much of a text (messages.js, comments.js). */
const KEPT = { message: 100, comment: 120, mention: 120 };
const whole = n => (n.text?.length >= KEPT[n.type] ? `${n.text.replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : n.text);

/** Is this the moment and the place? */
function wanted(kind, path) {
  if (document.visibilityState !== 'visible') return false;
  if (pushOnHere() && (APPLE || !document.hasFocus())) return false;
  const at = currentPath(), role = document.querySelector('.room')?.dataset.myRole;
  if (at === '/notifications' || at === path.split('?')[0] || (kind === 'messages' && at === '/messages') || role === 'host' || role === 'guest') return false;
  return role !== 'viewer' || WHILE_WATCHING.includes(kind);
}

export function startNoticeBanner() {
  const uid = myUid();
  // This starts some seconds after LEGENDS was opened (app.js). What came in the meantime is news too:
  // the phone stayed quiet, because LEGENDS was in front.
  const opened = Math.max(performance.timeOrigin, Date.now() - 8000);
  let since = null, last = null, el = null, timer = 0, stopped = false;
  const close = () => { clearTimeout(timer); const old = el; el = null; if (old) { old.classList.remove('in'); setTimeout(() => old.remove(), 250); } };

  async function show(n) {
    const kind = pushType(n.type)?.kind, path = pushPath(n.type, n, uid);
    if (!kind || !wanted(kind, path)) return;
    // What they want to hear about, asked once a day at most (they may have changed it on another device).
    if (Date.now() - knownChoices().at > 864e5) await loadChoices().catch(() => {});
    const mine = knownChoices(), team = kind === 'team';
    const from = team ? { displayName: 'LEGENDS' } : await getUser(n.fromUid).catch(() => null) || { displayName: n.fromName, avatar: n.fromAvatar };
    if (stopped || mine.off.includes(kind) || last !== n.id || !wanted(kind, path)) return;
    const { title, body } = pushText(n.type, { ...n, text: n.type === 'message' && !mine.preview ? '' : whole(n), name: from.displayName, giftName: giftById(n.giftId)?.name });
    close();
    const go = () => { if (el !== it) return; close(); markRead(uid, n.id).catch(() => {}); navigate(path); }; // not while it leaves: a push ends in a click too
    const it = el = h('div.nban', { role: 'status', 'data-notice-banner': n.type },
      h('button.nban-go', { type: 'button', onclick: go },
        team ? h('span.nban-ico', raw(icon(PUSH_KINDS.find(k => k.id === kind).icon, 20))) : avatar(from, 'sm'),
        h('span.nban-t', h('b', title), h('span', body))),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Dismiss', onclick: close }, raw(icon('close', 16))));
    let y = null;
    it.addEventListener('pointerdown', e => { y = e.clientY; });
    it.addEventListener('pointermove', e => { if (y !== null && y - e.clientY > 24) { y = null; close(); } }); // pushed away
    document.body.appendChild(it);
    requestAnimationFrame(() => it.classList.add('in'));
    timer = setTimeout(close, SHOWN);
  }

  const stop = watchNewest(uid, n => {
    const at = toDate(n?.ts)?.getTime() || 0, news = at > (since ?? opened);
    since = Math.max(since ?? 0, at);
    if (!n || n.read || !news) return;
    last = n.id;
    if (Date.now() - at > FRESH || store.get().blocked.has(n.fromUid)) return;
    show(n).catch(e => console.warn('[banner]', e.message));
  });
  const onRoute = () => { if (el && currentPath() === '/notifications') close(); };
  document.addEventListener('legends:route', onRoute);
  return () => { stopped = true; stop(); close(); document.removeEventListener('legends:route', onRoute); };
}
