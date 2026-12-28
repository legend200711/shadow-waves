/** net-quality.cjs — what the measured connection of a phone on stage is taken for (legends/js/services/net-quality.js). */
const fs = require('fs'), path = require('path');
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) bad++; };
(async () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/services/net-quality.js'), 'utf8');
  const Q = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
  const L = Q.lookAt;
  ok(L({}) === 'good' && L({ loss: 0.02, rtt: 0.12, room: 3e6 }) === 'good', 'a normal connection is good');
  ok(L({ room: 100_000 }) === 'good', 'a low estimate means nothing while the video isn\'t held back');
  ok(L({ held: true, room: 400_000 }) === 'weak' && L({ held: true, room: 150_000 }) === 'bad', 'held back with little room: weak, then bad');
  ok(L({ held: true, room: 2e6 }) === 'good' && L({ held: true }) === 'good', 'held back with plenty of room, or none known: good');
  ok(L({ loss: 0.08 }) === 'weak' && L({ loss: 0.2 }) === 'bad' && L({ rtt: 0.7 }) === 'weak' && L({ rtt: 1.5 }) === 'bad', 'lost and late packets count, also where the browser gives no estimate');
  const good = {}, weak = { loss: 0.08 }, awful = { loss: 0.3 };
  const m = Q.netMeter(), run = (s, n) => { let l; for (let i = 0; i < n; i++) l = m.look(s); return l; };
  ok(run(awful, 1) === 'good' && run(good, 1) === 'good' && run(awful, 1) === 'good', 'one bad moment changes nothing');
  ok(run(awful, 1) === 'bad', 'two in a row do');
  ok(run(good, 4) === 'bad' && run(good, 1) === 'weak' && run(good, 5) === 'good', 'back up later, one step at a time');
  const again = Q.netMeter(); let ups = 0, was = 'good';
  for (let i = 0; i < 300; i++) { const l = again.look(again.level === 'good' ? weak : good); if (l === 'good' && was !== 'good') ups++; was = l; }
  ok(ups > 1 && ups <= 9, `a connection that can't take more isn't tried all the time (${ups} times in 20 minutes)`);
  const l = Q.NET_LIMITS; ok(l.bad.video < l.weak.video && l.bad.small < l.weak.small && l.bad.fps < l.weak.fps && l.bad.voice >= 20_000, 'less at each step, and always enough for a voice');
  // Reading: only what changed since the last look, the best of several connections, closed ones left out.
  const pc = (sent, lost, rtt, room, state = 'connected') => ({ connectionState: state, getStats: async () => new Map([
    ['o', { id: 'o', ssrc: 1, type: 'outbound-rtp', kind: 'video', packetsSent: sent, qualityLimitationReason: 'bandwidth' }], ['r', { id: 'r', ssrc: 1, type: 'remote-inbound-rtp', packetsLost: lost }],
    ['c', { id: 'c', type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: rtt, availableOutgoingBitrate: room }]]) });
  const before = new Map();
  ok(await Q.readNet([pc(1000, 500, 0.1, 1e6)], before) === null, 'the first look only remembers');
  const s = await Q.readNet([pc(1100, 510, 0.1, 1e6), null, pc(9, 9, 9, 9, 'closed')], before);
  ok(Math.abs(s.loss - 0.1) < 1e-9 && s.rtt === 0.1 && s.held && s.room === 1e6, `then what happened since (${JSON.stringify(s)})`);
  console.log(`\nNet quality: ${bad} failed`); process.exit(bad ? 1 : 0);
})();
