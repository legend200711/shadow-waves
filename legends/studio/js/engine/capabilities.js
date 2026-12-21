/**
 * capabilities.js — what this device and browser can do, checked once, so the studio can
 * switch features on or off and explain why instead of failing.
 */
import { aiSupported } from './segmenter.js';
import { pickRecordingType } from './recorder.js';

function webgl() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch { return false; }
}

export function detectCapabilities() {
  const v = document.createElement('video');
  const ua = navigator.userAgent || '';
  const caps = {
    camera: !!navigator.mediaDevices?.getUserMedia,
    secure: !!window.isSecureContext,
    webgl: webgl(),
    captureStream: !!HTMLCanvasElement.prototype.captureStream,
    recordType: pickRecordingType(),
    webrtc: typeof RTCPeerConnection === 'function',
    ai: aiSupported(),
    pip: !!(document.pictureInPictureEnabled && v.requestPictureInPicture) || typeof v.webkitSetPresentationMode === 'function',
    mobile: /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua)),
  };
  caps.record = !!(caps.captureStream && caps.recordType);
  caps.live = !!(caps.captureStream && caps.webrtc);
  return caps;
}

/** Human-readable checklist for the Device check panel. */
export function describeCapabilities(c) {
  return [
    ['Camera access', c.camera && c.secure, c.camera ? (c.secure ? 'Available' : 'Needs a secure (https) page') : 'Not supported by this browser'],
    ['GPU effects (WebGL)', c.webgl, c.webgl ? 'Smooth, full quality' : 'Not available — using the slower compatibility renderer'],
    ['Effects in live broadcasts', c.live, c.live ? 'Available' : 'This browser can\'t send a processed camera'],
    ['Recording videos', c.record, c.record ? `Available (${c.recordType.split(';')[0]})` : 'This browser can\'t record — preview only'],
    ['AI background (no green screen)', c.ai, c.ai ? 'Available (downloads once when used)' : 'Not supported — clean-plate mode is used instead'],
    ['Picture-in-picture', c.pip, c.pip ? 'Available' : 'Not supported by this browser'],
  ];
}
