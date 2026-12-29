import { db } from '../core/firebase.js';
import { addDoc, collection, serverTimestamp } from '../core/fb.js';
import { COL } from '../core/config.js';
import { myUid } from '../core/store.js';

export const REPORT_REASONS = [
  'Spam or scam', 'Harassment or bullying', 'Hate speech', 'Nudity or sexual content',
  'Violence or dangerous acts', 'Self-harm', 'Child sexual exploitation', 'Impersonation', 'Intellectual property', 'Underage user', 'Something else',
];
/** type: post | user | comment | live | message | account_deletion (their own account, views/delete-account.js)
    | problem (the app doesn't work; about: { phone, version, app, where, net }, ui/problem-sheet.js) */
export async function submitReport({ type, targetId, targetUid, reason, details = '', about = null }) {
  const uid = myUid(); if (!uid) throw Object.assign(new Error('auth'), { userMessage: 'Sign in to report.' });
  await addDoc(collection(db, COL.reports), {
    type, targetId: targetId || null, targetUid: targetUid || null, reason,
    details: details.slice(0, 1000), reporterUid: uid, status: 'open', app: 'legends', ...(about ? { about } : {}), createdAt: serverTimestamp(),
  });
}
