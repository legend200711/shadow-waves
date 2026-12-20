const H = require('./harness.cjs');
(async () => {
  await H.resetEmulators();
  const b = await H.launch();
  const { page } = await H.newUser(b, { name: 'A' });
  await H.register(page, { name: 'Nova Prime', username: 'nova', email: 'nova@test.dev' });
  const uid = await H.uidOf(page);
  console.log('uid', uid, await H.adminGet(`users/${uid}`), await H.adminGet(`usernames/nova`), await H.adminGet(`users/${uid}/private/account`));
  await page.screenshot({ path: process.env.SHOT || '/tmp/claude-0/s/078060505690/scratchpad/home.png' });
  console.log('errors', page.errors);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
