# LEGENDS — performance, connection and responsive work

This is the report for the "Universal performance and responsive optimization" work. It covers what
the audit found, what changed, the before and after measurements, browser support, limitations,
and the tests that were run.

Nothing was redesigned or removed. Firebase, Cloudflare, the Worker, the database rules and the
backend integrations are unchanged. Everything below was measured on this branch (`after`) and on
`main` at 9b4fe5e (`before`), on the same machine with the same data.

## 1. How it was measured

* **The app.** A local static server sends the app the way GitHub Pages does: gzip, `max-age=600`
  (the live site's header) and ETags. It runs against the Firebase emulators and the real Worker
  code. The Firebase SDK files come from a local HTTPS copy of `www.gstatic.com`. Feed media come
  from a local server with fixture images (the size of real phone photos) and videos.
* **The browser.** Chromium, controlled by Playwright. Network and CPU limits are DevTools
  throttling:

  | Profile | Download | Upload | Round trip | CPU |
  |---|---|---|---|---|
  | Fast | 30 Mbps | 10 Mbps | 20 ms | normal |
  | Moderate 4G | 9 Mbps | 1.5 Mbps | 85 ms | normal |
  | Slow 4G (Lighthouse's mobile profile) | 1.6 Mbps | 750 kbps | 150 ms | normal |
  | High latency | 4 Mbps | 1 Mbps | 600 ms | normal |
  | Low-end phone | 1.6 Mbps | 750 kbps | 150 ms | 4× slower |

* **The runs.** 3 runs per case, alternating before and after; the tables show the median.
  * *Signed out:* a fresh browser opens the app. Ready = the sign-in form is on screen.
  * *Cold:* a signed-in Legend opens the app with an empty browser cache.
  * *Warm:* the same, with a full browser cache.
  * *Revalidate:* a full browser cache, but the server asks the browser to check every file
    (`no-cache`). This is what happens after the 10 minutes of `max-age` have passed.
  * Feed ready = the first page of posts is on screen. First media = the first post's video
    frame or photo has loaded.
* **Not covered by these runs:** the service worker. The app doesn't register it in emulator mode,
  so the timing runs measure the app without it, as on a first visit. The service worker was
  measured separately (section 4.3).
* The measurement scripts are not part of the app. Only `legends/tests/e2e-perf.cjs` (section 7)
  is in the repository.

## 2. Audit: what was slow, and why

In order of how much they cost:

1. **The feed downloaded every post's pictures at once.** Opening Home loaded the cover, the
   blurred backdrop and the photos of all 8 posts on the first page together: 1.47 MB on the
   fixture data. These competed with the first post's own video. `loading="lazy"` doesn't apply to
   video covers or CSS backgrounds. On slow 4G the list of posts was there at 4.5 s, but the first
   post's picture only at 12.7 s.
2. **Start-up code arrived one level at a time.** Home needs 37 of the app's modules (86.5 KB
   compressed) plus 304 KB of Firebase SDK. The browser only finds a module's imports after it
   has downloaded it, so each level of imports costs another round trip. This mattered most on
   high-latency connections: 5.1 s for the sign-in screen and 10.1 s for the feed at 600 ms.
3. **Code the first screen doesn't need was loaded with it:**
   * the Firebase Storage SDK, used only for uploads (through `core/fb.js` and `core/firebase.js`);
   * the live replay recorder with its WebM writer, needed only after a live. It came in through
     `reel.js → replay-ui.js`, just for the "Clipped from …" credit line.
4. **The live mesh didn't recover from a dropped connection.** When a phone's Realtime Database
   connection dropped (Wi-Fi to mobile, a tunnel, a weak signal), the server removed its presence,
   as designed. The other phones then closed their connections to it, and nothing joined again
   when it came back. Measured: a host's video stayed gone for everyone, and a viewer's video stayed
   gone for that viewer, for at least 60 s (the test's limit).
   * A connection stuck in 'disconnected' waited for 'failed', which can take 30 s or more.
   * One failed request for relay (TURN) servers left the phone on STUN only for 30 minutes.
5. **Nothing adapted to the connection.** There was no Data saver and no notice when offline or
   reconnecting. A feed that failed offline stayed failed until the Legend pressed Try again.
6. **The installed app couldn't open offline.** It showed the old "Shadow Nexus Wave — Offline"
   page. LEGENDS' modules and the Firebase SDK weren't pre-cached, and the SDK's host was
   network-only.
   * The service worker also cloned page responses after the page had started reading them. That
     can fail, so some pages were never cached.
   * The service worker was registered at start-up. Installing it downloads 33 files (about
     600 KB) while the first screen is loading.
7. **Follow buttons cost CPU on every change.**
   * Each follow button had its own observer watching the whole page, to notice when it was
     removed. Every change anywhere on the page woke all of them: 2,000 changes with 60 buttons on
     the page took 133 ms.
   * Each button also repainted on every change to the app's state, not just to its own follow:
     300 updates took 828 ms.
8. **A screen wider than the phone.** At 320 px the Legend File's row of buttons didn't fit, so the
   page scrolled sideways. Another Legend's File was 342 px wide (Follow, Message, Gift and more)
   and your own 359 px (Edit Legend File, Insights, Settings). The other screens fit at all 11
   widths tested (320 to 2560 px).
9. **Found while testing offline (a bug, not speed):** opening the app signed in while the database
   couldn't be reached sent the Legend to "Claim your Legend name". The device had no copy of the
   profile, and "not known yet" was read as "no profile". The Legend stayed stuck there after the
   connection came back.

Also checked, and found fine:
* **No polling.** The app waits for database updates instead of asking repeatedly. Idle, the page
  used 0.35% CPU.
* **No leaks found.** Listeners are removed when a screen closes. Over 8 visits to Home and back,
  page nodes and listeners stayed flat and memory grew by under 0.5 MB.
* **Uploads are already efficient.** Photos are resized on the phone before upload (1600 px), and
  videos get a 720 px cover.

## 3. What changed

### 3.1 Device and connection detection (`core/adaptive.js`)

Nothing reads the device name or the user-agent string. Every signal is optional:

* **Device:** CPU cores, memory (Chrome only), screen size, touch, pixel density, and the system's
  "reduce motion" and "reduce data" settings.
* **Connection:** online or offline, and the Network Information API where it exists (Chrome, Edge,
  Android). That gives the browser's own estimate of the connection type, speed and round trip,
  plus the Save-Data setting.

From these signals it works out a connection quality:

| Quality | When |
|---|---|
| Offline | the browser is offline |
| Not reported | the browser has no Network Information API (Safari, Firefox) |
| Weak | the browser says 3G or slower, or round trips of 600 ms or more, or under 1 Mbps |
| Excellent | 5 Mbps or more and round trips of 100 ms or less |
| Good | anything else |

These are the browser's estimates, not measurements, and the app says so wherever it shows them.

### 3.2 Performance modes (Settings → Performance & data)

| | High performance | Balanced (default) | Data saver |
|---|---|---|---|
| Feed: covers and photos loaded around the post on screen | 3 each way | 2 each way | 1 each way |
| Feed: next video | buffers ahead | buffers ahead | header only |
| Feed: previous video | kept ready | kept ready | not reloaded |
| Streamed (HLS) video buffer | 30 s | 20 s (as before) | 8 s |
| Photo posts | full photo | full photo | smaller copy first, where the post has one |
| Watching a live | full quality | full quality | each camera at half resolution, 250 kbps, 15 fps |
| Going live | full quality | full quality | at most 350 kbps, 15 fps |
| Decorative animations | on | on | off |

* **Automatic is the default.** It picks:
  * Data saver when Save-Data or "reduce data" is on, or the connection is weak;
  * High performance when the connection is excellent and the device is capable (no less than 4 GB
    of memory and 4 cores, where the browser reports them);
  * Balanced otherwise, including on every browser that doesn't report the connection.
* **No flapping:** a change of mode waits 5 s, so a short dip doesn't switch the feed back and
  forth. While offline the mode stays as it was.
* **Manual choice:** the Legend can pick a mode. The choice is kept on that device only.
* **Settings shows:** the mode and why it was picked ("Now Balanced · …"), and the browser's
  connection estimate ("Excellent · about 10+ Mbps, 50 ms (your browser's estimate)"), or "This
  browser doesn't report connection speed".
* **Animations:** they also stop on devices that ask for reduced motion and on low-end devices.

### 3.3 Feed loading (`ui/reel.js`, `views/home.js`, `views/moments.js`)

* **Pictures load only near the screen:** covers, blurred backdrops, photos and the creator's
  picture load only for posts near the one on screen. How many depends on the mode.
* **The post on screen comes first.** The next posts are prepared once its picture or first video
  frame has loaded (or after 5 s), so they don't compete with it. The first photo is fetched at
  high priority.
* **Photo previews:** new photo posts upload a 640 px copy of the first photo
  (`media.thumbnailUrl`, in the Worker's existing `thumbnails` folder). It's used for the blurred
  backdrop and for Data saver. The original photos are uploaded and shown as before. GIF posts
  don't get one.

### 3.4 Start-up (`index.html`, `app.js`, `tools/preload.mjs`)

* **Module preloading:** `index.html` lists the start-up modules and the Firebase SDK files, so the
  browser downloads them together instead of one import level at a time. A small inline script
  adds the first screen's own modules: Home if this device was signed in last time, otherwise
  sign-in.
* **The lists are generated** from the code by `node legends/tools/preload.mjs`. `--check` fails
  when they're out of date, and the new test runs it.
* **Lazy code:** the Storage SDK loads only when something is uploaded (`core/storage.js`). The
  replay recorder loads only after a live, or once the first screen is up. The "Clipped from …"
  credit moved to its own small module (`ui/clip-credit.js`).
* **Later work waits for the first screen:** the service worker's registration (its install
  downloads the offline copy), the replay-saving chip and the recovery of unfinished replays all
  wait until the first screen is up and the browser is idle.

### 3.5 Live (`services/media.js`)

* **Bitrate adapts per viewer.** Every viewer has their own connection to each camera. The
  browser's congestion control lowers bitrate, resolution and frame rate for that viewer alone,
  so one weak viewer doesn't lower anyone else's video.
  * Audio is sent at high priority, so voices hold up when video can't.
  * Data saver viewers ask each camera for lighter video, as in the table above.
* **Rejoining after a dropped connection.** When a phone's Realtime Database connection comes back
  (or its presence disappears while it's connected), it joins again with a new session and every
  connection is made again.
  * Its seat, its place in the video queue and the co-host list are untouched.
  * It joins 1 s after the connection is back. A failed attempt is retried after 4, 8 and 16 s,
    then every 30 s.
* **Stuck connections:** a connection 'disconnected' for 5 s restarts ICE, without waiting for
  'failed'. Coming back online restarts every stuck connection.
* **Relay servers:** the request for relay servers is tried twice, with an 8-second limit. A
  STUN-only fallback is kept for a minute instead of 30 minutes, so the next join gets relay
  servers.
* **Nothing here removes a co-host or lowers anyone's role.** Connection quality changes video
  quality only.

### 3.6 Connection notice and retries (`ui/net-status.js`, `services/connection.js`)

A small pill under the top bar, shown only when there's something to know:

| State | Text | Shown |
|---|---|---|
| Offline | You're offline · live, messages and gifts need a connection | while offline |
| Reconnecting | Reconnecting… | after 3 s without the realtime connection |
| Weak | Weak connection · video quality may drop | 6 s when the connection turns weak, at most every 2 minutes |
| Back online | Back online | 2.5 s |

* **Excellent and Good never show as a pill.** There's nothing to act on; Settings shows them.
* **Screen readers** hear the changes (`role="status"`).
* **The feed retries by itself.** A feed that couldn't load offline says "You're offline. The feed
  loads again when you're back online", and it does. Offline, posts the feed already had keep
  showing.
* **Signed in with the database unreachable:** the app shows "Connecting to LEGENDS…" and opens the
  Legend File once it can. It no longer asks the Legend to claim their name again.
* Firebase's own retrying is unchanged. Nothing new polls.

### 3.7 Offline launch (`sw.js`)

* **The offline copy:** the service worker also pre-caches LEGENDS' start-up modules, its first
  screens and the 4 Firebase SDK files they use. The list is generated by
  `tools/preload.mjs`.
* **Firebase SDK files** are served cache-first. Their URLs carry the version, so they never
  change. Everything else on Google's hosts stays network-only.
* **Starting offline:** the installed app's start page opens from the cached `index.html`,
  whatever its query string.
* **Fixed:** responses are now copied before the page reads them, so pages are cached reliably.
* **Cache version** is now `snw-v2026.12.22-perf`. Old caches are cleared on activation, as before.

### 3.8 CPU and memory (`ui/components.js`)

* **One shared observer:** a single page observer now handles every live-synced element, and it
  stops when none are left.
* **Follow buttons** repaint only when their own follow changes.

### 3.9 Found and fixed while testing

* **Admin forms:** a form focuses its first field 60 ms after it opens. On a busy device that can
  happen after the admin has already tapped another field, and what they type then lands in the
  first field. The test suite caught it as a gift named "Neon Star15" priced at 10 coins. The form
  now leaves focus alone once a field has it (`ui/admin/kit.js`).
* The other fixes are described above: "Claim your Legend name" when the database is unreachable
  (3.6), the service worker's late response copies (3.7) and the 320 px Legend File (3.10).

### 3.10 Screens (`css/legends.css`)

* **320 px Legend File:** below 360 px the Legend File buttons drop their icons and tighten, so
  they fit.
* **The connection pill** sits under the top bar, or near the top on screens without one.
* **Fewer animations:** when animations are off (Data saver, "reduce motion", low-end devices),
  the decorative loops stop: live rings, loading shimmer, the sign-in glow, winners' crowns, gift
  rings and Daily Flame effects. Spinners, LIVE and REC dots, timers and countdowns keep moving.

## 4. Before and after

### 4.1 Opening the app

**Signed out: the sign-in screen** (fresh browser)

| Connection | Before | After | Mode Automatic picked |
|---|---|---|---|
| Fast | 451 ms | 360 ms (-20%) | High performance |
| Moderate 4G | 1.1 s | 638 ms (-40%) | High performance |
| Slow 4G | 2.9 s | 2.4 s (-19%) | Balanced |
| High latency | 5.1 s | 3.7 s (-27%) | Data saver |
| Low-end phone, slow 4G | 3.1 s | 2.6 s (-18%) | Balanced |

**Signed in, empty browser cache**

| Connection | Feed ready, before | after | First picture or video frame, before | after | Downloaded up to 4 s after it, before | after | Mode Automatic picked |
|---|---|---|---|---|---|---|---|
| Fast | 635 ms | 411 ms (-35%) | 1.1 s | 531 ms (-50%) | 2.03 MB | 1.36 MB (-33%) | High performance |
| Moderate 4G | 1.9 s | 976 ms (-47%) | 3.3 s | 1.4 s (-59%) | 2.03 MB | 1.36 MB (-33%) | High performance |
| Slow 4G | 4.5 s | 3.2 s (-29%) | 12.7 s | 5.0 s (-60%) | 2.03 MB | 1.30 MB (-36%) | Balanced |
| High latency | 10.1 s | 5.6 s (-44%) | 13.4 s | 6.9 s (-49%) | 2.06 MB | 851 KB (-60%) | Data saver |
| Low-end phone, slow 4G | 4.7 s | 3.4 s (-29%) | 12.8 s | 5.2 s (-60%) | 2.03 MB | 1.30 MB (-36%) | Balanced |

Downloaded before the first picture or video frame was on screen (what competed with it):

| Connection | Before | After |
|---|---|---|
| Fast | 1.03 MB | 731 KB (-30%) |
| Moderate 4G | 1.03 MB | 731 KB (-30%) |
| Slow 4G | 1.03 MB | 731 KB (-30%) |
| High latency | 1015 KB | 730 KB (-28%) |
| Low-end phone, slow 4G | 1.03 MB | 731 KB (-30%) |

**Signed in, full browser cache**

| Connection | First picture or video frame, before | after | Requests, before | after | Mode Automatic picked |
|---|---|---|---|---|---|
| Moderate 4G | 416 ms | 417 ms (+0%) | 73 | 72 | High performance |
| Slow 4G | 716 ms | 705 ms (-1%) | 73 | 71 | Balanced |
| High latency | 2.0 s | 2.0 s (+0%) | 73 | 70 | Data saver |

**Signed in, full browser cache that must be checked with the server (after `max-age`)**

| Connection | First picture or video frame, before | after | Requests, before | after | Mode Automatic picked |
|---|---|---|---|---|---|
| Moderate 4G | 1.5 s | 941 ms (-36%) | 73 | 72 | High performance |
| Slow 4G | 2.6 s | 1.6 s (-37%) | 73 | 71 | Balanced |
| High latency | 9.3 s | 5.6 s (-39%) | 73 | 70 | Data saver |

* **Runs:** 3 per case, before and after alternating, with no page errors in any run.
* **Mode:** the after version ran in the mode Automatic picked from what Chrome reported for each
  throttled connection.
  * Data saver on high latency: Chrome reports that as 3G.
  * The before version has no modes; it behaves like Balanced, but loads every post's pictures at
    once.
* **Full cache:** the time is the same before and after. The after version also downloads 36 KB of
  code 2 s after the first screen: the replay recorder with its WebM writer, and the replay-saving
  chip. These no longer load with the first screen, and the warm-up visit ended before they
  loaded.
* **Checking the cache with the server:** the start-up files are checked in parallel instead of
  one import level at a time, which is where the 36–39% comes from.

### 4.2 Code loaded for the first screen

Compressed size of the app's own modules each screen needs at start (the Firebase SDK is
separate):

| Screen | Before | After |
|---|---|---|
| Home | 37 modules, 86.5 KB | 33 modules, 56.2 KB |
| A Legend File | 83.9 KB | 60.4 KB |
| Live Feed | 68.9 KB | 45.4 KB |
| Settings | 68.4 KB | 44.9 KB |
| Search | 33.6 KB | 33.6 KB |

* **Firebase SDK at start:** 4 files, 289 KB (was 5 files, 304 KB; Storage now loads when needed).

### 4.3 The installed app (service worker)

| | Before | After |
|---|---|---|
| Opened offline, signed out | the old "Shadow Nexus Wave — Offline" page | the LEGENDS sign-in screen, with the offline pill |
| Opened offline, signed in | the same old page | LEGENDS: "Connecting to LEGENDS…" with the offline pill |
| Files pre-cached | 33 | 76 |
| Installing it downloads, signed out | 607 KB, 31 requests | 641 KB, 47 requests |
| Installing it downloads, signed in | 607 KB, 31 requests | 608 KB, 31 requests |
| When it installs | at start-up, alongside the first screen | after the first screen, when the browser is idle |

* **Why the download hardly grew:** the extra files are ones the browser had already downloaded
  for the first screen. Signed in, all of them were.
* **Signed in and offline:** the app opens, but posts and profiles need a connection, because the
  app keeps no offline copy of the data. It shows "Connecting to LEGENDS…" until it can reach the
  database.

### 4.4 Live

A host and a viewer, then each one's realtime connection dropped for 4 s and restored. The table
shows how long until the viewer saw the host's video again (the test waits up to 60 s).

| | Before | After |
|---|---|---|
| The host's connection drops | video not back within 60 s | back after 1.3 s |
| The viewer's connection drops | video not back within 60 s | back after 1.3 s |
| Opening the app signed in, database unreachable | "Claim your Legend name" (stuck there) | "Connecting to LEGENDS…", then the feed |

* **Co-hosts:** `e2e-perf.cjs` also covers a co-host. The co-host, the host and a viewer each drop
  and come back; both cameras come back for everyone, and the co-host keeps the seat.
* **Data saver viewer:** each camera sends that viewer half resolution, 250 kbps and 15 fps, while
  the co-host still gets 600 kbps and 30 fps. Audio is sent at high priority. Switching back to
  Automatic restores 600 kbps.

### 4.5 CPU and memory

| | Before | After |
|---|---|---|
| 2,000 page changes with 60 follow buttons on the page | 133 ms | 12 ms |
| 300 app state updates with 60 follow buttons | 828 ms | 1 ms |
| Follow buttons still listening after removal | 0 | 0 |
| Memory, 8 visits to Home and back | 6.51 → 6.95 MB | 6.47 → 6.94 MB |
| Main thread busy while Home sits idle (10 s, median of 3) | 0.35% | 0.38% |

* **Idle CPU:** 0.35% and 0.38% are within run-to-run variation (the after runs measured 0.34 to
  0.40%).
* **Page nodes on Home:** 69 more. 66 of them are in `<head>`: the module preload links and their
  line breaks. The other 3 are the connection pill. The feed has the same 524 nodes before and
  after.
* **Event listeners:** 10 more, for connection and mode changes.

### 4.6 Screens

Sideways overflow was checked on 17 screens at 11 widths: 320, 360, 390, 430, 768, 820, 1024,
1280, 1440, 1920 and 2560 px.

| | Before | After |
|---|---|---|
| Screens wider than the window | 2 at 320 px: another Legend's File (342 px) and your own (359 px) | none |

* **The cause:** the Legend File buttons need about 360 px. Below that width they now drop their
  icons and tighten.
* **`e2e-perf.cjs`** repeats this check on 12 screens at the same 11 widths.

## 5. Browser support

Only Chromium was run in these tests. Support in the other browsers is from their documentation.
Every feature below is optional: where it's missing, the app works as it did before.

| Feature | Used for | Chrome, Edge, Android | Safari, iPhone | Firefox | Without it |
|---|---|---|---|---|---|
| Network Information API | connection quality, Save-Data, Automatic's choice | yes | no | no | "Not reported"; Automatic stays on Balanced; offline and online still work |
| `navigator.deviceMemory` | spotting low-end devices | yes | no | no | judged on cores alone, never as low-end |
| `prefers-reduced-motion` | fewer animations | yes | yes | yes | — |
| `prefers-reduced-data` | Data saver | no (behind a flag) | no | no | ignored |
| `<link rel="modulepreload">` | start-up modules together | 66+ | 17+ | 115+ | modules load one level at a time, as before |
| `fetchPriority` | first photo first | 101+ | 17.2+ | 132+ | normal priority |
| `requestIdleCallback` | later work after the first screen | yes | no | yes | runs 2 s after the first screen |
| WebRTC `maxFramerate` | 15 fps in Data saver | yes | may ignore it | may ignore it | full frame rate; the bitrate cap still applies |
| WebRTC encoding priority | audio first | yes | ignored | ignored | the browser's default |
| Service worker, Cache Storage | opening offline | yes | yes | yes | — |

## 6. Limitations

* **Connection estimates are the browser's.** They aren't measurements of LEGENDS' traffic. The app
  doesn't promise any speed. Safari and Firefox don't give one, so Automatic stays on Balanced
  there; the Legend can still pick a mode.
* **Feed videos have one quality.** They play as uploaded. There's no server-side transcoding into
  several qualities, so a feed video can't switch quality while playing. That would need a
  transcoding service, which this work didn't add. Data saver and slow connections buffer less
  ahead instead. Streamed (HLS) videos already switch quality by themselves. Except in High
  performance, they're also kept to the size of the player.
* **Photos come in one size.** Each photo is stored once, at up to 1600 px, and every screen gets
  that copy; new photo posts also have the 640 px preview. Serving a size per screen would need
  more copies made at upload, or an image service.
* **The feed isn't virtualized.** Posts you've scrolled past stay on the page. Their videos are let
  go, and the browser drops off-screen pictures from memory when it needs to, but a very long
  scrolling session keeps adding to the page.
* **Live is phone-to-phone.** A weak phone that's on camera sends weaker video to everyone, and the
  app can't fix that phone's upload. Data saver lowers what it sends. Audio keeps priority.
* **Rejoining can happen twice.** If the server notices an old connection late, a phone that just
  rejoined may rejoin once more. That takes a second or two and doesn't touch seats.
* **Photo previews and deleted posts.** Deleting a post doesn't delete its media files; that was
  already the case. Photo posts now also have a preview file, so a deleted photo post leaves one
  more file in R2.
* **Older photo posts have no preview.** Their backdrop and Data saver use the full first photo, as
  before.
* **The old pre-cache list stays.** The service worker still pre-caches the 33 files of the older
  Shadow Nexus Wave shell (about 600 KB on install). They were left as they were, since removing
  them changes what that site does offline. That's your call.
* **"Reduce data"** is only honoured in browsers that support it (none by default today).
* **Not tested here:** real phones, Safari and Firefox, and real mobile networks. The tests use
  throttling, which is a model of a network, not the real thing.

## 7. Tests

Everything ran locally, in Chromium, against the Firebase emulators and the real Worker code.
Nothing touched production.

**New: `legends/tests/e2e-perf.cjs`, 62 checks, all passed.** It covers:

* `index.html`'s module preloading and `sw.js`'s pre-cache list matching the code;
* the mode picked from what the browser reports: fast, slow, Save-Data, no Network Information
  API, the 5-second wait before a change, the weak-connection notice;
* the feed preparing only the posts around the one on screen. In Balanced, at the first post that
  means it and the next 2, and only those 3 posts' images are downloaded; in Data saver, the next
  1. Also the next video buffering, and scrolling;
* Settings → Performance & data: the connection row, Data saver kept after a reload, back to
  Automatic;
* the connection pill: offline, back online, and only one pill;
* offline: posts already loaded keep showing, a feed with nothing loaded says it's offline and
  loads by itself once back online, and opening the app signed in with the database unreachable
  shows "Connecting to LEGENDS…", not "Claim your Legend name";
* live:
  * the co-host, the host and a viewer each drop and come back, with both cameras back for
    everyone, the co-host keeping the seat, and "Reconnecting…" shown, then cleared;
  * a Data saver viewer gets lighter video from both cameras while the co-host keeps full quality;
  * audio is sent at high priority;
* no sideways overflow on 12 screens at 11 widths.

**Every existing suite**, so nothing else broke:

| Suite | Checks | Result |
|---|---|---|
| `verify-id-token` | 13 | passed |
| `webm-engine` | 57 | passed |
| `api-gifts` | 36 | passed |
| `api-test-coins` | 82 | passed |
| `api-replays` | 89 | passed |
| `daily-flame-rules` | 84 | passed |
| `api-admin` | 343 | passed |
| `worker-prod-auth` | 42 | passed |
| `smoke-auth` | (no counted checks) | passed, no errors |
| `e2e-routes` | 24 | passed |
| `e2e-social` | 30 | passed |
| `e2e-index-fallback` | 19 | passed |
| `e2e-legacy-claim` | 26 | passed |
| `e2e-r2-upload` | 22 | passed |
| `e2e-brand` | 44 | passed on the second run (below) |
| `e2e-update-recovery` | 9 | passed |
| `e2e-test-coins` | 39 | passed |
| `e2e-daily-flame` | 53 | passed |
| `e2e-replays` | 92 | passed |
| `e2e-admin` | 92 | passed on the second run (below) |
| `e2e-perf` (new) | 62 | passed |
| `e2e-live` | 62 | passed |
| `e2e-live-link` | 48 | passed |
| `e2e-battle-end` | 43 | passed |
| `e2e-duel-framing` | 25 | passed |
| `e2e-cohost-layouts` | 83 | passed |
| `e2e-cohost-battles` | 109 | passed |
| `e2e-cohost-stage` | 227 | passed |

In all: 1,855 checks, 0 failures on the final code. Two suites failed on the first run:

* **`e2e-brand`, 1 check.** It named the exact cache version from the logo change. This work
  raises the version, so installed apps pick up the new offline copy. The check now accepts any
  version newer than the ones before the new icons. Second run: 44 of 44.
* **`e2e-admin`, 2 checks.** A custom gift was saved as "Neon Star15" at 10 coins. The admin
  form's delayed first-field focus had moved the cursor while the test typed the price.
  * Reproduced on `main` directly: typing in the price right after the form opens puts the text in
    the name field. With the fix it stays in the price field.
  * Fixed in `ui/admin/kit.js` (section 3.9). Second run: 92 of 92.
  * The other suites ran before this fix, which touches only the Control Center's forms.

**Also measured** (section 4, scripts not in the repository): the timing runs, the installed app
offline, CPU and memory, live recovery, the layout sweep and the admin form focus.

## 8. Files changed

**New (8):**

* `legends/js/core/adaptive.js`: device and connection detection, performance modes
* `legends/js/core/storage.js`: Firebase Storage, loaded when uploading
* `legends/js/services/connection.js`: offline / reconnecting / online
* `legends/js/ui/net-status.js`: the connection pill
* `legends/js/ui/clip-credit.js`: the "Clipped from …" credit, moved out of `replay-ui.js`
* `legends/tools/preload.mjs`: writes the module preloading in `index.html` and the pre-cache list
  in `sw.js`
* `legends/tests/e2e-perf.cjs`: the new test (section 7)
* `LEGENDS_PERFORMANCE.md`: this report

**Changed (22):**

* `index.html`: module preloading (generated)
* `sw.js`: offline launch, Firebase SDK cache-first, safe response copies, new cache version
* `legends/css/legends.css`: the connection pill, fewer animations, the 320 px Legend File
* `legends/js/app.js`: modes at start-up, the connection pill, "Connecting to LEGENDS…", later
  work after the first screen
* `legends/js/core/fb.js`, `legends/js/core/firebase.js`: Storage no longer loads at start-up
* `legends/js/core/index-fallback.js`, `legends/js/services/posts.js`: an empty offline answer
  counts as "not loaded yet"
* `legends/js/services/auth.js`: waits for the server instead of asking to claim a name again
* `legends/js/services/media.js`: live rejoining, ICE restarts, relay server retries, Data saver
  video, audio priority
* `legends/js/services/uploads.js`: Storage loaded when needed, image quality option, cancelling
  while a picture is being prepared
* `legends/js/ui/components.js`: one shared observer, follow buttons repaint only on their own
  change
* `legends/js/ui/icons.js`: two icons for Settings
* `legends/js/ui/admin/kit.js`: a form's first-field focus no longer moves typing to another field
* `legends/js/ui/reel.js`: pictures load near the screen, loading by mode
* `legends/js/ui/replay-ui.js`: the recorder loads when needed
* `legends/js/views/home.js`, `legends/js/views/moments.js`: the post on screen first, then the
  ones around it; the feed retries when back online
* `legends/js/views/create.js`: photo posts upload a preview of the first photo
* `legends/js/views/settings.js`: Performance & data
* `legends/tests/e2e-brand.cjs`: accepts any cache version newer than the ones before the new
  icons (it named the exact version, which this work raises)
* `LEGENDS_PLAN.md`: architecture, the new test, limitations

**Not changed:** `firebase-config-wave.js`, `firebase.json`, `firebase-wave.json`, the database,
Firestore and Storage rules, the Worker and its configuration, `manifest.json`.
