/**
 * cloud-video-keys.cjs — live video through Cloudflare: which app and secret the Worker uses, and what the
 * admin's health page says about them; the same for the relay (TURN) (legends/worker/rtc-api.js); and how the data a
 * live sends is counted and limited (legends/shared/live-video.js). No servers; Cloudflare is stood in for here.
 *
 *   node legends/tests/cloud-video-keys.cjs
 */
const path = require('node:path'), { pathToFileURL } = require('node:url');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); };

(async () => {
  const { cloudVideoReady: ready, cloudVideoCheck: check, realtimeApp, relayReady, relayServers, relayCheck } = await import(pathToFileURL(path.join(__dirname, '../worker/rtc-api.js')).href);
  const asked = [], relay = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }];
  let status = 201;
  globalThis.fetch = async (url, o) => {
    asked.push({ url: String(url), auth: o.headers.Authorization, body: o.body });
    if (status === 'down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(status === 201 && String(url).includes('/turn/') ? { iceServers: relay } : status === 201 ? { sessionId: 'a'.repeat(32) } : { errorCode: 'nope' }), { status });
  };
  console.warn = () => {};
  const said = env => check(env).then(d => `ok: ${d}`, e => `bad: ${e.message}`);
  const S = { REALTIME_APP_SECRET: 'shh-secret' }, own = 'b'.repeat(32);

  ok(!ready({}) && !ready({ REALTIME_APP_SECRET: '  ' }) && !ready({ REALTIME_APP_ID: own }), 'without the secret it stays off');
  ok(ready(S), 'the secret is all it needs');
  ok(await said({}) === 'ok: REALTIME_APP_SECRET not found' && !asked.length, 'health: says that the secret is missing, without asking Cloudflare');

  const builtIn = realtimeApp(S);
  ok(/^[0-9a-f]{32}$/.test(builtIn), 'the App ID is built in');
  ok(realtimeApp({ ...S, REALTIME_APP_ID: ` ${own}\n` }) === own, 'one on the Worker goes first');
  ok(realtimeApp({ ...S, REALTIME_APP_ID: 'Legends' }) === builtIn, "unless it isn't an App ID");

  ok(await said({ REALTIME_APP_SECRET: ' shh-secret\n' }) === 'ok: secret works', 'health: the secret works');
  ok(asked[0].url === `https://rtc.live.cloudflare.com/v1/apps/${builtIn}/sessions/new` && asked[0].auth === 'Bearer shh-secret', 'it is sent to that app only, without the spaces pasted around it');
  status = 401; ok(await said(S) === "bad: Cloudflare doesn't accept the secret (401)", 'health: a wrong secret is said to be wrong');
  status = 404; ok(await said(S) === `bad: Cloudflare doesn't find the app ${builtIn.slice(0, 8)}… with this secret (404)`, 'health: an app that is gone is named');
  status = 500; ok(await said(S) === "bad: Cloudflare's video service didn't answer (500)", 'health: trouble at Cloudflare is told apart from it');
  status = 'down'; const down = await said(S);
  ok(down === "bad: Cloudflare's video service didn't answer", 'also when there is no answer at all');
  ok(!down.includes('shh'), 'and the secret is never shown');

  const T = { TURN_KEY_API_TOKEN: ' shh-token\n' }, rel = env => relayCheck(env).then(d => `ok: ${d}`, e => `bad: ${e.message}`);
  status = 201; asked.length = 0;
  ok(!relayReady({}) && !relayReady({ TURN_KEY_ID: own }) && relayReady(T), 'the relay needs its token only');
  ok(await rel({}) === 'ok: TURN_KEY_API_TOKEN not found (STUN only)' && !asked.length, 'health: says that the token is missing');
  ok(JSON.stringify(await relayServers(T)) === JSON.stringify(relay) && /^https:\/\/rtc\.live\.cloudflare\.com\/v1\/turn\/keys\/[0-9a-f]{32}\/credentials\/generate-ice-servers$/.test(asked[0].url) && asked[0].auth === 'Bearer shh-token' && asked[0].body === '{"ttl":86400}', 'phones get a login for a day, with the built-in ID');
  await relayServers({ ...T, TURN_KEY_ID: own }); await relayServers({ ...T, TURN_KEY_ID: 'Legends TURN' });
  ok(asked[1].url.includes(own) && asked[2].url === asked[0].url, 'an ID on the Worker goes first, unless it isn\'t one');
  ok(await rel(T) === 'ok: token works' && asked[3].body === '{"ttl":60}', 'health: the token works');
  status = 401; ok(await rel(T) === "bad: Cloudflare doesn't accept the token (401)", 'health: a wrong token is said to be wrong');
  status = 500; ok(await rel(T) === "bad: Cloudflare's relay didn't answer (500)", 'health: trouble at Cloudflare is told apart from it');

  const V = await import(pathToFileURL(path.join(__dirname, '../shared/live-video.js')).href), at = Date.now(), month = V.monthOf(at);
  const may = (cfg, began) => V.cloudAllowed({ mode: 'on', ...cfg }, 'ana', began), capped = { month, at }, stopped = capped;
  const how = (cfg, began) => V.cloudMode({ mode: 'on', ...cfg }, 'ana', began);
  ok(how({ capped }, at + 1) === 'saver' && how({ capped }) === 'saver' && how({ capped }, at - 1) === 'full' && how({ capped, stopped }, at + 1) === 'off' && how({ capped: { month, at: at - 9 }, stopped }, at - 5) === 'saver', 'first limit: new lives in saver mode, which they keep when the second is reached');
  ok(V.viewersOf({ cf: { s: 'x' } }) === 50 && V.viewersOf({ cf: { s: 'x', l: 1 } }) === 12, 'fifty viewers, or twelve in saver mode');
  ok(may({}) && may({ limitGB: 5 }, at) && !may({ mode: 'off' }) && may({ mode: 'test', hosts: ['ana'] }) && !may({ mode: 'test', hosts: ['ben'] }), 'below the monthly limit the switch alone decides');
  ok(!may({ stopped }, at + 1) && !may({ stopped }) && !may({ stopped, mode: 'test', hosts: ['ana'] }, at + 1), 'second limit reached: not for a new live, or one whose start isn\'t known');
  ok(may({ stopped }, at - 1) && may({ stopped }, new Date(at - 1).toISOString()) && may({ stopped }, { toMillis: () => at - 1 }) && !may({ stopped, mode: 'off' }, at - 1), 'a live that was running already carries on, unless it is switched off');
  ok(how({ capped: { month: '2020-01', at: 1 }, stopped: { month: '2020-01', at: 1 } }, at) === 'full', 'the next month starts afresh');

  const cam = { publish: true, w: 1, cf: { s: 's1', v: 'v', a: 'a' } }, view = { publish: false, w: 1 }, old = { publish: false };
  const bits = (o, stage, saver) => Math.round(V.cloudBitrate(new Map(Object.entries(o)), u => stage.includes(u), saver) / 1100);
  const views = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i}`, { ...view, ts: i }]));
  ok(bits({ ana: cam }, ['ana']) === 0 && bits({ ana: cam, ...views(10) }, ['ana']) === 6400, `nobody watching: nothing; ten viewers, one camera: 640 kbit/s each (${bits({ ana: cam, ...views(10) }, ['ana'])})`);
  ok(bits({ ana: cam, ben: cam, ...views(10) }, ['ana', 'ben']) === 22 * 640, 'two on stage also see each other');
  ok(bits({ ana: cam, ben: cam, cat: cam, ...views(10) }, ['ana', 'ben', 'cat']) === 36 * 290, 'three cameras: smaller pictures');
  ok(bits({ ana: { ...cam, cam: false }, ...views(2) }, ['ana']) === 80 && bits({ ana: { ...cam, mic: false }, v: { ...view, lq: true } }, ['ana']) === 150, 'camera off: sound only; lighter video counts as such');
  ok(bits({ ana: cam, ...views(60) }, ['ana']) === 50 * 640, 'never more than the 50 viewers Cloudflare serves');
  ok(bits({ ana: cam, ...views(60) }, ['ana'], true) === 12 * 190 && bits({ ana: cam, ben: cam, cat: cam, ...views(12) }, ['ana', 'ben', 'cat'], true) === 42 * 190, 'saver mode: twelve viewers and the light picture');
  ok(bits({ ana: cam, old, eve: cam }, ['ana']) === 640 && bits({ ana: { publish: true }, ...views(5) }, ['ana']) === 0, 'phone to phone isn\'t counted, nor a camera of somebody who isn\'t on stage');
  console.log(`\nCloudflare video keys: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
