/**
 * live-video.js — live video through Cloudflare Realtime (the "SFU"): what the app and the Worker agree on.
 *
 * Off by default. It needs BOTH the Worker's secret REALTIME_APP_SECRET and the switch
 * siteSettings/liveVideo (Admin Control Center → Settings → Application). Otherwise lives stay phone to phone.
 */
export const VIDEO_MODES = ['off', 'test', 'on'];
/** Viewers with video per live through Cloudflare. Cloudflare bills what it sends to them, so the Worker enforces it. */
export const CLOUD_MAX_VIEWERS = 50;
/** … and in saver mode (cloudMode below): as many as phone to phone, with one light picture for all and STAGE boxes. */
export const SAVER_MAX_VIEWERS = 12;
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

/** The month data is counted in, 'YYYY-MM' (UTC). */
export const monthOf = t => new Date(t).toISOString().slice(0, 7);
/** A time as Firestore gives it, in the app or in the Worker → milliseconds (0: none). */
const toMs = v => (typeof v === 'number' ? v : typeof v?.toMillis === 'function' ? v.toMillis() : Date.parse(v) || 0);
/**
 * siteSettings/liveVideo → how this host's live goes through Cloudflare: 'full', 'saver' or 'off' (phone to phone).
 * Anything unknown is "off". capped, stopped { month, at }: this month's first or second data limit was reached then
 * (worker/cloud-usage.js). A new live is in saver mode after the first and phone to phone after the second, until the
 * month ends or the limit is raised; lives that were running already (room.startedAt) carry on as they are.
 */
export function cloudMode(cfg, hostUid, startedAt = null) {
  if (cfg?.mode !== 'on' && !(cfg?.mode === 'test' && Array.isArray(cfg.hosts) && cfg.hosts.includes(hostUid))) return 'off';
  const month = monthOf(Date.now()), began = toMs(startedAt);
  const after = mark => mark?.month === month && !(began > 0 && began < mark.at);
  return after(cfg.stopped) ? 'off' : after(cfg.capped) ? 'saver' : 'full';
}
export const cloudAllowed = (cfg, hostUid, startedAt) => cloudMode(cfg, hostUid, startedAt) !== 'off';
/** The viewers with video a camera sent through Cloudflare can have (cf.l: its phone is in saver mode). */
export const viewersOf = p => (p?.cf?.l ? SAVER_MAX_VIEWERS : CLOUD_MAX_VIEWERS);

/* ── How much a live sends ── */
/** The most one copy of a camera takes (bits a second), by how many cameras the live has; LITE: for a phone that asked for lighter video. */
export const boxBitrate = pubs => (pubs > STAGE ? 180_000 : pubs >= 3 ? 250_000 : 600_000);
export const LITE_BITRATE = 150_000, SOUND_BITRATE = 40_000;
/** What Cloudflare sends out for one live, in bits a second, at most: from everybody's presence in its video room. */
export function cloudBitrate(peers, onStage, saver = false) {
  const all = [...peers], sends = all.filter(([u, p]) => onStage(u) && p?.publish === true && sendsCloud(p));
  const pub = u => onStage(u) && peers.get(u)?.publish === true, full = boxBitrate(all.filter(([u]) => pub(u)).length);
  const box = saver ? Math.min(LITE_BITRATE, full) : full, most = saver ? SAVER_MAX_VIEWERS : CLOUD_MAX_VIEWERS;
  let bits = 0;
  for (const [from, src] of sends) for (const [to, p] of all) {
    if (to === from || !viaCloud(src, p, pub(to)) || (!pub(to) && queuePlace(peers, to, from, pub) >= most)) continue;
    if (src.cf.v && src.cam !== false) bits += p.lq ? Math.min(LITE_BITRATE, box) : box;
    if (src.cf.a && src.mic !== false) bits += SOUND_BITRATE;
  }
  return bits * 1.1; // … and what wraps it on the way
}

/** A phone's presence in the live's room (services/media.js): cf = it sends through Cloudflare (l: in saver mode), w = it can watch that way. */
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
