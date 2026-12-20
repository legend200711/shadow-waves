# LEGENDS — Development Plan & Architecture

LEGENDS is built inside the existing Shadow Nexus Wave project. It keeps the
same stack and backend (vanilla ES modules with no build step, Firebase project
`shadow-nexus-wave`, the Cloudflare Worker `wave-worker.js`, R2, and LiveKit)
and adds a new, unified app shell at `/index.html` with its code in `legends/`.

The legacy `sfl-*.html`, `live*.html` and `founder-panel.html` pages are kept
working and untouched. The old `index.html` is preserved as `wave-classic.html`.

## 1. Inspection findings

| Area | What exists | Decision |
|---|---|---|
| Frontend | ~40k lines of multi-page vanilla HTML/JS, each page re-initialising Firebase and duplicating helpers | New modular SPA in `legends/`. Reuse `firebase-config-wave.js`, `snw-config.js`, the worker upload contract and the gift catalog |
| Auth | Email/password + Google via Firebase Auth | Reused. Adds username uniqueness, password reset and private-data split |
| Videos | `videos` collection, R2 multipart upload via Worker, Cloudflare Stream/HLS playback | Reused as the posts store (`mediaType: video \| photo`). Existing uploads appear in the Legends feed |
| Live | P2P WebRTC mesh over RTDB in `live.js` (5.4k lines). LiveKit token endpoints exist in the Worker but are unused | Legends live runs on LiveKit (an SFU is required for 6 publishers plus an audience). Legacy live stays on legacy pages |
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
                           the real Worker code run in Node, and livekit-server --dev
  worker/legends-api.js    Legends Worker routes (imported by wave-worker.js)
```

Routing uses hash routes (`#/home`, `#/legend/:uid`, `#/live/:hostUid` …). They
work on Firebase Hosting and on the GitHub Pages CNAME without server config.

Primary navigation (4 buttons): **HOME · CREATE · LEGEND · LIVE FEED**.
Search, Messages and Notifications sit in the top bar.

## 3. Data model (Firestore)

| Path | Purpose | Writers |
|---|---|---|
| `users/{uid}` | Public Legend File: displayName, username, usernameLower, displayNameLower, bio, avatar, cover, accent, followerCount, followingCount, postCount, flamesReceived, giftCoinsReceived, isPrivate, isLive | owner; others only ±1 on follower/following counts |
| `users/{uid}/private/account` | email, settings (messages-from, show-activity) | owner |
| `usernames/{lower}` | uid — username uniqueness | owner (create/delete) |
| `videos/{id}` | Posts: mediaType, videoUrl / photoUrls[], thumbnailUrl, caption, creator*, flames, dailyFlames, comments, shares, giftCoins, visibility, status | owner; counters by others |
| `videos/{id}/comments/{cid}` | comments | author |
| `flames/{uid}_{postId}` | Flame of Shadows reaction (creatorId, day) | reactor |
| `dailyFlames/{uid}_{dayMillis}` | the once-per-UTC-day Daily Flame (worth 10) | reactor; rules verify the day |
| `follows/{a}_{b}` | a follows b | a |
| `waveBlocks/{a}_{b}` | a blocked b | a |
| `waveDMs/{a_b}` + `/msgs` | conversations and messages, read status, media | participants |
| `notifications/{uid}/items` | flame, follow, message, comment, mention, live_invite, battle_invite, gift | any user (as `fromUid`); owner reads |
| `liveRooms/{hostUid}` | live room: engine `livekit`, title, category, seats{}, mutedUids, battleId, viewers, flames | host; viewers/flames counters |
| `liveRooms/{hostUid}/liveMessages` | live chat | signed-in, non-muted |
| `liveRooms/{hostUid}/invites/{uid}` | co-host invites and requests | host / invitee |
| `battles/{id}` | two hosts, status, startsAt/endsAt, scoreA/B, winner | hosts; flame points by viewers (bounded); gift points by backend |
| `giftCatalog`, `wallets`, `giftTransactions`, `creatorEarnings` | existing monetisation collections | backend only |
| `reports` | user, post, live, message reports | any signed-in user |

## 4. Daily Flame of Shadows (signature reaction)
* **Flame**: tap to ignite or extinguish a blue shadow flame on any post. One per user per post. Counts toward `flames`.
* **Daily Flame of Shadows**: each Legend gets one per UTC day to bestow on one post, worth 10 flames, with a special animation and badge. Firestore rules enforce it: the document id must contain `request.time.date()`.
* Creator stats (Legend File → Insights) show flames received today, over 7 days and over all time, plus Daily Flames received.

## 5. Live, co-hosting and battles
* LiveKit room name `legends_{hostUid}`. The token comes from the Worker after ID-token verification.
* Six seats: host plus up to 5 guests. The host invites; the viewer accepts or rejects. Viewers can also request a seat and the host approves. The host can remove a guest and mute their mic or camera. The layout adapts to 1–6 tiles.
* Battles: a host challenges another live host. A 5-second countdown starts a timed battle (default 3 min). Score = flame taps (1 pt each, rate-bounded) + gift coin value (written by the backend). The winner is announced and the result is kept in battle history on both Legend Files.

## 6. What requires backend configuration (cannot be done from code)
| Feature | Needs |
|---|---|
| Live video | Worker secrets `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (LIVEKIT_URL already set) and a redeploy of the Worker (`deploy-wave.sh`) |
| Gifts | Worker secrets `WAVE_SA_CLIENT_EMAIL`/`WAVE_SA_PRIVATE_KEY` (already used by the social bridge) and a Worker redeploy. Coins are bought through the existing external PayPal worker |
| Video upload | Existing R2 multipart path in the Worker (already deployed). Photos use Firebase Storage |
| Rules | `firebase deploy --only firestore:rules,storage,database --project shadow-nexus-wave` |
| Indexes | `firebase deploy --only firestore:indexes --project shadow-nexus-wave` |

The app checks these at runtime. If the Worker or LiveKit is not configured, the
UI says exactly that instead of pretending the feature works.
