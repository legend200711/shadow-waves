/**
 * fb.js — single place that pins the Firebase SDK version for Legends.
 * Every service imports Firebase functions from here, never from gstatic directly.
 */
export {
  onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, sendPasswordResetEmail, GoogleAuthProvider, signInWithPopup,
  updateProfile as updateAuthProfile, EmailAuthProvider, reauthenticateWithCredential,
  reauthenticateWithPopup, updatePassword, connectAuthEmulator, deleteUser,
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js';

export {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, collectionGroup,
  query, where, orderBy, limit, startAfter, onSnapshot, serverTimestamp, increment,
  writeBatch, runTransaction, arrayUnion, arrayRemove, deleteField, Timestamp,
  getCountFromServer, documentId, connectFirestoreEmulator,
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';

export {
  ref as dbRef, set as dbSet, onValue, onDisconnect, remove as dbRemove,
  serverTimestamp as dbTimestamp, connectDatabaseEmulator, push as dbPush, onChildAdded, update as dbUpdate,
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';

export {
  getStorage, ref as storageRef, uploadBytesResumable, getDownloadURL, connectStorageEmulator,
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-storage.js';
