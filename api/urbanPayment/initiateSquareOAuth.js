// Starts connecting the seller's Square account: returns the Square authorisation page to open.
// Square sends the seller back to the redirect URL registered in the Square Developer Console
// (the website's home page), which forwards ?code&state to the Profile page, which calls
// handleSquareOAuthCallback.
import crypto from 'crypto';
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { requireUser, requireSecondFactor, sendError } from '../_shared/http.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { buildAuthorizeUrl, squareConfig } from '../_shared/square.js';

// How long the seller has to finish on Square's page.
export const STATE_TTL_MS = 10 * 60 * 1000;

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
    await rateLimit(uid, 'initiateSquareOAuth', 5);
    const config = squareConfig();

    // CSRF protection: a single-use random state tied to this seller, checked on the way back.
    const state = crypto.randomBytes(32).toString('hex');
    const admin = getFirebaseAdmin();
    await admin.firestore().collection('oauth_states').doc(state).set({
      userId: uid,
      provider: 'square',
      createdAt: admin.firestore.Timestamp.now(),
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + STATE_TTL_MS),
    });

    return res.status(200).json({ success: true, oauthUrl: buildAuthorizeUrl(state, config) });
  } catch (error) {
    return sendError(res, error, 'Failed to start connecting Square');
  }
}
