/**
 * push-kit.cjs — a stand-in for the push services of Google, Apple and Mozilla, for the suites about
 * phone notifications (api-push.cjs, e2e-push.cjs, worker-prod-auth.cjs). It is as strict as the real ones: a message whose
 * signature is wrong, meant for another service, too old or from another sender than the one the
 * browser subscribed with is refused. It opens every message with Node's own crypto, the way a
 * browser does, so a mistake in the Worker's encryption can't go unnoticed here.
 */
const crypto = require('crypto');
const http = require('http');
const bytes = s => Buffer.from(s, 'base64url');
const b64u = b => Buffer.from(b).toString('base64url');

/** Opens a message (RFC 8188 + RFC 8291). */
function open(body, ecdh, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], sender = body.subarray(21, 21 + idlen), sealed = body.subarray(21 + idlen);
  if (body.length > 4096) throw new Error('longer than 4096 bytes');
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const ikm = hmac(hmac(auth, ecdh.computeSecret(sender)), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const d = crypto.createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12));
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  if (plain.at(-1) !== 2) throw new Error('no end mark');
  return plain.subarray(0, -1).toString('utf8');
}

/** Why a real push service would refuse the sender, or null (RFC 8292). */
function badSender(headers, origin, subscribedWith) {
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(headers.authorization || '');
  if (!m) return 'no signature';
  const [h, c, s] = m[1].split('.'), k = bytes(m[2]);
  if (m[2] !== subscribedWith) return 'signed by another sender than the browser subscribed with';
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(k.subarray(1, 33)), y: b64u(k.subarray(33)) } });
  if (JSON.parse(bytes(h)).alg !== 'ES256') return 'wrong kind of signature';
  if (!crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, bytes(s))) return 'the signature is wrong';
  const claims = JSON.parse(bytes(c)), now = Date.now() / 1000;
  if (claims.aud !== origin) return `meant for ${claims.aud}`;
  if (!(claims.exp > now && claims.exp <= now + 86400)) return 'expired, or good for more than a day';
  if (!/^(https:|mailto:)/.test(claims.sub || '')) return 'doesn\'t say who sends';
  return null;
}

/** A browser's keys, and what it hands to the site that wants to send it notifications. */
function subscription(endpoint) {
  const ecdh = crypto.createECDH('prime256v1'), auth = crypto.randomBytes(16);
  ecdh.generateKeys();
  return { ecdh, auth, sub: { endpoint, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}
/** One request as a push service gets it → { status, why, raw }: refused, or taken with the text the browser reads. */
function receive({ headers, body, origin, ecdh, auth, key }) {
  const no = (status, why) => ({ status, why });
  const bad = badSender(headers, origin, key);
  if (bad) return no(403, bad);
  if (headers['content-encoding'] !== 'aes128gcm') return no(400, 'not encrypted');
  if (!(Number(headers.ttl) > 0)) return no(400, 'no waiting time');
  if (!/^(very-low|low|normal|high)$/.test(headers.urgency || '')) return no(400, 'no urgency');
  if (headers.topic && !/^[A-Za-z0-9_-]{1,32}$/.test(headers.topic)) return no(400, 'bad topic');
  try { return { status: 201, why: '', raw: open(body, ecdh, auth) }; } catch (e) { return no(400, `can't be opened: ${e.message}`); }
}

/**
 * What an iPhone (iOS 18.4 or later) or a Mac makes of a message by itself, by the rules of WebKit's own
 * NotificationJSONParser: { title, body, tag, navigate, badge }, or { why } when it leaves it to sw.js.
 */
function appleShows(raw) {
  const no = why => ({ why });
  let m; try { m = JSON.parse(raw); } catch { return no('not JSON'); }
  const n = m?.notification, number = v => (typeof v === 'string' ? /^\d+$/.test(v) : Number.isInteger(v) && v >= 0);
  if (m?.web_push !== 8030) return no('no web_push: 8030');
  if (!n || typeof n !== 'object' || Array.isArray(n)) return no('no notification');
  if (typeof n.navigate !== 'string' || !URL.canParse(n.navigate)) return no('navigate is not a whole address');
  if (typeof n.title !== 'string' || !n.title) return no('no title');
  if ('dir' in n && !['auto', 'ltr', 'rtl'].includes(n.dir)) return no('bad dir');
  for (const k of ['lang', 'body', 'tag', 'icon']) if (k in n && typeof n[k] !== 'string') return no(`${k} is not text`);
  if ('icon' in n && !URL.canParse(n.icon)) return no('bad icon');
  if ('silent' in n && typeof n.silent !== 'boolean') return no('bad silent');
  if (typeof (m.mutable ?? n.mutable ?? false) !== 'boolean') return no('bad mutable');
  if ('app_badge' in m && !number(m.app_badge)) return no('bad app_badge');
  if ('app_badge' in n) return no('app_badge inside the notification: Safari 18 on a Mac crashes on it');
  return { title: n.title, body: n.body ?? '', tag: n.tag ?? '', navigate: n.navigate, badge: m.app_badge ?? null };
}

async function pushService() {
  const devices = new Map(), problems = [], statements = new Set();
  let n = 0;
  const srv = http.createServer((req, res) => {
    const parts = []; req.on('data', d => parts.push(d));
    req.on('end', async () => {
      const end = (code, text = '') => { res.writeHead(code); res.end(text); };
      const d = devices.get(req.url);
      if (!d) return end(404, 'no such subscription');
      if (d.slow) await new Promise(r => setTimeout(r, d.slow));
      const { status, why, raw } = receive({ headers: req.headers, body: Buffer.concat(parts), origin: service.origin, ecdh: d.ecdh, auth: d.auth, key: d.key });
      if (raw === undefined) { problems.push(`${d.name}: ${why}`); return end(status, why); }
      statements.add(req.headers.authorization);
      if (d.answer) return end(d.answer, `answer ${d.answer}`);
      const got = { ...JSON.parse(raw), ttl: Number(req.headers.ttl), urgency: req.headers.urgency, topic: req.headers.topic, size: Buffer.byteLength(raw), raw };
      d.inbox.push(got); d.onMessage?.(raw, got);
      end(status);
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const service = {
    origin: `http://127.0.0.1:${srv.address().port}`, devices, problems, statements,
    /** A browser that has notifications on. key: the server key it subscribed with. */
    browser(name, key, { apple = false } = {}) {
      const path = `/${apple ? 'apple' : 'google'}/${++n}-${crypto.randomBytes(12).toString('hex')}`;
      const d = { name, key, ...subscription(service.origin + path), inbox: [], answer: 0, slow: 0, path };
      devices.set(path, d);
      return d;
    },
    close() { srv.closeAllConnections?.(); srv.close(); },
  };
  return service;
}
module.exports = { pushService, subscription, receive, appleShows };
