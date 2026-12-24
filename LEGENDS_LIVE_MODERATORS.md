# LEGENDS — Live moderators

The host of a live picks people who help them keep it friendly, and decides permission by
permission what each of them may do. Up to two of them can also be trusted with ending the live in
an emergency. The server decides about every action; the buttons only show what somebody may do.
The host stays the owner of their live: nobody can act on them, and only they change the team.

## 1. What was there

| Spec item | Before this change |
|---|---|
| Muting in the live chat | Yes, by the host only, and always for the whole live (`mutedUids`) |
| Deleting a chat message | Yes, by the host only |
| Guests on stage: invite, answer requests, mute, camera off, remove | Yes, by the host only |
| Viewer list | Yes, in the host's Invite sheet |
| Moderators, permissions, badges | No. (The Admin Control Center's moderators work for LEGENDS as a whole, not for one live) |
| Warnings, timed mutes, reasons, feedback to the viewer | No |
| Removing or blocking a viewer from one live | No (a host could only block an account everywhere) |
| Pinned message, clearing spam and links | No |
| Private channel, alerts, history, undo | No |
| Someone else ending the live | Only LEGENDS admins, from the Admin Control Center |
| Battle queues | LEGENDS has none: the host starts each battle, and none was added |

It reuses the live room, its chat, presence and invitations, the notifications, the stage, the
battles, the replay recorder, and the Admin Control Center's server code for signing in, reading,
writing and limiting requests. None of them was replaced.

## 2. How it works

### Roles

| | Badge | Who | What they may do |
|---|---|---|---|
| Host | gold crown | whoever is live | everything below, the team, and undoing what the team did |
| Lead moderator | violet and gold shield, LEAD | picked by the host | what the host switched on (the form starts with all 13) |
| Moderator | electric-blue shield, MOD | picked by the host | what the host switched on (the form starts with 6) |

The role is a title and a badge. What counts is each person's own list of permissions. At most 20
moderators at a time, each either **for this live only** or **saved** for every live of the host.
Saved ones are there from the first second of the next live, with their permissions; the others
stop being moderators when the live ends.

### The 13 permissions

| Chat | Viewers and guests |
|---|---|
| Delete messages | See who's watching |
| Warn viewers | Watch list (who was warned, muted or removed, and alerts about repeats) |
| Mute viewers | See guest requests |
| Remove viewers | Answer guest requests |
| Block viewers | Remove guests |
| Pin messages | |
| Clear spam and links | |
| Report to the host | |

Each has its own switch, for each moderator, and can be changed at any time. A change counts from
that moment, also on a dashboard that is open.

### Where it is

* **Go Live → Moderators**: the saved team and the history, before and between lives.
* **The shield button in the live**: the Moderator Dashboard. The host has Team, People, Chat and
  History; a moderator has People, Chat and My role (without the ones they have no permission for).
  A number on the shield says that something is waiting.
* **A name in the chat, in People, or ⋯ on a guest's camera**: that person's sheet, with what
  happened to them in this live and the buttons this moderator may use. A viewer who taps a name
  sees what they always saw.

Adding, removing, trusting somebody with the shutdown and everything that can't be taken back asks
first.

### Warnings, mutes, removals

* **Warnings**: first, second and final, in that order; after the final one there are no more.
* **Mutes**: 1, 5, 10 or 30 minutes, or the rest of the live. The text box counts down and opens
  by itself. A shorter mute never replaces a longer one. The time is the server's, so a phone with
  a wrong clock is muted as long as everybody else.
* **Remove**: out of the live; they can come back. **Block**: out, and not back into this live. Both
  are for this live only: the next one starts with an empty list. Neither blocks the account.
* The viewer sees what happened and the reason, never which moderator it was.
* Somebody on stage can't be removed or blocked as a viewer: they have to be taken off the stage
  first, on purpose. During a battle, taking a competitor off the stage asks once more, because it
  takes them out of the battle. Nothing else a moderator does touches a battle, except the shutdown.
* The third problem from the same person in one live, and every one after it, alerts the host and
  the moderators who have the watch list.
* The phones of the host and the moderators with the watch list also point out links, floods
  (6 messages in 10 seconds) and the same message three times. Nothing happens by itself: a person
  decides.

### Emergency shutdown

* Off for everyone. Only the host gives it, to **two moderators at most**, and takes it back at once.
  It is not one of the 13 permissions: a lead moderator with all of them can't end the live.
* A trusted moderator finds **END HOST'S LIVESTREAM** under My role. The dialog explains what
  happens. The button works only with a reason and the switch "I understand that this ends the live
  for everyone". Either of the two can do it alone.
* In one step on the server: the live ends, everyone is disconnected, a running battle (also one
  with another live, whose own live goes on) stops without a winner. Finished battles, records,
  gifts, coins, earnings and statistics aren't touched. The host's phone finishes the replay and
  offers to save it, as when the host ends the live.
* The host is told on the screen, in the notifications and in the history: who, when and why. They
  can go live again at once. A host whose phone was offline finds out when it is back; the live
  stays ended.
* It gives access to nothing else: not to the host's account, messages, coins, earnings or settings.

### Private communication

* **Team chat** for the host and all moderators, with what the team just did in between. Optional:
  the host can switch it off.
* **Private messages** between the host and one moderator; reports about a viewer arrive there.
* **Emergency alert**: a card on the screen of the host and every moderator, whatever they are doing.
  It works with the team chat switched off.
* None of it is ever in the public chat, and no viewer can read it in the database.

### The history

Who did what to whom, when, why, and whether it was taken back; for every live, newest first, with
a search and filters. The host can undo a warning, a mute, a block, a deleted message or clean-up
(the messages return to their old place) and a pinned message, as long as that live is on. A removal
without a block needs no undo: they can come back in. Nobody can change or delete an entry.

### Several moderators at once

* Every action is one transaction on the server. It reads the caller's record, the live and the
  person, decides, and writes the change and its history entry together. A permission taken away a
  moment before is already gone, and two people can't undo each other's change.
* When someone just dealt with the same person (within 10 seconds), the second moderator is told
  what happened and asked before doing more.
* Every tap has its own id, so an answer lost on a bad connection doesn't do it twice.
* Every request names the live it is about: a tap on an old screen never lands in the next live.
* A moderator can let somebody on stage in the same instant as the host's phone seats somebody else.
  Each still gets a position of their own: who came later moves to the next free one.

## 3. Database

Firestore; no composite index is needed. **Only the Worker writes `liveTeams`.**

| Document | What is in it | Who reads it |
|---|---|---|
| `liveRooms/{host}` | new fields: `mods` {uid: `mod`/`lead`} (for the badges), `mutes` {uid: until, ms}, `removed` {uid: {at, block}}, `pinned`, `endedLog`; `endedBy` can be `moderator` | as before |
| `liveTeams/{host}` | `uids`, `emergency` (at most 2), `channel` | the host |
| `…/mods/{uid}` | role, `perms` (13 switches), `emergency`, saved or the live it is for | the host and that moderator |
| `…/mods/{uid}/chat`, `…/inbox` | private messages (the same ones, for the moderator and for the host) | that moderator; the host |
| `…/log/{id}` | the history; `kept/chat` under it holds what a clean-up removed | the host; `kept` nobody |
| `…/lives/{live}/chat` | the team chat of one live | the host, the moderators of that live |
| `…/lives/{live}/viewers/{uid}`, `alerts/{uid}` | the watch list | the host, moderators with that permission |
| `…/lives/{live}/notices/{uid}` | what one viewer is told | that viewer |
| `notifications/{uid}/items` | new type `live_mod` ("… made you a moderator"); the shutdown notice to the host | as before |

`{live}` is the time the live started, so nothing of one live is mixed up with the next. A new live
starts with empty `mutes`, `mutedUids`, `removed` and `pinned`, and the saved moderators' badges.
The Realtime Database and Storage are unchanged.

## 4. Security

**Worker** (`POST /legends/live/mod/<op>`, `legends/worker/live-mod-api.js`), for every request: a
valid sign-in, an account that isn't restricted, the live that is on now, a moderator record that
counts for it, the one permission the action needs, a person who may be acted on (not the host, not
another moderator, not oneself), at most 60 changes a minute. Ending the live, the emergency alert
and the host's team changes have their own allowance, so a raid never uses it up. Refused without the right to it:
changing the team (only the host), ending the live (only the two trusted moderators), undoing (only
the host), lifting a mute or block the host gave (only the host).

**Rules** (`firestore-wave.rules`):

* `liveTeams/**`: no app can write it, the host's included; reading as in the table above.
* Live chat: refused for people muted for the whole live or for a while, and for blocked people.
* Flames on the live and requests to join the stage: refused for blocked people.
* Requests to join the stage can also be read by moderators with that permission.

**Phones**: the video of a live goes from phone to phone, so the host's and the guests' phones also
refuse to send it to somebody who was removed or blocked.

**Gifts** from somebody blocked in the live are refused before anything is charged.

## 5. Changes

New: `legends/shared/live-mod.js` (lists and limits, for the app and the Worker) ·
`legends/worker/live-mod-api.js` (the server) · `legends/js/services/live-mod.js` ·
`legends/js/ui/live-mod.js` (what runs during a live), `live-mod-parts.js` (badges, forms, a person's
sheet, the shutdown dialog), `live-mod-dash.js` (the dashboard) · this guide · the tests below.

Changed: `firestore-wave.rules` · `legends/worker/legends-api.js` (the route; gifts from blocked
people) · `legends/worker/admin-api.js` (exports its helpers) · `legends/worker/dist/…` (rebuilt) ·
`legends/js/services/live.js` (the new fields, timed mutes) · `services/media.js` (refusing removed
people) · `views/live-room.js` (badges, shield, person's sheet, pinned message, removed and ended
screens) · `views/go-live.js` (the Moderators row) · `views/notifications.js` (the new type) ·
`ui/icons.js`, `ui/toast.js` · `css/legends.css` · `legends/tests/run.mjs` (the new suites) ·
`legends/tests/harness.cjs` (signing up in the tests: opens the app again when the Firestore emulator
didn't pass on a new profile, at most twice per suite, and says so).

Fixed on the way (`services/live.js`): two invited people who accepted in the same instant could be
given the same position on stage. That was possible before, and likelier with moderators who let
people on stage too.

Also in the live, because the host has one button more: on phones lying down the tools stand in two
columns, clear of the header and the bar. On phones under 367 px wide, two buttons stand beside the
chat instead of above it.

## 6. Publishing

1. Publish the Firestore rules (`firestore-wave.rules`) in the Firebase console. They also work with
   the app that is live now, so they can go first.
2. Merge to `main`: the site and the Worker follow by themselves.

In the other order nothing that worked before breaks, but the moderators don't work until the rules are
published: the host's team can't be loaded, so nobody can be added.

**"Your moderators can't be loaded right now … Code: permission-denied"** means exactly that: the rules
that are active in Firebase don't know `liveTeams` yet. Publish `firestore-wave.rules` again and look for
`liveTeams` in the console's editor. Firebase needs up to ten minutes until new rules count everywhere.
The app goes on asking by itself (after 4, 8, 15 and 30 seconds, then once a minute; `follow` in
`services/live-mod.js`), and at once with "Try again", so the live that is on doesn't have to be ended.

## 7. Tests

Everything runs against the Firebase emulators, with the real rules, the real Worker code and real
browsers with (fake) cameras. No production data is touched.

| The spec's test | Where it is tested |
|---|---|
| Adding and removing moderators, several at once | server, browsers |
| Permission changes, also while a moderator is using them | server (each of the 13 alone), browsers |
| Unauthorized actions | server, rules, browsers (a changed app included) |
| Warnings, mutes and their end | server, rules, browsers (1 minute runs out by itself; reloading doesn't help) |
| Viewer removal | server, browsers (no picture and no sound any more, also for a changed app) |
| Guest management | server, browsers |
| Moderator notifications | server, browsers |
| Emergency shutdown by either of the two, never by others, two at most | server, browsers |
| The host reconnecting after a shutdown | browsers (the host's phone offline while it happens) |
| Battles, guests and connections during other moderator actions | browsers (the same connections before and after) |
| Phone, tablet and desktop | ten screen sizes, upright and lying down |

| Suite | Checks |
|---|---|
| `legends/tests/api-live-mods.cjs` | 182 |
| `legends/tests/live-mod-rules.cjs` | 31 |
| `legends/tests/e2e-live-mods.cjs` (7 people) | 117 |
| `legends/tests/e2e-live-mods-shutdown.cjs` (7 people) | 55 |
| `legends/tests/e2e-live-mods-screens.cjs` | 75 |
| `legends/tests/e2e-live-mods-refused.cjs` (the rules are published in the middle of a live) | 14 |

Run them with `npm run test:all`, or one with `node legends/tests/run.mjs --start --only=<name>`.

The suites were also run against copies that were broken on purpose, and noticed each fault:

* **server**: a shutdown anybody can use, a third trusted moderator, a temporary moderator who stays
  for the next live, permissions that aren't checked, no question when somebody else just dealt with
  the person, actions that land in another live, actions on the host and on other moderators,
  positions counted instead of people;
* **rules**: a timed mute that isn't checked, a team chat everyone can read, earlier lives that stay
  readable;
* **app**: video that still goes to a removed viewer, a mute whose text box never opens again, a
  dashboard that stays open after its moderator was removed, a shutdown dialog without its
  confirmation, two people on one position, a first chat message nobody looks at for links, a pinned
  message and tools without their place on phones lying down, a team that is never asked for again after
  the database refused it.

The app that is live now was also run with the new rules (`e2e-live`, `e2e-guest-battles`,
`guest-battle-rules`, `daily-flame-rules`): everything passed.

## 8. Remaining issues

* **Presence is public.** Which accounts are watching a live (`livePresence`) can be read by any
  signed-in app, as before. "See who's watching" decides what a moderator's dashboard shows. A
  stricter Realtime Database rule could close that; it isn't part of this change.
* **Another account.** A block is for the account, not the person. Somebody with a second account can
  come in with it, and has to be blocked again.
* **What a block covers.** Video, chat, flames, gifts and stage requests of that live, each refused by
  the server, the rules or the sending phones. Battle points aren't checked against the block list:
  the app of a blocked person has left the live and shows no battle to tap on.
* **A moderator who blocked somebody privately** (their own account's block list) doesn't see that
  person's chat messages in the live, as everywhere in the app.
* **The video limit.** Blocking frees the person's place among the 12 viewers who get video.
* **If the server can't be reached**, the host can still mute and delete messages (their own rights in
  the database). Moderators can do nothing until it is back.
* **Notices are inside the app.** LEGENDS has no push notifications for a closed phone yet, so a host
  whose app is closed reads about a shutdown when they open it.
* **Finished lives.** The team chat and the watch list of a finished live stay in the database, as the
  public chat always did, but the app doesn't show them any more. Nothing deletes them yet. The
  history stays on purpose.
* **Classic lives** (`live.html`) have no moderators; they are closed on purpose.
