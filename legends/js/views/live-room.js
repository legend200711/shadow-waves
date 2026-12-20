/**
 * LIVE ROOM — LiveKit video stage (host + up to 5 co-hosts), chat, flames,
 * gifts, moderation, co-host invites/requests, and Live Battles.
 */
import { h, raw } from '../core/dom.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../core/router.js';
import { store } from '../core/store.js';
import { APP } from '../core/config.js';
import * as L from '../services/live.js';
import * as B from '../services/battles.js';
import { LiveStage, LiveUnavailableError, moderate } from '../services/media.js';
import { avatar, followButton, empty, userRow } from '../ui/components.js';
import { openSheet, actionSheet, confirmSheet } from '../ui/sheet.js';
import { openGiftPanel, playGiftFx } from '../ui/gifts-ui.js';
import { reportSheet } from '../ui/post-actions.js';
import { searchUsers } from '../services/users.js';
import { toast, errMsg } from '../ui/toast.js';
import { fmtNum, fmtTimer } from '../core/format.js';
import { mountBattle } from '../ui/battle-ui.js';

export async function render(root, { params }) {
  const hostUid = params.hostUid;
  const me = store.get().user.uid;
  const isHost = hostUid === me;
  const cleanups = [];
  let room = null, role = null, stage = null, connecting = false, participants = [], videoNote = '', ended = false;
  let lastFlames = null, presence = [], battleCtl = null, myInvite = null, invites = [], incomingBattles = [];

  /* ── DOM ── */
  const stageEl = h('div.stage.n1', { 'aria-label': 'Live stage' });
  const chatEl = h('div.room-chat', { 'aria-live': 'polite' });
  const viewersChip = h('span.pill.pill-dark', { 'data-viewers': '1' }, raw(icon('eye', 12)), '0');
  const hostChip = h('div.host-chip');
  const topRight = h('div.row.gap-sm');
  const bar = h('div.room-bar');
  const overlay = h('div');
  const battleLayer = h('div', { style: { display: 'contents' } });
  const wrap = h('div.room', stageEl, battleLayer,
    h('div.room-top', hostChip, viewersChip, h('div.grow'), topRight,
      h('button.round-btn', { 'aria-label': 'Leave live', 'data-leave': '1', onclick: leave }, raw(icon('close', 20)))),
    chatEl, bar, overlay);
  root.append(wrap);

  /* ── Room doc ── */
  cleanups.push(L.watchRoom(hostUid, r => {
    const prev = room; room = r;
    if (!r || r.status !== 'live' || r.engine !== 'livekit' || (!isHost && L.isStale(r))) return showEnded(r);
    paintHost();
    if (prev && lastFlames != null && r.flames > lastFlames) floatFlames(Math.min(8, r.flames - lastFlames));
    lastFlames = r.flames;
    viewersChip.replaceChildren(raw(icon('eye', 12)), fmtNum(r.viewers));
    const nextRole = isHost ? 'host' : r.seats[me] ? 'guest' : 'viewer';
    if (nextRole !== role) switchRole(nextRole, role);
    if (role === 'guest') applyForceMute(!!r.seats[me]?.forceMuted);
    if ((r.battleId || null) !== (battleCtl?.id || null)) syncBattle(r.battleId);
    paintStage(); paintBar();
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
  let seenGift = new Set(), firstChat = true;
  cleanups.push(L.watchChat(hostUid, msgs => {
    chatEl.replaceChildren(...msgs.slice(-60).map(chatLine));
    chatEl.scrollTop = chatEl.scrollHeight;
    msgs.filter(m => m.type === 'gift').forEach(m => {
      if (seenGift.has(m.id)) return; seenGift.add(m.id);
      if (!firstChat && m.userId !== me) playGiftFx(m.giftId, m.name);
    });
    firstChat = false;
  }));
  function chatLine(m) {
    if (m.type === 'system') return h('div.chat-line.system', m.text);
    if (m.type === 'gift') return h('div.chat-line.gift', h('b', m.name), `sent ${m.giftName || 'a gift'} `, h('span.coin', `${m.coins || ''}`));
    const line = h('div.chat-line', { 'data-chat': m.id }, h('b', { onclick: () => chatUserMenu(m) }, m.name), m.text);
    return line;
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
      list.filter(b => b.status === 'active' && b.a === me && room?.battleId !== b.id).forEach(b => B.linkRoom(b.id).catch(() => {}));
      paintBattleInvite();
    }));
  } else {
    cleanups.push(L.watchMyInvite(hostUid, me, inv => { myInvite = inv; paintInviteBanner(); paintBar(); }));
  }

  /* ── Role switching (viewer ↔ guest) and LiveKit connection ── */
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
      stage = new LiveStage({
        onUpdate: p => { participants = p; paintStage(); },
        onState: s => {
          if (s === 'audio-blocked') showAudioUnlock();
          if (s === 'reconnecting') videoNote = 'Reconnecting…';
          if (s === 'connected') videoNote = '';
          paintStage();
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
  const videoEls = new Map();
  function attachVideo(container, track, mirror) {
    let v = videoEls.get(track.sid);
    if (!v) { v = track.attach(); v.muted = true; v.playsInline = true; videoEls.set(track.sid, v); }
    container.classList.toggle('mirror', !!mirror);
    container.prepend(v);
  }
  function paintStage() {
    if (!room || ended) return;
    // Remote audio tracks must be attached to play (also while a battle covers the stage).
    participants.forEach(p => { if (p.audio && !p.audio._legendsAttached) { p.audio._legendsAttached = true; document.body.appendChild(Object.assign(p.audio.attach(), { hidden: true })); } });
    if (battleCtl?.active) { stageEl.classList.add('hidden'); battleCtl.refresh(); return; }
    stageEl.classList.remove('hidden');
    const seats = Object.entries(room.seats).map(([uid, s]) => ({ uid, ...s })).sort((a, b) => a.slot - b.slot);
    const people = [{ uid: hostUid, name: room.hostName, avatar: room.hostAvatar, host: true }, ...seats].slice(0, APP.maxSeats);
    stageEl.className = `stage n${people.length}`;
    const pmap = new Map(participants.map(p => [p.identity, p]));
    stageEl.replaceChildren(...people.map((person, i) => {
      const p = pmap.get(person.uid);
      const tile = h(`div.tile-live${p?.speaking ? '.speaking' : ''}`, { 'data-seat': person.uid, 'data-slot': String(person.host ? 0 : person.slot) });
      if (p?.video) attachVideo(tile, p.video, p.isLocal);
      else tile.appendChild(h('div.tl-ph', h('div.col.gap-sm', { style: { alignItems: 'center' } }, avatar({ displayName: person.name, avatar: person.avatar }, people.length > 2 ? 'lg' : 'xl', { ring: true }),
        h('span.tiny.muted', !p ? (videoNote && person.uid === hostUid ? videoNote : (person.host ? 'Connecting…' : 'Joining stage…')) : p.camOn ? 'Loading video…' : 'Camera off'))));
      const q = p?.quality === 'poor' ? 'poor' : p?.quality === 'lost' ? 'lost' : '';
      tile.append(
        person.host ? null : h('span.tl-slot', `P${person.slot + 1}`),
        h('div.tl-status', p && !p.micOn ? h('span.warn', { title: 'Microphone off' }, raw(icon('micOff', 14))) : null,
          p && !p.camOn ? h('span.warn', { title: 'Camera off' }, raw(icon('camOff', 14))) : null,
          h('span', { title: `Connection: ${p?.quality || 'connecting'}` }, h(`i.q-dot${q ? '.' + q : ''}${p ? '' : '.poor'}`))),
        h('div.tl-name', person.host ? h('span.tl-host', raw(icon('crown', 13))) : null, h('span.truncate', person.name), person.uid === me ? h('span.muted', ' (you)') : null));
      if (isHost && !person.host) tile.appendChild(h('button.tl-manage', { 'aria-label': `Manage ${person.name}`, 'data-manage': person.uid, onclick: () => manageGuest(person) }));
      return tile;
    }));
    if (videoNote && !participants.length) {
      stageEl.appendChild(h('div', { style: { position: 'absolute', left: '12px', right: '12px', top: '45%', display: 'flex', justifyContent: 'center', pointerEvents: 'none' } },
        h('div.notice.info', { 'data-video-note': '1' }, videoNote)));
    }
  }

  /* ── Header ── */
  function paintHost() {
    hostChip.replaceChildren(avatar({ displayName: room.hostName, avatar: room.hostAvatar }, 'sm', { live: true }),
      h('div', { style: { minWidth: 0, cursor: 'pointer' }, onclick: () => isHost || navigate(`/legend/${hostUid}`) },
        h('div.hc-name.truncate', room.hostName), h('div.hc-sub.truncate', room.title)),
      !isHost ? followButton(hostUid, { size: 'xs' }) : null);
    topRight.replaceChildren(h('span.pill.pill-live', 'LIVE'), h('span.pill.pill-dark', raw(icon('flame', 12)), fmtNum(room.flames)));
  }

  /* ── Bottom bar per role ── */
  const chatInput = h('input.input', { placeholder: 'Say something…', maxlength: 200, 'aria-label': 'Chat message', id: 'liveChatInput' });
  const chatForm = h('form.grow', { onsubmit: async e => {
    e.preventDefault(); const t = chatInput.value; if (!t.trim()) return; chatInput.value = '';
    try { await L.sendChat(hostUid, t); } catch (x) { chatInput.value = t; toast(x.code === 'permission-denied' ? 'You\'ve been muted in this chat.' : errMsg(x), { type: 'error' }); }
  } }, chatInput);
  function paintBar() {
    if (!room || ended) return;
    const btns = [chatForm];
    const pending = invites.filter(i => i.status === 'pending' && i.kind === 'request').length;
    if (role === 'host' || role === 'guest') {
      btns.push(
        h(`button.round-btn${stage?.micOn ? '' : '.off'}`, { 'aria-label': 'Toggle microphone', 'data-mic': '1', disabled: role === 'guest' && room.seats[me]?.forceMuted, onclick: async () => {
          try { await stage?.setMic(!stage.micOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.micOn ? 'mic' : 'micOff', 20))),
        h(`button.round-btn${stage?.camOn ? '' : '.off'}`, { 'aria-label': 'Toggle camera', 'data-cam': '1', onclick: async () => {
          try { await stage?.setCam(!stage.camOn); } catch (e) { toast(errMsg(e), { type: 'error' }); } paintBar();
        } }, raw(icon(stage?.camOn ? 'cam' : 'camOff', 20))),
        h('button.round-btn', { 'aria-label': 'Flip camera', onclick: () => stage?.flipCamera().catch(() => {}) }, raw(icon('flip', 20))));
    }
    if (role === 'host') {
      btns.push(
        h('button.round-btn', { 'aria-label': 'Invite co-hosts', 'data-invite': '1', onclick: inviteSheet }, raw(icon('userPlus', 20)), pending ? h('span.badge', String(pending)) : null),
        h('button.round-btn', { 'aria-label': 'Battle', 'data-battle-btn': '1', onclick: battleSheet }, raw(icon('battle', 20)), incomingBattles.length ? h('span.badge', '!') : null),
        h('button.round-btn.off', { 'aria-label': 'End live', 'data-end-live': '1', onclick: endLive }, raw(icon('logout', 20))));
    } else if (role === 'guest') {
      btns.push(h('button.round-btn.off', { 'aria-label': 'Leave stage', 'data-leave-stage': '1', onclick: async () => { await L.leaveSeat(hostUid).catch(e => toast(errMsg(e), { type: 'error' })); } }, raw(icon('logout', 20))));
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
        h('button.round-btn.gold', { 'aria-label': 'Send gift', 'data-live-gift': '1', onclick: () => openGiftPanel({ uid: hostUid, name: room.hostName }, { type: 'live', id: hostUid }) }, raw(icon('gift', 20))));
    }
    btns.push(h('button.round-btn.lit', { 'aria-label': 'Send flames', 'data-live-flame': '1', onclick: () => { L.liveFlame(hostUid); floatFlames(1); } }, raw(icon('flame', 22))));
    btns.push(h('button.round-btn', { 'aria-label': 'More', onclick: moreMenu }, raw(icon('more', 20))));
    bar.replaceChildren(...btns);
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
    openSheet({ title: 'Stage · up to 6', cls: 'sheet-tall', content: body, onClose: () => clearInterval(iv) });
    const paint = () => {
      const seated = Object.keys(room.seats).length;
      const requests = invites.filter(i => i.kind === 'request' && i.status === 'pending');
      const sent = invites.filter(i => i.kind === 'invite' && i.status === 'pending');
      const viewers = presence.filter(p => p.uid !== me && !room.seats[p.uid]);
      const search = h('input.input', { placeholder: 'Invite any Legend by name…', id: 'inviteSearch' });
      const results = h('div.list');
      let t; search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
        const users = (await searchUsers(search.value).catch(() => [])).filter(u => u.uid !== me && !room.seats[u.uid]);
        results.replaceChildren(...users.map(u => userRow(u, { onClick: () => {}, action: inviteBtn({ uid: u.uid, name: u.displayName, avatar: u.avatar }) })));
      }, 250); });
      body.replaceChildren(
        h('div.notice.info', `${seated + 1} of ${APP.maxSeats} positions filled.`),
        requests.length ? h('div.section', h('div.label', 'Requests to join')) : null,
        ...requests.map(r => h('div.list-item', { 'data-request': r.uid }, avatar(r, 'sm'), h('div.meta', h('div.name', r.name)),
          h('div.row.gap-sm',
            h('button.btn.btn-xs', { onclick: async () => { await L.respondInvite(hostUid, r.uid, 'declined').catch(() => {}); } }, 'Decline'),
            h('button.btn.btn-xs.btn-primary', { 'data-accept-request': r.uid, disabled: seated >= APP.maxSeats - 1, onclick: async () => {
              try { await L.seatGuest(hostUid, r, room); } catch (e) { toast(errMsg(e), { type: 'error' }); }
            } }, 'Accept')))),
        sent.length ? h('div.section', h('div.label', 'Invites sent')) : null,
        ...sent.map(r => h('div.list-item', avatar(r, 'sm'), h('div.meta', h('div.name', r.name), h('div.sub', 'Waiting for response…')),
          h('button.btn.btn-xs', { onclick: () => L.cancelInvite(hostUid, r.uid) }, 'Cancel'))),
        h('div.section', h('div.label', `Watching now · ${viewers.length}`)),
        viewers.length ? h('div.list', viewers.map(v => h('div.list-item', { 'data-viewer': v.uid }, avatar({ displayName: v.name, avatar: v.avatar }, 'sm'), h('div.meta', h('div.name', v.name)), inviteBtn({ uid: v.uid, name: v.name, avatar: v.avatar })))) : h('p.muted.small', 'No viewers yet.'),
        h('div.section', h('div.label', 'Invite a Legend')), search, results);
    };
    const inviteBtn = target => {
      const already = invites.some(i => i.uid === target.uid && i.status === 'pending');
      return h('button.btn.btn-xs.btn-primary', { 'data-invite-user': target.uid, disabled: already || Object.keys(room.seats).length >= APP.maxSeats - 1, onclick: async e => {
        e.stopPropagation(); e.target.disabled = true;
        try { await L.inviteToSeat(hostUid, target, room); toast(`Invited ${target.name}.`); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
      } }, already ? 'Invited' : 'Invite');
    };
    paint();
    iv = setInterval(paint, 2500);
  }

  /* ── Host: manage a seated guest ── */
  function manageGuest(person) {
    const muted = room.seats[person.uid]?.forceMuted;
    actionSheet(person.name, [
      { label: muted ? 'Allow microphone' : 'Mute microphone', icon: muted ? 'mic' : 'micOff', onClick: async () => {
        await L.setGuestForceMute(hostUid, person.uid, !muted).catch(e => toast(errMsg(e)));
        if (!muted) moderate('mute', person.uid);
      } },
      { label: 'View Legend File', icon: 'legend', onClick: () => window.open(`#/legend/${person.uid}`, '_blank') },
      { label: 'Remove from stage', icon: 'logout', danger: true, onClick: async () => {
        await L.unseatGuest(hostUid, person.uid).catch(e => toast(errMsg(e)));
        moderate('remove', person.uid);
        L.systemLine(hostUid, `${person.name} left the stage`);
      } },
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
      !isHost && { label: `View ${room.hostName}'s Legend File`, icon: 'legend', onClick: () => navigate(`/legend/${hostUid}`) },
      !isHost && { label: 'Report live', icon: 'flag', danger: true, onClick: () => reportSheet({ type: 'live', targetId: hostUid, targetUid: hostUid, title: 'Report live' }) },
    ]);
  }

  /* ── Battles ── */
  function battleSheet() {
    const body = h('div');
    let unsub = null;
    openSheet({ title: 'Live Battles', cls: 'sheet-tall', content: body, onClose: () => unsub?.() });
    if (room.battleId) { body.append(h('div.notice.info', 'A battle is in progress.'), h('button.btn.btn-danger.btn-block', { style: { marginTop: '12px' }, onclick: () => B.cancelBattle(room.battleId).then(() => document.querySelector('.scrim')?.click()) }, 'End battle now')); return; }
    const list = h('div.list');
    body.append(h('p.muted.small', 'Challenge another live Legend. Viewers\' flames (1 point each) and gifts (their coin value) decide the winner.'),
      ...incomingBattles.map(b => battleInviteRow(b)), h('div.section', h('div.label', 'Live Legends to challenge')), list);
    unsub = L.watchLiveRooms(rooms => {
      const others = rooms.filter(r => r.hostId !== me && r.engine === 'livekit');
      list.replaceChildren(...(others.length ? others.map(r => h('div.list-item', { 'data-challenge': r.hostId }, avatar({ displayName: r.hostName, avatar: r.hostAvatar }, 'md', { live: true }),
        h('div.meta', h('div.name', r.hostName), h('div.sub', r.battleId ? 'In a battle' : `${r.title} · ${fmtNum(r.viewers)} watching`)),
        h('button.btn.btn-xs.btn-primary', { disabled: !!r.battleId, onclick: async e => {
          e.target.disabled = true;
          try { await B.challenge(r); toast(`Challenge sent to ${r.hostName}.`); } catch (x) { toast(errMsg(x), { type: 'error' }); e.target.disabled = false; }
        } }, 'Challenge'))) : [empty({ icon: 'battle', title: 'No other Legends are live', text: 'Invite a friend to go live, then challenge them.' })]));
    });
  }
  function battleInviteRow(b) {
    return h('div.card', { style: { marginBottom: '10px' }, 'data-battle-invite': b.id }, h('div.row.gap', avatar({ displayName: b.aName, avatar: b.aAvatar }, 'md'),
      h('div.grow', h('b', `${b.aName} challenges you`), h('div.small.muted', `${fmtTimer(b.durationSec)} battle`))),
      h('div.row.gap.end', { style: { marginTop: '10px' } },
        h('button.btn.btn-sm', { onclick: () => B.declineBattle(b.id).catch(e => toast(errMsg(e))) }, 'Decline'),
        h('button.btn.btn-sm.btn-primary', { 'data-accept-battle': b.id, onclick: async () => {
          try { await B.acceptBattle(b.id); document.querySelectorAll('.scrim').forEach(s => s.click()); } catch (e) { toast(errMsg(e), { type: 'error' }); }
        } }, 'Accept')));
  }
  let battleBanner = null;
  function paintBattleInvite() {
    battleBanner?.remove(); battleBanner = null;
    paintBar();
    const b = incomingBattles[0];
    if (!b || room?.battleId) return;
    battleBanner = h('div.invite-banner', { style: { borderColor: 'var(--side-b)' } }, battleInviteRow(b));
    wrap.appendChild(battleBanner);
  }
  function syncBattle(id) {
    battleCtl?.destroy(); battleCtl = null;
    if (!id) { battleLayer.replaceChildren(); paintStage(); return; }
    battleBanner?.remove();
    battleCtl = mountBattle(battleLayer, { battleId: id, hostUid, me, isHost, getLocalStage: () => stage, getParticipants: () => participants,
      onActiveChange: () => paintStage(),
      onGift: (side, target) => openGiftPanel(target, { type: 'battle', id: hostUid, battleId: id, side }),
    });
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
    stage?.disconnect(); battleCtl?.destroy();
    overlay.replaceChildren(h('div.room-ended', h('div.col.gap', { style: { alignItems: 'center' } },
      r && r.engine && r.engine !== 'livekit' ? null : avatar({ displayName: r?.hostName || 'Legend', avatar: r?.hostAvatar }, 'xl', { ring: true }),
      h('h2.display', 'This live has ended'),
      r && r.engine !== 'livekit' && r.status === 'live' ? h('a.btn', { href: L.roomHref(r) }, 'Open in classic player') : null,
      h('div.row.gap', h('button.btn', { onclick: () => navigate('/live-feed') }, 'Live Feed'), r ? h('button.btn.btn-primary', { onclick: () => navigate(`/legend/${hostUid}`) }, 'View Legend File') : null))));
  }
  async function endLive() {
    if (!(await confirmSheet({ title: 'End your live?', message: 'Everyone on stage and watching will be disconnected.', confirm: 'End live', danger: true }))) return;
    if (room?.battleId) await B.cancelBattle(room.battleId).catch(() => {});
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
    // A host leaving the room screen ends the broadcast.
    if (isHost && room?.status === 'live' && !ended) { if (room.battleId) B.cancelBattle(room.battleId).catch(() => {}); L.endRoom(hostUid); }
    cleanups.forEach(f => { try { f(); } catch {} });
    battleCtl?.destroy();
    if (role === 'guest') L.leaveSeat(hostUid).catch(() => {});
    if (myInvite?.status === 'pending' && myInvite.kind === 'request') L.cancelInvite(hostUid, me);
    stage?.disconnect();
    document.querySelectorAll('audio[hidden]').forEach(a => a.remove());
    videoEls.clear();
  };
}
