/**
 * LIVE ROOM — phone-to-phone video stage (host + up to 5 co-hosts, 8 through Cloudflare), chat, flames,
 * gifts, moderation, co-host invites/requests, Live Battles (stage battles between the people
 * on this stage, services/battle-session.js, and duels with another live), and THE DAILY FLAME
 * (viewers' once-a-day loyalty flame for the host, with 60 levels per creator).
 * Moderators (badges, warnings, mutes, removals, the Moderator Dashboard) are in ui/live-mod.js.
 */
import { giftingOpen } from '../core/android-app.js';
import { h, raw, mount, append } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { APP } from '../core/config.js';
import { keepAwake } from '../core/keep-awake.js';
import * as L from '../services/live.js';
// By name: an app that was open during the update still holds an older live.js without it, and then
// reloads itself once (core/router.js) instead of missing this.
import { setGuestCamOff, chatMutedUntil } from '../services/live.js';
import { reportHealth, watchHealth } from '../services/phone-health.js';
import * as B from '../services/battles.js';
import { STAGE, CLOUD_STAGE } from '../../shared/live-video.js';
import { heldCamera, dropCamera } from '../services/camera.js';
import { LiveStage, LiveUnavailableError, MAX_VIDEO_VIEWERS, warmUp } from '../services/media.js';
import { avatar, followButton, empty, userRow } from '../ui/components.js';
import { openSheet, actionSheet, confirmSheet, closeAllSheets } from '../ui/sheet.js';
import { openGiftPanel, playGiftFx } from '../ui/gifts-ui.js';
import { reportSheet } from '../ui/post-actions.js';
import { searchUsers } from '../services/users.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import { mountBattle } from '../ui/battle-ui.js';
import { mountStageBattle } from '../ui/stage-battle-ui.js';
import * as SB from '../services/battle-session.js';
import * as GB from '../services/guest-battle.js';
import * as HB from '../services/host-battle.js';
import { mountHostBattle, hostsLobby } from '../ui/host-battle-ui.js';
import { guestSetupPanel, lobbyBanner, inviteCard } from '../ui/guest-lobby.js';
import { layoutStage, arrange, LAYOUTS, layoutKey, keepBackdrop, FOCUS, BATTLE_LAYOUTS, battleLayoutKey, GUEST_LAYOUTS, guestLayoutKey, guestPlan, guestSpec, guestFits } from '../ui/stage-layout.js';
import { speakingMeter } from '../ui/speaking.js';
import { mountLink } from '../ui/live-link.js';
import * as DFS from '../services/daily-flame.js';
import * as DF from '../../shared/daily-flame.js';
import { dailyFlameButton, openDailyFlamePanel, openCommunitySheet, levelChip, styleName, dfChatLine, flameArrival, levelUpBanner, flameSvg } from '../ui/daily-flame-ui.js';
import { liveRecorder } from '../ui/replay-live.js';
import { openSoundSheet } from '../ui/sound-sheet.js';
import { mountAutoFlame } from '../ui/auto-flame.js';
import { mountReadAloud } from '../ui/read-aloud.js';
import { recBadge } from '../ui/replay-ui.js';
import { liveModeration, openTeamSheet } from '../ui/live-mod.js';
import { logEntry } from '../services/live-mod.js';

const LAYOUT_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="11" height="18" rx="2"/><rect x="16" y="3" width="5" height="8" rx="1.5"/><rect x="16" y="13" width="5" height="8" rx="1.5"/></svg>';

export async function render(root, { params }) {
  const hostUid = params.hostUid;
  const me = store.get().user.uid;
  warmUp(); // while the live itself loads
  const isHost = hostUid === me;
  const cleanups = [];
  let toldT = 0, room = null, role = null, stage = null, connecting = false, participants = [], videoNote = '', ended = false;
  let out = null; // { block, reason, back }: the moderators removed me from this live
  let lastFlames = null, presence = [], battleCtl = null, myInvite = null, invites = [], incomingBattles = [], battleInvites = [];
  // Host: the page is closing (pagehide) / the away mark is being cleared after a reload.
  let leavingPage = false, clearingAway = false;
  // Host vs host battles count down on the server's clock (core/clock.js), the same on every phone.
  B.startClock?.();
  let dfMember = null, dfCfg = DFS.config(), dfToday = 0, dfError = null, dfSheet = null;

  /* ── DOM ── */
  const stageEl = h('div.stage.n1', { 'aria-label': 'Live stage' });
  // Straight from the Go Live screen: my camera is on already, so I stay on the screen while the live opens.
  const early = isHost && heldCamera();
  if (early) { const v = h('video.stage-early', { autoplay: true, muted: true, playsInline: true, 'data-early-camera': '1' }); v.srcObject = early; stageEl.append(v); v.play?.().catch(() => {}); }
  const chatEl = h('div.room-chat', { 'aria-live': 'polite' });
  // The host taps it to see who is watching.
  const viewersChip = h(isHost ? 'button.pill.pill-dark.pill-tap' : 'span.pill.pill-dark', { 'data-viewers': '1', ...(isHost ? { type: 'button', title: 'Who is watching', onclick: () => viewersSheet() } : {}) }, raw(icon('eye', 12)), '0');
  // Gifts received in this live (counted by the Worker; TEST gifts included, they move no coins).
  const giftsChip = h('span.pill.pill-dark', { 'data-gift-count': '1', title: 'Gifts this live' }, raw(icon('gift', 12)), '0');
  const flamesChip = h('span.pill.pill-dark', { 'data-room-flames': '1', role: 'img', title: 'Flames (likes) in this live' });
  const hostChip = h('div.host-chip');
  // Only the host sees how long they have been live: next to LIVE, on the server's clock, so a reload carries on counting.
  const liveTime = isHost ? h('span', { 'data-live-time': '1', title: 'How long you have been live', style: { fontVariantNumeric: 'tabular-nums' } }) : null;
  function paintLiveTime() {
    const from = ms(room?.startedAt); if (from == null || ended) return;
    const s = Math.max(0, Math.floor((B.serverNow() - from) / 1000)), two = n => String(n).padStart(2, '0'), hours = Math.floor(s / 3600);
    liveTime.textContent = hours ? `${hours}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
  }
  if (isHost) { const tick = setInterval(paintLiveTime, 1000); cleanups.push(() => clearInterval(tick)); }
  const topRight = h('div.row.gap-sm');
  const bar = h('div.room-bar');
  const tools = h('div.room-tools', { 'aria-label': 'Live tools' });
  const overlay = h('div');
  const battleLayer = h('div', { style: { display: 'contents' } });
  const topBar = h('div.room-top', hostChip, viewersChip, giftsChip, h('div.grow'), topRight,
    h('button.round-btn', { 'aria-label': 'Leave live', 'data-leave': '1', onclick: leave }, raw(icon('close', 20))));
  const wrap = h('div.room', stageEl, battleLayer, topBar, chatEl, tools, bar, overlay);
  // Host only: the camera layout picker (preview on this phone, Apply syncs it to everyone).
  const layoutTray = h('div.layout-tray', { 'data-layout-tray': '1', hidden: true });
  wrap.insertBefore(layoutTray, overlay);
  // Host vs Guests: what stays up while the host gathers everyone (their invitations, a guest's
  // answer) is docked above the buttons; the cameras fit above it, so no face is covered.
  const lobbyDock = h('div.gb-dock', { 'data-guest-dock': '1', hidden: true });
  wrap.insertBefore(lobbyDock, overlay);
  let previewLayout = null, trayOpen = false, prevSeats = 0, lastBox = null, trayKey = '';
  // Host only: whose picture is being moved in its box (the picker's Framing row), and the
  // positions not yet saved (shown at once on this phone, saved a moment later for everyone).
  let framingFor = null, framingLocal = {}, framingT = 0;
  // Co-hosting with another live: the link on screen, invites to me, the invite I sent.
  let linkCtl = null, linkInvites = [], sentLink = null;
  // Host vs host: the battle length picked in the Battle sheet; battles being linked to this live
  // or finished quietly (settleBattles), and the crossed invite being settled.
  let duelLen = APP.battleSeconds, settling = null;
  const linking = new Set(), finishing = new Set(), outgoing = new Map();
  const duelOn = () => battleCtl?.kind === 'duel' && battleCtl.active;
  /** Three or four lives battling (ui/host-battle-ui.js). */
  const hostsOn = () => (battleCtl?.kind === 'hosts' && battleCtl.active ? battleCtl : null);
  /** Guests are only shown with two hosts: with three or four in it, just the hosts until the results. */
  const hostsOnly = () => !!hostsOn() && hostsOn().phase !== 'ended' && hostsOn().people().length > 2;
  // Host vs Guests: the invitations out now (room.battleLobby → a battle in status 'invited'),
  // what shows them on this screen, and the host's panel while the Battle sheet is open.
  let lobby = null, lobbyId = null, lobbyUnsub = null, lobbyEl = null, lobbyKey = '', guestPanel = null;
  const guestBattle = () => (battleCtl?.kind === 'stage' && battleCtl.active && battleCtl.guests ? battleCtl : null);
  /** The other host's guests shown here while two lives are linked or battle (shared/live-video.js guestsShown). */
  const theirGuests = () => (hostsOn() ? [] : duelOn() && battleCtl.opponent ? battleCtl.theirGuests() : linkCtl?.mutual ? linkCtl.guests() : [])
    .filter(g => g.uid !== hostUid).map(g => ({ ...g, theirs: true }));
  /** Heard here already (or it's me): their sound from another live too would be an echo. */
  const heardHere = uid => uid === me || participants.some(p => p.identity === uid);
  const linkAudio = () => (linkCtl?.mutual && !duelOn() && !hostsOn() ? linkCtl.audio(heardHere) : []);
  root.append(wrap);

  /* ── Live replay (host): records the stage on this phone, see ui/replay-live.js ── */
  const recorder = isHost ? liveRecorder({
    root: wrap, hostUid, getRoom: () => room,
    // My microphone, every co-host who can be heard, and a battle opponent.
    getAudioTracks: () => [stage?.local?.audio, ...participants.filter(p => !p.isLocal && p.audio).map(p => p.audio.mediaStreamTrack), ...(battleCtl?.audioTracks?.() || []), ...linkAudio().map(a => a.mediaStreamTrack)].filter(Boolean),
    onChange: () => { if (room && !ended) paintHost(); },
  }) : null;

  let seenGift = new Set(), seenDf = new Set(), lastMsgs = [], chatSince = null;
  // The chat collection is per host and outlives a broadcast: only show this live's lines.
  const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : null);
  const ofThisLive = x => !!room && (chatSince == null || ms(x.createdAt) == null || ms(x.createdAt) >= chatSince);
  // What came in while I'm here: the rest is only shown. By the server's time, not by what the first look at the chat
  // held: older lines can turn up later (from this phone's memory first, or when a line above them is deleted).
  const cameIn = performance.now();
  const isNew = x => ofThisLive(x) && (ms(x.createdAt) == null || ms(x.createdAt) >= B.serverNow() - (performance.now() - cameIn) - 500);
  // Requests and invitations also outlive a broadcast: cb gets this live's, once it is known when it started.
  const sinceSubs = new Set();
  const thisLiveOnly = cb => { let all = null; const give = () => { if (all && room) cb(all.filter(ofThisLive)); }; sinceSubs.add(give); return list => { all = list; give(); }; };
  let lines = new Map(); // message id → its line on the screen
  /** fresh: names and badges may look different now, so every line is made again. */
  function paintChat(fresh = true) {
    const msgs = lastMsgs.filter(ofThisLive);
    // Lines that are there already stay as they are: a new message adds one, it doesn't redraw sixty.
    const keep = new Map();
    let at = chatEl.firstChild;
    for (const m of msgs.slice(-60)) {
      const line = (!fresh && lines.get(m.id)) || chatLine(m); keep.set(m.id, line);
      if (line === at) at = at.nextSibling; else chatEl.insertBefore(line, at);
    }
    while (at) { const next = at.nextSibling; at.remove(); at = next; }
    lines = keep;
    chatEl.scrollTop = chatEl.scrollHeight;
  }
  /* ── Room doc ── */
  let roomState = '', roomDrawn = 0;
  // Auto Flame (ui/auto-flame.js): the taps count like my own; one flame rises for them.
  const auto = mountAutoFlame({ hostUid, me, isHost, getRoom: () => room, struggling: () => stage?.health === 'bad' || !!stage?.strained, painted: () => { if (room) paintFlames(); }, tapped: n => { L.liveFlame(hostUid, n); paintFlames(); floatFlames(1); } });
  cleanups.push(() => auto.destroy());
  const stopRoom = L.watchRoom(hostUid, r => {
    const prev = room; room = r;
    if (out) return stillOut(r);
    if (!r || r.status !== 'live' || r.engine !== 'livekit' || (!isHost && L.isStale(r))) return showEnded(r);
    // The host is back after a reload: the live carries on (services/live.js AWAY_GRACE_MS).
    if (isHost && r.awayAt > 0 && !leavingPage && !clearingAway) { clearingAway = true; (L.markBack ? L.markBack(hostUid) : Promise.resolve()).finally(() => { clearingAway = false; }); }
    // Removed from this live, or blocked from it: nothing below runs for me.
    const gone = mod.room(r);
    if (gone) return showOut(gone);
    const since = ms(r.startedAt);
    if (!prev || since !== chatSince) { chatSince = since; L.flamesFor(hostUid, since); paintChat(); sinceSubs.forEach(give => give()); }
    paintHost();
    if (prev && lastFlames != null && r.flames > lastFlames) floatFlames(Math.min(r.autoFlame ? 2 : 8, r.flames - lastFlames - L.takeSentFlames(hostUid)));
    lastFlames = r.flames;
    auto.room();
    mount(viewersChip, raw(icon('eye', 12)), fmtNum(r.viewers));
    if (isHost) viewersChip.setAttribute('aria-label', `${fmtNum(r.viewers)} watching. See who`);
    mount(giftsChip, raw(icon('gift', 12)), fmtNum(r.giftCount || 0));
    giftsChip.classList.toggle('hidden', !giftingOpen() && !r.giftCount); // nothing to count while gifting is closed
    // Only a counter moved (every flame from everybody does that): nothing else on the screen changes, so the
    // cameras, buttons and menus aren't built again. Once in a while they are, whatever changed.
    const { flames, viewers, giftCount, heartbeatAt, updatedAt, ...rest } = r, state = JSON.stringify(rest);
    if (prev && state === roomState && Date.now() - roomDrawn < 30000) return recorder?.sync(r);
    roomState = state; roomDrawn = Date.now();
    const nextRole = isHost ? 'host' : r.seats[me] ? 'guest' : 'viewer';
    if (nextRole !== role) switchRole(nextRole, role);
    if (isHost && !toldT) toldT = setTimeout(tellMyLegends, 5000);
    if (role === 'guest') applyHostControls(r.seats[me]);
    wrap.dataset.liveMode = L.liveMode(r);
    if ((r.link?.uid || null) !== (linkCtl?.partner.uid || null)) syncLink(r.link);
    if ((r.battleId || null) !== (battleCtl?.id || null)) syncBattle(r.battleId, r.battleKind);
    syncLobby(r.battleLobby);
    settleLobby();
    guestPanel?.paint();
    if (isHost) settleBattles(battleInvites);
    stopBattleIfSideLeft();
    stage?.reconcile?.(); // seats changed → who may send video changed
    linkCtl?.sync(); battleCtl?.sync?.(); // … and how many of the other host's guests fit
    if (isHost) {
      // Co-hosting starts → offer the layouts (not when it starts with a battle: the battle
      // needs the room, and the layout button is there); back to a solo live → put them away.
      const n = Object.keys(r.seats).length + (r.link ? 1 : 0);
      if (!prevSeats && n && !(r.battleId && r.battleKind !== 'stage')) trayOpen = true;
      if (!n) { trayOpen = false; previewLayout = null; }
      prevSeats = n;
      L.separateSeats(hostUid, r);
      syncStageMax();
    }
    paintTray(); paintStage(); paintBar();
    recorder?.sync(r);
  });
  cleanups.push(stopRoom);
  // The screen stays on while the live does, for the host, the co-hosts and whoever watches.
  const letSleep = keepAwake();
  cleanups.push(letSleep);

  /* ── "X is live", to everyone who follows me ── a moment after the start, so nobody is called to a live
     that was ended at once. The Worker keeps who has heard it: a reload carries on where it was. */
  cleanups.push(() => { clearTimeout(toldT); toldT = -1; });
  function tellMyLegends() {
    import('../services/push.js').then(P => P.tellFollowers(() => toldT !== -1 && !ended && room?.status === 'live')).catch(e => console.warn('[live] telling followers', e.message));
  }
  /* ── Host heartbeat: rooms without one for 3 min are treated as ended ── */
  if (isHost) {
    L.heartbeat(hostUid);
    const hb = setInterval(() => L.heartbeat(hostUid), 45000);
    // The page closing or reloading doesn't end the live at once: it is marked away and waits a
    // little for the host to come back (services/live.js AWAY_GRACE_MS), so a refresh keeps the
    // live, its co-hosting link and a running battle. Leaving the room screen in the app (or End
    // live) still ends it.
    const onHide = () => { if (room?.status !== 'live') return; leavingPage = true; (L.markAway || L.endRoom)(hostUid); };
    const onShow = e => { if (e.persisted && leavingPage) { leavingPage = false; L.markBack?.(hostUid); } };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    cleanups.push(() => { clearInterval(hb); window.removeEventListener('pagehide', onHide); window.removeEventListener('pageshow', onShow); });
  } else {
    // A host who closed their page and didn't come back: the live ends for viewers once the wait is over.
    const staleT = setInterval(() => { if (room && !ended && L.isStale(room)) showEnded(room); }, 5000);
    cleanups.push(() => clearInterval(staleT));
  }

  /* ── Presence & viewer count ── */
  cleanups.push(L.joinPresence(hostUid)); // also runs when I'm removed: I'm not counted as watching any more
  let countT;
  cleanups.push(L.watchPresence(hostUid, list => {
    presence = list; auto.presence(list);
    if (isHost) { clearTimeout(countT); countT = setTimeout(() => L.publishViewerCount(hostUid, Math.max(0, list.filter(p => p.uid !== me).length)), 1500); }
  }));

  /* ── Phone health ── a phone that can't keep up is told, and so is the host (services/phone-health.js) */
  let struggling = {}, netTold = 0;
  cleanups.push(reportHealth(hostUid, me, {
    read: () => (stage?.active && room && !ended ? { ...stage.load(), role } : null),
    warn: ({ charging }) => {
      const unplug = charging === false ? '' : charging ? 'Unplug it, or ' : 'Unplug it if it\'s charging, or ';
      const rest = role === 'guest' ? 'take a break from the stage.' : role === 'host' ? 'take a break if it feels hot.' : 'stop watching for a while if it feels hot.';
      const s = unplug + rest;
      toast(`Your phone is working hard. ${s[0].toUpperCase()}${s.slice(1)}`, { ms: 12000,
        action: role === 'guest' ? { label: 'Leave stage', onClick: () => L.leaveSeat(hostUid).catch(e => toast(errMsg(e), { type: 'error' })) } : null });
    },
  }));
  if (isHost) cleanups.push(watchHealth(hostUid, all => {
    const now = Object.fromEntries(Object.entries(all).filter(([u, v]) => v?.s === 'bad' && room?.seats[u]).map(([u]) => [u, true]));
    for (const u of Object.keys(now)) if (!struggling[u]) toast(`${room.seats[u].name}'s phone is working hard. Give them a break from the stage?`, { ms: 9000 });
    struggling = now; // (the guests sheet looks every second)
  }));

  /* ── Chat ── */
  const reader = mountReadAloud({ me, onStage: () => role !== 'viewer' });
  cleanups.push(() => reader.destroy());
  cleanups.push(L.watchChat(hostUid, msgs => {
    lastMsgs = msgs; paintChat(false); mod.chat(msgs, isNew); reader.chat(msgs, isNew);
    msgs.filter(m => m.type === 'gift').forEach(m => {
      if (seenGift.has(m.id)) return; seenGift.add(m.id);
      if (!isNew(m)) return;
      if (m.userId !== me) playGiftFx(m.giftId, m.name, { username: m.username, test: !!m.test });
      // A gift to a battling host pops on their box too, in both lives (shown, never scored).
      battleCtl?.giftEvent?.(m);
    });
    // Daily Flames landing in this live (the sender sees their own celebration in the panel).
    let freshDf = false;
    msgs.filter(m => m.type === 'dailyFlame').forEach(m => {
      if (seenDf.has(m.id)) return; seenDf.add(m.id);
      if (!isNew(m)) return;
      freshDf = true;
      if (m.userId === me) return;
      flameArrival(wrap, m, dfCfg);
      if (m.level > m.fromLevel) levelUpBanner(wrap, m);
    });
    if (isHost && freshDf) refreshDfCount();
  }));
  function chatLine(m) {
    if (m.type === 'system') return h('div.chat-line.system', m.text);
    // A TEST gift (free, moved no coins) shows a TEST tag in place of a coin amount.
    if (m.type === 'gift') return h(`div.chat-line.gift${m.test ? '.test' : ''}`, { 'data-gift-line': m.giftId || '' }, mod.badge(m.userId), h('b', m.name),
      m.username ? h('span.chat-at', `@${m.username}`) : null, `sent ${m.giftName || 'a gift'} `,
      m.test ? h('span.test-pill', 'TEST') : h('span.coin', `${m.coins || ''}`));
    if (m.type === 'dailyFlame') { const line = dfChatLine(m, dfCfg, () => chatUserMenu(m)), badge = mod.badge(m.userId); if (badge) line.prepend(badge); return line; }
    // A Daily Flame level (checked by the rules) unlocks a chat badge and name colours with this host.
    const perks = m.dfLevel ? DF.perksFor(m.dfLevel, dfCfg) : null;
    return h('div.chat-line', { 'data-chat': m.id }, mod.badge(m.userId), perks?.chatBadge ? levelChip(m.dfLevel) : null,
      styleName(h('b', { onclick: () => chatUserMenu(m) }, m.name), perks?.nameColor), m.text);
  }

  /* ── THE DAILY FLAME ── viewers and co-hosts send the host one free Daily Flame a day;
     the host sees their community. Not a battle: nothing here touches scores or gifts. */
  const dfBtn = isHost ? null : dailyFlameButton({ onOpen: openDf });
  const paintDf = () => dfBtn?.update({ member: dfMember, cfg: dfCfg, today: DFS.today(), enabled: dfCfg.enabled && !dfError });
  paintDf();
  DFS.loadConfig().then(c => { dfCfg = c; paintDf(); paintBar(); paintChat(); });
  if (!isHost) {
    cleanups.push(DFS.watchMember(hostUid, me, (m, err) => { dfMember = m; dfError = err || null; paintDf(); }));
    const dfTick = setInterval(paintDf, 30000); // flips to "ready" at the 00:00 UTC reset
    cleanups.push(() => clearInterval(dfTick));
  } else refreshDfCount();
  function openDf() {
    dfSheet?.close();
    dfSheet = openDailyFlamePanel({
      creator: { uid: hostUid, name: room?.hostName || 'this creator', username: room?.hostUsername || '', avatar: room?.hostAvatar || '' },
      getState: () => ({ live: !!room && room.status === 'live' && !ended, muted: !!room && chatMutedUntil(room, me) > 0 }),
    });
  }
  async function refreshDfCount() {
    try { dfToday = await DFS.todayCount(me); paintBar(); } catch (e) { console.warn('[daily-flame] count', e.code || e.message); }
  }

  /* ── Host: co-host invites/requests ── */
  if (isHost) {
    cleanups.push(L.watchInvites(hostUid, thisLiveOnly(list => {
      invites = list;
      seatAccepted();
      paintBar();
    })));
    cleanups.push(B.watchBattleInvites(me, list => {
      battleInvites = list;
      incomingBattles = list.filter(b => (HB.isHostBattle(b) ? HB.isOpen(b) && ['pending', 'accepted'].includes(HB.answerOf(b, me)) : b.status === 'invited' && b.b === me));
      settleBattles(list);
      battleCtl?.setInvites?.(list);
      paintBattleInvite();
    }));
    cleanups.push(L.watchLinkInvites(me, list => { linkInvites = list; paintBattleInvite(); }));
  } else {
    cleanups.push((give => L.watchMyInvite(hostUid, me, inv => give(inv ? [inv] : [])))(thisLiveOnly(([inv]) => { myInvite = inv || null; paintInviteBanner(); paintBar(); })));
  }

  /* ── Role switching (viewer ↔ guest) and the video connection ── */
  async function switchRole(next, prev) {
    role = wrap.dataset.myRole = next; hostOff = {}; // on the page too: a tapped notification must not end this (core/push-open.js)
    if (prev === 'guest' && next === 'viewer') toast('You left the stage.');
    if (next === 'guest') toast('You\'re on stage!', { type: 'success' });
    await connect(next !== 'viewer');
  }
  /* Host: nine boxes while my camera goes through Cloudflare, else six (shared/live-video.js). Whoever is on
     stage already stays, also when Cloudflare is lost. */
  let maxSent = 0;
  function syncStageMax() {
    if (!isHost || !room || ended || !stage?.active || !stage.publishing) return;
    const n = stage.sending ? CLOUD_STAGE : STAGE;
    if (n === room.stageMax || n === maxSent) return;
    maxSent = n;
    L.setStageMax(hostUid, n).catch(e => console.warn('[live] boxes', e.code || e.message)).finally(() => { maxSent = 0; });
  }
  async function connect(publish) {
    if (ended) return;
    if (connecting) { connect.pending = publish; return; }
    connecting = true; videoNote = 'Connecting…'; paintStage();
    try {
      stage?.disconnect();
      const st = stage = new LiveStage({
        onUpdate: p => { if (stage === st) { participants = p; syncStageMax(); paintStage(); } },
        onState: s => {
          if (stage !== st) return;
          if (s === 'audio-blocked') showAudioUnlock();
          if (s === 'net-bad' && Date.now() - netTold > 5 * 60000) { netTold = Date.now(); toast('Your internet is slow. Your video is lighter now, so your sound stays clear.', { ms: 8000 }); }
          if (s === 'connected') videoNote = '';
          if (s === 'full') videoNote = `This live is full — video is limited to ${st.limit || MAX_VIDEO_VIEWERS} viewers. You can still chat.`;
          paintStage();
        },
        // Only the host and seated co-hosts may send video; a force-muted co-host isn't heard,
        // and one whose camera the host turned off isn't seen.
        policy: {
          isPublisher: uid => uid === hostUid || !!room?.seats?.[uid],
          startedAt: () => room?.startedAt,
          isMuted: uid => !!room?.seats?.[uid]?.forceMuted,
          isCamOff: uid => !!room?.seats?.[uid]?.forceCamOff,
          // Someone the moderators removed or blocked gets no video from this phone.
          isRefused: (uid, session) => mod.isRefused(uid, session),
        },
      });
      await stage.connect(L.roomNameFor(hostUid), { publish });
      if (ended) { st.disconnect(); connecting = false; return; } // over, or I was removed, while it connected
      videoNote = '';
    } catch (e) {
      console.warn('[live] connect failed', e);
      videoNote = e instanceof LiveUnavailableError ? e.message : errMsg(e);
      if (publish && !(e instanceof LiveUnavailableError)) toast(errMsg(e), { type: 'error' });
    }
    connecting = false;
    if (connect.pending !== undefined) { const p = connect.pending; connect.pending = undefined; if (p !== stage?.publishing) return connect(p); }
    paintStage(); paintBar();
  }

  /* What the host switched off on my seat: my microphone (forceMuted), my camera (forceCamOff).
     This phone follows at once. Allowed again, it stays off until I turn it on: nobody else can
     switch on my camera or my microphone. */
  let hostOff = {};
  function applyHostControls(seat) {
    const now = { mic: !!seat?.forceMuted, cam: !!seat?.forceCamOff };
    if (now.mic && stage?.micOn) stage.setMic(false);
    if (now.cam && stage?.camOn) stage.setCam(false);
    if (now.mic !== !!hostOff.mic) toast(now.mic ? 'The host muted your microphone.' : 'You can turn your microphone on again.', { ms: 4500 });
    if (now.cam !== !!hostOff.cam) toast(now.cam ? 'The host turned off your camera.' : 'You can turn your camera on again.', { ms: 4500 });
    hostOff = now;
  }

  /* ── Stage rendering: 1–9 cameras, placed by ui/stage-layout.js ── */
  // Keyed by the Track object, not its sid: publication sids survive a reconnect
  // (viewer ↔ guest), but the old Track objects are dead after it.
  let videoEls = new WeakMap();
  const audioEls = new Map(); // Track → <audio>
  function attachVideo(container, track, mirror) {
    let v = videoEls.get(track);
    if (!v) {
      v = track.attach(); v.muted = true; v.playsInline = true; videoEls.set(track, v);
      // How a picture fills its box depends on the camera's shape: lay out again once it is known / changes.
      v.addEventListener('loadedmetadata', relayout); v.addEventListener('resize', relayout);
    }
    container.classList.toggle('mirror', !!mirror);
    container.prepend(v);
    keepBackdrop(container, v); // its blurred copy, if it has one, moves with it
    if (v.paused) v.play().catch(() => {}); // moving a <video> in the DOM can pause it
  }
  function syncAudio() {
    const live = new Set([...participants.map(p => p.audio), ...linkAudio()].filter(Boolean));
    for (const t of live) if (!audioEls.has(t)) { const a = t.attach(); a.hidden = true; document.body.appendChild(a); audioEls.set(t, a); }
    for (const [t, a] of audioEls) if (!live.has(t)) { try { t.detach(a); } catch {} a.remove(); audioEls.delete(t); }
  }
  /* Who is talking: their camera's microphone badge lights up (ui/speaking.js). Only the badges
     change, so a moment of talk never rebuilds the stage. */
  const meter = speakingMeter(talking => {
    for (const t of stageEl.querySelectorAll('.tile-live[data-seat]')) {
      const on = talking.has(t.dataset.seat);
      t.classList.toggle('speaking', on);
      t.querySelector('.tl-mic:not(.off)')?.classList.toggle('talking', on);
    }
  });
  cleanups.push(() => meter.destroy());
  function syncMeter(pmap) {
    const tracks = new Map();
    for (const [uid, p] of pmap) {
      const t = p.isLocal ? stage?.local?.audio : p.audio?.mediaStreamTrack;
      if (t && p.micOn) tracks.set(uid, t);
    }
    meter.sync(tracks);
  }
  function paintStage() {
    if (!room || ended) return;
    // Remote audio tracks must be attached to play (also while a battle runs on the stage).
    syncAudio();
    restCamera(); // (also for a guest who comes up in the middle of a battle)
    const seats = Object.entries(room.seats).map(([uid, s]) => ({ uid, ...s })).sort((a, b) => a.slot - b.slot);
    const everyone = [...[{ uid: hostUid, name: room.hostName, avatar: room.hostAvatar, host: true }, ...seats].slice(0, CLOUD_STAGE), ...linkedPeople(), ...theirGuests()];
    // Battles use this same stage: they only re-order and decorate the boxes, nobody's connection
    // changes. A stage battle shows its teams side by side; a duel with another live shows this
    // live's host and the other live's host side by side. People on stage who aren't battling sit
    // on the bench, small, below them.
    const sb = battleCtl?.kind === 'stage' && battleCtl.active ? battleCtl : null;
    const duel = duelOn() && battleCtl.opponent ? battleCtl : null, hb = hostsOn();
    // The host's layout (or their preview of one) when no battle is running; a battle keeps its
    // own arrangement and the layout comes back when it ends. Changing it only moves boxes.
    const lay = currentLayout();
    // A Host vs Guests battle: the layout the host picked for it (room.guestLayout, GUEST_LAYOUTS),
    // if it fits the competitors still in it.
    const gl = sb?.guests ? guestLayoutKey(room.guestLayout, !!sb.battle?.hostPlays, GB.stillIn(sb.battle).length || null) : null;
    const gs = gl ? guestSpec(gl) : null;
    let people = everyone, bench = [], team = null, duelLayout = null, hostBox = false, sides = null;
    if (hb) {
      people = hb.people();
      bench = !hostsOnly() ? everyone.slice(1).filter(p => !people.some(x => x.uid === p.uid)) : [];
    } else if (duel) {
      // This live's host and the other live's host, in the battle layout the host picked
      // (room.battleLayout, ui/stage-layout.js BATTLE_LAYOUTS); the guests of both on the bench,
      // each side under its own host.
      people = [everyone[0], { ...duel.opponent, host: true, opponent: true }];
      bench = everyone.slice(1).filter(p => p.uid !== duel.opponent.uid);
      sides = bench.filter(p => !p.theirs).length;
      duelLayout = { layout: battleLayoutKey(room.battleLayout), lead: duel.lead ?? null };
    } else if (sb) {
      ({ main: people, bench, team } = sb.arrange(everyone, { layout: gl, spot: gs?.spot && room.guestSpot?.battle === sb.id ? room.guestSpot.uid : null }));
      // Host vs Guests, the host only hosting: their box goes where the layout puts it (in the
      // row, over the competitors, above them) or isn't shown (they're still heard); else the bench.
      const hp = gs && gs.host !== 'bench' && !sb.battle?.hostPlays ? bench.find(p => p.uid === hostUid) : null;
      if (hp) {
        bench = bench.filter(p => p !== hp);
        if (gs.host === 'row') people = [hp, ...people];
        else if (gs.host !== 'none') people = [...people, hp];
        hostBox = gs.host !== 'none';
      }
    }
    else if (lay.key === 'spotlight') { const spot = everyone.find(p => p.uid === lay.spot) || everyone[0]; people = [spot, ...everyone.filter(p => p !== spot)]; }
    const ordered = [...people, ...bench];
    stageEl.className = `stage n${ordered.length}${ordered.length > 1 ? ' fit' : ''}${sb || duel || hb ? ' battling' : ''}${duel ? ' dueling' : ''}`;
    const pmap = new Map(participants.map(p => [p.identity, p]));
    const lp = linkCtl?.mutual ? linkCtl.participant() : null;
    if (lp) pmap.set(lp.identity, lp);
    const op = duel?.participant();
    if (op) pmap.set(op.identity, op);
    for (const p of hb ? hb.parts() : duel ? duel.parts() : linkCtl?.mutual ? linkCtl.parts() : []) if (!p.isLocal && !pmap.has(p.identity)) pmap.set(p.identity, p);
    syncMeter(pmap);
    stage?.setBoxes(role === 'guest' && (duel || hb || linkCtl?.mutual) ? ordered.length : 0); // a guest's box is a small one
    const tiles = ordered.map(person => cameraBox(person, pmap.get(person.uid), { sb, duel, hb, big: ordered.length <= 2 }));
    // The host's own box in a Host vs Guests layout: on the stage, not the bench.
    if (hostBox) tiles.find(t => t.dataset.seat === hostUid)?.classList.replace('sb-bench', 'gb-host-box');
    mount(stageEl, ...tiles);
    // Full-screen split, Champion vs Challenger: VS between the two (placed by layoutStage).
    const vs = gs?.vs && people.length === 2 ? h('div.gb-vs', { 'data-vs': '1', 'data-rec': '', 'data-rec-fill': '#1d3f8f', hidden: true }, 'VS') : null;
    if (vs) stageEl.appendChild(vs);
    // Featured / Champion: the tray's names follow who is in the big or crowned box now.
    if (gs?.spot && !layoutTray.hidden) paintTray();
    stageEl.dataset.layout = sb || hb ? 'battle' : duel ? 'duel' : lay.key;
    if (duelLayout) stageEl.dataset.battleLayout = duelLayout.layout; else delete stageEl.dataset.battleLayout;
    if (gl) stageEl.dataset.guestLayout = gl; else delete stageEl.dataset.guestLayout;
    // (Host in the middle / Host above draw the host's box last: without it, the competitors' row.)
    const gp = gl ? guestPlan(gl) : null;
    lastLayout = { tiles: tiles.slice(0, people.length), bench: tiles.slice(people.length), sides, team, duel: duelLayout, vs,
      layout: gp ? (!hostBox && /^guest-/.test(gp) ? 'side' : gp) : hb ? 'grid' : sb || duel ? 'auto' : lay.key };
    relayout();
    if (videoNote && !participants.length && !people.length) {
      stageEl.appendChild(h('div', { style: { position: 'absolute', left: '12px', right: '12px', top: '45%', display: 'flex', justifyContent: 'center', pointerEvents: 'none' } },
        h('div.notice.info', { 'data-video-note': '1' }, videoNote)));
    }
  }

  /* One camera box: the picture (or the person's photo while their camera is off); who they are
     (photo, name, HOST / CO-HOST); their microphone (on, lit while they talk, off or muted by the
     host), camera and connection; and the host's buttons. All of it sits in the corners, small,
     off faces. data-rec: what the host's live replay recording draws (media/stage-recorder.js). */
  function cameraBox(person, p, { sb, duel, hb, big }) {
    const talking = meter.talking.has(person.uid);
    const seat = person.seat || room.seats[person.uid]; // a co-host's: what their host switched off
    const role = person.opponent ? 'opponent' : person.host ? 'host' : person.linked ? 'linked' : 'cohost';
    const tile = h(`div.tile-live${talking ? '.speaking' : ''}`, { 'data-seat': person.uid, 'data-slot': String(person.host ? 0 : person.slot), 'data-role': role, 'data-rec': 'bg', 'data-rec-fill': '#000' });
    if (p?.video) attachVideo(tile, p.video, p.isLocal);
    else {
      const av = avatar({ displayName: person.name, avatar: person.avatar }, big ? 'xl' : 'lg', { ring: true });
      Object.assign((av.querySelector('.av') || av).dataset, { rec: '', recFill: '#1a3a6e' });
      const note = p ? (p.camOn ? 'Loading video…' : seat?.forceCamOff && p.isLocal ? 'Turned off by the host' : 'Camera off')
        : person.uid === hostUid && room.awayAt > 0 && !isHost ? 'Reconnecting…'
        : videoNote && person.uid === hostUid ? videoNote
        : person.opponent ? (hb ? hb.noteOf(person.uid) : duel?.note) || 'Connecting…'
        : person.linked ? linkCtl?.note || 'Connecting…'
        : person.host ? 'Connecting…' : 'Joining stage…';
      tile.appendChild(h('div.tl-ph', h('div.col.gap-sm', { style: { alignItems: 'center' } }, av, h('span.tiny.muted', { 'data-rec': '' }, note))));
    }
    // Who they are on this live (a battle shows its team or side here instead).
    if (role === 'host') tile.append(h('span.tl-tag.tl-tag-host', { 'data-role-tag': 'host', 'data-rec': '', 'data-rec-fill': '#ffc861' }, raw(icon('crown', 10)), 'HOST'));
    else if (role === 'linked') tile.append(h('span.tl-tag.tl-slot.tl-linked', { 'data-role-tag': 'linked', 'data-rec': '', 'data-rec-fill': '#c74a9a' }, 'CO-HOST LIVE'));
    else if (role === 'cohost') tile.append(h('span.tl-tag', { 'data-role-tag': 'cohost', title: person.theirs ? 'On the other live' : null, 'data-rec': '', 'data-rec-fill': 'rgba(0,0,0,.5)' }, 'CO-HOST'));
    // Microphone (on / lit while talking / off / muted by the host), camera, connection.
    const forced = !!seat?.forceMuted;
    const mic = !p ? null : p.micOn
      ? h(`span.tl-mic${talking ? '.talking' : ''}`, { 'data-mic-state': 'on', title: 'Microphone on' }, raw(icon('mic', 12)))
      : h('span.tl-mic.off', { 'data-mic-state': forced ? 'muted' : 'off', title: forced ? 'Muted by the host' : 'Microphone off' }, raw(icon('micOff', 12)));
    const cam = p && !p.camOn ? h('span.tl-cam.off', { 'data-cam-state': seat?.forceCamOff ? 'blocked' : 'off', title: seat?.forceCamOff ? 'Camera turned off by the host' : 'Camera off' }, raw(icon('camOff', 12))) : null;
    const q = !p ? 'wait' : p.quality === 'good' ? 'good' : p.quality === 'poor' || p.quality === 'lost' ? p.quality : 'wait';
    const net = h(`i.q-dot.${q}`, { 'data-net': q, title: { good: 'Connected', poor: 'Weak connection', lost: 'Connection lost', wait: 'Connecting…' }[q] });
    const photo = avatar({ displayName: person.name, avatar: person.avatar }, 'xs');
    Object.assign((photo.querySelector?.('.av') || photo).dataset, { rec: '', recFill: '#1a3a6e' });
    // Tapping the name: their card, to follow them. Not while a battle runs: there every tap on a camera counts for that person.
    const open = () => legendSheet(person), tap = person.uid !== me && !(battleCtl?.active && battleCtl.phase === 'live');
    tile.append(h('div.tl-name', { 'data-rec': 'box', 'data-rec-fill': 'rgba(0,0,0,.5)', ...(tap ? { role: 'button', tabindex: 0, 'aria-label': `${person.name}: follow or see their Legend File`, 'data-box-name': person.uid, onclick: open,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } } : {}) }, photo,
      person.host ? h('span.tl-host', { title: person.opponent ? 'Host of the other live' : 'Host' }, raw(icon('crown', 12))) : null,
      h('span.truncate.tl-nm', { 'data-rec': '' }, person.name), person.uid === me ? h('span.tl-you', 'you') : null, mic, cam, net));
    if (isHost && person.linked && !duel && !hb) tile.appendChild(h('div.tl-link-actions',
      h('button.chip', { 'data-link-battle': person.uid, onclick: () => battleLinked() }, raw(icon('battle', 14)), 'Battle'),
      h('button.chip', { 'data-link-end': person.uid, onclick: () => endLinkAsk() }, 'End')));
    else if (person.theirs) { /* their own host manages them */ }
    else if (isHost && !person.host && !person.linked) tile.appendChild(h('button.tl-manage', { 'aria-label': `Manage ${person.name}`, 'data-manage': person.uid, onclick: () => manageGuest(person) }, raw(icon('more', 16))));
    // A moderator who may take guests off the stage; not on the cameras of a battle, where viewers tap (the dashboard has it there).
    else if (!isHost && !person.host && !person.linked && person.uid !== me && !battleCtl?.active && mod.can('unseat') && !mod.M.roleOf(person.uid)) tile.appendChild(h('button.tl-manage', { 'aria-label': `Moderate ${person.name}`, 'data-manage': person.uid, onclick: () => mod.person(person) }, raw(icon('more', 16))));
    sb?.decorate(tile, person);
    duel?.decorate(tile, person);
    hb?.decorate(tile, person);
    return tile;
  }

  /* Lays the cameras out in the area nothing covers (stage-layout.js), then puts the chat and the
     buttons around them: below the stage on an upright screen, beside it on a wide one. */
  let lastLayout = null, layoutRaf = 0, places = []; // places: where each camera was put last, on the stage
  const framingNow = () => ({ ...(room?.framing || {}), ...framingLocal });
  function relayout() {
    cancelAnimationFrame(layoutRaf);
    layoutRaf = requestAnimationFrame(() => {
      if (ended) return;
      const R = wrap.getBoundingClientRect();
      // The score bars sit just below the header, wherever it ends (its badges and the phone's safe area set its height).
      wrap.style.setProperty('--head-b', `${Math.round(topBar.getBoundingClientRect().bottom - R.top)}px`);
      places = [];
      const fit = !!lastLayout && stageEl.classList.contains('fit') && R.width > 0 && R.height > 0;
      const wide = R.width > R.height * 1.1;
      // A live with one camera keeps its full-screen picture and its button column.
      wrap.classList.toggle('room-wide', fit && wide); wrap.classList.toggle('room-tall', fit && !wide);
      if (!fit) {
        for (const k of ['--chat-max', '--chat-w', '--chat-bottom', '--chat-room', '--below-top', '--below-h', '--tools-h', '--bar-h', '--dock-h', '--panel-l']) wrap.style.removeProperty(k);
        wrap.style.setProperty('--tray-h', '0px'); wrap.classList.remove('room-below-ok');
        // Battle results still open (the last guest has left): beside the button column.
        wrap.style.setProperty('--panel-r', `${tools.childElementCount ? Math.round(R.right - tools.getBoundingClientRect().left) + 8 : 12}px`);
        return mod.place(); // the pinned message goes where the chat went
      }
      // Upright screens: the buttons are a row just above the bottom bar, off the cameras. A short
      // row (a viewer's button, a moderator's two) sits beside the chat; a longer one has its own line.
      const barH = Math.round(R.bottom - bar.getBoundingClientRect().top);
      wrap.style.setProperty('--bar-h', `${barH}px`);
      const toolsOn = tools.childElementCount > 0, T = tools.getBoundingClientRect();
      const toolsH = !wide && toolsOn ? Math.round(T.height) + 6 : 0, beside = !wide && toolsOn && T.width <= Math.max(R.width * 0.3, 110);
      wrap.style.setProperty('--tools-h', `${toolsH}px`);
      const trayOn = !layoutTray.hidden, trayH = trayOn ? Math.round(layoutTray.getBoundingClientRect().height) + 6 : 0;
      wrap.style.setProperty('--tray-h', `${trayH}px`);
      const dockOn = !lobbyDock.hidden && lobbyDock.childElementCount > 0, dockH = dockOn ? Math.round(lobbyDock.getBoundingClientRect().height) + 6 : 0;
      wrap.style.setProperty('--dock-h', `${dockH}px`);
      const chatBottom = barH + (beside || wide ? 0 : toolsH) + (wide ? 0 : trayH + dockH) + 6;
      wrap.style.setProperty('--chat-bottom', `${chatBottom}px`);
      wrap.style.setProperty('--chat-room', beside ? `${Math.round(T.width) + 30}px` : '20px');
      const sbHud = battleCtl?.kind === 'stage' && battleCtl.active ? battleCtl.hud : null;
      const duelHud = ['duel', 'hosts'].includes(battleCtl?.kind) && battleCtl.active ? battleCtl.hud : null;
      const L = layoutStage(stageEl, lastLayout.tiles, {
        bench: lastLayout.bench, sides: lastLayout.sides, team: lastLayout.team, duel: lastLayout.duel, layout: lastLayout.layout, framing: framingNow(), vs: lastLayout.vs,
        reserve: { top: [topBar, sbHud, duelHud], bottom: [bar, !wide && toolsOn ? tools : null, trayOn ? layoutTray : null, dockOn ? lobbyDock : null], right: [tools], chat: true },
      });
      places = [...lastLayout.tiles, ...lastLayout.bench].map(t => ({ uid: t.dataset.seat, x: parseFloat(t.style.left), y: parseFloat(t.style.top), w: parseFloat(t.style.width), h: parseFloat(t.style.height) }));
      if (!L) return mod.place();
      // The picker's drawings are made for this screen's real free area (while there is one: on a small
      // phone lying down the open picker and a long score bar can take all of it).
      const k = `${Math.round(L.box.w)}x${Math.round(L.box.h)}:${L.aspect}`;
      if (lastBox?.k !== k && L.box.w > 60 && L.box.h > 60) { lastBox = { k, box: L.box, aspect: L.aspect }; if (trayOn) { trayKey = ''; paintTray(); } }
      // Upright: the chat fills the space between the stage and the buttons. Wide: its own column.
      wrap.style.setProperty('--chat-max', wide ? '62%' : `${Math.max(56, Math.round(R.height - chatBottom - L.freeTop - 8))}px`);
      if (L.chatW) wrap.style.setProperty('--chat-w', `${L.chatW}px`); else wrap.style.removeProperty('--chat-w');
      // Battle results go in the space below the cameras when it is big enough, so everyone stays
      // in view while the host chooses; otherwise they sit centred.
      wrap.style.setProperty('--panel-l', `${wide ? L.left : 12}px`); wrap.style.setProperty('--panel-r', `${wide ? L.right : 12}px`);
      wrap.style.setProperty('--below-top', `${L.freeTop}px`); wrap.style.setProperty('--below-h', `${L.free}px`);
      wrap.classList.toggle('room-below-ok', L.free >= 250);
      mod.place();
    });
  }
  const ro = new ResizeObserver(relayout);
  ro.observe(wrap); ro.observe(topBar); // the header's height sets where the score bars and the stage start
  cleanups.push(() => { ro.disconnect(); cancelAnimationFrame(layoutRaf); });

  /* ── Header ── */
  function paintHost() {
    mount(hostChip, avatar({ displayName: room.hostName, avatar: room.hostAvatar }, 'sm', { live: true }),
      h('div', { style: { minWidth: 0, cursor: 'pointer' }, onclick: () => isHost || navigate(`/legend/${hostUid}`) },
        h('div.hc-name.truncate', room.hostName), h('div.hc-sub.truncate', room.title)),
      !isHost ? followButton(hostUid, { size: 'xs' }) : null);
    const rec = isHost ? (recorder?.recording ? (recorder.session.state === 'paused' ? 'paused' : 'on') : null) : room.recording?.state || null;
    mount(topRight, recBadge(rec), h('span.pill.pill-live', 'LIVE', liveTime), flamesChip);
    if (isHost) paintLiveTime();
    paintFlames();
  }
  function paintFlames() {
    const n = room.flames + L.flamesWaiting(hostUid); // my own taps count at once
    mount(flamesChip, raw(icon('flame', 12)), fmtNum(n), auto.on ? h('i.auto-on', { 'data-auto-on': '', title: 'Auto Flame is on' }) : null);
    flamesChip.setAttribute('aria-label', `${fmtNum(n)} ${n === 1 ? 'flame' : 'flames'}`);
  }

  /* ── Bottom bar per role ── */
  const chatInput = h('input.input', { placeholder: 'Say something…', maxlength: 200, 'aria-label': 'Chat message', id: 'liveChatInput' });
  const chatForm = h('form.grow', { onsubmit: async e => {
    e.preventDefault(); const t = chatInput.value; if (!t.trim()) return; chatInput.value = '';
    try { await L.sendChat(hostUid, t, { dfLevel: dfMember?.level }); } catch (x) { chatInput.value = t; toast(x.code === 'permission-denied' ? 'You\'ve been muted in this chat.' : errMsg(x), { type: 'error' }); }
  } }, chatInput);

  /* ── Moderators (ui/live-mod.js) ── */
  const mod = liveModeration({
    hostUid, me, wrap, chatEl, input: chatInput,
    getPresence: () => presence,
    sessionOf: uid => stage?.peers.get(uid)?.session,
    watchRequests: cb => L.watchInvites(hostUid, thisLiveOnly(cb)),
    setBadges: mods => L.setModBadges(hostUid, mods),
    // The host can still mute and delete in their own live while the server can't be reached.
    direct: { mute: (uid, minutes) => L.muteInChat(hostUid, uid, minutes), unmute: uid => L.unmuteInChat(hostUid, uid), deleteMessage: id => L.deleteChat(hostUid, id) },
    extras: personExtras,
    onChange: what => {
      if (what === 'notice') { if (out) { out.reason = mod.reason(); paintOut(); } return; }
      if (!room || ended) return;
      if (what === 'badges' || what === 'team') paintChat();
      if (what === 'badges') return;
      if (what === 'team' && !isHost) paintStage(); // a moderator's buttons on the cameras
      paintBar();
    },
  });
  /** A new tab for people on camera: leaving this screen ends their part. */
  const openLegendFile = uid => (role === 'viewer' ? navigate(`/legend/${uid}`) : window.open(`#/legend/${uid}`, '_blank'));
  /** Somebody in this live, from their name on a camera, in the chat or in the list of who is watching: follow them, their Legend File, report. */
  function legendSheet(p, { report = hostUid } = {}) {
    if (p.uid === me) return;
    const go = fn => () => { sheet.close(); fn(); };
    const sheet = openSheet({ title: p.name, content: h('div', { 'data-legend-sheet': p.uid },
      h('div.row.gap', avatar({ displayName: p.name, avatar: p.avatar }, 'lg'),
        h('div.grow', { style: { minWidth: 0 } }, h('b.truncate', { style: { display: 'block' } }, p.name), h('div.small.muted', p.uid === hostUid ? 'The host' : room?.seats[p.uid] ? 'On stage' : p.opponent || p.linked || p.theirs ? 'On the other live' : 'In this live')),
        followButton(p.uid, { size: 'sm' })),
      h('div.row.gap', { style: { marginTop: '16px', flexWrap: 'wrap' } },
        h('button.btn.btn-sm', { 'data-legend-file': p.uid, onclick: go(() => openLegendFile(p.uid)) }, raw(icon('legend', 16)), 'View Legend File'),
        mod.active() && p.uid !== hostUid && !p.opponent && !p.linked && !p.theirs ? h('button.btn.btn-sm', { 'data-legend-moderate': p.uid, onclick: go(() => mod.person({ uid: p.uid, name: p.name, avatar: p.avatar })) }, raw(icon('shield', 16)), 'Moderate') : null,
        h('button.btn.btn-sm', { onclick: go(() => reportSheet({ type: 'live', targetId: report, targetUid: p.uid, title: `Report ${p.name}` })) }, raw(icon('flag', 16)), 'Report'))) });
  }
  /** The host: who is watching now. It follows people as they come and go. */
  function viewersSheet() {
    const body = h('div', { 'data-viewers-sheet': '1' });
    let sig = null;
    const paint = () => {
      const all = presence.filter(p => p.uid !== me).sort((a, b) => (b.at || 0) - (a.at || 0)), next = JSON.stringify(all.map(p => [p.uid, p.name, p.avatar, !!room?.seats[p.uid]]));
      if (next === sig) return;
      sig = next;
      mount(body, h('div.label', `Watching now · ${all.length}`),
        all.length ? h('div.list', all.map(p => h('div.list-item', { 'data-watching': p.uid, onclick: () => legendSheet(p) }, avatar({ displayName: p.name, avatar: p.avatar }, 'sm'),
          h('div.meta', h('div.name', p.name || 'Legend', mod.badge(p.uid)), room?.seats[p.uid] ? h('div.sub', 'On stage') : null), followButton(p.uid, { size: 'xs' })))) : h('p.muted.small', 'Nobody is watching yet.'));
    };
    paint();
    const iv = setInterval(paint, 1000);
    openSheet({ title: 'Who is watching', cls: 'sheet-tall', content: body, onClose: () => clearInterval(iv) });
  }
  /** More on a person's sheet, for the host and the moderators. */
  function personExtras(p, m) {
    const seat = room?.seats[p.uid];
    return [
      p.uid !== me && { key: 'profile', label: 'View Legend File', icon: 'legend', onClick: () => openLegendFile(p.uid) },
      isHost && p.uid !== me && !seat && room && !room.removed[p.uid]?.block && { key: 'invite', label: 'Invite on stage', icon: 'userPlus', onClick: () => L.inviteToSeat(hostUid, { uid: p.uid, name: p.name, avatar: p.avatar }, room).then(() => toast('Invited.')).catch(e => toast(errMsg(e), { type: 'error' })) },
      isHost && seat && { key: 'seat', label: 'Camera and microphone', icon: 'cam', onClick: () => (stillSeated(p) ? manageGuest({ uid: p.uid, ...room.seats[p.uid] }) : null) },
      p.uid !== me && { key: 'flag', label: 'Report to LEGENDS', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'live', targetId: m ? `${hostUid}/${m.id}` : hostUid, targetUid: p.uid, title: `Report ${p.name}` }) },
    ].filter(Boolean);
  }

  function paintBar() {
    if (!room || ended) return;
    const btns = [chatForm], rail = [];
    const pending = invites.filter(i => i.status === 'pending' && i.kind === 'request').length;
    if (role === 'host' || role === 'guest') {
      btns.push(
        h(`button.round-btn${stage?.micOn ? '' : '.off'}`, { 'aria-label': 'Toggle microphone', 'data-mic': '1', disabled: role === 'guest' && room.seats[me]?.forceMuted, onclick: async () => {
          try { await stage?.setMic(!stage.micOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.micOn ? 'mic' : 'micOff', 20))),
        h(`button.round-btn${stage?.camOn ? '' : '.off'}`, { 'aria-label': 'Toggle camera', 'data-cam': '1', disabled: role === 'guest' && room.seats[me]?.forceCamOff, onclick: async () => {
          try { await stage?.setCam(!stage.camOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.camOn ? 'cam' : 'camOff', 20))));
      rail.push(h('button.round-btn', { 'aria-label': 'Flip camera', onclick: () => stage?.flipCamera().catch(() => {}) }, raw(icon('flip', 20))));
    }
    if (dfBtn && dfCfg.enabled) rail.unshift(dfBtn);
    const shield = mod.button(); // the Moderator Dashboard: the host, and this live's moderators
    if (role !== 'host' && shield) rail.push(shield);
    if (role === 'host') {
      rail.push(
        h('button.round-btn.df-host-btn', { 'aria-label': `Daily Flame community${dfToday ? ` (${dfToday} today)` : ''}`, 'data-df-community': '1', onclick: () => { dfSheet?.close(); dfSheet = openCommunitySheet(me); } }, raw(flameSvg(22)), dfToday ? h('span.badge.df-badge', String(dfToday)) : null),
        h('button.round-btn', { 'aria-label': 'Invite co-hosts', 'data-invite': '1', onclick: inviteSheet }, raw(icon('userPlus', 20)), pending ? h('span.badge', String(pending)) : null),
        shield,
        !hostsOn() && (Object.keys(room?.seats || {}).length || linkCtl?.mutual || duelOn()) ? h(`button.round-btn${trayOpen ? '.lit' : ''}`, { 'aria-label': duelOn() ? 'Battle layout' : 'Camera layout', 'data-layout-btn': '1', onclick: () => { trayOpen = !trayOpen; if (!trayOpen) { previewLayout = null; framingFor = null; } paintTray(); paintStage(); paintBar(); } }, raw(LAYOUT_ICON)) : null,
        h('button.round-btn', { 'aria-label': 'Battle', 'data-battle-btn': '1', onclick: battleSheet }, raw(icon('battle', 20)), incomingBattles.length ? h('span.badge', '!') : null),
        h('button.round-btn.off', { 'aria-label': 'End live', 'data-end-live': '1', onclick: endLive }, raw(icon('logout', 20))));
    } else if (role === 'guest') {
      rail.push(h('button.round-btn.off', { 'aria-label': 'Leave stage', 'data-leave-stage': '1', onclick: async () => { await L.leaveSeat(hostUid).catch(e => toast(errMsg(e), { type: 'error' })); } }, raw(icon('logout', 20))));
    } else {
      const requested = myInvite?.kind === 'request' && myInvite.status === 'pending';
      const full = L.stageFull(room);
      btns.push(
        h(`button.round-btn${requested ? '.lit' : ''}`, { 'aria-label': requested ? 'Cancel stage request' : 'Request to join stage', 'data-request-seat': '1', disabled: (full || hostsOnly()) && !requested, title: hostsOnly() ? 'Guests can come up after this battle' : null, onclick: async () => {
          try {
            if (requested) { await L.cancelInvite(hostUid, me); toast('Request cancelled.'); }
            else { await L.requestSeat(hostUid); toast('Request sent to the host. Gifts to your box: 80% yours, 20% the host\'s.'); }
          } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, raw(icon(requested ? 'check' : 'users', 20))),
        giftingOpen() && h('button.round-btn.gold', { 'aria-label': 'Send gift', 'data-live-gift': '1', onclick: () => openGiftPanel({ uid: hostUid, name: room.hostName }, giftContext(hostUid), {
          // Guests on stage each have their own box: choose whose gift it is.
          people: () => [{ uid: hostUid, name: room.hostName, host: true }, ...Object.entries(room?.seats || {}).sort(([, a], [, b]) => a.slot - b.slot).map(([uid, s]) => ({ uid, name: s.name || 'Guest' }))].filter(p => p.uid !== me),
          contextFor: giftContext }) }, raw(icon('gift', 20))));
    }
    // Likes come from tapping the screen (below). This one is for a keyboard or a screen reader, and only shows for them.
    if (!isHost) btns.push(h('button.round-btn.lit.key-only', { type: 'button', 'aria-label': 'Send flames', 'data-live-flame': '1', onclick: () => sendFlame() }, raw(icon('flame', 22))));
    btns.push(h('button.round-btn', { 'aria-label': 'More', onclick: moreMenu }, raw(icon('more', 20))));
    // The chat box stays where it is: taken out and put back, it would lose the keyboard in the middle of a word.
    if (chatForm.parentNode !== bar) mount(bar, chatForm);
    while (bar.lastChild !== chatForm) bar.lastChild.remove();
    append(bar, btns.slice(1));
    mount(tools, rail);
    relayout();
  }

  /* ── Flames animation ── */
  function floatFlames(n) {
    for (let i = 0; i < n; i++) setTimeout(() => {
      const f = h('div.flame-float', { style: { '--dx': `${-20 - Math.random() * 60}px`, right: `${12 + Math.random() * 24}px` } }, raw(icon('flame', 34)));
      wrap.appendChild(f); setTimeout(() => f.remove(), 2000);
    }, i * 120);
  }

  /* ── Tap the screen to like ── anywhere on the cameras or beside the chat's words. In a battle a tap on a
     camera is a tap for that person, the same as the flame button on it. The host doesn't like their own live. */
  function sendFlame(x, y) {
    L.liveFlame(hostUid); paintFlames();
    if (x === undefined) return floatFlames(1);
    if (wrap.querySelectorAll('.flame-tap').length > 24) return;
    const f = h('div.flame-float.flame-tap', { style: { '--dx': `${Math.random() * 50 - 25}px`, left: `${x - 17}px`, top: `${y - 17}px`, right: 'auto', bottom: 'auto' } }, raw(icon('flame', 34)));
    wrap.appendChild(f); setTimeout(() => f.remove(), 2000);
  }
  /* The boxes are made again whenever something about them changes, a few times as a battle starts, and have no
     size until the next frame. A tap in that moment reaches only the stage: it is for whoever's camera was there. */
  function cameraAt(e) {
    const hit = e.target.closest('.tile-live');
    if (hit || !e.target.closest('.stage')) return hit;
    const S = stageEl.getBoundingClientRect(), x = e.clientX - S.left, y = e.clientY - S.top;
    const at = places.findLast(p => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h);
    return at ? [...stageEl.querySelectorAll('.tile-live')].find(t => t.dataset.seat === at.uid) : null;
  }
  let wasTyping = false; // the browser takes the focus away between the touch and the click
  wrap.addEventListener('pointerdown', () => { wasTyping = document.activeElement === chatInput; }, true);
  wrap.addEventListener('click', e => {
    if (!room || ended || out || !e.target.closest('.stage, .room-chat') || e.target.closest('button, a, input, [role="button"], .chat-line b')) return;
    if (wasTyping) { wasTyping = false; return chatInput.blur(); } // this tap only puts the keyboard away
    const theirs = cameraAt(e)?.querySelector('[data-stage-flame], [data-battle-flame]');
    if (theirs) return theirs.click();
    if (isHost) return;
    const r = wrap.getBoundingClientRect();
    sendFlame(e.clientX - r.left, e.clientY - r.top);
  });

  /* ── Viewer: incoming stage invite ── */
  let inviteBanner = null;
  function paintInviteBanner() {
    inviteBanner?.remove(); inviteBanner = null;
    if (!myInvite || myInvite.kind !== 'invite' || myInvite.status !== 'pending' || role !== 'viewer') return;
    inviteBanner = h('div.invite-banner', { 'data-stage-invite': '1' },
      h('div.row.gap', avatar({ displayName: room?.hostName, avatar: room?.hostAvatar }, 'md'),
        h('div.grow', h('b', `${room?.hostName || 'The host'} invited you on stage`), h('div.small.muted', 'Your camera and microphone will go live.'), h('div.tiny.muted', { 'data-guest-split': '1' }, `Gifts to your box: 80% you / 20% host / 0% LEGENDS${giftingOpen() ? '' : ' (gifting coming soon)'}`))),
      h('div.row.gap.end', { style: { marginTop: '10px' } },
        h('button.btn.btn-sm', { 'data-decline': '1', onclick: () => L.respondInvite(hostUid, me, 'declined').catch(e => toast(errMsg(e))) }, 'Decline'),
        h('button.btn.btn-sm.btn-primary', { 'data-accept': '1', onclick: () => L.respondInvite(hostUid, me, 'accepted').then(() => { if (hostsOnly()) toast('You\'ll come up when this battle is over.'); }).catch(e => toast(errMsg(e))) }, 'Join stage')));
    wrap.appendChild(inviteBanner);
  }

  /* ── Host: invite / requests sheet ── */
  function inviteSheet() {
    const body = h('div');
    let iv = null;
    let unLives = null;
    openSheet({ title: `Stage · up to ${room.stageMax}`, cls: 'sheet-tall', content: body, onClose: () => { clearInterval(iv); unLives?.(); } });
    // The search box is built once so typing survives repaints; the lists repaint
    // only when seats / invites / viewers actually change.
    const search = h('input.input', { placeholder: 'Invite any Legend by name…', id: 'inviteSearch' });
    const results = h('div.list');
    let t; search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
      const users = (await searchUsers(search.value).catch(() => [])).filter(u => u.uid !== me && !room.seats[u.uid]);
      mount(results, ...users.map(u => userRow(u, { onClick: () => {}, action: inviteBtn({ uid: u.uid, name: u.displayName, avatar: u.avatar }) })));
    }, 250); });
    const dynamic = h('div');
    const lives = h('div.list', { 'data-other-lives': '1' });
    mount(body, dynamic, h('div.section', h('div.label', 'Invite a Legend')), search, results,
      h('div.section', h('div.label', 'Co-host with another live')),
      h('p.muted.small', 'Link your live with another live host: you both stay in your own lives and appear on each other\'s screen. No battle unless you start one.'), lives);
    unLives = otherLivesList(lives);
    let sig = '';
    const paint = () => {
      const seated = Object.keys(room.seats).length;
      const requests = invites.filter(i => i.kind === 'request' && i.status === 'pending');
      const sent = invites.filter(i => i.kind === 'invite' && i.status === 'pending');
      const viewers = presence.filter(p => p.uid !== me && !room.seats[p.uid]);
      const guests = Object.entries(room.seats).map(([uid, g]) => ({ uid, ...g })).sort((a, b) => a.slot - b.slot);
      const next = JSON.stringify([room.stageMax, guests.map(g => [g.uid, !!g.forceMuted, !!g.forceCamOff, !!struggling[g.uid]]), invites.map(i => [i.uid, i.kind, i.status]), viewers.map(v => v.uid), room.mods, room.removed]);
      if (next === sig) return;
      sig = next;
      mount(dynamic, 
        h('div.notice.info', `${seated + 1} of ${room.stageMax} positions filled.`),
        guests.length ? h('div.section', h('div.label', 'On stage')) : null,
        ...guests.map(g => h('div.list-item.guest-row', { 'data-guest': g.uid }, avatar(g, 'sm'),
          h('div.meta', h('div.name', g.name, mod.badge(g.uid)), h('div.sub', `Position ${g.slot + 1}${g.forceMuted ? ' · muted by you' : ''}${g.forceCamOff ? ' · camera off by you' : ''}${struggling[g.uid] ? ' · phone working hard' : ''}`)),
          h('div.row.gap-sm',
            h('button.btn.btn-xs', { 'data-guest-mute': g.uid, onclick: e => { e.target.disabled = true; toggleGuestMute({ uid: g.uid, name: g.name }); } }, g.forceMuted ? 'Unmute' : 'Mute'),
            h('button.btn.btn-xs', { 'data-guest-cam': g.uid, onclick: async e => { const b = e.target; b.disabled = true; if (!await guestCamera(g, !g.forceCamOff)) b.disabled = false; } }, g.forceCamOff ? 'Allow camera' : 'Turn off camera'),
            h('button.btn.btn-xs.btn-danger', { 'data-guest-remove': g.uid, onclick: e => { e.target.disabled = true; removeGuest({ uid: g.uid, name: g.name }); } }, 'Remove')))),
        requests.length ? h('div.section', h('div.label', 'Requests to join')) : null,
        hostsOnly() ? h('div.notice.info', { 'data-hosts-only': '1' }, 'Only the hosts are on screen while 3 or 4 battle. Guests can come up when 2 hosts are left, or after it.') : null,
        ...requests.map(r => h('div.list-item', { 'data-request': r.uid }, avatar(r, 'sm'), h('div.meta', h('div.name', r.name)),
          h('div.row.gap-sm',
            h('button.btn.btn-xs', { onclick: async () => { await L.respondInvite(hostUid, r.uid, 'declined').catch(() => {}); } }, 'Decline'),
            h('button.btn.btn-xs.btn-primary', { 'data-accept-request': r.uid, disabled: L.stageFull(room) || hostsOnly(), onclick: async e => {
              e.target.disabled = true;
              try { await L.seatGuest(hostUid, r, room); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
            } }, 'Accept')))),
        sent.length ? h('div.section', h('div.label', 'Invites sent')) : null,
        ...sent.map(r => h('div.list-item', avatar(r, 'sm'), h('div.meta', h('div.name', r.name), h('div.sub', 'Waiting for response…')),
          h('button.btn.btn-xs', { onclick: () => L.cancelInvite(hostUid, r.uid) }, 'Cancel'))),
        h('div.section', h('div.label', `Watching now · ${viewers.length}`)),
        viewers.length ? h('div.list', viewers.map(v => h('div.list-item', { 'data-viewer': v.uid }, avatar({ displayName: v.name, avatar: v.avatar }, 'sm'), h('div.meta', h('div.name', v.name, mod.badge(v.uid))), inviteBtn({ uid: v.uid, name: v.name, avatar: v.avatar })))) : h('p.muted.small', 'No viewers yet.'));
    };
    const inviteBtn = target => {
      if (room.removed[target.uid]?.block) return h('span.tiny.muted', { 'data-blocked-user': target.uid }, 'Blocked from this live');
      const already = invites.some(i => i.uid === target.uid && i.status === 'pending');
      return h('button.btn.btn-xs.btn-primary', { 'data-invite-user': target.uid, disabled: already || L.stageFull(room) || hostsOnly(), onclick: async e => {
        e.stopPropagation(); e.target.disabled = true;
        try { await L.inviteToSeat(hostUid, target, room); toast(`Invited ${target.name}.`); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
      } }, already ? 'Invited' : 'Invite');
    };
    paint();
    iv = setInterval(paint, 1000);
  }

  /* ── Host: manage a seated guest ── */
  // They may have left while the menu was open: changing a seat that is gone would put them back on it.
  function stillSeated(person) {
    if (room.seats[person.uid]) return true;
    toast(`${person.name} is no longer on stage.`);
    return false;
  }
  async function toggleGuestMute(person) {
    if (!stillSeated(person)) return;
    const muted = !!room.seats[person.uid].forceMuted;
    try { await L.setGuestForceMute(hostUid, person.uid, !muted); } catch (e) { return toast(errMsg(e), { type: 'error' }); }
    // Every viewer's phone also stops playing a force-muted co-host (media.js policy.isMuted).
  }
  /* Turn a co-host's camera off, or allow it again. True once it is done. */
  async function guestCamera(person, off) {
    if (!stillSeated(person)) return false;
    // Every phone also stops showing a co-host whose camera is turned off (media.js policy.isCamOff).
    try { await setGuestCamOff(hostUid, person.uid, off); } catch (e) { toast(errMsg(e), { type: 'error' }); return false; }
    // Allowed: their box still says "Camera off", since only they can turn it on.
    if (!off) toast(`${person.name} can turn their camera on again.`);
    return true;
  }
  async function removeGuest(person) {
    try { await L.unseatGuest(hostUid, person.uid); } catch (e) { return toast(errMsg(e), { type: 'error' }); }
    // Unseated → every phone stops accepting their video (media.js policy.isPublisher).
    L.systemLine(hostUid, `${person.name} was removed from the stage`);
  }
  function manageGuest(person) {
    const muted = room.seats[person.uid]?.forceMuted, camOff = !!room.seats[person.uid]?.forceCamOff;
    const battling = !!battleCtl?.active;
    actionSheet(person.name, [
      { label: muted ? 'Allow microphone' : 'Mute microphone', icon: muted ? 'mic' : 'micOff', onClick: () => toggleGuestMute(person) },
      { label: camOff ? 'Allow camera' : 'Turn off camera', icon: camOff ? 'cam' : 'camOff', onClick: () => guestCamera(person, !camOff) },
      // Their picture in its box: the picker's Framing row opens on them.
      { label: 'Adjust framing', icon: 'cam', onClick: () => { trayOpen = true; framingFor = person.uid; trayKey = ''; paintTray(); paintStage(); paintBar(); } },
      !battling && { label: 'Spotlight on stage', icon: 'sparkle', onClick: () => L.setLayout(hostUid, 'spotlight', person.uid).then(() => toast(`${person.name} is in the spotlight.`)).catch(e => toast(errMsg(e), { type: 'error' })) },
      guestBattle()?.competing(person.uid) && { label: 'Take out of the battle', icon: 'close', danger: true, onClick: () => takeOut(person) },
      { label: 'View Legend File', icon: 'legend', onClick: () => window.open(`#/legend/${person.uid}`, '_blank') },
      { label: 'Remove from stage', icon: 'logout', danger: true, onClick: () => removeGuest(person) },
    ]);
  }
  /* Host vs Guests: the host takes a competitor out (no result for them); they stay on stage. */
  async function takeOut(person) {
    const gb = guestBattle(), b = gb?.battle;
    if (!b || !gb.competing(person.uid)) return;
    const yes = await confirmSheet({ title: `Take ${person.name} out of the battle?`, message: 'They stay on stage. Their taps stop counting and they get no result for this battle.', confirm: 'Take out', danger: true });
    if (!yes) return;
    try { await GB.removeCompetitor(gb.battle || b, person.uid); L.systemLine(hostUid, `${person.name} was taken out of the battle`); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  }

  /* ── Chat user menu ── the host and the moderators get everything they may do about this person
     and this message (ui/live-mod-parts.js); everybody else can follow them, open the Legend File or report. */
  function chatUserMenu(m) {
    if (mod.active()) return mod.person({ uid: m.userId, name: m.name, avatar: m.avatar }, m);
    if (m.userId === me) return;
    legendSheet({ uid: m.userId, name: m.name, avatar: m.avatar }, { report: `${hostUid}/${m.id}` });
  }

  function moreMenu() {
    actionSheet('Live', [
      isHost && { label: 'Who is watching', icon: 'eye', onClick: viewersSheet },
      stage?.publishing && stage.local.audio && { label: 'Sound', icon: 'music', onClick: () => openSoundSheet(stage) },
      auto.menuItem(),
      reader.menuItem(),
      { label: 'Share live', icon: 'share', onClick: async () => { const url = `${location.origin}${location.pathname}#/live/${hostUid}`; try { navigator.share ? await navigator.share({ title: room.title, url }) : (await navigator.clipboard.writeText(url), toast('Link copied.')); } catch {} } },
      ...(recorder ? recorder.menuItems() : []),
      !isHost && { label: `View ${room.hostName}'s Legend File`, icon: 'legend', onClick: () => navigate(`/legend/${hostUid}`) },
      { label: 'Report a problem', icon: 'alert', onClick: () => import('../ui/problem-sheet.js').then(m => m.problemSheet({ where: isHost ? 'Hosting a live' : stage?.publishing ? 'In a box' : 'Watching a live' })).catch(e => toast(errMsg(e), { type: 'error' })) },
      !isHost && { label: 'Report live', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'live', targetId: hostUid, targetUid: hostUid, title: 'Report live' }) },
    ]);
  }

  /* ── Battles ── */
  function battleSheet() {
    const body = h('div');
    let unsub = null;
    const sheet = openSheet({ title: 'Live Battles', cls: 'sheet-tall', content: body, onClose: () => { unsub?.(); guestPanel = null; lobbyKey = ''; paintLobby(); } });
    // A battle running now (preparing or live) can be ended here; its results are closed from the results card.
    const running = room.battleId && ['countdown', 'live'].includes(battleCtl?.phase);
    if (running) { body.append(h('div.notice.info', 'A battle is in progress. Ending it keeps everyone on stage and the live carries on.'), h('button.btn.btn-danger.btn-block', { 'data-end-battle-now': '1', style: { marginTop: '12px' }, onclick: () => (hostsOn() ? hostsOn().endAsk() : endCurrentBattle()).then(() => document.querySelector('.scrim')?.click()).catch(e => toast(errMsg(e), { type: 'error' })) }, battleCtl.kind === 'hosts' && battleCtl.battle.a !== me ? 'Leave battle' : 'End battle now')); return; }
    const list = h('div.list');
    // The stage battle setup only appears once someone else is on stage; alone, the host just
    // sees the lives they can challenge.
    // Host vs host: the length of a challenge (1, 3 or 5 minutes).
    const lenSeg = h('div.seg.grow', { role: 'group', 'aria-label': 'Battle length' });
    const paintLen = () => mount(lenSeg, (B.DUEL_LENGTHS || [60, 180, 300]).map(sec => h(`button${sec === duelLen ? '.active' : ''}`, { type: 'button', 'data-duel-length': String(sec), onclick: () => { duelLen = sec; paintLen(); } }, `${sec / 60} min`)));
    paintLen();
    // Two lives, or three or four, everyone for themselves (services/host-battle.js): tick who to challenge.
    const picks = { on: false, set: new Map(), changed: () => paintMany() };
    const howMany = h('div.seg.grow', { role: 'group', 'aria-label': 'How many hosts' }), sendMany = h('button.btn.btn-primary.btn-block', { 'data-hosts-send': '1', style: { marginTop: '10px' }, onclick: async () => {
      sendMany.disabled = true;
      try { await HB.inviteHosts([...picks.set.values()], duelLen); toast('Challenge sent. It starts when they answer.'); sheet.close(); } catch (x) { toast(errMsg(x), { type: 'error' }); paintMany(); }
    } });
    function paintMany() {
      mount(howMany, [[false, '1 vs 1'], [true, '3 or 4 hosts']].map(([v, text]) => h(`button${v === picks.on ? '.active' : ''}`, { type: 'button', 'data-hosts-mode': v ? 'many' : 'two', onclick: () => { picks.on = v; paintMany(); list._repaint?.(); } }, text)));
      const n = picks.set.size;
      sendMany.hidden = !picks.on; sendMany.disabled = n < 2;
      sendMany.textContent = n < 2 ? 'Pick 2 or 3 hosts' : `Challenge ${n} hosts`;
    }
    // Host vs Guests: invite guests on this stage to battle each other (ui/guest-lobby.js). While
    // the invitations are out the other stage battles wait: starting one would leave them hanging.
    const classic = h('div', { 'data-classic-setup': '1' }, stagePeople().length >= 2 ? stageBattleSetup() : null);
    guestPanel = guestSetupPanel({ hostUid, getPeople: stagePeople, getLobby: openLobby, battleState,
      onInviteViewers: () => { sheet.close(); inviteSheet(); },
      // Sent: back to the live; the answers come in on the docked summary (Manage opens them all).
      onSent: () => sheet.close(),
      onStarted: () => sheet.close(),
      onPaint: open => { classic.hidden = open; } });
    paintLobby();
    body.append(guestPanel.el, classic,
      h('div.section', h('div.label', 'Battle another live')),
      h('p.muted.small', 'Co-host with another live Legend (both lives linked, no battle) or challenge them: you each stay in your own live, linked while you battle and afterwards. In a battle only viewers\' taps score: 1 point a tap, and the most taps wins. Gifts don\'t change the score.'),
      h('div.row.gap-sm', { style: { alignItems: 'center', margin: '6px 0 10px' } }, h('span.small.muted', 'Length'), lenSeg),
      h('div.row.gap-sm', { style: { alignItems: 'center', margin: '0 0 10px' } }, h('span.small.muted', 'Hosts'), howMany),
      ...incomingBattles.map(b => battleInviteRow(b)), list, sendMany);
    unsub = otherLivesList(list, { challenge: true, picks });
    paintMany();
  }
  /* Other lives: co-host with them (both lives linked, no battle) and / or challenge them. */
  function otherLivesList(list, { challenge = false, picks = null } = {}) {
    let rooms = [];
    const paint = () => {
      const others = rooms.filter(r => r.hostId !== me && r.engine === 'livekit');
      const myLink = room?.link?.uid || null;
      mount(list, ...(others.length ? others.map(r => {
        const linkedHere = myLink === r.hostId, invited = sentLink?.to === r.hostId;
        const theyBusy = (r.link && r.link.uid !== me) || (r.battleId && !linkedHere);
        const no = (!!r.battleId && !linkedHere) || theyBusy;
        if (picks?.on) {
          if (no) picks.set.delete(r.hostId);
          const on = picks.set.has(r.hostId);
          return h('div.list-item', { 'data-live-other': r.hostId }, avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'md', { live: true }),
            h('div.meta', h('div.name', r.hostName), h('div.sub', no ? 'Busy' : `${r.title} · ${fmtNum(r.viewers)} watching`)),
            h(`button.btn.btn-xs${on ? '.btn-primary' : ''}`, { 'data-hosts-pick': r.hostId, 'aria-pressed': String(on), disabled: no || (!on && picks.set.size >= HB.MAX_HOSTS - 1), onclick: () => { on ? picks.set.delete(r.hostId) : picks.set.set(r.hostId, r); picks.changed(); paint(); } }, on ? 'Picked' : 'Pick'));
        }
        const sub = linkedHere ? 'Co-hosting with you' : r.link ? 'Co-hosting with another live' : r.battleId ? 'In a battle' : `${r.title} · ${fmtNum(r.viewers)} watching`;
        return h('div.list-item', { 'data-live-other': r.hostId, 'data-challenge': r.hostId }, avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'md', { live: true }),
          h('div.meta', h('div.name', r.hostName), h('div.sub', sub)),
          h('div.row.gap-sm',
            h(`button.btn.btn-xs${invited ? '' : '.btn-ghost'}`, { 'data-link-invite': r.hostId, disabled: linkedHere || (!invited && (!!myLink || !!room?.battleId || !!sentLink || theyBusy)), onclick: async e => {
              e.target.disabled = true;
              if (invited) { cancelSentLink(); return; }
              try { await sendLink(r); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
            } }, linkedHere ? 'Co-hosting' : invited ? 'Cancel invite' : 'Co-host'),
            challenge ? h('button.btn.btn-xs.btn-primary', { 'data-challenge-btn': r.hostId, disabled: (!!r.battleId && !linkedHere) || theyBusy || (!!myLink && !linkedHere), onclick: async e => {
              e.target.disabled = true;
              try { await sendChallenge(r, duelLen); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
            } }, 'Challenge') : null));
      }) : [empty({ icon: 'battle', title: 'No other Legends are live', text: challenge ? 'Invite a friend to go live, then co-host with them or challenge them.' : 'Invite a friend to go live, then co-host with them.' })]));
    };
    const un = L.watchLiveRooms(r => { rooms = r; paint(); });
    list._repaint = paint;
    return un;
  }
  /* Stage battle setup: format, who is on which team, length. Everyone is already on stage,
     so nobody has to be invited (and a rematch keeps the same line-up). */
  function stageBattleSetup() {
    const box = h('div.sb-setup', { 'data-stage-setup': '1' });
    const people = stagePeople();
    const onStage = new Set(people.map(p => p.uid));
    let format = people.length >= 6 ? '3v3' : people.length >= 4 ? '2v2' : people.length === 3 ? 'ffa' : '1v1';
    let teamOf = SB.defaultTeams(format, people), durationSec = APP.battleSeconds;
    const paint = () => {
      const f = SB.FORMATS[format];
      const err = SB.setupError(format, teamOf, onStage);
      const teamsN = format === 'ffa' ? 0 : f.teams;
      mount(box,
        h('div.section', h('div.label', `Battle on your stage · ${people.length} on stage`)),
        h('div.seg', { role: 'tablist' }, Object.entries(SB.FORMATS).map(([k, x]) => h(`button${k === format ? '.active' : ''}`, { type: 'button', 'data-format': k, onclick: () => { format = k; teamOf = SB.defaultTeams(k, people); paint(); } }, k === 'ffa' ? 'All vs all' : x.label))),
        h('div', { style: { margin: '8px 0' } }, people.map(p => h('div.sb-person', { 'data-setup-person': p.uid },
          avatar({ displayName: p.name, avatar: p.avatar }, 'sm'),
          h('div.grow', h('div.truncate', { style: { fontWeight: 700 } }, p.name), h('div.tiny.muted', p.host ? 'Host' : `Position ${p.slot + 1}`)),
          format === 'ffa'
            ? h('div.sb-team-pick', h(`button${teamOf[p.uid] ? '.on' : ''}`, { style: { '--c': SB.TEAM_COLORS[0] }, 'data-pick': p.uid, onclick: () => { if (teamOf[p.uid]) delete teamOf[p.uid]; else teamOf[p.uid] = 'x'; reindexFfa(); paint(); } }, teamOf[p.uid] ? 'In' : 'Out'))
            : h('div.sb-team-pick', [...SB.TEAM_KEYS.slice(0, teamsN).map((t, i) => h(`button${teamOf[p.uid] === t ? '.on' : ''}`, { style: { '--c': SB.TEAM_COLORS[i] }, 'data-pick': `${p.uid}:${t}`, onclick: () => { teamOf[p.uid] = t; paint(); } }, SB.TEAM_NAMES[i])),
              h(`button${teamOf[p.uid] ? '' : '.on'}`, { style: { '--c': '#55607a' }, 'data-pick': `${p.uid}:out`, onclick: () => { delete teamOf[p.uid]; paint(); } }, 'Out')])))),
        h('div.row.gap-sm', { style: { alignItems: 'center', marginBottom: '8px' } }, h('span.small.muted', 'Length'),
          h('div.seg.grow', [60, 180, 300].map(sec => h(`button${sec === durationSec ? '.active' : ''}`, { type: 'button', 'data-length': String(sec), onclick: () => { durationSec = sec; paint(); } }, `${sec / 60} min`)))),
        err && people.length >= 2 ? h('p.small', { style: { color: 'var(--warn, #ffb454)' }, 'data-setup-error': '1' }, err) : null,
        h('button.btn.btn-primary.btn-block', { 'data-start-stage-battle': '1', disabled: !!err, onclick: async e => {
          e.target.disabled = true;
          try { await SB.startStageBattle({ hostUid, format, teamOf, people: stagePeople(), durationSec }); document.querySelectorAll('.scrim').forEach(x => x.click()); }
          catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
        } }, raw(icon('battle', 18)), 'Start battle'));
    };
    // Free-for-all: everyone picked battles alone (t0, t1, … in stage order).
    const reindexFfa = () => { let i = 0; for (const p of people) if (teamOf[p.uid]) teamOf[p.uid] = SB.TEAM_KEYS[i++]; };
    paint();
    return box;
  }
  function battleInviteRow(b) {
    if (HB.isHostBattle(b)) return hostsLobby(b, me);
    return h('div.card', { style: { marginBottom: '10px' }, 'data-battle-invite': b.id }, h('div.row.gap', avatar({ displayName: b.aName, avatar: b.aAvatar }, 'md'),
      h('div.grow', h('b', (b.round || 1) > 1 ? `${b.aName} wants a rematch` : `${b.aName} challenges you`),
        h('div.small.muted', { 'data-invite-length': String(b.durationSec) }, `${Math.max(1, Math.round(b.durationSec / 60))} min battle${(b.round || 1) > 1 ? ` · round ${b.round}` : ''} · you stay in your own live`))),
      h('div.row.gap.end', { style: { marginTop: '10px' } },
        h('button.btn.btn-sm', { onclick: () => B.declineBattle(b.id).catch(e => toast(errMsg(e))) }, 'Decline'),
        h('button.btn.btn-sm.btn-primary', { 'data-accept-battle': b.id, disabled: !!room?.link && room.link.uid !== b.a, onclick: async () => {
          try { await B.acceptBattle(b.id); document.querySelectorAll('.scrim').forEach(s => s.click()); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, 'Accept')));
  }
  let battleBanner = null;
  function paintBattleInvite() {
    battleBanner?.remove(); battleBanner = null;
    paintBar();
    // (A host battle asked for on another one's results is answered there.)
    const over = battleCtl?.kind === 'hosts' && battleCtl.phase === 'ended';
    const b = battleInvites.find(x => x.a === me && HB.isOpen(x)) || incomingBattles.find(x => !over || HB.isHostBattle(x));
    if (b && (!room?.battleId || over)) {
      battleBanner = h('div.invite-banner', { style: { borderColor: 'var(--side-b)' } }, battleInviteRow(b));
      wrap.appendChild(battleBanner);
      return;
    }
    const inv = linkInvites.find(i => i.from !== room?.link?.uid);
    if (!inv || room?.battleId) return;
    battleBanner = h('div.invite-banner', { 'data-link-request': inv.from }, h('div.card',
      h('div.row.gap', avatar({ displayName: inv.name, avatar: inv.avatar }, 'md'),
        h('div.grow', h('b', `${inv.name} wants to co-host with you`), h('div.small.muted', 'Your two lives are linked: you appear on each other\'s screen. No battle.'))),
      h('div.row.gap.end', { style: { marginTop: '10px' } },
        h('button.btn.btn-sm', { 'data-link-decline': inv.from, onclick: () => L.declineLink(inv).catch(e => toast(errMsg(e))) }, 'Decline'),
        h('button.btn.btn-sm.btn-primary', { 'data-link-accept': inv.from, disabled: !!room?.link, onclick: async e => {
          e.target.disabled = true;
          try { await L.acceptLink(inv); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
        } }, 'Co-host'))));
    wrap.appendChild(battleBanner);
  }
  /* ── Co-hosting with another live ── */
  function syncLink(link) {
    linkCtl?.destroy(); linkCtl = null;
    if (link) linkCtl = mountLink({ hostUid, partner: link, isHost, getRoom: () => room,
      // A battle with this live uses the link's connection as soon as it is up.
      onChange: () => { battleCtl?.refresh?.(); paintTray(); paintStage(); paintBar(); },
      onEnded: reason => {
        const n = link.name || 'Legend';
        toast(reason === 'offline' ? `${n}'s live ended. Your live carries on.` : reason === 'timeout' ? `${n} didn't connect.` : `${n} stopped co-hosting. Your live carries on.`);
        // A finished battle with them comes off this live too (there's no one to battle again).
        const duelOver = battleCtl?.kind === 'duel' && battleCtl.opponent?.uid === link.uid && !['countdown', 'live', 'finishing'].includes(battleCtl.phase);
        (duelOver && B.endCohosting ? B.endCohosting() : L.setLink(hostUid, null)).catch(() => {});
      },
    });
    paintBattleInvite(); paintTray(); paintStage(); paintBar();
  }
  /** The partner host, shown as one more camera while both lives are linked. */
  const linkedPeople = () => (linkCtl?.mutual ? [{ uid: linkCtl.partner.uid, name: linkCtl.partner.name, avatar: linkCtl.partner.avatar, linked: true, slot: -1 }] : []);
  async function sendLink(r) {
    await L.sendLinkInvite(r);
    cancelSentLink(true);
    const s = { to: r.hostId, name: r.hostName, avatar: r.hostAvatar || '' };
    s.unsub = L.watchSentLink(r.hostId, inv => {
      if (sentLink !== s) return;
      if (inv?.status === 'accepted') {
        cancelSentLink(true);
        L.setLink(hostUid, { uid: s.to, name: s.name, avatar: s.avatar }).then(() => L.cancelLinkInvite(s.to)).catch(e => toast(errMsg(e), { type: 'error' }));
      } else if (inv?.status === 'declined') { toast(`${s.name} declined to co-host.`); cancelSentLink(); }
    });
    sentLink = s;
    toast(`Co-host invite sent to ${r.hostName}.`);
    document.querySelectorAll('[data-other-lives], .list').forEach(l => l._repaint?.());
  }
  function cancelSentLink(keepDoc) {
    if (!sentLink) return;
    const s = sentLink; sentLink = null; s.unsub?.();
    if (!keepDoc) L.cancelLinkInvite(s.to);
    document.querySelectorAll('[data-other-lives], .list').forEach(l => l._repaint?.());
  }
  /* Battle the live this one co-hosts with: pick the length (1, 3 or 5 minutes), then it's sent. */
  function battleLinked() {
    const p = linkCtl?.partner; if (!p) return;
    const body = h('div', h('p.small.muted', `You and ${p.name} stay in your own lives and stay linked afterwards. Only viewers' taps score.`),
      h('div.duel-pick', (B.DUEL_LENGTHS || [60, 180, 300]).map(sec => h('button.btn.btn-block', { 'data-duel-pick': String(sec), onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true;
        try { await sendChallenge({ hostId: p.uid, hostName: p.name, hostAvatar: p.avatar }, sec); document.querySelectorAll('.scrim').forEach(x => x.click()); }
        catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
      } }, raw(icon('battle', 16)), `${sec / 60} minute battle`))));
    openSheet({ title: `Battle ${p.name}`, content: body });
  }
  /** Sends a host vs host invite and says what happened (sent / already sent / they had asked: it starts). */
  async function sendChallenge(r, sec) {
    const res = B.invite ? await B.invite(r, sec) : { id: await B.challenge(r, sec), outcome: 'sent' };
    toast(res.outcome === 'accepted' ? `${r.hostName} had already challenged you: the battle starts!` : res.outcome === 'already' ? `You already challenged ${r.hostName}. Waiting for them…` : `Challenge sent to ${r.hostName} (${Math.round(sec / 60)} min).`);
    document.querySelectorAll('[data-other-lives], .list').forEach(l => l._repaint?.());
  }
  async function endLinkAsk() {
    const p = linkCtl?.partner; if (!p) return;
    if (!(await confirmSheet({ title: `Stop co-hosting with ${p.name}?`, message: 'Both lives carry on on their own. Your co-hosts and viewers stay.', confirm: 'Stop co-hosting' }))) return;
    L.setLink(hostUid, null).catch(e => toast(errMsg(e), { type: 'error' }));
  }
  /* Host: what the battle invites ask of this live.
     • Two hosts who invited each other at the same moment: one battle, the same on both phones.
     • Challenger: the opponent accepted → the battle shows on this live, and this live links to
       theirs (co-hosting) if it isn't already, so both lives point at each other.
     • A battle nobody finalised (both phones gone at its end) is finished quietly, never shown. */
  function settleBattles(list) {
    const t = B.serverNow ? B.serverNow() : Date.now();
    // My challenges: one that leaves the list without starting was declined, or withdrawn.
    const open = new Set();
    list.forEach(b => { if (B.isDuel(b) && b.a === me && b.status === 'invited') { open.add(b.id); outgoing.set(b.id, b); } });
    for (const [id, b] of outgoing) if (!open.has(id)) {
      outgoing.delete(id);
      if (list.some(x => x.id === id)) continue; // accepted: it's running
      B.battleStatus?.(id).then(s => { if (s === 'declined') toast((b.round || 1) > 1 ? `${b.bName} would rather keep hanging out for now.` : `${b.bName} declined your battle.`); }).catch(() => {});
    }
    const x = B.crossedInvites?.(list, me);
    if (x && settling !== x.accept.id) {
      settling = x.accept.id;
      B.cancelBattle(x.cancel.id).catch(() => {}).then(() => B.acceptBattle(x.accept.id))
        .then(() => toast(`You and ${x.accept.aName} challenged each other: the battle starts!`))
        .catch(e => toast(errMsg(e), { type: 'error' }));
    }
    settleHosts(list, t);
    const started = list.filter(b => B.isDuel(b) && b.status === 'active' && b.a === me && t < b.endsAt).sort((p, q) => q.startsAt - p.startsAt)[0];
    if (started && room && room.status === 'live' && room.battleId !== started.id && !linking.has(started.id)) {
      linking.add(started.id);
      const partner = room.link?.uid ? null : { uid: started.b, name: started.bName, avatar: started.bAvatar };
      B.linkRoom(started.id, partner).catch(() => linking.delete(started.id));
    }
    list.filter(b => B.isDuel(b) && b.status === 'active' && t > (b.endsAt || 0) + (B.TAP_WINDOW_MS || 2500) + 30000 && room?.battleId !== b.id && !finishing.has(b.id))
      .forEach(b => { finishing.add(b.id); B.finalizeBattle(b.id).catch(() => {}); });
  }
  /* Battles of three or four hosts: mine starts when everybody has answered; one I'm in shows on my live. */
  function settleHosts(list, t) {
    if (!room || room.status !== 'live') return;
    const once = (key, run) => { if (linking.has(key)) return; linking.add(key); Promise.resolve(run()).catch(e => { toast(errMsg(e), { type: 'error' }); setTimeout(() => linking.delete(key), 5000); }); };
    for (const b of list.filter(HB.isHostBattle)) {
      if (b.status === 'invited' && b.a === me) {
        const waiting = b.invited.length - b.accepted.length - b.declined.length;
        if (!HB.isOpen(b)) once(`old:${b.id}`, () => HB.cancelHosts(b.id));
        else if (!waiting && !b.accepted.length) once(`none:${b.id}`, () => HB.cancelHosts(b.id).then(() => toast('Nobody could battle this time.')));
        else if (!waiting) once(`go:${b.id}`, () => HB.startHostBattle(b.id));
      }
      if (b.status !== 'active' || !HB.stillIn(b).includes(me)) continue;
      if (t < b.endsAt && room.battleId !== b.id) once(b.id, () => HB.joinRoom(b.id));
      if (t > b.endsAt + 30000 && room.battleId !== b.id) once(`end:${b.id}`, () => HB.finishHosts(b.id).catch(() => {}));
    }
  }
  /* Invites a viewer accepted are seated automatically; nobody comes up while three or four hosts battle, they do after it. */
  function seatAccepted() {
    if (!isHost || !room || hostsOnly()) return;
    invites.filter(i => i.kind === 'invite' && i.status === 'accepted' && !room.seats[i.uid]).forEach(i => L.seatGuest(hostUid, i, room).catch(e => toast(errMsg(e), { type: 'error' })));
  }
  /* A guest's camera rests while only the hosts are shown, and comes back as it was. */
  let resting = false;
  function restCamera() {
    const rest = role === 'guest' && hostsOnly();
    if (rest === resting) return;
    if (rest && !stage?.camOn) return;
    resting = rest;
    if (role !== 'guest' || !stage) return;
    stage.setCam(!rest);
    toast(rest ? 'Only the hosts are shown during this battle. Your camera is paused.' : 'Your camera is back on.', { ms: 4500 });
  }
  /* The battle shown on this live. It only draws on the screen: the live's connection (stage)
     is never handed to it, so starting, ending or restarting a battle can't disconnect anyone. */
  function syncBattle(id, kind) {
    if (battleCtl) ro.unobserve(battleCtl.hud);
    battleCtl?.destroy(); battleCtl = null;
    if (!id) { mount(battleLayer); paintStage(); paintBar(); return; }
    battleBanner?.remove();
    if (kind === 'stage') {
      battleCtl = mountStageBattle(battleLayer, { battleId: id, me, isHost,
        onChange: () => { stopBattleIfSideLeft(); paintTray(); paintStage(); paintBar(); },
        onGift: person => openGiftPanel({ uid: person.uid, name: person.name, displayName: person.name, avatar: person.avatar }, { type: 'battle', id: hostUid, battleId: id }),
        onRematch: b => (GB.isGuestBattle(b) ? GB.battleAgain(b, stagePeople()) : SB.rematch(b, stagePeople())),
        // Host vs Guests: New battle opens the setup again (new invitations); Leader big follows the lead.
        onNewBattle: b => SB.closeStageBattle(b.room).then(() => battleSheet()),
        onLead: () => paintStage(),
      });
      battleCtl.kind = 'stage';
      ro.observe(battleCtl.hud); // the stage sits below the score bar: follow its height
    } else if (kind === 'hosts') {
      const drawn = () => { seatAccepted(); paintTray(); paintStage(); paintBar(); if (isHost) paintBattleInvite(); };
      battleCtl = mountHostBattle(battleLayer, { battleId: id, hostUid, isHost, heardHere, getRoom: () => room,
        getLink: uid => (linkCtl?.mutual && linkCtl.partner.uid === uid ? linkCtl : null),
        onActiveChange: drawn, onChange: drawn,
        onGift: target => openGiftPanel(target, { type: 'battle', id: hostUid, battleId: id }),
        onRematch: b => HB.inviteHosts(HB.stillIn(b).filter(u => u !== me).map(u => ({ hostId: u, hostName: b.names[u], hostAvatar: b.avatars[u] })), b.durationSec, { round: (b.round || 1) + 1, prev: b.id, atLeast: 1 }).then(() => toast('Asked everyone to battle again.')),
      });
      battleCtl.kind = 'hosts';
      ro.observe(battleCtl.hud);
    } else {
      // A duel draws on this same stage (the two hosts side by side, co-hosts below them).
      battleCtl = mountBattle(battleLayer, { battleId: id, hostUid, isHost, heardHere, getRoom: () => room,
        getLink: uid => (linkCtl?.mutual && linkCtl.partner.uid === uid ? linkCtl : null),
        // This live is linking to the opponent's (accepting a battle links the lives): wait for it.
        linkIntended: uid => room?.link?.uid === uid,
        onActiveChange: () => { paintTray(); paintStage(); paintBar(); },
        onChange: () => { paintTray(); paintStage(); },
        onLead: () => paintStage(), // Leader big follows the lead; every layout marks the leader
        onGift: (side, target) => openGiftPanel(target, { type: 'battle', id: hostUid, battleId: id, side }),
      });
      battleCtl.kind = 'duel';
      battleCtl.setInvites?.(battleInvites);
      ro.observe(battleCtl.hud);
    }
  }
  /* ── Host vs Guests invitations (room.battleLobby) ── */
  function syncLobby(id) {
    id = id || null;
    if (id !== lobbyId) {
      lobbyUnsub?.(); lobbyUnsub = null; lobby = null; lobbyId = id;
      if (id) lobbyUnsub = GB.watchGuestBattle(id, b => { if (lobbyId === id) { lobby = b; lobbyChanged(); } });
    }
    paintLobby();
  }
  cleanups.push(() => lobbyUnsub?.());
  /** What sending invitations does to the battle on this live: 'none' there is none; 'ended' a
      stage battle's results are on screen (they close as the invitations go out); 'busy' one is
      still running or being decided (the invitations wait for it). */
  const battleState = () => (!room?.battleId ? 'none' : battleCtl?.kind === 'stage' && battleCtl.id === room.battleId && ['ended', 'cancelled'].includes(battleCtl.phase) ? 'ended' : 'busy');
  /** The invitations still open on this live, or null. */
  const openLobby = () => (lobby && lobby.status === 'invited' && room?.battleLobby === lobby.id && !room.battleId ? lobby : null);
  function lobbyChanged() {
    settleLobby();
    paintLobby(); guestPanel?.paint();
  }
  /* Host: invitations that are over come off the live, and another battle starting on this live
     (a challenge with another live, say) withdraws them, so nobody waits for a start that won't come. */
  let lobbySettling = null;
  function settleLobby() {
    if (!isHost || !lobby || !room || room.battleLobby !== lobby.id || lobbySettling === lobby.id) return;
    const over = lobby.status !== 'invited' && room.battleId !== lobby.id;
    const other = lobby.status === 'invited' && room.battleId && room.battleId !== lobby.id;
    if (!over && !other) return;
    lobbySettling = lobby.id;
    (other ? GB.cancelLobby(lobby) : GB.clearLobby(hostUid)).catch(() => {}).finally(() => { lobbySettling = null; });
  }
  /* The host sees the invitations, short (the Battle sheet has them in full); an invited guest
     sees their invitation. Redrawn only when something on it changes. */
  function paintLobby() {
    const open = openLobby();
    const mine = open && !isHost && role === 'guest' && open.invited.includes(me) ? GB.answerOf(open, me) : null;
    const card = !open ? null : isHost ? (guestPanel ? null : 'host') : mine === 'pending' ? 'invite' : mine ? 'answered' : null;
    const people = card === 'host' ? stagePeople() : [];
    const key = card ? JSON.stringify([card, open.id, open.invited, open.accepted, open.declined, open.hostPlays, open.durationSec, people.map(p => p.uid)]) : '';
    // Nothing changed: the card on screen is the one wanted (or none is wanted and none is up).
    if (key === lobbyKey && (card ? lobbyEl?.isConnected : !lobbyEl)) return;
    lobbyKey = key;
    lobbyEl?.remove(); lobbyEl = null;
    if (card === 'host') lobbyEl = lobbyBanner({ lobby: open, people, hostUid, onManage: battleSheet });
    else if (card) lobbyEl = inviteCard({ lobby: open, me, hostName: room.hostName, hostAvatar: room.hostAvatar });
    // An invitation asks at the top, like a stage invite, until it is answered; the rest is docked.
    const docked = card === 'host' || card === 'answered';
    if (lobbyEl) (docked ? lobbyDock : wrap).appendChild(lobbyEl);
    lobbyDock.hidden = !docked;
    relayout();
  }
  /** Everyone on this stage now, host first then by seat. */
  function stagePeople() {
    const seats = Object.entries(room?.seats || {}).map(([uid, s]) => ({ uid, ...s })).sort((a, b) => a.slot - b.slot);
    return [{ uid: hostUid, name: room?.hostName || 'Host', avatar: room?.hostAvatar || '', host: true }, ...seats.map(s => ({ uid: s.uid, name: s.name, avatar: s.avatar || '', slot: s.slot }))];
  }
  /* Co-hosting doesn't depend on a battle, but a battle depends on its people: when guests
     leave or are removed and fewer than two sides are left on stage, the host's app ends the
     battle (cancelled, no winner). Everyone still on stage carries on co-hosting. */
  function stopBattleIfSideLeft() {
    const sb = battleCtl?.kind === 'stage' ? battleCtl : null, b = sb?.battle;
    if (!isHost || !b || b.status !== 'active' || !['countdown', 'live'].includes(sb.phase) || sb.stopping) return;
    const here = new Set(stagePeople().map(p => p.uid));
    if (GB.isGuestBattle(b)) {
      // Host vs Guests: a competitor who left the stage is out of the battle (no result for them).
      sb.leaving ||= new Set();
      for (const u of GB.stillIn(b)) if (!here.has(u) && !sb.leaving.has(u)) {
        sb.leaving.add(u);
        GB.removeCompetitor(b, u).then(() => L.systemLine(hostUid, `${b.names?.[u] || 'A guest'} left the stage and is out of the battle`)).catch(() => sb.leaving.delete(u));
      }
      if (GB.stillIn(b).filter(u => here.has(u)).length >= 2) return;
    } else {
      const sides = new Set(Object.entries(b.teamOf || {}).filter(([uid]) => here.has(uid)).map(([, t]) => t));
      if (sides.size >= 2) return;
    }
    sb.stopping = true;
    SB.cancelStageBattle(b.id).then(() => toast('Battle ended: not enough people left on stage. Co-hosting carries on.'))
      .catch(e => { sb.stopping = false; toast(errMsg(e), { type: 'error' }); });
  }
  /* ── Camera layouts (host) ── */
  const currentLayout = () => ({ key: layoutKey(previewLayout ? previewLayout.key : room?.layout), spot: previewLayout ? previewLayout.spot : room?.spotlight || null });
  const layoutLabel = k => LAYOUTS.find(l => l.key === k)?.label || 'Auto';
  /** A small drawing of a layout for the people on stage now, on this screen's shape (duel: a battle layout, this live's host lit). */
  /* A layout's drawing for the picker. marks (Host vs Guests): { big: the box drawn gold (the
     leader, the featured or crowned one), host: the host's own box (drawn grey), vs }. */
  function layoutThumb(key, n, { duel = false, marks = null } = {}) {
    const b = lastBox?.box || { x: 0, y: 0, w: 390, h: 520 }, aspect = lastBox?.aspect || 9 / 16;
    const { tiles } = arrange(n, { x: 0, y: 0, w: b.w, h: b.h }, aspect, duel ? { duel: { layout: key, lead: 0 } } : { layout: key });
    // Drawn around the boxes themselves, so the arrangement is what shows.
    const x0 = Math.min(...tiles.map(t => t.left)), y0 = Math.min(...tiles.map(t => t.top));
    const w = Math.max(...tiles.map(t => t.left + t.width)) - x0, hh = Math.max(...tiles.map(t => t.top + t.height)) - y0;
    const pad = Math.max(w, hh) * 0.06, sw = Math.max(1.5, Math.max(w, hh) / 46 * 1.6);
    const cls = i => (marks ? (i === marks.host ? 'lt-host' : i === marks.big ? 'lt-big' : 'lt-cam') : i === 0 && (duel || key === 'spotlight' || key === 'host') ? 'lt-big' : 'lt-cam');
    const [a, c] = tiles, vs = marks?.vs && a && c ? `<circle cx="${(a.left + a.width + c.left) / 2}" cy="${a.top + a.height / 2}" r="${Math.max(w, hh) * 0.09}" class="lt-vs"/>` : '';
    return `<svg viewBox="${Math.round(x0 - pad)} ${Math.round(y0 - pad)} ${Math.round(w + 2 * pad)} ${Math.round(hh + 2 * pad)}" width="46" height="46" preserveAspectRatio="xMidYMid meet" aria-hidden="true">`
      + `<rect x="${Math.round(x0 - pad)}" y="${Math.round(y0 - pad)}" width="${Math.round(w + 2 * pad)}" height="${Math.round(hh + 2 * pad)}" rx="${Math.round(pad * 1.5)}" class="lt-bg"/>`
      + tiles.map((t, i) => [t, i]).sort((x, y) => (x[0].z || 0) - (y[0].z || 0)).map(([t, i]) => `<rect x="${t.left + sw / 2}" y="${t.top + sw / 2}" width="${Math.max(1, t.width - sw)}" height="${Math.max(1, t.height - sw)}" rx="${Math.round(sw)}" class="${cls(i)}"/>`).join('') + vs + '</svg>';
  }
  /* A Host vs Guests layout's drawing for n competitors: the host's own box where the layout puts
     it while they only host, the big or crowned box gold, the VS badge. */
  function guestThumb(l, n, plays) {
    const sp = guestSpec(l.key), hostIn = !plays && ['row', 'float', 'top'].includes(sp.host), count = n + (hostIn ? 1 : 0);
    const marks = { big: sp.spot || l.key === 'leader' || l.key === 'host' ? (hostIn && sp.host === 'row' ? 1 : 0) : null, host: !hostIn ? null : sp.host === 'row' ? 0 : count - 1, vs: sp.vs && n === 2 };
    return layoutThumb(l.plan, count, { marks });
  }
  /* Framing: the host moves one person's picture in its box (when the box crops it), for
     everyone. Shown at once on this phone; saved a moment after the last tap. */
  const FRAME_STEP = 10;
  function nudgeFraming(uid, dx, dy) {
    const cur = framingNow()[uid] || FOCUS;
    framingLocal[uid] = { x: Math.max(0, Math.min(100, cur.x + dx)), y: Math.max(0, Math.min(100, cur.y + dy)) };
    relayout(); trayKey = ''; paintTray();
    clearTimeout(framingT); framingT = setTimeout(saveFraming, 400);
  }
  async function saveFraming() {
    for (const [uid, pos] of Object.entries(framingLocal)) {
      try { await L.setFraming(hostUid, uid, pos); } catch (e) { toast(errMsg(e), { type: 'error' }); }
      if (framingLocal[uid] === pos) delete framingLocal[uid];
    }
  }
  function resetFraming(uid) {
    clearTimeout(framingT); delete framingLocal[uid];
    L.setFraming(hostUid, uid, null).catch(e => toast(errMsg(e), { type: 'error' }));
    relayout(); trayKey = ''; paintTray();
  }
  cleanups.push(() => { clearTimeout(framingT); if (Object.keys(framingLocal).length && room?.status === 'live') saveFraming(); });
  /* Open from the picker's Framing button or a guest's ⋯ menu: whose picture, then the arrows. */
  function framingRow(people) {
    const who = people.find(p => p.uid === framingFor);
    if (!who) return null;
    const pos = framingNow()[who.uid] || FOCUS;
    // The host's own picture is mirrored on their phone: left and right follow what they see.
    const flip = who.uid === me ? -1 : 1;
    const move = (dir, label, dx, dy) => h('button.lt-move', { type: 'button', 'data-frame-move': dir, 'aria-label': label, title: label, onclick: () => nudgeFraming(who.uid, dx * flip, dy) }, { up: '↑', down: '↓', left: '←', right: '→' }[dir]);
    return h('div.lt-frame', { 'data-framing': who.uid },
      h('div.lt-spot', h('span.tiny.muted', 'Framing:'),
        people.map(p => h(`button.chip${framingFor === p.uid ? '.on' : ''}`, { type: 'button', 'data-frame-pick': p.uid, onclick: () => { framingFor = p.uid; trayKey = ''; paintTray(); } }, p.name))),
      h('div.lt-frame-ctl',
        h('span.tiny.muted.truncate', { 'data-frame-pos': `${Math.round(pos.x)},${Math.round(pos.y)}` }, `Move ${who.name}'s picture in its box`),
        move('up', 'Show more of the top', 0, -FRAME_STEP), move('down', 'Show more of the bottom', 0, FRAME_STEP),
        move('left', 'Show more of the left', -FRAME_STEP, 0), move('right', 'Show more of the right', FRAME_STEP, 0),
        h('button.chip', { type: 'button', 'data-frame-reset': who.uid, onclick: () => resetFraming(who.uid) }, 'Reset')));
  }
  function paintTray() {
    const n = room ? Math.min(CLOUD_STAGE, 1 + Object.keys(room.seats).length) + linkedPeople().length + theirGuests().length : 1;
    const duel = battleCtl?.kind === 'duel' && battleCtl.active;
    const show = isHost && trayOpen && room?.status === 'live' && !hostsOn() && (duel || n >= 2);
    const wasHidden = layoutTray.hidden;
    layoutTray.hidden = !show;
    if (!show) { trayKey = ''; mount(layoutTray); if (!wasHidden) relayout(); return; }
    if (duel) return paintBattleTray();
    if (guestBattle()) return paintGuestTray();
    const battling = battleCtl?.kind === 'stage' && battleCtl.active;
    const applied = layoutKey(room.layout), cur = currentLayout(), spotNow = cur.spot || hostUid;
    const onStage = [...stagePeople(), ...linkedPeople()];
    if (framingFor && !onStage.some(p => p.uid === framingFor)) framingFor = null;
    // Redraw only when something it shows changed (not on every flame / viewer count), so a
    // tap never lands on a button that is being replaced.
    const key = JSON.stringify([n, battling, applied, room.spotlight, previewLayout, lastBox?.k, onStage.map(p => p.uid + p.name), framingFor, framingFor && framingNow()[framingFor]]);
    if (key === trayKey) return;
    trayKey = key;
    const repaint = () => { trayKey = ''; paintTray(); paintStage(); };
    const same = p => p.key === applied && (p.key !== 'spotlight' || (p.spot || hostUid) === (room.spotlight || hostUid));
    const preview = p => { previewLayout = same(p) ? null : p; repaint(); };
    mount(layoutTray,
      h('div.lt-head', h('b', 'Camera layout'),
        h('span.tiny.muted.truncate', { 'data-layout-note': '1' }, battling ? 'Battle on: the teams keep their places until it ends.' : previewLayout ? 'Preview: only you see this until you apply it.' : `${n} on stage · everyone sees the layout you apply`),
        h('div.grow'),
        h(`button.chip.lt-frame-btn${framingFor ? '.on' : ''}`, { type: 'button', 'data-framing-btn': '1', title: 'Move a picture in its box', onclick: () => { framingFor = framingFor ? null : (onStage.find(p => p.uid !== hostUid) || onStage[0]).uid; trayKey = ''; paintTray(); } }, raw(icon('cam', 13)), 'Framing'),
        h('button.lt-x', { 'aria-label': 'Close layouts', 'data-layout-close': '1', onclick: () => { trayOpen = false; previewLayout = null; framingFor = null; repaint(); paintBar(); } }, raw(icon('close', 16)))),
      h('div.lt-row', LAYOUTS.map(l => h(`button.lt-opt${l.key === applied ? '.on' : ''}${previewLayout?.key === l.key ? '.preview' : ''}`,
        { type: 'button', 'data-layout-pick': l.key, title: l.hint, disabled: battling, onclick: () => preview({ key: l.key, spot: l.key === 'spotlight' ? spotNow : null }) },
        raw(layoutThumb(l.key, n)), h('span', l.label)))),
      cur.key === 'spotlight' && !battling ? h('div.lt-spot', h('span.tiny.muted', 'Big camera:'),
        onStage.map(p => h(`button.chip${spotNow === p.uid ? '.on' : ''}`, { type: 'button', 'data-spot-pick': p.uid, onclick: () => preview({ key: 'spotlight', spot: p.uid }) }, p.name))) : null,
      framingRow(onStage),
      previewLayout ? h('div.lt-actions',
        h('button.btn.btn-sm', { 'data-layout-cancel': '1', onclick: () => { previewLayout = null; repaint(); } }, 'Cancel'),
        h('button.btn.btn-sm.btn-primary', { 'data-layout-apply': '1', onclick: async e => {
          const p = previewLayout; e.currentTarget.disabled = true;
          try { await L.setLayout(hostUid, p.key, p.key === 'spotlight' ? p.spot || hostUid : null); previewLayout = null; toast(`Layout: ${layoutLabel(p.key)}`); }
          catch (x) { toast(errMsg(x), { type: 'error' }); }
          repaint();
        } }, `Apply ${layoutLabel(previewLayout.key)}`)) : null);
    relayout();
  }
  /* Host vs Guests battle layouts (ui/stage-layout.js GUEST_LAYOUTS): those that fit the
     competitors still in it (Large host only while the host battles); a tap applies one for
     everyone on this live (room.guestLayout). Featured and Champion add who goes in the big or
     crowned box (room.guestSpot). */
  function paintGuestTray() {
    const sb = battleCtl, b = sb.battle, plays = !!b?.hostPlays, n = Math.max(2, GB.stillIn(b).length);
    const list = GUEST_LAYOUTS.filter(l => guestFits(l, plays, n));
    const applied = guestLayoutKey(room.guestLayout, plays, n), spot = guestSpec(applied).spot;
    const comp = spot ? stagePeople().filter(p => sb.competing(p.uid)) : [];
    const key = JSON.stringify(['guests', applied, plays, n, lastBox?.k, spot && sb.spot, comp.map(p => p.uid + p.name)]);
    if (key === trayKey) return;
    trayKey = key;
    mount(layoutTray,
      h('div.lt-head', h('b', 'Battle layout'),
        h('span.tiny.muted.truncate', { 'data-layout-note': '1' }, `${n} battling · everyone on your live sees the layout you pick`),
        h('div.grow'),
        h('button.lt-x', { 'aria-label': 'Close layouts', 'data-layout-close': '1', onclick: () => { trayOpen = false; trayKey = ''; paintTray(); paintStage(); paintBar(); } }, raw(icon('close', 16)))),
      h('div.lt-row', list.map(l => h(`button.lt-opt${l.key === applied ? '.on' : ''}`, { type: 'button', 'data-guest-layout-pick': l.key, title: `${l.label}: ${l.hint}`, 'aria-label': l.label, 'aria-pressed': String(l.key === applied), onclick: async e => {
        if (l.key === guestLayoutKey(room.guestLayout, plays, n)) return;
        e.currentTarget.disabled = true;
        try { await L.setGuestLayout(hostUid, l.key); toast(`Battle layout: ${l.label}`); } catch (x) { toast(errMsg(x), { type: 'error' }); }
        trayKey = ''; paintTray();
      } }, raw(guestThumb(l, n, plays)), h('span', l.short || l.label)))),
      // Featured / Champion: who is in the big or crowned box (everyone sees the host's pick).
      comp.length ? h('div.lt-spot', { 'data-guest-spot-row': spot }, h('span.tiny.muted', spot === 'champion' ? 'Champion:' : 'Big box:'),
        comp.map(p => h(`button.chip${sb.spot === p.uid ? '.on' : ''}`, { type: 'button', 'data-guest-spot': p.uid, 'aria-pressed': String(sb.spot === p.uid), onclick: async e => {
          if (sb.spot === p.uid) return;
          // (the button kept: after the wait the event no longer has it)
          const btn = e.currentTarget; btn.disabled = true;
          try { await L.setGuestSpot(hostUid, sb.id, p.uid); } catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
        } }, p.name))) : null);
    relayout();
  }
  /* Host vs host battle layouts (ui/stage-layout.js BATTLE_LAYOUTS): a tap applies one for
     everyone on this live (room.battleLayout). The other live has its own. */
  function paintBattleTray() {
    const applied = battleLayoutKey(room.battleLayout);
    const key = JSON.stringify(['duel', applied, lastBox?.k]);
    if (key === trayKey) return;
    trayKey = key;
    mount(layoutTray,
      h('div.lt-head', h('b', 'Battle layout'),
        h('span.tiny.muted.truncate', { 'data-layout-note': '1' }, 'Everyone on your live sees the layout you pick'),
        h('div.grow'),
        h('button.lt-x', { 'aria-label': 'Close layouts', 'data-layout-close': '1', onclick: () => { trayOpen = false; trayKey = ''; paintTray(); paintStage(); paintBar(); } }, raw(icon('close', 16)))),
      h('div.lt-row', BATTLE_LAYOUTS.map(l => h(`button.lt-opt${l.key === applied ? '.on' : ''}`, { type: 'button', 'data-battle-layout-pick': l.key, title: l.hint, 'aria-pressed': String(l.key === applied), onclick: async e => {
        if (l.key === battleLayoutKey(room.battleLayout)) return;
        e.currentTarget.disabled = true;
        try { await L.setBattleLayout(hostUid, l.key); toast(`Battle layout: ${l.label}`); } catch (x) { toast(errMsg(x), { type: 'error' }); }
        trayKey = ''; paintTray();
      } }, raw(layoutThumb(l.key, 2, { duel: true })), h('span', l.label)))));
    relayout();
  }
  const endCurrentBattle = () => (room?.battleKind === 'stage' ? SB.cancelStageBattle(room.battleId) : B.cancelBattle(room.battleId));
  /** Gifts to someone battling on this stage are battle gifts while it runs (shown and recorded
      with their team; they never change the score, which counts taps only). */
  function giftContext(uid) {
    const sb = battleCtl?.kind === 'stage' ? battleCtl : null;
    if (sb?.battle?.teamOf?.[uid] && ['countdown', 'live'].includes(sb.phase)) return { type: 'battle', id: hostUid, battleId: sb.id };
    return { type: 'live', id: hostUid };
  }

  /* ── Audio unlock (autoplay policies) ── */
  let unlockBtn = null;
  function showAudioUnlock() {
    if (unlockBtn) return;
    unlockBtn = h('button.btn.btn-primary.audio-unlock', { onclick: async () => { await stage?.startAudio(); unlockBtn.remove(); unlockBtn = null; } }, raw(icon('volume', 18)), 'Tap to hear the live');
    wrap.appendChild(unlockBtn);
  }

  /* ── End / leave ── */
  function showEnded(r) {
    if (ended) return; ended = true; dropCamera(); wrap.dataset.myRole = ''; letSleep(); auto.destroy(); reader.destroy();
    mod.clear();
    recorder?.close({ sheet: true });
    stage?.disconnect(); battleCtl?.destroy();
    mount(overlay, h('div.room-ended', h('div.col.gap', { style: { alignItems: 'center' } },
      r && r.engine && r.engine !== 'livekit' ? null : avatar({ displayName: r?.hostName || 'Legend', avatar: r?.hostAvatar }, 'xl', { ring: true }),
      h('h2.display', 'This live has ended'),
      r?.endedBy === 'admin' ? h('p.muted', { 'data-ended-by-admin': '1' }, 'It was ended by the LEGENDS team.') : null,
      r?.endedBy === 'moderator' ? endedByModerator(r) : null,
      r && r.engine !== 'livekit' && r.status === 'live' ? h('a.btn', { href: L.roomHref(r) }, 'Open in classic player') : null,
      h('div.row.gap', h('button.btn', { onclick: () => navigate('/live-feed') }, 'Live Feed'), r ? h('button.btn.btn-primary', { onclick: () => navigate(`/legend/${hostUid}`) }, 'View Legend File') : null))));
  }
  /* A moderator the host trusts with it ended the live (emergency shutdown): the host sees who, when
     and why, from the history; everyone else only that the moderators did. */
  function endedByModerator(r) {
    const box = h('div', { 'data-ended-by-moderator': '1' }, h('p.muted', isHost ? 'A moderator you trust with the emergency shutdown ended it.' : mod.M.endedByMe ? `You ended it. ${r.hostName} was told when and why.` : 'It was ended by the moderators of this live.'));
    if (!isHost) return box;
    const paint = e => mount(box,
      e ? h('div.notice.info', { style: { textAlign: 'left' } }, h('div', h('b', { 'data-ended-who': '1' }, `${e.by?.name || 'A moderator'}${e.by?.username ? ` (@${e.by.username})` : ''}`), ` ended your live on ${new Date(e.atMs).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`,
        h('div', { 'data-ended-why': '1' }, `Reason: ${e.reason || '—'}`), h('div.small', 'Everyone was disconnected. Your gifts, finished battles and statistics are kept, and you can go live again.')))
        : h('p.muted', 'A moderator you trust with the emergency shutdown ended it. Your gifts, finished battles and statistics are kept.'),
      h('button.btn.btn-sm', { style: { marginTop: '10px' }, 'data-mod-history-open': '1', onclick: () => openTeamSheet(me, { tab: 'history' }) }, raw(icon('history', 16)), 'Moderation history'));
    paint(null);
    if (r.endedLog) logEntry(hostUid, r.endedLog).then(e => { if (!e) return; paint(e); toast(`${e.by?.name || 'A moderator'} ended your live. Reason: ${e.reason || '—'}`, { ms: 9000 }); }).catch(e => console.warn('[moderators] who ended it', e.code || e.message));
    return box;
  }
  /* ── Removed or blocked by the moderators ── everything of this live stops on this phone; only its
     document is still followed, so someone who is let back in can return. The phones that send
     video refuse this one as well (media.js policy.isRefused). */
  function showOut(o) {
    out = o; ended = true; wrap.dataset.myRole = '';
    mod.clear();
    for (const f of cleanups.splice(0)) if (f !== stopRoom) { try { f(); } catch {} }
    cleanups.push(stopRoom);
    stage?.disconnect(); stage = null; battleCtl?.destroy(); battleCtl = null; linkCtl?.destroy(); linkCtl = null;
    participants = []; syncAudio();
    inviteBanner?.remove(); unlockBtn?.remove(); closeAllSheets();
    wrap.classList.add('is-out');
    paintOut();
  }
  function stillOut(r) {
    const mine = r?.removed[me], back = out.block && !mine && r?.status === 'live';
    if (!!back === !!out.back) return;
    out = { ...out, back }; paintOut();
  }
  function paintOut() {
    const name = room?.hostName || 'this Legend', { block, back, reason } = out;
    mount(overlay, h('div.room-ended', { 'data-removed': back ? 'back' : block ? 'block' : 'remove' }, h('div.col.gap', { style: { alignItems: 'center', maxWidth: '420px' } },
      h(`span.out-ico${back ? '.ok' : ''}`, raw(icon(back ? 'check' : block ? 'block' : 'logout', 34))),
      h('h2.display', back ? 'You can come back in' : block ? 'You\'re blocked from this live' : 'You were removed from this live'),
      h('p.muted', back ? `The moderators of ${name}'s live let you back in.` : block ? `You can't come back to this live. ${name}'s next lives are open to you again.` : 'The moderators of this live removed you. You can come back later if you follow the rules.'),
      reason && !back ? h('p.small', { 'data-reason': '1' }, `Reason: ${reason}`) : null,
      h('div.row.gap', h('button.btn', { onclick: () => navigate('/live-feed') }, 'Live Feed'), back ? h('button.btn.btn-primary', { 'data-come-back': '1', onclick: () => navigate(`/live/${hostUid}`) }, 'Watch the live') : null))));
  }
  async function endLive() {
    if (!(await confirmSheet({ title: 'End your live?', message: 'Everyone on stage and watching will be disconnected.', confirm: 'End live', danger: true }))) return;
    recorder?.close({ sheet: true }); // the save sheet stays open on the next screen
    if (room?.battleId) await endCurrentBattle().catch(() => {});
    if (openLobby()) await GB.cancelLobby(openLobby()).catch(() => {});
    await L.endRoom(hostUid);
    navigate(`/legend/${me}`, { replace: true });
  }
  async function leave() {
    if (isHost && room?.status === 'live') return endLive();
    if (role === 'guest') await L.leaveSeat(hostUid).catch(() => {});
    navigate('/live-feed');
  }

  paintBar();
  return () => {
    // A host leaving the room screen ends the broadcast (and its recording, offering to save it).
    recorder?.close({ sheet: true });
    if (isHost && room?.status === 'live' && !ended) { if (room.battleId) endCurrentBattle().catch(() => {}); L.endRoom(hostUid); }
    cleanups.forEach(f => { try { f(); } catch {} });
    mod.destroy();
    dfSheet?.close();
    battleCtl?.destroy(); linkCtl?.destroy(); cancelSentLink();
    if (role === 'guest') L.leaveSeat(hostUid).catch(() => {});
    if (myInvite?.status === 'pending' && myInvite.kind === 'request') L.cancelInvite(hostUid, me);
    stage?.disconnect();
    for (const [t, a] of audioEls) { try { t.detach(a); } catch {} a.remove(); }
    audioEls.clear(); videoEls = new WeakMap();
  };
}
