/**
 * e2e-replays.cjs — live replays and clips, in Chromium against the emulators + local Worker.
 *
 *   A host goes live with "Record a replay" on, a co-host joins the stage, part uploads fail for
 *   a while (and recover), the host pauses and resumes the recording, ends the live and saves
 *   the replay from the end-of-live sheet. Then: the stored file is a seekable WebM; viewers find
 *   it in Live Feed → Replays and play/seek it; a viewer clips a moment (trim, preview, publish)
 *   which waits for the host's approval; approved, it shows in Moments, the Home feed and with a
 *   credit linking back to the replay; the host clips their own live; viewer clipping is turned
 *   off / opened; the host removes a clip; a private replay is refused to others; deleting
 *   removes the files. Also: a live without recording, a crash mid-recording (finished on the
 *   next start of the app), and a failed save retried from the saving chip.
 *
 *   node legends/tests/e2e-replays.cjs   (emulators + static server + worker-dev running;
 *   playwright on NODE_PATH; ffmpeg + ffprobe)
 */
const H = require('./harness.cjs');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const OUT = path.join(__dirname, 'output');
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(step); } return null; }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const r2 = async () => (await fetch(`${WORKER}/__test/r2`)).json();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legends-replays-'));
function probe(buf, name) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, buf);
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]).toString());
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  // The browser's encoder can stamp two of its first frames alike; that is not a decoding error.
  const errors = (dec.stderr || '').split('\n').filter(l => l.trim() && !/non monotonically increasing dts/.test(l));
  return { duration: Number(j.format.duration), codecs: j.streams.map(s => s.codec_name).sort().join('+'), width: j.streams.find(s => s.codec_type === 'video')?.width, errors, code: dec.status };
}
const menu = async (page, label) => { await page.click('button[aria-label="More"]'); await page.locator('.action-item', { hasText: label }).click(); };
const replays = async uid => (await H.adminList('videos')).filter(v => v.kind === 'replay' && v.creatorId === uid);
const hasText = (page, t) => page.evaluate(x => document.body.innerText.includes(x), t);

(async () => {
  await H.resetEmulators();
  const browser = await H.launch();
  const vp = { width: 400, height: 760 };
  const mk = async (n, u) => { const x = await H.newUser(browser, { name: u, viewport: vp }); await H.register(x.page, { name: n, username: u, email: `${u}@test.dev` }); x.uid = await H.uidOf(x.page); x.name = n; return x; };
  const host = await mk('Rae Host', 'raehost');
  const cohost = await mk('Cole Stage', 'colestage');
  const viewer = await mk('Vic Viewer', 'vicviewer');
  ok(host.uid && cohost.uid && viewer.uid, 'registered host, co-host and viewer');
  // The viewer and the co-host follow the host (Legends-only tests later).
  await H.go(viewer.page, `/legend/${host.uid}`);
  await viewer.page.click(`[data-follow="${host.uid}"]`);
  await until(() => H.adminGet(`follows/${viewer.uid}_${host.uid}`).then(Boolean), 8000);

  /* ═════ Creator settings ═════ */
  await H.go(host.page, '/settings');
  await host.page.waitForSelector('[data-replay-settings]');
  ok(!(await host.page.isChecked('[data-set-record]')), 'Settings: "Record my lives" is off until the host turns it on');
  ok((await host.page.inputValue('[data-set-viewer-clips]')) === 'off' && (await host.page.inputValue('[data-set-visibility]')) === 'public', 'Settings: viewer clips Off, new replays shown to Everyone by default');

  /* ═════ Live #1: record with a co-host, failed uploads, pause/resume ═════ */
  await H.go(host.page, '/go-live');
  await host.page.waitForSelector('[data-record-row] input[type=checkbox]', { state: 'attached' });
  ok(!(await host.page.isChecked('[data-record-row] input[type=checkbox]')), 'Go Live: "Record a replay" is off');
  await host.page.locator('[data-record-row] label.switch').click();
  ok(await host.page.isChecked('[data-record-row] input[type=checkbox]'), 'the host turns it on');
  await host.page.fill('#liveTitle', 'Replay night');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(u => location.hash === `#/live/${u}`, host.uid, { timeout: 20000 });
  const recDoc = await until(async () => (await replays(host.uid))[0], 20000);
  ok(recDoc && recDoc.status === 'recording' && recDoc.visibility === 'private' && recDoc.r2Key === `legends/replays/${host.uid}/${recDoc.id}.webm` && recDoc.replay?.upload?.id,
    'recording starts: a private replay post (status recording) with its upload');
  const replayId = recDoc?.id;
  ok(await until(() => host.page.$eval('[data-rec-badge]', e => e.dataset.recBadge === 'on'), 8000), 'host sees the REC badge');
  const room = await until(async () => { const r = await H.adminGet(`liveRooms/${host.uid}`); return r?.recording?.state === 'on' && r; }, 8000);
  ok(room && room.recordReplay === true, 'room doc: recordReplay + recording on (for everyone\'s badge)');
  ok(await until(() => hasText(host.page, 'This live is being recorded'), 8000), 'chat says the live is being recorded');

  await H.go(viewer.page, `/live/${host.uid}`);
  ok(await until(() => viewer.page.$eval('[data-rec-badge]', e => e.dataset.recBadge === 'on'), 10000), 'viewer sees the REC badge');
  const peek = await viewer.page.evaluate(async id => {
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, getDoc } = await import('/legends/js/core/fb.js');
    try { await getDoc(doc(db, 'videos', id)); return 'read'; } catch (e) { return e.code; }
  }, replayId);
  ok(peek === 'permission-denied', `a viewer can't read the replay while it records (${peek})`);

  // Co-host joins the stage.
  await H.go(cohost.page, `/live/${host.uid}`);
  await cohost.page.waitForSelector('[data-request-seat]', { timeout: 15000 });
  await cohost.page.click('[data-request-seat]');
  await host.page.click('[data-invite]');
  await host.page.waitForSelector(`[data-accept-request="${cohost.uid}"]`, { timeout: 10000 });
  await host.page.click(`[data-accept-request="${cohost.uid}"]`);
  await host.page.locator('.scrim').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  ok(await until(async () => !!(await H.adminGet(`liveRooms/${host.uid}`)).seats?.[cohost.uid], 10000), 'co-host seated on the stage');
  ok(await until(() => host.page.evaluate(() => document.querySelectorAll('.stage .tile-live[data-rec="bg"]').length === 2), 10000), 'stage tiles are marked for the recorder');

  // Parts go up while the live is on.
  const upId = recDoc.replay.upload.id;
  const partsUp = async () => ((await r2()).uploads.find(u => u.id === upId)?.parts || []).length;
  ok(await until(async () => (await partsUp()) >= 1, 25000, 1000), `parts upload during the live (${await partsUp()} so far)`);

  // The upload server goes away for a while: uploads are retried, the recording goes on.
  let aborted = 0;
  const recBytes = () => host.page.evaluate(async () => (await import('/legends/js/services/replay-recorder.js')).activeSession()?.bytes || 0);
  await host.ctx.route('**/legends/media/part**', r => { aborted++; r.abort(); });
  const bytes0 = await recBytes();
  await until(() => aborted >= 2, 30000, 500);
  const bytes1 = await recBytes();
  ok(aborted >= 2 && bytes1 > bytes0, `part uploads fail and are retried (${aborted} attempts) while the recording goes on (${bytes0} → ${bytes1} bytes)`);
  await host.ctx.unroute('**/legends/media/part**');

  // Pause and resume (viewers see it).
  await menu(host.page, 'Pause recording');
  ok(await until(() => viewer.page.$eval('[data-rec-badge]', e => e.dataset.recBadge === 'paused'), 8000), 'viewer sees the recording paused');
  await wait(3000);
  await menu(host.page, 'Resume recording');
  ok(await until(() => viewer.page.$eval('[data-rec-badge]', e => e.dataset.recBadge === 'on'), 8000), 'viewer sees the recording resumed');
  await wait(4000);
  const elapsed = await host.page.evaluate(async () => (await import('/legends/js/services/replay-recorder.js')).activeSession()?.elapsed);
  await host.page.screenshot({ path: `${OUT}/90-replay-recording.png` });

  // End the live → save sheet.
  await host.page.click('[data-end-live]');
  await host.page.click('[data-confirm]');
  await host.page.waitForSelector('[data-replay-save]', { timeout: 10000 });
  ok(/Finishing|Uploading|Saved/.test(await host.page.textContent('[data-replay-status]')), 'end-of-live sheet shows saving progress');
  await host.page.screenshot({ path: `${OUT}/91-replay-save-sheet.png` });
  await host.page.fill('#replayTitle', 'Replay night — best bits');
  await host.page.click('[data-replay-vis="public"]');
  await host.page.click('[data-replay-clips="approval"]');
  await host.page.click('[data-replay-save]');
  const pub = await until(async () => { const d = await H.adminGet(`videos/${replayId}`); return d.status === 'published' && d.visibility === 'public' && d.replay?.clipPolicy === 'approval' && d; }, 60000, 500);
  ok(pub, 'replay published with the host\'s choices (Everyone, clips with approval)');
  ok(pub && pub.title === 'Replay night — best bits' && !pub.replay.upload && pub.thumbnailUrl && pub.size > 100000 && pub.width === 540, `title, cover, size, no upload id left (${pub?.size} bytes, ${pub?.width}×${pub?.height})`);
  ok(pub && near(pub.duration, elapsed / 1000, 3), `duration ≈ recorded time without the pause (${pub?.duration} s vs ${(elapsed / 1000).toFixed(1)} s)`);
  ok(pub && (pub.replay.cohosts || []).some(c => c.uid === cohost.uid), 'co-host credited on the replay');
  ok(await until(() => host.page.evaluate(async () => { const I = await import('/legends/js/media/idb.js'); return (await I.recs.all()).length === 0; }), 10000), 'nothing left in the host\'s IndexedDB');
  ok((await r2()).uploads.every(u => u.id !== upId), 'the upload was completed (no unfinished upload left)');
  const room2 = await H.adminGet(`liveRooms/${host.uid}`);
  ok(room2.status === 'ended' && !room2.recording, 'room ended, REC cleared');

  // The stored file.
  const file = Buffer.from(await (await fetch(`${WORKER}/${pub.r2Key}`)).arrayBuffer());
  const pr = probe(file, 'replay.webm');
  ok(pr.codecs === 'opus+vp8' && near(pr.duration, pub.duration, 0.2) && pr.code === 0 && !pr.errors.length, `stored replay: VP8/Opus WebM, ${pr.duration.toFixed(2)} s, decodes cleanly${pr.errors.length ? ` (${pr.errors[0]})` : ''}`);
  const W = await import(path.join(__dirname, '../js/media/webm.js'));
  const ix = await W.readReplayIndex({ size: file.length, read: async (a, b) => new Uint8Array(file.subarray(a, b)) });
  const kf = W.keyframeTimes(ix);
  ok(kf.length >= Math.floor(pub.duration / 3), `seek index (Cues) with ${kf.length} key frames`);
  const range = await fetch(`${WORKER}/${pub.r2Key}`, { headers: { Range: 'bytes=100-199' } });
  ok(range.status === 206 && (await range.arrayBuffer()).byteLength === 100, 'the Worker serves byte ranges of the replay');

  /* ═════ Watching ═════ */
  await H.go(viewer.page, '/live-feed?tab=replays');
  ok(await until(() => viewer.page.$(`[data-replay="${replayId}"]`), 10000), 'Live Feed → Replays lists the replay');
  await viewer.page.screenshot({ path: `${OUT}/92-live-feed-replays.png` });
  await viewer.page.click(`[data-replay="${replayId}"]`);
  await viewer.page.waitForSelector('[data-replay-video]');
  await viewer.page.evaluate(() => { const v = document.querySelector('[data-replay-video]'); v.muted = true; return v.play().catch(() => {}); });
  ok(await until(() => viewer.page.$eval('[data-replay-video]', v => v.readyState >= 2 && v.currentTime > 0.5), 15000), 'the replay plays');
  const seekTo = Math.round(pub.duration * 0.6);
  const seeked = await viewer.page.evaluate(t => new Promise(res => { const v = document.querySelector('[data-replay-video]'); const t0 = performance.now(); v.addEventListener('seeked', () => res({ at: v.currentTime, ms: performance.now() - t0 }), { once: true }); v.currentTime = t; setTimeout(() => res(null), 8000); }), seekTo);
  ok(seeked && near(seeked.at, seekTo, 1), `seeking works (${seeked ? `${seeked.at.toFixed(1)} s in ${Math.round(seeked.ms)} ms` : 'timed out'})`);
  await viewer.page.screenshot({ path: `${OUT}/93-replay-page.png` });
  await viewer.page.click(`[data-flame="${replayId}"]`);
  ok(await until(async () => (await H.adminGet(`videos/${replayId}`)).flames === 1, 8000), 'a viewer\'s Flame counts on the replay');
  ok(await until(async () => (await H.adminGet(`videos/${replayId}`)).views >= 1, 8000), 'views are counted');

  await H.go(host.page, `/legend/${host.uid}?tab=replays`);
  ok(await until(() => host.page.$(`[data-replay="${replayId}"]`), 10000), 'Legend File → Replays shows the replay');
  await H.go(host.page, `/legend/${host.uid}?tab=videos`);
  await wait(1500);
  ok(!(await host.page.$(`.tile[data-post="${replayId}"]`)), 'the replay is not in the Videos grid');

  /* ═════ A viewer clips a moment (the host approves clips) ═════ */
  await H.go(viewer.page, `/replay/${replayId}`);
  await viewer.page.waitForSelector(`[data-clip-btn="${replayId}"]`);
  await viewer.page.click(`[data-clip-btn="${replayId}"]`);
  await viewer.page.waitForFunction(id => location.hash.startsWith(`#/clip/${id}`), replayId);
  await H.go(viewer.page, `/clip/${replayId}?t=12`);
  await viewer.page.waitForSelector('[data-clip-track]');
  await until(() => viewer.page.$eval('[data-clip-source]', v => v.readyState >= 1), 10000);
  const sel0 = await viewer.page.evaluate(() => [document.querySelector('[data-clip-start]').textContent, document.querySelector('[data-clip-end]').textContent]);
  await viewer.page.click('[data-start-plus]');
  await viewer.page.click('[data-end-minus]');
  const sel1 = await viewer.page.evaluate(() => [document.querySelector('[data-clip-start]').textContent, document.querySelector('[data-clip-end]').textContent]);
  ok(sel0[0] === '0:02.0' && sel1[0] === '0:03.0' && sel1[1] !== sel0[1], `trim: start/end nudge (${sel0.join('–')} → ${sel1.join('–')})`);
  // Drag the end handle to the left.
  const hb = await viewer.page.$eval('.ct-h.right', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await viewer.page.mouse.move(hb.x, hb.y); await viewer.page.mouse.down(); await viewer.page.mouse.move(hb.x - 40, hb.y, { steps: 5 }); await viewer.page.mouse.up();
  const sel2 = await viewer.page.evaluate(() => [document.querySelector('[data-clip-start]').textContent, document.querySelector('[data-clip-end]').textContent, document.querySelector('[data-clip-len]').textContent]);
  ok(sel2[1] !== sel1[1] && sel2[0] === sel1[0], `trim: dragging the end handle (${sel1[1]} → ${sel2[1]}, ${sel2[2]})`);
  await viewer.page.screenshot({ path: `${OUT}/94-clip-editor.png` });
  const want = await viewer.page.evaluate(() => parseFloat(document.querySelector('[data-clip-len]').textContent));
  await viewer.page.click('[data-clip-next]');
  await viewer.page.waitForSelector('[data-clip-publish]', { timeout: 30000 });
  const prev = await until(() => viewer.page.$eval('[data-clip-preview]', v => v.readyState >= 1 && v.duration > 0 && v.duration), 10000);
  ok(prev && prev >= want - 0.3 && prev <= want + 2.3, `preview plays the cut clip (${prev?.toFixed?.(2)} s for a ${want} s selection, starting on a key frame)`);
  ok(/approval/.test(await viewer.page.textContent('[data-clip-publish]')), 'the button says the clip goes to the host for approval');
  await viewer.page.fill('#clipCaption', 'Wait for it #legends');
  await viewer.page.click('[data-moment="funny"]');
  await viewer.page.screenshot({ path: `${OUT}/95-clip-review.png` });
  await viewer.page.click('[data-clip-publish]');
  await viewer.page.waitForFunction(id => location.hash.startsWith(`#/replay/${id}`), replayId, { timeout: 30000 });
  const vClip = await until(async () => (await H.adminList('videos')).find(v => v.kind === 'clip' && v.creatorId === viewer.uid), 10000);
  ok(vClip && vClip.status === 'pending' && vClip.visibility === 'public' && vClip.moment === 'funny' && vClip.clip.replayId === replayId && vClip.clip.hostId === host.uid
    && vClip.r2Key === `legends/clips/${viewer.uid}/${vClip.id}.webm` && vClip.caption === 'Wait for it #legends' && (vClip.tags || []).includes('legends'),
  'viewer\'s clip saved, waiting for approval, credited to the host\'s replay');
  ok(vClip && near(vClip.duration, prev, 0.3) && vClip.clip.end - vClip.clip.start <= 60, `clip length ${vClip?.duration} s, from ${vClip?.clip.start} s to ${vClip?.clip.end} s`);
  const anon = await fetch(`${WORKER}/${vClip.r2Key}`);
  ok(anon.status === 403, `a pending clip's file isn't served to the public (${anon.status})`);
  const signed = await viewer.page.evaluate(async id => { const R = await import('/legends/js/services/replays.js'); return R.playableUrl(await R.getMedia(id)); }, vClip.id);
  const clipFile = Buffer.from(await (await fetch(signed)).arrayBuffer());
  const cp = probe(clipFile, 'clip.webm');
  ok(cp.codecs === 'opus+vp8' && near(cp.duration, vClip.duration, 0.25) && cp.code === 0 && !cp.errors.length, `clip file: VP8/Opus, ${cp.duration.toFixed(2)} s, decodes cleanly (its creator plays it through a signed link)`);

  await H.go(viewer.page, '/live-feed?tab=moments');
  await wait(2500);
  ok(!(await viewer.page.$(`[data-clip="${vClip.id}"]`)), 'a pending clip isn\'t in Moments');

  // The host approves it.
  await H.go(host.page, '/notifications');
  ok(await until(() => host.page.$('[data-notif="clip_request"]'), 10000), 'host is notified of the clip request');
  await host.page.click('[data-notif="clip_request"]');
  await host.page.waitForFunction(() => location.hash.startsWith('#/replays'));
  await host.page.waitForSelector(`[data-approve="${vClip.id}"]`, { timeout: 10000 });
  await host.page.screenshot({ path: `${OUT}/96-clip-requests.png` });
  await host.page.click(`[data-approve="${vClip.id}"]`);
  ok(await until(async () => { const d = await H.adminGet(`videos/${vClip.id}`); return d.status === 'published' && d.reviewedAt; }, 8000), 'host approves: the clip is published');
  ok(await until(async () => (await H.adminList(`notifications/${viewer.uid}/items`)).some(n => n.type === 'clip_approved' && n.postId === vClip.id), 8000), 'the viewer is notified of the approval');

  await H.go(viewer.page, '/notifications');
  ok(await until(() => viewer.page.$('[data-notif="clip_approved"]'), 10000), 'the approval shows in the viewer\'s notifications');

  // Discovery: Moments, the reel player, the Home feed.
  await H.go(viewer.page, '/live-feed?tab=moments');
  ok(await until(() => viewer.page.$(`[data-moment-sec="funny"] [data-clip="${vClip.id}"]`), 10000), 'the clip shows in Live Feed → Moments → Funny moments');
  ok(await until(() => viewer.page.$(`[data-moment-sec="popular"] [data-clip="${vClip.id}"]`), 5000), '… and in Popular livestream clips');
  await viewer.page.screenshot({ path: `${OUT}/97-moments.png` });
  await viewer.page.click(`[data-moment-sec="funny"] [data-clip="${vClip.id}"]`);
  await viewer.page.waitForFunction(() => location.hash.startsWith('#/moments'));
  const reel = await until(() => viewer.page.$(`section.reel[data-post="${vClip.id}"] [data-clip-credit]`), 10000);
  ok(reel && /Clipped from @raehost/.test(await reel.textContent()), 'the reel credits the host ("Clipped from @raehost")');
  ok(await until(() => viewer.page.$eval(`section.reel[data-post="${vClip.id}"] video`, v => v.readyState >= 2), 12000), 'the clip plays in the Moments reel');
  await viewer.page.screenshot({ path: `${OUT}/98-moments-reel.png` });
  await viewer.page.click(`section.reel[data-post="${vClip.id}"] [data-open-replay]`);
  ok(await until(() => viewer.page.evaluate(id => location.hash.startsWith(`#/replay/${id}?t=`), replayId), 8000), '"Watch full replay" opens the replay at the clip\'s moment');
  await H.go(cohost.page, '/home?feed=foryou');
  ok(await until(() => cohost.page.$(`section.reel[data-post="${vClip.id}"]`), 12000), 'the clip shows in the Home feed');
  ok(!(await cohost.page.$(`section.reel[data-post="${replayId}"]`)), 'the full replay doesn\'t (it lives in Live Feed and on the Legend File)');

  /* ═════ The host clips their own live ═════ */
  await H.go(host.page, `/clip/${replayId}?t=8`);
  await host.page.waitForSelector('[data-clip-track]');
  await host.page.click('[data-clip-mode="highlight"]');
  ok(!/approval/.test(await host.page.textContent('[data-clip-next]')), 'host can clip their own replay');
  await host.page.click('[data-clip-next]');
  await host.page.waitForSelector('[data-clip-publish]', { timeout: 30000 });
  ok(/Publish clip/.test(await host.page.textContent('[data-clip-publish]')), 'host\'s clip publishes at once');
  await host.page.click('[data-moment="gaming"]');
  await host.page.click('[data-clip-vis="public"]');
  await host.page.click('[data-clip-publish]');
  await host.page.waitForFunction(() => location.hash.startsWith('#/post/'), null, { timeout: 30000 });
  const hClip = await until(async () => (await H.adminList('videos')).find(v => v.kind === 'clip' && v.creatorId === host.uid), 10000);
  ok(hClip && hClip.status === 'published' && hClip.moment === 'gaming', 'host\'s clip published (Gaming highlights)');
  ok(await until(() => host.page.$('[data-clip-credit]').then(e => e && e.textContent()).then(t => /From @raehost/.test(t || '')), 8000), 'its reel says it\'s from the host\'s own live');
  await H.go(host.page, `/legend/${host.uid}?tab=videos`);
  ok(await until(() => host.page.$(`.tile[data-post="${hClip.id}"]`), 10000), 'host\'s clip is on their Legend File (Videos)');
  await H.go(viewer.page, `/legend/${viewer.uid}?tab=videos`);
  ok(await until(() => viewer.page.$(`.tile[data-post="${vClip.id}"]`), 10000), 'viewer\'s approved clip is on the viewer\'s Legend File');

  /* ═════ Clip permissions ═════ */
  await H.go(host.page, `/replay/${replayId}`);
  await host.page.waitForSelector(`[data-replay-more="${replayId}"]`);
  await host.page.click(`[data-replay-more="${replayId}"]`);
  await host.page.locator('.action-item', { hasText: 'Replay settings' }).click();
  await host.page.click('[data-edit-clips="off"]');
  await host.page.click('[data-edit-save]');
  ok(await until(async () => (await H.adminGet(`videos/${replayId}`)).replay.clipPolicy === 'off', 8000), 'host turns viewer clips off');
  await H.go(viewer.page, `/clip/${replayId}`);
  ok(await until(() => hasText(viewer.page, 'Clips are off'), 8000), 'viewer: the clip editor says clips are off');
  const direct = await viewer.page.evaluate(async ({ replayId, hostUid, me }) => {
    const { db } = await import('/legends/js/core/firebase.js'); const { doc, setDoc, collection, serverTimestamp } = await import('/legends/js/core/fb.js');
    const ref = doc(collection(db, 'videos'));
    try {
      await setDoc(ref, { kind: 'clip', mediaType: 'video', status: 'published', visibility: 'public', creatorId: me, r2Key: `legends/clips/${me}/${ref.id}.webm`,
        clip: { replayId, hostId: hostUid, start: 1, end: 5 }, createdAt: serverTimestamp() });
      return 'created';
    } catch (e) { return e.code; }
  }, { replayId, hostUid: host.uid, me: viewer.uid });
  ok(direct === 'permission-denied', `rules refuse a viewer's clip when clips are off (${direct})`);

  // "Anyone": a viewer's clip goes up at once and the host is told.
  await host.page.evaluate(async id => (await import('/legends/js/services/replays.js')).updateReplay(id, { clipPolicy: 'open' }), replayId);
  await H.go(viewer.page, `/clip/${replayId}?t=6`);
  await viewer.page.waitForSelector('[data-clip-next]');
  await viewer.page.click('[data-clip-next]');
  await viewer.page.waitForSelector('[data-clip-publish]', { timeout: 30000 });
  ok(/Publish clip/.test(await viewer.page.textContent('[data-clip-publish]')), 'with "Anyone", the viewer publishes directly');
  await viewer.page.click('[data-moment="unexpected"]');
  await viewer.page.click('[data-clip-publish]');
  await viewer.page.waitForFunction(() => location.hash.startsWith('#/post/'), null, { timeout: 30000 });
  const oClip = await until(async () => (await H.adminList('videos')).find(v => v.kind === 'clip' && v.creatorId === viewer.uid && v.moment === 'unexpected'), 10000);
  ok(oClip && oClip.status === 'published', 'viewer\'s second clip is published');
  ok(await until(async () => (await H.adminList(`notifications/${host.uid}/items`)).some(n => n.type === 'clip_new' && n.postId === oClip.id), 8000), 'host is notified of the new clip');

  // The host removes it.
  await H.go(host.page, '/replays?tab=clips');
  await host.page.waitForSelector(`[data-rm-delete="${oClip.id}"]`, { timeout: 10000 });
  await host.page.click(`[data-rm-delete="${oClip.id}"]`);
  await host.page.click('[data-confirm]');
  ok(await until(async () => !(await H.adminGet(`videos/${oClip.id}`)), 8000), 'host removes a clip of their live');
  ok(await until(async () => !(await r2()).objects.some(o => o.key === oClip.r2Key), 5000), '… and its file is deleted');

  /* ═════ Private replay ═════ */
  await host.page.evaluate(async id => (await import('/legends/js/services/replays.js')).updateReplay(id, { visibility: 'private' }), replayId);
  ok(await until(async () => (await H.adminGet(`videos/${replayId}`)).visibility === 'private', 5000), 'host makes the replay private');
  const tPrivate = Date.now(); // the Worker remembers a public check for 5 s
  ok(await until(async () => (await fetch(`${WORKER}/${pub.r2Key}`, { headers: { Range: 'bytes=0-0' } })).status === 403, 9000), 'its plain URL is refused');
  ok(Date.now() - tPrivate < 8000, `… within seconds (${((Date.now() - tPrivate) / 1000).toFixed(1)} s)`);
  await H.go(viewer.page, `/replay/${replayId}`);
  ok(await until(() => hasText(viewer.page, 'Replay unavailable'), 8000), 'a viewer can\'t open it');
  const vLink = await viewer.page.evaluate(async id => { try { await (await import('/legends/js/services/replays.js')).playableUrl({ id, status: 'published', visibility: 'private' }); return 'link'; } catch (e) { return e.status || e.message; } }, replayId);
  ok(vLink === 403 || vLink === 404, `the Worker refuses the viewer a signed link (${vLink})`);
  await H.go(host.page, `/replay/${replayId}`);
  await host.page.waitForSelector('[data-replay-video]');
  await host.page.evaluate(() => { const v = document.querySelector('[data-replay-video]'); v.muted = true; return v.play().catch(() => {}); });
  ok(await until(() => host.page.$eval('[data-replay-video]', v => v.readyState >= 2 && /sig=/.test(v.src)), 12000), 'the host still plays it (signed link)');

  /* ═════ Delete ═════ */
  await host.page.click(`[data-replay-more="${replayId}"]`);
  await host.page.locator('.action-item', { hasText: 'Delete replay' }).click();
  await host.page.click('[data-confirm]');
  ok(await until(async () => !(await H.adminGet(`videos/${replayId}`)), 8000), 'host deletes the replay');
  ok(await until(async () => !(await r2()).objects.some(o => o.key === pub.r2Key), 5000), '… and its file');
  ok(!!(await H.adminGet(`videos/${vClip.id}`)), 'clips made from it stay up');

  /* ═════ A live without recording ═════ */
  await H.go(host.page, '/go-live');
  await host.page.waitForSelector('[data-record-row] input[type=checkbox]', { state: 'attached' });
  ok(await host.page.isChecked('[data-record-row] input[type=checkbox]'), 'it stays on for the next live');
  await host.page.locator('[data-record-row] label.switch').click();
  ok(!(await host.page.isChecked('[data-record-row] input[type=checkbox]')), 'switch turned off');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(u => location.hash === `#/live/${u}`, host.uid, { timeout: 20000 });
  await wait(5000);
  ok((await replays(host.uid)).length === 0 && !(await host.page.$('[data-rec-badge]')), 'no recording, no REC badge');
  ok((await H.adminGet(`users/${host.uid}`)).replaySettings?.record === false, 'the choice is remembered for next time');
  await host.page.click('[data-end-live]'); await host.page.click('[data-confirm]');
  await host.page.waitForFunction(() => location.hash.startsWith('#/legend/'));
  await wait(800);
  ok(!(await host.page.$('[data-replay-save]')), 'no save sheet after a live without recording');

  /* ═════ "Record this live" from the menu, then a crash mid-recording ═════ */
  await H.go(host.page, '/go-live');
  await host.page.waitForSelector('[data-start-live]');
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(u => location.hash === `#/live/${u}`, host.uid, { timeout: 20000 });
  await wait(1500);
  await menu(host.page, 'Record this live');
  const crashRec = await until(async () => (await replays(host.uid))[0], 15000);
  ok(crashRec && crashRec.status === 'recording', 'recording started from the host menu');
  await wait(9000);
  await host.page.close({ runBeforeUnload: false });
  host.page = await host.ctx.newPage();
  host.page.errors = [];
  await host.page.goto(H.appUrl('/home'));
  const recovered = await until(async () => { const d = await H.adminGet(`videos/${crashRec.id}`); return d?.status === 'published' && d; }, 60000, 1000);
  ok(recovered && recovered.visibility === 'private' && recovered.duration > 4, `after a crash, the next start of the app saves the replay privately (${recovered?.duration} s)`);
  ok(await until(() => hasText(host.page, 'was saved'), 8000), 'and says so');
  const crashFile = (await r2()).objects.find(o => o.key === recovered?.r2Key);
  ok(crashFile && crashFile.size === recovered.size, 'its file is complete');
  const crashBuf = Buffer.from(await (await fetch(await host.page.evaluate(async id => { const R = await import('/legends/js/services/replays.js'); return R.playableUrl(await R.getMedia(id)); }, crashRec.id))).arrayBuffer());
  const cr = probe(crashBuf, 'crash.webm');
  ok(cr.codecs === 'opus+vp8' && near(cr.duration, recovered.duration, 0.3) && cr.code === 0 && !cr.errors.length, `the recovered replay decodes cleanly (${cr.duration.toFixed(2)} s)`);
  await host.page.evaluate(async id => (await import('/legends/js/services/live.js')).endRoom(id), host.uid);

  /* ═════ Saving fails, then is retried from the saving chip ═════ */
  await H.go(host.page, '/go-live');
  await host.page.waitForSelector('[data-start-live]');
  await host.page.locator('[data-record-row] label.switch').click(); // back on
  await host.page.click('[data-start-live]');
  await host.page.waitForFunction(u => location.hash === `#/live/${u}`, host.uid, { timeout: 20000 });
  const failRec = await until(async () => (await replays(host.uid)).find(r => r.status === 'recording'), 15000);
  ok(!!failRec, 'recording a third live');
  await wait(6000);
  await host.ctx.route('**/legends/media/complete', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }));
  await host.page.click('[data-end-live]'); await host.page.click('[data-confirm]');
  await host.page.waitForSelector('[data-replay-save]', { timeout: 10000 });
  await host.page.click('[data-replay-vis="followers"]');
  await host.page.click('[data-replay-save]');
  ok(await until(() => host.page.$eval('[data-replay-saving]', e => e.classList.contains('failed') && /retry/i.test(e.textContent)), 60000, 1000), 'saving fails: the saving chip offers a retry');
  await host.page.screenshot({ path: `${OUT}/99-saving-failed.png` });
  await host.ctx.unroute('**/legends/media/complete');
  await host.page.click('[data-replay-saving]');
  const retried = await until(async () => { const d = await H.adminGet(`videos/${failRec.id}`); return d.status === 'published' && d; }, 30000, 1000);
  ok(retried && retried.visibility === 'followers', 'retry saves it, with the host\'s choice (Legends only)');
  await H.go(viewer.page, `/replay/${failRec.id}`);
  await viewer.page.waitForSelector('[data-replay-video]', { timeout: 10000 }).catch(() => {});
  await viewer.page.evaluate(() => { const v = document.querySelector('[data-replay-video]'); if (v) { v.muted = true; return v.play().catch(() => {}); } });
  ok(await until(() => viewer.page.$eval('[data-replay-video]', v => v.readyState >= 2 && /sig=/.test(v.src)), 12000), 'a follower plays a Legends-only replay (signed link)');
  ok(await until(async () => { const l = await (await fetch(`${WORKER}/${retried.r2Key}`)).status; return l === 403; }, 5000), 'which isn\'t public');

  const errs = [host, cohost, viewer].flatMap(x => (x.page.errors || []).filter(e => !/Failed to load resource|net::ERR|status of 40[34]|status of 503|favicon/i.test(e)));
  ok(!errs.length, `no unexpected page errors${errs.length ? `: ${errs.slice(0, 3).join(' | ')}` : ''}`);

  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `\n${fails} FAILED, ${passes} passed` : `\nALL PASSED (${passes})`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
