// Finishes connecting the seller's Square account. The Profile page sends the ?code&state Square
// returned. The state must be one this seller started in the last 10 minutes (single use); the
// code is exchanged for tokens on the server, and the tokens are stored encrypted where no
// client can read them (squareConnections). The browser never sees them.
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { HttpError, readJsonBody, requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import {
  obtainTokenFromCode, squareRequest, pickPaymentLocation, revokeAuthorization, SquareApiError,
} from '../_shared/square.js';
import { saveConnection, loadConnection, REVOCATIONS } from '../_shared/squareAccounts.js';

const STATE_TOKEN = /^[a-f0-9]{64}$/;
const AUTH_CODE = /^[A-Za-z0-9_.-]{1,512}$/;

// Checks a stored OAuth state (already removed from Firestore) against the signed-in seller.
export function checkOAuthState(stateData, uid, now = Date.now()) {
  if (!stateData || stateData.provider !== 'square') {
    throw new HttpError(401, 'This link has already been used or is not valid. Please connect Square again.');
  }
  if (stateData.userId !== uid) {
    throw new HttpError(401, 'This Square connection was started by a different account.');
  }
  if (!stateData.expiresAt || stateData.expiresAt.toMillis() < now) {
    throw new HttpError(401, 'The Square connection took too long. Please connect Square again.');
  }
}

// Reads and deletes the state in one transaction, so two requests can't both use it.
async function takeState(state) {
  const db = getFirebaseAdmin().firestore();
  const ref = db.collection('oauth_states').doc(state);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) tx.delete(ref);
    return snap.exists ? snap.data() : null;
  });
}

export default async function handler(req, res) {
  applyCors(res, getTrustedOrigin(req.headers.origin), 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { uid } = requireSecondFactor(await requireUser(req));
    await rateLimit(uid, 'handleSquareOAuthCallback', 10);
    const { code, state } = await readJsonBody(req);

    if (typeof state !== 'string' || !STATE_TOKEN.test(state)) {
      throw new HttpError(400, 'State token missing or invalid');
    }
    if (typeof code !== 'string' || !AUTH_CODE.test(code)) {
      throw new HttpError(400, 'Authorization code missing or invalid');
    }
    checkOAuthState(await takeState(state), uid);

    let token;
    try {
      token = await obtainTokenFromCode(code);
    } catch (error) {
      if (error instanceof SquareApiError && error.status < 500) {
        throw new HttpError(400, 'Square did not accept the connection (the code may have expired). Please connect Square again.');
      }
      throw error;
    }

    const [{ merchant }, { locations }] = await Promise.all([
      squareRequest('/v2/merchants/me', { auth: token.access_token }),
      squareRequest('/v2/locations', { auth: token.access_token }),
    ]);
    const previous = await loadConnection(uid);
    const location = merchant?.country === 'AU' ? pickPaymentLocation(locations, merchant.main_location_id) : null;
    if (!location) {
      // Don't keep access we can't use. If it's the account already connected, revoking would
      // also end that connection, so leave it; the status check shows it can't take cards.
      if (previous?.merchantId !== token.merchant_id) {
        await revokeAuthorization(token.merchant_id).catch(() => {});
      }
      throw new HttpError(409, 'Urban Pay needs an Australian Square account that can take card payments. Finish setting up card payments in Square, then connect again.');
    }

    // Connecting a different Square account replaces the old one, whose access is ended.
    await saveConnection(uid, token, { merchant, location });
    // A deleted account may have left this Square account waiting to have its access ended. It is
    // connected again now, so that would cut off this new connection: cancel it.
    try {
      await getFirebaseAdmin().firestore().collection(REVOCATIONS).doc(String(token.merchant_id)).delete();
    } catch (error) {
      // processRevocations also skips connected Square accounts, so this is only tidying.
      console.error('Pending Square revocation not cleared:', error.message);
    }
    if (previous && previous.merchantId !== token.merchant_id) {
      await revokeAuthorization(previous.merchantId).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      message: 'Square account connected',
      cardPaymentsEnabled: true,
      businessName: merchant.business_name || null,
      locationName: location.name || null,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to connect Square');
  }
}
