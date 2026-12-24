/**
 * live-mod-parts.js — what the live screen (ui/live-mod.js) and the Moderator Dashboard
 * (ui/live-mod-dash.js) share: the badges, the action form, the sheet for one person, and the
 * emergency shutdown dialog.
 *
 * `M` is the team's state (ui/live-mod.js teamState): who I am in this live, what I may do, the team.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar, toggle } from './components.js';
import { openSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { serverNow } from '../core/clock.js';
import * as S from '../services/live-mod.js';
import { REASONS, MAX_REASON, MAX_TEAM_TEXT, MUTE_MINUTES, muteLabel, WARNINGS, mutedUntil, isBlocked } from '../../shared/live-mod.js';

/* ═══════════════ Badges ═══════════════ */
const BADGES = {
  host: { cls: 'mb-host', icon: 'crown', label: 'Host', text: '' },
  lead: { cls: 'mb-lead', icon: 'shieldStar', label: 'Lead moderator', text: 'LEAD' },
  mod: { cls: 'mb-mod', icon: 'shield', label: 'Moderator', text: 'MOD' },
};
/** 'host' (gold crown) | 'lead' (special shield) | 'mod' (electric-blue MOD shield) | null */
export function modBadge(role) {
  const b = Object.hasOwn(BADGES, String(role)) ? BADGES[role] : null;
  return b && h(`span.mb.${b.cls}`, { role: 'img', 'aria-label': b.label, title: b.label, 'data-badge': role }, raw(icon(b.icon, 12)), b.text);
}

/* ═══════════════ Doing things ═══════════════ */
const said = e => e?.userMessage || errMsg(e);
/** Done. The host can take most things back right away. */
function told(M, text, r, undo) {
  toast(text, { type: 'success', ms: undo ? 7000 : 3200, action: undo && M.isHost && r?.id && !r.duplicate ? { label: 'Undo', onClick: () => takeBack(M, r.id) } : null });
}
export async function takeBack(M, log) {
  try { await M.call('reverse', { log }); toast('Taken back.', { type: 'success' }); return true; }
  catch (e) { toast(said(e), { type: 'error', ms: 4500 }); return false; }
}
/**
 * An action without a form. direct (the host's own live only): how the app did this before moderators
 * existed, for when the server can't be reached.
 */
export async function tapAction(M, op, args, text, { undo = false, direct = null } = {}) {
  try {
    let r;
    try { r = await M.call(op, args); } catch (e) { if (!direct || !M.isHost || !S.unreachable(e)) throw e; await direct(); r = {}; }
    if (text) told(M, typeof text === 'function' ? text(r) : text, r, undo);
    return r;
  } catch (e) { toast(said(e), { type: 'error', ms: 4500 }); return null; }
}
/**
 * A moderation form: what is going to happen, sometimes a choice, a reason (quick picks or typed), then
 * the button. A refusal is shown in the form, so nothing typed is lost; when another moderator acted a
 * moment ago, or the person is competing in the battle, it asks again instead of just doing it.
 *   reason: 'optional' | 'needed' | 'text' (a message, no quick picks) | null
 *   agree:  a sentence that has to be switched on first
 *   content: more of the form (the caller keeps what is picked there)
 *   run({ reason, choice }, extra) does it
 */
export function modForm({ title, who = null, text = '', content = null, choices = null, choice = null, reason = 'optional', hint = '', agree = '', confirm, danger = false, run, attrs = {} }) {
  let picked = choice, agreed = !agree, busy = false, extra = {}, label = confirm;
  const note = reason ? h('textarea.textarea', { rows: 2, maxlength: reason === 'text' ? MAX_TEAM_TEXT : MAX_REASON, 'aria-label': reason === 'text' ? 'Message' : 'Reason', 'data-mod-reason': '1',
    placeholder: hint || (reason === 'needed' ? 'Reason (required)' : 'Reason (optional)'), oninput: () => paint() }) : null;
  const quick = reason && reason !== 'text' ? h('div.chips.wrap') : null;
  const picks = choices ? h('div.chips.wrap.mod-choices', { role: 'group' }) : null;
  const error = h('div.notice.error', { role: 'alert', hidden: true, 'data-mod-error': '1' });
  const go = h(`button.btn.${danger ? 'btn-danger' : 'btn-primary'}`, { type: 'button', 'data-confirm': '1', onclick: submit });
  const ready = () => agreed && (!choices || picked != null) && (reason !== 'needed' || note.value.trim().length >= 3) && (reason !== 'text' || !!note.value.trim());
  function paint() {
    if (quick) mount(quick, REASONS.map(r => h(`button.chip${note.value === r ? '.active' : ''}`, { type: 'button', 'aria-pressed': String(note.value === r), onclick: () => { note.value = note.value === r ? '' : r; paint(); } }, r)));
    if (picks) mount(picks, choices.map(([v, l]) => h(`button.chip${v === picked ? '.active' : ''}`, { type: 'button', 'aria-pressed': String(v === picked), 'data-choice': String(v), onclick: () => { picked = v; paint(); } }, l)));
    go.disabled = busy || !ready();
    go.textContent = busy ? 'One moment…' : label;
  }
  async function submit() {
    if (busy || !ready()) return;
    busy = true; error.hidden = true; paint();
    try { await run({ reason: note?.value.trim() || '', choice: picked }, extra); sheet.close(); } catch (e) {
      busy = false;
      if (e.code === 'just_handled') { extra = { ...extra, again: true }; label = 'Do it anyway'; }
      else if (e.code === 'in_battle') { extra = { ...extra, battleOk: true }; label = 'Take them out of the battle'; }
      mount(error, said(e)); error.hidden = false; paint();
    }
  }
  const sheet = openSheet({ title, cls: 'sheet-default mod-form', content: [
    who ? h('div.row.gap.mod-who', avatar({ displayName: who.name, avatar: who.avatar }, 'sm'), h('b.truncate', who.name)) : null,
    text ? h('p.muted.small', text) : null, content, picks,
    quick ? h('div.label.mod-gap', 'Reason') : null, quick, note,
    agree ? h('div.mod-agree', toggle(false, v => { agreed = v; paint(); }, agree), h('span.small', agree)) : null,
    error,
    h('div.row.gap.end.mod-gap', h('button.btn.btn-ghost', { type: 'button', onclick: () => sheet.close() }, 'Cancel'), go),
  ].filter(Boolean) });
  Object.entries(attrs).forEach(([k, v]) => sheet.panel.setAttribute(k, v));
  paint();
  return sheet;
}

/* ═══════════════ The actions on one person ═══════════════ */
const forHowLong = m => (m === 0 ? 'for the rest of the live' : `for ${muteLabel(m)}`);
export function warnForm(M, who, warnings = null) {
  const next = warnings == null ? null : WARNINGS[Math.min(warnings, WARNINGS.length - 1)];
  modForm({ title: next ? `${next} for ${who.name}?` : `Warn ${who.name}?`, who, attrs: { 'data-form': 'warn' },
    text: `${who.name} sees the warning and your reason on their screen. They aren't told which moderator it came from.${warnings === 2 ? ' After the final warning you can mute or remove them.' : ''}`,
    confirm: next ? `Give ${next.toLowerCase()}` : 'Warn', danger: true,
    run: async ({ reason }, extra) => { const r = await M.call('warn', { uid: who.uid, reason, ...extra }); told(M, `${who.name} got the ${(WARNINGS[(r.level || 1) - 1] || 'warning').toLowerCase()}.`, r, true); } });
}
export function muteForm(M, who) {
  modForm({ title: `Mute ${who.name}?`, who, attrs: { 'data-form': 'mute' },
    text: `${who.name} can keep watching and send gifts, but can't chat. The mute ends by itself.`,
    choices: MUTE_MINUTES.map(m => [m, muteLabel(m)]), choice: 5, confirm: 'Mute', danger: true,
    run: async ({ reason, choice }, extra) => {
      let r;
      try { r = await M.call('mute', { uid: who.uid, minutes: choice, reason, ...extra }); } catch (e) {
        if (!M.isHost || !M.direct || !S.unreachable(e)) throw e;
        await M.direct.mute(who.uid, choice); r = {};
      }
      told(M, `${who.name} can't chat ${forHowLong(choice)}.`, r, true);
    } });
}
export function removeForm(M, who, block) {
  modForm({ title: block ? `Remove and block ${who.name}?` : `Remove ${who.name} from the live?`, who, attrs: { 'data-form': block ? 'block' : 'remove' },
    text: block ? `${who.name} leaves this live and can't come back to it. Your next lives aren't affected.` : `${who.name} leaves the live now. They can come back later; to keep them out, block them.`,
    confirm: block ? 'Remove and block' : 'Remove', danger: true,
    run: async ({ reason }, extra) => { const r = await M.call('remove', { uid: who.uid, block, reason, ...extra }); told(M, block ? `${who.name} was removed and can't come back to this live.` : `${who.name} was removed from the live.`, r, block); } });
}
export function clearForm(M, who) {
  modForm({ title: `Remove all of ${who.name}'s messages?`, who, attrs: { 'data-form': 'clear' }, text: 'Everything they wrote in this live\'s chat goes. They can still chat; to stop that, mute them.', confirm: 'Remove messages', danger: true,
    run: async ({ reason }) => { const r = await M.call('clear', { uid: who.uid, reason }); told(M, r.count ? `${r.count} ${r.count === 1 ? 'message' : 'messages'} removed.` : 'They have no messages in this live.', r, r.count > 0); } });
}
export function linksForm(M) {
  modForm({ title: 'Remove every message with a link?', attrs: { 'data-form': 'links' }, text: 'Chat messages with web addresses go. Messages from the host and the moderators stay.', confirm: 'Remove links', danger: true, reason: null,
    run: async () => { const r = await M.call('links', { reason: 'Unwanted links' }); told(M, r.count ? `${r.count} ${r.count === 1 ? 'message' : 'messages'} with links removed.` : 'No messages with links in this live.', r, r.count > 0); } });
}
export function deleteForm(M, who, message) {
  modForm({ title: 'Delete this message?', who, text: `“${message.text}”`, attrs: { 'data-form': 'delete' }, confirm: 'Delete message', danger: true,
    run: async ({ reason }) => { const r = await M.call('delete', { message: message.id, reason }); told(M, 'Message deleted.', r, true); } });
}
export function unseatForm(M, who) {
  modForm({ title: `Take ${who.name} off the stage?`, who, attrs: { 'data-form': 'unseat' }, text: `${who.name}'s camera and microphone leave the stage. They stay in the live as a viewer.`, confirm: 'Take off the stage', danger: true,
    run: async ({ reason }, extra) => { const r = await M.call('unseat', { uid: who.uid, reason, ...extra }); told(M, `${who.name} is off the stage.`, r); } });
}
export function reportForm(M, who = null) {
  modForm({ title: who ? `Tell the host about ${who.name}` : 'Tell the host about a problem', who, attrs: { 'data-form': 'report' }, text: 'Only the host sees this.', reason: 'text', hint: 'What is going on?', confirm: 'Send to the host',
    run: async ({ reason }) => { await M.call('report', { text: reason, ...(who ? { uid: who.uid } : {}) }); toast('Sent to the host.', { type: 'success' }); } });
}
export function alertForm(M) {
  modForm({ title: 'Emergency alert', attrs: { 'data-form': 'alert' }, text: 'The host and every moderator see this at once, on top of whatever they are doing. Viewers don\'t.', reason: 'text', hint: 'What needs attention right now?', confirm: 'Alert the team', danger: true,
    run: async ({ reason }) => { await M.call('alert', { text: reason }); toast('The host and the moderators were alerted.', { type: 'success' }); } });
}
/** The emergency shutdown. Nothing else in the app leads here, and it takes a reason and a clear yes. */
export function shutdownDialog(M) {
  const host = M.room?.hostName || 'the host';
  modForm({ title: 'End host\'s livestream', attrs: { 'data-form': 'shutdown' }, reason: 'needed', hint: 'Why does this live have to end? (required)',
    text: `This ends ${host}'s live for everyone. All guests and viewers are disconnected, and a battle that is still running stops without a winner. Finished battles, gifts and statistics are kept, and the replay is saved if one is being recorded. ${host} is told that you ended it, when and why.`,
    agree: 'I understand that this ends the live for everyone.', confirm: 'END HOST\'S LIVESTREAM', danger: true,
    run: async ({ reason }) => { // the live's end can reach this phone before the server's answer does
      M.endedByMe = true;
      try { await M.call('shutdown', { confirm: true, reason }); } catch (e) { M.endedByMe = false; throw e; }
      toast('The live has ended. The host was told.', { ms: 5000 });
    } });
}

/* ═══════════════ One person ═══════════════ */
/** What the team knows about someone, short: ["1 of 3 warnings", "Muted until 9:05 PM", …] */
export function personStatus(M, uid, st) {
  const until = mutedUntil(M.room, uid, serverNow()), out = [];
  if (st?.warnings) out.push(['warn', `${st.warnings} of ${WARNINGS.length} warnings`]);
  if (until) out.push(['mute', `Muted ${S.untilText(until)}`]);
  if (isBlocked(M.room, uid)) out.push(['block', 'Blocked from this live']);
  else if (M.room?.removed?.[uid]) out.push(['remove', 'Was removed before']);
  if (st?.deleted) out.push(['delete', `${st.deleted} ${st.deleted === 1 ? 'message' : 'messages'} deleted`]);
  return out;
}
/**
 * Everything I may do about one person (and, from the chat, about their message).
 * extras: more items from the live screen, [{ label, icon, danger, onClick }].
 */
export function personSheet(M, person, { message = null, extras = [], onManage = null } = {}) {
  const { uid } = person, body = h('div.mod-person', { 'data-person': uid });
  let st = null, offs = [], sig = '';
  const who = { uid, name: person.name || 'Legend', avatar: person.avatar || '' };
  const sheet = openSheet({ title: who.name, cls: 'sheet-default mod-sheet', content: body, onClose: () => { offs.forEach(f => f()); offs = []; } });
  const act = (key, label, ico, onClick, { danger = false, disabled = false } = {}) => h(`button.mod-act${danger ? '.danger' : ''}`, { type: 'button', 'data-act': key, disabled, onclick: () => { sheet.close(); onClick(); } }, raw(icon(ico, 18)), h('span', label));
  function paint() {
    const room = M.room, role = M.roleOf(uid), mine = uid === M.me, can = M.can, on = !!room && M.active();
    const seat = !!room?.seats?.[uid], muted = mutedUntil(room, uid, serverNow()), blocked = isBlocked(room, uid);
    const target = on && !mine && !role; // nobody warns, mutes or removes the host or a moderator
    const isChat = message && (message.type || 'chat') === 'chat', pinned = isChat && room?.pinned?.id === message.id;
    // The live's document changes all the time: redraw only for what is on this sheet, so a tap never lands on a button that was just replaced.
    const next = JSON.stringify([role, on, seat, muted, blocked, !!pinned, st, M.isHere?.(uid), M.rec?.perms, !!room?.removed?.[uid]]);
    if (next === sig) return;
    sig = next;
    const acts = [
      target && can('warn') && act('warn', st?.warnings >= WARNINGS.length ? 'Final warning given' : st ? `Give ${WARNINGS[st.warnings || 0].toLowerCase()}` : 'Warn', 'flag', () => warnForm(M, who, st ? st.warnings || 0 : null), { disabled: st?.warnings >= WARNINGS.length }),
      target && can('mute') && (muted ? act('unmute', 'Unmute in chat', 'mic', () => tapAction(M, 'unmute', { uid }, `${who.name} can chat again.`, { direct: () => M.direct?.unmute(uid) }))
        : act('mute', 'Mute in chat', 'micOff', () => muteForm(M, who))),
      // The host's own delete stays one tap (they can undo it); a moderator gives a reason if they like.
      // A gift or Daily Flame line isn't a message: the host's app removes it itself, as it always did.
      on && message && (M.isHost || (isChat && can('deleteMessages') && (mine || !role))) && act('delete', 'Delete message', 'trash', () => (!isChat
        ? M.direct?.deleteMessage(message.id).catch(e => toast(said(e), { type: 'error' })) : M.isHost
        ? tapAction(M, 'delete', { message: message.id }, 'Message deleted.', { undo: true, direct: () => M.direct?.deleteMessage(message.id) }) : deleteForm(M, who, message)), { danger: true }),
      on && isChat && can('pin') && act('pin', pinned ? 'Unpin message' : 'Pin message', 'pin', () => tapAction(M, pinned ? 'unpin' : 'pin', pinned ? {} : { message: message.id }, pinned ? 'Message unpinned.' : 'Pinned above the chat.')),
      target && can('cleanup') && act('clear', 'Remove all their messages', 'broom', () => clearForm(M, who), { danger: true }),
      target && seat && can('unseat') && act('unseat', 'Take off the stage', 'logout', () => unseatForm(M, who), { danger: true }),
      target && !seat && !blocked && can('remove') && act('remove', 'Remove from the live', 'logout', () => removeForm(M, who, false), { danger: true }),
      target && !seat && can('block') && (blocked ? act('allow', 'Let back in', 'check', () => tapAction(M, 'allow', { uid }, `${who.name} can come back to the live.`))
        : act('block', 'Remove and block', 'block', () => removeForm(M, who, true), { danger: true })),
      on && !mine && !M.isHost && can('report') && role !== 'host' && act('report', 'Tell the host', 'send', () => reportForm(M, who)),
    ].filter(Boolean);
    const status = personStatus(M, uid, st), last = st?.last;
    mount(body,
      h('div.row.gap.mod-who', avatar({ displayName: who.name, avatar: who.avatar }, 'md'), h('div.grow', { style: { minWidth: 0 } },
        h('div.row.gap-sm', h('b.truncate', who.name), modBadge(role)),
        h('div.small.muted', seat ? 'On stage' : role === 'host' ? 'The host' : M.isHere?.(uid) === true ? 'Watching now' : person.username ? `@${person.username}` : 'In this live'))),
      status.length ? h('div.mod-tags', status.map(([k, t]) => h(`span.mod-tag.${k}`, { 'data-status': k }, t))) : null,
      last?.by?.name ? h('p.tiny.muted', `${last.by.name}: ${S.logText({ action: last.action, detail: last.detail || {} }).title}${last.reason ? ` · ${last.reason}` : ''}`) : null,
      isChat ? h('div.mod-quote', message.text) : null,
      acts.length ? h('div.mod-acts', acts) : null,
      M.isHost && !mine && role && onManage ? h('p.tiny.muted', 'To warn, mute or remove a moderator, take them off the team first.') : null,
      h('div.action-list', [
        M.isHost && !mine && onManage && { key: 'manage', label: role ? 'Moderator settings' : 'Make moderator', icon: role === 'lead' ? 'shieldStar' : 'shield', onClick: () => onManage({ ...who, username: person.username || '' }) }, ...extras,
      ].filter(Boolean).map(it => h(`button.action-item${it.danger ? '.danger' : ''}`, { type: 'button', 'data-act': it.key || null, onclick: () => { sheet.close(); it.onClick(); } }, raw(icon(it.icon, 20)), h('span', it.label)))));
  }
  offs.push(M.on(paint));
  if (M.live && M.can('monitor') && uid !== M.hostUid) offs.push(S.watchPerson(M.hostUid, M.live, uid, d => { st = d || { warnings: 0 }; paint(); }));
  paint();
  return sheet;
}
