/**
 * verify-id-token.cjs — the Worker's Firebase ID token check (wave-worker.js
 * verifyFirebaseIdToken), run against tokens signed with a local RSA key served as
 * Google's JWK set. No emulator needed: node legends/tests/verify-id-token.cjs
 */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../wave-worker.js'), 'utf8');
const from = src.indexOf('const FIREBASE_JWKS_URL');
const to = src.indexOf('// ── Shared: sign a LiveKit JWT');
let passes = 0, fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };

(async () => {
  const { subtle } = globalThis.crypto;
  const pair = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await subtle.exportKey('jwk', pair.publicKey);
  const KID = 'test-kid-1';
  let fetches = 0;
  globalThis.fetch = async url => {
    fetches++;
    if (!String(url).includes('/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')) return new Response('no', { status: 404 });
    return new Response(JSON.stringify({ keys: [{ kty: 'RSA', kid: KID, alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] }));
  };
  const verify = new Function(`${src.slice(from, to)}; return verifyFirebaseIdToken;`)();

  const P = 'shadow-nexus-wave', now = Math.floor(Date.now() / 1000);
  const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const sign = async (claims, { kid = KID, alg = 'RS256', key = pair.privateKey } = {}) => {
    const input = `${b64({ alg, kid, typ: 'JWT' })}.${b64(claims)}`;
    const sig = await subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(sig).toString('base64url')}`;
  };
  const good = { iss: `https://securetoken.google.com/${P}`, aud: P, sub: 'uid123', iat: now - 10, exp: now + 3600,
    name: 'Chris Légend 🌊', firebase: { sign_in_provider: 'password' } };

  const c = await verify(await sign(good), P);
  ok(c && c.sub === 'uid123', 'a valid Firebase token is accepted');
  ok(c && c.name === 'Chris Légend 🌊', 'non-ASCII claims decode correctly');
  ok(await verify(await sign({ ...good, exp: now - 5 }), P) === null, 'an expired token is refused');
  ok(await verify(await sign({ ...good, aud: 'other-project' }), P) === null, 'a token for another project is refused');
  ok(await verify(await sign({ ...good, iss: 'https://securetoken.google.com/other' }), P) === null, 'a token from another issuer is refused');
  ok(await verify(await sign({ ...good, firebase: { sign_in_provider: 'anonymous' } }), P) === null, 'an anonymous token is refused');
  ok(await verify(await sign({ ...good, sub: '' }), P) === null, 'a token without a uid is refused');
  ok(await verify(await sign(good, { kid: 'unknown' }), P) === null, 'a token signed with an unknown key id is refused');
  const other = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  ok(await verify(await sign(good, { key: other.privateKey }), P) === null, 'a token signed by another key is refused');
  const t = await sign(good); const [h, , s] = t.split('.');
  ok(await verify(`${h}.${b64({ ...good, sub: 'someone-else' })}.${s}`, P) === null, 'a tampered token is refused');
  ok(await verify(`${b64({ alg: 'none', kid: KID })}.${b64(good)}.`, P) === null, 'an unsigned token is refused');
  ok(await verify('garbage', P) === null && await verify(undefined, P) === null, 'malformed input is refused');
  const before = fetches; await verify(await sign(good), P);
  ok(fetches === before, 'the key set is cached between checks');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})();
