/**
 * fake-realtime.cjs — stands in for Cloudflare Realtime (SFU) in the browser suites: the parts of its API that
 * legends/worker/rtc-api.js uses, in the shapes Cloudflare documents, on http://127.0.0.1:8790/v1. A browser page
 * does the video: it receives each camera and passes it on. It answers simulcast offers with one size only, so
 * choosing between sizes is not covered here. It can't prove that Cloudflare itself behaves the same.
 */
const http = require('node:http');
const APP = 'test-app', SECRET = 'test-app-secret';

/** In the page. */
const inPage = () => {
  const S = window.S = new Map(); let n = 0;
  const gathered = pc => new Promise(r => { if (pc.iceGatheringState === 'complete') return r(); const t = setTimeout(r, 1500); pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); r(); } }; });
  window.api = {
    open() { const id = `sess${String(++n).padStart(4, '0')}${Math.random().toString(36).slice(2, 12)}`; S.set(id, { pc: new RTCPeerConnection(), local: {}, remote: {} }); return id; },
    async push(id, { sessionDescription, tracks }) {
      const s = S.get(id);
      await s.pc.setRemoteDescription(sessionDescription);
      await s.pc.setLocalDescription(); await gathered(s.pc);
      for (const t of tracks) s.local[t.trackName] = s.pc.getTransceivers().find(x => x.mid === t.mid).receiver.track;
      // A browser only passes on sound that is also playing somewhere
      for (const t of Object.values(s.local)) if (t.kind === 'audio') { const el = s.el = new Audio(); el.muted = true; el.srcObject = new MediaStream([t]); el.play().catch(() => {}); }
      return { sessionDescription: { type: 'answer', sdp: s.pc.localDescription.sdp }, tracks: tracks.map(t => ({ trackName: t.trackName, mid: t.mid })) };
    },
    async pull(id, { tracks }) {
      const s = S.get(id), out = [];
      for (const t of tracks) {
        const src = S.get(t.sessionId), track = src?.pc.connectionState === 'connected' && src.local[t.trackName];
        if (!track) { out.push({ sessionId: t.sessionId, trackName: t.trackName, errorCode: 'not_found_track_error', errorDescription: 'no such track' }); continue; }
        const x = s.pc.addTransceiver(track, { direction: 'sendonly' }); out.push({ x, t });
        // Cloudflare passes video on as it is: whoever watches is offered the type the camera is sent in, and no other.
        if (track.kind === 'video') {
          let mime = null; const st = await src.pc.getStats(); st.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video' && r.codecId) mime = st.get(r.codecId)?.mimeType; });
          const only = RTCRtpSender.getCapabilities('video').codecs.filter(c => c.mimeType === mime && (!/264/.test(mime) || /42e01f/.test(c.sdpFmtpLine)));
          if (only.length) x.setCodecPreferences(only);
        }
      }
      if (out.some(o => o.errorCode)) return { tracks: out.map(o => (o.x ? { trackName: o.t.trackName } : o)) };
      await s.pc.setLocalDescription(); await gathered(s.pc);
      return { requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: s.pc.localDescription.sdp },
        tracks: out.map(({ x, t }) => { s.remote[x.mid] = x; return { sessionId: t.sessionId, trackName: t.trackName, mid: x.mid }; }) };
    },
    async answer(id, { sessionDescription }) { await S.get(id).pc.setRemoteDescription(sessionDescription); return {}; },
    async close(id, { tracks }) { const s = S.get(id); for (const t of tracks) await s.remote[t.mid]?.sender.replaceTrack(null); return { tracks: tracks.map(t => ({ mid: t.mid })) }; },
    kill(id) { S.get(id)?.pc.close(); },
    look() { return [...S].map(([id, s]) => ({ id, state: s.pc.connectionState, sends: Object.keys(s.local), watches: Object.values(s.remote).filter(x => x.sender.track).length })); },
  };
};

async function fakeRealtime(browser, url) {
  const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] }), page = await ctx.newPage();
  await page.goto(url); await page.evaluate(async () => { window.keep = await navigator.mediaDevices.getUserMedia({ audio: true }); }); // real addresses, as phones with a camera have
  await page.evaluate(inPage);
  const log = [], mode = { down: false };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString(), body = text ? JSON.parse(text) : null;
    const reply = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    const m = req.url.match(/^\/v1\/apps\/([^/]+)\/sessions\/([^/]+)(?:\/(.+))?$/);
    log.push({ method: req.method, path: m && (m[3] || m[2]), body });
    if (mode.down) return reply(503, { errorCode: 'temporarily_unavailable_error', errorDescription: 'down' });
    if (!m || m[1] !== APP) return reply(404, { errorCode: 'not_found', errorDescription: 'no such app' });
    if (req.headers.authorization !== `Bearer ${SECRET}`) return reply(401, { errorCode: 'unauthorized', errorDescription: 'secret' });
    const run = (fn, ...a) => page.evaluate(([f, x]) => window.api[f](...x), [fn, a]);
    try {
      const op = `${req.method} ${m[3] || m[2]}`;
      if (op === 'POST new') return text ? reply(400, { errorCode: 'decoding_error', errorDescription: 'no body here' }) : reply(201, { sessionId: await run('open') });
      if (op === 'POST tracks/new') return reply(200, await run(body.tracks[0].location === 'local' ? 'push' : 'pull', m[2], body));
      if (op === 'PUT renegotiate') return reply(200, await run('answer', m[2], body));
      if (op === 'PUT tracks/close' && body.force === true) return reply(200, await run('close', m[2], body));
      return reply(405, { errorCode: 'invalid_params', errorDescription: op });
    } catch (e) { reply(406, { errorCode: 'invalid_session_description', errorDescription: e.message.slice(0, 200) }); }
  });
  await new Promise(r => server.listen(8790, '127.0.0.1', r));
  return { log, mode, look: () => page.evaluate(() => window.api.look()), kill: id => page.evaluate(i => window.api.kill(i), id), close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}
/** Adds the two keys to the local Worker, or takes them away. */
const keys = (worker, on) => fetch(`${worker}/__test/realtime?on=${on ? 1 : 0}`, { method: 'POST' }).then(r => r.json());
module.exports = { fakeRealtime, keys, APP, SECRET };
