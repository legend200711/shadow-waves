/**
 * auth.js — registration, login, logout, password recovery, session.
 *
 * Profile layout:
 *   users/{uid}                  public Legend File (no email, no private settings)
 *   users/{uid}/private/account  email + settings (owner-only by rules)
 *   usernames/{lower}            { uid } — guarantees unique Legend names
 */
import { auth, db } from '../core/firebase.js';
import {
  onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, GoogleAuthProvider, signInWithPopup, updateAuthProfile,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword,
  doc, getDoc, onSnapshot, runTransaction, serverTimestamp, setDoc, collection,
} from '../core/fb.js';
import { COL } from '../core/config.js';
import { store } from '../core/store.js';
import { featureOn, requireFeature } from './platform.js';
import { pushMemory } from '../core/push-open.js';

export const USERNAME_RE = /^[a-z0-9_.]{3,24}$/;
export function normalizeUsername(u = '') { return u.trim().replace(/^@/, '').toLowerCase(); }
export function validateUsername(u) {
  const v = normalizeUsername(u);
  if (!USERNAME_RE.test(v)) return 'Legend names are 3–24 characters: letters, numbers, _ or .';
  if (/^[._]|[._]$/.test(v) || v.includes('..')) return 'Legend names can\'t start/end with . or _ or contain "..".';
  return null;
}
export function validatePassword(p = '') {
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) return 'Use at least one letter and one number.';
  return null;
}
export function validateEmail(e = '') {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim()) ? null : 'Enter a valid email address.';
}

export async function isUsernameAvailable(u) {
  const snap = await getDoc(doc(db, COL.usernames, normalizeUsername(u)));
  return !snap.exists();
}

/** Atomically claim a username and create/upgrade the public profile. */
export async function claimLegendName(user, { username, displayName }) {
  // New Legend names can be paused in the Admin Control Center (the security rules refuse them too).
  if (!featureOn('registrations') && !store.get().profile?.usernameLower) {
    throw Object.assign(new Error('registrations_paused'), { userMessage: 'New Legend sign-ups are paused right now. Please try again later.' });
  }
  const lower = normalizeUsername(username);
  const err = validateUsername(lower); if (err) throw Object.assign(new Error(err), { userMessage: err });
  const name = (displayName || '').trim().slice(0, 40) || lower;
  await runTransaction(db, async tx => {
    const unameRef = doc(db, COL.usernames, lower);
    const userRef = doc(db, COL.users, user.uid);
    const [u, existing] = await Promise.all([tx.get(unameRef), tx.get(userRef)]);
    if (u.exists() && u.data().uid !== user.uid) {
      throw Object.assign(new Error('taken'), { userMessage: `@${lower} is already a Legend. Try another name.` });
    }
    const prev = existing.exists() ? existing.data() : null;
    if (prev?.usernameLower && prev.usernameLower !== lower) {
      tx.delete(doc(db, COL.usernames, prev.usernameLower));
    }
    tx.set(unameRef, { uid: user.uid, createdAt: serverTimestamp() });
    const base = {
      uid: user.uid,
      username: lower,
      usernameLower: lower,
      displayName: name,
      displayNameLower: name.toLowerCase(),
      legendsVersion: 1,
      updatedAt: serverTimestamp(),
    };
    if (!prev) {
      Object.assign(base, {
        bio: '', avatar: user.photoURL || '', cover: '', accent: 'electric',
        followerCount: 0, followingCount: 0, postCount: 0, giftCoinsReceived: 0,
        isPrivate: false, isLive: false, createdAt: serverTimestamp(),
      });
    } else {
      // Legacy Wave profile — back-fill Legends counters without touching existing data.
      // Counters may be missing or null on old docs; repair them from the legacy arrays.
      const len = a => (Array.isArray(a) ? a.length : 0);
      const counters = { followerCount: len(prev.followers), followingCount: len(prev.following), postCount: 0 };
      for (const [k, v] of Object.entries(counters)) if (typeof prev[k] !== 'number') base[k] = v;
      for (const [k, v] of Object.entries({ isPrivate: false, bio: '', cover: '' })) if (prev[k] == null) base[k] = v;
      if (!prev.avatar && user.photoURL) base.avatar = user.photoURL;
    }
    tx.set(userRef, base, { merge: true });
  });
  await setDoc(doc(db, COL.users, user.uid, 'private', 'account'), {
    email: user.email || '', updatedAt: serverTimestamp(),
  }, { merge: true });
  if (user.displayName !== name) await updateAuthProfile(user, { displayName: name }).catch(() => {});
}

export async function register({ email, password, displayName, username }) {
  const e = validateEmail(email) || validatePassword(password) || validateUsername(username);
  if (e) throw Object.assign(new Error(e), { userMessage: e });
  requireFeature('registrations');
  if (!(await isUsernameAvailable(username))) {
    const m = `@${normalizeUsername(username)} is already a Legend. Try another name.`;
    throw Object.assign(new Error(m), { userMessage: m });
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  try {
    await claimLegendName(cred.user, { username, displayName });
  } catch (err) {
    // Username raced away between check and claim: account exists; onboarding will ask again.
    console.warn('[auth] claim failed after register', err);
    throw err;
  }
  return cred.user;
}

export const login = (email, password) => signInWithEmailAndPassword(auth, email.trim(), password);
export const loginWithGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
/** Sign out: mark this Legend offline, stop their notifications in this browser and end any admin session first (all need the sign-in). */
export async function logout() {
  try {
    const [P, A, N] = await Promise.all([import('./presence.js'), import('./admin.js'), pushMemory().here ? import('./push.js').catch(() => null) : null]);
    A.dropAdminSession();
    await Promise.race([Promise.all([P.stopPresence(), N?.signOutHere()]), new Promise(r => setTimeout(r, 1500))]);
  } catch {}
  return signOut(auth);
}
export const resetPassword = email => {
  const e = validateEmail(email); if (e) throw Object.assign(new Error(e), { userMessage: e });
  return sendPasswordResetEmail(auth, email.trim());
};
export async function changePassword(current, next) {
  const e = validatePassword(next); if (e) throw Object.assign(new Error(e), { userMessage: e });
  const user = auth.currentUser;
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
  await updatePassword(user, next);
}

/** Wire auth → store. Calls onChange after the profile is known. */
export function initAuth() {
  let profUnsub = null;
  onAuthStateChanged(auth, user => {
    profUnsub?.(); profUnsub = null;
    if (!user || user.isAnonymous) {
      store.set({ user: null, profile: null, authReady: true, following: new Set(), blocked: new Set() });
      return;
    }
    store.set({ user });
    let first = true;
    profUnsub = onSnapshot(doc(db, COL.users, user.uid), snap => {
      // Offline with nothing cached, "no such profile" only means "not known yet": wait for the
      // server instead of sending a Legend to "Claim your Legend name" (they'd be stuck there).
      if (!snap.exists() && snap.metadata.fromCache) { if (!store.get().authReady) store.set({ profilePending: true }); return; }
      store.set({ profile: snap.exists() ? { uid: user.uid, ...snap.data() } : null, authReady: true, profilePending: false });
      if (first) { first = false; document.dispatchEvent(new CustomEvent('legends:signed-in')); }
    }, err => {
      console.error('[auth] profile listener', err);
      store.set({ profile: null, authReady: true });
    });
  });
}

/** Does this signed-in account still need to claim a Legend name? */
export const needsOnboarding = () => {
  const { user, profile } = store.get();
  return !!user && (!profile || !profile.usernameLower);
};

export async function getPrivateAccount(uid) {
  const s = await getDoc(doc(db, COL.users, uid, 'private', 'account'));
  return s.exists() ? s.data() : {};
}
