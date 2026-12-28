/** sound-sheet.js — the live's ⋯ → Sound, for whoever is on stage: voice or music, and what to do about an echo. */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { toast } from './toast.js';
import { keepSoundMode } from '../services/sound.js';

const MODES = [
  ['voice', 'mic', 'Voice', 'Clear talking. Background noise is taken out, and most music with it.'],
  ['music', 'music', 'Music', 'Lets music, singing and instruments through. Use it in a quiet room.'],
];
export function openSoundSheet(stage) {
  let busy = null;
  const list = h('div.action-list', { role: 'radiogroup', 'aria-label': 'Microphone' });
  const paint = () => mount(list, ...MODES.map(([key, ic, name, text]) => {
    const on = (busy || stage.sound) === key;
    return h('button.action-item.sound-choice', { type: 'button', role: 'radio', 'aria-checked': String(on), disabled: !!busy, 'data-sound': key, onclick: () => pick(key, name) },
      raw(icon(ic, 20)), h('span.grow', h('b', name), h('span.small.muted', text)), on ? raw(icon('check', 20)) : null);
  }));
  async function pick(key, name) {
    if (busy || key === stage.sound) return;
    busy = key; paint();
    try { await stage.setSound(key); keepSoundMode(key); toast(`${name} sound is on.`); }
    catch { toast('Your phone couldn\'t change the sound.', { type: 'error' }); }
    busy = null; paint();
  }
  paint();
  openSheet({ title: 'Sound', content: [list,
    h('div.notice.info.sound-echo', h('b', 'Hearing an echo?'), h('ul',
      h('li', 'The person who hears themselves isn\'t the cause. Somebody else\'s phone is picking up its own speaker.'),
      h('li', 'Everyone on stage: use earbuds, or turn the volume down.'),
      h('li', 'Two phones in one room: mute one microphone and turn that phone\'s volume all the way down.')))] });
}
