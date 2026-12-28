/**
 * live-link.js — co-hosting with another live. Runs on every phone in a live whose room has a
 * `link` (the host, its co-hosts and every viewer).
 *
 * The partner host is shown as one more camera on this stage while BOTH lives point at each
 * other (this room's link.uid = partner, the partner room's link.uid = this host). Their video
 * and voice come from the partner's own live, received like a viewer (receive-only); this
 * live's own connections are never touched. On the host's phone the link ends itself when
 * the partner unlinks, their live ends, or they never link back. A partner whose page reloads
 * (marked away for a moment) stays linked.
 *
 * The first guests on the partner's stage come along the same way (shared/live-video.js guestsShown); what
 * their host switched off for them (microphone, camera) holds here too, and only their host manages them.
 *
 * mountLink({ hostUid, partner: { uid, name, avatar }, isHost, getRoom, onChange, onEnded(reason) })
 *   → { partner, mutual, note, participant(), guests(), sync(), audio(), parts(), onParts(fn), onGone(fn), destroy() }
 *   getRoom(): this live's room; sync(): it changed
 *   reason: 'ended' (partner stopped) | 'offline' (partner's live ended) | 'timeout' (never linked back)
 */
import * as L from '../services/live.js';
import { LiveStage, LiveUnavailableError } from '../services/media.js';
import { guestsShown } from '../../shared/live-video.js';

const LINK_WAIT_MS = 30000, ASK_AGAIN_MS = 8000;

/** Whose video a phone takes from the other live: its host and the guests shown here (guests()), as their host allows. room(): the other live. */
export const partnerPolicy = (uid, guests, room) => {
  const seat = u => guests().find(g => g.uid === u)?.seat;
  return { isPublisher: u => u === uid || !!seat(u), isMuted: u => !!seat(u)?.forceMuted, isCamOff: u => !!seat(u)?.forceCamOff,
    isOnStage: u => u === uid || !!room()?.seats?.[u] };
};

export function mountLink({ hostUid, partner, isHost, getRoom, onChange, onEnded }) {
  let parts = [], mutual = false, stage = null, destroyed = false, note = '', ended = false;
  const partsFns = new Set(), goneFns = new Set();
  const end = reason => { if (ended || destroyed || !isHost) return; ended = true; onEnded?.(reason); };

  // A partner whose page reloads is marked away and still counts as live for a little while
  // (services/live.js AWAY_GRACE_MS): a refresh doesn't end the link. Re-checked every few
  // seconds, since nothing new arrives from a page that closed for good.
  let last, shown = '';
  const guests = () => (mutual ? guestsShown(last, getRoom()) : []);
  /** The partner's guests, or this live's own, changed: who is received, and the boxes. */
  const sync = () => {
    const key = JSON.stringify(guests());
    if (key === shown) return;
    shown = key; stage?.reconcile(); onChange?.();
  };
  const check = r => {
    if (destroyed) return;
    last = r;
    const live = r?.status === 'live' && !L.isStale(r);
    const back = live && r.link?.uid === hostUid;
    if (back && !mutual) { mutual = true; connect(); shown = JSON.stringify(guests()); onChange?.(); return; }
    if (!back && mutual) { mutual = false; onChange?.(); end(live ? 'ended' : 'offline'); return; }
    if (!live && r !== undefined) end('offline');
    sync();
  };
  let unsub = L.watchRoom(partner.uid, check);
  // Both hosts write their link at the same moment, and a phone that starts listening just then can miss the other's:
  // while they aren't seen to link back, listen afresh (that reads the room again) instead of waiting for the timeout.
  const askAgain = setInterval(() => {
    if (mutual || ended) return clearInterval(askAgain);
    if (navigator.onLine !== false) { unsub(); unsub = L.watchRoom(partner.uid, check); }
  }, ASK_AGAIN_MS);
  const recheck = setInterval(() => { if (last !== undefined) check(last); }, 5000);
  const wait = setTimeout(() => { if (!mutual) end('timeout'); }, LINK_WAIT_MS);

  async function connect() {
    if (stage || destroyed) return;
    stage = new LiveStage({ onUpdate: ps => { parts = ps; partsFns.forEach(f => f(ps)); onChange?.(); },
      policy: partnerPolicy(partner.uid, guests, () => last) });
    try {
      await stage.connect(L.roomNameFor(partner.uid), { publish: false });
      if (destroyed) stage.disconnect();
    } catch (e) {
      note = e instanceof LiveUnavailableError ? 'Their video is unavailable' : 'Could not load their video';
      console.warn('[link] partner stage', e);
      onChange?.();
    }
  }

  const ctl = {
    partner,
    get mutual() { return mutual; },
    get note() { return note; },
    /** The partner host's guests shown on this live: { uid, name, avatar, slot, seat }. */
    guests, sync,
    /** The partner host's camera / mic. */
    participant: () => parts.find(p => p.identity === partner.uid) || null,
    audio: (skip = () => false) => parts.filter(p => !p.isLocal && p.audio && !skip(p.identity)).map(p => p.audio),
    parts: () => parts,
    /** A duel between the two linked lives reuses this connection instead of opening another. */
    onParts(fn) { partsFns.add(fn); return () => partsFns.delete(fn); },
    onGone(fn) { goneFns.add(fn); return () => goneFns.delete(fn); },
    destroy() {
      if (destroyed) return;
      destroyed = true; mutual = false; unsub(); clearTimeout(wait); clearInterval(recheck); clearInterval(askAgain);
      stage?.disconnect(); stage = null; parts = [];
      // Told once, from a copy: a listener may look for another connection (never this one again).
      const gone = [...goneFns]; goneFns.clear(); partsFns.clear();
      gone.forEach(f => { try { f(); } catch {} });
    },
  };
  return ctl;
}
