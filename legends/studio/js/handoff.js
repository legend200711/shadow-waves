/**
 * handoff.js — passes a studio recording to the Legends post composer (#/create/video?studio=1).
 *
 * The file waits in this browser's IndexedDB (database "legends-studio") between the two pages,
 * and is removed once the composer has taken it. Nothing leaves the device until the creator
 * presses Post in the composer, which uploads it like any other video.
 */
const DB = 'legends-studio', STORE = 'handoff', KEY = 'recording';
const MAX_AGE_MS = 24 * 3600 * 1000;

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
    });
  } finally { db.close(); }
}

/** Keeps a recording for the composer. { file: File, durationMs } */
export function putRecording({ file, durationMs }) {
  return tx('readwrite', s => s.put({ blob: file, name: file.name, type: file.type, durationMs, at: Date.now() }, KEY));
}
/** The waiting recording as { file, durationMs }, or null. Removes it (take once). */
export async function takeRecording() {
  const rec = await tx('readonly', s => s.get(KEY));
  if (!rec) return null;
  await tx('readwrite', s => s.delete(KEY)).catch(() => {});
  if (Date.now() - rec.at > MAX_AGE_MS) return null;
  return { file: new File([rec.blob], rec.name, { type: rec.type }), durationMs: rec.durationMs };
}
