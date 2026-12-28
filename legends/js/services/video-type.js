/**
 * video-type.js — which type of video this phone sends to Cloudflare (services/live-cloud.js).
 *
 * Browsers take VP8 unless told otherwise, and many phones make VP8 with their processor. H.264 is what most
 * phones have a chip for, which is less work and less heat. So H.264 goes first only on a phone that says it makes
 * H.264 with a chip, in both sizes a camera is sent in, and VP8 without one. Everywhere else nothing changes.
 * The other types stay in the list: Cloudflare can still pick one of them.
 */
const SIZES = [[640, 360, 600_000], [320, 180, 250_000]];
const ANSWER_MS = 1500; // a browser that doesn't answer: as before

async function byChip(contentType) {
  const all = await Promise.all(SIZES.map(([width, height, bitrate]) =>
    navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', video: { contentType, width, height, bitrate, framerate: 24 } })));
  return all.every(r => r.supported && r.powerEfficient);
}
const H264 = 'video/H264;level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f';
let asked = null;
/** Is H.264 less work for this phone? Asked once. */
export function h264IsEasier() {
  return asked ||= Promise.race([
    (async () => !!h264First(RTCRtpSender.getCapabilities('video').codecs) && await byChip(H264) && !(await byChip('video/VP8')))().catch(() => false),
    new Promise(r => setTimeout(r, ANSWER_MS, false)),
  ]);
}
/** The same list with the H.264 every phone can show (constrained baseline) in front; null: this browser has none. */
export function h264First(codecs) {
  const plain = c => /^video\/h264$/i.test(c.mimeType) && /profile-level-id=42e0/i.test(c.sdpFmtpLine || '') && /packetization-mode=1/.test(c.sdpFmtpLine || '');
  const first = codecs.filter(plain);
  return first.length ? [...first, ...codecs.filter(c => !plain(c))] : null;
}
/** Pictures this connection has made so far, all sizes together, and whether they are H.264. */
export async function picturesMade(pc) {
  let made = 0, h264 = false;
  const stats = await pc.getStats();
  stats.forEach(r => {
    if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
    made += r.framesEncoded || 0;
    if (/h264/i.test(stats.get(r.codecId)?.mimeType || '')) h264 = true;
  });
  return { made, h264 };
}
