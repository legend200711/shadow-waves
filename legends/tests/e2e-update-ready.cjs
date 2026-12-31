/**
 * e2e-update-ready.cjs — "Update ready" (ui/update-ready.js): a new version is deployed while LEGENDS is open.
 * The real sw.js, on a server of its own that can deploy a new version (only the version strings differ).
 *
 *   node legends/tests/e2e-update-ready.cjs   (emulators + worker-dev running)
 */
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../..');
let deploy = '2026.01.01-one', fails = 0, n = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); n++; if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) { for (const t = Date.now(); Date.now() - t < ms; await wait(150)) { try { const v = await fn(); if (v) return v; } catch {} } return null; }
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html', file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  let b = fs.readFileSync(file);
  if (p === 'sw.js') b = b.toString().replace(/const CACHE_VERSION = '[^']+'/, `const CACHE_VERSION = 'snw-v${deploy}'`);
  if (p === 'snw-config.js') b = b.toString().replace(/SHADOW_WAVE_VERSION = '[^']+'/, `SHADOW_WAVE_VERSION = '${deploy}'`);
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' }); res.end(b);
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.APP_URL = `http://127.0.0.1:${server.address().port}/`;
  const H = require('./harness.cjs');
  await H.resetEmulators();
  const browser = await H.launch(), { page } = await H.newUser(browser, { name: 'nova', viewport: { width: 360, height: 740 } });
  await page.addInitScript(() => sessionStorage.setItem('legends.push', '1')); // the service worker, in an emulator run
  await H.register(page, { name: 'Nova Prime', username: 'novaprime', email: 'nova@test.dev' });
  const strip = () => page.$('[data-update-ready]'), go = p => page.evaluate(x => { location.hash = x; }, p);
  const shell = v => page.evaluate(x => caches.keys().then(k => k.includes(`snw-shell-snw-v${x}`) && k.filter(y => y.startsWith('snw-shell-')).length === 1), v);
  const release = async v => { deploy = v; await page.evaluate(() => navigator.serviceWorker.getRegistration('/').then(r => r.update())); return until(() => shell(v), 20000); };
  const running = () => page.evaluate(async () => (await import('/snw-config.js')).SHADOW_WAVE_VERSION);

  ok(await until(() => shell('2026.01.01-one'), 25000), 'the first version is installed'); await wait(1500);
  ok(!await strip(), 'up to date: nothing is offered');

  await page.evaluate(() => { window.__same = true; });
  await go('/create'); await wait(500);
  ok(await release('2026.01.02-two'), 'a new version arrives while the app is open'); await wait(800);
  ok(!await strip() && await page.evaluate(() => window.__same === true), 'nothing is offered while a post is being made, and nothing refreshes by itself');
  await go('/go-live'); await wait(800); ok(!await strip(), 'nor on the way to a live');
  await go('/settings');
  ok(await until(strip, 5000), 'on Settings: "Update ready"');
  ok(/Update ready/.test(await page.innerText('[data-update-ready]')) && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'in words, and it fits a small phone');
  await go('/home'); await wait(700); ok(await page.isVisible('[data-update-now]'), 'on Home too');
  fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
  await page.screenshot({ path: path.join(__dirname, 'output/update-ready.png') });

  // A replay on its way up is left alone.
  await page.evaluate(() => { document.querySelector('[data-replay-saving]')?.setAttribute('data-was', '1'); const b = document.createElement('button'); b.dataset.replaySaving = '1'; b.id = 'fakeSaving'; document.body.append(b); document.dispatchEvent(new Event('visibilitychange')); });
  ok(await until(async () => !await strip(), 4000), 'not while a replay is being saved');
  await page.evaluate(() => { document.getElementById('fakeSaving').remove(); document.dispatchEvent(new Event('visibilitychange')); });
  ok(await until(strip, 4000), 'and back once it is saved');

  await go('/settings'); await wait(400);
  await page.click('[data-update-now]');
  ok(await until(async () => await page.evaluate(() => !window.__same) && await running() === '2026.01.02-two', 20000), 'a tap refreshes: the new version runs');
  ok(await until(() => page.evaluate(() => location.hash === '#/settings' && !!document.querySelector('[data-report-problem]'))), 'on the same page, still signed in');
  await wait(4500); ok(!await strip(), 'nothing more is offered');

  ok(await release('2026.01.03-three') && await until(strip, 5000), 'the next version is offered as well');
  await page.click('[data-update-ready] [aria-label="Later"]');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await wait(600);
  ok(!await strip(), '"Later" puts it away until the app is opened again');
  const errs = page.errors.filter(e => !/favicon|ERR_|net::|Failed to load resource|WebSocket/i.test(e));
  ok(!errs.length, `no page errors (${errs.slice(0, 3).join(' | ')})`);
  await browser.close(); server.close();
  console.log(`\nUpdate ready: ${n - fails} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
