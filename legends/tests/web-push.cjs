/**
 * web-push.cjs — the encryption, the signature and the sending of phone notifications
 * (legends/worker/web-push.js), without a server: node legends/tests/web-push.cjs
 *
 * The message format is checked with the worked example printed in the standard (RFC 8291, section 5
 * and appendix A) and by opening messages with Node's own crypto, which shares no code with the Worker.
 */
const crypto = require('crypto');
const http = require('http');
let passes = 0, fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const b64u = b => Buffer.from(b).toString('base64url');
const bytes = s => Buffer.from(s, 'base64url');

/** Opens a message the way a browser does (RFC 8188 + RFC 8291), with Node's crypto. */
function open(body, browser, auth) {
  body = Buffer.from(body);
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], sender = body.subarray(21, 21 + idlen), sealed = body.subarray(21 + idlen);
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const shared = browser.computeSecret(sender);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), sender, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  if (plain.at(-1) !== 2) throw new Error('no end mark');
  return { text: plain.subarray(0, -1).toString('utf8'), rs, idlen, sender };
}
const newBrowser = () => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return { e, auth: crypto.randomBytes(16), p256dh: b64u(e.getPublicKey()) }; };

(async () => {
  const W = await import('../worker/web-push.js');

  /* ── The standard's example ── */
  const EX = {
    text: 'When I grow up, I want to be a watermelon', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  };
  const { subtle } = globalThis.crypto, EC = { name: 'ECDH', namedCurve: 'P-256' };
  const pub = bytes(EX.asPublic), jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) };
  const pair = { publicKey: await subtle.importKey('jwk', jwk, EC, true, []), privateKey: await subtle.importKey('jwk', { ...jwk, d: EX.asPrivate }, EC, true, ['deriveBits']) };
  const made = await W.encryptMessage(EX.text, EX.uaPublic, EX.auth, { salt: new Uint8Array(bytes(EX.salt)), pair });
  ok(b64u(made) === EX.body, 'the standard\'s example gives exactly the standard\'s message');
  const ua = crypto.createECDH('prime256v1'); ua.setPrivateKey(bytes(EX.uaPrivate));
  ok(open(bytes(EX.body), ua, bytes(EX.auth)).text === EX.text, 'this suite\'s own reader opens the standard\'s message (so it is a fair judge below)');

  /* ── Real messages ── */
  const one = newBrowser(), other = newBrowser();
  const text = JSON.stringify({ title: 'Ána 🌊', body: 'Hey — are you live tonight?', path: '/messages/abc' });
  const m1 = await W.encryptMessage(text, one.p256dh, b64u(one.auth)), m2 = await W.encryptMessage(text, one.p256dh, b64u(one.auth));
  const r1 = open(m1, one.e, one.auth), r2 = open(m2, one.e, one.auth);
  ok(r1.text === text && r2.text === text, 'a message arrives unchanged, accents and emoji included');
  ok(r1.rs === 4096 && r1.idlen === 65, 'its header names the record size and the sender\'s key');
  ok(!r1.sender.equals(r2.sender) && !Buffer.from(m1.subarray(0, 16)).equals(Buffer.from(m2.subarray(0, 16))), 'every message has its own key and salt');
  ok(!Buffer.from(m1).includes('live tonight') && !Buffer.from(m1).includes('/messages/'), 'nothing of the text can be read on the way');
  const fails2 = f => { try { f(); return false; } catch { return true; } };
  ok(fails2(() => open(m1, other.e, other.auth)) && fails2(() => open(m1, one.e, other.auth)), 'no other browser can open it');
  const bent = Buffer.from(m1); bent[bent.length - 20] ^= 1;
  ok(fails2(() => open(bent, one.e, one.auth)), 'a changed message is noticed');
  const longest = 'x'.repeat(W.MAX_MESSAGE), full = await W.encryptMessage(longest, one.p256dh, b64u(one.auth));
  ok(full.length === 4096 && open(full, one.e, one.auth).text === longest, 'the longest message fills the 4096 bytes push services take');
  ok(await W.encryptMessage(`${longest}x`, one.p256dh, b64u(one.auth)).then(() => false, e => e.message === 'message_too_long'), 'a longer one is refused before it is sent');
  ok(open(await W.encryptMessage('', one.p256dh, b64u(one.auth)), one.e, one.auth).text === '', 'an empty message works too');

  /* ── The signature ── */
  const server = await W.newServerKey(), key = await W.importServerKey(server), exp = Math.floor(Date.now() / 1000) + 3600;
  const st = await W.signStatement(key, { origin: 'https://web.push.apple.com', exp, sub: 'https://waveshadownexussocial.online' });
  const [h, c, s] = st.split('.');
  const pk = bytes(server.publicKey), nodeKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(pk.subarray(1, 33)), y: b64u(pk.subarray(33)) } });
  const good = (data, sig) => crypto.verify('sha256', Buffer.from(data), { key: nodeKey, dsaEncoding: 'ieee-p1363' }, bytes(sig));
  ok(pk.length === 65 && pk[0] === 4, 'the server\'s public key is the kind browsers subscribe with');
  ok(good(`${h}.${c}`, s), 'the statement is signed with that key');
  ok(!good(`${h}.${b64u(JSON.stringify({ aud: 'https://fcm.googleapis.com', exp }))}`, s), 'the signature doesn\'t fit another statement');
  const head = JSON.parse(bytes(h)), claims = JSON.parse(bytes(c));
  ok(head.alg === 'ES256' && head.typ === 'JWT' && claims.aud === 'https://web.push.apple.com' && claims.exp === exp && claims.sub.startsWith('https://'), 'it names the push service, when it ends, and who sends');

  /* ── Where a message may go ── */
  const yes = ['https://fcm.googleapis.com/fcm/send/abc:def', 'https://fcm.googleapis.com/wp/abc', 'https://updates.push.services.mozilla.com/wpush/v2/gAAA', 'https://web.push.apple.com/QOZ', 'https://wns2-by3p.notify.windows.com/w/?token=BQ'];
  ok(yes.every(u => W.pushTarget(u)), 'the push services of Chrome, Firefox, Safari and Edge are accepted');
  const no = ['http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com.evil.example/x', 'https://evil.example/fcm.googleapis.com', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x',
    'https://notpush.apple.com.evil.example/', 'https://evilnotify.windows.com/w', 'https://mypush.apple.com.', 'http://127.0.0.1:9/x', 'http://localhost/x', 'https://127.0.0.1/x', 'file:///etc/passwd', 'javascript:alert(1)', '', null, 5, `https://fcm.googleapis.com/${'a'.repeat(1600)}`];
  const let2 = no.filter(u => W.pushTarget(u));
  ok(!let2.length, `every other address is refused (${no.length} tried)${let2.length ? `: let through ${let2.join(' ')}` : ''}`);
  ok(W.pushTarget('http://127.0.0.1:9/x', { local: true }) && !W.pushTarget('http://10.0.0.1:9/x', { local: true }), 'a test service on this computer is only accepted in emulator mode');
  ok(W.pushTarget('https://web.push.apple.com/QOZ').apple && !W.pushTarget(yes[0]).apple, 'Apple devices are recognised (they must show every message)');
  ok((await W.pushKeys(one.p256dh, b64u(one.auth)))?.k === one.p256dh, 'a browser\'s keys are accepted');
  const offCurve = Buffer.from(bytes(one.p256dh)); offCurve[64] ^= 1;
  const badKeys = [[b64u(offCurve), b64u(one.auth)], [one.p256dh, b64u(one.auth.subarray(1))], [one.p256dh.slice(4), b64u(one.auth)], ['', ''], [null, null], ['***', b64u(one.auth)], [b64u(Buffer.alloc(65)), b64u(one.auth)]];
  const bad = await Promise.all(badKeys.map(([k, a]) => W.pushKeys(k, a)));
  ok(bad.every(x => x === null), `broken or made-up keys are refused (${bad.length} tried)`);

  /* ── Sending ── */
  const got = []; let answer = [201, ''];
  const srv = http.createServer((q, r) => { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => {
    got.push({ path: q.url, headers: q.headers, body: Buffer.concat(parts) });
    if (answer === 'silence') return;
    r.writeHead(answer[0], answer[2] || {}); r.end(answer[1]);
  }); });
  await new Promise(res => srv.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const send = (more = {}) => W.sendMessage({ target: W.pushTarget(`${base}/push/1`, { local: true }), k: one.p256dh, a: b64u(one.auth), text, statement: st, publicKey: server.publicKey, ttl: 60, urgency: 'high', topic: 'abc', ...more });
  const sent = await send(), q = got[0];
  ok(sent.ok && !sent.gone && sent.status === 201, 'a message the push service takes counts as sent');
  ok(q.headers.authorization === `vapid t=${st}, k=${server.publicKey}` && q.headers['content-encoding'] === 'aes128gcm', 'it carries the signature and names the encryption');
  ok(q.headers.ttl === '60' && q.headers.urgency === 'high' && q.headers.topic === 'abc', 'it says how long it may wait, how urgent it is, and what it replaces');
  ok(open(q.body, one.e, one.auth).text === text, 'and the browser it was meant for can read it');
  await send({ ttl: 0, topic: null });
  ok(got[1].headers.ttl === '1' && !('topic' in got[1].headers), 'the waiting time is never zero (Apple refuses that)');
  for (const code of [404, 410]) { answer = [code, 'gone']; const r = await send(); ok(!r.ok && r.gone && r.status === code, `${code}: this browser has turned notifications off`); }
  for (const code of [400, 401, 403, 413, 429, 500]) { answer = [code, `reason ${code}\n more`]; const r = await send(); ok(!r.ok && !r.gone && r.why === `reason ${code} more`, `${code}: not sent, but the browser's address is kept`); }
  answer = [302, '', { Location: `${base}/elsewhere` }]; const before = got.length, moved = await send();
  ok(!moved.ok && !moved.gone && got.length === before + 1, 'a redirect is not followed');
  answer = 'silence'; const t = Date.now(), slow = await send({ wait: 300 });
  ok(!slow.ok && slow.why === 'timeout' && Date.now() - t < 3000, 'a push service that doesn\'t answer is given up on');
  srv.closeAllConnections(); srv.close();
  const none = await send(); ok(!none.ok && !none.gone && none.status === 0, 'one that can\'t be reached is a failure, not a crash');
  ok((await W.topicOf('dm:abc')) === (await W.topicOf('dm:abc')) && (await W.topicOf('dm:abc')) !== (await W.topicOf('dm:abd')) && /^[A-Za-z0-9_-]{32}$/.test(await W.topicOf('dm:abc')), 'a topic is short, always the same for one conversation, and different for another');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
