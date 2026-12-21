// GENERATED single-file build of wave-worker.js + legends/worker/legends-api.js + legends/worker/media-api.js + legends/shared/gift-catalog.js.
// For pasting into the Cloudflare dashboard editor. Do not edit by hand: rebuild from the sources.

// legends/shared/gift-catalog.js
var GIFTS = [
  { id: "black_cat", name: "Black Cat", coins: 10, tier: 1, fx: "pop", glyph: "cat" },
  { id: "shadow_lightning", name: "Shadow Lightning", coins: 25, tier: 1, fx: "strike", glyph: "bolt" },
  { id: "blue_flame", name: "Blue Flame", coins: 50, tier: 2, fx: "flame", glyph: "flame" },
  { id: "wolf", name: "Wolf", coins: 100, tier: 2, fx: "howl", glyph: "wolf" },
  { id: "grim_reaper", name: "Grim Reaper", coins: 200, tier: 3, fx: "shroud", glyph: "scythe" },
  { id: "stay_legendary", name: "STAY LEGENDARY", coins: 300, tier: 3, fx: "legendary", glyph: "crown" }
];
var CREATOR_PCT = 90;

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
var saToken = null;
async function serviceToken(env) {
  if (isEmu(env)) return "owner";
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
    scope: "https://www.googleapis.com/auth/datastore"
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
  saToken = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1e3 };
  return saToken.token;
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
var autoId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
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
  const { giftId, recipientUid, context = {}, clientTxId } = body;
  const wantTest = body.mode === "test";
  const base = GIFTS.find((g) => g.id === giftId);
  if (!base) return json(c, 400, { error: "unknown_gift" });
  if (!UID_RE.test(recipientUid || "")) return json(c, 400, { error: "invalid_recipient" });
  if (recipientUid === uid) return json(c, 400, { error: "self_gift" });
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientTxId || "")) return json(c, 400, { error: "invalid_tx" });
  if (!["post", "live", "battle", "profile"].includes(context.type) || !DOC_ID_RE.test(context.id || "")) return json(c, 400, { error: "invalid_context" });
  if (context.type === "battle" && !DOC_ID_RE.test(context.battleId || "")) return json(c, 400, { error: "invalid_context" });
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
    ent: `testEntitlements/${uid}`,
    testTx: `testGiftTransactions/${uid}/gifts/${testTxId}`
  };
  if (context.type === "post") paths.post = `videos/${context.id}`;
  if (context.type === "live" || context.type === "battle") paths.room = `liveRooms/${context.id}`;
  if (context.type === "battle") paths.battle = `battles/${context.battleId}`;
  if (context.type === "battle" && recipientUid !== context.id) paths.recipientRoom = `liveRooms/${recipientUid}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { transaction } = await fs(env, c, "POST", `${root}:beginTransaction`, {}, bearer);
    const got = await fs(env, c, "POST", `${root}:batchGet`, { documents: Object.values(paths).map((p) => `${root}/${p}`), transaction }, bearer);
    const byName = new Map(got.filter((x) => x.found).map((x) => [x.found.name, decFields(x.found.fields)]));
    const D = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, byName.get(`${root}/${p}`) || null]));
    const rollback = () => fs(env, c, "POST", `${root}:rollback`, { transaction }, bearer).catch(() => {
    });
    const fail = async (status, error, extra = {}) => {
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
    if (D.settings && D.settings.enabled === false) return fail(403, "gifting_disabled");
    if (D.cat && D.cat.enabled === false) return fail(400, "gift_disabled");
    const price = typeof D.cat?.coins === "number" && D.cat.coins > 0 ? Math.floor(D.cat.coins) : base.coins;
    if (!D.recipient) return fail(404, "recipient_not_found");
    if (D.blockA || D.blockB) return fail(403, "blocked");
    const test = await testCoinsActive(env, c, root, transaction, bearer, uid, D);
    if (wantTest && !test) return fail(403, "test_coins_unavailable");
    const balance = typeof D.wallet?.shadowCoins === "number" ? D.wallet.shadowCoins : 0;
    if (!test && balance < price) return fail(402, "insufficient_coins", { balance, price });
    let side = null;
    if (context.type === "profile" && context.id !== recipientUid) return fail(400, "bad_context");
    if (context.type === "post" && (!D.post || D.post.creatorId !== recipientUid)) return fail(400, "bad_context");
    if (context.type === "live") {
      const r = D.room;
      const on = r && (r.status ? r.status === "live" : r.isLive === true);
      if (!r) return fail(400, "bad_context", { reason: "live_not_found" });
      if (!on) return fail(400, "bad_context", { reason: "live_not_on" });
      if (!((r.hostId || context.id) === recipientUid || r.seats?.[recipientUid])) return fail(400, "bad_context", { reason: "recipient_not_in_live" });
    }
    const stage = context.type === "battle" && D.battle?.kind === "stage";
    if (context.type === "battle") {
      const b = D.battle, now = Date.now();
      if (!b || b.status !== "active" || now < b.startsAt || now > b.endsAt + 2e3) return fail(409, "battle_not_running");
      if (stage) {
        const r = D.room, on = r && (r.status ? r.status === "live" : r.isLive === true);
        if (context.id !== b.room || !on) return fail(400, "bad_context", { reason: "live_not_on" });
        if (!b.teamOf?.[recipientUid]) return fail(400, "bad_context", { reason: "recipient_not_in_battle" });
        side = String(b.teamOf[recipientUid]);
      } else {
        if (recipientUid !== b.a && recipientUid !== b.b) return fail(400, "bad_context");
        if (!D.room || context.id !== b.a && context.id !== b.b) return fail(400, "bad_context");
        side = recipientUid === b.a ? "A" : "B";
      }
    }
    const senderName = D.sender?.displayName || "A Legend", senderAvatar = D.sender?.avatar || "";
    const senderUsername = String(D.sender?.username || D.sender?.usernameLower || "");
    const recipientName = D.recipient.displayName || "Legend";
    const isLive = context.type === "live" || context.type === "battle";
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
        contentType: context.type,
        contentId: context.id,
        liveId: isLive ? context.id : null,
        liveStartedAt: isLive && D.room?.startedAt ? new Date(D.room.startedAt) : null,
        battleId: context.battleId || null,
        side,
        note: "TEST gift: no coins were spent and the recipient received no coins or earnings."
      }, { mustNotExist: true, serverTime: ["createdAt"] }));
    } else {
      const creatorCoins = Math.floor(price * CREATOR_PCT / 100), platformCoins = price - creatorCoins;
      newBalance = balance - price;
      writes.push(
        setDoc(env, c, paths.wallet, { uid, shadowCoins: newBalance }, { merge: true, inc: { totalSpent: price }, serverTime: ["lastGiftAt"] }),
        setDoc(env, c, `creatorEarnings/${recipientUid}`, { uid: recipientUid }, {
          merge: true,
          inc: { pendingCoins: creatorCoins, availableCoins: creatorCoins, lifetimeCoins: creatorCoins, platformCoins },
          serverTime: ["lastGiftAt"]
        }),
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
          creatorCoins,
          platformCoins,
          creatorPct: CREATOR_PCT,
          platformPct: 100 - CREATOR_PCT,
          contentType: context.type,
          contentId: context.id,
          postId: context.type === "post" ? context.id : null,
          battleId: context.battleId || null,
          side,
          isLive,
          source: "legends",
          status: "completed"
        }, { mustNotExist: true, serverTime: ["createdAt"] }),
        setDoc(env, c, paths.recipient, {}, { merge: true, inc: { giftCoinsReceived: price } })
      );
      if (context.type === "post") writes.push(setDoc(env, c, paths.post, {}, { merge: true, inc: { giftCoins: price } }));
    }
    const amount = test ? { test: true, testValue: price } : { coins: price };
    writes.push(setDoc(env, c, `notifications/${recipientUid}/items/${autoId()}`, {
      type: "gift",
      fromUid: uid,
      fromName: senderName,
      fromAvatar: senderAvatar,
      fromUsername: senderUsername,
      read: false,
      giftId,
      giftName: base.name,
      ...amount,
      ...context.type === "post" ? { postId: context.id } : context.type === "profile" ? {} : { hostUid: context.id },
      ...context.battleId ? { battleId: context.battleId } : {}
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
    if (context.type === "live") writes.push(setDoc(env, c, `liveRooms/${context.id}/liveMessages/${autoId()}`, chatLine, { serverTime: ["createdAt"] }));
    if (stage) {
      writes.push(setDoc(env, c, paths.battle, {}, { merge: true, inc: { [`points.\`${recipientUid}\``]: price, [`scores.${side}`]: price } }));
      writes.push(setDoc(env, c, `liveRooms/${context.id}/liveMessages/${autoId()}`, chatLine, { serverTime: ["createdAt"] }));
    } else if (context.type === "battle") {
      writes.push(setDoc(env, c, paths.battle, {}, { merge: true, inc: { [side === "A" ? "scoreA" : "scoreB"]: price } }));
      for (const host of [D.battle.a, D.battle.b]) writes.push(setDoc(env, c, `liveRooms/${host}/liveMessages/${autoId()}`, chatLine, { serverTime: ["createdAt"] }));
    }
    const statRoom = context.type === "live" || stage || recipientUid === context.id ? paths.room : D.recipientRoom ? paths.recipientRoom : null;
    if (isLive && statRoom) writes.push(setDoc(env, c, statRoom, {}, { merge: true, inc: { giftCount: 1 } }));
    try {
      await fs(env, c, "POST", `${root}:commit`, { writes, transaction }, bearer);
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
var STUN_SERVERS = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
async function handleIce(request, env, c) {
  const body = await request.json().catch(() => ({}));
  if (!await verify(env, c, body.idToken)) return json(c, 401, { error: "unauthorized" });
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json(c, 200, { iceServers: STUN_SERVERS, turn: false });
  const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials`;
  const opts = { method: "POST", headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: 86400 }) };
  try {
    let r = await fetch(`${base}/generate-ice-servers`, opts);
    if (r.status === 404) r = await fetch(`${base}/generate`, opts);
    const d = await r.json().catch(() => ({}));
    const list = Array.isArray(d.iceServers) ? d.iceServers : d.iceServers ? [d.iceServers] : [];
    if (!r.ok || !list.length) throw new Error(`TURN credentials ${r.status}`);
    return json(c, 200, { iceServers: [...STUN_SERVERS, ...list], turn: true });
  } catch (e) {
    console.warn("[legends] turn", e.message);
    return json(c, 200, { iceServers: STUN_SERVERS, turn: false });
  }
}
var MEDIA_HELPERS = { json, verify, getAsUser, fs, dbRoot, apiBase, decFields, isEmu };
var checkMediaAccess2 = (request, env, key, c) => checkMediaAccess(request, env, key, c, MEDIA_HELPERS);
async function handleLegends(request, env, c) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/legends/")) return null;
  if (["GET", "HEAD", "DELETE"].includes(request.method)) return null;
  if (request.method !== "POST") return json(c, 405, { error: "method_not_allowed" });
  try {
    if (path === "/legends/gift") return await handleGift(request, env, c);
    if (path === "/legends/live/moderate") return await handleModerate(request, env, c);
    if (path === "/legends/upload") return await handleUpload(request, env, c);
    if (path === "/legends/ice") return await handleIce(request, env, c);
    if (path.startsWith("/legends/media/")) return await handleMedia(request, env, c, MEDIA_HELPERS);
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
  const chunk = fd.get("chunk");
  if (!uploadId || !userUid || !chunk || typeof chunk === "string") {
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
  const buffer = await chunk.arrayBuffer();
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
function legendsCtx(cors, sec) {
  return { cors, sec, projectId: WAVE_PROJECT_ID, verifyIdToken: verifyFirebaseIdToken, signLiveKitJwt };
}
var wave_worker_default = {
  async fetch(request, env) {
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
    if (url.pathname === "/livekit-token") return handleLiveKitToken(request, env, legendsCtx(cors, sec));
    if (url.pathname.startsWith("/legends/")) {
      const lr = await handleLegends(request, env, legendsCtx(cors, sec));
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
