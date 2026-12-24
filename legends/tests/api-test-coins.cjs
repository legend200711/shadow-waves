/**
 * api-test-coins.cjs — TEST coins (admin-granted unlimited gift testing) against the emulators.
 *
 * A tester account with testEntitlements/{uid} sends every gift, many times, for free. The gifts
 * show in lives (chat line with @username, notification, live gift count; never battle points:
 * battles count taps only) and are recorded only in the tester's TEST ledger. Recipients get no coins, no earnings and no
 * giftTransactions; real wallets are untouched; paid gifting for everyone else is unchanged.
 * The entitlement and the ledger cannot be written from the app.
 */
const fs = require('fs');
const path = require('path');
const { adminSet, adminGet, adminList, adminDelete, resetEmulators } = require('./harness.cjs');
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FS = 'http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents';
let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json(); return { uid: d.localId, idToken: d.idToken };
}
const post = (p, b) => fetch(W + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: JSON.stringify(b) })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
/** Firestore REST as a signed-in user, so the security rules apply. */
const asUser = (u, method, docPath, body) => fetch(`${FS}/${docPath}`, {
  method, headers: { Authorization: `Bearer ${u.idToken}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}).then(r => r.status);
let txN = 0;
const nextTx = () => `tc-${String(++txN).padStart(6, '0')}-${Math.random().toString(36).slice(2, 8)}`;

(async () => {
  const { GIFTS } = await import('../shared/gift-catalog.js');
  await resetEmulators();
  // Use the rules in this checkout (the emulator may have started with an older copy).
  const rules = fs.readFileSync(path.join(__dirname, '../../firestore-wave.rules'), 'utf8');
  const put = await fetch('http://127.0.0.1:8080/emulator/v1/projects/shadow-nexus-wave:securityRules', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
  ok(put.ok, 'emulator runs the current firestore-wave.rules');

  const [T, H, C, O, V, X, F] = await Promise.all(['tester', 'host', 'cohost', 'rival', 'viewer', 'bystander', 'founder'].map(n => signUp(`${n}@test.dev`)));
  const people = [[T, 'Tess Tester', 'tester_one'], [H, 'Hana Host', 'hosty'], [C, 'Cole Cohost', 'cole.co'], [O, 'Rio Rival', 'rival_rio'], [V, 'Vic Viewer', 'vic'], [X, 'Bea Bystander', 'bea_b'], [F, 'Fay Founder', 'fay']];
  for (const [u, displayName, username] of people) {
    await adminSet(`users/${u.uid}`, { uid: u.uid, displayName, username, usernameLower: username, avatar: '', role: u === F ? 'founder' : 'member', followerCount: 0, giftCoinsReceived: 0 });
    await adminSet(`usernames/${username}`, { uid: u.uid });
  }
  const WALLETS = { [T.uid]: 30, [V.uid]: 500, [X.uid]: 77, [H.uid]: 12 };
  for (const [uid, n] of Object.entries(WALLETS)) await adminSet(`wallets/${uid}`, { uid, shadowCoins: n });
  const startedAt = new Date(Date.now() - 60000);
  await adminSet(`liveRooms/${H.uid}`, { hostId: H.uid, hostName: 'Hana Host', status: 'live', engine: 'livekit', viewers: 3, flames: 0, seats: { [C.uid]: { name: 'Cole Cohost', slot: 1 } }, startedAt });
  await adminSet('videos/p1', { creatorId: H.uid, mediaType: 'text', caption: 'hi', status: 'published', visibility: 'public', giftCoins: 0 });
  // The admin grant (done in the Firebase console in production).
  await adminSet(`testEntitlements/${T.uid}`, { unlimitedGiftCoins: true, username: 'tester_one' });

  const live = { type: 'live', id: H.uid };
  const send = (u, giftId, to, context = live, extra = {}) => post('/legends/gift', { idToken: u.idToken, giftId, recipientUid: to.uid, context, clientTxId: nextTx(), ...extra });

  /* ── 1. Every gift, for free ── */
  let all = true;
  for (const g of GIFTS) {
    const r = await send(T, g.id, H, live, { mode: 'test' });
    const good = r.status === 200 && r.body.ok && r.body.test === true && r.body.balance === null && r.body.coins === g.coins && r.body.txId?.startsWith(`test_${T.uid}_`);
    if (!good) console.log('   ', g.id, r.status, JSON.stringify(r.body));
    all = all && good;
  }
  ok(all, `the tester sends every gift (${GIFTS.map(g => g.id).join(', ')}) as a TEST gift`);

  /* ── 2. Never runs out ── */
  let sent = GIFTS.length, value = GIFTS.reduce((n, g) => n + g.coins, 0), repeatOk = true;
  for (let i = 0; i < 120; i++) {
    const g = GIFTS[i % GIFTS.length];
    const r = await send(T, g.id, H, live, { mode: 'test' });
    if (r.status !== 200 || !r.body.test) { repeatOk = false; console.log('   repeat', i, r.status, JSON.stringify(r.body)); break; }
    sent++; value += g.coins;
  }
  ok(repeatOk && sent === 126, `126 TEST gifts in a row worth ${value} coins with a real balance of 30: never runs out`);

  /* ── 3. Nothing real moved ── */
  const tw = await adminGet(`wallets/${T.uid}`);
  ok(tw.shadowCoins === 30 && tw.totalSpent === undefined && tw.lastGiftAt === undefined, 'the tester\'s real wallet is untouched (30 coins, nothing spent)');
  ok(await adminGet(`creatorEarnings/${H.uid}`) === null, 'the host has no creatorEarnings: no earnings, nothing withdrawable');
  ok((await adminGet(`users/${H.uid}`)).giftCoinsReceived === 0, 'the host\'s giftCoinsReceived stays 0');
  ok((await adminGet(`wallets/${H.uid}`)).shadowCoins === 12, 'the host\'s wallet gets no coins (still 12)');
  ok((await adminList('giftTransactions')).length === 0, 'no giftTransactions (real financial records) were written');

  /* ── 4. The TEST ledger ── */
  const ledger = await adminList(`testGiftTransactions/${T.uid}/gifts`);
  ok(ledger.length === 126, `TEST ledger has one record per gift (${ledger.length})`);
  const e = ledger.find(x => x.giftId === 'stay_legendary');
  ok(!!e && e.label === 'TEST' && e.test === true && e.status === 'TEST_COMPLETED' && e.currency === 'TEST_COINS', 'ledger records are labelled TEST (label, test, status TEST_COMPLETED, currency TEST_COINS)');
  ok(!!e && e.senderId === T.uid && e.senderUsername === 'tester_one' && e.recipientId === H.uid && e.recipientName === 'Hana Host' && e.recipientUsername === 'hosty',
    'ledger records the sender and the recipient (name and @username)');
  ok(!!e && e.giftName === 'STAY LEGENDARY' && e.giftTier === 3 && e.coinValue === 300, 'ledger records the gift type and its value');
  ok(!!e && typeof e.createdAt === 'string' && Math.abs(Date.parse(e.createdAt) - Date.now()) < 120000, 'ledger records the date and time (server time)');
  ok(!!e && e.liveId === H.uid && Date.parse(e.liveStartedAt) === startedAt.getTime() && e.contentType === 'live', 'ledger records the livestream (live ID and when it started)');
  ok(ledger.every(x => x.id === x.txId && x.id.startsWith(`test_${T.uid}_`)), 'ledger ids are TEST ids, apart from real lg_ transaction ids');

  /* ── 5. The gift shows in the live ── */
  const lines = (await adminList(`liveRooms/${H.uid}/liveMessages`)).filter(l => l.type === 'gift');
  ok(lines.length === 126, `one chat gift line per TEST gift (${lines.length})`);
  const wolf = lines.find(l => l.giftId === 'wolf');
  ok(lines.every(l => l.test === true && l.username === 'tester_one' && l.name === 'Tess Tester' && l.coins === undefined && l.text.endsWith('(TEST)')),
    'chat lines carry the sender\'s @username and a TEST flag, and no coin amount');
  ok(!!wolf && wolf.giftName === 'Wolf' && wolf.testValue === 100 && wolf.toUid === H.uid, 'chat line names the gift (Wolf, value 100 TEST)');
  const notes = (await adminList(`notifications/${H.uid}/items`)).filter(n => n.type === 'gift');
  ok(notes.length === 126 && notes.every(n => n.test === true && n.coins === undefined && n.fromUid === T.uid && n.fromUsername === 'tester_one' && n.hostUid === H.uid),
    'the host gets a gift notification for each, marked TEST, with no coin amount');
  ok((await adminGet(`liveRooms/${H.uid}`)).giftCount === 126, 'the live\'s gift count went up by 126');

  /* ── 6. Idempotent ── */
  const replayTx = nextTx();
  const r1 = await post('/legends/gift', { idToken: T.idToken, giftId: 'black_cat', recipientUid: H.uid, context: live, clientTxId: replayTx, mode: 'test' });
  const r2 = await post('/legends/gift', { idToken: T.idToken, giftId: 'black_cat', recipientUid: H.uid, context: live, clientTxId: replayTx, mode: 'test' });
  ok(r1.status === 200 && r2.status === 200 && r2.body.duplicate === true && r2.body.test === true && r2.body.txId === r1.body.txId, 'a retried TEST gift is recorded once');
  ok((await adminList(`testGiftTransactions/${T.uid}/gifts`)).length === 127 && (await adminGet(`liveRooms/${H.uid}`)).giftCount === 127, 'the retry added no second ledger record or count');

  /* ── 7. Other places to gift ── */
  let r = await send(T, 'blue_flame', H, { type: 'post', id: 'p1' }, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true, 'TEST gift on a post');
  ok((await adminGet('videos/p1')).giftCoins === 0, 'the post\'s gift coins stay 0');
  r = await send(T, 'wolf', H, { type: 'profile', id: H.uid }, { mode: 'test' });
  const prof = (await adminList(`testGiftTransactions/${T.uid}/gifts`)).find(x => x.contentType === 'profile');
  ok(r.status === 200 && r.body.test === true && !!prof && prof.liveId === null, 'TEST gift on a profile (no live ID)');
  r = await send(T, 'grim_reaper', C, live, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true && (await adminGet(`liveRooms/${H.uid}`)).giftCount === 128, 'TEST gift to a co-host counts in the live');
  ok(await adminGet(`creatorEarnings/${C.uid}`) === null && (await adminGet(`users/${C.uid}`)).giftCoinsReceived === 0, 'the co-host gets no coins or earnings');

  /* ── 8. Battles ── */
  const now = Date.now();
  await adminSet(`liveRooms/${O.uid}`, { hostId: O.uid, status: 'live', engine: 'livekit', seats: {}, battleId: 'bt1', startedAt: new Date() });
  await adminSet('battles/bt1', { a: H.uid, b: O.uid, participants: [H.uid, O.uid], status: 'active', startsAt: now - 1000, endsAt: now + 120000, scoreA: 0, scoreB: 0, durationSec: 121 });
  r = await send(T, 'wolf', O, { type: 'battle', id: H.uid, battleId: 'bt1', side: 'B' }, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true && r.body.side === 'B', 'TEST gift in a battle');
  const bt = await adminGet('battles/bt1');
  ok(bt.scoreB === 0 && bt.scoreA === 0, `a TEST gift in a duel doesn't change the score: battles count taps only (${bt.scoreA}–${bt.scoreB})`);
  const btLedger = (await adminList(`testGiftTransactions/${T.uid}/gifts`)).find(x => x.txId === r.body.txId);
  ok(!!btLedger && btLedger.battleId === 'bt1' && btLedger.side === 'B' && btLedger.label === 'TEST', 'the TEST ledger records the battle gift (battle and side)');
  ok((await adminList(`liveRooms/${O.uid}/liveMessages`)).some(l => l.type === 'gift' && l.test === true) && (await adminList(`liveRooms/${H.uid}/liveMessages`)).filter(l => l.type === 'gift').length === 129, // 126 + retry + co-host + this one
    'both battle rooms show the TEST gift line');
  ok((await adminGet(`liveRooms/${O.uid}`)).giftCount === 1 && (await adminGet(`liveRooms/${H.uid}`)).giftCount === 128, 'the gift counts in the recipient\'s live');
  ok(await adminGet(`creatorEarnings/${O.uid}`) === null, 'the battle recipient gets no earnings');
  // A stage battle on Rio's live (Rio vs his co-host Bea): a TEST gift shows, never scores.
  await adminSet(`liveRooms/${O.uid}`, { hostId: O.uid, status: 'live', engine: 'livekit', seats: { [X.uid]: { name: 'Bea Bystander', slot: 1 } }, battleId: 'sb1', battleKind: 'stage', startedAt: new Date(), giftCount: 1 });
  await adminSet('battles/sb1', { kind: 'stage', room: O.uid, a: O.uid, participants: [O.uid, X.uid], format: '1v1', teamOf: { [O.uid]: 't0', [X.uid]: 't1' }, teams: 2,
    points: { [O.uid]: 7, [X.uid]: 3 }, scores: { t0: 7, t1: 3 }, status: 'active', startsAt: now - 1000, endsAt: now + 120000, durationSec: 121, winner: null });
  r = await send(T, 'stay_legendary', X, { type: 'battle', id: O.uid, battleId: 'sb1' }, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true && r.body.side === 't1', `TEST gift in a stage battle (${JSON.stringify(r.body)})`);
  const sb = await adminGet('battles/sb1');
  ok(sb.points[O.uid] === 7 && sb.points[X.uid] === 3 && sb.scores.t0 === 7 && sb.scores.t1 === 3, `…it doesn't change anyone's points or team score (${JSON.stringify(sb.points)} ${JSON.stringify(sb.scores)})`);
  const sbLedger = (await adminList(`testGiftTransactions/${T.uid}/gifts`)).find(x => x.txId === r.body.txId);
  ok(!!sbLedger && sbLedger.battleId === 'sb1' && sbLedger.side === 't1' && sbLedger.coinValue === 300, '…it is recorded in the TEST ledger with its battle and team');
  ok((await adminList(`liveRooms/${O.uid}/liveMessages`)).some(l => l.type === 'gift' && l.test === true && l.side === 't1' && l.giftId === 'stay_legendary') && (await adminGet(`liveRooms/${O.uid}`)).giftCount === 2,
    '…and it shows in the live (TEST chat line, gift count)');
  ok(await adminGet(`creatorEarnings/${X.uid}`) === null, '…the co-host gets no earnings from it');

  /* ── 9. Normal paid gifting is unchanged ── */
  r = await send(V, 'wolf', H, live);
  ok(r.status === 200 && r.body.test === false && r.body.balance === 400 && r.body.txId.startsWith(`lg_${V.uid}_`), `a normal viewer's gift is paid (${JSON.stringify(r.body)})`);
  ok((await adminGet(`wallets/${V.uid}`)).shadowCoins === 400, 'their wallet is debited 100');
  const earn = await adminGet(`creatorEarnings/${H.uid}`);
  ok(!!earn && earn.lifetimeCoins === 80 && earn.availableCoins === 80 && earn.platformCoins === 20, 'the host earns 80 coins (80%) from the paid gift only');
  ok((await adminGet(`users/${H.uid}`)).giftCoinsReceived === 100, 'giftCoinsReceived counts the paid gift only');
  const real = await adminList('giftTransactions');
  ok(real.length === 1 && real[0].senderId === V.uid && real[0].coinAmount === 100 && real[0].status === 'completed', 'exactly one real gift transaction: the paid one');
  const paidLine = (await adminList(`liveRooms/${H.uid}/liveMessages`)).find(l => l.type === 'gift' && l.userId === V.uid);
  ok(!!paidLine && paidLine.coins === 100 && paidLine.test === undefined && paidLine.username === 'vic', 'the paid gift line shows its coins, no TEST flag');
  ok((await adminGet(`liveRooms/${H.uid}`)).giftCount === 129, 'paid gifts count in the live too');
  r = await send(V, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'test_coins_unavailable', 'an account without the grant cannot ask for TEST coins');
  ok((await adminGet(`wallets/${V.uid}`)).shadowCoins === 400, '…and is not charged for that request');
  r = await send(X, 'stay_legendary', H, live);
  ok(r.status === 402 && r.body.error === 'insufficient_coins', 'a normal account still needs enough real coins');
  const wallets = Object.fromEntries((await adminList('wallets')).map(w => [w.id, w.shadowCoins]));
  ok(wallets[T.uid] === 30 && wallets[X.uid] === 77 && wallets[H.uid] === 12 && wallets[V.uid] === 400, 'every other account keeps its balance');

  /* ── 10. Only the granted account, only while it holds its name ── */
  // An app that doesn't send mode (an older tab) still sends TEST gifts for the granted account.
  r = await send(T, 'black_cat', H);
  ok(r.status === 200 && r.body.test === true && (await adminGet(`wallets/${T.uid}`)).shadowCoins === 30, 'the granted account never spends real coins, even without mode');
  await adminSet(`users/${T.uid}`, { uid: T.uid, displayName: 'Tess Tester', username: 'tester_two', usernameLower: 'tester_two', role: 'member', giftCoinsReceived: 0 });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'test_coins_unavailable', 'renamed account: the grant no longer applies (it names another username)');
  r = await send(T, 'black_cat', H);
  ok(r.status === 200 && r.body.test === false && (await adminGet(`wallets/${T.uid}`)).shadowCoins === 20, '…and it gifts like any account, with real coins');
  // A profile that claims a username it doesn't own.
  await adminSet(`users/${T.uid}`, { uid: T.uid, displayName: 'Tess Tester', username: 'hosty', usernameLower: 'hosty', role: 'member', giftCoinsReceived: 0 });
  await adminSet(`testEntitlements/${T.uid}`, { unlimitedGiftCoins: true, username: 'hosty' });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'test_coins_unavailable', 'a grant naming a username owned by another account is refused');
  await adminSet(`users/${T.uid}`, { uid: T.uid, displayName: 'Tess Tester', username: 'tester_one', usernameLower: 'tester_one', role: 'member', giftCoinsReceived: 0 });
  for (const [bad, label] of [[{ unlimitedGiftCoins: false, username: 'tester_one' }, 'unlimitedGiftCoins false'], [{ unlimitedGiftCoins: 'true', username: 'tester_one' }, 'unlimitedGiftCoins as text'], [{ unlimitedGiftCoins: true }, 'no username']]) {
    await adminSet(`testEntitlements/${T.uid}`, bad);
    r = await send(T, 'black_cat', H, live, { mode: 'test' });
    ok(r.status === 403 && r.body.error === 'test_coins_unavailable', `a malformed grant (${label}) gives no TEST coins`);
  }
  await adminDelete(`testEntitlements/${T.uid}`);
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'test_coins_unavailable', 'a removed grant gives no TEST coins');
  await adminSet(`testEntitlements/${T.uid}`, { unlimitedGiftCoins: true, username: '@Tester_One' });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true, 'the grant\'s username is matched without case or a leading @');

  /* ── 11. Platform switches and the usual checks ── */
  await adminSet('platformSettings/gifts', { testCoinsEnabled: false });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'test_coins_unavailable', 'platformSettings/gifts.testCoinsEnabled = false turns TEST coins off');
  await adminSet('platformSettings/gifts', { enabled: false });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'gifting_disabled', 'gifting switched off applies to TEST gifts too');
  await adminDelete('platformSettings/gifts');
  await adminSet('giftCatalog/wolf', { enabled: false });
  r = await send(T, 'wolf', H, live, { mode: 'test' });
  ok(r.status === 400 && r.body.error === 'gift_disabled', 'a disabled gift cannot be sent with TEST coins');
  await adminSet('giftCatalog/black_cat', { coins: 15 });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  const latest = (await adminList(`testGiftTransactions/${T.uid}/gifts`)).find(x => x.txId === r.body.txId);
  ok(r.status === 200 && r.body.coins === 15 && latest?.coinValue === 15, 'TEST gifts use the catalog price (value 15)');
  await adminDelete('giftCatalog/wolf'); await adminDelete('giftCatalog/black_cat');
  r = await send(T, 'black_cat', T, { type: 'profile', id: T.uid }, { mode: 'test' });
  ok(r.body.error === 'self_gift', 'TEST gifts to yourself are refused');
  await adminSet(`waveBlocks/${H.uid}_${T.uid}`, { blocker: H.uid, blocked: T.uid });
  r = await send(T, 'black_cat', H, live, { mode: 'test' });
  ok(r.status === 403 && r.body.error === 'blocked', 'a blocked tester cannot send TEST gifts');
  await adminDelete(`waveBlocks/${H.uid}_${T.uid}`);
  await adminSet(`liveRooms/${X.uid}`, { hostId: X.uid, status: 'ended', engine: 'livekit', seats: {} });
  r = await send(T, 'black_cat', X, { type: 'live', id: X.uid }, { mode: 'test' });
  ok(r.body.error === 'bad_context' && r.body.reason === 'live_not_on', 'TEST gifts need a live that is on (reason live_not_on)');
  // A room written without status/hostId is read as the app reads it: isLive, and the room id as host.
  await adminSet(`liveRooms/${X.uid}`, { isLive: true, engine: 'livekit', seats: {} });
  r = await send(T, 'black_cat', X, { type: 'live', id: X.uid }, { mode: 'test' });
  ok(r.status === 200 && r.body.test === true, 'a live with only isLive: true takes TEST gifts');
  await adminDelete(`liveRooms/${X.uid}`);
  r = await send(T, 'black_cat', X, { type: 'live', id: X.uid }, { mode: 'test' });
  ok(r.body.error === 'bad_context' && r.body.reason === 'live_not_found', 'a missing live is refused (reason live_not_found)');
  r = await post('/legends/gift', { idToken: 'garbage', giftId: 'black_cat', recipientUid: H.uid, context: live, clientTxId: nextTx(), mode: 'test' });
  ok(r.status === 401, 'TEST gifts need a signed-in account');

  /* ── 12. No one can grant or edit TEST coins from the app ── */
  const entDoc = `testEntitlements/${T.uid}`;
  const grant = { fields: { unlimitedGiftCoins: { booleanValue: true }, username: { stringValue: 'vic' } } };
  ok(await asUser(T, 'GET', entDoc) === 200, 'the tester can see their own grant');
  ok(await asUser(V, 'GET', entDoc) === 403, 'others cannot see it');
  ok(await asUser(F, 'GET', entDoc) === 200, 'a founder can see it');
  ok(await asUser(T, 'PATCH', entDoc, { fields: { unlimitedGiftCoins: { booleanValue: true }, username: { stringValue: 'tester_one' }, extra: { stringValue: 'x' } } }) === 403, 'the tester cannot change their grant');
  ok(await asUser(T, 'DELETE', entDoc) === 403, 'the tester cannot remove their grant');
  ok(await asUser(V, 'PATCH', `testEntitlements/${V.uid}`, grant) === 403, 'an account cannot grant itself TEST coins');
  ok(await asUser(F, 'PATCH', `testEntitlements/${V.uid}`, grant) === 403, 'founders cannot grant TEST coins from the app either');
  ok(await asUser(V, 'PATCH', `users/${V.uid}?updateMask.fieldPaths=role`, { fields: { role: { stringValue: 'founder' } } }) === 403, 'an account cannot make itself founder to read others\' grants');
  ok(await asUser(T, 'GET', `testGiftTransactions/${T.uid}/gifts`) === 200, 'the tester can read their TEST ledger');
  ok(await asUser(V, 'GET', `testGiftTransactions/${T.uid}/gifts`) === 403, 'others cannot read it');
  ok(await asUser(F, 'GET', `testGiftTransactions/${T.uid}/gifts`) === 200, 'a founder can read it');
  ok(await asUser(T, 'PATCH', `testGiftTransactions/${T.uid}/gifts/fake1`, { fields: { coinValue: { integerValue: '5' } } }) === 403, 'the tester cannot write TEST records');
  ok(await asUser(T, 'DELETE', `testGiftTransactions/${T.uid}/gifts/${ledger[0].id}`) === 403, 'the tester cannot delete TEST records');
  ok(await asUser(T, 'PATCH', `wallets/${T.uid}`, { fields: { shadowCoins: { integerValue: '999999' } } }) === 403, 'and wallets stay backend-only');

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
