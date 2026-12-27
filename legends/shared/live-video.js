/**
 * live-video.js — live video through Cloudflare Realtime (the "SFU"): what the app and the Worker agree on.
 *
 * Off by default. It needs BOTH the Worker's secret REALTIME_APP_SECRET and the switch
 * siteSettings/liveVideo (Admin Control Center → Settings → Application). Otherwise lives stay phone to phone.
 */
export const VIDEO_MODES = ['off', 'test', 'on'];
/** Viewers with video per live through Cloudflare. Cloudflare bills what it sends to them, so the Worker enforces it. */
export const CLOUD_MAX_VIEWERS = 50;
export const MAX_TEST_HOSTS = 5;
/** Boxes on stage, the host's included. More than STAGE only while the host's camera goes through Cloudflare:
    phone to phone, everybody would send their camera to everybody else. firestore-wave.rules has the same numbers. */
export const STAGE = 6, CLOUD_STAGE = 9;
/** The room's stageMax is written by the host's phone (views/live-room.js); the rules and the Worker check cloudAllowed() too. */
export const stageMax = room => (room?.stageMax === CLOUD_STAGE ? CLOUD_STAGE : STAGE);

/** Two linked lives (co-hosting or Host vs Host): how many of the other host's guests are shown here. More while both
    lives go through Cloudflare; never more than LINKED_BOXES cameras on one screen, and this live's own people first. */
export const THEIR_GUESTS = 2, CLOUD_THEIR_GUESTS = 4, LINKED_BOXES = 10;
export function guestsShown(theirs, mine) {
  if (!theirs || !mine) return [];
  const own = mine.seats || {}, both = stageMax(theirs) === CLOUD_STAGE && stageMax(mine) === CLOUD_STAGE;
  const max = Math.min(both ? CLOUD_THEIR_GUESTS : THEIR_GUESTS, LINKED_BOXES - 2 - Object.keys(own).length);
  return Object.entries(theirs.seats || {}).filter(([uid]) => !own[uid] && uid !== mine.hostId && uid !== theirs.hostId)
    .sort(([a, x], [b, y]) => x.slot - y.slot || (a < b ? -1 : 1)).slice(0, Math.max(0, max)).map(([uid, seat]) => ({ uid, name: seat.name, avatar: seat.avatar, slot: seat.slot, seat }));
}

/** siteSettings/liveVideo → may this host's lives go through Cloudflare? Anything unknown is "no". */
export function cloudAllowed(cfg, hostUid) {
  if (cfg?.mode === 'on') return true;
  return cfg?.mode === 'test' && Array.isArray(cfg.hosts) && cfg.hosts.includes(hostUid);
}

/** A phone's presence in the live's room (services/media.js): cf = it sends through Cloudflare, w = it can watch that way. */
export const sendsCloud = p => !!p?.cf?.s;
/** Does `to` get `from`'s video through Cloudflare? Both sides, and the Worker, work it out from the same presence. */
export function viaCloud(from, to, toPublishes) {
  if (!sendsCloud(from) || !to?.w) return false;
  return toPublishes ? sendsCloud(to) && !!from.w : true; // two people on stage: the same way in both directions
}
/** The place of a viewer in a live's queue for `from`'s video, among those who get it the same way. Infinity: not in the live. */
export function queuePlace(peers, uid, from, isPublisher, isRefused = () => false) {
  const src = peers.get(from), way = viaCloud(src, peers.get(uid), false);
  const line = [...peers].filter(([u, p]) => !isPublisher(u) && !isRefused(u) && viaCloud(src, p, false) === way)
    .sort((a, b) => ((a[1].ts || 0) - (b[1].ts || 0)) || (a[0] < b[0] ? -1 : 1));
  const i = line.findIndex(([u]) => u === uid);
  return i < 0 ? Infinity : i;
}
