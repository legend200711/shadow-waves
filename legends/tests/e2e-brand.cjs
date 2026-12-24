/**
 * e2e-brand.cjs — the LEGENDS logo and install icons, all made from the LEGENDS picture
 * (legends/brand/legends-logo-source.png, by legends/brand/make-icons.py).
 *
 * Files: every icon that manifest.json, index.html and sw.js name exists as a PNG of the size it
 * claims; favicon.ico holds 16, 32 and 48; the in-app logo images exist at their sizes.
 * In Chromium: the manifest parses without errors; Chrome's own install check, which downloads
 * the icons, finds nothing wrong with them; the sign-in screen shows the picture; the top bar
 * (phones and tablets) and the desktop menu show the emblem; the Control Center sign-in card
 * spans the page on desktop with the logo on one line.
 */
const fs = require('fs');
const path = require('path');
const H = require('./harness.cjs');

const ROOT = path.join(__dirname, '..', '..');
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') return null;
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}
function icoSizes(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1) return null;
  return Array.from({ length: b.readUInt16LE(4) }, (_, i) => b[6 + i * 16] || 256).sort((x, y) => x - y);
}
const local = src => path.join(ROOT, src.replace(/^\//, '').replace(/\?.*$/, ''));

(async () => {
  // ── The files ──
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const icons = [...manifest.icons, ...manifest.shortcuts.flatMap(s => s.icons)];
  for (const ic of icons) {
    const f = local(ic.src), size = fs.existsSync(f) ? pngSize(f) : null;
    ok(size && `${size[0]}x${size[1]}` === ic.sizes, `manifest icon ${ic.src} is a ${ic.sizes} PNG (${size ? size.join('x') : 'missing'})`);
  }
  ok(manifest.icons.filter(i => i.purpose === 'maskable').map(i => i.sizes).join() === '192x192,512x512', 'the manifest has maskable icons at 192 and 512');
  ok(manifest.icons.filter(i => i.purpose === 'any').some(i => i.sizes === '512x512'), 'the manifest has a 512 icon for any purpose (splash screen)');
  ok(icons.every(i => /\?v=2$/.test(i.src)), 'every manifest icon URL carries the new version, so installed apps fetch the new picture');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const [what, re] of [['favicon', /<link rel="icon"[^>]*href="([^"]+)"/], ['apple-touch-icon', /<link rel="apple-touch-icon" href="([^"]+)"/], ['og:image', /<meta property="og:image" content="([^"]+)"/]]) {
    const m = html.match(re);
    ok(m && /\?v=2$/.test(m[1]) && fs.existsSync(local(m[1])), `index.html ${what} points at an existing file with the new version (${m && m[1]})`);
  }
  ok(String(icoSizes(path.join(ROOT, 'favicon.ico'))) === '16,32,48', `favicon.ico holds 16, 32 and 48 (${icoSizes(path.join(ROOT, 'favicon.ico'))})`);
  ok(String(pngSize(path.join(ROOT, 'apple-touch-icon.png'))) === '180,180', 'apple-touch-icon.png is 180x180');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const shell = [...sw.match(/const SHELL_FILES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+\.(?:png|ico))'/g)].map(m => m[1]);
  ok(shell.length >= 8 && shell.every(f => fs.existsSync(path.join(ROOT, f))), `every icon sw.js pre-caches exists (${shell.length})`);
  // Any version after the ones in use before the new icons (later changes raise it again).
  const cacheVersion = sw.match(/CACHE_VERSION = '([^']+)'/)?.[1];
  ok(!!cacheVersion && !['snw-v1', 'snw-v2026.09.23', 'snw-v2026.12.20-legends', 'snw-v2026.12.21-legends'].includes(cacheVersion),
    `sw.js has a newer cache version than before the new icons, so returning visitors get them (${cacheVersion})`);
  const src = path.join(ROOT, 'legends/brand/legends-logo-source.png');
  ok(fs.existsSync(src) && pngSize(src)[0] === pngSize(src)[1], `the source picture is in the repository and square (${pngSize(src)})`);

  await H.resetEmulators();
  const browser = await H.launch();

  // ── Sign-in screen, manifest and Chrome's install check ──
  {
    const { ctx, page } = await H.newUser(browser, { name: 'guest' });
    await page.goto(H.appUrl('/auth/login'));
    await page.waitForSelector('#loginEmail');
    await page.waitForFunction(() => document.querySelector('.auth-brand img.logo-art')?.complete, null, { timeout: 10000 });
    const art = await page.evaluate(() => {
      const i = document.querySelector('.auth-brand img.logo-art'), r = i.getBoundingClientRect();
      return { nw: i.naturalWidth, nh: i.naturalHeight, src: i.currentSrc, alt: i.alt, w: r.width, h: r.height, svg: !!document.querySelector('.auth-brand svg') };
    });
    // With srcset, natural size is the chosen file scaled to the sizes value (176): it loaded and decoded.
    ok(art.nw === 176 && art.nh === 176 && /legends\/brand\/logo-(256|512)\.webp$/.test(art.src), `the sign-in screen loads the picture (${art.src.split('/').pop()})`);
    ok(art.w >= 108 && art.w <= 176 && Math.abs(art.w - art.h) < 1, `it shows square, ${Math.round(art.w)} px across`);
    ok(art.alt === 'LEGENDS' && !art.svg, 'it is labelled LEGENDS for screen readers, and the old drawn crest is gone');
    const files = await page.evaluate(async () => {
      const urls = ['legends/brand/logo-256.webp', 'legends/brand/logo-512.webp', 'legends/brand/emblem-64.webp', 'legends/brand/emblem-128.webp'];
      return Promise.all(urls.map(u => new Promise(res => { const i = new Image(); i.onload = () => res([u, i.naturalWidth, i.naturalHeight]); i.onerror = () => res([u, 0, 0]); i.src = u; })));
    });
    for (const [u, w, h] of files) {
      const want = Number(u.match(/-(\d+)\.webp$/)[1]);
      ok(w === want && h === want, `${u} decodes at ${want}x${want} (${w}x${h})`);
    }
    const fetched = await page.evaluate(async urls => Promise.all(urls.map(async u => { const r = await fetch(u, { cache: 'no-store' }); return [u, r.status, r.headers.get('content-type')]; })), [...new Set(icons.map(i => i.src))]);
    ok(fetched.every(([, s, t]) => s === 200 && /image\/png/.test(t)), `the server returns every manifest icon as a PNG (${fetched.length})`);
    const cdp = await ctx.newCDPSession(page);
    const man = await cdp.send('Page.getAppManifest');
    ok(man.url.endsWith('/manifest.json') && man.errors.length === 0, `Chrome parses the manifest without errors (${man.errors.map(e => e.message).join('; ') || 'none'})`);
    let inst = null;
    for (let i = 0; i < 10 && !inst; i++) {
      const r = await cdp.send('Page.getInstallabilityErrors').catch(e => ({ error: e.message }));
      if (r.installabilityErrors) inst = r.installabilityErrors; else await page.waitForTimeout(500);
    }
    const iconErrors = (inst || []).filter(e => /icon/i.test(e.errorId));
    ok(inst && iconErrors.length === 0, `Chrome's install check finds no icon problem (${inst ? (inst.map(e => e.errorId).join(', ') || 'no problems at all') : 'not run'})`);
    await ctx.close();
  }

  // ── Top bar on a phone and the desktop menu ──
  const mark = sel => `(() => { const i = document.querySelector('${sel}'); if (!i) return null; const r = i.getBoundingClientRect(), s = getComputedStyle(i.closest('.logo'));
    return { loaded: i.complete && i.naturalWidth > 0, src: i.currentSrc.split('/').pop(), w: Math.round(r.width), h: Math.round(r.height), shown: r.width > 0 && s.visibility !== 'hidden' && s.display !== 'none', word: i.parentElement.querySelector('.logo-word')?.textContent || null }; })()`;
  {
    const { ctx, page } = await H.newUser(browser, { name: 'phone' });
    const n = Date.now() % 100000;
    await H.register(page, { name: 'Brand Phone', username: `brandp${n}`, email: `brandp${n}@legends.test` });
    await H.go(page, '#/settings');
    await page.waitForFunction(() => { const i = document.querySelector('.topbar .logo-mark'); return i?.complete && i.getBoundingClientRect().width > 0; }, null, { timeout: 10000 }).catch(() => {});
    const top = await page.evaluate(mark('.topbar .logo-mark'));
    ok(top && top.loaded && top.shown && top.w === 30 && top.h === 30, `phone top bar shows the emblem, 30x30 (${JSON.stringify(top)})`);
    ok(top && top.word === 'LEGENDS', 'beside the LEGENDS wordmark');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(300);
    const narrow = await page.evaluate(() => {
      const bar = document.querySelector('.topbar'), i = bar.querySelector('.logo-mark').getBoundingClientRect();
      const kids = [...bar.children].filter(e => e.getBoundingClientRect().width > 0 && !e.classList.contains('spacer')).map(e => e.getBoundingClientRect());
      return { w: Math.round(i.width), overflow: bar.scrollWidth > bar.clientWidth, overlap: kids.some((k, n) => n && k.left < kids[n - 1].right - 0.5) };
    });
    ok(narrow.w === 26 && !narrow.overflow && !narrow.overlap, `on a 320 px phone the emblem keeps the old crest's 26 px and the top bar still fits (${JSON.stringify(narrow)})`);
    await ctx.close();
  }
  {
    const { ctx, page } = await H.newUser(browser, { name: 'desk', viewport: { width: 1280, height: 800 } });
    const n = Date.now() % 100000;
    await H.register(page, { name: 'Brand Desk', username: `brandd${n}`, email: `brandd${n}@legends.test` });
    await H.go(page, '#/settings');
    await page.waitForFunction(() => { const i = document.querySelector('.nav .nav-logo .logo-mark'); return i?.complete && i.getBoundingClientRect().width > 0; }, null, { timeout: 10000 });
    const nav = await page.evaluate(mark('.nav .nav-logo .logo-mark'));
    ok(nav && nav.loaded && nav.shown && nav.w === 44 && nav.word === null, `desktop menu shows the emblem alone, 44x44 (${JSON.stringify(nav)})`);
    ok(!!nav && ['emblem-64.webp', 'emblem-128.webp'].includes(nav.src), `it picks an emblem size from the srcset (${nav && nav.src})`);
    const top = await page.evaluate(mark('.topbar .logo-mark'));
    ok(top && !top.shown, 'the top bar logo stays hidden on desktop, as before');
    await ctx.close();
  }

  // ── A tab opened before the new logo: its icons module has no logoArt ──
  {
    const { ctx, page } = await H.newUser(browser, { name: 'oldtab' });
    const current = fs.readFileSync(path.join(ROOT, 'legends/js/ui/icons.js'), 'utf8');
    const old = current.replace(/\nexport function logoArt[\s\S]*?\n}\n/, '\n');
    ok(old !== current && !/logoArt\(/.test(old.replace(/Icons\.logoArt/g, '')), 'the stand-in for the old icons module has no logoArt');
    await ctx.route('**/legends/js/ui/icons.js', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: old }));
    await page.goto(H.appUrl('/auth/login'));
    await page.waitForSelector('#loginEmail', { timeout: 15000 });
    await page.evaluate(() => { window.__sameTab = 1; }); // gone if the router reloads the page
    const login = await page.evaluate(() => ({ art: !!document.querySelector('.auth-brand .logo-art'), logo: document.querySelector('.auth-brand .logo .logo-word')?.textContent || null }));
    ok(!login.art && login.logo === 'LEGENDS', `with it, the sign-in screen still loads and shows the older logo (${JSON.stringify(login)})`);
    const email = `oldtab${Date.now() % 100000}@legends.test`;
    await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
    await page.fill('#loginEmail', email);
    await page.fill('#loginPassword', 'Legend123!');
    await page.click('button[type=submit]');
    await page.waitForSelector('#obName', { timeout: 20000 });
    const onb = await page.evaluate(() => ({ art: !!document.querySelector('.auth-brand .logo-art'), logo: !!document.querySelector('.auth-brand .logo'), sameTab: window.__sameTab === 1 }));
    ok(!onb.art && onb.logo && onb.sameTab, `and so does the claim-your-name screen, loaded after it, without a reload (${JSON.stringify(onb)})`);
    ok(page.errors.filter(e => !/favicon|Failed to load resource/.test(e)).length === 0, `no errors in that tab (${page.errors.slice(0, 2).join(' | ') || 'none'})`);
    await ctx.close();
  }

  // ── Control Center sign-in, desktop ──
  {
    const { ctx, page } = await H.newUser(browser, { name: 'owner', viewport: { width: 1280, height: 800 } });
    const n = Date.now() % 100000;
    await H.registerWithUid(page, 'roEBXk6T5UYYo3P97Qy48Hg1LEC3', { name: 'Owner', username: `brando${n}`, email: `brando${n}@legends.test` });
    await H.go(page, '#/admin');
    await page.waitForSelector('[data-admin-gate] .adm-card', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.adm-gate-brand .logo-mark')?.complete, null, { timeout: 10000 });
    const gate = await page.evaluate(() => {
      const c = document.querySelector('[data-admin-gate] .adm-card').getBoundingClientRect(), k = document.querySelector('.adm-gate-kicker').getBoundingClientRect();
      const i = document.querySelector('.adm-gate-brand .logo-mark');
      return { w: Math.round(c.width), centre: Math.round(c.x + c.width / 2), kickerH: Math.round(k.height), kickerRight: Math.round(k.right), cardRight: Math.round(c.right), loaded: i.naturalWidth > 0 };
    });
    ok(gate.w === 440 && Math.abs(gate.centre - 640) <= 2, `the Control Center sign-in card is 440 px and centred on desktop (${gate.w} px, centre ${gate.centre})`);
    ok(gate.loaded && gate.kickerH < 20 && gate.kickerRight < gate.cardRight, `its logo loads and "Control Center" fits on one line inside the card (${gate.kickerH} px high)`);
    fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, 'output', 'brand-admin-gate.png') });
    await ctx.close();
  }

  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
