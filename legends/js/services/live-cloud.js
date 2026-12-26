/**
 * live-cloud.js — this phone's connections to Cloudflare Realtime for live video, through the Worker
 * (legends/worker/rtc-api.js; nothing secret is on the phone). services/media.js decides when to use them.
 *
 *   sendToCloud()    one connection that sends the camera and the microphone, whatever the number of viewers.
 *                    The video goes in two sizes (a: full, b: half); Cloudflare gives each viewer the one
 *                    their connection can take.
 *   watchFromCloud() one connection per camera watched.
 * Both give up with an error that has a `code` ('off', 'full', 'blocked', 'not_ready', …).
 */
import { auth } from '../core/firebase.js';
import { WORKER_URL } from '../core/config.js';

export async function rtc(op, body) {
  const r = await fetch(`${WORKER_URL}/legends/rtc/${op}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, idToken: await auth.currentUser.getIdToken() }), signal: AbortSignal.timeout?.(12000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `rtc ${r.status}`), { code: d.error || 'unreachable' });
  return d;
}

const fail = code => Object.assign(new Error(code), { code });
/** Cloudflare gets one complete description: wait for this phone's addresses, but not for a slow server. */
function gathered(pc, ms = 1500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(res => {
    const t = setTimeout(res, ms);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}
function connected(pc, ms = 12000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(fail('timeout')), ms);
    const look = () => {
      if (pc.connectionState === 'connected') { clearTimeout(t); res(); }
      else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { clearTimeout(t); rej(fail('no_connection')); }
    };
    pc.addEventListener('connectionstatechange', look); look();
  });
}
const newPc = iceServers => new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });

/** → { pc, id, cf }: cf is what this phone's presence says, so the others can find the camera. */
export async function sendToCloud({ host, ice, stream, audio, video, sizes }) {
  const pc = newPc(ice);
  try {
    const list = [];
    if (audio) list.push(['audio', pc.addTransceiver(audio, { direction: 'sendonly', streams: [stream] })]);
    if (video) list.push(['video', pc.addTransceiver(video, { direction: 'sendonly', streams: [stream], sendEncodings: sizes })]);
    if (!list.length) throw fail('nothing_to_send');
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    const d = await rtc('send', { host, sdp: pc.localDescription.sdp, tracks: list.map(([kind, t]) => ({ kind, mid: t.mid })) });
    await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
    await connected(pc);
    return { pc, id: d.session, cf: { s: d.session, a: !!audio, v: !!video } };
  } catch (e) { try { pc.close(); } catch {} throw e; }
}

/** Completes `pc` (made by the caller, who listens for its tracks) so it plays `from`'s camera. */
export async function watchFromCloud(pc, { host, from, lite }) {
  const d = await rtc('watch', { host, from, lite });
  if (pc.signalingState === 'closed') throw fail('closed');
  await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await gathered(pc);
  if (pc.signalingState === 'closed') throw fail('closed');
  await rtc('answer', { session: d.session, key: d.key, sdp: pc.localDescription.sdp });
  await connected(pc);
}
export const watchingPc = newPc;
