/**
 * replay-live.js — the live room's side of live replays (host only).
 *
 * Starts recording when the host went live with "Record a replay" on (or picks "Record this
 * live" later), pauses/resumes/stops it from the host's menu, keeps the room's REC badge in
 * step for everyone, and on the way out stops the recording and opens the "Save your replay"
 * sheet while saving continues in the background (services/replay-recorder.js).
 */
import { toast, errMsg } from './toast.js';
import * as L from '../services/live.js';
import { startRecording, stopRecording, recordingSupported, activeSession } from '../services/replay-recorder.js';
import { openSaveReplaySheet } from './replay-ui.js';

/**
 * root            the room element (what is on screen is what gets recorded)
 * hostUid         the host (me)
 * getRoom()       the room doc as last seen
 * getAudioTracks  () → MediaStreamTrack[]: my microphone and every co-host who can be heard
 * onChange()      repaint (badge, menu)
 */
export function liveRecorder({ root, hostUid, getRoom, getAudioTracks, onChange }) {
  let session = null, starting = false, autoTried = false, closed = false;
  const recording = () => !!session && (session.state === 'recording' || session.state === 'paused');

  async function start({ announce = true } = {}) {
    if (starting || recording() || closed) return;
    if (!recordingSupported()) {
      toast('This browser can\'t record lives, so this live won\'t have a replay.', { ms: 5000 });
      return;
    }
    // A recording of this room left running by an earlier visit to this screen is continued.
    const prev = activeSession();
    if (prev && prev.rec?.uid === hostUid) { session = prev; onChange(); return; }
    starting = true; onChange();
    try {
      session = await startRecording({
        root, getAudioTracks, room: getRoom() || {},
        onError: e => { toast(errMsg(e), { type: 'error', ms: 6000 }); syncBadge(); onChange(); },
      });
      if (closed) { stop({ sheet: true }); return; }
      L.setRecordingState(hostUid, 'on', { record: true });
      if (announce) L.systemLine(hostUid, 'This live is being recorded');
    } catch (e) {
      session = null;
      console.warn('[replay] could not start recording', e);
      toast(`Recording unavailable: ${errMsg(e)}`, { type: 'error', ms: 7000 });
      L.setRecordingState(hostUid, null);
    } finally { starting = false; onChange(); }
  }

  function syncBadge() {
    if (!recording()) L.setRecordingState(hostUid, null);
  }

  function pause() {
    if (session?.state !== 'recording') return;
    session.pause();
    L.setRecordingState(hostUid, 'paused');
    L.systemLine(hostUid, 'Recording paused');
    onChange();
  }
  function resume() {
    if (session?.state !== 'paused') return;
    session.resume();
    L.setRecordingState(hostUid, 'on');
    L.systemLine(hostUid, 'Recording resumed');
    onChange();
  }

  /** Stops recording (the live may go on) and opens the save sheet. Resolves to the session. */
  async function stop({ sheet = true, announce = false, keepAuto = true } = {}) {
    if (!recording()) return null;
    const s = session;
    session = null;
    L.setRecordingState(hostUid, null, keepAuto ? {} : { record: false });
    if (announce) L.systemLine(hostUid, 'Recording stopped');
    const done = stopRecording(s).catch(e => console.warn('[replay] stop', e));
    if (sheet) openSaveReplaySheet(s);
    onChange();
    await done;
    return s;
  }

  return {
    get session() { return session; },
    get starting() { return starting; },
    get recording() { return recording(); },
    get state() { return recording() ? session.state : starting ? 'starting' : null; },
    /** Called on every room update: starts the recording the host asked for when going live. */
    sync(room) {
      if (!room || room.status !== 'live') return;
      session?.noteCohosts(room.seats);
      if (room.recordReplay && !autoTried && !recording()) { autoTried = true; start(); }
    },
    start: () => { autoTried = true; return start(); },
    pause, resume,
    stop,
    /** Host menu entries. */
    menuItems() {
      if (starting) return [];
      if (!recording()) return recordingSupported() ? [{ label: 'Record this live', icon: 'record', onClick: () => start() }] : [];
      return [
        session.state === 'paused'
          ? { label: 'Resume recording', icon: 'record', onClick: resume }
          : { label: 'Pause recording', icon: 'pause', onClick: pause },
        { label: 'Stop recording & save replay', icon: 'replay', onClick: () => stop({ sheet: true, announce: true, keepAuto: false }) },
      ];
    },
    /** Leaving the room: stop and offer to save (the sheet stays open on the next screen). */
    close({ sheet = true } = {}) {
      closed = true;
      return stop({ sheet });
    },
  };
}
