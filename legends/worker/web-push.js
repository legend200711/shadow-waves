/**
 * web-push.js — the Web Push standard for the Worker, with WebCrypto only (no package, no outside
 * notification company):
 *   RFC 8291 + RFC 8188  the message is encrypted for one browser; the push service can't read it
 *   RFC 8292 (VAPID)     a signature tells the push service that the message comes from LEGENDS
 *   RFC 8030             the request to the push service of the browser's maker
 *
 * Checked against the standard's own example in tests/web-push.cjs.
 */
const te = new TextEncoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };

export const toB64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Bytes of a base64url string, or null when it isn't one. */
export function fromB64u(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  const b = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  try { return Uint8Array.from(atob(b + '==='.slice((b.length + 3) % 4)), c => c.charCodeAt(0)); } catch { return null; }
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/* ═══════════════ Where a message may go ═══════════════ */
/**
 * The push services browsers use: Google (Chrome, Samsung Internet, Edge on Android, …), Mozilla
 * (Firefox), Apple (Safari, iPhone Home Screen apps) and Microsoft (Edge on Windows). The address comes
 * from the person's browser through the app, so nothing else is accepted: the Worker must never be a
 * way to send requests to other servers.
 */
const SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
/** { url, host, origin, apple } of a browser's push address, or null. local: a test service on this computer is fine too. */
export function pushTarget(endpoint, { local = false } = {}) {
  if (typeof endpoint !== 'string' || endpoint.length > 1500) return null;
  let u; try { u = new URL(endpoint); } catch { return null; }
  if (u.username || u.password) return null;
  const here = local && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (!here && (u.protocol !== 'https:' || u.port || !SERVICES.some(re => re.test(u.hostname)))) return null;
  return { url: u.href, host: u.host, origin: u.origin, apple: /(^|\.)push\.apple\.com$/.test(u.hostname) || (here && u.pathname.startsWith('/apple/')) };
}
/** The browser's two keys, checked: { k, a } as clean base64url, or null. */
export async function pushKeys(p256dh, auth) {
  const k = fromB64u(p256dh), a = fromB64u(auth);
  if (!k || k.length !== 65 || k[0] !== 4 || !a || a.length !== 16) return null;
  try { await crypto.subtle.importKey('raw', k, EC, false, []); } catch { return null; } // not a point on the curve
  return { k: toB64u(k), a: toB64u(a) };
}

/* ═══════════════ The message (RFC 8291: aes128gcm) ═══════════════ */
const hkdf = async (ikm, salt, info, bytes) => new Uint8Array(await crypto.subtle.deriveBits(
  { name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bytes * 8));
const CEK_INFO = te.encode('Content-Encoding: aes128gcm\0'), NONCE_INFO = te.encode('Content-Encoding: nonce\0'), KEY_INFO = te.encode('WebPush: info\0');
/** The most a message may hold: push services take 4096 bytes, 103 of them are the header, the mark and the seal. */
export const MAX_MESSAGE = 4096 - 86 - 1 - 16;

/** The encrypted body of one message for one browser. `fixed` ({ salt, pair }) is for the standard's example only. */
export async function encryptMessage(text, k, a, fixed = null) {
  const data = te.encode(text);
  if (data.length > MAX_MESSAGE) throw new Error('message_too_long');
  const theirs = fromB64u(k), auth = fromB64u(a);
  const pair = fixed?.pair || await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, EC, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(shared, auth, concat(KEY_INFO, theirs, mine), 32);
  const salt = fixed?.salt || crypto.getRandomValues(new Uint8Array(16));
  const [cek, nonce] = await Promise.all([hkdf(ikm, salt, CEK_INFO, 16), hkdf(ikm, salt, NONCE_INFO, 12)]);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // One record: the text, then 0x02 (this record is the last one).
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, new Uint8Array([2]))));
  // Header: salt, record size 4096, and the public key this message was made with.
  return concat(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, sealed);
}

/* ═══════════════ The sender's signature (RFC 8292) ═══════════════ */
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
/** A new key pair for the server: { publicKey (what browsers subscribe with), x, y, d }. */
export async function newServerKey() {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  const { x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: toB64u(await crypto.subtle.exportKey('raw', pair.publicKey)), x, y, d };
}
export const importServerKey = ({ x, y, d }) => crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, d }, ECDSA, false, ['sign']);
/** The signed statement for one push service (its origin), good until `exp` (seconds; at most a day ahead). */
export async function signStatement(key, { origin, exp, sub }) {
  const part = o => toB64u(te.encode(JSON.stringify(o)));
  const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: origin, exp, sub })}`;
  return `${input}.${toB64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(input)))}`;
}

/* ═══════════════ Sending (RFC 8030) ═══════════════ */
/** A name of at most 32 characters: a newer message with it replaces one the phone hasn't received yet. */
export const topicOf = async tag => toB64u(await crypto.subtle.digest('SHA-256', te.encode(tag))).slice(0, 32);

/**
 * Sends one message to one browser. Resolves with { ok, gone, status, why }, never rejects:
 *   ok    the push service took it (it delivers it now, or within ttl seconds once the phone is on)
 *   gone  this browser no longer has notifications on: forget its address
 */
export async function sendMessage({ target, k, a, text, statement, publicKey, ttl, urgency = 'normal', topic = null, wait = 10000 }) {
  try {
    const r = await fetch(target.url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(wait),
      headers: {
        Authorization: `vapid t=${statement}, k=${publicKey}`,
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        TTL: String(Math.max(1, Math.floor(ttl))), Urgency: urgency, ...(topic ? { Topic: topic } : {}),
      },
      body: await encryptMessage(text, k, a),
    });
    const ok = r.status >= 200 && r.status < 300;
    const why = ok ? '' : (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
    if (ok) await r.body?.cancel().catch(() => {});
    return { ok, gone: r.status === 404 || r.status === 410, status: r.status, why };
  } catch (e) { return { ok: false, gone: false, status: 0, why: e.name === 'TimeoutError' ? 'timeout' : String(e.message).slice(0, 160) }; }
}
