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
`guestLayout` is the host's layout for these battles.

### Flow

1. **Setup** (Battle button → Live Battles → Host vs Guests, the first section). The host picks
   up to five guests from the stage, the length (1, 3 or 5 minutes), and whether they battle too
   or only host, then sends the invitations. With nobody on stage, the section says to bring
   viewers on stage first and opens the stage invite sheet.
2. **Invitations.** Each invited guest gets a card at the top with Accept and Decline, the
   length and who else is invited. Once they answer, it shrinks to a one-line note docked above
   the buttons, where they can change their mind until the start. The host sees every guest's
   answer as it comes (Accepted, Waiting, Declined, or Left the stage), in the Battle sheet and
   in a short summary docked above the buttons with Manage and Start. The host can remove a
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

The host picks one for everyone on the live. Every layout fits 2–6 competitors on any screen,
with the existing framing, so faces stay in view and pictures keep their shape:

* **Auto:** the biggest boxes.
* **Equal grid.**
* **Side by side:** one row.
* **Two columns.**
* **Three columns.**
* **Leader big:** whoever leads gets the big box.
* **Large host:** when the host battles.

Five or six competitors on a phone make small boxes, and each box carries its competitor's
place, taps, name and Flame and Gift buttons. So that none of them covers a face:

* In the smaller boxes, place and taps sit in a compact chip tight in the top corner (number
  only, no flame icon), above the head.
* The Flame and Gift buttons go where the picture leaves room. The box's size used to decide
  this alone. Now the stage works out where the picture puts the head and shoulders (from how
  the picture fills the box and the person's framing) and picks the corner below them or the
  right edge beside them, whichever covers neither. If neither is clear (a short box), they go
  up the right edge, between the head and the shoulder. In the smallest boxes the buttons are a
  little smaller and tighter in the corner. This applies to every battle on the stage, Host vs
  Host and the other stage battles included, but only changes a box where the old placement
  covered the figure.
* The host's own screen is the tightest: the layout tray, which opens by itself when the first
  guest comes on stage, takes about 150 px, and the chat moves up above it. With six battling on
  a phone, the boxes are then about 99 × 106. In such a short box, an upright picture filling it
  would have the name over the shoulders, so the picture moves up just enough for the shoulders
  to clear the name (never past the top of the head). Anyone's own framing (Adjust framing) is
  kept as they set it.
* On an upright phone with five others, Leader big and Large host keep the big box on top and
  put the others in rows of three below it, rather than a single row of narrow boxes. With six
  battling on a small phone (360 × 640), even that leaves the others too short. There, the boxes
  are the same size as in Auto, with the leader (or the host) first. On a wide screen, Leader
  big keeps the row below the leader unless its boxes get too small (under 96 × 120). Then the
  others go beside the leader in two columns, as in Large host.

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
| `legends/js/ui/stage-layout.js` | The 7 guest layouts (`GUEST_LAYOUTS`, `guestLayoutKey`, `guestPlan`). Leader big and Large host on phones and on short wide stages (`battleSpot`). Flame and Gift buttons placed from where the picture puts the head and shoulders (`figurePoints`; `sizeClass` gets the picture's fit, shape and framing), and raised between head and shoulder where neither usual place is clear (`tl-act-up`). In a short guest-battle box, the picture moves up for the name (`battleFocusY`). |
| `legends/js/views/live-room.js` | The setup panel in the Battle sheet; invitation cards and the host's summary docked above the buttons (the stage makes room for them); the layout picker during guest battles; "Take out of the battle" in a guest's menu; competitors who leave the stage are taken out, and the battle ends when fewer than two remain; another battle starting withdraws the invitations; ending the live cancels them. |
| `legends/js/views/legend.js` | A "Host vs Guests" section on the Legend File (battles, wins, losses, draws, win %, best streak, current streak), shown once the Legend has a guest battle. |
| `legends/css/legends.css` | Styles for the above: score bar, results, setup panel, docked cards, compact chips and buttons in small boxes, the raised button column. |
| `sw.js` | Cache version, so installed apps load the new files. |

### Database

* **New:** `battleStats/{uid}/modes/guests`, one document per Legend: wins, losses, draws, total,
  streak, best, lastBattle, lastAt, updatedAt. Written only by the transaction that ends a guest
  battle.
* **New fields** on a stage battle (`battles/{id}`): `mode`, `invited`, `accepted`,
  `declined`, `hostPlays`, `removed`. On a live room (`liveRooms/{host}`): `battleLobby`,
  `guestLayout`.
* **Unchanged:** `battleStats/{uid}` (Host vs Host records), the other stage battles, the live
  rooms' other fields, accounts, gifts and replays.
* **Rules:** `firestore-wave.rules` must be published (Firebase console → Firestore Database →
  Rules) after the site is deployed. Until then the mode's writes are refused (the panel shows
  the error), and everything else works as before.

## 4. Tests

(filled in below, with the results of the runs)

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
* **Leader big and Large host with six on a small phone** (360 × 640) show equal boxes, the
  leader or the host first (see Layouts).
