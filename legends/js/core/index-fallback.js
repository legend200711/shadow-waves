/**
 * index-fallback.js — keeps views working while a composite index is missing.
 *
 * Some queries need a composite index from firestore-wave.indexes.json. Until that index exists in
 * the database (`firebase deploy --only firestore:indexes`, or created in the Firebase console),
 * Firestore refuses the query with failed-precondition ("The query requires an index"). These
 * helpers then run index-free queries (equality filters only, no orderBy: Firestore serves those
 * from its automatic single-field indexes) and sort on the device. The results are the same real
 * data; with the index in place, long lists are ordered and paged by the server again.
 */
import { getDocs, onSnapshot, getCountFromServer } from './fb.js';

const missing = new Set(); // queries known to lack their index in this session: go straight to the fallback

export const isMissingIndex = e => e?.code === 'failed-precondition' && /index/i.test(e?.message || '');

function noteMissing(name, e) {
  if (missing.has(name)) return;
  missing.add(name);
  const link = String(e?.message || '').match(/https:\/\/console\.firebase\.google\.com\/\S+/)?.[0];
  console.warn(`[Legends] ${name}: database index missing; sorting on this device.${link ? ` Create the index: ${link}` : ''}`);
}

/** Newest/highest first. Missing values sort first for dates (a server time still being written)
 *  and last for counters. */
export function desc(field, { missingFirst = true } = {}) {
  const val = d => {
    const x = d.get(field);
    if (x == null) return missingFirst ? Infinity : -Infinity;
    if (typeof x === 'number') return x;
    return typeof x.toMillis === 'function' ? x.toMillis() : +new Date(x) || 0;
  };
  return (a, b) => val(b) - val(a);
}

/**
 * getDocs that survives a missing index.
 * Returns { docs (sorted), last } — `last` is the page's last document in query order, for startAfter().
 */
export async function getDocsIndexed(name, indexed, fallback, compare) {
  if (!missing.has(name)) {
    try {
      const s = await getDocs(indexed);
      return { docs: s.docs, last: s.docs.at(-1) || null, indexed: true, fromCache: s.metadata.fromCache };
    } catch (e) {
      if (!isMissingIndex(e)) throw e;
      noteMissing(name, e);
    }
  }
  const s = await getDocs(fallback);
  return { docs: [...s.docs].sort(compare), last: s.docs.at(-1) || null, indexed: false, fromCache: s.metadata.fromCache };
}

/** onSnapshot that survives a missing index: onNext(docs) gets the documents in order. Returns unsubscribe. */
export function watchIndexed(name, indexed, fallback, compare, onNext, onError) {
  let stopped = false;
  let unsub = () => {};
  const useFallback = () => { unsub = onSnapshot(fallback, s => onNext([...s.docs].sort(compare)), e => onError?.(e)); };
  if (missing.has(name)) useFallback();
  else {
    unsub = onSnapshot(indexed, s => onNext(s.docs), e => {
      if (stopped) return;
      if (!isMissingIndex(e)) return onError?.(e);
      noteMissing(name, e);
      useFallback();
    });
  }
  return () => { stopped = true; unsub(); };
}

/** A server-side count that survives a missing index: `parts` are index-free queries whose counts add up to it. */
export async function countIndexed(name, indexed, parts) {
  const count = q => getCountFromServer(q).then(s => s.data().count);
  if (!missing.has(name)) {
    try { return await count(indexed); }
    catch (e) {
      if (!isMissingIndex(e)) throw e;
      noteMissing(name, e);
    }
  }
  return (await Promise.all(parts.map(count))).reduce((a, b) => a + b, 0);
}
