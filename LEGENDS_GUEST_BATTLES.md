# LEGENDS — Host vs Guests battles

A battle between the guests on one live's stage, organised by its host. The host invites up
to five guests. Those who accept battle each other, and the host either battles too or only
hosts. It builds on the existing stage battles (`kind: 'stage'`, `services/battle-session.js`)
and the battle records (`battleStats`). Host vs host battles are untouched.

## 1. What was there

| Spec item | Before this change |
|---|---|
| Battle between the people on a live's stage | Yes: stage battles. 1 vs 1, 2 vs 2, 3 vs 3 or "All vs all" (3–6), started at once by the host |
| Host not taking part | Possible: the host could set themself "Out" |
| 1, 3 or 5 minutes | Yes |
| Invitations, accept / decline, statuses, replacing | No: everyone picked was put straight into the battle |
| 2 competitors, everyone on their own | No: all vs all needed 3 people |
| Each person's score and ranking | Yes: taps per person, a ranked score bar |
| Photo and gifts received on the scoreboard | No |
| Records and win streaks | No: Host vs Host only (`battleStats/{uid}`) |
| Removing someone from the battle | No: only removing them from the stage |
| Layouts during the battle | One: Auto, and the layout picker was switched off |
| Ending the battle keeps the live and the guests | Yes |

## 2. Design

### The battle document

A Host vs Guests battle is a stage battle with `mode: 'guests'` and `format: 'ffa'`: everyone
battles on their own. Its invitations live in the same document, so a battle is one document
from the first invitation to the results, separate from the live.

| Field | Meaning |
|---|---|
| `status` | `'invited'` (invitations out) → `'active'` → `'ended'`, or `'cancelled'` |
| `invited` | guests invited (uids, at most 5, all on the host's stage when invited) |
| `accepted`, `declined` | the invited guests who said yes or no; the others are still deciding |
| `hostPlays` | the host battles too (true) or only hosts (false) |
| `durationSec` | 60, 180 or 300 |
| `names`, `avatars` | for the people in it |
| `participants` | from the start: the accepted guests still on stage, plus the host if `hostPlays` (2–6) |
| `teamOf`, `points`, `scores` | as in every stage battle, one team per person |
| `removed` | competitors taken out during the battle (by the host, or because they left the stage) |
| `winner` | the competitor's team with the most taps, or `'draw'` when the top is shared |
| `round`, `prev` | rematch counter; the battle a rematch follows |

The live room points at the battle: `battleLobby` while the invitations are out (so the invited
guests' phones see their invitation), then `battleId` once it starts, as for every battle.
`guestLayout` is the host's layout for these battles, and `guestSpot` the competitor the host
put in the big or crowned box (Featured competitor, Champion vs Challenger), with the battle it
was picked in.

### Flow

1. **Setup** (Battle button → Live Battles → Host vs Guests, the first section). The host picks
   up to five guests from the stage, the length (1, 3 or 5 minutes), and whether they battle too
   or only host, then sends the invitations. With nobody on stage, the section says to bring
   viewers on stage first and opens the stage invite sheet.
2. **Invitations.** Each invited guest gets a card at the top with Accept and Decline, the
   length and who else is invited. Once they answer, it shrinks to a one-line note docked above
   the buttons, where they can change their mind until the start. Sending the invitations
   closes the Battle sheet and the host is back on the live. They see every guest's answer as it
   comes (Accepted, Waiting, Declined, or Left the stage) in a short summary docked above the
   buttons, with Manage (the sheet again, with everything below) and Start. The host can remove a
   guest's invitation, replace a guest who declined with anyone else on stage in one tap,
   invite again, invite more, switch between battling and hosting, change the length, or
   cancel. A guest who declines stays on stage, connected. While the invitations are out, the
   other stage battles are hidden. If another battle starts on the live (a challenge from
   another live, say), the invitations are withdrawn.
3. **Start.** The host starts once there are at least two competitors. Only accepted guests who
   are still on stage are in it; the others stay on stage, small below the battle (the bench),
   with a spectating host.
4. **Battle.** Viewers' taps score, 1 point a tap, as in every battle. The score bar ranks
   every competitor with their photo, name, taps and gifts received. Gifts are shown and paid
   as before and never change a score. Each competitor's box shows their taps and rank, and
   their Host vs Guests record (wins and current win streak). The host can end the battle (no
   winner), take a competitor out (no result for them), mute or remove anyone from the stage,
   and pick the layout.
5. **End.** When the time is up the host's phone decides the winner. A competitor's phone
   does it if the host's can't. The winner and every competitor's record are written in one
   transaction, so the battle counts exactly once.
6. **Results** show the winner, the ranking with taps and gifts, and each competitor's updated
   record (wins–losses–draws, win streak, best streak). The host can choose Battle again (new
   invitations to the same guests, same length, battling or hosting as before), New battle (the
   setup again) or Just hang out. The live and everyone's connection carry on throughout.

### Records

`battleStats/{uid}/modes/guests`: the same fields as the Host vs Host record (wins, losses,
draws, total, streak, best, lastBattle, lastAt, updatedAt), kept apart so Host vs Host figures
keep their meaning.

* **Win:** the competitor with the most taps gets a win and one more on their streak.
* **Draw:** competitors sharing the most taps each get a draw, and their streaks stay as they were.
* **Loss:** every other competitor gets a loss, and their streak goes back to 0. The best streak never goes down.
* **No result:** a host who only hosts, and a competitor taken out or who left the stage.

### Rules

* Only the host can create, edit, start or cancel the invitations.
* Only a guest can answer their own invitation.
* A battle starts only with accepted guests still on stage, plus the host only if they chose to battle.
* Battle again sends new invitations to the previous battle's guests who are still on stage; each answers again.
* The host can take one competitor out per write; a competitor who is out can't be tapped and can't win.
* Finishing needs the winner from the scores and every remaining competitor's record in the same write.
* A record changes only in the write that ends its battle, and only by exactly that battle's result.

### Layouts

The host picks one for everyone on the live. The layout tray lists only the layouts that fit
the competitors still in the battle. If the one in use stops fitting (a competitor taken out),
every screen goes back to Auto. In all of them faces stay in view and pictures keep their shape
(the existing framing).

After Auto come the eight from the host's design:

| Layout (tray name) | Offered for | The competitors | The host, while only hosting |
|---|---|---|---|
| Full-screen split (Split) | 2 | two big equal boxes side by side, VS on the divider halfway down | no box (still heard) |
| Host in the middle (Host middle) | 2, the host only hosting | the same two boxes | a small box over the middle of their lower edge, just above their names, on top of both |
| Host above | 2 or 3, the host only hosting | one row of equal boxes | a box above them, centred |
| Three equal boxes (3 equal) | 2, the host only hosting | the host and both competitors in three equal boxes | the first of the three |
| Champion vs Challenger (Champion) | 2 | as Full-screen split; the champion's box has a gold border and a crown with their win streak at the top | no box |
| Four-guest grid (2×2 grid) | 4 | two by two | no box |
| Five-guest arena (Arena) | 5 or 6 | three on top, the others centred below (three and two, or three and three) | no box (with six, the host is one of them) |
| Featured competitor (Featured) | 2–6 | the featured one big, the others smaller beside or below | no box |

Then the earlier ones, unchanged: Equal grid, Side by side, Two columns, Three columns, Leader
big, and Large host (only while the host battles). In those, a host who only hosts sits on the
bench, as before. Anyone else on stage who isn't battling sits on the bench in every layout.

* **Champion and Featured.** The champion is the competitor on the longest Host vs Guests
  winning streak (then the most wins), unless the host crowns someone else in the tray
  ("Champion:"). The crown shows the streak, with "wins in a row" where the box has room. The
  featured competitor is the first one unless the host picks another ("Big box:"). Both picks
  are stored as the room's `guestSpot`, so every screen shows the same. A pick holds for the
  battle it was made in. The next battle, Battle again included, starts from the default again,
  so a crown the host gave never stays on someone who has since lost to a challenger on a streak.
* **The tray's drawings** show each layout as it would be: the host's own box grey, the big or
  crowned box gold, the VS badge.
* **Nothing important is covered.** The VS badge and the host's box stay clear of every name,
  place and taps chip, record and button. Each competitor's Flame and Gift buttons move out of
  their way: up the right edge above them, else down the left edge (the left competitor, whose
  right edge has the VS badge or the host's box on it), else the corner. The VS badge is 42 px,
  32 px on small boxes, and left out on the smallest. The host's box is at least 96 px tall,
  so its own name stays below its shoulders (less only where the stage is too short to leave the
  competitors room), and at most 150 × 200 on big screens. In Host in the
  middle it covers the inner edge of each competitor's shoulders, as in the design, but never
  a head or a name.
* **Replays** show these layouts as the host's screen does. The recorder now draws the boxes in
  their stacking order, so the host's box is drawn over the two competitors (it used to draw
  every picture in page order). This also fixes Host vs Host's Opponent big layout in replays:
  its small corner box comes first on the page, so it was drawn under the big one. Checked with
  the recorder on a test page with a box laid over another, first on the page: the last
  commit's recorder drew the big box's colour where the small box is, this one draws the small
  box. (Not checked in a recording of a real Host vs Host battle.)

Five or six competitors on a phone make small boxes, and each box carries its competitor's
place, taps, name and Flame and Gift buttons. So that none of them covers a face:

* In the smaller boxes, place and taps sit in a compact chip tight in the top corner (number
  only, no flame icon), above the head.
* The Flame and Gift buttons go where the picture leaves room. The box's size used to decide
  this alone. Now the stage works out where the picture puts the head and shoulders (from how
  the picture fills the box and the person's framing) and picks the corner below them or the
  right edge beside them, whichever covers neither. If neither is clear (a short box), they go
  up the right edge, between the head and the shoulder. In the smallest boxes the buttons are a
  little smaller and tighter in the corner. This applies to the stage battles (Host vs Guests
  and the other stage battles) and only changes a box where the old placement covered the
  figure. Host vs Host battles keep their placement exactly as before.
* The host's own screen is the tightest: the layout tray, which opens by itself when the first
  guest comes on stage, takes about 150 px, and the chat moves up above it. With six battling on
  a phone, the boxes are then about 99 × 106. In such a short box, an upright picture filling it
  would have the name over the shoulders, so the picture moves up just enough for the shoulders
  to clear the name (never past the top of the head). Anyone's own framing (Adjust framing) is
  kept as they set it.
* On an upright phone with five others, Leader big, Large host and Featured keep the big box on
  top and put the others in rows of three below it, rather than a single row of narrow boxes.
  With six battling on a phone, even that leaves the others too short. There, the boxes are the
  same size as in Auto, with the leader (the host, the featured one) first. On a wide screen,
  Leader big keeps the row below the leader unless its boxes get too small (under 96 × 120).
  Then the others go beside the leader in two columns, as in Large host.

## 3. Changes

### New files

| File | What it does |
|---|---|
| `legends/js/services/guest-battle.js` | The mode's data. Invitations: `createLobby`, `inviteGuest`, `uninviteGuest`, `setLobbyOptions`, `answerInvite`, `cancelLobby`, `clearLobby`. `startGuestBattle`: only accepted guests still on stage, plus the host if they battle. `removeCompetitor`. `battleAgain`: new invitations to the same guests. Gift counts for the score bar and results, from the live's gift lines. Start errors in words. |
| `legends/js/ui/guest-lobby.js` | The setup panel (first section of Live Battles): guests, length, battle or host, invitation statuses, remove, replace, invite again, start, cancel. The host's docked summary with Manage and Start, and the guest's invitation card. |
| `legends/tests/guest-battle-rules.cjs` | 101 checks of the rules against the emulator. |
| `legends/tests/e2e-guest-battles.cjs` | Seven phones end to end: the 10 scenarios of the spec. |
| `LEGENDS_GUEST_BATTLES.md` | This document. |

### Changed files

| File | Change |
|---|---|
| `firestore-wave.rules` | Guest battle invitations, answers, edits, start, taking a competitor out and finishing. `battleStats/{uid}/modes/{mode}`: the Host vs Guests record, changed only with the battle it counts. The existing stage battle rules gain four conditions: a battle with a `mode` can't be created the old way, a competitor taken out can't be tapped, the host can cancel invitations, and a guest battle can't end without its records. Otherwise they are as they were. |
| `legends/js/services/battle-session.js` | Ending a guest battle writes the winner and every remaining competitor's record in one transaction. If the host's phone doesn't end it, a competitor's phone does, 4 s later. |
| `legends/js/services/battles.js` | Reading the mode records (`modeRecordRef`, `watchModeRecord`, `getModeRecord`). The battle history labels guest battles and shows OUT for a competitor taken out. A shared top score is a draw only for those at the top; below it, a loss. |
| `legends/js/services/live.js` | The room's `battleLobby` and `guestLayout` fields; `setGuestLayout`; ending the live clears `battleLobby`. |
| `legends/js/ui/stage-battle-ui.js` | During a guest battle: the score bar (photo, name, place, taps, gifts), each box's place and taps, the record chip, a box moving to the bench when its competitor is out. The results: winner, ranking, taps, gifts, each record (W–L–D, win streak, best). The host's buttons: Battle again, New battle, Just hang out. |
| `legends/js/ui/stage-layout.js` | The 7 guest layouts (`GUEST_LAYOUTS`, `guestLayoutKey`, `guestPlan`). Leader big and Large host on phones and on short wide stages (`battleSpot`). In stage battles, Flame and Gift buttons placed from where the picture puts the head and shoulders (`figurePoints`; `sizeClass` gets the picture's fit, shape and framing), and raised between head and shoulder where neither usual place is clear (`tl-act-up`). In a short guest-battle box, the picture moves up for the name (`battleFocusY`). |
| `legends/js/views/live-room.js` | The setup panel in the Battle sheet; invitation cards and the host's summary docked above the buttons (the stage makes room for them); the layout picker during guest battles; "Take out of the battle" in a guest's menu; competitors who leave the stage are taken out, and the battle ends when fewer than two remain; another battle starting withdraws the invitations; ending the live cancels them. |
| `legends/js/views/legend.js` | A "Host vs Guests" section on the Legend File (battles, wins, losses, draws, win %, best streak, current streak), shown once the Legend has a guest battle. |
| `legends/css/legends.css` | Styles for the above: score bar, results, setup panel, docked cards, compact chips and buttons in small boxes, the raised button column. |
| `sw.js` | Cache version, so installed apps load the new files. |

### Update: the eight layouts from the design, and the invitation window

| File | Change |
|---|---|
| `legends/js/ui/stage-layout.js` | The eight layouts in `GUEST_LAYOUTS`, each with where the host goes while only hosting, which numbers of competitors it fits (`guestFits`, `guestLayoutKey` with the number), the VS badge and the host's pick (`guestSpec`). New arrangements: the arena, Host in the middle (the host's floating box) and Host above. `layoutStage` places the VS badge (`vsSpot`) and tells each box what sits over it; `sizeClass` moves the Flame and Gift buttons out of the way (up the right edge, down the left edge: `tl-act-left`, or the corner). |
| `legends/js/views/live-room.js` | The host's box placed as the layout says (in the row, over the competitors, above them, or not shown), the VS badge, the layout only while it fits the competitors still in it. The tray: the layouts that fit, short names, drawings with the host's box and the VS badge, and the Champion / Big box picks. Send invitations closes the Battle sheet (`onSent`). |
| `legends/js/ui/stage-battle-ui.js` | Featured and Champion put the host's pick (by default the first competitor, or the longest winning streak) first; the champion's gold border and crown with the win streak; the champion follows the records as they load. |
| `legends/js/services/live.js` | The room's `guestSpot` field (the host's pick and its battle) and `setGuestSpot`. |
| `legends/js/ui/guest-lobby.js` | `onSent`: the setup panel tells the live room the invitations are out. |
| `legends/js/media/stage-recorder.js` | Replays draw the boxes in their stacking order (each level's backgrounds, pictures, then labels), so a box over another is drawn on top. |
| `legends/css/legends.css` | The VS badge, the gold border and crown, the host's grey box and floating box, buttons down the left edge, the tray's drawings. |
| `legends/tests/e2e-guest-layouts.cjs` (new) | The eight layouts on the host's phone and a viewer's phone, tablet and computer (see Tests). |
| `legends/tests/e2e-guest-battles.cjs` | Send now closes the window: the test checks that and carries on from the docked summary. The layout lists now hold the new layouts that fit (8 with five competitors, 8 with the host and two guests). The arena and Featured show five boxes (no host box). |
| `legends/tests/stage-check.cjs` | Something laid over a box on purpose can be counted as covering only some parts of the figure (the host's box: the heads), and the points under it are not read. |
| `sw.js` | Cache version. |

### Database

* **New:** `battleStats/{uid}/modes/guests`, one document per Legend: wins, losses, draws, total,
  streak, best, lastBattle, lastAt, updatedAt. Written only by the transaction that ends a guest
  battle.
* **New fields** on a stage battle (`battles/{id}`): `mode`, `invited`, `accepted`,
  `declined`, `hostPlays`, `removed`. On a live room (`liveRooms/{host}`): `battleLobby`,
  `guestLayout`, and with the update `guestSpot` (`{ battle, uid }`: the host's pick and the
  battle it was made in, or none). The host writes it on their own room, which the rules already
  allow: **the update needs no rules change**.
* **Unchanged:** `battleStats/{uid}` (Host vs Host records), the other stage battles, the live
  rooms' other fields, accounts, gifts and replays.
* **Rules:** `firestore-wave.rules` must be published (Firebase console → Firestore Database →
  Rules) after the site is deployed. Until then the mode's writes are refused (the panel shows
  the error), and everything else works as before.

## 4. Tests

Run against the Firebase emulators, the local Worker and this working copy, in Chromium with
fake cameras: each camera is a test picture of a head and shoulders with coloured edge bands
(`legends/tests/stage-check.cjs`). The checks read the colours in screenshots, so "nothing over a
face" was checked on the rendered screen, not only from box sizes.

### The spec's 10 tests (`legends/tests/e2e-guest-battles.cjs`, 7 phones: a host, 5 guests, a viewer)

| # | Spec test | How it was tested | Result |
|---|---|---|---|
| 1 | Host starts a battle with two guests without participating | B1: invitations from the Battle sheet, 1 minute, Gia vs Gwen; the host watches from the bench; Gia wins | Passed |
| 2 | Host starts a battle with five guests without participating | B3: an invitation removed and sent again before the start; five competitors; all six layouts with heads and shoulders checked; the ranking with a shared 2nd place | Passed |
| 3 | Host participates with two guests | B5: three competitors, the Large host layout, the host wins and their own record counts | Passed |
| 4 | Host participates with five guests | B7: six competitors (the most there can be), checked on the viewer's and the host's screens | Passed |
| 5 | One guest declines | B1: Gus declines, stays on stage, connected and on camera, sees a short note with Join, and is replaced by another guest in one tap | Passed |
| 6 | One guest disconnects | B7: Gemma's network drops; the battle carries on with her in it and on stage; her network comes back and she's on camera again, still battling. Gwen leaves the stage: she's taken out, with no result. Gil's phone closes: nothing takes him off stage or out of the battle until the host does | Passed |
| 7 | Host starts another battle | B2 and B6: Battle again (new invitations to the same guests). B4: New battle, then the invitations cancelled. B5 and B7: new setups after results | Passed |
| 8 | Winning streaks update correctly | B2: streak 2, "best ever". B3: back to 0, best 2 kept. B7: a draw keeps the streak; below a shared top it's a loss. The Legend Files match the stored records | Passed |
| 9 | Host spectates without receiving battle statistics | B1 and B3: no record for the host after three battles hosted, and the results say they hosted. The host's Legend File counts only the 2 battles they battled in | Passed |
| 10 | Existing Host vs Host battles still work | Host vs Host records untouched after seven guest battles, and the Host vs Host suites below | Passed |

The live was never ended or restarted during the seven battles, everyone on stage stayed
connected, and no page had an error.

### Suites (the mode's first release)

| Suite | Checks | Result |
|---|---|---|
| `e2e-guest-battles.cjs` (new) | 137 | 137 passed, 0 failed |
| `guest-battle-rules.cjs` (new) | 101 | 101 passed, 0 failed |
| `e2e-cohost-battles.cjs` (the other stage battles) | 109 | passed |
| `e2e-cohost-stage.cjs` | 227 | passed |
| `e2e-cohost-layouts.cjs` | 83 | passed |
| `e2e-battle-end.cjs` | 43 | passed |
| `e2e-host-battle.cjs` | 70 | passed |
| `e2e-host-battle-long.cjs` | 87 | passed (see below) |
| `e2e-duel-framing.cjs` | 27 | passed |
| `e2e-battle-records.cjs` | 140 | passed |
| `e2e-live-link.cjs` | 48 | passed |
| `e2e-live.cjs` | 65 | passed |
| `e2e-replays.cjs`, `e2e-perf.cjs`, `e2e-admin.cjs`, `e2e-daily-flame.cjs` | 92, 62, 92, 53 | passed |
| `e2e-social.cjs`, `e2e-routes.cjs`, `e2e-brand.cjs`, `e2e-update-recovery.cjs` | 30, 24, 44, 9 | passed |
| `e2e-index-fallback.cjs`, `e2e-legacy-claim.cjs`, `e2e-test-coins.cjs`, `e2e-r2-upload.cjs` | 19, 26, 39, 22 | passed |
| `api-admin.cjs`, `api-gifts.cjs`, `api-replays.cjs`, `api-test-coins.cjs` | 343, 36, 89, 82 | passed |
| `daily-flame-rules.cjs` | 84 | passed (see below) |
| `verify-id-token.cjs`, `worker-prod-auth.cjs`, `webm-engine.cjs`, `smoke-auth.cjs` | 13, 42, 57, no errors | passed |

All 33 suites, 2,395 checks, passed on that release's code. Two needed a second run:

* `e2e-host-battle-long.cjs` first had 83 passed and 4 failed. In Host vs Host's Opponent big
  layout, the host's small corner box cut their name short, on four screens. The new button
  placement had reached duel boxes, whose corner box has its buttons at the top. Fixed by
  keeping Host vs Host boxes on their old placement. Then 87 passed, 0 failed, and the other
  Host vs Host suites passed again on the fix.
* `daily-flame-rules.cjs` stopped after 38 checks (none failed) when the test's client lost its
  connection to the emulator ("the client is offline"). Run again on its own: 84 passed, 0 failed.

### Faces in small boxes

Measured on the rendered screen (real video, every layout, chip and buttons against the head and
shoulders), as "combinations with something over a face":

| Screen | Before | After |
|---|---|---|
| Viewer, five competitors (6 screen sizes × 6 layouts) | 8 of 36 | 0 of 36 |
| Viewer, six competitors (6 sizes × 7 layouts) | 7 of 42 (after the first fix) | 0 of 42 |
| Host's own screen, six competitors, layout tray closed and open (5 sizes × 7 layouts × 2) | 5 of 70 (after the first fixes) | 0 of 70 |

Screen sizes: 400 × 760, 360 × 640, 390 × 844 (phones), 768 × 1024 (tablet upright), 1024 × 768
(tablet turned), 1280 × 800 (computer); the host's screen without 1280 × 800.

### The update: the eight layouts from the design, and the invitation window

`legends/tests/e2e-guest-layouts.cjs` (new): 7 phones (a host, 5 guests, a viewer) on real
phone-to-phone video, five battles on one live. Each layout is checked on the host's own phone
(layout tray open) and on the viewer's screen as a phone (400 × 760), a tablet (820 × 1180) and a
computer (1280 × 800): every box in view, heads and shoulders visible (colours read on the
screenshot), names, places, taps chips and buttons whole and clear of the VS badge and the
host's box, and the layout's own arrangement.

| Step | What is checked | Result |
|---|---|---|
| L1: the host only hosting, 2 guests | The layouts offered for two, and not the four-guest grid, the arena or Large host. Full-screen split: no box for the host, who is still heard on a viewer's and a competitor's phone. Host in the middle: the host's box on top, over the competitors' lower inner edge, above their names. Host above. Three equal boxes, the host first. Champion vs Challenger: Gus, on a 3-win streak, crowned by default; the host crowns Gia and the crown moves on every screen; the tray shows who is crowned. Featured: the host features Gus and his box is the big one everywhere. A replay drawn meanwhile shows the host's box on top | Passed |
| L2: 3 guests | Only the layouts for three offered. Host above with three below. Featured from the first competitor again: L1's pick held for that battle only | Passed |
| L3: 4 guests | The four-guest grid | Passed |
| L4: 5 guests | The arena: three on top, two centred below. A guest taken out: the arena no longer fits, every screen goes back to Auto, the tray offers the four-guest grid | Passed |
| L5: the host battling with 5 guests | The arena, three and three. Featured with the host's pick | Passed |

Throughout, the live stayed the same broadcast, everyone on stage stayed connected, and no page
had an error. `e2e-guest-battles.cjs` also checks, at each Send invitations, that the window
closes by itself and the invitations are docked on the stage; it carries on from Manage.

The boxes as measured on the screens (the competitors' boxes; the host's own box where the
layout has one):

| Layout | Host's phone, tray open | Viewer, phone | Tablet | Computer |
|---|---|---|---|---|
| Full-screen split | 199 × 198, VS 42 | 199 × 329, VS 42 | 409 × 676, VS 42 | 369 × 530, VS 42 |
| Host in the middle | 199 × 198, host 72 × 96 | 199 × 329, host 88 × 117 | 409 × 676, host 150 × 200 | 369 × 530, host 150 × 200 |
| Host above, two | 199 × 100, host 72 × 96 | 199 × 231, host 72 × 96 | 409 × 485, host 142 × 189 | 277 × 379, host 112 × 149 |
| Host above, three | 132 × 69, host 72 × 96 | 132 × 200, host 72 × 96 | 272 × 484, host 142 × 189 | 245 × 379, host 112 × 149 |
| Three equal boxes | 132 × 198 | 132 × 235 | 272 × 484 | 245 × 436 |
| Champion vs Challenger | 199 × 160, VS 32 | 199 × 329, VS 42 | 409 × 676, VS 42 | 369 × 530, VS 42 |
| Four-guest grid | 199 × 83 | 199 × 148 | 409 × 337 | 193 × 264 |
| Five-guest arena, five | 132 × 106 | 132 × 172 | 272 × 386 | 223 × 305 |
| Arena, six (the host battling) | 132 × 106 | 132 × 172 | 272 × 371 | 223 × 305 |
| Featured, two | 278 × 160 and 120 × 160 | 246 × 329 and 152 × 329 | 506 × 676 and 312 × 676 | 298 × 530 and 178 × 530 |
| Featured, three | 318 × 129, others 80 × 64 | 287 × 298, others 111 × 148 | 565 × 676, others 253 × 337 | 298 × 530, others 178 × 264 |
| Featured, six | six of 65 × 116 | six of 132 × 172, the featured one first | 820 × 370, others 272 × 184 | 344 × 612, others 129 × 203 (the fifth 260 × 203) |

On the host's phone the tray is open, so the stage is shorter: Champion and Featured add the
row of names to pick from.

Every suite was run again on the final code:

| Suite | Checks | Result |
|---|---|---|
| `e2e-guest-layouts.cjs` (new) | 108 | 108 passed, 0 failed |
| `e2e-guest-battles.cjs` | 146 | 146 passed, 0 failed |
| `guest-battle-rules.cjs` | 101 | passed |
| `e2e-cohost-battles.cjs`, `e2e-cohost-stage.cjs`, `e2e-cohost-layouts.cjs` | 109, 227, 83 | passed |
| `e2e-host-battle.cjs`, `e2e-host-battle-long.cjs`, `e2e-duel-framing.cjs` | 70, 87, 27 | passed (see below) |
| `e2e-battle-records.cjs`, `e2e-battle-end.cjs` | 140, 43 | passed (see below) |
| `e2e-replays.cjs`, `e2e-live.cjs`, `e2e-live-link.cjs`, `e2e-perf.cjs` | 92, 65, 48, 62 | passed |
| `e2e-admin.cjs`, `e2e-daily-flame.cjs`, `e2e-social.cjs`, `e2e-routes.cjs`, `e2e-brand.cjs`, `e2e-update-recovery.cjs` | 92, 53, 30, 24, 44, 9 | passed |
| `e2e-index-fallback.cjs`, `e2e-legacy-claim.cjs`, `e2e-test-coins.cjs`, `e2e-r2-upload.cjs` | 19, 26, 39, 22 | passed |
| `api-admin.cjs`, `api-gifts.cjs`, `api-replays.cjs`, `api-test-coins.cjs`, `daily-flame-rules.cjs` | 343, 36, 89, 82, 84 | passed |
| `verify-id-token.cjs`, `worker-prod-auth.cjs`, `webm-engine.cjs`, `smoke-auth.cjs` | 13, 42, 57, no errors | passed (smoke-auth: no errors) |

All 34 suites pass on the final code: 2,512 checks, 0 failed. How they were run:

* The full run was made before two last fixes. Two suites stopped in it, with no check failed:
  * `e2e-battle-records.cjs`, after 12 checks. It reads what the replay recorder would draw
    (`comp.items`), and the recorder change had altered that list's shape. Fixed by keeping
    `items` as it was; the drawing uses a separate list by stacking level. Then 140 passed,
    0 failed.
  * `e2e-host-battle-long.cjs`, after 5 checks. Going live timed out (20 s) at the start of its
    3-minute scenario, which runs alongside its 5-minute one. Run again: 87 passed, 0 failed.
* After those two fixes (the recorder's `items` kept as it was, the host's pick held for its
  battle), the suites that use what they changed were run again: `e2e-guest-layouts.cjs`,
  `e2e-guest-battles.cjs`, `e2e-battle-records.cjs`, `e2e-replays.cjs`, `e2e-host-battle.cjs`
  and `e2e-host-battle-long.cjs`. The other suites' results are from the full run: none of them
  reads the recorder's lists or the pick, and the recorder draws in the same order in both
  versions.
* `e2e-guest-layouts.cjs` failed once in L4 (77 passed, 2 failed, then stopped). The test started
  the battle as soon as Start was enabled, which is once two have accepted. The last guest's
  acceptance hadn't reached the host's phone yet, so the battle had four competitors, not five.
  The app behaved as designed: the host's summary showed who was still waiting. The test now
  waits for every answer on the host's docked summary, as `e2e-guest-battles.cjs` does. Then
  108 passed, 0 failed.

## 5. Remaining issues

* **The rules must be published** before the mode works on the real site (see Database). Until
  then the host's Send invitations shows an error. Nothing else is affected.
* **A host who battles can also take a rival out.** The spec gives the host the power to remove
  a participant, and it isn't limited when they battle. Everyone on the live sees a line in the
  chat when it happens ("… was taken out of the battle").
* **A guest whose phone closes or loses its network stays on stage and in the battle**, as the
  co-hosting rules require (nobody is disconnected automatically). If they come back, they're
  still battling. If they don't, the host can take them out (no result); otherwise their result
  counts like everyone else's when the time is up.
* **If every competitor's phone and the host's are closed when the time is up**, the battle waits
  ("finishing") until one of them opens the live again. Then it ends with the scores as they
  were. The other stage battles can only be ended by the host's phone.
* **Gifts on the score bar** are counted from the gift lines the Worker writes in the live's chat
  when a gift is paid, during the battle. A phone that opens the live in the middle of a battle
  reads the chat since the start, up to 500 lines. In a very busy chat it can show fewer gifts
  from before it opened. Paying and showing gifts is unchanged, and gifts never change a score.
* **Six battling on the host's own phone with the layout tray open** gives small boxes (about
  99 × 106 on a 400 × 760 phone). Faces and shoulders stay clear, but closing the tray gives each
  box about 2.3 times the area (132 × 182). Viewers' screens have no tray.
* **Leader big, Large host and Featured with six on a phone** show equal boxes, the leader (the
  host, the featured one) first: a big box would leave the other five too short for a face, a
  name and the buttons (see Layouts). On tablets and computers the big box is there.
* **While the host only hosts, five of the new layouts show no box for them** (Full-screen split,
  Champion vs Challenger, the four-guest grid, the arena, Featured), as in the design: the host
  runs the battle without a box. They are still heard and their camera keeps sending; a replay
  recorded meanwhile doesn't show them either. Host in the middle, Host above, Three equal boxes
  and the earlier layouts show them.
* **Host in the middle covers the inner edge of each competitor's shoulders** on every screen:
  the host's box overlaps both boxes, as in the design. Heads, names and buttons stay clear
  (checked on every screen size).
* **The host's own phone with the layout tray open** is tight for the layouts with a host box:
  on a 400 × 760 phone, Host above leaves the competitors 199 × 100 with two, 132 × 69 with three,
  and the host's box is 72 × 96. Closing the tray gives them the room (199 × 231 and 132 × 200 on
  a viewer's phone of the same size).
* **Featured and Champion add a row to the tray** (the names to pick from, as the co-host
  Spotlight layout's picker does), which makes the host's stage shorter while the tray is open.
  With six battling under Featured, the host's own phone shows six boxes of 65 × 116 in one row
  (faces checked clear) until the tray is closed. Viewers see the layout as usual.
* **Three boxes in a row on a short stage shorten names with "…"** (Three equal boxes on the
  host's own phone with the tray open, Host above with three on a phone), as Side by side with
  three already did there: the Flame and Gift buttons go in the corner, below the shoulders,
  beside the name. The new checks require whole names only where two competitors have the row
  to themselves.
* **The champion's crown with no streak** (a champion picked by the host who hasn't won yet)
  shows the crown alone, without a number.
