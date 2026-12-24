/**
 * classic-live-rules.cjs — the Realtime Database rules for classic live calls (live.html and
 * live-room.html) against the real database-wave.rules.json, without a browser.
 *
 * First everything the two pages do, in the order they do it and with the same calls (live.js and
 * live-room.html): it must all be allowed, including what the server does by itself when a phone
 * loses its connection. Then everything other people must not be able to do to someone's live.
 * The room id says who the host is: "<host uid>_<time>" (live.html) or the host's uid (live-room.html).
 * Run: TOOLS_DIR=… node legends/tests/classic-live-rules.cjs   (emulators must be running)
 */
const path = require('path');
const NM = path.join(process.env.TOOLS_DIR || '', 'node_modules');
const { initializeApp } = require(`${NM}/firebase/app`);
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signInAnonymously } = require(`${NM}/firebase/auth`);
const D = require(`${NM}/firebase/database`);

let fails = 0, passes = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const CONFIG = { apiKey: 'demo-key', projectId: 'shadow-nexus-wave', authDomain: 'shadow-nexus-wave.firebaseapp.com',
  databaseURL: 'https://shadow-nexus-wave-default-rtdb.firebaseio.com', appId: '1:1:web:1' };
const outcome = p => p.then(() => 'ok', e => (/permission/i.test(`${e.code} ${e.message}`) ? 'denied' : `${e.code || 'error'}: ${e.message}`));
const allowed = async (p, m) => { const r = await outcome(p); ok(r === 'ok', r === 'ok' ? m : `${m} (${r})`); };
const refused = async (p, m) => { const r = await outcome(p); ok(r === 'denied', r === 'denied' ? m : `${m} (${r})`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const RUN = Date.now().toString(36);
let appN = 0;
const people = [];

function connect() {
  const app = initializeApp(CONFIG, `cl${++appN}`);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = D.getDatabase(app); D.connectDatabaseEmulator(db, '127.0.0.1', 9000);
  return { app, auth, db };
}
/** One person on one phone. `uid`: an account with a chosen id, like the ones made for social accounts. */
async function person(name, { uid, anonymous } = {}) {
  const c = connect(), email = `${name.toLowerCase().replace(/\W/g, '')}${RUN}@test.dev`, password = 'Legend123!';
  let cred;
  if (anonymous) cred = await signInAnonymously(c.auth);
  else if (uid) {
    const r = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/shadow-nexus-wave/accounts', {
      method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, email, password }) });
    if (!r.ok) throw new Error(`could not create ${uid}: ${r.status}`);
    cred = await signInWithEmailAndPassword(c.auth, email, password);
  } else cred = await createUserWithEmailAndPassword(c.auth, email, password);
  const p = { ...c, name, uid: cred.user.uid, at: q => D.ref(c.db, q) };
  people.push(p);
  return p;
}
const signedOut = () => { const c = connect(); const p = { ...c, at: q => D.ref(c.db, q) }; people.push(p); return p; };
/** The value at a path as this person sees it, or 'denied'. */
const see = (p, q) => D.get(p.at(q)).then(s => s.val(), e => (/permission/i.test(e.message) ? 'denied' : `error: ${e.message}`));
/** Does a live listener stay open (pages use onValue, not only get)? */
const listens = (p, q) => new Promise(res => { let off = () => {}; off = D.onValue(p.at(q), () => { res(true); setTimeout(() => off(), 0); }, () => res(false)); });
const canListen = async (p, q, m) => ok(await listens(p, q), m);
const cantListen = async (p, q, m) => ok(!(await listens(p, q)), m);

const sdp = (type, who) => ({ type, sdp: `v=0 ${who}` });
const cand = who => ({ candidate: `candidate:1 1 udp 1 192.0.2.1 5000 typ host ${who}`, sdpMid: '0', sdpMLineIndex: 0 });

(async () => {
  const host = await person('Host'), guest = await person('Guest'), viewer = await person('Viewer'), other = await person('Other');
  const anon = await person('Anon', { anonymous: true });
  const room = `${host.uid}_${RUN}`;
  const creatorData = { roomId: room, hostId: host.uid, hostName: 'Host', hostUsername: 'host', hostAvatar: '', title: 'My live', status: 'live', isLive: true, viewers: 0, likes: 0, createdAt: Date.now() };

  console.log('\n── live.html: everything the page does is allowed ──');
  // The host goes live (live.js startLive).
  const before = `${host.uid}_older`;
  await allowed(D.update(host.at(`liveRooms/${before}`), { status: 'ended', isLive: false, endedAt: Date.now() }), 'host: marks their previous live as ended');
  await allowed(D.remove(host.at(`liveConnections/${before}`)), 'host: clears the calls of their previous live');
  await D.remove(host.at(`liveRooms/${before}`));
  await allowed(D.set(host.at(`liveRooms/${room}`), creatorData), 'host: creates the room');
  await allowed(D.onDisconnect(host.at(`liveRooms/${room}`)).update({ status: 'ended', isLive: false, endedAt: D.serverTimestamp() }), 'host: arms "ended" for when the connection is lost');
  await allowed(D.set(host.at(`liveGuests/${room}/_host_`), { uid: host.uid, name: 'Host', avatar: '', isHost: true, camOn: true, micOn: true, joinedAt: Date.now(), hb: Date.now() }), 'host: publishes their own box');
  await allowed(D.onDisconnect(host.at(`liveGuests/${room}`)).remove(), 'host: arms the clearing of the boxes for when the connection is lost');
  await canListen(host, `liveConnections/${room}/viewers`, 'host: listens for viewers');
  await canListen(host, `liveRooms/${room}/viewerPresence`, 'host: listens to who is watching');
  await canListen(host, `liveRooms/${room}/likes`, 'host: listens to the likes');
  await canListen(host, `guestRequests/${room}`, 'host: listens for box requests');
  await allowed(D.set(host.at(`liveRooms/${room}/viewers`), 0), 'host: writes the viewer count');
  await allowed(D.update(host.at(`liveRooms/${room}`), { guestLayout: 'grid', guestBoxSize: 'md' }), 'host: changes the layout');
  await allowed(D.update(host.at(`liveGuests/${room}/_host_`), { camOn: false }), 'host: turns their camera off');
  await allowed(D.update(host.at(`liveGuests/${room}/_host_`), { micOn: false }), 'host: mutes themselves');

  // Two viewers open the live and get the host's video (_startViewer, _startViewerWebRTC, _hostSendOffer).
  for (const v of [guest, viewer]) {
    const who = v === guest ? 'viewer 1' : 'viewer 2', slot = `liveConnections/${room}/viewers/${v.uid}`;
    ok((await see(v, `liveRooms/${room}`))?.hostId === host.uid, `${who}: reads the room`);
    await canListen(v, `liveRooms/${room}`, `${who}: follows the room (layout, counters, end)`);
    await canListen(v, `liveGuests/${room}`, `${who}: follows who is in the boxes`);
    await allowed(D.set(v.at(`liveRooms/${room}/viewerPresence/${v.uid}`), { joinedAt: Date.now(), hb: Date.now() }), `${who}: counts as watching`);
    await allowed(D.onDisconnect(v.at(`liveRooms/${room}/viewerPresence/${v.uid}`)).remove(), `${who}: arms leaving for when the connection is lost`);
    await allowed(D.update(v.at(slot), { sessionId: `s-${v.uid}`, viewerCandidates: {} }), `${who}: asks for the video`);
    await allowed(D.set(host.at(slot), { offer: sdp('offer', 'host'), hostCandidates: {}, viewerCandidates: {} }), `host: sends ${who} an offer`);
    await allowed(D.push(host.at(`${slot}/hostCandidates`), cand('host')), `host: sends ${who} a network address`);
    ok((await see(v, slot))?.offer?.type === 'offer', `${who}: reads the offer`);
    await canListen(v, slot, `${who}: listens to their own call`);
    await allowed(D.update(v.at(slot), { answer: sdp('answer', v.name), viewerCandidates: {} }), `${who}: answers`);
    await allowed(D.push(v.at(`${slot}/viewerCandidates`), cand(v.name)), `${who}: sends a network address`);
  }
  const calls = await see(host, `liveConnections/${room}/viewers`);
  ok(calls?.[guest.uid]?.answer?.type === 'answer' && calls?.[viewer.uid]?.answer?.type === 'answer', 'host: reads both answers');
  await allowed(D.set(host.at(`liveRooms/${room}/viewers`), 2), 'host: the viewer count is 2');

  // Likes: read, then one more (sendLike).
  await allowed(D.set(viewer.at(`liveRooms/${room}/likes`), 1), 'viewer 2: likes');
  await allowed(D.set(guest.at(`liveRooms/${room}/likes`), 2), 'viewer 1: likes');
  await allowed(D.set(viewer.at(`liveRooms/${room}/likes`), 2), 'viewer 2: taps like at the same moment (writes the same count)');
  ok(await see(host, `liveRooms/${room}/likes`) === 2, 'host: sees 2 likes');

  // A viewer asks for a box, the host accepts, the guest joins (_viewerRequestBox, _hostAcceptGuest, _guestJoinAsViewer).
  const ask = v => ({ uid: v.uid, name: v.name, avatar: '', requestId: `${room}_${v.uid}`, status: 'pending', ts: Date.now() });
  const sig = `guestSignaling/${room}/${guest.uid}`, box = `liveGuests/${room}/${guest.uid}`;
  await allowed(D.set(guest.at(`guestRequests/${room}/${guest.uid}`), ask(guest)), 'viewer 1: asks for a box');
  await canListen(guest, sig, 'viewer 1: waits for the host\'s offer');
  ok((await see(host, `guestRequests/${room}`))?.[guest.uid]?.status === 'pending', 'host: sees the request');
  await allowed(D.update(host.at(`guestRequests/${room}/${guest.uid}`), { status: 'accepted' }), 'host: marks the request accepted');
  await allowed(D.set(host.at(sig), { offer: sdp('offer', 'host'), guestCandidates: {}, hostCandidates: {} }), 'host: sends the guest an offer');
  await allowed(D.push(host.at(`${sig}/hostCandidates`), cand('host')), 'host: sends the guest a network address');
  ok((await see(guest, sig))?.offer?.type === 'offer', 'guest: reads the offer');
  await allowed(D.update(guest.at(sig), { answer: sdp('answer', 'guest') }), 'guest: answers');
  await allowed(D.push(guest.at(`${sig}/guestCandidates`), cand('guest')), 'guest: sends a network address');
  await canListen(host, sig, 'host: listens to the guest\'s call');
  const inBox = { uid: guest.uid, name: 'Guest', avatar: '', camOn: true, micOn: true, joinedAt: Date.now(), hb: Date.now() };
  await allowed(D.set(guest.at(box), inBox), 'guest: publishes their own box');
  await allowed(D.onDisconnect(guest.at(box)).remove(), 'guest: arms leaving the box for when the connection is lost');
  await allowed(D.set(host.at(box), { uid: guest.uid, name: 'Guest', avatar: '', camOn: true, micOn: true, joinedAt: Date.now() }), 'host: publishes the guest\'s box');
  await allowed(D.update(guest.at(box), { hb: Date.now() }), 'guest: still here');
  await allowed(D.update(guest.at(box), { camOn: false }), 'guest: turns their camera off');
  await allowed(D.update(guest.at(box), { micOn: false }), 'guest: mutes themselves');
  await canListen(guest, `${sig}/removedByHost`, 'guest: listens for being removed');
  await canListen(host, box, 'host: follows the guest\'s camera and mic');
  ok(Object.keys(await see(host, `liveGuests/${room}`)).length === 2, 'host: reads the boxes (stale guest check)');
  ok((await see(viewer, `liveGuests/${room}`))?.[guest.uid]?.camOn === false, 'viewer 2: sees the guest\'s box and that their camera is off');

  // The host passes the guest's video on to the other viewer (_hostRelayGuestToViewer, _viewerSubscribeGuestRelay).
  const relay = `guestViewerSignaling/${room}/${guest.uid}/${viewer.uid}`;
  await canListen(viewer, relay, 'viewer 2: waits for the guest\'s video');
  await allowed(D.set(host.at(relay), { offer: sdp('offer', 'host'), hostCandidates: {}, viewerCandidates: {} }), 'host: offers viewer 2 the guest\'s video');
  await allowed(D.push(host.at(`${relay}/hostCandidates`), cand('host')), 'host: sends viewer 2 a network address for it');
  ok((await see(viewer, relay))?.offer?.type === 'offer', 'viewer 2: reads that offer');
  await allowed(D.update(viewer.at(relay), { answer: sdp('answer', 'viewer'), viewerCandidates: {} }), 'viewer 2: answers it');
  await allowed(D.push(viewer.at(`${relay}/viewerCandidates`), cand('viewer')), 'viewer 2: sends a network address for it');
  await canListen(host, relay, 'host: listens to that call');

  console.log('\n── live.html: other people cannot interfere ──');
  // `other` is signed in and watches; `guest` and `viewer` are in the live but are not the host.
  const snapshot = async () => JSON.stringify(await Promise.all(['liveRooms', 'liveConnections', 'guestRequests', 'guestSignaling', 'liveGuests', 'guestViewerSignaling'].map(k => see(host, `${k}/${room}`))));
  const calm = await snapshot();
  for (const [p, who] of [[other, 'another user'], [viewer, 'a viewer'], [guest, 'a guest']]) {
    await refused(D.update(p.at(`liveRooms/${room}`), { status: 'ended', isLive: false, endedAt: 1 }), `${who} cannot end the live`);
    await refused(D.remove(p.at(`liveRooms/${room}`)), `${who} cannot delete the room`);
    await refused(D.remove(p.at(`liveConnections/${room}`)), `${who} cannot hang up on all the viewers`);
    await refused(D.remove(p.at(`liveGuests/${room}`)), `${who} cannot empty the boxes`);
    await refused(D.remove(p.at(`guestSignaling/${room}`)), `${who} cannot hang up on all the guests`);
    await refused(D.remove(p.at(`guestRequests/${room}`)), `${who} cannot delete the requests`);
    await refused(D.remove(p.at(`guestViewerSignaling/${room}`)), `${who} cannot stop the guests' video`);
  }
  await refused(D.set(other.at(`liveRooms/${room}`), { ...creatorData, hostId: other.uid }), 'the room cannot be taken over');
  await refused(D.set(other.at(`liveRooms/${room}/title`), 'x'), 'the title cannot be changed');
  await refused(D.set(other.at(`liveRooms/${room}/hostId`), other.uid), 'the host cannot be changed');
  await refused(D.set(other.at(`liveRooms/${room}/viewers`), 9999), 'the viewer count cannot be made up');
  await refused(D.update(other.at(`liveRooms/${room}`), { guestLayout: 'float' }), 'the layout cannot be changed');
  await refused(D.onDisconnect(other.at(`liveRooms/${room}`)).update({ status: 'ended' }), 'ending the live cannot be armed for later');
  await refused(D.set(other.at(`liveRooms/${host.uid}_new`), creatorData), 'a room cannot be opened in the host\'s name');
  await refused(D.set(other.at(`liveRooms/${host.uid}`), creatorData), 'nor a live-room.html room');
  await refused(D.set(other.at(`liveRooms/${other.uid}_x`), { ...creatorData, roomId: `${other.uid}_x` }), 'nor can a user\'s own room name someone else as its host');

  await refused(D.set(other.at(`liveRooms/${room}/viewerPresence/${viewer.uid}`), { hb: 1 }), 'nobody can write another viewer\'s "watching"');
  await refused(D.remove(other.at(`liveRooms/${room}/viewerPresence/${viewer.uid}`)), 'nor remove it');
  await refused(D.remove(other.at(`liveRooms/${room}/viewerPresence`)), 'nor clear the audience');
  await refused(D.set(other.at(`liveRooms/${room}/likes`), 1000000), 'likes cannot jump');
  await refused(D.set(other.at(`liveRooms/${room}/likes`), 0), 'likes cannot be reset');
  await refused(D.set(other.at(`liveRooms/${room}/likes`), 1), 'likes cannot go down');
  await refused(D.set(other.at(`liveRooms/${room}/likes`), 'lots'), 'likes stay a number');
  await refused(D.remove(other.at(`liveRooms/${room}/likes`)), 'likes cannot be deleted');
  await refused(D.set(other.at(`liveRooms/${host.uid}_gone/likes`), 1), 'a room that is gone cannot be liked back into being');

  const slotOf = v => `liveConnections/${room}/viewers/${v.uid}`;
  await cantListen(other, `liveConnections/${room}`, 'nobody else can see the calls of a room');
  await cantListen(other, `liveConnections/${room}/viewers`, 'nor list its viewers\' calls');
  await cantListen(guest, slotOf(viewer), 'a viewer cannot see another viewer\'s call');
  await refused(D.set(other.at(slotOf(viewer)), { offer: sdp('offer', 'other') }), 'nobody can replace the host\'s offer to a viewer');
  await refused(D.set(other.at(`${slotOf(viewer)}/answer`), sdp('answer', 'other')), 'nobody can answer in a viewer\'s place');
  await refused(D.push(other.at(`${slotOf(viewer)}/hostCandidates`), cand('other')), 'nobody can add addresses to someone else\'s call');
  await refused(D.remove(other.at(slotOf(viewer))), 'nobody can hang up on a viewer');

  await cantListen(other, `guestRequests/${room}`, 'nobody else can list the box requests');
  await cantListen(viewer, `guestRequests/${room}/${guest.uid}`, 'nor read someone else\'s request');
  await refused(D.set(other.at(`guestRequests/${room}/${viewer.uid}`), ask(viewer)), 'nobody can ask for a box as someone else');
  await refused(D.set(other.at(`guestRequests/${room}/${other.uid}`), ask(viewer)), 'nor put someone else\'s id in their own request');
  await refused(D.remove(other.at(`guestRequests/${room}/${guest.uid}`)), 'nobody can delete someone else\'s request');
  await refused(D.set(other.at(`guestRequests/${room}/hostResponse`), 'accepted'), 'nobody can write a response for the host');

  await cantListen(other, sig, 'nobody else can see a guest\'s call');
  await cantListen(viewer, `guestSignaling/${room}`, 'nor list the guests\' calls');
  await refused(D.set(other.at(sig), { offer: sdp('offer', 'other') }), 'nobody can replace the host\'s offer to a guest');
  await refused(D.update(other.at(sig), { answer: sdp('answer', 'other') }), 'nobody can answer in the guest\'s place');
  await refused(D.set(other.at(`${sig}/removedByHost`), true), 'nobody else can throw a guest out');
  await refused(D.remove(other.at(sig)), 'nobody can hang up on a guest');
  await refused(D.update(guest.at(sig), { offer: sdp('offer', 'guest') }), 'the guest cannot rewrite the host\'s offer');

  const selfInvite = `guestSignaling/${room}/${other.uid}`, ownBox = `liveGuests/${room}/${other.uid}`;
  await refused(D.set(other.at(ownBox), { uid: other.uid, name: 'Other', camOn: true, micOn: true, joinedAt: 1, hb: 1 }), 'nobody gets into a box without the host\'s offer');
  await refused(D.set(other.at(`${selfInvite}/offer`), sdp('offer', 'other')), 'nor writes that offer themselves');
  await refused(D.set(other.at(selfInvite), { offer: sdp('offer', 'other') }), 'nor as a whole');
  await refused(D.update(other.at(box), { camOn: true }), 'nobody can change a guest\'s box');
  await refused(D.remove(other.at(box)), 'nobody can take a guest out of the list');
  await refused(D.update(other.at(`liveGuests/${room}/_host_`), { name: 'x' }), 'nobody can change the host\'s box');
  await refused(D.set(guest.at(box), { ...inBox, isHost: true }), 'a guest cannot pose as the host');
  await refused(D.set(guest.at(box), { ...inBox, uid: host.uid }), 'a guest cannot carry someone else\'s id');

  await cantListen(guest, relay, 'only the host and that viewer see the call that carries a guest\'s video');
  await cantListen(other, `guestViewerSignaling/${room}`, 'nobody else can list those calls');
  await refused(D.set(other.at(relay), { offer: sdp('offer', 'other') }), 'nobody can replace a guest\'s video for a viewer');
  await refused(D.remove(guest.at(relay)), 'nobody else can stop it');
  ok(await snapshot() === calm, 'after all of that the live is exactly as it was');

  // Anonymous and signed-out visitors: what they could do before, no more.
  ok((await see(anon, `liveRooms/${room}`))?.hostId === host.uid, 'anonymous viewer: still reads the room');
  await allowed(D.update(anon.at(slotOf(anon)), { sessionId: 'a' }), 'anonymous viewer: can still ask for the video');
  await allowed(D.remove(anon.at(slotOf(anon))), 'anonymous viewer: can still leave');
  await refused(D.set(anon.at(`liveRooms/${anon.uid}_x`), { ...creatorData, hostId: anon.uid }), 'anonymous viewer: still cannot open a room');
  await refused(D.set(anon.at(`liveRooms/${room}/likes`), 3), 'anonymous viewer: still cannot like');
  const out = signedOut();
  for (const k of ['liveRooms', 'liveConnections', 'guestRequests', 'guestSignaling', 'liveGuests', 'guestViewerSignaling']) ok(await see(out, `${k}/${room}`) === 'denied', `signed out: cannot read ${k}`);

  console.log('\n── live.html: removing, declining, leaving, ending ──');
  await allowed(D.set(host.at(`${sig}/removedByHost`), true), 'host: tells the guest they are removed');
  ok(await see(guest, `${sig}/removedByHost`) === true, 'guest: gets the message');
  await allowed(D.remove(host.at(`guestRequests/${room}/${guest.uid}`)), 'host: clears the guest\'s request');
  await allowed(D.remove(host.at(box)), 'host: takes the guest\'s box away');
  await refused(D.set(guest.at(box), inBox), 'guest: cannot put themselves back while the host\'s page is still clearing up');
  await refused(D.remove(guest.at(`${sig}/removedByHost`)), 'guest: nor take back being removed');
  await allowed(D.remove(host.at(`guestViewerSignaling/${room}/${guest.uid}`)), 'host: stops passing on the guest\'s video');
  await allowed(D.onDisconnect(guest.at(box)).cancel(), 'guest: cancels the armed leaving');
  await allowed(D.remove(guest.at(box)), 'guest: leaves the box');
  await allowed(D.remove(guest.at(sig)), 'guest: clears their call');
  await allowed(D.remove(guest.at(`guestRequests/${room}/${guest.uid}`)), 'guest: clears their request');
  await allowed(D.remove(host.at(sig)), 'host: clears the guest\'s call');
  await refused(D.set(guest.at(box), inBox), 'guest: is not back in the box without a new offer');
  await allowed(D.remove(guest.at(box)), 'guest: can always clear their own box');

  await allowed(D.set(viewer.at(`guestRequests/${room}/${viewer.uid}`), ask(viewer)), 'viewer 2: asks for a box');
  await allowed(D.update(host.at(`guestRequests/${room}/${viewer.uid}`), { status: 'declined' }), 'host: declines');
  await allowed(D.remove(host.at(`guestRequests/${room}/${viewer.uid}`)), 'host: clears the declined request');
  await allowed(D.remove(viewer.at(`guestRequests/${room}/${viewer.uid}`)), 'viewer 2: clears their own request');

  await allowed(D.onDisconnect(viewer.at(`liveRooms/${room}/viewerPresence/${viewer.uid}`)).cancel(), 'viewer 2: leaves: cancels the armed leaving');
  await allowed(D.remove(viewer.at(`liveRooms/${room}/viewerPresence/${viewer.uid}`)), 'viewer 2: leaves: no longer counted');
  await allowed(D.remove(viewer.at(slotOf(viewer))), 'viewer 2: leaves: hangs up');

  await allowed(D.onDisconnect(host.at(`liveRooms/${room}`)).cancel(), 'host: ends: cancels the armed end');
  await allowed(D.update(host.at(`liveRooms/${room}`), { status: 'ended', isLive: false, endedAt: Date.now() }), 'host: ends: marks the room ended');
  for (const k of ['liveConnections', 'guestViewerSignaling', 'guestRequests', 'guestSignaling', 'liveGuests']) await allowed(D.remove(host.at(`${k}/${room}`)), `host: ends: clears ${k}`);
  await allowed(D.remove(host.at(`liveRooms/${room}`)), 'host: ends: removes the room afterwards');

  console.log('\n── A phone loses its connection: the server cleans up by itself ──');
  const room2 = `${host.uid}_${RUN}b`, sig2 = `guestSignaling/${room2}/${guest.uid}`, box2 = `liveGuests/${room2}/${guest.uid}`;
  await D.set(host.at(`liveRooms/${room2}`), { ...creatorData, roomId: room2 });
  await D.onDisconnect(host.at(`liveRooms/${room2}`)).update({ status: 'ended', isLive: false, endedAt: D.serverTimestamp() });
  await D.set(host.at(`liveGuests/${room2}/_host_`), { uid: host.uid, name: 'Host', isHost: true, camOn: true, micOn: true });
  await D.onDisconnect(host.at(`liveGuests/${room2}`)).remove();
  await D.set(host.at(sig2), { offer: sdp('offer', 'host') });
  await D.set(guest.at(box2), inBox);
  await D.onDisconnect(guest.at(box2)).remove();
  await D.set(guest.at(`liveRooms/${room2}/viewerPresence/${guest.uid}`), { joinedAt: 1, hb: 1 });
  await D.onDisconnect(guest.at(`liveRooms/${room2}/viewerPresence/${guest.uid}`)).remove();
  await D.set(guest.at(`liveConnections/${room2}/viewers/${guest.uid}`), { sessionId: 'x' });
  await allowed(D.onDisconnect(guest.at(`liveConnections/${room2}/viewers/${guest.uid}`)).remove(), 'live-room.html: a viewer arms hanging up for when the connection is lost');
  // The host withdraws the offer first: the guest's own clean-up must still work.
  await D.remove(host.at(sig2));
  D.goOffline(guest.db);
  await wait(700);
  ok(await see(host, box2) === null, 'a guest drops out: their box is gone (even with the host\'s offer withdrawn)');
  ok(await see(host, `liveRooms/${room2}/viewerPresence`) === null, 'a viewer drops out: no longer counted');
  ok(await see(host, `liveConnections/${room2}`) === null, 'a viewer drops out: their call is gone');
  D.goOffline(host.db);
  await wait(700);
  const left = await see(viewer, `liveRooms/${room2}`);
  ok(left?.status === 'ended' && left?.isLive === false && typeof left?.endedAt === 'number', 'the host drops out: the live is marked ended');
  ok(await see(viewer, `liveGuests/${room2}`) === null, 'the host drops out: the boxes are gone');
  D.goOnline(host.db); D.goOnline(guest.db);
  await allowed(D.remove(host.at(`liveRooms/${room2}`)), 'the host is back and removes the old room');

  console.log('\n── live-room.html: the room id is the host\'s uid ──');
  const slot = `liveConnections/${host.uid}/viewers/${viewer.uid}`;
  await canListen(host, `liveConnections/${host.uid}/viewers`, 'host: listens for viewers');
  await allowed(D.update(viewer.at(slot), { sessionId: 's', viewerCandidates: {} }), 'viewer: asks for the video');
  await allowed(D.set(host.at(slot), { offer: sdp('offer', 'host'), hostCandidates: {}, viewerCandidates: {} }), 'host: sends the offer');
  ok((await see(viewer, slot))?.offer?.type === 'offer', 'viewer: reads the offer');
  await allowed(D.update(viewer.at(slot), { answer: sdp('answer', 'viewer'), viewerCandidates: {} }), 'viewer: answers');
  await allowed(D.push(viewer.at(`${slot}/viewerCandidates`), cand('viewer')), 'viewer: sends a network address');
  await cantListen(other, slot, 'nobody else can see that call');
  await refused(D.remove(other.at(`liveConnections/${host.uid}`)), 'nobody else can clear the room\'s calls');
  await allowed(D.remove(viewer.at(slot)), 'viewer: leaves');
  await allowed(D.remove(host.at(`liveConnections/${host.uid}`)), 'host: clears the room\'s calls at the end');

  console.log('\n── Accounts made from a social account have underscores in their id ──');
  const social = await person('Social', { uid: `snx_social_${RUN}AbCdEfGhIjKlMnOpQrSt` }), social2 = await person('Social two', { uid: `snx_social_${RUN}ZyXwVuTsRqPoNmLkJiHg` });
  const room3 = `${social.uid}_${RUN}`;
  await allowed(D.set(social.at(`liveRooms/${room3}`), { ...creatorData, roomId: room3, hostId: social.uid }), 'such a host opens a room');
  await canListen(social, `liveConnections/${room3}/viewers`, 'and listens for viewers');
  await allowed(D.update(social2.at(`liveConnections/${room3}/viewers/${social2.uid}`), { sessionId: 's' }), 'another such account watches');
  await refused(D.update(social2.at(`liveRooms/${room3}`), { status: 'ended' }), 'but cannot end the live');
  await refused(D.remove(social2.at(`liveConnections/${room3}`)), 'nor hang up on its viewers');
  await allowed(D.remove(social.at(`liveConnections/${room3}`)), 'the host clears the calls');
  await allowed(D.remove(social.at(`liveRooms/${room3}`)), 'and removes the room');

  console.log('\n── The paths no page uses, and the ones that keep their rules ──');
  for (const k of ['liveSignal', 'liveSignaling']) {
    await refused(D.set(host.at(`${k}/${room}/x`), 1), `${k}: closed for writing`);
    await cantListen(host, `${k}/${room}`, `${k}: closed for reading`);
  }
  await allowed(D.set(host.at(`users/${host.uid}/live`), true), 'users/{uid}: still their own');
  await refused(D.set(other.at(`users/${host.uid}/live`), false), 'users/{uid}: still nobody else\'s');
  await allowed(D.set(viewer.at(`livePresence/${host.uid}/viewers/${viewer.uid}`), { uid: viewer.uid, ts: 1 }), 'livePresence: a live-room.html viewer still counts');
  await refused(D.remove(other.at(`livePresence/${host.uid}`)), 'livePresence: still only the host clears it');
  await allowed(D.remove(host.at(`livePresence/${host.uid}`)), 'livePresence: the host clears it');
  await D.remove(host.at(`users/${host.uid}`));

  for (const p of people) D.goOffline(p.db);
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
