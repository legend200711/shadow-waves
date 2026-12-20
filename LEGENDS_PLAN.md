# LEGENDS — Development Plan & Architecture

LEGENDS is built inside the existing Shadow Nexus Wave project. It keeps the
same stack and backend (vanilla ES modules with no build step, Firebase project
`shadow-nexus-wave`, the Cloudflare Worker `wave-worker.js` and R2)
and adds a new, unified app shell at `/index.html` with its code in `legends/`.

The legacy `sfl-*.html`, `live*.html` and `founder-panel.html` pages are kept
working and untouched. The old `index.html` is preserved as `wave-classic.html`.

## 1. Inspection findings

| Area | What exists | Decision |
|---|---|---|
| Frontend | ~40k lines of multi-page vanilla HTML/JS, each page re-initialising Firebase and duplicating helpers | New modular SPA in `legends/`. Reuse `firebase-config-wave.js`, `snw-config.js`, the worker upload contract and the gift catalog |
| Auth | Email/password + Google via Firebase Auth | Reused. Adds username uniqueness, password reset and private-data split |
| Videos | `videos` collection, R2 multipart upload via Worker, Cloudflare Stream/HLS playback | Reused as the posts store (`mediaType: video \| photo`). Existing uploads appear in the Legends feed |
| Live | P2P WebRTC mesh over RTDB in `live.js` (5.4k lines). LiveKit token endpoints exist in the Worker but are unused | Legends live is also phone-to-phone (WebRTC mesh, signaling over RTDB `legendsMesh/`), rewritten in `legends/js/services/media.js`. No media server. Legacy live stays on legacy pages |
| Gifts | `snx-gifts.js` runs a **client-side** Firestore transaction on `wallets`/`giftTransactions` | **Bug:** rules deny those writes, so gifts always fail. Moved to an authenticated Worker endpoint |
| DMs | `waveDMs` rules exist, no UI | Legends messaging UI, with tightened rules |

### Security bugs fixed
1. Worker CORS used `origin.startsWith(allowed)`, so `https://shadowfirelive.com.evil.com` passed. Now an exact match.
2. `/livekit-token` had no authentication and accepted any identity and `canPublish`. Now it requires a Firebase ID token. Identity = verified uid. Publishing is allowed only for the room host or a seat the host approved.
3. `waveDMs` let any user create a conversation for others and post into any conversation. Now participants only.
4. `users/{uid}` (public read) stored `email`. Legends stores private data in `users/{uid}/private/account` (owner-only).
5. Anyone could overwrite another user's `followers`/`following` arrays. Legends uses a `follows` collection, and the rules allow only ±1 counter changes that match an existing or deleted follow document.
6. Notifications could be forged. Now `fromUid` must equal the caller.

## 2. Frontend architecture

```
index.html                 app shell (loads legends/js/app.js)
legends/
  css/legends.css          design tokens + all components
  js/app.js                bootstrap, nav, auth gate, route table
  js/core/                 config, firebase, router, store, dom helpers, format
  js/services/             data access only (no DOM): auth, users, posts, flames,
                           comments, social, messages, notifications, live,
                           battles, gifts, reports, search, uploads
  js/ui/                   icons, toast, sheet/modal, flame, gift panel + FX,
                           shared components (avatar, post tile, empty/loading)
  js/views/                one module per screen; each exports render(ctx)
                           returning a cleanup function
  tests/                   Playwright E2E against Firebase emulators,
                           and the real Worker code run in Node
  worker/legends-api.js    Legends Worker routes (imported by wave-worker.js)
```

Routing uses hash routes (`#/home`, `#/legend/:uid`, `#/live/:hostUid` …). They
work on Firebase Hosting and on the GitHub Pages CNAME without server config.

Primary navigation (4 buttons): **HOME · CREATE · LEGEND · LIVE FEED**.
Search, Messages and Notifications sit in the top bar.

## 3. Data model (Firestore)

| Path | Purpose | Writers |
|---|---|---|
| `users/{uid}` | Public Legend File: displayName, username, usernameLower, displayNameLower, bio, avatar, cover, accent, followerCount, followingCount, postCount, giftCoinsReceived, isPrivate, dmPolicy (everyone / legends / nobody), isLive | owner; others only ±1 on follower/following counts |
| `users/{uid}/private/account` | email (never on the public doc) | owner |
| `usernames/{lower}` | uid — username uniqueness | owner (create/delete) |
| `videos/{id}` | Posts: mediaType (video / photo / text), videoUrl / photoUrls[], thumbnailUrl, caption, creator*, flames, dailyFlames, comments, shares, giftCoins, visibility, status | owner; counters by others |
| `videos/{id}/comments/{cid}` | comments | author |
| `flames/{uid}_{postId}` | Flame of Shadows reaction (creatorId, day) | reactor |
| `dailyFlames/{uid}_{dayMillis}` | the once-per-UTC-day Daily Flame (worth 10) | reactor; rules verify the day |
| `follows/{a}_{b}` | a follows b | a |
| `waveBlocks/{a}_{b}` | a blocked b | a |
| `waveDMs/{a_b}` + `/msgs` | conversations and messages, read status, media | participants |
| `notifications/{uid}/items` | flame, follow, message, comment, mention, live_invite, battle_invite, gift | any user (as `fromUid`); owner reads |
| `liveRooms/{hostUid}` | live room: engine `livekit` (historical marker for in-app rooms; video is phone-to-phone), title, category, seats{}, mutedUids, battleId, viewers, flames | host; viewers/flames counters |
| `liveRooms/{hostUid}/liveMessages` | live chat | signed-in, non-muted |
| `liveRooms/{hostUid}/invites/{uid}` | co-host invites and requests | host / invitee |
| `battles/{id}` | two hosts, status, startsAt/endsAt, scoreA/B, winner | hosts; flame points by viewers (bounded); gift points by backend |
| `giftCatalog`, `wallets`, `giftTransactions`, `creatorEarnings` | existing monetisation collections | backend only |
| `reports` | user, post, live, message reports | any signed-in user |

## 4. Daily Flame of Shadows (signature reaction)
* **Flame**: tap to ignite or extinguish a blue shadow flame on any post. One per user per post. Counts toward `flames`.
* **Daily Flame of Shadows**: each Legend gets one per UTC day to bestow on one post, worth 10 flames, with its own full-screen animation and a notification to the creator. Long-press the flame button to bestow it. Firestore rules enforce it: the document id must contain `request.time.date()`.
* Creator stats (Legend File → Insights) show flames received today, over 7 days and over all time, plus Daily Flames received.

## 5. Live, co-hosting and battles
* Video is phone-to-phone (WebRTC mesh), no media server. Room `legends_{hostUid}`; signaling in the Realtime Database: `legendsMesh/{host}/peers/{uid}` (presence, removed on disconnect) and `legendsMesh/{host}/signals/{to}/{id}` (offers/answers/ICE, readable and deletable only by the recipient, sender must be the signed-in user).
* Publishers (host + seated co-hosts) send to every phone in the room; viewers only receive and never connect to each other. Exactly one side of each pair makes the offer (the sender of video, else the smaller uid), so offers never collide; connections are never renegotiated (a role switch opens new ones).
* Who may send video is enforced by every receiver against the Firestore room doc: media is only accepted from the host or a seated co-host, and a force-muted co-host's audio is not played.
* Capacity: each publisher uploads one copy per receiver, so video is limited to the first 12 viewers (`MAX_VIDEO_VIEWERS`); later viewers can chat and see a "live is full" note. With 3+ people on stage, phones send half-resolution video at a lower bitrate.
* ICE: STUN by default. Phones on strict networks (some carriers, corporate Wi-Fi) need a TURN relay: set the optional Worker secrets `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` (Cloudflare TURN) and the Worker's `/legends/ice` hands out credentials.
* Six seats: host plus up to 5 guests. The host invites; the viewer accepts or rejects. Viewers can also request a seat and the host approves. The host can remove a guest or force-mute their mic. Hosts can mute viewers in chat and delete messages. The layout adapts to 1–6 tiles.
* Battles: a host challenges another live host. The opponent accepts, then a 5-second countdown starts a timed battle (default 3 min, rules allow 30 s–10 min). Both rooms show a split screen of the two hosts. Score = flame taps (1 pt each, rate-bounded) + gift coin value (written by the backend). The winner is announced and the result is kept in battle history on both Legend Files.

## 6. What requires backend configuration (cannot be done from code)
| Feature | Needs |
|---|---|
| Live video | Deploy the Realtime Database rules (`database-wave.rules.json`, adds `legendsMesh`). Optional: Cloudflare TURN secrets `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` on the Worker so phones on strict networks can connect |
| Gifts | Worker secrets `WAVE_SA_CLIENT_EMAIL`/`WAVE_SA_PRIVATE_KEY` (already used by the social bridge) and a Worker redeploy. Coins are bought through the existing external PayPal worker |
| Video upload | Existing R2 multipart path in the Worker (already deployed); DM videos use it too. Photos (posts, avatars, covers, thumbnails, DM images) go to R2 via the Worker's authenticated `POST /legends/upload` (images only, 10 MB, stored under `legends/{folder}/{uid}/`) and are served by the Worker's GET route. Needs the Worker's `BUCKET` R2 binding; Firebase Storage is not used in production |
| Gift kill switch (optional) | Create `platformSettings/gifts` with `enabled: false` to pause gifting; per-gift price/enable overrides go in `giftCatalog/{giftId}` |
| Rules | `firebase deploy --only firestore:rules,storage,database --project shadow-nexus-wave` |
| Indexes | `firebase deploy --only firestore:indexes --project shadow-nexus-wave` |

The app checks these at runtime. If the Worker or the database rules are not deployed,
the UI says exactly that instead of pretending the feature works.

The new Worker code is in `legends/worker/legends-api.js` and is bundled into
`wave-worker.js` by wrangler (`npx wrangler deploy --config wrangler-wave.jsonc`).
`LEGENDS_EMULATOR` must **never** be set on the deployed Worker: it switches token
verification to the emulator's unsigned tokens.

## 7. Testing

Everything below runs locally against emulators. No production data is touched.

| Piece | How it runs in tests |
|---|---|
| Firebase | `firebase emulators:start --project shadow-nexus-wave --config firebase.test.json` (auth 9099, firestore 8080, database 9000, storage 9199) using the real rules files |
| Worker | `node legends/tests/worker-dev.mjs` bundles the real `wave-worker.js` and serves it on :8787 with `LEGENDS_EMULATOR=1` |
| App | any static server on the repo root (e.g. `python3 -m http.server 5173`), opened with `?emulator=1` |

Suites (set `NODE_PATH` to a folder with `playwright`, `TOOLS_DIR` to one with the `firebase@12.18.0` npm package and `esbuild`):

* `legends/tests/api-gifts.cjs`: Worker gift transaction, idempotency, catalog overrides, blocks, battle scoring, CORS (28 checks)
* `legends/tests/e2e-social.cjs`: register, text/photo/video posts, feed autoplay, flames, Daily Flame, comments, follow, notifications, DMs with read receipts, privacy enforcement, followers-only posts, profile edit, search, gifting, responsive screenshots
* `legends/tests/e2e-live.cjs`: 7 browsers, phone-to-phone video: go live, viewers, signaling rules, rogue-publisher rejection, viewer capacity, chat, flames, gifts, 6-person stage (request + invites), moderation (force-mute stops audio on other phones), layout changes, battle with flames + gifts, winner, history, end live
* `legends/tests/e2e-r2-upload.cjs`: image uploads to R2, generic upload/delete auth
* `legends/tests/e2e-routes.cjs`: connections, insights, settings, DM policy, private account, block/unblock, search, notification filters, logout/login, auth guard

## 8. Known limitations

* Notifications are in-app (real-time badges and list); device push notifications are not wired up.
* Buying coins goes through the existing external PayPal worker, which can't be run locally, so it was not exercised in tests. Gifting itself was tested with wallets seeded in the emulator.
* Video upload to R2 in production uses the existing multipart contract, which was not exercised here. Image uploads to R2 are tested (`e2e-r2-upload.cjs`) against an in-memory R2 stand-in in `worker-dev.mjs`.
* Google sign-in uses the standard Firebase popup; it was not exercised in automated tests.
* Live video is phone-to-phone: every co-host's phone uploads one stream per viewer. That is why video is capped at 12 viewers, and a full 6-person stage is heavy on phones. Tests run 7 browsers on one 4-core machine; with that much encoding at once a run occasionally misses a video.
* Cloudflare TURN (`/legends/ice`) was not exercised: the test environment can't reach Cloudflare. Without TURN, phones on some strict networks can't connect.
* The Worker's `/livekit-token` and `/legends/live/moderate` endpoints are no longer used by the app.
* Private accounts hide the post grid and lists from non-followers and make new posts followers-only; there is no follow-request approval step.

