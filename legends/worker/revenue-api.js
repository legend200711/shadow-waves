/**
 * revenue-api.js — creator revenue sharing: the ledger behind every paid gift.
 *
 *   POST /legends/earnings            { idToken, live?, before? } → my earnings dashboard
 *   POST /legends/admin/revenue/*     overview, lives, live, transactions, reverse (admin-api.js)
 *
 * The rules (who gets what) are in shared/revenue.js. handleGift (legends-api.js) adds giftWrites()
 * to its own transaction, so the wallet, the shares and the records change together or not at all.
 *
 * What is written (by the Worker only; the security rules let no app write any of it):
 *   giftTransactions/{txId}                   the gift: sender, recipient, live, box, host and each share.
 *                                             Never changed afterwards.
 *   giftReversals/{txId}                      a refund or chargeback of that gift. One per gift: its id is
 *                                             the gift's, and it must not exist yet.
 *   creatorEarnings/{uid}                     availableCoins, pendingCoins, lifetimeCoins (whole coins, as
 *                                             before; coinCarry holds the fraction) and revenue.* totals.
 *   creatorEarnings/{uid}/ledger/{id}         one line per share a Legend earned or had reversed. Append-only.
 *   liveRevenue/{liveKey}                     one live's totals.
 *   liveRevenue/{liveKey}/guests/{uid}        each guest's own record in that live.
 *
 * revenue.*, ledger and liveRevenue amounts, and `split` in giftTransactions, are hundredths of a coin.
 * TEST gifts never get here.
 */
import { SPLITS, splitGift, carryCoins, UNIT } from '../shared/revenue.js';

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const FAR = 9999999999999;
/** Newest-first ids: Firestore lists documents by id, so no index is needed. */
const newestFirst = ms => String(FAR - Math.max(0, Math.floor(num(ms)))).padStart(13, '0');
export const liveKeyOf = (roomId, startedAt) => `${roomId}_${newestFirst(startedAt)}`;

/** creatorEarnings/{uid}: whole coins for the balance (with the fraction carried) and exact totals. */
function earningsWrite(set, uid, doc, { earned, platform = 0, revenue, gift = false }) {
  const e = carryCoins(doc?.coinCarry, earned), p = carryCoins(doc?.platformCarry, platform);
  const inc = { pendingCoins: e.whole, availableCoins: e.whole, lifetimeCoins: e.whole, platformCoins: p.whole };
  for (const [k, v] of Object.entries(revenue)) if (v) inc[`revenue.${k}`] = v;
  return set(`creatorEarnings/${uid}`, { uid, coinCarry: e.carry, platformCarry: p.carry }, { merge: true, inc, serverTime: gift ? ['lastGiftAt'] : ['lastReversalAt'] });
}
/** The totals a gift (sign 1) or its reversal (sign -1) changes, for the recipient and for the host of a guest box. */
function totals(box, s, sign) {
  const x = v => v * sign, back = sign < 0;
  return {
    recipient: box === 'host' ? { personalGross: x(s.gross), personalEarned: x(s.recipient), personalPlatform: x(s.platform), ...(back ? { reversed: s.recipient } : {}) }
      : box === 'guest' ? { guestGross: x(s.gross), guestEarned: x(s.recipient), guestHostPaid: x(s.host), ...(back ? { reversed: s.recipient } : {}) }
        : { directGross: x(s.gross), directEarned: x(s.recipient), directPlatform: x(s.platform), ...(back ? { reversed: s.recipient } : {}) },
    host: { boxGross: x(s.gross), boxCommission: x(s.host), ...(back ? { reversed: s.host } : {}) },
    live: box === 'host' ? { personalGross: x(s.gross), personalEarned: x(s.recipient), personalPlatform: x(s.platform) }
      : { guestGross: x(s.gross), guestEarned: x(s.recipient), hostCommission: x(s.host) },
  };
}
const lineId = (txId, tag = '') => `${newestFirst(Date.now())}_${txId}${tag}`;

/**
 * The revenue part of a paid gift. set(path, data, opts) builds a write (legends-api.js setDoc).
 * g: { txId, box, price, uid, recipientUid, hostUid, names…, room, live… }; earnR / earnH: the
 * recipient's and host's creatorEarnings as read in the same transaction.
 * Returns { split, tx, writes }: tx holds the fields for giftTransactions/{txId}.
 */
export function giftWrites(set, g, earnR, earnH) {
  const { box, price, txId, recipientUid, hostUid, roomId } = g;
  const s = splitGift(price, box), pct = SPLITS[box], t = totals(box, s, 1), isLive = box !== 'direct';
  const liveKey = isLive ? liveKeyOf(roomId, g.liveStartedAt) : null;
  const line = { txId, at: new Date(), box, giftId: g.giftId, giftName: g.giftName, senderId: g.uid, senderName: g.senderName,
    recipientId: recipientUid, recipientName: g.recipientName, hostId: isLive ? hostUid : null, liveKey, battleId: g.battleId || null, status: 'completed',
    gross: s.gross, recipient: s.recipient, host: s.host, platform: s.platform };
  const writes = [
    earningsWrite(set, recipientUid, earnR, { earned: s.recipient, platform: s.platform, revenue: t.recipient, gift: true }),
    set(`creatorEarnings/${recipientUid}/ledger/${lineId(txId)}`, { ...line, kind: box === 'host' ? 'personal' : box, earned: s.recipient }, { mustNotExist: true }),
  ];
  if (box === 'guest') writes.push(
    earningsWrite(set, hostUid, earnH, { earned: s.host, revenue: t.host, gift: true }),
    set(`creatorEarnings/${hostUid}/ledger/${lineId(txId, '_h')}`, { ...line, kind: 'commission', earned: s.host }, { mustNotExist: true }));
  if (isLive) {
    const live = { hostId: hostUid, hostName: g.hostName || '', roomId, title: g.liveTitle || '', startedAt: g.liveStartedAt ? new Date(g.liveStartedAt) : null };
    writes.push(set(`liveRevenue/${liveKey}`, live, { merge: true, inc: { gifts: 1, ...t.live }, serverTime: ['lastGiftAt'] }));
    if (box === 'guest') writes.push(set(`liveRevenue/${liveKey}/guests/${recipientUid}`, { uid: recipientUid, name: g.recipientName, hostId: hostUid }, { merge: true,
      inc: { gifts: 1, gross: s.gross, earned: s.recipient, hostCommission: s.host }, serverTime: ['lastGiftAt'] }));
  }
  return { split: s, writes, tx: {
    creatorCoins: s.recipient / UNIT, hostCoins: s.host / UNIT, platformCoins: s.platform / UNIT, // for display; `split` is exact
    creatorPct: pct.recipient, hostPct: pct.host, platformPct: pct.platform, split: { ...s, unit: 'coin/100' },
    box, hostId: isLive ? hostUid : null, liveId: isLive ? roomId : null, liveKey, liveStartedAt: isLive && g.liveStartedAt ? new Date(g.liveStartedAt) : null,
    recipientBoxId: !isLive ? null : `${roomId}:${box === 'host' ? 'host' : Number.isInteger(g.slot) ? `seat-${g.slot}` : recipientUid}`,
  } };
}

/* ═══════════════ My earnings (creator and guest dashboard) ═══════════════ */
const TOTAL_KEYS = ['personalGross', 'personalEarned', 'personalPlatform', 'boxGross', 'boxCommission', 'guestGross', 'guestEarned', 'guestHostPaid', 'directGross', 'directEarned', 'directPlatform', 'reversed'];
const totalsOf = d => Object.fromEntries(TOTAL_KEYS.map(k => [k, num(d?.revenue?.[k])]));
const LIVE_KEYS = ['gifts', 'personalGross', 'personalEarned', 'personalPlatform', 'guestGross', 'guestEarned', 'hostCommission'];
const liveRow = d => ({ key: d._id, hostId: d.hostId, hostName: d.hostName || '', title: d.title || '', startedAt: d.startedAt || null, lastGiftAt: d.lastGiftAt || null, ...Object.fromEntries(LIVE_KEYS.map(k => [k, num(d[k])])) });
const guestRow = d => ({ uid: d._id, name: d.name || '', gifts: num(d.gifts), gross: num(d.gross), earned: num(d.earned), hostCommission: num(d.hostCommission) });
const lineRow = d => ({ id: d._id, txId: d.txId, at: d.at || null, kind: d.kind, box: d.box, status: d.status, giftId: d.giftId, giftName: d.giftName || '', senderName: d.senderName || '', recipientId: d.recipientId, recipientName: d.recipientName || '',
  gross: num(d.gross), earned: num(d.earned), hostCommission: num(d.host), platform: num(d.platform), battle: !!d.battleId });
const LINES = 40;

/** Everything here is about the caller: their totals, their lives and their ledger. */
export async function myEarnings({ db, f, uid, body, fail }) {
  if (body.live) {
    const key = String(body.live);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(key)) throw fail(400, 'bad_request');
    const live = await db.get(`liveRevenue/${key}`);
    if (!live || live.hostId !== uid) throw fail(404, 'not_found');
    return { live: liveRow(live), guests: (await db.query({ from: 'guests', parent: `liveRevenue/${key}`, limit: 200 })).map(guestRow) };
  }
  const before = /^[A-Za-z0-9_-]{1,300}$/.test(body.before || '') ? body.before : null;
  const lines = await db.query({ from: 'ledger', parent: `creatorEarnings/${uid}`, orderBy: [['__name__', 'ASCENDING']], limit: LINES + 1,
    ...(before ? { startAfter: [{ ref: `creatorEarnings/${uid}/ledger/${before}` }] } : {}) });
  const page = { lines: lines.slice(0, LINES).map(lineRow), more: lines.length > LINES };
  if (before) return page;
  const [e, lives] = await Promise.all([db.get(`creatorEarnings/${uid}`), db.query({ from: 'liveRevenue', where: f.eq('hostId', uid), limit: 30 })]);
  return { ...page, totals: totalsOf(e), balance: { available: num(e?.availableCoins), lifetime: num(e?.lifetimeCoins) }, lives: lives.map(liveRow) };
}

/* ═══════════════ Administrators ═══════════════ */
/** The shares a recorded gift paid, in hundredths. Gifts from before revenue sharing only have whole coins. */
function recordedSplit(x) {
  if (x.split) return { gross: num(x.split.gross), recipient: num(x.split.recipient), host: num(x.split.host), platform: num(x.split.platform) };
  return { gross: num(x.coinAmount) * UNIT, recipient: num(x.creatorCoins) * UNIT, host: 0, platform: num(x.platformCoins) * UNIT };
}
export const revenueRow = (x, reversal = null) => {
  const s = recordedSplit(x);
  return { id: x._id, at: x.createdAt || null, senderId: x.senderId, senderName: x.senderName || '', recipientId: x.recipientId, recipientName: x.recipientName || '', hostId: x.hostId || null,
    box: x.box || 'before', boxId: x.recipientBoxId || null, liveKey: x.liveKey || null, battleId: x.battleId || null, giftName: x.giftName || x.giftId || '',
    ...s, status: reversal ? reversal.kind : x.status || 'completed', reversedAt: reversal?.createdAt || null, reversedReason: reversal?.reason || null };
};

/** Admin operations. K: admin-api.js's helpers. */
export function revenueOps(K) {
  const { fail, needId, needReason, confirmWord, rateWrite, audit, notice, WALLET_LIMITS } = K;
  const withReversals = async (db, rows) => {
    const m = await db.getMany(rows.map(r => `giftReversals/${r._id}`));
    return rows.map(r => revenueRow(r, m.get(`giftReversals/${r._id}`)));
  };
  /**
   * Platform totals, summed from every creator's exact totals. One query per field: Firestore adds up
   * several fields together only over the documents that have all of them, and only with an extra index.
   * They are all read as of the same moment, so gifts arriving meanwhile can't make them disagree.
   */
  async function overview({ db }) {
    const { t: p, r } = await db.snapshot(async tr => {
      const one = (from, field) => db.agg(from, null, { v: ['sum', field] }, undefined, tr).then(x => x.v);
      const [vals, count, gross] = await Promise.all([Promise.all(TOTAL_KEYS.map(k => one('creatorEarnings', `revenue.${k}`))), db.agg('giftReversals', null, { n: ['count'] }, undefined, tr), one('giftReversals', 'split.gross')]);
      return { t: Object.fromEntries(TOTAL_KEYS.map((k, i) => [k, vals[i]])), r: { n: count.n, gross } };
    });
    return {
      host: { gross: p.personalGross, earned: p.personalEarned, platform: p.personalPlatform },
      guest: { gross: p.guestGross, earned: p.guestEarned, hostCommission: p.boxCommission, platform: p.guestGross - p.guestEarned - p.boxCommission },
      direct: { gross: p.directGross, earned: p.directEarned, platform: p.directPlatform },
      reversals: { count: r.n, gross: r.gross },
      balanced: p.personalGross === p.personalEarned + p.personalPlatform && p.guestGross === p.guestEarned + p.boxCommission && p.guestHostPaid === p.boxCommission && p.directGross === p.directEarned + p.directPlatform,
    };
  }
  const lives = async ({ db }) => ({ rows: (await db.query({ from: 'liveRevenue', orderBy: [['lastGiftAt', 'DESCENDING']], limit: 100 })).map(liveRow) });
  async function live({ db, body, f }) {
    const key = needId(body.key, 'key');
    const [d, guests, txs] = await Promise.all([db.get(`liveRevenue/${key}`), db.query({ from: 'guests', parent: `liveRevenue/${key}`, limit: 300 }), db.query({ from: 'giftTransactions', where: f.eq('liveKey', key), limit: 500 })]);
    if (!d) throw fail(404, 'not_found');
    const rows = txs.sort((a, b) => num(b.createdAt) - num(a.createdAt)).slice(0, 200);
    return { live: liveRow(d), guests: guests.map(guestRow), rows: await withReversals(db, rows) };
  }
  async function transactions({ db, body }) {
    const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 100), 1), 200);
    return { rows: await withReversals(db, await db.query({ from: 'giftTransactions', orderBy: [['createdAt', 'DESCENDING']], limit })) };
  }
  /**
   * Refund (the sender gets their coins back) or chargeback (the payment behind the coins was taken
   * back, so they don't) of one gift. Takes back every share exactly as it was recorded. The gift's
   * record is never changed: giftReversals/{txId} is written next to it, once.
   */
  async function reverse({ A, db, body }) {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,300}$/.test(id)) throw fail(400, 'bad_request', { field: 'id' });
    const kind = body.kind === 'refund' ? 'refund' : body.kind === 'chargeback' ? 'chargeback' : null;
    if (!kind) throw fail(400, 'bad_request', { field: 'kind' });
    const reason = needReason(body.reason);
    confirmWord(body, 'REVERSE');
    const pre = await db.get(`giftTransactions/${id}`);
    if (!pre) throw fail(404, 'not_found');
    const p = { tx: `giftTransactions/${id}`, rev: `giftReversals/${id}`, wallet: `wallets/${pre.senderId}`, earnR: `creatorEarnings/${pre.recipientId}`, rate: `adminRate/${A.uid}`,
      earnH: pre.box === 'guest' ? `creatorEarnings/${pre.hostId}` : null, user: `users/${pre.recipientId}`, post: pre.postId ? `videos/${pre.postId}` : null };
    return db.tx(Object.values(p).filter(Boolean), async D => {
      const x = D(p.tx), s = x && recordedSplit(x), price = num(x?.coinAmount);
      if (D(p.rev)) throw fail(409, 'already_reversed');
      if (!x || (x.status || 'completed') !== 'completed' || price < 1 || s.recipient + s.host + s.platform !== s.gross || s.gross !== price * UNIT) throw fail(409, 'not_reversible');
      if (A.role !== 'owner' && [x.senderId, x.recipientId, x.hostId].includes(A.uid)) throw fail(403, 'own_gift');
      if (A.role !== 'owner' && price > WALLET_LIMITS.correctionPerOp) throw fail(403, 'owner_only_amount');
      const box = x.box || null, t = totals(box, s, -1);
      // Gifts from before revenue sharing never entered the revenue totals, so they don't leave them either.
      const line = { txId: id, at: new Date(), kind: 'reversal', box: box || 'before', status: kind, giftId: x.giftId || null, giftName: x.giftName || '', senderId: x.senderId, senderName: x.senderName || '',
        recipientId: x.recipientId, recipientName: x.recipientName || '', hostId: x.hostId || null, liveKey: x.liveKey || null, battleId: x.battleId || null,
        gross: -s.gross, recipient: -s.recipient, host: -s.host, platform: -s.platform };
      const writes = [
        rateWrite(db, A, D, 'sensitive'),
        db.set(p.rev, { txId: id, kind, reason, split: { ...s, unit: 'coin/100' }, coinAmount: price, box, senderId: x.senderId, recipientId: x.recipientId, hostId: x.hostId || null, liveKey: x.liveKey || null,
          coinsReturned: kind === 'refund' ? price : 0, by: A.uid, byName: A.name, byRole: A.role }, { mustNotExist: true, serverTime: ['createdAt'] }),
        earningsWrite(db.set, x.recipientId, D(p.earnR), { earned: -s.recipient, platform: -s.platform, revenue: box ? t.recipient : {} }),
        db.set(`creatorEarnings/${x.recipientId}/ledger/${lineId(id, '_r')}`, { ...line, earned: -s.recipient }, { mustNotExist: true }),
        audit(db, A, `gift_${kind}`, { targetType: 'gift_transaction', targetId: id, targetUid: x.senderId, reason, details: { coins: price, box, recipientId: x.recipientId, hostId: x.hostId || null } }),
        notice(db, x.recipientId, { title: `A gift was reversed (${x.giftName || 'gift'})`, body: `${s.recipient / UNIT} coins were taken back from your earnings: the gift was ${kind === 'refund' ? 'refunded' : 'charged back'}.`, kind: 'admin_info', link: '#/insights?tab=earnings' }),
      ];
      if (kind === 'refund') {
        writes.push(db.set(p.wallet, { uid: x.senderId, shadowCoins: num(D(p.wallet)?.shadowCoins) + price }, { merge: true, inc: { totalSpent: -price }, serverTime: ['updatedAt'] }),
          notice(db, x.senderId, { title: `${price} Shadow Coins were returned to you`, body: `Your gift ${x.giftName || ''} was refunded.`, kind: 'admin_coins', extra: { coins: price } }));
      }
      if (box === 'guest') writes.push(
        earningsWrite(db.set, x.hostId, D(p.earnH), { earned: -s.host, revenue: t.host }),
        db.set(`creatorEarnings/${x.hostId}/ledger/${lineId(id, '_hr')}`, { ...line, earned: -s.host }, { mustNotExist: true }));
      if (x.liveKey && box) {
        writes.push(db.set(`liveRevenue/${x.liveKey}`, {}, { merge: true, inc: { gifts: -1, ...t.live } }));
        if (box === 'guest') writes.push(db.set(`liveRevenue/${x.liveKey}/guests/${x.recipientId}`, {}, { merge: true, inc: { gifts: -1, gross: -s.gross, earned: -s.recipient, hostCommission: -s.host } }));
      }
      // Counters of a profile or post that still exists (never bring a deleted one back).
      if (D(p.user)) writes.push(db.set(p.user, {}, { merge: true, inc: { giftCoinsReceived: -price } }));
      if (p.post && D(p.post)) writes.push(db.set(p.post, {}, { merge: true, inc: { giftCoins: -price } }));
      return { writes, result: { ok: true, id, kind, coins: price, returned: kind === 'refund' ? price : 0 } };
    });
  }
  return {
    'revenue/overview': { fn: overview, perm: 'wallets.view' },
    'revenue/lives': { fn: lives, perm: 'wallets.view' },
    'revenue/live': { fn: live, perm: 'wallets.view' },
    'revenue/transactions': { fn: transactions, perm: 'wallets.view' },
    'revenue/reverse': { fn: reverse, perm: 'wallets.correct' },
  };
}
