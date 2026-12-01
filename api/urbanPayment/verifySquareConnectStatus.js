// Checks with Square whether the seller's connection still works, as Square asks partner apps to
// show accurately: the token is valid (renewed if due) and the payment location is still active
// and able to take cards. Keeps cardPaymentsEnabled on the profile in step with the answer.
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { HttpError, requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { squareRequest, SquareApiError } from '../_shared/square.js';
import { loadConnection, withSellerToken } from '../_shared/squareAccounts.js';

export function locationCanTakeCards(location) {
  return location?.status === 'ACTIVE' && (location.capabilities || []).includes('CREDIT_CARD_PROCESSING');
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
    // Sellers with a Square connection have 2FA on, so their sessions always have the SMS step.
    const { uid } = requireSecondFactor(await requireUser(req));
    await rateLimit(uid, 'verifySquareConnectStatus', 30);
    const userRef = getFirebaseAdmin().firestore().collection('users').doc(uid);

    const connection = await loadConnection(uid);
    if (!connection) {
      return res.status(200).json({ success: true, connected: false, cardPaymentsEnabled: false, status: 'not_connected' });
    }

    let location;
    try {
      ({ location } = await withSellerToken(uid, (token) => squareRequest(`/v2/locations/${encodeURIComponent(connection.locationId)}`, { auth: token })));
    } catch (error) {
      // Square refused the tokens; withSellerToken has marked the profile.
      if (error instanceof HttpError && error.status === 403) {
        return res.status(200).json({ success: true, connected: true, cardPaymentsEnabled: false, status: 'needs_reconnect' });
      }
      // The location was deleted in Square.
      if (!(error instanceof SquareApiError && error.status === 404)) throw error;
      location = null;
    }

    const enabled = locationCanTakeCards(location);
    const status = enabled ? 'active' : 'location_unavailable';
    const user = (await userRef.get()).data() || {};
    if (user.cardPaymentsEnabled !== enabled || user.squareStatus !== status) {
      await userRef.set({ cardPaymentsEnabled: enabled, squareStatus: status }, { merge: true });
    }

    return res.status(200).json({
      success: true,
      connected: true,
      cardPaymentsEnabled: enabled,
      status,
      businessName: connection.businessName || null,
      locationName: location?.name || connection.locationName || null,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to check card payments status');
  }
}
