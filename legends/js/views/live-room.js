/**
 * LIVE ROOM — phone-to-phone video stage (host + up to 5 co-hosts), chat, flames,
 * gifts, moderation, co-host invites/requests, Live Battles (stage battles between the people
 * on this stage, services/battle-session.js, and duels with another live), and THE DAILY FLAME
 * (viewers' once-a-day loyalty flame for the host, with 60 levels per creator).
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { APP } from '../core/config.js';
import * as L from '../services/live.js';
import * as B from '../services/battles.js';
import { LiveStage, LiveUnavailableError, MAX_VIDEO_VIEWERS } from '../services/media.js';
import { avatar, followButton, empty, userRow } from '../ui/components.js';
import { openSheet, actionSheet, confirmSheet } from '../ui/sheet.js';
import { openGiftPanel, playGiftFx } from '../ui/gifts-ui.js';
import { reportSheet } from '../ui/post-actions.js';
import { searchUsers } from '../services/users.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import { mountBattle } from '../ui/battle-ui.js';
import { mountStageBattle } from '../ui/stage-battle-ui.js';
import * as SB from '../services/battle-session.js';
import { layoutStage, arrange, LAYOUTS, layoutKey } from '../ui/stage-layout.js';
import { mountLink } from '../ui/live-link.js';
import * as DFS from '../services/daily-flame.js';
import * as DF from '../../shared/daily-flame.js';
import { dailyFlameButton, openDailyFlamePanel, openCommunitySheet, levelChip, styleName, dfChatLine, flameArrival, levelUpBanner, flameSvg } from '../ui/daily-flame-ui.js';
import { liveRecorder } from '../ui/replay-live.js';
import { recBadge } from '../ui/replay-ui.js';

const LAYOUT_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="11" height="18" rx="2"/><rect x="16" y="3" width="5" height="8" rx="1.5"/><rect x="16" y="13" width="5" height="8" rx="1.5"/></svg>';

export async function render(root, { params }) {
  const hostUid = params.hostUid;
  const me = store.get().user.uid;
  const isHost = hostUid === me;
  const cleanups = [];
  let room = null, role = null, stage = null, connecting = false, participants = [], videoNote = '', ended = false;
  let lastFlames = null, presence = [], battleCtl = null, myInvite = null, invites = [], incomingBattles = [];
  let dfMember = null, dfCfg = DFS.config(), dfToday = 0, dfError = null, dfSheet = null;

  /* ── DOM ── */
  const stageEl = h('div.stage.n1', { 'aria-label': 'Live stage' });
  const chatEl = h('div.room-chat', { 'aria-live': 'polite' });
  const viewersChip = h('span.pill.pill-dark', { 'data-viewers': '1' }, raw(icon('eye', 12)), '0');
  // Gifts received in this live (counted by the Worker; TEST gifts included, they move no coins).
  const giftsChip = h('span.pill.pill-dark', { 'data-gift-count': '1', title: 'Gifts this live' }, raw(icon('gift', 12)), '0');
  const hostChip = h('div.host-chip');
  const topRight = h('div.row.gap-sm');
  const bar = h('div.room-bar');
  const tools = h('div.room-tools', { 'aria-label': 'Live tools' });
  const overlay = h('div');
  const battleLayer = h('div', { style: { display: 'contents' } });
  const wrap = h('div.room', stageEl, battleLayer,
    h('div.room-top', hostChip, viewersChip, giftsChip, h('div.grow'), topRight,
      h('button.round-btn', { 'aria-label': 'Leave live', 'data-leave': '1', onclick: leave }, raw(icon('close', 20)))),
    chatEl, tools, bar, overlay);
  // Host only: the camera layout picker (preview on this phone, Apply syncs it to everyone).
  const layoutTray = h('div.layout-tray', { 'data-layout-tray': '1', hidden: true });
  wrap.insertBefore(layoutTray, overlay);
  let previewLayout = null, trayOpen = false, prevSeats = 0, lastBox = null, trayKey = '';
  // Co-hosting with another live: the link on screen, invites to me, the invite I sent.
  let linkCtl = null, linkInvites = [], sentLink = null;
  const duelOn = () => battleCtl?.kind === 'duel' && battleCtl.active;
  const linkAudio = () => (linkCtl?.mutual && !duelOn() ? linkCtl.audio() : []);
  root.append(wrap);

  /* ── Live replay (host): records the stage on this phone, see ui/replay-live.js ── */
  const recorder = isHost ? liveRecorder({
    root: wrap, hostUid, getRoom: () => room,
    // My microphone, every co-host who can be heard, and a battle opponent.
    getAudioTracks: () => [stage?.local?.audio, ...participants.filter(p => !p.isLocal && p.audio).map(p => p.audio.mediaStreamTrack), ...(battleCtl?.audioTracks?.() || []), ...linkAudio().map(a => a.mediaStreamTrack)].filter(Boolean),
    onChange: () => { if (room && !ended) paintHost(); },
  }) : null;

  let seenGift = new Set(), seenDf = new Set(), firstChat = true, lastMsgs = [], chatSince = null;
  // The chat collection is per host and outlives a broadcast: only show this live's lines.
  const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : null);
  function paintChat() {
    const since = chatSince;
    const msgs = since == null ? lastMsgs : lastMsgs.filter(m => ms(m.createdAt) == null || ms(m.createdAt) >= since - 5000);
    mount(chatEl, ...msgs.slice(-60).map(chatLine));
    chatEl.scrollTop = chatEl.scrollHeight;
  }
  /* ── Room doc ── */
  cleanups.push(L.watchRoom(hostUid, r => {
    const prev = room; room = r;
    if (!r || r.status !== 'live' || r.engine !== 'livekit' || (!isHost && L.isStale(r))) return showEnded(r);
    const since = ms(r.startedAt);
    if (since !== chatSince) { chatSince = since; paintChat(); }
    paintHost();
    if (prev && lastFlames != null && r.flames > lastFlames) floatFlames(Math.min(8, r.flames - lastFlames));
    lastFlames = r.flames;
    mount(viewersChip, raw(icon('eye', 12)), fmtNum(r.viewers));
    mount(giftsChip, raw(icon('gift', 12)), fmtNum(r.giftCount || 0));
    const nextRole = isHost ? 'host' : r.seats[me] ? 'guest' : 'viewer';
    if (nextRole !== role) switchRole(nextRole, role);
    if (role === 'guest') applyForceMute(!!r.seats[me]?.forceMuted);
    wrap.dataset.liveMode = L.liveMode(r);
    if ((r.link?.uid || null) !== (linkCtl?.partner.uid || null)) syncLink(r.link);
    if ((r.battleId || null) !== (battleCtl?.id || null)) syncBattle(r.battleId, r.battleKind);
    stopBattleIfSideLeft();
    stage?.reconcile?.(); // seats changed → who may send video changed
    if (isHost) {
      // Co-hosting starts → offer the layouts; back to a solo live → put them away.
      const n = Object.keys(r.seats).length + (r.link ? 1 : 0);
      if (!prevSeats && n) trayOpen = true;
      if (!n) { trayOpen = false; previewLayout = null; }
      prevSeats = n;
    }
    paintTray(); paintStage(); paintBar();
    recorder?.sync(r);
  }));

  /* ── Host heartbeat: rooms without one for 3 min are treated as ended ── */
  if (isHost) {
    L.heartbeat(hostUid);
    const hb = setInterval(() => L.heartbeat(hostUid), 45000);
    const onHide = () => { if (room?.status === 'live') L.endRoom(hostUid); };
    window.addEventListener('pagehide', onHide);
    cleanups.push(() => { clearInterval(hb); window.removeEventListener('pagehide', onHide); });
  }

  /* ── Presence & viewer count ── */
  cleanups.push(L.joinPresence(hostUid));
  let countT;
  cleanups.push(L.watchPresence(hostUid, list => {
    presence = list;
    if (isHost) { clearTimeout(countT); countT = setTimeout(() => L.publishViewerCount(hostUid, Math.max(0, list.filter(p => p.uid !== me).length)), 1500); }
  }));

  /* ── Chat ── */
  cleanups.push(L.watchChat(hostUid, msgs => {
    lastMsgs = msgs; paintChat();
    msgs.filter(m => m.type === 'gift').forEach(m => {
      if (seenGift.has(m.id)) return; seenGift.add(m.id);
      if (!firstChat && m.userId !== me) playGiftFx(m.giftId, m.name, { username: m.username, test: !!m.test });
    });
    // Daily Flames landing in this live (the sender sees their own celebration in the panel).
    let freshDf = false;
    msgs.filter(m => m.type === 'dailyFlame').forEach(m => {
      if (seenDf.has(m.id)) return; seenDf.add(m.id);
      if (firstChat) return;
      freshDf = true;
      if (m.userId === me) return;
      flameArrival(wrap, m, dfCfg);
      if (m.level > m.fromLevel) levelUpBanner(wrap, m);
    });
    if (isHost && freshDf) refreshDfCount();
    firstChat = false;
  }));
  function chatLine(m) {
    if (m.type === 'system') return h('div.chat-line.system', m.text);
    // A TEST gift (free, moved no coins) shows a TEST tag in place of a coin amount.
    if (m.type === 'gift') return h(`div.chat-line.gift${m.test ? '.test' : ''}`, { 'data-gift-line': m.giftId || '' }, h('b', m.name),
      m.username ? h('span.chat-at', `@${m.username}`) : null, `sent ${m.giftName || 'a gift'} `,
      m.test ? h('span.test-pill', 'TEST') : h('span.coin', `${m.coins || ''}`));
    if (m.type === 'dailyFlame') return dfChatLine(m, dfCfg, () => chatUserMenu(m));
    // A Daily Flame level (checked by the rules) unlocks a chat badge and name colours with this host.
    const perks = m.dfLevel ? DF.perksFor(m.dfLevel, dfCfg) : null;
    return h('div.chat-line', { 'data-chat': m.id }, perks?.chatBadge ? levelChip(m.dfLevel) : null,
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
      getState: () => ({ live: !!room && room.status === 'live' && !ended, muted: !!room?.mutedUids.includes(me) }),
    });
  }
  async function refreshDfCount() {
    try { dfToday = await DFS.todayCount(me); paintBar(); } catch (e) { console.warn('[daily-flame] count', e.code || e.message); }
  }

  /* ── Host: co-host invites/requests ── */
  if (isHost) {
    cleanups.push(L.watchInvites(hostUid, list => {
      invites = list;
      // Invites a viewer accepted are seated automatically.
      list.filter(i => i.kind === 'invite' && i.status === 'accepted').forEach(i => {
        if (room && !room.seats[i.uid]) L.seatGuest(hostUid, i, room).catch(e => toast(errMsg(e), { type: 'error' }));
      });
      paintBar();
    }));
    cleanups.push(B.watchBattleInvites(me, list => {
      incomingBattles = list.filter(b => b.status === 'invited' && b.b === me);
      // Challenger: opponent accepted → link the battle to my room.
      list.filter(b => b.kind !== 'stage' && b.status === 'active' && b.a === me && room?.battleId !== b.id).forEach(b => B.linkRoom(b.id).catch(() => {}));
      paintBattleInvite();
    }));
    cleanups.push(L.watchLinkInvites(me, list => { linkInvites = list; paintBattleInvite(); }));
  } else {
    cleanups.push(L.watchMyInvite(hostUid, me, inv => { myInvite = inv; paintInviteBanner(); paintBar(); }));
  }

  /* ── Role switching (viewer ↔ guest) and the video connection ── */
  async function switchRole(next, prev) {
    role = next;
    if (prev === 'guest' && next === 'viewer') toast('You left the stage.');
    if (next === 'guest') toast('You\'re on stage!', { type: 'success' });
    await connect(next !== 'viewer');
  }
  async function connect(publish) {
    if (connecting) { connect.pending = publish; return; }
    connecting = true; videoNote = 'Connecting…'; paintStage();
    try {
      stage?.disconnect();
      const st = stage = new LiveStage({
        onUpdate: p => { if (stage === st) { participants = p; paintStage(); } },
        onState: s => {
          if (stage !== st) return;
          if (s === 'audio-blocked') showAudioUnlock();
          if (s === 'connected') videoNote = '';
          if (s === 'full') videoNote = `This live is full — video is limited to ${MAX_VIDEO_VIEWERS} viewers. You can still chat.`;
          paintStage();
        },
        // Only the host and seated co-hosts may send video; a force-muted co-host isn't heard.
        policy: {
          isPublisher: uid => uid === hostUid || !!room?.seats?.[uid],
          isMuted: uid => !!room?.seats?.[uid]?.forceMuted,
        },
      });
      await stage.connect(L.roomNameFor(hostUid), { publish });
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

  function applyForceMute(on) {
    if (on && stage?.micOn) { stage.setMic(false); toast('The host muted your microphone.'); }
  }

  /* ── Stage rendering: adapts to 1–6 participants ── */
  // Keyed by the Track object, not its sid: publication sids survive a reconnect
  // (viewer ↔ guest), but the old Track objects are dead after it.
  let videoEls = new WeakMap();
  const audioEls = new Map(); // Track → <audio>
  function attachVideo(container, track, mirror) {
    let v = videoEls.get(track);
    if (!v) {
      v = track.attach(); v.muted = true; v.playsInline = true; videoEls.set(track, v);
      // The tile's shape follows the camera's, so lay out again once its size is known / changes.
      v.addEventListener('loadedmetadata', relayout); v.addEventListener('resize', relayout);
    }
    container.classList.toggle('mirror', !!mirror);
    container.prepend(v);
    if (v.paused) v.play().catch(() => {}); // moving a <video> in the DOM can pause it
  }
  function syncAudio() {
    const live = new Set([...participants.map(p => p.audio), ...linkAudio()].filter(Boolean));
    for (const t of live) if (!audioEls.has(t)) { const a = t.attach(); a.hidden = true; document.body.appendChild(a); audioEls.set(t, a); }
    for (const [t, a] of audioEls) if (!live.has(t)) { try { t.detach(a); } catch {} a.remove(); audioEls.delete(t); }
  }
  function paintStage() {
    if (!room || ended) return;
    // Remote audio tracks must be attached to play (also while a battle covers the stage).
    syncAudio();
    // A duel with another live shows its split screen instead of this stage.
    if (battleCtl?.kind === 'duel' && battleCtl.active) { stageEl.classList.add('hidden'); battleCtl.refresh(); return; }
    stageEl.classList.remove('hidden');
    const seats = Object.entries(room.seats).map(([uid, s]) => ({ uid, ...s })).sort((a, b) => a.slot - b.slot);
    const everyone = [...[{ uid: hostUid, name: room.hostName, avatar: room.hostAvatar, host: true }, ...seats].slice(0, APP.maxSeats), ...linkedPeople()];
    // A stage battle only re-orders and decorates the tiles (teams side by side); nobody's
    // connection changes. People on stage who aren't battling sit on the bench.
    const sb = battleCtl?.kind === 'stage' && battleCtl.active ? battleCtl : null;
    // The host's layout (or their preview of one) when no battle is running; a battle keeps its
    // team columns and the layout comes back when it ends. Changing it only moves tiles.
    const lay = currentLayout();
    let main = everyone;
    if (!sb && lay.key === 'spotlight') { const spot = everyone.find(p => p.uid === lay.spot) || everyone[0]; main = [spot, ...everyone.filter(p => p !== spot)]; }
    const { main: people, bench, team } = sb ? sb.arrange(everyone) : { main, bench: [] };
    const ordered = [...people, ...bench];
    stageEl.className = `stage n${ordered.length}${ordered.length > 1 ? ' fit' : ''}${sb ? ' battling' : ''}`;
    const pmap = new Map(participants.map(p => [p.identity, p]));
    const lp = linkCtl?.mutual ? linkCtl.participant() : null;
    if (lp) pmap.set(lp.identity, lp);
    const tiles = ordered.map((person, i) => {
      const p = pmap.get(person.uid);
      // data-rec*: what the host's live replay recording draws (media/stage-recorder.js).
      const tile = h(`div.tile-live${p?.speaking ? '.speaking' : ''}`, { 'data-seat': person.uid, 'data-slot': String(person.host ? 0 : person.slot), 'data-rec': 'bg', 'data-rec-fill': '#081329' });
      if (p?.video) attachVideo(tile, p.video, p.isLocal);
      else {
        const av = avatar({ displayName: person.name, avatar: person.avatar }, people.length > 2 ? 'lg' : 'xl', { ring: true });
        Object.assign((av.querySelector('.av') || av).dataset, { rec: '', recFill: '#1a3a6e' });
        tile.appendChild(h('div.tl-ph', h('div.col.gap-sm', { style: { alignItems: 'center' } }, av,
          h('span.tiny.muted', { 'data-rec': '' }, !p ? (videoNote && person.uid === hostUid ? videoNote : (person.host ? 'Connecting…' : 'Joining stage…')) : p.camOn ? 'Loading video…' : 'Camera off'))));
      }
      const q = p?.quality === 'poor' ? 'poor' : p?.quality === 'lost' ? 'lost' : '';
      if (person.linked) tile.append(h('span.tl-slot.tl-linked', { 'data-rec': '' }, 'CO-HOST LIVE'));
      else if (!person.host) tile.append(h('span.tl-slot', `P${person.slot + 1}`));
      tile.append(
        h('div.tl-status', p && !p.micOn ? h('span.warn', { title: 'Microphone off' }, raw(icon('micOff', 14))) : null,
          p && !p.camOn ? h('span.warn', { title: 'Camera off' }, raw(icon('camOff', 14))) : null,
          h('span', { title: `Connection: ${p?.quality || 'connecting'}` }, h(`i.q-dot${q ? '.' + q : ''}${p ? '' : '.poor'}`))),
        h('div.tl-name', { 'data-rec': '' }, person.host ? h('span.tl-host', raw(icon('crown', 13))) : null, h('span.truncate', person.name), person.uid === me ? h('span.muted', ' (you)') : null));
      if (isHost && person.linked) tile.appendChild(h('div.tl-link-actions',
        h('button.chip', { 'data-link-battle': person.uid, onclick: e => battleLinked(e) }, raw(icon('battle', 14)), 'Battle'),
        h('button.chip', { 'data-link-end': person.uid, onclick: () => endLinkAsk() }, 'End')));
      else if (isHost && !person.host) tile.appendChild(h('button.tl-manage', { 'aria-label': `Manage ${person.name}`, 'data-manage': person.uid, onclick: () => manageGuest(person) }, raw(icon('more', 18))));
      sb?.decorate(tile, person);
      return tile;
    });
    mount(stageEl, ...tiles);
    stageEl.dataset.layout = sb ? 'battle' : lay.key;
    lastLayout = { tiles: tiles.slice(0, people.length), bench: tiles.slice(people.length), team, layout: sb ? 'auto' : lay.key, battle: !!sb };
    relayout();
    if (videoNote && !participants.length && !people.length) {
      stageEl.appendChild(h('div', { style: { position: 'absolute', left: '12px', right: '12px', top: '45%', display: 'flex', justifyContent: 'center', pointerEvents: 'none' } },
        h('div.notice.info', { 'data-video-note': '1' }, videoNote)));
    }
  }

  /* Fit the tiles into the screen area nothing covers (stage-layout.js). */
  let lastLayout = null, layoutRaf = 0;
  function relayout() {
    cancelAnimationFrame(layoutRaf);
    layoutRaf = requestAnimationFrame(() => {
      if (!lastLayout || ended || !stageEl.classList.contains('fit')) { wrap.style.removeProperty('--chat-max'); wrap.style.removeProperty('--chat-w'); return; }
      const sbHud = battleCtl?.kind === 'stage' && battleCtl.active ? battleCtl.hud : null;
      const trayOn = !layoutTray.hidden;
      wrap.style.setProperty('--tray-h', trayOn ? `${layoutTray.offsetHeight - 6}px` : '0px');
      const { free, chatW, freeTop, right, left, box, aspect } = layoutStage(stageEl, lastLayout.tiles, {
        bench: lastLayout.bench, team: lastLayout.team, layout: lastLayout.layout, battle: lastLayout.battle,
        reserve: { top: [wrap.querySelector('.room-top'), sbHud], bottom: [bar, trayOn ? layoutTray : null], right: [tools], chat: chatEl },
      });
      // The picker's thumbnails are drawn for this screen's real free area.
      if (box) { const k = `${Math.round(box.w)}x${Math.round(box.h)}:${aspect}`; if (lastBox?.k !== k) { lastBox = { k, box, aspect }; if (trayOn) paintTray(); } }
      // Tall screens: the chat sits in the space left below the cameras.
      // Wide screens: it has its own column on the left, beside them.
      wrap.style.setProperty('--chat-max', chatW ? '62%' : `${Math.max(110, Math.round(free - 8))}px`);
      if (chatW) wrap.style.setProperty('--chat-w', `${chatW}px`); else wrap.style.removeProperty('--chat-w');
      // Battle results go in the space below the cameras when it is big enough, so both people
      // stay on screen while the host chooses; otherwise they sit centred beside the rail.
      wrap.style.setProperty('--panel-l', `${left}px`); wrap.style.setProperty('--panel-r', `${right}px`);
      wrap.style.setProperty('--below-top', `${freeTop}px`); wrap.style.setProperty('--below-h', `${Math.round(free)}px`);
      wrap.classList.toggle('room-below-ok', free >= 250);
    });
  }
  const ro = new ResizeObserver(relayout);
  ro.observe(wrap);
  cleanups.push(() => { ro.disconnect(); cancelAnimationFrame(layoutRaf); });

  /* ── Header ── */
  function paintHost() {
    mount(hostChip, avatar({ displayName: room.hostName, avatar: room.hostAvatar }, 'sm', { live: true }),
      h('div', { style: { minWidth: 0, cursor: 'pointer' }, onclick: () => isHost || navigate(`/legend/${hostUid}`) },
        h('div.hc-name.truncate', room.hostName), h('div.hc-sub.truncate', room.title)),
      !isHost ? followButton(hostUid, { size: 'xs' }) : null);
    const rec = isHost ? (recorder?.recording ? (recorder.session.state === 'paused' ? 'paused' : 'on') : null) : room.recording?.state || null;
    mount(topRight, recBadge(rec), h('span.pill.pill-live', 'LIVE'), h('span.pill.pill-dark', { 'data-room-flames': '1' }, raw(icon('flame', 12)), fmtNum(room.flames)));
  }

  /* ── Bottom bar per role ── */
  const chatInput = h('input.input', { placeholder: 'Say something…', maxlength: 200, 'aria-label': 'Chat message', id: 'liveChatInput' });
  const chatForm = h('form.grow', { onsubmit: async e => {
    e.preventDefault(); const t = chatInput.value; if (!t.trim()) return; chatInput.value = '';
    try { await L.sendChat(hostUid, t, { dfLevel: dfMember?.level }); } catch (x) { chatInput.value = t; toast(x.code === 'permission-denied' ? 'You\'ve been muted in this chat.' : errMsg(x), { type: 'error' }); }
  } }, chatInput);
  function paintBar() {
    if (!room || ended) return;
    const btns = [chatForm], rail = [];
    const pending = invites.filter(i => i.status === 'pending' && i.kind === 'request').length;
    if (role === 'host' || role === 'guest') {
      btns.push(
        h(`button.round-btn${stage?.micOn ? '' : '.off'}`, { 'aria-label': 'Toggle microphone', 'data-mic': '1', disabled: role === 'guest' && room.seats[me]?.forceMuted, onclick: async () => {
          try { await stage?.setMic(!stage.micOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.micOn ? 'mic' : 'micOff', 20))),
        h(`button.round-btn${stage?.camOn ? '' : '.off'}`, { 'aria-label': 'Toggle camera', 'data-cam': '1', onclick: async () => {
          try { await stage?.setCam(!stage.camOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.camOn ? 'cam' : 'camOff', 20))));
      rail.push(h('button.round-btn', { 'aria-label': 'Flip camera', onclick: () => stage?.flipCamera().catch(() => {}) }, raw(icon('flip', 20))));
    }
    if (dfBtn && dfCfg.enabled) rail.unshift(dfBtn);
    if (role === 'host') {
      rail.push(
        h('button.round-btn.df-host-btn', { 'aria-label': `Daily Flame community${dfToday ? ` (${dfToday} today)` : ''}`, 'data-df-community': '1', onclick: () => { dfSheet?.close(); dfSheet = openCommunitySheet(me); } }, raw(flameSvg(22)), dfToday ? h('span.badge.df-badge', String(dfToday)) : null),
        h('button.round-btn', { 'aria-label': 'Invite co-hosts', 'data-invite': '1', onclick: inviteSheet }, raw(icon('userPlus', 20)), pending ? h('span.badge', String(pending)) : null),
        Object.keys(room?.seats || {}).length ? h(`button.round-btn${trayOpen ? '.lit' : ''}`, { 'aria-label': 'Camera layout', 'data-layout-btn': '1', onclick: () => { trayOpen = !trayOpen; if (!trayOpen) previewLayout = null; paintTray(); paintStage(); paintBar(); } }, raw(LAYOUT_ICON)) : null,
        h('button.round-btn', { 'aria-label': 'Battle', 'data-battle-btn': '1', onclick: battleSheet }, raw(icon('battle', 20)), incomingBattles.length ? h('span.badge', '!') : null),
        h('button.round-btn.off', { 'aria-label': 'End live', 'data-end-live': '1', onclick: endLive }, raw(icon('logout', 20))));
    } else if (role === 'guest') {
      rail.push(h('button.round-btn.off', { 'aria-label': 'Leave stage', 'data-leave-stage': '1', onclick: async () => { await L.leaveSeat(hostUid).catch(e => toast(errMsg(e), { type: 'error' })); } }, raw(icon('logout', 20))));
    } else {
      const requested = myInvite?.kind === 'request' && myInvite.status === 'pending';
      const full = Object.keys(room.seats).length >= APP.maxSeats - 1;
      btns.push(
        h(`button.round-btn${requested ? '.lit' : ''}`, { 'aria-label': requested ? 'Cancel stage request' : 'Request to join stage', 'data-request-seat': '1', disabled: full && !requested, onclick: async () => {
          try {
            if (requested) { await L.cancelInvite(hostUid, me); toast('Request cancelled.'); }
            else { await L.requestSeat(hostUid); toast('Request sent to the host.'); }
          } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, raw(icon(requested ? 'check' : 'users', 20))),
        h('button.round-btn.gold', { 'aria-label': 'Send gift', 'data-live-gift': '1', onclick: () => openGiftPanel({ uid: hostUid, name: room.hostName }, giftContext(hostUid)) }, raw(icon('gift', 20))));
    }
    btns.push(h('button.round-btn.lit', { 'aria-label': 'Send flames', 'data-live-flame': '1', onclick: () => { L.liveFlame(hostUid); floatFlames(1); } }, raw(icon('flame', 22))));
    btns.push(h('button.round-btn', { 'aria-label': 'More', onclick: moreMenu }, raw(icon('more', 20))));
    mount(bar, btns);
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

  /* ── Viewer: incoming stage invite ── */
  let inviteBanner = null;
  function paintInviteBanner() {
    inviteBanner?.remove(); inviteBanner = null;
    if (!myInvite || myInvite.kind !== 'invite' || myInvite.status !== 'pending' || role !== 'viewer') return;
    inviteBanner = h('div.invite-banner', { 'data-stage-invite': '1' },
      h('div.row.gap', avatar({ displayName: room?.hostName, avatar: room?.hostAvatar }, 'md'),
        h('div.grow', h('b', `${room?.hostName || 'The host'} invited you on stage`), h('div.small.muted', 'Your camera and microphone will go live.'))),
      h('div.row.gap.end', { style: { marginTop: '10px' } },
        h('button.btn.btn-sm', { 'data-decline': '1', onclick: () => L.respondInvite(hostUid, me, 'declined').catch(e => toast(errMsg(e))) }, 'Decline'),
        h('button.btn.btn-sm.btn-primary', { 'data-accept': '1', onclick: () => L.respondInvite(hostUid, me, 'accepted').catch(e => toast(errMsg(e))) }, 'Join stage')));
    wrap.appendChild(inviteBanner);
  }

  /* ── Host: invite / requests sheet ── */
  function inviteSheet() {
    const body = h('div');
    let iv = null;
    let unLives = null;
    openSheet({ title: 'Stage · up to 6', cls: 'sheet-tall', content: body, onClose: () => { clearInterval(iv); unLives?.(); } });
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
      const next = JSON.stringify([guests.map(g => [g.uid, !!g.forceMuted]), invites.map(i => [i.uid, i.kind, i.status]), viewers.map(v => v.uid)]);
      if (next === sig) return;
      sig = next;
      mount(dynamic, 
        h('div.notice.info', `${seated + 1} of ${APP.maxSeats} positions filled.`),
        guests.length ? h('div.section', h('div.label', 'On stage')) : null,
        ...guests.map(g => h('div.list-item', { 'data-guest': g.uid }, avatar(g, 'sm'),
          h('div.meta', h('div.name', g.name), h('div.sub', `Position ${g.slot + 1}${g.forceMuted ? ' · muted by you' : ''}`)),
          h('div.row.gap-sm',
            h('button.btn.btn-xs', { 'data-guest-mute': g.uid, onclick: e => { e.target.disabled = true; toggleGuestMute({ uid: g.uid, name: g.name }); } }, g.forceMuted ? 'Unmute' : 'Mute'),
            h('button.btn.btn-xs.btn-danger', { 'data-guest-remove': g.uid, onclick: e => { e.target.disabled = true; removeGuest({ uid: g.uid, name: g.name }); } }, 'Remove')))),
        requests.length ? h('div.section', h('div.label', 'Requests to join')) : null,
        ...requests.map(r => h('div.list-item', { 'data-request': r.uid }, avatar(r, 'sm'), h('div.meta', h('div.name', r.name)),
          h('div.row.gap-sm',
            h('button.btn.btn-xs', { onclick: async () => { await L.respondInvite(hostUid, r.uid, 'declined').catch(() => {}); } }, 'Decline'),
            h('button.btn.btn-xs.btn-primary', { 'data-accept-request': r.uid, disabled: seated >= APP.maxSeats - 1, onclick: async e => {
              e.target.disabled = true;
              try { await L.seatGuest(hostUid, r, room); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
            } }, 'Accept')))),
        sent.length ? h('div.section', h('div.label', 'Invites sent')) : null,
        ...sent.map(r => h('div.list-item', avatar(r, 'sm'), h('div.meta', h('div.name', r.name), h('div.sub', 'Waiting for response…')),
          h('button.btn.btn-xs', { onclick: () => L.cancelInvite(hostUid, r.uid) }, 'Cancel'))),
        h('div.section', h('div.label', `Watching now · ${viewers.length}`)),
        viewers.length ? h('div.list', viewers.map(v => h('div.list-item', { 'data-viewer': v.uid }, avatar({ displayName: v.name, avatar: v.avatar }, 'sm'), h('div.meta', h('div.name', v.name)), inviteBtn({ uid: v.uid, name: v.name, avatar: v.avatar })))) : h('p.muted.small', 'No viewers yet.'));
    };
    const inviteBtn = target => {
      const already = invites.some(i => i.uid === target.uid && i.status === 'pending');
      return h('button.btn.btn-xs.btn-primary', { 'data-invite-user': target.uid, disabled: already || Object.keys(room.seats).length >= APP.maxSeats - 1, onclick: async e => {
        e.stopPropagation(); e.target.disabled = true;
        try { await L.inviteToSeat(hostUid, target, room); toast(`Invited ${target.name}.`); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
      } }, already ? 'Invited' : 'Invite');
    };
    paint();
    iv = setInterval(paint, 1000);
  }

  /* ── Host: manage a seated guest ── */
  async function toggleGuestMute(person) {
    const muted = !!room.seats[person.uid]?.forceMuted;
    try { await L.setGuestForceMute(hostUid, person.uid, !muted); } catch (e) { return toast(errMsg(e), { type: 'error' }); }
    // Every viewer's phone also stops playing a force-muted co-host (media.js policy.isMuted).
  }
  async function removeGuest(person) {
    try { await L.unseatGuest(hostUid, person.uid); } catch (e) { return toast(errMsg(e), { type: 'error' }); }
    // Unseated → every phone stops accepting their video (media.js policy.isPublisher).
    L.systemLine(hostUid, `${person.name} was removed from the stage`);
  }
  function manageGuest(person) {
    const muted = room.seats[person.uid]?.forceMuted;
    actionSheet(person.name, [
      { label: muted ? 'Allow microphone' : 'Mute microphone', icon: muted ? 'mic' : 'micOff', onClick: () => toggleGuestMute(person) },
      { label: 'View Legend File', icon: 'legend', onClick: () => window.open(`#/legend/${person.uid}`, '_blank') },
      { label: 'Remove from stage', icon: 'logout', danger: true, onClick: () => removeGuest(person) },
    ]);
  }

  /* ── Chat user menu (moderation for host) ── */
  function chatUserMenu(m) {
    if (m.userId === me) return;
    const muted = room.mutedUids.includes(m.userId);
    actionSheet(m.name, [
      { label: 'View Legend File', icon: 'legend', onClick: () => navigate(`/legend/${m.userId}`) },
      isHost && !room.seats[m.userId] && { label: 'Invite on stage', icon: 'userPlus', onClick: () => L.inviteToSeat(hostUid, { uid: m.userId, name: m.name, avatar: m.avatar }, room).then(() => toast('Invited.')).catch(e => toast(errMsg(e), { type: 'error' })) },
      isHost && { label: muted ? 'Unmute in chat' : 'Mute in chat', icon: muted ? 'mic' : 'micOff', onClick: () => (muted ? L.unmuteInChat : L.muteInChat)(hostUid, m.userId).then(() => toast(muted ? 'Unmuted.' : `${m.name} can no longer chat.`)) },
      isHost && { label: 'Delete message', icon: 'trash', danger: true, onClick: () => L.deleteChat(hostUid, m.id).catch(e => toast(errMsg(e))) },
      { label: 'Report', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'live', targetId: `${hostUid}/${m.id}`, targetUid: m.userId, title: `Report ${m.name}` }) },
    ]);
  }

  function moreMenu() {
    actionSheet('Live', [
      { label: 'Share live', icon: 'share', onClick: async () => { const url = `${location.origin}${location.pathname}#/live/${hostUid}`; try { navigator.share ? await navigator.share({ title: room.title, url }) : (await navigator.clipboard.writeText(url), toast('Link copied.')); } catch {} } },
      ...(recorder ? recorder.menuItems() : []),
      !isHost && { label: `View ${room.hostName}'s Legend File`, icon: 'legend', onClick: () => navigate(`/legend/${hostUid}`) },
      !isHost && { label: 'Report live', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'live', targetId: hostUid, targetUid: hostUid, title: 'Report live' }) },
    ]);
  }

  /* ── Battles ── */
  function battleSheet() {
    const body = h('div');
    let unsub = null;
    openSheet({ title: 'Live Battles', cls: 'sheet-tall', content: body, onClose: () => unsub?.() });
    const running = room.battleId && (room.battleKind !== 'stage' || ['countdown', 'live'].includes(battleCtl?.phase));
    if (running) { body.append(h('div.notice.info', 'A battle is in progress. Ending it keeps everyone on stage and the live carries on.'), h('button.btn.btn-danger.btn-block', { 'data-end-battle-now': '1', style: { marginTop: '12px' }, onclick: () => endCurrentBattle().then(() => document.querySelector('.scrim')?.click()).catch(e => toast(errMsg(e), { type: 'error' })) }, 'End battle now')); return; }
    const list = h('div.list');
    // The stage battle setup only appears once someone else is on stage; alone, the host just
    // sees the lives they can challenge.
    body.append(...(stagePeople().length >= 2 ? [stageBattleSetup()] : []),
      h('div.section', h('div.label', 'Battle another live')),
      h('p.muted.small', 'Co-host with another live Legend (both lives linked, no battle) or challenge them. In a battle only viewers\' taps score: 1 point a tap, teammates\' taps add up, and the most taps wins. Gifts don\'t change the score.'),
      ...incomingBattles.map(b => battleInviteRow(b)), list);
    unsub = otherLivesList(list, { challenge: true });
  }
  /* Other lives: co-host with them (both lives linked, no battle) and / or challenge them. */
  function otherLivesList(list, { challenge = false } = {}) {
    let rooms = [];
    const paint = () => {
      const others = rooms.filter(r => r.hostId !== me && r.engine === 'livekit');
      const myLink = room?.link?.uid || null;
      mount(list, ...(others.length ? others.map(r => {
        const linkedHere = myLink === r.hostId, invited = sentLink?.to === r.hostId;
        const theyBusy = (r.link && r.link.uid !== me) || (r.battleId && !linkedHere);
        const sub = linkedHere ? 'Co-hosting with you' : r.link ? 'Co-hosting with another live' : r.battleId ? 'In a battle' : `${r.title} · ${fmtNum(r.viewers)} watching`;
        return h('div.list-item', { 'data-live-other': r.hostId, 'data-challenge': r.hostId }, avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'md', { live: true }),
          h('div.meta', h('div.name', r.hostName), h('div.sub', sub)),
          h('div.row.gap-sm',
            h(`button.btn.btn-xs${invited ? '' : '.btn-ghost'}`, { 'data-link-invite': r.hostId, disabled: linkedHere || (!invited && (!!myLink || !!room?.battleId || !!sentLink || theyBusy)), onclick: async e => {
              e.target.disabled = true;
              if (invited) { cancelSentLink(); return; }
              try { await sendLink(r); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
            } }, linkedHere ? 'Co-hosting' : invited ? 'Cancel invite' : 'Co-host'),
            challenge ? h('button.btn.btn-xs.btn-primary', { disabled: !!r.battleId || theyBusy || (!!myLink && !linkedHere), onclick: async e => {
              e.target.disabled = true;
              try { await B.challenge(r); toast(`Challenge sent to ${r.hostName}.`); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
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
    return h('div.card', { style: { marginBottom: '10px' }, 'data-battle-invite': b.id }, h('div.row.gap', avatar({ displayName: b.aName, avatar: b.aAvatar }, 'md'),
      h('div.grow', h('b', `${b.aName} challenges you`), h('div.small.muted', `${fmtTimer(b.durationSec)} battle`))),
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
    const b = incomingBattles[0];
    if (b && !room?.battleId) {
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
    if (link) linkCtl = mountLink({ hostUid, partner: link, isHost,
      onChange: () => { paintTray(); paintStage(); paintBar(); },
      onEnded: reason => {
        const n = link.name || 'Legend';
        toast(reason === 'offline' ? `${n}'s live ended. Your live carries on.` : reason === 'timeout' ? `${n} didn't connect.` : `${n} stopped co-hosting. Your live carries on.`);
        L.setLink(hostUid, null).catch(() => {});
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
  async function battleLinked(e) {
    const p = linkCtl?.partner, btn = e.currentTarget; if (!p) return;
    btn.disabled = true;
    try { await B.challenge({ hostId: p.uid, hostName: p.name, hostAvatar: p.avatar }); toast(`Battle request sent to ${p.name}.`); }
    catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
  }
  async function endLinkAsk() {
    const p = linkCtl?.partner; if (!p) return;
    if (!(await confirmSheet({ title: `Stop co-hosting with ${p.name}?`, message: 'Both lives carry on on their own. Your co-hosts and viewers stay.', confirm: 'Stop co-hosting' }))) return;
    L.setLink(hostUid, null).catch(e => toast(errMsg(e), { type: 'error' }));
  }
  /* The battle shown on this live. It only draws on the screen: the live's connection (stage)
     is never handed to it, so starting, ending or restarting a battle can't disconnect anyone. */
  function syncBattle(id, kind) {
    battleCtl?.destroy(); battleCtl = null;
    if (!id) { mount(battleLayer); paintStage(); paintBar(); return; }
    battleBanner?.remove();
    if (kind === 'stage') {
      battleCtl = mountStageBattle(battleLayer, { battleId: id, me, isHost,
        onChange: () => { stopBattleIfSideLeft(); paintTray(); paintStage(); paintBar(); },
        onGift: person => openGiftPanel({ uid: person.uid, name: person.name, displayName: person.name, avatar: person.avatar }, { type: 'battle', id: hostUid, battleId: id }),
        onRematch: b => SB.rematch(b, stagePeople()),
      });
      battleCtl.kind = 'stage';
    } else {
      battleCtl = mountBattle(battleLayer, { battleId: id, hostUid, me, isHost, getLocalStage: () => stage, getParticipants: () => participants, getPeople: () => stagePeople(),
        getLink: uid => (linkCtl?.mutual && linkCtl.partner.uid === uid ? linkCtl : null),
        onActiveChange: () => paintStage(),
        onGift: (side, target) => openGiftPanel(target, { type: 'battle', id: hostUid, battleId: id, side }),
      });
      battleCtl.kind = 'duel';
    }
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
    const sides = new Set(Object.entries(b.teamOf || {}).filter(([uid]) => here.has(uid)).map(([, t]) => t));
    if (sides.size >= 2) return;
    sb.stopping = true;
    SB.cancelStageBattle(b.id).then(() => toast('Battle ended: not enough people left on stage. Co-hosting carries on.'))
      .catch(e => { sb.stopping = false; toast(errMsg(e), { type: 'error' }); });
  }
  /* ── Camera layouts (host) ── */
  const currentLayout = () => ({ key: layoutKey(previewLayout ? previewLayout.key : room?.layout), spot: previewLayout ? previewLayout.spot : room?.spotlight || null });
  const layoutLabel = k => LAYOUTS.find(l => l.key === k)?.label || 'Auto';
  /** A small drawing of a layout for the people on stage now, on this screen's shape. */
  function layoutThumb(key, n) {
    const b = lastBox?.box || { w: 360, h: 480 }, aspect = lastBox?.aspect || 3 / 4;
    const { tiles } = arrange(n, { x: 0, y: 0, w: b.w, h: b.h, centerY: !!b.centerY }, aspect, { layout: key });
    return `<svg viewBox="0 0 ${Math.round(b.w)} ${Math.round(b.h)}" width="46" height="46" preserveAspectRatio="xMidYMid meet" aria-hidden="true">`
      + `<rect x="0" y="0" width="${Math.round(b.w)}" height="${Math.round(b.h)}" rx="18" class="lt-bg"/>`
      + tiles.map((t, i) => `<rect x="${t.left}" y="${t.top}" width="${t.width}" height="${t.height}" rx="10" class="${i === 0 && key === 'spotlight' ? 'lt-big' : 'lt-cam'}"/>`).join('') + '</svg>';
  }
  function paintTray() {
    const n = room ? Math.min(APP.maxSeats, 1 + Object.keys(room.seats).length) + linkedPeople().length : 1;
    const duel = battleCtl?.kind === 'duel' && battleCtl.active;
    const show = isHost && trayOpen && n >= 2 && room?.status === 'live' && !duel;
    const wasHidden = layoutTray.hidden;
    layoutTray.hidden = !show;
    if (!show) { trayKey = ''; mount(layoutTray); if (!wasHidden) relayout(); return; }
    const battling = battleCtl?.kind === 'stage' && battleCtl.active;
    const applied = layoutKey(room.layout), cur = currentLayout(), spotNow = cur.spot || hostUid;
    // Redraw only when something it shows changed (not on every flame / viewer count), so a
    // tap never lands on a button that is being replaced.
    const key = JSON.stringify([n, battling, applied, room.spotlight, previewLayout, lastBox?.k, [...stagePeople(), ...linkedPeople()].map(p => p.uid + p.name)]);
    if (key === trayKey) return;
    trayKey = key;
    const repaint = () => { paintTray(); paintStage(); };
    const same = p => p.key === applied && (p.key !== 'spotlight' || (p.spot || hostUid) === (room.spotlight || hostUid));
    const preview = p => { previewLayout = same(p) ? null : p; repaint(); };
    mount(layoutTray,
      h('div.lt-head', h('b', 'Camera layout'),
        h('span.tiny.muted.truncate', { 'data-layout-note': '1' }, battling ? 'Battle on: teams stay side by side until it ends.' : previewLayout ? 'Preview: only you see this until you apply it.' : `${n} on stage · everyone sees the layout you apply`),
        h('div.grow'),
        h('button.lt-x', { 'aria-label': 'Close layouts', 'data-layout-close': '1', onclick: () => { trayOpen = false; previewLayout = null; repaint(); paintBar(); } }, raw(icon('close', 16)))),
      h('div.lt-row', LAYOUTS.map(l => h(`button.lt-opt${l.key === applied ? '.on' : ''}${previewLayout?.key === l.key ? '.preview' : ''}`,
        { type: 'button', 'data-layout-pick': l.key, title: l.hint, disabled: battling, onclick: () => preview({ key: l.key, spot: l.key === 'spotlight' ? spotNow : null }) },
        raw(layoutThumb(l.key, n)), h('span', l.label)))),
      cur.key === 'spotlight' && !battling ? h('div.lt-spot', h('span.tiny.muted', 'Big camera:'),
        [...stagePeople(), ...linkedPeople()].map(p => h(`button.chip${spotNow === p.uid ? '.on' : ''}`, { type: 'button', 'data-spot-pick': p.uid, onclick: () => preview({ key: 'spotlight', spot: p.uid }) }, p.name))) : null,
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
    if (ended) return; ended = true;
    recorder?.close({ sheet: true });
    stage?.disconnect(); battleCtl?.destroy();
    mount(overlay, h('div.room-ended', h('div.col.gap', { style: { alignItems: 'center' } },
      r && r.engine && r.engine !== 'livekit' ? null : avatar({ displayName: r?.hostName || 'Legend', avatar: r?.hostAvatar }, 'xl', { ring: true }),
      h('h2.display', 'This live has ended'),
      r && r.engine !== 'livekit' && r.status === 'live' ? h('a.btn', { href: L.roomHref(r) }, 'Open in classic player') : null,
      h('div.row.gap', h('button.btn', { onclick: () => navigate('/live-feed') }, 'Live Feed'), r ? h('button.btn.btn-primary', { onclick: () => navigate(`/legend/${hostUid}`) }, 'View Legend File') : null))));
  }
  async function endLive() {
    if (!(await confirmSheet({ title: 'End your live?', message: 'Everyone on stage and watching will be disconnected.', confirm: 'End live', danger: true }))) return;
    recorder?.close({ sheet: true }); // the save sheet stays open on the next screen
    if (room?.battleId) await endCurrentBattle().catch(() => {});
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
    dfSheet?.close();
    battleCtl?.destroy(); linkCtl?.destroy(); cancelSentLink();
    if (role === 'guest') L.leaveSeat(hostUid).catch(() => {});
    if (myInvite?.status === 'pending' && myInvite.kind === 'request') L.cancelInvite(hostUid, me);
    stage?.disconnect();
    for (const [t, a] of audioEls) { try { t.detach(a); } catch {} a.remove(); }
    audioEls.clear(); videoEls = new WeakMap();
  };
}
