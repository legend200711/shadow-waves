/** users.js — Legend File reads/writes and discovery. */
import { db } from '../core/firebase.js';
import {
  doc, getDoc, onSnapshot, updateDoc, serverTimestamp, collection, query, where,
  orderBy, limit, getDocs, startAfter,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { usedLegends, oldSiteCopy } from '../../shared/accounts.js';

const cache = new Map(); // uid -> { data, at }
const TTL = 60_000;

export function normalizeUser(uid, d = {}) {
  return {
    uid,
    displayName: d.displayName?.trim() || d.username || d.email?.split('@')[0] || 'Legend',
    username: d.username || d.usernameLower || '',
    avatar: d.avatar || d.photoURL || '',
    cover: d.cover || d.coverPhoto || '',
    bio: d.bio || '',
    accent: d.accent || 'electric',
    followerCount: Math.max(0, d.followerCount || 0),
    followingCount: Math.max(0, d.followingCount || 0),
    postCount: Math.max(0, d.postCount || 0),
    flamesReceived: Math.max(0, d.flamesReceived || 0),
    dailyFlamesReceived: Math.max(0, d.dailyFlamesReceived || 0),
    giftCoinsReceived: Math.max(0, d.giftCoinsReceived || 0),
    isPrivate: !!d.isPrivate,
    isLive: !!d.isLive,
    dmPolicy: d.dmPolicy || 'everyone',
    location: d.location || '',
    website: d.website || '',
    battleWins: d.battleWins || 0,
    battleLosses: d.battleLosses || 0,
    createdAt: d.createdAt || null,
  };
}

export async function getUser(uid, { fresh = false } = {}) {
  if (!uid) return null;
  const c = cache.get(uid);
  if (!fresh && c && Date.now() - c.at < TTL) return c.data;
  const snap = await getDoc(doc(db, COL.users, uid));
  const data = snap.exists() ? normalizeUser(uid, snap.data()) : null;
  cache.set(uid, { data, at: Date.now() });
  return data;
}
export function watchUser(uid, cb) {
  return onSnapshot(doc(db, COL.users, uid), s => {
    const data = s.exists() ? normalizeUser(uid, s.data()) : null;
    cache.set(uid, { data, at: Date.now() });
    cb(data);
  }, err => { console.error('[users] watch', err); cb(null, err); });
}
export async function getUserByUsername(name) {
  const s = await getDoc(doc(db, COL.usernames, name.toLowerCase().replace(/^@/, '')));
  return s.exists() ? getUser(s.data().uid) : null;
}

const EDITABLE = ['displayName', 'bio', 'avatar', 'cover', 'accent', 'isPrivate', 'location', 'website', 'dmPolicy', 'hideOnline'];
export async function updateMyProfile(uid, patch) {
  const clean = {};
  for (const k of EDITABLE) if (k in patch) clean[k] = patch[k];
  if ('displayName' in clean) {
    clean.displayName = String(clean.displayName).trim().slice(0, 40);
    if (!clean.displayName) throw Object.assign(new Error('name'), { userMessage: 'Display name can\'t be empty.' });
    clean.displayNameLower = clean.displayName.toLowerCase();
  }
  if ('bio' in clean) clean.bio = String(clean.bio).slice(0, 300);
  if ('website' in clean && clean.website && !/^https?:\/\//i.test(clean.website)) clean.website = 'https://' + clean.website;
  clean.updatedAt = serverTimestamp();
  await updateDoc(doc(db, COL.users, uid), clean);
  cache.delete(uid);
}

/** Prefix search on username and display name (without the older site's unused copies). */
export async function searchUsers(term, max = 20) {
  const t = term.trim().toLowerCase().replace(/^@/, '');
  if (!t) return [];
  const end = t + '\uf8ff';
  const [a, b] = await Promise.all([
    getDocs(query(collection(db, COL.users), where('usernameLower', '>=', t), where('usernameLower', '<=', end), limit(max))),
    getDocs(query(collection(db, COL.users), where('displayNameLower', '>=', t), where('displayNameLower', '<=', end), limit(max))),
  ]);
  const map = new Map();
  [...a.docs, ...b.docs].filter(d => !oldSiteCopy(d.data())).forEach(d => map.set(d.id, normalizeUser(d.id, d.data())));
  return [...map.values()].slice(0, max);
}

/** Suggested Legends: the most-followed accounts that have used LEGENDS, excluding me + those I follow. */
export async function suggestedLegends(myUid, followingSet = new Set(), max = 12) {
  const snap = await getDocs(query(collection(db, COL.users), orderBy('followerCount', 'desc'), limit(max + 90)));
  return snap.docs.filter(d => d.id !== myUid && !followingSet.has(d.id) && d.data().usernameLower && usedLegends(d.data()))
    .slice(0, max).map(d => normalizeUser(d.id, d.data()));
}
