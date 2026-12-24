/**
 * live-mod-dash.js — the Moderator Dashboard, opened from the shield on the live screen (and, for the
 * host's saved moderators and history, from Go Live). Loaded only when it is opened.
 *
 *   The host:      Team (moderators, what each may do, emergency shutdown, team chat on/off)
 *                  People (who needs attention, who is on stage, who is watching)
 *                  Chat (the team, or one moderator privately)
 *                  History (everything the moderators did, with Undo)
 *   A moderator:   People and Chat, as far as the host allows, and My role (what I may do, the
 *                  emergency shutdown when the host trusted me with it, stepping down)
 *
 * openDashboard(M, options) → { show({ tab, focus, to }), close() }; M is ui/live-mod.js teamState.
 */
import { h, raw, mount } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar, toggle, loader } from './components.js';
import { openSheet, confirmSheet } from './sheet.js';
import { toast, errMsg } from './toast.js';
import { searchUsers } from '../services/users.js';
import { serverNow } from '../core/clock.js';
import { timeAgo, clock } from '../core/format.js';
import * as S from '../services/live-mod.js';
import { modBadge, modForm, personStatus, tapAction, takeBack, linksForm, alertForm, shutdownDialog } from './live-mod-parts.js';
import { MOD_PERMS, PERM_GROUPS, MOD_ROLES, START_PERMS, MAX_EMERGENCY, permsOf, grantedPerms, mutedUntil, isBlocked } from '../../shared/live-mod.js';

const said = e => e?.userMessage || errMsg(e);
const inChat = (icoName, label) => [raw(icon(icoName, 16)), h('span', label)];
const when = ms => { const d = new Date(ms); return d.toDateString() === new Date().toDateString() ? clock(ms) : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${clock(ms)}`; };
/** A panel that opens and closes. open(): whether it is open now. */
function fold({ title, note, open, onToggle, content, attrs = {} }) {
  const on = open();
  return h('div.mod-fold', { ...attrs, 'data-open': on ? '1' : null },
    h('button.mod-fold-head', { type: 'button', 'aria-expanded': String(on), onclick: onToggle }, title, note ? h('span.tiny.muted', note) : null, raw(icon('back', 15, 'mod-chev'))),
    on ? h('div.mod-fold-body', content()) : null);
}
/** Something of the team that didn't load. The app goes on trying by itself (services/live-mod.js follow);
 *  the code tells whoever looks after LEGENDS why. */
const cantLoad = (what, err, again) => h('div.notice.mod-cant', { 'data-cant-load': err.code || 'unknown' }, h('div.grow',
  h('div', `${what} can't be loaded right now. ${err.code === 'permission-denied' ? 'The LEGENDS database refuses it, which can happen for a few minutes after an update.' : 'Check your connection.'} LEGENDS keeps trying.`),
  h('div.row.gap', h('button.btn.btn-sm', { type: 'button', 'data-try-again': '1', onclick: again }, 'Try again'), h('span.tiny.muted', `Code: ${err.code || err.message}`))));
/** Every permission with its switch, in two groups. perms is changed in place; changed() is told. */
function permSwitches(perms, changed) {
  return PERM_GROUPS.map(([group, title]) => h('div', h('div.label.mod-gap', title), h('div.mod-perms', MOD_PERMS.filter(p => p.group === group).map(p => h('div.mod-perm', { 'data-perm': p.key },
    h('div.grow', h('div.small', { style: { fontWeight: 700 } }, p.label), h('div.tiny.muted', p.hint)), toggle(perms[p.key] === true, v => { perms[p.key] = v; changed?.(); }, p.label))))));
}
const segment = (label, options, current, pick, attr) => h('div.seg', { role: 'group', 'aria-label': label }, options.map(([v, text]) => h(`button${v === current ? '.active' : ''}`, { type: 'button', [attr]: String(v), 'aria-pressed': String(v === current), onclick: () => { if (v !== current) pick(v); } }, text)));
const ROLE_OPTIONS = [['mod', MOD_ROLES.mod.label], ['lead', MOD_ROLES.lead.label]];
const personRow = (p, { role = null, sub = '', tags = [], right = null, onClick = null, here = null, attrs = {} } = {}) => h('div.list-item.mod-person-row', { 'data-uid': p.uid, ...attrs, onclick: onClick, role: onClick ? 'button' : null, tabindex: onClick ? 0 : null, onkeydown: onClick && (e => { if (e.key === 'Enter' && e.target === e.currentTarget) onClick(); }) },
  h('span.mod-av', avatar({ displayName: p.name, avatar: p.avatar }, 'sm'), here == null ? null : h(`i.mod-dot${here ? '.on' : ''}`, { title: here ? 'Here now' : 'Not here' })),
  h('div.meta', h('div.name', h('span.truncate', p.name || 'Legend'), modBadge(role)), sub ? h('div.sub.truncate', sub) : null, tags.length ? h('div.mod-tags', tags.map(([k, t]) => h(`span.mod-tag.${k}`, t))) : null), right);

/** Make someone a moderator: their role, for how long, and exactly what they may do, then a clear yes. */
function addForm(M, who, onDone) {
  let role = 'mod', saved = !M.live, perms = permsOf(START_PERMS.mod), touched = false, open = false;
  const box = h('div', { 'data-add-options': '1' }), count = h('b.small');
  const tally = () => { count.textContent = `They may do ${grantedPerms(perms).length} of ${MOD_PERMS.length} things`; };
  const paint = () => { tally(); mount(box,
    h('div.mod-gap', segment('Role', ROLE_OPTIONS, role, v => { role = v; if (!touched) perms = permsOf(START_PERMS[v]); paint(); }, 'data-role-pick')),
    M.live ? h('div.mod-gap', segment('For how long', [[false, 'This live only'], [true, 'Every live']], saved, v => { saved = v; paint(); }, 'data-saved-pick')) : h('p.tiny.muted', 'They\'re saved for all your lives.'),
    fold({ title: count, note: open ? '' : 'Change', attrs: { 'data-add-perms': '1' }, open: () => open, onToggle: () => { open = !open; paint(); },
      content: () => permSwitches(perms, () => { touched = true; tally(); }) }),
    open ? null : h('p.tiny.muted', grantedPerms(perms).map(p => p.label).join(' · ') || 'Nothing yet'),
    h('p.tiny.muted', 'They get no access to your account, messages, coins or settings, and they can\'t end your live.')); };
  paint();
  modForm({ title: `Make ${who.name} a moderator?`, who, reason: null, content: box, confirm: 'Make moderator', attrs: { 'data-form': 'add-mod' },
    run: async () => { await M.call('team/add', { uid: who.uid, role, perms, saved }); toast(`${who.name} is now a ${MOD_ROLES[role].label.toLowerCase()}.`, { type: 'success' }); onDone?.(); } });
}

/* ═══════════════ The host: Team ═══════════════ */
function teamTab(M, ctx) {
  const el = h('div'), drafts = new Map();
  let openRow = ctx.focus && M.roleOf(ctx.focus.uid) ? ctx.focus.uid : null, adding = false, emergencyOpen = false, sig = '';
  if (ctx.focus && !openRow) { const who = ctx.focus; queueMicrotask(() => addForm(M, who)); }
  ctx.focus = null;

  /* Adding: anyone by name, or somebody who is watching now. Built once, so typing survives a redraw. */
  const search = h('input.input', { placeholder: 'Find a Legend by name or @username', 'aria-label': 'Find a Legend', 'data-mod-search': '1' });
  const found = h('div.list'), watching = h('div.list');
  const addBtn = u => h('button.btn.btn-xs.btn-primary', { type: 'button', 'data-mod-add': u.uid, onclick: e => { e.stopPropagation(); addForm(M, u, () => { adding = false; search.value = ''; mount(found); paint(true); }); } }, 'Add');
  const free = u => u.uid !== M.me && !M.roleOf(u.uid);
  let t = 0, asked = 0;
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
    const n = ++asked, term = search.value.trim();
    if (!term) return mount(found);
    const list = await searchUsers(term, 12).catch(() => null);
    if (n !== asked) return;
    const rows = (list || []).filter(free).map(u => ({ uid: u.uid, name: u.displayName, avatar: u.avatar, username: u.username }));
    mount(found, !list ? h('p.muted.small', 'The search isn\'t working right now. Try again.') : rows.length ? rows.map(u => personRow(u, { sub: `@${u.username}`, right: addBtn(u) })) : h('p.muted.small', 'Nobody found.'));
  }, 250); });
  const addBox = h('div.mod-add', { 'data-mod-adding': '1', hidden: true }, search, found, watching);

  async function save(m, d) {
    const before = permsOf(m.perms), gave = MOD_PERMS.filter(p => d.perms[p.key] && !before[p.key]), took = MOD_PERMS.filter(p => !d.perms[p.key] && before[p.key]);
    const parts = [d.role !== m.role && `${m.name} becomes ${MOD_ROLES[d.role].label.toLowerCase()}.`, d.saved !== (m.saved === true) && (d.saved ? 'Saved for every live.' : 'For this live only.'),
      gave.length && `Allowed from now on: ${gave.map(p => p.label.toLowerCase()).join(', ')}.`, took.length && `No longer allowed: ${took.map(p => p.label.toLowerCase()).join(', ')}.`].filter(Boolean);
    if (!await confirmSheet({ title: `Change what ${m.name} may do?`, message: parts.join(' '), confirm: 'Save changes' })) return;
    // The saved record comes back by itself (update below) and the panel then follows it.
    try { await M.call('team/update', { uid: m.id, role: d.role, perms: { ...d.perms }, saved: d.saved }); toast('Saved. It counts from now on.', { type: 'success' }); } catch (e) { toast(said(e), { type: 'error', ms: 4500 }); }
  }
  async function remove(m) {
    if (!await confirmSheet({ title: `Remove ${m.name} as a moderator?`, message: `${m.name} loses every moderator permission right away${m.emergency ? ', the emergency shutdown included' : ''}. They stay in the live as a viewer.`, confirm: 'Remove moderator', danger: true })) return;
    const r = await tapAction(M, 'team/remove', { uid: m.id }, `${m.name} is no longer a moderator.`);
    if (r) { drafts.delete(m.id); if (openRow === m.id) openRow = null; }
    paint(true);
  }
  const sigOf = x => JSON.stringify([x.role, x.saved === true, permsOf(x.perms)]);
  function modPanel(m) {
    // What the host is changing here, until it is saved; untouched, it follows the record.
    let d = drafts.get(m.id);
    if (!d || (d.base !== sigOf(m) && sigOf(d) === d.base)) drafts.set(m.id, d = { role: m.role, perms: permsOf(m.perms), saved: m.saved === true, base: sigOf(m) });
    else if (sigOf(d) === sigOf(m)) d.base = sigOf(m);
    const dirty = () => sigOf(d) !== sigOf(m);
    const saveBtn = h('button.btn.btn-sm.btn-primary', { type: 'button', 'data-mod-save': m.id, disabled: !dirty(), onclick: () => save(m, d) }, 'Save changes');
    const touch = () => { saveBtn.disabled = !dirty(); };
    return h('div.mod-panel', { 'data-mod-panel': m.id },
      segment('Role', ROLE_OPTIONS, d.role, v => { d.role = v; paint(true); }, 'data-role-pick'),
      M.live ? h('div.mod-gap', segment('For how long', [[false, 'This live only'], [true, 'Every live']], d.saved, v => { d.saved = v; paint(true); }, 'data-saved-pick')) : null,
      permSwitches(d.perms, touch),
      h('div.row.gap-sm.mod-gap.mod-panel-btns', saveBtn, M.live ? h('button.btn.btn-sm', { type: 'button', 'data-mod-message': m.id, onclick: () => ctx.show({ tab: 'chat', to: m.id }) }, inChat('message', 'Message')) : null,
        h('button.btn.btn-sm.btn-danger', { type: 'button', 'data-mod-remove': m.id, onclick: () => remove(m) }, 'Remove')));
  }
  function emergencyPanel(team) {
    const on = team.filter(m => m.emergency === true);
    return fold({ title: h('b.small', raw(icon('alert', 16)), ' Emergency shutdown'), note: on.length ? `${on.length} of ${MAX_EMERGENCY}: ${on.map(m => m.name).join(', ')}` : 'Off', attrs: { 'data-emergency-panel': '1' },
      open: () => emergencyOpen, onToggle: () => { emergencyOpen = !emergencyOpen; paint(true); },
      content: () => [
        h('p.small.muted', `Let up to ${MAX_EMERGENCY} moderators you really trust end your live when something goes badly wrong and you can't do it yourself. It is off for everyone until you turn it on here, and you can take it back at any time.`),
        team.length ? team.map(m => {
          const sw = toggle(m.emergency === true, async v => {
            const yes = await confirmSheet(v
              ? { title: `Let ${m.name} end your live?`, message: `${m.name} will be able to end your livestream for everyone, without asking you first. They get no access to your account, private messages, coins or settings.`, confirm: 'Allow it', danger: true }
              : { title: `Take the emergency shutdown back from ${m.name}?`, message: `${m.name} can't end your live any more, from this moment. They stay a moderator.`, confirm: 'Take it back' });
            if (yes) await tapAction(M, 'team/emergency', { uid: m.id, on: v }, v ? `${m.name} can now end your live in an emergency.` : `${m.name} can no longer end your live.`);
            paint(true);
          }, `Emergency shutdown for ${m.name}`);
          if (!m.emergency && on.length >= MAX_EMERGENCY) sw.querySelector('input').disabled = true;
          return personRow({ uid: m.id, name: m.name, avatar: m.avatar }, { role: m.role, sub: m.emergency ? 'Can end your live' : '', right: sw, attrs: { 'data-emergency': m.id } });
        }) : h('p.small.muted', 'Add a moderator first.'),
        on.length >= MAX_EMERGENCY && team.length > MAX_EMERGENCY ? h('p.tiny.muted', 'Two moderators have it. To choose another one, take it back from one of them first.') : null] });
  }
  const head = h('div'), list = h('div');
  function paint(force = false) {
    const team = M.team(), present = new Set(ctx.getPresence().map(p => p.uid)), viewers = ctx.getPresence().filter(free);
    const next = JSON.stringify([team, [...present].filter(u => team.some(m => m.id === u)), M.channel, !!M.modsErr, M.modsKnown, adding && viewers.map(v => v.uid)]);
    if (!force && next === sig) return;
    sig = next;
    for (const uid of [...drafts.keys()]) if (uid !== openRow || !team.some(m => m.id === uid)) drafts.delete(uid); // closing a moderator's panel drops what wasn't saved
    addBox.hidden = !adding;
    if (adding) mount(watching, viewers.length ? [h('div.label.mod-gap', 'Watching now'), viewers.slice(0, 40).map(v => personRow(v, { right: addBtn(v) }))] : null);
    if (M.modsErr || !M.modsKnown) mount(head);
    if (M.modsErr) return mount(list, cantLoad('Your moderators', M.modsErr, M.again));
    if (!M.modsKnown) return mount(list, loader());
    const here = team.filter(m => present.has(m.id)).length;
    mount(head, h('div.row.gap.mod-head', h('div.grow', h('b', team.length ? `${team.length} ${team.length === 1 ? 'moderator' : 'moderators'}` : 'No moderators yet'), h('div.tiny.muted', { 'data-mods-here': '1' }, !team.length ? 'They help you keep your live friendly. You decide what each of them may do.' : M.live ? `${here} here now` : 'Saved for all your lives')),
        h(`button.btn.btn-sm${adding ? '' : '.btn-primary'}`, { type: 'button', 'data-mod-add-open': '1', 'aria-expanded': String(adding), onclick: () => { adding = !adding; paint(true); if (adding) search.focus(); } }, adding ? 'Close' : inChat('plus', 'Add'))));
    mount(list,
      h('div.mod-list', team.map(m => { const isOpen = openRow === m.id, n = grantedPerms(m.perms).length;
        return h('div.mod-row', { 'data-mod': m.id, 'data-role': m.role }, h('button.mod-row-head', { type: 'button', 'aria-expanded': String(isOpen), onclick: () => { openRow = isOpen ? null : m.id; paint(true); } },
          h('span.mod-av', avatar({ displayName: m.name, avatar: m.avatar }, 'sm'), M.live ? h(`i.mod-dot${present.has(m.id) ? '.on' : ''}`, { 'data-here': present.has(m.id) ? '1' : '0', title: present.has(m.id) ? 'Here now' : 'Not in the live' }) : null),
          h('span.grow', h('span.mod-name', h('b.truncate', m.name), modBadge(m.role), m.emergency ? h('span.mod-tag.end', { 'data-can-end': '1' }, 'Can end live') : null),
            h('span.tiny.muted', [M.live && (present.has(m.id) ? 'Here now' : 'Not here'), m.saved ? 'Every live' : 'This live only', `${n} of ${MOD_PERMS.length} permissions`].filter(Boolean).join(' · '))), raw(icon('back', 15, 'mod-chev'))),
        isOpen ? modPanel(m) : null); })),
      team.length || M.live ? emergencyPanel(team) : null,
      team.length ? h('div.mod-fold.mod-setting', h('div.grow', h('b.small', raw(icon('message', 16)), ' Private team chat'), h('div.tiny.muted', 'Moderators can write to each other and to you. Viewers never see it.')),
        toggle(M.channel, async v => { await tapAction(M, 'team/channel', { on: v }, v ? 'The team chat is on.' : 'The team chat is off. Emergencies still reach everyone.'); paint(true); }, 'Private team chat')) : null);
  }
  mount(el, head, addBox, list); paint(true);
  const iv = setInterval(paint, 1500); // who is here
  return { el, update: what => { if (what === 'team') paint(true); }, focus: who => { if (M.roleOf(who.uid)) { openRow = who.uid; paint(true); el.querySelector(`[data-mod="${CSS.escape(who.uid)}"]`)?.scrollIntoView({ block: 'nearest' }); } else addForm(M, who); }, destroy: () => { clearInterval(iv); clearTimeout(t); } };
}

/* ═══════════════ People ═══════════════ */
function peopleTab(M, ctx) {
  const el = h('div'), list = h('div');
  let states = [], statesErr = null, loadErr = '', sig = '', find = '', gone = false, offStates = null, statesFor = null;
  const filter = h('input.input.mod-find', { placeholder: 'Find someone here…', 'aria-label': 'Find someone here', oninput: () => { find = filter.value.trim().toLowerCase(); paint(); } });
  const open = p => ctx.openPerson?.(p);
  /* A moderator gets the list of viewers from the server, which checks the permission each time. */
  async function load() {
    if (M.isHost || !M.can('viewers') || !M.live) { M.people = M.isHost ? null : M.people; return; }
    try { const r = await M.call('viewers'); if (gone) return; M.people = r.viewers; M.peopleTotal = r.total; loadErr = ''; } catch (e) { if (gone) return; loadErr = said(e); }
    paint();
  }
  function followStates() {
    const key = M.live && M.can('monitor') ? M.live : null;
    if (key === statesFor) return;
    offStates?.(); offStates = null; states = []; statesFor = key;
    if (key) offStates = S.watchWatchList(M.hostUid, key, (l, err) => { states = l; statesErr = err; paint(); });
  }
  const answer = (r, op, text) => async e => { e.stopPropagation(); e.currentTarget.disabled = true; const btn = e.currentTarget; if (!await tapAction(M, op, { uid: r.uid }, text)) btn.disabled = false; };
  function paint() {
    if (gone) return;
    followStates();
    const room = M.room, now = serverNow(), can = M.can, match = p => !find || `${p.name || ''} ${p.username || ''}`.toLowerCase().includes(find);
    const seats = Object.entries(room?.seats || {}).map(([uid, s]) => ({ uid, name: s.name, avatar: s.avatar, slot: s.slot })).sort((a, b) => a.slot - b.slot);
    const here = M.isHost ? ctx.getPresence() : can('viewers') ? M.people : null;
    const names = new Map([...(here || []), ...seats].map(p => [p.uid, p]));
    // People the moderators dealt with, those this phone noticed, and mutes the host's app made by itself.
    const watch = new Map();
    if (can('monitor')) {
      for (const s of states) if (s.problems > 0 || s.deleted > 0 || mutedUntil(room, s.uid, now) || isBlocked(room, s.uid)) watch.set(s.uid, { ...s, note: s.last ? `${s.last.by?.name || 'A moderator'}: ${S.logText({ action: s.last.action, detail: s.last.detail || {} }).title}${s.last.reason ? ` · ${s.last.reason}` : ''}` : '' });
      for (const uid of [...(room?.mutedUids || []), ...Object.keys(room?.mutes || {}), ...Object.keys(room?.removed || {})]) if (!watch.has(uid) && (mutedUntil(room, uid, now) || isBlocked(room, uid))) watch.set(uid, { uid, name: names.get(uid)?.name || 'A viewer', avatar: names.get(uid)?.avatar });
      for (const f of M.flags.values()) if (now - f.at < 600000 && !M.roleOf(f.uid)) watch.set(f.uid, { ...f, ...(watch.get(f.uid) || {}), flag: `${f.text} · ${timeAgo(f.at)}` });
    }
    const requests = !M.isHost && (can('requests') || can('approve')) ? M.requests : [];
    const others = (here || []).filter(p => !room?.seats?.[p.uid] && p.uid !== M.me && p.uid !== M.hostUid);
    const next = JSON.stringify([[...watch.values()].map(w => [w.uid, w.note, w.flag, w.atMs, personStatus(M, w.uid, w)]), requests.map(r => r.uid), seats, others.map(p => p.uid), find, loadErr, !!statesErr, M.rec?.perms, room?.mods, room?.battleId, M.peopleTotal]);
    if (next === sig) return;
    sig = next;
    const rows = [...watch.values()].filter(match).sort((a, b) => (b.flag ? 1 : 0) - (a.flag ? 1 : 0) || (b.atMs || b.at || 0) - (a.atMs || a.at || 0));
    const total = M.isHost ? others.length : Math.max(others.length, (M.peopleTotal || 0) - (here?.length || 0) + others.length);
    mount(list,
      requests.length ? h('div.section', h('div.label', `Requests to join the stage · ${requests.length}`)) : null,
      requests.map(r => personRow(r, { attrs: { 'data-mod-request': r.uid }, onClick: () => open(r), right: can('approve') ? h('div.row.gap-sm', h('button.btn.btn-xs', { type: 'button', 'data-mod-decline': r.uid, onclick: answer(r, 'decline', `${r.name}'s request was declined.`) }, 'Decline'), h('button.btn.btn-xs.btn-primary', { type: 'button', 'data-mod-approve': r.uid, onclick: answer(r, 'approve', `${r.name} is on stage.`) }, 'Approve')) : h('span.tiny.muted', 'Waiting') })),
      can('monitor') ? h('div.section', h('div.label', 'Needs attention')) : null,
      can('monitor') ? (statesErr ? h('p.small.muted', 'This list can\'t be loaded right now.') : rows.length ? rows.map(w => personRow(w, { role: M.roleOf(w.uid), sub: w.flag || w.note || '', tags: personStatus(M, w.uid, w), attrs: { 'data-watch': w.uid }, onClick: () => open(w) })) : h('p.small.muted', { 'data-all-quiet': '1' }, 'All quiet. Warned, muted and removed viewers show up here.')) : null,
      seats.length ? h('div.section', h('div.label', 'On stage')) : null,
      seats.filter(match).map(p => personRow(p, { role: M.roleOf(p.uid), sub: `Position ${p.slot + 1}`, attrs: { 'data-stage-person': p.uid }, onClick: p.uid === M.me ? null : () => open(p) })),
      here || loadErr || can('viewers') ? h('div.section', h('div.label', `Watching now${here ? ` · ${total}` : ''}`)) : null,
      loadErr ? h('p.small.muted', { 'data-people-error': '1' }, loadErr) : here ? (others.length ? others.filter(match).slice(0, 150).map(p => personRow(p, { role: M.roleOf(p.uid), attrs: { 'data-watching': p.uid }, onClick: () => open(p) })) : h('p.small.muted', 'Nobody else is watching right now.')) : can('viewers') ? loader() : null);
  }
  const links = h('button.btn.btn-sm', { type: 'button', 'data-mod-links': '1', title: 'Remove every chat message with a link', onclick: () => linksForm(M) }, inChat('broom', 'Remove links'));
  const tools = h('div.row.gap-sm.mod-head', filter, links);
  const showTools = () => { links.hidden = !M.can('cleanup'); };
  mount(el, tools, list); showTools(); paint(); load();
  const iv = setInterval(paint, 1500), ivLoad = setInterval(load, 20000);
  return { el, update: () => { showTools(); paint(); }, destroy: () => { gone = true; clearInterval(iv); clearInterval(ivLoad); offStates?.(); } };
}

/* ═══════════════ The private chat ═══════════════ */
function chatTab(M, ctx) {
  let to = ctx.to || 'team', sig = ''; ctx.to = null;
  const since = M.seen, shown = new Map(); // what was new when the chat opened, per conversation
  const chips = h('div.chips.mod-dest', { role: 'tablist', 'aria-label': 'Who you write to' }), log = h('div.mod-chat', { role: 'log', 'aria-live': 'polite', 'data-mod-chat': '1' }), note = h('p.tiny.muted', { hidden: true });
  const input = h('input.input', { maxlength: 500, 'aria-label': 'Private message', 'data-mod-say': '1' });
  const send = h('button.round-btn', { type: 'submit', 'aria-label': 'Send', 'data-mod-send': '1' }, raw(icon('send', 18)));
  const form = h('form.row.gap-sm.mod-say', { onsubmit: async e => {
    e.preventDefault();
    const text = input.value.trim(), dest = to; if (!text || send.disabled) return;
    input.value = ''; send.disabled = true;
    try { await M.call('say', { to: dest === 'host' ? M.hostUid : dest, text }); } catch (x) { if (!input.value) input.value = text; toast(said(x), { type: 'error', ms: 4500 }); }
    send.disabled = false; input.focus();
  } }, h('button.round-btn.mod-alert', { type: 'button', 'aria-label': 'Emergency alert', title: 'Emergency alert', 'data-mod-alert': '1', onclick: () => alertForm(M) }, raw(icon('alert', 18))), input, send);
  const el = h('div.mod-chat-pane', chips, log, note, form);
  /** → why I can't write here, or '' */
  const closed = () => (to === 'team' ? (M.channelOn() ? '' : M.isHost ? 'The team chat is off. Turn it on under Team.' : 'The host turned the team chat off. In an emergency, the red button still reaches everyone.')
    : to === 'host' && !M.can('report') ? 'The host hasn\'t allowed private messages to them.' : '');
  function line(m) {
    const mine = m.from?.uid === M.me, priv = !!m.mod;
    if (m.kind === 'event') return h('div.mod-event', { 'data-kind': 'event' }, m.text, h('span.tiny.muted', ` · ${when(m.atMs)}`));
    return h(`div.mod-msg${mine ? '.mine' : ''}${m.kind === 'emergency' ? '.emergency' : ''}`, { 'data-kind': m.kind },
      h('div.mod-msg-head', m.kind === 'emergency' ? raw(icon('alert', 13)) : null, h('b', mine ? 'You' : m.from?.name || 'Moderator'), modBadge(m.from?.role), h('span.tiny.muted', when(m.atMs))),
      priv && m.who ? h('button.mod-about', { type: 'button', onclick: () => ctx.openPerson?.(m.who) }, `About ${m.who.name}`) : null, h('div', m.text));
  }
  function paint() {
    const team = M.isHost ? M.team() : [];
    if (to !== 'team' && to !== 'host' && !team.some(m => m.id === to)) to = 'team';
    const dests = [['team', 'Team'], ...(M.isHost ? team.map(m => [m.id, m.name]) : M.can('report') || M.thread.length ? [['host', M.room?.hostName || 'The host']] : [])];
    const of = k => (k === 'team' ? M.chat : M.isHost ? M.thread.filter(m => m.mod?.uid === k) : M.thread);
    const lines = of(to).slice().reverse(), why = closed();
    shown.set(to, Math.max(since, ...lines.map(m => m.atMs || 0)));
    const fresh = k => of(k).some(m => m.kind !== 'event' && m.from?.uid !== M.me && m.atMs > (shown.get(k) ?? since) && (m.live || M.live) === M.live);
    const next = JSON.stringify([dests.map(([k, name]) => [k, name, fresh(k)]), to, lines.map(m => m.id), why]);
    if (next === sig) return;
    sig = next;
    mount(chips, dests.map(([k, name]) => h(`button.chip${k === to ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(k === to), 'data-dest': k, onclick: () => { to = k; paint(); } }, k === 'team' ? raw(icon('users', 14)) : raw(icon('lock', 13)), name, fresh(k) ? h('i.mod-new', { 'data-new': '1', title: 'New messages' }) : null)));
    mount(log, lines.length ? lines.map(line) : h('p.small.muted.mod-empty', to === 'team' ? 'Only you and the other moderators see this. Viewers never do.' : 'Only the two of you see this.'));
    note.hidden = !why; note.textContent = why; input.disabled = !!why; send.disabled = !!why;
    input.placeholder = to === 'team' ? 'Message the team…' : `Message ${dests.find(d => d[0] === to)?.[1] || ''} privately…`;
    log.scrollTop = log.scrollHeight;
    M.markSeen();
  }
  paint();
  return { el, fill: true, update: paint, focus: null, to: v => { to = v; paint(); }, destroy: () => {} };
}

/* ═══════════════ The host: History ═══════════════ */
const KINDS = [['all', 'All'], ['viewer', 'Viewers'], ['message', 'Messages'], ['stage', 'Stage'], ['team', 'Team']];
function historyTab(M, ctx) {
  let list = null, err = null, kind = 'all', find = '', max = 50, off = null;
  const chips = h('div.chips'), box = h('div', { 'data-mod-history': '1' });
  const filter = h('input.input.mod-find', { placeholder: 'Find a moderator or viewer…', 'aria-label': 'Find in the history', oninput: () => { find = filter.value.trim().toLowerCase(); paint(); } });
  const el = h('div', h('div.mod-head', filter), chips, box);
  const listen = () => { off?.(); off = S.watchLog(M.hostUid, (l, e) => { list = l; err = e; paint(); }, max); };
  function entry(e) {
    const T = S.logText(e), back = e.reversed, can = e.reversible && !back && M.live && e.live === M.live;
    return h(`div.mod-entry${T.kind === 'end' ? '.end' : ''}`, { 'data-log': e.action, 'data-log-id': e.id }, h('span.mod-entry-ico', raw(icon(T.icon, 16))),
      h('div.grow', { style: { minWidth: 0 } },
        h('div', h('b', T.title), e.target?.name ? [' · ', h('span', { 'data-log-target': '1' }, e.target.name)] : null),
        T.lines.map(l => h('div.small.muted.mod-line', l)), e.reason ? h('div.small', { 'data-log-reason': '1' }, `Reason: ${e.reason}`) : null,
        h('div.tiny.muted.mod-by', 'By ', h('span', { 'data-log-by': '1' }, e.by?.name || '?'), modBadge(e.by?.role), ` · ${when(e.atMs)}`),
        back ? h('div.tiny.mod-back', { 'data-reversed': '1' }, raw(icon('undo', 12)), ` Taken back by ${back.by?.name || 'the host'} · ${when(back.atMs)}`) : null),
      can ? h('button.btn.btn-xs', { type: 'button', 'data-undo': e.id, onclick: async ev => { const b = ev.currentTarget; b.disabled = true; if (!await takeBack(M, e.id)) b.disabled = false; } }, 'Undo') : null);
  }
  function paint() {
    mount(chips, KINDS.map(([k, l]) => h(`button.chip${k === kind ? '.active' : ''}`, { type: 'button', 'data-log-kind': k, 'aria-pressed': String(k === kind), onclick: () => { kind = k; paint(); } }, l)));
    if (err) return mount(box, h('div.mod-gap', cantLoad('The history', err, () => { err = null; list = null; listen(); paint(); })));
    if (!list) return mount(box, loader());
    const shown = list.filter(e => { const k = S.logText(e).kind; return (kind === 'all' || k === kind || (k === 'end' && kind === 'team')) && (!find || `${e.by?.name} ${e.by?.username} ${e.target?.name} ${e.target?.username}`.toLowerCase().includes(find)); });
    mount(box, shown.length ? shown.map(entry) : h('p.small.muted.mod-empty', list.length ? 'Nothing here matches.' : 'Everything you and your moderators do shows up here, with who did it, when and why.'),
      list.length >= max ? h('button.btn.btn-sm.btn-block.mod-gap', { type: 'button', 'data-log-more': '1', onclick: () => { max += 50; listen(); } }, 'Show older') : null);
  }
  listen(); paint();
  return { el, update: what => { if (what === 'room' || what === 'team') paint(); }, destroy: () => off?.() };
}

/* ═══════════════ A moderator: My role ═══════════════ */
function meTab(M) {
  const el = h('div');
  function paint() {
    const r = M.rec;
    if (!r) return mount(el);
    const host = M.room?.hostName || 'the host', off = MOD_PERMS.filter(p => !r.perms?.[p.key]);
    mount(el,
      h('div.row.gap.mod-head', h('div.grow', h('div.row.gap-sm', h('b', MOD_ROLES[r.role]?.label || 'Moderator'), modBadge(r.role)), h('div.tiny.muted', `${host}'s live · ${r.saved ? 'every live' : 'this live only'}`))),
      h('div.label.mod-gap', 'What you may do'),
      h('div.mod-can', { 'data-my-perms': '1' }, grantedPerms(r.perms).map(p => h('div.small', { 'data-can': p.key }, raw(icon('check', 14)), p.label === 'Report to you' ? 'Report to the host' : p.label))),
      off.length ? h('p.tiny.muted', `${host} decides what each moderator may do. Not for you: ${off.map(p => (p.key === 'report' ? 'reporting to the host' : p.label.toLowerCase())).join(', ')}.`) : null,
      // On its own, away from everything else, and it asks twice.
      M.trusted() ? h('div.mod-emergency', { 'data-shutdown-panel': '1' }, h('b', raw(icon('alert', 16)), ' Emergency'), h('p.small', `${host} trusts you to end this live if something goes badly wrong and they can't do it themselves. It ends for everyone, and ${host} is told who did it and why.`),
        h('button.btn.btn-danger.btn-block', { type: 'button', 'data-shutdown': '1', onclick: () => shutdownDialog(M) }, 'END HOST\'S LIVESTREAM')) : null,
      h('button.btn.btn-sm.btn-ghost.mod-gap', { type: 'button', 'data-step-down': '1', onclick: async () => {
        if (await confirmSheet({ title: 'Stop being a moderator?', message: `You lose your moderator permissions in ${host}'s live. Only ${host} can make you a moderator again.`, confirm: 'Stop moderating', danger: true })) await tapAction(M, 'team/remove', { uid: M.me }, null);
      } }, 'Stop being a moderator'));
  }
  paint();
  return { el, update: paint, destroy: () => {} };
}

/* ═══════════════ The dashboard ═══════════════ */
const MAKE = { team: teamTab, people: peopleTab, chat: chatTab, history: historyTab, me: meTab };
export function openDashboard(M, { tab = null, focus = null, to = null, getPresence = () => [], openPerson = null, onClose = null } = {}) {
  if (M.modsErr) M.again();
  const ctx = { focus, to, getPresence, openPerson, show };
  const bar = h('div.seg.mod-tabs', { role: 'tablist', 'aria-label': 'Moderator Dashboard' }), pane = h('div.mod-pane', { role: 'tabpanel' });
  const tabs = () => [
    M.isHost && ['team', 'Team', 'shield'],
    M.live && (M.isHost || ['viewers', 'monitor', 'requests', 'approve', 'unseat', 'cleanup'].some(M.can)) && ['people', 'People', 'users'],
    M.live && ['chat', 'Chat', 'message'],
    M.isHost && ['history', 'History', 'history'],
    !M.isHost && ['me', 'My role', 'shield'],
  ].filter(Boolean);
  let cur = null, key = null, barSig = '';
  const sheet = openSheet({ title: 'Moderator Dashboard', cls: 'sheet-tall mod-dash', content: [bar, pane], onClose: () => { off(); cur?.destroy(); cur = null; onClose?.(); } });
  function paintBar() {
    if (key === 'people') M.sawPeople?.();
    const list = tabs(), n = key === 'chat' ? 0 : M.unread(), ask = (!M.isHost && M.can('approve') ? M.requests.length : 0) + (M.news?.() || 0);
    const next = JSON.stringify([list, key, n, ask]);
    if (next === barSig) return;
    barSig = next;
    mount(bar, list.map(([k, label, ico]) => { const c = k === 'chat' ? n : k === 'people' ? ask : 0;
      return h(`button${k === key ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': String(k === key), 'data-mod-tab': k, onclick: () => show({ tab: k }) }, raw(icon(ico, 16)), h('span', label), c ? h('span.badge', c > 9 ? '9+' : String(c)) : null); }));
  }
  function show(o = {}) {
    const list = tabs(), k = list.some(t => t[0] === o.tab) ? o.tab : key || list[0][0];
    if (cur && k === key) { if (o.focus) cur.focus?.(o.focus); if (o.to) cur.to?.(o.to); return; }
    if (o.focus) ctx.focus = o.focus;
    if (o.to) ctx.to = o.to;
    cur?.destroy(); key = k; cur = MAKE[k](M, ctx);
    pane.classList.toggle('fill', !!cur.fill);
    mount(pane, cur.el); pane.scrollTop = 0; paintBar();
    if (cur.fill) { const log = cur.el.querySelector('.mod-chat'); if (log) log.scrollTop = log.scrollHeight; }
  }
  const off = M.on(what => {
    if (!M.active()) return sheet.close();
    // A permission taken away closes the tab it opened.
    if (!tabs().some(t => t[0] === key)) { cur?.destroy(); cur = null; key = null; show(); }
    cur?.update?.(what); paintBar();
  });
  show({ tab });
  return { show, close: () => sheet.close() };
}
