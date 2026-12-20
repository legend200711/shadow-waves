/**
 * firebase.js — reuses the project's canonical Wave Firebase app
 * (firebase-config-wave.js) and adds Storage + emulator wiring.
 */
import { waveApp, waveAuth, waveDb, waveLiveDB } from '../../../firebase-config-wave.js';
import {
  getStorage, connectAuthEmulator, connectFirestoreEmulator,
  connectDatabaseEmulator, connectStorageEmulator,
} from './fb.js';
import { EMULATOR, EMULATOR_HOST } from './config.js';

export const app = waveApp;
export const auth = waveAuth;
export const db = waveDb;
export const rtdb = waveLiveDB;
export const storage = getStorage(waveApp);

if (EMULATOR) {
  connectAuthEmulator(auth, `http://${EMULATOR_HOST}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, EMULATOR_HOST, 8080);
  connectDatabaseEmulator(rtdb, EMULATOR_HOST, 9000);
  connectStorageEmulator(storage, EMULATOR_HOST, 9199);
  console.info('[Legends] Connected to local Firebase emulators');
}
