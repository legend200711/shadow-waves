/**
 * firebase.js — reuses the project's canonical Wave Firebase app
 * (firebase-config-wave.js) and adds the emulator wiring. Storage loads on demand (storage.js).
 */
import { waveApp, waveAuth, waveDb, waveLiveDB } from '../../../firebase-config-wave.js';
import { connectAuthEmulator, connectFirestoreEmulator, connectDatabaseEmulator } from './fb.js';
import { EMULATOR, EMULATOR_HOST } from './config.js';

export const app = waveApp;
export const auth = waveAuth;
export const db = waveDb;
export const rtdb = waveLiveDB;

if (EMULATOR) {
  connectAuthEmulator(auth, `http://${EMULATOR_HOST}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, EMULATOR_HOST, 8080);
  connectDatabaseEmulator(rtdb, EMULATOR_HOST, 9000);
  console.info('[Legends] Connected to local Firebase emulators');
}
