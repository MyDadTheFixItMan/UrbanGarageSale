// Approves a card payment before the Urban Pay app takes it with Square's Mobile Payments SDK.
// All the limits are checked here (2FA, a live garage sale, A$500 a sale, 4 a minute), and the
// approved amount and application fee are saved under a reference ID the app passes to Square.
// recordCardSale later only accepts a Square payment that carries that reference and matches it,
// so a changed app can't record more, less, or someone else's sale.
import crypto from 'crypto';
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { getLiveGarageSale } from '../_shared/sales.js';
import { appFeeCents } from '../_shared/fees.js';
import { loadConnection } from '../_shared/squareAccounts.js';
import { ATTEMPTS } from '../_shared/cardSales.js';
import {
  HttpError, readJsonBody, requireUser, requireSecondFactor, parseAudAmount, toCents, cleanText, sendError,
  MAX_CARD_AUD_AMOUNT,
} from '../_shared/http.js';

// Square's reference_id holds up to 40 characters; this is 35, and a valid Firestore ID.
export function newReferenceId() {
  return `ugs${crypto.randomBytes(16).toString('hex')}`;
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
    // Card payments: at most 4 a minute per seller.
    await rateLimit(uid, 'startCardPayment', 4);
    const body = await readJsonBody(req);

    const amount = parseAudAmount(body.amount, { max: MAX_CARD_AUD_AMOUNT });
    const description = cleanText(body.description, 100, 'Urban Pay Sale');
    const garageSaleId = cleanText(body.garageSaleId, 128);
    await getLiveGarageSale(uid, garageSaleId);

    const admin = getFirebaseAdmin();
    const db = admin.firestore();
    const [user, connection] = await Promise.all([
      db.collection('users').doc(uid).get().then((snap) => snap.data() || {}),
      loadConnection(uid),
    ]);
    if (!connection || user.cardPaymentsEnabled !== true) {
      throw new HttpError(403, 'Card payments are not set up for this account. Connect Square in your Profile first.');
    }

    const amountCents = toCents(amount);
    const feeCents = appFeeCents(amountCents);
    const referenceId = newReferenceId();
    const { Timestamp } = admin.firestore;
    await db.collection(ATTEMPTS).doc(referenceId).set({
      sellerId: uid,
      garageSaleId,
      amountCents,
      appFeeCents: feeCents,
      description,
      merchantId: connection.merchantId,
      locationId: connection.locationId,
      createdAt: Timestamp.now(),
    });

    return res.status(200).json({
      success: true,
      referenceId,
      amountCents,
      appFeeCents: feeCents,
      locationId: connection.locationId,
      note: description,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to start the card payment');
  }
}
