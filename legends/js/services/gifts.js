/**
 * gifts.js — virtual gifts.
 *
 * The catalog is data-driven: add an entry to shared/gift-catalog.js (or a doc to Firestore
 * giftCatalog, which overrides price/enabled) and it appears everywhere —
 * gift panel, animations, battles and history — with no UI changes.
 *
 * Sending is done by the Worker (/legends/gift): it verifies the Firebase ID token,
 * re-reads the price, and atomically debits the wallet, credits the creator,
 * records the transaction and adds battle points. Clients never write balances.
 */
import { db, auth } from '../core/firebase.js';
import { doc, onSnapshot, collection, query, where, orderBy, limit, getDocs } from '../core/fb.js';
import { COL, WORKER_URL } from '../core/config.js';

import { GIFTS } from '../../shared/gift-catalog.js';
export { GIFTS };
export const giftById = id => GIFTS.find(g => g.id === id);

let catalog = GIFTS;
export async function loadCatalog() {
  try {
    const s = await getDocs(collection(db, COL.giftCatalog));
    const remote = new Map(s.docs.map(d => [d.id, d.data()]));
    catalog = GIFTS.map(g => {
      const r = remote.get(g.id);
      if (!r) return g;
      return { ...g, coins: typeof r.coins === 'number' ? r.coins : g.coins, enabled: r.enabled !== false };
    }).filter(g => g.enabled !== false);
  } catch { catalog = GIFTS; }
  return catalog;
}
export const getCatalog = () => catalog;

export function watchWallet(uid, cb) {
  return onSnapshot(doc(db, COL.wallets, uid), s => cb(s.exists() ? (s.data().shadowCoins || 0) : 0), () => cb(null));
}

/** context: { type: 'post'|'live'|'battle'|'profile', id, battleId?, side? } */
export async function sendGift(giftId, recipientUid, context) {
  const user = auth.currentUser; if (!user) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to send gifts.' });
  let res;
  try {
    res = await fetch(`${WORKER_URL}/legends/gift`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: await user.getIdToken(), giftId, recipientUid, context, clientTxId: crypto.randomUUID() }),
    });
  } catch {
    throw Object.assign(new Error('network'), { userMessage: 'Gift service unreachable. The Legends Worker may not be deployed yet.' });
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) throw Object.assign(new Error('nf'), { userMessage: 'Gift service not deployed yet — redeploy the Worker (see LEGENDS_PLAN.md).' });
  if (!res.ok) {
    const map = {
      insufficient_coins: 'Not enough Shadow Coins.',
      not_configured: 'Gifting isn\'t configured on the server yet (service account secrets missing).',
      self_gift: 'You can\'t gift yourself.',
      gifting_disabled: 'Gifting is currently disabled by the platform.',
    };
    throw Object.assign(new Error(data.error || 'gift'), { userMessage: map[data.error] || data.message || 'Gift could not be sent.', code: data.error });
  }
  return data; // { ok, txId, balance }
}

export async function giftHistory(uid, dir = 'received', max = 50) {
  const field = dir === 'received' ? 'recipientId' : 'senderId';
  const s = await getDocs(query(collection(db, COL.giftTx), where(field, '==', uid), orderBy('createdAt', 'desc'), limit(max)));
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}

/** Buying coins reuses the existing PayPal worker contract from snx-gifts.js. */
export const PAYPAL_WORKER = 'https://snx-paypal-worker.nthntjrn.workers.dev/paypal';
export async function startCoinPurchase(usdAmount) {
  const user = auth.currentUser; if (!user) throw new Error('Sign in first.');
  const idToken = await user.getIdToken();
  sessionStorage.setItem('snxg_paypal_idtoken', idToken);
  const r = await fetch(`${PAYPAL_WORKER}/create-order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usdAmount, idToken }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.success || !d.approveLink) throw Object.assign(new Error('pp'), { userMessage: d.error || 'Payment service unavailable.' });
  location.href = d.approveLink;
}
