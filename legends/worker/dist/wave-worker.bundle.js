// GENERATED single-file build of wave-worker.js + legends/shared/gift-catalog.js + legends/shared/live-video.js + legends/shared/accounts.js + legends/shared/revenue.js + legends/worker/revenue-api.js + legends/shared/live-mod.js + legends/worker/rtc-api.js + legends/shared/live-access.js + legends/worker/live-access.js + legends/shared/admin-roles.js + legends/worker/admin-api.js + legends/worker/cloud-usage.js + legends/worker/media-api.js + legends/worker/live-mod-api.js + legends/shared/push-kinds.js + legends/shared/daily-flame.js + legends/worker/web-push.js + legends/worker/push-api.js + legends/worker/legends-api.js.
// For pasting into the Cloudflare dashboard editor. Do not edit by hand: rebuild with `npm run build:worker`.
// esbuild 0.28.2 · sources sha256 ca96c198420da96c79519b016c5e643b7877559624af2736b6e96717d330769b

// legends/shared/gift-catalog.js
var GIFTS = [
  { id: "black_cat", name: "Black Cat", coins: 10, tier: 1, fx: "pop", glyph: "cat" },
  { id: "shadow_lightning", name: "Shadow Lightning", coins: 25, tier: 1, fx: "strike", glyph: "bolt" },
  { id: "blue_flame", name: "Blue Flame", coins: 50, tier: 2, fx: "flame", glyph: "flame" },
  { id: "wolf", name: "Wolf", coins: 100, tier: 2, fx: "howl", glyph: "wolf" },
  { id: "grim_reaper", name: "Grim Reaper", coins: 200, tier: 3, fx: "shroud", glyph: "scythe" },
  { id: "stay_legendary", name: "STAY LEGENDARY", coins: 300, tier: 3, fx: "legendary", glyph: "crown" }
];
var GIFTING_OPEN = false;

// legends/shared/live-video.js
var VIDEO_MODES = ["off", "test", "on"];
var CLOUD_MAX_VIEWERS = 50;
var MAX_TEST_HOSTS = 5;
var STAGE = 6;
var CLOUD_STAGE = 9;
var stageMax = (room) => room?.stageMax === CLOUD_STAGE ? CLOUD_STAGE : STAGE;
var monthOf = (t) => new Date(t).toISOString().slice(0, 7);
var toMs = (v) => typeof v === "number" ? v : typeof v?.toMillis === "function" ? v.toMillis() : Date.parse(v) || 0;
function cloudAllowed(cfg, hostUid, startedAt = null) {
  if (cfg?.mode !== "on" && !(cfg?.mode === "test" && Array.isArray(cfg.hosts) && cfg.hosts.includes(hostUid))) return false;
  if (cfg.capped?.month !== monthOf(Date.now())) return true;
  const began = toMs(startedAt);
  return began > 0 && began < cfg.capped.at;
}
var boxBitrate = (pubs) => pubs > STAGE ? 18e4 : pubs >= 3 ? 25e4 : 6e5;
var LITE_BITRATE = 15e4;
var SOUND_BITRATE = 4e4;
function cloudBitrate(peers, onStage) {
  const all = [...peers], sends = all.filter(([u, p]) => onStage(u) && p?.publish === true && sendsCloud(p));
  const pub = (u) => onStage(u) && peers.get(u)?.publish === true, box = boxBitrate(all.filter(([u]) => pub(u)).length);
  let bits = 0;
  for (const [from, src] of sends) for (const [to, p] of all) {
    if (to === from || !viaCloud(src, p, pub(to)) || !pub(to) && queuePlace(peers, to, from, pub) >= CLOUD_MAX_VIEWERS) continue;
    if (src.cf.v && src.cam !== false) bits += p.lq ? Math.min(LITE_BITRATE, box) : box;
    if (src.cf.a && src.mic !== false) bits += SOUND_BITRATE;
  }
  return bits * 1.1;
}
var sendsCloud = (p) => !!p?.cf?.s;
function viaCloud(from, to, toPublishes) {
  if (!sendsCloud(from) || !to?.w) return false;
  return toPublishes ? sendsCloud(to) && !!from.w : true;
}
function queuePlace(peers, uid, from, isPublisher, isRefused = () => false) {
  const src = peers.get(from), way = viaCloud(src, peers.get(uid), false);
  const line2 = [...peers].filter(([u, p]) => !isPublisher(u) && !isRefused(u) && viaCloud(src, p, false) === way).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0) || (a[0] < b[0] ? -1 : 1));
  const i = line2.findIndex(([u]) => u === uid);
  return i < 0 ? Infinity : i;
}

// legends/shared/accounts.js
var usedLegends = (u) => !!(u?.legendsVersion || u?.lastActiveAt);
var oldSiteCopy = (u) => !!u?.linkedToShadowNexusSocial && !usedLegends(u);

// legends/shared/revenue.js
var UNIT = 100;
var SPLITS = Object.freeze({
  host: Object.freeze({ recipient: 80, host: 0, platform: 20 }),
  guest: Object.freeze({ recipient: 80, host: 20, platform: 0 }),
  direct: Object.freeze({ recipient: 90, host: 0, platform: 10 })
});
function splitGift(price, box) {
  const s = SPLITS[box];
  if (!s) throw new Error(`unknown box ${box}`);
  if (!Number.isSafeInteger(price) || price < 1) throw new Error("bad_price");
  const out = { gross: price * UNIT, recipient: price * s.recipient, host: price * s.host, platform: price * s.platform };
  if (out.recipient + out.host + out.platform !== out.gross) throw new Error("split_mismatch");
  return out;
}
function carryCoins(carry, amount) {
  const total = (Number.isSafeInteger(carry) ? carry : 0) + amount;
  const whole2 = Math.floor(total / UNIT);
  return { whole: whole2, carry: total - whole2 * UNIT };
}
var SPLIT_TEXT = Object.freeze({
  host: "80% Host / 20% LEGENDS",
  guest: "80% Guest / 20% Host / 0% LEGENDS",
  direct: "90% Creator / 10% LEGENDS"
});

// legends/worker/revenue-api.js
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
var FAR = 9999999999999;
var newestFirst = (ms) => String(FAR - Math.max(0, Math.floor(num(ms)))).padStart(13, "0");
var liveKeyOf = (roomId, startedAt) => `${roomId}_${newestFirst(startedAt)}`;
function earningsWrite(set, uid, doc, { earned, platform = 0, revenue, gift = false }) {
  const e = carryCoins(doc?.coinCarry, earned), p = carryCoins(doc?.platformCarry, platform);
  const inc = { pendingCoins: e.whole, availableCoins: e.whole, lifetimeCoins: e.whole, platformCoins: p.whole };
  for (const [k, v] of Object.entries(revenue)) if (v) inc[`revenue.${k}`] = v;
  return set(`creatorEarnings/${uid}`, { uid, coinCarry: e.carry, platformCarry: p.carry }, { merge: true, inc, serverTime: gift ? ["lastGiftAt"] : ["lastReversalAt"] });
}
function totals(box, s, sign) {
  const x = (v) => v * sign, back = sign < 0;
  return {
    recipient: box === "host" ? { personalGross: x(s.gross), personalEarned: x(s.recipient), personalPlatform: x(s.platform), ...back ? { reversed: s.recipient } : {} } : box === "guest" ? { guestGross: x(s.gross), guestEarned: x(s.recipient), guestHostPaid: x(s.host), ...back ? { reversed: s.recipient } : {} } : { directGross: x(s.gross), directEarned: x(s.recipient), directPlatform: x(s.platform), ...back ? { reversed: s.recipient } : {} },
    host: { boxGross: x(s.gross), boxCommission: x(s.host), ...back ? { reversed: s.host } : {} },
    live: box === "host" ? { personalGross: x(s.gross), personalEarned: x(s.recipient), personalPlatform: x(s.platform) } : { guestGross: x(s.gross), guestEarned: x(s.recipient), hostCommission: x(s.host) }
  };
}
var lineId = (txId, tag = "") => `${newestFirst(Date.now())}_${txId}${tag}`;
function giftWrites(set, g, earnR, earnH) {
  const { box, price, txId, recipientUid, hostUid, roomId } = g;
  const s = splitGift(price, box), pct = SPLITS[box], t = totals(box, s, 1), isLive = box !== "direct";
  const liveKey = isLive ? liveKeyOf(roomId, g.liveStartedAt) : null;
  const line2 = {
    txId,
    at: /* @__PURE__ */ new Date(),
    box,
    giftId: g.giftId,
    giftName: g.giftName,
    senderId: g.uid,
    senderName: g.senderName,
    recipientId: recipientUid,
    recipientName: g.recipientName,
    hostId: isLive ? hostUid : null,
    liveKey,
    battleId: g.battleId || null,
    status: "completed",
    gross: s.gross,
    recipient: s.recipient,
    host: s.host,
    platform: s.platform
  };
  const writes = [
    earningsWrite(set, recipientUid, earnR, { earned: s.recipient, platform: s.platform, revenue: t.recipient, gift: true }),
    set(`creatorEarnings/${recipientUid}/ledger/${lineId(txId)}`, { ...line2, kind: box === "host" ? "personal" : box, earned: s.recipient }, { mustNotExist: true })
  ];
  if (box === "guest") writes.push(
    earningsWrite(set, hostUid, earnH, { earned: s.host, revenue: t.host, gift: true }),
    set(`creatorEarnings/${hostUid}/ledger/${lineId(txId, "_h")}`, { ...line2, kind: "commission", earned: s.host }, { mustNotExist: true })
  );
  if (isLive) {
    const live = { hostId: hostUid, hostName: g.hostName || "", roomId, title: g.liveTitle || "", startedAt: g.liveStartedAt ? new Date(g.liveStartedAt) : null };
    writes.push(set(`liveRevenue/${liveKey}`, live, { merge: true, inc: { gifts: 1, ...t.live }, serverTime: ["lastGiftAt"] }));
    if (box === "guest") writes.push(set(`liveRevenue/${liveKey}/guests/${recipientUid}`, { uid: recipientUid, name: g.recipientName, hostId: hostUid }, {
      merge: true,
      inc: { gifts: 1, gross: s.gross, earned: s.recipient, hostCommission: s.host },
      serverTime: ["lastGiftAt"]
    }));
  }
  return { split: s, writes, tx: {
    creatorCoins: s.recipient / UNIT,
    hostCoins: s.host / UNIT,
    platformCoins: s.platform / UNIT,
    // for display; `split` is exact
    creatorPct: pct.recipient,
    hostPct: pct.host,
    platformPct: pct.platform,
    split: { ...s, unit: "coin/100" },
    box,
    hostId: isLive ? hostUid : null,
    liveId: isLive ? roomId : null,
    liveKey,
    liveStartedAt: isLive && g.liveStartedAt ? new Date(g.liveStartedAt) : null,
    recipientBoxId: !isLive ? null : `${roomId}:${box === "host" ? "host" : Number.isInteger(g.slot) ? `seat-${g.slot}` : recipientUid}`
  } };
}
var TOTAL_KEYS = ["personalGross", "personalEarned", "personalPlatform", "boxGross", "boxCommission", "guestGross", "guestEarned", "guestHostPaid", "directGross", "directEarned", "directPlatform", "reversed"];
var totalsOf = (d) => Object.fromEntries(TOTAL_KEYS.map((k) => [k, num(d?.revenue?.[k])]));
var LIVE_KEYS = ["gifts", "personalGross", "personalEarned", "personalPlatform", "guestGross", "guestEarned", "hostCommission"];
var liveRow = (d) => ({ key: d._id, hostId: d.hostId, hostName: d.hostName || "", title: d.title || "", startedAt: d.startedAt || null, lastGiftAt: d.lastGiftAt || null, ...Object.fromEntries(LIVE_KEYS.map((k) => [k, num(d[k])])) });
var guestRow = (d) => ({ uid: d._id, name: d.name || "", gifts: num(d.gifts), gross: num(d.gross), earned: num(d.earned), hostCommission: num(d.hostCommission) });
var lineRow = (d) => ({
  id: d._id,
  txId: d.txId,
  at: d.at || null,
  kind: d.kind,
  box: d.box,
  status: d.status,
  giftId: d.giftId,
  giftName: d.giftName || "",
  senderName: d.senderName || "",
  recipientId: d.recipientId,
  recipientName: d.recipientName || "",
  gross: num(d.gross),
  earned: num(d.earned),
  hostCommission: num(d.host),
  platform: num(d.platform),
  battle: !!d.battleId
});
var LINES = 40;
async function myEarnings({ db, f, uid, body, fail: fail2 }) {
  if (body.live) {
    const key = String(body.live);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(key)) throw fail2(400, "bad_request");
    const live = await db.get(`liveRevenue/${key}`);
    if (!live || live.hostId !== uid) throw fail2(404, "not_found");
    return { live: liveRow(live), guests: (await db.query({ from: "guests", parent: `liveRevenue/${key}`, limit: 200 })).map(guestRow) };
  }
  const before = /^[A-Za-z0-9_-]{1,300}$/.test(body.before || "") ? body.before : null;
  const lines = await db.query({
    from: "ledger",
    parent: `creatorEarnings/${uid}`,
    orderBy: [["__name__", "ASCENDING"]],
    limit: LINES + 1,
    ...before ? { startAfter: [{ ref: `creatorEarnings/${uid}/ledger/${before}` }] } : {}
  });
  const page = { lines: lines.slice(0, LINES).map(lineRow), more: lines.length > LINES };
  if (before) return page;
  const [e, lives] = await Promise.all([db.get(`creatorEarnings/${uid}`), db.query({ from: "liveRevenue", where: f.eq("hostId", uid), limit: 30 })]);
  return { ...page, totals: totalsOf(e), balance: { available: num(e?.availableCoins), lifetime: num(e?.lifetimeCoins) }, lives: lives.map(liveRow) };
}
function recordedSplit(x) {
  if (x.split) return { gross: num(x.split.gross), recipient: num(x.split.recipient), host: num(x.split.host), platform: num(x.split.platform) };
  return { gross: num(x.coinAmount) * UNIT, recipient: num(x.creatorCoins) * UNIT, host: 0, platform: num(x.platformCoins) * UNIT };
}
var revenueRow = (x, reversal = null) => {
  const s = recordedSplit(x);
  return {
    id: x._id,
    at: x.createdAt || null,
    senderId: x.senderId,
    senderName: x.senderName || "",
    recipientId: x.recipientId,
    recipientName: x.recipientName || "",
    hostId: x.hostId || null,
    box: x.box || "before",
    boxId: x.recipientBoxId || null,
    liveKey: x.liveKey || null,
    battleId: x.battleId || null,
    giftName: x.giftName || x.giftId || "",
    ...s,
    status: reversal ? reversal.kind : x.status || "completed",
    reversedAt: reversal?.createdAt || null,
    reversedReason: reversal?.reason || null
  };
};
function revenueOps(K) {
  const { fail: fail2, needId: needId2, needReason: needReason2, confirmWord: confirmWord2, rateWrite: rateWrite2, audit: audit2, notice: notice2, WALLET_LIMITS: WALLET_LIMITS2 } = K;
  const withReversals = async (db, rows) => {
    const m = await db.getMany(rows.map((r) => `giftReversals/${r._id}`));
    return rows.map((r) => revenueRow(r, m.get(`giftReversals/${r._id}`)));
  };
  async function overview({ db }) {
    const { t: p, r } = await db.snapshot(async (tr) => {
      const one = (from, field) => db.agg(from, null, { v: ["sum", field] }, void 0, tr).then((x) => x.v);
      const [vals, count, gross] = await Promise.all([Promise.all(TOTAL_KEYS.map((k) => one("creatorEarnings", `revenue.${k}`))), db.agg("giftReversals", null, { n: ["count"] }, void 0, tr), one("giftReversals", "split.gross")]);
      return { t: Object.fromEntries(TOTAL_KEYS.map((k, i) => [k, vals[i]])), r: { n: count.n, gross } };
    });
    return {
      host: { gross: p.personalGross, earned: p.personalEarned, platform: p.personalPlatform },
      guest: { gross: p.guestGross, earned: p.guestEarned, hostCommission: p.boxCommission, platform: p.guestGross - p.guestEarned - p.boxCommission },
      direct: { gross: p.directGross, earned: p.directEarned, platform: p.directPlatform },
      reversals: { count: r.n, gross: r.gross },
      balanced: p.personalGross === p.personalEarned + p.personalPlatform && p.guestGross === p.guestEarned + p.boxCommission && p.guestHostPaid === p.boxCommission && p.directGross === p.directEarned + p.directPlatform
    };
  }
  const lives = async ({ db }) => ({ rows: (await db.query({ from: "liveRevenue", orderBy: [["lastGiftAt", "DESCENDING"]], limit: 100 })).map(liveRow) });
  async function live({ db, body, f }) {
    const key = needId2(body.key, "key");
    const [d, guests, txs] = await Promise.all([db.get(`liveRevenue/${key}`), db.query({ from: "guests", parent: `liveRevenue/${key}`, limit: 300 }), db.query({ from: "giftTransactions", where: f.eq("liveKey", key), limit: 500 })]);
    if (!d) throw fail2(404, "not_found");
    const rows = txs.sort((a, b) => num(b.createdAt) - num(a.createdAt)).slice(0, 200);
    return { live: liveRow(d), guests: guests.map(guestRow), rows: await withReversals(db, rows) };
  }
  async function transactions({ db, body }) {
    const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 100), 1), 200);
    return { rows: await withReversals(db, await db.query({ from: "giftTransactions", orderBy: [["createdAt", "DESCENDING"]], limit })) };
  }
  async function reverse({ A, db, body }) {
    const id = String(body.id || "");
    if (!/^[A-Za-z0-9_-]{1,300}$/.test(id)) throw fail2(400, "bad_request", { field: "id" });
    const kind = body.kind === "refund" ? "refund" : body.kind === "chargeback" ? "chargeback" : null;
    if (!kind) throw fail2(400, "bad_request", { field: "kind" });
    const reason = needReason2(body.reason);
    confirmWord2(body, "REVERSE");
    const pre = await db.get(`giftTransactions/${id}`);
    if (!pre) throw fail2(404, "not_found");
    const p = {
      tx: `giftTransactions/${id}`,
      rev: `giftReversals/${id}`,
      wallet: `wallets/${pre.senderId}`,
      earnR: `creatorEarnings/${pre.recipientId}`,
      rate: `adminRate/${A.uid}`,
      earnH: pre.box === "guest" ? `creatorEarnings/${pre.hostId}` : null,
      user: `users/${pre.recipientId}`,
      post: pre.postId ? `videos/${pre.postId}` : null
    };
    return db.tx(Object.values(p).filter(Boolean), async (D) => {
      const x = D(p.tx), s = x && recordedSplit(x), price = num(x?.coinAmount);
      if (D(p.rev)) throw fail2(409, "already_reversed");
      if (!x || (x.status || "completed") !== "completed" || price < 1 || s.recipient + s.host + s.platform !== s.gross || s.gross !== price * UNIT) throw fail2(409, "not_reversible");
      if (A.role !== "owner" && [x.senderId, x.recipientId, x.hostId].includes(A.uid)) throw fail2(403, "own_gift");
      if (A.role !== "owner" && price > WALLET_LIMITS2.correctionPerOp) throw fail2(403, "owner_only_amount");
      const box = x.box || null, t = totals(box, s, -1);
      const line2 = {
        txId: id,
        at: /* @__PURE__ */ new Date(),
        kind: "reversal",
        box: box || "before",
        status: kind,
        giftId: x.giftId || null,
        giftName: x.giftName || "",
        senderId: x.senderId,
        senderName: x.senderName || "",
        recipientId: x.recipientId,
        recipientName: x.recipientName || "",
        hostId: x.hostId || null,
        liveKey: x.liveKey || null,
        battleId: x.battleId || null,
        gross: -s.gross,
        recipient: -s.recipient,
        host: -s.host,
        platform: -s.platform
      };
      const writes = [
        rateWrite2(db, A, D, "sensitive"),
        db.set(p.rev, {
          txId: id,
          kind,
          reason,
          split: { ...s, unit: "coin/100" },
          coinAmount: price,
          box,
          senderId: x.senderId,
          recipientId: x.recipientId,
          hostId: x.hostId || null,
          liveKey: x.liveKey || null,
          coinsReturned: kind === "refund" ? price : 0,
          by: A.uid,
          byName: A.name,
          byRole: A.role
        }, { mustNotExist: true, serverTime: ["createdAt"] }),
        earningsWrite(db.set, x.recipientId, D(p.earnR), { earned: -s.recipient, platform: -s.platform, revenue: box ? t.recipient : {} }),
        db.set(`creatorEarnings/${x.recipientId}/ledger/${lineId(id, "_r")}`, { ...line2, earned: -s.recipient }, { mustNotExist: true }),
        audit2(db, A, `gift_${kind}`, { targetType: "gift_transaction", targetId: id, targetUid: x.senderId, reason, details: { coins: price, box, recipientId: x.recipientId, hostId: x.hostId || null } }),
        notice2(db, x.recipientId, { title: `A gift was reversed (${x.giftName || "gift"})`, body: `${s.recipient / UNIT} coins were taken back from your earnings: the gift was ${kind === "refund" ? "refunded" : "charged back"}.`, kind: "admin_info", link: "#/insights?tab=earnings" })
      ];
      if (kind === "refund") {
        writes.push(
          db.set(p.wallet, { uid: x.senderId, shadowCoins: num(D(p.wallet)?.shadowCoins) + price }, { merge: true, inc: { totalSpent: -price }, serverTime: ["updatedAt"] }),
          notice2(db, x.senderId, { title: `${price} Shadow Coins were returned to you`, body: `Your gift ${x.giftName || ""} was refunded.`, kind: "admin_coins", extra: { coins: price } })
        );
      }
      if (box === "guest") writes.push(
        earningsWrite(db.set, x.hostId, D(p.earnH), { earned: -s.host, revenue: t.host }),
        db.set(`creatorEarnings/${x.hostId}/ledger/${lineId(id, "_hr")}`, { ...line2, earned: -s.host }, { mustNotExist: true })
      );
      if (x.liveKey && box) {
        writes.push(db.set(`liveRevenue/${x.liveKey}`, {}, { merge: true, inc: { gifts: -1, ...t.live } }));
        if (box === "guest") writes.push(db.set(`liveRevenue/${x.liveKey}/guests/${x.recipientId}`, {}, { merge: true, inc: { gifts: -1, gross: -s.gross, earned: -s.recipient, hostCommission: -s.host } }));
      }
      if (D(p.user)) writes.push(db.set(p.user, {}, { merge: true, inc: { giftCoinsReceived: -price } }));
      if (p.post && D(p.post)) writes.push(db.set(p.post, {}, { merge: true, inc: { giftCoins: -price } }));
      return { writes, result: { ok: true, id, kind, coins: price, returned: kind === "refund" ? price : 0 } };
    });
  }
  return {
    "revenue/overview": { fn: overview, perm: "wallets.view" },
    "revenue/lives": { fn: lives, perm: "wallets.view" },
    "revenue/live": { fn: live, perm: "wallets.view" },
    "revenue/transactions": { fn: transactions, perm: "wallets.view" },
    "revenue/reverse": { fn: reverse, perm: "wallets.correct" }
  };
}

// legends/shared/live-mod.js
var MOD_PERMS = [
  { key: "deleteMessages", group: "chat", label: "Delete messages", hint: "Remove single chat messages" },
  { key: "warn", group: "chat", label: "Warn viewers", hint: "First, second and final warning" },
  { key: "mute", group: "chat", label: "Mute viewers", hint: "From 1 minute up to the rest of the live" },
  { key: "remove", group: "chat", label: "Remove viewers", hint: "Take someone out of the live (they can come back)" },
  { key: "block", group: "chat", label: "Block viewers", hint: "Remove someone who can't come back to this live" },
  { key: "pin", group: "chat", label: "Pin messages", hint: "Keep one important message above the chat" },
  { key: "cleanup", group: "chat", label: "Clear spam and links", hint: "Remove all of one person's messages, or every link" },
  { key: "report", group: "chat", label: "Report to you", hint: "Send you private messages about problems" },
  { key: "viewers", group: "viewers", label: "See who's watching", hint: "The list of people in the live" },
  { key: "monitor", group: "viewers", label: "Watch list", hint: "Who was warned, muted or removed, and alerts about repeats" },
  { key: "requests", group: "viewers", label: "See guest requests", hint: "Who asked to join the stage" },
  { key: "approve", group: "viewers", label: "Answer guest requests", hint: "Approve or decline them for you" },
  { key: "unseat", group: "viewers", label: "Remove guests", hint: "Take a disruptive guest off the stage" }
];
var PERM_KEYS = MOD_PERMS.map((p) => p.key);
var MOD_ROLES = { mod: { label: "Moderator", short: "MOD" }, lead: { label: "Lead moderator", short: "LEAD" } };
var START_PERMS = {
  mod: ["deleteMessages", "warn", "mute", "report", "viewers", "monitor"],
  lead: PERM_KEYS.slice()
};
function permsOf(v) {
  const on = Array.isArray(v) ? (k) => v.includes(k) : (k) => v?.[k] === true;
  return Object.fromEntries(PERM_KEYS.map((k) => [k, on(k)]));
}
var grantedPerms = (perms) => MOD_PERMS.filter((p) => perms?.[p.key] === true);
var MAX_EMERGENCY = 2;
var MAX_MODS = 20;
var WARNINGS = ["First warning", "Second warning", "Final warning"];
var MUTE_MINUTES = [1, 5, 10, 30, 0];
var muteLabel = (m) => m === 0 ? "Rest of the live" : m === 1 ? "1 minute" : `${m} minutes`;
var REST_OF_LIVE = 41024448e5;
var REPEAT_AT = 3;
var JUST_HANDLED_MS = 1e4;
var MAX_REASON = 300;
var MAX_TEAM_TEXT = 500;
var liveKeyOf2 = (room) => {
  const t = room?.startedAt;
  return typeof t === "number" ? t : t?.toMillis ? t.toMillis() : null;
};
var modActive = (rec, liveKey) => !!rec && (rec.saved === true || !!liveKey && rec.live === liveKey);
function mutedUntil(room, uid, now = Date.now()) {
  if (room?.mutedUids?.includes(uid)) return REST_OF_LIVE;
  const t = Number(room?.mutes?.[uid]) || 0;
  return t > now ? t : 0;
}
var isBlocked = (room, uid) => room?.removed?.[uid]?.block === true;
var LINK = /(?:https?:\/\/|www\.)\S+|(?:^|[^\w@.-])[a-z0-9][a-z0-9-]{0,62}\.(?:com|net|org|info|biz|io|co|gg|tv|me|app|dev|xyz|link|live|online|shop|site|store|club|top|vip|ru|cn|uk|de|fr|nl|be|us|ca|br|in|ly|to|cc|ws)(?:[/:?#]\S*)?(?![\w-])/i;
var hasLink = (text) => LINK.test(String(text || ""));

// legends/worker/rtc-api.js
var API = "https://rtc.live.cloudflare.com/v1";
var UID = /^[A-Za-z0-9_-]{1,128}$/;
var SESSION = /^[A-Za-z0-9_-]{8,128}$/;
var MID = /^[A-Za-z0-9]{1,8}$/;
var MAX_SDP = 6e4;
var KEEP = 24;
var TRACK = { audio: "mic", video: "camera" };
var APP_ID = "eae2493531afe2703e7efe19ce25e4fd";
function realtimeApp(env) {
  const own = String(env.REALTIME_APP_ID || "").trim();
  return emulated(env) && own ? own : /^[0-9a-f]{32}$/i.test(own) ? own : APP_ID;
}
var secretOf = (env) => String(env.REALTIME_APP_SECRET || "").trim();
var cloudVideoReady = (env) => !!secretOf(env);
async function cloudVideoCheck(env) {
  if (!cloudVideoReady(env)) return "REALTIME_APP_SECRET not found";
  try {
    await newSession(env);
    return "secret works";
  } catch (e) {
    if (e.cloudflare === 404) throw new Error(`Cloudflare doesn't find the app ${realtimeApp(env).slice(0, 8)}\u2026 with this secret (404)`);
    throw new Error([401, 403].includes(e.cloudflare) ? `Cloudflare doesn't accept the secret (${e.cloudflare})` : `Cloudflare's video service didn't answer${e.cloudflare ? ` (${e.cloudflare})` : ""}`);
  }
}
var refuse = (status, code) => Object.assign(new Error(code), { refusal: status });
var calls = /* @__PURE__ */ new Map();
function brake(uid) {
  const t = Date.now(), b = calls.get(uid);
  if (!b || t - b.start > 6e4) {
    if (calls.size > 5e3) calls.clear();
    calls.set(uid, { start: t, n: 1 });
    return;
  }
  if (++b.n > 90) throw refuse(429, "rate_limited");
}
async function handleRtc(request, env, c, H) {
  const op = new URL(request.url).pathname.slice("/legends/rtc/".length);
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthorized" });
  const uid = claims.sub;
  try {
    if (!cloudVideoReady(env)) throw refuse(409, "off");
    brake(uid);
    if (op === "answer") return H.json(c, 200, await answer(env, uid, body));
    const host = String(body.host || "");
    if (!UID.test(host)) throw refuse(400, "bad_request");
    const [room, cfg] = await Promise.all(["liveRooms/" + host, "siteSettings/liveVideo"].map((p) => H.getAsUser(env, c, p, body.idToken)));
    if (op === "drop") return H.json(c, 200, await drop(env, c, H, { uid, host, room, uids: body.uids }));
    if (!cloudAllowed(cfg, host, room?.startedAt)) throw refuse(409, "off");
    if (room?.status !== "live") throw refuse(409, "not_live");
    const onStage = (u) => u === host || !!room.seats?.[u];
    if (op === "send") return H.json(c, 200, await send(env, { uid, onStage, body }));
    if (op === "watch") return H.json(c, 200, await watch(env, c, H, { uid, host, room, onStage, body }));
    return H.json(c, 404, { error: "not_found" });
  } catch (e) {
    if (e.refusal) return H.json(c, e.refusal, { error: e.message });
    throw e;
  }
}
var TURN_ID = "cc29e74da3c70a0769f01aef0fca6eab";
var turnToken = (env) => String(env.TURN_KEY_API_TOKEN || "").trim();
var relayReady = (env) => !!turnToken(env);
async function relayServers(env, ttl = 86400) {
  const own = String(env.TURN_KEY_ID || "").trim();
  const base = `${API}/turn/keys/${/^[0-9a-f]{32}$/i.test(own) ? own : TURN_ID}/credentials`;
  const ask = (path) => fetch(`${base}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${turnToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl }),
    signal: AbortSignal.timeout(1e4)
  });
  let r = await ask("generate-ice-servers");
  if (r.status === 404) r = await ask("generate");
  const d = await r.json().catch(() => ({}));
  const list = [].concat(d.iceServers || []);
  if (!r.ok || !list.length) throw Object.assign(new Error(`TURN credentials ${r.status}`), { cloudflare: r.status });
  return list;
}
async function relayCheck(env) {
  if (!relayReady(env)) return "TURN_KEY_API_TOKEN not found (STUN only)";
  try {
    await relayServers(env, 60);
    return "token works";
  } catch (e) {
    throw new Error([401, 403, 404].includes(e.cloudflare) ? `Cloudflare doesn't accept the token (${e.cloudflare})` : `Cloudflare's relay didn't answer${e.cloudflare ? ` (${e.cloudflare})` : ""}`);
  }
}
var emulated = (env) => env.LEGENDS_EMULATOR === "1" && !!env.FIRESTORE_EMULATOR_HOST;
async function call(env, method, path, body) {
  const base = emulated(env) && env.REALTIME_API_BASE ? env.REALTIME_API_BASE : API;
  const r = await fetch(`${base}/apps/${encodeURIComponent(realtimeApp(env))}${path}`, {
    method,
    headers: { Authorization: `Bearer ${secretOf(env)}`, ...body ? { "Content-Type": "application/json" } : {} },
    body: body ? JSON.stringify(body) : void 0,
    signal: AbortSignal.timeout(1e4)
  });
  const d = await r.json().catch(() => ({}));
  const bad = d.errorCode || (d.tracks || []).map((t) => t.errorCode).find(Boolean);
  const waiting = bad === "not_found_track_error" || bad === "empty_track_error";
  if (!r.ok || bad) {
    console.warn("[rtc]", method, path.replace(/[A-Za-z0-9_-]{20,}/g, "\u2026"), r.status, bad || "");
    throw Object.assign(refuse(waiting ? 409 : 502, waiting ? "not_ready" : "video_service"), { cloudflare: r.status });
  }
  return d;
}
async function newSession(env) {
  const { sessionId } = await call(env, "POST", "/sessions/new");
  if (!SESSION.test(sessionId || "")) throw refuse(502, "video_service");
  return sessionId;
}
var sdpOf = (v) => {
  if (typeof v !== "string" || !v.startsWith("v=0") || v.length > MAX_SDP) throw refuse(400, "bad_request");
  return v;
};
async function keyFor(env, session, uid) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretOf(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`legends-watch|${session}|${uid}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) {
  if (typeof a !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function send(env, { uid, onStage, body }) {
  if (!onStage(uid)) throw refuse(403, "not_on_stage");
  const sdp = sdpOf(body.sdp), tracks = Array.isArray(body.tracks) ? body.tracks : [];
  if (!tracks.length || tracks.length > 2 || new Set(tracks.map((t) => t?.kind)).size !== tracks.length || !tracks.every((t) => TRACK[t?.kind] && MID.test(String(t.mid)))) throw refuse(400, "bad_request");
  const session = await newSession(env);
  const d = await call(env, "POST", `/sessions/${session}/tracks/new`, {
    sessionDescription: { type: "offer", sdp },
    tracks: tracks.map((t) => ({ location: "local", mid: String(t.mid), trackName: TRACK[t.kind] }))
  });
  return { session, sdp: d.sessionDescription?.sdp || "" };
}
async function presence(env, host, idToken) {
  const emu = emulated(env);
  const base = emu ? `http://${env.FIREBASE_DATABASE_EMULATOR_HOST || "127.0.0.1:9000"}` : env.FIREBASE_DATABASE_URL || "https://shadow-nexus-wave-default-rtdb.firebaseio.com";
  const qs = new URLSearchParams({ auth: idToken });
  if (emu) qs.set("ns", env.FIREBASE_DATABASE_NS || "shadow-nexus-wave-default-rtdb");
  const r = await fetch(`${base}/legendsMesh/${host}/peers.json?${qs}`, { signal: AbortSignal.timeout(8e3) });
  if (!r.ok) throw refuse(502, "presence_unavailable");
  return new Map(Object.entries(await r.json() || {}));
}
async function watch(env, c, H, { uid, host, room, onStage, body }) {
  const from = String(body.from || "");
  if (!UID.test(from) || from === uid) throw refuse(400, "bad_request");
  if (!onStage(from)) throw refuse(403, "not_on_stage");
  if (isBlocked(room, uid)) throw refuse(403, "blocked");
  const opening = newSession(env);
  opening.catch(() => {
  });
  const peers = await presence(env, host, body.idToken);
  const src = peers.get(from);
  if (!peers.has(uid) || !src?.publish || !sendsCloud(src) || !SESSION.test(src.cf.s)) throw refuse(409, "not_ready");
  if (!onStage(uid)) {
    const place = queuePlace(new Map(peers).set(uid, { ...peers.get(uid), w: 1 }), uid, from, (u) => onStage(u) && peers.get(u)?.publish === true, (u) => isBlocked(room, u));
    if (place >= CLOUD_MAX_VIEWERS) throw refuse(409, "full");
  }
  const session = await opening;
  const layer = { preferredRid: body.lite === true ? "b" : "a", priorityOrdering: "asciibetical", ridNotAvailable: "asciibetical" };
  const kinds = ["audio", "video"].filter((k) => src.cf[k[0]] === true);
  if (!kinds.length) throw refuse(409, "not_ready");
  const d = await call(env, "POST", `/sessions/${session}/tracks/new`, {
    tracks: kinds.map((k) => ({ location: "remote", sessionId: src.cf.s, trackName: TRACK[k], ...k === "video" ? { simulcast: layer } : {} }))
  });
  if (!onStage(uid)) await remember(env, c, H, host, uid, `${session}:${(d.tracks || []).map((t) => t.mid).filter((m) => MID.test(String(m))).join(",")}`);
  return { session, key: await keyFor(env, session, uid), sdp: d.sessionDescription?.sdp || "" };
}
async function answer(env, uid, body) {
  const session = String(body.session || "");
  if (!SESSION.test(session) || !same(body.key, await keyFor(env, session, uid))) throw refuse(403, "not_yours");
  await call(env, "PUT", `/sessions/${session}/renegotiate`, { sessionDescription: { type: "answer", sdp: sdpOf(body.sdp) } });
  return { ok: true };
}
var docName = (env, c, H, host, uid) => `${H.dbRoot(env, c)}/rtcWatch/${host}_${uid}`;
async function remember(env, c, H, host, uid, entry) {
  await H.fs(env, c, "POST", `${H.dbRoot(env, c)}:commit`, { writes: [{
    update: { name: docName(env, c, H, host, uid), fields: H.encFields({ host, uid }) },
    updateMask: { fieldPaths: ["host", "uid"] },
    updateTransforms: [{ fieldPath: "open", appendMissingElements: { values: [H.enc(entry)] } }, { fieldPath: "at", setToServerValue: "REQUEST_TIME" }]
  }] }, await H.serviceToken(env));
}
async function drop(env, c, H, { uid, host, room, uids }) {
  if (uid !== host) throw refuse(403, "host_only");
  const out = [...new Set(Array.isArray(uids) ? uids.map(String) : [])].filter((u) => UID.test(u) && room?.removed?.[u]).slice(0, 5);
  const token = await H.serviceToken(env);
  let closed = 0;
  for (const u of out) {
    let open = [];
    try {
      open = H.decFields((await H.fs(env, c, "GET", docName(env, c, H, host, u), null, token)).fields).open || [];
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    if (!open.length) continue;
    await Promise.all(open.slice(-KEEP).map(async (line2) => {
      const [session, mids] = String(line2).split(":");
      if (!SESSION.test(session) || !mids) return;
      try {
        await call(env, "PUT", `/sessions/${session}/tracks/close`, { tracks: mids.split(",").map((mid) => ({ mid })), force: true });
        closed++;
      } catch (e) {
        if (!e.refusal) throw e;
      }
    }));
    await H.fs(env, c, "DELETE", docName(env, c, H, host, u), null, token);
  }
  return { closed };
}

// legends/shared/live-access.js
var LIVE_ACCESS = { followers: 50, early: 200, maxFollowers: 1e6, maxEarly: 1e3 };
var whole = (v, or, max) => Number.isInteger(v) && v >= 0 && v <= max ? v : or;
var liveAccessOf = (s) => ({
  enabled: s?.enabled === true,
  followers: whole(s?.followers, LIVE_ACCESS.followers, LIVE_ACCESS.maxFollowers),
  startAt: typeof s?.startAt?.toMillis === "function" ? s.startAt.toMillis() : Number(s?.startAt) || 0,
  early: whole(s?.early, LIVE_ACCESS.early, LIVE_ACCESS.maxEarly),
  earlyCount: whole(s?.earlyCount, 0, LIVE_ACCESS.maxEarly * 2)
});

// legends/worker/live-access.js
var CFG = "siteSettings/liveAccess";
var DOCS = "liveAccess";
var MAX_PAGES = 15;
var MAX_READS = 20;
var person = (u, joined) => ({ uid: u._id, displayName: u.displayName || "", username: u.username || u.usernameLower || "", avatar: u.avatar || "", followers: num2(u.followerCount), joined: joined || null });
var member = (u) => !!u && !!(u.usernameLower || u.username) && !oldSiteCopy(u);
async function signUps(db, svc) {
  try {
    const all = [];
    let next = "";
    for (let i = 0; i < MAX_PAGES; i++) {
      const d = await svc.authList(next);
      for (const u of d.users || []) all.push({ uid: u.localId, at: Number(u.createdAt) || 0 });
      next = d.nextPageToken || "";
      if (!next || !d.users?.length) break;
    }
    return all.sort((a, b) => a.at - b.at || (a.uid < b.uid ? -1 : 1));
  } catch (e) {
    console.warn("[live-access] sign-up times", e.extra?.reason || e.message);
    return (await db.query({ from: "users", orderBy: [["createdAt", "ASCENDING"]], limit: LIVE_ACCESS.maxEarly + 500 })).map((u) => ({ uid: u._id, at: num2(u.createdAt) }));
  }
}
async function plan(db, svc, cfg, ownerUid) {
  const [docs, joined] = await Promise.all([db.query({ from: DOCS, limit: 5e3 }), signUps(db, svc)]);
  const at2 = new Map(joined.map((j) => [j.uid, j.at])), rec = new Map(docs.map((d) => [d._id, d]));
  const users = /* @__PURE__ */ new Map(), read = async (uids) => {
    for (const u of await db.list(uids.filter((x) => !users.has(x)).map((x) => `users/${x}`))) users.set(u._id, u);
  };
  const had = docs.filter((d) => d.early).map((d) => d._id);
  await read(docs.map((d) => d._id));
  const order = (a, b) => (at2.get(a) ?? Infinity) - (at2.get(b) ?? Infinity) || 0;
  const early = had.filter((x) => member(users.get(x))).sort(order).slice(0, cfg.early);
  const waiting = joined.map((j) => j.uid).filter((x) => x !== ownerUid && !rec.get(x)?.early && !rec.get(x)?.skip);
  for (let i = 0; early.length < cfg.early && i < waiting.length && i < MAX_READS * 100; i += 100) {
    const some = waiting.slice(i, i + 100);
    await read(some);
    for (const x of some) if (early.length < cfg.early && member(users.get(x))) early.push(x);
  }
  early.sort(order);
  const show = (list) => list.filter((x) => users.get(x)).map((x) => person(users.get(x), at2.get(x)));
  return { early, had, rec, view: { list: show(early), removed: show(docs.filter((d) => d.skip).map((d) => d._id)), allowed: show(docs.filter((d) => d.allow).map((d) => d._id)) } };
}
function listWrites(db, p) {
  const now = new Set(p.early), had = new Set(p.had);
  return [
    ...p.early.filter((x) => !had.has(x)).map((x) => db.set(`${DOCS}/${x}`, { early: true, at: /* @__PURE__ */ new Date() }, { merge: true })),
    ...p.had.filter((x) => !now.has(x)).map((x) => db.set(`${DOCS}/${x}`, { early: false }, { merge: true })),
    db.set(CFG, { earlyCount: p.early.length }, { merge: true })
  ];
}
var answer2 = (cfg, p) => ({ ...cfg, earlyCount: p.early.length, ...p.view });
async function opAccessGet({ db, svc }, ownerUid) {
  const cfg = liveAccessOf(await db.get(CFG));
  return answer2(cfg, await plan(db, svc, cfg, ownerUid));
}
async function opAccessSave({ A, db, svc, body }, ownerUid) {
  if (String(body.confirm ?? "").trim().toUpperCase() !== "SAVE") throw fail(400, "confirmation_required", { expected: "SAVE" });
  const v = body.values || {}, before = liveAccessOf(await db.get(CFG));
  const number = (k, max) => {
    const n = Number(v[k]);
    if (v[k] === null || v[k] === "" || !Number.isInteger(n) || n < 0 || n > max) throw fail(400, "bad_request", { field: k });
    return n;
  };
  if (typeof v.enabled !== "boolean") throw fail(400, "bad_request", { field: "enabled" });
  const followers = number("followers", LIVE_ACCESS.maxFollowers), early = number("early", LIVE_ACCESS.maxEarly), startAt = number("startAt", 41024448e5);
  if (v.enabled && !startAt) throw fail(400, "bad_request", { field: "startAt" });
  if (v.enabled && !followers) throw fail(400, "bad_request", { field: "followers" });
  const cfg = { enabled: v.enabled, followers, early, startAt }, p = await plan(db, svc, cfg, ownerUid);
  const set = db.set(CFG, { ...cfg, startAt: startAt ? new Date(startAt) : null, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] });
  const { earlyCount, ...was } = before;
  const list = cfg.enabled ? listWrites(db, p) : [];
  await db.commit([...list, set, audit(db, A, "settings_liveAccess", { targetType: "settings", targetId: "liveAccess", before: was, after: cfg })]);
  return answer2(cfg, p);
}
async function opAccessPerson({ A, db, svc, body }, ownerUid) {
  const what = { allow: { allow: true }, unallow: { allow: false }, skip: { early: false, skip: true }, unskip: { skip: false } }[body.what];
  if (!what) throw fail(400, "bad_request", { field: "what" });
  let uid = body.uid;
  if (!uid) {
    const name = String(body.username || "").trim().replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9_.]{3,24}$/.test(name)) throw fail(400, "bad_request", { field: "username" });
    uid = (await db.get(`usernames/${name}`))?.uid;
    if (!uid) throw fail(404, "user_not_found");
  }
  needUid(uid);
  if (!await db.get(`users/${uid}`)) throw fail(404, "user_not_found");
  await db.commit([db.set(`${DOCS}/${uid}`, what, { merge: true }), audit(db, A, `live_access_${body.what}`, { targetType: "user", targetId: uid, targetUid: uid })]);
  const cfg = liveAccessOf(await db.get(CFG)), p = await plan(db, svc, cfg, ownerUid);
  if (cfg.enabled) await db.commit(listWrites(db, p));
  return answer2(cfg, p);
}
async function earlyPlace(db, uid, u, raw) {
  const cfg = liveAccessOf(raw);
  if (!cfg.enabled || cfg.earlyCount >= cfg.early || !member(u)) return false;
  const mine = `${DOCS}/${uid}`;
  return db.tx([CFG, mine], async (D) => {
    const now = liveAccessOf(D(CFG)), me = D(mine);
    if (!now.enabled || now.earlyCount >= now.early || me?.early || me?.skip) return { writes: [], result: false };
    return { writes: [db.set(mine, { early: true, at: /* @__PURE__ */ new Date() }, { merge: true }), db.set(CFG, { earlyCount: now.earlyCount + 1 }, { merge: true })], result: true };
  });
}

// legends/shared/admin-roles.js
var ROLES = {
  owner: { label: "Owner", desc: "Full access. One permanent account; no one can give, change or remove it." },
  super_admin: { label: "Super Admin", desc: "Configurable administrative access." },
  moderator: { label: "Moderator", desc: "Moderation tools: reports, warnings, suspensions, bans, appeals, livestreams." },
  finance_admin: { label: "Finance Admin", desc: "Wallets, transactions, promotional coins and gift prices." },
  support_admin: { label: "Support Admin", desc: "Account support and troubleshooting." }
};
var ASSIGNABLE_ROLES = ["super_admin", "moderator", "finance_admin", "support_admin"];
var PERMISSIONS = [
  { id: "dashboard.view", group: "Dashboard", label: "View the dashboard and platform health" },
  { id: "users.view", group: "Users", label: "Search users and view account information" },
  { id: "users.history", group: "Users", label: "Review account history" },
  { id: "users.warn", group: "Users", label: "Send warnings" },
  { id: "users.suspend", group: "Users", label: "Suspend and restore accounts" },
  { id: "users.ban", group: "Users", label: "Ban and unban accounts" },
  { id: "wallets.view", group: "Coins", label: "View balances and transactions" },
  { id: "wallets.promo", group: "Coins", label: "Issue promotional coins" },
  { id: "wallets.correct", group: "Coins", label: "Correct balances" },
  { id: "gifts.manage", group: "Gifts", label: "Add, edit, price, enable and disable gifts" },
  { id: "live.view", group: "Livestreams", label: "View livestreams, hosts, co-hosts and viewers" },
  { id: "live.manage", group: "Livestreams", label: "End broadcasts and restrict going live" },
  { id: "battles.view", group: "Battles", label: "View battles, teams, taps and history" },
  { id: "moderation.view", group: "Moderation", label: "View reports and moderation cases" },
  { id: "moderation.act", group: "Moderation", label: "Resolve reports and remove content" },
  { id: "appeals.manage", group: "Moderation", label: "Decide appeals" },
  { id: "notify.targeted", group: "Notifications", label: "Send notifications to chosen users" },
  { id: "notify.announce", group: "Notifications", label: "Platform-wide announcements" },
  { id: "analytics.view", group: "Analytics", label: "View analytics" },
  { id: "settings.manage", group: "Settings", label: "Feature management and application settings" },
  { id: "audit.view", group: "Security", label: "View the audit log" }
];
var OWNER_ONLY = [
  { id: "roles.manage", group: "Security", label: "Assign and change administrator roles" },
  { id: "security.manage", group: "Security", label: "Admin security policy, sessions and 2FA resets" },
  { id: "wallets.approve", group: "Coins", label: "Approve adjustments above an admin's limit" }
];
var GRANTABLE = PERMISSIONS.map((p) => p.id);
var ALL = [...GRANTABLE, ...OWNER_ONLY.map((p) => p.id)];
var ROLE_PERMISSIONS = {
  owner: ALL,
  super_admin: GRANTABLE,
  // the default; the owner can turn any of these off per super admin
  moderator: [
    "dashboard.view",
    "users.view",
    "users.history",
    "users.warn",
    "users.suspend",
    "users.ban",
    "live.view",
    "live.manage",
    "battles.view",
    "moderation.view",
    "moderation.act",
    "appeals.manage"
  ],
  finance_admin: [
    "dashboard.view",
    "users.view",
    "wallets.view",
    "wallets.promo",
    "wallets.correct",
    "gifts.manage",
    "analytics.view",
    "audit.view"
  ],
  support_admin: [
    "dashboard.view",
    "users.view",
    "users.history",
    "users.warn",
    "wallets.view",
    "moderation.view",
    "appeals.manage",
    "notify.targeted"
  ]
};
var RANK = { owner: 100, super_admin: 50, finance_admin: 20, moderator: 20, support_admin: 10 };
function permissionsFor(rec) {
  if (!rec || !ROLES[rec.role]) return [];
  if (rec.role === "super_admin" && Array.isArray(rec.permissions)) return rec.permissions.filter((p) => GRANTABLE.includes(p));
  return ROLE_PERMISSIONS[rec.role].slice();
}
var isGrantable = (p) => GRANTABLE.includes(p);
var WALLET_LIMITS = { promoPerOp: 1e4, promoPerDay: 5e4, correctionPerOp: 5e3, maxPerOp: 1e6 };
function restrictionOf(profile, now = Date.now()) {
  const m = profile?.moderation || {};
  const t = (v) => v == null ? null : typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : v?.toMillis ? v.toMillis() : v?.seconds ? v.seconds * 1e3 : null;
  const until = t(m.until), liveUntil = t(m.liveUntil);
  const account = m.status === "banned" ? { status: "banned", until: null } : m.status === "suspended" && (until == null || until > now) ? { status: "suspended", until } : null;
  const live = liveUntil && liveUntil > now ? { until: liveUntil } : null;
  return { account, live, blocked: !!account };
}

// legends/worker/admin-api.js
var ADMIN_API_VERSION = "1.0.0";
var DAY = 864e5;
var utcDay = (t = Date.now()) => Math.floor(t / DAY);
var monthOf2 = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
var MAX_JSON = 64 * 1024;
var UID2 = /^[A-Za-z0-9_-]{1,128}$/;
var ID = /^[A-Za-z0-9_-]{1,160}$/;
var GIFT_ID = /^[a-z0-9_]{3,40}$/;
var TEAM = { uid: "legends-team", name: "LEGENDS" };
var OWNER_UID = "roEBXk6T5UYYo3P97Qy48Hg1LEC3";
var OWNER_REC = Object.freeze({ role: "owner", permanent: true });
function roleOf(uid, rec) {
  if (uid === OWNER_UID) return OWNER_REC;
  return rec && ROLES[rec.role] && rec.role !== "owner" ? rec : null;
}
async function adminRecords(db) {
  const recs = (await db.query({ from: "adminRoles", limit: 300 })).filter((r) => r._id !== OWNER_UID && roleOf(r._id, r));
  return [{ ...OWNER_REC, _id: OWNER_UID }, ...recs];
}
var RTDB_SCOPES = "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email";
var AUTH_SCOPES = "https://www.googleapis.com/auth/identitytoolkit";
var SECURITY_DEFAULTS = { require2fa: false, idleMinutes: 30, maxHours: 12 };
var fail = (status, code, extra = {}) => Object.assign(new Error(code), { status, code, extra });
var str = (v, n) => String(v ?? "").trim().slice(0, n);
var num2 = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
var hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
var sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
var randToken = (n) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var autoId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
var byDesc = (f) => (a, b) => num2(b[f]) - num2(a[f]);
var chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
var safeEq = (a, b) => {
  a = String(a);
  b = String(b);
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
};
var liveOn = (r) => !!r && (r.status ? r.status === "live" : r.isLive === true);
function small(v) {
  if (v == null) return null;
  try {
    const s = JSON.stringify(v);
    return s.length <= 4e3 ? JSON.parse(s) : { truncated: true, preview: s.slice(0, 600) };
  } catch {
    return null;
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  }));
  return out;
}
var LIMITS = {
  read: [240, 6e4],
  write: [60, 6e4],
  sensitive: [30, 6e5],
  auth: [12, 6e5],
  ping: [6, 6e4],
  appeal: [5, 36e5],
  push: [90, 6e4],
  pushPair: [12, 6e4],
  pushSet: [40, 6e4],
  pushTest: [6, 6e4],
  pushLive: [120, 6e4]
};
var REAUTH_SECONDS = 12 * 3600;
var buckets = /* @__PURE__ */ new Map();
function memRate(key, cls) {
  const [max, win] = LIMITS[cls];
  const t = Date.now();
  const k = `${key}|${cls}`;
  let b = buckets.get(k);
  if (!b || t - b.start > win) {
    b = { start: t, n: 0 };
    buckets.set(k, b);
  }
  if (++b.n > max) throw fail(429, "rate_limited", { retryAfter: Math.ceil((b.start + win - t) / 1e3) });
  if (buckets.size > 5e3) {
    for (const [kk, v] of buckets) if (t - v.start > 36e5) buckets.delete(kk);
  }
}
function makeDb(env, c, H, bearer) {
  const root = H.dbRoot(env, c);
  const name = (p) => `${root}/${p}`;
  const fromDoc = (d) => ({ ...H.decFields(d.fields || {}), _id: d.name.split("/").pop(), _path: d.name.slice(root.length + 1) });
  const call2 = (method, path, body) => H.fs(env, c, method, path, body, bearer);
  async function getMany(paths, transaction) {
    const map = new Map(paths.map((p) => [p, null]));
    for (const part2 of chunk([...new Set(paths)], 100)) {
      if (!part2.length) continue;
      const got = await call2("POST", `${root}:batchGet`, { documents: part2.map(name), ...transaction ? { transaction } : {} });
      for (const x of got) if (x.found) map.set(x.found.name.slice(root.length + 1), fromDoc(x.found));
    }
    return map;
  }
  const db = {
    root,
    name,
    notices: [],
    // what notice() wrote: once the request has succeeded, their phones hear about it (push-api.js)
    async get(path) {
      try {
        return fromDoc(await call2("GET", `${root}/${path}`));
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    getMany,
    async list(paths) {
      const m = await getMany(paths);
      return paths.map((p) => m.get(p)).filter(Boolean);
    },
    /** q: { from, parent?, where?, orderBy?: [[field, 'DESCENDING'|'ASCENDING']], limit?, startAfter? } */
    async query(q) {
      const parent = q.parent ? `${root}/${q.parent}` : root;
      const sq = { from: [{ collectionId: q.from }] };
      if (q.where) sq.where = q.where;
      if (q.orderBy) sq.orderBy = q.orderBy.map(([f, d]) => ({ field: { fieldPath: f }, direction: d || "ASCENDING" }));
      if (q.limit) sq.limit = q.limit;
      if (q.startAfter) sq.startAt = { values: q.startAfter.map((v) => v && v.ref ? { referenceValue: name(v.ref) } : H.enc(v)), before: false };
      const res = await call2("POST", `${parent}:runQuery`, { structuredQuery: sq });
      return res.filter((r) => r.document).map((r) => fromDoc(r.document));
    },
    /** Aggregations over one collection: aggs { alias: ['count'] | ['sum', field] }. One sum at a time: two fields in one
        query need an index of their own, and so does a sum with a condition on another field. */
    async agg(from, where, aggs, parent, transaction) {
      if (Object.values(aggs).filter(([kind]) => kind === "sum").length > 1) throw new Error("one sum per query");
      const sq = { from: [{ collectionId: from }] };
      if (where) sq.where = where;
      const res = await call2("POST", `${parent ? `${root}/${parent}` : root}:runAggregationQuery`, { ...transaction ? { transaction } : {}, structuredAggregationQuery: {
        structuredQuery: sq,
        aggregations: Object.entries(aggs).map(([alias, [kind, field]]) => kind === "sum" ? { alias, sum: { field: { fieldPath: field } } } : { alias, count: {} })
      } });
      const f = res.find((r) => r.result)?.result?.aggregateFields || {};
      return Object.fromEntries(Object.keys(aggs).map((k) => [k, f[k] ? Number(f[k].integerValue ?? f[k].doubleValue ?? 0) : 0]));
    },
    count: (from, where, parent) => db.agg(from, where, { n: ["count"] }, parent).then((r) => r.n),
    /** fn(transaction) with everything it reads as of one moment. */
    async snapshot(fn) {
      const { transaction } = await call2("POST", `${root}:beginTransaction`, { options: { readOnly: {} } });
      try {
        return await fn(transaction);
      } finally {
        await call2("POST", `${root}:rollback`, { transaction }).catch(() => {
        });
      }
    },
    async commit(writes) {
      for (const part2 of chunk(writes, 450)) if (part2.length) await call2("POST", `${root}:commit`, { writes: part2 });
    },
    /**
     * Adds 1 to a number and returns the new number, in one step: right however many do it at the same
     * moment, and nobody has to wait. drop: fields to remove along the way.
     */
    async count1(path, field, { mustExist = false, drop: drop2 = [] } = {}) {
      const w = { update: { name: name(path), fields: {} }, updateMask: { fieldPaths: drop2 }, updateTransforms: [{ fieldPath: field, increment: H.enc(1) }], ...mustExist ? { currentDocument: { exists: true } } : {} };
      const r = await call2("POST", `${root}:commit`, { writes: [w] });
      return Number(r.writeResults[0].transformResults[0].integerValue);
    },
    /** fn(D) → { writes, result }; D(path) is the document as read in the transaction (or null). */
    async tx(paths, fn) {
      const before = db.notices.length;
      for (let attempt = 0; attempt < 5; attempt++) {
        db.notices.length = before;
        const { transaction } = await call2("POST", `${root}:beginTransaction`, {});
        const rollback = () => call2("POST", `${root}:rollback`, { transaction }).catch(() => {
        });
        let out;
        try {
          const m = paths.length ? await getMany(paths, transaction) : /* @__PURE__ */ new Map();
          out = await fn((p) => m.get(p) ?? null);
        } catch (e) {
          await rollback();
          throw e;
        }
        if (!out.writes.length) {
          await rollback();
          return out.result;
        }
        try {
          await call2("POST", `${root}:commit`, { writes: out.writes, transaction });
          return out.result;
        } catch (e) {
          if (e.fsStatus === "ABORTED") continue;
          if (e.fsStatus === "FAILED_PRECONDITION" || e.fsStatus === "ALREADY_EXISTS" || e.fsStatus === "NOT_FOUND") throw fail(409, "conflict", { detail: e.fsStatus });
          throw e;
        }
      }
      throw fail(503, "busy");
    }
  };
  db.set = (path, data = {}, { merge = false, mask = null, mustNotExist = false, mustExist = false, inc = {}, serverTime = [] } = {}) => {
    const w = { update: { name: name(path), fields: H.encFields(data) } };
    if (mask) w.updateMask = { fieldPaths: mask };
    else if (merge) w.updateMask = { fieldPaths: Object.keys(data) };
    if (mustNotExist) w.currentDocument = { exists: false };
    else if (mustExist) w.currentDocument = { exists: true };
    const t = [...Object.entries(inc).map(([f, n]) => ({ fieldPath: f, increment: H.enc(n) })), ...serverTime.map((f) => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" }))];
    if (t.length) w.updateTransforms = t;
    return w;
  };
  db.del = (path) => ({ delete: name(path) });
  return db;
}
var F = (H) => ({
  op: (f, op, v) => ({ fieldFilter: { field: { fieldPath: f }, op, value: H.enc(v) } }),
  eq(f, v) {
    return this.op(f, "EQUAL", v);
  },
  gte(f, v) {
    return this.op(f, "GREATER_THAN_OR_EQUAL", v);
  },
  gt(f, v) {
    return this.op(f, "GREATER_THAN", v);
  },
  lt(f, v) {
    return this.op(f, "LESS_THAN", v);
  },
  in(f, arr) {
    return { fieldFilter: { field: { fieldPath: f }, op: "IN", value: { arrayValue: { values: arr.map((x) => H.enc(x)) } } } };
  },
  and: (...fs2) => ({ compositeFilter: { op: "AND", filters: fs2.filter(Boolean) } })
});
function services(env, c, H) {
  const emu = H.isEmu(env);
  async function rtdb(path, { shallow = false } = {}) {
    const base = emu ? `http://${env.FIREBASE_DATABASE_EMULATOR_HOST || "127.0.0.1:9000"}` : env.FIREBASE_DATABASE_URL || "https://shadow-nexus-wave-default-rtdb.firebaseio.com";
    const qs = new URLSearchParams();
    if (shallow) qs.set("shallow", "true");
    if (emu) qs.set("ns", env.FIREBASE_DATABASE_NS || "shadow-nexus-wave-default-rtdb");
    const token = emu ? "owner" : await H.serviceTokenFor(env, RTDB_SCOPES);
    const r = await fetch(`${base}/${path}.json?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw fail(502, "rtdb_unavailable", { status: r.status });
    return r.json();
  }
  async function authAdmin(op, body) {
    const base = emu ? `http://${env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}/identitytoolkit.googleapis.com/v1` : "https://identitytoolkit.googleapis.com/v1";
    const token = emu ? "owner" : await H.serviceTokenFor(env, AUTH_SCOPES);
    const r = await fetch(`${base}/projects/${c.projectId}/accounts:${op}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 403 || r.status === 401 ? 403 : 502, "auth_admin_unavailable", { reason: d.error?.message || `HTTP ${r.status}` });
    return d;
  }
  async function authList(next = "") {
    const base = emu ? `http://${env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}/identitytoolkit.googleapis.com/v1` : "https://identitytoolkit.googleapis.com/v1";
    const token = emu ? "owner" : await H.serviceTokenFor(env, AUTH_SCOPES);
    const r = await fetch(`${base}/projects/${c.projectId}/accounts:batchGet?${new URLSearchParams({ maxResults: "1000", ...next ? { nextPageToken: next } : {} })}`, { headers: { Authorization: `Bearer ${token}` } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(502, "auth_admin_unavailable", { reason: d.error?.message || `HTTP ${r.status}` });
    return d;
  }
  return { rtdb, authAdmin, authList };
}
var B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
var b32enc = (bytes) => {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) {
    val = val << 8 | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[val >>> bits - 5 & 31];
      bits -= 5;
    }
  }
  if (bits) out += B32[val << 5 - bits & 31];
  return out;
};
var b32dec = (s) => {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, val = 0;
  const out = [];
  for (const ch of clean) {
    val = val << 5 | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push(val >>> bits - 8 & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
};
async function hotp(secretB32, counter) {
  const key = await crypto.subtle.importKey("raw", b32dec(secretB32), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new ArrayBuffer(8);
  const v = new DataView(msg);
  v.setUint32(0, Math.floor(counter / 2 ** 32));
  v.setUint32(4, counter >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 15;
  return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, "0");
}
async function totpStep(secret, code, lastStep = -1, t = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(t / 3e4);
  for (const s of [step - 1, step, step + 1]) if (s > lastStep && safeEq(await hotp(secret, s), code)) return s;
  return null;
}
var recoveryCode = () => {
  const s = b32enc(crypto.getRandomValues(new Uint8Array(7))).toLowerCase().slice(0, 10);
  return `${s.slice(0, 5)}-${s.slice(5)}`;
};
var normRecovery = (s) => String(s || "").toLowerCase().replace(/[^a-z2-7]/g, "");
async function securityConfig(db) {
  const d = await db.get("adminConfig/security");
  return {
    require2fa: d?.require2fa === true,
    idleMinutes: Math.min(Math.max(num2(d?.idleMinutes) || SECURITY_DEFAULTS.idleMinutes, 5), 240),
    maxHours: Math.min(Math.max(num2(d?.maxHours) || SECURITY_DEFAULTS.maxHours, 1), 24)
  };
}
var adminInfo = (A) => ({ uid: A.uid, role: A.role, label: ROLES[A.role].label, permissions: A.perms, name: A.name, username: A.username });
function audit(db, A, action, { targetType = null, targetId = null, targetUid = null, reason = null, before = null, after = null, details = null, ok = true } = {}) {
  return db.set(`adminAudit/${autoId()}`, {
    action,
    ok,
    actorUid: A.uid,
    actorRole: A.role || null,
    actorName: A.name || "",
    actorUsername: A.username || "",
    targetType,
    targetId,
    targetUid,
    reason: reason ? str(reason, 500) : null,
    before: small(before),
    after: small(after),
    details: small(details),
    session: A.sessionTag || null,
    ua: A.ua || "",
    atMs: Date.now()
  }, { serverTime: ["at"] });
}
function rateWrite(db, A, D, cls) {
  const [max, win] = LIMITS[cls];
  const t = Date.now();
  const cur = D(`adminRate/${A.uid}`)?.[cls];
  const fresh = !cur || t - num2(cur.start) > win;
  const n = fresh ? 1 : num2(cur.n) + 1;
  if (n > max) throw fail(429, "rate_limited", { retryAfter: Math.ceil((num2(cur.start) + win - t) / 1e3) });
  return db.set(`adminRate/${A.uid}`, { [cls]: { start: fresh ? t : num2(cur.start), n } }, { mask: [cls] });
}
var deniedLog = /* @__PURE__ */ new Map();
async function logDenied(db, A, op, why) {
  const k = `${A.uid}|${op}|${why}`;
  const t = Date.now();
  if (t - (deniedLog.get(k) || 0) < 6e5) return;
  deniedLog.set(k, t);
  if (deniedLog.size > 2e3) deniedLog.clear();
  await db.commit([audit(db, A, "access_denied", { details: { op, why }, ok: false })]).catch(() => {
  });
}
function notice(db, uid, { title, body = "", kind = "admin", link: link2 = null, extra = {}, id = null, phone = true }) {
  if (phone) db.notices.push({ to: uid, type: kind, n: { title: str(title, 120), text: str(body, 600), link: link2 } });
  return db.set(`notifications/${uid}/items/${id || `adm_${autoId()}`}`, {
    type: kind,
    fromUid: TEAM.uid,
    fromName: TEAM.name,
    fromAvatar: "",
    read: false,
    title: str(title, 120),
    text: str(body, 600),
    link: link2,
    ...extra
  }, { serverTime: ["ts"] });
}
async function authenticate(env, c, H, db, request, body, op, spec) {
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) throw fail(401, "unauthenticated");
  const uid = claims.sub;
  memRate(uid, op === "session" ? "auth" : "read");
  const m = await db.getMany([`adminRoles/${uid}`, `users/${uid}`]);
  const rec = roleOf(uid, m.get(`adminRoles/${uid}`)), user = m.get(`users/${uid}`);
  const A = { uid, claims, name: user?.displayName || claims.name || "Admin", username: user?.username || user?.usernameLower || "", ua: str(request.headers.get("User-Agent"), 140) };
  if (!rec) {
    await logDenied(db, A, op, "not_admin");
    throw fail(403, "not_admin");
  }
  A.role = rec.role;
  A.perms = permissionsFor(rec);
  A.rec = rec;
  if (spec.session !== false) {
    const token = String(body.session || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw fail(401, "session_required");
    const hash = await sha256(token);
    const s = await db.get(`adminSessions/${hash}`);
    const t = Date.now();
    if (!s || s.uid !== uid || s.revoked || t > num2(s.expiresAt) || t > num2(s.idleExpiresAt)) throw fail(401, "session_expired");
    if (s.limited === "enroll" && !spec.limitedOk) throw fail(403, "mfa_enrollment_required");
    A.session = s;
    A.sessionId = hash;
    A.sessionTag = hash.slice(0, 10);
    if (t - num2(s.lastSeenAt) > 6e4) {
      await db.commit([db.set(`adminSessions/${hash}`, { lastSeenAt: t, idleExpiresAt: Math.min(num2(s.expiresAt), t + (num2(s.idleMs) || 30 * 6e4)) }, { merge: true })]).catch(() => {
      });
    }
  }
  if (spec.perm && !A.perms.includes(spec.perm)) {
    await logDenied(db, A, op, `missing ${spec.perm}`);
    throw fail(403, "forbidden", { perm: spec.perm });
  }
  return A;
}
var needUid = (v) => {
  if (!UID2.test(String(v || ""))) throw fail(400, "bad_request", { field: "uid" });
  return String(v);
};
var needId = (v, field = "id") => {
  if (!ID.test(String(v || ""))) throw fail(400, "bad_request", { field });
  return String(v);
};
function needReason(v, min = 5) {
  const r = str(v, 500);
  if (r.length < min) throw fail(400, "reason_required");
  return r;
}
var handleOf = (u) => String(u?.username || u?.usernameLower || u?._id || "").toLowerCase();
function confirmUser(body, u) {
  const want = handleOf(u);
  const got = String(body.confirm ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!want || got !== want) throw fail(400, "confirmation_required", { expected: want });
}
function confirmWord(body, word) {
  if (String(body.confirm ?? "").trim().toUpperCase() !== word) throw fail(400, "confirmation_required", { expected: word });
}
function guardTarget(A, uid, raw) {
  if (uid === OWNER_UID) {
    if (A.uid === OWNER_UID) return;
    throw fail(403, "target_is_owner");
  }
  const rec = roleOf(uid, raw);
  if (rec && A.role !== "owner" && RANK[A.role] <= RANK[rec.role]) throw fail(403, "target_outranks_you");
}
var notSelf = (A, uid) => {
  if (uid === A.uid) throw fail(400, "cannot_target_yourself");
};
function publicUser(u) {
  if (!u) return null;
  return {
    uid: u._id,
    displayName: u.displayName || "",
    username: u.username || u.usernameLower || "",
    avatar: u.avatar || "",
    bio: u.bio ? String(u.bio).slice(0, 300) : "",
    createdAt: u.createdAt || null,
    lastActiveAt: u.lastActiveAt || null,
    followerCount: num2(u.followerCount),
    followingCount: num2(u.followingCount),
    postCount: num2(u.postCount),
    giftCoinsReceived: num2(u.giftCoinsReceived),
    isLive: !!u.isLive,
    isPrivate: !!u.isPrivate,
    moderation: u.moderation || null,
    restriction: restrictionOf(u),
    legacyRole: u.role || null
  };
}
async function namesFor(db, uids) {
  const list = await db.list([...new Set(uids.filter((x) => x && UID2.test(x)))].map((u) => `users/${u}`));
  return Object.fromEntries(list.map((u) => [u._id, { name: u.displayName || "", username: u.username || u.usernameLower || "", avatar: u.avatar || "" }]));
}
function endLiveWrites(db, room, host, why, battle, { userWrite = true } = {}) {
  if (!liveOn(room)) return [];
  const w = [
    db.set(`liveRooms/${host}`, { status: "ended", isLive: false, seats: {}, battleId: null, battleKind: null, link: null, recording: null, endedBy: "admin", endedReason: why }, { merge: true, serverTime: ["endedAt"] }),
    ...userWrite ? [db.set(`users/${host}`, { isLive: false }, { merge: true })] : [],
    db.set(`liveRooms/${host}/liveMessages/${autoId()}`, { type: "system", userId: TEAM.uid, name: TEAM.name, text: "This live was ended by the LEGENDS team." }, { serverTime: ["createdAt"] })
  ];
  if (battle && battle.status === "active") w.push(db.set(`battles/${battle._id}`, { status: "cancelled", cancelledBy: "admin" }, { merge: true, serverTime: ["endedAt"] }));
  return w;
}
var reportDone = (db, A, reportId, outcome, caseId = null) => db.set(`reports/${reportId}`, {
  status: "resolved",
  outcome,
  caseId,
  resolvedBy: A.uid,
  resolvedByName: A.name
}, { merge: true, serverTime: ["resolvedAt"] });
async function opMe({ A, db }) {
  const [sec, cfg] = await Promise.all([db.get(`adminSecurity/${A.uid}`), securityConfig(db)]);
  return { admin: adminInfo(A), mfa: { enrolled: !!sec?.totpEnabled, required: cfg.require2fa } };
}
async function secondFactor(db, A, code) {
  const clean = String(code || "").replace(/\s+/g, "");
  return db.tx([`adminSecurity/${A.uid}`], async (D) => {
    const sec = D(`adminSecurity/${A.uid}`) || {};
    const t = Date.now();
    if (num2(sec.lockedUntil) > t) throw fail(429, "mfa_locked", { retryAfter: Math.ceil((sec.lockedUntil - t) / 1e3) });
    let ok = false;
    const patch = {};
    const step = sec.totpSecret ? await totpStep(sec.totpSecret, clean, num2(sec.totpLastStep) || -1, t) : null;
    if (step != null) {
      ok = true;
      patch.totpLastStep = step;
    } else if (clean.length >= 10) {
      const h = await sha256(normRecovery(clean));
      const list = Array.isArray(sec.recoveryHashes) ? sec.recoveryHashes : [];
      if (list.includes(h)) {
        ok = true;
        patch.recoveryHashes = list.filter((x) => x !== h);
        patch.recoveryUsedAt = t;
      }
    }
    if (ok) {
      patch.failures = 0;
      patch.lockedUntil = 0;
      return { writes: [db.set(`adminSecurity/${A.uid}`, patch, { merge: true })], result: { usedRecovery: !!patch.recoveryHashes, recoveryLeft: patch.recoveryHashes?.length } };
    }
    const fresh = t - num2(sec.failStart) > 15 * 6e4;
    const failures = (fresh ? 0 : num2(sec.failures)) + 1;
    const lock = failures >= 5 ? t + 15 * 6e4 : 0;
    return { writes: [
      db.set(`adminSecurity/${A.uid}`, { failures, failStart: fresh ? t : num2(sec.failStart), lockedUntil: lock }, { merge: true }),
      audit(db, A, "mfa_failed", { details: { failures, locked: !!lock }, ok: false })
    ], result: { failed: true, locked: !!lock } };
  }).then((r) => {
    if (r.failed) throw fail(r.locked ? 429 : 401, r.locked ? "mfa_locked" : "mfa_invalid");
    return r;
  });
}
async function opSessionStart({ A, db, body, f }) {
  const [sec, cfg] = await Promise.all([db.get(`adminSecurity/${A.uid}`), securityConfig(db)]);
  const enrolled = !!sec?.totpEnabled;
  let verified = false, recovery = null;
  const signedInAt = Number(A.claims.auth_time) || 0;
  if (!enrolled && Date.now() / 1e3 - signedInAt > REAUTH_SECONDS) throw fail(401, "reauth_required");
  if (enrolled) {
    if (!String(body.code || "").trim()) throw fail(401, "mfa_required");
    recovery = await secondFactor(db, A, body.code);
    verified = true;
  }
  const limited = !enrolled && cfg.require2fa ? "enroll" : null;
  const token = randToken(32), hash = await sha256(token), t = Date.now();
  const idleMs = cfg.idleMinutes * 6e4, maxMs = cfg.maxHours * 36e5;
  const old = await db.query({ from: "adminSessions", where: f.eq("uid", A.uid), limit: 50 }).catch(() => []);
  const stale = old.filter((s) => s.revoked || t > num2(s.expiresAt) || t > num2(s.idleExpiresAt));
  A.sessionTag = hash.slice(0, 10);
  await db.commit([
    db.set(`adminSessions/${hash}`, { uid: A.uid, role: A.role, name: A.name, createdAt: t, lastSeenAt: t, idleExpiresAt: t + idleMs, expiresAt: t + maxMs, idleMs, mfa: verified, limited, ua: A.ua, revoked: false }, { mustNotExist: true }),
    ...stale.slice(0, 40).map((s) => db.del(`adminSessions/${s._id}`)),
    audit(db, A, "session_start", { details: { mfa: verified, limited, recovery: recovery?.usedRecovery || false } })
  ]);
  return { session: token, expiresAt: t + maxMs, idleMs, limited, admin: adminInfo(A), mfa: { enrolled, required: cfg.require2fa, verified, recoveryLeft: recovery?.recoveryLeft } };
}
async function opSessionEnd({ A, db }) {
  await db.commit([db.set(`adminSessions/${A.sessionId}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true }), audit(db, A, "session_end")]);
  return { ok: true };
}
async function opSessions({ A, db, f }) {
  const all = A.perms.includes("security.manage");
  const rows = await db.query({ from: "adminSessions", ...all ? { orderBy: [["lastSeenAt", "DESCENDING"]], limit: 200 } : { where: f.eq("uid", A.uid), limit: 100 } });
  const t = Date.now();
  return { sessions: rows.filter((s) => !s.revoked && t < num2(s.expiresAt) && t < num2(s.idleExpiresAt)).sort(byDesc("lastSeenAt")).map((s) => ({
    id: s._id,
    uid: s.uid,
    name: s.name || "",
    role: s.role,
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt,
    expiresAt: Math.min(num2(s.expiresAt), num2(s.idleExpiresAt)),
    mfa: !!s.mfa,
    limited: s.limited || null,
    ua: s.ua || "",
    current: s._id === A.sessionId
  })) };
}
async function opSessionRevoke({ A, db, body }) {
  const id = String(body.id || "");
  if (!/^[0-9a-f]{64}$/.test(id)) throw fail(400, "bad_request", { field: "id" });
  const s = await db.get(`adminSessions/${id}`);
  if (!s) throw fail(404, "not_found");
  if (s.uid !== A.uid && !A.perms.includes("security.manage")) throw fail(403, "forbidden", { perm: "security.manage" });
  if (s.uid === OWNER_UID && A.uid !== OWNER_UID) throw fail(403, "target_is_owner");
  await db.commit([
    db.set(`adminSessions/${id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true }),
    audit(db, A, "session_revoke", { targetType: "session", targetId: id.slice(0, 10), targetUid: s.uid })
  ]);
  return { ok: true };
}
async function op2faSetup({ A, db }) {
  const sec = await db.get(`adminSecurity/${A.uid}`);
  if (sec?.totpEnabled) throw fail(409, "already_enabled");
  const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
  await db.commit([db.set(`adminSecurity/${A.uid}`, { pendingSecret: secret, pendingAt: Date.now() }, { merge: true })]);
  const label = encodeURIComponent(`LEGENDS:${A.username || A.uid}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=LEGENDS&algorithm=SHA1&digits=6&period=30` };
}
async function op2faEnable({ A, db, body }) {
  const codes = Array.from({ length: 8 }, recoveryCode);
  const hashes = await Promise.all(codes.map((x) => sha256(normRecovery(x))));
  await db.tx([`adminSecurity/${A.uid}`], async (D) => {
    const sec = D(`adminSecurity/${A.uid}`) || {};
    if (sec.totpEnabled) throw fail(409, "already_enabled");
    if (!sec.pendingSecret || Date.now() - num2(sec.pendingAt) > 20 * 6e4) throw fail(409, "setup_expired");
    const step = await totpStep(sec.pendingSecret, String(body.code || "").replace(/\s+/g, ""));
    if (step == null) throw fail(401, "mfa_invalid");
    return { writes: [
      db.set(`adminSecurity/${A.uid}`, { totpSecret: sec.pendingSecret, totpEnabled: true, totpLastStep: step, pendingSecret: null, pendingAt: 0, recoveryHashes: hashes, enabledAt: Date.now(), failures: 0, lockedUntil: 0 }, { merge: true }),
      db.set(`adminSessions/${A.sessionId}`, { mfa: true, limited: null }, { merge: true }),
      audit(db, A, "2fa_enabled")
    ], result: null };
  });
  return { ok: true, recoveryCodes: codes };
}
async function op2faRecovery({ A, db, body }) {
  await secondFactor(db, A, body.code);
  const codes = Array.from({ length: 8 }, recoveryCode);
  const hashes = await Promise.all(codes.map((x) => sha256(normRecovery(x))));
  await db.commit([db.set(`adminSecurity/${A.uid}`, { recoveryHashes: hashes }, { merge: true }), audit(db, A, "2fa_recovery_codes")]);
  return { ok: true, recoveryCodes: codes };
}
async function op2faDisable({ A, db, body }) {
  const cfg = await securityConfig(db);
  if (cfg.require2fa) throw fail(409, "required_by_policy");
  await secondFactor(db, A, body.code);
  await db.commit([db.set(`adminSecurity/${A.uid}`, { totpEnabled: false, totpSecret: null, recoveryHashes: [], totpLastStep: 0 }, { merge: true }), audit(db, A, "2fa_disabled")]);
  return { ok: true };
}
async function op2faReset({ A, db, body, f }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `adminRoles/${uid}`]);
  const u = m.get(`users/${uid}`), rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  if (!u || !rec) throw fail(404, "not_found");
  if (uid !== A.uid) guardTarget(A, uid, rec);
  confirmUser(body, u);
  const sessions = await db.query({ from: "adminSessions", where: f.eq("uid", uid), limit: 100 });
  await db.commit([
    db.set(`adminSecurity/${uid}`, { totpEnabled: false, totpSecret: null, pendingSecret: null, recoveryHashes: [], totpLastStep: 0, failures: 0, lockedUntil: 0 }, { merge: true }),
    ...sessions.map((s) => db.set(`adminSessions/${s._id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true })),
    audit(db, A, "2fa_reset", { targetType: "admin", targetId: uid, targetUid: uid, reason: str(body.reason, 300) })
  ]);
  return { ok: true, revokedSessions: sessions.length };
}
var presenceCache = null;
async function presenceCounts(svc) {
  if (presenceCache && Date.now() - presenceCache.at < 2e4) return presenceCache.value;
  const all = await svc.rtdb("presence");
  let online = 0, legends = 0, total = 0;
  for (const v of Object.values(all || {})) {
    total++;
    if (v && v.online === true) {
      online++;
      if (v.app === "legends") legends++;
    }
  }
  presenceCache = { at: Date.now(), value: { online, legends, total } };
  return presenceCache.value;
}
async function liveRoomsNow(db, f) {
  const rows = await db.query({ from: "liveRooms", where: f.eq("status", "live"), limit: 300 });
  const t = Date.now();
  return rows.map((r) => ({ ...r, stale: !!r.heartbeatAt && t - num2(r.heartbeatAt) > 18e4 }));
}
async function safe(p) {
  try {
    return await p;
  } catch (e) {
    return { error: e.code || e.fsStatus || e.message || "error" };
  }
}
async function opDashboard({ db, f, svc }) {
  const t = Date.now(), today = utcDay(t);
  const since = (ms) => new Date(t - ms);
  const [registered, newToday, active7, active30, dayDoc, presence2, rooms, battles, coins, earnings, gifts24, gifts7, reports, appeals, pendingAdj] = await Promise.all([
    safe(db.count("users")),
    safe(db.count("users", f.gte("createdAt", new Date(today * DAY)))),
    safe(db.count("users", f.gte("lastActiveAt", since(7 * DAY)))),
    safe(db.count("users", f.gte("lastActiveAt", since(30 * DAY)))),
    safe(db.get(`activityDays/${today}`)),
    safe(presenceCounts(svc)),
    safe(liveRoomsNow(db, f)),
    safe(db.count("battles", f.eq("status", "active"))),
    safe(db.agg("wallets", null, { n: ["count"], coins: ["sum", "shadowCoins"] })),
    safe(Promise.all(["availableCoins", "lifetimeCoins"].map((k) => db.agg("creatorEarnings", null, { v: ["sum", k] }))).then(([a, l]) => ({ available: a.v, lifetime: l.v }))),
    safe(giftWindow(db, f.gte("createdAt", since(DAY)))),
    safe(giftWindow(db, f.gte("createdAt", since(7 * DAY)))),
    safe(db.count("reports", f.in("status", ["open", "pending", "reviewing"]))),
    safe(db.count("appeals", f.eq("status", "open"))),
    safe(db.count("walletAdjustments", f.eq("status", "pending")))
  ]);
  const live = Array.isArray(rooms) ? rooms.filter((r) => !r.stale) : null;
  const viewers = live ? await pool(live.slice(0, 60), 10, (r) => svc.rtdb(`livePresence/${r._id}`, { shallow: true }).then((v) => Object.keys(v || {}).length).catch(() => 0)) : null;
  return {
    generatedAt: t,
    users: { registered, newToday, activeToday: dayDoc?.error ? dayDoc : num2(dayDoc?.count), active7d: active7, active30d: active30, online: presence2?.error ? presence2 : presence2.online, onlineInLegends: presence2?.error ? null : presence2.legends },
    live: live ? { active: live.length, cohosts: live.reduce((s, r) => s + Object.keys(r.seats || {}).length, 0), viewers: viewers.reduce((a, b) => a + b, 0), battling: live.filter((r) => r.battleId).length } : rooms,
    battles: { active: battles },
    coins: coins?.error ? coins : { circulation: coins.coins, wallets: coins.n, creatorAvailable: earnings?.error ? null : earnings.available, creatorLifetime: earnings?.error ? null : earnings.lifetime },
    gifts: { last24h: gifts24, last7d: gifts7 },
    moderation: { pendingReports: reports, openAppeals: appeals, pendingAdjustments: pendingAdj }
  };
}
async function giftWindow(db, where) {
  const count = await db.count("giftTransactions", where);
  if (!count) return { count, coins: 0 };
  return { count, coins: await db.agg("giftTransactions", where, { v: ["sum", "coinAmount"] }).then((x) => x.v, () => null) };
}
async function opHealth({ db, env, svc, A, H }) {
  const timed = async (name, fn) => {
    const t = Date.now();
    try {
      const detail = await fn();
      return { name, ok: true, ms: Date.now() - t, detail: detail ?? null };
    } catch (e) {
      return { name, ok: false, ms: Date.now() - t, detail: e.extra?.reason || e.code || e.message };
    }
  };
  const checks = await Promise.all([
    timed("firestore", () => db.get("siteSettings/features").then(() => "reachable")),
    timed("realtime_database", () => svc.rtdb("presence", { shallow: true }).then(() => "reachable")),
    timed("auth_admin", () => svc.authAdmin("lookup", { localId: [A.uid] }).then(() => "sign-in blocking available")),
    timed("r2_storage", async () => {
      if (!env.BUCKET) throw new Error("BUCKET binding missing");
      return "bound";
    }),
    timed("service_account", async () => {
      if (!H.isEmu(env) && (!env.WAVE_SA_CLIENT_EMAIL || !env.WAVE_SA_PRIVATE_KEY)) throw new Error("secrets missing");
      return "configured";
    }),
    timed("turn_relay", () => relayCheck(env)),
    timed("cloud_video", async () => {
      const s = await db.get("siteSettings/liveVideo");
      return `${VIDEO_MODES.includes(s?.mode) ? s.mode : "off"} (${await cloudVideoCheck(env)})`;
    }),
    timed("gifting", () => db.get("platformSettings/gifts").then((s) => s?.enabled === false ? "turned off" : "on")),
    timed("maintenance", () => db.get("siteSettings/features").then((s) => s?.maintenance ? "ON" : "off"))
  ]);
  return { checks, version: ADMIN_API_VERSION, at: Date.now() };
}
async function opUsersSearch({ db, body, f, svc }) {
  const q = str(body.q, 80), filter = str(body.filter, 20) || "all";
  let rows = [];
  if (filter === "suspended" || filter === "banned") rows = await db.query({ from: "users", where: f.eq("moderation.status", filter), limit: 200 });
  else if (filter === "live_restricted") rows = await db.query({ from: "users", where: f.gt("moderation.liveUntil", /* @__PURE__ */ new Date()), limit: 200 });
  else if (filter === "admins") rows = await db.list((await adminRecords(db)).map((r) => `users/${r._id}`));
  else if (!q) rows = await db.query({ from: "users", orderBy: [["createdAt", "DESCENDING"]], limit: 120 });
  if (q) {
    const lower = q.replace(/^@/, "").toLowerCase();
    if (filter !== "all") rows = rows.filter((u) => `${u.displayNameLower || ""} ${u.usernameLower || ""} ${u._id}`.toLowerCase().includes(lower));
    else {
      const prefix = (field) => db.query({ from: "users", where: f.and(f.gte(field, lower), f.lt(field, `${lower}\uF8FF`)), orderBy: [[field, "ASCENDING"]], limit: 25 });
      const tasks = [prefix("usernameLower"), prefix("displayNameLower")];
      if (/^[A-Za-z0-9_-]{20,128}$/.test(q)) tasks.push(db.get(`users/${q}`).then((u) => u ? [u] : []));
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) {
        tasks.push(svc.authAdmin("lookup", { email: [q] }).then((d) => d.users?.[0]?.localId ? db.get(`users/${d.users[0].localId}`).then((u) => u ? [u] : []) : []));
      }
      const seen = /* @__PURE__ */ new Set();
      rows = (await Promise.all(tasks.map((t) => t.catch(() => [])))).flat().filter((u) => !seen.has(u._id) && seen.add(u._id));
    }
  }
  if (filter === "all") rows = rows.filter((u) => !oldSiteCopy(u) || q && (u._id === q || q.includes("@", 1)));
  if (filter === "all" && !q) rows = rows.slice(0, 40);
  const roles = await db.getMany(rows.map((u) => `adminRoles/${u._id}`));
  return { users: rows.slice(0, 100).map((u) => ({ ...publicUser(u), adminRole: roleOf(u._id, roles.get(`adminRoles/${u._id}`))?.role || null })) };
}
async function opUsersGet({ A, db, body, f, svc }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `users/${uid}/private/account`, `wallets/${uid}`, `creatorEarnings/${uid}`, `adminRoles/${uid}`, `testEntitlements/${uid}`, `adminSecurity/${uid}`]);
  const u = m.get(`users/${uid}`);
  if (!u) throw fail(404, "user_not_found");
  const [auth, reportsAgainst, reportsFiled, cases, appeals] = await Promise.all([
    svc.authAdmin("lookup", { localId: [uid] }).then((d) => d.users?.[0] || null).catch((e2) => ({ error: e2.extra?.reason || e2.code })),
    safe(db.count("reports", f.eq("targetUid", uid))),
    safe(db.count("reports", f.eq("reporterUid", uid))),
    db.query({ from: "moderationCases", where: f.eq("uid", uid), limit: 100 }).then((r) => r.sort(byDesc("at"))).catch(() => []),
    db.query({ from: "appeals", where: f.eq("uid", uid), limit: 20 }).then((r) => r.sort(byDesc("createdAt"))).catch(() => [])
  ]);
  const rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  const w = m.get(`wallets/${uid}`), e = m.get(`creatorEarnings/${uid}`);
  return {
    user: publicUser(u),
    email: m.get(`users/${uid}/private/account`)?.email || auth?.email || null,
    auth: auth && !auth.error ? {
      email: auth.email || null,
      emailVerified: !!auth.emailVerified,
      disabled: !!auth.disabled,
      createdAt: Number(auth.createdAt) || null,
      lastLoginAt: Number(auth.lastLoginAt) || null,
      lastRefreshAt: auth.lastRefreshAt ? Date.parse(auth.lastRefreshAt) : null,
      providers: (auth.providerUserInfo || []).map((p) => p.providerId)
    } : { unavailable: true, reason: auth?.error || "not found" },
    wallet: A.perms.includes("wallets.view") ? { coins: num2(w?.shadowCoins), totalSpent: num2(w?.totalSpent), earningsAvailable: num2(e?.availableCoins), earningsLifetime: num2(e?.lifetimeCoins), testCoins: m.get(`testEntitlements/${uid}`)?.unlimitedGiftCoins === true } : null,
    adminRole: rec ? { role: rec.role, label: ROLES[rec.role].label, permissions: permissionsFor(rec), twoFactor: !!m.get(`adminSecurity/${uid}`)?.totpEnabled, permanent: !!rec.permanent } : null,
    reportsAgainst,
    reportsFiled,
    cases,
    appeals
  };
}
async function opUsersHistory({ A, db, body, f }) {
  const uid = needUid(body.uid);
  const q = (from, field, lim = 100) => db.query({ from, where: f.eq(field, uid), limit: lim }).catch(() => []);
  const [u, cases, audits, adjust, against, filed, appeals] = await Promise.all([
    db.get(`users/${uid}`),
    q("moderationCases", "uid"),
    q("adminAudit", "targetUid", 200),
    q("walletAdjustments", "uid"),
    q("reports", "targetUid"),
    q("reports", "reporterUid"),
    q("appeals", "uid")
  ]);
  if (!u) throw fail(404, "user_not_found");
  const ev = [];
  if (u.createdAt) ev.push({ at: u.createdAt, kind: "account", title: "Account created" });
  for (const x of cases) ev.push({ at: x.at, kind: "case", title: `${x.type.replace(/_/g, " ")}`, detail: x.reason, by: x.byName, until: x.until || null, id: x._id });
  for (const x of audits) ev.push({ at: x.at || x.atMs, kind: "admin", title: x.action.replace(/_/g, " "), detail: x.reason || "", by: x.actorName, role: x.actorRole });
  if (A.perms.includes("wallets.view")) for (const x of adjust) ev.push({ at: x.createdAt, kind: "wallet", title: `${x.type} ${x.amount > 0 ? "+" : ""}${x.amount} coins (${x.status})`, detail: x.reason, by: x.byName });
  for (const x of against) ev.push({ at: x.createdAt, kind: "report", title: `Reported (${x.type}): ${x.reason}`, detail: x.details || "", status: x.status });
  for (const x of filed) ev.push({ at: x.createdAt, kind: "report_filed", title: `Filed a report (${x.type}): ${x.reason}`, status: x.status });
  for (const x of appeals) ev.push({ at: x.createdAt, kind: "appeal", title: `Appeal (${x.status})`, detail: x.message, response: x.response || "" });
  return { history: ev.filter((e) => e.at).sort(byDesc("at")).slice(0, 400) };
}
async function restrict(ctx, kind) {
  const { A, db, body } = ctx;
  const uid = needUid(body.uid);
  notSelf(A, uid);
  const reason = needReason(body.reason);
  const message2 = str(body.message, 500);
  const days = body.days == null || body.days === "" ? null : Math.floor(Number(body.days));
  if (days != null && !(days >= 1 && days <= 3650)) throw fail(400, "bad_request", { field: "days" });
  if (kind === "live" && days == null) throw fail(400, "bad_request", { field: "days" });
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  const pre = await db.get(`liveRooms/${uid}`);
  const battlePath = pre?.battleId && ID.test(pre.battleId) ? `battles/${pre.battleId}` : null;
  const endNow = kind !== "live" || body.endLive !== false;
  const caseId = autoId();
  const until = days ? new Date(Date.now() + days * DAY) : null;
  const out = await ctx.db.tx([`users/${uid}`, `adminRoles/${uid}`, `liveRooms/${uid}`, `adminRate/${A.uid}`, ...battlePath ? [battlePath] : []], async (D) => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, "user_not_found");
    confirmUser(body, u);
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const room = D(`liveRooms/${uid}`);
    if ((room?.battleId || null) !== (pre?.battleId || null)) throw Object.assign(fail(409, "conflict"), { fsStatus: "ABORTED" });
    const writes = [rateWrite(db, A, D, "sensitive")];
    const mod = kind === "live" ? [{ moderation: { liveUntil: until, liveCaseId: caseId } }, ["moderation.liveUntil", "moderation.liveCaseId"]] : [
      { moderation: { status: kind === "ban" ? "banned" : "suspended", until: kind === "ban" ? null : until, since: /* @__PURE__ */ new Date(), caseId, signInBlocked: false } },
      ["moderation.status", "moderation.until", "moderation.since", "moderation.caseId", "moderation.signInBlocked"]
    ];
    const ending = endNow && liveOn(room);
    if (ending) {
      mod[0].isLive = false;
      mod[1].push("isLive");
    }
    writes.push(db.set(`users/${uid}`, mod[0], { mask: mod[1] }));
    const type = kind === "ban" ? "ban" : kind === "live" ? "live_restriction" : "suspension";
    writes.push(db.set(`moderationCases/${caseId}`, { uid, type, status: "active", reason, message: message2, days, until, reportId, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || "", username: handleOf(u) }, { serverTime: ["at"] }));
    const titles = { ban: "Your account has been banned", suspend: days ? `Your account is suspended for ${days} day${days === 1 ? "" : "s"}` : "Your account is suspended", live: `You can't go live for ${days} day${days === 1 ? "" : "s"}` };
    writes.push(notice(db, uid, { title: titles[kind], body: message2 || "Open LEGENDS to see why and to appeal.", kind: "admin_action", extra: { caseId } }));
    if (ending) writes.push(...endLiveWrites(db, room, uid, type, battlePath ? D(battlePath) : null, { userWrite: false }));
    if (reportId) writes.push(reportDone(db, A, reportId, type, caseId));
    writes.push(audit(db, A, `user_${kind === "live" ? "live_restrict" : kind}`, { targetType: "user", targetId: uid, targetUid: uid, reason, before: { moderation: u.moderation || null }, details: { days, caseId, endedLive: endNow && liveOn(room) } }));
    return { writes, result: { ok: true, caseId, until: until ? until.getTime() : null, endedLive: endNow && liveOn(room) } };
  });
  if (kind === "ban" && body.blockSignIn) {
    try {
      await ctx.svc.authAdmin("update", { localId: uid, disableUser: true, validSince: String(Math.floor(Date.now() / 1e3)) });
      await db.commit([db.set(`users/${uid}`, { moderation: { signInBlocked: true } }, { mask: ["moderation.signInBlocked"] }), db.set(`moderationCases/${caseId}`, { signInBlocked: true }, { merge: true })]);
      out.signInBlocked = true;
    } catch (e) {
      out.signInBlocked = false;
      out.signInError = e.extra?.reason || e.code;
    }
  }
  return out;
}
async function lift(ctx, kind) {
  const { A, db, body } = ctx;
  const uid = needUid(body.uid);
  const reason = needReason(body.reason, 3);
  const caseId = autoId();
  let wasBlocked = false;
  const res = await db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async (D) => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, "user_not_found");
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const r = restrictionOf(u);
    if (kind === "unban" && u.moderation?.status !== "banned") throw fail(409, "not_banned");
    if (kind === "restore" && u.moderation?.status !== "suspended") throw fail(409, "not_suspended");
    if (kind === "live" && !r.live) throw fail(409, "not_live_restricted");
    wasBlocked = kind === "unban" && u.moderation?.signInBlocked === true;
    const writes = [rateWrite(db, A, D, "sensitive")];
    writes.push(kind === "live" ? db.set(`users/${uid}`, { moderation: { liveUntil: null, liveCaseId: null } }, { mask: ["moderation.liveUntil", "moderation.liveCaseId"] }) : db.set(`users/${uid}`, { moderation: { status: "active", until: null, caseId: null, signInBlocked: false, liftedAt: /* @__PURE__ */ new Date() } }, { mask: ["moderation.status", "moderation.until", "moderation.caseId", "moderation.signInBlocked", "moderation.liftedAt"] }));
    const type = kind === "unban" ? "unban" : kind === "live" ? "live_restriction_lifted" : "restore";
    const prevCase = kind === "live" ? u.moderation?.liveCaseId : u.moderation?.caseId;
    if (prevCase && ID.test(prevCase)) writes.push(db.set(`moderationCases/${prevCase}`, { status: "lifted", liftedBy: A.uid, liftedCaseId: caseId }, { merge: true, serverTime: ["liftedAt"] }));
    writes.push(db.set(`moderationCases/${caseId}`, { uid, type, status: "closed", reason, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || "", username: handleOf(u), previousCaseId: prevCase || null }, { serverTime: ["at"] }));
    writes.push(notice(db, uid, { title: kind === "live" ? "You can go live again" : "Your account is active again", body: str(body.message, 500) || "", kind: "admin_action", extra: { caseId } }));
    writes.push(audit(db, A, `user_${type}`, { targetType: "user", targetId: uid, targetUid: uid, reason, before: { moderation: u.moderation || null } }));
    return { writes, result: { ok: true, caseId } };
  });
  if (wasBlocked) {
    try {
      await ctx.svc.authAdmin("update", { localId: uid, disableUser: false });
      res.signInRestored = true;
    } catch (e) {
      res.signInRestored = false;
      res.signInError = e.extra?.reason || e.code;
    }
  }
  return res;
}
async function opWarn({ A, db, body }) {
  const uid = needUid(body.uid);
  notSelf(A, uid);
  const reason = needReason(body.reason);
  const message2 = str(body.message, 500) || reason;
  const caseId = autoId();
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async (D) => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, "user_not_found");
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    return { writes: [
      rateWrite(db, A, D, "write"),
      db.set(`users/${uid}`, {}, { mask: [], inc: { "moderation.warnings": 1 } }),
      db.set(`moderationCases/${caseId}`, { uid, type: "warning", status: "closed", reason, message: message2, reportId, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || "", username: handleOf(u) }, { serverTime: ["at"] }),
      notice(db, uid, { title: "A warning from the LEGENDS team", body: message2, kind: "admin_warning", extra: { caseId } }),
      ...reportId ? [reportDone(db, A, reportId, "warning", caseId)] : [],
      audit(db, A, "user_warn", { targetType: "user", targetId: uid, targetUid: uid, reason, details: { caseId } })
    ], result: { ok: true, caseId, warnings: num2(u.moderation?.warnings) + 1 } };
  });
}
async function opRolesList({ db }) {
  const recs = await adminRecords(db);
  const ids = recs.map((r) => r._id);
  const [names, secs] = await Promise.all([namesFor(db, ids), db.getMany(ids.map((u) => `adminSecurity/${u}`))]);
  return {
    roles: recs.map((r) => ({ uid: r._id, role: r.role, label: ROLES[r.role]?.label || r.role, permissions: permissionsFor(r), custom: Array.isArray(r.permissions), permanent: !!r.permanent, grantedBy: r.permanent ? "Permanent owner" : r.grantedByName || r.grantedBy || "Firebase console", updatedAt: r.updatedAt || null, twoFactor: !!secs.get(`adminSecurity/${r._id}`)?.totpEnabled, ...names[r._id] || {} })),
    defaults: ROLE_PERMISSIONS
  };
}
async function opRolesSet({ A, db, body }) {
  const uid = needUid(body.uid);
  if (uid === A.uid) throw fail(400, "cannot_change_own_role");
  if (uid === OWNER_UID) throw fail(403, "owner_role_permanent");
  const role = String(body.role || "");
  if (!ASSIGNABLE_ROLES.includes(role)) throw fail(400, "bad_role");
  const permissions = role === "super_admin" && Array.isArray(body.permissions) ? [...new Set(body.permissions.map(String))].filter(isGrantable) : null;
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async (D) => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, "user_not_found");
    confirmUser(body, u);
    const cur = roleOf(uid, D(`adminRoles/${uid}`));
    if (restrictionOf(u).blocked) throw fail(409, "account_restricted");
    const rec = { role, permissions, grantedBy: A.uid, grantedByName: A.name, name: u.displayName || "", username: handleOf(u) };
    return { writes: [
      rateWrite(db, A, D, "sensitive"),
      db.set(`adminRoles/${uid}`, rec, { merge: true, serverTime: cur ? ["updatedAt"] : ["updatedAt", "grantedAt"] }),
      notice(db, uid, { title: `You now have ${ROLES[role].label} access`, body: "Open Settings \u2192 Admin Control Center. Turn on two-factor sign-in when you first open it.", kind: "admin_role" }),
      audit(db, A, cur ? "role_change" : "role_grant", { targetType: "admin", targetId: uid, targetUid: uid, before: cur ? { role: cur.role, permissions: cur.permissions || null } : null, after: { role, permissions }, reason: str(body.reason, 300) })
    ], result: { ok: true, role, permissions: permissionsFor(rec) } };
  });
}
async function opRolesRemove({ A, db, body, f }) {
  const uid = needUid(body.uid);
  if (uid === A.uid) throw fail(400, "cannot_change_own_role");
  if (uid === OWNER_UID) throw fail(403, "owner_role_permanent");
  const sessions = await db.query({ from: "adminSessions", where: f.eq("uid", uid), limit: 100 });
  return db.tx([`users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async (D) => {
    const cur = D(`adminRoles/${uid}`);
    if (!cur) throw fail(404, "not_admin");
    confirmUser(body, D(`users/${uid}`) || { _id: uid });
    return { writes: [
      rateWrite(db, A, D, "sensitive"),
      db.del(`adminRoles/${uid}`),
      ...sessions.map((s) => db.set(`adminSessions/${s._id}`, { revoked: true, revokedAt: Date.now(), revokedBy: A.uid }, { merge: true })),
      audit(db, A, "role_remove", { targetType: "admin", targetId: uid, targetUid: uid, before: { role: cur.role, permissions: cur.permissions || null }, reason: str(body.reason, 300) })
    ], result: { ok: true, revokedSessions: sessions.length } };
  });
}
var txRow = (x) => ({
  id: x._id,
  at: x.createdAt || null,
  senderId: x.senderId,
  senderName: x.senderName || "",
  recipientId: x.recipientId,
  recipientName: x.recipientName || "",
  giftId: x.giftId,
  giftName: x.giftName,
  coins: num2(x.coinAmount),
  creatorCoins: num2(x.creatorCoins),
  platformCoins: num2(x.platformCoins),
  hostCoins: num2(x.hostCoins),
  box: x.box || null,
  context: x.contentType,
  contextId: x.contentId,
  battleId: x.battleId || null,
  side: x.side || null,
  status: x.status || "completed"
});
var adjRow = (x) => ({ id: x._id, uid: x.uid, name: x.name || "", username: x.username || "", type: x.type, amount: num2(x.amount), before: x.before ?? null, after: x.after ?? null, reason: x.reason, userMessage: x.userMessage || "", status: x.status, by: x.by, byName: x.byName || "", byRole: x.byRole || "", at: x.createdAt || null, decidedBy: x.decidedByName || null, decidedAt: x.decidedAt || null, decisionNote: x.decisionNote || "" });
async function opWalletGet({ db, body, f }) {
  const uid = needUid(body.uid);
  const m = await db.getMany([`users/${uid}`, `wallets/${uid}`, `creatorEarnings/${uid}`, `testEntitlements/${uid}`]);
  if (!m.get(`users/${uid}`)) throw fail(404, "user_not_found");
  const q = (from, field, lim = 300) => db.query({ from, where: f.eq(field, uid), limit: lim }).catch(() => []);
  const [sent, received, purchases, adjustments, testGifts] = await Promise.all([
    q("giftTransactions", "senderId"),
    q("giftTransactions", "recipientId"),
    q("coinPurchases", "uid", 100),
    q("walletAdjustments", "uid", 200),
    db.count("gifts", null, `testGiftTransactions/${uid}`).catch(() => 0)
  ]);
  const w = m.get(`wallets/${uid}`), e = m.get(`creatorEarnings/${uid}`);
  return {
    user: publicUser(m.get(`users/${uid}`)),
    wallet: { coins: num2(w?.shadowCoins), totalSpent: num2(w?.totalSpent), totalPromo: num2(w?.totalPromo), totalCorrections: num2(w?.totalCorrections), lastGiftAt: w?.lastGiftAt || null, exists: !!w },
    earnings: { available: num2(e?.availableCoins), pending: num2(e?.pendingCoins), lifetime: num2(e?.lifetimeCoins) },
    testCoins: m.get(`testEntitlements/${uid}`)?.unlimitedGiftCoins === true,
    testGifts,
    sent: sent.sort(byDesc("createdAt")).slice(0, 100).map(txRow),
    received: received.sort(byDesc("createdAt")).slice(0, 100).map(txRow),
    totals: { sentCoins: sent.reduce((s, x) => s + num2(x.coinAmount), 0), receivedCoins: received.reduce((s, x) => s + num2(x.coinAmount), 0), sentCount: sent.length, receivedCount: received.length },
    purchases: purchases.sort(byDesc("createdAt")).slice(0, 50).map((p) => ({ id: p._id, at: p.createdAt || p.timestamp || null, coins: num2(p.coins ?? p.coinAmount ?? p.shadowCoins), usd: p.usdAmount ?? p.amount ?? null, status: p.status || "" })),
    adjustments: adjustments.sort(byDesc("createdAt")).map(adjRow)
  };
}
async function opTransactions({ db, body }) {
  const kind = ["gifts", "adjustments", "purchases"].includes(body.kind) ? body.kind : "gifts";
  const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 60), 1), 200);
  const from = { gifts: "giftTransactions", adjustments: "walletAdjustments", purchases: "coinPurchases" }[kind];
  const rows = await db.query({ from, orderBy: [["createdAt", "DESCENDING"]], limit });
  return { kind, rows: kind === "gifts" ? rows.map(txRow) : kind === "adjustments" ? rows.map(adjRow) : rows.map((p) => ({ id: p._id, uid: p.uid, at: p.createdAt || null, coins: num2(p.coins ?? p.coinAmount ?? p.shadowCoins), usd: p.usdAmount ?? p.amount ?? null, status: p.status || "" })) };
}
function applyAdjustment(db, A, D, adj, adjId, { approval = null } = {}) {
  const wallet = D(`wallets/${adj.uid}`);
  const before = num2(wallet?.shadowCoins), after = before + adj.amount;
  if (after < 0) throw fail(409, "insufficient_balance", { balance: before });
  const writes = [
    db.set(`wallets/${adj.uid}`, { uid: adj.uid, shadowCoins: after }, { merge: true, serverTime: ["updatedAt"], inc: adj.type === "promo" ? { totalPromo: adj.amount } : { totalCorrections: adj.amount } }),
    db.set(`walletAdjustments/${adjId}`, { ...adj, status: "applied", before, after, ...approval || {} }, approval ? { merge: true, serverTime: ["decidedAt"] } : { serverTime: ["createdAt"] })
  ];
  const coins = Math.abs(adj.amount).toLocaleString("en-US");
  writes.push(notice(db, adj.uid, adj.type === "promo" ? { title: `You received ${coins} Shadow Coins`, body: adj.userMessage || "A gift from the LEGENDS team.", kind: "admin_coins", extra: { coins: adj.amount } } : { title: `Your coin balance was corrected (${adj.amount > 0 ? "+" : "\u2212"}${coins})`, body: adj.userMessage || "Contact support if you have questions.", kind: "admin_coins", extra: { coins: adj.amount } }));
  return { writes, before, after };
}
async function opWalletAdjust({ A, db, body }) {
  const uid = needUid(body.uid);
  const type = body.type === "promo" ? "promo" : body.type === "correction" ? "correction" : null;
  if (!type) throw fail(400, "bad_request", { field: "type" });
  if (!A.perms.includes(type === "promo" ? "wallets.promo" : "wallets.correct")) throw fail(403, "forbidden", { perm: type === "promo" ? "wallets.promo" : "wallets.correct" });
  const amount = Number(body.amount);
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > WALLET_LIMITS.maxPerOp || type === "promo" && amount < 0) throw fail(400, "bad_amount");
  const reason = needReason(body.reason);
  if (String(body.confirm ?? "").trim().replace(/[+,\s]/g, "") !== String(amount)) throw fail(400, "confirmation_required", { expected: String(amount) });
  const owner = A.role === "owner";
  const day = utcDay();
  const id = autoId();
  return db.tx([`users/${uid}`, `wallets/${uid}`, `adminRate/${A.uid}`, `adminLimits/${A.uid}_${day}`], async (D) => {
    const u = D(`users/${uid}`);
    if (!u) throw fail(404, "user_not_found");
    const lim = D(`adminLimits/${A.uid}_${day}`);
    const overOp = type === "promo" ? amount > WALLET_LIMITS.promoPerOp : Math.abs(amount) > WALLET_LIMITS.correctionPerOp;
    const overDay = type === "promo" && num2(lim?.promo) + amount > WALLET_LIMITS.promoPerDay;
    const adj = { uid, type, amount, reason, userMessage: str(body.userMessage, 300), by: A.uid, byName: A.name, byRole: A.role, name: u.displayName || "", username: handleOf(u) };
    const writes = [rateWrite(db, A, D, "sensitive")];
    if (!owner && (overOp || overDay)) {
      writes.push(db.set(`walletAdjustments/${id}`, { ...adj, status: "pending", limit: overOp ? "per_operation" : "per_day" }, { serverTime: ["createdAt"] }));
      writes.push(audit(db, A, "wallet_adjust_requested", { targetType: "wallet", targetId: uid, targetUid: uid, reason, details: { id, type, amount, limit: overOp ? "per_operation" : "per_day" } }));
      return { writes, result: { ok: true, pending: true, id } };
    }
    const r = applyAdjustment(db, A, D, adj, id);
    writes.push(...r.writes);
    if (type === "promo") writes.push(db.set(`adminLimits/${A.uid}_${day}`, { uid: A.uid, day }, { merge: true, inc: { promo: amount } }));
    writes.push(audit(db, A, `wallet_${type}`, { targetType: "wallet", targetId: uid, targetUid: uid, reason, before: { coins: r.before }, after: { coins: r.after }, details: { id, amount } }));
    return { writes, result: { ok: true, pending: false, id, before: r.before, after: r.after } };
  });
}
async function opWalletPending({ db, f }) {
  const rows = await db.query({ from: "walletAdjustments", where: f.eq("status", "pending"), limit: 200 });
  return { rows: rows.sort(byDesc("createdAt")).map(adjRow) };
}
async function opWalletDecide({ A, db, body }) {
  const id = needId(body.id);
  const approve = body.approve === true;
  const note = str(body.note, 300);
  const pre = await db.get(`walletAdjustments/${id}`);
  if (!pre) throw fail(404, "not_found");
  return db.tx([`walletAdjustments/${id}`, `wallets/${pre.uid}`, `adminRate/${A.uid}`], async (D) => {
    const adj = D(`walletAdjustments/${id}`);
    if (!adj || adj.status !== "pending") throw fail(409, "not_pending");
    if (adj.by === A.uid) throw fail(403, "cannot_approve_own_request");
    const decided = { decidedBy: A.uid, decidedByName: A.name, decisionNote: note };
    const writes = [rateWrite(db, A, D, "sensitive")];
    let result = { ok: true, approved: approve };
    if (approve) {
      const clean = { uid: adj.uid, type: adj.type, amount: num2(adj.amount), reason: adj.reason, userMessage: adj.userMessage || "", by: adj.by, byName: adj.byName, byRole: adj.byRole, name: adj.name || "", username: adj.username || "" };
      const r = applyAdjustment(db, A, D, clean, id, { approval: decided });
      writes.push(...r.writes);
      result = { ...result, before: r.before, after: r.after };
    } else writes.push(db.set(`walletAdjustments/${id}`, { status: "rejected", ...decided }, { merge: true, serverTime: ["decidedAt"] }));
    writes.push(notice(db, adj.by, { title: `Coin adjustment ${approve ? "approved" : "rejected"}`, body: `${adj.type} of ${adj.amount} coins for @${adj.username || adj.uid}${note ? `: ${note}` : ""}`, kind: "admin_info" }));
    writes.push(audit(db, A, approve ? "wallet_adjust_approved" : "wallet_adjust_rejected", { targetType: "wallet", targetId: adj.uid, targetUid: adj.uid, reason: note || null, details: { id, type: adj.type, amount: adj.amount, requestedBy: adj.byName } }));
    return { writes, result };
  });
}
var GIFT_FIELDS = ["name", "coins", "enabled", "category", "tier", "order", "image", "animation", "description"];
async function opGiftsList({ db, f }) {
  const [docs, cats] = await Promise.all([db.query({ from: "giftCatalog", limit: 300 }), db.get("siteSettings/giftCategories")]);
  const byId = new Map(docs.map((d) => [d._id, d]));
  const builtIn = GIFTS.map((g, i) => {
    const o = byId.get(g.id) || {};
    return { ...g, builtIn: true, name: o.name || g.name, coins: typeof o.coins === "number" && o.coins > 0 ? o.coins : g.coins, defaultCoins: g.coins, enabled: o.enabled !== false, category: o.category || "", order: typeof o.order === "number" ? o.order : i, image: o.image || "", animation: o.animation || "", description: o.description || "" };
  });
  const custom = docs.filter((d) => d.custom === true && !GIFTS.some((g) => g.id === d._id) && !d.deleted).map((d) => ({ id: d._id, builtIn: false, name: d.name, coins: num2(d.coins), enabled: d.enabled !== false, category: d.category || "", tier: num2(d.tier) || 1, order: typeof d.order === "number" ? d.order : 100, image: d.image || "", animation: d.animation || "", description: d.description || "", createdAt: d.createdAt || null }));
  const gifts = [...builtIn, ...custom].sort((a, b) => a.order - b.order);
  const sent = await pool(gifts, 8, (g) => db.count("giftTransactions", f.eq("giftId", g.id)).catch(() => null));
  gifts.forEach((g, i) => {
    g.sent = sent[i];
  });
  return { gifts, categories: Array.isArray(cats?.list) ? cats.list : [] };
}
var assetOk = (v, kind) => !v || typeof v === "string" && v.length <= 600 && /^https:\/\/[^\s"'<>]+$|^http:\/\/127\.0\.0\.1:\d+\/[^\s"'<>]+$/.test(v) && kind !== "any";
async function opGiftSave({ A, db, body, env, H }) {
  const isNew = !body.id;
  const name = str(body.name, 40);
  if (name.length < 2) throw fail(400, "bad_request", { field: "name" });
  const coins = Math.floor(Number(body.coins));
  if (!(coins >= 1 && coins <= 1e5)) throw fail(400, "bad_request", { field: "coins" });
  const id = isNew ? str(body.newId, 40).toLowerCase() || name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) : String(body.id);
  if (!GIFT_ID.test(id)) throw fail(400, "bad_request", { field: "id" });
  const builtIn = GIFTS.find((g) => g.id === id);
  const image = str(body.image, 600), animation = str(body.animation, 600);
  for (const [k, v] of [["image", image], ["animation", animation]]) if (v && !assetOk(v)) throw fail(400, "bad_request", { field: k });
  if (!builtIn && !image) throw fail(400, "image_required");
  const category = str(body.category, 30).toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const tier = Math.min(Math.max(Math.floor(Number(body.tier) || 1), 1), 3);
  const order = Number.isFinite(Number(body.order)) ? Math.floor(Number(body.order)) : builtIn ? GIFTS.indexOf(builtIn) : 100;
  const data = { name, coins, enabled: body.enabled !== false, category, order, image, animation, description: str(body.description, 120) };
  return db.tx([`giftCatalog/${id}`, `adminRate/${A.uid}`], async (D) => {
    const cur = D(`giftCatalog/${id}`);
    if (isNew && (builtIn || cur && !cur.deleted)) throw fail(409, "gift_exists");
    if (!isNew && !builtIn && (!cur || !cur.custom || cur.deleted)) throw fail(404, "not_found");
    const doc = builtIn ? data : { ...data, tier, custom: true, deleted: false };
    return { writes: [
      rateWrite(db, A, D, "write"),
      db.set(`giftCatalog/${id}`, { ...doc, updatedBy: A.uid }, { merge: true, serverTime: isNew ? ["createdAt", "updatedAt"] : ["updatedAt"] }),
      audit(db, A, isNew ? "gift_create" : "gift_update", { targetType: "gift", targetId: id, before: cur ? Object.fromEntries(GIFT_FIELDS.map((k) => [k, cur[k] ?? null])) : builtIn ? { coins: builtIn.coins, name: builtIn.name } : null, after: data })
    ], result: { ok: true, id } };
  });
}
async function opGiftDelete({ A, db, body }) {
  const id = String(body.id || "");
  if (!GIFT_ID.test(id)) throw fail(400, "bad_request", { field: "id" });
  if (GIFTS.some((g) => g.id === id)) throw fail(409, "built_in_gift");
  confirmWord(body, id.toUpperCase());
  return db.tx([`giftCatalog/${id}`, `adminRate/${A.uid}`], async (D) => {
    const cur = D(`giftCatalog/${id}`);
    if (!cur || !cur.custom || cur.deleted) throw fail(404, "not_found");
    return { writes: [
      rateWrite(db, A, D, "sensitive"),
      db.set(`giftCatalog/${id}`, { deleted: true, enabled: false, deletedBy: A.uid }, { merge: true, serverTime: ["deletedAt"] }),
      audit(db, A, "gift_delete", { targetType: "gift", targetId: id, before: { name: cur.name, coins: cur.coins } })
    ], result: { ok: true } };
  });
}
async function opGiftCategories({ A, db, body }) {
  const list = (Array.isArray(body.categories) ? body.categories : []).slice(0, 12).map((x, i) => ({
    id: str(x.id || x.name, 30).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, ""),
    name: str(x.name, 24),
    order: i
  })).filter((x) => x.id && x.name);
  if (new Set(list.map((x) => x.id)).size !== list.length) throw fail(400, "duplicate_category");
  const before = await db.get("siteSettings/giftCategories");
  await db.commit([
    db.set("siteSettings/giftCategories", { list, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }),
    audit(db, A, "gift_categories", { targetType: "settings", targetId: "giftCategories", before: before?.list || [], after: list })
  ]);
  return { ok: true, categories: list };
}
var ASSET_TYPES = {
  image: { "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/jpeg": "jpg" },
  animation: { "video/webm": "webm", "video/mp4": "mp4", "image/gif": "gif", "image/webp": "webp", "image/png": "png" }
};
async function opGiftUpload({ A, db, env, form, request }) {
  if (!env.BUCKET) throw fail(503, "not_configured");
  const kind = form.get("kind") === "animation" ? "animation" : "image";
  const file = form.get("file");
  if (!file || typeof file === "string") throw fail(400, "no_file");
  const type = String(file.type || "").split(";")[0].trim().toLowerCase();
  const ext = ASSET_TYPES[kind][type];
  if (!ext) throw fail(415, "unsupported_type", { allowed: Object.keys(ASSET_TYPES[kind]) });
  if (file.size > (kind === "image" ? 2 : 8) * 1024 * 1024) throw fail(413, "too_large");
  const key = `legends/gifts/assets/${Date.now()}_${autoId().slice(0, 12)}.${ext}`;
  await env.BUCKET.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" }, customMetadata: { uploaderUid: A.uid, app: "legends", folder: "gifts" } });
  await db.commit([audit(db, A, "gift_asset_upload", { targetType: "gift_asset", targetId: key, details: { kind, type, size: file.size } })]);
  return { url: `${new URL(request.url).origin}/${key}`, key, kind, type };
}
function roomRow(r, names, viewers) {
  const seats = Object.keys(r.seats || {});
  return {
    host: r._id,
    hostName: r.hostName || names[r._id]?.name || "",
    hostUsername: names[r._id]?.username || "",
    title: r.title || "",
    category: r.category || "",
    startedAt: r.startedAt || null,
    heartbeatAt: r.heartbeatAt || null,
    stale: !!r.stale,
    viewers: viewers ?? null,
    viewerCounter: num2(r.viewers),
    cohosts: seats.map((u) => ({ uid: u, name: r.seats[u]?.name || names[u]?.name || "", username: names[u]?.username || "" })),
    battleId: r.battleId || null,
    battleKind: r.battleKind || null,
    giftCount: num2(r.giftCount),
    flames: num2(r.flames),
    link: r.link?.with || r.link?.uid || (typeof r.link === "string" ? r.link : null),
    recording: r.recording?.state || null,
    layout: r.layout || null
  };
}
async function opLiveList({ db, f, svc }) {
  const rooms = await liveRoomsNow(db, f);
  const [names, viewers, openReports] = await Promise.all([
    namesFor(db, rooms.flatMap((r) => [r._id, ...Object.keys(r.seats || {})])),
    pool(rooms, 10, (r) => svc.rtdb(`livePresence/${r._id}`, { shallow: true }).then((v) => Object.keys(v || {}).length).catch(() => null)),
    db.query({ from: "reports", where: f.eq("type", "live"), limit: 300 }).catch(() => [])
  ]);
  const open = (r) => ["open", "pending", "reviewing"].includes(r.status);
  return { lives: rooms.map((r, i) => ({ ...roomRow(r, names, viewers[i]), reports: openReports.filter((x) => open(x) && String(x.targetId || "").split("/")[0] === r._id).length })).sort((a, b) => num2(b.viewers) - num2(a.viewers)) };
}
async function opLiveHealth({ db, f, svc }) {
  const rooms = (await liveRoomsNow(db, f)).filter((r) => !r.stale).slice(0, 60), t = Date.now(), order = ["bad", "busy", "ok"];
  const all = await pool(rooms, 10, (r) => svc.rtdb(`liveHealth/${r._id}`).catch(() => null));
  const found = rooms.flatMap((r, i) => Object.entries(all[i] || {}).filter(([, v]) => v && order.includes(v.s) && t - num2(v.at) < 15e4).map(([uid, v]) => ({ uid, r, v })));
  found.sort((a, b) => order.indexOf(a.v.s) - order.indexOf(b.v.s) || (b.v.role !== "viewer") - (a.v.role !== "viewer"));
  const top = found.slice(0, 300), names = await namesFor(db, [...new Set(top.flatMap((x) => [x.uid, x.r._id]))]);
  const nm = (u) => names[u] || {};
  return { lives: rooms.length, phones: top.map(({ uid, r, v }) => ({
    uid,
    name: nm(uid).name || "",
    username: nm(uid).username || "",
    host: r._id,
    hostName: r.hostName || nm(r._id).name || "",
    s: v.s,
    role: uid === r._id ? "host" : r.seats?.[uid] ? "guest" : "viewer",
    cams: num2(v.cams),
    out: num2(v.out),
    light: v.light === true,
    chg: typeof v.chg === "boolean" ? v.chg : null,
    stageMs: v.role === "viewer" ? null : num2(v.stage) + Math.max(0, t - num2(v.at))
  })) };
}
async function opLiveGet({ db, body, f, svc }) {
  const host = needUid(body.host);
  const r = await db.get(`liveRooms/${host}`);
  if (!r) throw fail(404, "not_found");
  const [battle, chat, reports, viewers, names] = await Promise.all([
    r.battleId && ID.test(r.battleId) ? db.get(`battles/${r.battleId}`) : null,
    db.query({ parent: `liveRooms/${host}`, from: "liveMessages", orderBy: [["createdAt", "DESCENDING"]], limit: 60 }).catch(() => []),
    db.query({ from: "reports", where: f.eq("targetUid", host), limit: 100 }).catch(() => []),
    svc.rtdb(`livePresence/${host}`).catch(() => null),
    namesFor(db, [host, ...Object.keys(r.seats || {})])
  ]);
  const watching = Object.entries(viewers || {}).map(([uid, v]) => ({ uid, name: v?.name || "", at: v?.at || null }));
  return {
    live: { ...roomRow({ ...r, stale: !!r.heartbeatAt && Date.now() - num2(r.heartbeatAt) > 18e4 }, names, watching.length), status: r.status || (r.isLive ? "live" : "ended"), endedBy: r.endedBy || null, mutedUids: r.mutedUids || [] },
    viewers: watching.slice(0, 200),
    battle: battle ? battleRow(battle, {}) : null,
    chat: chat.map((m) => ({ id: m._id, type: m.type || "chat", userId: m.userId, name: m.name || "", text: m.text || "", at: m.createdAt || null, giftName: m.giftName || null })),
    reports: reports.filter((x) => x.type === "live").sort(byDesc("createdAt")).map(reportRow)
  };
}
async function opLiveEnd({ A, db, body }) {
  const host = needUid(body.host);
  const reason = needReason(body.reason);
  const pre = await db.get(`liveRooms/${host}`);
  if (!liveOn(pre)) throw fail(409, "not_live");
  const battlePath = pre.battleId && ID.test(pre.battleId) ? `battles/${pre.battleId}` : null;
  const caseId = autoId();
  return db.tx([`liveRooms/${host}`, `users/${host}`, `adminRoles/${host}`, `adminRate/${A.uid}`, ...battlePath ? [battlePath] : []], async (D) => {
    const room = D(`liveRooms/${host}`), u = D(`users/${host}`);
    if (!liveOn(room)) throw fail(409, "not_live");
    if ((room.battleId || null) !== (pre.battleId || null)) throw Object.assign(fail(409, "conflict"), { fsStatus: "ABORTED" });
    confirmUser(body, u || { _id: host });
    guardTarget(A, host, D(`adminRoles/${host}`));
    return { writes: [
      rateWrite(db, A, D, "sensitive"),
      ...endLiveWrites(db, room, host, "ended_by_admin", battlePath ? D(battlePath) : null),
      db.set(`moderationCases/${caseId}`, { uid: host, type: "live_ended", status: "closed", reason, message: str(body.message, 500), by: A.uid, byRole: A.role, byName: A.name, name: u?.displayName || "", username: handleOf(u || { _id: host }), liveTitle: room.title || "" }, { serverTime: ["at"] }),
      notice(db, host, { title: "Your live was ended by the LEGENDS team", body: str(body.message, 500) || "It broke the community rules. You can go live again.", kind: "admin_action", extra: { caseId } }),
      ...body.reportId && ID.test(body.reportId) ? [reportDone(db, A, body.reportId, "live_ended", caseId)] : [],
      audit(db, A, "live_end", { targetType: "live", targetId: host, targetUid: host, reason, details: { title: room.title || "", cohosts: Object.keys(room.seats || {}).length, battleId: room.battleId || null, caseId } })
    ], result: { ok: true, caseId } };
  });
}
var asStage = (b) => b.kind !== "hosts" ? b : {
  ...b,
  kind: "stage",
  format: `${(b.participants || []).length} hosts`,
  points: b.scores || {},
  teamOf: Object.fromEntries((b.participants || []).map((u, i) => [u, `t${i}`])),
  scores: Object.fromEntries((b.participants || []).map((u, i) => [`t${i}`, b.scores?.[u] || 0])),
  winner: (b.participants || []).includes(b.winner) ? `t${b.participants.indexOf(b.winner)}` : b.winner
};
function battleRow(raw, names) {
  const b = asStage(raw);
  const nm = (u) => names[u]?.name || b.names?.[u] || "";
  const stage = b.kind === "stage";
  const people = stage ? b.participants || [] : [b.a, b.b].filter(Boolean);
  const teams = {};
  if (stage) for (const u of people) {
    const t = String(b.teamOf?.[u] ?? "");
    (teams[t] ||= []).push({ uid: u, name: nm(u), taps: num2(b.points?.[u]) });
  }
  return {
    id: b._id,
    kind: stage ? "stage" : "duel",
    status: b.status,
    format: b.format || (stage ? "" : "1v1"),
    room: b.room || null,
    startsAt: b.startsAt || null,
    endsAt: b.endsAt || null,
    durationSec: num2(b.durationSec),
    createdAt: b.createdAt || null,
    round: num2(b.round) || 1,
    participants: people.map((u) => ({ uid: u, name: nm(u), username: names[u]?.username || "", team: stage ? String(b.teamOf?.[u] ?? "") : u === b.a ? "A" : "B", taps: stage ? num2(b.points?.[u]) : null })),
    teams: stage ? Object.entries(teams).map(([t, members]) => ({ team: t, members, taps: num2(b.scores?.[`t${t}`] ?? b.scores?.[t]) })) : [{ team: "A", taps: num2(b.scoreA), members: [{ uid: b.a, name: nm(b.a) }] }, { team: "B", taps: num2(b.scoreB), members: [{ uid: b.b, name: nm(b.b) }] }],
    scores: stage ? b.scores || {} : { A: num2(b.scoreA), B: num2(b.scoreB) },
    winner: b.winner ?? null,
    cancelledBy: b.cancelledBy || null
  };
}
async function opBattlesList({ db, body, f }) {
  const active = body.status !== "recent";
  const rows = active ? await db.query({ from: "battles", where: f.eq("status", "active"), limit: 100 }) : await db.query({ from: "battles", orderBy: [["createdAt", "DESCENDING"]], limit: Math.min(Math.max(Math.floor(Number(body.limit) || 60), 1), 200) });
  const names = await namesFor(db, rows.flatMap((b) => b.kind === "duel" || !b.kind ? [b.a, b.b] : b.participants || []));
  return { battles: rows.sort(byDesc("createdAt")).map((b) => battleRow(b, names)), scoring: "taps_only" };
}
async function opBattleGet({ db, body, f }) {
  const id = needId(body.id);
  const b = await db.get(`battles/${id}`);
  if (!b) throw fail(404, "not_found");
  const [names, gifts] = await Promise.all([
    namesFor(db, b.kind === "duel" || !b.kind ? [b.a, b.b] : b.participants || []),
    db.query({ from: "giftTransactions", where: f.eq("battleId", id), limit: 300 }).catch(() => [])
  ]);
  return { battle: battleRow(b, names), gifts: { count: gifts.length, coins: gifts.reduce((s, g) => s + num2(g.coinAmount), 0), rows: gifts.sort(byDesc("createdAt")).slice(0, 50).map(txRow), note: "Gifts never count toward battle scores. Scores are viewers' taps only." } };
}
var RESET_STEP = 200;
var pathId = (x) => typeof x === "string" && ID.test(x);
async function opBattlesReset({ A, db, body, f }) {
  if (A.role !== "owner") throw fail(403, "forbidden");
  const t = Date.now();
  const running = (b) => b.status === "active" && num2(b.endsAt) > t - 6e4;
  const [active, lives] = await Promise.all([
    db.query({ from: "battles", where: f.eq("status", "active"), limit: 300 }),
    db.query({ from: "liveRooms", where: f.eq("status", "live"), limit: 300 })
  ]);
  const on = active.filter(running).length || lives.filter((r) => (r.battleId || r.battleLobby) && num2(r.heartbeatAt) > t - 18e4).length;
  if (body.preview === true) {
    const [battles2, records2] = await Promise.all([db.count("battles"), db.count("battleStats")]);
    return { battles: battles2, records: records2, running: on };
  }
  confirmWord(body, "CLEAR");
  memRate(A.uid, "write");
  if (on) throw fail(409, "battle_running");
  const [battles, records] = await Promise.all([db.query({ from: "battles", limit: RESET_STEP }), db.query({ from: "battleStats", limit: RESET_STEP })]);
  const gone = battles.filter((b) => !(b.status === "invited" && num2(b.createdAt) > t - 6e5));
  const people = [.../* @__PURE__ */ new Set([...records.map((r) => r._id), ...gone.flatMap((b) => [b.a, b.b, ...Array.isArray(b.participants) ? b.participants : []])])].filter(pathId);
  await db.commit(people.flatMap((u) => [db.del(`battleStats/${u}/modes/guests`), db.del(`battleStats/${u}`)]));
  await db.commit([...gone.map((b) => db.del(b._path)), ...gone.length || records.length ? [audit(db, A, "battles_reset", { targetType: "battles", details: { battles: gone.length, records: records.length } })] : []]);
  return { ok: true, battles: gone.length, records: records.length, done: !(gone.length && battles.length === RESET_STEP) && records.length < RESET_STEP };
}
var OPEN = ["open", "pending", "reviewing"];
var aboutOf = (a) => a && typeof a === "object" ? Object.fromEntries(["phone", "version", "app", "where", "net"].map((k) => [k, str(a[k], 120)])) : null;
function reportRow(r) {
  return { ...r.type === "problem" ? { about: aboutOf(r.about) } : {}, id: r._id, type: r.type || "unknown", targetId: r.targetId || null, targetUid: r.targetUid || null, reason: r.reason || "", details: r.details || "", reporterUid: r.reporterUid || null, status: OPEN.includes(r.status) ? "open" : r.status || "open", rawStatus: r.status || null, createdAt: r.createdAt || null, outcome: r.outcome || null, resolvedByName: r.resolvedByName || null, resolvedAt: r.resolvedAt || null, note: r.note || "", app: r.app || "wave" };
}
async function opReportsList({ db, body, f }) {
  const status = ["open", "resolved", "dismissed", "all"].includes(body.status) ? body.status : "open";
  const type = str(body.type, 20);
  const rows = status === "open" ? await db.query({ from: "reports", where: f.in("status", OPEN), limit: 400 }) : status === "all" ? await db.query({ from: "reports", orderBy: [["createdAt", "DESCENDING"]], limit: 300 }) : await db.query({ from: "reports", where: f.eq("status", status), limit: 300 });
  const list = rows.filter((r) => !type || r.type === type || type === "post" && r.type === "clip").sort(byDesc("createdAt")).slice(0, 300);
  const names = await namesFor(db, list.flatMap((r) => [r.reporterUid, r.targetUid]));
  const counts = {};
  for (const r of rows) counts[r.type || "unknown"] = (counts[r.type || "unknown"] || 0) + 1;
  return { reports: list.map((r) => ({ ...reportRow(r), reporter: names[r.reporterUid] || null, target: names[r.targetUid] || null })), counts };
}
async function reportTarget(db, r) {
  const [a, b] = String(r.targetId || "").split("/");
  try {
    if ((r.type === "post" || r.type === "clip") && ID.test(a || "")) {
      const p = await db.get(`videos/${a}`);
      return p && { kind: "post", id: a, caption: p.caption || p.title || "", mediaType: p.mediaType || "video", thumbnailUrl: p.thumbnailUrl || "", videoUrl: p.videoUrl || "", photoUrls: p.photoUrls || [], status: p.status || "published", creatorId: p.creatorId, flames: num2(p.flames), comments: num2(p.comments) };
    }
    if (r.type === "comment" && ID.test(a || "") && ID.test(b || "")) {
      const cm = await db.get(`videos/${a}/comments/${b}`);
      return cm ? { kind: "comment", postId: a, id: b, text: cm.text || "", authorId: cm.authorId } : { kind: "comment", postId: a, id: b, missing: true };
    }
    if (r.type === "live" && UID2.test(a || "")) {
      if (b && ID.test(b)) {
        const m = await db.get(`liveRooms/${a}/liveMessages/${b}`);
        return m ? { kind: "live_message", host: a, id: b, text: m.text || "", userId: m.userId } : { kind: "live_message", host: a, id: b, missing: true };
      }
      const room = await db.get(`liveRooms/${a}`);
      return room && { kind: "live", host: a, title: room.title || "", status: room.status || (room.isLive ? "live" : "ended") };
    }
    if (r.type === "user" && UID2.test(a || "")) return { kind: "user", user: publicUser(await db.get(`users/${a}`)) };
    if (r.type === "message" && ID.test(a || "") && UID2.test(r.targetUid || "")) {
      const msgs = await db.query({ parent: `waveDMs/${a}`, from: "msgs", orderBy: [["createdAt", "DESCENDING"]], limit: 60 });
      return { kind: "messages", conversation: a, messages: msgs.filter((m) => m.senderUid === r.targetUid && !m.deleted).slice(0, 20).map((m) => ({ id: m._id, text: m.text || "", at: m.createdAt || null, media: !!(m.mediaUrl || m.imageUrl) })) };
    }
    if (r.type === "replay" && ID.test(a || "")) {
      const rp = await db.get(`liveReplays/${a}`) || await db.get(`replays/${a}`);
      return rp && { kind: "replay", id: a, title: rp.title || "", status: rp.status || "", creatorId: rp.creatorId || rp.hostUid || null };
    }
  } catch (e) {
    return { kind: r.type, error: e.code || e.message };
  }
  return null;
}
async function opReportGet({ db, body, f }) {
  const id = needId(body.id);
  const r = await db.get(`reports/${id}`);
  if (!r) throw fail(404, "not_found");
  const [target2, related, names, targetUser] = await Promise.all([
    reportTarget(db, r),
    r.targetId ? db.query({ from: "reports", where: f.eq("targetId", r.targetId), limit: 50 }).catch(() => []) : [],
    namesFor(db, [r.reporterUid, r.targetUid]),
    r.targetUid && UID2.test(r.targetUid) ? db.get(`users/${r.targetUid}`) : null
  ]);
  return { report: { ...reportRow(r), reporter: names[r.reporterUid] || null }, target: target2, targetUser: publicUser(targetUser), related: related.filter((x) => x._id !== id).sort(byDesc("createdAt")).map(reportRow) };
}
async function opReportResolve({ A, db, body }) {
  const id = needId(body.id);
  const outcome = body.outcome === "dismissed" ? "dismissed" : "resolved";
  const note = str(body.note, 500);
  return db.tx([`reports/${id}`, `adminRate/${A.uid}`], async (D) => {
    const r = D(`reports/${id}`);
    if (!r) throw fail(404, "not_found");
    const writes = [
      rateWrite(db, A, D, "write"),
      db.set(`reports/${id}`, { status: outcome, outcome: str(body.action, 40) || outcome, note, resolvedBy: A.uid, resolvedByName: A.name }, { merge: true, serverTime: ["resolvedAt"] }),
      audit(db, A, `report_${outcome}`, { targetType: "report", targetId: id, targetUid: r.targetUid || null, reason: note || null, before: { status: r.status }, details: { type: r.type } })
    ];
    if (body.notifyReporter && r.reporterUid && UID2.test(r.reporterUid)) writes.push(notice(db, r.reporterUid, r.type === "problem" ? { title: "The problem you reported", body: outcome === "resolved" ? "Thanks for telling us. It's fixed: close LEGENDS fully and open it again." : "Thanks for telling us. We looked into it.", kind: "admin_info" } : { title: "Update on your report", body: outcome === "resolved" ? "Thanks for reporting. We reviewed it and took action." : "Thanks for reporting. We reviewed it and found it doesn't break the community rules.", kind: "admin_info" }));
    return { writes, result: { ok: true, status: outcome } };
  });
}
async function opContentRemove({ A, db, body }) {
  const type = String(body.type || "");
  const reason = needReason(body.reason);
  confirmWord(body, "REMOVE");
  const reportId = body.reportId && ID.test(body.reportId) ? body.reportId : null;
  const [a, b] = String(body.targetId || "").split("/");
  let paths, act2;
  if (type === "post" || type === "clip") {
    needId(a, "targetId");
    paths = [`videos/${a}`];
    act2 = (D) => {
      const p = D(`videos/${a}`);
      if (!p) throw fail(404, "not_found");
      return { author: p.creatorId, before: { status: p.status || "published", caption: p.caption || "" }, writes: [db.set(`videos/${a}`, { status: "removed", removedBy: A.uid, removedReason: reason, previousStatus: p.status || "published" }, { merge: true, serverTime: ["removedAt"] })] };
    };
  } else if (type === "comment") {
    needId(a, "targetId");
    needId(b, "targetId");
    paths = [`videos/${a}`, `videos/${a}/comments/${b}`];
    act2 = (D) => {
      const cm = D(`videos/${a}/comments/${b}`);
      if (!cm) throw fail(404, "not_found");
      return { author: cm.authorId, before: { text: cm.text || "" }, writes: [db.del(`videos/${a}/comments/${b}`), ...D(`videos/${a}`) ? [db.set(`videos/${a}`, {}, { mask: [], inc: { comments: -1 } })] : []] };
    };
  } else if (type === "live_message") {
    needUid(a);
    needId(b, "targetId");
    paths = [`liveRooms/${a}/liveMessages/${b}`];
    act2 = (D) => {
      const m = D(`liveRooms/${a}/liveMessages/${b}`);
      if (!m) throw fail(404, "not_found");
      return { author: m.userId, before: { text: m.text || "" }, writes: [db.del(`liveRooms/${a}/liveMessages/${b}`)] };
    };
  } else if (type === "message") {
    needId(a, "targetId");
    needId(b, "targetId");
    paths = [`waveDMs/${a}/msgs/${b}`];
    act2 = (D) => {
      const m = D(`waveDMs/${a}/msgs/${b}`);
      if (!m) throw fail(404, "not_found");
      return { author: m.senderUid, before: { text: m.text || "" }, writes: [db.set(`waveDMs/${a}/msgs/${b}`, { deleted: true, text: "", mediaUrl: null, removedBy: "admin" }, { merge: true })] };
    };
  } else throw fail(400, "bad_request", { field: "type" });
  const caseId = autoId();
  return db.tx([...paths, `adminRate/${A.uid}`], async (D) => {
    const r = act2(D);
    if (r.author === OWNER_UID && A.uid !== OWNER_UID) throw fail(403, "target_is_owner");
    const writes = [rateWrite(db, A, D, "sensitive"), ...r.writes];
    if (r.author && UID2.test(r.author)) {
      writes.push(db.set(`moderationCases/${caseId}`, { uid: r.author, type: "content_removed", status: "closed", reason, contentType: type, contentId: String(body.targetId), reportId, by: A.uid, byRole: A.role, byName: A.name }, { serverTime: ["at"] }));
      writes.push(notice(db, r.author, { title: `Your ${type === "live_message" ? "live chat message" : type} was removed`, body: str(body.message, 500) || "It broke the community rules.", kind: "admin_action", extra: { caseId } }));
    }
    if (reportId) writes.push(reportDone(db, A, reportId, "content_removed", caseId));
    writes.push(audit(db, A, "content_remove", { targetType: type, targetId: String(body.targetId), targetUid: r.author || null, reason, before: r.before, details: { caseId, reportId } }));
    return { writes, result: { ok: true, caseId } };
  });
}
async function opCasesList({ db, body, f }) {
  if (body.view === "active") {
    const [susp, bans, live] = await Promise.all([
      db.query({ from: "users", where: f.eq("moderation.status", "suspended"), limit: 200 }),
      db.query({ from: "users", where: f.eq("moderation.status", "banned"), limit: 200 }),
      db.query({ from: "users", where: f.gt("moderation.liveUntil", /* @__PURE__ */ new Date()), limit: 200 })
    ]);
    return { active: [...susp, ...bans, ...live].map(publicUser).filter((u) => u.restriction.account || u.restriction.live) };
  }
  const type = str(body.type, 30);
  const rows = type ? await db.query({ from: "moderationCases", where: f.eq("type", type), limit: 200 }) : await db.query({ from: "moderationCases", orderBy: [["at", "DESCENDING"]], limit: 150 });
  return { cases: rows.sort(byDesc("at")).map((x) => ({ id: x._id, uid: x.uid, name: x.name || "", username: x.username || "", type: x.type, status: x.status, reason: x.reason, message: x.message || "", until: x.until || null, by: x.byName || "", byRole: x.byRole || "", at: x.at || null, reportId: x.reportId || null, signInBlocked: !!x.signInBlocked })) };
}
async function opAppealsList({ db, body, f }) {
  const status = ["open", "approved", "denied"].includes(body.status) ? body.status : "open";
  const rows = await db.query({ from: "appeals", where: f.eq("status", status), limit: 200 });
  return { appeals: rows.sort(byDesc("createdAt")).map((a) => ({ id: a._id, uid: a.uid, name: a.name || "", username: a.username || "", type: a.type, caseId: a.caseId || null, message: a.message, status: a.status, createdAt: a.createdAt || null, response: a.response || "", decidedByName: a.decidedByName || null, decidedAt: a.decidedAt || null, caseReason: a.caseReason || "" })) };
}
async function opAppealDecide({ A, db, body }) {
  const id = needId(body.id);
  const approve = body.approve === true;
  const response = str(body.response, 500);
  if (!approve && response.length < 3) throw fail(400, "response_required");
  const pre = await db.get(`appeals/${id}`);
  if (!pre) throw fail(404, "not_found");
  const uid = pre.uid;
  const caseId = autoId();
  return db.tx([`appeals/${id}`, `users/${uid}`, `adminRoles/${uid}`, `adminRate/${A.uid}`], async (D) => {
    const ap = D(`appeals/${id}`), u = D(`users/${uid}`);
    if (!ap || ap.status !== "open") throw fail(409, "not_open");
    if (!u) throw fail(404, "user_not_found");
    guardTarget(A, uid, D(`adminRoles/${uid}`));
    const writes = [
      rateWrite(db, A, D, "sensitive"),
      db.set(`appeals/${id}`, { status: approve ? "approved" : "denied", response, decidedBy: A.uid, decidedByName: A.name }, { merge: true, serverTime: ["decidedAt"] })
    ];
    if (approve) {
      if (ap.type === "live") writes.push(db.set(`users/${uid}`, { moderation: { liveUntil: null, liveCaseId: null } }, { mask: ["moderation.liveUntil", "moderation.liveCaseId"] }));
      else writes.push(db.set(`users/${uid}`, { moderation: { status: "active", until: null, caseId: null, liftedAt: /* @__PURE__ */ new Date() } }, { mask: ["moderation.status", "moderation.until", "moderation.caseId", "moderation.liftedAt"] }));
      if (ap.caseId && ID.test(ap.caseId)) writes.push(db.set(`moderationCases/${ap.caseId}`, { status: "lifted", liftedBy: A.uid, liftedCaseId: caseId, appealId: id }, { merge: true, serverTime: ["liftedAt"] }));
      writes.push(db.set(`moderationCases/${caseId}`, { uid, type: "appeal_approved", status: "closed", reason: response || "Appeal approved", appealId: id, previousCaseId: ap.caseId || null, by: A.uid, byRole: A.role, byName: A.name, name: u.displayName || "", username: handleOf(u) }, { serverTime: ["at"] }));
    }
    writes.push(notice(db, uid, { title: approve ? "Your appeal was approved" : "Your appeal was reviewed", body: response || (approve ? "Your account restriction has been lifted." : "The restriction stays in place."), kind: "admin_action", extra: { appealId: id } }));
    writes.push(audit(db, A, approve ? "appeal_approved" : "appeal_denied", { targetType: "appeal", targetId: id, targetUid: uid, reason: response || null, details: { type: ap.type, caseId: ap.caseId || null } }));
    return { writes, result: { ok: true, approved: approve, signInWasBlocked: approve && u.moderation?.signInBlocked === true } };
  });
}
async function opAppealDecideAndRestore(ctx) {
  const r = await opAppealDecide(ctx);
  if (!r.signInWasBlocked) return r;
  const ap = await ctx.db.get(`appeals/${ctx.body.id}`);
  try {
    await ctx.svc.authAdmin("update", { localId: ap.uid, disableUser: false });
    await ctx.db.commit([ctx.db.set(`users/${ap.uid}`, { moderation: { signInBlocked: false } }, { mask: ["moderation.signInBlocked"] })]);
    r.signInRestored = true;
  } catch (e) {
    r.signInRestored = false;
    r.signInError = e.extra?.reason || e.code;
  }
  return r;
}
var LEVELS = ["info", "success", "warning", "critical"];
var linkOk = (l) => !l || /^#\/[A-Za-z0-9/_?=&.-]{0,200}$/.test(l) || /^https:\/\/[^\s"'<>]{1,300}$/.test(l);
var annRow = (a) => ({ id: a._id, title: a.title, body: a.body || "", level: a.level || "info", link: a.link || null, active: a.active !== false, startsAt: a.startsAt || null, endsAt: a.endsAt || null, createdAt: a.createdAt || null, updatedAt: a.updatedAt || null, byName: a.byName || "", seenCount: num2(a.seenCount) });
var annLive = (a, t = Date.now()) => a.active !== false && (!a.startsAt || num2(a.startsAt) <= t) && (!a.endsAt || num2(a.endsAt) > t);
async function opAnnList({ db }) {
  const rows = await db.query({ from: "announcements", orderBy: [["createdAt", "DESCENDING"]], limit: 100 });
  return { announcements: rows.map((a) => ({ ...annRow(a), live: annLive(a) })) };
}
async function opAnnSave({ A, db, body }) {
  const id = body.id ? needId(body.id) : autoId();
  const title = str(body.title, 80), text = str(body.body, 600), level = LEVELS.includes(body.level) ? body.level : "info";
  if (title.length < 3) throw fail(400, "bad_request", { field: "title" });
  const link2 = str(body.link, 300) || null;
  if (!linkOk(link2)) throw fail(400, "bad_request", { field: "link" });
  const ms = (v) => v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : Date.parse(v) || null;
  const data = { title, body: text, level, link: link2, active: body.active !== false, startsAt: ms(body.startsAt), endsAt: ms(body.endsAt), audience: "all", by: A.uid, byName: A.name };
  const cur = body.id ? await db.get(`announcements/${id}`) : null;
  if (body.id && !cur) throw fail(404, "not_found");
  await db.commit([
    db.set(`announcements/${id}`, data, { merge: true, serverTime: cur ? ["updatedAt"] : ["createdAt", "updatedAt"] }),
    audit(db, A, cur ? "announcement_update" : "announcement_create", { targetType: "announcement", targetId: id, before: cur ? annRow(cur) : null, after: data })
  ]);
  annCache = null;
  return { ok: true, id };
}
async function opAnnDelete({ A, db, body }) {
  const id = needId(body.id);
  confirmWord(body, "DELETE");
  const cur = await db.get(`announcements/${id}`);
  if (!cur) throw fail(404, "not_found");
  await db.commit([db.del(`announcements/${id}`), audit(db, A, "announcement_delete", { targetType: "announcement", targetId: id, before: annRow(cur) })]);
  annCache = null;
  return { ok: true };
}
async function opNotifySend({ A, db, body }) {
  const audience = body.audience === "all" ? "all" : "users";
  if (audience === "all" && !A.perms.includes("notify.announce")) throw fail(403, "forbidden", { perm: "notify.announce" });
  const title = str(body.title, 100), text = str(body.body, 600), link2 = str(body.link, 300) || null;
  if (title.length < 3) throw fail(400, "bad_request", { field: "title" });
  if (!linkOk(link2)) throw fail(400, "bad_request", { field: "link" });
  memRate(A.uid, "sensitive");
  let targets = [], notFound = [], capped = false;
  if (audience === "users") {
    const items = [...new Set((Array.isArray(body.to) ? body.to : String(body.to || "").split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean))].slice(0, 500);
    if (!items.length) throw fail(400, "no_recipients");
    const names = items.filter((x) => !/^[A-Za-z0-9_-]{20,128}$/.test(x)).map((x) => x.replace(/^@/, "").toLowerCase());
    const unames = await db.getMany(names.filter((n) => /^[a-z0-9_.]{3,24}$/.test(n)).map((n) => `usernames/${n}`));
    for (const x of items) {
      if (/^[A-Za-z0-9_-]{20,128}$/.test(x)) targets.push(x);
      else {
        const n = x.replace(/^@/, "").toLowerCase();
        const hit = unames.get(`usernames/${n}`);
        if (hit?.uid) targets.push(hit.uid);
        else notFound.push(x);
      }
    }
    const exist = await db.getMany([...new Set(targets)].map((u) => `users/${u}`));
    targets = [...new Set(targets)].filter((u) => {
      const ok = !!exist.get(`users/${u}`);
      if (!ok) notFound.push(u);
      return ok;
    });
  } else {
    confirmWord(body, "SEND");
    let after = null;
    for (let page = 0; page < 34; page++) {
      const rows = await db.query({ from: "users", orderBy: [["__name__", "ASCENDING"]], limit: 300, ...after ? { startAfter: [{ ref: `users/${after}` }] } : {} });
      targets.push(...rows.map((r) => r._id));
      if (rows.length < 300) break;
      after = rows[rows.length - 1]._id;
      if (page === 33) capped = true;
    }
  }
  if (!targets.length) throw fail(400, "no_recipients", { notFound });
  const bid = autoId();
  let delivered = 0;
  const failed = [];
  for (const part2 of chunk(targets, 400)) {
    try {
      await db.commit(part2.map((u) => notice(db, u, { id: `adm_${bid}`, title, body: text, link: link2, kind: "admin", extra: { broadcastId: bid }, phone: false })));
      delivered += part2.length;
    } catch (e) {
      failed.push(...part2);
    }
  }
  await db.commit([
    db.set(`adminBroadcasts/${bid}`, { title, body: text, link: link2, audience, targetCount: targets.length, delivered, failedCount: failed.length, notFound: notFound.slice(0, 100), capped, targets: targets.slice(0, 1e3), by: A.uid, byName: A.name }, { serverTime: ["createdAt"] }),
    audit(db, A, "notify_send", { targetType: "broadcast", targetId: bid, details: { audience, targets: targets.length, delivered, failed: failed.length, notFound: notFound.length, title } })
  ]);
  return { ok: true, id: bid, targets: targets.length, delivered, failed: failed.length, notFound, capped };
}
var opNotifyPush = ({ A, body, env, c, H, request }) => H.pushBroadcast(env, c, H, request, needId(body.id), { everyone: A.perms.includes("notify.announce") });
async function opNotifyList({ db }) {
  const rows = await db.query({ from: "adminBroadcasts", orderBy: [["createdAt", "DESCENDING"]], limit: 60 });
  return { broadcasts: rows.map((b) => ({ id: b._id, title: b.title, body: b.body || "", link: b.link || null, audience: b.audience, targets: num2(b.targetCount), delivered: num2(b.delivered), failed: num2(b.failedCount), notFound: b.notFound || [], capped: !!b.capped, byName: b.byName || "", createdAt: b.createdAt || null })) };
}
async function opNotifyStatus({ db, body }) {
  const id = needId(body.id);
  const b = await db.get(`adminBroadcasts/${id}`);
  if (!b) throw fail(404, "not_found");
  const targets = (b.targets || []).slice(0, 1e3);
  const items = await db.getMany(targets.map((u) => `notifications/${u}/items/adm_${id}`));
  let present = 0, read = 0;
  for (const v of items.values()) if (v) {
    present++;
    if (v.read) read++;
  }
  return { id, targets: num2(b.targetCount), delivered: num2(b.delivered), checked: targets.length, stillInInbox: present, read, removedByUser: Math.max(0, num2(b.delivered) - present - (num2(b.targetCount) - targets.length)) };
}
var STATS_V = 1;
async function dayMetrics(db, f, day) {
  const from = new Date(day * DAY), to = new Date((day + 1) * DAY);
  const range = (field) => f.and(f.gte(field, from), f.lt(field, to));
  const c = (col, field = "createdAt") => db.count(col, range(field)).catch(() => null);
  const [newUsers, posts, follows, flames, battles, act2, gifts] = await Promise.all([
    c("users"),
    c("videos"),
    c("follows"),
    c("flames"),
    c("battles"),
    db.get(`activityDays/${day}`).catch(() => null),
    giftWindow(db, range("createdAt")).catch(() => ({ count: null, coins: null }))
  ]);
  return { day, newUsers, posts, follows, flames, battles, active: num2(act2?.count), lives: num2(act2?.lives), gifts: gifts?.count ?? null, giftCoins: gifts?.coins ?? null };
}
async function opAnalytics({ db, body, f }) {
  const days = [7, 30, 90].includes(Number(body.days)) ? Number(body.days) : 30;
  const t = Date.now(), today = utcDay(t);
  const list = Array.from({ length: days }, (_, i) => today - days + 1 + i);
  const cache = await db.getMany(list.map((d) => `adminStats/day_${d}`));
  const toCache = [];
  const series = await pool(list, 6, async (d) => {
    const hit = cache.get(`adminStats/day_${d}`);
    if (hit && hit.v === STATS_V) return hit;
    const m = await dayMetrics(db, f, d);
    if (t > (d + 1) * DAY + 36e5 && Object.values(m).every((v) => v !== null)) toCache.push(db.set(`adminStats/day_${d}`, { ...m, v: STATS_V, computedAt: t }));
    return m;
  });
  if (toCache.length) await db.commit(toCache).catch(() => {
  });
  const months = Array.from({ length: 6 }, (_, i) => {
    const dt = new Date(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() - 5 + i, 1));
    return dt.toISOString().slice(0, 7);
  });
  const [mDocs, totalUsers, mau, liveNow] = await Promise.all([
    db.getMany(months.map((m) => `activityMonths/${m}`)),
    db.count("users").catch(() => null),
    db.count("users", f.gte("lastActiveAt", new Date(t - 30 * DAY))).catch(() => null),
    db.count("liveRooms", f.eq("status", "live")).catch(() => null)
  ]);
  const clean = series.map(({ day, newUsers, posts, follows, flames, battles, active, lives, gifts, giftCoins }) => ({ day, date: new Date(day * DAY).toISOString().slice(0, 10), newUsers, posts, follows, flames, battles, active, lives, gifts, giftCoins }));
  const sum = (k) => clean.reduce((s, x) => s + num2(x[k]), 0);
  const first = clean.findIndex((x) => num2(x.active) > 0), avgDays = first < 0 ? 0 : clean.length - first;
  return {
    days,
    series: clean,
    totalUsers,
    mau,
    liveNow,
    monthly: months.map((m) => ({ month: m, active: num2(mDocs.get(`activityMonths/${m}`)?.count), lives: num2(mDocs.get(`activityMonths/${m}`)?.lives) })),
    totals: { newUsers: sum("newUsers"), posts: sum("posts"), follows: sum("follows"), flames: sum("flames"), battles: sum("battles"), gifts: sum("gifts"), giftCoins: sum("giftCoins"), lives: sum("lives"), avgDailyActive: avgDays ? Math.round(sum("active") / avgDays * 10) / 10 : 0, avgDays },
    notes: { activity: "Daily and monthly activity are counted from the app's daily check-in, from when the Admin Control Center was deployed." }
  };
}
var BATTLE_LENGTHS = [60, 180, 300];
var FEATURE_KEYS = { live: true, battles: true, gifts: true, dailyFlame: true, uploads: true, registrations: true, maintenance: false };
var liveVideoOf = (s) => ({ mode: VIDEO_MODES.includes(s?.mode) ? s.mode : "off", names: Array.isArray(s?.names) ? s.names : [] });
async function opSettingsGet({ A, db, env }) {
  const m = await db.getMany(["siteSettings/liveVideo", "siteSettings/features", "siteSettings/app", "platformSettings/gifts", "siteSettings/dailyFlame", "adminConfig/security"]);
  const feat = m.get("siteSettings/features") || {};
  const features = Object.fromEntries(Object.entries(FEATURE_KEYS).map(([k, d]) => [k, typeof feat[k] === "boolean" ? feat[k] : d]));
  features.gifts = m.get("platformSettings/gifts")?.enabled !== false;
  features.dailyFlame = m.get("siteSettings/dailyFlame")?.enabled !== false;
  const app = m.get("siteSettings/app") || {};
  return {
    features,
    maintenanceMessage: feat.maintenanceMessage || "",
    app: { defaultBattleSeconds: BATTLE_LENGTHS.includes(num2(app.defaultBattleSeconds)) ? num2(app.defaultBattleSeconds) : 180, testCoinsEnabled: m.get("platformSettings/gifts")?.testCoinsEnabled !== false },
    liveVideo: { ...liveVideoOf(m.get("siteSettings/liveVideo")), ready: cloudVideoReady(env), limit: CLOUD_MAX_VIEWERS },
    security: A.perms.includes("security.manage") ? await securityConfig(db) : null,
    updatedAt: feat.updatedAt || null
  };
}
async function opSettingsSave({ A, db, body }) {
  confirmWord(body, "SAVE");
  const section = String(body.section || "");
  const v = body.values || {};
  const writes = [];
  let before = null, after = null;
  if (section === "features") {
    const cur = await db.getMany(["siteSettings/features", "platformSettings/gifts", "siteSettings/dailyFlame"]);
    const feat = cur.get("siteSettings/features") || {};
    after = {};
    for (const k of Object.keys(FEATURE_KEYS)) if (typeof v[k] === "boolean") after[k] = v[k];
    if ("maintenanceMessage" in v) after.maintenanceMessage = str(v.maintenanceMessage, 300);
    before = { ...Object.fromEntries(Object.keys(FEATURE_KEYS).map((k) => [k, feat[k] ?? FEATURE_KEYS[k]])), gifts: cur.get("platformSettings/gifts")?.enabled !== false, dailyFlame: cur.get("siteSettings/dailyFlame")?.enabled !== false, maintenanceMessage: feat.maintenanceMessage || "" };
    const { gifts, dailyFlame, ...rest } = after;
    writes.push(db.set("siteSettings/features", { ...rest, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }));
    if (typeof gifts === "boolean") writes.push(db.set("platformSettings/gifts", { enabled: gifts }, { merge: true }));
    if (typeof dailyFlame === "boolean") writes.push(db.set("siteSettings/dailyFlame", { enabled: dailyFlame }, { merge: true }));
  } else if (section === "app") {
    const cur = await db.getMany(["siteSettings/app", "platformSettings/gifts"]);
    const app = cur.get("siteSettings/app") || {};
    before = { defaultBattleSeconds: app.defaultBattleSeconds ?? 180, testCoinsEnabled: cur.get("platformSettings/gifts")?.testCoinsEnabled !== false };
    after = {};
    if (v.defaultBattleSeconds != null) {
      const s = Math.floor(Number(v.defaultBattleSeconds));
      if (!BATTLE_LENGTHS.includes(s)) throw fail(400, "bad_request", { field: "defaultBattleSeconds" });
      after.defaultBattleSeconds = s;
    }
    const { testCoinsEnabled } = v;
    writes.push(db.set("siteSettings/app", { ...after, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }));
    if (typeof testCoinsEnabled === "boolean") {
      after.testCoinsEnabled = testCoinsEnabled;
      writes.push(db.set("platformSettings/gifts", { testCoinsEnabled }, { merge: true }));
    }
  } else if (section === "liveVideo") {
    if (!VIDEO_MODES.includes(v.mode)) throw fail(400, "bad_request", { field: "mode" });
    const names = [...new Set((Array.isArray(v.names) ? v.names : []).map((n) => String(n).trim().replace(/^@/, "").toLowerCase()).filter(Boolean))];
    if (names.length > MAX_TEST_HOSTS || !names.every((n) => /^[a-z0-9_.]{3,24}$/.test(n))) throw fail(400, "bad_request", { field: "names" });
    const found = names.length ? await db.getMany(names.map((n) => `usernames/${n}`)) : /* @__PURE__ */ new Map();
    const hosts = names.map((n) => found.get(`usernames/${n}`)?.uid || null), missing = names.filter((n, i) => !hosts[i]);
    if (missing.length) throw fail(404, "user_not_found", { names: missing });
    if (v.mode === "test" && !hosts.length) throw fail(400, "bad_request", { field: "names" });
    before = liveVideoOf(await db.get("siteSettings/liveVideo"));
    after = { mode: v.mode, names };
    writes.push(db.set("siteSettings/liveVideo", { ...after, hosts, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }));
  } else if (section === "security") {
    if (!A.perms.includes("security.manage")) throw fail(403, "forbidden", { perm: "security.manage" });
    before = await securityConfig(db);
    after = {};
    if (typeof v.require2fa === "boolean") after.require2fa = v.require2fa;
    if (v.idleMinutes != null) {
      const s = Math.floor(Number(v.idleMinutes));
      if (!(s >= 5 && s <= 240)) throw fail(400, "bad_request", { field: "idleMinutes" });
      after.idleMinutes = s;
    }
    if (v.maxHours != null) {
      const s = Math.floor(Number(v.maxHours));
      if (!(s >= 1 && s <= 24)) throw fail(400, "bad_request", { field: "maxHours" });
      after.maxHours = s;
    }
    if (after.require2fa && A.role === "owner") {
      const sec = await db.get(`adminSecurity/${A.uid}`);
      if (!sec?.totpEnabled) throw fail(409, "enable_your_2fa_first");
    }
    writes.push(db.set("adminConfig/security", { ...after, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }));
  } else throw fail(400, "bad_request", { field: "section" });
  writes.push(audit(db, A, `settings_${section}`, { targetType: "settings", targetId: section, before, after }));
  await db.commit(writes);
  return { ok: true };
}
async function opAuditList({ db, body, f }) {
  const limit = Math.min(Math.max(Math.floor(Number(body.limit) || 100), 1), 300);
  const actor = body.actor && UID2.test(body.actor) ? body.actor : null, target2 = body.target && UID2.test(body.target) ? body.target : null;
  let rows;
  if (actor) rows = await db.query({ from: "adminAudit", where: f.eq("actorUid", actor), limit: 500 });
  else if (target2) rows = await db.query({ from: "adminAudit", where: f.eq("targetUid", target2), limit: 500 });
  else rows = await db.query({ from: "adminAudit", ...body.before ? { where: f.lt("atMs", Number(body.before)) } : {}, orderBy: [["atMs", "DESCENDING"]], limit });
  const action = str(body.action, 40);
  return { entries: rows.filter((r) => !action || r.action.startsWith(action)).sort(byDesc("atMs")).slice(0, limit).map((r) => ({
    id: r._id,
    at: r.atMs || r.at,
    action: r.action,
    ok: r.ok !== false,
    actorUid: r.actorUid,
    actorName: r.actorName,
    actorRole: r.actorRole,
    targetType: r.targetType,
    targetId: r.targetId,
    targetUid: r.targetUid,
    reason: r.reason || null,
    before: r.before || null,
    after: r.after || null,
    details: r.details || null,
    session: r.session || null
  })) };
}
var OPS = {
  me: { fn: opMe, session: false },
  session: { fn: opSessionStart, session: false },
  "session/end": { fn: opSessionEnd, limitedOk: true },
  sessions: { fn: opSessions },
  "sessions/revoke": { fn: opSessionRevoke },
  "2fa/setup": { fn: op2faSetup, limitedOk: true },
  "2fa/enable": { fn: op2faEnable, limitedOk: true },
  "2fa/disable": { fn: op2faDisable },
  "2fa/recovery": { fn: op2faRecovery },
  "2fa/reset": { fn: op2faReset, perm: "security.manage" },
  dashboard: { fn: opDashboard, perm: "dashboard.view" },
  health: { fn: opHealth, perm: "dashboard.view" },
  "users/search": { fn: opUsersSearch, perm: "users.view" },
  "users/get": { fn: opUsersGet, perm: "users.view" },
  "users/history": { fn: opUsersHistory, perm: "users.history" },
  "users/warn": { fn: opWarn, perm: "users.warn" },
  "users/suspend": { fn: (c) => restrict(c, "suspend"), perm: "users.suspend" },
  "users/restore": { fn: (c) => lift(c, "restore"), perm: "users.suspend" },
  "users/ban": { fn: (c) => restrict(c, "ban"), perm: "users.ban" },
  "users/unban": { fn: (c) => lift(c, "unban"), perm: "users.ban" },
  "roles/list": { fn: opRolesList, perm: "roles.manage" },
  "roles/set": { fn: opRolesSet, perm: "roles.manage" },
  "roles/remove": { fn: opRolesRemove, perm: "roles.manage" },
  "wallets/get": { fn: opWalletGet, perm: "wallets.view" },
  "wallets/transactions": { fn: opTransactions, perm: "wallets.view" },
  "wallets/adjust": { fn: opWalletAdjust, perm: "wallets.view" },
  // + wallets.promo / wallets.correct, checked inside
  "wallets/pending": { fn: opWalletPending, perm: "wallets.view" },
  "wallets/decide": { fn: opWalletDecide, perm: "wallets.approve" },
  // Creator revenue sharing: totals, per-live breakdowns, refunds and chargebacks (revenue-api.js)
  ...revenueOps({ fail, needId, needReason, confirmWord, rateWrite, audit, notice, WALLET_LIMITS }),
  "gifts/list": { fn: opGiftsList, perm: "gifts.manage" },
  "gifts/save": { fn: opGiftSave, perm: "gifts.manage" },
  "gifts/delete": { fn: opGiftDelete, perm: "gifts.manage" },
  "gifts/categories": { fn: opGiftCategories, perm: "gifts.manage" },
  "gifts/upload": { fn: opGiftUpload, perm: "gifts.manage", multipart: true },
  "live/list": { fn: opLiveList, perm: "live.view" },
  "live/get": { fn: opLiveGet, perm: "live.view" },
  "live/health": { fn: opLiveHealth, perm: "live.view" },
  "live/end": { fn: opLiveEnd, perm: "live.manage" },
  "live/restrict": { fn: (c) => restrict(c, "live"), perm: "live.manage" },
  "live/unrestrict": { fn: (c) => lift(c, "live"), perm: "live.manage" },
  "battles/list": { fn: opBattlesList, perm: "battles.view" },
  "battles/get": { fn: opBattleGet, perm: "battles.view" },
  "battles/reset": { fn: opBattlesReset, perm: "battles.view" },
  // the owner only, checked inside
  "reports/list": { fn: opReportsList, perm: "moderation.view" },
  "reports/get": { fn: opReportGet, perm: "moderation.view" },
  "reports/resolve": { fn: opReportResolve, perm: "moderation.act" },
  "content/remove": { fn: opContentRemove, perm: "moderation.act" },
  "cases/list": { fn: opCasesList, perm: "moderation.view" },
  "appeals/list": { fn: opAppealsList, perm: "appeals.manage" },
  "appeals/decide": { fn: opAppealDecideAndRestore, perm: "appeals.manage" },
  "announcements/list": { fn: opAnnList, perm: "notify.announce" },
  "announcements/save": { fn: opAnnSave, perm: "notify.announce" },
  "announcements/delete": { fn: opAnnDelete, perm: "notify.announce" },
  "notify/send": { fn: opNotifySend, perm: "notify.targeted" },
  "notify/push": { fn: opNotifyPush, perm: "notify.targeted" },
  "notify/list": { fn: opNotifyList, perm: "notify.targeted" },
  "notify/status": { fn: opNotifyStatus, perm: "notify.targeted" },
  analytics: { fn: opAnalytics, perm: "analytics.view" },
  "data/get": { fn: opDataGet, perm: "settings.manage" },
  "data/limit": { fn: opDataLimit, perm: "settings.manage" },
  // Who may go live (live-access.js)
  "liveaccess/get": { fn: (x) => opAccessGet(x, OWNER_UID), perm: "settings.manage" },
  "liveaccess/save": { fn: (x) => opAccessSave(x, OWNER_UID), perm: "settings.manage" },
  "liveaccess/person": { fn: (x) => opAccessPerson(x, OWNER_UID), perm: "settings.manage" },
  "settings/get": { fn: opSettingsGet, perm: "settings.manage" },
  "settings/save": { fn: opSettingsSave, perm: "settings.manage" },
  "audit/list": { fn: opAuditList, perm: "audit.view" }
};
var ADMIN_OPS = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [k, { perm: v.perm || null, session: v.session !== false }]));
async function handleAdmin(request, env, c, H) {
  const path = new URL(request.url).pathname;
  const op = path.slice("/legends/admin/".length);
  const spec = OPS[op];
  if (!spec) return H.json(c, 404, { error: "not_found" });
  let bearer;
  try {
    bearer = await H.serviceToken(env);
  } catch (e) {
    return H.json(c, 500, { error: "not_configured" });
  }
  const db = makeDb(env, c, H, bearer);
  const f = F(H);
  const svc = services(env, c, H);
  try {
    let body = {}, form = null;
    if (spec.multipart) {
      if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("multipart/form-data")) throw fail(400, "expected_multipart");
      if (Number(request.headers.get("Content-Length") || 0) > 9 * 1024 * 1024) throw fail(413, "too_large");
      form = await request.formData().catch(() => {
        throw fail(400, "bad_form");
      });
      body = { idToken: form.get("idToken"), session: form.get("session") };
    } else {
      const text = await request.text();
      if (text.length > MAX_JSON) throw fail(413, "too_large");
      try {
        body = JSON.parse(text || "{}");
      } catch {
        throw fail(400, "invalid_json");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "invalid_json");
    }
    const A = await authenticate(env, c, H, db, request, body, op, spec);
    const out = await spec.fn({ A, db, f, svc, body, form, env, c, H, request });
    H.pushNotices(env, c, H, request, db.notices);
    return H.json(c, 200, out);
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error("[legends/admin]", op, e.message, e.detail || "");
    return H.json(c, 500, { error: "server_error", message: e.fsStatus || e.message });
  }
}
var annCache = null;
async function activeAnnouncements(db, f) {
  if (annCache && Date.now() - annCache.at < 6e4) return annCache.rows;
  const rows = await db.query({ from: "announcements", where: f.eq("active", true), limit: 30 }).catch(() => []);
  annCache = { at: Date.now(), rows: rows.filter((a) => annLive(a)).sort(byDesc("createdAt")).slice(0, 5).map((a) => ({ id: a._id, title: a.title, body: a.body || "", level: a.level || "info", link: a.link || null })) };
  return annCache.rows;
}
async function recordActivity(db, uid, u) {
  const t = Date.now(), day = utcDay(t), month = monthOf2(t);
  if (u && num2(u.lastActiveDay) === day) return false;
  const once = async (marker, counter, extra = {}) => {
    try {
      await db.commit([db.set(marker, { uid, at: new Date(t) }, { mustNotExist: true }), db.set(counter, extra, { merge: true, inc: { count: 1 } })]);
      return true;
    } catch (e) {
      if (e.fsStatus === "ALREADY_EXISTS" || e.status === 409) return false;
      throw e;
    }
  };
  await once(`activityDays/${day}/users/${uid}`, `activityDays/${day}`, { day });
  await once(`activityMonths/${month}/users/${uid}`, `activityMonths/${month}`, { month });
  if (u) await db.commit([db.set(`users/${uid}`, { lastActiveDay: day }, { merge: true, serverTime: ["lastActiveAt"] })]);
  return true;
}
async function handlePing(request, env, c, H, db, f) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthenticated" });
  const uid = claims.sub;
  memRate(uid, "ping");
  const m = await db.getMany([`users/${uid}`, `adminRoles/${uid}`, "siteSettings/liveAccess"]);
  const u = m.get(`users/${uid}`), rec = roleOf(uid, m.get(`adminRoles/${uid}`));
  const [counted, announcements] = await Promise.all([recordActivity(db, uid, u).catch(() => false), activeAnnouncements(db, f)]);
  await earlyPlace(db, uid, u, m.get("siteSettings/liveAccess")).catch((e) => console.warn("[live-access] place", e.message));
  if (body.live && u) {
    const room = await db.get(`liveRooms/${uid}`).catch(() => null);
    const started = num2(room?.startedAt);
    if (liveOn(room) && started && Date.now() - started < 15 * 6e4) {
      const day = utcDay(), month = monthOf2();
      try {
        await db.commit([
          db.set(`liveSessions/${uid}_${started}`, { host: uid, startedAt: new Date(started), title: str(room.title, 120), category: room.category || "" }, { mustNotExist: true }),
          db.set(`activityDays/${day}`, { day }, { merge: true, inc: { lives: 1 } }),
          db.set(`activityMonths/${month}`, { month }, { merge: true, inc: { lives: 1 } })
        ]);
      } catch {
      }
    }
  }
  return H.json(c, 200, {
    ok: true,
    counted,
    announcements,
    admin: rec ? { role: rec.role, label: ROLES[rec.role].label, permissions: permissionsFor(rec) } : null
  });
}
async function handleAccountStatus(request, env, c, H, db, f) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthenticated" });
  const uid = claims.sub;
  memRate(uid, "ping");
  const u = await db.get(`users/${uid}`);
  const r = restrictionOf(u);
  const ids = [u?.moderation?.caseId, u?.moderation?.liveCaseId].filter((x) => x && ID.test(x));
  const cases = await db.getMany(ids.map((x) => `moderationCases/${x}`));
  const caseOf = (id) => {
    const x = id && cases.get(`moderationCases/${id}`);
    return x ? { id, type: x.type, reason: x.reason, message: x.message || "", at: x.at || null } : null;
  };
  const appeals = await db.query({ from: "appeals", where: f.eq("uid", uid), limit: 20 }).catch(() => []);
  const latest = appeals.sort(byDesc("createdAt"))[0] || null;
  return H.json(c, 200, {
    account: r.account ? { ...r.account, case: caseOf(u.moderation.caseId) } : null,
    live: r.live ? { ...r.live, case: caseOf(u.moderation.liveCaseId) } : null,
    appeal: latest ? { id: latest._id, status: latest.status, type: latest.type, response: latest.response || "", createdAt: latest.createdAt || null, caseId: latest.caseId || null } : null
  });
}
async function handleAppeal(request, env, c, H, db) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthenticated" });
  const uid = claims.sub;
  memRate(uid, "appeal");
  const message2 = str(body.message, 1e3);
  if (message2.length < 10) return H.json(c, 400, { error: "message_too_short" });
  const u = await db.get(`users/${uid}`);
  const r = restrictionOf(u);
  const type = body.type === "live" ? "live" : "account";
  const caseId = type === "live" ? u?.moderation?.liveCaseId : u?.moderation?.caseId;
  if ((type === "live" ? !r.live : !r.account) || !caseId || !ID.test(caseId)) return H.json(c, 409, { error: "nothing_to_appeal" });
  const cs = await db.get(`moderationCases/${caseId}`);
  try {
    await db.commit([db.set(`appeals/${uid}_${caseId}`, {
      uid,
      caseId,
      type: type === "live" ? "live" : r.account.status === "banned" ? "ban" : "suspension",
      message: message2,
      status: "open",
      name: u.displayName || "",
      username: handleOf(u),
      caseReason: cs?.reason || ""
    }, { mustNotExist: true, serverTime: ["createdAt"] })]);
  } catch (e) {
    if (e.fsStatus === "ALREADY_EXISTS" || e.status === 409) return H.json(c, 409, { error: "already_appealed" });
    throw e;
  }
  return H.json(c, 200, { ok: true, id: `${uid}_${caseId}` });
}
async function handleSeen(request, env, c, H, db) {
  const body = await request.json().catch(() => ({}));
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthenticated" });
  memRate(claims.sub, "ping");
  const id = String(body.id || "");
  if (!ID.test(id)) return H.json(c, 400, { error: "bad_request" });
  const a = await db.get(`announcements/${id}`);
  if (!a) return H.json(c, 404, { error: "not_found" });
  try {
    await db.commit([db.set(`announcements/${id}/seen/${claims.sub}`, { at: /* @__PURE__ */ new Date() }, { mustNotExist: true }), db.set(`announcements/${id}`, {}, { mask: [], inc: { seenCount: 1 } })]);
  } catch (e) {
    if (!(e.fsStatus === "ALREADY_EXISTS" || e.status === 409)) throw e;
  }
  return H.json(c, 200, { ok: true });
}
async function handleEarnings(request, env, c, H, db, f) {
  const body = await request.json().catch(() => null) || {};
  const claims = await H.verify(env, c, body.idToken);
  if (!claims) return H.json(c, 401, { error: "unauthenticated" });
  memRate(claims.sub, "read");
  return H.json(c, 200, await myEarnings({ db, f, uid: claims.sub, body, fail }));
}
async function handleMemberEndpoints(request, env, c, H) {
  const path = new URL(request.url).pathname;
  const fn = { "/legends/ping": handlePing, "/legends/account/status": handleAccountStatus, "/legends/appeal": handleAppeal, "/legends/announcement/seen": handleSeen, "/legends/earnings": handleEarnings }[path];
  if (!fn) return null;
  let bearer;
  try {
    bearer = await H.serviceToken(env);
  } catch {
    return H.json(c, 500, { error: "not_configured" });
  }
  try {
    return await fn(request, env, c, H, makeDb(env, c, H, bearer), F(H));
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error("[legends/member]", path, e.message);
    return H.json(c, 500, { error: "server_error" });
  }
}

// legends/worker/cloud-usage.js
var FREE_GB = 1e3;
var USD_PER_GB = 0.05;
var EVERY = 5 * 6e4;
var LONGEST = 10 * 6e4;
var AGAIN = 6e4;
var ROOMS = 35;
var CFG2 = "siteSettings/liveVideo";
var usageDoc = (month) => `cloudUsage/${month}`;
var MAX_LIMIT_GB = 1e5;
function capWrites(db, cfg, gb, month, now, limit = num2(cfg?.limitGB)) {
  const reached = limit > 0 && gb >= limit, is = cfg?.capped?.month === month;
  if (reached && !is) return [db.set(CFG2, { capped: { month, at: now } }, { merge: true })];
  if (!reached && cfg?.capped) return [db.set(CFG2, { capped: null }, { merge: true })];
  return [];
}
async function countUsage(env, c, H, now = Date.now()) {
  if (!cloudVideoReady(env)) return null;
  const db = makeDb(env, c, H, await H.serviceToken(env)), svc = services(env, c, H), month = monthOf(now);
  const rooms = (await liveRoomsNow(db, F(H))).filter((r) => !r.stale).sort((a, b) => num2(b.viewers) - num2(a.viewers));
  const looked = await pool(rooms.slice(0, ROOMS), 6, async (r) => {
    const peers = new Map(Object.entries(await svc.rtdb(`legendsMesh/${r._id}/peers`).catch(() => null) || {}));
    return { host: r._id, on: [...peers.values()].some(sendsCloud), bits: cloudBitrate(peers, (u) => u === r._id || !!r.seats?.[u]) };
  });
  const mean = looked.reduce((n, x) => n + x.bits, 0) / (looked.length || 1);
  const lives = [...looked, ...rooms.slice(ROOMS).map((r) => ({ host: r._id, on: true, bits: mean }))].filter((x) => x.on);
  return db.tx([usageDoc(month), CFG2], (D) => {
    const was = D(usageDoc(month)), cfg = D(CFG2);
    const since = was?.at ? now - num2(was.at) : EVERY;
    if (since < AGAIN) return { writes: [], result: was };
    const sec = Math.min(since, LONGEST) / 1e3, hosts = { ...was?.hosts || {} };
    let gb = num2(was?.gb);
    for (const x of lives) {
      const add = x.bits * sec / 8e9, h = hosts[x.host];
      hosts[x.host] = { gb: num2(h?.gb) + add, sec: num2(h?.sec) + sec };
      gb += add;
    }
    const next = { gb, hosts, now: { lives: lives.length, gbHour: lives.reduce((n, x) => n + x.bits, 0) * 3600 / 8e9 }, at: now };
    return { writes: [db.set(usageDoc(month), next), ...capWrites(db, cfg, gb, month, now)], result: next };
  });
}
var cost = (gb) => Math.max(0, gb - FREE_GB) * USD_PER_GB;
async function opDataGet({ db, env }) {
  const t = Date.now(), d = new Date(t), month = monthOf(t), before = monthOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const m = await db.getMany([usageDoc(month), usageDoc(before), CFG2]), u = m.get(usageDoc(month)), cfg = m.get(CFG2), last = m.get(usageDoc(before));
  const hosts = Object.entries(u?.hosts || {}).map(([uid, h]) => ({ uid, gb: num2(h.gb), sec: num2(h.sec) })).sort((a, b) => b.gb - a.gb).slice(0, 100);
  const names = await namesFor(db, hosts.map((h) => h.uid)), gb = num2(u?.gb);
  return {
    month,
    gb,
    cost: cost(gb),
    freeGB: FREE_GB,
    usdPerGB: USD_PER_GB,
    limitGB: num2(cfg?.limitGB),
    capped: cfg?.capped?.month === month,
    on: cloudVideoReady(env) && ["on", "test"].includes(cfg?.mode),
    at: u?.at || null,
    now: u && t - num2(u.at) < 2 * LONGEST ? u.now : null,
    last: last ? { month: before, gb: num2(last.gb), cost: cost(num2(last.gb)) } : null,
    hosts: hosts.map((h) => ({ ...h, name: names[h.uid]?.name || "", username: names[h.uid]?.username || "", avatar: names[h.uid]?.avatar || "" }))
  };
}
async function opDataLimit({ A, db, body }) {
  if (String(body.confirm || "").trim().toUpperCase() !== "SAVE") throw fail(400, "confirmation_required", { expected: "SAVE" });
  const limitGB = Number(body.limitGB);
  if (!Number.isInteger(limitGB) || limitGB < 0 || limitGB > MAX_LIMIT_GB) throw fail(400, "bad_request", { field: "limitGB" });
  const now = Date.now(), month = monthOf(now);
  return db.tx([usageDoc(month), CFG2], (D) => {
    const cfg = D(CFG2), cap = capWrites(db, cfg, num2(D(usageDoc(month))?.gb), month, now, limitGB);
    return { writes: [
      db.set(CFG2, { limitGB, updatedBy: A.uid }, { merge: true, serverTime: ["updatedAt"] }),
      ...cap,
      audit(db, A, "settings_dataLimit", { targetType: "settings", targetId: "dataLimit", before: { limitGB: num2(cfg?.limitGB) }, after: { limitGB } })
    ], result: { ok: true } };
  });
}

// legends/worker/media-api.js
var KIND_FOLDER = { replay: "replays", clip: "clips" };
var MEDIA_TYPES = { "video/webm": "webm", "video/mp4": "mp4" };
var PART_SIZE = 8 * 1024 * 1024;
var MAX_PART = 16 * 1024 * 1024;
var LINK_TTL = 2 * 3600;
var PUBLIC_YES_MS = 5e3;
var PUBLIC_NO_MS = 3e3;
var ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
var MEDIA_KEY_RE = /^legends\/(replays|clips)\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,160})\.(webm|mp4)$/;
var isProtectedMediaKey = (key) => key.startsWith("legends/replays/") || key.startsWith("legends/clips/");
var parseMediaKey = (key) => {
  const m = MEDIA_KEY_RE.exec(key);
  return m ? { folder: m[1], uid: m[2], id: m[3], ext: m[4] } : null;
};
var partSizeOf = (env, h) => h.isEmu(env) && Number(env.MEDIA_PART_SIZE) > 0 ? Number(env.MEDIA_PART_SIZE) : PART_SIZE;
var signing = null;
async function signingKey(env, h) {
  const source = h.isEmu(env) ? "emulator-only-test-secret" : env.MEDIA_URL_SECRET ? `secret:${env.MEDIA_URL_SECRET}` : env.WAVE_SA_PRIVATE_KEY ? `derived:${env.WAVE_SA_PRIVATE_KEY}` : null;
  if (!source) return null;
  if (signing?.source === source) return signing.key;
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`legends-media-link-v1
${source}`));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  signing = { source, key };
  return key;
}
var b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));
var linkInput = (key, exp) => new TextEncoder().encode(`${key}
${exp}`);
async function signLink(env, h, key, exp) {
  const k = await signingKey(env, h);
  return k ? b64u(await crypto.subtle.sign("HMAC", k, linkInput(key, exp))) : null;
}
async function linkValid(env, h, key, exp, sig) {
  if (!sig || !/^[A-Za-z0-9_-]{20,100}$/.test(sig) || !(exp > Date.now() / 1e3) || exp > Date.now() / 1e3 + LINK_TTL + 60) return false;
  const k = await signingKey(env, h);
  if (!k) return false;
  try {
    return await crypto.subtle.verify("HMAC", k, fromB64u(sig), linkInput(key, exp));
  } catch {
    return false;
  }
}
var publicCache = /* @__PURE__ */ new Map();
async function isPublicNow(env, c, h, key) {
  const p = parseMediaKey(key);
  if (!p) return false;
  const hit = publicCache.get(key);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = false;
  try {
    const r = await fetch(`${h.apiBase(env)}${h.dbRoot(env, c)}/videos/${p.id}`);
    if (r.ok) {
      const d = h.decFields((await r.json()).fields);
      ok = d.status === "published" && d.visibility === "public" && d.creatorId === p.uid && d.r2Key === key;
    }
  } catch (e) {
    console.warn("[legends/media] public check", e.message);
  }
  if (publicCache.size > 2e3) publicCache.clear();
  publicCache.set(key, { ok, until: Date.now() + (ok ? PUBLIC_YES_MS : PUBLIC_NO_MS) });
  return ok;
}
async function checkMediaAccess(request, env, key, c, h) {
  if (!parseMediaKey(key)) return h.json(c, 404, { error: "not_found" });
  const q = new URL(request.url).searchParams;
  if (await linkValid(env, h, key, Number(q.get("exp")), q.get("sig"))) return null;
  if (await isPublicNow(env, c, h, key)) return null;
  return h.json(c, 403, { error: "private", message: "This video is private." });
}
var r2Error = (c, h, e) => h.json(c, 400, { error: "upload_failed", message: String(e?.message || e).slice(0, 200) });
async function ownKey(env, c, h, key, idToken) {
  const claims = await h.verify(env, c, idToken);
  if (!claims) return { err: h.json(c, 401, { error: "unauthorized" }) };
  const p = typeof key === "string" ? parseMediaKey(key) : null;
  if (!p || p.uid !== claims.sub) return { err: h.json(c, 403, { error: "forbidden", message: "You can only upload your own videos." }) };
  return { claims, p };
}
var validUploadId = (id) => typeof id === "string" && id.length > 0 && id.length <= 1024 && !/[\s\u0000-\u001f]/.test(id);
async function start(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const claims = await h.verify(env, c, b.idToken);
  if (!claims) return h.json(c, 401, { error: "unauthorized" });
  const folder = KIND_FOLDER[b.kind];
  const type = String(b.mime || "").split(";")[0].trim().toLowerCase();
  if (!folder || !ID_RE.test(b.id || "") || !MEDIA_TYPES[type]) return h.json(c, 400, { error: "bad_request" });
  const key = `legends/${folder}/${claims.sub}/${b.id}.${MEDIA_TYPES[type]}`;
  try {
    const up = await env.BUCKET.createMultipartUpload(key, {
      httpMetadata: { contentType: type },
      customMetadata: { uploaderUid: claims.sub, app: "legends", kind: b.kind }
    });
    return h.json(c, 200, { key, uploadId: up.uploadId, partSize: partSizeOf(env, h) });
  } catch (e) {
    return r2Error(c, h, e);
  }
}
async function part(request, env, c, h) {
  const q = new URL(request.url).searchParams;
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { err } = await ownKey(env, c, h, q.get("key"), token);
  if (err) return err;
  const n = Number(q.get("part")), uploadId = q.get("uploadId");
  if (!Number.isInteger(n) || n < 1 || n > 1e4 || !validUploadId(uploadId)) return h.json(c, 400, { error: "bad_request" });
  if (Number(request.headers.get("Content-Length") || 0) > MAX_PART) return h.json(c, 413, { error: "too_large" });
  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > MAX_PART) return h.json(c, body.byteLength ? 413 : 400, { error: body.byteLength ? "too_large" : "empty_part" });
  try {
    const r = await env.BUCKET.resumeMultipartUpload(q.get("key"), uploadId).uploadPart(n, body);
    return h.json(c, 200, { partNumber: r.partNumber, etag: r.etag });
  } catch (e) {
    return r2Error(c, h, e);
  }
}
async function complete(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const { err } = await ownKey(env, c, h, b.key, b.idToken);
  if (err) return err;
  const parts = Array.isArray(b.parts) ? b.parts : [];
  const okParts = parts.length >= 1 && parts.length <= 1e4 && parts.every((p) => p && Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= 1e4 && typeof p.etag === "string" && p.etag.length <= 200);
  if (!validUploadId(b.uploadId) || !okParts) return h.json(c, 400, { error: "bad_request" });
  try {
    const obj = await env.BUCKET.resumeMultipartUpload(b.key, b.uploadId).complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })).sort((x, y) => x.partNumber - y.partNumber));
    return h.json(c, 200, { ok: true, key: b.key, size: obj?.size ?? null });
  } catch (e) {
    return r2Error(c, h, e);
  }
}
async function abort(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const { err } = await ownKey(env, c, h, b.key, b.idToken);
  if (err) return err;
  if (!validUploadId(b.uploadId)) return h.json(c, 400, { error: "bad_request" });
  try {
    await env.BUCKET.resumeMultipartUpload(b.key, b.uploadId).abort();
  } catch (e) {
    console.warn("[legends/media] abort", e.message);
  }
  return h.json(c, 200, { ok: true });
}
async function readVideo(env, c, h, id, idToken) {
  try {
    return await h.getAsUser(env, c, `videos/${id}`, idToken);
  } catch (e) {
    if (e.status === 403) return "denied";
    throw e;
  }
}
async function link(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  if (!await h.verify(env, c, b.idToken)) return h.json(c, 401, { error: "unauthorized" });
  if (!ID_RE.test(b.id || "")) return h.json(c, 400, { error: "bad_request" });
  const v = await readVideo(env, c, h, b.id, b.idToken);
  if (v === "denied") return h.json(c, 403, { error: "private", message: "This video is private." });
  const p = v && typeof v.r2Key === "string" ? parseMediaKey(v.r2Key) : null;
  if (!p || p.id !== b.id || p.uid !== v.creatorId) return h.json(c, 404, { error: "not_found" });
  const exp = Math.floor(Date.now() / 1e3) + LINK_TTL;
  const sig = await signLink(env, h, v.r2Key, exp);
  if (!sig) return h.json(c, 503, { error: "signing_unavailable", message: "Private videos need MEDIA_URL_SECRET or WAVE_SA_PRIVATE_KEY on the Worker." });
  return h.json(c, 200, { url: `${new URL(request.url).origin}/${v.r2Key}?exp=${exp}&sig=${sig}`, exp });
}
async function remove(request, env, c, h) {
  const b = await request.json().catch(() => ({}));
  const claims = await h.verify(env, c, b.idToken);
  if (!claims) return h.json(c, 401, { error: "unauthorized" });
  if (!ID_RE.test(b.id || "")) return h.json(c, 400, { error: "bad_request" });
  const v = await readVideo(env, c, h, b.id, b.idToken);
  if (v === "denied") return h.json(c, 403, { error: "forbidden" });
  if (!v) return h.json(c, 404, { error: "not_found" });
  const uid = claims.sub;
  const mayDelete = v.creatorId === uid || v.kind === "clip" && v.clip?.hostId === uid;
  if (!mayDelete) return h.json(c, 403, { error: "forbidden", message: "Only the creator (or, for a clip, the host of the live) can delete this." });
  const p = typeof v.r2Key === "string" ? parseMediaKey(v.r2Key) : null;
  if (p && p.uid === v.creatorId && p.id === b.id) {
    if (v.replay?.upload?.id) {
      try {
        await env.BUCKET.resumeMultipartUpload(v.r2Key, v.replay.upload.id).abort();
      } catch {
      }
    }
    await env.BUCKET.delete(v.r2Key);
    publicCache.delete(v.r2Key);
  }
  try {
    await h.fs(env, c, "DELETE", `${h.dbRoot(env, c)}/videos/${b.id}`, null, b.idToken);
  } catch (e) {
    return h.json(c, e.status === 403 ? 403 : 502, { error: "delete_failed", message: "The video file was removed but its post could not be deleted." });
  }
  return h.json(c, 200, { ok: true });
}
var ROUTES = { start, part, complete, abort, url: link, delete: remove };
async function handleMedia(request, env, c, h) {
  const m = /^\/legends\/media\/([a-z]+)$/.exec(new URL(request.url).pathname);
  if (!m) return null;
  const route = ROUTES[m[1]];
  if (!route) return h.json(c, 404, { error: "not_found" });
  if (!env.BUCKET) return h.json(c, 503, { error: "not_configured", message: "R2 bucket binding BUCKET is missing on the Worker." });
  return route(request, env, c, h);
}

// legends/worker/live-mod-api.js
var MAX_JSON2 = 16 * 1024;
var ACTION_ID = /^[A-Za-z0-9_-]{8,40}$/;
var DOC_ID = /^[A-Za-z0-9_-]{1,160}$/;
var at = (field, uid) => `${field}.\`${uid}\``;
var reasonOf = (body) => str(body.reason, MAX_REASON);
var nameOf = (u) => str(u?.displayName || u?.username || u?.usernameLower || "A Legend", 60);
var handleOf2 = (u) => str(u?.username || u?.usernameLower || "", 40);
var picOf = (v) => {
  const s = String(v || "");
  return s.length <= 1e3 ? s : "";
};
var roomPath = (host) => `liveRooms/${host}`;
var teamPath = (host) => `liveTeams/${host}`;
var modPath = (host, uid) => `liveTeams/${host}/mods/${uid}`;
var logPath = (host, id) => `liveTeams/${host}/log/${id}`;
var msgPath = (host, id) => `liveRooms/${host}/liveMessages/${id}`;
var askPath = (host, uid) => `liveRooms/${host}/invites/${uid}`;
var livePath = (host, live, rest) => `liveTeams/${host}/lives/${live}/${rest}`;
function check(D, uid, body, { perm = null, hostOnly = false, emergency = false, needsLive = true }) {
  const host = body.host, isHost = uid === host;
  if (hostOnly && !isHost) throw fail(403, "host_only");
  const u = D(`users/${uid}`);
  if (restrictionOf(u).blocked) throw fail(403, "account_restricted");
  const room = D(roomPath(host));
  const live = liveOn(room) && room.engine === "livekit" ? liveKeyOf2(room) : null;
  if (needsLive && (!live || live !== body.live)) throw fail(409, "not_live");
  const rec = isHost ? null : D(modPath(host, uid));
  if (!isHost && (!modActive(rec, live) || D(`waveBlocks/${host}_${uid}`))) throw fail(403, "not_a_moderator");
  if (emergency && rec?.emergency !== true) throw fail(403, "emergency_only");
  if (perm && !isHost && rec.perms?.[perm] !== true) throw fail(403, "forbidden", { perm });
  return { host, uid, isHost, rec, room, live, me: { uid, name: nameOf(u), username: handleOf2(u), role: isHost ? "host" : rec.role }, avatar: picOf(u?.avatar) };
}
async function act({ db, uid, body }, spec, fn) {
  const host = needUid(body.host);
  if (!ACTION_ID.test(String(body.id || ""))) throw fail(400, "bad_request", { field: "id" });
  const id = String(body.id), log = logPath(host, id), again = { ok: true, duplicate: true };
  const base = [roomPath(host), `users/${uid}`, log, ...uid === host ? [] : [modPath(host, uid), `waveBlocks/${host}_${uid}`]];
  const isDone = (entry) => {
    if (entry && entry.by?.uid !== uid) throw fail(409, "conflict");
    return !!entry;
  };
  for (let attempt = 0; ; attempt++) {
    db.notices.length = 0;
    try {
      let pre = null;
      if (spec.pre) {
        const m = await db.getMany(base);
        if (isDone(m.get(log))) return again;
        pre = await spec.pre({ ...check((p) => m.get(p) ?? null, uid, body, spec), db });
      }
      const paths = /* @__PURE__ */ new Set([...base, ...spec.paths || [], ...pre?.paths || []]);
      return await db.tx([...paths], async (read) => {
        const D = (p) => {
          if (!paths.has(p)) throw new Error(`not in the transaction: ${p}`);
          return read(p);
        };
        if (isDone(D(log))) return { writes: [], result: again };
        const ctx = { ...check(D, uid, body, spec), D, db, pre, id, now: Date.now(), again: body.again === true };
        const out = await fn(ctx);
        return { writes: out.writes.flat().filter(Boolean), result: { ok: true, ...out.result || {} } };
      });
    } catch (e) {
      const twice = e.extra?.detail === "ALREADY_EXISTS";
      if (twice && spec.message) return again;
      if ((e.retry || twice) && attempt < 3) continue;
      if (e.code === "busy" && attempt < 3) {
        await new Promise((r) => setTimeout(r, 60 + Math.random() * 240));
        continue;
      }
      throw e;
    }
  }
}
var changedMeanwhile = () => Object.assign(fail(409, "conflict"), { retry: true });
var statePath = (host, live, t) => livePath(host, live, `viewers/${t}`);
var personPaths = (body, t) => {
  if (!Number.isSafeInteger(body.live) || body.live <= 0) throw fail(409, "not_live");
  return [`users/${t}`, modPath(body.host, t), statePath(body.host, body.live, t)];
};
function target(ctx, t) {
  const { D, host, live, uid } = ctx;
  if (t === host) throw fail(403, "target_is_host");
  if (t === uid) throw fail(400, "cannot_target_yourself");
  if (modActive(D(modPath(host, t)), live)) throw fail(403, "target_is_moderator");
  const u = D(`users/${t}`);
  if (!u) throw fail(404, "user_not_found");
  const s = D(statePath(host, live, t));
  return {
    who: { uid: t, name: nameOf(u), username: handleOf2(u) },
    avatar: picOf(u.avatar),
    st: { warnings: num2(s?.warnings), problems: num2(s?.problems), deleted: num2(s?.deleted), mute: s?.mute || null, block: s?.block || null, last: s?.last || null }
  };
}
function notJustHandled(ctx, T) {
  const l = T.st.last;
  if (l && l.by?.uid !== ctx.uid && ctx.now - num2(l.at) < JUST_HANDLED_MS && !ctx.again) {
    throw fail(409, "just_handled", { action: l.action, by: str(l.by?.name, 60), detail: l.detail || null });
  }
}
function saveState(ctx, T, action, patch = {}, { problem = 0, reason = "", detail = null } = {}) {
  const problems = Math.max(0, T.st.problems + problem);
  const st = { ...T.st, ...patch, problems, ...action ? { last: { action, by: { uid: ctx.uid, name: ctx.me.name }, at: ctx.now, reason, detail } } : {} };
  const alert = livePath(ctx.host, ctx.live, `alerts/${T.who.uid}`);
  return [
    ctx.db.set(statePath(ctx.host, ctx.live, T.who.uid), { ...T.who, avatar: T.avatar, ...st, atMs: ctx.now }),
    // The third problem from one person in a live, and every one after it, alerts the host and the moderators.
    problem > 0 && problems >= REPEAT_AT && ctx.db.set(alert, { who: T.who, avatar: T.avatar, problems, warnings: st.warnings, last: action, by: st.last.by, reason, atMs: ctx.now }),
    problem < 0 && problems < REPEAT_AT && T.st.problems >= REPEAT_AT && ctx.db.del(alert)
  ];
}
var tell = (ctx, T, kind, more = {}) => ctx.db.set(livePath(ctx.host, ctx.live, `notices/${T.who.uid}`), { id: ctx.id, kind, reason: "", level: 0, until: 0, ...more, atMs: ctx.now });
var history = (ctx, action, { who: who2 = null, reason = "", detail = {}, reversible = false } = {}) => ctx.db.set(logPath(ctx.host, ctx.id), {
  action,
  live: ctx.live,
  by: ctx.me,
  target: who2,
  reason,
  detail,
  reversible,
  reversed: null,
  atMs: ctx.now
}, { mustNotExist: true, serverTime: ["at"] });
var markReversed = (ctx, id) => ctx.db.set(logPath(ctx.host, id), { reversed: { by: ctx.me, atMs: ctx.now } }, { merge: true, mustExist: true });
var teamLine = (ctx, kind, text, more = {}, id = autoId()) => ctx.live && ctx.db.set(livePath(ctx.host, ctx.live, `chat/${id}`), {
  kind,
  text: str(text, 700),
  from: { ...ctx.me, avatar: ctx.avatar },
  who: null,
  ...more,
  atMs: ctx.now
}, { mustNotExist: true });
var because = (reason) => reason ? ` (${reason})` : "";
var roomWrite = (ctx, data, mask) => ctx.db.set(roomPath(ctx.host), data, { mask, mustExist: true });
var publicLine = (ctx, text) => ctx.db.set(msgPath(ctx.host, autoId()), { type: "system", userId: ctx.host, text }, { serverTime: ["createdAt"] });
var unpinIf = (ctx, gone) => ctx.room.pinned && gone(ctx.room.pinned) && roomWrite(ctx, { pinned: null }, ["pinned"]);
var needRole = (v) => {
  if (!Object.hasOwn(MOD_ROLES, String(v))) throw fail(400, "bad_request", { field: "role" });
  return v;
};
async function teamNow({ db, host }) {
  const doc = await db.get(teamPath(host));
  const ids = (await db.query({ from: "mods", parent: teamPath(host), limit: 200 })).map((m) => m._id);
  return { ids, gone: (doc?.uids || []).filter((u) => !ids.includes(u)), paths: [teamPath(host), ...ids.map((u) => modPath(host, u))] };
}
function teamIn(ctx) {
  const { D, host, live, pre } = ctx;
  if ((D(teamPath(host))?.uids || []).some((u) => !pre.ids.includes(u) && !pre.gone.includes(u))) throw changedMeanwhile();
  const recs = pre.ids.map((u) => D(modPath(host, u))).filter(Boolean);
  return { active: recs.filter((m) => modActive(m, live)), old: recs.filter((m) => !modActive(m, live)) };
}
var saveTeam = (ctx, active, more = {}) => ctx.db.set(teamPath(ctx.host), {
  uids: active.map((m) => m._id),
  emergency: active.filter((m) => m.emergency === true).map((m) => m._id),
  atMs: ctx.now,
  ...more
}, { merge: true });
var whoIs = (rec) => ({ uid: rec._id, name: str(rec.name, 60), username: str(rec.username, 40) });
async function opTeamAdd(c) {
  const { body } = c, t = needUid(body.uid), host = needUid(body.host);
  const role = needRole(body.role ?? "mod"), perms = permsOf(body.perms), saved = body.saved === true;
  return act(c, {
    hostOnly: true,
    needsLive: !saved,
    pre: teamNow,
    paths: [`users/${t}`, modPath(host, t), `waveBlocks/${host}_${t}`, `waveBlocks/${t}_${host}`]
  }, (ctx) => {
    const { D, db, live, room } = ctx, u = D(`users/${t}`);
    if (t === host) throw fail(403, "target_is_host");
    if (!u) throw fail(404, "user_not_found");
    if (restrictionOf(u).blocked) throw fail(409, "target_restricted");
    if (D(`waveBlocks/${host}_${t}`) || D(`waveBlocks/${t}_${host}`)) throw fail(409, "account_blocked");
    if (live && isBlocked(room, t)) throw fail(409, "target_blocked");
    const { active, old } = teamIn(ctx);
    if (active.some((m) => m._id === t)) throw fail(409, "already_moderator");
    if (active.length >= MAX_MODS) throw fail(409, "team_full", { max: MAX_MODS });
    const who2 = { uid: t, name: nameOf(u), username: handleOf2(u) };
    db.notices.push({ to: t, type: "live_mod", by: { displayName: ctx.me.name, username: ctx.me.username, avatar: ctx.avatar }, n: { fromUid: host, hostUid: host, lead: role === "lead", saved } });
    const data = { mods: { [t]: role } }, mask = [at("mods", t)];
    if (live && mutedUntil(room, t, ctx.now)) {
      data.mutedUids = (room.mutedUids || []).filter((x) => x !== t);
      mask.push("mutedUids", at("mutes", t));
    }
    return { writes: [
      old.filter((m) => m._id !== t).map((m) => db.del(modPath(host, m._id))),
      db.set(modPath(host, t), { ...who2, avatar: picOf(u.avatar), role, perms, emergency: false, saved, live: saved ? null : live, channel: D(teamPath(host))?.channel !== false, addedAt: ctx.now }),
      saveTeam(ctx, [...active, { _id: t }]),
      live && roomWrite(ctx, data, mask),
      history(ctx, "mod_add", { who: who2, detail: { role, saved, gave: grantedPerms(perms).map((p) => p.key) } }),
      teamLine(ctx, "event", `${who2.name} joined the team as ${MOD_ROLES[role].label.toLowerCase()}.`, { who: who2 }),
      db.set(`notifications/${t}/items/${autoId()}`, { type: "live_mod", fromUid: host, fromName: ctx.me.name, fromAvatar: ctx.avatar, read: false, hostUid: host, lead: role === "lead", saved }, { serverTime: ["ts"] })
    ] };
  });
}
async function opTeamUpdate(c) {
  const { body } = c, t = needUid(body.uid), path = modPath(needUid(body.host), t);
  return act(c, { hostOnly: true, needsLive: false, paths: [path] }, (ctx) => {
    const { live } = ctx, rec = ctx.D(path);
    if (!modActive(rec, live)) throw fail(409, "not_a_moderator_now");
    const role = body.role === void 0 ? rec.role : needRole(body.role), before = permsOf(rec.perms);
    const perms = body.perms === void 0 ? before : permsOf(body.perms), wasSaved = rec.saved === true;
    const saved = body.saved === void 0 ? wasSaved : body.saved === true;
    if (!saved && !live) throw fail(409, "not_live");
    const gave = Object.keys(perms).filter((k) => perms[k] && !before[k]), took = Object.keys(perms).filter((k) => !perms[k] && before[k]);
    if (role === rec.role && saved === wasSaved && !gave.length && !took.length) return { writes: [], result: { unchanged: true } };
    return { writes: [
      ctx.db.set(path, { role, perms, saved, live: saved ? null : live }, { merge: true, mustExist: true }),
      live && roomWrite(ctx, { mods: { [t]: role } }, [at("mods", t)]),
      history(ctx, "mod_update", { who: whoIs(rec), detail: { gave, took, ...role === rec.role ? {} : { role }, ...saved === wasSaved ? {} : { saved } } })
    ] };
  });
}
async function opTeamRemove(c) {
  const t = needUid(c.body.uid), path = modPath(needUid(c.body.host), t), self = t === c.uid;
  return act(c, { hostOnly: !self, needsLive: false, paths: [path], pre: teamNow }, (ctx) => {
    const rec = ctx.D(path);
    if (!rec) throw fail(409, "not_a_moderator_now");
    const who2 = whoIs(rec);
    return { writes: [
      ctx.db.del(path),
      saveTeam(ctx, teamIn(ctx).active.filter((m) => m._id !== t)),
      ctx.room && roomWrite(ctx, {}, [at("mods", t)]),
      history(ctx, self ? "mod_leave" : "mod_remove", { who: who2 }),
      teamLine(ctx, "event", self ? `${who2.name} stepped down as a moderator.` : `${who2.name} is no longer a moderator.`, { who: who2 })
    ] };
  });
}
async function opTeamEmergency(c) {
  const t = needUid(c.body.uid), on = c.body.on === true, path = modPath(needUid(c.body.host), t);
  return act(c, { hostOnly: true, needsLive: false, paths: [path], pre: teamNow }, (ctx) => {
    const rec = ctx.D(path), { active } = teamIn(ctx);
    if (!modActive(rec, ctx.live)) throw fail(409, "not_a_moderator_now");
    if (rec.emergency === true === on) return { writes: [], result: { unchanged: true } };
    if (on && active.filter((m) => m.emergency === true).length >= MAX_EMERGENCY) throw fail(409, "emergency_full", { max: MAX_EMERGENCY });
    return { writes: [
      ctx.db.set(path, { emergency: on }, { merge: true, mustExist: true }),
      saveTeam(ctx, active.map((m) => m._id === t ? { ...m, emergency: on } : m)),
      history(ctx, on ? "emergency_on" : "emergency_off", { who: whoIs(rec) })
    ] };
  });
}
async function opTeamChannel(c) {
  const on = c.body.on === true;
  return act(c, { hostOnly: true, needsLive: false, pre: teamNow }, (ctx) => {
    const { active } = teamIn(ctx);
    if (ctx.D(teamPath(ctx.host))?.channel !== false === on) return { writes: [], result: { channel: on, unchanged: true } };
    return { writes: [
      saveTeam(ctx, active, { channel: on }),
      active.map((m) => ctx.db.set(modPath(ctx.host, m._id), { channel: on }, { merge: true, mustExist: true })),
      history(ctx, on ? "channel_on" : "channel_off")
    ], result: { channel: on } };
  });
}
function onPerson(c, spec, fn) {
  const { body } = c, t = needUid(body.uid);
  needUid(body.host);
  return act(c, { ...spec, paths: [...personPaths(body, t), ...spec.more?.(body.host, t) || []] }, (ctx) => fn(ctx, target(ctx, t), t));
}
var opWarn2 = (c) => onPerson(c, { perm: "warn" }, (ctx, T) => {
  notJustHandled(ctx, T);
  if (T.st.warnings >= WARNINGS.length) throw fail(409, "final_given", { warnings: T.st.warnings });
  const level = T.st.warnings + 1, reason = reasonOf(c.body);
  return { writes: [
    saveState(ctx, T, "warn", { warnings: level }, { problem: 1, reason, detail: { level } }),
    tell(ctx, T, "warn", { level, reason }),
    history(ctx, "warn", { who: T.who, reason, detail: { level }, reversible: true }),
    teamLine(ctx, "event", `${ctx.me.name} gave ${T.who.name} a ${WARNINGS[level - 1].toLowerCase()}${because(reason)}.`, { who: T.who })
  ], result: { level } };
});
var opMute = (c) => onPerson(c, { perm: "mute" }, (ctx, T, t) => {
  const { minutes } = c.body;
  if (!MUTE_MINUTES.includes(minutes)) throw fail(400, "bad_request", { field: "minutes" });
  notJustHandled(ctx, T);
  const until = minutes ? ctx.now + minutes * 6e4 : REST_OF_LIVE, already = mutedUntil(ctx.room, t, ctx.now);
  if (already >= until) throw fail(409, "already_muted", { until: already });
  const reason = reasonOf(c.body), detail = { minutes, until };
  return { writes: [
    saveState(ctx, T, "mute", { mute: { log: ctx.id, until, host: ctx.isHost } }, { problem: 1, reason, detail }),
    tell(ctx, T, "mute", { until, reason }),
    // mutedUids is how a mute for the whole live has always been stored; a timed one carries its end.
    minutes ? roomWrite(ctx, { mutes: { [t]: until } }, [at("mutes", t)]) : roomWrite(ctx, { mutedUids: [.../* @__PURE__ */ new Set([...ctx.room.mutedUids || [], t])] }, ["mutedUids", at("mutes", t)]),
    history(ctx, "mute", { who: T.who, reason, detail, reversible: true }),
    teamLine(ctx, "event", `${ctx.me.name} muted ${T.who.name}: ${muteLabel(minutes).toLowerCase()}${because(reason)}.`, { who: T.who })
  ], result: { until } };
});
var unmuteWrite = (ctx, t) => roomWrite(ctx, { mutedUids: (ctx.room.mutedUids || []).filter((x) => x !== t) }, ["mutedUids", at("mutes", t)]);
var opUnmute = (c) => onPerson(c, { perm: "mute" }, (ctx, T, t) => {
  if (!mutedUntil(ctx.room, t, ctx.now)) throw fail(409, "not_muted");
  if (!ctx.isHost && T.st.mute?.host !== false) throw fail(403, "set_by_host");
  return { writes: [
    saveState(ctx, T, "unmute", { mute: null }),
    tell(ctx, T, "unmute"),
    unmuteWrite(ctx, t),
    T.st.mute && markReversed(ctx, T.st.mute.log),
    history(ctx, "unmute", { who: T.who }),
    teamLine(ctx, "event", `${ctx.me.name} unmuted ${T.who.name}.`, { who: T.who })
  ] };
});
var opRemove = (c) => onPerson(c, { perm: c.body.block === true ? "block" : "remove", more: (host, t) => [askPath(host, t)] }, (ctx, T, t) => {
  const block = c.body.block === true, reason = reasonOf(c.body);
  if (ctx.room.seats?.[t]) throw fail(409, "on_stage");
  if (isBlocked(ctx.room, t)) throw fail(409, "already_blocked");
  notJustHandled(ctx, T);
  return { writes: [
    saveState(ctx, T, block ? "block" : "remove", block ? { block: { log: ctx.id, host: ctx.isHost } } : {}, { problem: 1, reason }),
    tell(ctx, T, block ? "block" : "remove", { reason }),
    roomWrite(ctx, { removed: { [t]: { at: ctx.now, block } } }, [at("removed", t)]),
    unpinIf(ctx, (p) => p.uid === t),
    ctx.D(askPath(ctx.host, t)) && ctx.db.del(askPath(ctx.host, t)),
    // their request to join the stage
    history(ctx, block ? "block" : "remove", { who: T.who, reason, reversible: block }),
    teamLine(ctx, "event", `${ctx.me.name} removed ${T.who.name} from the live${block ? " and blocked them" : ""}${because(reason)}.`, { who: T.who })
  ] };
});
var allowWrite = (ctx, t) => roomWrite(ctx, {}, [at("removed", t)]);
var opAllow = (c) => onPerson(c, { perm: "block" }, (ctx, T, t) => {
  if (!isBlocked(ctx.room, t)) throw fail(409, "not_blocked");
  if (!ctx.isHost && T.st.block?.host !== false) throw fail(403, "set_by_host");
  return { writes: [
    saveState(ctx, T, "allow", { block: null }),
    tell(ctx, T, "allow"),
    allowWrite(ctx, t),
    T.st.block && markReversed(ctx, T.st.block.log),
    history(ctx, "allow", { who: T.who }),
    teamLine(ctx, "event", `${ctx.me.name} let ${T.who.name} back in.`, { who: T.who })
  ] };
});
var needMsg = (v) => {
  if (!DOC_ID.test(String(v || ""))) throw fail(400, "bad_request", { field: "message" });
  return String(v);
};
var isChat = (m) => m.type === "chat" && !!m.userId;
var keep = (m, id) => ({ id, uid: m.userId, name: str(m.name, 80), avatar: picOf(m.avatar), text: str(m.text, 300), at: num2(m.createdAt), ...m.dfLevel ? { dfLevel: m.dfLevel } : {} });
var putBack = (ctx, k) => ctx.db.set(msgPath(ctx.host, k.id), {
  type: "chat",
  userId: k.uid,
  name: k.name,
  avatar: k.avatar,
  text: k.text,
  createdAt: new Date(k.at || ctx.now),
  ...k.dfLevel ? { dfLevel: k.dfLevel } : {}
}, { mustNotExist: true });
async function opDelete(c) {
  const { body } = c, host = needUid(body.host), mid = needMsg(body.message);
  return act(c, { perm: "deleteMessages", paths: [msgPath(host, mid)], pre: async ({ db }) => {
    const author = (await db.get(msgPath(host, mid)))?.userId || null;
    return { author, paths: author ? personPaths(body, author) : [] };
  } }, (ctx) => {
    const m = ctx.D(msgPath(host, mid));
    if (!m) throw fail(409, "message_gone");
    if (!isChat(m)) throw fail(400, "not_a_message");
    const a = m.userId;
    if (a !== ctx.pre.author) throw changedMeanwhile();
    const isMod = modActive(ctx.D(modPath(host, a)), ctx.live), own = a === ctx.uid;
    if (!ctx.isHost && !own && (a === host || isMod)) throw fail(403, a === host ? "target_is_host" : "target_is_moderator");
    const u = ctx.D(`users/${a}`), T = u && a !== host && !own && !isMod ? target(ctx, a) : null;
    return { writes: [
      ctx.db.del(msgPath(host, mid)),
      unpinIf(ctx, (p) => p.id === mid),
      T && saveState(ctx, T, null, { deleted: T.st.deleted + 1 }),
      history(ctx, "delete", { who: { uid: a, name: u ? nameOf(u) : str(m.name, 60), username: handleOf2(u) }, reason: reasonOf(body), reversible: true, detail: { message: keep(m, mid) } })
    ] };
  });
}
function sweep(c, { action, pick, paths = [], subject = () => null }) {
  return act(c, { perm: "cleanup", paths, pre: async ({ db, host, uid, live, isHost }) => {
    const [chat, mods] = await Promise.all([
      db.query({ from: "liveMessages", parent: roomPath(host), orderBy: [["createdAt", "DESCENDING"]], limit: 300 }),
      isHost ? [] : db.query({ from: "mods", parent: teamPath(host), limit: 200 })
    ]);
    const theirs = new Set(isHost ? [] : [host, ...mods.filter((m) => modActive(m, live)).map((m) => m._id)].filter((u) => u !== uid));
    return { gone: chat.filter((m) => isChat(m) && num2(m.createdAt) >= live - 5e3 && pick(m) && !theirs.has(m.userId)) };
  } }, (ctx) => {
    const { gone } = ctx.pre, T = subject(ctx), reason = reasonOf(c.body), count = gone.length;
    if (!count) return { writes: [], result: { count: 0 } };
    const ids = new Set(gone.map((m) => m._id)), n = `${count} message${count === 1 ? "" : "s"}`;
    return { writes: [
      gone.map((m) => ctx.db.del(msgPath(ctx.host, m._id))),
      unpinIf(ctx, (p) => ids.has(p.id)),
      T && saveState(ctx, T, null, { deleted: T.st.deleted + count }),
      ctx.db.set(`${logPath(ctx.host, ctx.id)}/kept/chat`, { messages: gone.map((m) => keep(m, m._id)) }),
      history(ctx, action, { who: T?.who || null, reason, reversible: true, detail: { count, texts: gone.slice(0, 10).map((m) => `${str(m.name, 40)}: ${str(m.text, 160)}`) } }),
      teamLine(ctx, "event", T ? `${ctx.me.name} removed ${n} from ${T.who.name}${because(reason)}.` : `${ctx.me.name} removed ${n} with links.`, T ? { who: T.who } : {})
    ], result: { count } };
  });
}
var opClear = (c) => {
  const t = needUid(c.body.uid);
  needUid(c.body.host);
  return sweep(c, { action: "clear", pick: (m) => m.userId === t, paths: personPaths(c.body, t), subject: (ctx) => target(ctx, t) });
};
var opLinks = (c) => sweep(c, { action: "links", pick: (m) => hasLink(m.text) });
async function opPin(c) {
  const host = needUid(c.body.host), mid = needMsg(c.body.message);
  return act(c, { perm: "pin", paths: [msgPath(host, mid)] }, (ctx) => {
    const m = ctx.D(msgPath(host, mid));
    if (!m) throw fail(409, "message_gone");
    if (!isChat(m)) throw fail(400, "not_a_message");
    if (ctx.room.pinned?.id === mid) return { writes: [], result: { unchanged: true } };
    const pinned = { id: mid, uid: m.userId, name: str(m.name, 80), text: str(m.text, 300), at: ctx.now };
    return { writes: [
      roomWrite(ctx, { pinned }, ["pinned"]),
      history(ctx, "pin", { who: { uid: m.userId, name: pinned.name, username: "" }, detail: { message: { id: mid, text: pinned.text } }, reversible: true })
    ] };
  });
}
var opUnpin = (c) => act(c, { perm: "pin" }, (ctx) => {
  const p = ctx.room.pinned;
  if (!p) throw fail(409, "not_pinned");
  return { writes: [
    roomWrite(ctx, { pinned: null }, ["pinned"]),
    history(ctx, "unpin", { who: { uid: str(p.uid, 128), name: str(p.name, 80), username: "" }, detail: { message: { id: str(p.id, 160), text: str(p.text, 300) } } })
  ] };
});
var askOf = (host, t) => [askPath(host, t)];
var openRequest = (ctx, t) => {
  const r = ctx.D(askPath(ctx.host, t));
  if (!r || r.kind !== "request" || r.status !== "pending") throw fail(409, "request_gone");
};
var VIDEO_CFG = "siteSettings/liveVideo";
var opApprove = (c) => onPerson(c, { perm: "approve", more: (host, t) => [...askOf(host, t), VIDEO_CFG] }, (ctx, T, t) => {
  openRequest(ctx, t);
  if (isBlocked(ctx.room, t)) throw fail(409, "target_blocked");
  if (ctx.room.battleId && ctx.room.battleKind === "hosts") throw fail(409, "hosts_battle");
  const seats = Object.entries(ctx.room.seats || {}).filter(([, s]) => Number.isInteger(s?.slot));
  if (seats.some(([u]) => u === t)) throw fail(409, "on_stage");
  const guests = (cloudAllowed(ctx.D(VIDEO_CFG), ctx.host, ctx.room.startedAt) ? stageMax(ctx.room) : STAGE) - 1;
  if (seats.length >= guests) throw fail(409, "stage_full");
  const slot = Array.from({ length: guests }, (_, i) => i + 1).find((i) => !seats.some(([, s]) => s.slot === i));
  return { writes: [
    roomWrite(ctx, { seats: { [t]: { name: T.who.name, avatar: T.avatar, slot, joinedAt: ctx.now, forceMuted: false, forceCamOff: false } } }, [at("seats", t)]),
    ctx.db.del(askPath(ctx.host, t)),
    publicLine(ctx, `${T.who.name} joined the stage`),
    history(ctx, "approve", { who: T.who }),
    teamLine(ctx, "event", `${ctx.me.name} let ${T.who.name} on stage.`, { who: T.who })
  ], result: { slot } };
});
var opDecline = (c) => onPerson(c, { perm: "approve", more: askOf }, (ctx, T, t) => {
  openRequest(ctx, t);
  return { writes: [
    ctx.db.set(askPath(ctx.host, t), { status: "declined" }, { merge: true, mustExist: true, serverTime: ["respondedAt"] }),
    history(ctx, "decline", { who: T.who }),
    teamLine(ctx, "event", `${ctx.me.name} declined ${T.who.name}'s request to join the stage.`, { who: T.who })
  ] };
});
var opUnseat = (c) => {
  const { body } = c, t = needUid(body.uid);
  needUid(body.host);
  return act(c, { perm: "unseat", paths: personPaths(body, t), pre: async ({ room }) => {
    const battleId = DOC_ID.test(room.battleId || "") ? room.battleId : null;
    return { battleId, paths: battleId ? [`battles/${battleId}`] : [] };
  } }, (ctx) => {
    const { battleId } = ctx.pre;
    if ((ctx.room.battleId || null) !== battleId) throw changedMeanwhile();
    const T = target(ctx, t), reason = reasonOf(body), b = battleId ? ctx.D(`battles/${battleId}`) : null;
    if (!ctx.room.seats?.[t]) throw fail(409, "not_on_stage");
    const fighting = b?.kind === "stage" && b.status === "active" && (b.participants || []).includes(t) && !(b.removed || []).includes(t);
    if (fighting && body.battleOk !== true) throw fail(409, "in_battle");
    return { writes: [
      saveState(ctx, T, "unseat", {}, { problem: 1, reason }),
      tell(ctx, T, "unseat", { reason }),
      roomWrite(ctx, {}, [at("seats", t)]),
      publicLine(ctx, `${T.who.name} was removed from the stage`),
      history(ctx, "unseat", { who: T.who, reason, detail: fighting ? { battle: battleId } : {} }),
      teamLine(ctx, "event", `${ctx.me.name} took ${T.who.name} off the stage${because(reason)}.`, { who: T.who })
    ] };
  });
};
async function opViewers({ db, svc, uid, body }) {
  const host = needUid(body.host);
  const m = await db.getMany([roomPath(host), `users/${uid}`, modPath(host, uid), `waveBlocks/${host}_${uid}`]);
  const { room } = check((p) => m.get(p) ?? null, uid, body, { perm: "viewers" });
  const list = Object.entries(await svc.rtdb(`livePresence/${host}`) || {}).filter(([u, v]) => v && typeof v === "object" && !isBlocked(room, u));
  return { ok: true, total: list.length, viewers: list.slice(0, 300).map(([u, v]) => ({ uid: u, name: str(v.name || "Legend", 60), avatar: picOf(v.avatar) })) };
}
var needText = (v) => {
  const t = str(v, MAX_TEAM_TEXT);
  if (!t) throw fail(400, "text_required");
  return t;
};
function privateLine(ctx, mod, kind, text, who2 = null) {
  const doc = { kind, text, live: ctx.live, mod: { uid: mod.uid, name: mod.name }, from: { ...ctx.me, avatar: ctx.avatar }, who: who2, atMs: ctx.now };
  return [`${teamPath(ctx.host)}/inbox/${ctx.id}`, `${modPath(ctx.host, mod.uid)}/chat/${ctx.id}`].map((p) => ctx.db.set(p, doc, { mustNotExist: true }));
}
var opSay = (c) => {
  const { body } = c, host = needUid(body.host), to = body.to ?? "team", text = needText(body.text);
  const other = to === "team" || to === host ? null : needUid(to);
  return act(c, { message: true, perm: to === host ? "report" : null, paths: other ? [modPath(host, other)] : [] }, (ctx) => {
    if (to === "team") {
      if (!ctx.isHost && ctx.rec.channel === false) throw fail(403, "channel_off");
      return { writes: [teamLine(ctx, "text", text, {}, ctx.id)] };
    }
    if (to === host) {
      if (ctx.isHost) throw fail(400, "cannot_target_yourself");
      return { writes: privateLine(ctx, ctx.me, "text", text) };
    }
    if (!ctx.isHost) throw fail(403, "host_only");
    const rec = ctx.D(modPath(host, other));
    if (!modActive(rec, ctx.live)) throw fail(409, "not_a_moderator_now");
    return { writes: privateLine(ctx, whoIs(rec), "text", text) };
  });
};
var opReport = (c) => {
  const text = needText(c.body.text), t = c.body.uid ? needUid(c.body.uid) : null;
  return act(c, { message: true, perm: "report", paths: t ? [`users/${t}`] : [] }, (ctx) => {
    if (ctx.isHost) throw fail(400, "cannot_target_yourself");
    const u = t ? ctx.D(`users/${t}`) : null;
    return { writes: privateLine(ctx, ctx.me, "report", text, u ? { uid: t, name: nameOf(u), username: handleOf2(u) } : null) };
  });
};
var opAlert = (c) => {
  const text = needText(c.body.text);
  return act(c, { message: true }, (ctx) => ({ writes: [teamLine(ctx, "emergency", text, {}, ctx.id)] }));
};
var messagesBack = (ctx, T, log, kept) => kept?.messages?.length ? kept.messages.map((k) => putBack(ctx, k)) : null;
var REVERSE = {
  warn: { label: "warning", run: (ctx, T) => [saveState(ctx, T, "warn_back", { warnings: Math.max(0, T.st.warnings - 1) }, { problem: -1 }), tell(ctx, T, "warn_back")] },
  mute: { label: "mute", run: (ctx, T, log) => T.st.mute?.log === log._id && mutedUntil(ctx.room, T.who.uid, ctx.now) ? [saveState(ctx, T, "unmute", { mute: null }, { problem: -1 }), tell(ctx, T, "unmute"), unmuteWrite(ctx, T.who.uid)] : null },
  block: { label: "block", run: (ctx, T, log) => T.st.block?.log === log._id && isBlocked(ctx.room, T.who.uid) ? [saveState(ctx, T, "allow", { block: null }, { problem: -1 }), tell(ctx, T, "allow"), allowWrite(ctx, T.who.uid)] : null },
  delete: { label: "deleted message", person: false, run: (ctx, T, log) => log.detail?.message?.id ? [putBack(ctx, log.detail.message)] : null },
  clear: { label: "removed messages", person: false, kept: true, run: messagesBack },
  links: { label: "removed links", person: false, kept: true, run: messagesBack },
  pin: { label: "pinned message", person: false, run: (ctx, T, log) => ctx.room.pinned && ctx.room.pinned.id === log.detail?.message?.id ? [roomWrite(ctx, { pinned: null }, ["pinned"])] : null }
};
async function opReverse(c) {
  const { body } = c, host = needUid(body.host), logId = String(body.log || "");
  if (!ACTION_ID.test(logId)) throw fail(400, "bad_request", { field: "log" });
  const path = logPath(host, logId);
  return act(c, { hostOnly: true, paths: [path], pre: async ({ db }) => {
    const l = await db.get(path), how = REVERSE[l?.action];
    return { paths: !how ? [] : how.kept ? [`${path}/kept/chat`] : how.person === false ? [] : personPaths(body, needUid(l.target?.uid)) };
  } }, (ctx) => {
    const log = ctx.D(path), how = REVERSE[log?.action];
    if (!log) throw fail(404, "not_found");
    if (log.reversed) throw fail(409, "already_reversed");
    if (!log.reversible || !how) throw fail(409, "not_reversible");
    if (log.live !== ctx.live) throw fail(409, "other_live");
    const writes = how.run(ctx, how.person === false ? null : target(ctx, log.target.uid), log, how.kept ? ctx.D(`${path}/kept/chat`) : null);
    if (!writes) throw fail(409, "already_over");
    return { writes: [
      ...writes.flat(),
      markReversed(ctx, logId),
      how.kept && ctx.db.del(`${path}/kept/chat`),
      history(ctx, "reverse", { who: log.target || null, detail: { log: logId, action: log.action, by: log.by?.name || "" } }),
      teamLine(ctx, "event", `${ctx.me.name} took back ${log.target?.name ? `${log.target.name}'s` : "the"} ${how.label}.`, { who: log.target || null })
    ] };
  });
}
async function opShutdown(c) {
  const reason = reasonOf(c.body);
  if (c.body.confirm !== true) throw fail(400, "confirmation_required");
  if (reason.length < 3) throw fail(400, "reason_required");
  const battlesOf = (room) => [room.battleId, room.battleLobby].filter((b) => DOC_ID.test(b || ""));
  return act(c, { emergency: true, pre: async ({ room, host }) => ({ battles: battlesOf(room), paths: [teamPath(host), `users/${host}`, ...battlesOf(room).map((b) => `battles/${b}`)] }) }, (ctx) => {
    const { D, db, host, room, me, pre } = ctx;
    if (!D(teamPath(host))?.emergency?.includes(ctx.uid)) throw fail(403, "emergency_only");
    if (battlesOf(room).join() !== pre.battles.join()) throw changedMeanwhile();
    const stop = pre.battles.map((b) => D(`battles/${b}`)).filter((b) => b && (b.status === "active" || b.status === "invited"));
    const owner = D(`users/${host}`), who2 = { uid: host, name: nameOf(owner), username: handleOf2(owner) };
    return { writes: [
      db.set(roomPath(host), {
        status: "ended",
        isLive: false,
        seats: {},
        battleId: null,
        battleKind: null,
        battleLobby: null,
        link: null,
        recording: null,
        pinned: null,
        endedBy: "moderator",
        endedLog: ctx.id
      }, { merge: true, mustExist: true, serverTime: ["endedAt"] }),
      db.set(`users/${host}`, { isLive: false }, { merge: true, mustExist: true }),
      stop.map((b) => db.set(`battles/${b._id}`, { status: "cancelled", cancelledBy: "moderator" }, { merge: true, mustExist: true, serverTime: ["endedAt"] })),
      publicLine(ctx, "The moderation team ended this live."),
      history(ctx, "shutdown", { who: who2, reason, detail: {
        title: str(room.title, 80),
        guests: Object.keys(room.seats || {}).length,
        viewers: num2(room.viewers),
        battles: stop.length,
        recording: !!room.recording,
        startedAt: ctx.live
      } }),
      teamLine(ctx, "emergency", `${me.name} ended the live: ${reason}`),
      notice(db, host, { title: `Your moderator ${me.name}${me.username ? ` (@${me.username})` : ""} ended your live`, body: `Reason: ${reason}. You can go live again.`, kind: "admin_action", extra: { hostUid: host, log: ctx.id } })
    ], result: { ended: true } };
  });
}
var OPS2 = {
  "team/add": opTeamAdd,
  "team/update": opTeamUpdate,
  "team/remove": opTeamRemove,
  "team/emergency": opTeamEmergency,
  "team/channel": opTeamChannel,
  delete: opDelete,
  warn: opWarn2,
  mute: opMute,
  unmute: opUnmute,
  remove: opRemove,
  allow: opAllow,
  clear: opClear,
  links: opLinks,
  pin: opPin,
  unpin: opUnpin,
  approve: opApprove,
  decline: opDecline,
  unseat: opUnseat,
  viewers: opViewers,
  report: opReport,
  say: opSay,
  alert: opAlert,
  reverse: opReverse,
  shutdown: opShutdown
};
var LIVE_MOD_OPS = Object.keys(OPS2);
var allowanceOf = (op) => op === "viewers" ? ["mod", "read"] : op === "shutdown" || op === "alert" ? [`mod-${op}`, "write"] : op.startsWith("team/") ? ["mod-team", "write"] : ["mod", "write"];
async function handleLiveMod(request, env, c, H) {
  const op = new URL(request.url).pathname.slice("/legends/live/mod/".length);
  if (!Object.hasOwn(OPS2, op)) return H.json(c, 404, { error: "not_found" });
  try {
    const text = await request.text();
    if (text.length > MAX_JSON2) throw fail(413, "too_large");
    let body;
    try {
      body = JSON.parse(text || "{}");
    } catch {
      throw fail(400, "invalid_json");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "invalid_json");
    const claims = await H.verify(env, c, body.idToken);
    if (!claims) throw fail(401, "unauthenticated");
    const [counter, limit] = allowanceOf(op);
    memRate(`${counter}:${claims.sub}`, limit);
    let bearer;
    try {
      bearer = await H.serviceToken(env);
    } catch {
      throw fail(500, "not_configured");
    }
    const db = makeDb(env, c, H, bearer), out = await OPS2[op]({ db, svc: services(env, c, H), uid: claims.sub, body });
    H.pushNotices(env, c, H, request, db.notices);
    return H.json(c, 200, out);
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error("[legends/live/mod]", op, e.message, e.detail || "");
    return H.json(c, 500, { error: "server_error" });
  }
}

// legends/shared/push-kinds.js
var MIN = 60;
var HOUR = 60 * MIN;
var DAY2 = 24 * HOUR;
var PUSH_KINDS = [
  { id: "messages", label: "Messages", icon: "message", desc: "Someone sends you a private message", most: 60, per: 10 * MIN },
  { id: "live", label: "Lives", icon: "live", desc: "Someone you follow goes live" },
  { id: "invites", label: "Invitations", icon: "battle", desc: "Someone invites you on stage, challenges you to a battle or makes you a moderator", most: 8, per: 10 * MIN },
  { id: "comments", label: "Comments and mentions", icon: "comment", desc: "Someone comments on your post or mentions you", most: 15, per: 10 * MIN },
  { id: "legends", label: "New Legends", icon: "userPlus", desc: "Someone starts following you", most: 10, per: 30 * MIN },
  { id: "flames", label: "Flames", icon: "flame", desc: "Flames and Daily Flames on your posts", most: 6, per: 30 * MIN },
  { id: "gifts", label: "Gifts", icon: "gift", desc: "Someone sends you a gift", most: 10, per: 15 * MIN },
  { id: "clips", label: "Clips", icon: "scissors", desc: "Someone clips your live, or answers about your clip", most: 6, per: 30 * MIN },
  { id: "team", label: "LEGENDS team", icon: "shield", desc: "News, and decisions about your account" }
];
var KIND_IDS = PUSH_KINDS.map((k) => k.id);
var PUSH_TYPES = {
  message: { kind: "messages", ttl: DAY2, urgency: "high", ring: true },
  live: { kind: "live", ttl: 45 * MIN, urgency: "high", ring: true },
  live_invite: { kind: "invites", ttl: 10 * MIN, urgency: "high", ring: true },
  battle_invite: { kind: "invites", ttl: 10 * MIN, urgency: "high", ring: true },
  live_mod: { kind: "invites", ttl: DAY2, urgency: "normal", ring: true },
  comment: { kind: "comments", ttl: DAY2, urgency: "normal", ring: true },
  mention: { kind: "comments", ttl: DAY2, urgency: "normal", ring: true },
  follow: { kind: "legends", ttl: 2 * DAY2, urgency: "normal", ring: true },
  flame: { kind: "flames", ttl: DAY2, urgency: "normal" },
  daily_flame: { kind: "flames", ttl: DAY2, urgency: "normal" },
  df_milestone: { kind: "flames", ttl: DAY2, urgency: "normal" },
  gift: { kind: "gifts", ttl: 2 * DAY2, urgency: "normal", ring: true },
  clip_request: { kind: "clips", ttl: 2 * DAY2, urgency: "normal", ring: true },
  clip_new: { kind: "clips", ttl: 2 * DAY2, urgency: "normal", ring: true },
  clip_approved: { kind: "clips", ttl: 2 * DAY2, urgency: "normal", ring: true },
  clip_rejected: { kind: "clips", ttl: 2 * DAY2, urgency: "normal", ring: true }
};
var TEAM2 = { kind: "team", ttl: 3 * DAY2, urgency: "normal", ring: true };
var pushType = (type) => Object.hasOwn(PUSH_TYPES, type) ? PUSH_TYPES[type] : /^admin(_[a-z]+)?$/.test(type || "") ? TEAM2 : null;
var line = (v, n) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}\u2026` : s;
};
function pushText(type, n = {}) {
  const name = line(n.name, 60) || "A Legend", text = line(n.text, 180);
  switch (type) {
    case "message":
      return { title: n.count > 1 ? `${name} (${n.count})` : name, body: text || "Sent you a message." };
    case "live": {
      const t = line(n.title, 100);
      return { title: `${name} is live`, body: t && t !== `${name} is live` ? t : "Tap to watch." };
    }
    case "live_invite":
      return { title: `${name} invites you on stage`, body: line(n.title, 100) || "Tap to join their live." };
    case "battle_invite":
      return { title: `${name} challenges you to a battle`, body: "Open your live to answer." };
    case "live_mod":
      return { title: name, body: `Made you a ${n.lead ? "lead moderator" : "moderator"} of their ${n.saved ? "lives" : "live"}.` };
    case "comment":
      return { title: `${name} commented`, body: text || "Tap to read it." };
    case "mention":
      return { title: `${name} mentioned you`, body: text || "Tap to see where." };
    case "follow":
      return { title: name, body: "Became one of your Legends." };
    case "flame":
      return { title: name, body: `Ignited a Flame of Shadows on your post${n.total > 1 ? ` \xB7 ${n.total} flames` : "."}` };
    case "daily_flame":
      return { title: name, body: "Bestowed their Daily Flame of Shadows on your post \u2726" };
    case "df_milestone":
      return { title: name, body: `Reached Daily Flame Level ${Number(n.level) || 1}${n.tier ? ` (${line(n.tier, 40)})` : ""} in your community.` };
    case "gift":
      return { title: name, body: `Sent you ${line(n.giftName, 40) || "a gift"}${n.test ? " \xB7 TEST gift (no coins)" : n.coins ? ` (${n.coins} coins)` : ""}` };
    case "clip_request":
      return { title: name, body: "Clipped a moment from your live. Approve it to publish it." };
    case "clip_new":
      return { title: name, body: "Clipped a moment from your live." };
    case "clip_approved":
      return { title: name, body: "Approved your clip. It's live in Moments." };
    case "clip_rejected":
      return { title: name, body: "Didn't approve your clip." };
    default:
      return { title: line(n.title, 100) || "LEGENDS", body: text };
  }
}
function pushPath(type, n = {}, to = "") {
  const from = n.fromUid || "", post = n.postId ? `/post/${n.postId}` : "/notifications";
  switch (type) {
    case "message":
      return `/messages/${from}`;
    case "live":
      return `/live/${from}`;
    case "live_invite":
      return `/live/${n.hostUid || from}`;
    case "battle_invite":
      return `/live/${to}`;
    case "live_mod":
      return `/live/${n.hostUid || from}`;
    case "comment":
    case "mention":
    case "flame":
    case "daily_flame":
    case "clip_new":
    case "clip_approved":
      return post;
    case "follow":
      return `/legend/${from}`;
    case "df_milestone":
      return "/insights?tab=dailyflame";
    case "gift":
      return n.postId ? post : n.test ? `/legend/${from}` : "/insights?tab=gifts";
    case "clip_request":
      return "/replays?tab=requests";
    case "clip_rejected":
      return "/replays?tab=mine";
    // From the team: a link to a page of LEGENDS opens it; an outside link is opened from the list.
    default:
      return typeof n.link === "string" && /^#\/[^\s]*$/.test(n.link) ? n.link.slice(1) : type === "admin_coins" ? "/insights?tab=gifts" : type === "admin_role" ? "/admin" : "/notifications";
  }
}
function pushTag(type, n = {}) {
  const from = n.fromUid || "";
  switch (type) {
    case "message":
      return `dm:${from}`;
    case "live":
      return `live:${from}`;
    case "live_invite":
    case "battle_invite":
    case "live_mod":
    case "follow":
      return `${type}:${from}`;
    case "flame":
    case "daily_flame":
      return `flame:${n.postId || ""}`;
    default:
      return `${type}:${n.commentId || n.postId || n.id || from}`;
  }
}

// legends/shared/daily-flame.js
var MAX_LEVEL = 60;
var LEVEL_XP = [
  0,
  10,
  22,
  36,
  52,
  71,
  92,
  116,
  142,
  171,
  203,
  238,
  276,
  317,
  361,
  409,
  460,
  515,
  573,
  635,
  701,
  771,
  845,
  923,
  1005,
  1092,
  1183,
  1279,
  1379,
  1484,
  1594,
  1709,
  1829,
  1954,
  2084,
  2220,
  2361,
  2508,
  2660,
  2818,
  2982,
  3152,
  3328,
  3510,
  3698,
  3893,
  4094,
  4302,
  4516,
  4737,
  4965,
  5200,
  5442,
  5691,
  5947,
  6211,
  6482,
  6761,
  7047,
  7341
];
var TIERS = [
  { id: "starter", name: "Flame Starter", from: 1, to: 10, colors: ["#8fd3ff", "#2e7dff"] },
  { id: "rising", name: "Rising Flame", from: 11, to: 20, colors: ["#b8f3ff", "#25b9ff"] },
  { id: "keeper", name: "Flame Keeper", from: 21, to: 30, colors: ["#9dffd9", "#14b88a"] },
  { id: "shadow", name: "Shadow Flame", from: 31, to: 40, colors: ["#cdc4ff", "#5b3dff"] },
  { id: "legendary", name: "Legendary Flame", from: 41, to: 50, colors: ["#ffe7a3", "#ff9f3d"] },
  { id: "eternal", name: "Eternal Flame", from: 51, to: 59, colors: ["#7fe3ff", "#a99bff", "#3ee6a8"] },
  { id: "legend", name: "LEGEND OF THE FLAME", from: 60, to: 60, colors: ["#fff3c4", "#7fe3ff", "#a99bff", "#3ee6a8"] }
];
var DEFAULTS = Object.freeze({ enabled: true, baseXp: 10, streakBonusXp: 1, streakBonusCap: 10, levelXp: LEVEL_XP });
function tierFor(level) {
  return TIERS.find((t) => level >= t.from && level <= t.to) || TIERS[0];
}
var isMilestone = (level) => level % 10 === 0 || level === MAX_LEVEL;

// legends/worker/web-push.js
var te = new TextEncoder();
var EC = { name: "ECDH", namedCurve: "P-256" };
var toB64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function fromB64u2(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  const b = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  try {
    return Uint8Array.from(atob(b + "===".slice((b.length + 3) % 4)), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
var concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at2 = 0;
  for (const p of parts) {
    out.set(p, at2);
    at2 += p.length;
  }
  return out;
};
var SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function pushTarget(endpoint, { local = false } = {}) {
  if (typeof endpoint !== "string" || endpoint.length > 1500) return null;
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  const here = local && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  if (!here && (u.protocol !== "https:" || u.port || !SERVICES.some((re) => re.test(u.hostname)))) return null;
  return { url: u.href, host: u.host, origin: u.origin, apple: /(^|\.)push\.apple\.com$/.test(u.hostname) || here && u.pathname.startsWith("/apple/") };
}
async function pushKeys(p256dh, auth) {
  const k = fromB64u2(p256dh), a = fromB64u2(auth);
  if (!k || k.length !== 65 || k[0] !== 4 || !a || a.length !== 16) return null;
  try {
    await crypto.subtle.importKey("raw", k, EC, false, []);
  } catch {
    return null;
  }
  return { k: toB64u(k), a: toB64u(a) };
}
var hkdf = async (ikm, salt, info, bytes) => new Uint8Array(await crypto.subtle.deriveBits(
  { name: "HKDF", hash: "SHA-256", salt, info },
  await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
  bytes * 8
));
var CEK_INFO = te.encode("Content-Encoding: aes128gcm\0");
var NONCE_INFO = te.encode("Content-Encoding: nonce\0");
var KEY_INFO = te.encode("WebPush: info\0");
var MAX_MESSAGE = 4096 - 86 - 1 - 16;
async function encryptMessage(text, k, a, fixed = null) {
  const data = te.encode(text);
  if (data.length > MAX_MESSAGE) throw new Error("message_too_long");
  const theirs = fromB64u2(k), auth = fromB64u2(a);
  const pair = fixed?.pair || await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  const mine = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, EC, false, []) },
    pair.privateKey,
    256
  ));
  const ikm = await hkdf(shared, auth, concat(KEY_INFO, theirs, mine), 32);
  const salt = fixed?.salt || crypto.getRandomValues(new Uint8Array(16));
  const [cek, nonce] = await Promise.all([hkdf(ikm, salt, CEK_INFO, 16), hkdf(ikm, salt, NONCE_INFO, 12)]);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(data, new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, sealed);
}
var ECDSA = { name: "ECDSA", namedCurve: "P-256" };
async function newServerKey() {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const { x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: toB64u(await crypto.subtle.exportKey("raw", pair.publicKey)), x, y, d };
}
var importServerKey = ({ x, y, d }) => crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x, y, d }, ECDSA, false, ["sign"]);
async function signStatement(key, { origin, exp, sub }) {
  const part2 = (o) => toB64u(te.encode(JSON.stringify(o)));
  const input = `${part2({ typ: "JWT", alg: "ES256" })}.${part2({ aud: origin, exp, sub })}`;
  return `${input}.${toB64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(input)))}`;
}
var topicOf = async (tag) => toB64u(await crypto.subtle.digest("SHA-256", te.encode(tag))).slice(0, 32);
async function sendMessage({ target: target2, k, a, text, statement: statement2, publicKey, ttl, urgency = "normal", topic = null, wait = 1e4 }) {
  try {
    const r = await fetch(target2.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(wait),
      headers: {
        Authorization: `vapid t=${statement2}, k=${publicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(Math.max(1, Math.floor(ttl))),
        Urgency: urgency,
        ...topic ? { Topic: topic } : {}
      },
      body: await encryptMessage(text, k, a)
    });
    const ok = r.status >= 200 && r.status < 300;
    const why = ok ? "" : (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
    if (ok) await r.body?.cancel().catch(() => {
    });
    return { ok, gone: r.status === 404 || r.status === 410, status: r.status, why };
  } catch (e) {
    return { ok: false, gone: false, status: 0, why: e.name === "TimeoutError" ? "timeout" : String(e.message).slice(0, 160) };
  }
}

// legends/worker/push-api.js
var SITE = "https://waveshadownexussocial.online";
var APP = `${SITE}/?utm_source=pwa`;
var KEY_DOC = "serverKeys/webPush";
var MAX_JSON3 = 8 * 1024;
var MAX_DEVICES = 10;
var FRESH = 10 * 6e4;
var PAUSE = 2500;
var FOLLOWERS = 60;
var SENDS = 12;
var LIVE_START = 15 * 6e4;
var LIVE_QUIET = 10 * 6e4;
var DOC_ID2 = /^[A-Za-z0-9_-]{1,160}$/;
var te2 = new TextEncoder();
var chunk2 = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
var deviceId = async (endpoint) => toB64u(await crypto.subtle.digest("SHA-256", te2.encode(endpoint)));
var devicePath = (id) => `pushDevices/${id}`;
var server = null;
async function serverKey({ db }) {
  if (server) return server;
  let doc = await db.get(KEY_DOC);
  if (!doc) {
    const made = await newServerKey();
    try {
      await db.commit([db.set(KEY_DOC, { ...made, statements: {} }, { mustNotExist: true, serverTime: ["createdAt"] })]);
      doc = made;
    } catch (e) {
      doc = await db.get(KEY_DOC);
      if (!doc) throw e;
    }
  }
  server = { publicKey: doc.publicKey, mark: doc.publicKey.slice(-12), key: await importServerKey(doc), statements: /* @__PURE__ */ new Map() };
  for (const st of Object.values(doc.statements || {})) if (st?.origin && st.t) server.statements.set(st.origin, { exp: num2(st.exp), t: st.t });
  return server;
}
async function statement(ctx, origin) {
  const s = await serverKey(ctx), now = Math.floor(Date.now() / 1e3);
  let st = s.statements.get(origin);
  if (!st || st.exp - now < 3600) {
    const exp = now + 12 * 3600, slot = `s_${new URL(origin).host.replace(/[^A-Za-z0-9]/g, "_")}`;
    st = { exp, t: signStatement(s.key, { origin, exp, sub: SITE }) };
    s.statements.set(origin, st);
    ctx.defer(st.t.then((t) => ctx.db.commit([ctx.db.set(KEY_DOC, { statements: { [slot]: { origin, exp, t } } }, { mask: [`statements.${slot}`], mustExist: true })])));
  }
  return st.t;
}
async function devicesOf({ db, f }, uids) {
  const rows = (await Promise.all(chunk2(uids, 30).map((part2) => db.query({ from: "pushDevices", where: part2.length === 1 ? f.eq("uid", part2[0]) : f.in("uid", part2), limit: 300 })))).flat();
  const map = /* @__PURE__ */ new Map();
  for (const d of rows) map.set(d.uid, [...map.get(d.uid) || [], d]);
  return map;
}
var forApple = ({ title, body, tag, badge, icon, ...rest }, d) => ({
  web_push: 8030,
  notification: { title, body, tag, navigate: `${APP}#/push?to=${encodeURIComponent(rest.path)}${rest.id ? `&n=${rest.id}` : ""}`, data: { path: rest.path } },
  ...d.b && badge !== void 0 ? { app_badge: badge } : {},
  ...rest,
  show: 1
});
async function deliver(ctx, devices, msg, how) {
  if (!devices.length) return [];
  const s = await serverKey(ctx), topic = await topicOf(msg.tag);
  const results = await Promise.all(devices.map(async (d) => {
    const target2 = pushTarget(d.e, { local: ctx.emu });
    if (!target2 || d.vk !== s.mark) return { id: d._id, ok: false, gone: true, status: 0 };
    const r = await sendMessage({
      target: target2,
      k: d.k,
      a: d.a,
      text: JSON.stringify(target2.apple ? forApple(msg, d) : msg),
      statement: await statement(ctx, target2.origin),
      publicKey: s.publicKey,
      ttl: how.ttl,
      urgency: how.urgency,
      topic
    });
    if (!r.ok && !r.gone) console.warn("[push]", target2.host, r.status, r.why);
    return { id: d._id, ok: r.ok, gone: r.gone, status: r.status };
  }));
  const gone = results.filter((r) => r.gone);
  if (gone.length) await ctx.db.commit(gone.map((r) => ctx.db.del(devicePath(r.id)))).catch((e) => console.warn("[push] forget", e.message));
  return results;
}
var PICTURES = /^https:\/\/([a-z0-9-]+\.googleusercontent\.com|firebasestorage\.googleapis\.com|[a-z0-9-]+\.shadownexus\.social)\//;
var picture = (ctx, v) => typeof v === "string" && v.length <= 600 && (v.startsWith(`${ctx.origin}/`) || PICTURES.test(v)) ? v : "";
var who = (u) => {
  const name = str(u?.displayName || u?.username || u?.usernameLower || "A Legend", 60), handle = str(u?.username || u?.usernameLower, 40);
  return handle && /\b(legends|official|support|admin|moderator|team|staff)\b/i.test(name) ? `${name} (@${handle})` : name;
};
var message = (ctx, type, n, to, { icon = "", badge = null } = {}) => ({
  v: 1,
  type,
  ...DOC_ID2.test(n.id || "") ? { id: n.id } : {},
  ...pushText(type, n),
  path: pushPath(type, n, to),
  tag: pushTag(type, n),
  at: Date.now(),
  ...pushType(type)?.ring ? { ring: 1 } : {},
  ...picture(ctx, icon) ? { icon } : {},
  ...badge === null ? {} : { badge }
});
var isOff = (prefs, kind) => Array.isArray(prefs?.off) && prefs.off.includes(kind);
var hosting = (room, now) => liveOn(room) && !(num2(room.awayAt) > 0) && Math.abs(now - num2(room.heartbeatAt)) < 12e4;
async function mayRing({ db }, to, kind, prefs) {
  const { most, per } = PUSH_KINDS.find((k) => k.id === kind);
  if (!most) return true;
  const slot = `${kind}_${Math.floor(Date.now() / 1e3 / per)}`, past = Object.keys(prefs?.rate || {}).filter((k) => k.startsWith(`${kind}_`) && k !== slot);
  return await db.count1(`pushPrefs/${to}`, `rate.${slot}`, { drop: past.map((k) => `rate.${k}`) }) <= most;
}
var unreadOf = ({ db, f }, to) => db.count("items", f.eq("read", false), `notifications/${to}`).catch(() => null);
var need = (v) => {
  if (typeof v !== "string" || !DOC_ID2.test(v)) throw fail(400, "bad_notice");
  return v;
};
var CHECKS = {
  message: (n, from, to) => {
    const conv = `waveDMs/${[from, to].sort().join("_")}`, msg = `${conv}/msgs/${need(n.msgId)}`;
    return { paths: [conv, msg], facts: (D, fresh) => {
      const m = D(msg);
      return m && m.senderUid === from && m.receiverUid === to && fresh(m.createdAt) && !m.deleted && !m.read && { text: m.text || (m.mediaType === "video" ? "\u{1F3AC} Video" : "\u{1F5BC} Photo"), count: num2(D(conv)?.unread?.[to]) };
    } };
  },
  follow: (n, from, to) => ({ paths: [`follows/${from}_${to}`], facts: (D, fresh) => fresh(D(`follows/${from}_${to}`)?.createdAt) && {} }),
  flame: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, flame = `flames/${from}_${n.postId}`;
    return { paths: [post, flame], facts: (D, fresh) => D(post)?.creatorId === to && fresh(D(flame)?.createdAt) && { total: num2(D(post).flames) } };
  },
  daily_flame: (n, from, to, now) => {
    const post = need(n.postId), day = Math.floor(now / 864e5) * 864e5, days = [day, day - 864e5].map((d) => `dailyFlames/${from}_${d}`);
    return { paths: days, facts: (D, fresh) => days.some((d) => D(d)?.postId === post && D(d).creatorId === to && fresh(D(d).createdAt)) && {} };
  },
  comment: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, c = `${post}/comments/${need(n.commentId)}`;
    return { paths: [post, c], facts: (D, fresh) => D(post)?.creatorId === to && D(c)?.authorId === from && fresh(D(c).createdAt) && { text: D(c).text } };
  },
  mention: (n, from, to) => {
    const post = `videos/${need(n.postId)}`, c = n.commentId ? `${post}/comments/${need(n.commentId)}` : null;
    return { paths: [post, ...c ? [c] : []], facts: (D, fresh) => {
      const p = D(post), by = c ? D(c) : p, me = String(D(`users/${to}`)?.usernameLower || D(`users/${to}`)?.username || "").toLowerCase();
      if (!p || !by || (c ? by.authorId : by.creatorId) !== from || !fresh(by.createdAt) || !me || !(by.mentions || []).includes(me)) return null;
      if (p.creatorId !== to && p.visibility === "private") return null;
      return { text: c ? by.text : by.caption, ...p.creatorId !== to && p.visibility === "followers" ? { mustFollow: p.creatorId } : {} };
    } };
  },
  live_invite: (n, from, to) => {
    const room = `liveRooms/${from}`, inv = `${room}/invites/${to}`;
    return { paths: [room, inv], facts: (D, fresh) => liveOn(D(room)) && D(inv)?.kind === "invite" && D(inv).status === "pending" && fresh(D(inv).createdAt) && { title: D(room).title, hostUid: from } };
  },
  battle_invite: (n, from, to) => {
    const b = `battles/${need(n.battleId)}`;
    return { paths: [b], facts: (D, fresh) => D(b)?.a === from && D(b).b === to && D(b).status === "invited" && fresh(D(b).createdAt) && {} };
  },
  df_milestone: (n, from, to) => {
    const level = num2(n.level), up = `dailyFlameCommunities/${to}/levelUps/${from}_${level}`;
    return { paths: [up], facts: (D, fresh) => isMilestone(level) && fresh(D(up)?.at) && { level, tier: tierFor(level).name } };
  },
  ...Object.fromEntries([["clip_request", "pending"], ["clip_new", "published"]].map(([type, status]) => [type, (n, from, to) => {
    const v = `videos/${need(n.postId)}`;
    return { paths: [v], facts: (D, fresh) => D(v)?.kind === "clip" && D(v).creatorId === from && D(v).clip?.hostId === to && D(v).status === status && fresh(D(v).createdAt) && {} };
  }])),
  ...Object.fromEntries([["clip_approved", "published"], ["clip_rejected", "rejected"]].map(([type, status]) => [type, (n, from, to) => {
    const v = `videos/${need(n.postId)}`;
    return { paths: [v], facts: (D, fresh) => D(v)?.kind === "clip" && D(v).creatorId === to && D(v).clip?.hostId === from && D(v).status === status && fresh(D(v).reviewedAt) && {} };
  }]))
};
var CHECKED_TYPES = Object.keys(CHECKS);
async function fromLegend(ctx, to, id) {
  const { db, uid: from } = ctx, item = `notifications/${to}/items/${id}`, prefsPath = `pushPrefs/${to}`;
  const devices = (await devicesOf(ctx, [to])).get(to) || [];
  if (!devices.length) return "no device";
  const n = await db.get(item), how = n && Object.hasOwn(CHECKS, n.type) ? pushType(n.type) : null;
  if (!how) return "nothing to send";
  if (n.fromUid !== from) return "not theirs";
  if (n.pushed) return "told already";
  if (Math.abs(ctx.now - num2(n.ts)) > FRESH) return "too old";
  let check2;
  try {
    check2 = CHECKS[n.type](n, from, to, ctx.now);
  } catch {
    return "bad notice";
  }
  if (n.type === "message") await new Promise((r) => setTimeout(r, ctx.pause));
  const m = await db.getMany([prefsPath, `users/${from}`, `users/${to}`, `waveBlocks/${to}_${from}`, `liveRooms/${to}`, ...check2.paths]);
  const D = (p) => m.get(p) ?? null, prefs = D(prefsPath), now = Date.now(), fresh = (t) => typeof t === "number" && Math.abs(now - t) < FRESH;
  const facts = check2.facts(D, fresh);
  if (!facts) return "not true";
  if (D(`waveBlocks/${to}_${from}`) || restrictionOf(D(`users/${from}`)).blocked || restrictionOf(D(`users/${to}`)).blocked) return "refused";
  if (isOff(prefs, how.kind)) return "switched off";
  if (hosting(D(`liveRooms/${to}`), now)) return "live now";
  if (facts.mustFollow && !await db.get(`follows/${to}_${facts.mustFollow}`)) return "can't open it";
  try {
    memRate(`push:${from}:${to}`, "pushPair");
  } catch {
    return "too many from them";
  }
  if (await db.count1(item, "pushed", { mustExist: true }) !== 1) return "told already";
  if (!await mayRing(ctx, to, how.kind, prefs)) return "too many";
  if (n.type === "message" && prefs?.preview === false) facts.text = "";
  const me = D(`users/${from}`), ids = { id, fromUid: from, postId: n.postId, commentId: n.commentId };
  const sent = await deliver(ctx, devices, message(ctx, n.type, { ...ids, name: who(me), ...facts }, to, { icon: me?.avatar, badge: await unreadOf(ctx, to) }), how);
  return `sent ${sent.filter((r) => r.ok).length}`;
}
async function opSend(ctx) {
  const to = needUid(ctx.body.to), id = String(ctx.body.id || "");
  if (to === ctx.uid || !DOC_ID2.test(id)) throw fail(400, "bad_request");
  ctx.defer(fromLegend(ctx, to, id).then((r) => ctx.log(`${id}: ${r}`)));
  return {};
}
function pushNotices(env, c, H, request, items) {
  const list = items.filter((x) => pushType(x.type)).slice(0, 20);
  if (!list.length || !c.defer) return;
  c.defer((async () => {
    const ctx = await context(env, c, H, request);
    for (const { to, type, n, by } of list) {
      const how = pushType(type), devices = (await devicesOf(ctx, [to])).get(to) || [];
      if (!devices.length) continue;
      const [m, badge] = await Promise.all([ctx.db.getMany([`pushPrefs/${to}`, `users/${to}`, `liveRooms/${to}`]), unreadOf(ctx, to)]);
      const prefs = m.get(`pushPrefs/${to}`);
      if (isOff(prefs, how.kind) || hosting(m.get(`liveRooms/${to}`), Date.now()) || how.kind !== "team" && restrictionOf(m.get(`users/${to}`)).blocked) continue;
      if (!await mayRing(ctx, to, how.kind, prefs)) continue;
      const sent = await deliver(ctx, devices, message(ctx, type, { ...n, ...by ? { name: who(by) } : {} }, to, { icon: by?.avatar, badge }), how);
      ctx.log(`${type}: sent ${sent.filter((r) => r.ok).length}`);
    }
  })());
}
function fit(people, wants) {
  const send2 = [];
  for (let i = 0; i < people.length; i++) {
    const d = wants(people[i]);
    if (send2.length && send2.length + d.length > SENDS) return [i, send2];
    send2.push(...d);
  }
  return [people.length, send2];
}
async function opLive(ctx) {
  const { db, f, uid, now } = ctx, state = `pushLives/${uid}`;
  const m = await db.getMany([`liveRooms/${uid}`, `users/${uid}`, state, `pushPrefs/${uid}`]);
  const room = m.get(`liveRooms/${uid}`), me = m.get(`users/${uid}`), was = m.get(state);
  if (!liveOn(room) || !num2(room?.startedAt)) throw fail(409, "not_live");
  if (restrictionOf(me).blocked) throw fail(403, "account_restricted");
  if (m.get(`pushPrefs/${uid}`)?.tell === false) return { done: true };
  const live = room.startedAt, same2 = was?.live === live;
  if (same2 && was.done) return { done: true };
  if (!same2 && now - live > LIVE_START) return { done: true };
  if (!same2 && was && now - num2(was.at) < LIVE_QUIET) {
    await db.commit([db.set(state, { live, at: was.at, after: null, done: true })]);
    return { done: true };
  }
  const after = same2 ? was.after || null : null;
  const page = await db.query({ from: "follows", where: f.eq("followee", uid), orderBy: [["__name__", "ASCENDING"]], limit: FOLLOWERS, ...after ? { startAfter: [{ ref: `follows/${after}` }] } : {} });
  const people = page.map((e) => String(e.follower || ""));
  const [devices, mine, theirs] = !people.length ? [/* @__PURE__ */ new Map(), [], []] : await Promise.all([
    devicesOf(ctx, [...new Set(people.filter(Boolean))]),
    db.query({ from: "waveBlocks", where: f.eq("blockerId", uid), limit: 1e3 }),
    db.query({ from: "waveBlocks", where: f.eq("blockedId", uid), limit: 1e3 })
  ]);
  const prefs = devices.size ? await db.getMany([...devices.keys()].map((u) => `pushPrefs/${u}`)) : /* @__PURE__ */ new Map();
  const apart = /* @__PURE__ */ new Set([...mine.map((b) => b.blockedId), ...theirs.map((b) => b.blockerId), uid, ""]);
  const [n, send2] = fit(people, (u) => apart.has(u) || isOff(prefs.get(`pushPrefs/${u}`), "live") ? [] : devices.get(u) || []);
  const done = n === people.length && page.length < FOLLOWERS;
  const mineNow = await db.tx([state], (D) => {
    const s = D(state), moved = [s, was].map((x) => x ? [x.live, x.at, x.after || null, !!x.done].join() : "");
    return moved[0] !== moved[1] ? { writes: [], result: false } : { writes: [db.set(state, { live, at: same2 ? num2(was.at) : now, after: n ? page[n - 1]._id : after, done })], result: true };
  });
  if (!mineNow) return { done: false };
  const title = str(room.title, 100), name = str(me?.displayName || room.hostName || "A Legend", 60);
  const inLists = people.slice(0, n).filter((u) => !apart.has(u) && /^[A-Za-z0-9_-]{1,128}$/.test(u));
  await db.commit(inLists.map((u) => db.set(`notifications/${u}/items/live_${uid}`, {
    type: "live",
    fromUid: uid,
    fromName: name,
    fromAvatar: str(me?.avatar, 1e3),
    fromUsername: str(me?.username || me?.usernameLower, 40),
    hostUid: uid,
    title,
    read: false
  }, { serverTime: ["ts"] })));
  const sent = await deliver(ctx, send2, message(ctx, "live", { id: `live_${uid}`, fromUid: uid, name: who(me || { displayName: name }), title }, "", { icon: me?.avatar }), pushType("live"));
  ctx.log(`live: ${inLists.length} told, sent ${sent.filter((r) => r.ok).length}`);
  return { done };
}
async function pushBroadcast(env, c, H, request, id, { everyone }) {
  const ctx = await context(env, c, H, request), { db } = ctx, path = `adminBroadcasts/${id}`;
  const b = await db.get(path);
  if (!b) throw fail(404, "not_found");
  if (b.audience === "all" && !everyone) throw fail(403, "forbidden", { perm: "notify.announce" });
  const at2 = b.push?.at ?? (b.audience === "all" ? "" : 0);
  if (b.push?.done) return { done: true };
  if (ctx.now - num2(b.createdAt) > 36e5) return { done: true };
  let send2, next, done;
  if (b.audience === "all") {
    const rows = await db.query({ from: "pushDevices", orderBy: [["__name__", "ASCENDING"]], limit: SENDS, ...at2 ? { startAfter: [{ ref: devicePath(at2) }] } : {} });
    const prefs = rows.length ? await db.getMany(rows.map((d) => `pushPrefs/${d.uid}`)) : /* @__PURE__ */ new Map();
    send2 = rows.filter((d) => !isOff(prefs.get(`pushPrefs/${d.uid}`), "team"));
    next = rows.at(-1)?._id || at2;
    done = rows.length < SENDS;
  } else {
    const people = (b.targets || []).slice(at2, at2 + 30);
    const devices = people.length ? await devicesOf(ctx, people) : /* @__PURE__ */ new Map();
    const prefs = devices.size ? await db.getMany([...devices.keys()].map((u) => `pushPrefs/${u}`)) : /* @__PURE__ */ new Map();
    const [n, list] = fit(people, (u) => isOff(prefs.get(`pushPrefs/${u}`), "team") ? [] : devices.get(u) || []);
    send2 = list;
    next = at2 + n;
    done = next >= (b.targets || []).length;
  }
  const ok = await db.tx([path], (D) => D(path) && (D(path).push?.at ?? (b.audience === "all" ? "" : 0)) === at2 && !D(path).push?.done ? { writes: [db.set(path, { push: { at: next, done } }, { merge: true, mustExist: true })], result: true } : { writes: [], result: false });
  if (!ok) return { done: false };
  const sent = await deliver(ctx, send2, message(ctx, "admin", { id: `adm_${id}`, title: b.title, text: b.body, link: b.link }, ""), pushType("admin"));
  ctx.log(`broadcast: sent ${sent.filter((r) => r.ok).length}`);
  return { done };
}
var choices = (prefs) => ({ off: (prefs?.off || []).filter((k) => KIND_IDS.includes(k)), preview: prefs?.preview !== false, tell: prefs?.tell !== false });
async function opStatus(ctx) {
  const { db, uid, body } = ctx, here = body.endpoint ? await deviceId(String(body.endpoint)) : null;
  const [s, prefs, devices] = await Promise.all([serverKey(ctx), db.get(`pushPrefs/${uid}`), devicesOf(ctx, [uid])]);
  const list = (devices.get(uid) || []).sort((a, b) => num2(b.seen) - num2(a.seen));
  return { key: s.publicKey, ...choices(prefs), devices: list.map((d) => ({ id: d._id, name: d.name, at: num2(d.at), seen: num2(d.seen), here: d._id === here })) };
}
async function opDevice(ctx) {
  const { db, uid, now, body } = ctx, sub = body.sub || {};
  const target2 = pushTarget(sub.endpoint, { local: ctx.emu });
  if (!target2) throw fail(400, "bad_endpoint");
  const keys = await pushKeys(sub.keys?.p256dh, sub.keys?.auth);
  if (!keys) throw fail(400, "bad_keys");
  const s = await serverKey(ctx), id = await deviceId(sub.endpoint), old = body.old ? await deviceId(String(body.old)) : null;
  const mine = (await devicesOf(ctx, [uid])).get(uid) || [], known = mine.find((d) => d._id === id);
  if (body.renew === true && !known) return { gone: true, key: s.publicKey };
  const others = mine.filter((d) => d._id !== id && d._id !== old).sort((a, b) => num2(b.seen) - num2(a.seen));
  await db.commit([
    db.set(devicePath(id), { uid, e: sub.endpoint, ...keys, vk: s.mark, name: str(body.name, 40) || "This device", at: num2(known?.at) || now, seen: now, ...body.app === true ? { b: true } : {} }),
    ...[...mine.filter((d) => d._id === old && d._id !== id), ...others.slice(MAX_DEVICES - 1)].map((d) => db.del(devicePath(d._id)))
  ]);
  return { id, key: s.publicKey, ...choices(await db.get(`pushPrefs/${uid}`)) };
}
async function opRemove2(ctx) {
  const { db, uid, body } = ctx, id = body.endpoint ? await deviceId(String(body.endpoint)) : String(body.id || "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw fail(400, "bad_request");
  const d = await db.get(devicePath(id));
  if (d && d.uid === uid) await db.commit([db.del(devicePath(id))]);
  return {};
}
async function opPrefs(ctx) {
  const { db, uid, body } = ctx, patch = {};
  if (body.off !== void 0) {
    if (!Array.isArray(body.off) || body.off.length > PUSH_KINDS.length || !body.off.every((k) => KIND_IDS.includes(k))) throw fail(400, "bad_request", { field: "off" });
    patch.off = [...new Set(body.off)];
  }
  for (const k of ["preview", "tell"]) if (body[k] !== void 0) {
    if (typeof body[k] !== "boolean") throw fail(400, "bad_request", { field: k });
    patch[k] = body[k];
  }
  if (!Object.keys(patch).length) throw fail(400, "bad_request");
  await db.commit([db.set(`pushPrefs/${uid}`, patch, { merge: true })]);
  return choices(await db.get(`pushPrefs/${uid}`));
}
async function opTest(ctx) {
  const d = await ctx.db.get(devicePath(await deviceId(String(ctx.body.endpoint || ""))));
  if (!d || d.uid !== ctx.uid) return { result: "gone" };
  const msg = { v: 1, type: "test", title: "Notifications are on", body: "LEGENDS tells you here about messages, lives and more.", path: "/settings", tag: "test", at: Date.now(), ring: 1, show: 1 };
  const [r] = await deliver(ctx, [d], msg, { ttl: 60, urgency: "high" });
  return { result: r.ok ? "sent" : r.gone ? "gone" : "failed", status: r.status };
}
async function context(env, c, H, request, more = {}) {
  const db = makeDb(env, c, H, await H.serviceToken(env)), emu = H.isEmu(env);
  return {
    db,
    f: F(H),
    emu,
    now: Date.now(),
    origin: new URL(request.url).origin,
    defer: c.defer,
    pause: emu && env.PUSH_PAUSE_MS ? Number(env.PUSH_PAUSE_MS) : PAUSE,
    log: emu ? (s) => console.log("[push]", s) : () => {
    },
    ...more
  };
}
var OPS3 = {
  status: [opStatus, "read"],
  device: [opDevice, "pushSet"],
  "device/remove": [opRemove2, "pushSet"],
  prefs: [opPrefs, "pushSet"],
  test: [opTest, "pushTest"],
  send: [opSend, "push"],
  live: [opLive, "pushLive"]
};
async function handlePush(request, env, c, H) {
  const op = new URL(request.url).pathname.slice("/legends/push/".length);
  if (!Object.hasOwn(OPS3, op)) return H.json(c, 404, { error: "not_found" });
  try {
    const text = await request.text();
    if (text.length > MAX_JSON3) throw fail(413, "too_large");
    let body;
    try {
      body = JSON.parse(text || "{}");
    } catch {
      throw fail(400, "invalid_json");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "invalid_json");
    const claims = await H.verify(env, c, body.idToken);
    if (!claims) throw fail(401, "unauthenticated");
    const [fn, limit] = OPS3[op];
    memRate(`push:${claims.sub}`, limit);
    let ctx;
    try {
      ctx = await context(env, c, H, request, { uid: claims.sub, body });
    } catch {
      throw fail(500, "not_configured");
    }
    return H.json(c, 200, { ok: true, ...await fn(ctx) });
  } catch (e) {
    if (e.code && e.status) return H.json(c, e.status, { error: e.code, ...e.extra });
    console.error("[legends/push]", op, e.message, e.detail || "");
    return H.json(c, 500, { error: "server_error" });
  }
}

// legends/worker/legends-api.js
var json = (c, status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { ...c.cors, ...c.sec, "Content-Type": "application/json" }
});
var isEmu = (env) => env.LEGENDS_EMULATOR === "1" && !!env.FIRESTORE_EMULATOR_HOST;
var UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
var DOC_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
var USERNAME_RE = /^[a-z0-9_.]{3,24}$/;
function decodePart(p) {
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((p.length + 3) % 4)), (ch) => ch.charCodeAt(0))));
}
async function verify(env, c, idToken) {
  if (typeof idToken !== "string" || idToken.length > 4096) return null;
  if (isEmu(env)) {
    try {
      const [, p] = idToken.split(".");
      const claims = decodePart(p);
      if (claims.aud !== c.projectId || !claims.sub) return null;
      if (claims.firebase?.sign_in_provider === "anonymous") return null;
      if (claims.exp && claims.exp < Date.now() / 1e3) return null;
      return claims;
    } catch {
      return null;
    }
  }
  return c.verifyIdToken(idToken, c.projectId);
}
var dbRoot = (env, c) => `projects/${c.projectId}/databases/(default)/documents`;
var apiBase = (env) => isEmu(env) ? `http://${env.FIRESTORE_EMULATOR_HOST}/v1/` : "https://firestore.googleapis.com/v1/";
var DATASTORE_SCOPE = "https://www.googleapis.com/auth/datastore";
var saTokens = /* @__PURE__ */ new Map();
var serviceToken = (env) => serviceTokenFor(env, DATASTORE_SCOPE);
async function serviceTokenFor(env, scope) {
  if (isEmu(env)) return "owner";
  const saToken = saTokens.get(scope);
  if (saToken && saToken.exp > Date.now() + 6e4) return saToken.token;
  const email = env.WAVE_SA_CLIENT_EMAIL, pem = env.WAVE_SA_PRIVATE_KEY;
  if (!email || !pem) throw Object.assign(new Error("not_configured"), { status: 500 });
  const now = Math.floor(Date.now() / 1e3);
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc2 = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc2({ alg: "RS256", typ: "JWT" })}.${enc2({
    iss: email,
    sub: email,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
    scope
  })}`;
  const der = Uint8Array.from(atob(pem.replace(/\\n/g, "\n").replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "")), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der.buffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${input}.${b64url(sig)}`
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw Object.assign(new Error("service_auth_failed"), { status: 500 });
  saTokens.set(scope, { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1e3 });
  return d.access_token;
}
function enc(v) {
  if (v === null || v === void 0) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: encFields(v) } };
}
var encFields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
function dec(v) {
  if (!v) return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return Date.parse(v.timestampValue);
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(dec);
  if ("mapValue" in v) return decFields(v.mapValue.fields || {});
  if ("referenceValue" in v) return v.referenceValue;
  return null;
}
var decFields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, dec(v)]));
async function fs(env, c, method, path, body, bearer) {
  const r = await fetch(`${apiBase(env)}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: body ? JSON.stringify(body) : void 0
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error?.status || `firestore_${r.status}`), { status: r.status, fsStatus: d.error?.status, detail: d.error?.message });
  return d;
}
async function getAsUser(env, c, path, idToken) {
  try {
    const d = await fs(env, c, "GET", `${dbRoot(env, c)}/${path}`, null, idToken);
    return decFields(d.fields);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}
function setDoc(env, c, path, data, { merge = false, mustNotExist = false, inc = {}, serverTime = [] } = {}) {
  const w = { update: { name: `${dbRoot(env, c)}/${path}`, fields: encFields(data) } };
  if (merge) w.updateMask = { fieldPaths: Object.keys(data) };
  if (mustNotExist) w.currentDocument = { exists: false };
  const t = [
    ...Object.entries(inc).map(([f, n]) => ({ fieldPath: f, increment: enc(n) })),
    ...serverTime.map((f) => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" }))
  ];
  if (t.length) w.updateTransforms = t;
  return w;
}
var autoId2 = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
var lkHttp = (env) => (env.LIVEKIT_URL || "").replace("wss://", "https://").replace("ws://", "http://");
async function handleLiveKitToken(request, env, c) {
  if (request.method !== "POST") return json(c, 405, { error: "method_not_allowed" });
  const lkMissing = ["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVEKIT_URL"].filter((k) => !env[k]);
  if (lkMissing.length) return json(c, 500, { error: "LiveKit credentials not configured", missing: lkMissing });
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: "invalid_json" });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: "unauthenticated" });
  const uid = claims.sub;
  const m = /^legends_([A-Za-z0-9_-]{1,128})$/.exec(body.roomName || "");
  if (!m) return json(c, 400, { error: "invalid_room" });
  const hostUid = m[1];
  let canPublish = false;
  if (body.canPublish) {
    if (hostUid === uid) canPublish = true;
    else {
      const room = await getAsUser(env, c, `liveRooms/${hostUid}`, body.idToken).catch(() => null);
      canPublish = !!(room && room.status === "live" && room.seats && room.seats[uid]);
    }
    if (!canPublish) return json(c, 403, { error: "not_on_stage" });
  }
  const now = Math.floor(Date.now() / 1e3);
  const token = await c.signLiveKitJwt(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    iss: env.LIVEKIT_API_KEY,
    sub: uid,
    iat: now,
    nbf: now,
    exp: now + 6 * 3600,
    name: (claims.name || "").slice(0, 60) || uid,
    video: { room: body.roomName, roomJoin: true, canSubscribe: true, canPublish, canPublishData: canPublish }
  });
  return json(c, 200, { token, url: env.LIVEKIT_URL, identity: uid, canPublish });
}
async function lkAdmin(env, c, room, method, payload) {
  const now = Math.floor(Date.now() / 1e3);
  const jwt = await c.signLiveKitJwt(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    iss: env.LIVEKIT_API_KEY,
    sub: "legends-server",
    iat: now,
    nbf: now,
    exp: now + 60,
    video: { room, roomAdmin: true }
  });
  const r = await fetch(`${lkHttp(env)}/twirp/livekit.RoomService/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify(payload)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.msg || `livekit_${r.status}`), { status: r.status, code: d.code });
  return d;
}
async function handleModerate(request, env, c) {
  const lkMissing = ["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVEKIT_URL"].filter((k) => !env[k]);
  if (lkMissing.length) return json(c, 500, { error: "not_configured", missing: lkMissing });
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: "invalid_json" });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: "unauthenticated" });
  const { action, targetUid } = body;
  if (!UID_RE.test(targetUid || "") || targetUid === claims.sub) return json(c, 400, { error: "invalid_target" });
  const room = `legends_${claims.sub}`;
  try {
    if (action === "remove") {
      await lkAdmin(env, c, room, "RemoveParticipant", { room, identity: targetUid });
    } else if (action === "mute") {
      const p = await lkAdmin(env, c, room, "GetParticipant", { room, identity: targetUid });
      const audio = (p.tracks || []).filter((t) => t.type === "AUDIO" || t.type === 0 || t.source === "MICROPHONE");
      for (const t of audio) await lkAdmin(env, c, room, "MutePublishedTrack", { room, identity: targetUid, track_sid: t.sid, muted: true });
    } else return json(c, 400, { error: "invalid_action" });
  } catch (e) {
    if (e.code === "not_found" || e.status === 404) return json(c, 404, { error: "not_in_room" });
    return json(c, 502, { error: "livekit_error", message: e.message });
  }
  return json(c, 200, { ok: true });
}
async function testCoinsActive(env, c, root, transaction, bearer, uid, D) {
  const ent = D.ent;
  if (!ent || ent.unlimitedGiftCoins !== true || D.settings?.testCoinsEnabled === false) return false;
  const name = String(ent.username || "").trim().replace(/^@/, "").toLowerCase();
  const profileName = String(D.sender?.usernameLower || D.sender?.username || "").toLowerCase();
  if (!USERNAME_RE.test(name) || name !== profileName) return false;
  const got = await fs(env, c, "POST", `${root}:batchGet`, { documents: [`${root}/usernames/${name}`], transaction }, bearer);
  const owner = got.find((x) => x.found)?.found;
  return !!owner && decFields(owner.fields).uid === uid;
}
async function handleGift(request, env, c) {
  const body = await request.json().catch(() => null);
  if (!body) return json(c, 400, { error: "invalid_json" });
  const claims = await verify(env, c, body.idToken);
  if (!claims) return json(c, 401, { error: "unauthenticated" });
  const uid = claims.sub;
  const { giftId, recipientUid, context: context2 = {}, clientTxId } = body;
  const wantTest = body.mode === "test";
  const builtIn = GIFTS.find((g) => g.id === giftId);
  if (!builtIn && !/^[a-z0-9_]{3,40}$/.test(giftId || "")) return json(c, 400, { error: "unknown_gift" });
  if (!UID_RE.test(recipientUid || "")) return json(c, 400, { error: "invalid_recipient" });
  if (recipientUid === uid) return json(c, 400, { error: "self_gift" });
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientTxId || "")) return json(c, 400, { error: "invalid_tx" });
  if (!["post", "live", "battle", "profile"].includes(context2.type) || !DOC_ID_RE.test(context2.id || "")) return json(c, 400, { error: "invalid_context" });
  if (context2.type === "battle" && !DOC_ID_RE.test(context2.battleId || "")) return json(c, 400, { error: "invalid_context" });
  if (!isEmu(env) && (!env.WAVE_SA_CLIENT_EMAIL || !env.WAVE_SA_PRIVATE_KEY)) return json(c, 500, { error: "not_configured" });
  let bearer;
  try {
    bearer = await serviceToken(env);
  } catch (e) {
    return json(c, 500, { error: e.message });
  }
  const root = dbRoot(env, c);
  const txId = `lg_${uid}_${clientTxId}`;
  const testTxId = `test_${uid}_${clientTxId}`;
  const paths = {
    tx: `giftTransactions/${txId}`,
    cat: `giftCatalog/${giftId}`,
    wallet: `wallets/${uid}`,
    sender: `users/${uid}`,
    recipient: `users/${recipientUid}`,
    blockA: `waveBlocks/${recipientUid}_${uid}`,
    blockB: `waveBlocks/${uid}_${recipientUid}`,
    settings: "platformSettings/gifts",
    earnR: `creatorEarnings/${recipientUid}`,
    ent: `testEntitlements/${uid}`,
    testTx: `testGiftTransactions/${uid}/gifts/${testTxId}`
  };
  if (context2.type === "post") paths.post = `videos/${context2.id}`;
  if (context2.type === "live" || context2.type === "battle") paths.room = `liveRooms/${context2.id}`;
  if (paths.room && recipientUid !== context2.id) paths.earnH = `creatorEarnings/${context2.id}`;
  if (context2.type === "battle") paths.battle = `battles/${context2.battleId}`;
  if (context2.type === "battle" && recipientUid !== context2.id) paths.recipientRoom = `liveRooms/${recipientUid}`;
  let retryOf = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, Math.min(1500, 60 * 2 ** attempt) * Math.random()));
    const { transaction } = await fs(env, c, "POST", `${root}:beginTransaction`, retryOf ? { options: { readWrite: { retryTransaction: retryOf } } } : {}, bearer);
    retryOf = transaction;
    const got = await fs(env, c, "POST", `${root}:batchGet`, { documents: Object.values(paths).map((p) => `${root}/${p}`), transaction }, bearer);
    const byName = new Map(got.filter((x) => x.found).map((x) => [x.found.name, decFields(x.found.fields)]));
    const D = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, byName.get(`${root}/${p}`) || null]));
    const rollback = () => fs(env, c, "POST", `${root}:rollback`, { transaction }, bearer).catch(() => {
    });
    const fail2 = async (status, error, extra = {}) => {
      await rollback();
      return json(c, status, { error, ...extra });
    };
    if (D.tx) {
      await rollback();
      return json(c, 200, { ok: true, duplicate: true, txId, balance: D.wallet?.shadowCoins ?? null });
    }
    if (D.testTx) {
      await rollback();
      return json(c, 200, { ok: true, duplicate: true, txId: testTxId, test: true, balance: null });
    }
    if (D.settings && D.settings.enabled === false) return fail2(403, "gifting_disabled");
    const custom = !builtIn && D.cat?.custom === true && !D.cat.deleted && typeof D.cat.coins === "number" && D.cat.coins >= 1;
    if (!builtIn && !custom) return fail2(400, "unknown_gift");
    if (D.cat && (D.cat.enabled === false || D.cat.deleted === true)) return fail2(400, "gift_disabled");
    const catName = typeof D.cat?.name === "string" && D.cat.name.trim() ? D.cat.name.trim().slice(0, 40) : null;
    const base = builtIn ? { ...builtIn, name: catName || builtIn.name } : { id: giftId, name: catName || giftId, coins: Math.floor(D.cat.coins), tier: D.cat.tier || 1 };
    if (restrictionOf(D.sender).blocked) return fail2(403, "account_restricted");
    const price = typeof D.cat?.coins === "number" && D.cat.coins > 0 ? Math.max(1, Math.floor(D.cat.coins)) : base.coins;
    if (!D.recipient) return fail2(404, "recipient_not_found");
    if (D.blockA || D.blockB) return fail2(403, "blocked");
    if (isBlocked(D.room, uid)) return fail2(403, "blocked");
    const test = await testCoinsActive(env, c, root, transaction, bearer, uid, D);
    if (wantTest && !test) return fail2(403, "test_coins_unavailable");
    if (!test && !GIFTING_OPEN && env.GIFTING_OPEN_FOR_TESTS !== "1") return fail2(403, "gifting_disabled");
    const balance = typeof D.wallet?.shadowCoins === "number" ? D.wallet.shadowCoins : 0;
    if (!test && balance < price) return fail2(402, "insufficient_coins", { balance, price });
    let side = null;
    if (context2.type === "profile" && context2.id !== recipientUid) return fail2(400, "bad_context");
    if (context2.type === "post" && (!D.post || D.post.creatorId !== recipientUid)) return fail2(400, "bad_context");
    if (context2.type === "live") {
      const r = D.room;
      const on = r && (r.status ? r.status === "live" : r.isLive === true);
      if (!r) return fail2(400, "bad_context", { reason: "live_not_found" });
      if (!on) return fail2(400, "bad_context", { reason: "live_not_on" });
      if (!((r.hostId || context2.id) === recipientUid || r.seats?.[recipientUid])) return fail2(400, "bad_context", { reason: "recipient_not_in_live" });
    }
    const stage = context2.type === "battle" && D.battle?.kind === "stage";
    if (context2.type === "battle") {
      const b = D.battle, now = Date.now();
      if (!b || b.status !== "active" || now < b.startsAt || now > b.endsAt + 2e3) return fail2(409, "battle_not_running");
      if (stage) {
        const r = D.room, on = r && (r.status ? r.status === "live" : r.isLive === true);
        if (context2.id !== b.room || !on) return fail2(400, "bad_context", { reason: "live_not_on" });
        if (!b.teamOf?.[recipientUid]) return fail2(400, "bad_context", { reason: "recipient_not_in_battle" });
        side = String(b.teamOf[recipientUid]);
      } else if (b.kind === "hosts") {
        const inIt = (u) => (b.participants || []).includes(u) && !(b.removed || []).includes(u);
        if (!D.room || !inIt(recipientUid) || !(b.participants || []).includes(context2.id)) return fail2(400, "bad_context", { reason: "recipient_not_in_battle" });
      } else {
        if (recipientUid !== b.a && recipientUid !== b.b) return fail2(400, "bad_context");
        if (!D.room || context2.id !== b.a && context2.id !== b.b) return fail2(400, "bad_context");
        side = recipientUid === b.a ? "A" : "B";
      }
    }
    const senderName = D.sender?.displayName || "A Legend", senderAvatar = D.sender?.avatar || "";
    const senderUsername = String(D.sender?.username || D.sender?.usernameLower || "");
    const recipientName = D.recipient.displayName || "Legend";
    const isLive = context2.type === "live" || context2.type === "battle";
    const writes = [];
    let newBalance = null;
    if (test) {
      writes.push(setDoc(env, c, paths.testTx, {
        label: "TEST",
        test: true,
        status: "TEST_COMPLETED",
        currency: "TEST_COINS",
        txId: testTxId,
        senderId: uid,
        senderName,
        senderUsername,
        recipientId: recipientUid,
        recipientName,
        recipientUsername: String(D.recipient.username || D.recipient.usernameLower || ""),
        giftId,
        giftName: base.name,
        giftTier: base.tier || null,
        coinValue: price,
        contentType: context2.type,
        contentId: context2.id,
        liveId: isLive ? context2.id : null,
        liveStartedAt: isLive && D.room?.startedAt ? new Date(D.room.startedAt) : null,
        battleId: context2.battleId || null,
        side,
        note: "TEST gift: no coins were spent and the recipient received no coins or earnings."
      }, { mustNotExist: true, serverTime: ["createdAt"] }));
    } else {
      const duel = context2.type === "battle" && !stage;
      const roomId = duel ? recipientUid : context2.id, room = duel && recipientUid !== context2.id ? D.recipientRoom : D.room;
      const hostUid = duel ? recipientUid : isLive ? room.hostId || context2.id : null;
      const box = !isLive ? "direct" : recipientUid === hostUid ? "host" : "guest";
      let earnH = D.earnH;
      if (box === "guest" && hostUid !== context2.id) {
        const path = `${root}/creatorEarnings/${hostUid}`;
        const x = (await fs(env, c, "POST", `${root}:batchGet`, { documents: [path], transaction }, bearer)).find((y) => y.found);
        earnH = x ? decFields(x.found.fields) : null;
      }
      const share = giftWrites((path, data, opts) => setDoc(env, c, path, data, opts), {
        txId,
        box,
        price,
        uid,
        senderName,
        recipientUid,
        recipientName,
        hostUid,
        hostName: box === "host" ? recipientName : room?.hostName || "",
        roomId,
        liveTitle: room?.title || "",
        liveStartedAt: room?.startedAt || null,
        slot: room?.seats?.[recipientUid]?.slot,
        giftId,
        giftName: base.name,
        battleId: context2.battleId || null
      }, D.earnR, earnH);
      newBalance = balance - price;
      writes.push(
        setDoc(env, c, paths.wallet, { uid, shadowCoins: newBalance }, { merge: true, inc: { totalSpent: price }, serverTime: ["lastGiftAt"] }),
        ...share.writes,
        setDoc(env, c, paths.tx, {
          txId,
          senderId: uid,
          senderName,
          senderAvatar,
          recipientId: recipientUid,
          creatorId: recipientUid,
          recipientName,
          giftId,
          giftName: base.name,
          coinAmount: price,
          ...share.tx,
          contentType: context2.type,
          contentId: context2.id,
          postId: context2.type === "post" ? context2.id : null,
          battleId: context2.battleId || null,
          side,
          isLive,
          source: "legends",
          status: "completed"
        }, { mustNotExist: true, serverTime: ["createdAt"] }),
        setDoc(env, c, paths.recipient, {}, { merge: true, inc: { giftCoinsReceived: price } })
      );
      if (context2.type === "post") writes.push(setDoc(env, c, paths.post, {}, { merge: true, inc: { giftCoins: price } }));
    }
    const amount = test ? { test: true, testValue: price } : { coins: price };
    writes.push(setDoc(env, c, `notifications/${recipientUid}/items/${autoId2()}`, {
      type: "gift",
      fromUid: uid,
      fromName: senderName,
      fromAvatar: senderAvatar,
      fromUsername: senderUsername,
      read: false,
      giftId,
      giftName: base.name,
      ...amount,
      ...context2.type === "post" ? { postId: context2.id } : context2.type === "profile" ? {} : { hostUid: context2.id },
      ...context2.battleId ? { battleId: context2.battleId } : {}
    }, { serverTime: ["ts"] }));
    const chatLine = {
      type: "gift",
      userId: uid,
      name: senderName,
      username: senderUsername,
      avatar: senderAvatar,
      giftId,
      giftName: base.name,
      ...amount,
      toUid: recipientUid,
      toName: recipientName,
      text: `sent ${base.name}${test ? " (TEST)" : ""}`,
      ...side ? { side } : {}
    };
    if (context2.type === "live") writes.push(setDoc(env, c, `liveRooms/${context2.id}/liveMessages/${autoId2()}`, chatLine, { serverTime: ["createdAt"] }));
    if (stage) {
      writes.push(setDoc(env, c, `liveRooms/${context2.id}/liveMessages/${autoId2()}`, chatLine, { serverTime: ["createdAt"] }));
    } else if (context2.type === "battle") {
      for (const host of D.battle.kind === "hosts" ? D.battle.participants : [D.battle.a, D.battle.b]) writes.push(setDoc(env, c, `liveRooms/${host}/liveMessages/${autoId2()}`, chatLine, { serverTime: ["createdAt"] }));
    }
    const statRoom = context2.type === "live" || stage || recipientUid === context2.id ? paths.room : D.recipientRoom ? paths.recipientRoom : null;
    if (isLive && statRoom) writes.push(setDoc(env, c, statRoom, {}, { merge: true, inc: { giftCount: 1 } }));
    try {
      await fs(env, c, "POST", `${root}:commit`, { writes, transaction }, bearer);
      if (!isLive) pushNotices(env, c, ADMIN_HELPERS, request, [{ to: recipientUid, type: "gift", by: D.sender, n: { fromUid: uid, giftName: base.name, ...amount, ...context2.type === "post" ? { postId: context2.id } : {} } }]);
      return json(c, 200, { ok: true, txId: test ? testTxId : txId, test, balance: newBalance, coins: price, side });
    } catch (e) {
      if (e.fsStatus === "ABORTED" || e.status === 409) continue;
      if (e.fsStatus === "ALREADY_EXISTS") return json(c, 200, { ok: true, duplicate: true, txId: test ? testTxId : txId, test, ...test ? { balance: null } : {} });
      console.error("[legends/gift] commit failed", e.message, e.detail);
      return json(c, 500, { error: "gift_failed", reason: String(e.fsStatus || e.status || "commit_failed") });
    }
  }
  return json(c, 503, { error: "busy", message: "Too many gifts at once \u2014 try again." });
}
var UPLOAD_FOLDERS = /* @__PURE__ */ new Set(["posts", "avatars", "covers", "thumbnails", "dm"]);
var IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
var MAX_IMAGE_BYTES = 10 * 1024 * 1024;
async function handleUpload(request, env, c) {
  if (!env.BUCKET) return json(c, 503, { error: "not_configured", message: "R2 bucket binding BUCKET is missing on the Worker." });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("multipart/form-data")) return json(c, 400, { error: "expected_multipart" });
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > MAX_IMAGE_BYTES + 64 * 1024) return json(c, 413, { error: "too_large", message: "Images must be under 10 MB." });
  let form;
  try {
    form = await request.formData();
  } catch {
    return json(c, 400, { error: "bad_form" });
  }
  const claims = await verify(env, c, form.get("idToken"));
  if (!claims) return json(c, 401, { error: "unauthorized" });
  const folder = String(form.get("folder") || "");
  if (!UPLOAD_FOLDERS.has(folder)) return json(c, 400, { error: "bad_folder" });
  const refused = await uploadRefusal(env, c, claims.sub, form.get("idToken"));
  if (refused) return json(c, 403, { error: refused, message: refused === "uploads_disabled" ? "Uploads are paused by the LEGENDS team right now." : "Your account is restricted, so you can't upload right now." });
  const file = form.get("file");
  if (!file || typeof file === "string") return json(c, 400, { error: "no_file" });
  const type = (file.type || "").split(";")[0].trim().toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) return json(c, 415, { error: "unsupported_type", message: "Only JPEG, PNG, WebP or GIF images." });
  if (file.size > MAX_IMAGE_BYTES) return json(c, 413, { error: "too_large", message: "Images must be under 10 MB." });
  const key = `legends/${folder}/${claims.sub}/${Date.now()}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${ext}`;
  await env.BUCKET.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" },
    customMetadata: { uploaderUid: claims.sub, app: "legends", folder }
  });
  return json(c, 200, { url: `${new URL(request.url).origin}/${key}`, key });
}
async function uploadRefusal(env, c, uid, idToken) {
  try {
    const [u, features] = await Promise.all([getAsUser(env, c, `users/${uid}`, idToken), getAsUser(env, c, "siteSettings/features", idToken)]);
    if (restrictionOf(u).blocked) return "account_restricted";
    if (features?.uploads === false) return "uploads_disabled";
  } catch (e) {
    console.warn("[legends/upload] restriction check skipped", e.message);
  }
  return null;
}
var STUN_SERVERS = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
async function handleIce(request, env, c) {
  const body = await request.json().catch(() => ({}));
  if (!await verify(env, c, body.idToken)) return json(c, 401, { error: "unauthorized" });
  const cloud = cloudVideoReady(env);
  if (!relayReady(env)) return json(c, 200, { iceServers: STUN_SERVERS, turn: false, cloud });
  try {
    return json(c, 200, { iceServers: [...STUN_SERVERS, ...await relayServers(env)], turn: true, cloud });
  } catch (e) {
    console.warn("[legends] turn", e.message);
    return json(c, 200, { iceServers: STUN_SERVERS, turn: false, cloud });
  }
}
var MEDIA_HELPERS = { json, verify, getAsUser, fs, dbRoot, apiBase, decFields, isEmu };
var ADMIN_HELPERS = { json, verify, getAsUser, fs, dbRoot, apiBase, enc, encFields, decFields, isEmu, serviceToken, serviceTokenFor, pushNotices, pushBroadcast };
var MEMBER_PATHS = /* @__PURE__ */ new Set(["/legends/ping", "/legends/account/status", "/legends/appeal", "/legends/announcement/seen", "/legends/earnings"]);
var checkMediaAccess2 = (request, env, key, c) => checkMediaAccess(request, env, key, c, MEDIA_HELPERS);
var legendsTimer = (env, c) => countUsage(env, c, ADMIN_HELPERS);
async function handleLegends(request, env, c) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/legends/")) return null;
  if (["GET", "HEAD", "DELETE"].includes(request.method)) return null;
  if (request.method !== "POST") return json(c, 405, { error: "method_not_allowed" });
  try {
    if (path === "/legends/gift") return await handleGift(request, env, c);
    if (path === "/legends/live/moderate") return await handleModerate(request, env, c);
    if (path.startsWith("/legends/live/mod/")) return await handleLiveMod(request, env, c, ADMIN_HELPERS);
    if (path === "/legends/upload") return await handleUpload(request, env, c);
    if (path === "/legends/ice") return await handleIce(request, env, c);
    if (path.startsWith("/legends/rtc/")) return await handleRtc(request, env, c, ADMIN_HELPERS);
    if (path.startsWith("/legends/media/")) return await handleMedia(request, env, c, MEDIA_HELPERS);
    if (path.startsWith("/legends/push/")) return await handlePush(request, env, c, ADMIN_HELPERS);
    if (path.startsWith("/legends/admin/")) return await handleAdmin(request, env, c, ADMIN_HELPERS);
    if (MEMBER_PATHS.has(path)) return await handleMemberEndpoints(request, env, c, ADMIN_HELPERS);
  } catch (e) {
    console.error("[legends]", path, e.message, e.detail || "");
    return json(c, e.status === 500 ? 500 : 502, { error: "server_error", message: e.message });
  }
  return json(c, 404, { error: "not_found" });
}

// wave-worker.js
var MAX_SIZE_IMAGE = 10 * 1024 * 1024;
var MAX_SIZE_VIDEO = 2048 * 1024 * 1024;
var MAX_SIZE_AUDIO = 200 * 1024 * 1024;
var WAVE_PROJECT_ID = "shadow-nexus-wave";
var ALLOWED_ORIGINS = [
  "https://shadowfirelive.com",
  "https://www.shadowfirelive.com",
  "https://shadow-nexus-wave.web.app",
  "https://shadow-nexus-wave.firebaseapp.com",
  "https://shadownexussocial.online",
  "https://www.shadownexussocial.online",
  "https://waveshadownexussocial.online",
  "http://localhost",
  "http://127.0.0.1"
];
function isAllowedType(mime) {
  if (!mime) return false;
  const m = mime.toLowerCase().split(";")[0].trim();
  return m.startsWith("image/") || m.startsWith("video/") || m.startsWith("audio/") || m === "application/octet-stream";
}
var LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
function isAllowedOrigin(origin) {
  return !!origin && (ALLOWED_ORIGINS.includes(origin) || LOCAL_ORIGIN_RE.test(origin));
}
function corsHeaders(origin) {
  const allowed = isAllowedOrigin(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-User-UID, Upload-Offset, Upload-Length, Tus-Resumable, Range",
    // Content-Range lets the app read a byte range of a video (clip cutting, seeking).
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, ETag",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}
function securityHeaders() {
  return {
    // Prevent MIME sniffing
    "X-Content-Type-Options": "nosniff",
    // Block pages from being embedded in iframes (clickjacking)
    "X-Frame-Options": "DENY",
    // XSS protection for older browsers
    "X-XSS-Protection": "1; mode=block",
    // Rate-limit hint (actual limits enforced via Cloudflare dashboard WAF rules)
    "X-RateLimit-Limit": "100",
    "X-RateLimit-Window": "60",
    // CDN hint — vary caching per origin
    "Vary": "Origin",
    // Strict-Transport-Security (HTTPS only)
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    // Referrer policy
    "Referrer-Policy": "strict-origin-when-cross-origin"
  };
}
function mergeHeaders(...objs) {
  return Object.assign({}, ...objs);
}
function mimeFromExt(filename) {
  const ext = (filename || "").split(".").pop().toLowerCase();
  const map = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    mp4: "video/mp4",
    mov: "video/quicktime",
    avi: "video/x-msvideo",
    mkv: "video/x-matroska",
    m4v: "video/mp4",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    wav: "audio/wav",
    flac: "audio/flac",
    opus: "audio/ogg",
    webm: "audio/webm"
  };
  return map[ext] || null;
}
async function verifyUploaderToken(env, idToken) {
  if (env.LEGENDS_EMULATOR === "1" && env.FIRESTORE_EMULATOR_HOST) {
    try {
      const p = (idToken || "").split(".")[1];
      const c = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((p.length + 3) % 4)));
      return c.aud === WAVE_PROJECT_ID && c.sub && (!c.exp || c.exp > Date.now() / 1e3) ? c : null;
    } catch {
      return null;
    }
  }
  return verifyFirebaseIdToken(idToken, WAVE_PROJECT_ID);
}
var FIREBASE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
var firebaseJwks = null;
async function firebaseKey(kid) {
  const now = Date.now();
  const fresh = firebaseJwks && firebaseJwks.exp > now;
  if (fresh && firebaseJwks.keys.has(kid)) return firebaseJwks.keys.get(kid);
  if (fresh && now - firebaseJwks.fetchedAt < 6e4) return null;
  try {
    const r = await fetch(FIREBASE_JWKS_URL, { cf: { cacheEverything: true } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { keys = [] } = await r.json();
    const map = /* @__PURE__ */ new Map();
    for (const k of keys) {
      if (k.kty !== "RSA" || !k.kid) continue;
      map.set(k.kid, await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      ));
    }
    if (!map.size) throw new Error("no RSA keys in the set");
    const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get("cache-control") || "")?.[1]);
    const ttl = Number.isFinite(maxAge) ? Math.min(Math.max(maxAge - (Number(r.headers.get("age")) || 0), 60), 6 * 3600) : 3600;
    firebaseJwks = { keys: map, exp: now + ttl * 1e3, fetchedAt: now };
  } catch (e) {
    console.error("[auth] Firebase keys unavailable:", e.message);
  }
  return firebaseJwks?.keys.get(kid) || null;
}
var b64urlBytes = (s) => {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "===".slice((b.length + 3) % 4)), (c) => c.charCodeAt(0));
};
var b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
async function verifyFirebaseIdToken(idToken, projectId) {
  try {
    const parts = (idToken || "").split(".");
    if (parts.length !== 3) return null;
    const header = b64urlJson(parts[0]);
    if (!header.kid || header.alg !== "RS256") return null;
    const key = await firebaseKey(header.kid);
    if (!key) return null;
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
    if (!valid) return null;
    const payload = b64urlJson(parts[1]);
    const now = Math.floor(Date.now() / 1e3);
    if (!(payload.exp > now)) return null;
    if (payload.iat > now + 300) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub) return null;
    if (payload.firebase?.sign_in_provider === "anonymous") return null;
    return payload;
  } catch (_) {
    return null;
  }
}
async function signLiveKitJwt(apiKey, apiSecret, payload) {
  const b64url = (s) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc2 = (s) => b64url(unescape(encodeURIComponent(s)));
  const header = { alg: "HS256", typ: "JWT" };
  const h = enc2(JSON.stringify(header));
  const p = enc2(JSON.stringify(payload));
  const sigInput = `${h}.${p}`;
  const keyData = new TextEncoder().encode(apiSecret);
  const msgData = new TextEncoder().encode(sigInput);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", cryptoKey, msgData);
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sigBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${sigInput}.${sigB64}`;
}
async function handleLiveKitRoom(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: mergeHeaders(cors, sec) });
  }
  const apiKey = env.LIVEKIT_API_KEY;
  const apiSecret = env.LIVEKIT_API_SECRET;
  const livekitUrl = (env.LIVEKIT_URL || "").replace("wss://", "https://").replace("ws://", "http://");
  if (!apiKey || !apiSecret) {
    return new Response(JSON.stringify({ error: "LiveKit credentials not configured" }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const { roomName, idToken } = body;
  const claims = await verifyFirebaseIdToken(idToken, WAVE_PROJECT_ID);
  if (!claims) {
    return new Response(JSON.stringify({ error: "unauthenticated" }), {
      status: 401,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (roomName !== `legends_${claims.sub}`) {
    return new Response(JSON.stringify({ error: "forbidden_room" }), {
      status: 403,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!roomName) {
    return new Response(JSON.stringify({ error: "roomName is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const now = Math.floor(Date.now() / 1e3);
  const adminToken = await signLiveKitJwt(apiKey, apiSecret, {
    iss: apiKey,
    sub: "server",
    iat: now,
    exp: now + 60,
    nbf: now,
    video: { roomCreate: true }
  });
  let lkResp;
  try {
    lkResp = await fetch(`${livekitUrl}/twirp/livekit.RoomService/CreateRoom`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        name: roomName,
        empty_timeout: 300,
        // close room 5 min after last participant leaves
        max_participants: 500
      })
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "LiveKit API unreachable: " + e.message }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const lkBody = await lkResp.text();
  if (!lkResp.ok) {
    return new Response(JSON.stringify({ error: "LiveKit room creation failed: " + lkBody }), {
      status: lkResp.status,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  return new Response(JSON.stringify({ roomName, created: true }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleMpuCreate(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const uid = (body.uid || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const fileName = (body.fileName || "upload").slice(0, 200);
  let fileType = body.fileType || "application/octet-stream";
  const fileSize = parseInt(body.fileSize || "0", 10);
  const idToken = body.idToken || "";
  if (!uid) {
    return new Response(JSON.stringify({ error: "uid is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const claims = await verifyFirebaseIdToken(idToken, WAVE_PROJECT_ID);
  if (!claims || claims.sub !== uid) {
    return new Response(JSON.stringify({ error: "Unauthorized \u2014 valid Firebase ID token required" }), {
      status: 401,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const extMime = mimeFromExt(fileName);
  if (!fileType || fileType === "application/octet-stream") fileType = extMime || fileType;
  else if (extMime && fileType.startsWith("video/") && extMime.startsWith("audio/")) fileType = extMime;
  if (!isAllowedType(fileType)) {
    return new Response(JSON.stringify({ error: `File type not supported: ${fileType}` }), {
      status: 415,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const sizeLimit = fileType.startsWith("image/") ? MAX_SIZE_IMAGE : fileType.startsWith("video/") ? MAX_SIZE_VIDEO : MAX_SIZE_AUDIO;
  if (fileSize > sizeLimit) {
    const limitMB = Math.round(sizeLimit / 1024 / 1024);
    return new Response(JSON.stringify({ error: `File too large (max ${limitMB} MB)` }), {
      status: 413,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const ext = (fileName.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = `videos/${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const cleanMime = fileType.split(";")[0].trim();
  let mpu;
  try {
    mpu = await env.BUCKET.createMultipartUpload(key, {
      httpMetadata: { contentType: cleanMime },
      customMetadata: { uploaderUid: uid, originalName: fileName }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "Failed to create multipart upload: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  console.log(`[MPU] Created. key=${key} r2UploadId=${mpu.uploadId} uid=${uid}`);
  return new Response(JSON.stringify({ r2UploadId: mpu.uploadId, key }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleMpuPresign(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) {
    return new Response(JSON.stringify({ error: "R2 presign not configured \u2014 use /mpu/part instead", fallback: true }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const key = (body.key || "").replace(/\.\./g, "");
  const r2UploadId = body.r2UploadId || "";
  const partNumber = parseInt(body.partNumber || "0", 10);
  if (isLegendsMediaKey(key)) return legendsMediaOnly(cors, sec);
  if (!key || !r2UploadId || partNumber < 1 || partNumber > 1e4) {
    return new Response(JSON.stringify({ error: "key, r2UploadId, and partNumber (1\u201310000) are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const bucketName = env.BUCKET_NAME || "legend2";
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    return new Response(JSON.stringify({ error: "CLOUDFLARE_ACCOUNT_ID not set" }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const s3Endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  const partUrl = `${s3Endpoint}/${bucketName}/${encodeURIComponent(key)}?partNumber=${partNumber}&uploadId=${encodeURIComponent(r2UploadId)}`;
  const expires = 3600;
  const now = /* @__PURE__ */ new Date();
  const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, "");
  const amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 16) + "Z";
  const method = "PUT";
  const service = "s3";
  const region = "auto";
  const credScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const signedHeaders = "host";
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const urlObj = new URL(partUrl);
  urlObj.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  urlObj.searchParams.set("X-Amz-Credential", `${env.R2_ACCESS_KEY_ID}/${credScope}`);
  urlObj.searchParams.set("X-Amz-Date", amzDate);
  urlObj.searchParams.set("X-Amz-Expires", String(expires));
  urlObj.searchParams.set("X-Amz-SignedHeaders", signedHeaders);
  urlObj.searchParams.sort();
  const canonicalQueryString = urlObj.searchParams.toString();
  const canonicalRequest = [
    method,
    `/${bucketName}/${key}`,
    canonicalQueryString,
    `host:${host}
`,
    signedHeaders,
    "UNSIGNED-PAYLOAD"
  ].join("\n");
  const enc2 = (s) => new TextEncoder().encode(s);
  const hashHex = async (data) => {
    const buf = await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc2(data) : data);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  };
  const hmacKey = async (key2, data) => {
    const k = await crypto.subtle.importKey("raw", key2, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc2(data)));
  };
  const hashedCanonical = await hashHex(canonicalRequest);
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credScope,
    hashedCanonical
  ].join("\n");
  const kDate = await hmacKey(enc2("AWS4" + env.R2_SECRET_ACCESS_KEY), dateStamp);
  const kRegion = await hmacKey(kDate, region);
  const kService = await hmacKey(kRegion, service);
  const kSigning = await hmacKey(kService, "aws4_request");
  const sigBuffer = await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", kSigning, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), enc2(stringToSign));
  const signature = Array.from(new Uint8Array(sigBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
  urlObj.searchParams.set("X-Amz-Signature", signature);
  console.log(`[MPU Presign] Presigned URL for part ${partNumber} of key=${key}`);
  return new Response(JSON.stringify({ presignedUrl: urlObj.toString() }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
var isLegendsMediaKey = (key) => /^legends\//.test(key || "");
function legendsMediaOnly(cors, sec) {
  return new Response(JSON.stringify({ error: "Use /legends/media/* for LEGENDS uploads" }), {
    status: 403,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleMpuPart(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const url = new URL(request.url);
  const key = decodeURIComponent(url.searchParams.get("key") || "").replace(/\.\./g, "");
  const r2UploadId = url.searchParams.get("r2UploadId") || "";
  const partNumber = parseInt(url.searchParams.get("partNumber") || "0", 10);
  if (isLegendsMediaKey(key)) return legendsMediaOnly(cors, sec);
  if (!key || !r2UploadId || partNumber < 1 || partNumber > 1e4) {
    return new Response(JSON.stringify({ error: "key, r2UploadId, and partNumber (1-10000) are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!request.body) {
    return new Response(JSON.stringify({ error: "Request body (part bytes) is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const upload = env.BUCKET.resumeMultipartUpload(key, r2UploadId);
  let uploadedPart;
  try {
    uploadedPart = await upload.uploadPart(partNumber, request.body);
  } catch (e) {
    return new Response(JSON.stringify({ error: "Part upload failed: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  return new Response(JSON.stringify({ partNumber: uploadedPart.partNumber, etag: uploadedPart.etag }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleMpuComplete(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const key = (body.key || "").replace(/\.\./g, "");
  const r2UploadId = body.r2UploadId || "";
  const parts = body.parts;
  if (isLegendsMediaKey(key)) return legendsMediaOnly(cors, sec);
  if (!key || !r2UploadId || !Array.isArray(parts) || parts.length === 0) {
    return new Response(JSON.stringify({ error: "key, r2UploadId, and parts[] are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const upload = env.BUCKET.resumeMultipartUpload(key, r2UploadId);
  try {
    await upload.complete(parts);
  } catch (e) {
    return new Response(JSON.stringify({ error: "Multipart complete failed: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const publicUrl = `https://shadow-nexus-wave.nthntjrn.workers.dev/${key}`;
  console.log(`[MPU] Complete. key=${key} parts=${parts.length} url=${publicUrl}`);
  return new Response(JSON.stringify({ url: publicUrl, key }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleMpuAbort(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const key = (body.key || "").replace(/\.\./g, "");
  const r2UploadId = body.r2UploadId || "";
  if (isLegendsMediaKey(key)) return legendsMediaOnly(cors, sec);
  if (!key || !r2UploadId) {
    return new Response(JSON.stringify({ error: "key and r2UploadId are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const upload = env.BUCKET.resumeMultipartUpload(key, r2UploadId);
  try {
    await upload.abort();
  } catch (e) {
  }
  return new Response(JSON.stringify({ aborted: true }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleUploadChunk(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: mergeHeaders(cors, sec) });
  }
  const ucCt = (request.headers.get("Content-Type") || "").toLowerCase();
  if (ucCt && !ucCt.startsWith("multipart/form-data") && !ucCt.startsWith("application/x-www-form-urlencoded")) {
    return new Response(JSON.stringify({
      error: `This endpoint expects a multipart/form-data file upload. Received Content-Type: ${ucCt}`
    }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let fd;
  try {
    fd = await request.formData();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid form data: " + e.message }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const uploadId = (fd.get("uploadId") || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const chunkIndex = parseInt(fd.get("chunkIndex") || "0", 10);
  const totalChunks = parseInt(fd.get("totalChunks") || "1", 10);
  const userUid = (fd.get("uid") || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const chunk3 = fd.get("chunk");
  if (!uploadId || !userUid || !chunk3 || typeof chunk3 === "string") {
    return new Response(JSON.stringify({ error: "uploadId, uid, and chunk are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (chunkIndex < 0 || chunkIndex >= totalChunks) {
    return new Response(JSON.stringify({ error: "Invalid chunkIndex" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const buffer = await chunk3.arrayBuffer();
  if (buffer.byteLength > 50 * 1024 * 1024) {
    return new Response(JSON.stringify({ error: "Chunk too large (max 50 MB)" }), {
      status: 413,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const tmpKey = `_tmp/${uploadId}/chunk_${String(chunkIndex).padStart(6, "0")}`;
  try {
    await env.BUCKET.put(tmpKey, buffer, {
      customMetadata: { uploaderUid: userUid, chunkIndex: String(chunkIndex) }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "R2 chunk store failed: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  return new Response(JSON.stringify({ ok: true, chunkIndex }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleUploadComplete(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: mergeHeaders(cors, sec) });
  }
  const ucompCt = (request.headers.get("Content-Type") || "").toLowerCase();
  if (ucompCt && !ucompCt.startsWith("multipart/form-data") && !ucompCt.startsWith("application/x-www-form-urlencoded")) {
    return new Response(JSON.stringify({
      error: `This endpoint expects a multipart/form-data file upload. Received Content-Type: ${ucompCt}`
    }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let fd;
  try {
    fd = await request.formData();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid form data: " + e.message }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const uploadId = (fd.get("uploadId") || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const totalChunks = parseInt(fd.get("totalChunks") || "1", 10);
  const finalKey = (fd.get("key") || "").replace(/\.\./g, "");
  const userUid = (fd.get("uid") || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const fileName = fd.get("fileName") || "upload";
  let fileType = fd.get("fileType") || "application/octet-stream";
  const fileSize = parseInt(fd.get("fileSize") || "0", 10);
  if (isLegendsMediaKey(finalKey)) return legendsMediaOnly(cors, sec);
  if (!uploadId || !finalKey || !userUid || totalChunks < 1) {
    return new Response(JSON.stringify({ error: "uploadId, key, uid, and totalChunks are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const extMime2 = mimeFromExt(fileName);
  if (!fileType || fileType === "application/octet-stream") fileType = extMime2 || fileType;
  if (fileType.startsWith("video/")) {
    return new Response(JSON.stringify({ error: "Videos must use the /mpu/* upload endpoints" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const sizeLimit = fileType.startsWith("image/") ? MAX_SIZE_IMAGE : MAX_SIZE_AUDIO;
  if (fileSize > sizeLimit) {
    const limitMB = Math.round(sizeLimit / 1024 / 1024);
    return new Response(JSON.stringify({ error: `File too large (max ${limitMB} MB for this type)` }), {
      status: 413,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const extMime = mimeFromExt(fileName);
  if (!fileType || fileType === "application/octet-stream") fileType = extMime || fileType;
  else if (extMime && fileType.startsWith("video/") && extMime.startsWith("audio/")) fileType = extMime;
  if (!isAllowedType(fileType)) {
    return new Response(JSON.stringify({ error: `File type not supported: ${fileType}` }), {
      status: 415,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const parts = [];
  for (let i = 0; i < totalChunks; i++) {
    const tmpKey = `_tmp/${uploadId}/chunk_${String(i).padStart(6, "0")}`;
    let obj;
    try {
      obj = await env.BUCKET.get(tmpKey);
    } catch (e) {
      return new Response(JSON.stringify({ error: `Failed to read chunk ${i}: ` + e.message }), {
        status: 500,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    if (!obj) {
      return new Response(JSON.stringify({ error: `Chunk ${i} not found \u2014 upload may have expired` }), {
        status: 400,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    parts.push(await obj.arrayBuffer());
  }
  const totalBytes = parts.reduce((s, b) => s + b.byteLength, 0);
  const assembled = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part2 of parts) {
    assembled.set(new Uint8Array(part2), offset);
    offset += part2.byteLength;
  }
  const cleanMime = fileType.split(";")[0].trim();
  try {
    await env.BUCKET.put(finalKey, assembled.buffer, {
      httpMetadata: { contentType: cleanMime },
      customMetadata: { uploaderUid: userUid, originalName: fileName }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "R2 final write failed: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  for (let i = 0; i < totalChunks; i++) {
    const tmpKey = `_tmp/${uploadId}/chunk_${String(i).padStart(6, "0")}`;
    env.BUCKET.delete(tmpKey).catch(() => {
    });
  }
  const publicUrl = `https://shadow-nexus-wave.nthntjrn.workers.dev/${finalKey}`;
  return new Response(JSON.stringify({ url: publicUrl, key: finalKey }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleStreamUploadUrl(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) {
    console.error("[Stream] Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN secrets");
    return new Response(JSON.stringify({ error: "Stream service not configured" }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const uid = (body.uid || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const title = (body.title || "").slice(0, 255);
  const maxSec = Math.min(Math.max(parseInt(body.maxDurationSeconds || "10800", 10), 1), 36e3);
  if (!uid) {
    return new Response(JSON.stringify({ error: "uid is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const expiry = new Date(Date.now() + 4 * 60 * 60 * 1e3).toISOString();
  const payload = {
    maxDurationSeconds: maxSec,
    expiry,
    creator: uid,
    meta: title ? { name: title } : {},
    // allowedOrigins controls which origins can PLAY the video (not where the upload comes from).
    // The tus upload itself goes directly to Cloudflare Stream from the browser — no origin restriction.
    allowedOrigins: [
      "shadowfirelive.com",
      "*.shadowfirelive.com",
      "shadow-nexus-wave.web.app",
      "shadow-nexus-wave.firebaseapp.com",
      "localhost",
      "127.0.0.1"
    ],
    requireSignedURLs: false
  };
  let cfRes;
  try {
    cfRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/direct_upload`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      }
    );
  } catch (e) {
    console.error("[Stream] Cloudflare API fetch error:", e.message);
    return new Response(JSON.stringify({ error: "Failed to reach Cloudflare Stream API" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let cfData;
  try {
    cfData = await cfRes.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid response from Cloudflare Stream API" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!cfRes.ok || !cfData.success) {
    const msg = cfData.errors?.[0]?.message || `Cloudflare API error ${cfRes.status}`;
    console.error("[Stream] Cloudflare API error:", msg);
    const isQuota = /quota|capacity|storage|minutes|limit/i.test(msg);
    const status = isQuota ? 503 : cfRes.status >= 500 ? 502 : 400;
    return new Response(JSON.stringify({ error: msg, fallback: isQuota }), {
      status,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const streamId = cfData.result.uid;
  const uploadURL = cfData.result.uploadURL;
  console.log(`[Stream] Direct upload URL created. streamId=${streamId} uid=${uid}`);
  return new Response(JSON.stringify({ uploadURL, streamId }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleStreamStatus(request, env, cors, sec) {
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) {
    return new Response(JSON.stringify({ error: "Stream service not configured" }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const streamId = (new URL(request.url).searchParams.get("id") || "").replace(/[^a-zA-Z0-9]/g, "");
  if (!streamId) {
    return new Response(JSON.stringify({ error: "id is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let cfRes;
  try {
    cfRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/${streamId}`,
      {
        method: "GET",
        headers: { "Authorization": `Bearer ${env.CLOUDFLARE_API_TOKEN}` }
      }
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: "Failed to reach Cloudflare Stream API" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let cfData;
  try {
    cfData = await cfRes.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid response from Cloudflare Stream API" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!cfRes.ok || !cfData.success) {
    const msg = cfData.errors?.[0]?.message || `Cloudflare API error ${cfRes.status}`;
    return new Response(JSON.stringify({ error: msg }), {
      status: cfRes.ok ? 200 : 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const r = cfData.result;
  const hlsUrl = r.playback?.hls || `https://videodelivery.net/${r.uid}/manifest/video.m3u8`;
  const thumbUrl = r.thumbnail || `https://videodelivery.net/${r.uid}/thumbnails/thumbnail.jpg`;
  return new Response(JSON.stringify({
    streamId: r.uid,
    status: r.status?.state || "unknown",
    readyToStream: r.readyToStream || false,
    playbackUrl: hlsUrl,
    dashUrl: r.playback?.dash || null,
    thumbnailUrl: thumbUrl,
    duration: r.duration || null,
    pctComplete: r.status?.pctComplete || null,
    errorReasonCode: r.status?.errorReasonCode || null,
    errorReasonText: r.status?.errorReasonText || null
  }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleStreamDelete(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) {
    return new Response(JSON.stringify({ error: "Stream service not configured" }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const { idToken, streamId, ownerId } = body || {};
  if (!idToken || !streamId || !ownerId) {
    return new Response(JSON.stringify({ error: "idToken, streamId, and ownerId are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const projectId = env.FIREBASE_PROJECT_ID || "shadow-nexus-wave";
  let verifiedUid;
  try {
    const tokenRes = await fetch(
      `https://www.googleapis.com/identitytoolkit/v3/relyingparty/getAccountInfo?key=${env.FIREBASE_WEB_API_KEY || ""}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken })
      }
    );
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.users?.[0]?.localId) {
      console.error("[stream/delete] Token verification failed:", tokenData?.error?.message);
      return new Response(JSON.stringify({ error: "Unauthorized: invalid or expired token" }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    verifiedUid = tokenData.users[0].localId;
  } catch (e) {
    console.error("[stream/delete] Token verification error:", e.message);
    return new Response(JSON.stringify({ error: "Token verification failed" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (verifiedUid !== ownerId.replace(/[^a-zA-Z0-9_-]/g, "")) {
    console.warn(`[stream/delete] UID mismatch: token=${verifiedUid} claimed=${ownerId}`);
    return new Response(JSON.stringify({ error: "Forbidden: you do not own this video" }), {
      status: 403,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const safeStreamId = streamId.replace(/[^a-zA-Z0-9]/g, "");
  if (!safeStreamId) {
    return new Response(JSON.stringify({ error: "Invalid streamId" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  try {
    const delRes = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/stream/${safeStreamId}`,
      {
        method: "DELETE",
        headers: { "Authorization": `Bearer ${env.CLOUDFLARE_API_TOKEN}` }
      }
    );
    if (delRes.status === 204 || delRes.status === 404) {
      console.log(`[stream/delete] Deleted streamId=${safeStreamId} by uid=${verifiedUid}`);
      return new Response(JSON.stringify({ deleted: true, streamId: safeStreamId }), {
        status: 200,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const errData = await delRes.json().catch(() => ({}));
    const msg = errData?.errors?.[0]?.message || `Cloudflare API error ${delRes.status}`;
    console.error("[stream/delete] Cloudflare error:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  } catch (e) {
    console.error("[stream/delete] Fetch error:", e.message);
    return new Response(JSON.stringify({ error: "Failed to reach Cloudflare Stream API" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
}
async function handleR2Delete(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const { idToken, r2Key, ownerId } = body || {};
  if (!idToken || !r2Key || !ownerId) {
    return new Response(JSON.stringify({ error: "idToken, r2Key, and ownerId are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let verifiedUid;
  try {
    const tokenRes = await fetch(
      `https://www.googleapis.com/identitytoolkit/v3/relyingparty/getAccountInfo?key=${env.FIREBASE_WEB_API_KEY || ""}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken })
      }
    );
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.users?.[0]?.localId) {
      return new Response(JSON.stringify({ error: "Unauthorized: invalid or expired token" }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    verifiedUid = tokenData.users[0].localId;
  } catch (e) {
    return new Response(JSON.stringify({ error: "Token verification failed" }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const safeOwnerId = ownerId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (verifiedUid !== safeOwnerId) {
    return new Response(JSON.stringify({ error: "Forbidden: you do not own this file" }), {
      status: 403,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const safeKey = r2Key.replace(/\.\./g, "");
  const ownsKey = safeKey.startsWith(`${safeOwnerId}/`) || safeKey.startsWith(`profiles/${safeOwnerId}/`);
  if (!ownsKey) {
    console.warn(`[r2/delete] Key ${safeKey} does not belong to uid=${safeOwnerId}`);
    return new Response(JSON.stringify({ error: "Forbidden: key does not belong to owner" }), {
      status: 403,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  try {
    await env.BUCKET.delete(safeKey);
    console.log(`[r2/delete] Deleted key=${safeKey} by uid=${safeOwnerId}`);
    return new Response(JSON.stringify({ deleted: true, key: safeKey }), {
      status: 200,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "R2 delete failed: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
}
async function handleSocialBridge(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.SOCIAL_FIREBASE_WEB_API_KEY || !env.WAVE_SA_CLIENT_EMAIL || !env.WAVE_SA_PRIVATE_KEY) {
    return new Response(JSON.stringify({ error: "Authentication bridge not configured on server." }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const { email, password } = body || {};
  if (!email || !password) {
    return new Response(JSON.stringify({ error: "email and password are required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let socialIdToken, socialLocalId, socialEmail, socialProfile;
  try {
    const signInRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${env.SOCIAL_FIREBASE_WEB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      }
    );
    const signInData = await signInRes.json();
    if (!signInRes.ok || !signInData.idToken) {
      const code = signInData?.error?.message || "";
      if (code === "EMAIL_NOT_FOUND" || code === "INVALID_EMAIL") {
        return new Response(JSON.stringify({ error: "No Shadow Nexus Social account found for this email.", code: "NOT_FOUND" }), {
          status: 401,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      if (code === "INVALID_PASSWORD" || code.startsWith("INVALID_LOGIN_CREDENTIALS")) {
        return new Response(JSON.stringify({ error: "Incorrect password for your Shadow Nexus Social account.", code: "WRONG_PASSWORD" }), {
          status: 401,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      if (code === "USER_DISABLED") {
        return new Response(JSON.stringify({ error: "Your Shadow Nexus Social account has been disabled.", code: "DISABLED" }), {
          status: 403,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      if (code === "TOO_MANY_ATTEMPTS_TRY_LATER") {
        return new Response(JSON.stringify({ error: "Too many sign-in attempts. Please wait a moment and try again.", code: "RATE_LIMITED" }), {
          status: 429,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      return new Response(JSON.stringify({ error: "Social sign-in failed. Check your credentials and try again." }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    socialIdToken = signInData.idToken;
    socialLocalId = signInData.localId;
    socialEmail = signInData.email;
  } catch (e) {
    return new Response(JSON.stringify({ error: "Could not reach Shadow Nexus Social for verification. Try again shortly." }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.SOCIAL_FIREBASE_WEB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: socialIdToken })
      }
    );
    const verifyData = await verifyRes.json();
    if (!verifyRes.ok || !verifyData.users?.[0]?.localId) {
      return new Response(JSON.stringify({ error: "Social identity verification failed." }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    if (verifyData.users[0].localId !== socialLocalId) {
      return new Response(JSON.stringify({ error: "Social identity mismatch \u2014 refusing to bridge." }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const authUser = verifyData.users[0];
    socialProfile = {
      displayName: authUser.displayName || "",
      avatar: authUser.photoUrl || "",
      // username and bio come from Social Firestore (fetched below)
      username: "",
      bio: ""
    };
    socialIdToken = null;
  } catch (e) {
    return new Response(JSON.stringify({ error: "Social identity verification error." }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const _SOCIAL_PROJECT_ID = "horr-a08f4";
  try {
    const fsRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${_SOCIAL_PROJECT_ID}/databases/(default)/documents/users/${socialLocalId}?key=${env.SOCIAL_FIREBASE_WEB_API_KEY}`,
      { method: "GET", headers: { "Accept": "application/json" } }
    );
    if (fsRes.ok) {
      const fsData = await fsRes.json();
      const fields = fsData.fields || {};
      const strVal = (f) => f && f.stringValue ? f.stringValue.trim() : "";
      socialProfile.username = strVal(fields.username);
      socialProfile.bio = strVal(fields.bio);
      const fsDisplayName = strVal(fields.displayName);
      if (fsDisplayName) socialProfile.displayName = fsDisplayName;
      const fsAvatar = strVal(fields.avatar) || strVal(fields.photoURL) || strVal(fields.profilePhotoURL) || strVal(fields.profilePicture);
      if (fsAvatar) socialProfile.avatar = fsAvatar;
    }
  } catch (_) {
  }
  const waveUid = `snx_social_${socialLocalId}`;
  let customToken;
  try {
    customToken = await _mintFirebaseCustomToken(
      env.WAVE_SA_CLIENT_EMAIL,
      env.WAVE_SA_PRIVATE_KEY,
      waveUid,
      { provider: "snx_social", socialEmail: socialEmail || email }
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: "Failed to create Wave session token: " + e.message }), {
      status: 500,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  return new Response(JSON.stringify({
    customToken,
    waveUid,
    email: socialEmail || email,
    socialProfile: {
      displayName: socialProfile.displayName || "",
      avatar: socialProfile.avatar || "",
      username: socialProfile.username || "",
      bio: socialProfile.bio || ""
    }
  }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function handleRefreshSocialProfile(request, env, cors, sec) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!env.SOCIAL_FIREBASE_WEB_API_KEY || !env.FIREBASE_WEB_API_KEY) {
    return new Response(JSON.stringify({ error: "Refresh endpoint not fully configured on server." }), {
      status: 503,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const { waveIdToken } = body || {};
  if (!waveIdToken) {
    return new Response(JSON.stringify({ error: "waveIdToken is required" }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  let waveUid;
  try {
    const verRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_WEB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: waveIdToken })
      }
    );
    const verData = await verRes.json();
    if (!verRes.ok || !verData.users?.[0]?.localId) {
      return new Response(JSON.stringify({ error: "Wave session invalid or expired. Please log in again." }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    waveUid = verData.users[0].localId;
  } catch (e) {
    return new Response(JSON.stringify({ error: "Could not verify Wave session." }), {
      status: 502,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  if (!waveUid.startsWith("snx_social_")) {
    return new Response(JSON.stringify({ error: "This account is not linked to Shadow Nexus Social." }), {
      status: 400,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
  const socialLocalId = waveUid.replace("snx_social_", "");
  const _SOCIAL_PROJECT_ID = "horr-a08f4";
  let refreshedProfile = { displayName: "", avatar: "", username: "", bio: "" };
  try {
    const fsRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${_SOCIAL_PROJECT_ID}/databases/(default)/documents/users/${socialLocalId}?key=${env.SOCIAL_FIREBASE_WEB_API_KEY}`,
      { method: "GET", headers: { "Accept": "application/json" } }
    );
    if (fsRes.ok) {
      const fsData = await fsRes.json();
      const fields = fsData.fields || {};
      const strVal = (f) => f && f.stringValue ? f.stringValue.trim() : "";
      refreshedProfile.username = strVal(fields.username);
      refreshedProfile.bio = strVal(fields.bio);
      refreshedProfile.displayName = strVal(fields.displayName);
      refreshedProfile.avatar = strVal(fields.avatar) || strVal(fields.photoURL) || strVal(fields.profilePhotoURL) || strVal(fields.profilePicture);
    } else {
      const fsStatus = fsRes.status;
      if (fsStatus !== 404) {
        console.error(`[refresh-social-profile] Social Firestore returned HTTP ${fsStatus} for UID ${socialLocalId.slice(0, 8)}...`);
      }
    }
  } catch (e) {
    console.error("[refresh-social-profile] Social Firestore fetch error:", e.message);
  }
  if (!refreshedProfile.displayName || !refreshedProfile.avatar) {
    try {
      const authRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.SOCIAL_FIREBASE_WEB_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ localId: [socialLocalId] })
        }
      );
      if (authRes.ok) {
        const authData = await authRes.json();
        const authUser = authData.users?.[0];
        if (authUser) {
          if (!refreshedProfile.displayName && authUser.displayName) {
            refreshedProfile.displayName = authUser.displayName;
          }
          if (!refreshedProfile.avatar && authUser.photoUrl) {
            refreshedProfile.avatar = authUser.photoUrl;
          }
        }
      } else {
        const authStatus = authRes.status;
        console.error(`[refresh-social-profile] Social Auth lookup returned HTTP ${authStatus} for UID ${socialLocalId.slice(0, 8)}...`);
        if (!refreshedProfile.displayName && !refreshedProfile.avatar && !refreshedProfile.username && !refreshedProfile.bio) {
          return new Response(JSON.stringify({ error: "Could not reach Shadow Nexus Social profile." }), {
            status: 502,
            headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
          });
        }
      }
    } catch (e) {
      console.error("[refresh-social-profile] Social Auth fetch error:", e.message);
      if (!refreshedProfile.displayName && !refreshedProfile.avatar && !refreshedProfile.username && !refreshedProfile.bio) {
        return new Response(JSON.stringify({ error: "Could not reach Shadow Nexus Social profile." }), {
          status: 502,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
    }
  }
  return new Response(JSON.stringify({
    waveUid,
    socialProfile: refreshedProfile
  }), {
    status: 200,
    headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
  });
}
async function _mintFirebaseCustomToken(serviceAccountEmail, privateKeyPem, uid, claims = {}) {
  const now = Math.floor(Date.now() / 1e3);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: serviceAccountEmail,
    sub: serviceAccountEmail,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 3600,
    // 1 hour — Firebase custom token max lifetime
    uid,
    claims
  };
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc2 = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
  const headerB64 = enc2(header);
  const payloadB64 = enc2(payload);
  const sigInput = `${headerB64}.${payloadB64}`;
  const pemBody = privateKeyPem.replace(/-----BEGIN PRIVATE KEY-----/, "").replace(/-----END PRIVATE KEY-----/, "").replace(/\s+/g, "");
  const keyDer = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyDer.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(sigInput)
  );
  return `${sigInput}.${b64url(sigBuffer)}`;
}
function parseRange(header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header || "").trim());
  if (!m || m[1] === "" && m[2] === "") return null;
  if (m[1] === "") return { suffix: Number(m[2]) };
  const offset = Number(m[1]);
  if (m[2] === "") return { offset };
  const last = Number(m[2]);
  return last < offset ? null : { offset, length: last - offset + 1 };
}
function rangeSpan(range, size) {
  if (range.suffix != null) return range.suffix > 0 && size > 0 ? { start: Math.max(0, size - range.suffix), end: size - 1 } : null;
  if (range.offset >= size) return null;
  return { start: range.offset, end: range.length != null ? Math.min(size - 1, range.offset + range.length - 1) : size - 1 };
}
async function getObject(env, key, range) {
  if (!range) return env.BUCKET.get(key);
  const head = await env.BUCKET.head(key);
  if (!head) return null;
  const span = rangeSpan(range, head.size);
  if (!span) return head;
  return env.BUCKET.get(key, { range: { offset: span.start, length: span.end - span.start + 1 } });
}
function legendsCtx(cors, sec, ctx) {
  const defer = (work) => {
    const safe2 = Promise.resolve(work).catch((e) => console.error("[legends] after the answer:", e.message, e.detail || ""));
    ctx?.waitUntil?.(safe2);
  };
  return { cors, sec, projectId: WAVE_PROJECT_ID, verifyIdToken: verifyFirebaseIdToken, signLiveKitJwt, defer };
}
var wave_worker_default = {
  /** The timer in wrangler.jsonc ("triggers"). */
  async scheduled(event, env, ctx) {
    try {
      await legendsTimer(env, legendsCtx({}, {}, ctx));
    } catch (e) {
      console.error("[timer]", e.message, e.detail || "");
    }
  },
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin);
    const sec = securityHeaders();
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: mergeHeaders(cors, sec)
      });
    }
    if (request.method === "GET" && url.pathname === "/upload-health") {
      const hasStreamCreds = !!(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);
      const hasR2 = !!env.BUCKET;
      return new Response(JSON.stringify({
        ok: true,
        worker: "ok",
        r2: hasR2,
        stream: hasStreamCreds ? "configured" : "not_configured"
      }), {
        status: 200,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    if (url.pathname === "/auth/social-bridge") return handleSocialBridge(request, env, cors, sec);
    if (url.pathname === "/auth/refresh-social-profile") return handleRefreshSocialProfile(request, env, cors, sec);
    if (url.pathname === "/livekit-room") return handleLiveKitRoom(request, env, cors, sec);
    if (url.pathname === "/livekit-token") return handleLiveKitToken(request, env, legendsCtx(cors, sec, ctx));
    if (url.pathname.startsWith("/legends/")) {
      const lr = await handleLegends(request, env, legendsCtx(cors, sec, ctx));
      if (lr) return lr;
    }
    if (url.pathname === "/stream/upload-url") return handleStreamUploadUrl(request, env, cors, sec);
    if (url.pathname === "/stream/status") return handleStreamStatus(request, env, cors, sec);
    if (url.pathname === "/stream/delete") return handleStreamDelete(request, env, cors, sec);
    if (url.pathname === "/r2/delete") return handleR2Delete(request, env, cors, sec);
    if (url.pathname === "/mpu/create") return handleMpuCreate(request, env, cors, sec);
    if (url.pathname === "/mpu/presign") return handleMpuPresign(request, env, cors, sec);
    if (url.pathname === "/mpu/part") return handleMpuPart(request, env, cors, sec);
    if (url.pathname === "/mpu/complete") return handleMpuComplete(request, env, cors, sec);
    if (url.pathname === "/mpu/abort") return handleMpuAbort(request, env, cors, sec);
    if (url.pathname === "/upload-chunk") return handleUploadChunk(request, env, cors, sec);
    if (url.pathname === "/upload-complete") return handleUploadComplete(request, env, cors, sec);
    if (request.method === "POST" && url.pathname === "/upload-music") {
      const umCt = (request.headers.get("Content-Type") || "").toLowerCase();
      if (umCt && !umCt.startsWith("multipart/form-data") && !umCt.startsWith("application/x-www-form-urlencoded")) {
        return new Response(JSON.stringify({
          error: `This endpoint expects a multipart/form-data file upload. Received Content-Type: ${umCt}`
        }), {
          status: 400,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      let formData2;
      try {
        formData2 = await request.formData();
      } catch (e) {
        return new Response(JSON.stringify({ error: "Invalid form data: " + e.message }), {
          status: 400,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const file2 = formData2.get("file");
      const userUid2 = (formData2.get("uid") || "").replace(/[^a-zA-Z0-9_-]/g, "");
      const reqPath = (formData2.get("path") || "").replace(/\.\./g, "");
      const idToken = formData2.get("idToken") || "";
      if (!file2 || typeof file2 === "string") {
        return new Response(JSON.stringify({ error: "No file received" }), {
          status: 400,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      if (!userUid2) {
        return new Response(JSON.stringify({ error: "uid is required" }), {
          status: 400,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const umClaims = await verifyFirebaseIdToken(idToken, WAVE_PROJECT_ID);
      if (!umClaims || umClaims.sub !== userUid2) {
        return new Response(JSON.stringify({ error: "Unauthorized \u2014 valid Firebase ID token required" }), {
          status: 401,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const expectedPrefix = `profiles/${userUid2}/music/`;
      if (!reqPath.startsWith(expectedPrefix)) {
        return new Response(JSON.stringify({ error: "Invalid path: must start with " + expectedPrefix }), {
          status: 403,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      let mime2 = file2.type || "";
      const extMime2 = mimeFromExt(file2.name);
      if (!mime2 || mime2 === "application/octet-stream") mime2 = extMime2 || mime2;
      else if (extMime2 && mime2.startsWith("video/") && extMime2.startsWith("audio/")) mime2 = extMime2;
      if (!mime2.startsWith("audio/") && !mime2.startsWith("image/") && mime2 !== "application/octet-stream") {
        return new Response(JSON.stringify({ error: `Only audio or image files are allowed for music uploads. Got: ${file2.type}` }), {
          status: 415,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const buffer2 = await file2.arrayBuffer();
      const sizeLimit2 = mime2.startsWith("image/") ? MAX_SIZE_IMAGE : MAX_SIZE_AUDIO;
      if (buffer2.byteLength > sizeLimit2) {
        const limitMB = Math.round(sizeLimit2 / 1024 / 1024);
        return new Response(JSON.stringify({ error: `File too large (max ${limitMB} MB for this type)` }), {
          status: 413,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const cleanMime2 = (mime2 || "audio/mpeg").split(";")[0].trim();
      try {
        await env.BUCKET.put(reqPath, buffer2, {
          httpMetadata: { contentType: cleanMime2 },
          customMetadata: { uploaderUid: userUid2, originalName: file2.name }
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: "R2 upload failed: " + e.message }), {
          status: 500,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const publicUrl2 = `https://shadow-nexus-wave.nthntjrn.workers.dev/${reqPath}`;
      return new Response(JSON.stringify({ url: publicUrl2, key: reqPath }), {
        status: 200,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    if (request.method === "DELETE") {
      const key2 = url.pathname.slice(1);
      if (!key2 || key2.includes("..")) {
        return new Response(JSON.stringify({ error: "key is required" }), {
          status: 400,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const delToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const delClaims = delToken ? await verifyUploaderToken(env, delToken) : null;
      if (!delClaims || !delClaims.sub) {
        return new Response(JSON.stringify({ error: "Unauthorized \u2014 valid Firebase ID token required" }), {
          status: 401,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      const ku = delClaims.sub, parts = key2.split("/");
      const ownsKey = parts[0] === ku || parts[0] === "profiles" && parts[1] === ku || parts[0] === "legends" && parts[2] === ku;
      if (!ownsKey) {
        return new Response(JSON.stringify({ error: "Forbidden \u2014 you can only delete your own files" }), {
          status: 403,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
      try {
        await env.BUCKET.delete(key2);
        return new Response(JSON.stringify({ deleted: true, key: key2 }), {
          status: 200,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: "R2 delete failed: " + e.message }), {
          status: 500,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
    }
    if (request.method === "GET" || request.method === "HEAD") {
      const key2 = url.pathname.slice(1);
      if (!key2) {
        return new Response("Shadow Nexus Wave Worker \u2014 OK \u26A1", {
          status: 200,
          headers: mergeHeaders(cors, sec, { "Content-Type": "text/plain" })
        });
      }
      try {
        const isProtected = isProtectedMediaKey(key2);
        if (isProtected) {
          const refused = await checkMediaAccess2(request, env, key2, legendsCtx(cors, sec));
          if (refused) return refused;
        }
        const range = request.method === "GET" ? parseRange(request.headers.get("Range")) : null;
        const obj = request.method === "HEAD" ? await env.BUCKET.head(key2) : await getObject(env, key2, range);
        if (!obj) {
          return new Response("Not found", {
            status: 404,
            headers: mergeHeaders(cors, sec)
          });
        }
        const span = range ? rangeSpan(range, obj.size) : null;
        if (range && !span) {
          return new Response(null, { status: 416, headers: mergeHeaders(cors, sec, { "Content-Range": `bytes */${obj.size}` }) });
        }
        const headers = new Headers(mergeHeaders(cors, sec));
        headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
        headers.set("Cache-Control", isProtected ? "private, max-age=600" : "public, max-age=31536000, immutable");
        headers.set("Accept-Ranges", "bytes");
        if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
        headers.set("X-Robots-Tag", "noindex, nofollow");
        if (span) {
          headers.set("Content-Range", `bytes ${span.start}-${span.end}/${obj.size}`);
          headers.set("Content-Length", String(span.end - span.start + 1));
          return new Response(obj.body, { status: 206, headers });
        }
        if (Number.isFinite(obj.size)) headers.set("Content-Length", String(obj.size));
        return new Response(request.method === "HEAD" ? null : obj.body, { status: 200, headers });
      } catch (e) {
        return new Response(JSON.stringify({ error: "Fetch error: " + e.message }), {
          status: 500,
          headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
        });
      }
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", {
        status: 405,
        headers: mergeHeaders(cors, sec)
      });
    }
    const ct = (request.headers.get("Content-Type") || "").toLowerCase();
    if (ct && !ct.startsWith("multipart/form-data") && !ct.startsWith("application/x-www-form-urlencoded")) {
      return new Response(JSON.stringify({
        error: `This endpoint expects a multipart/form-data file upload. Received Content-Type: ${ct}`
      }), {
        status: 400,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    let formData;
    try {
      formData = await request.formData();
    } catch (e) {
      return new Response(JSON.stringify({ error: "Invalid form data: " + e.message }), {
        status: 400,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const file = formData.get("file");
    const upClaims = await verifyUploaderToken(env, formData.get("idToken") || "");
    const formUid = (formData.get("uid") || "").replace(/[^a-zA-Z0-9_-]/g, "");
    if (!upClaims || !upClaims.sub || formUid && formUid !== upClaims.sub) {
      return new Response(JSON.stringify({ error: "Unauthorized \u2014 sign in and try again" }), {
        status: 401,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const userUid = upClaims.sub;
    if (!file || typeof file === "string") {
      return new Response(JSON.stringify({ error: "No file received" }), {
        status: 400,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    let mime = file.type || "";
    const extMime = mimeFromExt(file.name);
    if (!mime || mime === "application/octet-stream") {
      mime = extMime || mime;
    } else if (extMime && mime.startsWith("video/") && extMime.startsWith("audio/")) {
      mime = extMime;
    }
    if (!isAllowedType(mime)) {
      return new Response(JSON.stringify({ error: `File type not supported: ${file.type} (${file.name})` }), {
        status: 415,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const buffer = await file.arrayBuffer();
    const cleanMime = mime.split(";")[0].trim();
    const sizeLimit = cleanMime.startsWith("image/") ? MAX_SIZE_IMAGE : cleanMime.startsWith("video/") ? MAX_SIZE_VIDEO : MAX_SIZE_AUDIO;
    if (buffer.byteLength > sizeLimit) {
      const limitMB = Math.round(sizeLimit / 1024 / 1024);
      return new Response(JSON.stringify({ error: `File too large (max ${limitMB} MB for this type)` }), {
        status: 413,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
    const key = `${userUid}/${Date.now()}-${Math.random().toString(16).slice(2)}.${ext}`;
    try {
      await env.BUCKET.put(key, buffer, {
        httpMetadata: { contentType: cleanMime },
        customMetadata: { uploaderUid: userUid, originalName: file.name }
      });
    } catch (e) {
      return new Response(JSON.stringify({ error: "R2 upload failed: " + e.message }), {
        status: 500,
        headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
      });
    }
    const publicUrl = `https://shadow-nexus-wave.nthntjrn.workers.dev/${key}`;
    return new Response(JSON.stringify({ url: publicUrl, key }), {
      status: 200,
      headers: mergeHeaders(cors, sec, { "Content-Type": "application/json" })
    });
  }
};
export {
  wave_worker_default as default
};
