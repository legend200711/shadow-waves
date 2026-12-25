#!/usr/bin/env node
/** play-upload.mjs against a pretend Google Play on this computer. `node android/play-upload.test.mjs` */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const KEY = JSON.stringify({ client_email: 'robot@test.iam', private_key: privateKey });
const dir = mkdtempSync(join(tmpdir(), 'play-')), aab = join(dir, 'x.aab'); writeFileSync(aab, 'bundle');
let P, log;
const reset = o => { log = []; P = { tracks: [{ track: 'production', releases: [] }], known: true, refuse: false, reads: 9, ...o }; };
const server = createServer((q, s) => {
  let b = ''; q.on('data', c => { b += c; }); q.on('end', () => {
    const out = (c, d) => { s.writeHead(c, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(d)); }, bad = (c, m) => out(c, { error: { message: m } });
    log.push(`${q.method} ${q.url}`);
    if (q.url === '/token') { const [h, p, g] = new URLSearchParams(b).get('assertion').split('.'); return createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, g, 'base64url') ? out(200, { access_token: 't' }) : out(400, { error: 'invalid_grant' }); }
    if (q.headers.authorization !== 'Bearer t') return bad(401, 'no');
    if (!P.known) return bad(404, 'Package not found');
    if (q.method === 'DELETE') return out(200, {});
    if (/\/edits$/.test(q.url)) { P.edit = structuredClone(P.tracks); return out(200, { id: 'e1' }); }
    if (/\/bundles\?/.test(q.url)) return out(200, { versionCode: P.reads });
    if (/\/tracks$/.test(q.url)) return out(200, { tracks: P.edit });
    if (/\/tracks\/production$/.test(q.url)) { P.edit = [...P.edit.filter(t => t.track !== 'production'), JSON.parse(b)]; return out(200, {}); }
    if (/:validate$/.test(q.url)) return out(200, {});
    if (/:commit/.test(q.url)) { if (P.refuse) return bad(400, 'changesNotSentForReview must not be set'); P.tracks = P.edit; return out(200, {}); }
    if (/\/listings$/.test(q.url)) return out(200, { listings: [{ language: 'en-US', title: 'LEGENDS' }] });
    return out(200, { images: [] });
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const run = (args, env = {}) => new Promise(r => { let o = ''; const c = spawn(process.execPath, [new URL('play-upload.mjs', import.meta.url).pathname, ...args], { env: { PATH: process.env.PATH, PLAY_TEST_SERVER: url, PLAY_SERVICE_ACCOUNT_JSON: KEY, ...env } }); c.stdout.on('data', d => { o += d; }); c.stderr.on('data', d => { o += d; }); c.on('close', code => r({ code, o })); });
let bad = 0; const ok = (c, t) => { console.log(`${c ? 'PASS' : 'FAIL'} ${t}`); if (!c) bad++; };
const prod = () => P.tracks.find(t => t.track === 'production').releases, commits = () => log.filter(l => l.includes(':commit'));
let r;

reset(); r = await run(['draft', aab, '9']);
ok(r.code === 0 && prod().length === 1 && prod()[0].status === 'draft', 'a first draft lands on Production as a draft');
ok(commits().length === 1 && commits()[0].includes('changesNotSentForReview=true') && commits()[0].includes('ERROR_IF_IN_REVIEW'), 'the one commit says: not for review');
const live = { name: 'old', status: 'completed', versionCodes: ['4'] };
reset({ tracks: [{ track: 'production', releases: [live, { name: 'LEGENDS 1.7', status: 'draft', versionCodes: ['7'] }] }] }); r = await run(['draft', aab, '9']);
ok(r.code === 0 && JSON.stringify(prod()[0]) === JSON.stringify(live) && prod().length === 2 && prod()[1].versionCodes[0] === '9', 'the live release is kept as it is, our older draft is replaced');
reset({ refuse: true }); r = await run(['draft', aab, '9']);
ok(r.code === 1 && commits().length === 1 && !prod().length, 'refused by Google: it stops, and never commits without the setting');
reset({ tracks: [{ track: 'internal', releases: [{ status: 'completed', versionCodes: ['9'] }] }, { track: 'production' }] }); r = await run(['draft', aab, '9']);
ok(r.code === 1 && !commits().length && /not above version 9/.test(r.o), 'a version Google Play already has is refused');
reset({ tracks: [{ track: 'production', releases: [{ name: 'Mine', status: 'draft', versionCodes: ['5'] }] }] }); r = await run(['draft', aab, '9']);
ok(r.code === 1 && !commits().length && prod()[0].name === 'Mine', 'somebody else\'s draft is left alone');
reset({ reads: 8 }); r = await run(['draft', aab, '9']);
ok(r.code === 1 && !commits().length, 'another version inside the bundle: nothing is saved');
reset({ known: false }); r = await run(['draft', aab, '9']);
ok(r.code === 1 && /first bundle there by hand/.test(r.o), 'an app Google Play doesn\'t know: it says what to do');
reset(); r = await run(['check']);
ok(r.code === 0 && !commits().length && !log.some(l => /PUT|bundles/.test(l)) && log.at(-1).startsWith('DELETE') && /MISSING shortDescription/.test(r.o), 'check changes nothing and names what is missing');
for (const [t, v] of [['no key', ''], ['a broken key', '{"private_key":"SECRETPART'], ['an unreadable key', '{"client_email":"a","private_key":"SECRETPART"}']]) { reset(); r = await run(['check'], { PLAY_SERVICE_ACCOUNT_JSON: v }); ok(r.code === 1 && !log.length && !r.o.includes('SECRETPART'), `${t}: it stops and doesn't print it`); }
r = await run(['check'], { PLAY_TEST_SERVER: 'https://evil.example' }); ok(r.code === 1 && /this computer only/.test(r.o), 'the key can\'t be sent to another server');
server.close(); rmSync(dir, { recursive: true }); console.log(`${bad ? `${bad} failed` : 'all passed'}`); process.exit(bad ? 1 : 0);
