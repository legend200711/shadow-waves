/**
 * live-link.js — co-hosting with another live. Runs on every phone in a live whose room has a
 * `link` (the host, its co-hosts and every viewer).
 *
 * The partner host is shown as one more camera on this stage while BOTH lives point at each
 * other (this room's link.uid = partner, the partner room's link.uid = this host). Their video
 * and voice come from the partner's own live, received like a viewer (receive-only); this
 * live's own connections are never touched. On the host's phone the link ends itself when
 * the partner unlinks, their live ends, or they never link back.
 *
 * mountLink({ hostUid, partner: { uid, name, avatar }, isHost, onChange, onEnded(reason) })
 *   → { partner, mutual, note, participant(), audio(), parts(), onParts(fn), onGone(fn), destroy() }
 *   reason: 'ended' (partner stopped) | 'offline' (partner's live ended) | 'timeout' (never linked back)
 */
import * as L from '../services/live.js';
import { LiveStage, LiveUnavailableError } from '../services/media.js';

const LINK_WAIT_MS = 30000;

export function mountLink({ hostUid, partner, isHost, onChange, onEnded }) {
  let parts = [], mutual = false, stage = null, destroyed = false, note = '', ended = false;
  const partsFns = new Set(), goneFns = new Set();
  const end = reason => { if (ended || destroyed || !isHost) return; ended = true; onEnded?.(reason); };

  const unsub = L.watchRoom(partner.uid, r => {
    if (destroyed) return;
    const live = r?.status === 'live' && !L.isStale(r);
    const back = live && r.link?.uid === hostUid;
    if (back && !mutual) { mutual = true; connect(); onChange?.(); return; }
    if (!back && mutual) { mutual = false; onChange?.(); end(live ? 'ended' : 'offline'); return; }
    if (!live && r !== undefined) end('offline');
  });
  const wait = setTimeout(() => { if (!mutual) end('timeout'); }, LINK_WAIT_MS);

  async function connect() {
    if (stage || destroyed) return;
    stage = new LiveStage({ onUpdate: ps => { parts = ps; partsFns.forEach(f => f(ps)); onChange?.(); } });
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
    /** The partner host's camera / mic (their co-hosts stay on their own live). */
    participant: () => parts.find(p => p.identity === partner.uid) || null,
    audio: () => { const p = ctl.participant(); return p?.audio ? [p.audio] : []; },
    parts: () => parts,
    /** A duel between the two linked lives reuses this connection instead of opening another. */
    onParts(fn) { partsFns.add(fn); return () => partsFns.delete(fn); },
    onGone(fn) { goneFns.add(fn); return () => goneFns.delete(fn); },
    destroy() {
      if (destroyed) return;
      destroyed = true; unsub(); clearTimeout(wait);
      stage?.disconnect(); stage = null; parts = [];
      goneFns.forEach(f => { try { f(); } catch {} });
    },
  };
  return ctl;
}
