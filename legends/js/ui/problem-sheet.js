/**
 * problem-sheet.js — "Report a problem": something in the app doesn't work. It goes to the Control Center
 * (Moderation → Reports, type "App problem") with what is needed to look into it: the phone, the app's version,
 * and where it was opened. The person sees all of that before sending.
 */
import { h, mount } from '../core/dom.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { adaptive, QUALITY_LABELS } from '../core/adaptive.js';
import { inAndroidApp } from '../core/android-app.js';
import { submitReport } from '../services/reports.js';
import { SHADOW_WAVE_VERSION } from '../../../snw-config.js';

export const PROBLEM_AREAS = ['Going live', 'Video or camera', 'Sound', 'Boxes or co-hosting', 'Battles', 'Phone gets hot or slow', 'Chat or messages', 'Notifications', 'Sign in or profile', 'Something else'];

/** "Pixel 8 · Android 16 · Chrome 143": as much as the browser says. */
async function phone() {
  const ua = navigator.userAgent, d = navigator.userAgentData;
  const hi = await Promise.race([d?.getHighEntropyValues?.(['model', 'platformVersion']).catch(() => null), new Promise(r => setTimeout(r, 800))]) || {};
  const v = hi.platformVersion ? ` ${hi.platformVersion.split('.')[0]}` : '';
  const os = /iPhone|iPad/.test(ua) ? `${/iPad/.test(ua) ? 'iPad' : 'iPhone'} · iOS ${ua.match(/OS (\d+)/)?.[1] || ''}`
    : /Android/.test(ua) ? `Android${v || ` ${ua.match(/Android (\d+)/)?.[1] || ''}`}` : d?.platform || (/Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Unknown device');
  const b = ua.match(/SamsungBrowser\/(\d+)/) || ua.match(/Edg\w*\/(\d+)/) || ua.match(/(?:Chrome|CriOS)\/(\d+)/) || ua.match(/(?:Firefox|FxiOS)\/(\d+)/) || ua.match(/Version\/(\d+)/);
  const name = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Edg/.test(ua) ? 'Edge' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : 'Safari';
  return [hi.model, os.trim(), b && `${name} ${b[1]}`].filter(Boolean).join(' · ');
}

/** where: what was on the screen, in words ("Hosting a live"). */
export async function problemSheet({ where = 'Settings' } = {}) {
  let area = null, sending = false;
  const words = h('textarea.textarea', { id: 'problemText', placeholder: 'What did you tap, and what happened?', maxlength: 800, 'aria-label': 'What happened' });
  const chips = h('div.row.wrap.gap-sm', { role: 'radiogroup', 'aria-label': 'What it is about' });
  const err = h('div.error-text', { role: 'alert' }), sent = h('p.tiny.muted', { 'data-problem-info': '1' });
  const send = h('button.btn.btn-primary.btn-block', { 'data-problem-send': '1', onclick: go }, 'Send');
  const paint = () => {
    mount(chips, PROBLEM_AREAS.map(a => h(`button.chip${a === area ? '.active' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(a === area), onclick: () => { area = a; paint(); } }, a)));
    send.disabled = sending || !area || words.value.trim().length < 5;
  };
  words.addEventListener('input', paint); paint();
  const s = openSheet({ title: 'Report a problem', content: [h('p.muted.small', 'Something not working? Tell us, and we\'ll look into it.'), chips, h('div', { style: { height: '10px' } }), words, sent, err, send] });
  const about = { phone: '', version: SHADOW_WAVE_VERSION, app: inAndroidApp() ? 'Android app' : matchMedia('(display-mode: standalone)').matches ? 'Installed website' : 'Website', where, net: QUALITY_LABELS[adaptive.get().quality] || 'Unknown' };
  const known = phone().catch(() => '').then(p => { about.phone = p; sent.textContent = `Sent with it: ${[p, about.app, `version ${about.version}`, `internet: ${about.net}`, where].filter(Boolean).join(' · ')}`; });
  async function go() {
    if (sending) return;
    if (navigator.onLine === false) { err.textContent = 'You\'re offline. Send it when you\'re back online.'; return; }
    sending = true; err.textContent = ''; paint();
    try {
      await known;
      await submitReport({ type: 'problem', reason: area, details: words.value.trim(), about });
      s.close(); toast('Thanks! Your report was sent.', { type: 'success' });
    } catch (e) { err.textContent = errMsg(e); sending = false; paint(); }
  }
}
