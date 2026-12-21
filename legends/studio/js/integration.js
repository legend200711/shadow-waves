/**
 * integration.js — the one call Legends uses to put the green screen on a camera stream.
 *
 *   const gs = await withGreenScreen(cameraStream);
 *   gs.stream             // use instead of cameraStream (same microphone track inside)
 *   gs.active             // false → gs.stream IS cameraStream, nothing was created
 *   gs.replaceVideoTrack  // for "flip camera": keeps the outgoing track unchanged
 *   gs.onTrackChange(fn)  // fn(oldTrack, newTrack) if the GPU is lost and the output track is replaced
 *   gs.stop()             // stops processing (does not stop the camera)
 *
 * Used by legends/js/services/media.js (live) and legends/js/views/go-live.js (preview).
 *
 * Safety: if the creator has no effect switched on (Virtual Studio settings on this device), it
 * returns the ORIGINAL stream untouched and creates nothing — exactly the behaviour without the
 * green screen. If anything fails while starting, it also returns the original stream.
 * Lives use privacy hold: until AI or clean plate is ready, viewers get a blurred frame, never
 * the room the creator meant to hide.
 */
import { GreenScreenEngine } from './engine/green-screen.js';
import { backgroundById, backgroundName, loadSavedUpload, SAVED_UPLOAD_ID } from './engine/backgrounds.js';
import { loadSettings, saveSettings } from './settings.js';

const passthrough = stream => ({ stream, engine: null, active: false, replaceVideoTrack: null, onTrackChange() {}, stop() {} });

const MODE_NAMES = { off: 'Off', green: 'Green screen', blue: 'Blue screen', custom: 'Custom colour', ai: 'AI background', plate: 'Clean plate' };

/** Does the creator want the green screen on their camera? */
export function greenScreenWanted() {
  const { settings } = loadSettings();
  return !!settings.enabled && (settings.mode !== 'off' || settings.layout === 'pip');
}

/** A one-line description of the saved look, for Go Live. */
export function greenScreenSummary() {
  const { settings, background } = loadSettings();
  if (!greenScreenWanted()) return { on: false, text: 'Off' };
  const bg = settings.mode === 'off' ? '' : ` · ${background === 'color' ? 'Colour' : backgroundName(background)}`;
  return { on: true, text: `${MODE_NAMES[settings.mode] || 'On'}${bg}` };
}

/** Switches the saved look on or off (the rest of the look is kept). */
export function setGreenScreenEnabled(on) {
  const data = loadSettings();
  data.settings.enabled = !!on;
  saveSettings(data);
}

export function canProcessCamera() {
  return !!(HTMLCanvasElement.prototype.captureStream && globalThis.MediaStream);
}

export async function withGreenScreen(stream, { force = false, privacyHold = true } = {}) {
  if (!stream?.getVideoTracks?.().length) return passthrough(stream);
  if (!force && !greenScreenWanted()) return passthrough(stream);
  if (!canProcessCamera()) return passthrough(stream);
  let engine = null;
  try {
    const { settings, background } = loadSettings();
    engine = new GreenScreenEngine({ privacyHold });
    engine.set(settings);
    let bg = backgroundById(settings.mode === 'off' ? 'none' : background);
    if (background === SAVED_UPLOAD_ID && settings.mode !== 'off') bg = (await loadSavedUpload()) || backgroundById('midnight-stage');
    engine.setBackground(bg);
    await engine.setSource(stream);
    if (!engine.outTrack) throw new Error('No output track');
    return {
      stream: engine.output, engine, active: true,
      replaceVideoTrack: track => engine.replaceVideoTrack(track),
      onTrackChange(fn) { engine.addEventListener('trackchange', e => fn(e.detail.oldTrack, e.detail.newTrack)); },
      stop: () => engine.destroy(),
    };
  } catch (e) {
    console.warn('[studio] green screen could not start; using the plain camera', e);
    engine?.destroy();
    return passthrough(stream);
  }
}
