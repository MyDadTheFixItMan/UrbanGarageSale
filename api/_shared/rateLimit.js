// Per-user rate limiting for API handlers: a fixed window (one minute unless set) counted in Firestore,
// so the limit holds across every serverless instance. Counters are deleted automatically
// by a Firestore TTL policy on `expiresAt` (see firestore.indexes.json).
import { getFirebaseAdmin } from './firebase-admin.js';
import { HttpError } from './http.js';

// `windowMs` changes the window (default one minute), e.g. an hour for rarer actions.
export async function rateLimit(uid, action, limit, { windowMs = 60000 } = {}) {
  const admin = getFirebaseAdmin();
  const db = admin.firestore();
  const windowId = Math.floor(Date.now() / windowMs);
  const ref = db.collection('rateLimits').doc(windowMs === 60000 ? `${action}_${uid}_${windowId}` : `${action}_${uid}_${windowMs}_${windowId}`);

  const count = await db.runTransaction(async (tx) => {
    const n = ((await tx.get(ref)).data()?.n ?? 0) + 1;
    tx.set(ref, { n, expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 2 * windowMs) });
    return n;
  });

  if (count > limit) {
    throw new HttpError(429, windowMs === 60000 ? 'Too many requests. Please wait a minute and try again.' : 'Too many requests. Please try again later.');
  }
}
