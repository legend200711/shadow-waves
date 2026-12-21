/**
 * api-replays.cjs — live replays and clips without a browser: the Firestore rules for
 * videos of kind 'replay' / 'clip', and the Worker's /legends/media/* endpoints and protected,
 * range-capable serving of the files. Needs the emulators and worker-dev.mjs (MEDIA_PART_SIZE
 * 256 KiB, the default there).
 */
const { adminSet, adminGet, resetEmulators } = require('./harness.cjs');
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FSB = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
const ORIGIN = 'http://127.0.0.1:5173';
const P = 256 * 1024;
let fails = 0, passes = 0;
const ok = (c, m, extra = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${c || !extra ? '' : ` — ${extra}`}`); if (c) passes++; else fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json(); return { uid: d.localId, tok: d.idToken };
}
function toFs(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
const fields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toFs(v)]));
const auth = tok => (tok ? { Authorization: `Bearer ${tok}` } : {});
/** Firestore REST as a signed-in user (rules apply). Resolves to the HTTP status. */
const asUser = {
  create: (tok, col, id, data) => fetch(`${FSB}/${col}?documentId=${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(tok) }, body: JSON.stringify({ fields: fields(data) }) }).then(r => r.status),
  patch: (tok, path, data, mask) => fetch(`${FSB}/${path}?${mask.map(m => `updateMask.fieldPaths=${encodeURIComponent(m)}`).join('&')}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...auth(tok) }, body: JSON.stringify({ fields: fields(data) }) }).then(r => r.status),
  get: (tok, path) => fetch(`${FSB}/${path}`, { headers: auth(tok) }).then(r => r.status),
  del: (tok, path) => fetch(`${FSB}/${path}`, { method: 'DELETE', headers: auth(tok) }).then(r => r.status),
  query: (tok, where) => fetch(`${FSB}:runQuery`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(tok) },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'videos' }], where: { compositeFilter: { op: 'AND', filters: where.map(([f, v]) => ({ fieldFilter: { field: { fieldPath: f }, op: 'EQUAL', value: toFs(v) } })) } } } }),
  }).then(async r => ({ status: r.status, docs: (await r.json().catch(() => [])).filter?.(x => x.document) || [] })),
};
const post = (path, body, headers = {}) => fetch(W + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }));
const putPart = (tok, key, uploadId, n, bytes) => fetch(`${W}/legends/media/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&part=${n}`, {
  method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: ORIGIN, ...auth(tok) }, body: bytes,
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const getFile = (path, headers = {}, method = 'GET') => fetch(W + path, { method, headers: { Origin: ORIGIN, ...headers } })
  .then(async r => ({ status: r.status, headers: r.headers, bytes: method === 'HEAD' ? null : new Uint8Array(await r.arrayBuffer()) }));
const r2 = () => fetch(`${W}/__test/r2`).then(r => r.json());

const replayDoc = (uid, id, extra = {}) => ({
  kind: 'replay', mediaType: 'video', creatorId: uid, creatorName: 'Host', status: 'recording', visibility: 'public',
  r2Key: `legends/replays/${uid}/${id}.webm`, videoUrl: `${W}/legends/replays/${uid}/${id}.webm`, caption: 'My live', title: 'My live',
  replay: { clipPolicy: 'off', liveStartedAt: new Date(), cohosts: [] }, views: 0, flames: 0, dailyFlames: 0, comments: 0, shares: 0, giftCoins: 0,
  createdAt: new Date(), ...extra,
});
const clipDoc = (uid, id, replayId, hostId, extra = {}) => ({
  kind: 'clip', mediaType: 'video', creatorId: uid, creatorName: 'Clipper', status: 'pending', visibility: 'public', moment: 'funny',
  r2Key: `legends/clips/${uid}/${id}.webm`, videoUrl: `${W}/legends/clips/${uid}/${id}.webm`, caption: 'lol',
  clip: { replayId, hostId, hostName: 'Host', start: 10, end: 25, highlight: false }, views: 0, flames: 0, dailyFlames: 0, comments: 0, shares: 0, giftCoins: 0,
  createdAt: new Date(), ...extra,
});
const bytes = (n, seed) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 0xff; return b; };

/** Upload `data` as the stored file of kind/id the way the app does: equal parts of partSize. */
async function uploadMedia(user, kind, id, data) {
  const s = await post('/legends/media/start', { idToken: user.tok, kind, id, mime: 'video/webm;codecs=vp8,opus' });
  if (s.status !== 200) return { start: s };
  const parts = [];
  for (let n = 1, at = 0; at < data.length; n++, at += s.body.partSize) {
    const r = await putPart(user.tok, s.body.key, s.body.uploadId, n, data.subarray(at, at + s.body.partSize));
    if (r.status !== 200) return { start: s, part: r };
    parts.push({ partNumber: n, etag: r.body.etag });
  }
  const c = await post('/legends/media/complete', { idToken: user.tok, key: s.body.key, uploadId: s.body.uploadId, parts });
  return { start: s, complete: c, key: s.body.key };
}

(async () => {
  await resetEmulators();
  const host = await signUp('host@replays.test'), fan = await signUp('fan@replays.test'), other = await signUp('other@replays.test'), mod = await signUp('mod@replays.test');
  for (const [u, n, role] of [[host, 'Hana Host', 'member'], [fan, 'Fay Fan', 'member'], [other, 'Otto', 'member'], [mod, 'Mo Mod', 'moderator']]) {
    await adminSet(`users/${u.uid}`, { uid: u.uid, displayName: n, username: n.split(' ')[0].toLowerCase(), avatar: '', role, followerCount: 0 });
  }

  console.log('— Rules: replays');
  ok(await asUser.create(host.tok, 'videos', 'R1', replayDoc(host.uid, 'R1')) === 200, 'the host creates a replay document while recording');
  ok(await asUser.create(host.tok, 'videos', 'R2', replayDoc(host.uid, 'R2', { r2Key: `legends/replays/${fan.uid}/R2.webm` })) === 403, 'a replay can\'t point at someone else\'s file');
  ok(await asUser.create(host.tok, 'videos', 'R3', replayDoc(host.uid, 'R3', { r2Key: 'legends/replays/' + host.uid + '/R1.webm' })) === 403, 'a replay\'s file is named after its own document');
  ok(await asUser.create(host.tok, 'videos', 'R4', replayDoc(host.uid, 'R4', { replay: { clipPolicy: 'everyone' } })) === 403, 'clip permission must be off, approval or open');
  ok(await asUser.create(host.tok, 'videos', 'P1', { creatorId: host.uid, mediaType: 'text', caption: 'hi', status: 'published', visibility: 'public', createdAt: new Date() }) === 200, 'ordinary posts are created as before');
  ok(await asUser.create(host.tok, 'videos', 'P2', { creatorId: host.uid, mediaType: 'video', caption: 'x', status: 'published', visibility: 'public', clip: { replayId: 'R1', hostId: fan.uid } }) === 403, 'a post can\'t pass itself off as a clip');
  ok(await asUser.get(fan.tok, 'videos/R1') === 403, 'a replay being recorded is private to its host');
  ok(await asUser.patch(host.tok, 'videos/R1', { status: 'published', replay: { clipPolicy: 'approval' } }, ['status', 'replay']) === 200, 'the host publishes it with clips by approval');
  ok(await asUser.get(fan.tok, 'videos/R1') === 200, 'a published public replay is readable by viewers');
  ok(await asUser.patch(host.tok, 'videos/R1', { r2Key: `legends/replays/${host.uid}/other.webm` }, ['r2Key']) === 403, 'a replay\'s file can\'t be swapped');
  ok(await asUser.patch(host.tok, 'videos/R1', { kind: 'clip' }, ['kind']) === 403, 'a replay can\'t change kind');
  ok(await asUser.patch(host.tok, 'videos/R1', { creatorId: fan.uid }, ['creatorId']) === 403, 'a video can\'t change owner');
  ok(await asUser.patch(fan.tok, 'videos/R1', { views: 1 }, ['views']) === 200, 'viewers count a view as on any post');

  console.log('— Rules: clips');
  ok(await asUser.create(fan.tok, 'videos', 'C1', clipDoc(fan.uid, 'C1', 'R1', host.uid, { status: 'published' })) === 403, 'with approval on, a viewer\'s clip can\'t publish itself');
  ok(await asUser.create(fan.tok, 'videos', 'C1', clipDoc(fan.uid, 'C1', 'R1', host.uid)) === 200, 'a viewer\'s clip waits for approval (pending)');
  ok(await asUser.create(fan.tok, 'videos', 'C2', clipDoc(fan.uid, 'C2', 'R1', other.uid)) === 403, 'a clip names the replay\'s real host');
  ok(await asUser.create(fan.tok, 'videos', 'C3', clipDoc(fan.uid, 'C3', 'R1', host.uid, { clip: { replayId: 'R1', hostId: host.uid, start: 0, end: 700 } })) === 403, 'clips are at most 10 minutes');
  ok(await asUser.create(fan.tok, 'videos', 'C4', clipDoc(fan.uid, 'C4', 'R1', host.uid, { clip: { replayId: 'R1', hostId: host.uid, start: 30, end: 30 } })) === 403, 'a clip ends after it starts');
  ok(await asUser.create(fan.tok, 'videos', 'C5', clipDoc(fan.uid, 'C5', 'NOPE', host.uid)) === 403, 'a clip needs an existing replay');
  ok(await asUser.create(fan.tok, 'videos', 'C6', clipDoc(fan.uid, 'C6', 'R1', host.uid, { r2Key: `legends/clips/${host.uid}/C6.webm` })) === 403, 'a clip\'s file is the clipper\'s own');
  ok(await asUser.get(host.tok, 'videos/C1') === 200, 'the host can see the pending clip');
  ok(await asUser.get(other.tok, 'videos/C1') === 403, 'nobody else can see a pending clip');
  let q = await asUser.query(host.tok, [['kind', 'clip'], ['clip.hostId', host.uid], ['status', 'pending']]);
  ok(q.status === 200 && q.docs.length === 1, `the host lists the clips waiting for approval (${q.status}, ${q.docs.length})`);
  q = await asUser.query(other.tok, [['kind', 'clip'], ['clip.hostId', host.uid], ['status', 'pending']]);
  ok(q.status === 403, 'others can\'t list a host\'s clip requests');
  ok(await asUser.patch(fan.tok, 'videos/C1', { status: 'published' }, ['status']) === 403, 'the clipper can\'t approve their own clip');
  ok(await asUser.patch(fan.tok, 'videos/C1', { caption: 'so funny' }, ['caption']) === 200, 'the clipper can edit the caption');
  ok(await asUser.patch(fan.tok, 'videos/C1', { clip: { replayId: 'R1', hostId: fan.uid, start: 0, end: 5 } }, ['clip']) === 403, 'the clipper can\'t rewrite the clip source');
  ok(await asUser.patch(other.tok, 'videos/C1', { status: 'published' }, ['status']) === 403, 'a stranger can\'t approve it');
  ok(await asUser.patch(host.tok, 'videos/C1', { status: 'published', reviewedAt: new Date() }, ['status', 'reviewedAt']) === 200, 'the host approves it');
  ok(await asUser.patch(host.tok, 'videos/C1', { caption: 'mine now' }, ['caption']) === 403, 'the host can review a clip but not edit it');
  ok(await asUser.get(other.tok, 'videos/C1') === 200, 'an approved clip is public');
  await adminSet(`videos/R1`, { ...(await adminGet('videos/R1')), replay: { clipPolicy: 'open' } });
  ok(await asUser.create(other.tok, 'videos', 'C7', clipDoc(other.uid, 'C7', 'R1', host.uid)) === 403, 'with clips open, a clip is published, not pending');
  ok(await asUser.create(other.tok, 'videos', 'C7', clipDoc(other.uid, 'C7', 'R1', host.uid, { status: 'published' })) === 200, 'with clips open, a viewer\'s clip is published at once');
  await adminSet(`waveBlocks/${host.uid}_${other.uid}`, { blockerId: host.uid, blockedId: other.uid });
  ok(await asUser.create(other.tok, 'videos', 'C8', clipDoc(other.uid, 'C8', 'R1', host.uid, { status: 'published' })) === 403, 'someone the host blocked can\'t clip their replays');
  await adminSet(`videos/R1`, { ...(await adminGet('videos/R1')), replay: { clipPolicy: 'off' } });
  ok(await asUser.create(fan.tok, 'videos', 'C9', clipDoc(fan.uid, 'C9', 'R1', host.uid)) === 403, 'with clips off, viewers can\'t clip');
  ok(await asUser.create(host.tok, 'videos', 'C10', clipDoc(host.uid, 'C10', 'R1', host.uid, { status: 'published', visibility: 'private' })) === 200, 'the host can always clip their own replay');
  await adminSet(`videos/R1`, { ...(await adminGet('videos/R1')), visibility: 'private', replay: { clipPolicy: 'open' } });
  ok(await asUser.get(fan.tok, 'videos/R1') === 403, 'a private replay is closed to viewers');
  ok(await asUser.create(fan.tok, 'videos', 'C11', clipDoc(fan.uid, 'C11', 'R1', host.uid, { status: 'published' })) === 403, 'a private replay can\'t be clipped by viewers');
  ok(await asUser.del(other.tok, 'videos/C1') === 403, 'a stranger can\'t delete a clip');
  ok(await asUser.del(host.tok, 'videos/C7') === 200, 'the host can take down a clip of their live');

  console.log('— Worker: uploads');
  let r = await post('/legends/media/start', { idToken: 'nope', kind: 'replay', id: 'R9', mime: 'video/webm' });
  ok(r.status === 401, 'starting an upload needs a signed-in user');
  r = await post('/legends/media/start', { idToken: host.tok, kind: 'song', id: 'R9', mime: 'video/webm' });
  ok(r.status === 400, 'only replays and clips');
  r = await post('/legends/media/start', { idToken: host.tok, kind: 'replay', id: 'R9', mime: 'image/png' });
  ok(r.status === 400, 'only WebM or MP4 video');
  r = await post('/legends/media/start', { idToken: host.tok, kind: 'replay', id: 'R9', mime: 'video/webm;codecs=vp8,opus' });
  ok(r.status === 200 && r.body.key === `legends/replays/${host.uid}/R9.webm` && r.body.uploadId && r.body.partSize === P, `an upload starts under the host's own folder (part size ${r.body.partSize})`);
  const up = r.body;
  let pr = await putPart(fan.tok, up.key, up.uploadId, 1, bytes(P, 1));
  ok(pr.status === 403, 'another user can\'t upload into it');
  pr = await putPart('', up.key, up.uploadId, 1, bytes(P, 1));
  ok(pr.status === 401, 'parts need the uploader\'s ID token');
  pr = await putPart(host.tok, up.key, up.uploadId, 0, bytes(10, 1));
  ok(pr.status === 400, 'part numbers start at 1');
  const lp = await fetch(`${W}/mpu/part?key=${encodeURIComponent(up.key)}&r2UploadId=${encodeURIComponent(up.uploadId)}&partNumber=1`, { method: 'POST', body: bytes(100, 9) });
  ok(lp.status === 403, 'the older token-less /mpu routes refuse LEGENDS files');
  const lc = new FormData();
  lc.append('uploadId', 'x1'); lc.append('key', up.key); lc.append('uid', fan.uid); lc.append('totalChunks', '1'); lc.append('fileName', 'a.png'); lc.append('fileType', 'image/png');
  ok((await fetch(`${W}/upload-complete`, { method: 'POST', body: lc })).status === 403, 'so does the legacy chunk upload');
  const e1 = (await putPart(host.tok, up.key, up.uploadId, 1, bytes(P, 1))).body.etag;
  const e2 = (await putPart(host.tok, up.key, up.uploadId, 2, bytes(P - 1000, 2))).body.etag;
  const e3 = (await putPart(host.tok, up.key, up.uploadId, 3, bytes(5000, 3))).body.etag;
  r = await post('/legends/media/complete', { idToken: host.tok, key: up.key, uploadId: up.uploadId, parts: [{ partNumber: 1, etag: e1 }, { partNumber: 2, etag: e2 }, { partNumber: 3, etag: e3 }] });
  ok(r.status === 400, `R2's rule holds: parts before the last must be equal (${r.body.message || r.status})`);
  const e2b = (await putPart(host.tok, up.key, up.uploadId, 2, bytes(P, 2))).body.etag;
  r = await post('/legends/media/complete', { idToken: fan.tok, key: up.key, uploadId: up.uploadId, parts: [{ partNumber: 1, etag: e1 }] });
  ok(r.status === 403, 'only the uploader can finish the upload');
  r = await post('/legends/media/complete', { idToken: host.tok, key: up.key, uploadId: up.uploadId, parts: [{ partNumber: 1, etag: e1 }, { partNumber: 2, etag: e2b }, { partNumber: 3, etag: e3 }] });
  ok(r.status === 200 && r.body.size === 2 * P + 5000, `the upload completes (${r.body.size} bytes)`);
  const full = new Uint8Array(2 * P + 5000); full.set(bytes(P, 1)); full.set(bytes(P, 2), P); full.set(bytes(5000, 3), 2 * P);
  const ab = await post('/legends/media/start', { idToken: host.tok, kind: 'clip', id: 'X1', mime: 'video/webm' });
  await putPart(host.tok, ab.body.key, ab.body.uploadId, 1, bytes(100, 4));
  r = await post('/legends/media/abort', { idToken: host.tok, key: ab.body.key, uploadId: ab.body.uploadId });
  ok(r.status === 200 && !(await r2()).uploads.some(u => u.id === ab.body.uploadId), 'an abandoned upload can be aborted');

  console.log('— Worker: who may watch');
  await adminSet('videos/R9', replayDoc(host.uid, 'R9', { status: 'processing' }));
  const path9 = `/${up.key}`;
  let g = await getFile(path9);
  ok(g.status === 403, 'a replay still being processed is not served to anyone without a link');
  r = await post('/legends/media/url', { idToken: fan.tok, id: 'R9' });
  ok(r.status === 403, 'a viewer can\'t get a link to a replay they can\'t read');
  r = await post('/legends/media/url', { idToken: host.tok, id: 'R9' });
  ok(r.status === 200 && /\?exp=\d+&sig=[\w-]+$/.test(r.body.url), 'the host gets a signed link');
  const signed = new URL(r.body.url);
  g = await getFile(signed.pathname + signed.search);
  ok(g.status === 200 && g.bytes.length === full.length && Buffer.from(g.bytes).equals(Buffer.from(full)) && g.headers.get('cache-control').startsWith('private'), 'the signed link serves the whole file, privately cached');
  g = await getFile(signed.pathname + signed.search, { Range: 'bytes=100-199' });
  ok(g.status === 206 && g.headers.get('content-range') === `bytes 100-199/${full.length}` && g.bytes.length === 100 && Buffer.from(g.bytes).equals(Buffer.from(full.subarray(100, 200))), 'byte ranges: 206 with Content-Range (seeking)');
  g = await getFile(signed.pathname + signed.search, { Range: `bytes=${P * 2}-` });
  ok(g.status === 206 && g.bytes.length === 5000 && g.headers.get('content-length') === '5000', 'an open-ended range runs to the end');
  g = await getFile(signed.pathname + signed.search, { Range: 'bytes=-10' });
  ok(g.status === 206 && Buffer.from(g.bytes).equals(Buffer.from(full.subarray(full.length - 10))), 'a suffix range gives the last bytes');
  g = await getFile(signed.pathname + signed.search, { Range: `bytes=${full.length + 5}-` });
  ok(g.status === 416 && g.headers.get('content-range') === `bytes */${full.length}`, 'a range past the end is 416');
  g = await getFile(signed.pathname + signed.search, { Range: 'bytes=0-999999999' });
  ok(g.status === 206 && g.bytes.length === full.length, 'a range longer than the file is clamped');
  g = await getFile(signed.pathname + signed.search, {}, 'HEAD');
  ok(g.status === 200 && g.headers.get('content-length') === String(full.length) && g.headers.get('accept-ranges') === 'bytes', 'HEAD gives the size');
  ok((g.headers.get('access-control-expose-headers') || '').includes('Content-Range'), 'the app can read Content-Range (CORS)');
  const pre = await fetch(W + path9, { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' } });
  ok(/Range/.test(pre.headers.get('access-control-allow-headers') || ''), 'CORS preflight allows the Range header');
  const sig = signed.searchParams.get('sig'), exp = signed.searchParams.get('exp');
  g = await getFile(`${signed.pathname}?exp=${exp}&sig=${sig.slice(0, -2)}${sig.endsWith('A') ? 'BB' : 'AA'}`);
  ok(g.status === 403, 'a tampered signature is refused');
  g = await getFile(`${signed.pathname}?exp=${Number(exp) + 60}&sig=${sig}`);
  ok(g.status === 403, 'a signature is tied to its expiry');
  g = await getFile(`/legends/replays/${host.uid}/R1.webm?exp=${exp}&sig=${sig}`);
  ok(g.status === 403, 'a signature is tied to its file');
  // Published and public: served without a link.
  await adminSet('videos/R9', replayDoc(host.uid, 'R9', { status: 'published', visibility: 'public' }));
  await sleep(3100); // the Worker remembers a "not public" answer for 3 s
  g = await getFile(path9, { Range: 'bytes=0-9' });
  ok(g.status === 206 && g.bytes.length === 10, 'a published public replay plays from its plain URL');
  r = await post('/legends/media/url', { idToken: fan.tok, id: 'R9' });
  ok(r.status === 200, 'and anyone signed in can get a link to it');
  // Made private: the plain URL closes within seconds; signed links last at most 2 hours.
  ok(Number(signed.searchParams.get('exp')) <= Date.now() / 1000 + 2 * 3600 + 5, 'a signed link lasts at most 2 hours');
  await adminSet('videos/R9', replayDoc(host.uid, 'R9', { status: 'published', visibility: 'private' }));
  const tp = Date.now();
  let closedAt = 0;
  while (!closedAt && Date.now() - tp < 9000) { g = await getFile(path9, { Range: 'bytes=0-0' }); if (g.status === 403) closedAt = Date.now(); else await sleep(250); }
  ok(closedAt && closedAt - tp <= 6500, `a replay made private stops playing from its plain URL within seconds (${closedAt ? `${((closedAt - tp) / 1000).toFixed(1)} s` : 'still open'})`);
  // Followers-only: viewers who follow get a link; the plain URL stays closed.
  const f1 = await uploadMedia(host, 'replay', 'R10', bytes(3000, 7));
  ok(f1.complete?.status === 200, 'a one-part upload (a short replay) completes');
  await adminSet('videos/R10', replayDoc(host.uid, 'R10', { status: 'published', visibility: 'followers' }));
  g = await getFile(`/${f1.key}`);
  ok(g.status === 403, 'a followers-only replay is not served from its plain URL');
  r = await post('/legends/media/url', { idToken: fan.tok, id: 'R10' });
  ok(r.status === 403, 'a viewer who doesn\'t follow gets no link');
  await adminSet(`follows/${fan.uid}_${host.uid}`, { followerId: fan.uid, followingId: host.uid, createdAt: new Date() });
  r = await post('/legends/media/url', { idToken: fan.tok, id: 'R10' });
  ok(r.status === 200, 'a follower gets a link');
  if (r.status === 200) { const u = new URL(r.body.url); g = await getFile(u.pathname + u.search); ok(g.status === 200 && g.bytes.length === 3000, 'and it plays'); }
  r = await post('/legends/media/url', { idToken: mod.tok, id: 'R10' });
  ok(r.status === 200, 'moderators can open any replay (reports)');

  console.log('— Worker: clips and deleting');
  const cu = await uploadMedia(fan, 'clip', 'C20', bytes(P + 10, 5));
  ok(cu.complete?.status === 200 && cu.key === `legends/clips/${fan.uid}/C20.webm`, 'a clip uploads under the clipper\'s folder');
  await adminSet('videos/R11', replayDoc(host.uid, 'R11', { status: 'published', replay: { clipPolicy: 'approval' } }));
  await adminSet('videos/C20', clipDoc(fan.uid, 'C20', 'R11', host.uid, { status: 'pending' }));
  g = await getFile(`/${cu.key}`);
  ok(g.status === 403, 'a pending clip is not public');
  r = await post('/legends/media/url', { idToken: host.tok, id: 'C20' });
  ok(r.status === 200, 'the host gets a link to preview the clip they must approve');
  r = await post('/legends/media/url', { idToken: other.tok, id: 'C20' });
  ok(r.status === 403, 'others don\'t');
  r = await post('/legends/media/delete', { idToken: other.tok, id: 'C20' });
  ok(r.status === 403 && (await r2()).objects.some(o => o.key === cu.key), 'a stranger can\'t delete it');
  r = await post('/legends/media/delete', { idToken: host.tok, id: 'C20' });
  ok(r.status === 200 && !(await r2()).objects.some(o => o.key === cu.key) && !(await adminGet('videos/C20')), 'the host removes a clip of their live: file and post');
  r = await post('/legends/media/delete', { idToken: host.tok, id: 'R9' });
  ok(r.status === 200 && !(await r2()).objects.some(o => o.key === up.key) && !(await adminGet('videos/R9')), 'the host deletes a replay: file and post');
  g = await getFile(path9);
  ok(g.status === 404 || g.status === 403, `a deleted replay is gone (${g.status})`);
  r = await post('/legends/media/delete', { idToken: fan.tok, id: 'R10' });
  ok(r.status === 403, 'a follower can watch but not delete');
  ok((await r2()).objects.some(o => o.key === f1.key), 'so the followers-only replay is still there');
  // A replay deleted while still uploading: its unfinished upload is aborted too.
  const live = await post('/legends/media/start', { idToken: host.tok, kind: 'replay', id: 'R12', mime: 'video/webm' });
  await putPart(host.tok, live.body.key, live.body.uploadId, 2, bytes(P, 8));
  await adminSet('videos/R12', replayDoc(host.uid, 'R12', { status: 'recording', replay: { clipPolicy: 'off', upload: { id: live.body.uploadId } } }));
  r = await post('/legends/media/delete', { idToken: host.tok, id: 'R12' });
  ok(r.status === 200 && !(await r2()).uploads.some(u => u.id === live.body.uploadId), 'deleting a replay mid-recording aborts its upload');

  console.log(`\n${passes} passed, ${fails} failed`);
  console.log(fails ? 'FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
