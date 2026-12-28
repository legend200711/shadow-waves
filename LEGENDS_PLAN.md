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
  brand/                   the LEGENDS picture, the logo images made from it, and
                           make-icons.py (which also writes the install icons)
  css/legends.css          design tokens + all components
  css/admin.css            Admin Control Center styles (loaded when it opens)
  js/app.js                bootstrap, nav, auth gate, route table
  js/core/                 config, firebase, router, store, dom helpers, format;
                           adaptive.js (device, connection, performance modes),
                           storage.js (Firebase Storage, loaded when uploading),
                           push-open.js (the page a tapped notification is about)
  js/services/             data access only (no DOM): auth, users, posts, flames,
                           comments, social, messages, notifications, live,
                           battles, gifts, reports, search, uploads,
                           connection (offline / reconnecting),
                           push (notifications on this device)
  js/ui/                   icons, toast, sheet/modal, flame, gift panel + FX,
                           shared components (avatar, post tile, empty/loading),
                           net-status (the connection pill), push-ui and
                           notice-banner (notifications)
  js/views/                one module per screen; each exports render(ctx)
                           returning a cleanup function
  js/views/admin.js        Admin Control Center shell: entry, 2FA, section menu
  js/views/admin/          one module per Control Center section
  js/ui/admin/             Control Center parts: stat cards, tables, forms,
                           confirmed actions, charts
  shared/admin-roles.js    admin roles and permissions (the Worker enforces them)
  shared/live-mod.js       live moderators: permissions, limits (the Worker enforces them)
  shared/push-kinds.js     kinds of notifications: their words, pages and limits
  tests/                   Playwright E2E against Firebase emulators,
                           and the real Worker code run in Node
  tools/preload.mjs        writes index.html's module preloading and sw.js's
                           pre-cache list from the code (--check in tests)
  worker/legends-api.js    Legends Worker routes (imported by wave-worker.js)
  worker/admin-api.js      Admin Control Center API (mounted by legends-api.js)
  worker/live-mod-api.js   live moderators API (mounted by legends-api.js)
  worker/push-api.js       notifications on phones and computers (mounted by legends-api.js)
  worker/web-push.js       the Web Push standard: keys, encryption, sending
```

Routing uses hash routes (`#/home`, `#/legend/:uid`, `#/live/:hostUid` …). They
work on Firebase Hosting and on the GitHub Pages CNAME without server config.

**Updates while a tab is open.** Screens are loaded when first opened, so a tab opened before a
deploy can load a new screen alongside the older modules it already holds. If they don't fit
together (the new screen imports something an older module lacks), the router reloads the page
once to load a single, consistent version. It does this at most once a minute; after that it shows a "Reload"
message instead of freezing. The service worker revalidates `legends/` files with the server
(`cache: 'no-cache'`, a small 304 when unchanged), so the browser cache never mixes versions
right after a deploy. New code should still prefer namespace imports (`import * as X`) or fallbacks
when it relies on something newly added to an existing module, as `services/daily-flame.js` does.

Primary navigation (5 buttons): **HOME · GLOBAL · CREATE · LEGEND · LIVE FEED**.

HOME is videos only, full screen. GLOBAL (`#/global`, `views/global-feed.js`, `ui/post-card.js`) is a scrolling page of pictures and words, made with Create (Photos, Shadow Note). Its posts are `videos/{id}` like the others; what isn't a video (`isGlobal()` in `services/posts.js`) shows there and on Legend Files, never on Home, wherever it was posted from. No rules or index of its own: `globalPage()` reads the newest public posts and leaves the videos out.
Search, Messages and Notifications sit in the top bar.

**Logo and install icons.** They all come from one picture, `legends/brand/legends-logo-source.png`:
the reaper, wolf, cats and ravens over the LEGENDS / STAY LEGENDARY wordmark. `python3 legends/brand/make-icons.py`
(it needs Pillow) makes every image from it:
* the whole picture, on the sign-in, Join, password reset, claim-your-name, maintenance and
  account-restricted screens (`logoArt()` in `js/ui/icons.js`, `logo-256.webp` and `logo-512.webp`).
  It is smaller on short screens, so the form stays in view;
* the crowned "L" emblem from the reaper's chest, beside the LEGENDS wordmark in the top bar, the
  desktop menu and the Control Center (`logo()`, `emblem-64.webp` and `emblem-128.webp`). At 30 px the whole
  picture can't be made out. On phones 340 px wide or less the top bar is full, so the emblem keeps the old crest's 26 px;
* the install icons at the site root:
  * `icon-192.png`, `icon-512.png` and `apple-touch-icon.png` are the whole picture, edge to edge;
  * `icon-192-maskable.png` and `icon-512-maskable.png` shrink it into the maskable safe zone, on a
    blurred copy of itself, so an Android launcher's circle or squircle never cuts the letters;
  * `favicon-16x16.png`, `favicon-32x32.png` and `favicon.ico` are the emblem.

  The large ones use 256 colours: they look the same and are under half the size, and the service worker
  pre-caches them for every visitor.

The brand screens import the icons module as a namespace and fall back to `logo()`, so a tab opened before a
logo change still loads them (with its older logo) instead of reloading.

To change the picture:
1. Replace the source file and run the script.
2. Raise the `?v=` on the icon URLs in `manifest.json` and `index.html`. Chrome only notices new icons for an installed app when their URLs change.
3. Raise the service worker's `CACHE_VERSION`.

### Performance and connections

`LEGENDS_PERFORMANCE.md` has the full report: the audit, the before and after measurements and
the limitations. In short:

* `core/adaptive.js` reads the device and the browser's connection estimate (no user-agent
  sniffing) and picks a performance mode: High performance, Balanced (the default) or Data saver.
  A Legend can choose one in Settings → Performance & data. The mode decides how much of the feed
  loads ahead and the quality of live video, and Data saver turns decorative animations off.
* The feed loads covers and photos only around the post on screen, and prepares the next posts
  once the one on screen has loaded.
* `index.html` preloads the start-up modules. **After changing what the start-up modules import,
  run `node legends/tools/preload.mjs`**, which rewrites that list and the service worker's
  pre-cache list (`e2e-perf.cjs` fails while they're out of date).
* The connection pill (`ui/net-status.js`) shows Offline, Reconnecting, Weak and Back online,
  only when it helps.
* The live mesh joins again by itself after a phone's realtime connection drops, without changing
  anyone's seat.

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
| `notifications/{uid}/items` | flame, follow, message, comment, mention, live_invite, battle_invite, gift, live_mod, live (somebody I follow went live) | any user (as `fromUid`); owner reads. `live` by the Worker |
| `serverKeys`, `pushDevices`, `pushPrefs`, `pushLives` | notifications on phones and computers: the server's key, each browser's address, what each Legend wants to hear about, which lives were announced (`LEGENDS_NOTIFICATIONS.md`) | the Worker only. No app access at all |
| `liveRooms/{hostUid}` | live room: engine `livekit` (historical marker for in-app rooms; video is phone-to-phone), title, category, seats{} (each guest's name, avatar and slot, and what the host switched off: forceMuted, forceCamOff), mutedUids, the moderators' badges and what they decided in this live (mods, mutes, removed, pinned), battleId, battleLobby (a Host vs Guests battle's invitations while they're out), guestLayout (the host's Host vs Guests layout), guestSpot (who the host put in that layout's big or crowned box, Featured competitor or Champion vs Challenger, and the battle it was picked in), viewers, flames, giftCount (gifts received this live) | host; viewers/flames counters; giftCount, and the moderators' actions, by the Worker |
| `liveRooms/{hostUid}/liveMessages` | live chat | signed-in, not muted in this live or blocked from it |
| `liveRooms/{hostUid}/invites/{uid}` | co-host invites and requests (moderators the host lets see them can read them) | host / invitee |
| `liveTeams/{hostUid}` + `/mods`, `/inbox`, `/log`, `/lives/{live}/…` | the host's live moderators: each one's permissions and emergency shutdown, private messages, the moderation history, and per live the team chat, watch list, alerts and what each viewer is told (`LEGENDS_LIVE_MODERATORS.md`) | the Worker only; the host reads it, moderators only what the host allows |
| `battles/{id}` | duel: two hosts, status, startsAt/endsAt, scoreA/B, winner · stage battle (`kind: 'stage'`): room, participants (2–6 on the host's stage), format, teamOf, points{uid}, scores{t0…}, winner · Host vs Guests (a stage battle with `mode: 'guests'`, `format: 'ffa'`): status `invited` first, invited / accepted / declined (uids), hostPlays, removed (competitors taken out) | duel: hosts · stage: the host; points are viewers' taps only (bounded); gifts never write here |
| `battleStats/{uid}` | a Legend's Host vs Host record: wins, losses, draws, total, streak (the current run of wins), best (the longest run ever), lastBattle, lastAt, updatedAt | written only in the same write that finishes a duel the Legend was in, by exactly that battle's result (rules `battleRecordOk`); never deleted; any signed-in Legend reads |
| `battleStats/{uid}/modes/guests` | a Legend's Host vs Guests record, the same fields as the Host vs Host one, kept apart | written only in the same write that finishes a guest battle the Legend competed in to the end (rules `guestRecordOk`); a host who only hosts, and anyone taken out, gets nothing; never deleted; any signed-in Legend reads |
| `giftCatalog`, `wallets`, `giftTransactions`, `creatorEarnings` | existing monetisation collections | backend only |
| `creatorEarnings/{uid}/ledger`, `liveRevenue`, `giftReversals` | creator revenue sharing (`LEGENDS_REVENUE.md`) | Worker only, no app access |
| `testEntitlements/{uid}` | TEST coins grant: `unlimitedGiftCoins` (true), `username` (section 7) | Firebase console only; the account and founders can read it |
| `testGiftTransactions/{uid}/gifts/{id}` | the TEST gift ledger: one record per TEST gift, labelled TEST | backend only; the account and founders can read it |
| `reports` | user, post, live, message reports | any signed-in user |
| `dailyFlameCommunities/{creatorId}/members/{viewerId}` | THE DAILY FLAME: one viewer's progression with one creator (xp, level, streak, bestStreak, lastDay, total …) | that viewer, one Daily Flame per UTC day, validated by the rules (section 6) |
| `…/members/{viewerId}/claims/{day}` | XP history: one record per Daily Flame (award, streak, XP and level before/after) | that viewer, in the same transaction |
| `…/members/{viewerId}/rewards/{rewardId}` | unlocked rewards with the time they were earned | that viewer, only when earned |
| `dailyFlameCommunities/{creatorId}/levelUps/{viewerId}_{level}` | level history | that viewer, in the same transaction |
| `siteSettings/dailyFlame` | optional Daily Flame configuration (XP table, awards, rewards, pause switch) | founder only |
| `users/{uid}.moderation` | a restriction set in the Admin Control Center: `status` (active, suspended, banned), `until`, `liveUntil`, reason, message (section 9) | the Worker only; the rules refuse every app write to it |
| `siteSettings/features`, `siteSettings/app`, `siteSettings/giftCategories` | feature switches and the maintenance message, application settings (default battle length), gift categories | the Worker (Admin Control Center); public read |
| `giftCatalog/{id}` | also custom gifts: `custom: true`, name, coins, image, animation, category, order, enabled | the Worker (Admin Control Center) |
| `adminRoles/{uid}` | administrator role (super_admin, moderator, finance_admin, support_admin) and a super admin's `permissions` | by the owner through the Worker. The owner isn't here: it is pinned in the Worker, and an `owner` record here counts for nothing. No app access at all |
| `adminSessions`, `adminSecurity`, `adminAudit`, `adminRate`, `adminLimits`, `adminConfig`, `adminStats`, `adminBroadcasts`, `moderationCases`, `appeals`, `walletAdjustments`, `announcements`, `activityDays`, `activityMonths`, `liveSessions` | Admin Control Center records: sessions (token hashes only), 2FA, the audit log, rate limits, daily coin limits, security policy, analytics cache, notification deliveries, moderation cases, appeals, coin adjustments, announcements, daily and monthly activity, past lives | the Worker only. No rules match these, so the app can't read or write them |

## 4. Daily Flame of Shadows (signature reaction)
* **Flame**: tap to ignite or extinguish a blue shadow flame on any post. One per user per post. Counts toward `flames`.
* **Daily Flame of Shadows**: each Legend gets one per UTC day to bestow on one post, worth 10 flames, with its own full-screen animation and a notification to the creator. Long-press the flame button to bestow it. Firestore rules enforce it: the document id must contain `request.time.date()`.
* Creator stats (Legend File → Insights) show flames received today, over 7 days and over all time, plus Daily Flames received.

## 5. Live, co-hosting and battles
* Video is phone-to-phone (WebRTC mesh), no media server. Room `legends_{hostUid}`; signaling in the Realtime Database: `legendsMesh/{host}/peers/{uid}` (presence, removed on disconnect) and `legendsMesh/{host}/signals/{to}/{id}` (offers/answers/ICE, readable and deletable only by the recipient, sender must be the signed-in user).
* Publishers (host + seated co-hosts) send to every phone in the room; viewers only receive and never connect to each other. Exactly one side of each pair makes the offer (the sender of video, else the smaller uid), so offers never collide; connections are never renegotiated (a role switch opens new ones).
* Who may send video is enforced by every receiver against the Firestore room doc: media is only accepted from the host or a seated co-host, a force-muted co-host's audio is not played, and a co-host whose camera the host turned off is not shown. That co-host's own phone obeys too, also after a reload: it sends neither.
* Moderators (full description in `LEGENDS_LIVE_MODERATORS.md`; `ui/live-mod*.js`, `services/live-mod.js`, `legends/worker/live-mod-api.js`): the host picks up to 20, for one live or for every live, and switches 13 permissions on or off for each (messages, warnings, timed mutes, removing, blocking, pinning, spam, reports, viewers, watch list, stage requests, guests). At most two can also be trusted with ending the live in an emergency. The Moderator Dashboard (the shield button) has the team, people, a private channel and a history the host can undo from. The Worker checks every action in the same transaction that makes it; the app writes none of it. A viewer who was removed or blocked gets no video either: each sending phone refuses them (`policy.isRefused` in `services/media.js`).
* Capacity: each publisher uploads one copy per receiver, so video is limited to the first 12 viewers (`MAX_VIDEO_VIEWERS`); later viewers can chat and see a "live is full" note. With 3+ people on stage, phones send half-resolution video at a lower bitrate.
* ICE: STUN by default. Phones on strict networks (some carriers, corporate Wi-Fi) need a TURN relay: set the optional Worker secret `TURN_KEY_API_TOKEN` (Cloudflare TURN; its ID isn't secret and is in `rtc-api.js`) and the Worker's `/legends/ice` hands out credentials.
* Through Cloudflare (built, **switched off**; `shared/live-video.js`, `services/live-cloud.js`, `legends/worker/rtc-api.js`): each phone on stage sends its camera once to Cloudflare Realtime (SFU), and up to 50 viewers (`CLOUD_MAX_VIEWERS`, kept by the Worker) watch from there. It needs the Worker secret `REALTIME_APP_SECRET` (the App ID isn't secret and is in `rtc-api.js`) **and** the switch in the Admin Control Center (Settings → Application → Live video through Cloudflare: Off / Try it on some lives / On for every live; `siteSettings/liveVideo`). Every pair of phones works out from the same presence (`cf`, `w`) which way it uses, so a phone or a camera that can't get through goes phone to phone, and so does everybody when Cloudflare is down. While a camera goes through Cloudflare its phone makes at most 2 extra copies (`BESIDE_CLOUD` in `media.js`, small ones) for viewers who can't use it, so the phone stays cool; other viewers wait and keep trying Cloudflare. Viewers who are removed are cut off at Cloudflare (`/legends/rtc/drop`). Cost: $0.05 per GB sent to viewers after 1,000 GB a month, shared with TURN (about 0.3 GB per viewer per hour). Only tried against a stand-in (`tests/fake-realtime.cjs`) until the first test live with the real service.
* Six seats: host plus up to 5 guests. While the host's camera goes through Cloudflare there are nine (`CLOUD_STAGE` in `shared/live-video.js`): the host's phone writes `liveRooms/{host}.stageMax`, and the rules (`seatsOk()`) and the Worker allow more than 5 guests only for hosts whose lives may use Cloudflare (`siteSettings/liveVideo`). When that is switched off or Cloudflare is lost, whoever is on stage stays and nobody new comes past six. Battles stay at up to six people; the others sit on the bench. With more than six on stage each camera is sent at 180 kbps. The host invites; the viewer accepts or rejects. Viewers can also request a seat and the host approves or declines. The host can remove a guest, force-mute their mic or turn their camera off; a guest can leave the stage. A guest whose camera is off shows as their photo and is still heard; when the host allows the camera or the mic again it stays off until the guest turns it on, so nobody else can switch on a guest's camera. A new seat starts with both allowed. A seat without a slot (what is left when the host changes a guest's seat just as they leave it) doesn't count as a seat (`normalizeRoom`). None of this ends the broadcast or touches anyone else's connection. Hosts can mute viewers in chat and delete messages.
* Co-host video stage (`legends/js/ui/stage-layout.js`): with 2–6 people the cameras are equal portrait boxes (a phone held upright) across the full width of the screen, 2 px apart on black, in the part of the screen nothing covers: below the top bar and a battle's score bar, above the chat and the buttons on upright screens; on wide screens the chat has a column on the left, the buttons a rail on the right, and the stage is centred between them. Each picture fills its box (`object-fit: cover`), centred on faces and upper bodies (`object-position` 50% 35% by default; the host can move it per person, see Framing). A box only crops a little: when filling it would cut more than 40% of the picture's height, or more than 20% of a portrait camera's width (40% of a landscape one's), the picture is shown whole over a blurred copy of itself instead (a laptop webcam in a portrait box, a phone in a tall narrow box), so no head or shoulders are cut off. The copy is a canvas a few pixels wide, redrawn from the picture 4 times a second and stretched over the box, so phones never blur a second live video every frame. The stream itself is never changed. The stage is redone when people join or leave, the layout changes, the screen turns, or a camera's size is known. A solo host stays full screen.
* Camera box information stays off faces (`cameraBox` in `views/live-room.js`): a HOST / CO-HOST / CO-HOST LIVE tag top-left; a small pill bottom-left with the person's photo, a crown for a host, their name, "you", their microphone (on, green while they talk (`ui/speaking.js`, a level meter on the audio already playing; nothing pulses and nothing is drawn over the picture), off, or muted by the host), camera off, and connection (connected, weak, lost, connecting); the host's ⋯ top-right (mute, turn off camera, adjust framing, spotlight, Legend File, remove) and Battle / End on a linked live's camera. On small boxes they shrink (`tl-sm`, `tl-xs`, `tl-narrow`); on boxes too small for them (a Spotlight strip under 56 px) only the picture is shown, and on boxes under 72 px wide the ⋯ is hidden (the host manages those guests from a bigger layout or the Invite sheet). In a battle, a box under 260 px wide has no room for the tap and gift buttons beside a whole name, so the name gets the box's width and the buttons move: on tall boxes (`tl-tall`: at least 1.6 times as tall as wide and 220 px tall; 1v1 and 3v3 on most phones) they sit just above the name, still below the shoulders; on shorter ones (`tl-side`; 2v2 on phones, battles on small phones), where only the name's row fits below the shoulders, they stand one above the other at the box's right edge, halfway down, beside the face. Wider boxes keep the name and the buttons in one row. On narrow battle boxes (3v3 on a phone) the name goes without its photo, on your own box too: the box's team colour already says whose side they are on.
* Record a video for a post (`legends/js/ui/video-recorder.js`, `legends/js/media/recording.js`; Create → Video): camera, front/back switch before filming, 3-2-1, up to 60 seconds, watch it, use it or record again; then the usual composer. Positive ideas to talk about are shown to the person filming only. MP4 where the browser records it, else WebM rebuilt with its length. A call or another app ends the recording and keeps it. Browsers that can't record only show the upload.
* Go Live page (`legends/js/views/go-live.js`): the button works as soon as the page is open. A tap while the camera is still starting, or while the browser is still asking for it, counts: the button says "Waiting for your camera…" and the live starts by itself once the camera is on, with the title and choices as they are then. When the camera is refused or missing nothing starts by itself: the page says so and the button is back, for whoever wants to go live without one. Leaving the page while it waits starts nothing, and a camera allowed too late is let go. The button takes taps 0.6 s after the page opens, so the second tap of a double tap on the "Go Live" that led there can't start a live by accident. An account that can't go live is told at the tap. Messages stand under the header there, off the button; on a phone lying down the replay and the moderators share a row, so the title stays on the screen.
* Live header on phones (`legends.css`): one line, so the cameras keep their room. The Follow button is a round icon (its label kept for screen readers) and the badges are tighter, so the host's name has room and Follow stays tappable; a viewer's header shows one status badge, REC while the live is recorded, else LIVE (the host's shows both); under 340 px the gift count gives way. Battle score bars sit just below the header wherever it ends (`--head-b`, measured by the relayout).
* Duels on the same stage (`legends/js/ui/battle-ui.js`): a duel with another live draws on this live's stage too: this live's host and the other live's host (blue and violet) with Flame / Gift buttons on each, in the battle layout this live's host picked (seven: Side by side, Top & bottom, Leader big, Me big, Opponent big, Face-off, Widescreen; `BATTLE_LAYOUTS` in `ui/stage-layout.js`, saved as `liveRooms/{host}.battleLayout`); this live's co-hosts stay connected and sit small on a bench below. The score bar, the timer and who leads sit above the stage. Starting or ending a duel only re-draws the boxes: nobody's connection changes. Checked by `legends/tests/e2e-duel-framing.cjs` and `e2e-host-battle-long.cjs` with phone cameras and a laptop webcam on phone, small phone, tablet, laptop and desktop sizes.
* Three independent states (`liveMode(room)` in `services/live.js`, shown as `data-live-mode` on the room): **solo** (host alone), **cohost** (host + up to 5 guests in `seats`, no battle) and **battle** (an optional battle on top, `battleId`). Inviting, accepting, removing or a guest leaving only changes `seats`; only the host's Battle button sets `battleId`. Co-hosting has no timer, scores, teams or battle requirement, and ending a battle returns to co-hosting with everyone still connected. If guests leave a stage battle until fewer than two sides are on stage, the host's app ends that battle (cancelled, no winner) and co-hosting carries on.
* Camera layouts (`legends/js/ui/stage-layout.js` `LAYOUTS`, picker in `views/live-room.js`): Auto (whichever shows the smallest face biggest), Side by side (one row), Two columns and Three columns (rows of 2 or 3; a short last row is centred, or shown whole across the width), Large host (the host big, the others in a column beside them), Equal grid (the same size for everyone) and Spotlight (one big camera, the host picks who, the others in a strip below it on upright screens, beside it on wide ones). Saved keys from the earlier picker still work (stack → Auto, three → Three columns, grid4 → Two columns, grid6 → Three columns). The picker opens on the host's phone when co-hosting starts (not when it starts with a battle) and from the Layout button. Tapping a layout previews it on the host's phone only (drawings are made for the people on stage and this screen's free area); Apply writes `liveRooms/{host}.layout` / `.spotlight`, which every viewer and guest follows (already allowed by the host's room-update rule). Layouts add rows when more people join and shrink when fewer are there, so nobody is ever dropped. A layout change only moves boxes; no connection, camera or microphone is touched. A running stage battle keeps its own arrangement (the picker is locked); during a duel the picker offers the battle layouts instead. The chosen layout comes back after the battle.
* Framing (`liveRooms/{host}.framing`, `setFraming` in `services/live.js`): the host can move anyone's picture inside its box (Framing in the picker, or Adjust framing in a guest's ⋯). The arrows move the visible part 10% a tap and Reset goes back to the default. Everyone sees the new position (`object-position`; the replay recording follows it); the camera and the stream are not touched. Allowed by the existing host room-update rule.
* Co-hosting with another live (`legends/js/ui/live-link.js`, `services/live.js` link functions): a host finds another live under Battle or the Invite sheet ("Co-host with another live") and taps Co-host. That writes `liveRooms/{them}/links/{me}` (pending). The other host sees "… wants to co-host with you" and accepts (sets their own room's `link`) or declines. The inviter's app sees the accept and sets its own `link`. The lives are linked while both rooms point at each other: every phone in each live shows the other host as one more camera ("CO-HOST LIVE"), received from the other live like a viewer would, so neither live's own connections change. Only the partner host is shown (their co-hosts stay on their own live). No battle starts; the host has Battle (a duel with the linked live, reusing the link's connection) and End on the partner's tile. Ending: a host clears their own `link`; the other side clears theirs when it sees it, also when the partner's live ends or they never link back (30 s). A partner whose page reloads stays linked (their live waits 45 s for them). A live co-hosting with another live can only be challenged by that live.
* Stage battles (`legends/js/services/battle-session.js`, `legends/js/ui/stage-battle-ui.js`): the people on one live's stage battle each other: 1 vs 1, 2 vs 2, 3 vs 3, or a free-for-all of 3–6. The host picks the format and teams in the Battle sheet. A battle is its own `battles/{id}` doc (`kind: 'stage'`, `teamOf`, `points` per person, `scores` per team); the room only points at it (`battleId`, `battleKind: 'stage'`). The battle draws on top of the stage (team colours, points, Flame/Gift on each battling tile, people not battling on a bench) and never opens or closes a connection, so finishing, ending early or a rematch (same line-up, no invites) leaves everyone connected. Scoring is viewers' taps only: each tap on a battling person's Flame button is 1 point for that person and their team, so teammates' taps add up (sent in batches every 0.9 s, rules: one person per write, 1–25, same amount on their team; taps beyond 25 go in the next write, none is dropped). Gifts never change points or scores: a gift to someone battling is still sent, paid, animated, shown in the chat and recorded (with its battle and team), but the gift endpoint doesn't write to the battle. The HUD shows each team's live tap total and each battler's taps on their tile. The host's phone finalises once time is up and the last taps are in (2.5 s after the end: taps are sent every 0.9 s and the rules accept them until 2 s after the end), so a tap in the last second still counts; the winner is the team with the most taps, and the rules check it against the scores. The results then stay until the host picks **Battle again** (same line-up, scores and timer reset, no invites) or **Just hang out** (back to co-hosting, no timer, scores or battle controls). Nobody's connection, camera or microphone changes either way.
* Battle results on the screen (`.sb-results`, every kind of battle): below the cameras where there is room, so nobody is covered; otherwise centred in the area between the header and the live's buttons, which `relayout()` measures on every screen. They never cover a button of the live (Leave stage, End live, the microphone, the chat box). What doesn't fit scrolls inside the card, with the host's choices always in view; a phone lying down gets a lower card (the winner beside the title). An invitation, a moderators' notice and the sound button stand above them.
* Host vs Guests (full description in `LEGENDS_GUEST_BATTLES.md`; `services/guest-battle.js`, `ui/guest-lobby.js`): the host invites up to five of the guests on their stage (Battle → Live Battles, first section), for 1, 3 or 5 minutes, and battles too or only hosts (at most six competitors). Sending the invitations closes the window; each guest accepts or declines (a guest who declines stays on stage, connected); the host sees every answer on a summary docked on the live (Manage opens the window again), can replace, remove or invite again, and starts once two will battle. Everyone battles on their own: the score bar ranks every competitor with their photo, name, taps and gifts received, and the host picks the layout for everyone from those that fit the competitors: Auto, the eight from the host's design (Full-screen split with VS, Host in the middle, Host above, Three equal boxes, Champion vs Challenger with a gold border, crown and win streak, the four-guest grid, the five-guest arena, Featured competitor) and the six earlier ones. The winner and every competitor's record (`battleStats/{uid}/modes/guests`, wins, losses, draws, win streak, best streak) are written in one transaction; a host who only hosts gets no result. Ending the battle never ends the live or moves anyone off the stage.
* Duels (host vs host, full description in `LEGENDS_HOST_BATTLES.md`): a host challenges another live host for 1, 3 or 5 minutes (rules allow 30 s–10 min). The opponent accepts or declines; accepting links the two lives (co-hosting), so each live shows the other host and the battle uses that connection. A 10-second preparation shows both hosts, the length and a countdown, then the battle; all of it counts on the server's clock (`core/clock.js`), so every phone agrees. Score = viewers' taps only (1 point a tap on a side's Flame button, sent every 0.9 s, at most 25 a write, the rest in the next write). Gifts are still sent, paid, shown in both lives, popped on the gifted host's box and recorded, but never change the score. The winner (the side with more taps, decided 2.5 s after the end so last-second taps count) is announced with the series (rounds, score, wins in a row), and each host chooses: Battle again (1, 3 or 5 min; a new round in the same series, same connections), Keep hanging out (still co-hosting) or End co-hosting (both lives carry on alone). Duplicate and crossed invites end up as one battle. A host reloading keeps their live for 45 s (`awayAt`); if the opponent's live really ends mid-battle, the battle is cancelled and the remaining live carries on. Each host's Host vs Host record (`battleStats/{uid}`: lifetime wins, losses and draws, the current and the best win streak) is counted in the same transaction that finishes the battle, exactly once: the rules refuse a duel finished without both records, and every other record write. It shows in the top-left corner of each host's box from the preparation to the results (🏆 wins, 🔥 win streak; with the words on boxes with room for them, the numbers by their icons on smaller ones) and updates on every phone the moment a battle is counted. A loss puts the current streak back to 0, the best streak never goes down, and a draw leaves both streaks as they were. The Legend File's Battles tab shows the stored record (battles, wins, losses, draws, win rate, best and current win streak), the most battled opponents, recent battles with length, final score and date, and the stage battle record.

## 6. THE DAILY FLAME (60-level LIVE loyalty system)

THE DAILY FLAME is a loyalty system that belongs to each creator. It runs inside the creator's live. It is not a battle,
competition or leaderboard: it never touches battle scores, gifts, coins or wallets. It is also
separate from the post reaction "Daily Flame of Shadows" (section 4), which is unchanged.

**How it works**
* In every live, viewers and co-hosts have a Daily Flame button. It is an animated electric-blue flame with a progress ring and their level with this creator. A dot means today's Daily Flame is ready; a check means it is sent.
* The button opens the Daily Flame panel, which shows:
  * the creator's name, username and picture;
  * the viewer's level crest, title, XP and a progress bar;
  * whether today's Daily Flame is sent, and if so, the countdown to the next one (in local time and 00:00 UTC);
  * the current and best streak, total Daily Flames and the first day;
  * the unlocked badge, the next reward and the Level 60 goal;
  * a Rewards tab (every reward, locked or unlocked) and a History tab (level-ups and XP received).
* Each viewer can send **one free Daily Flame per creator per day**, while the creator is live. The viewer sees a confirmation animation and, on a new level, a level-up celebration. Levels 10, 20, 30, 40 and 50 get milestone animations; Level 60 has its own legend celebration.
* Everyone in the live sees:
  * a chat line ("X sent their Daily Flame" or "X reached Level N · title");
  * the flame arriving (with the sender's unlocked effect);
  * a "reached Level N" banner.
* Viewers with the chat badge show their level next to their name in that creator's chat, and their unlocked name colour.
* The creator has a community button in the live (with today's count) and **Insights → Daily Flame**. Both show members, Daily Flames today, highest level and longest active streak, with four lists:
  * Activity;
  * Top levels;
  * Streaks;
  * recent Level-ups.
* Notifications:
  * `df_level` to the viewer on every level-up;
  * `df_milestone` to the creator when a viewer reaches 10/20/30/40/50/60.

**Daily reset policy.** Every Legend's day is the UTC calendar day: `day = floor(server time / 86,400,000 ms)`, so everyone resets at
00:00 UTC (shown in each viewer's local time). The rules use the server clock (`request.time`) and the app uses the
Realtime Database server-clock offset, so device clocks and time zones can't change the day.

**XP and the 60 levels.** A Daily Flame is worth 10 XP, plus 1 XP for each day of streak beyond the first. The bonus is capped at +10, so a Daily Flame is worth at most 20 XP.
The XP needed from level L to L+1 is `round(10 + 2(L−1) + 0.05(L−1)²)`. That gives a curve that gets steeper at higher levels
(`LEVEL_XP` in `legends/shared/daily-flame.js`, mirrored in the rules). With a perfect streak:

| Levels | Title | Total XP | XP per level | Reached on (perfect streak) |
|---|---|---|---|---|
| 1–10 | Flame Starter | 0 → 171 | 10–29 | day 0 – day 12 |
| 11–20 | Rising Flame | 203 → 635 | 32–62 | day 13 – day 35 |
| 21–30 | Flame Keeper | 701 → 1,484 | 66–105 | day 38 – day 77 |
| 31–40 | Shadow Flame | 1,594 → 2,818 | 110–158 | day 83 – day 144 |
| 41–50 | Legendary Flame | 2,982 → 4,737 | 164–221 | day 152 – day 240 |
| 51–59 | Eternal Flame | 4,965 → 7,047 | 228–286 | day 251 – day 356 |
| 60 | LEGEND OF THE FLAME | 7,341 | 294 | day 370 |

Level 60 is the maximum: XP keeps counting, but the level stays 60 and the rules refuse 61. A level is never taken away,
even if the table is changed later.

**Streaks.** A streak continues when a viewer sends on the next UTC day after their last one. If they miss a day, the next Daily Flame starts a new
streak of 1. `bestStreak` keeps the historical best. A day is counted once (the claim id is the day number). Streaks, like
levels, are separate for every creator.

**Rewards (cosmetic, recognition only).**

| Level | Rewards |
|---|---|
| 1 | Flame Starter badge |
| 3 | LIVE chat badge (level chip in that creator's chat) |
| 6 / 18 / 28 / 38 / 48 / 58 | name colours: electric, cyan glow, neon, shadow violet, legendary gold, holographic |
| 10 / 20 / 30 / 40 / 50 | milestone celebrations seen by the whole live |
| 11 / 21 / 31 / 41 / 51 | Rising, Keeper, Shadow, Legendary and Eternal Flame badges |
| 15 / 35 / 55 | animated Daily Flame effects: Ember Burst, Shadow Blaze, Eternal Inferno |
| 25 / 45 | Keeper frame, Legendary frame (profile picture frames) |
| 60 | LEGEND OF THE FLAME badge, Legend crown frame, Legend of the Flame celebration |

Streak achievements: Spark (3 days), Week of Flame (7), Unbroken (14), Month of Flame (30), Devoted (60), Hundred Flames (100), Year of Flame (365).

**Configuration (no code change needed).** You can create `siteSettings/dailyFlame` in the Firebase console. It is optional; without it the defaults above apply. It accepts these fields:
* `enabled` (false pauses sending)
* `baseXp`, `streakBonusXp`, `streakBonusCap`
* `levelXp`: exactly 60 increasing numbers starting at 0
* `rewards`: a list of `{ id, type, name, desc, color | fx | frame, enabled }`

The rules read the same document, so the server enforces the new values at once. A reward's id says what unlocks it:
`L25-…` means level 25 and `S7-…` means a 7-day best streak. That is why new rewards need no rules change. `enabled: false` hides a built-in reward.
Reward types the UI draws: `badge`, `chat-badge`, `name-color` (`color` or `"holo"`), `effect` (`fx`: ember, shadow, eternal),
`frame` (`frame`: keeper, legendary, legend), `milestone`, `streak`.

**Server-side validation.** Firestore security rules check every claim. One transaction writes:
* the member doc;
* `claims/{today}`;
* any level-up record;
* any new reward records (up to 6);
* the optional chat line.

The rules require all of the following:
* The writer is the viewer: signed in, not anonymous, and not the creator.
* The creator's room is `live`, and the creator hasn't blocked the viewer.
* The new `lastDay` is today's server day and the previous one was earlier.
* `streak`, `bestStreak`, `total`, `xp` and `level` are exactly what the formula gives.
* `lastAt` is the request time, and `claims/{today}` exists once the write completes.

Level-up, reward and chat-line records are accepted only if they match the member doc written in the same request.
Two requests at the same moment can't both succeed: the second transaction sees today's claim and is refused. This was tested with 5 simultaneous
requests: exactly one succeeded. Chat messages may carry `dfLevel` only if it equals the sender's real level with that host.

**Privacy.** A member's progression, claims and rewards can be read only by that viewer and that creator. A level-up can be read by the creator and that viewer.
No one else can list a creator's community. Member records hold only public profile fields (name, username, picture), never email.
No composite indexes are needed (all queries use one field).

## 7. TEST coins (gift testing without real money)

An administrator can give one account unlimited **TEST coins** so it can test every gift, as
often as needed, without buying coins. TEST coins are not currency. They are never stored as a
balance, involve no payment, receipt or purchase, and never become anyone else's coins.

**Granting: Firebase console only.** No screen in the app can grant, change or remove TEST
coins. The rules refuse every client write to `testEntitlements`, from the account itself and
from founders too.
1. Find the account's user ID. In Firestore → `usernames` → the document named after its
   username, copy the `uid` field. That is the authenticated user ID; never pick an account by
   display name.
2. Firestore → start collection `testEntitlements` → Document ID: that uid. Add the fields
   `unlimitedGiftCoins` (boolean) `true` and `username` (string, the account's username).
3. To end it, set `unlimitedGiftCoins` to `false` or delete the document. To switch TEST coins
   off for every account, set `platformSettings/gifts` → `testCoinsEnabled` (boolean) `false`.

**How the Worker checks it.** On every gift, inside the gift transaction, the Worker reads the
sender's `testEntitlements/{uid}`. It uses TEST coins only when all of these hold:
* `unlimitedGiftCoins` is `true`;
* the record's `username` is the sender's current profile username;
* `usernames/{username}` belongs to that same uid.

A renamed account stops being a test account until its record is updated. While the app shows
TEST coins, it asks the Worker for a TEST gift (`mode: 'test'`). If the grant no longer applies,
the Worker refuses with `test_coins_unavailable` instead of charging real coins. An account with
a valid grant always sends TEST gifts and never spends its real coins.

| | Paid gift | TEST gift |
|---|---|---|
| Sender | wallet debited | wallet untouched; the gift panel shows ∞ TEST coins and hides "Get coins" |
| Recipient | `creatorEarnings` (their share: `LEGENDS_REVENUE.md`), `giftCoinsReceived`, post `giftCoins` | nothing: no coins, no earnings, nothing withdrawable |
| Record | `giftTransactions/lg_…` | only `testGiftTransactions/{sender}/gifts/test_…`, see below |
| In the live | animation, chat line with the coins | the same animation and chat line, with the sender's @username and a TEST tag in place of coins |
| Live gift count (`liveRooms.giftCount`) | +1 | +1 |
| Battle points | none: battles count viewers' taps only | none: battles count viewers' taps only |
| Notification | "sent you Wolf (100 coins)" | "sent you Wolf · TEST gift (no coins)" |

Each TEST ledger record holds:
* `label: 'TEST'`, `test: true`, `status: 'TEST_COMPLETED'` and `currency: 'TEST_COINS'`;
* the sender and the recipient (name and @username);
* the gift, its tier and its value (`coinValue`);
* where it was sent: `contentType` / `contentId`;
* the live: `liveId` and `liveStartedAt`, plus `battleId` for battles;
* `createdAt`, the date and time (server time).

The tester sees these records in Insights → Gifts → "TEST gifts". They are listed apart from real
gifts and are never counted in any coin total.

## 8. Live replays and clips (Funny moments)

**What the existing infrastructure could do.** Lives are phone-to-phone WebRTC (no media
server), so nothing in the cloud ever sees the video and nothing records it. The only
video storage is the Worker's R2 bucket (the existing multipart upload path). Recording is
therefore done on the host's phone and uploaded to R2 through the Worker:

* **Recording** (`legends/js/media/stage-recorder.js`, `legends/js/services/replay-recorder.js`).
  A canvas draws the live stage as viewers see it: the host, the co-host tiles, the battle bar
  and names, with avatars for cameras that are off. Frames are drawn on the main thread at up to
  24 a second; a frame that took long (a slow phone, six cameras) is followed by as long for the
  live before the next, so the host's taps and chat stay quick and the replay gets fewer frames. A Web Audio mixer mixes the host's mic,
  the co-hosts and a battle opponent. MediaRecorder encodes VP8/Opus WebM in 2 s chunks with
  a key frame every 2 s. Chunks go to IndexedDB first (`legends-replays`), so a crash, a reload
  or a dead battery doesn't lose the recording. Finished 8 MiB parts upload to R2 *during*
  the live, so only the last part is left when it ends.
* **Seekable file** (`legends/js/media/webm.js`). MediaRecorder WebM has no duration and no
  index, so it can't be seeked. When the live ends, the phone rebuilds the header (Duration,
  SeekHead) and appends a Cues index; space for the header is reserved up front, so parts
  already uploaded never change. The result was checked with ffprobe/ffmpeg: it decodes and
  seeks.
* **Saving.** When the live ends the host chooses a title, who can watch (everyone, Legends
  only, only me) and whether viewers may clip. If they close the app instead, the replay is
  kept **private**. Unfinished uploads resume the next time LEGENDS opens on that device. A
  "Saving replay" chip shows progress and offers retry after a failure.
* **Clips** (`legends/js/media/clipper.js`, `#/clip/:id`). The editor reads the replay's index
  with byte ranges and cuts the chosen range by copying frames, with no re-encode; a clip
  starts at the key frame at or before the chosen start. Clips are up to 60 s and highlights
  up to 10 min. If a file can't be copied (for example an MP4), the editor re-encodes that part
  in the browser instead.
* **Storage and access** (`legends/worker/media-api.js`). Files live at
  `legends/replays/{uid}/{id}.webm` and `legends/clips/{uid}/{id}.webm`; only their owner can
  upload there. The Worker serves them with byte ranges (for seeking) only when:
  * the video is published and public right now (it checks Firestore as an anonymous visitor
    and remembers the answer for 5 s); or
  * the link carries an HMAC signature from `POST /legends/media/url`. That endpoint reads the
    video with the caller's own ID token, so the Firestore rules decide who gets a link: the
    creator, followers for "Legends only", the host for a clip of their live, and moderators.
  Links last 2 hours, and the app asks for a new one when a link expires mid-playback. Deleting
  goes through `POST /legends/media/delete`, which removes the file and the post.

**Data.** Replays and clips are documents in the existing `videos` collection, so comments,
flames, shares, views, reports and Legend Files work on them as on any post:
* `kind: 'replay'`, with `status` recording | processing | published | failed and
  `replay: { clipPolicy: off | approval | open, liveStartedAt, liveEndedAt, cohosts, upload }`.
* `kind: 'clip'`, with `status` published | pending | rejected,
  `moment` funny | gaming | unexpected | music | community, and
  `clip: { replayId, hostId, hostName, hostUsername, start, end, highlight, by }`, which drives
  the credit ("Clipped from @host's live") and the link back to the replay at that moment.
* The room document gains `recordReplay` and `recording` (on or paused; viewers see a REC badge).
* `users.replaySettings` holds `{ record, visibility, viewerClips }`.

**Rules.**
* A viewer can only clip a published, public replay whose host allows it and hasn't blocked them.
* Under "approval" the clip is created `pending`, and only the host can approve or reject it.
* The host can always remove clips of their live.
* Replays never enter the Home feed. Published public clips do, and they also appear in
  LIVE FEED → Moments.

**Where it shows.**
* Go Live: a "Record this live" switch.
* Live room: REC badge, and Record / Pause / Stop & save in the host's menu.
* `#/replay/:id`: player, flames, comments, gifts, share, Clip, and settings for the owner.
* `#/clip/:id`: the clip editor.
* LIVE FEED: tabs Live / Moments (Popular, Funny, Gaming, Unexpected, Music, Community) /
  Replays.
* `#/moments`: the full-screen clip reel.
* Legend File: Replays tab.
* `#/replays`: replays, clip requests, clips of my lives, my clips.
* Settings → Live replays & clips.
* Notifications: clip requests, new clips, approved, rejected.

**Deploy.**
1. Publish `firestore-wave.rules`.
2. Create the new `videos` indexes in `firestore-wave.indexes.json`. Until they exist, the lists
   load through the on-device fallback.
3. Redeploy the Worker (push to `main` with Workers Builds, or paste
   `legends/worker/dist/wave-worker.bundle.js`).

Optional: a `MEDIA_URL_SECRET` Worker secret for the link signatures. Without it, a key derived
from `WAVE_SA_PRIVATE_KEY` is used. With neither, public videos still play and private ones
can't be watched (the app says so).

## 9. Admin Control Center

The Admin Control Center is part of the LEGENDS app (`#/admin`, `#/admin/:section`). There is no
separate admin website. It uses the same Firebase sign-in, the same Worker and the same data
(`users`, `wallets`, `giftTransactions`, `creatorEarnings`, `liveRooms`, `battles`, `reports`,
`notifications`): a balance correction changes the Legend's real `wallets/{uid}`, a ban is
written to `users/{uid}`, and ending a broadcast ends the real `liveRooms/{uid}`.

**Who gets in.** The OWNER is one permanent account, pinned in the Worker: `OWNER_UID` in
`legends/worker/admin-api.js` is the Firebase Auth UID of @nthntjrn
(`roEBXk6T5UYYo3P97Qy48Hg1LEC3`). A request is the owner's only when its ID token, verified
against Google's signing keys, is for that UID: a username, display name or email never decides
it. Nothing in the database can make another account owner or take the role away, so changing
the owner takes a code change and a deploy. The UID is an identifier, not a credential: it is
public in `usernames/{name}` and grants nothing without a Google-signed token for that account.
Every other administrator is listed in `adminRoles/{uid}`: a `role`, plus an optional
`permissions` list for a super admin. The rules have no match for that collection, so the app
can't read or write it; only the Worker reads it, with its service account. An `owner` record
there counts for nothing, and owner-only permissions in a super admin's record are dropped.
* Only the owner assigns, changes or removes roles (Users → a Legend → Make admin). Nobody can
  change their own role, and nobody can give, change or remove the owner role.
* The Admin button in the top bar and the Settings → Administration row appear only when the
  Worker names the account as an admin in its answer to the app's check-in. That decides only
  what is shown: the Worker checks every Control Center request again.

| Role | Permissions |
|---|---|
| Owner | everything, including roles, admin security (2FA resets, session policy) and approving coin adjustments above an admin's limit |
| Super Admin | every permission below by default; the owner can turn any of them off for each super admin |
| Moderator | dashboard; users (view, history, warn, suspend, ban); livestreams (view, end, restrict going live); battles (view); moderation (reports, content removal, appeals) |
| Finance Admin | dashboard; users (view); wallets (view, promotional coins, corrections); gifts; analytics; audit log |
| Support Admin | dashboard; users (view, history, warn); wallets (view); moderation (view); appeals; targeted notifications |

The roles and permissions are in `legends/shared/admin-roles.js`. The Worker enforces them; the
app uses the same file only to decide what to show. An admin can't act on a more senior admin
(a moderator can't suspend a super admin). No other admin can act on the owner's account: the
Worker refuses to warn, suspend or ban it (or block its sign-in), restrict or end its lives,
remove its posts, comments or messages, sign it out, reset its 2FA or change its role, and the
owner's page in Users shows other admins none of those buttons. No operation deletes accounts.
A finance admin can still adjust the owner's coins, with a reason, in the audit log.

**The old-style roles.** The classic site's `founder`, `moderator` and `admin` roles
(`users/{uid}.role`, used by `founder-panel.html`) act through the security rules, not the
Control Center. The rules pin the same UID (`legendsOwnerUid()` in `firestore-wave.rules`) and
keep those roles off the owner's account: they can't edit its profile or its old-style role,
read or change its notifications or messages, read or delete its PayPal details, or remove its
posts, comments, stories, lives, live chat, battles, blocks, files or music. Everything else
they could do is unchanged, including platform settings and gift prices.

**Every request** to `POST /legends/admin/<op>` (`legends/worker/admin-api.js`) passes these
checks, in this order:
1. The Firebase ID token is verified, as on every LEGENDS endpoint.
2. The role: owner for the pinned UID; for anyone else, read from `adminRoles/{uid}` as it is
   now, so a removed role stops working at the next request.
3. The admin session. Entering the Control Center starts one: a random token kept in the tab's
   `sessionStorage`; the Worker stores only its SHA-256 (`adminSessions`). It ends after 30
   minutes idle or 12 hours in all (the owner can change both in Platform settings → Security),
   on "Sign out of admin", on signing out of LEGENDS, and when it is revoked in My security.
   Without 2FA, starting one needs a Firebase sign-in from the last 12 hours.
4. Two-factor sign-in: an authenticator app (TOTP), with 8 one-time recovery codes. Each admin
   can turn it on in My security, and the owner can require it for every admin. With 2FA on, a
   session is issued only with a current code. A code works once, and 5 wrong codes lock
   sign-in for 15 minutes.
5. The operation's permission, from the role.
6. Rate limits. Every request counts in the Worker instance: reads 240 a minute, changes 60 a
   minute, sensitive operations 30 per 10 minutes, sign-in attempts 12 per 10 minutes. Changes
   are also counted inside their own Firestore transaction.
7. A typed confirmation for destructive operations, checked by the Worker:
   * the Legend's @username to suspend, ban, restrict going live, end a broadcast, change or
     remove a role, or reset 2FA;
   * the amount for coins;
   * the gift's id to delete a custom gift;
   * `REMOVE` to remove content, `DELETE` to delete an announcement, `SEND` to message every
     Legend and `SAVE` to save settings.
8. Every change and its `adminAudit` record are written in one Firestore commit, so no change is
   made without its record. The record holds:
   * the admin and their role;
   * the action and its target;
   * the reason;
   * the values before and after;
   * the admin session and the browser;
   * the server time.

   Refused attempts (`access_denied`, `mfa_failed`) are recorded too.

**Sections.**

| Section | What it does |
|---|---|
| Dashboard | Legends: registered, online now (Realtime Database presence), active today, 7 and 30 days. Live: livestreams, co-hosts on stage, viewers, battles running. Coins: coins in wallets, creator earnings, gifts in 24 hours and 7 days. Needs attention: pending reports, open appeals, coin adjustments waiting for approval. Platform health: each service, checked by the Worker |
| Users | search by @username, name, email or uid. Each Legend's account, wallet, earnings, reports, cases, appeals and history (account, moderation, admin actions, coin adjustments, reports filed and received). Warn, suspend (for a time or until lifted), ban (optionally also turning off sign-in), restore, unban, restrict going live. Roles and 2FA resets are owner only |
| Coins & wallets | balances, transactions and earnings. Promotional coins and balance corrections, each with a required reason and the typed amount, with their full history. Above an admin's limit, an adjustment waits for the owner's approval. The limits are 10,000 promotional coins a time and 50,000 a day, and corrections of 5,000 a time |
| Gifts | rename, re-price, categorise, re-order, enable and disable the built-in gifts. Add custom gifts with an uploaded image (PNG, JPG, WebP or GIF, up to 2 MB) and an optional animation (WebM, MP4, GIF, WebP or PNG, up to 8 MB), both stored in R2. Manage categories |
| Livestreams | each live with its host, co-hosts, viewers, recent chat (with gifts) and reports. End a broadcast (the host and viewers see that the LEGENDS team ended it). Restrict a Legend from going live |
| Battles | running and past battles with participants, teams, tap totals and winners. Read only: taps are the only way to win, and no admin operation writes battle points |
| Moderation | reports on users, posts, clips, comments, lives and messages, acted on with a warning, suspension, ban or content removal, or dismissed. Active restrictions, case history, and appeals (approving one lifts the restriction) |
| Notifications | announcements to every Legend (info, success, warning or critical; optional link, start and end), shown under the top bar until dismissed, with seen counts. Targeted notifications to chosen @usernames (up to 500) or to every Legend, with delivery status |
| Analytics | new Legends, active Legends, posts, gifts and lives per day for 7, 30 or 90 days; monthly active Legends for 6 months. Each chart has a table view |
| Platform settings | the feature switches (below), the default battle length, TEST coins on or off, and the admin security policy (owner only) |
| Audit log | every admin action and refused attempt, filtered by action, admin or target |
| My security | 2FA, recovery codes and one's own admin sessions |

**Feature switches** live in `siteSettings/features`; gifts and the Daily Flame use their existing
`platformSettings/gifts.enabled` and `siteSettings/dailyFlame.enabled`. Each one is enforced
where the app can't get around it:

| Switch | When off | Enforced by |
|---|---|---|
| Going live | nobody can start a live | rules (`liveRooms`: creating a room, or turning one back on) |
| Battles | no new battles | rules (`battles` create) |
| Gifts | no gifts | Worker (gift endpoint) |
| Daily Flame | the Daily Flame is paused | rules and app (its existing pause switch) |
| Posting & uploads | no new posts or uploads; live replays and clips still save | rules (`videos` create, kind `post`) and Worker (uploads) |
| New registrations | no new Legend names; existing Legends can still rename | rules (`usernames` create) |
| Maintenance mode | everyone but admins sees a maintenance screen with the owner's message | app only |

**Restrictions.** A suspension, ban or live restriction is `users/{uid}.moderation`, which only
the Worker writes. The security rules read it (`accountOk()`, `liveOk()`):
* A suspended or banned Legend can't post, comment, message, follow, send flames, chat in lives,
  ask to co-host, battle or go live. The Worker also refuses their gifts and uploads.
* A Legend restricted from going live keeps everything else.

The app sends a restricted Legend to `#/restricted`. It shows the reason, the end date and the
team's message, and lets them appeal once (`POST /legends/appeal`). For a ban, the admin can also
turn off the account's sign-in in Firebase Auth.

**The check-in** (`POST /legends/ping`, `services/presence.js`). The app sends it:
* when it starts;
* every 30 minutes while it is visible;
* when it comes back to the foreground after 5 minutes or more.

The check-in counts the Legend as active for the day and month (`activityDays`, `activityMonths`;
the analytics read these). It returns the account's own admin role, for the Admin button, and the
current announcements. The online counts come from the app's Realtime Database presence
(`presence/{uid}`, the existing rule).

## 10. What requires backend configuration (cannot be done from code)
| Feature | Needs |
|---|---|
| Live video | Deploy the Realtime Database rules (`database-wave.rules.json`, adds `legendsMesh`). Optional: Cloudflare TURN secret `TURN_KEY_API_TOKEN` on the Worker so phones on strict networks can connect. Optional: Cloudflare Realtime SFU secret `REALTIME_APP_SECRET`, then the switch in the Admin Control Center |
| Nine boxes on stage | Publish the updated `firestore-wave.rules`, then the switch "Live video through Cloudflare". Until the rules are published a live stays at six and the host is told why |
| Gifts | Worker secrets `WAVE_SA_CLIENT_EMAIL`/`WAVE_SA_PRIVATE_KEY` (already used by the social bridge) and a Worker redeploy. Coins are bought through the existing external PayPal worker |
| Video upload | Existing R2 multipart path in the Worker (already deployed); DM videos use it too. Photos (posts, avatars, covers, thumbnails, DM images) go to R2 via the Worker's authenticated `POST /legends/upload` (images only, 10 MB, stored under `legends/{folder}/{uid}/`) and are served by the Worker's GET route. Needs the Worker's `BUCKET` R2 binding; Firebase Storage is not used in production |
| Gift kill switch (optional) | Create `platformSettings/gifts` with `enabled: false` to pause gifting; per-gift price/enable overrides go in `giftCatalog/{giftId}` |
| TEST coins | Publish the updated `firestore-wave.rules` and redeploy the Worker. Then grant an account in the Firebase console (section 7). `platformSettings/gifts.testCoinsEnabled: false` switches TEST coins off |
| Live replays & clips | Publish `firestore-wave.rules`, create the new `videos` indexes, redeploy the Worker (it needs its `BUCKET` R2 binding). Optional `MEDIA_URL_SECRET` (section 8) |
| Co-host with another live | Publish the updated `firestore-wave.rules` (adds `liveRooms/{uid}/links/{fromUid}`). Until it is published, tapping Co-host shows a permission error; nothing else changes. No Worker change, no new indexes |
| Stage battles | Publish the updated `firestore-wave.rules` (adds the `kind: 'stage'` battle rules; duel rules unchanged) and redeploy the Worker (stage battle gifts). Deploy the Worker first (or together): it only adds a branch for stage battles, duels and live gifts are unchanged. Until the rules are published, starting a stage battle fails with a permission error and the live itself is unaffected. Publishing the rules with the old Worker still deployed would let stage battles start while their gifts are refused. No new indexes |
| Tap-only battle scoring | Redeploy the Worker (pushing to `main` does it through Workers Builds; or paste `legends/worker/dist/wave-worker.bundle.js`). Until the new Worker runs, gifts sent during a battle still add their coin value to the score. No rules, index or configuration change: the rules already accept only taps from phones |
| Battle records and win streaks | Deploy the site first, then publish the updated `firestore-wave.rules` (adds `battleStats/{uid}`, and finishing a duel must count it in both hosts' records). The new app finishes duels under the old rules too; the old app can't under the new ones. Until then duels finish as before without records (the app falls back), the counters don't appear and the Battles tab shows the figures worked out from the latest battles. Once published, an app version from before this change can't finish a duel on its own: the other host's phone, if newer, does, and a host's newer phone finishes leftover ones; installed apps update with the new cache version. No new indexes |
| THE DAILY FLAME | Publish the updated `firestore-wave.rules` (Firebase console → Firestore → Rules). Until then the app says the Daily Flame isn't set up yet instead of pretending to work. Optional: `siteSettings/dailyFlame` (section 6). No Worker change, no new indexes |
| Live moderators | Publish the updated `firestore-wave.rules` first (they also work with the app that is live), then deploy the site and the Worker (merging to `main` does both). No index, no secret, no Realtime Database or Storage change |
| Notifications on phones and computers | Deploy the site and the Worker (merging to `main` does both). No rules, no index, no secret, no setting: the Worker makes its own key at the first use (`LEGENDS_NOTIFICATIONS.md`) |
| Admin Control Center | 1. Publish the updated `firestore-wave.rules` and redeploy the Worker (section 9). 2. Nothing to create for the owner: the Worker and the rules name the owner account by its UID (`OWNER_UID`, `legendsOwnerUid()`). Once the Worker is deployed, the owner's app shows the Admin button on the next reload. An `adminRoles` record with role `owner`, if one exists, does nothing and can be deleted. 3. Optional, in Google Cloud IAM for the Worker's service account (`WAVE_SA_CLIENT_EMAIL`): Firebase Authentication Admin (turning off a banned account's sign-in, searching by email) and Firebase Realtime Database Viewer (online counts). Without them those parts say they are unavailable, and bans still apply through the rules. No new indexes: every admin query uses single-field indexes |
| Classic live calls | Publish the updated `database-wave.rules.json` (Firebase console → Realtime Database → Rules). The host runs their room; viewers and guests reach only their own part of it. No page, Worker, Firestore or index change, and the paths LEGENDS lives use (`legendsMesh`, `livePresence`, `presence`) keep their rules. Going back means publishing the previous version of the file |
| Rules | `firebase deploy --only firestore:rules,storage,database --project shadow-nexus-wave` |
| Indexes | `firebase deploy --only firestore:indexes --project shadow-nexus-wave`. Without a command line: Firebase console → Firestore → Indexes → Composite → Create index, one per entry in `firestore-wave.indexes.json`. Until an index exists, the screens that need it still work: the app reads the same data without the server ordering and sorts it on the device (`legends/js/core/index-fallback.js`), and the browser console names the missing index with a link that creates it. Only very long lists (hundreds of conversations, followers, gifts or battles) need the index to be complete and fully in order |

The app checks these at runtime. If the Worker or the database rules are not deployed,
the UI says exactly that instead of pretending the feature works.

The new Worker code is in `legends/worker/legends-api.js` and is bundled into
`wave-worker.js` by wrangler (`npx wrangler deploy --config wrangler-wave.jsonc`).
If the Worker is connected to this repository in Cloudflare (Workers Builds), each push to
`main` deploys it with `wrangler.jsonc`, the same configuration under the name a plain
`npx wrangler deploy` reads. Without a command line or Git deploys, paste `legends/worker/dist/wave-worker.bundle.js` into the Cloudflare
dashboard's Worker editor and deploy. That file is a generated single-file build of the same
sources; it is rebuilt with esbuild whenever the Worker code changes.
`LEGENDS_EMULATOR` must **never** be set on the deployed Worker: it switches token
verification to the emulator's unsigned tokens.

The Worker verifies Firebase ID tokens (RS256) against Google's JWK key set for
`securetoken@system.gserviceaccount.com`, kept per isolate (and in Cloudflare's edge cache) for
as long as Google's `Cache-Control` allows, and checks expiry, issue time, audience, issuer and
uid. A token naming an unknown key refetches the set at most once a minute; if Google can't be
reached, keys already trusted keep working. (Google's
X.509 certificate list can't be used: Cloudflare's Web Crypto rejects a certificate as an
SPKI key, which once made every signed-in call answer 401.)

## 11. Testing

Everything below runs locally against emulators. No production data is touched.

**From npm** (`legends/tests/run.mjs` runs the suites one after another and reports each as PASSED, FAILED or BLOCKED; a suite whose tools or servers are missing is BLOCKED with the reason, never counted as passed; logs go to `legends/tests/output/logs/`):

| Command | What runs |
|---|---|
| `npm test` | `static` + `unit`: no servers needed |
| `npm run check` / `test:static` | syntax of every JS file and inline script, imports resolve, JSON and rules files parse, `sw.js` pre-cache list and manifest icons exist, `version.mjs --check`, `preload.mjs --check`, `worker-bundle.mjs --check` (Node only) |
| `npm run test:unit` | `verify-id-token.cjs` and `web-push.cjs` (Node), `webm-engine.cjs`, `sw-update.cjs` and `legacy-xss.cjs` (Chromium, ffmpeg) |
| `npm run test:rules` | `*-rules.cjs` against the emulators |
| `npm run test:e2e` | `e2e-*.cjs` against the emulators, the local Worker and a static server |
| `npm run test:integration` | `rules` + `api-*.cjs` + `worker-prod-auth.cjs` |
| `npm run test:all` | every group |
| `npm run test:list` | every suite, its group and what it needs |

`test:rules`, `test:e2e`, `test:integration`, `test:worker` and `test:all` pass `--start`: the runner starts the emulators, the Worker (:8787) and the static server (:5173) when they aren't already running, and stops only what it started. The tools aren't dependencies of the repository: put them in `./node_modules`, in `NODE_PATH` (Playwright) or in `TOOLS_DIR` (firebase-tools, `firebase@12.18.0`, `esbuild`, `workerd`); Java runs the emulators, ffmpeg the media suites; the `e2e-push` suites need `python3` with `dbus` and `gi`, and `dbus-daemon` (Linux). `npm run build` regenerates `legends/js/preload.js` and the Worker bundle; `npm run dev:emulators`, `dev:worker` and `dev:serve` start the servers by hand.

* `legends/tests/sw-update.cjs`: a new deploy reaches devices. A local server answers like GitHub Pages (`Cache-Control: max-age=600`) and serves the real `sw.js` and two deploys; after the update the new service worker caches the new files (not the browser's cached copies), the page gets them, and they still load offline.
* `legends/tests/legacy-xss.cjs`: the classic pages (`sfl-home`, `wave-classic`, `sfl-player`, `sfl-profile`, `sfl-search`, `sfl-notifications`, `snw-test-lab`, `live-hub`, `founder-panel`) show other users' documents as text. Each page runs with a stand-in for the Firebase SDK (nothing leaves the machine) serving titles, names, pictures, counters, comments, document ids and links that hold HTML, script and `javascript:` payloads; none may run or become markup, and they must still show as plain text. On `founder-panel`, every button that carries a name, title or id is pressed and must act on exactly that document. `sfl-login` and `sfl-splash` must follow `?next=` only to a page of this site. `XSS_ROOT=<dir>` runs it against another copy of the site (the original pages fail 59 of the 106 checks).
* `legends/tests/presence-rules.cjs`: live viewer presence (`livePresence/`) in the Realtime Database rules: each viewer writes only their own entry; only the host writes, fills or clears the room; the classic `live-room.html` layout keeps working.
* `legends/tests/classic-live-rules.cjs`: the Realtime Database rules for classic live calls (`liveRooms`, `liveConnections`, `guestRequests`, `guestSignaling`, `liveGuests`, `guestViewerSignaling`). First every read and write `live.js` and `live-room.html` make, in their order (going live, viewers, likes, a guest box asked for, accepted, relayed, removed, declined, left, the end, and the server's own clean-up when a phone loses its connection): all allowed. Then what other people must not reach: refused. The room id names the host (`<host uid>_<time>` or the host's uid), and that is how the rules know them.
* `legends/tests/e2e-classic-live.cjs`: classic lives in real browsers with fake cameras, on the unchanged `live.html` and `live-room.html`: the video reaches the viewers, a guest box works for everyone, another user's attempts change nothing, the host's browser disappearing ends the live, and none of the pages' own Realtime Database calls is refused. The test connects the pages to the emulators through a wrapper around the SDK, adds the box button `live.js` expects (`#btnRequestBox`) to its own copy of `live.html`, which has none, and signs people in under Firebase's default app name, the one these pages read. The site's sign-in pages keep the session under `shadow-nexus-wave`, so `live.html` sends someone who signed in there to `index.html`. That stays as it is: classic lives are closed on purpose (decided December 2026), LEGENDS lives replace them, and reopening them needs the owner's OK. A sign-in kept from before 28 September 2026 still opens `live.html`; `siteSettings/features.live_enabled: false` (Live Streaming in `founder-panel.html`) closes it for those too, and LEGENDS lives, which follow the separate `live` switch, carry on.
* `legends/tools/version.mjs`: `snw-config.js` `SHADOW_WAVE_VERSION` and `sw.js` `CACHE_VERSION` (`'snw-v' + version`) are set together with `--set <version>` and checked with `--check`.
* `legends/tools/worker-bundle.mjs`: builds `legends/worker/dist/wave-worker.bundle.js` (for pasting into the Cloudflare dashboard) and records the sources' SHA-256 in its header; `--check` fails when a source changed after the bundle was built, and rebuilds it byte for byte when the same esbuild version is available.

| Piece | How it runs in tests |
|---|---|
| Firebase | `firebase emulators:start --project shadow-nexus-wave --config firebase.test.json` (auth 9099, firestore 8080, database 9000, storage 9199) using the real rules files |
| Worker | `node legends/tests/worker-dev.mjs` bundles the real `wave-worker.js` and serves it on :8787 with `LEGENDS_EMULATOR=1`. Each suite's `resetEmulators()` also loads it again as a new isolate (`POST /__test/fresh-isolate`), so in-memory rate limits don't carry over between suites. `worker-prod-auth.cjs` instead runs the bundle in production mode inside Cloudflare's runtime (workerd) |
| App | any static server on the repo root (e.g. `python3 -m http.server 5173`), opened with `?emulator=1` |

Suites (set `NODE_PATH` to a folder with `playwright`, `TOOLS_DIR` to one with the `firebase@12.18.0` npm package, `esbuild` and, for `worker-prod-auth.cjs`, `workerd`):

* `legends/tests/api-admin.cjs`: the Admin Control Center's Worker API and the rules it relies on, without a browser (343 checks). The owner signs in as the pinned UID (the Auth emulator creates the account with it) and has no `adminRoles` record. It covers:
  * unauthorized access: a missing or bad ID token, regular Legends, unknown sessions and another admin's session refused (401/403), the refusals written to the audit log, and the rules refusing a self-made admin role, a forged audit record and a legacy moderator making themselves founder;
  * owner access and sessions: how recent the sign-in must be, listing, revoking, idle expiry, sign out;
  * two-factor sign-in: setup, codes used once, 8 recovery codes each used once, 5 wrong codes locking it, an owner's reset, 2FA required for every admin;
  * roles: only the owner assigns them, nobody changes their own, a super admin's chosen permissions, a removed admin locked out at once, junior admins unable to act on senior ones;
  * the permanent owner: the Worker and the rules pin the same UID; every permission with no database record; an `owner` record for another account grants nothing (no session, no Admin button); a record under the owner's UID can't demote it; owner-only permissions planted in a super admin's record are dropped; a super admin and a moderator refused when they warn, suspend, ban (with sign-in blocked) or restrict the owner, end the owner's live, remove the owner's post, comment or message, sign the owner out, reset the owner's 2FA or remove the owner's role, with the owner's account untouched and still able to sign in;
  * users: search, history, warnings, suspensions, bans (with sign-in turned off), restore, unban and live restrictions. While other Legends carry on, a suspended Legend is refused:
    * by the rules: posts, comments, follows, messages, live chat, co-host requests, battles, flames, going live, lifting the suspension and deleting the profile;
    * by the Worker: gifts and uploads;
  * wallets: promotional coins and corrections with reasons and typed amounts, adjustments above the limit waiting for the owner's approval, no negative balances;
  * gifts: built-in overrides, custom gifts with uploaded files (SVG refused), categories, disabled and deleted gifts refused by the gift endpoint;
  * livestreams and battles: lives with their co-hosts, ending a broadcast, battles with teams and taps (read only);
  * moderation: reports, content removal, cases, appeals;
  * notifications: targeted and platform-wide, delivery status, announcements and their seen counts;
  * analytics from the check-in;
  * platform settings: going live, battles, posting and uploads, registrations and gifts switched off and back on;
  * the audit log and rate limits;
  * the old founder and moderator roles (rules): refused on the owner's profile, old-style role, notifications, messages, posts, comments, live, live chat, battles, blocks and PayPal details, while they still reach every other Legend's, and the owner still reaches their own.
* `legends/tests/e2e-admin.cjs`: the Admin Control Center in browsers, through its own screens (92 checks). The owner signs up through the app as the pinned UID. It covers:
  * a regular Legend, even one with an `owner` record in `adminRoles`: no Admin button or settings row, `#/admin` not available, 403 from the Worker, a self-made admin role refused by the rules;
  * the owner's dashboard figures and platform health;
  * a built-in gift re-priced and a custom gift with an uploaded picture, both in a viewer's gift panel, the custom gift sent in a live and played with its picture;
  * the owner ending a live (the host and the viewer see it ended), promotional coins with a reason;
  * a suspension: the Legend sees why, posting is refused, the Legend appeals, the owner approves, the Legend is back;
  * a moderator made by the owner sees only moderation tools and is refused wallets and roles, including their own; on the owner's account the moderator gets no action buttons, a note that it is the permanent owner, and 403 from the Worker; the owner's admins list shows "Permanent owner";
  * going live paused and restored, maintenance mode for everyone but admins;
  * an announcement and a targeted notification reaching a Legend;
  * the audit log; 2FA turned on and then required;
  * all 12 sections on a phone, a tablet and a desktop with no sideways scrolling, and the phone menu.
* `legends/tests/api-gifts.cjs`: Worker gift transaction, idempotency, catalog overrides, blocks, battle gifts (paid, recorded, shown, never scored, in duels and stage battles), CORS (36 checks)
* `legends/tests/api-test-coins.cjs`: TEST coins at the Worker and in the rules (82 checks). It covers:
  * every gift, then 126 TEST gifts in a row against a real balance of 30;
  * no wallet, earnings, `giftCoinsReceived`, post coins or `giftTransactions` change;
  * the ledger's fields;
  * chat lines, notifications and the live gift count; a TEST gift never changes battle points (duel or stage battle);
  * idempotent retries;
  * co-hosts, posts and profiles;
  * paid gifts for other accounts unchanged, and other balances untouched;
  * a renamed account, a username owned by someone else, malformed or removed grants, and the platform switch;
  * the usual checks (blocked, disabled gift, self gift, live ended, signed out);
  * nobody can grant, change, remove or forge TEST coins or records from the app.
* `legends/tests/e2e-test-coins.cjs`: TEST coins in browsers (39 checks). It covers:
  * the gift panel showing ∞ TEST coins, with no "Get coins";
  * every gift sent twice;
  * the host seeing each animation and chat line with the @username, gift name and TEST tag;
  * the live gift count;
  * no real coins moving;
  * the message shown when TEST coins are switched off;
  * a normal viewer's paid gift unchanged;
  * the TEST history in Insights, kept apart from real gifts;
  * the host's "TEST gift (no coins)" notifications.
* `legends/tests/webm-engine.cjs`: the replay file engine with real Chrome recordings (57 checks). It covers:
  * stream indexing;
  * the seekable rebuild (ffprobe duration, Cues, decode, seek);
  * equal-size parts;
  * crash recovery from stored chunks;
  * clip cutting (key frame start, range, own index, decode).
* `legends/tests/api-replays.cjs`: the Worker media API and the `videos` rules (89 checks). It covers:
  * uploads into one's own folder only;
  * equal parts;
  * signed links (tampering, expiry, other files);
  * byte ranges and CORS;
  * public, followers-only and private serving;
  * a replay made private closing within seconds;
  * clip permissions, approval and deletes.
* `legends/tests/e2e-replays.cjs`: live replays and clips in browsers (92 checks). It covers:
  * recording a live with a co-host, with parts uploading during the live;
  * an upload failure and its retries;
  * pause and resume;
  * the save sheet;
  * a stored file that ffmpeg decodes and seeks;
  * replay playback, flames and views;
  * a viewer clip sent for approval, approved and notified;
  * Moments sections and the reel credit;
  * the host's own highlight;
  * clips off, and open clipping;
  * private replays refused to others;
  * deleting;
  * a live without recording;
  * crash recovery;
  * a failed save retried from the chip.
* `legends/tests/verify-id-token.cjs`: the Worker's ID token check on its own, in Node, with locally signed tokens (13 checks; no emulator)
* `legends/tests/worker-prod-auth.cjs`: the Worker as deployed: production mode, inside workerd, with RS256-signed ID tokens and a local stand-in for Google's keys and OAuth (52 checks, about 2 minutes). It covers:
  * a correctly signed token sending TEST and paid gifts, getting ICE servers, uploading through both photo routes and deleting its own file;
  * forged, tampered, expired, future, wrong-project, wrong-issuer, unknown-key, unsigned, HS256, anonymous and uid-less tokens refused with 401, with nothing written;
  * Google's key set fetched once and cached, with junk key ids unable to force refetches;
  * key rotation (new key accepted, retired key refused) and Google's key endpoint briefly failing;
  * notifications on phones: sent to the push services' real addresses (answered by a stand-in), readable only by the browser they are for, in Apple's form for iPhones; the test services' addresses are refused.
* `legends/tests/e2e-index-fallback.cjs`: the app on a database without the composite indexes LEGENDS added (19 checks). A test-only wrapper around the Firestore SDK refuses those queries the way production does. Messages, followers/following, gift history, battle history, the topic feed, #tag search, weekly flames and the live feed still load the right data in the right order, and no other screen depends on a missing index.
* `legends/tests/e2e-social.cjs`: register, text/photo/video posts, feed autoplay, flames, Daily Flame, comments, follow, notifications (a notice that only looks like it comes from the LEGENDS team is neither shown nor counted), DMs with read receipts, privacy enforcement, followers-only posts, profile edit, search, gifting, responsive screenshots
* `legends/tests/e2e-live.cjs`: 7 browsers, phone-to-phone video: go live, viewers, signaling rules, rogue-publisher rejection, viewer capacity, chat, flames, gifts, 6-person stage (request + invites), moderation (force-mute stops audio on other phones), layout changes, a duel scored by taps only (1 point a tap, a burst of 30 counts 30; a gift is paid, animated, shown and recorded but adds nothing; taps in the last second still count; co-hosts stay on screen and on stage), winner by taps, history, end live
* `legends/tests/e2e-live-link.cjs`: two hosts in their own lives (one with a co-host), a viewer on each. Invite from Battle (declined), from the Invite sheet (accepted), both hosts on both lives with audio and video, no battle, layout including the partner (the host's Battle / End and the CO-HOST LIVE badge clear of the partner's face), a duel between the linked lives on the same connection and still linked after it, stop co-hosting, re-link then the partner's live ends, rules for the invite. The host's own co-host keeps the same connection through all of it.
* `legends/tests/e2e-cohost-layouts.cjs`: 7 browsers. Picker opens when co-hosting starts (host only), 7 layouts, preview / cancel / apply, sync to viewers and guests (also after a reload), each layout's arrangement with 2, 3, 4 and 6 people (one row, columns of 2 and 3, Large host, Equal grid, Spotlight), people joining a chosen layout, Spotlight with another person big, every box inside the screen, full width, thin dividers, on 6 screen sizes, the picker covering no button, the battle lock, and every phone keeping its connection with audio and video flowing through all of it.
* `legends/tests/e2e-guest-camera.cjs`: the host turns a guest's camera off and allows it again, from the ⋯ menu and the Stage sheet (its rows checked on two phone sizes and a desktop): the picture goes on every phone and in the recording, the guest's phone sends only black, the voice and the connections stay; the guest can't undo it (button, reload, database, a modified app); allowing it turns nobody's camera on; a battle goes on; a guest who leaves while the host's menu is open isn't put back on stage; a muted mic stays off on the guest's own phone after a reload; an app that was open while a new version arrived reloads itself when it opens a live
* `legends/tests/e2e-go-live.cjs`: the Go Live button while the camera is still starting (49 checks): the tap counts and starts one live, with the title and choices as they are by then; the camera refused; leaving the page while it waits; an account that can't go live, and lives paused in the meantime; a start the database refuses; the camera already on; the moderators' window open meanwhile; a double tap on the button that opens the page; ten screens from 320 × 568 to 1366 × 768, upright and lying down, where everything is on the screen and nothing moves with the tap.
* `legends/tests/e2e-video-recorder.cjs`: recording a video for a post: countdown, stop, watch, again, use, post, the phone's back button, a refused camera, the app in the background, the 60 second limit, and screens of four sizes.
* `legends/tests/e2e-nine-boxes.cjs`: nine boxes through Cloudflare (a stand-in): who gets them, the three ways onto the stage, picture and sound, every layout with 7 to 9 people on 7 screens, a battle on a full stage, and the switch going off.
* `legends/tests/e2e-battle-results.cjs`: the battle results on every screen (69 checks): 13 kinds of results (1, 2 and 3 a side, a free-for-all, Host vs Guests, host vs host with its rounds and a rematch asked for, draws) for the host, a guest and a viewer on 17 screens from 320 × 568 to 1920 × 1080, upright, lying down and with the keyboard open: no button of the live covered, nothing out of the card, the winner and the host's choices in view, the rest reachable by scrolling. Then with the buttons themselves on a small phone with six on stage: Leave stage, End live, the microphone, an invitation, a moderators' notice and the sound button while the results show, and the last guest leaving.
* Notifications on phones and computers (`LEGENDS_NOTIFICATIONS.md`, section 8). A stand-in for the push services (`push-kit.cjs`) checks and decrypts every message; the `e2e-push` suites run in a Chromium that really shows notifications and is really tapped (`push-browser.cjs`, `notification-centre.py`):
  * `legends/tests/web-push.cjs`: encryption and signatures against the examples in the standards, addresses, answers of the push services (38 checks, Node only);
  * `legends/tests/api-push.cjs`: the server: every kind of notice, true and untrue, choices, limits, devices, lives with many followers, notices to everyone, the database rules (138 checks);
  * `legends/tests/e2e-push.cjs`: LEGENDS closed, behind another tab and in front, the banner, blocked people, hosting (40 checks);
  * `legends/tests/e2e-push-iphone.cjs`: iPhones in Safari and on the Home Screen, older and newer ones (29 checks);
  * `legends/tests/e2e-push-settings.cjs`: offering, refusing, blocking, choices, off and on, what can go wrong (43 checks);
  * `legends/tests/e2e-push-devices.cjs`: several devices, signing out, two people on one phone (27 checks);
  * `legends/tests/e2e-push-kinds.cjs`: every kind, from what people do to the page a tap opens (26 checks);
  * `legends/tests/e2e-push-screens.cjs`: the new screens on four sizes (14 checks).
* Live moderators (`LEGENDS_LIVE_MODERATORS.md`, section 7):
  * `legends/tests/api-live-mods.cjs`: every server action, with and without the permission it needs (182 checks);
  * `legends/tests/live-mod-rules.cjs`: who can read what, that no app can write any of it, and chat, flames and stage requests of muted and blocked people (31 checks);
  * `legends/tests/e2e-live-mods.cjs`: 7 phones: the team, permissions changed while in use, warnings, mutes that run out, removals, blocks, guests, the private channel, the history (117 checks);
  * `legends/tests/e2e-live-mods-shutdown.cjs`: the emergency shutdown, what it keeps, the host coming back, and moderating while a battle is on (55 checks);
  * `legends/tests/e2e-live-mods-screens.cjs`: the host's, a moderator's and a viewer's screens in ten sizes from 320 × 568 to 1920 × 1080 (75 checks);
  * `legends/tests/e2e-live-mods-refused.cjs`: the database refuses the moderators' data until the rules are published in the middle of a live; then everything loads by itself (14 checks).
* `legends/tests/e2e-cohost-stage.cjs` (checks shared in `legends/tests/stage-check.cjs`): 7 browsers sending real camera feeds (five upright phone cameras and one laptop webcam, each a test picture with coloured edge bands, a head and shoulders). With 2, 3, 4, 5 and 6 people it applies all 7 layouts and checks each on a viewer's phone and the host's phone, and some on a small phone, tablets and a desktop: every box inside the screen and clear of the bars, buttons, chat and tray; full width on upright screens with thin dividers; no overlaps; each picture filling its box (or shown whole over its blurred copy), cropped no more than the limits; the arrangement each layout promises; each box's photo, name, HOST / CO-HOST tag, microphone and connection; nothing over a face or shoulders. It then reads the screenshot's pixels: the head and shoulders of every camera are visible (and the edge bands of a picture shown whole). Also: the talking light, the host moving a guest's picture (Framing) and Reset for everyone, mute / allow / the guest's own mic, camera off and on, 1v1, 2v2 and 3v3 stage battles on the same stage (team blocks and colours, tap scores, the bench below) and back to co-hosting, a guest leaving and a guest removed (the rest regroup), and every guest keeping the same connection with video flowing through every layout change, battle and screen size.
* `legends/tests/e2e-host-battle.cjs`: host vs host with two separate host accounts and a viewer on each live (70 checks): both live on their own; invite for 1 minute, decline, invite again (no second invite); accept links the lives; the same preparation, countdown and timer on all four phones with one host's clock 25 s fast; taps, scores and the leader in both lives; that host reloads mid-battle (live, link and battle carry on); results with the winner, final taps and the three choices on both hosts; Battle again (round 2, scores and timer reset, round 1 kept, no new peer connection on any phone); the other host's internet off for 15 s mid-round (recovers, taps keep counting); both press Battle again at once (one round 3); the series 2–1 with 2 wins in a row; statistics on both Legend Files, also after a reload; Keep hanging out, then End co-hosting (both lives still live, viewers still watching); a host closing the app mid-battle and not coming back (the battle is cancelled once their live has waited 45 s, the other live carries on and is told why, the closed live ends for its viewer).
* `legends/tests/e2e-host-battle-long.cjs`: a 3-minute and a 5-minute battle at the same time between two separate pairs of hosts, both lengths picked in the Battle sheet, ending exactly on time (87 checks); during the 5-minute one every battle layout on a phone, a small phone, a tablet upright and turned, a laptop and a desktop: the layout's own shape, both hosts on screen and under nothing, pictures never stretched, heads and shoulders visible in a real screenshot, whole names. `LAYOUTS=…`, `SKIP3=1` and `LEN5=…` run a part of it.
* `legends/tests/e2e-battle-records.cjs`: Host vs Host records with two host accounts and a viewer on each live, six battles in one series through the Battle sheet and Battle again (host 1: win, win, win, loss, win, draw; 140 checks): after each, both stored records (wins, losses, draws, total, current and best streak) and the corner counters on all four phones (how soon, the words or numbers, the read-out, the lit flame, exactly the changed numbers bumping), the same result everywhere, the counters drawn in the host's live recording, both lives still live and co-hosting; both phones finishing a battle at the same moment, 3 times each; both hosts reloading on the results; both hosts offline mid-battle; a host offline when the battle ends (the other phone finishes it, counted once); finishing all six again from both phones; forged writes refused (a record alone, a finish without records, the wrong winner, extra wins, a record skipped or changed, an extra field, someone else, two writes at once, replays, deleting); the counters on six screen sizes; Keep hanging out and End co-hosting; the Legend File's figures, also after a reload.
* `legends/tests/e2e-guest-battles.cjs`: Host vs Guests with 7 phones (a host, 5 guests, a viewer) on real phone-to-phone video, seven battles (146 checks): the invitation window closing by itself after each Send invitations, with the invitations docked on the stage; the host only hosting with 2 and with 5 guests, a guest declining and being replaced, Battle again with a win streak of 2, an invitation removed and sent again, cancelled invitations, the host battling with 2 and with 5 guests, a guest's network dropping and coming back, a guest leaving the stage, a closed phone taken out by the host, a draw; every layout with heads and shoulders checked on the screen; the records after each battle; the Legend Files; Host vs Host records untouched; the live never ended.
* `legends/tests/e2e-guest-layouts.cjs`: the eight Host vs Guests layouts from the host's design with 7 phones (108 checks), each checked on the host's phone and on a viewer's screen as a phone, a tablet and a computer: which layouts are offered for 2, 3, 4, 5 and 6 competitors; every box in view, heads and shoulders visible, names and buttons whole and clear of the VS badge and the host's box; each layout's arrangement; the champion (longest streak, then the host's pick) and the featured competitor (the host's pick) on every screen, each pick holding for its own battle only; the host heard while they have no box; a replay drawing the host's box on top; back to Auto when a competitor taken out leaves a layout that no longer fits.
* `legends/tests/guest-battle-rules.cjs`: the rules for Host vs Guests against the emulator (101 checks): who can invite, answer, edit, start, take out and finish, and that a record moves only with its battle, by exactly its result.
* `legends/tests/e2e-battle-end.cjs`: host, one co-host and a viewer, through the app's own buttons: live → invite → audio and video flowing both ways → battle → finish → still on the same connections, results wait for the host → Battle again (scores and timer reset, no reconnect) → finish → Just hang out (no battle UI, still talking) → the co-host leaves mid-battle (battle ends, host carries on) → the host ends the live mid-battle. Checks the same RTCPeerConnection objects and session ids survive every step.
* `legends/tests/e2e-cohost-battles.cjs`: 7 browsers (host, 5 guests, a viewer), multi-person co-hosting and stage battles. It covers:
  * a rejected request, two accepted requests and three accepted invites;
  * all six cameras fully visible (inside the screen, not overlapping, nothing on top, each picture filling its box or shown whole) on 7 screen sizes from a small phone to a wide desktop, also during a 3v3;
  * 1v1 scored by taps only: 1 point a tap for the person and their team, live team totals on every phone, a gift paid, animated, shown and recorded but adding nothing, taps in the last second counted, results and winner by taps; a rematch with no invites; a battle ended early;
  * 2v2 from the Battle sheet (teams side by side), then 2v2, 3v3 and a six-person free-for-all played to the end: teammates' taps add up, a gift to the trailing team changes nothing, the most taps wins;
  * every phone keeps its original connection through all of it;
  * rules: only the host starts / ends, only people on stage battle, forged points and early finishes refused, battle gifts only to people battling, a burst of 30 taps counted in full;
  * a guest removed and one leaving during the broadcast, the grid reorganising, the rest staying connected;
  * battle history counting stage battles.
* `legends/tests/e2e-r2-upload.cjs`: image uploads to R2, generic upload/delete auth
* `legends/tests/e2e-brand.cjs`: the logo and install icons (44 checks):
  * every icon that `manifest.json`, `index.html` and `sw.js` name exists as a PNG of the size it claims, with the new version on its URL;
  * `favicon.ico` holds 16, 32 and 48, and the logo images decode at their sizes;
  * Chrome parses the manifest without errors, and its own install check, which downloads the icons, finds no problem;
  * the picture shows on the sign-in screen, and the emblem in the top bar on phones (26 px on 320 px phones, where the top bar is full) and in the menu on desktop;
  * the Control Center sign-in card is 440 px and centred on desktop, with "Control Center" on one line.
  * a tab still holding the icons module from before the new logo loads the sign-in and claim-your-name screens with the older logo, without a reload or an error.
* `legends/tests/e2e-perf.cjs`: performance modes, connection handling and layouts (62 checks). It covers:
  * index.html's module preloading and sw.js's pre-cache list matching the code (`tools/preload.mjs --check`);
  * the mode picked from what the browser reports: fast, slow, Save-Data, no Network Information API, the 5-second wait before a change, the weak-connection notice;
  * the feed loading covers and photos only around the post on screen (2 each way in Balanced, 1 in Data saver), the next video buffering, scrolling;
  * Settings → Performance & data: the mode, the connection row, Data saver kept after a reload, back to Automatic;
  * the connection pill (offline, back online, one pill), posts already loaded still showing offline, a feed with nothing loaded saying it's offline and loading by itself once back online, and opening the app signed in while the database is unreachable ("Connecting to LEGENDS…", not "Claim your Legend name");
  * live: the co-host, the host and a viewer each losing their realtime connection and coming back, with both cameras back for everyone, the co-host keeping the seat and "Reconnecting…" shown then cleared; a Data saver viewer getting lighter video from both cameras while the co-host keeps full quality; audio sent at high priority;
  * no screen wider than the window on 12 screens at 11 widths, 320–2560 px.
* `legends/tests/e2e-routes.cjs`: connections, insights, settings, DM policy, private account, block/unblock, search, notification filters, logout/login, auth guard
* `legends/tests/daily-flame-rules.cjs`: THE DAILY FLAME against the real rules (84 checks). It covers:
  * the XP table and award maths (and that the rules copy matches the app);
  * once per creator per day;
  * 5 simultaneous duplicates (exactly one succeeds);
  * 6 viewers at once;
  * independent creators;
  * live / blocked / self checks;
  * streaks (continue, reset, best, cap);
  * every level 1→60;
  * Level 60 cap;
  * rewards;
  * 14 tampering attempts;
  * privacy;
  * persistence after sign-out;
  * configuration overrides.
* `legends/tests/e2e-update-recovery.cjs`: a new version deployed while a tab is open. Go Live still opens the live (one automatic reload instead of a frozen "Starting…"); a screen that keeps failing shows a Reload message (9 checks)
* `legends/tests/e2e-daily-flame.cjs`: THE DAILY FLAME in browsers (53 checks). It covers:
  * the button and panel in a live;
  * send, confirmation and level-up;
  * the host's chat line, arrival, banner and community;
  * a Level 10 milestone;
  * chat badge and name colour;
  * Rewards / History tabs;
  * refusal of a second send;
  * logout/login;
  * notifications;
  * Insights tab;
  * privacy;
  * live ended;
  * chat, flames, gifts and battles still working.

## 12. Known limitations

* Notifications on phones and computers: see "Limits" in `LEGENDS_NOTIFICATIONS.md` (on an iPhone only from the Home Screen; not tried on real phones or in Safari; a push service may deliver late).
* Host vs Guests: see "Remaining issues" in `LEGENDS_GUEST_BATTLES.md` (the rules must be published first; a guest whose phone closes stays in the battle until the host takes them out; small boxes on the host's own phone while the layout tray is open with six battling; in Host in the middle the host's box covers the inner edge of each competitor's shoulders, as in the design).
* Live moderators: see "Remaining issues" in `LEGENDS_LIVE_MODERATORS.md` (who is watching can be read by any signed-in app, as before; a block is for one account; moderators need the server, the host can still mute and delete without it).
* Host vs Host records count the battles finished from this update on, once the updated rules are published. Older battles stay in Recent battles, and the Battles tab says they aren't counted. The list, the most battled opponents and the stage battle record come from a host's latest 100 battles.
* Where LEGENDS is already installed, the home screen icon changes only as each device allows:
  * An iPhone or iPad keeps the icon it was added with. Remove LEGENDS from the Home Screen and add it again to get the new one.
  * Chrome, on Android and on computers, offers the new icon itself, under "Review app update" in the installed app's menu, and the user can accept or ignore it.
* Buying coins goes through the existing external PayPal worker, which can't be run locally, so it was not exercised in tests. Gifting itself was tested with wallets seeded in the emulator.
* Video upload to R2 in production uses the existing multipart contract, which was not exercised here. Image uploads to R2 are tested (`e2e-r2-upload.cjs`) against an in-memory R2 stand-in in `worker-dev.mjs`.
* Google sign-in uses the standard Firebase popup; it was not exercised in automated tests.
* Performance modes and connection quality use the browser's own estimate. Safari and Firefox
  don't provide one, so Automatic stays on Balanced there. Feed videos play in the one quality they
  were uploaded in (no server-side transcoding). See `LEGENDS_PERFORMANCE.md` section 6.
* Live video is phone-to-phone: every co-host's phone uploads one stream per viewer. That is why video is capped at 12 viewers, and a full 6-person stage is heavy on phones. Tests run 7 browsers on one 4-core machine; with that much encoding at once a run occasionally misses a video.
* Cloudflare TURN (`/legends/ice`) was not exercised: the test environment can't reach Cloudflare. Without TURN, phones on some strict networks can't connect.
* The Worker's `/livekit-token` and `/legends/live/moderate` endpoints are no longer used by the app.
* THE DAILY FLAME lives inside the LIVE room: the button and panel are in the live, and the rules check that the creator is live when a Daily Flame is sent. Outside a live, creators see their community in Insights → Daily Flame. Viewers see their progress the next time they join that creator's live.
* Up to 6 reward records are written per Daily Flame (enough for any single level-up). If a configuration change unlocks more at once, the rest are recorded the next time the viewer opens the panel.
* Private accounts hide the post grid and lists from non-followers and make new posts followers-only; there is no follow-request approval step.
* Without the LEGENDS composite indexes, lists are sorted on the device from what one read returns (up to 300 conversations, gifts or battles; one page of followers or posts). Longer lists need the indexes to be complete and in order across pages.
* Live replays are recorded on the host's phone, so their quality follows that phone: one 540p
  (portrait) video of the stage at about 1 Mbit/s plus 64 kbit/s audio. A recording is capped at 6 hours. A
  replay's upload must finish within 7 days, or R2 drops the unfinished upload and the app marks the replay as not saved.
* Safari records MP4, which can't be indexed on the phone: its replays play and download, but
  clips of them are re-encoded in the browser (slower) and seeking depends on the browser.
* A replay or clip made private stops playing from its plain link within about 5 seconds. A
  signed link (given only to people allowed to watch it) works until it expires, at most 2 hours
  later. Thumbnails of replays and clips are ordinary public images.
* Each play of a public replay or clip costs the Worker one anonymous Firestore read every
  5 seconds at most per Worker instance.
* Admin Control Center:
  * 2FA is set up with a setup key or an `otpauth://` link, which authenticator apps accept; there is no QR code.
  * Maintenance mode is a screen in the app, not a security rule. To stop a feature for certain, turn its own switch off; those are enforced by the rules or the Worker.
  * Active Legends and lives per day come from the app's check-in, so their history starts when the new app and Worker are deployed. New Legends, posts, follows, flames, battles and gifts are counted from existing data.
  * The dashboard and lists are read when a section opens or Refresh is pressed; they don't update live.
  * The audit log records the admin's browser but not their IP address.
  * The Worker's per-request rate limits are kept per Worker instance. The limits on changes are also kept in Firestore, so they hold across instances.
  * The owner is set in code. Making another account the owner means changing `OWNER_UID` in `legends/worker/admin-api.js` and `legendsOwnerUid()` in `firestore-wave.rules`, deploying the Worker and publishing the rules. Nothing in the app or the database can do it.
  * A finance admin can still adjust the owner's coins (with a reason, in the audit log).
  * The old-style founder and moderator roles can't change anything of the owner's, or read its messages, notifications or PayPal details. They can still read the rest of its private data, as they can every account's: unpublished posts, wallet and earnings, purchases and payouts, blocks and private files.
  * On the home feed on phones the feed tabs cover the top bar, so the Admin button is hidden there. It shows on every other page, and Settings → Administration always has it.
