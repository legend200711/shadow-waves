/**
 * config.js — runtime configuration for Legends.
 *
 * Production values come from the project-wide snw-config.js.
 * Emulator mode (local development / automated tests) is only honoured on
 * localhost, so a crafted link can never point a real user at a fake backend.
 */
import { WAVE_WORKER_URL } from '../../../snw-config.js';

const params  = new URLSearchParams(location.search);
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);

export const EMULATOR = isLocal && (params.has('emulator') || sessionStorage.getItem('legends.emulator') === '1');
if (EMULATOR) sessionStorage.setItem('legends.emulator', '1');

export const EMULATOR_HOST = '127.0.0.1';
export const WORKER_URL = EMULATOR
  ? (params.get('worker') || sessionStorage.getItem('legends.worker') || 'http://127.0.0.1:8787')
  : WAVE_WORKER_URL;
if (EMULATOR && params.get('worker')) sessionStorage.setItem('legends.worker', params.get('worker'));

/** Media goes to Cloudflare R2 through the Worker. Emulator runs use the Storage
 *  emulator unless ?r2 is given (then the local Worker's R2 stand-in is used). */
export const R2_UPLOADS = !EMULATOR || params.has('r2') || sessionStorage.getItem('legends.r2') === '1';
if (EMULATOR && params.has('r2')) sessionStorage.setItem('legends.r2', '1');

/** Notifications on this phone or computer (services/push.js) and the service worker that shows them.
 *  Emulator runs do without both unless ?push is given. */
export const PUSH = !EMULATOR || params.has('push') || sessionStorage.getItem('legends.push') === '1';
if (EMULATOR && params.has('push')) sessionStorage.setItem('legends.push', '1');

/** Firestore collection names. Posts live in the pre-existing `videos` collection
 *  so content uploaded through the classic Wave pages appears in Legends too. */
export const COL = {
  users: 'users',
  usernames: 'usernames',
  posts: 'videos',
  flames: 'flames',
  dailyFlames: 'dailyFlames',
  follows: 'follows',
  blocks: 'waveBlocks',
  dms: 'waveDMs',
  notifications: 'notifications',
  liveRooms: 'liveRooms',
  battles: 'battles',
  battleStats: 'battleStats',  // each Legend's Host vs Host record: wins, losses, streaks (services/battles.js)
  reports: 'reports',
  giftCatalog: 'giftCatalog',
  giftTx: 'giftTransactions',
  wallets: 'wallets',
  dfCommunities: 'dailyFlameCommunities', // THE DAILY FLAME (live loyalty levels per creator)
  siteSettings: 'siteSettings',
  testEntitlements: 'testEntitlements',       // TEST gift coins, granted in the Firebase console only
  testGiftTx: 'testGiftTransactions',         // TEST gift ledger: {uid}/gifts/{txId} (never real coins)
};

export const APP = {
  name: 'LEGENDS',
  maxSeats: 6,                 // host + 5 co-hosts
  battleSeconds: 180,
  battleCountdown: 5,
  dailyFlameValue: 10,
  feedPageSize: 8,
  maxVideoBytes: 2 * 1024 ** 3,
  maxImageBytes: 10 * 1024 ** 2,
  r2PartSize: 10 * 1024 * 1024,
};

/** Live categories shown in Live Feed and Go Live. Add here to extend. */
export const LIVE_CATEGORIES = ['Just Chatting', 'Music', 'Gaming', 'Battles', 'Talent', 'Art', 'Fitness', 'Comedy', 'IRL'];
/** Discovery topics for posts. */
export const TOPICS = ['Music', 'Dance', 'Comedy', 'Gaming', 'Art', 'Fitness', 'Fashion', 'Food', 'Tech', 'Sports', 'Travel'];
