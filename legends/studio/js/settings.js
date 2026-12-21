/**
 * settings.js — the studio remembers its look on this device (localStorage only; nothing is
 * written to Firebase or any server). Uploaded backgrounds are not kept between visits.
 */
import { DEFAULTS } from './engine/green-screen.js';

const KEY = 'legends.studio.v1';

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const settings = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) if (k in (raw.settings || {}) && typeof raw.settings[k] === typeof DEFAULTS[k]) settings[k] = raw.settings[k];
    settings.matte = false; // a debugging view: never restored
    return { settings, background: typeof raw.background === 'string' ? raw.background : 'midnight-stage', quality: raw.quality || '720p', deviceId: raw.deviceId || '' };
  } catch { return { settings: { ...DEFAULTS }, background: 'midnight-stage', quality: '720p', deviceId: '' }; }
}

export function saveSettings(data) {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
}
