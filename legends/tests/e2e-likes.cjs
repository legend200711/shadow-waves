/**
 * e2e-likes.cjs — likes (flames) and the comment box, against the emulators + local Worker.
 *
 *   1. the number of flames is in view on phones of every width, for the host and for viewers
 *   2. a tap on the screen is a flame: no button in the way; the count goes up at once and everyone gets it
 *   3. what is not a flame: the host's taps, buttons, a name in the chat, a tap that puts the keyboard away
 *   4. the comment box keeps the keyboard and the words while the live goes on around it
 *   5. a phone keyboard that takes half the screen leaves the box in view, in a live and under a video
 *   6. in a battle a tap on a camera is a tap for that person
 */
const { kit, H, wait, until, OUT } = require('./live-mods-kit.cjs');

(async () => {
  const K = await kit(), { ok, section } = K;
  const ana = await K.mk('Ana Live', 'analive'), vic = await K.mk('Vic View', 'vicview'), sam = await K.mk('Sam View', 'samview');
  await K.startLive(ana, 'Likes'); await K.join(ana, vic, sam);
  const flames = async () => (await K.roomDoc(ana))?.flames || 0;
  const chip = x => x.page.evaluate(() => {
    const c = document.querySelector('[data-room-flames]'), r = c?.getBoundingClientRect();
    if (!r?.width) return null;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { n: Number(c.textContent), inView: r.left >= 0 && r.right <= innerWidth && c.contains(top), label: c.getAttribute('aria-label') };
  });
  const floor = x => x.page.evaluate(() => { const r = document.querySelector('.stage').getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height * .45 }; });
  const tap = async (x, n = 1) => { const p = await floor(x); for (let i = 0; i < n; i++) { await x.page.mouse.click(p.x + i * 3, p.y); await wait(60); } };

  section('1. the count is in view');
  await H.adminPatch(`liveRooms/${ana.uid}`, { flames: 888 });
  for (const x of [ana, vic]) {
    await until(async () => (await chip(x))?.n === 888, 8000);
    for (const width of [320, 360, 390, 412, 430]) {
      await x.page.setViewportSize({ width, height: 780 }); await wait(200);
      const c = await chip(x);
      ok(c?.n === 888 && c.inView && c.label === '888 flames', `${x === ana ? 'host' : 'viewer'}, ${width} wide: ${JSON.stringify(c)}`);
    }
    await x.page.setViewportSize({ width: 390, height: 844 });
  }

  section('2. a tap on the screen');
  const base = await flames();
  ok(await vic.page.evaluate(() => { const b = document.querySelector('[data-live-flame]').getBoundingClientRect(); return b.width <= 1 && b.height <= 1; }), 'no flame button takes up room');
  await tap(vic, 5);
  ok((await chip(vic)).n === base + 5, 'the count goes up at once');
  ok(await vic.page.evaluate(() => document.querySelectorAll('.flame-tap').length > 0), 'a flame rises where the finger was');
  await vic.page.screenshot({ path: `${OUT}/likes-tap.png` });
  ok(await until(async () => (await flames()) === base + 5, 8000), 'all five are counted, once each');
  ok(await until(async () => (await chip(ana)).n === base + 5 && (await chip(sam)).n === base + 5, 8000), 'the host and the others see them');
  await vic.page.evaluate(() => { const s = document.querySelector('.stage'); for (let i = 0; i < 40; i++) s.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 90, clientY: 300 })); });
  ok(await until(async () => (await flames()) === base + 45, 12000), 'very fast taps are all counted');
  ok(await until(async () => (await chip(vic)).n === base + 45, 4000), `and the count stays right (${JSON.stringify(await chip(vic))}, ${base + 45}, stored ${await flames()})`);

  section('3. what is not a flame');
  await tap(ana, 3);
  await K.say(sam, ana, 'Hello there');
  await until(() => vic.page.evaluate(() => /Hello there/.test(document.querySelector('.room-chat').innerText)), 6000);
  await vic.page.click('.chat-line b'); await wait(300); await vic.page.keyboard.press('Escape'); await wait(400);
  await vic.page.fill('#liveChatInput', 'half a'); await vic.page.focus('#liveChatInput'); await tap(vic, 1);
  ok(await vic.page.evaluate(() => document.activeElement.id !== 'liveChatInput' && document.querySelector('#liveChatInput').value === 'half a'), 'a tap outside puts the keyboard away and keeps the words');
  await wait(3000);
  ok((await flames()) === base + 45, `none of these sent a flame (${await flames() - base - 45})`);

  section('4. the box while typing');
  await vic.page.fill('#liveChatInput', ''); await vic.page.focus('#liveChatInput');
  await vic.page.evaluate(() => { window.__blur = 0; document.querySelector('#liveChatInput').addEventListener('blur', () => { window.__blur++; }); });
  const typing = vic.page.keyboard.type('typing while things happen', { delay: 220 });
  await H.adminPatch(`liveRooms/${ana.uid}`, { title: 'New title', giftCount: 3 });
  await sam.page.click('[data-request-seat]').catch(() => {});
  await tap(sam, 3);
  await H.adminSet(`liveRooms/${ana.uid}/invites/${vic.uid}`, { uid: vic.uid, name: 'Vic View', avatar: '', kind: 'request', status: 'pending', createdAt: new Date() });
  await wait(1200); await H.adminPatch(`liveRooms/${ana.uid}/invites/${vic.uid}`, { status: 'declined' });
  await typing;
  const t = await vic.page.evaluate(() => ({ on: document.activeElement.id, v: document.querySelector('#liveChatInput').value, blur: window.__blur }));
  ok(t.on === 'liveChatInput' && t.v === 'typing while things happen' && t.blur === 0, `the keyboard never closes and no letter is lost (${JSON.stringify(t)})`);

  section('5. half the screen is the keyboard');
  ok(/interactive-widget=resizes-content/.test(await vic.page.getAttribute('meta[name=viewport]', 'content')), 'the page asks Android to make room for the keyboard');
  const seen = (x, sel) => x.page.evaluate(s => { const i = document.querySelector(s), r = i.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && i.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }, sel);
  for (const height of [500, 400, 330]) {
    await vic.page.setViewportSize({ width: 390, height }); await wait(300);
    ok(await seen(vic, '#liveChatInput') && await vic.page.evaluate(() => document.activeElement.id) === 'liveChatInput', `in a live, ${height} px left`);
  }
  await vic.page.screenshot({ path: `${OUT}/likes-keyboard.png` });
  await vic.page.setViewportSize({ width: 390, height: 844 });
  await H.adminSet('videos/lk1', { creatorId: ana.uid, creatorName: 'Ana Live', creatorUsername: 'analive', creatorAvatar: '', caption: 'A post', mediaType: 'text', kind: 'post', status: 'published', visibility: 'public', allowComments: true, likes: 0, flames: 0, comments: 0, views: 0, shares: 0, dailyFlames: 0, createdAt: new Date() });
  await H.go(sam.page, '/post/lk1'); await sam.page.click('.rail-btn[data-comments]'); await sam.page.waitForSelector('input[aria-label="Comment"]'); await wait(600);
  for (const height of [844, 500, 400, 330]) {
    await sam.page.setViewportSize({ width: 390, height }); await wait(300);
    ok(await seen(sam, 'input[aria-label="Comment"]'), `under a post, ${height} px left`);
  }
  await sam.page.screenshot({ path: `${OUT}/likes-comment-keyboard.png` });
  await sam.page.setViewportSize({ width: 390, height: 844 });

  section('6. a battle');
  const now = Date.now();
  await H.adminSet('battles/lk', { kind: 'stage', room: ana.uid, a: ana.uid, participants: [ana.uid, sam.uid], teamOf: { [ana.uid]: 't0', [sam.uid]: 't1' }, points: { [ana.uid]: 0, [sam.uid]: 0 }, scores: { t0: 0, t1: 0 }, teams: 2, format: '1v1', status: 'active', startsAt: now - 1000, endsAt: now + 120000, durationSec: 121 });
  await H.adminPatch(`liveRooms/${ana.uid}`, { battleId: 'lk', battleKind: 'stage', seats: { [sam.uid]: { name: 'Sam View', slot: 1 } } });
  await vic.page.evaluate(() => document.activeElement.blur());
  ok(await until(() => K.has(vic, `[data-stage-flame="${ana.uid}"]`), 12000), 'the battle is on');
  const f0 = await flames(), pts = () => vic.page.evaluate(u => Number(document.querySelector(`[data-points="${u}"]`).textContent.replace(/\D/g, '')), ana.uid), p0 = await pts();
  // The stage is built again a few times as a battle starts, and has no size for an instant each time: tap once it rests.
  let same = 0, last = '';
  const box = await until(async () => {
    const b = await vic.page.evaluate(u => { const r = document.querySelector(`.stage [data-seat="${u}"]`).getBoundingClientRect(); return { x: r.left + r.width * .5, y: r.top + r.height * .55, w: r.width }; }, ana.uid);
    same = b.w > 0 && JSON.stringify(b) === last ? same + 1 : 0; last = JSON.stringify(b);
    return same >= 4 && b;
  }, 10000);
  for (let i = 0; i < 3; i++) { await vic.page.mouse.click(box.x, box.y); await wait(80); }
  ok(await until(async () => (await pts()) === p0 + 3, 4000), `three taps on a camera are three for that person (${await pts()})`);
  await wait(2500); ok((await flames()) === f0, 'they count in the battle, not twice');

  // A tap while the boxes are being made again, before they have a size.
  await vic.page.waitForTimeout(500);
  const p1 = await pts(), f1 = await flames(), at = { x: box.x, y: box.y };
  const target = await vic.page.evaluate(({ x, y }) => {
    const stage = document.querySelector('.stage'), tiles = [...stage.querySelectorAll('.tile-live')], was = tiles.map(t => t.style.cssText);
    tiles.forEach(t => { t.style.transition = 'none'; t.style.width = t.style.height = '0px'; });
    const el = document.elementFromPoint(x, y);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    tiles.forEach((t, i) => { t.style.cssText = was[i]; });
    return el.className;
  }, at);
  ok(/^stage/.test(target) && await until(async () => (await pts()) === p1 + 1, 4000), `a tap before the boxes have a size is for the person there (${await pts() - p1})`);
  const gap = await vic.page.evaluate(() => { const S = document.querySelector('.stage').getBoundingClientRect(), b = [...document.querySelectorAll('.stage .tile-live')].map(t => t.getBoundingClientRect()); for (let y = S.bottom - 4; y > S.top; y -= 6) { const x = S.left + 50; if (!b.some(r => x >= r.left && x < r.right && y >= r.top - 2 && y < r.bottom + 2) && document.elementFromPoint(x, y)?.classList.contains('stage')) return { x, y }; } return null; });
  if (gap) { await vic.page.mouse.click(gap.x, gap.y); ok(!!(await until(async () => (await flames()) === f1 + 1, 6000)), 'a tap beside the cameras is still a like for the live'); }
  else ok(true, 'no free space beside the cameras on this screen');
  await K.finish('Likes and the comment box');
})().catch(e => { console.error('CRASH', e); process.exit(1); });
