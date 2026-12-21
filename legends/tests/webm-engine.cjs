/**
 * webm-engine.cjs — the replay/clip WebM engine (legends/js/media/webm.js) on real recordings.
 *
 * Records WebM in Chromium with MediaRecorder (as the live recorder does), indexes it chunk by
 * chunk, assembles stored replays from equal-sized upload parts, cuts clips without re-encoding,
 * and checks the results with ffprobe/ffmpeg and by seeking in a real <video> element.
 *   node legends/tests/webm-engine.cjs      (needs playwright on NODE_PATH, ffmpeg + ffprobe)
 */
const { chromium } = require('playwright');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'webm-engine-'));
let pass = 0, fail = 0;
const ok = (cond, msg, extra = '') => { if (cond) { pass++; console.log('  ✓', msg); } else { fail++; console.log('  ✗', msg, extra); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]).toString());
  return { duration: Number(j.format.duration), streams: j.streams };
}
function packets(file, stream = 'v') {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', stream, '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file]).toString().trim().split('\n').filter(Boolean);
  return out.map(l => { const [t, f] = l.split(','); return { t: Number(t), key: (f || '').includes('K') }; });
}
function decodeErrors(file, args = []) {
  const r = spawnSync('ffmpeg', ['-v', 'error', ...args, '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  // Chrome's encoder sometimes gives two early frames the same timestamp; ffmpeg's null muxer
  // reports that for the raw recording too, so it is not a fault of the stored file.
  return (r.stderr || '').split('\n').filter(l => !/non monotonically increasing dts/.test(l)).join('\n').trim();
}

async function record(page, { secs, alpha = false, keyframeMs = 2000, slice = 2000 }) {
  const parts = await page.evaluate(async ({ secs, alpha, keyframeMs, slice }) => {
    const c = document.createElement('canvas'); c.width = 540; c.height = 960;
    const g = c.getContext('2d', { alpha }); let f = 0;
    const t = setInterval(() => { f++; g.fillStyle = `hsl(${f * 3 % 360},70%,40%)`; g.fillRect(0, 0, 540, 960); g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText(String(f), 100, 400 + (f % 50) * 4); }, 1000 / 24);
    const ac = new AudioContext(); const o = ac.createOscillator(); const d = ac.createMediaStreamDestination(); o.connect(d); o.start();
    const stream = new MediaStream([...c.captureStream(24).getVideoTracks(), ...d.stream.getAudioTracks()]);
    const opts = { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 1000000, audioBitsPerSecond: 64000 };
    if (keyframeMs) opts.videoKeyFrameIntervalDuration = keyframeMs;
    const rec = new MediaRecorder(stream, opts);
    const chunks = [];
    rec.ondataavailable = e => chunks.push(e.data);
    rec.start(slice);
    await new Promise(r => setTimeout(r, secs * 1000));
    await new Promise(r => { rec.onstop = r; rec.stop(); });
    clearInterval(t); ac.close();
    const out = [];
    for (const ch of chunks) { const b = new Uint8Array(await ch.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); out.push(btoa(s)); }
    return out;
  }, { secs, alpha, keyframeMs, slice });
  return parts.map(b => new Uint8Array(Buffer.from(b, 'base64')));
}

/**
 * Store a recording the way the live recorder uploads it: parts 2, 3, … go up during the live as
 * soon as their bytes are final (closedEnd), part 1 (the header) and the rest at the end.
 */
function storeReplay(W, chunks, { partSize: P }) {
  const R = W.RESERVE;
  const ix = new W.WebmIndexer();
  const raw = Buffer.concat(chunks.map(c => Buffer.from(c)));
  const patches = [], early = [];
  const rawPiece = (a, b) => W.applyPatches(new Uint8Array(raw.subarray(a, b)), a, patches);
  let res, next = 2;
  for (const c of chunks) {
    res = ix.push(c);
    patches.push(...res.patches);
    while (ix.header && next * P - R <= res.closedEnd) { early.push(rawPiece(...W.partRawRange(next, P))); next++; }
  }
  const rawEnd = res.safeEnd;
  const closing = W.closingPatch(res.open, rawEnd);
  if (closing) patches.push(closing);
  const { head, tail, total, durationMs } = W.buildReplayHead(ix.header, { rawEnd, cues: ix.cues, lastTime: ix.lastTime });
  const F = ix.header.firstCluster;
  // Stored bytes [a, b) once the live has ended: the head, the recording shifted by R, the Cues.
  const stored = (a, b) => {
    const out = [];
    const take = (s0, s1, get) => { const x = Math.max(a, s0), y = Math.min(b, s1); if (x < y) out.push(Buffer.from(get(x - s0, y - s0))); };
    take(0, F + R, (x, y) => head.subarray(x, y));
    take(F + R, rawEnd + R, (x, y) => rawPiece(F + x, F + y));
    take(rawEnd + R, total, (x, y) => tail.subarray(x, y));
    return Buffer.concat(out);
  };
  const n = Math.ceil(total / P), parts = [];
  for (let k = 1; k <= n; k++) parts.push(k >= 2 && k < next ? Buffer.from(early[k - 2]) : stored((k - 1) * P, Math.min(total, k * P)));
  const earlyOk = early.every((e, i) => Buffer.from(e).equals(stored((i + 1) * P, (i + 2) * P)));
  return { ix, raw, rawEnd, parts, early: early.length, earlyOk, file: Buffer.concat(parts), total, durationMs };
}

/** The Segment's children: [{ id, size }] (size -1 = unknown) and whether they end the file exactly. */
function segmentChildren(W, buf) {
  const e = W.readId(buf, 0), es = W.readSize(buf, e.len);
  let p = e.len + es.len + es.size;
  const sg = W.readId(buf, p), ss = W.readSize(buf, p + sg.len);
  p += sg.len + ss.len;
  const out = [];
  while (p < buf.length) {
    const i = W.readId(buf, p), s = W.readSize(buf, p + i.len);
    out.push({ id: i.id, size: s.size });
    if (s.unknown) break;
    p += i.len + s.len + s.size;
  }
  return { list: out, exact: p === buf.length && !ss.unknown && p - (e.len + es.len + es.size + sg.len + ss.len) === ss.size };
}

const bufferSource = buf => ({ size: buf.length, read: async (a, b) => new Uint8Array(buf.subarray(a, b)) });

(async () => {
  const W = await import(path.join(__dirname, '../js/media/webm.js'));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.goto('about:blank');

  console.log('Recording 20 s in Chromium (opaque canvas, key frame every 2 s)…');
  const chunks = await record(page, { secs: 20 });
  const rawFile = path.join(OUT, 'raw.webm');
  fs.writeFileSync(rawFile, Buffer.concat(chunks.map(c => Buffer.from(c))));
  const srcVideo = packets(rawFile, 'v'), srcAudio = packets(rawFile, 'a');
  console.log(`  ${chunks.length} chunks, ${fs.statSync(rawFile).size} bytes, ${srcVideo.length} video / ${srcAudio.length} audio packets`);

  console.log('Indexer');
  {
    const a = new W.WebmIndexer(); for (const c of chunks) a.push(c);
    // The same bytes in random small pieces must give the same index.
    const all = Buffer.concat(chunks.map(c => Buffer.from(c)));
    const b = new W.WebmIndexer(); let seed = 7;
    for (let p = 0; p < all.length;) { seed = (seed * 1103515245 + 12345) % 2147483648; const n = 1 + seed % 6000; b.push(new Uint8Array(all.subarray(p, p + n))); p += n; }
    ok(a.header && a.header.video && a.header.video.width === 540 && a.header.video.height === 960, 'header: VP8 540×960 video track found');
    ok(a.header.audio && /OPUS/.test(a.header.audio.codec), 'header: Opus audio track found');
    const keyTimes = srcVideo.filter(p => p.key).map(p => p.t);
    ok(a.cues.length === keyTimes.length, `one cue per key frame (${a.cues.length} cues, ffprobe sees ${keyTimes.length} key frames)`);
    ok(a.cues.every((c, i) => near(c.t / 1000, keyTimes[i], 0.002)), 'cue times match the key frames');
    ok(JSON.stringify(a.cues) === JSON.stringify(b.cues) && a.safeEnd === b.safeEnd && a.lastTime === b.lastTime, 'same index when fed in random small pieces');
    ok(a.safeEnd === all.length, 'safeEnd reaches the end of a complete recording');
    ok(near(a.lastTime / 1000, srcAudio.at(-1).t, 0.05) || near(a.lastTime / 1000, srcVideo.at(-1).t, 0.05), 'latest block time tracked');
  }

  console.log('Stored replay (parts of 256 KiB)');
  const P = 256 * 1024;
  const st = storeReplay(W, chunks, { partSize: P });
  const stored = path.join(OUT, 'replay.webm');
  fs.writeFileSync(stored, st.file);
  ok(st.parts.length >= 3, `uploaded in ${st.parts.length} parts`);
  ok(st.early >= 1 && st.early === st.parts.length - 2, `${st.early} part(s) uploaded during the live, before it ended`);
  ok(st.earlyOk, 'parts uploaded during the live are exactly those bytes of the finished file');
  ok(st.parts.slice(0, -1).every(p => p.length === P), 'every part but the last is exactly the part size');
  ok(st.file.length === st.total, 'stored size is as computed');
  {
    const sc = segmentChildren(W, st.file);
    const clusters = sc.list.filter(x => x.id === W.ID.Cluster);
    ok(clusters.length > 5 && clusters.every(x => x.size >= 0) && sc.exact && sc.list.at(-1).id === W.ID.Cues,
      `every size is known: Segment, ${clusters.length} clusters, then the Cues end the file`);
  }
  {
    const pr = probe(stored);
    const v = pr.streams.find(s => s.codec_type === 'video');
    ok(near(pr.duration, srcAudio.at(-1).t, 0.25), `ffprobe reads the duration (${pr.duration.toFixed(2)} s)`);
    ok(v && v.codec_name === 'vp8' && v.width === 540 && v.height === 960, 'ffprobe: vp8 540×960');
    ok(packets(stored, 'v').length === srcVideo.length && packets(stored, 'a').length === srcAudio.length, 'every recorded video and audio packet is in the stored file');
    ok(decodeErrors(stored) === '', 'the stored replay decodes without errors', decodeErrors(stored));
    ok(decodeErrors(stored, ['-ss', '13']) === '', 'decodes after a seek to 13 s', decodeErrors(stored, ['-ss', '13']));
    const idx = await W.readReplayIndex(bufferSource(st.file));
    ok(idx.cues.length === st.ix.cues.length && idx.cuesAt != null, 'the Cues are found through the SeekHead');
    ok(near(idx.durationMs, st.durationMs, 1), 'Duration in the Info');
    let cuesOk = true;
    for (const c of idx.cues) {
      const i = W.readId(st.file, c.cluster);
      if (!i || i.id !== W.ID.Cluster) { cuesOk = false; break; }
      const s = W.readSize(st.file, c.cluster + i.len);
      const blockAt = c.cluster + i.len + s.len + c.rel, bi = W.readId(st.file, blockAt);
      if (!bi || ![W.ID.SimpleBlock, W.ID.BlockGroup].includes(bi.id)) { cuesOk = false; break; }
    }
    ok(cuesOk, 'every cue points at a cluster and at its key frame block');
  }

  console.log('Crash: the recording cut off mid-live');
  {
    const k = Math.floor(chunks.length / 2);
    const half = storeReplay(W, chunks.slice(0, k), { partSize: P });
    const f = path.join(OUT, 'crash.webm'); fs.writeFileSync(f, half.file);
    ok(half.rawEnd <= half.raw.length && decodeErrors(f) === '' && half.earlyOk, `a replay from the first ${k} chunks decodes cleanly`, decodeErrors(f));
    ok(near(probe(f).duration, half.durationMs / 1000, 0.05), 'its duration is right');
    // Cut inside a block (as if the last chunk had been half written): the replay ends before it.
    const cutAt = half.raw.length - 1000;
    const torn = storeReplay(W, [...chunks.slice(0, k - 1), chunks[k - 1].subarray(0, chunks[k - 1].length - 1000)], { partSize: P });
    const tf = path.join(OUT, 'torn.webm'); fs.writeFileSync(tf, torn.file);
    ok(torn.rawEnd <= cutAt && decodeErrors(tf) === '' && segmentChildren(W, torn.file).exact, 'a recording torn mid-block is stored up to its last whole block', decodeErrors(tf));
  }

  console.log('Clips without re-encoding');
  const idx = await W.readReplayIndex(bufferSource(st.file));
  const keys = W.keyframeTimes(idx);
  for (const [a, b, label] of [[7300, 12800, 'short clip'], [0, 4000, 'clip from the start'], [2000, 18500, 'highlight'], [15500, 99999, 'to the end']]) {
    const clip = await W.cutClip(bufferSource(st.file), idx, { startMs: a, endMs: Math.min(b, idx.durationMs) });
    const f = path.join(OUT, `clip-${a}.webm`); fs.writeFileSync(f, Buffer.concat(clip.parts.map(x => Buffer.from(x))));
    const expectStart = Math.max(keys[0], ...keys.filter(t => t <= a)); // before the first key frame: the first one
    const vp = packets(f, 'v'), pr = probe(f);
    ok(near(clip.startMs, expectStart, 1), `${label}: starts at the key frame ${expectStart} ms (asked ${a})`);
    ok(vp.length && vp[0].key && near(vp[0].t, 0, 0.002), `${label}: first frame is a key frame at 0 s`);
    ok(near(pr.duration, clip.durationMs / 1000, 0.08), `${label}: duration ${pr.duration.toFixed(2)} s as reported`);
    ok(near(clip.durationMs, Math.min(b, idx.durationMs) - expectStart, 120), `${label}: covers the asked range`);
    ok(decodeErrors(f) === '' && clip.size === fs.statSync(f).size, `${label}: decodes without errors`, decodeErrors(f));
    const ci = await W.readReplayIndex(bufferSource(fs.readFileSync(f)));
    ok(ci.cues.length >= 1 && ci.cues[0].t === 0, `${label}: has its own seek index`);
  }

  console.log('Other encoders');
  {
    // Canvas with alpha: Chromium writes video as BlockGroups (with BlockAdditions).
    const alpha = await record(page, { secs: 8, alpha: true });
    const s2 = storeReplay(W, alpha, { partSize: P });
    const f = path.join(OUT, 'alpha.webm'); fs.writeFileSync(f, s2.file);
    ok(s2.ix.cues.length >= 3 && decodeErrors(f) === '', `BlockGroup recording: ${s2.ix.cues.length} key frames, stored file decodes`, decodeErrors(f));
    const c2 = await W.cutClip(bufferSource(s2.file), await W.readReplayIndex(bufferSource(s2.file)), { startMs: 2500, endMs: 6000 });
    const cf = path.join(OUT, 'alpha-clip.webm'); fs.writeFileSync(cf, Buffer.concat(c2.parts.map(x => Buffer.from(x))));
    ok(decodeErrors(cf) === '' && packets(cf, 'v')[0].key, 'BlockGroup clip decodes and starts on a key frame');
    // Chromium's default key frame spacing (no interval option): clips still work.
    const dflt = await record(page, { secs: 10, keyframeMs: 0 });
    const s3 = storeReplay(W, dflt, { partSize: P });
    const c3 = await W.cutClip(bufferSource(s3.file), await W.readReplayIndex(bufferSource(s3.file)), { startMs: 6000, endMs: 9000 });
    ok(c3.startMs <= 6000 && c3.durationMs > 2900, `default key frames: clip starts at ${c3.startMs} ms`);
    // ffmpeg's WebM (known-size clusters, its own Cues) can be read and cut too.
    const ff = path.join(OUT, 'ffmpeg.webm');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '8',
      '-c:v', 'libvpx', '-g', '25', '-b:v', '300k', '-c:a', 'libopus', ff]);
    const fb = fs.readFileSync(ff);
    const fi = await W.readReplayIndex(bufferSource(fb));
    const c4 = await W.cutClip(bufferSource(fb), fi, { startMs: 3500, endMs: 6000 });
    const cf4 = path.join(OUT, 'ffmpeg-clip.webm'); fs.writeFileSync(cf4, Buffer.concat(c4.parts.map(x => Buffer.from(x))));
    ok(fi.cues.length >= 7 && near(c4.startMs, 3000, 1) && decodeErrors(cf4) === '', `ffmpeg WebM: ${fi.cues.length} cues, clip from ${c4.startMs} ms decodes`);
    // Without Cues the clusters are scanned.
    const noCues = path.join(OUT, 'nocues.webm');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', ff, '-c', 'copy', '-cues_to_front', '0', '-reserve_index_space', '0', '-live', '1', noCues]);
    const ni = await W.readReplayIndex(bufferSource(fs.readFileSync(noCues)));
    ok(ni.cues.length >= 7, `no Cues: key frames found by scanning (${ni.cues.length})`);
  }

  console.log('Seeking in a browser');
  {
    const server = http.createServer((req, res) => {
      const buf = fs.readFileSync(path.join(OUT, path.basename(req.url)));
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (!m) { res.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': buf.length, 'Accept-Ranges': 'bytes' }); return res.end(buf); }
      const a = Number(m[1]), b = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
      res.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${buf.length}`, 'Accept-Ranges': 'bytes' });
      res.end(buf.subarray(a, b + 1));
    }).listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${base}/replay.webm`).catch(() => {});
    for (const name of ['replay.webm', 'clip-2000.webm']) {
      const r = await page.evaluate(async src => {
        const v = document.createElement('video'); v.muted = true; v.src = src; document.body.appendChild(v);
        await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('load ' + v.error?.code)); });
        const duration = v.duration;
        const t0 = performance.now();
        v.currentTime = duration * 0.7;
        await new Promise(res => { v.onseeked = res; setTimeout(res, 8000); });
        const seekMs = performance.now() - t0;
        await v.play().catch(() => {});
        await new Promise(res => setTimeout(res, 600));
        const out = { duration, seekMs, at: v.currentTime, ready: v.readyState };
        v.remove();
        return out;
      }, `${base}/${name}`);
      ok(Number.isFinite(r.duration) && r.duration > 3, `${name}: the browser knows the duration (${r.duration.toFixed(2)} s)`);
      ok(r.seekMs < 3000 && r.at >= r.duration * 0.69, `${name}: seeks to 70% in ${Math.round(r.seekMs)} ms and plays on (${r.at.toFixed(2)} s)`);
    }
    server.close();
  }

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
