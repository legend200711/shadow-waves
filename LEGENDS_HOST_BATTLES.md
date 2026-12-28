# LEGENDS — Host vs Host Battles

A battle is not a livestream. It is a temporary competition between two hosts who each keep
their own live, their own viewers and their own co-hosts the whole time. Starting, ending or
restarting a battle only ever writes the battle; it never ends or reconnects either live.

## Three or four hosts

One host can challenge two or three others at once, everyone for themselves (Battle → 3 or 4 hosts). It is its own
kind of battle (`kind: 'hosts'`): `legends/js/services/host-battle.js`, `legends/js/ui/host-battle-ui.js`, and the
`hosts…` functions in `firestore-wave.rules`, **which must be published** before anybody can send such a challenge.
Each host answers on their own phone; it starts with whoever accepted. Every live shows its own host first and the
others in equal boxes. Guests are only shown with two hosts: with three or four they stay on stage, heard, their
cameras resting until the results. A host who leaves, or
whose live ends, is out and the rest go on while two are left. The most taps wins, a shared top is a draw, and it
counts in the Host vs Host records. Each phone receives every host's live, so all the viewers of the lives together
share each one's video places. Tested by `host-battle-rules.cjs` and `e2e-hosts-battle.cjs`.

## Guests of both lives

While two lives are linked (co-hosting or in a battle), each shows the other host's first guests: up to 2,
or up to 4 when both lives go through Cloudflare (`guestsShown()` in `legends/shared/live-video.js`). Never
more than 10 cameras on a screen; a live's own people come first. Their picture and voice come over the
connection each phone already has to the other live. Only their own host manages them, and a microphone or
camera their host switched off is off in both lives. They don't score. Nothing is stored for this: every
phone works it out from the two rooms. More viewers per guest means more to send without Cloudflare, so the
12 video places of a live are shared by the viewers of both, as before.
Tested by `legends/tests/e2e-linked-guests.cjs`.

This document covers what was there before, what changed, how it works, how it was tested and
what is left.

## 1. Before the change

**Rollback point:** `main` at `964e379` (the merge of pull request #28). Everything here is one
branch on top of it; reverting the merge of this work, or resetting to `964e379`, restores the
previous behaviour. No Firebase, Cloudflare, rules, index or authentication setting was changed.

**What already existed and is reused:**

| System | Where | Used for |
|---|---|---|
| Livestream | `liveRooms/{hostUid}`, `services/live.js`, `views/live-room.js` | each host's own live (status, seats, heartbeat) |
| Video | `services/media.js` (WebRTC mesh, signaling in the Realtime Database) | every camera; no media server |
| Co-hosting two lives | `liveRooms/{host}.link`, `ui/live-link.js` | showing the other host on each live |
| Battles | `battles/{id}`, `services/battles.js`, `ui/battle-ui.js`, rules in `firestore-wave.rules` | invite, accept, taps, finalise, winner |
| Gifts in battles | Worker `legends/worker/legends-api.js` | paid, recorded, shown in both lives, never scored |
| History | `battleHistory()`, Legend File Battles tab | wins, losses, draws |
| Auth | Firebase Auth (unchanged) | |

**Gaps found** (the full list was kept in the working notes):

1. A battle between two lives was always 3 minutes.
2. Preparation was a 5-second 3-2-1 only.
3. Each phone timed the battle with its own clock, so a phone with a wrong clock saw a different countdown and timer.
4. After a battle the winner showed for 9 seconds and then everything disappeared. Two lives that weren't already linked lost each other, and there were no Battle again / Keep hanging out / End co-hosting choices.
5. There was no rematch, no rounds, no series score and no run of wins.
6. Statistics were wins, losses and draws only.
7. There was one battle layout.
8. A host reloading their page ended their live (and with it the link and the battle).
9. If the opponent's live ended, the battle carried on against a blank box.
10. Duplicate battles were possible:
    * repeated challenges to the same live;
    * two hosts challenging each other at once created two battles;
    * an old battle that was never finished could be shown again.
11. There was no "who leads, by how much".
12. A gift during a battle showed only in the chat.

## 2. How it works now

### Two sessions, kept apart

* **The livestream session** is `liveRooms/{hostUid}`, written only by that host's own phone. A battle adds a pointer to it (`battleId`, `battleKind`) and accepting a battle links the two lives (`link`, the existing co-hosting). Only the host's own choice clears these.
* **The battle session** is `battles/{id}`. Finishing, cancelling or a rematch write only this document. A rematch is a new battle document in the same series.

**Battle fields** (the spec's suggested names in brackets):

| Field | Meaning |
|---|---|
| `kind: 'duel'` | a battle between two lives |
| `a`, `b`, `participants` | host 1 and host 2 (host1Id / host2Id) |
| `aName`, `aAvatar`, `bName`, `bAvatar` | their names and photos |
| `aLive`, `bLive` | when each live started (livestream ids) |
| `durationSec` | 60, 180 or 300 (duration) |
| `status` | see below |
| `createdAt`, `acceptedAt`, `startsAt`, `endsAt`, `endedAt` | timestamps (start / end) |
| `scoreA`, `scoreB` | scores |
| `winner` | winnerId, or `draw` |
| `series`, `round`, `prev` | the series (the first round's id), the round number, the round before |

**Statuses.** The stored values are the ones the security rules already check. They map to the
spec's statuses like this (`specStatus()` in `services/battles.js` gives the spec's names):

| Spec | Stored |
|---|---|
| pending | `invited` |
| accepted / preparing | `active`, before `startsAt` |
| active | `active`, from `startsAt` |
| completed | `ended` |
| rematch_pending | `ended`, with a next-round invite waiting |
| cancelled | `cancelled` or `declined` |

### Time

`core/clock.js` reads the server's clock offset from the Realtime Database
(`.info/serverTimeOffset`, no read cost) and every battle phone counts from server time:

* **Start:** `startsAt` is set in server time when the battle is accepted.
* **Timeline:** preparation, the timer and the end all derive from `startsAt` / `endsAt`.
* **Rules:** the security rules check every time against the request time.

So every phone shows the same countdown, timer and end, even one whose clock is wrong (tested
with a phone 25 seconds fast). A phone coming back from the background catches up at once.

### The flow

1. **Invite.** In the Battle sheet the host picks 1, 3 or 5 minutes and taps Challenge. A host already co-hosting with another live taps Battle on that host's camera and picks the length.
   * Inviting again while an invite is open sends nothing new.
   * If the other host had already invited this host, the battle simply starts.
   * If both invite each other at the same moment, both phones settle on one battle.
2. **Accept or decline.** The other host sees "… challenges you, N min battle, you stay in your own live".
   * Declining tells the challenger.
   * Accepting links the two lives (co-hosting), so each live shows the other host. Video comes from the link's connection; nothing new opens for the battle.
3. **Preparation (10 seconds).** Every phone in both lives shows both hosts, VS, the length ("3 min battle · viewers' taps decide"), the round and a countdown.
4. **The battle.** Both lives show:
   * both hosts, in the battle layout each host picked;
   * the score bar, the timer, and who leads and by how much;
   * Flame (tap) and Gift buttons on both hosts' boxes;
   * score pops, and gift pops on the box of the host who was gifted.

   Viewers in both lives take part. The guests of both hosts sit small below them, each on their own host's
   side: see "Guests of both lives".
5. **Results.** At the end, taps stop counting. The last ones in flight are counted for 2.5 seconds, then the challenger's phone finalises the result (the other host's phone does it 4 seconds later if it still needs doing).
   * **Everyone sees:** the winner (or a draw), both final scores, and the series: round, score, wins in a row and the earlier rounds.
   * **Each host gets three choices:**
     * **Battle again**, with a choice of 1, 3 or 5 minutes; the other host sees the request on their results and accepts or says not now.
     * **Keep hanging out**: the battle comes off this live, and the two lives stay co-hosting.
     * **End co-hosting**: both lives unlink and carry on on their own.
   * **Viewers** see the result and "both lives carry on while the hosts choose".
6. **Rematch.** A new battle in the same series, round + 1, with scores and timer reset and earlier rounds kept.
   * It runs on the same connections: no phone opens a new one (tested).
   * If both hosts press Battle again at once, there is still one next round.

### Records, win streaks and statistics

Each host has one Host vs Host record, `battleStats/{uid}`:

| Field | Meaning |
|---|---|
| `wins`, `losses`, `draws`, `total` | lifetime counts |
| `streak` | the current run of wins |
| `best` | the longest run of wins ever |
| `lastBattle`, `lastAt` | the last battle counted, and when it ended |
| `updatedAt` | when the record last changed |

**How a battle counts.** Finishing a battle is one transaction (`finalizeBattle` in
`services/battles.js`). It reads the battle and both hosts' records, sets the battle to ended
with its winner, and writes both records:

* **Win:** one more win, and one more in the streak.
* **Loss:** one more loss, and the streak goes back to 0. `best` is always the larger of `best`
  and the new streak, so it never goes down.
* **Draw:** one more draw; both streaks stay as they were.

A battle can go from active to ended only once. So it counts once, whichever phone finishes it,
however many times it is tried, and whoever reloads or loses their connection. Both records
change in the same write, so both hosts always see the same result. A battle that somehow
finishes after a later one was already counted (one left unfinished, finished later) still
counts, but leaves both streaks as they are, because streaks follow the battles in order.

**What the rules allow.** A record changes only in the write that finishes a duel its host was in,
and only by exactly that battle's result:

* A duel can't be finished without both records, so a loser can't skip their loss.
* The winner must match the scores.
* A record can't be written on its own, changed afterwards, written twice in one go, or deleted.
* Anyone signed in can read a record.

**Where it shows.**

* **On each host's box**, top-left, from the preparation to the results (`decorate` in `ui/battle-ui.js`):
  * Two compact badges: 🏆 lifetime wins and 🔥 current win streak.
  * **Words or numbers:** boxes with room for the words beside the face (300 × 190 px and up:
    tablets, computers and big boxes) show "12 WINS" and "3 WIN STREAK". Smaller boxes show the
    numbers by their icons. Either way the badges are read out in full.
  * **Clear of the picture:** they stay off faces, names and buttons in all seven layouts and all
    six screen sizes, and cover 2–6% of a box.
  * **Animation:** a number that changes bumps once on every phone, as soon as the battle is
    counted. A live streak's flame glows and flickers a little. Both stop in low-motion mode.
  * **Video performance:** nothing blurs the video, and a new record swaps only the badge in
    place, never the boxes or their videos.
* **On the preparation card**, under each host's name: "12 wins · 3 win streak".
* **In replays**, the badges are drawn into the host's recording with the rest of the battle.
* **On the Legend File's Battles tab:**
  * **Host vs Host:** the stored record: battles, wins, losses, draws, win rate, best win streak
    and current win streak.
  * **Most battled:** the hosts battled most, with the record against each.
  * **Recent battles:** each with the opponent, final score in taps, length, round and date.
  * **Stage battles:** a line with their own wins, losses and draws (stage battles are not Host vs
    Host battles, so they stay out of the record).

  The last three come from the stored battle documents (a host's latest 100). Battles finished
  before the records began are listed but not counted, and the tab says so.

### When things go wrong

| Situation | What happens |
|---|---|
| A host reloads their page | The live is marked away (server time) and kept for 45 seconds. Coming back clears it: the live, the link and the battle carry on. Viewers see "Reconnecting…" on that host meanwhile. Leaving the live screen in the app, or End live, still ends the live at once. |
| A host's connection drops | Nothing is ended. The video and database reconnect by themselves and the timer catches up (tested with 15 seconds offline). |
| The opponent's live really ends during preparation or the battle | It ended, or it has been away for more than 45 seconds, or it has had no heartbeat for 3 minutes (a phone that died without closing the app). The remaining host's phone cancels the battle (no result). Everyone on that live is told "X's live ended, so the battle was cancelled", and that live carries on. |
| The opponent's live ends after the battle | The results say so and offer Close. |
| Duplicate requests | Described under Invite above. A battle no one finalised is finished quietly and never shown again. |
| Database delays | Accepting a battle is one transaction (the battle and the accepting host's room together). Taps are batched and retried. Finalising is checked by the rules. |

### Layouts

Seven battle layouts, picked by each host for their own live (Layout button → Battle layout; everyone on that live follows it):

| Layout | Arrangement |
|---|---|
| Side by side | two equal boxes |
| Top & bottom | one above the other, full width |
| Leader big | the leading host's box is bigger, and it follows the lead |
| Me big / Opponent big | one big box and a small corner box on top of it, beside the big one's face. On a screen too small for a usable corner box (a small phone) the two sit side by side instead, the big one at 62% of the width. |
| Face-off | two squares, leaving more room for the chat |
| Widescreen | 16:9 boxes for laptop and desktop cameras: side by side on wide screens, stacked on upright ones |

Pictures are never stretched. Each one fills its box, cut by at most 40% of its height (20% of an
upright picture's width), or is shown whole over a blurred copy of itself. Badges and buttons stay
off faces. Changing the layout only moves boxes.

### Scoring

As decided earlier for LEGENDS battles, only viewers' taps score: one point a tap. Gifts are
sent, paid, recorded, shown in both lives and popped on the gifted host's box, but they don't
change the score. Making gifts count as battle points would be a deliberate change to that rule
(the Worker's gift endpoint and the rules), so it was not made here.

## 3. Changes

### Battle records and win streaks (this update)

**Created**

* `legends/tests/e2e-battle-records.cjs`: records, streaks, integrity and the counters, with two host accounts.

**Modified**

| File | Changes |
|---|---|
| `legends/js/services/battles.js` | the record (`battleStats/{uid}`): `nextRecord`, `watchRecord`, `getRecord`; finishing a duel counts it in both records in the same transaction, and falls back to finishing without them under rules from before the records; the Battles tab gets the stored record; a draw no longer ends a run of wins (statistics, series); the history reads a host's latest 100 battles (was 500) |
| `firestore-wave.rules` | `battleStats/{uid}`: written only with the duel it counts, by exactly its result, never deleted; finishing a duel needs both records |
| `legends/js/ui/battle-ui.js` | both hosts' records, live; the counters on each host's box (a changed number bumps; a new record swaps only the badge); the records on the preparation card; the counters drawn in replays |
| `legends/js/ui/stage-layout.js` | `tl-roomy`: a box with room for the counters' words beside the face |
| `legends/js/ui/icons.js` | a trophy icon |
| `legends/js/core/config.js` | the `battleStats` collection name |
| `legends/js/views/legend.js` | the Battles tab: Host vs Host figures from the stored record (best win streak instead of longest), a note for battles from before the record, the stage battle record |
| `legends/css/legends.css` | the counters (midnight badges, gold trophy, neon green streak with a small flame flicker, a bump on change, numbers only on smaller boxes, still in low-motion mode) and the preparation card's record lines |
| `sw.js` | cache version `snw-v2026.12.23-records`, so installed apps pick up the new code |
| `legends/tests/e2e-host-battle.cjs` | checks both stored records and the corner counters after the series; best win streak on the Legend File |
| `legends/tests/e2e-host-battle-long.cjs` | checks the counters on every layout and screen: in the box's top-left corner, inside it, clear of its name and buttons, whole (the existing head and shoulders check covers them too); measures a box once a tap's "+N" has faded |
| `LEGENDS_HOST_BATTLES.md`, `LEGENDS_PLAN.md` | documented |

**Database**

* **New collection `battleStats/{uid}`:** one document per host, made by the first battle they finish (fields above).
* **Rules (`firestore-wave.rules`):** the `battleStats` match, the helpers `duelRecordsOk`, `battleRecordOk` and `recordStepOk`, and the duel finish now needs both records. **They have to be published** (Firebase console → Firestore → Rules, or `firebase deploy --only firestore:rules`), once the site with this update is live: the new app finishes duels under the old rules too, but the old app can't under the new ones. Until then duels finish as before, no records are kept, and the counters don't appear (the Battles tab shows the figures worked out from the latest battles, as before).
* No new indexes or settings, and no Worker or Firebase configuration changes.

### Host vs Host battle system (previous update)

**Created**

* `legends/js/core/clock.js`: the server clock.
* `legends/tests/e2e-host-battle.cjs`: two hosts, the whole flow (67 checks).
* `legends/tests/e2e-host-battle-long.cjs`: 3- and 5-minute battles at once, and every layout on six screen sizes (87 checks).
* `LEGENDS_HOST_BATTLES.md`: this document.

**Modified**

| File | Changes |
|---|---|
| `legends/js/services/battles.js` | lengths, invite with duplicate handling, accept on server time with the link, rematch, series and summary, spec statuses, statistics, invite clean-up, end co-hosting |
| `legends/js/services/live.js` | away mark on reload with the 45-second grace, battle layout field, stale check uses server time |
| `legends/js/services/battle-session.js` | stage battles also count on server time |
| `legends/js/ui/battle-ui.js` | preparation, leader, results with the three choices, rematch, series, opponent leaving, link-aware video, gift pops |
| `legends/js/ui/live-link.js` | a partner's reload doesn't end the link; periodic re-check; fixed a loop that froze the page when a link closed while a battle was on screen |
| `legends/js/ui/stage-layout.js` | the seven battle layouts |
| `legends/js/views/live-room.js` | reload handling, length pickers, invite settling, challenger linking, decline notice, battle layout picker, gift events |
| `legends/js/views/legend.js` | statistics on the Battles tab |
| `legends/css/legends.css` | styles for the above |
| `sw.js` | cache version, so installed apps pick up the new code |
| `legends/tests/e2e-live.cjs`, `e2e-live-link.cjs`, `e2e-duel-framing.cjs` | updated for the new ending (the host chooses), the length pick, and the lives staying linked after a battle |

**Database.** There are no new collections, rules, indexes or settings.

* **New fields on battle documents:** `kind`, `aLive`, `bLive`, `series`, `round`, `prev`. The existing create rule allows them.
* **New fields on live rooms:** `battleLayout` and `awayAt`. The host's existing rule for their own room allows them.
* **The series query** (`series ==`) needs no composite index.

## 4. Tests

All runs used the Firebase emulators with the real rules, the local Worker and real browsers with
camera feeds. Each scenario below was run with two separate host accounts.

### Battle records and win streaks (this update)

| # | Spec check | Where |
|---|---|---|
| 1 | A win adds a win and extends the streak | `e2e-battle-records` (battles 1–3, 5) |
| 2 | A loss adds a loss and puts the streak back to 0, keeping the best | `e2e-battle-records` (battle 4) |
| 3 | A draw adds a draw and leaves the streak | `e2e-battle-records` (battle 6) |
| 4 | Best streak kept after a loss | `e2e-battle-records`, Legend File |
| 5 | Counted exactly once, both phones finishing at the same moment | `e2e-battle-records` (3 times each) |
| 6 | A host offline when it ends: the other phone finishes it, counted once | `e2e-battle-records` |
| 7 | Both hosts reloading on the results, both offline mid-battle | `e2e-battle-records` |
| 8 | Forged writes refused (a record alone, a finish without records, wrong winner, extra wins, skipped or changed record, extra field, someone else, two writes at once, replays, deleting) | `e2e-battle-records` |
| 9 | Corner counters on both hosts' boxes on all four phones, only the changed numbers bumping | `e2e-battle-records` |
| 10 | The counters on six screen sizes, off heads and shoulders, clear of names and buttons | `e2e-battle-records`, `e2e-host-battle-long` (every layout) |
| 11 | The counters drawn in the host's live recording | `e2e-battle-records` (all six battles) |
| 12 | Legend File figures from the stored record, also after a reload | `e2e-battle-records`, `e2e-host-battle` |
| 13 | Both lives live and co-hosting after every battle | `e2e-battle-records` |
| 14 | The new app finishing duels under the rules from before the records (deploy before publishing) | a one-off check, not in the repository (below) |
| 15 | Everything from before still working | the whole regression |

**Results on the final code:**

* **`e2e-battle-records.cjs`:** 140 passed, 0 failed. In all six battles the host's live recording drew both hosts' counters with the right numbers.
* **`e2e-host-battle.cjs`:** 70 passed, 0 failed.
* **`e2e-host-battle-long.cjs`:** 87 passed, 0 failed, on a re-run after one check was fixed. In the whole regression one check had failed: a "+5" from a tap was still floating over a box (it stays a second) when the box was measured. The check now waits for it to fade. Nothing in the app changed.
* **The rules from before the records** (a separate emulator project, 12 checks, 0 failures): the new app finished a won battle and a draw without errors and without records. Finishing again changed nothing. No counters appeared, and the Battles tab fell back to the figures worked out from the battles.
* **The whole regression:** all 31 suites, 2,157 checks: 2,156 passed and that one check failed, then passed on the re-run. The auth smoke test reported no errors.

### Host vs Host battle system (previous update)

| # | Scenario | Where |
|---|---|---|
| 1 | Both live independently | both suites |
| 2 | Invite (and decline, and no duplicate invite) | `e2e-host-battle` |
| 3 | Accept | both suites |
| 4 | Both enter the battle, same preparation and timer (a phone 25 s fast) | `e2e-host-battle` |
| 5 | 1-minute battle | `e2e-host-battle` |
| 6 | 3-minute battle | `e2e-host-battle-long` |
| 7 | 5-minute battle | `e2e-host-battle-long` |
| 8 | Restart without disconnecting (peer connection count unchanged) | `e2e-host-battle` |
| 9 | Several battles in a row (3 rounds, simultaneous Battle again) | `e2e-host-battle` |
| 10 | One host's internet cut for 15 s | `e2e-host-battle` |
| 11 | One host's page reloaded mid-battle | `e2e-host-battle` |
| 12 | Battle and livestream recover | `e2e-host-battle` |
| 13 | Wins and losses saved (after a reload) | `e2e-host-battle` |
| 14 | Both livestreams still live after every battle | both suites |
| 15 | Phone, small phone, tablet (upright and turned), laptop, desktop layouts | `e2e-host-battle-long` |
| + | A host leaves unexpectedly mid-battle (closes the app, doesn't come back) | `e2e-host-battle` |

**Results on the final code:**

* **`e2e-host-battle.cjs`:** 67 passed, 0 failed, through the app's own buttons with 1-minute rounds.
  * **Clock:** host 2's phone clock was 25 s fast; the server clock corrected it by −25,006 ms. The countdown and timers agreed on all four phones.
  * **Connections:** the rematch opened no new peer connection on any phone.
  * **Rematch requests:** both hosts pressing Battle again at the same moment gave one round 3.
  * **Host leaving:** when a host closed the app mid-battle, the battle was cancelled 46 s later.
* **`e2e-host-battle-long.cjs`:** 87 passed, 0 failed.
  * The 3-minute and the 5-minute battle both ended exactly on time.
  * Every layout was checked on six screen sizes. The checks: both hosts visible, nothing on top of them, no stretching, heads and shoulders in the screenshot, and whole names.
* **The whole regression:** all 30 suites passed, 2,006 checks with 0 failures, plus the auth smoke test, which reported no errors. Earlier features are covered too: co-hosting, stage battles, layouts, replays, gifts, admin, performance and the feed.
* **After the last fix**, `e2e-live`, `e2e-live-link` and `e2e-duel-framing` passed again: 65, 48 and 27 checks. The last fix was the message shown when the other live ends.

## 5. Remaining issues

* **Phones on strict networks:** a host on a network that blocks direct connections needs the Cloudflare TURN relay set up (see `LEGENDS_PLAN.md`, Live). This isn't new, and it couldn't be tested here.
* **The rules have to be published** for records to be kept (section 3, Database). Until then battles work as before, with no records and no counters.
* **Battles from before the records** aren't counted: those finished before this update, or before the rules are published. They stay in Recent battles, and the tab says they aren't counted. A one-time backfill through the existing Worker admin API could count them; it writes to the live database, so it would need your go-ahead.
* **App versions from before this update** can't finish a duel on their own once the rules are published (they don't write the records). The other host's phone, if it has the new version, finishes it, and a host's new version finishes leftover battles when they go live. The new cache version makes installed apps update.
* **Taps decide the winner,** and anyone signed in can tap, so a host could pile up wins against a second account they control. That was already true of the battle results; the records are exactly as trustworthy as the results they count.
* **Read cost of the Battles tab:** opening it reads up to 100 battle documents and one record (before this update, up to 500 documents). It is only read when the tab is opened.
* **Real phones:** the tests run in Chromium with simulated cameras. Phones were not tested by hand.
* **Gift points:** gifts still don't score, as decided earlier. This can be changed if wanted.
