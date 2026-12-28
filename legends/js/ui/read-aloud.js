/**
 * read-aloud.js — ⋯ → Read comments aloud: this phone's own voice (speechSynthesis) reads the live's comments to
 * whoever switched it on. Nothing is sent anywhere, so nobody else hears it; off until each person chooses it.
 *
 *   'live'    this live only: gone when they leave it
 *   'always'  every live, kept on this phone
 * A busy chat is thinned out instead of being read minutes late. Links, repeats and emoji aren't read.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

const KEY = 'legends.readAloud', WAITING = 5, LONGEST = 140, AFTER_STOP = 300, NO_START = 4000, REPEATS = 2, REPEAT_MS = 30000;
export const canRead = () => typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance === 'function';
const kept = () => { try { return localStorage.getItem(KEY) === 'always'; } catch { return false; } };
const keep = on => { try { on ? localStorage.setItem(KEY, 'always') : localStorage.removeItem(KEY); } catch { /* this live only */ } };

const plain = s => String(s || '').replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]/gu, ' ').replace(/(.)\1{3,}/gu, '$1$1$1').replace(/\s+/g, ' ').trim();
/** What to say for a comment; '' = nothing. */
export function spoken(m) {
  const text = plain(m.text), name = plain(m.name).slice(0, 24) || 'Somebody';
  if (!/[\p{L}\p{N}]/u.test(text) || /https?:|www\.|\b[\w-]+\.(com|net|org|io|me|tv|gg|ly|co|app|live|link|xyz)\b/i.test(text)) return '';
  return `${name} says: ${text.length > LONGEST ? `${text.slice(0, LONGEST).replace(/\s\S*$/, '')}…` : text}`;
}

/** A voice for this phone's language that is on the phone itself; null: the phone's usual one. */
function pickVoice() {
  const all = speechSynthesis.getVoices?.() || [], want = (navigator.language || 'en-US').replace('_', '-').toLowerCase();
  const lang = v => String(v.lang).replace('_', '-').toLowerCase(), fits = all.filter(v => lang(v).split('-')[0] === want.split('-')[0]);
  const best = v => (v.localService ? 4 : 0) + (lang(v) === want ? 2 : 0) + (v.default ? 1 : 0);
  return fits.sort((a, b) => best(b) - best(a))[0] || null;
}

const CHOICES = [
  ['off', 'volumeOff', 'Off', 'Comments aren\'t read.'],
  ['live', 'volume', 'This live only', 'Goes off when you leave this live.'],
  ['always', 'live', 'Every live', 'Stays on, on this phone, until you turn it off.'],
];

export function mountReadAloud({ me, onStage }) {
  let mode = canRead() && kept() ? 'always' : 'off', queue = [], now = null, timer = null, later = null, free = 0, closed = false, tap = null;
  const seen = new Set(); let said = []; // who wrote what lately, for repeats
  let first = true;

  const waitForTap = () => {
    if (tap) return;
    tap = () => { document.removeEventListener('click', tap, true); tap = null; next(); };
    document.addEventListener('click', tap, true);
  };
  /** Stops the voice. What is said right after a stop is swallowed by some phones: the next one waits a moment. */
  const hush = () => { speechSynthesis.cancel(); free = Date.now() + AFTER_STOP; };
  /**
   * A phone's voice can't be trusted to tell: some never start, never say that they ended, or fail while another sound
   * begins. So each comment is watched, and one that wasn't heard is said once more, with the phone's usual voice.
   */
  function done(u, e) {
    if (now?.u !== u) return;
    const was = now; now = null; clearInterval(timer);
    // A phone that wants a tap on the screen before it makes a sound: the comment waits for it.
    if (e?.error === 'not-allowed') { queue.unshift(was); return waitForTap(); }
    if (e && !was.begun && !was.again) { queue.unshift({ ...was, again: true }); free = Date.now() + AFTER_STOP; }
    next();
  }
  function next() {
    if (now || tap || closed || mode === 'off' || !queue.length || document.hidden) return;
    const early = free - Date.now();
    if (early > 0) { clearTimeout(later); later = setTimeout(next, early); return; }
    const one = queue.shift(), u = new SpeechSynthesisUtterance(one.say), t = Date.now();
    now = { ...one, u, begun: 0 };
    const voice = one.again ? null : pickVoice();
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.onstart = () => { if (now?.u === u) now.begun ||= Date.now(); };
    u.onend = () => done(u); u.onerror = e => done(u, e);
    timer = setInterval(() => {
      if (now?.u !== u) return;
      const { begun } = now, longest = 4000 + one.say.length * 150;
      if (!begun && Date.now() - t > NO_START) { hush(); done(u, { error: 'silent' }); }
      else if (begun && (Date.now() - begun > longest || (!speechSynthesis.speaking && Date.now() - begun > 1000))) { hush(); done(u); }
    }, 250);
    speechSynthesis.resume?.(); // left paused by a call, or by the app being in the background
    speechSynthesis.speak(u);
  }
  function quiet() {
    queue = []; now = null; clearInterval(timer); clearTimeout(later);
    if (tap) { document.removeEventListener('click', tap, true); tap = null; }
    if (canRead()) hush();
  }
  // Away from the app the voice is cut off, and may never tell: start afresh with what comes in from now on.
  const back = () => { if (mode === 'off' || closed) return; if (document.hidden) quiet(); else next(); };
  document.addEventListener('visibilitychange', back);
  function choose(v) {
    mode = v; keep(v === 'always');
    if (v === 'off') return quiet();
    // Said inside the tap: that is what lets a phone speak later on, and they hear what it sounds like.
    // Tapping the same one again is a way to test it.
    if (now) return;
    queue.unshift({ id: '', say: 'Comments will be read to you.' }); free = 0; next();
  }
  function sheet() {
    const list = h('div.action-list', { role: 'radiogroup', 'aria-label': 'Read comments aloud' });
    const paint = () => mount(list, ...CHOICES.map(([key, ic, name, text]) => h('button.action-item.sound-choice', { type: 'button', role: 'radio', 'aria-checked': String(mode === key), 'data-read': key, onclick: () => { choose(key); paint(); } },
      raw(icon(ic, 20)), h('span.grow', h('b', name), h('span.small.muted', text)), mode === key ? raw(icon('check', 20)) : null)));
    paint();
    openSheet({ title: 'Read comments aloud', content: [list, h('div.notice.info.sound-echo', { 'data-read-note': '' }, h('b', 'Only you hear it.'),
      h('span', onStage() ? ' You\'re on stage: use earbuds, or your microphone may pick the voice up.' : ' It\'s your phone\'s own voice. Everybody chooses for themselves.'))] });
  }
  return {
    get mode() { return mode; },
    /** The chat as it is now, oldest first. What was there before I came isn't read. */
    chat(msgs) {
      const ids = new Set(msgs.map(m => m.id));
      queue = queue.filter(q => !q.id || ids.has(q.id)); // deleted meanwhile
      if (now?.id && !ids.has(now.id)) { const u = now.u; hush(); done(u); }
      for (const m of msgs) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        if (first || mode === 'off' || closed || m.type !== 'chat' || m.userId === me) continue;
        const say = spoken(m), key = `${m.userId} ${plain(m.text).toLowerCase()}`, t = Date.now();
        said = said.filter(x => t - x.t < REPEAT_MS);
        if (!say || said.filter(x => x.key === key).length >= REPEATS) continue; // the same person, over and over
        said.push({ key, t });
        queue.push({ id: m.id, say });
      }
      first = false;
      if (queue.length > WAITING) queue = queue.slice(-WAITING);
      next();
    },
    menuItem: () => canRead() && { label: 'Read comments aloud', icon: 'volume', onClick: sheet },
    destroy() { if (closed) return; closed = true; document.removeEventListener('visibilitychange', back); quiet(); },
  };
}
