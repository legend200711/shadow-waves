/**
 * sw-update.cjs — a deploy reaches devices that already have the service worker.
 *
 * GitHub Pages serves every file with `Cache-Control: max-age=600`. A device that opened the site
 * shortly before a deploy still holds those files in its HTTP cache when the new sw.js installs.
 * The new worker must cache the NEW files, not the old copies from the HTTP cache: same-origin
 * files outside legends/ (snw-config.js, firebase-config-wave.js, ...) are served cache-first, so
 * an old copy cached under the new version would stay until the version after it.
 *
 * Runs the repository's real sw.js on a local server that answers like GitHub Pages
 * (max-age=600). Only the version strings differ between the "old" and the "new" deploy:
 *   - sw.js            CACHE_VERSION     snw-vTEST-A → snw-vTEST-B
 *   - snw-config.js    pre-cached on install (SHELL_FILES)
 *   - realm.css        not pre-cached: cached the first time a page asks for it
 * Needs only Playwright (Chromium). No emulators.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(200); } return null; }

let deploy = 'A';
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp' };
function body(p) {
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return null;
  let b = fs.readFileSync(file);
  if (p === 'sw.js') b = Buffer.from(b.toString().replace(/const CACHE_VERSION = '[^']+'/, `const CACHE_VERSION = 'snw-vTEST-${deploy}'`));
  if (p === 'snw-config.js') b = Buffer.from(b.toString().replace(/SHADOW_WAVE_VERSION = '[^']+'/, `SHADOW_WAVE_VERSION = 'deploy-${deploy}'`));
  if (p === 'realm.css') b = Buffer.from(`/* deploy-${deploy} */\n` + b.toString());
  return b;
}
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  const b = body(p);
  if (!b) { res.writeHead(404, { 'Cache-Control': 'max-age=600' }); return res.end('not found'); }
  // Like GitHub Pages: every file may be reused from the HTTP cache for 10 minutes.
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
  res.end(b);
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // gstatic (the Firebase SDK files sw.js pre-caches) is made unreachable at the DNS level: a
  // Playwright route would turn off the HTTP cache, which is exactly what this test needs.
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP www.gstatic.com ~NOTFOUND'] });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${origin}/offline.html`);

    // The old deploy: the page loads its files (they land in the HTTP cache), then the worker installs.
    await page.evaluate(async () => { await import('/snw-config.js'); await fetch('/realm.css'); });
    await page.evaluate(() => navigator.serviceWorker.register('/sw.js'));
    const shellA = await until(() => page.evaluate(() => caches.keys().then(k => k.includes('snw-shell-snw-vTEST-A') && navigator.serviceWorker.controller ? 'yes' : null)));
    ok(shellA === 'yes', 'old deploy: worker installed and controls the page');
    const cfgA = await page.evaluate(() => fetch('/snw-config.js').then(r => r.text()));
    ok(cfgA.includes('deploy-A'), 'old deploy: snw-config.js is the old one');
    const cssA = await page.evaluate(() => fetch('/realm.css').then(r => r.text()));
    ok(cssA.includes('deploy-A'), 'old deploy: realm.css is the old one');

    // The new deploy, a few minutes later: the HTTP cache still holds the old files.
    deploy = 'B';
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    const shellB = await until(() => page.evaluate(() => caches.keys().then(k => k.includes('snw-shell-snw-vTEST-B') && !k.includes('snw-shell-snw-vTEST-A') ? 'yes' : null)));
    ok(shellB === 'yes', 'new deploy: the new worker took over and removed the old cache');
    const cached = await page.evaluate(() => caches.open('snw-shell-snw-vTEST-B').then(c => c.match('/snw-config.js')).then(r => r ? r.text() : ''));
    ok(cached.includes('deploy-B'), `new deploy: the pre-cached snw-config.js is the new one (got ${(cached.match(/deploy-[AB]/) || ['none'])[0]})`);
    const cfgB = await page.evaluate(() => fetch('/snw-config.js').then(r => r.text()));
    ok(cfgB.includes('deploy-B'), `new deploy: the page gets the new snw-config.js (got ${(cfgB.match(/deploy-[AB]/) || ['none'])[0]})`);
    const cssB = await page.evaluate(() => fetch('/realm.css').then(r => r.text()));
    ok(cssB.includes('deploy-B'), `new deploy: a file cached on first use (realm.css) is the new one (got ${(cssB.match(/deploy-[AB]/) || ['none'])[0]})`);

    // Offline after the update: the app's start page and the config still open from the cache.
    await ctx.setOffline(true);
    const offline = await page.evaluate(() => Promise.all([fetch('/snw-config.js').then(r => r.text()), fetch('/manifest.json').then(r => r.status)]).catch(e => ['error ' + e.message, 0]));
    ok(offline[0].includes('deploy-B') && offline[1] === 200, 'offline after the update: cached files still served');
    await ctx.setOffline(false);
  } finally {
    await browser.close();
    server.close();
  }
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
