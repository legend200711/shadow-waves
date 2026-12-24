# LEGENDS — Notifications on phones and computers

A phone or computer tells its Legend about messages, lives and everything else that happens in LEGENDS,
also while LEGENDS is closed. A tap opens the page it is about. While LEGENDS is open in front of them,
a small banner inside LEGENDS says it instead.

It is the browsers' own standard (Web Push). The Worker encrypts each notification and hands it to the
push service of the browser's maker (Google, Apple, Mozilla or Microsoft). There is no outside
notification company, no package, no new secret and nothing to pay.

## 1. What was there

| | Before this change |
|---|---|
| The list under the bell, its number, the number on the message icon | Yes. Both stay as they were |
| Anything while LEGENDS is closed or in the background | No |
| Hearing that somebody I follow is live | No, only by looking at the Live Feed |
| A banner while LEGENDS is open | No |
| Choosing what to hear about | No |

## 2. What people see

### The kinds

Each can be switched off in Settings → Notifications → What you hear about. All are on at first.

| Kind | It says | A tap opens | At most |
|---|---|---|---|
| Messages | the name, and the text (or "Sent you a message.") | the conversation | 60 in 10 minutes |
| Lives | "… is live", and the title | the live | once per live |
| Invitations | invited on stage, challenged to a battle, made a moderator | the live | 8 in 10 minutes |
| Comments and mentions | who, and the text | the post | 15 in 10 minutes |
| New Legends | "Became one of your Legends." | their Legend File | 10 in 30 minutes |
| Flames | a flame (with the number so far), the Daily Flame, a community member's milestone | the post, or Insights | 6 in 30 minutes |
| Gifts | the gift, and its coins or "TEST gift (no coins)" | the post, Insights, or who sent it | 10 in 15 minutes |
| Clips | a clip was made, asked for, approved or not approved | the post, or Replays | 6 in 30 minutes |
| LEGENDS team | notices from the Admin Control Center, and decisions about the account | the linked page, or the list | no limit |

What goes beyond "at most" doesn't reach the phone; the list under the bell has everything. Notifications
about the same conversation, live or post take each other's place instead of piling up.

### Turning them on

* A strip under the top bar offers them (on Home, Live Feed and Messages). "Not now" puts it away for
  30 days on that device.
* The Notifications page has the same offer as a card, for as long as they are off.
* Settings → Notifications has the switch for this device, the kinds, whether a notification shows the
  text of a message, whether my Legends hear when I go live, a test, and my other devices (which can be
  removed there, for example a lost phone).
* The browser asks for its permission only right after a tap, never by itself. If somebody said no,
  Settings shows the steps to allow it again.
* **iPhone and iPad:** Apple allows this only for apps on the Home Screen, from iOS 16.4 on. In Safari
  LEGENDS shows the steps there instead of a switch that can't work.

### When nothing rings

* LEGENDS is open in front of them: the banner shows instead (on iPhones, iPads and in Safari on a Mac
  the system always shows its own, so LEGENDS shows none there).
* The message was read within the first seconds, because the conversation is open.
* They are live themselves: the sound would go into their live. It is all in the list afterwards.
* The kind is switched off, or the sender is blocked or suspended.
* While they watch a live, the banner only shows messages, lives and invitations; on a stage or as a
  host, none. A tapped notification never takes anyone off a stage or ends their live: a line says
  where to find it.

### Going live

Five seconds after a live has started, the host's app has their followers told. A live that is ended
within these seconds tells nobody, and going live again within 10 minutes doesn't ring again.
A host who doesn't want it switches off "Tell my Legends when I go live" in Settings.

### Signing out

A browser belongs to one Legend at a time. Signing out turns it off there and takes away what is still
on show; somebody else who signs in gets nothing of the one before. Whoever had turned it on gets it
back when they sign in there again.

## 3. How it works

1. Something happens (a message is sent, a flame is given …). As before, the app writes a notice into
   the list of the other Legend.
2. New: the app then tells the Worker which notice it was (`/legends/push/send`).
3. The Worker looks for the other Legend's devices. It checks in the database that the thing really
   happened, reads their choices, writes the words itself, encrypts them for each device and sends them.
4. `sw.js` shows the notification and opens the page when it is tapped. iPhones, iPads and Macs from
   iOS 18.4 / Safari 18.5 on do both by themselves, from the same message.

Gifts, moderator roles and notices of the LEGENDS team are written by the Worker, so it sends these
without being asked. Lives and notices to everyone go out page by page (60 followers or 12 devices per
call): the app of the host, or of the admin, asks again until all are told, and the Worker remembers
where it was, so a reload never makes a phone ring twice.

| Part | File |
|---|---|
| The kinds, their words and pages (used by the Worker and the app) | `legends/shared/push-kinds.js` |
| The Worker's requests: devices, choices, checking, sending | `legends/worker/push-api.js` |
| The standard itself: keys, encryption, the push services' answers | `legends/worker/web-push.js` |
| Showing and tapping, also while LEGENDS is closed | `sw.js` (PUSH) |
| Opening the tapped page | `legends/js/core/push-open.js` |
| On, off, choices, devices | `legends/js/services/push.js` |
| Settings, the offer, the steps | `legends/js/ui/push-ui.js` |
| The banner | `legends/js/ui/notice-banner.js` |

## 4. Database

Written and read by the Worker only. The rules name none of these, and what they don't name no app can
open, so **no rules have to be published**. No index is needed either.

| Path | What |
|---|---|
| `serverKeys/webPush` | the server's key pair, made by the Worker at its first use, and its signed statements for the push services |
| `pushDevices/{id}` | one browser: whose notifications it gets, its address and keys at the push service, a name such as "Android phone · Chrome", when it was last used |
| `pushPrefs/{uid}` | the kinds that are off, whether messages show their text, whether followers are told of a live, how many rang lately |
| `pushLives/{hostUid}` | which live was announced last, and how far |

A live now also leaves one entry in each follower's list under the bell (`notifications/{uid}/items/live_{hostUid}`,
type `live`); a later live of the same host takes its place.

On the device: `legends.push` in the browser's local storage (which Legend turned it on here, their
choices as last known, "Not now").

## 5. Security and privacy

* What a sender's app says is not enough: the Worker checks each notice against the message, comment,
  flame, follow, invitation, battle or clip it is about, and takes the name and the words from there.
* Each notice rings once. How many can ring is limited per kind, and per sender.
* The sender isn't told whether the other Legend has notifications on.
* The content is encrypted for the receiving browser. The push services see the address, the size and
  the time, not the words.
* Addresses are only accepted at the push services of the browsers' makers.
* The server's key never leaves the server. Without it nobody can send to these devices. Should it be
  lost, the Worker makes a new one, and each browser signs up again by itself within a day of being used.
* An address made up by somebody else can only open pages of LEGENDS, like any link.

## 6. Changes to existing files

| File | Change |
|---|---|
| `sw.js` | shows notifications and opens the tapped page; test servers on this machine aren't cached |
| `index.html`, `legends/js/app.js` | start the above; the strip under the top bar |
| `legends/js/services/notifications.js`, `messages.js`, `comments.js` | after writing a notice, ask the Worker to send it |
| `legends/js/services/auth.js` | signing out turns this browser off first |
| `legends/js/views/live-room.js` | followers are told five seconds into a live |
| `legends/js/views/settings.js`, `notifications.js`, `chat.js` | the group in Settings, the card, the "went live" entry, notices of an open conversation count as read |
| `legends/js/views/admin/notifications.js` | a notice from the Admin Control Center goes on to the phones |
| `legends/worker/admin-api.js`, `live-mod-api.js`, `legends-api.js`, `wave-worker.js` | send for what the Worker writes itself |
| `legends/css/legends.css`, `legends/brand/` | the banner and the steps; the small white mark Android shows in its status bar |

## 7. Publishing

Merging to `main` publishes the site and the Worker, and that is all: no rules, no index, no secret, no
setting at Cloudflare or Firebase. The Worker makes its key when the first Legend turns notifications on.
Until both are published the switch in Settings says that the server doesn't know notifications yet.

To take it back, publish the version before: the four collections in section 4 can stay, nothing else
reads them.

## 8. Tests

| Suite | Checks | What it covers |
|---|---|---|
| `web-push.cjs` | 38 | the encryption and the signatures against the examples in the standards (RFC 8291, 8292), addresses, answers of the push services |
| `api-push.cjs` | 138 | the Worker: every kind of notice, true and untrue, choices, limits, devices, lives with many followers, notices to everyone, the database rules |
| `e2e-push.cjs` | 40 | LEGENDS closed, behind another tab and in front; the banner; blocked people; while hosting |
| `e2e-push-iphone.cjs` | 29 | iPhones in Safari and on the Home Screen, older and newer ones |
| `e2e-push-settings.cjs` | 43 | offering, refusing, blocking, choices, test, off and on, everything that can go wrong |
| `e2e-push-devices.cjs` | 27 | several devices, signing out, two people on one phone |
| `e2e-push-kinds.cjs` | 26 | every kind from what people do to the page a tap opens; lives; stage; notice to everyone |
| `e2e-push-screens.cjs` | 13 | all new screens on a small phone, a phone lying down, a tablet and a computer |

The `e2e-push` suites use a real Chromium that really shows notifications: a small stand-in for the
desktop's notification centre (`notification-centre.py`) receives them and taps them. The push service in
between is a stand-in too (`push-kit.cjs`); it checks and decrypts each message as a browser does. They
need Python 3 with `dbus` and `gi`, and `dbus-daemon`; without these the runner reports them as BLOCKED.

## 9. Limits

* Not tried on real phones or in Safari: neither can be had in the test environment. What an iPhone does
  with a message is worked out from Apple's and WebKit's published rules.
* A push service may deliver late or not at all, for example to a phone that saves power. The list under
  the bell is always complete.
* On an iPhone, notifications about the same conversation can pile up instead of replacing each other
  (a known fault in WebKit), and a notification also shows while LEGENDS is open.
* Each notification is one more small request to the Worker, and each live writes one list entry per
  follower: with thousands of followers these count towards the daily allowance of Cloudflare's and
  Firebase's free plans.
* The host's own app asks for page after page of followers, about 10 devices a second. With very many
  followers the last ones hear it minutes after the start. If the host's phone has no connection for half
  a minute meanwhile, the rest hears it only when the host opens the live again (a reload).
* The classic pages don't show or offer notifications.
