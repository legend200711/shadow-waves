/**
 * speaking.js — who is talking on stage right now, for the microphone badge on each camera.
 *
 * A small level meter (Web Audio) listens to the microphone tracks this phone already has: its
 * own microphone and every co-host it already hears. Nothing is sent, received or changed. Where
 * Web Audio can't run (or the browser hasn't let it start yet), nobody is marked as talking and
 * the badges just show whether each microphone is on.
 *
 * speakingMeter(onChange(talking: Set<uid>)) → { sync(Map<uid, MediaStreamTrack>), talking, destroy() }
 */
const LOUD = 0.035; // RMS level that counts as talking
const HOLD_MS = 700; // stay "talking" this long after the last loud moment

export function speakingMeter(onChange) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  const meters = new Map(); // uid → { track, src, an, buf, loudAt }
  const talking = new Set();
  let ctx = null, sink = null, timer = 0, destroyed = false;
  const resume = () => { if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  addEventListener('pointerdown', resume, { passive: true });

  function drop(uid) {
    const m = meters.get(uid);
    try { m.src.disconnect(); m.an.disconnect(); } catch { /* already gone */ }
    meters.delete(uid);
    return talking.delete(uid);
  }
  /** The tracks to listen to now (uid → its microphone track); others stop being metered. */
  function sync(tracks) {
    if (!AC || destroyed) return;
    let changed = false;
    for (const [uid, m] of [...meters]) if (tracks.get(uid) !== m.track || m.track.readyState === 'ended') changed = drop(uid) || changed;
    for (const [uid, track] of tracks) {
      if (meters.has(uid) || !track || track.readyState === 'ended') continue;
      try {
        if (!ctx) { ctx = new AC(); sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination); }
        const src = ctx.createMediaStreamSource(new MediaStream([track]));
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        src.connect(an); an.connect(sink); // silent: the meter is pulled, nothing is played twice
        meters.set(uid, { track, src, an, buf: new Uint8Array(an.fftSize), loudAt: 0 });
      } catch { /* this browser can't meter this track */ }
    }
    resume();
    if (meters.size && !timer) timer = setInterval(tick, 150);
    if (!meters.size && timer) { clearInterval(timer); timer = 0; }
    if (changed) onChange?.(talking);
  }
  function tick() {
    const now = performance.now();
    let changed = false;
    for (const [uid, m] of meters) {
      // A muted track (mic switched off) sends silence: it reads as quiet.
      m.an.getByteTimeDomainData(m.buf);
      let sum = 0;
      for (let i = 0; i < m.buf.length; i++) { const d = (m.buf[i] - 128) / 128; sum += d * d; }
      if (m.track.enabled !== false && Math.sqrt(sum / m.buf.length) > LOUD) m.loudAt = now;
      const on = now - m.loudAt < HOLD_MS && m.loudAt > 0;
      if (on !== talking.has(uid)) { on ? talking.add(uid) : talking.delete(uid); changed = true; }
    }
    if (changed) onChange?.(talking);
  }
  return {
    sync, talking,
    destroy() {
      destroyed = true;
      clearInterval(timer); timer = 0;
      removeEventListener('pointerdown', resume);
      for (const uid of [...meters.keys()]) drop(uid);
      ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}
