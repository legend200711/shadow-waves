/**
 * sound.js — what this phone's microphone is for: talking, or music too. Kept on this phone.
 *
 *   voice  background noise is taken out and the level is kept even. That also takes out most music.
 *   music  neither, so instruments, singing and a song in the room come through (and so does the room's noise).
 * Echo removal stays on in both: it takes out what this phone's own speaker plays.
 */
const KEY = 'legends.sound';
export const soundMode = () => { try { return localStorage.getItem(KEY) === 'music' ? 'music' : 'voice'; } catch { return 'voice'; } };
export const keepSoundMode = m => { try { m === 'music' ? localStorage.setItem(KEY, m) : localStorage.removeItem(KEY); } catch { /* this live only */ } };
export const micFor = m => ({ echoCancellation: true, noiseSuppression: m !== 'music', autoGainControl: m !== 'music' });
/** Bits a second for the microphone: a voice needs few, music more. Small next to any video. */
export const soundBitrate = m => (m === 'music' ? 96_000 : 40_000);
