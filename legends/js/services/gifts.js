/**
 * gifts.js — virtual gifts.
 *
 * The catalog is data-driven: add an entry to shared/gift-catalog.js (or a doc to Firestore
 * giftCatalog, which overrides price/enabled) and it appears everywhere —
 * gift panel, animations, battles and history — with no UI changes.
 *
 * Sending is done by the Worker (/legends/gift): it verifies the Firebase ID token,
 * re-reads the price, and atomically debits the wallet, credits the creator and
 * records the transaction. Clients never write balances. Gifts never change battle
 * scores: battles count viewers' taps only.
 *
 * TEST coins: an account granted testEntitlements/{uid} in the Firebase console sends
 * free TEST gifts. They show in lives like any gift, but move no coins: the Worker records
 * them only in testGiftTransactions/{uid}/gifts, never in wallets, earnings or giftTransactions.
 */
import { canBuyCoins } from '../core/android-app.js';
import { db, auth } from '../core/firebase.js';
import { doc, onSnapshot, collection, query, where, orderBy, limit, getDocs, getDoc } from '../core/fb.js';
import { COL, WORKER_URL } from '../core/config.js';
import { store } from '../core/store.js';
import { getDocsIndexed, desc } from '../core/index-fallback.js';

const TEST_ENT = COL.testEntitlements || 'testEntitlements';
const TEST_TX = COL.testGiftTx || 'testGiftTransactions';

import { GIFTS } from '../../shared/gift-catalog.js';
export { GIFTS };
let byId = new Map(GIFTS.map(g => [g.id, g]));
/** Built-in or custom gift by id (custom gifts once the catalog has loaded). */
export const giftById = id => byId.get(id) || GIFTS.find(g => g.id === id);

/** Gift art and animations are uploaded through the Admin Control Center (https, or the emulator). */
const assetUrl = u => (typeof u === 'string' && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(u) ? u : '');
let catalog = GIFTS, categories = [], loading = null;
/**
 * The gift catalog: built-in gifts with the Admin Control Center's changes (price, name, on/off,
 * category, order, uploaded art), plus custom gifts. The Worker re-reads all of it on every gift.
 */
export function loadCatalog() {
  loading ||= (async () => {
    try {
      const [s, cats] = await Promise.all([getDocs(collection(db, COL.giftCatalog)), getDoc(doc(db, COL.siteSettings || 'siteSettings', 'giftCategories')).catch(() => null)]);
      const remote = new Map(s.docs.map(d => [d.id, d.data()]));
      const built = GIFTS.map((g, i) => {
        const r = remote.get(g.id);
        if (!r) return { ...g, order: i };
        return {
          ...g, coins: typeof r.coins === 'number' && r.coins > 0 ? r.coins : g.coins, enabled: r.enabled !== false && r.deleted !== true,
          name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 40) : g.name,
          image: assetUrl(r.image), animation: assetUrl(r.animation), category: String(r.category || ''), order: typeof r.order === 'number' ? r.order : i,
        };
      });
      const custom = s.docs.filter(d => !GIFTS.some(g => g.id === d.id)).map(d => ({ id: d.id, ...d.data() }))
        .filter(r => r.custom === true && r.deleted !== true && typeof r.coins === 'number' && r.coins >= 1 && r.name && assetUrl(r.image))
        .map(r => ({ id: r.id, name: String(r.name).slice(0, 40), coins: r.coins, tier: [1, 2, 3].includes(r.tier) ? r.tier : 1, glyph: 'flame',
          image: assetUrl(r.image), animation: assetUrl(r.animation), category: String(r.category || ''), enabled: r.enabled !== false, order: typeof r.order === 'number' ? r.order : 100, custom: true }));
      const all = [...built, ...custom];
      byId = new Map(all.map(g => [g.id, g]));
      catalog = all.filter(g => g.enabled !== false).sort((a, b) => a.order - b.order);
      const list = cats?.exists?.() ? cats.data().list : null;
      categories = Array.isArray(list) ? list.filter(c => c && c.id && c.name) : [];
    } catch { catalog = GIFTS; }
    setTimeout(() => { loading = null; }, 30e3); // read again after a while: prices may change
    return catalog;
  })();
  return loading;
}
export const getCatalog = () => catalog;
export const getGiftCategories = () => categories;

export function watchWallet(uid, cb) {
  return onSnapshot(doc(db, COL.wallets, uid), s => cb(s.exists() ? (s.data().shadowCoins || 0) : 0), () => cb(null));
}

/**
 * cb(true) while this account has unlimited TEST coins: an admin-granted testEntitlements/{uid}
 * with unlimitedGiftCoins: true that names the account's current username. The Worker checks
 * the same on every gift, so this only decides what the gift panel shows.
 */
export function watchTestCoins(uid, cb) {
  return onSnapshot(doc(db, TEST_ENT, uid), s => {
    const d = s.exists() ? s.data() : null;
    const mine = String(store.get().profile?.username || '').toLowerCase();
    cb(!!(d && d.unlimitedGiftCoins === true && mine && String(d.username || '').trim().replace(/^@/, '').toLowerCase() === mine));
  }, () => cb(false));
}

/** This account's TEST gift ledger, newest first (TEST gifts only; real gifts are in giftHistory). */
export async function testGiftHistory(uid, max = 50) {
  const s = await getDocs(query(collection(db, TEST_TX, uid, 'gifts'), orderBy('createdAt', 'desc'), limit(max)));
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * context: { type: 'post'|'live'|'battle'|'profile', id, battleId?, side? }
 * test: the panel shows TEST coins, so the Worker must send a TEST gift or refuse; it never
 * falls back to spending real coins.
 */
export async function sendGift(giftId, recipientUid, context, { test = false, clientTxId = crypto.randomUUID() } = {}) {
  const user = auth.currentUser; if (!user) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to send gifts.' });
  // One id per gift: the Worker treats a repeat of the same id as the same gift, so a retry can't send twice.
  const post = async (freshToken) => fetch(`${WORKER_URL}/legends/gift`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: await user.getIdToken(freshToken), giftId, recipientUid, context, clientTxId, ...(test ? { mode: 'test' } : {}) }),
  });
  let res;
  try {
    // A lost connection or a busy server: try again with the same id, so the gift is paid once however often it arrives.
    for (let i = 0; ; i++) {
      try { res = await post(false); if (res.status !== 503 || i >= 2) break; } catch (e) { if (i >= 2) throw e; }
      await new Promise(r => setTimeout(r, 700 * (i + 1)));
    }
    if (res.status === 401) res = await post(true); // sign-in refused: retry once with a freshly issued token
  } catch {
    throw Object.assign(new Error('network'), { uncertain: true, userMessage: 'The gift server can\'t be reached. Check your connection, then tap Send again: this gift can\'t be charged twice.' });
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) throw Object.assign(new Error('nf'), { userMessage: 'Gift service not deployed yet — redeploy the Worker (see LEGENDS_PLAN.md).' });
  if (!res.ok) {
    const map = {
      insufficient_coins: 'Not enough Shadow Coins.',
      not_configured: 'Gifting isn\'t configured on the server yet (service account secrets missing).',
      self_gift: 'You can\'t gift yourself.',
      gifting_disabled: 'Gifting isn\'t open right now. Nothing was sent or charged.',
      test_coins_unavailable: 'TEST coins aren\'t available for this account right now. Nothing was sent or charged.',
      blocked: 'You can\'t send gifts to this Legend.',
      unauthenticated: 'Your sign-in has expired. Sign out and back in, then try again.',
      recipient_not_found: 'This Legend\'s profile could not be found.',
      gift_disabled: 'This gift is turned off right now. Pick another one.',
      unknown_gift: 'The server doesn\'t know this gift. Redeploy the Worker so its gift list matches the app.',
      battle_not_running: 'The battle isn\'t running any more.',
      busy: 'Too many gifts at once. Try again.',
      gift_failed: 'The server could not save the gift. Nothing was sent or charged. Try again.',
      service_auth_failed: 'The gift server could not sign in to the database (check the Worker\'s service account secrets). Nothing was sent or charged.',
    };
    const reasons = {
      live_not_found: 'This live could not be found. It may have ended.',
      live_not_on: 'This live has ended.',
      recipient_not_in_live: 'This Legend is no longer in the live.',
    };
    // Always name the server's code, so an unexpected refusal can be traced.
    const code = data.error || `http_${res.status}`;
    const text = (data.error === 'bad_context' && reasons[data.reason]) || map[data.error] || data.message || 'Gift could not be sent.';
    throw Object.assign(new Error(code), { uncertain: res.status >= 500, userMessage: `${text} (${code}${data.reason ? `: ${data.reason}` : ''})`, code: data.error });
  }
  return data; // { ok, txId, test, balance (null for TEST gifts), coins }
}

export async function giftHistory(uid, dir = 'received', max = 50) {
  const field = dir === 'received' ? 'recipientId' : 'senderId';
  const mine = [collection(db, COL.giftTx), where(field, '==', uid)];
  // Newest first needs the giftTransactions (field, createdAt) index; without it, sort on the device.
  const { docs } = await getDocsIndexed(`Gift history (${dir})`,
    query(...mine, orderBy('createdAt', 'desc'), limit(max)), query(...mine, limit(Math.max(max, 300))), desc('createdAt'));
  return docs.slice(0, max).map(d => ({ id: d.id, ...d.data() }));
}

/** Buying coins reuses the existing PayPal worker contract from snx-gifts.js. */
export const PAYPAL_WORKER = 'https://snx-paypal-worker.nthntjrn.workers.dev/paypal';
export async function startCoinPurchase(usdAmount) {
  if (!canBuyCoins()) throw Object.assign(new Error('gifting_closed'), { userMessage: 'Coins aren\'t on sale right now.' });
  const user = auth.currentUser; if (!user) throw new Error('Sign in first.');
  const idToken = await user.getIdToken();
  sessionStorage.setItem('snxg_paypal_idtoken', idToken);
  const r = await fetch(`${PAYPAL_WORKER}/create-order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usdAmount, idToken }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.success || !d.approveLink) throw Object.assign(new Error('pp'), { userMessage: d.error || 'Payment service unavailable.' });
  location.href = d.approveLink;
}
