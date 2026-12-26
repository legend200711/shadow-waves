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
 * Recovery: when this phone's Realtime Database connection drops, its presence is removed on the
 * server, so the other phones drop their connections to it. Once it reconnects it joins again
 * with a new session and everyone reconnects; a seat on stage is never given up for it.
 * Connections stuck 'disconnected' for a few seconds restart ICE without waiting for 'failed'.
 *
 * The LiveStage API (participants with Track-like objects that have attach()/detach())
 * is what live-room.js and battle-ui.js render from.
 */
import { auth, rtdb } from '../core/firebase.js';
import { dbRef, dbSet, dbRemove, dbPush, onValue, onChildAdded, onDisconnect } from '../core/fb.js';
import { WORKER_URL, EMULATOR } from '../core/config.js';
import { adaptive, policy as perfPolicy, isSaver } from '../core/adaptive.js';

export class LiveUnavailableError extends Error {}

export const MAX_VIDEO_VIEWERS = 12;
const VIDEO = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } };
const VIDEO_MAX_BITRATE = 600_000;   // per receiver — keeps a phone's upload manageable
const VIDEO_SMALL_BITRATE = 250_000; // 3+ people on stage: tiles are small, send half resolution
const VIDEO_SAVER_BITRATE = 350_000; // this phone is in Data saver
const SAVER_FPS = 15, FULL_FPS = 30;
const ICE_RESTART_AFTER = 5000;      // 'disconnected' this long → restart ICE (don't wait for 'failed')
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

/* ── ICE servers: STUN, plus Cloudflare TURN when the Worker has it configured ── */
let iceCache = null;
async function iceServers() {
  if (iceCache && iceCache.exp > Date.now()) return iceCache.servers;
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
        iceCache = { servers, exp: Date.now() + 30 * 60 * 1000 };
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
    this.ice = await iceServers();
    if (publish) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: { ...VIDEO, facingMode: this.facing },
        });
        this.local = { stream, audio: stream.getAudioTracks()[0] || null, video: stream.getVideoTracks()[0] || null };
      } catch (e) {
        console.warn('[stage] media permission', e);
        throw Object.assign(e, { userMessage: 'Camera/microphone permission is needed to go on stage.' });
      }
    }
    this.publishing = publish;
    // What the host switched off on this co-host's seat stays off from the first moment.
    this.camState = !!this.local.video && !this.policy.isCamOff(me);
    this.micState = !!this.local.audio && !this.policy.isMuted(me);
    if (this.local.video) this.local.video.enabled = this.camState;
    if (this.local.audio) this.local.audio.enabled = this.micState;
    const base = `legendsMesh/${this.host}`;
    this.meRef = dbRef(rtdb, `${base}/peers/${me}`);
    try {
      await dbRemove(dbRef(rtdb, `${base}/signals/${me}`)).catch(() => {}); // stale inbox
      await onDisconnect(this.meRef).remove();
      await dbSet(this.meRef, this.presence());
    } catch (e) {
      this.stopLocal(); this.meRef = null;
      throw new LiveUnavailableError(/permission/i.test(e.message || '')
        ? 'Live video is blocked by the Realtime Database rules — deploy database-wave.rules.json.'
        : 'Could not reach the live video service.');
    }
    this.active = true;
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
    const onOnline = () => this.restartStuck(true);
    window.addEventListener('online', onOnline);
    this._unsubs.push(() => window.removeEventListener('online', onOnline));
    let lowQ = perfPolicy().liveLowQuality, saver = isSaver();
    this._unsubs.push(adaptive.subscribe(() => {
      const nextLowQ = perfPolicy().liveLowQuality, nextSaver = isSaver();
      if (nextLowQ !== lowQ) { lowQ = nextLowQ; this.pushPresence(); }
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
    if (!this.publishing && perfPolicy().liveLowQuality) p.lq = true; // Data saver: lighter video, please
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
      for (const uid of [...this.conns.keys()]) this.closeConn(uid);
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
      if (!this.isOfferer(c.uid) || st === 'connected' || st === 'new' || st === 'closed') continue;
      if (all || st === 'disconnected' || st === 'failed') this.makeOffer(c, { restart: true });
    }
  }

  /* ── Who connects to whom ── */
  isPub(uid) { const p = this.peers.get(uid); return !!p?.publish && this.policy.isPublisher(uid); }
  amPub() { return this.publishing && this.policy.isPublisher(this.me); }
  /** A viewer who was removed from this live, or blocked from it. */
  isRefused(uid) { return uid !== this.me && !this.isPub(uid) && this.policy.isRefused(uid, this.peers.get(uid)?.session); }
  viewerRank(uid) {
    const viewers = [...this.peers.entries()].filter(([u]) => !this.isPub(u) && !this.isRefused(u))
      .sort((a, b) => ((a[1].ts || 0) - (b[1].ts || 0)) || (a[0] < b[0] ? -1 : 1)).map(([u]) => u);
    const i = viewers.indexOf(uid);
    return i < 0 ? Infinity : i;
  }
  wanted(uid) {
    if (uid === this.me || !this.peers.has(uid)) return false;
    const mePub = this.amPub(), themPub = this.isPub(uid);
    if (!mePub && !themPub) return false;           // viewers don't connect to each other
    if (!mePub) return this.viewerRank(this.me) < MAX_VIDEO_VIEWERS;
    if (!themPub) return this.viewerRank(uid) < MAX_VIDEO_VIEWERS; // a refused viewer has no rank at all
    return true;                                     // publisher ↔ publisher
  }
  /** Re-check connections (call when presence or the room's seats change). */
  reconcile() {
    if (!this.active) return;
    for (const [uid, c] of [...this.conns]) {
      const p = this.peers.get(uid);
      if (!p || p.session !== c.remoteSession || !this.wanted(uid)) this.closeConn(uid);
    }
    for (const uid of this.peers.keys()) if (!this.conns.has(uid) && this.wanted(uid)) this.openConn(uid);
    const full = !this.amPub() && [...this.peers.keys()].some(u => this.isPub(u)) && this.viewerRank(this.me) >= MAX_VIDEO_VIEWERS;
    if (full !== this.full) { this.full = full; if (full) this.onState('full'); }
    this.tuneSenders();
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
  /** Each phone encodes one copy of its video per receiver: with 3+ people on stage the tiles
   *  are small, so send half resolution at a lower bitrate (about 4× less encoding work).
   *  A receiver in Data saver (presence lq) gets the small, 15 fps version; this phone in Data
   *  saver sends at most 350 kbps at 15 fps. Within these caps the browser adapts to each
   *  receiver's connection by itself. Audio goes first when bandwidth is short. */
  tuneSenders() {
    const pubs = [...this.peers.keys()].filter(u => this.isPub(u)).length;
    const saver = isSaver();
    for (const c of this.conns.values()) {
      const lq = !!this.peers.get(c.uid)?.lq;
      const scale = pubs >= 3 || lq ? 2 : 1;
      const maxBitrate = Math.min(pubs >= 3 || lq ? VIDEO_SMALL_BITRATE : VIDEO_MAX_BITRATE, saver ? VIDEO_SAVER_BITRATE : Infinity);
      const maxFramerate = lq || saver ? SAVER_FPS : FULL_FPS;
      for (const sender of c.pc.getSenders()) {
        const kind = sender.track?.kind;
        if (!kind) continue;
        const prm = sender.getParameters();
        const e = prm.encodings?.[0];
        if (!e) continue;
        if (kind === 'audio') {
          if (e.priority === 'high') continue;
          e.priority = 'high'; e.networkPriority = 'high';
        } else {
          if (e.scaleResolutionDownBy === scale && e.maxBitrate === maxBitrate && e.maxFramerate === maxFramerate) continue;
          e.scaleResolutionDownBy = scale; e.maxBitrate = maxBitrate; e.maxFramerate = maxFramerate;
        }
        sender.setParameters(prm).catch(() => {});
      }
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
    if (!c && this.wanted(m.from)) c = this.openConn(m.from, { answerer: true });
    if (!c || c.remoteSession !== m.fs) { this.early.push(m); return; } // not ready yet → later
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
      quality: 'good', speaking: false, publishing: this.publishing,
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
    this.local.stream.removeTrack(prev); this.local.stream.addTrack(next); prev.stop();
    this.local.video = next; this.facing = facing;
    this.emit();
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
    this.active = false;
    this._unsubs.splice(0).forEach(u => { try { u(); } catch {} });
    for (const uid of [...this.conns.keys()]) this.closeConn(uid);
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
