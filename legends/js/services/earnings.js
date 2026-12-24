/**
 * earnings.js — my creator and guest earnings. The Worker calculates and records everything
 * (worker/revenue-api.js); this only reads. Amounts are hundredths of a Shadow Coin.
 */
import { db, auth } from '../core/firebase.js';
import { doc, onSnapshot } from '../core/fb.js';
import { WORKER_URL } from '../core/config.js';

async function ask(args = {}) {
  const user = auth.currentUser; if (!user) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to see your earnings.' });
  let res;
  try {
    res = await fetch(`${WORKER_URL}/legends/earnings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: await user.getIdToken(), ...args }) });
  } catch { throw Object.assign(new Error('network'), { userMessage: 'Couldn\'t reach the earnings service. Check your connection and try again.' }); }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(d.error || 'earnings'), { code: d.error, userMessage: res.status === 404 && !args.live ? 'Earnings aren\'t available on the server yet. Redeploy the Worker.' : res.status === 429 ? 'Too many requests. Wait a moment.' : 'Couldn\'t load your earnings. Try again.' });
  return d;
}
/** { totals, balance, lives, lines, more } */
export const myEarnings = () => ask();
/** The next page of the transaction history, after line `before`. */
export const olderLines = before => ask({ before });
/** One of my lives: { live, guests } */
export const liveBreakdown = key => ask({ live: key });
/** cb() whenever my earnings change (a gift, a commission, a refund), and once at the start. */
export const watchEarnings = (uid, cb) => onSnapshot(doc(db, 'creatorEarnings', uid), () => cb(), () => {});
