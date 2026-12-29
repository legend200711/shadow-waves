/**
 * live.js — live-room state in Firestore/RTDB (video itself is phone-to-phone WebRTC, see media.js).
 *
 *  liveRooms/{hostUid}                 room doc (engine 'livekit'), seats{}, mutedUids[], battleId;
 *                                      moderators' badges mods{}, timed mutes{}, removed{}, pinned (live-mod.js)
 *  liveRooms/{hostUid}/liveMessages    chat + system lines (+ 'dailyFlame' lines, see daily-flame.js)
 *  liveRooms/{hostUid}/invites/{uid}   co-host invites (host→viewer) and requests (viewer→host)
 *  RTDB livePresence/{hostUid}/{uid}   viewer presence (auto-removed on disconnect)
 */
import { db, rtdb } from '../core/firebase.js';
import {
  doc, getDoc, getDocFromServer, setDoc, updateDoc, deleteDoc, collection, query, where, orderBy, limit, onSnapshot,
  serverTimestamp, increment, addDoc, deleteField, arrayUnion, arrayRemove, getDocs, runTransaction,
  dbRef, dbSet, onValue, onDisconnect, dbRemove, dbTimestamp,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import { notify } from './notifications.js';
import { watchIndexed, desc } from '../core/index-fallback.js';
import { restrictionOf } from '../../shared/admin-roles.js';
import { featureOn } from './platform.js';
import { serverNow, clockSettled, onClock } from '../core/clock.js';
import { liveAccess, liveAccessText } from './live-access.js';
import { savedBadges } from './live-mod.js';
import { mutedUntil } from '../../shared/live-mod.js';
import { STAGE, CLOUD_STAGE, stageMax } from '../../shared/live-video.js';

export const roomNameFor = hostUid => `legends_${hostUid}`;
const roomRef = hostUid => doc(db, COL.liveRooms, hostUid);

/* A seat always has a slot. One without is all that is left when the host changes a co-host's seat
   (below) at the very moment they leave it: it must never put them back on stage, camera on. */
const mapOf = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const seatsOf = seats => Object.fromEntries(Object.entries(seats || {}).filter(([, s]) => Number.isInteger(s?.slot)));

export function normalizeRoom(id, d = {}) {
  return {
    id, hostId: d.hostId || id,
    hostName: d.hostName || 'Legend', hostAvatar: d.hostAvatar || '', hostUsername: d.hostUsername || '',
    title: d.title || 'Live now', category: d.category || 'Just Chatting',
    engine: d.engine || 'legacy',
    status: d.status || (d.isLive ? 'live' : 'ended'),
    // Ended from the Admin Control Center, or by a moderator the host trusts with it (endedLog: that history entry).
    endedBy: d.endedBy === 'admin' || d.endedBy === 'moderator' ? d.endedBy : null,
    endedLog: typeof d.endedLog === 'string' ? d.endedLog : null,
    viewers: Math.max(0, d.viewers || d.viewerCount || 0),
    flames: Math.max(0, d.flames || d.likes || 0),
    autoFlame: Number.isInteger(d.autoFlame) ? Math.max(0, Math.min(10, d.autoFlame)) : 0, // how many viewers may use Auto Flame
    giftCount: Math.max(0, d.giftCount || 0), // gifts received this live (written by the Worker)
    seats: seatsOf(d.seats),
    stageMax: stageMax(d), // boxes on this stage (shared/live-video.js)
    mutedUids: d.mutedUids || [],
    // Moderators (written by the Worker, legends/worker/live-mod-api.js): who has a badge
    // { uid: 'mod' | 'lead' }, timed mutes { uid: until }, who was removed { uid: { at, block } },
    // and the message pinned above the chat { id, uid, name, text }.
    mods: mapOf(d.mods), mutes: mapOf(d.mutes), removed: mapOf(d.removed),
    pinned: d.pinned && typeof d.pinned.id === 'string' ? { id: d.pinned.id, uid: d.pinned.uid || '', name: String(d.pinned.name || 'Legend'), text: String(d.pinned.text || '') } : null,
    battleId: d.battleId || null,
    battleKind: d.battleId ? (d.battleKind || 'duel') : null, // 'stage' (people on this stage) | 'duel' (another live)
    // Camera layout picked by the host (ui/stage-layout.js LAYOUTS), the same on every screen;
    // spotlight: who is big in the Spotlight layout (null = the host).
    layout: typeof d.layout === 'string' ? d.layout : 'auto',
    spotlight: typeof d.spotlight === 'string' ? d.spotlight : null,
    // Where the host placed each person's picture in their camera box (object-position, %):
    // uid → { x, y }. Missing = the default (centred, a little above the middle).
    framing: framingOf(d.framing),
    // Co-hosting with another live: the partner host this live is linked to. A link is shown
    // only while both lives point at each other (see ui/live-link.js).
    link: d.link && typeof d.link.uid === 'string' ? { uid: d.link.uid, name: d.link.name || 'Legend', avatar: d.link.avatar || '' } : null,
    // Host vs host battles: the layout the host picked for battles with another live
    // (ui/stage-layout.js BATTLE_LAYOUTS), the same on every screen of this live.
    battleLayout: typeof d.battleLayout === 'string' ? d.battleLayout : 'split',
    // Host vs Guests (services/guest-battle.js): the invitations out now (a battle document in
    // status 'invited'), and the layout the host picked for these battles (GUEST_LAYOUTS).
    battleLobby: typeof d.battleLobby === 'string' && d.battleLobby ? d.battleLobby : null,
    guestLayout: typeof d.guestLayout === 'string' ? d.guestLayout : 'auto',
    // Featured competitor / Champion vs Challenger: who the host put in the big or crowned box,
    // for the battle they picked it in ({ battle, uid }; the next battle starts from the default).
    guestSpot: d.guestSpot && typeof d.guestSpot === 'object' && typeof d.guestSpot.uid === 'string' && typeof d.guestSpot.battle === 'string' ? { battle: d.guestSpot.battle, uid: d.guestSpot.uid } : null,
    startedAt: d.startedAt || d.createdAt || null,
    thumbnail: d.thumbnail || '',
    heartbeatAt: d.heartbeatAt || 0,
    // The host's page closed or reloaded (server time, ms): the live waits AWAY_GRACE_MS for
    // them to come back before it counts as ended. 0 = the host is here.
    awayAt: typeof d.awayAt === 'number' ? d.awayAt : 0,
    // Live replays: whether the host chose to record, and the recording's state right now
    // ({ state: 'on' | 'paused' } while recording, else null) for the REC badge everyone sees.
    recordReplay: !!d.recordReplay,
    recording: d.recording && (d.recording.state === 'on' || d.recording.state === 'paused') ? { state: d.recording.state } : null,
  };
}
/** A Legends room (engine "livekit" is the historical marker for in-app rooms) whose host stopped sending heartbeats (crash / lost network). */
/**
 * The live's state, derived from two independent fields of the room:
 *   'solo'   – the host broadcasts alone
 *   'cohost' – the host and guests (seats) broadcast together, no battle
 *   'battle' – an optional battle runs on top of the live (battleId), started only from the Battle button
 * Seats never depend on battleId and battles never touch seats, so moving between these
 * states never disconnects anyone.
 */
export const liveMode = r => r?.battleId ? 'battle' : (Object.keys(r?.seats || {}).length || r?.link) ? 'cohost' : 'solo';
/**
 * A host's page that closes or reloads doesn't end the live: it marks the room `awayAt` and the
 * live waits this long for the host to come back (a reload takes a few seconds), so a refresh
 * keeps the live, its co-hosting link and a running battle. A host who doesn't come back:
 * the live counts as ended for everyone once this has passed (or after 3 minutes without a
 * heartbeat, if the page couldn't even say it was leaving).
 */
export const AWAY_GRACE_MS = 45000;
/* Always the server's time, on both sides: a phone whose own clock is minutes off must not see a running
   live as ended, nor make its own live look that way to everyone else. */
const quiet = r => r.engine === 'livekit' && (
  (r.heartbeatAt > 0 && serverNow() - r.heartbeatAt > 180000) || (r.awayAt > 0 && serverNow() - r.awayAt > AWAY_GRACE_MS));
/** Whether the host is gone. Never said before the server's time is known. */
export const isStale = r => clockSettled() && quiet(r);
/** The host's page is closing or reloading (best effort: the page may be gone before it's sent). */
export const markAway = hostUid => updateDoc(roomRef(hostUid), { awayAt: serverNow() }).catch(() => {});
/** The host is back on their live (after a reload): it carries on as if nothing happened. */
export const markBack = hostUid => updateDoc(roomRef(hostUid), { awayAt: 0, heartbeatAt: serverNow() }).catch(() => {});
export const heartbeat = hostUid => updateDoc(roomRef(hostUid), { heartbeatAt: serverNow() }).catch(() => {});
/** The host picks the layout of battles with another live (everyone on this live sees it). */
export const setBattleLayout = (hostUid, key) => updateDoc(roomRef(hostUid), { battleLayout: String(key).slice(0, 20) });
export const setGuestLayout = (hostUid, key) => updateDoc(roomRef(hostUid), { guestLayout: String(key).slice(0, 20) });
/** Featured / Champion: the competitor the host puts in the big or crowned box in this battle (no uid: the default). */
export const setGuestSpot = (hostUid, battleId, uid) => updateDoc(roomRef(hostUid), { guestSpot: uid ? { battle: String(battleId).slice(0, 128), uid: String(uid).slice(0, 128) } : null });
/** URL to open a room: Legends rooms open in-app, legacy rooms in the classic player. */
export const roomHref = r => r.engine === 'livekit' ? `#/live/${r.hostId}` : `live.html?room=${encodeURIComponent(r.id)}`;

export function watchLiveRooms(cb, max = 60) {
  const live = [collection(db, COL.liveRooms), where('status', '==', 'live')];
  let last = null;
  const give = () => cb(last.filter(r => !store.get().blocked.has(r.hostId) && !quiet(r)));
  const stop = watchIndexed('Live feed', query(...live, orderBy('viewers', 'desc'), limit(max)), query(...live, limit(max * 3)), desc('viewers', { missingFirst: false }),
    docs => { last = docs.slice(0, max).map(d => normalizeRoom(d.id, d.data())); give(); },
    e => { console.error('[live] rooms', e); last = null; cb([], e); });
  const cancel = onClock(() => { if (last) give(); }); // sorted out again once the server's time is known
  return () => { cancel(); stop(); };
}
/** A host has one room for all their lives, and this phone may remember an earlier one that ended. So the first
 *  answer, when it is only remembered and says "not live", waits for the server's (8 s at most, when offline). */
export function watchRoom(hostUid, cb) {
  let first = true, over = false, timer = null;
  const read = s => (s.exists() ? normalizeRoom(s.id, s.data()) : null);
  const give = (...a) => { first = false; clearTimeout(timer); cb(...a); };
  const stop = onSnapshot(roomRef(hostUid), s => {
    const r = read(s);
    if (!first || !s.metadata.fromCache || (r?.status === 'live' && !quiet(r))) return give(r);
    const late = () => { if (first && !over) give(r); };
    clearTimeout(timer); timer = setTimeout(late, 8000);
    getDocFromServer(roomRef(hostUid)).then(now => { if (first && !over) give(read(now)); }, late);
  }, e => { console.error('[live] room', e); if (!over) give(null, e); });
  return () => { over = true; clearTimeout(timer); stop(); };
}

/**
 * Why this Legend can't go live right now, or null: { kind: 'account' | 'live' | 'paused', text }.
 * The security rules refuse the live in each case; this only explains it first.
 */
export function goLiveRefusal() {
  const r = restrictionOf(store.get().profile);
  if (r.account) return { kind: 'account', text: 'Your account is restricted, so you can\'t go live.' };
  if (r.live) return { kind: 'live', text: `You can't go live until ${new Date(r.live.until).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` };
  if (!featureOn('live')) return { kind: 'paused', text: 'Going live is paused by the LEGENDS team right now. Try again later.' };
  const access = liveAccess();
  if (access && !access.ok) return { kind: 'followers', text: liveAccessText(access) };
  return null;
}

export async function startRoom({ title, category, recordReplay = false }) {
  const refusal = goLiveRefusal();
  if (refusal) throw Object.assign(new Error('live_refused'), { userMessage: refusal.text, code: 'live_refused' });
  const { user, profile } = store.get();
  const t = (title || '').trim().slice(0, 80) || `${profile.displayName} is live`;
  const mods = await savedBadges(user.uid); // the host's saved moderators have their badge from the start
  await setDoc(roomRef(user.uid), {
    hostId: user.uid, hostName: profile.displayName, hostAvatar: profile.avatar || '', hostUsername: profile.username || '',
    title: t, titleLower: t.toLowerCase(), category: category || 'Just Chatting',
    engine: 'livekit', roomName: roomNameFor(user.uid),
    status: 'live', isLive: true, viewers: 0, flames: 0, likes: 0, heartbeatAt: serverNow(),
    seats: {}, mutedUids: [], mutes: {}, removed: {}, pinned: null, mods, battleId: null, battleKind: null, link: null, layout: 'auto', spotlight: null, recordReplay: !!recordReplay, recording: null, awayAt: 0,
    startedAt: serverTimestamp(), createdAt: serverTimestamp(),
  });
  // Not waited for: the live is on. (A phone's writes are sent in order, so one that ends it comes after these.)
  updateDoc(doc(db, COL.users, user.uid), { isLive: true }).catch(() => {});
  systemLine(user.uid, `${profile.displayName} started the live`);
  return user.uid;
}
/**
 * The host shows everyone whether this live is being recorded (state 'on' | 'paused' | null).
 * record (optional) changes whether the live records itself (e.g. when the room screen reopens).
 */
export const setRecordingState = (hostUid, state, { record } = {}) =>
  updateDoc(roomRef(hostUid), { recording: state ? { state, at: Date.now() } : null, ...(record === undefined ? {} : { recordReplay: !!record }) }).catch(() => {});
export async function endRoom(hostUid) {
  if (pendingHost === hostUid) { clearTimeout(timer); timer = null; pending = 0; sent = 0; }
  await updateDoc(roomRef(hostUid), { status: 'ended', isLive: false, endedAt: serverTimestamp(), seats: {}, battleId: null, battleKind: null, battleLobby: null, link: null, recording: null }).catch(() => {});
  await updateDoc(doc(db, COL.users, hostUid), { isLive: false }).catch(() => {});
}

/* ── Chat ── */
export function watchChat(hostUid, cb, max = 80) {
  return onSnapshot(query(collection(db, COL.liveRooms, hostUid, 'liveMessages'), orderBy('createdAt', 'desc'), limit(max)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })).reverse().filter(m => !store.get().blocked.has(m.userId))),
    e => { console.warn('[live] chat', e.code); cb([], e); });
}
/** dfLevel = my Daily Flame level with this host (shown as a chat badge; the rules check it). */
export async function sendChat(hostUid, text, { dfLevel } = {}) {
  const { user, profile } = store.get();
  const t = text.trim().slice(0, 200); if (!t) return;
  const col = collection(db, COL.liveRooms, hostUid, 'liveMessages');
  const msg = { type: 'chat', userId: user.uid, name: profile.displayName, avatar: profile.avatar || '', text: t, createdAt: serverTimestamp() };
  if (dfLevel) {
    try { await addDoc(col, { ...msg, dfLevel }); return; }
    catch (e) { if (e.code !== 'permission-denied') throw e; } // level changed a moment ago: send without the badge
  }
  await addDoc(col, msg);
}
export async function systemLine(hostUid, text) {
  const { user } = store.get();
  await addDoc(collection(db, COL.liveRooms, hostUid, 'liveMessages'), { type: 'system', userId: user.uid, text, createdAt: serverTimestamp() }).catch(() => {});
}
export const deleteChat = (hostUid, id) => deleteDoc(doc(db, COL.liveRooms, hostUid, 'liveMessages', id));

/* ── Moderation (host) ──
   Moderation goes through the Worker, which keeps the history and checks moderators' permissions
   (services/live-mod.js). These are the host's own direct writes, for when it can't be reached. */
/** minutes 0: for the rest of the live. */
export const muteInChat = (hostUid, uid, minutes = 0) => updateDoc(roomRef(hostUid), minutes ? { [`mutes.${uid}`]: serverNow() + minutes * 60000 } : { mutedUids: arrayUnion(uid) });
export const unmuteInChat = (hostUid, uid) => updateDoc(roomRef(hostUid), { mutedUids: arrayRemove(uid), [`mutes.${uid}`]: deleteField() });
/** Until when someone can't chat in this live (ms; 0 = they can). Muted for the rest of the live = REST_OF_LIVE. */
export const chatMutedUntil = (room, uid) => mutedUntil(room, uid, serverNow());
/** The host's app makes the live's badges match the team (when it couldn't be read as the live started). */
export const setModBadges = (hostUid, mods) => updateDoc(roomRef(hostUid), { mods });

/* ── Flames in live (batched to keep writes low) ── */
const FLAME_EVERY = 2000, FLAME_MAX = 25; // the rules take 1–25 per write
let pending = 0, timer = null, pendingHost = null, sent = 0, flamesOf = null;
/** Flames belong to the live they were tapped in: what was still waiting from the host's last one isn't sent into this one. */
export function flamesFor(hostUid, since) {
  const live = `${hostUid} ${since}`;
  if (since == null || live === flamesOf) return;
  if (flamesOf && pendingHost === hostUid) { clearTimeout(timer); timer = null; pending = 0; sent = 0; }
  flamesOf = live;
}
export function liveFlame(hostUid, n = 1) {
  if (pendingHost !== hostUid) { if (pending) flush(); pending = 0; sent = 0; pendingHost = hostUid; }
  pending = Math.min(pending + n, FLAME_MAX * 4);
  if (!timer) timer = setTimeout(flush, FLAME_EVERY);
}
function flush() {
  const n = Math.min(pending, FLAME_MAX), host = pendingHost;
  clearTimeout(timer); timer = null;
  pending -= n; sent += n;
  if (n > 0) updateDoc(roomRef(host), { flames: increment(n) }).catch(e => console.warn('[live] flame', e.code));
  if (pending > 0) timer = setTimeout(flush, FLAME_EVERY); // very fast taps: the rest goes next
}
/** My flames that aren't in the room's count yet. */
export const flamesWaiting = hostUid => (pendingHost === hostUid ? pending : 0);
/** How many of the flames that just arrived in the room's count were mine (they were shown when I tapped). */
export const takeSentFlames = hostUid => { if (pendingHost !== hostUid) return 0; const n = sent; sent = 0; return n; };

/* ── Auto Flame (ui/auto-flame.js) ── */
/** The host: how many people may use it at once in this live (0: off). */
export const setAutoFlame = (hostUid, n) => updateDoc(roomRef(hostUid), { autoFlame: n });
/** A viewer takes a place, or gives it back: part of their entry in the live's presence. */
export const claimAutoFlame = (hostUid, on) => { const r = dbRef(rtdb, `livePresence/${hostUid}/${store.get().user.uid}/af`); return on ? dbSet(r, dbTimestamp()) : dbRemove(r); };

/* ── Presence / viewer count ── */
export function joinPresence(hostUid) {
  const { user, profile } = store.get();
  const r = dbRef(rtdb, `livePresence/${hostUid}/${user.uid}`);
  dbSet(r, { name: profile.displayName, avatar: profile.avatar || '', at: dbTimestamp() }).catch(e => console.warn('[presence]', e.code));
  onDisconnect(r).remove().catch(() => {});
  return () => { dbRemove(r).catch(() => {}); onDisconnect(r).cancel().catch(() => {}); };
}
export function watchPresence(hostUid, cb) {
  return onValue(dbRef(rtdb, `livePresence/${hostUid}`), s => {
    const v = s.val() || {};
    cb(Object.entries(v).map(([uid, x]) => ({ uid, ...x })));
  }, () => cb([]));
}
export const publishViewerCount = (hostUid, n) => updateDoc(roomRef(hostUid), { viewers: n }).catch(() => {});

/* ── Co-host seats (host + up to 5; up to 8 while the live goes through Cloudflare) ── */
export const setStageMax = (hostUid, n) => updateDoc(roomRef(hostUid), { stageMax: n });
export const stageFull = room => Object.keys(room.seats).length >= room.stageMax - 1;
const full = room => Object.assign(new Error('full'), { userMessage: `All ${room.stageMax} positions are filled.` });
export function freeSlot(seats, max) {
  const used = new Set(Object.values(seats).map(s => s.slot));
  for (let i = 1; i < max; i++) if (!used.has(i)) return i;
  return null;
}
export async function inviteToSeat(hostUid, target, room) {
  if (stageFull(room)) throw full(room);
  await deleteDoc(doc(db, COL.liveRooms, hostUid, 'invites', target.uid)).catch(() => {});
  await setDoc(doc(db, COL.liveRooms, hostUid, 'invites', target.uid), {
    uid: target.uid, name: target.name || target.displayName || 'Legend', avatar: target.avatar || '',
    kind: 'invite', status: 'pending', createdAt: serverTimestamp(),
  });
  notify(target.uid, 'live_invite', { hostUid, title: room.title });
}
export async function requestSeat(hostUid) {
  const { user, profile } = store.get();
  await deleteDoc(doc(db, COL.liveRooms, hostUid, 'invites', user.uid)).catch(() => {});
  await setDoc(doc(db, COL.liveRooms, hostUid, 'invites', user.uid), {
    uid: user.uid, name: profile.displayName, avatar: profile.avatar || '',
    kind: 'request', status: 'pending', createdAt: serverTimestamp(),
  });
  notify(hostUid, 'cohost_request', { hostUid });
}
export const respondInvite = (hostUid, uid, status) =>
  updateDoc(doc(db, COL.liveRooms, hostUid, 'invites', uid), { status, respondedAt: serverTimestamp() });
export const cancelInvite = (hostUid, uid) => deleteDoc(doc(db, COL.liveRooms, hostUid, 'invites', uid)).catch(() => {});
export function watchInvites(hostUid, cb) {
  return onSnapshot(query(collection(db, COL.liveRooms, hostUid, 'invites'), where('status', 'in', ['pending', 'accepted']), limit(50)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => { console.warn('[live] invites', e.code); cb([]); });
}
export function watchMyInvite(hostUid, uid, cb) {
  return onSnapshot(doc(db, COL.liveRooms, hostUid, 'invites', uid),
    s => cb(s.exists() ? { id: s.id, ...s.data() } : null), () => cb(null));
}
/* Positions this phone is giving out right now, uid → { slot, done }: several Legends can accept in the
   same instant, before the room shows the first of them, and each needs a position of their own. */
const seating = new Map();
/** Host seats a Legend (after accepting their request or seeing their accepted invite). */
export async function seatGuest(hostUid, guest, room) {
  if (seating.has(guest.uid)) return; // on their way to the stage already
  const taken = { ...Object.fromEntries(seating), ...room.seats }, slot = Object.keys(taken).length < room.stageMax - 1 ? freeSlot(taken, room.stageMax) : null;
  if (slot == null) throw full(room);
  const done = updateDoc(roomRef(hostUid), { [`seats.${guest.uid}`]: { name: guest.name, avatar: guest.avatar || '', slot, joinedAt: Date.now(), forceMuted: false, forceCamOff: false } });
  seating.set(guest.uid, { slot, done });
  try { await done; } catch (e) {
    if (e.code !== 'permission-denied' || Object.keys(taken).length < STAGE - 1) throw e;
    throw Object.assign(new Error('rules'), { userMessage: `More than ${STAGE} boxes isn't possible yet: publish the new Firebase rules first.` });
  } finally { seating.delete(guest.uid); }
  await deleteDoc(doc(db, COL.liveRooms, hostUid, 'invites', guest.uid)).catch(() => {});
  await systemLine(hostUid, `${guest.name} joined the stage`);
}
let separating = false;
/**
 * Host: nobody shares a position. A moderator can approve somebody in the same instant as this phone
 * seats somebody else, and both get the same one: whoever came later moves to the next free position.
 */
export async function separateSeats(hostUid, room) {
  const slots = Object.values(room.seats).map(s => s.slot);
  if (separating || new Set(slots).size === slots.length) return;
  separating = true;
  try {
    await Promise.allSettled([...seating.values()].map(x => x.done)); // what this phone wrote has to be there too
    await runTransaction(db, async tx => {
      const seats = seatsOf((await tx.get(roomRef(hostUid))).data()?.seats), had = new Set(), change = {};
      for (const [uid, x] of Object.entries(seats).sort(([, a], [, b]) => (a.joinedAt || 0) - (b.joinedAt || 0))) {
        const slot = had.has(x.slot) ? freeSlot(seats, CLOUD_STAGE) : x.slot;
        if (slot == null) continue;
        if (slot !== x.slot) { change[`seats.${uid}.slot`] = slot; seats[uid] = { ...x, slot }; }
        had.add(slot);
      }
      if (Object.keys(change).length) tx.update(roomRef(hostUid), change);
    });
  } catch (e) { console.warn('[live] positions', e.code || e.message); } // the room's next change tries again
  finally { separating = false; }
}
/* ── Co-hosting with another live ──
   liveRooms/{to}/links/{from}: host `from` asks host `to` to co-host (pending → accepted /
   declined, or deleted when cancelled). On accepting, each host writes `link` on their OWN
   room; the two lives are linked while both point at each other. Ending = a host clears their
   own `link`; the other side sees it and clears theirs. No connection of either live changes. */
const linkRef = (toUid, fromUid) => doc(db, COL.liveRooms, toUid, 'links', fromUid);
const busy = msg => Object.assign(new Error('busy'), { userMessage: msg });
export async function sendLinkInvite(target) {
  const { user, profile } = store.get();
  const [mine, theirs] = await Promise.all([getDoc(roomRef(user.uid)), getDoc(roomRef(target.hostId))]);
  if (!theirs.exists() || theirs.data().status !== 'live') throw busy(`${target.hostName} is no longer live.`);
  if (theirs.data().link?.uid) throw busy(`${target.hostName} is already co-hosting with another live.`);
  if (theirs.data().battleId) throw busy(`${target.hostName} is in a battle right now.`);
  if (mine.data()?.link?.uid) throw busy('End your current live co-host first.');
  await deleteDoc(linkRef(target.hostId, user.uid)).catch(() => {});
  await setDoc(linkRef(target.hostId, user.uid), { from: user.uid, name: profile.displayName, avatar: profile.avatar || '', status: 'pending', createdAt: serverTimestamp() });
}
export const cancelLinkInvite = toUid => deleteDoc(linkRef(toUid, store.get().user.uid)).catch(() => {});
export function watchSentLink(toUid, cb) {
  return onSnapshot(linkRef(toUid, store.get().user.uid), s => cb(s.exists() ? { id: s.id, ...s.data() } : null), () => cb(null));
}
export function watchLinkInvites(uid, cb) {
  return onSnapshot(query(collection(db, COL.liveRooms, uid, 'links'), where('status', '==', 'pending'), limit(10)),
    s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => { console.warn('[live] link invites', e.code); cb([]); });
}
export async function acceptLink(inv) {
  const me = store.get().user.uid;
  const [mine, theirs] = await Promise.all([getDoc(roomRef(me)), getDoc(roomRef(inv.from))]);
  if (mine.data()?.link?.uid) throw busy('End your current live co-host first.');
  if (mine.data()?.battleId) throw busy('Finish your battle first.');
  if (!theirs.exists() || theirs.data().status !== 'live') throw busy(`${inv.name} is no longer live.`);
  if (theirs.data().link?.uid && theirs.data().link.uid !== me) throw busy(`${inv.name} is co-hosting with another live.`);
  await updateDoc(linkRef(me, inv.from), { status: 'accepted', respondedAt: serverTimestamp() });
  await setLink(me, { uid: inv.from, name: inv.name, avatar: inv.avatar });
}
export const declineLink = inv => updateDoc(linkRef(store.get().user.uid, inv.from), { status: 'declined', respondedAt: serverTimestamp() });
/** A host links their own live to a partner (or unlinks with null). */
export const setLink = (hostUid, p) => updateDoc(roomRef(hostUid), { link: p ? { uid: p.uid, name: p.name || 'Legend', avatar: p.avatar || '', since: Date.now() } : null });

/** Host picks the camera layout; only the room doc changes, so no connection is touched. */
export const setLayout = (hostUid, layout, spotlight = null) => updateDoc(roomRef(hostUid), { layout, spotlight });
/** Host moves one person's picture in their camera box ({ x, y } in %, null = back to the default). Only the room doc changes. */
export const setFraming = (hostUid, uid, pos) => updateDoc(roomRef(hostUid), {
  [`framing.${uid}`]: pos ? { x: clampPct(pos.x), y: clampPct(pos.y) } : deleteField(),
});
const clampPct = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
function framingOf(f) {
  const out = {};
  if (f && typeof f === 'object') for (const [uid, p] of Object.entries(f)) {
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) out[uid] = { x: clampPct(p.x), y: clampPct(p.y) };
  }
  return out;
}
export const unseatGuest = (hostUid, uid) => updateDoc(roomRef(hostUid), { [`seats.${uid}`]: deleteField() });
export const setGuestForceMute = (hostUid, uid, v) => updateDoc(roomRef(hostUid), { [`seats.${uid}.forceMuted`]: v });
/** The host turns a co-host's camera off, or allows it again (then the co-host turns it on themselves). */
export const setGuestCamOff = (hostUid, uid, off) => updateDoc(roomRef(hostUid), { [`seats.${uid}.forceCamOff`]: !!off });
/** A guest leaves the stage voluntarily. */
export const leaveSeat = (hostUid) => updateDoc(roomRef(hostUid), { [`seats.${store.get().user.uid}`]: deleteField() });
