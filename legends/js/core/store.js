/** store.js — minimal observable app state. */
const state = {
  user: null,        // Firebase auth user
  profile: null,     // users/{uid} doc data (+ uid)
  authReady: false,
  unread: { notifications: 0, messages: 0 },
  following: new Set(), // uids I follow (live-synced)
  blocked: new Set(),   // uids I blocked
};
const subs = new Set();
export const store = {
  get: () => state,
  set(patch) { Object.assign(state, patch); subs.forEach(fn => fn(state)); },
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
};
export const me = () => state.user && !state.user.isAnonymous ? state.user : null;
export const myUid = () => me()?.uid || null;
