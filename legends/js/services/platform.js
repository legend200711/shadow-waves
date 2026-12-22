/**
 * platform.js — platform switches set in the Admin Control Center, live for every Legend.
 *   siteSettings/features: live, battles, uploads, registrations, maintenance (+ maintenanceMessage)
 *   siteSettings/app: defaultBattleSeconds
 * Both are public reads. The app uses them to explain a paused feature before trying it; the
 * security rules and the Worker enforce the same switches, so this is never the only check.
 */
import { db } from '../core/firebase.js';
import { doc, onSnapshot } from '../core/fb.js';
import { COL, APP } from '../core/config.js';

const state = { features: {}, app: {}, ready: false };
const subs = new Set();
let started = false;
const DEFAULT_BATTLE_SECONDS = APP.battleSeconds;

export function startPlatform() {
  if (started) return;
  started = true;
  onSnapshot(doc(db, COL.siteSettings, 'features'), s => { state.features = s.exists() ? s.data() : {}; state.ready = true; emit(); }, () => { state.ready = true; emit(); });
  onSnapshot(doc(db, COL.siteSettings, 'app'), s => {
    state.app = s.exists() ? s.data() : {};
    // The default battle length the host's battle setup starts from (the host can still change it).
    const sec = Number(state.app.defaultBattleSeconds);
    APP.battleSeconds = [60, 180, 300].includes(sec) ? sec : DEFAULT_BATTLE_SECONDS;
    emit();
  }, () => {});
}
function emit() { subs.forEach(fn => { try { fn(state); } catch (e) { console.error('[platform]', e); } }); }
export const platform = {
  get: () => state,
  subscribe(fn) { subs.add(fn); fn(state); return () => subs.delete(fn); },
};
/** On unless the Admin Control Center turned it off. */
export const featureOn = name => state.features?.[name] !== false;

const PAUSED = {
  live: 'Going live is paused by the LEGENDS team right now. Try again later.',
  battles: 'Battles are paused by the LEGENDS team right now.',
  uploads: 'Posting is paused by the LEGENDS team right now. Try again later.',
  registrations: 'New Legend sign-ups are paused right now. Please try again later.',
};
/** Throws a friendly error when the feature is off. */
export function requireFeature(name) {
  if (!featureOn(name)) throw Object.assign(new Error(`${name}_paused`), { userMessage: PAUSED[name] || 'This is paused right now.', code: `${name}_paused` });
}
