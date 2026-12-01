// Records a completed Tap to Pay sale. The app sends the Square payment ID and the reference ID
// startCardPayment issued; the server fetches the payment from Square with the seller's token
// and only records it if it matches what was approved (amount, location, fee, completed). The
// amount and fee come from Square, never the app, and each payment is recorded once.
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { HttpError, readJsonBody, requireUser, requireSecondFactor, cleanText, isDocId, sendError } from '../_shared/http.js';
import { writeSaleWithStats, assertOwnsGarageSale } from '../_shared/sales.js';
import { rateLimit } from '../_shared/rateLimit.js';
import {
  squareRequest, isSquarePaymentId, assertPaymentMatchesAttempt, processingFeeCents, SquareApiError,
} from '../_shared/square.js';
import { withSellerToken } from '../_shared/squareAccounts.js';
import { ATTEMPTS } from './startCardPayment.js';

const cents = (n) => Math.round(n) / 100;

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
    await rateLimit(uid, 'recordCardSale', 60);
    const body = await readJsonBody(req);

    const paymentId = body.paymentId;
    const referenceId = body.referenceId;
    if (!isSquarePaymentId(paymentId)) {
      throw new HttpError(400, 'A valid Square payment ID is required');
    }
    if (!isDocId(referenceId)) {
      throw new HttpError(400, 'A valid reference ID is required');
    }

    const db = getFirebaseAdmin().firestore();
    const attemptRef = db.collection(ATTEMPTS).doc(referenceId);
    const attempt = (await attemptRef.get()).data();
    if (!attempt || attempt.sellerId !== uid) {
      throw new HttpError(403, 'This payment does not belong to your account');
    }
    if (attempt.paymentId && attempt.paymentId !== paymentId) {
      throw new HttpError(409, 'This sale has already been recorded with a different payment');
    }

    let payment;
    try {
      ({ payment } = await withSellerToken(uid, (token) => squareRequest(`/v2/payments/${encodeURIComponent(paymentId)}`, { auth: token })));
    } catch (error) {
      if (error instanceof SquareApiError && error.status === 404) {
        throw new HttpError(404, 'Square has no record of this payment');
      }
      throw error;
    }
    assertPaymentMatchesAttempt(payment, { ...attempt, referenceId });
    await assertOwnsGarageSale(uid, attempt.garageSaleId);

    const amountCents = payment.amount_money.amount;
    const feeCents = payment.app_fee_money?.amount || 0;
    const squareFeeCents = processingFeeCents(payment);
    const amount = cents(amountCents);
    const applicationFee = cents(feeCents);
    const netEarnings = cents(amountCents - feeCents - (squareFeeCents || 0));

    const { saleId, duplicate } = await writeSaleWithStats({
      saleDocId: `sq_${paymentId}`,
      sale: {
        sellerId: uid,
        garageSaleId: attempt.garageSaleId,
        amount,
        currency: 'AUD',
        description: cleanText(body.description, 100, attempt.description || 'Card Payment'),
        paymentMethod: 'tap_to_pay',
        squarePaymentId: paymentId,
        squareReferenceId: referenceId,
        ...(payment.receipt_url ? { receiptUrl: String(payment.receipt_url).slice(0, 500) } : {}),
        status: 'completed',
        applicationFee,
        ...(squareFeeCents !== null ? { squareFee: cents(squareFeeCents) } : {}),
        netEarnings,
      },
    });
    if (!attempt.paymentId) {
      await attemptRef.set({ paymentId, recordedAt: getFirebaseAdmin().firestore.Timestamp.now() }, { merge: true });
    }

    return res.status(200).json({
      success: true,
      duplicate,
      message: duplicate ? 'This payment was already recorded' : 'Card payment recorded',
      saleId,
      receiptUrl: payment.receipt_url || null,
      saleData: {
        amount,
        currency: 'AUD',
        applicationFee: applicationFee.toFixed(2),
        squareFee: squareFeeCents !== null ? cents(squareFeeCents).toFixed(2) : null,
        netEarnings: netEarnings.toFixed(2),
      },
    });
  } catch (error) {
    return sendError(res, error, 'Failed to record sale');
  }
}
