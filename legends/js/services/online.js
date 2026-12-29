/**
 * online.js — which of my friends are in the app now (RTDB presence/{uid}, services/presence.js).
 * Friends: I follow them and they follow me. Someone I only follow, or who only follows me, is never listed, and
 * whoever switched "Show when I'm online" off (Settings) is offline for everybody.
 */
import { rtdb } from '../core/firebase.js';
import { dbRef, onValue } from '../core/fb.js';
import { store } from '../core/store.js';
import { isFollowedBy } from './social.js';
import { watchUser } from './users.js';

const MOST = 300; // people looked at: one small value each, only while the list is on the screen
/** cb(users) with the friends who are online, those who are live first; again with every change. Returns the stop. */
export function watchOnlineFriends(cb) {
  const looks = new Map(), here = new Map(); // uid → what I look at · uid → their Legend File
  let over = false, timer = null;
  const tell = () => { clearTimeout(timer); timer = setTimeout(() => { if (!over) cb([...here.values()].sort((a, b) => b.isLive - a.isLive || a.displayName.localeCompare(b.displayName))); }, 150); };
  async function came(uid, mark) {
    const friend = await isFollowedBy(uid).catch(() => false), w = looks.get(uid);
    if (over || !friend || w?.mark !== mark) return; // gone again meanwhile
    w.offUser?.(); w.offUser = watchUser(uid, user => { if (user) here.set(uid, user); else here.delete(uid); tell(); }); // (they go live, or stop)
  }
  const drop = w => { w.mark = null; w.off?.(); w.offUser?.(); };
  function look(uid) {
    const w = { mark: null, off: null, offUser: null }; looks.set(uid, w);
    w.off = onValue(dbRef(rtdb, `presence/${uid}/online`), s => {
      const mark = w.mark = {};
      if (s.val() === true) came(uid, mark); else { w.offUser?.(); w.offUser = null; if (here.delete(uid)) tell(); }
    }, e => console.warn('[online]', e.code || e.message));
  }
  let seen = null, blockedSeen = null;
  const sync = s => {
    if (s.following === seen && s.blocked === blockedSeen) return;
    seen = s.following; blockedSeen = s.blocked;
    const want = new Set([...s.following].filter(u => !s.blocked.has(u)).slice(0, MOST));
    for (const [uid, w] of looks) if (!want.has(uid)) { drop(w); looks.delete(uid); here.delete(uid); }
    for (const uid of want) if (!looks.has(uid)) look(uid);
    tell();
  };
  const offStore = store.subscribe(sync); sync(store.get());
  return () => { over = true; clearTimeout(timer); offStore(); looks.forEach(drop); looks.clear(); };
}
