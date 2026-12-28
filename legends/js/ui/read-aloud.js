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

const KEY = 'legends.readAloud', WAITING = 3, LONGEST = 140, STUCK = 20000;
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

const CHOICES = [
  ['off', 'volumeOff', 'Off', 'Comments aren\'t read.'],
  ['live', 'volume', 'This live only', 'Goes off when you leave this live.'],
  ['always', 'live', 'Every live', 'Stays on, on this phone, until you turn it off.'],
];

export function mountReadAloud({ me, onStage }) {
  let mode = canRead() && kept() ? 'always' : 'off', queue = [], now = null, timer = null, closed = false, tap = null;
  const seen = new Set(), said = []; // the last few texts, for repeats
  let first = true;

  const waitForTap = () => {
    if (tap) return;
    tap = () => { document.removeEventListener('click', tap, true); tap = null; next(); };
    document.addEventListener('click', tap, true);
  };
  function done(u, e) {
    if (now?.u !== u) return;
    const was = now; now = null; clearTimeout(timer);
    // A phone that wants a tap on the screen before it makes a sound: the comment waits for it.
    if (e?.error === 'not-allowed') { queue.unshift(was); queue.length = Math.min(queue.length, WAITING); return waitForTap(); }
    next();
  }
  function next() {
    if (now || tap || closed || mode === 'off' || !queue.length) return;
    const one = queue.shift(), u = new SpeechSynthesisUtterance(one.say);
    now = { ...one, u };
    u.lang = navigator.language || 'en-US'; u.onend = () => done(u); u.onerror = e => done(u, e);
    timer = setTimeout(() => { if (now?.u === u) { speechSynthesis.cancel(); done(u); } }, STUCK); // some phones never say it ended
    speechSynthesis.speak(u);
  }
  function quiet() {
    queue = []; now = null; clearTimeout(timer);
    if (tap) { document.removeEventListener('click', tap, true); tap = null; }
    if (canRead()) speechSynthesis.cancel();
  }
  function choose(v) {
    if (v === mode) return;
    const was = mode; mode = v; keep(v === 'always');
    if (v === 'off') return quiet();
    // Said inside the tap: that is what lets a phone speak later on, and they hear what it sounds like.
    if (was === 'off') { queue = [{ id: '', say: 'Comments will be read to you.' }]; next(); }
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
      if (now?.id && !ids.has(now.id)) { const u = now.u; speechSynthesis.cancel(); done(u); }
      for (const m of msgs) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        if (first || mode === 'off' || closed || m.type !== 'chat' || m.userId === me) continue;
        const say = spoken(m), key = plain(m.text).toLowerCase();
        if (!say || said.includes(key)) continue;
        said.push(key); if (said.length > 8) said.shift();
        queue.push({ id: m.id, say });
      }
      first = false;
      if (queue.length > WAITING) queue = queue.slice(-WAITING);
      next();
    },
    menuItem: () => canRead() && { label: 'Read comments aloud', icon: 'volume', onClick: sheet },
    destroy() { if (closed) return; closed = true; quiet(); },
  };
}
