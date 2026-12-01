// Sellers' Square connections. The OAuth tokens live encrypted in squareConnections/{uid}, which
// no client can read or write (firestore.rules); the seller's profile only gets public status
// fields so the website and app can show "Card payments ✓".
import { getFirebaseAdmin } from './firebase-admin.js';
import { HttpError } from './http.js';
import {
  squareConfig, encryptToken, decryptToken, refreshAccessToken, revokeAuthorization, needsRefresh, SquareApiError,
} from './square.js';

export const CONNECTIONS = 'squareConnections';
// Square accounts whose access must be ended, written by the account deletion Cloud Function
// (which doesn't have the Square app secret) and processed by the daily job.
export const REVOCATIONS = 'squareRevocations';

const NOT_CONNECTED = 'Card payments are not set up for this account. Connect Square in your Profile first.';
const CONNECTION_ENDED = 'Your Square connection has ended. Connect Square again in your Profile to take card payments.';

const toMillis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : NaN);

function db() {
  return getFirebaseAdmin().firestore();
}

// The fields stored for a token response from Square's ObtainToken.
function tokenFields(token) {
  const { Timestamp } = getFirebaseAdmin().firestore;
  const expiresAtMs = Date.parse(token.expires_at);
  return {
    accessToken: encryptToken(token.access_token),
    ...(token.refresh_token ? { refreshToken: encryptToken(token.refresh_token) } : {}),
    expiresAt: Number.isFinite(expiresAtMs) ? Timestamp.fromMillis(expiresAtMs) : null,
    refreshedAt: Timestamp.now(),
    lastRefreshAttemptAt: Timestamp.now(),
    needsReconnect: false,
  };
}

/**
 * Saves a newly connected Square account: tokens (encrypted) to the server-only collection and
 * public status to the seller's profile, in one batch.
 */
export async function saveConnection(uid, token, { merchant, location }) {
  const { Timestamp } = getFirebaseAdmin().firestore;
  const now = Timestamp.now();
  const businessName = String(merchant?.business_name || location?.business_name || 'Square account').slice(0, 100);
  const batch = db().batch();
  batch.set(db().collection(CONNECTIONS).doc(uid), {
    ...tokenFields(token),
    merchantId: token.merchant_id,
    locationId: location.id,
    locationName: String(location.name || '').slice(0, 100),
    businessName,
    environment: squareConfig().environment,
    connectedAt: now,
  });
  batch.set(db().collection('users').doc(uid), {
    cardPaymentsEnabled: true,
    squareMerchantId: token.merchant_id,
    squareBusinessName: businessName,
    squareLocationName: String(location.name || '').slice(0, 100),
    squareStatus: 'active',
    squareConnectedAt: now,
  }, { merge: true });
  await batch.commit();
}

// Removes the stored tokens and the connection details on the profile, after the seller
// disconnects Square. squareStatus is kept so the website can say what happened.
export async function clearConnection(uid, status = 'disconnected') {
  const { FieldValue } = getFirebaseAdmin().firestore;
  const batch = db().batch();
  batch.delete(db().collection(CONNECTIONS).doc(uid));
  batch.set(db().collection('users').doc(uid), {
    cardPaymentsEnabled: false,
    squareStatus: status,
    squareMerchantId: FieldValue.delete(),
    squareBusinessName: FieldValue.delete(),
    squareLocationName: FieldValue.delete(),
    squareConnectedAt: FieldValue.delete(),
  }, { merge: true });
  await batch.commit();
}

// The seller's connection, or null. A connection made in the other Square environment (sandbox
// vs production) doesn't count.
export async function loadConnection(uid) {
  const data = (await db().collection(CONNECTIONS).doc(uid).get()).data();
  if (!data?.accessToken || data.environment !== squareConfig().environment) return null;
  return data;
}

// Square refused the seller's tokens (they removed Urban Garage Sales in their Square Dashboard,
// or the refresh failed). Card payments stop until a refresh works again or the seller
// reconnects. The tokens are kept, so a fault on our side (such as a wrong app secret) can't
// wipe every seller's connection; the daily job stops retrying it.
export async function markNeedsReconnect(uid) {
  const batch = db().batch();
  batch.set(db().collection('users').doc(uid), { cardPaymentsEnabled: false, squareStatus: 'needs_reconnect' }, { merge: true });
  batch.set(db().collection(CONNECTIONS).doc(uid), { needsReconnect: true }, { merge: true });
  await batch.commit();
}

async function refreshStored(uid, connection) {
  const ref = db().collection(CONNECTIONS).doc(uid);
  await ref.set({ lastRefreshAttemptAt: getFirebaseAdmin().firestore.Timestamp.now() }, { merge: true });
  const token = await refreshAccessToken(decryptToken(connection.refreshToken));
  const fields = tokenFields(token);
  const batch = db().batch();
  batch.update(ref, fields);
  // A working token only switches card payments back on after a token failure. Other reasons
  // they are off (Square location unable to take cards) are left for the status check to clear.
  const user = (await db().collection('users').doc(uid).get()).data() || {};
  if (user.squareStatus === 'needs_reconnect') {
    batch.set(db().collection('users').doc(uid), { cardPaymentsEnabled: true, squareStatus: 'active' }, { merge: true });
  }
  await batch.commit();
  return { ...connection, ...fields, plainAccessToken: token.access_token };
}

/**
 * The seller's connection with a usable access token (plainAccessToken), renewed first when it
 * is due (every 7 days, as Square recommends). Throws 403 if the seller hasn't connected Square,
 * or if Square refuses to renew the token (the profile is then marked needs_reconnect).
 */
export async function getSellerConnection(uid, { forceRefresh = false } = {}) {
  const connection = await loadConnection(uid);
  if (!connection) throw new HttpError(403, NOT_CONNECTED);

  const due = forceRefresh || needsRefresh({ refreshedAtMs: toMillis(connection.refreshedAt), expiresAtMs: toMillis(connection.expiresAt) });
  if (!due) return { ...connection, plainAccessToken: decryptToken(connection.accessToken) };

  try {
    return await refreshStored(uid, connection);
  } catch (error) {
    if (error instanceof SquareApiError && (error.isAuthError || error.status === 400)) {
      await markNeedsReconnect(uid);
      throw new HttpError(403, CONNECTION_ENDED);
    }
    throw error;
  }
}

/**
 * Runs `call(accessToken, connection)` with the seller's token. If Square rejects the token, it
 * is renewed once and the call retried, so a token Square expired early doesn't fail a sale.
 */
export async function withSellerToken(uid, call) {
  const connection = await getSellerConnection(uid);
  try {
    return await call(connection.plainAccessToken, connection);
  } catch (error) {
    if (!(error instanceof SquareApiError) || !error.isAuthError) throw error;
    const renewed = await getSellerConnection(uid, { forceRefresh: true });
    try {
      return await call(renewed.plainAccessToken, renewed);
    } catch (retryError) {
      if (retryError instanceof SquareApiError && retryError.isAuthError) {
        await markNeedsReconnect(uid);
        throw new HttpError(403, CONNECTION_ENDED);
      }
      throw retryError;
    }
  }
}

// Renews every connection that is due. Run daily by the Vercel cron (refreshSquareTokens), so
// tokens stay fresh even for sellers who don't open Urban Pay for weeks. Picks connections by
// when a renewal was last *tried*, so ones that keep failing can't crowd out the rest, and skips
// connections waiting for the seller to reconnect. Returns counts.
export async function refreshDueConnections({ limit = 100 } = {}) {
  const { Timestamp } = getFirebaseAdmin().firestore;
  const cutoff = Timestamp.fromMillis(Date.now() - (6 * 24 * 60 * 60 * 1000));
  const snap = await db().collection(CONNECTIONS).where('lastRefreshAttemptAt', '<=', cutoff).limit(limit).get();
  const result = { checked: 0, refreshed: 0, revoked: 0, failed: 0 };
  for (const doc of snap.docs) {
    if (doc.data().needsReconnect === true) continue;
    result.checked += 1;
    try {
      await getSellerConnection(doc.id, { forceRefresh: true });
      result.refreshed += 1;
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) result.revoked += 1;
      else {
        result.failed += 1;
        console.error(`Square token refresh failed for ${doc.id}:`, error.message);
      }
    }
  }
  return result;
}

// Ends access to Square accounts of deleted Urban Garage Sales accounts (squareRevocations, by
// merchant ID). Done revocations are deleted; ones Square couldn't be reached for stay for the
// next run. Returns counts.
export async function processRevocations({ limit = 50 } = {}) {
  const environment = squareConfig().environment;
  const snap = await db().collection(REVOCATIONS).limit(limit).get();
  const result = { revocations: 0, revocationsFailed: 0, revocationsSkipped: 0 };
  for (const doc of snap.docs) {
    const { merchantId, environment: docEnvironment } = doc.data();
    if (docEnvironment && docEnvironment !== environment) continue;
    // Connected again since (by anyone): ending access now would cut off that connection.
    if (merchantId && !(await db().collection(CONNECTIONS).where('merchantId', '==', merchantId).limit(1).get()).empty) {
      await doc.ref.delete();
      result.revocationsSkipped += 1;
      continue;
    }
    try {
      if (merchantId) await revokeAuthorization(merchantId);
    } catch (error) {
      // 4xx: already revoked or unknown to Square, so nothing is left to end.
      if (!(error instanceof SquareApiError && error.status < 500)) {
        result.revocationsFailed += 1;
        console.error(`Square revocation failed for ${doc.id}:`, error.message);
        continue;
      }
    }
    await doc.ref.delete();
    result.revocations += 1;
  }
  return result;
}
