/**
 * live-mod.js — moderators on the live screen (views/live-room.js) and on Go Live.
 *
 *   teamState({ hostUid, me })     who I am in this live, what I may do, and the team's data, kept
 *                                  current. The Moderator Dashboard and the sheets draw from it.
 *   liveModeration(ctx)            the live screen's side: the shield button, badges, the pinned
 *                                  message, what a viewer sees when they are warned, muted or removed,
 *                                  alerts, and the check that keeps a removed viewer out.
 *   openTeamSheet(me, { tab })     the host's saved moderators and history, without a live.
 *
 * What is shown here is convenience: the Worker checks every action again, the security rules every
 * read, and a removed or blocked viewer gets no video because the phones that send it refuse them
 * (services/media.js policy.isRefused).
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { serverNow } from '../core/clock.js';
import { fmtTimer } from '../core/format.js';
import * as S from '../services/live-mod.js';
import { modBadge, personSheet, tapAction } from './live-mod-parts.js';
import { liveKeyOf, modActive, mutedUntil, isBlocked, hasLink, permsOf, REST_OF_LIVE, WARNINGS } from '../../shared/live-mod.js';

/* What someone has seen already, so a reload doesn't show it as new: `${live}:${newest time}` / a notice's id. */
const recall = key => { try { return localStorage.getItem(`legends.mod.${key}`) || ''; } catch { return ''; } };
const remember = (key, v) => { try { localStorage.setItem(`legends.mod.${key}`, v); } catch {} };

/* ═══════════════ The team's state ═══════════════ */
export function teamState({ hostUid, me }) {
  const isHost = hostUid === me, subs = new Map(), fns = new Set();
  const M = {
    hostUid, me, isHost, room: null, live: null,
    rec: null, recErr: null,            // a moderator's own record
    mods: [], modsKnown: false, modsErr: null, channel: true, // the host's team
    chat: [], thread: [], alerts: [], requests: [], // newest first
    flags: new Map(),                   // uid → { name, avatar, text, at }: what this phone noticed in the chat
    seen: 0, direct: null, isHere: null, endedByMe: false,
    on(fn) { fns.add(fn); return () => fns.delete(fn); },
    changed(what) { for (const fn of [...fns]) try { fn(what); } catch (e) { console.error('[moderators]', e); } },
    active: () => isHost || modActive(M.rec, M.live),
    can: perm => isHost || (M.active() && M.rec.perms?.[perm] === true),
    /** Trusted with the emergency shutdown (never the host: they end their own live). */
    trusted: () => !isHost && M.active() && M.rec.emergency === true,
    /** The host's moderators that count now: the saved ones, and those of this live. */
    team: () => M.mods.filter(m => modActive(m, M.live)),
    roleOf(uid) {
      if (uid === hostUid) return 'host';
      if (isHost && M.modsKnown) return M.team().find(m => m.id === uid)?.role || null;
      return M.room?.mods?.[uid] || null;
    },
    channelOn: () => (isHost ? M.channel : M.rec?.channel !== false),
    call: (op, args) => S.modCall(op, hostUid, M.room, args),
    /** Messages of this live I haven't seen: the team chat's and the private ones, not mine, not the activity lines. */
    unread: () => [...M.chat, ...M.thread].filter(m => m.kind !== 'event' && m.from?.uid !== me && (m.live || M.live) === M.live && m.atMs > M.seen).length,
    markSeen() {
      const newest = Math.max(0, ...[...M.chat, ...M.thread].map(m => m.atMs || 0));
      if (newest > M.seen) { M.seen = newest; remember(`seen.${hostUid}`, `${M.live}:${newest}`); M.changed('seen'); }
    },
    /** The team couldn't be loaded: ask again now, not at the next try. */
    again() { subs.get('mods')?.off?.(); subs.delete('mods'); M.modsErr = null; sync(); M.changed('team'); },
    sync, destroy() { for (const s of subs.values()) s.off?.(); subs.clear(); fns.clear(); },
  };
  /* Each listener runs while it is wanted and allowed; a permission given back starts it again. */
  function keep(key, sig, start) {
    const cur = subs.get(key);
    if ((cur?.sig ?? null) === sig) return;
    cur?.off?.(); subs.delete(key);
    if (sig == null) return;
    const entry = { sig, off: null }; subs.set(key, entry);
    entry.off = start();
  }
  const into = (field, what) => (list, err) => { if (err) console.warn('[moderators]', what, err.code || err.message); M[field] = list; M.changed(what); };
  function sync(room = M.room) {
    const live = room && room.status === 'live' ? liveKeyOf(room) : null;
    M.room = room;
    if (live !== M.live) {
      M.live = live; M.chat = []; M.alerts = []; M.flags.clear();
      const [k, t] = recall(`seen.${hostUid}`).split(':'); M.seen = k === String(live) ? Number(t) || 0 : 0;
    }
    if (isHost) keep('mods', 'on', () => S.watchMods(hostUid, (list, err) => { M.mods = list; M.modsErr = err; M.modsKnown = !err; sync(); M.changed('team'); }));
    else keep('rec', 'on', () => S.watchMyRecord(hostUid, me, (rec, err) => { M.rec = rec; M.recErr = err; sync(); M.changed('me'); }));
    const team = isHost ? M.team().length > 0 : M.active(), key = live && team ? String(live) : null;
    if (isHost) keep('team', M.modsKnown ? 'on' : null, () => S.watchTeam(hostUid, t => { M.channel = t?.channel !== false; M.changed('team'); }));
    // With the team chat switched off, emergencies and what the team does still come in here.
    keep('chat', key, () => S.watchTeamChat(hostUid, live, into('chat', 'chat')));
    keep('thread', key, () => (isHost ? S.watchInbox(hostUid, into('thread', 'thread')) : S.watchThread(hostUid, me, into('thread', 'thread'))));
    keep('alerts', key && M.can('monitor') ? key : null, () => S.watchAlerts(hostUid, live, into('alerts', 'alerts')));
    if (!key) { M.chat = []; M.thread = []; }
    if (!key || !M.can('monitor')) M.alerts = [];
  }
  return M;
}

const dash = () => import('./live-mod-dash.js');
/** Go Live: the host's saved moderators and the history, before (or between) lives. */
export async function openTeamSheet(me, { tab = null } = {}) {
  try {
    const { openDashboard } = await dash(), M = teamState({ hostUid: me, me });
    M.sync(null);
    openDashboard(M, { tab, onClose: () => M.destroy() });
  } catch (e) { console.error('[moderators]', e); toast('This couldn\'t open. Check your connection and try again.', { type: 'error' }); }
}

/* ═══════════════ The live screen ═══════════════ */
const FLOOD = { n: 6, ms: 10000 }, SAME = { n: 3, ms: 30000 }, FLAG_AGAIN_MS = 60000;
/**
 * ctx: { hostUid, me, wrap (the live screen), chatEl, input (the chat's text box),
 *        getPresence(), getInvites() (the host's open requests), sessionOf(uid) (their video session now),
 *        watchRequests(cb) (a moderator's view of the requests to join the stage),
 *        direct (the host's own mute / delete without the server), extras(person, message) (more items on a person's sheet),
 *        setBadges(map) (host: repair the live's badge list), onChange(what) }
 */
export function liveModeration(ctx) {
  const { hostUid, me, wrap, chatEl, input } = ctx, isHost = hostUid === me;
  const M = teamState({ hostUid, me }), offs = [];
  M.direct = isHost ? ctx.direct : null;
  let first = true, knownRemoval = 0, wasActive = false, open = null, offRequests = null;

  /* ── Who's here ── */
  M.people = null; // a moderator's list of viewers, from the server (the dashboard loads it)
  M.isHere = uid => (isHost ? ctx.getPresence().some(p => p.uid === uid) : M.people ? M.people.some(p => p.uid === uid) : undefined);

  /** People with a new problem since I last looked at the People tab (the dashboard's tab shows it too). */
  M.news = () => new Set([...M.alerts.filter(a => a.atMs > peopleSeen).map(a => a.id), ...[...M.flags.values()].filter(f => f.at > peopleSeen).map(f => f.uid)]).size;
  M.sawPeople = () => { peopleSeen = serverNow(); };

  /* ── The shield: my dashboard ── */
  function button() {
    if (!M.room || !M.active()) return null;
    const n = M.unread() + M.news() + (M.can('approve') && !isHost ? M.requests.length : 0);
    const role = isHost ? null : M.rec.role;
    return h('button.round-btn.mod-btn', { 'aria-label': `${isHost ? 'Moderators' : 'Moderator dashboard'}${n ? ` (${n} new)` : ''}`, 'data-mod-open': '1', onclick: () => openDash() },
      raw(icon(role === 'lead' ? 'shieldStar' : 'shield', 20)), n ? h('span.badge', { 'data-mod-count': '1' }, n > 9 ? '9+' : String(n)) : null);
  }
  async function openDash(opts = {}) {
    try {
      const { openDashboard } = await dash();
      if (open || !M.active()) return open?.show(opts);
      tells.splice(0).forEach(t => t.el?.remove()); // it shows the same, in full
      open = openDashboard(M, { ...opts, getPresence: ctx.getPresence, openPerson: p => person(p), onClose: () => { open = null; ctx.onChange?.('button'); } });
    } catch (e) { console.error('[moderators]', e); toast('The dashboard couldn\'t open. Check your connection and try again.', { type: 'error' }); }
  }
  function person(p, message = null) {
    if (over || !M.active()) return null; // an old message's button, after the live ended or I stopped being a moderator
    return personSheet(M, p, { message, extras: ctx.extras?.(p, message) || [], onManage: isHost ? w => openDash({ tab: 'team', focus: w }) : null });
  }

  /* ── Cards at the top: for a viewer what the moderators told them, for the team an emergency ── */
  let card = null, over = false;
  function showCard({ kind, ico, title, text, reason = '', button: label = 'OK', onOk, more = null }) {
    if (over) return;
    card?.remove();
    const el = card = h(`div.mod-card.${kind}`, { role: 'alert', 'data-mod-card': kind },
      h('div.row.gap', { style: { alignItems: 'flex-start' } }, raw(icon(ico, 22)),
        h('div.grow', { style: { minWidth: 0 } }, h('b', title), h('div.small', text), reason ? h('div.small.mod-reason', { 'data-reason': '1' }, `Reason: ${reason}`) : null)),
      h('div.row.gap.end', more, h('button.btn.btn-sm.btn-primary', { type: 'button', 'data-mod-ok': '1', onclick: () => { el.remove(); if (card === el) card = null; onOk?.(); } }, label)));
    wrap.appendChild(el);
    try { navigator.vibrate?.(kind === 'emergency' ? [200, 100, 200] : 120); } catch {}
  }

  /* ── A viewer: what the moderators told me ── */
  let noticeOff = null, noticeFor = null, notice = null, mutedShown = null;
  function followNotice(live) {
    if (isHost || !live || noticeFor === live) return;
    noticeOff?.(); noticeFor = live;
    noticeOff = S.watchNotice(hostUid, live, me, (n, err) => {
      if (err) console.warn('[moderators] notice', err.code);
      notice = n; if (n) told(n);
    });
  }
  function told(n) {
    if (over) return ctx.onChange?.('notice'); // removed or blocked: the live screen shows the reason
    if (recall('notice') === n.id) return;
    const seen = () => remember('notice', n.id);
    if (n.kind === 'warn') return showCard({ kind: 'warn', ico: 'flag', title: WARNINGS[(n.level || 1) - 1] || 'Warning', reason: n.reason, onOk: seen,
      text: n.level >= WARNINGS.length ? 'This is the last warning from this live\'s moderators. Next they can mute or remove you.' : 'The moderators of this live ask you to follow the rules.' });
    if (n.kind === 'mute') {
      if (n.until <= serverNow()) return seen();
      mutedShown = n.until;
      return showCard({ kind: 'mute', ico: 'micOff', title: `You're muted ${S.untilText(n.until)}`, text: 'You can keep watching and send flames and gifts, but you can\'t chat.', reason: n.reason, onOk: seen });
    }
    if (n.kind === 'unseat') return showCard({ kind: 'unseat', ico: 'logout', title: 'You were taken off the stage', text: 'You can keep watching the live.', reason: n.reason, onOk: seen });
    if (n.kind === 'unmute') toast('You can chat again.', { type: 'success' });
    if (n.kind === 'warn_back') toast('A warning you got was taken back.', { type: 'success' });
    if (n.kind === 'unmute' || n.kind === 'warn_back') { card?.remove(); card = null; seen(); }
  }

  /* ── My mute: the text box counts down, and opens again by itself ── */
  let muteT = 0, mutedBefore = 0;
  const placeholder = input?.placeholder || '';
  const mutedNow = () => (isHost ? 0 : mutedUntil(M.room, me, serverNow()));
  function paintMute() {
    if (!input) return;
    clearTimeout(muteT);
    const until = mutedNow(), left = until && until < REST_OF_LIVE ? until - serverNow() : 0, wide = input.clientWidth >= 200;
    if (input.disabled !== !!until) input.disabled = !!until;
    const text = !until ? placeholder : left ? `${wide ? 'You\'re muted · ' : 'Muted '}${fmtTimer(left / 1000)}${wide ? ' left' : ''}` : wide ? 'You\'re muted in this live' : 'Muted';
    if (input.placeholder !== text) input.placeholder = text;
    input.dataset.muted = until ? '1' : '';
    // It ran out by itself (lifted earlier, the moderators' message says so).
    if (!until && mutedBefore && serverNow() >= mutedBefore) toast('Your mute is over. You can chat again.', { type: 'success' });
    mutedBefore = until;
    if (left) muteT = setTimeout(paintMute, (left % 1000) + 30);
    // Muted without a message from the server (the host's app did it directly): say so.
    if (until && !first && mutedShown !== until) { mutedShown = until; setTimeout(() => { if (mutedNow() === until && !(notice?.kind === 'mute' && notice.until === until) && !card) toast(`You've been muted in this chat ${S.untilText(until)}.`, { ms: 5000 }); }, 2500); }
    if (!until) mutedShown = null;
  }

  /* ── The pinned message, just above the chat ── */
  const pinEl = h('div.room-pin', { hidden: true, 'data-pinned': '1' });
  wrap.insertBefore(pinEl, chatEl.nextSibling);
  let pinKey = '';
  function paintPin() {
    const p = M.room?.pinned, key = p ? JSON.stringify([p.id, p.text, M.roleOf(p.uid), M.can('pin')]) : '';
    if (key === pinKey) return;
    pinKey = key; pinEl.hidden = !p;
    if (p) mount(pinEl, raw(icon('pin', 15)), h('button.pin-text', { type: 'button', 'aria-expanded': 'false', title: 'Show all of it', onclick: e => { const on = pinEl.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', String(on)); place(); } }, modBadge(M.roleOf(p.uid)), h('b', p.name || 'Legend'), ' ', p.text),
      M.can('pin') ? h('button.pin-x', { type: 'button', 'aria-label': 'Unpin this message', 'data-unpin': '1', onclick: () => tapAction(M, 'unpin', {}, 'Message unpinned.') }, raw(icon('close', 14))) : null);
    else { mount(pinEl); pinEl.classList.remove('open'); }
    place();
  }
  /** Right above the newest messages, as wide as the chat; the chat gives it that room (--pin-h).
      Where that would leave the chat a single line (the layout picker is open on a small phone), the
      pinned message waits. The chat stays at its newest line, unless somebody scrolled up in it. */
  let atEnd = true;
  chatEl.addEventListener('scroll', () => { atEnd = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 24; }, { passive: true });
  function place() {
    const need = pinEl.hidden ? 0 : pinEl.offsetHeight + 6, most = wrap.style.getPropertyValue('--chat-max');
    const wait = !!need && most.endsWith('px') && parseFloat(most) - Math.min(need, 44) < 60, on = !!need && !wait;
    pinEl.classList.toggle('waits', wait);
    wrap.style.setProperty('--pin-h', on ? `${need}px` : '0px');
    if (atEnd) chatEl.scrollTop = chatEl.scrollHeight;
    if (!on) return;
    const R = wrap.getBoundingClientRect(), C = chatEl.getBoundingClientRect();
    Object.assign(pinEl.style, { left: `${Math.round(C.left - R.left)}px`, width: `${Math.round(C.width)}px`, bottom: `${Math.round(R.bottom - C.bottom + C.height + 6)}px` });
  }
  const ro = new ResizeObserver(place);
  ro.observe(chatEl); ro.observe(wrap);

  /* ── The team: alerts and messages as they come in ── */
  let peopleSeen = serverNow(), known = {}, knownAlerts = null;
  /* At most two of these messages at once, so they don't cover the live: a third takes the place of the
     oldest, chatter before a report or a problem. The number on the shield says there is more. The open
     dashboard shows the same in its tabs, with a number on the one where something is new. */
  const tells = [];
  function tell(text, opts, important = true) {
    if (open) return;
    for (const t of [...tells]) if (!t.el?.isConnected) tells.splice(tells.indexOf(t), 1);
    if (tells.length >= 2) {
      const i = tells.findIndex(t => !t.important);
      if (i < 0 && !important) return;
      tells.splice(Math.max(i, 0), 1)[0].el.remove();
    }
    tells.push({ el: toast(text, opts), important });
  }
  const short = t => (t.length > 140 ? `${t.slice(0, 140)}…` : t);
  /** from: 'chat' (the team chat) | 'thread' (private messages) */
  function incoming(from) {
    const list = M[from].filter(m => m.from?.uid !== me && (m.live || M.live) === M.live), before = known[from];
    if (!before) { // the first look: only an emergency of the last two minutes that I haven't seen is still news
      known[from] = new Set(list.map(m => m.id));
      const now = list.find(m => m.kind === 'emergency' && m.atMs > M.seen && serverNow() - m.atMs < 120000);
      if (now) emergency(now);
      return;
    }
    for (const m of [...list].reverse()) {
      if (before.has(m.id)) continue;
      before.add(m.id);
      const to = m.mod ? (isHost ? m.mod.uid : 'host') : 'team';
      if (m.kind === 'emergency') emergency(m);
      else if (m.kind === 'report') tell(`${m.from.name}${m.who ? ` about ${m.who.name}` : ''}: ${short(m.text)}`, { ms: 8000, action: { label: 'Open', onClick: () => (m.who ? person(m.who) : openDash({ tab: 'chat', to })) } });
      else if (m.kind === 'text') tell(`${m.from.name}: ${short(m.text)}`, { ms: 5000, action: { label: 'Reply', onClick: () => openDash({ tab: 'chat', to }) } }, false);
    }
  }
  function emergency(m) {
    if (open) toast(`Emergency from ${m.from.name}: ${short(m.text)}`, { type: 'error', ms: 10000, action: { label: 'Open', onClick: () => openDash({ tab: 'chat' }) } }); // the card is behind the dashboard
    showCard({ kind: 'emergency', ico: 'alert', title: `Emergency from ${m.from.name}`, text: m.text,
      more: h('button.btn.btn-sm', { type: 'button', 'data-mod-reply': '1', onclick: () => { card?.remove(); card = null; openDash({ tab: 'chat' }); } }, 'Open team chat') });
  }
  function newAlerts() {
    const now = new Map(M.alerts.map(a => [a.id, a.problems]));
    if (knownAlerts) for (const a of M.alerts) if ((knownAlerts.get(a.id) || 0) < a.problems) {
      if (a.by?.uid === me) continue; // it was me who just did something about it
      const what = { block: `was blocked from this live after ${a.problems} problems.`, remove: `was removed after ${a.problems} problems in this live.` }[a.last] || `keeps causing problems: ${a.problems} in this live.`;
      tell(`${a.who?.name || 'Someone'} ${what}`, { ms: 8000, action: { label: 'Open', onClick: () => person({ ...a.who, avatar: a.avatar }) } });
    }
    knownAlerts = now;
  }
  offs.push(M.on(what => {
    if (what === 'chat' || what === 'thread') incoming(what);
    if (what === 'alerts') newAlerts();
    if (what === 'me') { recLoaded = true; meChanged(); }
    if (what === 'team') repair();
    if (what === 'team' || what === 'me') { paintPin(); requests(); }
    ctx.onChange?.(what === 'team' || what === 'me' ? 'team' : 'button');
  }));
  /* A moderator: what the host just gave or took. */
  let myPerms = null, recLoaded = false, meKnown = false;
  function meChanged() {
    if (isHost || !recLoaded || !M.room) return;
    const active = M.active(), perms = active ? JSON.stringify([permsOf(M.rec.perms), M.rec.emergency === true, M.rec.role]) : null;
    if (!meKnown) { meKnown = true; wasActive = active; myPerms = perms; return; } // as I came in
    if (active && !wasActive) toast(`You're now a ${M.rec.role === 'lead' ? 'lead moderator' : 'moderator'} of this live. The shield opens your dashboard.`, { type: 'success', ms: 6000 });
    else if (!active && wasActive) { toast('You\'re no longer a moderator of this live.', { ms: 5000 }); open?.close(); known = {}; knownAlerts = null; M.people = null; }
    else if (active && myPerms && perms !== myPerms) toast('The host changed what you may do here.', { ms: 4500 });
    wasActive = active; myPerms = perms;
  }
  /* A moderator who may see or answer requests to join the stage. */
  function requests() {
    const want = !isHost && !!M.live && (M.can('requests') || M.can('approve'));
    if (want === !!offRequests) return;
    if (!want) { offRequests(); offRequests = null; M.requests = []; return; }
    offRequests = ctx.watchRequests(list => { M.requests = list.filter(i => i.kind === 'request' && i.status === 'pending'); M.changed('requests'); });
  }
  /* The host's screen: the live's badge list matches the team, also when it couldn't be read as the
     live started. A little later, so it never argues with a change the server is just making. */
  let repairT = 0;
  function repair() {
    if (!isHost || !M.modsKnown || !M.live) return;
    const want = () => Object.fromEntries(M.team().map(m => [m.id, m.role === 'lead' ? 'lead' : 'mod']).sort());
    const same = () => JSON.stringify(want()) === JSON.stringify(Object.fromEntries(Object.entries(M.room?.mods || {}).sort()));
    clearTimeout(repairT);
    if (!same()) repairT = setTimeout(() => { if (M.live && M.modsKnown && !same()) ctx.setBadges?.(want())?.catch?.(() => {}); }, 4000);
  }

  /* ── Flooding, the same text over and over, links: this phone notices, for people who can do something ── */
  const recent = new Map(), looked = new Set(), cameIn = serverNow();
  function chat(msgs) {
    const now = serverNow(), fresh = msgs.filter(m => m.type === 'chat' && m.userId && !looked.has(m.id));
    const began = looked.size > 0;
    for (const m of fresh) looked.add(m.id);
    if (looked.size > 600) { looked.clear(); msgs.forEach(m => looked.add(m.id)); }
    if (!M.can('monitor') || !M.active()) return;
    for (const m of fresh) {
      if (m.userId === me || M.roleOf(m.userId)) continue;
      if (!began && !(m.createdAt?.toMillis?.() > cameIn)) continue; // the chat as it was when I came in
      const list = (recent.get(m.userId) || []).filter(x => now - x.at < SAME.ms); list.push({ at: now, text: String(m.text || '').trim().toLowerCase() }); recent.set(m.userId, list);
      const many = list.filter(x => now - x.at < FLOOD.ms).length >= FLOOD.n, same = list.filter(x => x.text === list.at(-1).text).length >= SAME.n;
      const text = many ? 'is flooding the chat' : same ? 'keeps sending the same message' : hasLink(m.text) ? 'sent a link' : null;
      if (!text) continue;
      const before = M.flags.get(m.userId);
      M.flags.set(m.userId, { uid: m.userId, name: m.name, avatar: m.avatar || '', text, at: now });
      if (before && now - before.at < FLAG_AGAIN_MS && before.text === text) continue;
      tell(`${m.name} ${text}.`, { ms: 6000, action: { label: 'Open', onClick: () => person({ uid: m.userId, name: m.name, avatar: m.avatar }, m) } });
      M.changed('flags');
    }
  }

  /* ── Each change of the live ── */
  const refusedSessions = new Map(); // uid → the video session they had when they were removed
  let badgeKey = '', roomKey = '';
  /** → { block, reason } when I'm out of this live, else null. */
  function room(r) {
    const prev = M.room; M.sync(r); followNotice(M.live);
    // Someone was just removed: their phone leaves by itself, and this one stops sending to that session.
    for (const [uid, x] of Object.entries(r.removed || {})) if (prev && x.at !== prev.removed?.[uid]?.at) { const s = ctx.sessionOf?.(uid); if (s) refusedSessions.set(uid, s); }
    const mine = r.removed?.[me];
    if (first) knownRemoval = mine?.at || 0; // from before: I came back in
    if (!meKnown) meChanged();
    requests(); paintMute(); paintPin(); repair();
    const badges = JSON.stringify([r.mods, r.startedAt ? 1 : 0]);
    if (badges !== badgeKey) { badgeKey = badges; ctx.onChange?.('badges'); }
    const key = JSON.stringify([r.seats && Object.keys(r.seats), r.mutes, r.mutedUids, r.removed, r.mods, r.pinned?.id, r.battleId]);
    if (key !== roomKey) { roomKey = key; M.changed('room'); }
    first = false;
    if (isHost || !mine || !(mine.block || (mine.at || 0) !== knownRemoval)) return null;
    return { block: mine.block === true, reason: notice && (notice.kind === 'remove' || notice.kind === 'block') ? notice.reason || '' : '' };
  }

  return {
    M, room, chat, button, person, openDash, place,
    badge: uid => modBadge(M.roleOf(uid)),
    mutedNow, active: () => M.active(), can: M.can,
    /** Why I was removed, once the server's message is here. */
    reason: () => (notice && (notice.kind === 'remove' || notice.kind === 'block') ? notice.reason || '' : ''),
    /** Video goes to nobody who was blocked from this live, nor to the visit someone was removed from. */
    isRefused: (uid, session) => isBlocked(M.room, uid) || (refusedSessions.has(uid) && refusedSessions.get(uid) === session),
    /** I'm out, or the live is over: nothing of mine stays on the screen. */
    clear() { over = true; card?.remove(); card = null; open?.close(); pinEl.hidden = true; clearTimeout(muteT); clearTimeout(repairT); },
    destroy() { offs.forEach(f => f()); noticeOff?.(); offRequests?.(); clearTimeout(muteT); clearTimeout(repairT); ro.disconnect(); open?.close(); card?.remove(); M.destroy(); },
  };
}
