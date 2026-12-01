// Disconnects the seller's Square account: ends Urban Garage Sales' access with Square (every
// token for it) and deletes the stored tokens. Card payments stop until they connect again.
// Sellers can also do this from their Square Dashboard (Apps > My Apps).
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { HttpError, requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { revokeAuthorization, SquareApiError } from '../_shared/square.js';
import { CONNECTIONS, clearConnection } from '../_shared/squareAccounts.js';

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
    await rateLimit(uid, 'disconnectSquare', 5);

    const connection = (await getFirebaseAdmin().firestore().collection(CONNECTIONS).doc(uid).get()).data();
    if (connection?.merchantId) {
      try {
        // By merchant ID, so it works even if the stored token has expired.
        await revokeAuthorization(connection.merchantId);
      } catch (error) {
        // Already revoked or expired on Square's side: nothing left to end.
        if (!(error instanceof SquareApiError && error.status < 500)) {
          throw new HttpError(502, 'Square could not be reached to disconnect. Please try again.');
        }
      }
    }
    await clearConnection(uid, 'disconnected');

    return res.status(200).json({ success: true, cardPaymentsEnabled: false, message: 'Square disconnected' });
  } catch (error) {
    return sendError(res, error, 'Failed to disconnect Square');
  }
}
