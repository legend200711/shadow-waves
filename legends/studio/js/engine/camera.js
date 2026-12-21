/**
 * camera.js — opens the camera and microphone the way Android phones, tablets, iPhones/iPads and
 * desktop browsers each accept, and explains failures in plain words.
 *
 * The microphone track is never processed: the studio passes it through untouched (same echo
 * cancellation / noise suppression settings Legends live already uses in services/media.js).
 */

export const QUALITY = {
  '360p': { width: 640, height: 360 },
  '540p': { width: 960, height: 540 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};
export const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

export function cameraSupported() { return !!navigator.mediaDevices?.getUserMedia; }

export function cameraError(e) {
  const n = e?.name || '';
  if (!window.isSecureContext) return 'The camera only works on a secure (https) page.';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera access was blocked. Allow the camera and microphone for this site in your browser settings, then try again.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera was found on this device.';
  if (n === 'NotReadableError' || n === 'AbortError') return 'The camera is being used by another app or tab. Close it there and try again.';
  return 'The camera could not be opened' + (e?.message ? ` (${e.message})` : '.');
}

/**
 * Opens a camera (+ microphone). Tries the requested quality, then lower ones, then "any camera".
 * If the microphone fails but the camera works, returns video only with micError set.
 * opts: { deviceId, facingMode: 'user'|'environment', quality: '720p', audio: true }
 */
export async function openCamera({ deviceId, facingMode = 'user', quality = '720p', audio = true } = {}) {
  if (!cameraSupported()) throw Object.assign(new Error('This browser has no camera access.'), { userMessage: 'This browser can\'t use a camera. Try Chrome, Edge, Firefox or Safari.' });
  const order = Object.keys(QUALITY);
  const tries = order.slice(0, order.indexOf(quality) + 1).reverse().map(q => QUALITY[q]);
  const pick = deviceId ? { deviceId: { exact: deviceId } } : { facingMode };
  const videoTries = [
    ...tries.map(r => ({ ...pick, width: { ideal: r.width }, height: { ideal: r.height }, frameRate: { ideal: 30, max: 30 } })),
    deviceId ? { deviceId } : { facingMode },
    true,
  ];
  let lastErr = null;
  for (const video of videoTries) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: audio ? AUDIO : false });
      return { stream, micError: null };
    } catch (e) {
      lastErr = e;
      if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') break;
      if (audio && (e?.name === 'NotFoundError' || e?.name === 'NotReadableError')) {
        // maybe only the microphone is missing or busy: keep going with the camera alone
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
          return { stream, micError: e };
        } catch {}
      }
    }
  }
  if (audio && lastErr?.name === 'NotAllowedError') {
    // camera allowed but microphone refused?
    try { const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); return { stream, micError: lastErr }; } catch {}
  }
  throw Object.assign(lastErr || new Error('No camera'), { userMessage: cameraError(lastErr) });
}

/** Video inputs (names appear once the user has allowed the camera). */
export async function listCameras() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  } catch { return []; }
}

export function stopStream(stream) { stream?.getTracks().forEach(t => t.stop()); }
