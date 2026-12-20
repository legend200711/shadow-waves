/**
 * media.js — LiveKit wrapper for Legends live rooms.
 * Tokens come from the Worker (/livekit-token), which verifies the Firebase ID token,
 * sets identity = uid, and only grants publish rights to the host or seated co-hosts.
 */
import { auth } from '../core/firebase.js';
import { WORKER_URL } from '../core/config.js';

let LK = null;
async function lk() { return LK || (LK = await import('../../vendor/livekit-client.esm.min.js')); }

export class LiveUnavailableError extends Error {}

export async function fetchToken(roomName, canPublish) {
  const user = auth.currentUser;
  let r;
  try {
    r = await fetch(`${WORKER_URL}/livekit-token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: await user.getIdToken(), roomName, canPublish }),
    });
  } catch { throw new LiveUnavailableError('Live video service is unreachable.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 500 && /not.configured/i.test(d.error || '')) {
      const missing = Array.isArray(d.missing) && d.missing.length ? d.missing.join(', ') : 'LiveKit API key/secret';
      throw new LiveUnavailableError(`Live video is not configured on the server yet — missing on the Worker: ${missing}.`);
    }
    if (r.status === 403) throw Object.assign(new Error(d.error || 'forbidden'), { userMessage: 'You don\'t have a stage position in this live.' });
    throw new LiveUnavailableError(d.error || `Live token error (${r.status})`);
  }
  return d; // { token, url }
}

/**
 * LiveStage — one LiveKit room connection.
 * onUpdate(participants[]) fires whenever tracks/mute/quality change.
 * participant: { identity, isLocal, video: Track|null, audio: Track|null, micOn, camOn, quality, speaking }
 */
export class LiveStage {
  constructor({ onUpdate, onState, onData } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.onState = onState || (() => {});
    this.onData = onData || (() => {});
    this.room = null; this.facing = 'user'; this.publishing = false;
  }
  async connect(roomName, { publish = false } = {}) {
    const L = await lk();
    await this.disconnect();
    const { token, url } = await fetchToken(roomName, publish);
    const room = new L.Room({ adaptiveStream: true, dynacast: true, videoCaptureDefaults: { resolution: L.VideoPresets.h720.resolution } });
    this.room = room; this.roomName = roomName;
    const E = L.RoomEvent, upd = () => this.emit();
    [E.TrackSubscribed, E.TrackUnsubscribed, E.TrackMuted, E.TrackUnmuted, E.ParticipantConnected, E.ParticipantDisconnected,
      E.LocalTrackPublished, E.LocalTrackUnpublished, E.ConnectionQualityChanged, E.ActiveSpeakersChanged].forEach(ev => room.on(ev, upd));
    room.on(E.ConnectionStateChanged, s => this.onState(s));
    room.on(E.Disconnected, () => this.onState('disconnected'));
    room.on(E.AudioPlaybackStatusChanged, () => this.onState(room.canPlaybackAudio ? 'audio-ok' : 'audio-blocked'));
    room.on(E.DataReceived, (payload, participant) => {
      try { this.onData(JSON.parse(new TextDecoder().decode(payload)), participant?.identity); } catch {}
    });
    await room.connect(url, token);
    this.publishing = publish;
    if (publish) {
      try {
        await room.localParticipant.setCameraEnabled(true, { facingMode: this.facing });
        await room.localParticipant.setMicrophoneEnabled(true);
      } catch (e) {
        console.warn('[stage] media permission', e);
        throw Object.assign(e, { userMessage: 'Camera/microphone permission is needed to go on stage.' });
      }
    }
    if (!room.canPlaybackAudio) this.onState('audio-blocked');
    this.emit();
    return this;
  }
  participants() {
    const r = this.room; if (!r) return [];
    const L = LK;
    const toP = (p, isLocal) => {
      const cam = p.getTrackPublication(L.Track.Source.Camera);
      const mic = p.getTrackPublication(L.Track.Source.Microphone);
      return {
        identity: p.identity, isLocal,
        video: cam && !cam.isMuted ? cam.track || null : null,
        audio: !isLocal && mic && !mic.isMuted ? mic.track || null : null,
        camOn: !!cam && !cam.isMuted, micOn: !!mic && !mic.isMuted,
        quality: p.connectionQuality, speaking: p.isSpeaking,
        publishing: p.trackPublications.size > 0,
      };
    };
    return [toP(r.localParticipant, true), ...[...r.remoteParticipants.values()].map(p => toP(p, false))];
  }
  emit() { this.onUpdate(this.participants()); }
  async setMic(on) { await this.room?.localParticipant.setMicrophoneEnabled(on); this.emit(); }
  async setCam(on) { await this.room?.localParticipant.setCameraEnabled(on, { facingMode: this.facing }); this.emit(); }
  async flipCamera() {
    this.facing = this.facing === 'user' ? 'environment' : 'user';
    const pub = this.room?.localParticipant.getTrackPublication(LK.Track.Source.Camera);
    await pub?.track?.restartTrack({ facingMode: this.facing });
  }
  async startAudio() { await this.room?.startAudio(); }
  send(obj) {
    if (!this.room) return;
    this.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(obj)), { reliable: true }).catch(() => {});
  }
  get micOn() { return this.room?.localParticipant.isMicrophoneEnabled; }
  get camOn() { return this.room?.localParticipant.isCameraEnabled; }
  async disconnect() {
    if (this.room) { const r = this.room; this.room = null; await r.disconnect().catch(() => {}); }
    this.publishing = false;
  }
}

/** Ask the Worker to enforce moderation server-side (remove participant / mute track). */
export async function moderate(action, targetUid) {
  const user = auth.currentUser;
  const r = await fetch(`${WORKER_URL}/legends/live/moderate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: await user.getIdToken(), action, targetUid }),
  }).catch(() => null);
  return !!r?.ok;
}
