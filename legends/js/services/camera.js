/**
 * camera.js — this phone's camera and microphone for a live, opened one way for the Go Live preview and the live itself.
 * The preview's stay open and are handed to the live: opening a camera takes a phone up to a second, and until then the
 * host would look at a black screen.
 */
import { soundMode, micFor } from './sound.js';

export const VIDEO = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } };
/** { stream, mode }: mode is the sound (voice or music) the microphone was opened for. */
export async function openCamera(facing = 'user') {
  const mode = soundMode();
  return { stream: await navigator.mediaDevices.getUserMedia({ audio: micFor(mode), video: { ...VIDEO, facingMode: facing } }), mode };
}

const KEEP_MS = 30000;
let held = null, timer = null;
const stop = c => c?.stream.getTracks().forEach(t => t.stop());
const usable = c => !!c && ['audio', 'video'].every(kind => c.stream.getTracks().some(t => t.kind === kind && t.readyState === 'live'));
/** The Go Live screen is done with it. A live that never comes to take it: it is switched off. */
export function handOver(camera) {
  dropCamera(); held = camera;
  timer = setTimeout(dropCamera, KEEP_MS);
}
export function dropCamera() { clearTimeout(timer); stop(held); held = null; }
/** The camera waiting for the live, to show it already. */
export const heldCamera = () => (usable(held) ? held.stream : null);
/** The live takes it (null: there is none, or it has stopped meanwhile). */
export function takeCamera() {
  const c = held; clearTimeout(timer); held = null;
  if (usable(c)) return c;
  stop(c); return null;
}
