/**
 * cloud-video-keys.cjs — live video through Cloudflare: which app and secret the Worker uses, and what the
 * admin's health page says about them (legends/worker/rtc-api.js). No servers; Cloudflare is stood in for here.
 *
 *   node legends/tests/cloud-video-keys.cjs
 */
const path = require('node:path'), { pathToFileURL } = require('node:url');
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); };

(async () => {
  const { cloudVideoReady: ready, cloudVideoCheck: check, realtimeApp } = await import(pathToFileURL(path.join(__dirname, '../worker/rtc-api.js')).href);
  const asked = [];
  let status = 201;
  globalThis.fetch = async (url, o) => {
    asked.push({ url: String(url), auth: o.headers.Authorization });
    if (status === 'down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(status === 201 ? { sessionId: 'a'.repeat(32) } : { errorCode: 'nope' }), { status });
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
  console.log(`\nCloudflare video keys: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
