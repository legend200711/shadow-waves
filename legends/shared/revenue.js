/**
 * revenue.js — how a gift's coins are shared. The single source of truth, imported by the Worker
 * (which does every calculation that counts) and by the browser (which only explains the split).
 *
 *   'host'    a gift to the host's own box:     80% host  · 20% LEGENDS
 *   'guest'   a gift to a guest's box:          80% guest · 20% host · 0% LEGENDS
 *   'direct'  a gift on a post or Legend File:  90% creator · 10% LEGENDS (not a livestream box: unchanged)
 *
 * The box is decided by who the gift was sent to, never by battles, layouts or who is on screen.
 *
 * Amounts are whole numbers of HUNDREDTHS of a coin. A price is a whole number of coins and a
 * share a whole percentage, so price × percentage is already an exact number of hundredths:
 * nothing is ever rounded, and the shares always add up to the gift's full value.
 *
 * The shares apply to the gift's full price in Shadow Coins. No processing fee or tax is taken out
 * of a gift. A refund or chargeback reverses every share of that gift, exactly as recorded.
 */
export const UNIT = 100; // hundredths in one coin
export const SPLITS = Object.freeze({
  host:   Object.freeze({ recipient: 80, host: 0,  platform: 20 }),
  guest:  Object.freeze({ recipient: 80, host: 20, platform: 0 }),
  direct: Object.freeze({ recipient: 90, host: 0,  platform: 10 }),
});

/** { gross, recipient, host, platform } in hundredths of a coin. price: whole coins. */
export function splitGift(price, box) {
  const s = SPLITS[box];
  if (!s) throw new Error(`unknown box ${box}`);
  if (!Number.isSafeInteger(price) || price < 1) throw new Error('bad_price');
  const out = { gross: price * UNIT, recipient: price * s.recipient, host: price * s.host, platform: price * s.platform };
  if (out.recipient + out.host + out.platform !== out.gross) throw new Error('split_mismatch');
  return out;
}

/**
 * Whole coins to add to a whole-coin balance for `amount` hundredths, and the fraction carried to
 * the next gift: carry + amount = whole × 100 + newCarry, with 0 ≤ newCarry < 100. Works for
 * negative amounts (reversals) too.
 */
export function carryCoins(carry, amount) {
  const total = (Number.isSafeInteger(carry) ? carry : 0) + amount;
  const whole = Math.floor(total / UNIT);
  return { whole, carry: total - whole * UNIT };
}

/** Which box a gift from the app goes to (for the explanation only: the Worker decides for itself). */
export function boxOf(context, recipientUid) {
  if (context?.type !== 'live' && context?.type !== 'battle') return 'direct';
  if (context.type === 'battle' && context.side) return 'host'; // Host vs Host: both are hosts of their own live
  return recipientUid === context.id ? 'host' : 'guest';
}

/** Hundredths as coins: 1040 → "10.4", 123400 → "1,234". */
export const coinsText = h => ((Number(h) || 0) / UNIT).toLocaleString('en-US', { maximumFractionDigits: 2 });

export const SPLIT_TEXT = Object.freeze({
  host: '80% Host / 20% LEGENDS',
  guest: '80% Guest / 20% Host / 0% LEGENDS',
  direct: '90% Creator / 10% LEGENDS',
});
