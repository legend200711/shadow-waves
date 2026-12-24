/**
 * icons.js — the Legends icon set. Original line icons on a 24px grid,
 * drawn with angular, faceted strokes to match the futuristic identity.
 * icon(name, size?) returns an SVG string to use with raw().
 */
const P = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h4.5v-5.5h4v5.5h4.5V10"/>',
  create: '<path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z"/><path d="M12 8.5v7M8.5 12h7"/>',
  legend: '<path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z"/><circle cx="12" cy="10" r="2.6"/><path d="M7.6 17.2c.9-2 2.5-3 4.4-3s3.5 1 4.4 3"/>',
  live: '<circle cx="12" cy="12" r="2.2"/><path d="M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  bell: '<path d="M6 16V10.5a6 6 0 0 1 12 0V16l1.5 2h-15z"/><path d="M10 20.5h4"/>',
  flame: '<path d="M12 21c-4 0-6.5-2.7-6.5-6.3 0-3.2 2.2-5.3 3.6-7.4.4 1.7 1.2 2.7 2.3 3.2C11 7.4 12.3 4.6 14.6 3c-.3 3.1.9 5 2.3 6.8 1 1.3 1.6 2.9 1.6 4.9C18.5 18.3 16 21 12 21z"/><path d="M12 21c-1.7 0-2.8-1.2-2.8-2.8 0-1.5 1-2.4 1.7-3.6.4.9.9 1.3 1.5 1.5.2-1.2.8-2.2 1.6-2.9.1 1.2.6 2 1.2 2.8.4.6.6 1.2.6 2C15.8 19.8 14.2 21 12 21z"/>',
  gift: '<path d="M4 10h16v10H4zM3 7h18v3H3zM12 7v13"/><path d="M12 7c-1.5-3-5-3.5-5-1.5S10 7 12 7zm0 0c1.5-3 5-3.5 5-1.5S14 7 12 7z"/>',
  share: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v6H4V6h6"/>',
  comment: '<path d="M4 12a8 7 0 1 1 3.3 5.7L4 19.5l1-3.6A6.8 6.8 0 0 1 4 12z"/>',
  more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
  back: '<path d="M15 4.5 7.5 12l7.5 7.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  micOff: '<path d="M9 9V6a3 3 0 0 1 5.8-1M15 10.5V11a3 3 0 0 1-4.3 2.7"/><path d="M5.5 11a6.5 6.5 0 0 0 10.4 5.2M18.5 11c0 .8-.1 1.6-.4 2.3M12 17.5V21M3.5 3.5l17 17"/>',
  cam: '<rect x="3" y="6.5" width="13" height="11" rx="1.5"/><path d="m16 10.5 5-3v9l-5-3"/>',
  camOff: '<path d="M8.5 6.5H14.5A1.5 1.5 0 0 1 16 8v6M16 16v.5a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 16.5V8a1.5 1.5 0 0 1 1.5-1.5"/><path d="m16 10.5 5-3v9l-2-1.2M3.5 3.5l17 17"/>',
  battle: '<path d="M4 4l9 9M4 4h4M4 4v4M20 4l-9 9M20 4h-4M20 4v4"/><path d="m7 14-2.5 2.5 3 3L10 17M17 14l2.5 2.5-3 3L14 17"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  send: '<path d="M21 3 3 10.5l7 2.5 2.5 7z"/><path d="m21 3-11 10"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="m3.5 18 5.5-5.5 4 4 2.5-2.5 5 4.5"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="m10 9 5 3-5 3z"/>',
  settings: '<path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="1.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  block: '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  userPlus: '<circle cx="9.5" cy="8" r="3.5"/><path d="M3 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5M18.5 8v6M15.5 11h6"/>',
  userCheck: '<circle cx="9.5" cy="8" r="3.5"/><path d="M3 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5M15.5 11l2 2 4-4"/>',
  users: '<circle cx="9" cy="8" r="3.3"/><path d="M2.8 19.5c.8-3.2 3.2-5 6.2-5s5.4 1.8 6.2 5M15.5 4.9a3.3 3.3 0 0 1 0 6.3M17.5 14.7c1.9.6 3.2 2.2 3.7 4.8"/>',
  crown: '<path d="m3 8 4.5 4L12 5l4.5 7L21 8l-2 10H5z"/>',
  trophy: '<path d="M7.5 3.8h9v5.6a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 5.6H4.2v1.6a3.6 3.6 0 0 0 3.6 3.6M16.5 5.6h3.3v1.6a3.6 3.6 0 0 1-3.6 3.6M12 13.9v3.3M8.2 20.2h7.6l-1.1-3H9.3z"/>',
  logout: '<path d="M14 4H5v16h9M10 12h11M17.5 8.5 21 12l-3.5 3.5"/>',
  edit: '<path d="M4 20h4L19.5 8.5l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z"/>',
  pause: '<path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z"/>',
  volume: '<path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  volumeOff: '<path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  flip: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18.5 3v4h-4M5.5 21v-4h4"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-4M12 16V8M16 16v-6"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 6.5 15.5 12 12 17.5 8.5 12z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sparkle: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5M6.5 6.5l2.5 2.5M15 15l2.5 2.5M17.5 6.5 15 9M9 15l-2.5 2.5"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/><path d="M12 8v4l3 2"/>',
  // Live moderators: the lead's shield (with a star), pinned messages, clearing the chat, alerts, taking back.
  shieldStar: '<path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z"/><path fill="currentColor" stroke="none" d="m12 7.3 1.4 2.9 3.2.4-2.4 2.2.6 3.1-2.8-1.5-2.8 1.5.6-3.1-2.4-2.2 3.2-.4z"/>',
  pin: '<path d="m14.5 3.5 6 6-3.2 1-3.4 3.4-.6 4.3-3.6-3.6-5.7 5.9 5.1-6.5L5.8 10.7l4.3-.6 3.4-3.4z"/>',
  broom: '<path d="M20 4 12.5 11.5M10 10l4.5 4.5M8.8 11.2 4 14.5c.4 2.4 3.1 5.1 5.5 5.5l3.8-4.8M6.3 17.7l2.2-1.9"/>',
  alert: '<path d="M12 3.8 21.2 20H2.8z"/><path d="M12 10v4.5M12 17.2v.1"/>',
  undo: '<path d="M8.5 5 4 9.5 8.5 14"/><path d="M4 9.5h9.5a5.5 5.5 0 0 1 0 11H9"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  scissors: '<circle cx="6.5" cy="6.5" r="2.7"/><circle cx="6.5" cy="17.5" r="2.7"/><path d="M8.8 8 20 18.5M8.8 16 20 5.5"/>',
  replay: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/><path d="m10.5 9 4.5 3-4.5 3z"/>',
  record: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.6" fill="currentColor"/>',
  laugh: '<circle cx="12" cy="12" r="8.5"/><path d="M7.5 13.5h9a4.5 4.5 0 0 1-9 0z"/><path d="M8.5 9.5l1.5-1 1.5 1M12.5 9.5l1.5-1 1.5 1"/>',
  music: '<path d="M9 18V5.5l11-2v12.5"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  film: '<rect x="3.5" y="4" width="17" height="16" rx="1.5"/><path d="M7.5 4v16M16.5 4v16M3.5 8h4M3.5 12h4M3.5 16h4M16.5 8h4M16.5 12h4M16.5 16h4"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.5 5.2 3.5 8.5S14.3 18.1 12 20.5C9.7 18.1 8.5 15.3 8.5 12S9.7 5.9 12 3.5z"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6L13 3z"/>',
  signal: '<path d="M5 18v-2M9.5 18v-5M14 18V9.5M18.5 18V6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h11"/>',
};
export function icon(name, size = 24, cls = '') {
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.dot}</svg>`;
}
export const ICONS = Object.keys(P);

/* The LEGENDS logo comes from the LEGENDS picture (legends/brand/legends-logo-source.png);
   legends/brand/make-icons.py makes these images from it, and the install icons too. */
const BRAND = new URL('../../brand/', import.meta.url).href;

/** The crowned "L" emblem from the picture + the LEGENDS wordmark; { word: false } for the emblem alone. */
export function logo(size = 28, { word = true } = {}) {
  return `<span class="logo"><img class="logo-mark" src="${BRAND}emblem-64.webp" srcset="${BRAND}emblem-64.webp 64w, ${BRAND}emblem-128.webp 128w" sizes="${size}px" width="${size}" height="${size}" alt="" decoding="async" draggable="false">${word ? '<span class="logo-word">LEGENDS</span>' : ''}</span>`;
}

/** The whole LEGENDS picture, for the sign-in and other brand screens: up to `max` px across,
 *  smaller on short screens so the form below stays in view. */
export function logoArt(max = 176) {
  return `<img class="logo-art" src="${BRAND}logo-256.webp" srcset="${BRAND}logo-256.webp 256w, ${BRAND}logo-512.webp 512w" sizes="${max}px" width="${max}" height="${max}" style="--logo-art:${max}px" alt="LEGENDS" decoding="async" draggable="false">`;
}
