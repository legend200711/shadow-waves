/**
 * clip-credit.js — "Clipped from @host's live" on a clip in the feed.
 * Its own small module so the feed doesn't load the replay screens and the recorder with it.
 */
import { h, raw } from '../core/dom.js';
import { icon } from './icons.js';
import { navigate } from '../core/router.js';

export function clipCredit(post, { dark = true } = {}) {
  if (post.kind !== 'clip' || !post.clip) return null;
  const c = post.clip;
  return h(`div.clip-credit${dark ? '' : '.light'}`, { 'data-clip-credit': post.id },
    raw(icon('scissors', 13)),
    h('span', c.hostId === post.creatorId ? 'From ' : 'Clipped from ',
      h('b', { role: 'link', onclick: e => { e.stopPropagation(); navigate(`/legend/${c.hostId}`); } }, `@${c.hostUsername || c.hostName}`),
      c.hostId === post.creatorId ? '\'s live' : '\'s live'),
    c.replayId ? h('button.link-btn', { 'data-open-replay': c.replayId, onclick: e => { e.stopPropagation(); navigate(`/replay/${c.replayId}?t=${Math.floor(c.start)}`); } }, 'Watch full replay') : null);
}
