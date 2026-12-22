/**
 * storage.js — Firebase Storage, loaded only when something is uploaded to it.
 * LEGENDS uploads go to Cloudflare R2 through the Worker; Firebase Storage is only used by local
 * emulator runs (config.js R2_UPLOADS), so its SDK no longer loads with the app.
 */
import { app } from './firebase.js';
import { EMULATOR, EMULATOR_HOST } from './config.js';

const SDK = 'https://www.gstatic.com/firebasejs/12.18.0/firebase-storage.js';
let ready = null;

/** { storage, storageRef, uploadBytesResumable, getDownloadURL } */
export function loadStorage() {
  return ready ||= import(SDK).then(m => {
    const storage = m.getStorage(app);
    if (EMULATOR) { try { m.connectStorageEmulator(storage, EMULATOR_HOST, 9199); } catch { /* already connected */ } }
    return { storage, storageRef: m.ref, uploadBytesResumable: m.uploadBytesResumable, getDownloadURL: m.getDownloadURL };
  }).catch(e => { ready = null; throw e; });
}
