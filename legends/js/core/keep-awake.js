/**
 * keep-awake.js — the screen stays on while a live is open: a phone that locks itself stops the camera.
 *
 *   const letSleep = keepAwake();   …   letSleep();
 *
 * The browser lets go by itself whenever the page is hidden, so it is asked again when the page is back.
 * It can also refuse (battery saver, an older browser): then the phone's own screen timeout counts, and a
 * tap asks once more. Nothing here can hold up a live.
 */
export function keepAwake() {
  if (!navigator.wakeLock?.request) return () => {};
  let lock = null, asking = false, over = false;
  async function ask() {
    if (over || asking || (lock && !lock.released) || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (over) l.release().catch(() => {}); else lock = l; // the live ended while the browser was answering
    } catch { /* refused: the next tap, or coming back to the page, asks again */ }
    asking = false;
  }
  document.addEventListener('visibilitychange', ask);
  document.addEventListener('pointerup', ask);
  ask();
  return () => {
    if (over) return;
    over = true;
    document.removeEventListener('visibilitychange', ask);
    document.removeEventListener('pointerup', ask);
    lock?.release().catch(() => {}); lock = null;
  };
}
