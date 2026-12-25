#!/usr/bin/env node
/**
 * play-upload.mjs check | draft <file.aab> <versionCode>
 *
 *   check   reads what Google Play has for LEGENDS. Changes nothing.
 *   draft   uploads the bundle and puts it on the Production track as a DRAFT.
 *
 * It can't publish: the only status it writes is "draft", and every commit says "don't send for review"
 * (without that, Google submits all waiting changes). If Google refuses that, it stops. Sending the release for
 * review and rolling it out is done by a person in the Play Console.
 *
 * PLAY_SERVICE_ACCOUNT_JSON: the service account's key file, from a GitHub secret. Never printed.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const APP = 'online.waveshadownexussocial.legends', TRACK = 'production', OURS = /^LEGENDS 1\.\d+$/;
const test = process.env.PLAY_TEST_SERVER || '';
if (test && !/^http:\/\/127\.0\.0\.1:\d+$/.test(test)) stop('PLAY_TEST_SERVER is for tests on this computer only.');
const API = test || 'https://androidpublisher.googleapis.com', TOKENS = test ? `${test}/token` : 'https://oauth2.googleapis.com/token';
const base = `/androidpublisher/v3/applications/${APP}/edits`;

function stop(text) { console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${text}`); process.exit(1); }
const why = d => d?.error?.message || d?.error_description || (typeof d?.error === 'string' ? d.error : '') || 'no reason given';

async function signIn() {
  let k; try { k = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT_JSON || ''); } catch { /* the parser's message would quote the key */ }
  if (!k?.client_email || !k?.private_key) stop('The PLAY_SERVICE_ACCOUNT_JSON secret is missing, or is not a service account key file (LEGENDS_ANDROID.md).');
  const now = Math.floor(Date.now() / 1000), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 1800 })}`;
  let sig; try { sig = createSign('RSA-SHA256').update(body).sign(k.private_key, 'base64url'); } catch { stop('The private key in PLAY_SERVICE_ACCOUNT_JSON can\'t be read.'); }
  const r = await fetch(TOKENS, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${sig}` }) });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) stop(`Google didn't accept the service account: ${why(d)}`);
  return d.access_token;
}

let token;
async function call(method, path, body, raw) {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) }, body: body && (raw ? body : JSON.stringify(body)) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${why(d)}`), { status: r.status });
  return d;
}
const show = r => `${r.name || '(no name)'}: ${r.status}, version ${(r.versionCodes || []).join(', ') || '-'}`;

/** Opens an edit, hands it to `work`, and always throws the edit away unless `work` committed it. */
async function withEdit(work) {
  let id;
  try { ({ id } = await call('POST', base, {})); } catch (e) {
    stop(e.status === 404 ? `Google Play doesn't know ${APP} yet. Create the app in the Play Console and upload the first bundle there by hand; after that this works. (${e.message})`
      : e.status === 401 || e.status === 403 ? `The service account has no access to LEGENDS in the Play Console, or the API is off. (${e.message})` : e.message);
  }
  const edit = { done: false, path: `${base}/${id}` };
  try { return await work(edit); } finally { if (!edit.done) await call('DELETE', edit.path).catch(() => {}); }
}
const tracksOf = async e => (await call('GET', `${e.path}/tracks`)).tracks || [];

async function check() {
  await withEdit(async e => {
    const tracks = await tracksOf(e);
    console.log('Google Play knows LEGENDS. Tracks:');
    for (const t of tracks) console.log(`  ${t.track}: ${(t.releases || []).map(show).join(' | ') || 'empty'}`);
    const { listings = [] } = await call('GET', `${e.path}/listings`);
    console.log(listings.length ? 'Store listing:' : 'Store listing: MISSING');
    for (const l of listings) {
      const lacks = ['title', 'shortDescription', 'fullDescription'].filter(f => !l[f]);
      for (const [type, least] of [['icon', 1], ['featureGraphic', 1], ['phoneScreenshots', 2]]) {
        const { images = [] } = await call('GET', `${e.path}/listings/${l.language}/${type}`);
        if (images.length < least) lacks.push(type);
      }
      console.log(`  ${l.language}: ${lacks.length ? `MISSING ${lacks.join(', ')}` : 'complete'}`);
    }
    console.log('Only the Play Console shows: policy declarations, Data safety, content rating, production access.');
  });
}

async function draft(file, code) {
  if (!file || !/^[1-9]\d*$/.test(code || '')) stop('Usage: play-upload.mjs draft <file.aab> <versionCode>');
  const bundle = readFileSync(file), name = `LEGENDS 1.${code}`;
  await withEdit(async e => {
    const tracks = await tracksOf(e), releases = tracks.find(t => t.track === TRACK)?.releases || [];
    const top = Math.max(0, ...tracks.flatMap(t => (t.releases || []).flatMap(r => (r.versionCodes || []).map(Number))));
    if (Number(code) <= top) stop(`Version ${code} is not above version ${top}, which Google Play already has. Start a new run.`);
    const other = releases.find(r => r.status === 'draft' && !OURS.test(r.name || ''));
    if (other) stop(`Production already has a draft made by somebody else (${show(other)}). Finish or discard it first.`);
    const up = await call('POST', `/upload${e.path}/bundles?uploadType=media`, bundle, true);
    if (String(up.versionCode) !== code) stop(`Google read version ${up.versionCode} from the bundle, expected ${code}.`);
    // What users have now stays exactly as it is; only our own earlier draft is replaced.
    const live = releases.filter(r => r.status !== 'draft');
    await call('PUT', `${e.path}/tracks/${TRACK}`, { track: TRACK, releases: [...live, { name, status: 'draft', versionCodes: [code] }] });
    await call('POST', `${e.path}:validate`);
    try { await call('POST', `${e.path}:commit?changesNotSentForReview=true&changesInReviewBehavior=ERROR_IF_IN_REVIEW`); } catch (x) {
      stop(`Nothing was uploaded: Google refused to save the draft without sending changes for review, and this tool never sends them. Upload the bundle by hand in the Play Console. (${x.message})`);
    }
    e.done = true;
  });
  await withEdit(async e => {
    const now = (await tracksOf(e)).find(t => t.track === TRACK)?.releases?.find(r => (r.versionCodes || []).map(String).includes(code));
    if (now?.status !== 'draft') stop(`Look at the Play Console now: version ${code} should be a draft on Production, but Google says "${now?.status || 'not there'}".`);
    console.log(`On the Production track as a draft, NOT published: ${show(now)}`);
  });
}

const [mode, file, code] = process.argv.slice(2);
if (mode !== 'check' && mode !== 'draft') stop('Usage: play-upload.mjs check | draft <file.aab> <versionCode>');
// process.exit in stop() would skip the clean-up of an open edit; an unused edit expires by itself and changes nothing.
token = await signIn();
try { await (mode === 'check' ? check() : draft(file, code)); } catch (e) { stop(e.message); }
