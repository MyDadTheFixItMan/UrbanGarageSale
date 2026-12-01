// Lets the Urban Pay app sign in to Square's Mobile Payments SDK as the seller, for one of their
// live garage sales. The SDK needs a Square access token and location ID on the phone, so the
// phone gets a token that lasts 24 hours and can only take payments (Square's limited-scope,
// short-lived tokens). The seller's stored 30-day token and refresh token never leave the server.
//
// What the phone token can do: take card payments into the seller's own Square account, through
// Square, without asking Urban Pay. It can't move money anywhere else or read the account. Urban
// Pay's limits (A$500 a sale, 4 a minute, a live garage sale, 2FA) govern what Urban Pay approves
// (startCardPayment) and records (recordCardSale), not what Square will process for the seller.
//
// The same phone token is handed out again while it has more than an hour left, and new ones
// are limited to 6 an hour per seller.
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { HttpError, readJsonBody, requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { getLiveGarageSale } from '../_shared/sales.js';
import { appFeeSettings } from '../_shared/fees.js';
import {
  refreshAccessToken, decryptToken, encryptToken, squareConfig, deviceScopes, SquareApiError,
} from '../_shared/square.js';
import { CONNECTIONS, getSellerConnection, markNeedsReconnect } from '../_shared/squareAccounts.js';

const REUSE_IF_LEFT_MS = 60 * 60 * 1000;

const toMillis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : NaN);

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
    const { percent, fixedCents } = appFeeSettings();
    const withAppFee = percent > 0 || fixedCents > 0;

    let accessToken = null;
    let expiresAtMs = toMillis(connection.deviceTokenExpiresAt);
    if (connection.deviceToken && connection.deviceTokenWithAppFee === withAppFee && expiresAtMs - Date.now() > REUSE_IF_LEFT_MS) {
      try {
        accessToken = decryptToken(connection.deviceToken);
      } catch {
        accessToken = null;
      }
    }

    if (!accessToken) {
      await rateLimit(uid, 'mintSquareDeviceToken', 6, { windowMs: 60 * 60 * 1000 });
      let token;
      try {
        token = await refreshAccessToken(decryptToken(connection.refreshToken), { scopes: deviceScopes(withAppFee), shortLived: true });
      } catch (error) {
        if (error instanceof SquareApiError && (error.isAuthError || error.status === 400)) {
          await markNeedsReconnect(uid);
          throw new HttpError(403, 'Your Square connection has ended. Connect Square again in your Profile to take card payments.');
        }
        throw error;
      }
      accessToken = token.access_token;
      expiresAtMs = Date.parse(token.expires_at);
      if (Number.isFinite(expiresAtMs)) {
        const { Timestamp } = getFirebaseAdmin().firestore;
        await getFirebaseAdmin().firestore().collection(CONNECTIONS).doc(uid).set({
          deviceToken: encryptToken(accessToken),
          deviceTokenExpiresAt: Timestamp.fromMillis(expiresAtMs),
          deviceTokenWithAppFee: withAppFee,
        }, { merge: true });
      }
    }

    return res.status(200).json({
      success: true,
      accessToken,
      expiresAt: Number.isFinite(expiresAtMs) ? new Date(expiresAtMs).toISOString() : null,
      locationId: connection.locationId,
      environment: squareConfig().environment,
      merchantDisplayName: (listing.title || connection.businessName || 'Garage sale').slice(0, 40),
    });
  } catch (error) {
    return sendError(res, error, 'Failed to prepare Tap to Pay');
  }
}
