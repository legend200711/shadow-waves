/**
 * idb.js — the phone's own store for live replays being recorded (IndexedDB "legends-replays").
 *
 *   recs    one record per replay being recorded or saved: { id (the videos/{id} document), uid,
 *           key, uploadId, partSize, mime, state, header, etags, nextPart, choice, thumb, … }
 *   chunks  the recorder's chunks, keyed [rec, seq]: { rec, seq, start, end (offsets in the
 *           recording), blob (dropped once uploaded), cues, patches, safeEnd, closedEnd, open, lastTime }
 *
 * The recording survives a crash or a closed tab: what was not uploaded yet is still here, and
 * the app finishes the replay the next time it opens.
 */
const NAME = 'legends-replays', VERSION = 1;
let opening = null;

export function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('This browser has no local storage for recordings.'));
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('recs')) db.createObjectStore('recs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['rec', 'seq'] });
    };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null; }; resolve(r.result); };
    r.onerror = () => { opening = null; reject(r.error); };
    r.onblocked = () => console.warn('[replays] local store blocked by another tab');
  });
  return opening;
}

function run(store, mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; }, reject);
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Local storage write aborted (is the device out of space?)'));
  }));
}
const req = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const chunkRange = rec => IDBKeyRange.bound([rec, 0], [rec, Number.MAX_SAFE_INTEGER]);

export const recs = {
  get: id => run('recs', 'readonly', s => req(s.get(id))),
  put: rec => run('recs', 'readwrite', s => { s.put(rec); }),
  del: id => run('recs', 'readwrite', s => { s.delete(id); }),
  all: () => run('recs', 'readonly', s => req(s.getAll())),
};

export const chunks = {
  put: c => run('chunks', 'readwrite', s => { s.put(c); }),
  putMany: list => run('chunks', 'readwrite', s => { list.forEach(c => s.put(c)); }),
  /** Every chunk of a recording, in order. */
  of: rec => run('chunks', 'readonly', s => req(s.getAll(chunkRange(rec)))),
  delAll: rec => run('chunks', 'readwrite', s => { s.delete(chunkRange(rec)); }),
};

/** Space the browser lets this site use, if it says: { usage, quota } in bytes. */
export async function storageEstimate() {
  try { return await navigator.storage?.estimate?.() || null; } catch { return null; }
}
