/**
 * net-quality.js — how good the internet of a phone on stage is, measured while it sends (services/media.js watchNet),
 * so it works on every phone: Safari says nothing about the connection, and "4G" can be slow and 3G fine.
 *
 *   good  (Wi-Fi, 5G, most 4G/LTE)  everything as usual
 *   weak  (a busy or distant 4G)    lighter video
 *   bad   (3G, one bar)             the smallest video that is still a picture; the sound comes first
 * The browser fits what it sends to the connection by itself. This makes it stop trying for more than there is, which
 * is what freezes a picture and breaks up a voice. A viewer needs none of it: Cloudflare gives each the size that fits.
 */
export const NET_EVERY = 4000;
const WORSE_AFTER = 2, BETTER_AFTER = 5, BETTER_MOST = 40; // looks in a row
const ORDER = ['bad', 'weak', 'good'];

/** One look. loss 0…1; rtt in seconds; held: the browser holds the video back for the connection; room: bits a second it thinks there are. */
export function lookAt({ loss = 0, rtt = 0, held = false, room = null }) {
  const short = n => held && room != null && room < n; // the estimate means little while nothing pushes against it
  if (loss >= 0.15 || rtt >= 1.2 || short(220_000)) return 'bad';
  if (loss >= 0.06 || rtt >= 0.6 || short(450_000)) return 'weak';
  return 'good';
}

/** Looks → what to go by. Down soon, up later and one step at a time; each time it was too early, it waits longer. */
export function netMeter() {
  let now = 'good', worse = [], better = 0, wait = BETTER_AFTER, rose = 0, n = 0;
  return {
    get level() { return now; },
    look(sample) {
      n++;
      const at = ORDER.indexOf(lookAt(sample)), is = ORDER.indexOf(now);
      if (at < is) {
        better = 0; worse.push(at);
        if (worse.length >= WORSE_AFTER) {
          if (rose && n - rose < 15) wait = Math.min(BETTER_MOST, wait * 2);
          now = ORDER[Math.max(...worse)]; worse = [];
        }
      } else {
        worse = []; better = at > is ? better + 1 : 0;
        if (better >= wait) { now = ORDER[is + 1]; better = 0; rose = n; }
      }
      return now;
    },
  };
}

/** The most to send at each level: big and small copy of the video, pictures a second, and the sound. null: as usual. */
export const NET_LIMITS = {
  good: null,
  weak: { video: 250_000, small: 120_000, fps: 20, voice: 40_000, music: 64_000 },
  bad: { video: 120_000, small: 70_000, fps: 12, voice: 24_000, music: 40_000 },
};

/** Reads one look from the connections that send. before: Map kept by the caller. null: nothing sent yet. */
export async function readNet(pcs, before) {
  let lost = 0, sent = 0, rtt = 0, room = null, held = false, any = false;
  for (const pc of pcs) {
    if (!pc || pc.connectionState !== 'connected') continue;
    const stats = await pc.getStats().catch(() => null);
    if (!stats) continue;
    const list = [...stats.values()];
    for (const r of list) {
      if (r.type === 'outbound-rtp') {
        const id = `${r.id}@${r.ssrc}`, was = before.get(id) ?? null, now = r.packetsSent || 0;
        before.set(id, now);
        if (was != null && now > was) { sent += now - was; any = true; }
        if (r.kind === 'video' && r.qualityLimitationReason === 'bandwidth') held = true;
      } else if (r.type === 'remote-inbound-rtp') {
        const id = `${r.id}@${r.ssrc}`, was = before.get(id) ?? null, now = r.packetsLost || 0;
        before.set(id, now);
        if (was != null && now > was) lost += now - was;
      } else if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        if (r.currentRoundTripTime > 0) rtt = rtt ? Math.min(rtt, r.currentRoundTripTime) : r.currentRoundTripTime;
        if (r.availableOutgoingBitrate > 0) room = Math.max(room || 0, r.availableOutgoingBitrate);
      }
    }
  }
  // The best of several connections: one viewer far away or on a bad connection says nothing about this phone's.
  return any ? { loss: sent > 20 ? Math.min(1, lost / sent) : 0, rtt, held, room } : null;
}
