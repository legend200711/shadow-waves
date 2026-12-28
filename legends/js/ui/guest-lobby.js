/**
 * guest-lobby.js — HOST VS GUESTS invitations on the live screen (services/guest-battle.js).
 *
 *   guestSetupPanel(ctx) → { el, paint() }   the host's panel in the Battle sheet. Before any
 *       invitation: pick up to 5 guests on stage, the length (1, 3 or 5 minutes), battle too or
 *       only host, Send invitations. Then: each invited guest's answer as it comes in; remove a
 *       guest, replace one who declined, invite again, invite more; change the length or battle
 *       too / only host; Start once two people can battle; Cancel invitations.
 *   lobbyBanner(ctx)                         the same invitations, short, docked on the host's screen.
 *   inviteCard(ctx)                          an invited guest's Accept / Decline (at the top), then
 *                                            their answer (docked, short).
 *
 * Nothing here touches the live or anyone's seat: a guest who declines stays on stage, connected.
 * ctx: { hostUid, getPeople() (on stage now, host first), getLobby() (the open invitations or null),
 *        onInviteViewers() (the stage invite sheet), onSent() (the invitations are out: the Battle
 *        sheet closes, their summary is docked on the stage), onStarted(), onPaint(open) (after each redraw:
 *        whether invitations are out), battleState() ('none' | 'ended': last battle's results on
 *        screen, closed as the invitations go out | 'busy': a battle still running or being decided) }
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './components.js';
import { toast, errMsg } from './toast.js';
import { confirmSheet } from './sheet.js';
import { APP } from '../core/config.js';
import * as GB from '../services/guest-battle.js';

const mins = sec => `${Math.max(1, Math.round(sec / 60))} min`;
const STATUS = {
  accepted: { label: 'Accepted', cls: 'ok' },
  pending: { label: 'Waiting…', cls: 'wait' },
  declined: { label: 'Declined', cls: 'no' },
};
/* A button that locks while its write is saved; a failed write unlocks it and says why. */
const act = (attrs, label, run) => h(attrs.tag || 'button.btn.btn-xs', { ...attrs, tag: undefined, onclick: async e => {
  const btn = e.currentTarget; btn.disabled = true;
  try { await run(); } catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
} }, label);
function seg(label, attr, options, current, onPick) {
  return h('div.row.gap-sm.gb-opt', h('span.small.muted', label),
    h('div.seg.grow', { role: 'group', 'aria-label': label }, options.map(([value, text]) => h(`button${value === current ? '.active' : ''}`,
      { type: 'button', [attr]: String(value), 'aria-pressed': String(value === current), onclick: () => { if (value !== current) onPick(value); } }, text))));
}

export function guestSetupPanel({ hostUid, getPeople, getLobby, onInviteViewers, onSent, onStarted, onPaint, battleState = () => 'none' }) {
  const el = h('div.gb-setup', { 'data-guest-setup': '1' });
  // Before the invitations go out: what the host has picked so far.
  let picked = null, hostPlays = null, durationSec = APP.battleSeconds, sig = '', mode = '';
  const paint = (force = false) => {
    const people = getPeople(), lobby = getLobby();
    const open = lobby && lobby.status === 'invited' ? lobby : null;
    const next = JSON.stringify([people.map(p => [p.uid, p.name]), open && [open.id, open.invited, open.accepted, open.declined, open.hostPlays, open.durationSec], picked && [...picked], hostPlays, durationSec, battleState()]);
    if (!force && next === sig) return;
    sig = next;
    if (open) paintLobby(open, people); else paintSetup(people);
    // Invitations sent (or over): the sheet shows the panel from its top again.
    const now = open ? `lobby:${open.id}` : 'setup';
    if (mode && now !== mode) el.closest('.sheet-body')?.scrollTo({ top: 0 });
    mode = now;
    el.dataset.mode = open ? 'lobby' : 'setup';
    onPaint?.(!!open);
  };

  function paintSetup(people) {
    const guests = people.filter(p => p.uid !== hostUid);
    if (!picked) picked = new Set(guests.slice(0, GB.MAX_GUESTS).map(g => g.uid));
    for (const u of [...picked]) if (!guests.some(g => g.uid === u)) picked.delete(u);
    if (hostPlays == null) hostPlays = guests.length < 2;
    const n = picked.size;
    const err = !guests.length ? null : battleState() === 'busy' ? 'Wait until the battle on screen has its results.'
      : !n ? 'Pick at least one guest.' : n > GB.MAX_GUESTS ? `Up to ${GB.MAX_GUESTS} guests.`
      : !hostPlays && n < 2 ? 'Pick two guests, or battle too: a battle needs two people.' : null;
    mount(el,
      h('div.section', h('div.label', 'Host vs Guests')),
      h('p.muted.small', 'Invite up to 5 guests on your stage to battle each other, everyone on their own. You host it, or battle too. Viewers\' taps score; gifts don\'t.'),
      !guests.length ? h('div.notice.info', { 'data-guest-none': '1' }, 'Only guests on your stage can battle. Bring viewers on stage first.',
        h('button.btn.btn-sm', { style: { marginTop: '8px' }, 'data-guest-invite-viewers': '1', onclick: () => onInviteViewers?.() }, raw(icon('userPlus', 14)), 'Invite on stage')) : [
        seg('You', 'data-host-plays', [[false, 'Only host'], [true, 'Battle too']], hostPlays, v => { hostPlays = v; paint(true); }),
        seg('Length', 'data-guest-length', GB.LENGTHS.map(s => [s, mins(s)]), durationSec, v => { durationSec = v; paint(true); }),
        h('div.tiny.muted.gb-sub', `Guests on stage · pick up to ${GB.MAX_GUESTS}`),
        ...guests.map(g => h('div.sb-person', { 'data-setup-guest': g.uid },
          avatar({ displayName: g.name, avatar: g.avatar }, 'sm'),
          h('div.grow', h('div.truncate', { style: { fontWeight: 700 } }, g.name), h('div.tiny.muted', `Position ${g.slot + 1}`)),
          h('div.sb-team-pick', h(`button${picked.has(g.uid) ? '.on' : ''}`, { type: 'button', style: { '--c': '#2f8cff' }, 'data-guest-pick': g.uid, 'aria-pressed': String(picked.has(g.uid)),
            onclick: () => { if (picked.has(g.uid)) picked.delete(g.uid); else if (picked.size < GB.MAX_GUESTS) picked.add(g.uid); else toast(`Up to ${GB.MAX_GUESTS} guests.`); paint(true); } },
            picked.has(g.uid) ? 'Invited' : 'Invite')))),
        err ? h('p.small.gb-warn', { 'data-guest-error': '1' }, err) : null,
        h('button.btn.btn-primary.btn-block', { 'data-send-invites': '1', disabled: !!err, onclick: async e => {
          const btn = e.currentTarget; btn.disabled = true; // (the event forgets it during the wait)
          const now = getPeople(), host = now.find(p => p.uid === hostUid) || {};
          try {
            const state = battleState();
            if (state === 'busy') throw new Error('Wait until the battle on screen has its results.');
            await GB.createLobby({ hostUid, host, guests: now.filter(p => picked.has(p.uid)), hostPlays, durationSec, closeBattle: state === 'ended' });
            toast(`Invitation${picked.size === 1 ? '' : 's'} sent.`);
            picked = null; hostPlays = null;
            onSent?.();
          } catch (x) { toast(x.code === 'permission-denied' ? 'Host vs Guests battles aren\'t available yet.' : errMsg(x), { type: 'error' }); btn.disabled = false; }
        } }, raw(icon('send', 16)), `Send ${n || ''} invitation${n === 1 ? '' : 's'}`)]);
  }

  function paintLobby(lobby, people) {
    const here = new Map(people.map(p => [p.uid, p]));
    const comp = GB.competitorsOf(lobby, people);
    const err = GB.startError(lobby, people);
    const free = people.filter(p => p.uid !== hostUid && !lobby.invited.includes(p.uid));
    const full = lobby.invited.length >= GB.MAX_GUESTS;
    const nameOf = u => here.get(u)?.name || lobby.names?.[u] || 'Legend';
    const rows = lobby.invited.map(u => {
      const answer = GB.answerOf(lobby, u), s = STATUS[answer], onStage = here.has(u);
      return h('div.sb-person.gb-invitee', { 'data-invitee': u, 'data-answer': answer },
        avatar({ displayName: nameOf(u), avatar: here.get(u)?.avatar || lobby.avatars?.[u] || '' }, 'sm'),
        h('div.grow', h('div.truncate', { style: { fontWeight: 700 } }, nameOf(u)),
          h('div.row.gap-sm', { style: { alignItems: 'center', flexWrap: 'wrap' } },
            h(`span.gb-status.${s.cls}`, { 'data-invite-status': answer }, s.label),
            onStage ? null : h('span.tiny.gb-warn', { 'data-left-stage': u }, 'Left the stage'))),
        h('div.row.gap-sm',
          answer === 'declined' ? act({ 'data-reinvite': u }, 'Invite again', () => GB.inviteGuest(lobby, { uid: u, name: nameOf(u), avatar: here.get(u)?.avatar || '' })) : null,
          act({ 'data-uninvite': u, tag: 'button.btn.btn-xs.btn-ghost' }, 'Remove', () => GB.uninviteGuest(lobby, u))),
        // Replace a guest who declined with someone else on stage, in one tap.
        answer === 'declined' && free.length ? h('div.gb-replace', { 'data-replace-for': u }, h('span.tiny.muted', 'Replace with:'),
          free.map(p => act({ 'data-replace': `${u}:${p.uid}`, tag: 'button.chip' }, p.name, async () => {
            await GB.uninviteGuest(lobby, u);
            await GB.inviteGuest({ ...lobby, invited: lobby.invited.filter(x => x !== u) }, p);
            toast(`${p.name} invited in ${nameOf(u)}'s place.`);
          }))) : null);
    });
    mount(el,
      h('div.section', h('div.label', 'Host vs Guests · invitations')),
      seg('You', 'data-host-plays', [[false, 'Only host'], [true, 'Battle too']], !!lobby.hostPlays, v => GB.setLobbyOptions(lobby, { hostPlays: v }).catch(x => toast(errMsg(x), { type: 'error' }))),
      seg('Length', 'data-guest-length', GB.LENGTHS.map(s => [s, mins(s)]), lobby.durationSec, v => GB.setLobbyOptions(lobby, { durationSec: v }).catch(x => toast(errMsg(x), { type: 'error' }))),
      h('div.tiny.muted.gb-sub', `Invited · ${lobby.invited.length} of ${GB.MAX_GUESTS}`),
      ...rows,
      free.length ? h('div.tiny.muted.gb-sub', 'On stage, not invited') : null,
      ...free.map(p => h('div.sb-person', { 'data-free-guest': p.uid }, avatar({ displayName: p.name, avatar: p.avatar }, 'sm'),
        h('div.grow', h('div.truncate', { style: { fontWeight: 700 } }, p.name), h('div.tiny.muted', `Position ${p.slot + 1}`)),
        act({ 'data-invite-guest': p.uid, disabled: full, tag: 'button.btn.btn-xs.btn-primary' }, 'Invite', () => GB.inviteGuest(lobby, p)))),
      h('div.gb-comp', { 'data-competitors': comp.map(p => p.uid).join(',') },
        h('span.tiny.muted', `In the battle if you start now (${comp.length}):`),
        h('div.row.gap-sm', { style: { flexWrap: 'wrap' } }, comp.length ? comp.map(p => h('span.chip.gb-comp-chip', avatar({ displayName: p.name, avatar: p.avatar }, 'xs'), p.uid === hostUid ? `${p.name} (you)` : p.name))
          : h('span.tiny.muted', 'nobody yet'))),
      err ? h('p.small.gb-warn', { 'data-start-error': '1' }, err) : null,
      h('button.btn.btn-primary.btn-block', { 'data-start-guest-battle': '1', disabled: !!err, onclick: e => start(e, lobby) }, raw(icon('battle', 18)), `Start battle${comp.length >= 2 ? ` · ${comp.length}` : ''}`),
      h('button.btn.btn-block.gb-cancel', { 'data-cancel-invites': '1', onclick: () => cancel(lobby) }, 'Cancel invitations'));
  }
  async function start(e, lobby) {
    const btn = e.currentTarget; btn.disabled = true;
    try { await GB.startGuestBattle(getLobby() || lobby, getPeople()); onStarted?.(); }
    catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
  }
  async function cancel(lobby) {
    const yes = await confirmSheet({ title: 'Cancel the invitations?', message: 'Nobody is taken off the stage. You can send new invitations any time.', confirm: 'Cancel invitations', danger: true });
    if (!yes) return;
    try { await GB.cancelLobby(lobby); toast('Invitations cancelled.'); } catch (x) { toast(errMsg(x), { type: 'error' }); }
  }
  paint(true);
  return { el, paint };
}

/** The open invitations, short, on the host's live screen: who said yes, who is still deciding, Start. */
export function lobbyBanner({ lobby, people, hostUid, onManage, onStarted }) {
  const here = new Map(people.map(p => [p.uid, p]));
  const count = a => lobby.invited.filter(u => GB.answerOf(lobby, u) === a).length;
  const comp = GB.competitorsOf(lobby, people), err = GB.startError(lobby, people);
  return h('div.gb-dock-card.gb-banner', { 'data-guest-lobby': lobby.id },
    h('div.row.gap-sm', { style: { alignItems: 'center' } }, h('span.gb-banner-ico', raw(icon('battle', 16))),
      h('div.grow', { style: { minWidth: 0 } }, h('div.truncate', h('b', 'Host vs Guests'), h('span.tiny.muted', ` · ${mins(lobby.durationSec)}${lobby.hostPlays ? ' · you battle too' : ''}`)),
        h('div.tiny.muted.truncate', { 'data-lobby-counts': `${count('accepted')},${count('pending')},${count('declined')}` },
          `${count('accepted')} accepted · ${count('pending')} waiting${count('declined') ? ` · ${count('declined')} declined` : ''}`)),
      h('button.btn.btn-xs', { 'data-lobby-manage': '1', onclick: () => onManage?.() }, 'Manage'),
      h('button.btn.btn-xs.btn-primary', { 'data-lobby-start': '1', disabled: !!err, title: err || '', onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true;
        try { await GB.startGuestBattle(lobby, people); onStarted?.(); } catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
      } }, comp.length >= 2 ? `Start · ${comp.length}` : 'Start')),
    h('div.gb-banner-list', lobby.invited.map(u => {
      const a = GB.answerOf(lobby, u);
      return h(`span.gb-mini.${STATUS[a].cls}`, { 'data-banner-invitee': u, 'data-answer': a, title: STATUS[a].label },
        avatar({ displayName: here.get(u)?.name || lobby.names?.[u] || 'Legend', avatar: here.get(u)?.avatar || lobby.avatars?.[u] || '' }, 'xs'),
        h('span.truncate', here.get(u)?.name || lobby.names?.[u] || 'Legend'));
    })));
}

/** An invited guest's card: Accept / Decline; once answered, a short line they can change until the start. */
export function inviteCard({ lobby, me, hostName, hostAvatar }) {
  const answer = GB.answerOf(lobby, me);
  if (!answer) return null;
  const others = lobby.invited.filter(u => u !== me).map(u => lobby.names?.[u] || 'Legend');
  const who = [lobby.hostPlays ? `${hostName} (host)` : null, ...others].filter(Boolean);
  const answerBtn = (yes, label, primary) => h(`button.btn.${answer === 'pending' ? 'btn-sm' : 'btn-xs'}${primary ? '.btn-primary' : ''}`, { [yes ? 'data-accept-guest-battle' : 'data-decline-guest-battle']: lobby.id, onclick: async e => {
    const btn = e.currentTarget; btn.disabled = true;
    try { await GB.answerInvite(lobby, me, yes); toast(yes ? 'You\'re in. The host starts the battle.' : 'Declined. You stay on stage.'); }
    catch (x) { toast(errMsg(x), { type: 'error' }); btn.disabled = false; }
  } }, label);
  if (answer === 'pending') {
    return h('div.invite-banner.gb-invite', { 'data-guest-invite': lobby.id },
      h('div.row.gap', avatar({ displayName: hostName, avatar: hostAvatar }, 'md'),
        h('div.grow', h('b', `${hostName} invited you to a battle`),
          h('div.small.muted', { 'data-invite-details': '1' }, `Host vs Guests · ${mins(lobby.durationSec)} · everyone on their own${who.length ? ` · with ${who.join(', ')}` : ''}`),
          h('div.tiny.muted', lobby.hostPlays ? `${hostName} battles too.` : `${hostName} hosts and doesn't battle.`))),
      h('div.row.gap.end', { style: { marginTop: '10px' } }, answerBtn(false, 'Decline'), answerBtn(true, 'Accept', true)));
  }
  const yes = answer === 'accepted';
  return h(`div.gb-dock-card.gb-invite.gb-answered.${yes ? 'ok' : 'no'}`, { 'data-guest-invite': lobby.id, 'data-my-answer': answer },
    h('div.row.gap-sm', { style: { alignItems: 'center' } }, h('span.gb-banner-ico', raw(icon(yes ? 'check' : 'close', 14))),
      h('div.grow.small', { style: { minWidth: 0 } }, yes ? `You're in ${hostName}'s battle. Waiting for the start…` : `You declined ${hostName}'s battle. You stay on stage.`),
      yes ? answerBtn(false, 'Leave') : answerBtn(true, 'Join', true)));
}
