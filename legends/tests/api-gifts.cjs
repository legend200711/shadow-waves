/** api-gifts.cjs — Worker /legends/gift + /livekit-token against emulators (no browser). */
const { adminSet, adminGet, adminList, resetEmulators } = require('./harness.cjs');
const W = 'http://127.0.0.1:8787';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
async function signUp(email) {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Legend123!', returnSecureToken: true }) });
  const d = await r.json(); return { uid: d.localId, idToken: d.idToken };
}
const post = (p, b) => fetch(W + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

(async () => {
  await resetEmulators();
  const a = await signUp('a@test.dev'), b = await signUp('b@test.dev'), c = await signUp('c@test.dev');
  for (const [u, n] of [[a, 'Ash'], [b, 'Bex'], [c, 'Cy']]) await adminSet(`users/${u.uid}`, { uid: u.uid, displayName: n, username: n.toLowerCase(), avatar: '', role: 'member', followerCount: 0, giftCoinsReceived: 0 });
  await adminSet(`wallets/${a.uid}`, { uid: a.uid, shadowCoins: 120 });
  await adminSet(`videos/p1`, { creatorId: b.uid, mediaType: 'text', caption: 'hi', status: 'published', visibility: 'public', giftCoins: 0 });
  const tx = 'test-tx-0001';
  let r = await post('/legends/gift', { idToken: a.idToken, giftId: 'blue_flame', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: tx });
  ok(r.status === 200 && r.body.balance === 70, `gift post → 200 balance 70 (${r.status} ${JSON.stringify(r.body)})`);
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'blue_flame', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: tx });
  ok(r.status === 200 && r.body.duplicate, 'replayed clientTxId is idempotent');
  ok((await adminGet(`wallets/${a.uid}`)).shadowCoins === 70, 'wallet debited once');
  ok((await adminGet('videos/p1')).giftCoins === 50, 'post giftCoins +50');
  ok((await adminGet(`users/${b.uid}`)).giftCoinsReceived === 50, 'recipient giftCoinsReceived +50');
  const earn = await adminGet(`creatorEarnings/${b.uid}`);
  ok(earn && earn.lifetimeCoins === 45 && earn.platformCoins === 5, 'a gift on a post: creator earnings 90/10');
  const txd = await adminGet(`giftTransactions/lg_${a.uid}_${tx}`);
  ok(txd && txd.coinAmount === 50 && txd.recipientName === 'Bex', 'transaction recorded');
  const notes = await adminList(`notifications/${b.uid}/items`);
  ok(notes.length === 1 && notes[0].type === 'gift' && notes[0].postId === 'p1', 'gift notification');
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'stay_legendary', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0002' });
  ok(r.status === 402 && r.body.error === 'insufficient_coins', 'insufficient coins → 402');
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: a.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0003' });
  ok(r.body.error === 'self_gift', 'self gift rejected');
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: c.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0004' });
  ok(r.body.error === 'bad_context', 'recipient must own the post');
  r = await post('/legends/gift', { idToken: 'garbage', giftId: 'black_cat', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0005' });
  ok(r.status === 401, 'bad token → 401');
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'free_money', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0006' });
  ok(r.body.error === 'unknown_gift', 'unknown gift rejected');
  await adminSet(`waveBlocks/${b.uid}_${a.uid}`, { blocker: b.uid, blocked: a.uid });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: b.uid, context: { type: 'post', id: 'p1' }, clientTxId: 'test-tx-0007' });
  ok(r.body.error === 'blocked', 'blocked sender rejected');
  // Catalog price override
  await adminSet('giftCatalog/black_cat', { coins: 15 });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: c.uid, context: { type: 'live', id: c.uid }, clientTxId: 'test-tx-0008' });
  ok(r.body.error === 'bad_context', 'live gift needs a live room');
  await adminSet(`liveRooms/${c.uid}`, { hostId: c.uid, status: 'live', engine: 'livekit', seats: {} });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: c.uid, context: { type: 'live', id: c.uid }, clientTxId: 'test-tx-0009' });
  ok(r.status === 200 && r.body.coins === 15 && r.body.balance === 55, `live gift uses catalog override price (${JSON.stringify(r.body)})`);
  const lines = await adminList(`liveRooms/${c.uid}/liveMessages`);
  ok(lines.some(l => l.type === 'gift' && l.coins === 15), 'live gift chat line');
  // Battle gift
  const now = Date.now();
  await adminSet(`liveRooms/${b.uid}`, { hostId: b.uid, status: 'live', engine: 'livekit', seats: {}, battleId: 'bt1' });
  await adminSet(`waveBlocks/${b.uid}_${a.uid}`, {}); // emulator: overwrite then delete below
  await fetch(`http://127.0.0.1:8080/v1/projects/shadow-nexus-wave/databases/(default)/documents/waveBlocks/${b.uid}_${a.uid}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
  await adminSet('battles/bt1', { a: c.uid, b: b.uid, participants: [c.uid, b.uid], status: 'active', startsAt: now - 1000, endsAt: now + 60000, scoreA: 0, scoreB: 3, durationSec: 61 });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'shadow_lightning', recipientUid: b.uid, context: { type: 'battle', id: c.uid, battleId: 'bt1', side: 'A' }, clientTxId: 'test-tx-0010' });
  ok(r.status === 200 && r.body.side === 'B', `battle gift side decided by server (${JSON.stringify(r.body)})`);
  const bt = await adminGet('battles/bt1');
  // Battles are scored by taps only: the gift leaves both sides' scores where they were.
  ok(bt.scoreB === 3 && bt.scoreA === 0, `a gift in a duel doesn't change the score (${bt.scoreA}–${bt.scoreB}, was 0–3)`);
  ok(r.body.balance === 30 && (await adminGet(`wallets/${a.uid}`)).shadowCoins === 30, `the duel gift is still paid: 25 coins (balance ${r.body.balance})`);
  const btx = await adminGet(`giftTransactions/lg_${a.uid}_test-tx-0010`);
  ok(btx && btx.coinAmount === 25 && btx.creatorCoins === 20 && btx.platformCoins === 5 && btx.box === 'host' && btx.battleId === 'bt1' && btx.side === 'B' && btx.recipientId === b.uid && btx.status === 'completed', 'the duel gift transaction is recorded (25 coins, 20 to the host, 5 to LEGENDS, battle and side kept)');
  ok((await adminGet(`users/${b.uid}`)).giftCoinsReceived === 75 && (await adminGet(`creatorEarnings/${b.uid}`)).lifetimeCoins === 65, 'the recipient is credited (+25 received, +20 earnings: 80% of a gift to their own live)');
  ok((await adminList(`liveRooms/${b.uid}/liveMessages`)).some(l => l.type === 'gift' && l.side === 'B') && (await adminList(`liveRooms/${c.uid}/liveMessages`)).some(l => l.type === 'gift' && l.side === 'B'), 'gift line in both battle rooms');
  ok((await adminList(`notifications/${b.uid}/items`)).some(n => n.type === 'gift' && n.battleId === 'bt1'), 'the recipient is notified of the battle gift');
  // Stage battle (people on one live's stage): the gift is paid, shown and recorded, never scored.
  await adminSet(`liveRooms/${c.uid}`, { hostId: c.uid, status: 'live', engine: 'livekit', seats: { [b.uid]: { name: 'Bex', slot: 1 } }, battleId: 'sb1', battleKind: 'stage', giftCount: 1 });
  await adminSet('battles/sb1', { kind: 'stage', room: c.uid, a: c.uid, participants: [c.uid, b.uid], format: '1v1', teamOf: { [c.uid]: 't0', [b.uid]: 't1' }, teams: 2,
    points: { [c.uid]: 4, [b.uid]: 2 }, scores: { t0: 4, t1: 2 }, status: 'active', startsAt: now - 1000, endsAt: now + 60000, durationSec: 61, winner: null });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: b.uid, context: { type: 'battle', id: c.uid, battleId: 'sb1' }, clientTxId: 'test-tx-0012' });
  ok(r.status === 200 && r.body.side === 't1' && r.body.coins === 15 && r.body.balance === 15, `stage battle gift accepted and paid (${JSON.stringify(r.body)})`);
  const sb = await adminGet('battles/sb1');
  ok(sb.points[c.uid] === 4 && sb.points[b.uid] === 2 && sb.scores.t0 === 4 && sb.scores.t1 === 2, `a gift in a stage battle doesn't change anyone's points or team score (${JSON.stringify(sb.points)} ${JSON.stringify(sb.scores)})`);
  const stx = await adminGet(`giftTransactions/lg_${a.uid}_test-tx-0012`);
  ok(stx && stx.coinAmount === 15 && stx.battleId === 'sb1' && stx.side === 't1' && stx.status === 'completed', 'the stage battle gift transaction is recorded (battle and team kept)');
  ok((await adminList(`liveRooms/${c.uid}/liveMessages`)).some(l => l.type === 'gift' && l.side === 't1' && l.coins === 15) && (await adminGet(`liveRooms/${c.uid}`)).giftCount === 2, 'the stage battle gift shows in the live and counts in its gift stats');
  await adminSet('battles/bt2', { a: c.uid, b: b.uid, participants: [c.uid, b.uid], status: 'active', startsAt: now - 90000, endsAt: now - 10000, scoreA: 0, scoreB: 0, durationSec: 80 });
  r = await post('/legends/gift', { idToken: a.idToken, giftId: 'black_cat', recipientUid: b.uid, context: { type: 'battle', id: b.uid, battleId: 'bt2' }, clientTxId: 'test-tx-0011' });
  ok(r.body.error === 'battle_not_running', 'no gifts after battle end');

  // LiveKit token policy
  r = await post('/livekit-token', { idToken: a.idToken, roomName: `legends_${a.uid}`, canPublish: true });
  ok(r.status === 200 && r.body.canPublish === true && r.body.identity === a.uid, 'host gets publish token');
  r = await post('/livekit-token', { idToken: a.idToken, roomName: `legends_${c.uid}`, canPublish: true });
  ok(r.status === 403, 'non-seated user cannot publish in another room');
  r = await post('/livekit-token', { idToken: a.idToken, roomName: `legends_${c.uid}`, canPublish: false });
  ok(r.status === 200 && r.body.canPublish === false, 'viewer token');
  await adminSet(`liveRooms/${c.uid}`, { hostId: c.uid, status: 'live', engine: 'livekit', seats: { [a.uid]: { name: 'Ash', slot: 1 } } });
  r = await post('/livekit-token', { idToken: a.idToken, roomName: `legends_${c.uid}`, canPublish: true });
  ok(r.status === 200 && r.body.canPublish === true, 'seated guest gets publish token');
  r = await post('/livekit-token', { roomName: `legends_${c.uid}` });
  ok(r.status === 401, 'token requires auth');
  r = await post('/livekit-token', { idToken: a.idToken, roomName: 'someone-else' });
  ok(r.status === 400, 'room name validated');
  const cors = await fetch(W + '/legends/gift', { method: 'OPTIONS', headers: { Origin: 'https://shadowfirelive.com.evil.example' } });
  ok(cors.headers.get('access-control-allow-origin') === 'https://shadowfirelive.com', 'CORS rejects lookalike origin');
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
