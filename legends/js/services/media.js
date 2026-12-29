/**
 * media.js — phone-to-phone live video for Legends (WebRTC mesh, no media server).
 *
 * Every phone in a live joins the room `legends_{hostUid}`:
 *   • Publishers (the host and seated co-hosts) send their camera + mic straight to
 *     every other phone in the room (viewers and the other publishers).
 *   • Viewers only receive. Viewer phones never connect to each other.
 * Signaling (offers / answers / ICE) goes through the Realtime Database:
 *   legendsMesh/{host}/peers/{uid}         presence, removed automatically on disconnect
 *   legendsMesh/{host}/signals/{to}/{id}   messages for one user, deleted once read
 * Who may send video is enforced by each receiver: media is only accepted from the host
 * or a co-host seated in the Firestore room doc (`policy.isPublisher`), a force-muted
 * co-host's audio is not played (`policy.isMuted`), and a co-host whose camera the host turned
 * off is not shown (`policy.isCamOff`). The co-host's own phone obeys too, also after a reload:
 * it sends neither until the host allows it again and the co-host turns it on themselves.
 * Who may WATCH is enforced by each sender: a viewer the moderators removed or blocked gets no
 * connection and no place in the queue (`policy.isRefused`), whatever their own app does.
 *
 * Capacity: each publisher uploads one copy per viewer, so video is limited to
 * MAX_VIDEO_VIEWERS viewers (first come, first served); later viewers can still chat.
 *
 * Weak connections: every viewer has their own connection to each publisher, so the browser's
 * congestion control lowers bitrate, resolution and frame rate for that viewer alone. Audio is
 * sent at high priority. A viewer in Data saver asks publishers for lighter video (presence
 * `lq`); a publisher in Data saver sends lighter video to everyone.
 * A phone that can't keep up (hot, old, or with many boxes) is treated like one in Data saver: watchStrain().
 * A phone on stage also measures its own internet and sends less while it is weak (watchNet, net-quality.js).
 * Recovery: when this phone's Realtime Database connection drops, its presence is removed on the
 * server, so the other phones drop their connections to it. Once it reconnects it joins again
 * with a new session and everyone reconnects; a seat on stage is never given up for it.
 * Connections stuck 'disconnected' for a few seconds restart ICE without waiting for 'failed'.
 *
 * Through Cloudflare (off unless the owner switched it on: shared/live-video.js, live-cloud.js): a phone on
 * stage sends its camera once, to Cloudflare, and says so in its presence (`cf`); phones that can watch that
 * way (`w`) get it from there, up to CLOUD_MAX_VIEWERS. Every pair of phones uses one way or the other, worked
 * out from the same presence on both sides, so anything that fails falls back to phone to phone by itself:
 * a camera that can't reach Cloudflare has no `cf`, a viewer who can't takes their `w` away.
 * It doesn't stay that way: a phone on stage keeps trying quietly (also when the owner switches Cloudflare on
 * while it is live), and the others follow through its presence. A viewer whose picture works is left alone; one
 * who can't connect phone to phone either tries Cloudflare again.
 *
 * The LiveStage API (participants with Track-like objects that have attach()/detach())
 * is what live-room.js and battle-ui.js render from.
 */
import { auth, rtdb, db } from '../core/firebase.js';
import { doc, onSnapshot, dbRef, dbSet, dbRemove, dbPush, onValue, onChildAdded, onDisconnect } from '../core/fb.js';
import { WORKER_URL, EMULATOR } from '../core/config.js';
import { adaptive, policy as perfPolicy, isSaver, isLight, phoneIsBusy } from '../core/adaptive.js';
import { CLOUD_MAX_VIEWERS, STAGE, LITE_BITRATE, boxBitrate, cloudAllowed, sendsCloud, viaCloud, queuePlace } from '../../shared/live-video.js';
import { rtc, sendToCloud, watchFromCloud, watchingPc } from './live-cloud.js';
import { h264IsEasier, picturesMade } from './video-type.js';
import { micFor, soundBitrate } from './sound.js';
import { VIDEO, openCamera, takeCamera } from './camera.js';
import { NET_EVERY, NET_LIMITS, netMeter, readNet } from './net-quality.js';

export class LiveUnavailableError extends Error {}

export const MAX_VIDEO_VIEWERS = 12;
const VIDEO_SAVER_BITRATE = 350_000; // this phone is in Data saver
const SAVER_FPS = 15, FULL_FPS = 30, BOXES_FPS = 20; // four or more cameras: every phone draws them all, so fewer pictures of each
const PICTURES_EVERY = 4000, PICTURES_NONE = 2; // H.264 that makes no picture this often in a row: back to the usual type
const STRAIN_EVERY = 10000, STRAIN_TIMES = 3; // a phone that can't keep up this often in a row gets less to do (watchStrain)
const ICE_RESTART_AFTER = 5000;      // 'disconnected' this long → restart ICE (don't wait for 'failed')
const NET_MOVED = [1500, 3500];      // Wi-Fi ↔ mobile data: what broke is made again this soon
const CLOUD_TRIES = 3;               // then this phone goes on phone to phone
const CLOUD_LATER = [5000, 10000, 20000, 40000, 60000]; // … and tries again after this long
const CLOUD_STEADY = 60000;          // up this long: the next loss starts from the first of those again
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

/* ── ICE servers: STUN, plus Cloudflare TURN when the Worker has it configured ── */
let iceCache = null, iceAsked = null;
function iceServers() {
  if (iceCache && iceCache.exp > Date.now()) return Promise.resolve(iceCache.servers);
  return iceAsked ||= askIce().finally(() => { iceAsked = null; });
}
/** Asked for ahead of time (the Live Feed, a live that is opening), so the picture doesn't wait for it. */
export const warmUp = () => { if (auth.currentUser) iceServers().catch(() => {}); };
async function askIce() {
  // Two tries, 8 s each. A STUN-only fallback is kept for a minute only, so a phone that needs
  // TURN gets it on its next join instead of half an hour later.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${WORKER_URL}/legends/ice`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: await auth.currentUser.getIdToken() }),
        signal: AbortSignal.timeout?.(8000),
      });
      if (r.ok) {
        const d = await r.json();
        const servers = Array.isArray(d.iceServers) && d.iceServers.length ? d.iceServers : STUN;
        iceCache = { servers, cloud: d.cloud === true, exp: Date.now() + 30 * 60 * 1000 };
        return servers;
      }
      if (r.status < 500) break; // not something a retry fixes
    } catch { /* offline, timed out: try again */ }
    if (attempt === 0) await new Promise(r => setTimeout(r, 1000));
  }
  iceCache = { servers: STUN, exp: Date.now() + 60 * 1000 };
  return STUN;
}

/* ── Track wrapper: same shape the views used with LiveKit (sid, attach, detach) ── */
const wraps = new WeakMap();
function wrap(track, stage) {
  let w = wraps.get(track);
  if (w) return w;
  w = {
    sid: track.id, kind: track.kind, mediaStreamTrack: track,
    attach() {
      const el = document.createElement(track.kind === 'video' ? 'video' : 'audio');
      el.autoplay = true; el.playsInline = true;
      if (track.kind === 'video') el.muted = true;
      el.srcObject = new MediaStream([track]);
      if (track.kind === 'audio') stage._audioEls.add(el);
      el.play().catch(() => { if (track.kind === 'audio') stage.onState('audio-blocked'); });
      return el;
    },
    detach(el) { if (!el) return; el.srcObject = null; stage._audioEls.delete(el); },
  };
  wraps.set(track, w);
  return w;
}

const newSession = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/**
 * LiveStage — this phone's connection to one live room.
 * onUpdate(participants[]) fires whenever tracks / mute / connection state change.
 * participant: { identity, isLocal, video, audio, micOn, camOn, quality, speaking, publishing }
 * onState(s): 'connected' | 'audio-blocked' | 'full' | 'disconnected'
 * policy: { isPublisher(uid), isMuted(uid), isCamOff(uid), isRefused(uid, session) } — defaults to "only the host publishes".
 */
export class LiveStage {
  constructor({ onUpdate, onState, policy } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.onState = onState || (() => {});
    this.policy = { isPublisher: uid => uid === this.host, isMuted: () => false, isCamOff: () => false, isRefused: () => false, ...(policy || {}) };
    this.facing = 'user'; this.publishing = false; this.active = false; this.full = false;
    this.peers = new Map();   // uid → presence { session, publish, cam, mic, ts }
    this.conns = new Map();   // uid → connection state
    this.early = [];          // signals that arrived before the sender's presence
    this.local = { stream: null, audio: null, video: null };
    this.camState = false; this.micState = false;
    this._audioEls = new Set(); this._unsubs = []; this._queues = new Map(); // sender uid → promise chain
    if (EMULATOR) (window.__legendsStages ||= []).push(this); // local test diagnostics only
  }

  async connect(roomName, { publish = false } = {}) {
    await this.disconnect();
    const me = auth.currentUser?.uid;
    if (!me) throw new Error('Sign in first.');
    this.me = me; this.roomName = roomName; this.host = roomName.replace(/^legends_/, '');
    this.session = newSession(); this.joinedAt = Date.now();
    const run = this._run = {}, stopped = () => this._run !== run; // left while it was still connecting
    // My own picture first: it needs nobody else, and mustn't wait for the connection.
    const mine = c => {
      const { stream } = c; this.sound = c.mode;
      this.local = { stream, audio: stream.getAudioTracks()[0] || null, video: stream.getVideoTracks()[0] || null };
      this.publishing = true;
      // What the host switched off on this co-host's seat stays off from the first moment.
      this.camState = !!this.local.video && !this.policy.isCamOff(me);
      this.micState = !!this.local.audio && !this.policy.isMuted(me);
      if (this.local.video) this.local.video.enabled = this.camState;
      if (this.local.audio) this.local.audio.enabled = this.micState;
      this.emit();
    };
    const ready = publish ? takeCamera() : null;
    if (ready) mine(ready);
    this.ice = await iceServers();
    if (stopped()) throw new LiveUnavailableError('Cancelled.');
    this.cloudOk = !!iceCache?.cloud; this.cloudWait = new Map(); this.seen = new Map(); this.dropped = new Set();
    if (publish && !ready) {
      let camera;
      try { camera = await openCamera(this.facing); }
      catch (e) {
        console.warn('[stage] media permission', e);
        throw Object.assign(e, { userMessage: 'Camera/microphone permission is needed to go on stage.' });
      }
      if (stopped()) { camera.stream.getTracks().forEach(t => t.stop()); throw new LiveUnavailableError('Cancelled.'); }
      mine(camera);
    }
    // Before the others see me: they should ask Cloudflare for my camera from the start.
    if (publish && this.cloudOk) { const mine = this.session; await this.startSending(); if (this.session !== mine || !this.local.stream) throw new LiveUnavailableError('Cancelled.'); }
    const base = `legendsMesh/${this.host}`;
    this.meRef = dbRef(rtdb, `${base}/peers/${me}`);
    try {
      // Sent together: they arrive in this order, and only the last answer is worth waiting for.
      await Promise.all([
        dbRemove(dbRef(rtdb, `${base}/signals/${me}`)).catch(() => {}), // stale inbox
        onDisconnect(this.meRef).remove(),
        dbSet(this.meRef, this.presence()),
      ]);
    } catch (e) {
      this.stopSending(); this.stopLocal(); this.meRef = null;
      throw new LiveUnavailableError(/permission/i.test(e.message || '')
        ? 'Live video is blocked by the Realtime Database rules — deploy database-wave.rules.json.'
        : 'Could not reach the live video service.');
    }
    this.active = true;
    if (this.sending && this.sending.pc.connectionState !== 'connected') this.sendAgain();
    // The owner's switch: a camera that isn't going through Cloudflare starts to as soon as it may.
    if (publish) this._unsubs.push(onSnapshot(doc(db, 'siteSettings', 'liveVideo'), s => {
      const may = cloudAllowed(s.data(), this.host, this.policy.startedAt?.());
      if (may && !this.maySend) this._laterN = 0;
      this.maySend = may; this.cloudLater();
    }, () => {}));
    this.cloudLater();
    this._unsubs.push(onValue(dbRef(rtdb, `${base}/peers`), s => {
      this.peers = new Map(Object.entries(s.val() || {}));
      // Our presence is gone while we're connected (removed by the server for an earlier
      // connection of ours that dropped): join again. Another session of ours in its place
      // (same account in another tab) is left alone.
      if (this.active && this._rtdbUp !== false && !this.peers.has(this.me)) this.scheduleRejoin(1000);
      this.reconcile();
    }, e => console.warn('[mesh] peers', e.message)));
    // This phone's Realtime Database connection: after it drops and comes back, join again.
    this._unsubs.push(onValue(dbRef(rtdb, '.info/connected'), s => {
      const up = s.val() === true;
      if (!up) { if (this._rtdbUp) this._dropped = true; this._rtdbUp = false; return; }
      this._rtdbUp = true;
      if (this._dropped) { this._dropped = false; this.scheduleRejoin(1000); }
    }));
    // Back online, or the performance mode changed: restart stuck connections, re-tune video.
    const onOnline = () => { this.restartStuck(true); this.restartCloud(); };
    window.addEventListener('online', onOnline);
    this._unsubs.push(() => window.removeEventListener('online', onOnline));
    this.watchStrain(); this.watchNet();
    let lowQ = this.light(), saver = this.easy();
    this._unsubs.push(adaptive.subscribe(() => {
      const nextLowQ = this.light(), nextSaver = this.easy();
      if (nextLowQ !== lowQ) {
        lowQ = nextLowQ; this.askAgain();
      }
      if (nextSaver !== saver) { saver = nextSaver; this.tuneSenders(); }
    }));
    this._unsubs.push(onChildAdded(dbRef(rtdb, `${base}/signals/${me}`), s => {
      const m = s.val(); dbRemove(s.ref).catch(() => {});
      if (m) m.got = Date.now(); // by this phone's clock: the sender's own (m.t) can be minutes off
      this.enqueue(m);
    }, e => console.warn('[mesh] inbox', e.message)));
    this.onState('connected');
    this.emit();
    return this;
  }

  presence() {
    const p = { session: this.session, publish: this.publishing, cam: !!this.camState, mic: !!this.micState, ts: this.joinedAt };
    if (this.cloudOk) p.w = 1;
    if (this.sending) p.cf = this.sending.cf;
    if (!this.publishing && this.light()) p.lq = true; // Data saver: lighter video, please
    return p;
  }
  pushPresence() { if (this.meRef && this.active) dbSet(this.meRef, this.presence()).catch(() => {}); }

  /* ── Recovery after this phone's Realtime Database connection dropped ── */
  scheduleRejoin(ms) {
    if (!this.active || this._rejoinTimer || this._rejoining) return;
    this._rejoinTimer = setTimeout(() => { this._rejoinTimer = null; this.rejoin(); }, ms);
  }
  /** Join again with a new session: the server removed our presence when the old connection
   *  dropped, so the other phones have closed their connections to us. Our place in the video
   *  queue (joinedAt) and our seat are kept; only the connections are made afresh. */
  async rejoin() {
    if (!this.active || this._rejoining || !this.meRef || this._rtdbUp === false) return;
    this._rejoining = true;
    let failed = false;
    try {
      for (const [uid, c] of [...this.conns]) if (!c.cloud) this.closeConn(uid); // Cloudflare's don't depend on it
      this.early = [];
      this.session = newSession();
      this.ice = await iceServers();
      if (!this.active || !this.meRef) return;
      await onDisconnect(this.meRef).remove();
      await dbSet(this.meRef, this.presence());
      this._rejoinFails = 0;
      this.rejoins = (this.rejoins || 0) + 1; // diagnostics
    } catch (e) {
      console.warn('[mesh] rejoin', e?.message || e);
      failed = true;
    } finally {
      this._rejoining = false;
    }
    if (!this.active) return;
    if (failed) {
      this._rejoinFails = (this._rejoinFails || 0) + 1;
      this.scheduleRejoin(Math.min(30000, 2000 * 2 ** Math.min(this._rejoinFails, 4)));
    } else this.reconcile();
  }
  /** Restart ICE on the connections we offer for that aren't connected (all of them = after the
   *  browser was offline). The other side never restarts: offers only ever come from one side. */
  restartStuck(all = false) {
    if (!this.active) return;
    for (const c of this.conns.values()) {
      const st = c.pc.connectionState;
      if (c.cloud || !this.isOfferer(c.uid) || st === 'connected' || st === 'new' || st === 'closed') continue;
      if (all || st === 'disconnected' || st === 'failed') this.makeOffer(c, { restart: true });
    }
  }

  /* ── Who connects to whom ── */
  isPub(uid) { const p = this.peers.get(uid); return !!p?.publish && this.policy.isPublisher(uid); }
  /** On that live's stage, whether or not this phone takes their video (the guests of a linked live): not in the viewers' queue. */
  onStage(uid) { return !!this.peers.get(uid)?.publish && (this.policy.isOnStage || this.policy.isPublisher)(uid); }
  amPub() { return this.publishing && this.policy.isPublisher(this.me); }
  /** A viewer who was removed from this live, or blocked from it. */
  isRefused(uid) { return uid !== this.me && !this.isPub(uid) && this.policy.isRefused(uid, this.peers.get(uid)?.session); }
  /** What a phone says about itself; for my own, what is true now (the database may still have the old one). */
  said(uid) {
    if (uid !== this.me) return this.peers.get(uid);
    return this.peers.has(uid) ? { ...this.peers.get(uid), w: this.cloudOk ? 1 : 0, cf: this.sending?.cf || null } : undefined;
  }
  /** Does `to` get `from`'s video through Cloudflare? Else phone to phone. */
  cloud(from, to) { return viaCloud(this.said(from), this.said(to), this.isPub(to)); }
  /** Is there still a place for this viewer to see `from`'s camera? */
  hasPlace(uid, from) {
    const line = this.peers.has(this.me) ? new Map(this.peers).set(this.me, this.said(this.me)) : this.peers;
    return queuePlace(line, uid, from, u => this.onStage(u), u => this.isRefused(u)) < (this.cloud(from, uid) ? CLOUD_MAX_VIEWERS : MAX_VIDEO_VIEWERS);
  }
  wanted(uid) {
    if (uid === this.me || !this.peers.has(uid)) return false;
    const mePub = this.amPub(), themPub = this.isPub(uid);
    if (!mePub && !themPub) return false;           // viewers don't connect to each other
    if (!mePub) return this.hasPlace(this.me, uid);
    if (!themPub) return !this.cloud(this.me, uid) && this.hasPlace(uid, this.me); // a refused viewer has no place at all
    return true;                                     // publisher ↔ publisher
  }
  /** Re-check connections (call when presence or the room's seats change). */
  reconcile() {
    if (!this.active) return;
    for (const [uid, c] of [...this.conns]) {
      const p = this.peers.get(uid);
      const way = this.cloud(uid, this.me);
      if (!p || !this.wanted(uid) || way !== !!c.cloud || (way ? p.cf.s !== c.cloud : p.session !== c.remoteSession)) this.closeConn(uid);
    }
    for (const uid of this.peers.keys()) {
      if (this.conns.has(uid) || !this.wanted(uid)) continue;
      if (this.cloud(uid, this.me)) this.openCloud(uid); else this.openConn(uid);
    }
    this.dropRefused();
    const pubs = this.amPub() ? [] : [...this.peers.keys()].filter(u => this.isPub(u));
    this.limit = pubs.some(u => this.cloud(u, this.me)) ? CLOUD_MAX_VIEWERS : MAX_VIDEO_VIEWERS;
    const full = pubs.length > 0 && (pubs.every(u => !this.wanted(u)) || !!this.toldFull);
    if (full !== this.full) { this.full = full; if (full) this.onState('full'); }
    this.tuneSenders();
    this.cloudLater();
    this.replayEarly();
    this.emit();
  }
  /** Replay signals that arrived before we were ready for them (sender's presence not seen yet,
   *  or the room's seats not updated yet). Also runs on a timer while any are waiting, since
   *  the update that makes them usable may have arrived before they did. Dropped after 30 s. */
  replayEarly() {
    const now = Date.now(), early = this.early; this.early = [];
    const done = [];
    for (const m of early) if (now - m.got < 30000) done.push(this.enqueue(m));
    Promise.all(done).then(() => {
      if (this.active && this.early.length && !this._earlyTimer) {
        this._earlyTimer = setTimeout(() => { this._earlyTimer = null; if (this.active) this.reconcile(); }, 2000);
      }
    });
  }
  /** Messages from one phone are handled in order; different phones don't wait on each other. */
  enqueue(m) {
    const key = m?.from || '?';
    const next = (this._queues.get(key) || Promise.resolve())
      .then(() => this.handleSignal(m))
      .catch(e => console.warn('[mesh] signal', e?.message || e));
    this._queues.set(key, next);
    return next;
  }
  /** A WebRTC operation on a connection that gets closed meanwhile never settles (per spec),
   *  so every await on a connection gives up when it closes, or after 10 s. */
  guard(c, promise) {
    let timer;
    return Promise.race([
      promise,
      c.closed,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('webrtc step timed out')), 10000); }),
    ]).finally(() => clearTimeout(timer));
  }

  /** Exactly one side of each pair makes the offer, so offers never collide: the side that
   *  sends video (if only one does), else the smaller uid. Connections are never renegotiated
   *  (role switches open new ones; flip camera uses replaceTrack; mute uses track.enabled). */
  isOfferer(uid) {
    const a = this.amPub(), b = this.isPub(uid);
    return a !== b ? a : this.me < uid;
  }
  openConn(uid, { answerer = false } = {}) {
    const p = this.peers.get(uid);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    pc.peerUid = uid; // diagnostics only
    const c = { uid, pc, remoteSession: p.session, pendingIce: [] };
    c.closed = new Promise((_, reject) => { c.markClosed = () => reject(new Error('connection closed')); });
    c.closed.catch(() => {});
    this.conns.set(uid, c);
    if (this.amPub()) {
      for (const t of [this.local.audio, this.local.video]) {
        if (!t) continue;
        pc.addTrack(t, this.local.stream);
      }
    }
    pc.onicecandidate = e => { if (e.candidate) this.signal(c, 'ice', e.candidate.toJSON()); };
    // Which incoming track is shown is read from the negotiated transceivers (receivedTrack).
    pc.ontrack = e => { e.track.onunmute = () => this.emit(); e.track.onended = () => this.emit(); this.emit(); };
    pc.onsignalingstatechange = () => { if (pc.signalingState === 'stable') this.tuneSenders(); this.emit(); };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState, mine = this.conns.get(uid) === c && this.isOfferer(uid);
      clearTimeout(c.stuckTimer);
      if (st === 'failed' && mine) this.makeOffer(c, { restart: true });
      // Still 'disconnected' a few seconds later (a network change, say): restart ICE now.
      if (st === 'disconnected' && mine) c.stuckTimer = setTimeout(() => {
        if (this.conns.get(uid) === c && pc.connectionState === 'disconnected') this.makeOffer(c, { restart: true });
      }, ICE_RESTART_AFTER);
      this.emit();
    };
    if (!answerer && this.isOfferer(uid)) this.makeOffer(c);
    return c;
  }
  /* ── Through Cloudflare ── */
  /** The two sizes of my video. Three or more on stage: the boxes are small, so both are smaller. */
  /** This phone is in Data saver, is an older one (core/adaptive.js), or can't keep up (watchStrain). */
  easy() { return isSaver() || isLight() || !!this.strained; }
  /** A viewer's: lighter video, please. */
  light() { return perfPolicy().liveLowQuality || isLight() || !!this.strained; }
  fps(pubs) { return Math.min(this.easy() ? SAVER_FPS : pubs >= 4 ? BOXES_FPS : FULL_FPS, NET_LIMITS[this.net]?.fps ?? Infinity); }
  /** The most my video may take: the live's, this phone's and my internet's limit. */
  most(pubs) { return Math.min(boxBitrate(pubs), this.easy() ? VIDEO_SAVER_BITRATE : Infinity, NET_LIMITS[this.net]?.video ?? Infinity); }
  /**
   * A hot or busy phone falls behind: the browser says its processor holds the sending back, or a good part of
   * the pictures that arrive are dropped before they are shown. Three times in a row, half a minute: this phone sends
   * and asks for less, for the rest of this live (going back and forth would only heat it again).
   */
  watchStrain() {
    this.health = 'ok'; // for services/phone-health.js: 'ok' | 'busy' (behind just now) | 'bad' (behind for half a minute)
    let bad = 0, good = 0; const before = new Map();
    const t = setInterval(async () => {
      if (!this.active || document.hidden) { bad = 0; before.clear(); return; }
      let behind = false, got = 0, dropped = 0;
      for (const pc of [this.sending?.pc, ...[...this.conns.values()].map(c => c.pc)]) {
        if (!pc || pc.connectionState !== 'connected') continue;
        (await pc.getStats().catch(() => new Map())).forEach(r => {
          if (r.kind !== 'video') return;
          if (r.type === 'outbound-rtp' && r.qualityLimitationReason === 'cpu') behind = true;
          if (r.type !== 'inbound-rtp') return;
          const was = before.get(r.id), g = r.framesReceived || 0, d = r.framesDropped || 0;
          before.set(r.id, { g, d });
          if (was && g >= was.g && d >= was.d) { got += g - was.g; dropped += d - was.d; }
        });
      }
      const slow = behind || (got > 50 && dropped / got > 0.25);
      bad = slow ? bad + 1 : 0; good = slow ? 0 : good + 1;
      if (bad >= STRAIN_TIMES) this.health = 'bad';
      else if (this.health !== 'bad' || good >= STRAIN_TIMES) this.health = slow ? 'busy' : 'ok';
      if (bad < STRAIN_TIMES || this.easy() || !this.active) return; // (easy: it has less to do already)
      this.strained = true; phoneIsBusy(); // (the subscription in connect() asks for less, and sends less)
      if (!isLight()) { this.askAgain(); this.tuneSenders(); } // High performance was chosen: this live only
    }, STRAIN_EVERY);
    this._unsubs.push(() => clearInterval(t));
  }
  /** My internet, measured while I'm on stage: lighter video while it is weak, back to the usual when it is good again. */
  watchNet() {
    this.net = 'good';
    if (this.publishing) {
      const meter = netMeter(); let before = new Map(), busy = false;
      const t = setInterval(async () => {
        if (!this.active || busy) return;
        if (document.hidden) { before = new Map(); return; }
        busy = true;
        const seen = await readNet(this.sending ? [this.sending.pc] : [...this.conns.values()].map(c => c.pc), before).finally(() => { busy = false; });
        if (!seen || !this.active) return;
        const level = meter.look(seen);
        if (level === this.net) return;
        const was = this.net; this.net = level;
        this.tuneSenders(); this.emit(); this.onState(level === 'bad' ? 'net-bad' : was === 'bad' ? 'net-better' : 'net');
      }, NET_EVERY);
      this._unsubs.push(() => clearInterval(t));
    }
    const link = navigator.connection; let type = link?.type;
    if (!link?.addEventListener) return;
    let timers = [];
    const moved = () => {
      if (link.type === type) return;
      type = link.type; timers.forEach(clearTimeout);
      timers = NET_MOVED.map(ms => setTimeout(() => { if (this.active && navigator.onLine !== false) { this.restartStuck(); this.restartCloud(); } }, ms));
    };
    link.addEventListener('change', moved);
    this._unsubs.push(() => { link.removeEventListener('change', moved); timers.forEach(clearTimeout); });
  }
  /** Bits a second for my microphone, now. */
  soundRate() { return Math.min(soundBitrate(this.sound), NET_LIMITS[this.net]?.[this.sound === 'music' ? 'music' : 'voice'] ?? Infinity); }
  /** What this phone is doing now, for services/phone-health.js. */
  load() {
    const sends = this.publishing && !!this.camState, direct = [...this.conns.values()].filter(c => !c.cloud && c.pc?.connectionState === 'connected').length;
    return { s: this.health || 'ok', cams: this.cameras(), out: sends ? (this.sending ? 1 : 0) + direct : 0, light: this.light() || this.easy() };
  }
  /** What I ask for changed (lighter video, or not): the others are told, and Cloudflare is asked for the other size. */
  askAgain() {
    this.pushPresence();
    for (const [uid, c] of [...this.conns]) if (c.cloud) this.closeConn(uid);
    this.reconcile();
  }
  /** How many cameras share the screen with mine when it is one of the small ones (a guest while two lives are linked); 0: count this live's own. */
  setBoxes(n) { if (n !== this.boxes) { this.boxes = n; if (this.active) this.tuneSenders(); } }
  sizes() {
    const pubs = this.cameras(), small = pubs >= 3 || this.net === 'bad', lite = NET_LIMITS[this.net];
    const maxFramerate = this.fps(pubs), top = this.most(pubs);
    return [{ rid: 'a', scaleResolutionDownBy: small ? 2 : 1, maxBitrate: top, maxFramerate }, { rid: 'b', scaleResolutionDownBy: small ? 4 : 2, maxBitrate: Math.min(LITE_BITRATE, lite?.small ?? Infinity), maxFramerate: Math.min(SAVER_FPS, maxFramerate) }];
  }
  /** Sends my camera to Cloudflare. Not possible (switched off for this live, no way there): phone to phone. */
  async startSending() {
    const of = this.session, stream = this.local.stream;
    let s = null;
    const h264 = !this.noH264 && await h264IsEasier();
    try { s = await sendToCloud({ host: this.host, ice: this.ice, stream, audio: this.local.audio, video: this.local.video, sizes: this.sizes(), h264 }); }
    catch (e) { if (e.code !== 'off') console.warn('[cloud] send', e.code || e.message); this._sendCode = e.code; return false; }
    if (this.local.stream !== stream || (!this.active && this.session !== of)) { s.pc.close(); return false; } // left meanwhile
    this.stopSending();
    this.sending = s;
    if (h264) this.watchPictures(s);
    s.steady = setTimeout(() => { if (this.sending === s) this._laterN = 0; }, CLOUD_STEADY);
    // The camera was flipped, or the microphone changed, while it connected
    for (const x of s.pc.getSenders()) { const now = x.track && this.local[x.track.kind]; if (now && x.track !== now) x.replaceTrack(now).catch(() => {}); }
    s.pc.addEventListener('connectionstatechange', () => {
      clearTimeout(s.stuck);
      if (this.sending !== s) return;
      if (s.pc.connectionState === 'failed') this.sendAgain();
      if (s.pc.connectionState === 'disconnected') s.stuck = setTimeout(() => { if (this.sending === s && s.pc.connectionState !== 'connected') this.sendAgain(); }, ICE_RESTART_AFTER);
    });
    return true;
  }
  /** Some phones promise H.264 and then send nothing. The others would see a black box: a new connection with the usual type. */
  watchPictures(s) {
    let last = 0, none = 0;
    s.pictures = setInterval(async () => {
      if (this.sending !== s) return clearInterval(s.pictures);
      // Nothing to judge by: in the background, camera off or taken by a call, or not connected.
      if (document.hidden || !this.camState || !this.local.video || this.local.video.muted || s.pc.connectionState !== 'connected') { none = 0; return; }
      const { made, h264 } = await picturesMade(s.pc).catch(() => ({ made: last + 1, h264: true }));
      if (this.sending !== s) return;
      if (made && !h264) return clearInterval(s.pictures); // Cloudflare picked another type
      none = made > last ? 0 : none + 1; last = made;
      if (none < PICTURES_NONE) return;
      clearInterval(s.pictures);
      console.warn('[cloud] h264 makes no pictures');
      this.noH264 = true; this.sendAgain();
    }, PICTURES_EVERY);
  }
  /** Is there a reason to try Cloudflare again? My camera isn't going through it; or somebody's is, and I can't see them phone to phone. */
  cloudMissing() {
    if (!this.active) return false;
    if (this.publishing && !this.sending) return !!this.maySend;
    return !this.cloudOk && [...this.peers.keys()].some(u => sendsCloud(this.peers.get(u)) && this.wanted(u) && this.conns.get(u)?.pc.connectionState !== 'connected');
  }
  /** Tries again after a while, longer each time, until there is no reason to. Nothing that works is touched before Cloudflare does. */
  cloudLater() {
    if (this._later || this._again || !this.cloudMissing()) return;
    const n = this._laterN || 0; this._laterN = n + 1;
    this._later = setTimeout(async () => {
      const mine = this.session;
      if (this.cloudMissing()) {
        const ice = await iceServers(); // the Worker may not have answered when this phone joined
        if (!this.active || this.session !== mine) { this._later = null; return this.cloudLater(); }
        if (iceCache?.cloud) {
          this.ice = ice;
          if (this.publishing && !this.sending && !this._again) {
            this._again = true;
            try { if (await this.startSending()) { this.cloudOk = true; this.cloudWait.clear(); } } finally { this._again = false; }
          } else if (!this.cloudOk) { this.cloudOk = true; this.cloudWait.clear(); }
        }
      }
      this._later = null;
      if (this.active) { this.pushPresence(); this.reconcile(); }
    }, CLOUD_LATER[Math.min(n, CLOUD_LATER.length - 1)]);
  }
  /** The connection to Cloudflare was lost: a new one, and the others follow through my presence. */
  async sendAgain() {
    if (!this.active || !this.publishing || this._again) return;
    this._again = true;
    try {
      for (let i = 0; i < CLOUD_TRIES && this.active; i++) {
        if (await this.startSending()) return;
        if (this._sendCode === 'off' || this._sendCode === 'not_on_stage') break;
        await new Promise(r => setTimeout(r, 1500 * (i + 1)));
      }
      if (this.active) this.stopSending(); // phone to phone from here
    } finally {
      this._again = false;
      if (this.active) { this.pushPresence(); this.reconcile(); }
    }
  }
  stopSending() { const s = this.sending; this.sending = null; if (s) { clearTimeout(s.stuck); clearTimeout(s.steady); clearInterval(s.pictures); try { s.pc.close(); } catch {} } }
  /** Back online: what goes through Cloudflare and isn't connected is made again. */
  restartCloud() {
    if (!this.active) return;
    if (this.sending && this.sending.pc.connectionState !== 'connected') this.sendAgain();
    for (const c of [...this.conns.values()]) if (c.cloud && c.wasUp && c.pc.connectionState !== 'connected') this.cloudLost(c, 'offline');
  }
  openCloud(uid) {
    const w = this.cloudWait.get(uid);
    if (w && w.until > Date.now()) return;
    const p = this.peers.get(uid), pc = watchingPc(this.ice);
    pc.peerUid = uid; // diagnostics only
    const c = { uid, pc, remoteSession: p.session, cloud: p.cf.s, pendingIce: [], markClosed() {} };
    this.conns.set(uid, c);
    pc.ontrack = e => { e.track.onunmute = () => this.emit(); e.track.onended = () => this.emit(); this.emit(); };
    pc.onsignalingstatechange = () => this.emit();
    pc.onconnectionstatechange = () => {
      clearTimeout(c.stuckTimer);
      if (this.conns.get(uid) !== c) return;
      if (pc.connectionState === 'connected') { c.wasUp = true; c.stuckTimer = setTimeout(() => this.cloudWait.delete(uid), 10000); }
      if (c.wasUp && pc.connectionState === 'failed') return this.cloudLost(c, 'failed');
      if (c.wasUp && pc.connectionState === 'disconnected') c.stuckTimer = setTimeout(() => { if (pc.connectionState !== 'connected') this.cloudLost(c, 'disconnected'); }, ICE_RESTART_AFTER);
      this.emit();
    };
    watchFromCloud(pc, { host: this.host, from: uid, lite: this.light() })
      .then(() => { if (this.toldFull) { this.toldFull = false; this.full = false; this.onState('connected'); } })
      .catch(e => this.cloudLost(c, e.code || e.message));
    this.emit();
  }
  /** Not connected, or not any more: try again a few times, then phone to phone. */
  cloudLost(c, code) {
    if (this.conns.get(c.uid) !== c) return; // closed on purpose
    this.closeConn(c.uid);
    if (!this.active) return;
    const n = this.cloudWait.get(c.uid)?.n || 0;
    let ms = 1000 * 2 ** Math.min(n, 4), next = n + 1;
    if (code === 'full') { this.toldFull = true; ms = 15000; next = n; }   // the Worker counts too: ask again later
    else if (code === 'blocked') ms = 60000;
    else {
      console.warn('[cloud] watch', code);
      if (code === 'not_ready') next = n + 0.34;                  // their camera is still on its way
      if (code === 'off' || next >= CLOUD_TRIES) { this.cloudOk = false; this.cloudWait.clear(); this.pushPresence(); return this.reconcile(); }
    }
    this.cloudWait.set(c.uid, { n: next, until: Date.now() + ms });
    setTimeout(() => { if (this.active) this.reconcile(); }, ms + 20);
    this.reconcile();
  }
  /** The host's phone has Cloudflare cut off whoever was removed: here no phone sends to them, so none can stop. */
  dropRefused() {
    if (this.me !== this.host || !this.sending) return;
    for (const [uid, p] of this.peers) if (!this.isPub(uid)) this.seen.set(uid, p.session);
    const out = [...this.seen].filter(([uid, s]) => !this.isPub(uid) && this.policy.isRefused(uid, s) && !this.dropped.has(`${uid}:${s}`));
    if (!out.length) return;
    out.forEach(([uid, s]) => this.dropped.add(`${uid}:${s}`));
    rtc('drop', { host: this.host, uids: out.map(([uid]) => uid) }).catch(e => {
      console.warn('[cloud] drop', e.code || e.message);
      setTimeout(() => { out.forEach(([uid, s]) => this.dropped.delete(`${uid}:${s}`)); if (this.active) this.dropRefused(); }, 5000);
    });
  }

  /** Each phone encodes one copy of its video per receiver: with 3+ people on stage the tiles
   *  are small, so send half resolution at a lower bitrate (about 4× less encoding work).
   *  A receiver in Data saver (presence lq) gets the small, 15 fps version; this phone in Data
   *  saver sends at most 350 kbps at 15 fps. Within these caps the browser adapts to each
   *  receiver's connection by itself. Audio goes first when bandwidth is short. */
  cameras() { return Math.max(this.boxes || 0, [...this.peers.keys()].filter(u => this.isPub(u)).length); }
  tuneSenders() {
    const pubs = this.cameras(), sound = this.soundRate();
    for (const c of this.conns.values()) {
      const lq = !!this.peers.get(c.uid)?.lq;
      const scale = pubs >= 3 || lq || this.net === 'bad' ? 2 : 1;
      const maxBitrate = this.most(lq ? Math.max(3, pubs) : pubs);
      const maxFramerate = lq ? Math.min(SAVER_FPS, this.fps(pubs)) : this.fps(pubs);
      for (const sender of c.pc.getSenders()) {
        const kind = sender.track?.kind;
        if (!kind) continue;
        const prm = sender.getParameters();
        const e = prm.encodings?.[0];
        if (!e) continue;
        if (kind === 'audio') {
          if (e.priority === 'high' && e.maxBitrate === sound) continue;
          e.priority = 'high'; e.networkPriority = 'high'; e.maxBitrate = sound;
        } else {
          if (e.scaleResolutionDownBy === scale && e.maxBitrate === maxBitrate && e.maxFramerate === maxFramerate) continue;
          e.scaleResolutionDownBy = scale; e.maxBitrate = maxBitrate; e.maxFramerate = maxFramerate;
        }
        sender.setParameters(prm).catch(() => {});
      }
    }
    this.tuneSending(this.sizes());
  }
  tuneSending(sizes) {
    for (const sender of this.sending?.pc.getSenders() || []) {
      if (!sender.track) continue;
      const prm = sender.getParameters(), list = prm.encodings || [];
      let changed = false;
      const set = (e, k, v) => { if (e[k] !== v) { e[k] = v; changed = true; } };
      list.forEach((e, i) => {
        if (sender.track.kind === 'audio') { set(e, 'priority', 'high'); set(e, 'networkPriority', 'high'); set(e, 'maxBitrate', this.soundRate()); return; }
        const want = sizes.find(s => s.rid === e.rid) || sizes[i];
        if (want) for (const k of ['scaleResolutionDownBy', 'maxBitrate', 'maxFramerate']) set(e, k, want[k]);
      });
      if (changed) sender.setParameters(prm).catch(() => {});
    }
  }
  /** The live incoming track of a kind on a connection, from its negotiated transceivers. */
  receivedTrack(c, kind) {
    let found = null;
    for (const t of c.pc.getTransceivers()) {
      const tr = t.receiver.track, d = t.currentDirection;
      if (tr?.kind === kind && tr.readyState === 'live' && (d === 'sendrecv' || d === 'recvonly')) found = tr;
    }
    return found;
  }
  closeConn(uid) {
    const c = this.conns.get(uid); if (!c) return;
    this.conns.delete(uid);
    clearTimeout(c.stuckTimer);
    c.markClosed();
    try { c.pc.close(); } catch {}
    this.emit();
  }
  async makeOffer(c, { restart = false } = {}) {
    try {
      if (restart) c.pc.restartIce();
      await this.guard(c, c.pc.setLocalDescription()); // a viewer (no tracks) is never the offerer
      this.signal(c, 'sdp', c.pc.localDescription.toJSON());
    } catch (e) { console.warn('[mesh] offer', e); }
  }
  signal(c, type, data) {
    if (!this.active) return;
    // fs = sender's session, ts = recipient's session (stale messages are ignored).
    dbPush(dbRef(rtdb, `legendsMesh/${this.host}/signals/${c.uid}`), {
      from: this.me, fs: this.session, ts: c.remoteSession, type, data: JSON.stringify(data ?? ''), t: Date.now(),
    }).catch(e => console.warn('[mesh] send', e.message));
  }

  /* ── Incoming offers / answers / ICE ── */
  async handleSignal(m) {
    this._busy = m && `${m.type}:${(m.from || '').slice(0, 4)}`;
    try { await this.handleSignalInner(m); } finally { this._busy = null; }
  }
  async handleSignalInner(m) {
    if (!m || !this.active || m.ts !== this.session) return;
    const p = this.peers.get(m.from);
    // A session we don't know yet is usually a NEWER one (e.g. a viewer who just took a seat
    // sends offers before their new presence reaches us): keep it for the replay in reconcile().
    // Messages from sessions that never show up expire there after 30 s.
    if (!p || p.session !== m.fs) { this.early.push(m); return; }
    let c = this.conns.get(m.from);
    if (!c && this.wanted(m.from) && !this.cloud(m.from, this.me)) c = this.openConn(m.from, { answerer: true });
    if (!c || c.cloud || c.remoteSession !== m.fs) { this.early.push(m); return; } // not ready yet → later
    const data = JSON.parse(m.data || '""');
    if (m.type === 'sdp' && data.type === 'offer') {
      if (c.pc.signalingState !== 'stable') {
        // Both sides offered (their views of who sends video briefly differed):
        // the smaller uid's offer wins; the other side starts over as the answerer.
        if (this.me < m.from) return;
        this.closeConn(m.from);
        c = this.openConn(m.from, { answerer: true });
      }
      await this.guard(c, c.pc.setRemoteDescription(data));
      for (const ice of c.pendingIce.splice(0)) await this.guard(c, c.pc.addIceCandidate(ice)).catch(() => {});
      await this.guard(c, c.pc.setLocalDescription());
      this.signal(c, 'sdp', c.pc.localDescription.toJSON());
      return;
    }
    if (m.type === 'sdp' && data.type === 'answer') {
      if (c.pc.signalingState !== 'have-local-offer') return; // stale / duplicate answer
      await this.guard(c, c.pc.setRemoteDescription(data));
      for (const ice of c.pendingIce.splice(0)) await this.guard(c, c.pc.addIceCandidate(ice)).catch(() => {});
      return;
    }
    if (m.type === 'ice' && data) {
      if (!c.pc.remoteDescription) { c.pendingIce.push(data); return; }
      await this.guard(c, c.pc.addIceCandidate(data)).catch(e => console.warn('[mesh] ice', e.message));
    }
  }

  /* ── What the views render ── */
  participants() {
    if (!this.me) return [];
    const out = [{
      identity: this.me, isLocal: true,
      video: this.publishing && this.camState && this.local.video ? wrap(this.local.video, this) : null, audio: null,
      camOn: this.publishing && !!this.camState, micOn: this.publishing && !!this.micState,
      quality: this.net === 'good' || !this.net ? 'good' : 'poor', speaking: false, publishing: this.publishing,
    }];
    for (const [uid, c] of this.conns) {
      if (!this.isPub(uid)) continue; // media only from the host / seated co-hosts
      const p = this.peers.get(uid), st = c.pc.connectionState;
      const camOn = p.cam !== false && !this.policy.isCamOff(uid), micOn = p.mic !== false && !this.policy.isMuted(uid);
      const vt = camOn ? this.receivedTrack(c, 'video') : null, at = micOn ? this.receivedTrack(c, 'audio') : null;
      out.push({
        identity: uid, isLocal: false,
        video: vt ? wrap(vt, this) : null,
        audio: at ? wrap(at, this) : null,
        camOn, micOn,
        quality: st === 'connected' ? 'good' : st === 'failed' ? 'lost' : st === 'disconnected' ? 'poor' : undefined,
        speaking: false, publishing: true,
      });
    }
    return out;
  }
  emit() { this.onUpdate(this.participants()); }

  async setMic(on) {
    if (!this.local.audio || (on && this.policy.isMuted(this.me))) return;
    this.local.audio.enabled = !!on; this.micState = !!on;
    this.pushPresence(); this.emit();
  }
  async setCam(on) {
    if (!this.local.video || (on && this.policy.isCamOff(this.me))) return;
    this.local.video.enabled = !!on; this.camState = !!on;
    this.pushPresence(); this.emit();
  }
  async flipCamera() {
    if (!this.local.video) return;
    const facing = this.facing === 'user' ? 'environment' : 'user';
    const s = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO, facingMode: facing } });
    const next = s.getVideoTracks()[0];
    next.enabled = this.camState;
    const prev = this.local.video;
    for (const c of this.conns.values()) for (const sender of c.pc.getSenders()) if (sender.track === prev) await this.guard(c, sender.replaceTrack(next)).catch(() => {});
    for (const sender of this.sending?.pc.getSenders() || []) if (sender.track === prev) await sender.replaceTrack(next).catch(() => {});
    this.local.stream.removeTrack(prev); this.local.stream.addTrack(next); prev.stop();
    this.local.video = next; this.facing = facing;
    this.emit();
  }
  /** Voice or music (services/sound.js): the microphone is opened again for it, and takes the old one's place everywhere. */
  async setSound(mode) {
    const prev = this.local.audio, stream = this.local.stream;
    if (!prev || mode === this.sound || this._sounding) return;
    this._sounding = true;
    const open = m => navigator.mediaDevices.getUserMedia({ audio: micFor(m) }).then(s => s.getAudioTracks()[0]);
    let next = null, failed = null;
    try {
      prev.stop(); // first: a microphone still open one way is given again as it is, whatever is asked for
      try { next = await open(mode); } catch (e) { failed = e; next = await open(this.sound); }
      if (this.local.stream !== stream) { next.stop(); return; } // left meanwhile
      if (!failed) this.sound = mode;
      next.enabled = !!this.micState;
      for (const c of this.conns.values()) for (const s of c.pc.getSenders()) if (s.track === prev) await this.guard(c, s.replaceTrack(next)).catch(() => {});
      for (const s of this.sending?.pc.getSenders() || []) if (s.track === prev) await s.replaceTrack(next).catch(() => {});
      next.enabled = !!this.micState; // (switched while that went on)
      stream.removeTrack(prev); stream.addTrack(next); prev.stop();
      this.local.audio = next;
      this.tuneSenders(); this.emit();
    } finally { this._sounding = false; }
    if (failed) throw failed;
  }
  async startAudio() { for (const el of this._audioEls) await el.play().catch(() => {}); }
  send() { /* no data channel: room events go through Firestore */ }
  get micOn() { return !!this.micState; }
  get camOn() { return !!this.camState; }

  stopLocal() {
    this.local.stream?.getTracks().forEach(t => t.stop());
    this.local = { stream: null, audio: null, video: null };
  }
  async disconnect() {
    // Everything up to the presence removal runs synchronously, so a new stage for the
    // same room (role switch) always writes its presence after this removal.
    const wasActive = this.active;
    this.active = false; this._run = null;
    this._unsubs.splice(0).forEach(u => { try { u(); } catch {} });
    for (const uid of [...this.conns.keys()]) this.closeConn(uid);
    this.stopSending(); this.cloudOk = false; clearTimeout(this._later); this._later = null; this._laterN = 0; this.maySend = false; this.toldFull = false; this.limit = 0;
    this.early = []; clearTimeout(this._earlyTimer); this._earlyTimer = null; this._queues.clear();
    clearTimeout(this._rejoinTimer); this._rejoinTimer = null; this._rtdbUp = undefined; this._dropped = false; this._rejoinFails = 0;
    const ref = this.meRef; this.meRef = null;
    let pending = null;
    if (ref) { onDisconnect(ref).cancel().catch(() => {}); pending = dbRemove(ref).catch(() => {}); }
    this.stopLocal();
    this.publishing = false; this.camState = false; this.micState = false;
    if (wasActive) this.onState('disconnected');
    await pending;
  }
}
