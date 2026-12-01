// Lets the Urban Pay app sign in to Square's Mobile Payments SDK as the seller, for one of their
// live garage sales. The SDK needs a Square access token and location ID on the phone, so the
// phone gets a fresh token that lasts 24 hours and can only take payments (Square's limited-scope,
// short-lived tokens). The seller's stored 30-day token and refresh token never leave the server.
import { HttpError, readJsonBody, requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { getLiveGarageSale } from '../_shared/sales.js';
import { refreshAccessToken, decryptToken, squareConfig, DEVICE_SCOPES, SquareApiError } from '../_shared/square.js';
import { getSellerConnection, markNeedsReconnect } from '../_shared/squareAccounts.js';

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
    await rateLimit(uid, 'authorizeSquareDevice', 10);
    const { garageSaleId } = await readJsonBody(req);
    const listing = await getLiveGarageSale(uid, garageSaleId);
    const connection = await getSellerConnection(uid);

    let token;
    try {
      token = await refreshAccessToken(decryptToken(connection.refreshToken), { scopes: DEVICE_SCOPES, shortLived: true });
    } catch (error) {
      if (error instanceof SquareApiError && (error.isAuthError || error.status === 400)) {
        await markNeedsReconnect(uid);
        throw new HttpError(403, 'Your Square connection has ended. Connect Square again in your Profile to take card payments.');
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      accessToken: token.access_token,
      expiresAt: token.expires_at,
      locationId: connection.locationId,
      environment: squareConfig().environment,
      merchantDisplayName: (listing.title || connection.businessName || 'Garage sale').slice(0, 40),
    });
  } catch (error) {
    return sendError(res, error, 'Failed to prepare Tap to Pay');
  }
}
