/**
 * e2e-play-policy.cjs — what Google Play asks of LEGENDS: no coin sales inside the Android app (and the
 * website unchanged), the policy pages, and asking for one's account to be deleted.
 */
const H = require('./harness.cjs');
const path = require('path'), fs = require('fs');
const OUT = path.join(__dirname, 'output'), ROOT = path.join(__dirname, '../..');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 12000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await wait(250); } return null; }
const text = p => p.evaluate(() => document.body.innerText);
const PAGES = ['privacy.html', 'terms.html', 'child-safety.html', 'delete-account.html'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await H.resetEmulators();
  const browser = await H.launch(), viewport = { width: 390, height: 844 };
  const web = await H.newUser(browser, { name: 'web', viewport }), app = await H.newUser(browser, { name: 'app', viewport });
  // Android names the app as the referrer, on the first page only.
  await app.page.addInitScript(() => { try { if (!sessionStorage.getItem('t.opened')) { sessionStorage.setItem('t.opened', '1'); Object.defineProperty(document, 'referrer', { value: 'android-app://online.waveshadownexussocial.legends/' }); } } catch {} });
  await H.register(web.page, { name: 'Wendy Web', username: 'wendyweb', email: 'wendy@test.dev' });
  await H.register(app.page, { name: 'Andy App', username: 'andyapp', email: 'andy@test.dev' });
  for (const x of [web, app]) { x.uid = await H.uidOf(x.page); await H.adminSet(`wallets/${x.uid}`, { uid: x.uid, shadowCoins: 5 }); }
  await app.page.reload(); // the referrer is gone now: it has to be remembered

  const panel = async (x, other) => {
    await x.page.evaluate(async t => { (await import('/legends/js/ui/gifts-ui.js')).openGiftPanel(t, { type: 'profile', id: t.uid }); }, { uid: other.uid, name: 'Them' });
    await x.page.waitForSelector('.gift-item'); await wait(600);
    await x.page.click('[data-gift="wolf"]'); await x.page.click('[data-send-gift]'); await wait(300);
    return x.page.evaluate(() => { const s = document.querySelector('[data-send-gift]').closest('.sheet'); return { buy: !!s.querySelector('[data-get-coins]'), text: s.innerText }; });
  };
  const w = await panel(web, app), a = await panel(app, web);
  ok(w.buy && /get more to send this gift/.test(w.text), 'website: coins are on sale as before');
  ok(!a.buy && /Not enough Shadow Coins for this gift/.test(a.text) && !/get coins|get more|paypal|\$|website/i.test(a.text), 'Android app: no coins on sale, and no word on where to buy them');
  ok([w, a].every(x => /Gifting coming soon/.test(x.text) && /may change/.test(x.text)), 'the gift panel says gifting is coming soon and may change');
  await app.page.screenshot({ path: `${OUT}/play-gift-panel.png` });
  for (const [x, sells] of [[web, true], [app, false]]) {
    await x.page.reload(); await H.go(x.page, '/insights?tab=gifts'); await x.page.waitForSelector('.wallet-row');
    ok(!!(await x.page.$('[data-get-coins]')) === sells && /Wallet balance/i.test(await text(x.page)), `${sells ? 'website: the wallet sells coins' : 'Android app: the wallet shows the balance and sells nothing'}`);
  }
  await app.page.evaluate(async () => { (await import('/legends/js/ui/gifts-ui.js')).buyCoinsSheet(); }); await wait(500);
  ok(!/Pay with PayPal/.test(await text(app.page)), 'Android app: the PayPal sheet can\'t be opened');
  await web.page.click('[data-get-coins]');
  ok(await until(async () => /Pay with PayPal/.test(await text(web.page))), 'website: the PayPal sheet opens as before');
  ok(await web.page.evaluate(() => [...document.querySelectorAll('.sheet')].some(s => /Pay with PayPal/.test(s.innerText) && s.querySelector('[data-gifting-soon]'))), 'website: the PayPal sheet says gifting is coming soon');
  await app.page.goto(new URL('/terms.html', app.page.url()).href); await app.page.click('header a'); await app.page.waitForSelector('#nav .nav-btn, .nav .nav-btn');
  await H.go(app.page, '/insights?tab=gifts'); await app.page.waitForSelector('.wallet-row');
  ok(!(await app.page.$('[data-get-coins]')), 'Android app: still nothing on sale after visiting another page');

  // The pages.
  const P = (await H.newUser(browser, { name: 'visitor', viewport: { width: 320, height: 640 } })).page, base = new URL(web.page.url()).origin;
  for (const f of PAGES) {
    const r = await P.goto(`${base}/${f}`);
    const s = await P.evaluate(() => ({ h1: document.querySelector('h1')?.innerText, wide: document.documentElement.scrollWidth > innerWidth, links: [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')) }));
    ok(!/\[[A-Z][A-Z ]+\]/.test(await text(P)) && !/\b13\b/.test(await text(P)), `${f}: no blanks, and no other age than 18`);
    const dead = s.links.filter(l => !/^(mailto:|\.\/)/.test(l) && !fs.existsSync(path.join(ROOT, l)));
    ok(r.ok() && s.h1 && !s.wide && !dead.length, `${f}: opens signed out, fits a small phone, its links work${dead.length ? ` (${dead})` : ''}`);
  }
  await P.screenshot({ path: `${OUT}/play-delete-page.png`, fullPage: true });
  await P.goto(`${base}/privacy.html`); await P.screenshot({ path: `${OUT}/play-privacy.png` });
  for (const mode of ['login', 'register']) {
    await P.goto(H.appUrl(`/auth/${mode}`)); await P.waitForSelector('.auth-card'); await wait(500);
    const l = await P.$$eval('.auth-card a', x => x.map(y => y.getAttribute('href')));
    if (mode === 'register') ok(/I am 18 or older/.test(await text(P)), 'sign-up is for 18 or older');
    ok(['privacy.html', 'terms.html'].every(f => l.includes(f)), `${mode === 'login' ? 'sign-in' : 'sign-up'} links to the Terms and the Privacy Policy`);
  }
  await P.screenshot({ path: `${OUT}/play-signup.png`, fullPage: true });

  // Deletion from the web page, signed out: sign in, and the request is there.
  await P.goto(`${base}/delete-account.html`); await P.click('.go'); await P.waitForSelector('#loginEmail');
  await P.fill('#loginEmail', 'wendy@test.dev'); await P.fill('#loginPassword', 'Legend123!'); await P.click('button[type=submit]');
  ok(await until(() => P.$('[data-delete-send]'), 20000), 'the web page leads through signing in to the request');
  // In the app.
  const A = app.page; await H.go(A, '/settings'); await A.getByText('Delete account', { exact: true }).click(); await A.waitForSelector('[data-delete-send]');
  await wait(500); await A.screenshot({ path: `${OUT}/play-delete.png`, fullPage: true });
  ok(await A.isDisabled('[data-delete-send]'), 'nothing is sent before DELETE is typed');
  await A.fill('#delWord', 'delete'); await A.click('[data-delete-send]'); await A.waitForSelector('[data-delete-done]');
  const reqs = (await H.adminList('reports')).map(r => r.data || r).filter(r => r.type === 'account_deletion');
  ok(reqs.length === 1 && reqs[0].reporterUid === app.uid && reqs[0].targetUid === app.uid && reqs[0].status === 'open', 'one request arrives, from the account itself');
  await H.adminPatch(`users/${web.uid}`, { moderation: { status: 'suspended', reason: 'Test', until: Date.now() + 864e5 } });
  await web.page.reload(); await until(() => /restricted/.test(web.page.url())); await H.go(web.page, '/delete-account');
  ok(await until(() => web.page.$('#delWord')), 'a suspended Legend can ask for it too');
  await web.page.fill('#delWord', 'DELETE'); await web.page.click('[data-delete-send]');
  ok(await until(() => web.page.$('[data-delete-done]')), '… and the database takes it');

  ok(await P.evaluate(async () => (await import('/legends/js/services/reports.js')).REPORT_REASONS.includes('Child sexual exploitation')) && /Child sexual exploitation/.test(fs.readFileSync(path.join(ROOT, 'child-safety.html'), 'utf8')), 'the Report menu has the reason the child safety page names');
  // The Control Center.
  const own = await H.newUser(browser, { name: 'owner', viewport: { width: 1280, height: 900 } });
  await H.registerWithUid(own.page, 'roEBXk6T5UYYo3P97Qy48Hg1LEC3', { name: 'Olga Owner', username: 'olgaowner', email: 'olga@test.dev' });
  await H.go(own.page, '/admin/moderation?type=account_deletion');
  await own.page.getByText('Enter the Control Center').click();
  const row = await until(() => own.page.$('tr:has-text("Account deletion request")'), 20000);
  ok(row, 'the Control Center lists the requests');
  if (row) { await row.click(); await own.page.waitForSelector('#report-deletion, [data-panel="report-deletion"]', { timeout: 8000 }).catch(() => {}); await wait(500);
    const t = await text(own.page); ok(/What to do/i.test(t) && /within 30 days/.test(t) && !/somebody else sent/.test(t), '… and says what to do'); await own.page.screenshot({ path: `${OUT}/play-admin.png` }); 
    await own.page.getByText('Mark resolved').click(); await own.page.waitForSelector('.sheet textarea'); const before = (await H.adminList(`notifications/${web.uid}/items`)).length;
    await own.page.locator('.sheet button', { hasText: 'Resolve' }).last().click();
    ok(await until(async () => (await H.adminList('reports')).some(r => r.type === 'account_deletion' && r.status === 'resolved')) && (await H.adminList(`notifications/${web.uid}/items`)).length === before, '… it can be marked as resolved, and nothing is written for the deleted account'); }
  ok(!web.errors?.length && !app.errors?.length, `no errors on the screens ${JSON.stringify([web.errors, app.errors].flat().filter(Boolean).slice(0, 2))}`);
  await browser.close();
  console.log(`\n${fails ? `${fails} failed` : 'all passed'}`); process.exit(fails ? 1 : 0);
})().catch(e => { console.log(`FAIL the suite stopped: ${e.stack}`); process.exit(1); });
