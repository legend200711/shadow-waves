/**
 * api-revenue.cjs — creator revenue sharing against the emulators and the local Worker (no browser):
 * the host's own box (80% host / 20% LEGENDS), guest boxes (80% guest / 20% host / 0% LEGENDS), five
 * guests at once, battles, reconnects, duplicates, a live ending mid-gift, exact fractions, refunds and
 * chargebacks, the earnings dashboard, the administrators' totals, and who may read what.
 */
const { adminSet, adminGet, adminList, adminDelete, adminPatch, resetEmulators } = require('./harness.cjs');
const OWNER_UID = 'roEBXk6T5UYYo3P97Qy48Hg1LEC3';
const W = 'http://127.0.0.1:8787', AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const j = x => JSON.stringify(x).slice(0, 400);
const jpost = (u, b, h = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...h }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const post = (p, b) => jpost(W + p, b);
async function signUp(name, uid) {
  const email = `${name}@test.dev`, password = 'Legend123!';
  if (uid) await jpost(`${AUTH}/projects/shadow-nexus-wave/accounts`, { localId: uid, email, password }, { Authorization: 'Bearer owner' });
  const d = (await jpost(`${AUTH}/accounts:${uid ? 'signInWithPassword' : 'signUp'}?key=fake`, { email, password, returnSecureToken: true })).body;
  await adminSet(`users/${d.localId}`, { uid: d.localId, displayName: name, username: name, usernameLower: name, avatar: '', role: 'member', followerCount: 0, giftCoinsReceived: 0 });
  return { uid: d.localId, idToken: d.idToken, name };
}
let n = 0;
/** Sends a gift as the app does: told "busy", it tries again with the same id. */
async function gift(from, to, giftId, context, extra = {}) {
  const b = { idToken: from.idToken, giftId, recipientUid: to.uid, context, clientTxId: `rev-test-${String(++n).padStart(4, '0')}`, ...extra };
  for (let i = 0; ; i++) { const r = await post('/legends/gift', b); if (r.status !== 503 || i === 3) return r; }
}
const earn = u => adminGet(`creatorEarnings/${u.uid}`);
const mine = (u, extra = {}) => post('/legends/earnings', { idToken: u.idToken, ...extra });
/** What a Legend has, exactly: whole coins plus the carried fraction. */
const exact = e => (e ? e.availableCoins * 100 + (e.coinCarry || 0) : 0);

(async () => {
  await resetEmulators();
  const fan = await signUp('fan'), host = await signUp('host'), rival = await signUp('rival');
  const g = []; for (let i = 1; i <= 5; i++) g.push(await signUp(`guest${i}`));
  const everyone = [host, rival, ...g];
  await adminSet(`wallets/${fan.uid}`, { uid: fan.uid, shadowCoins: 100000 });
  // The gifts of the example: 500, 200, 300 and 100 coins, and an awkward price (13).
  for (const [id, coins] of [['g500', 500], ['g200', 200], ['g300', 300], ['g100', 100], ['g13', 13], ['g01', 1]]) await adminSet(`giftCatalog/${id}`, { custom: true, name: id, coins, enabled: true, image: 'https://x.test/a.png' });
  const seats = Object.fromEntries(g.map((x, i) => [x.uid, { name: x.name, slot: i + 1 }]));
  const startedAt = new Date(Date.now() - 60000);
  const openLive = (extra = {}) => adminSet(`liveRooms/${host.uid}`, { hostId: host.uid, hostName: 'host', title: 'Night live', status: 'live', engine: 'livekit', seats, startedAt, giftCount: 0, ...extra });
  await openLive();
  const live = { type: 'live', id: host.uid };

  console.log('— the example: 500 to the host, 200 / 300 / 100 to three guests');
  let r = await gift(fan, host, 'g500', live);
  ok(r.status === 200 && r.body.balance === 99500, `host gift sent (${j(r.body)})`);
  ok((await earn(host)).availableCoins === 400 && (await earn(host)).platformCoins === 100, 'host personal gift: 400 to the host, 100 to LEGENDS');
  for (const [i, id] of [[0, 'g200'], [1, 'g300'], [2, 'g100']]) { r = await gift(fan, g[i], id, live); ok(r.status === 200, `${id} to guest ${i + 1} (${r.status})`); }
  const [H, G1, G2, G3] = await Promise.all([host, g[0], g[1], g[2]].map(earn));
  ok(H.availableCoins === 520 && H.lifetimeCoins === 520, `the host has 520: 400 + 40 + 60 + 20 (${H.availableCoins})`);
  ok(G1.availableCoins === 160 && G2.availableCoins === 240 && G3.availableCoins === 80, `the guests have 160, 240 and 80 (${[G1, G2, G3].map(x => x.availableCoins)})`);
  ok(H.platformCoins === 100 && [G1, G2, G3].every(x => (x.platformCoins || 0) === 0), 'LEGENDS has 100 from the host\'s box and 0 from guest boxes');
  ok(H.availableCoins + G1.availableCoins + G2.availableCoins + G3.availableCoins + H.platformCoins === 1100, 'total distributed: 1,100');
  ok(H.revenue.personalGross === 50000 && H.revenue.personalEarned === 40000 && H.revenue.boxCommission === 12000 && H.revenue.boxGross === 60000, 'the host\'s personal gifts and guest-box commissions are kept apart');

  console.log('— the transaction record');
  const txs = await adminList('giftTransactions');
  const t1 = txs.find(t => t.recipientId === g[0].uid), t0 = txs.find(t => t.recipientId === host.uid);
  ok(t1.senderId === fan.uid && t1.recipientId === g[0].uid && t1.liveId === host.uid && t1.hostId === host.uid && t1.recipientBoxId === `${host.uid}:seat-1` && t1.box === 'guest' && !!t1.createdAt && t1.status === 'completed', 'guest gift: sender, recipient, live, box, host, time, status');
  ok(t1.coinAmount === 200 && t1.creatorCoins === 160 && t1.hostCoins === 40 && t1.platformCoins === 0 && t1.creatorPct === 80 && t1.hostPct === 20 && t1.platformPct === 0, 'guest gift: value 200, guest 160, host 40, LEGENDS 0');
  ok(t0.box === 'host' && t0.recipientBoxId === `${host.uid}:host` && t0.creatorCoins === 400 && t0.hostCoins === 0 && t0.platformCoins === 100, 'host gift: value 500, host 400, LEGENDS 100');

  console.log('— refused or repeated requests');
  const before = exact(await earn(g[3]));
  r = await gift(fan, g[3], 'g100', live, { creatorPct: 100, hostPct: 0, platformPct: 0, price: 1, box: 'host', hostId: rival.uid, coins: 1, split: { recipient: 99999 } });
  ok(r.status === 200 && r.body.coins === 100 && exact(await earn(g[3])) - before === 8000 && !(await earn(rival)), 'percentages, price, box and host sent by the app are ignored');
  const same = 'rev-dup-000001';
  const dup = await Promise.all(Array.from({ length: 6 }, () => gift(fan, g[4], 'g100', live, { clientTxId: same })));
  ok(dup.every(x => x.status === 200) && dup.filter(x => !x.body.duplicate).length === 1 && exact(await earn(g[4])) === 8000, `the same gift sent 6 times at once is paid once (${dup.map(x => x.status)}, ${exact(await earn(g[4]))})`);
  // The app lost its connection after sending and retries: meanwhile the guest left the stage.
  await openLive({ seats: {} });
  r = await gift(fan, g[4], 'g100', live, { clientTxId: same });
  ok(r.status === 200 && r.body.duplicate === true && exact(await earn(g[4])) === 8000, 'a retry after a reconnect is the same gift, even once the guest has left');
  const w0 = (await adminGet(`wallets/${fan.uid}`)).shadowCoins;
  r = await gift(fan, g[4], 'g100', live);
  ok(r.status === 400 && r.body.reason === 'recipient_not_in_live' && (await adminGet(`wallets/${fan.uid}`)).shadowCoins === w0, 'a new gift to someone who isn\'t in the live is refused and costs nothing');
  await openLive();
  r = await gift(fan, rival, 'g100', live);
  ok(r.status === 400, 'a gift to a Legend who has no box in this live is refused');

  console.log('— exact shares of awkward prices');
  const e0 = exact(await earn(g[0])), h0 = exact(await earn(host)), p0 = (await earn(host)).platformCoins * 100 + (await earn(host)).platformCarry;
  for (let i = 0; i < 5; i++) await gift(fan, g[0], 'g01', live);
  await gift(fan, g[0], 'g13', live); await gift(fan, host, 'g13', live);
  const e1 = await earn(g[0]), h1 = await earn(host);
  ok(exact(e1) - e0 === 5 * 80 + 1040 && Number.isInteger(e1.availableCoins), `5 gifts of 1 coin and one of 13: exactly 14.4 coins to the guest (${(exact(e1) - e0) / 100}), and the balance is still whole coins (${e1.availableCoins} + ${e1.coinCarry}/100)`);
  ok(exact(h1) - h0 === 5 * 20 + 260 + 1040, `the host gets exactly 3.6 + 10.4 coins (${(exact(h1) - h0) / 100})`);
  ok(h1.platformCoins * 100 + h1.platformCarry - p0 === 260, 'LEGENDS gets exactly 2.6 coins, from the host\'s own gift');

  console.log('— everyone receiving at once');
  // Three viewers, each giving to different boxes in the same moment.
  const fans = [fan, await signUp('fan2'), await signUp('fan3')]; for (const f of fans.slice(1)) await adminSet(`wallets/${f.uid}`, { uid: f.uid, shadowCoins: 1000 });
  const was = Object.fromEntries(await Promise.all([host, ...g].map(async u => [u.uid, exact(await earn(u))])));
  const five = await Promise.all([...g, host].map((x, i) => gift(fans[i % 3], x, 'g100', live)));
  ok(five.every(x => x.status === 200), `five guests and the host at the same moment: all paid (${five.map(x => x.status)})`);
  const got = await Promise.all([host, ...g].map(async u => exact(await earn(u)) - was[u.uid]));
  ok(got[0] === 8000 + 5 * 2000 && got.slice(1).every(x => x === 8000), `each guest got 80, the host 80 + 5 × 20 (${got.map(x => x / 100)})`);

  console.log('— battles keep the same shares');
  const now = Date.now(), run = { status: 'active', startsAt: now - 1000, endsAt: now + 60000, durationSec: 61 };
  await adminSet('battles/st', { kind: 'stage', room: host.uid, a: host.uid, participants: [host.uid, g[0].uid, g[1].uid], teamOf: { [host.uid]: 't0', [g[0].uid]: 't1', [g[1].uid]: 't2' }, teams: 3, points: { [g[0].uid]: 0, [g[1].uid]: 9 }, scores: { t0: 0, t1: 0, t2: 9 }, ...run });
  const bctx = { type: 'battle', id: host.uid, battleId: 'st' };
  for (const [who, box, a, b, c] of [[g[0], 'guest', 160, 40, 0], [g[1], 'guest', 160, 40, 0], [host, 'host', 160, 0, 40]]) {
    r = await gift(fan, who, 'g200', bctx); const t = await adminGet(`giftTransactions/${r.body.txId}`);
    ok(t?.box === box && t.creatorCoins === a && t.hostCoins === b && t.platformCoins === c && t.hostId === host.uid, `guest battle, ${who.name} (${who === g[1] ? 'winning' : 'not winning'}): ${a} / host ${b} / LEGENDS ${c}`);
  }
  await adminSet(`liveRooms/${rival.uid}`, { hostId: rival.uid, hostName: 'rival', status: 'live', engine: 'livekit', seats: {}, startedAt });
  await adminSet('battles/duel', { a: host.uid, b: rival.uid, participants: [host.uid, rival.uid], scoreA: 0, scoreB: 0, ...run });
  const hb = exact(await earn(host));
  r = await gift(fan, rival, 'g200', { type: 'battle', id: host.uid, battleId: 'duel' });
  let t = await adminGet(`giftTransactions/${r.body.txId}`);
  ok(t?.box === 'host' && t.hostId === rival.uid && t.liveId === rival.uid && t.creatorCoins === 160 && t.platformCoins === 40 && exact(await earn(host)) === hb, 'Host vs Host: the other host is paid as the host of their own live (160 / LEGENDS 40); this host gets nothing');
  r = await gift(fan, g[2], 'g100', live); t = await adminGet(`giftTransactions/${r.body.txId}`);
  ok(t?.box === 'guest' && t.hostCoins === 20, 'a co-host who isn\'t battling is still a guest box');

  console.log('— the live ends while gifts are on their way');
  const wb = (await adminGet(`wallets/${fan.uid}`)).shadowCoins, txb = (await adminList('giftTransactions')).length;
  const race = await Promise.all([gift(fan, g[0], 'g100', live), new Promise(r => setTimeout(r, 25)).then(() => adminPatch(`liveRooms/${host.uid}`, { status: 'ended', isLive: false, seats: {} })), gift(fan, g[1], 'g100', live), gift(fan, host, 'g100', live)]);
  const paid = race.filter(x => x?.status === 200).length, refused = race.filter(x => x?.status === 400).length;
  ok(paid + refused === 3 && wb - (await adminGet(`wallets/${fan.uid}`)).shadowCoins === paid * 100 && (await adminList('giftTransactions')).length - txb === paid, `each gift is either paid in full or refused and free (${paid} paid, ${refused} refused)`);
  r = await gift(fan, host, 'g100', live);
  ok(r.status === 400 && r.body.reason === 'live_not_on', 'after the end: refused');

  console.log('— posts and Legend Files are not boxes');
  r = await gift(fan, host, 'g100', { type: 'profile', id: host.uid }); t = await adminGet(`giftTransactions/${r.body.txId}`);
  ok(t?.box === 'direct' && t.creatorCoins === 90 && t.platformCoins === 10 && t.hostId === null, 'a gift on a Legend File keeps its 90 / 10');

  console.log('— dashboards');
  let d = (await mine(host)).body; const he = await earn(host);
  ok(d.totals.personalEarned === he.revenue.personalEarned && d.totals.boxCommission === he.revenue.boxCommission && d.balance.available === he.availableCoins, 'host dashboard: the totals are the ledger\'s');
  const sumLines = async u => { let s = 0, count = 0, page = (await mine(u)).body; const seen = new Set();
    for (;;) { for (const l of page.lines) { s += l.earned; count++; seen.add(l.id); } if (!page.more) break; page = (await mine(u, { before: page.lines.at(-1).id })).body; } return { s, count, unique: seen.size === count }; };
  for (const u of everyone) { const l = await sumLines(u), e = await earn(u); ok(l.s === exact(e) && l.unique, `${u.name}: ${l.count} ledger lines add up to the balance exactly (${l.s / 100})`); }
  const L = d.lives[0];
  ok(d.lives.length === 1 && L.title === 'Night live' && L.guestGross === L.guestEarned + L.hostCommission && L.personalGross === L.personalEarned + L.personalPlatform, `this live's totals add up (${j(L)})`);
  const one = (await mine(host, { live: L.key })).body;
  ok(one.guests.length === 5 && one.guests.reduce((s, x) => s + x.hostCommission, 0) === L.hostCommission && one.guests.every(x => x.gross === x.earned + x.hostCommission), 'each of the five guests has their own record in the live');
  ok((await mine(g[0], { live: L.key })).status === 404, 'only its host can open a live\'s breakdown');
  d = (await mine(g[0])).body;
  ok(d.totals.guestGross === d.totals.guestEarned + d.totals.guestHostPaid && d.totals.personalGross === 0 && d.lines.every(l => l.platform === 0), 'guest dashboard: received = earned + hosting commission, nothing to LEGENDS');
  ok((await post('/legends/earnings', {})).status === 401, 'the dashboard needs a sign-in');

  console.log('— who can read and write the ledger');
  const as = (u, path, method = 'GET', body) => fetch(`${FS}/${path}`, { method, headers: { Authorization: `Bearer ${u.idToken}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(x => x.status);
  const fields = { fields: { availableCoins: { integerValue: '999999' } } };
  const tg = (await adminList('giftTransactions')).find(x => x.box === 'guest');
  ok(await as(host, `creatorEarnings/${host.uid}`) === 200 && await as(fan, `creatorEarnings/${host.uid}`) === 403, 'earnings are readable by their owner only');
  const denied = await Promise.all([as(host, `creatorEarnings/${host.uid}`, 'PATCH', fields), as(host, `creatorEarnings/${host.uid}/ledger/x`, 'PATCH', fields), as(host, `liveRevenue/${L.key}`, 'PATCH', fields), as(host, `giftReversals/x`, 'PATCH', fields), as(fan, `giftTransactions/${tg.txId}`, 'PATCH', fields), as(fan, `giftTransactions/${tg.txId}`, 'DELETE'), as(fan, `liveRevenue/${L.key}`)]);
  ok(denied.every(x => x === 403), `no app user can write earnings, ledger, lives, reversals or transactions (${denied})`);

  console.log('— administrators');
  const owner = await signUp('owner', OWNER_UID), fin = await signUp('fin'), mod = await signUp('mod');
  await adminSet(`adminRoles/${fin.uid}`, { role: 'finance_admin' }); await adminSet(`adminRoles/${mod.uid}`, { role: 'moderator' });
  const ses = {};
  for (const u of [owner, fin, mod]) ses[u.uid] = (await post('/legends/admin/session', { idToken: u.idToken })).body.session;
  const adm = (u, op, args = {}) => post(`/legends/admin/revenue/${op}`, { idToken: u.idToken, session: ses[u.uid], ...args });
  ok((await adm(mod, 'overview')).status === 403 && (await adm(fan, 'overview')).status >= 401, 'a moderator and an ordinary Legend are refused');
  const all = async () => { const T = { gross: 0, r: 0, h: 0, p: 0 }; for (const x of await adminList('giftTransactions')) if (x.box === 'guest') { T.gross += x.split.gross; T.r += x.split.recipient; T.h += x.split.host; T.p += x.split.platform; } return T; };
  let o = (await adm(fin, 'overview')).body; const T = await all();
  ok(o.balanced && o.guest.gross === T.gross && o.guest.earned === T.r && o.guest.hostCommission === T.h && o.guest.platform === 0 && T.p === 0, `the totals match every transaction, and guest boxes paid LEGENDS 0 (${j(o)})`);
  ok(o.host.gross === o.host.earned + o.host.platform && o.host.platform * 5 === o.host.gross, 'host boxes: LEGENDS has exactly 20%');
  const rows = (await adm(fin, 'transactions', { limit: 200 })).body.rows;
  ok(rows.length === (await adminList('giftTransactions')).length && rows.every(x => x.gross === x.recipient + x.host + x.platform) && rows.filter(x => x.box === 'guest').every(x => x.platform === 0), 'every transaction\'s shares add up to its value');
  ok((await adm(fin, 'lives')).body.rows.length === 2 && (await adm(fin, 'live', { key: L.key })).body.guests.length === 5, 'live-by-live breakdown');

  console.log('— refunds and chargebacks');
  const snap = async () => ({ wallet: (await adminGet(`wallets/${fan.uid}`)).shadowCoins, host: exact(await earn(host)), guest: exact(await earn(g[1])), leg: (await earn(host)).platformCoins * 100 + (await earn(host)).platformCarry });
  await openLive();
  const rg = (await gift(fan, g[1], 'g13', live)).body.txId, rh = (await gift(fan, host, 'g200', live)).body.txId;
  const stored = JSON.stringify(await adminGet(`giftTransactions/${rg}`));
  const s0 = await snap(), args = { id: rg, kind: 'refund', reason: 'Sent by mistake', confirm: 'REVERSE' };
  ok((await adm(mod, 'reverse', args)).status === 403 && (await adm(fin, 'reverse', { ...args, confirm: '' })).status === 400 && (await adm(fin, 'reverse', { ...args, reason: '' })).status === 400, 'a reversal needs the permission, a typed confirmation and a reason');
  const two = await Promise.all([adm(fin, 'reverse', args), adm(owner, 'reverse', args)]); const s1 = await snap();
  ok(two.filter(x => x.status === 200).length === 1 && two.some(x => x.status === 409), `two administrators at once: reversed once (${two.map(x => x.status)})`);
  ok(s1.wallet - s0.wallet === 13 && s0.guest - s1.guest === 1040 && s0.host - s1.host === 260 && s1.leg === s0.leg, 'refund of a guest gift: 13 back to the sender, 10.4 from the guest, 2.6 from the host, 0 from LEGENDS');
  ok(JSON.stringify(await adminGet(`giftTransactions/${rg}`)) === stored && (await adminGet(`giftReversals/${rg}`)).kind === 'refund', 'the original transaction is unchanged; the refund is its own record');
  ok((await adm(owner, 'reverse', args)).body.error === 'already_reversed', 'it can\'t be reversed again');
  r = await adm(fin, 'reverse', { id: rh, kind: 'chargeback', reason: 'Card payment disputed', confirm: 'REVERSE' }); const s2 = await snap();
  ok(r.status === 200 && s2.wallet === s1.wallet && s1.host - s2.host === 16000 && s1.leg - s2.leg === 4000, 'chargeback of a host gift: 160 from the host, 40 from LEGENDS, no coins back to the sender');
  await adminSet('giftTransactions/old1', { txId: 'old1', senderId: fan.uid, recipientId: host.uid, coinAmount: 25, creatorCoins: 22, platformCoins: 3, status: 'completed', contentType: 'live', createdAt: new Date(Date.now() - 9e8) });
  const rev0 = JSON.stringify((await earn(host)).revenue);
  r = await adm(fin, 'reverse', { id: 'old1', kind: 'refund', reason: 'Old gift', confirm: 'REVERSE' }); const s3 = await snap();
  ok(r.status === 200 && s2.host - s3.host === 2200 && s3.wallet - s2.wallet === 25 && JSON.stringify((await earn(host)).revenue) === rev0, 'a gift from before revenue sharing is reversed with the 90 / 10 it was paid with');
  o = (await adm(fin, 'overview')).body;
  ok(o.balanced && o.guest.platform === 0 && o.reversals.count === 3, `the totals still balance after reversals (${j(o.reversals)})`);
  for (const u of [host, g[1]]) { const l = await sumLines(u), e = await earn(u); ok(l.s + (0) === exact(e), `${u.name}: the ledger with its reversals adds up to the balance (${l.s / 100})`); }
  const rr = (await adm(fin, 'transactions', { limit: 200 })).body.rows;
  ok(rr.find(x => x.id === rg).status === 'refund' && rr.find(x => x.id === rh).status === 'chargeback', 'reversed gifts are marked in the transaction list');
  ok((await adminList('adminAudit')).filter(a => /^gift_(refund|chargeback)$/.test(a.action)).length === 3, 'each reversal is in the audit log');

  // Money in = money out: what the fan spent is what everyone holds.
  let held = 0; for (const u of everyone) { const e = await earn(u); held += exact(e) + e.platformCoins * 100 + (e.platformCarry || 0); }
  let spent = 100000 + 2000; for (const f of fans) spent -= (await adminGet(`wallets/${f.uid}`)).shadowCoins;
  // The chargeback took 200 coins from the earnings without returning them to the sender.
  ok(spent * 100 === held + 200 * 100, `everything the viewers spent is accounted for (spent ${spent}, held ${held / 100}, charged back 200)`);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
