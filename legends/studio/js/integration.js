/**
 * integration.js — the one-call adapter for wiring the studio into Legends LATER.
 *
 * NOT imported by the Legends app. Nothing calls it until the integration is approved.
 * See README.md "Integration plan" for the exact places it would be used.
 *
 *   const gs = await withGreenScreen(cameraStream);
 *   gs.stream             // use instead of cameraStream (same microphone track inside)
 *   gs.replaceVideoTrack  // for "flip camera": keeps the outgoing track unchanged
 *   gs.stop()             // stops processing (does not stop the camera)
 *
 * Safety: if the creator has no effect switched on, it returns the ORIGINAL stream untouched
 * and creates nothing — today's behaviour, byte for byte. If anything fails while starting, it
 * also returns the original stream.
 */
import { GreenScreenEngine } from './engine/green-screen.js';
import { builtInBackgrounds, animatedBackgrounds } from './engine/backgrounds.js';
import { loadSettings } from './settings.js';
import { detectCapabilities } from './engine/capabilities.js';

const passthrough = stream => ({ stream, engine: null, active: false, replaceVideoTrack: null, stop() {} });

export function greenScreenWanted() {
  const { settings, background } = loadSettings();
  return settings.enabled && (settings.mode !== 'off' || ['blur'].includes(background) || settings.layout === 'pip');
}

function backgroundById(id) {
  if (id === 'blur') return { kind: 'blur' };
  if (id === 'color') return { kind: 'color' };
  if (!id || id === 'none') return { kind: 'none' };
  return [...builtInBackgrounds(), ...animatedBackgrounds()].find(b => b.id === id) || { kind: 'none' };
}

export async function withGreenScreen(stream, { force = false } = {}) {
  if (!stream?.getVideoTracks().length) return passthrough(stream);
  if (!force && !greenScreenWanted()) return passthrough(stream);
  if (!detectCapabilities().captureStream) return passthrough(stream);
  let engine = null;
  try {
    const { settings, background } = loadSettings();
    engine = new GreenScreenEngine();
    engine.set(settings);
    engine.setBackground(backgroundById(background));
    await engine.setSource(stream);
    return {
      stream: engine.output, engine, active: true,
      replaceVideoTrack: track => engine.replaceVideoTrack(track),
      stop: () => engine.destroy(),
    };
  } catch (e) {
    console.warn('[studio] green screen could not start; using the plain camera', e);
    engine?.destroy();
    return passthrough(stream);
  }
}
