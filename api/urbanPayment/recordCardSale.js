// Records a completed Tap to Pay sale. The app sends the Square payment ID and the reference ID
// startCardPayment issued; the server fetches the payment from Square with the seller's token
// and only records it if it matches what was approved (a contactless card payment, captured, not
// refunded, for the approved amount, fee and location, within an hour of approval). The amount
// and fee come from Square, never the app, and each payment and each approval is recorded once.
import { getFirebaseAdmin } from '../_shared/firebase-admin.js';
import { applyCors, getTrustedOrigin } from '../_shared/security.js';
import { HttpError, readJsonBody, requireUser, requireSecondFactor, isDocId, sendError } from '../_shared/http.js';
import { rateLimit } from '../_shared/rateLimit.js';
import { squareRequest, isSquarePaymentId, SquareApiError } from '../_shared/square.js';
import { withSellerToken } from '../_shared/squareAccounts.js';
import { ATTEMPTS, recordVerifiedCardSale } from '../_shared/cardSales.js';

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

    // Checked again inside the recording transaction; this early check avoids asking Square
    // about payments for someone else's approval.
    const attempt = (await getFirebaseAdmin().firestore().collection(ATTEMPTS).doc(referenceId).get()).data();
    if (!attempt || attempt.sellerId !== uid) {
      throw new HttpError(403, 'This payment does not belong to your account', 'payment_not_yours');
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
    if (payment?.id !== paymentId) {
      throw new HttpError(404, 'Square has no record of this payment');
    }

    const { saleId, duplicate, sale } = await recordVerifiedCardSale({ uid, referenceId, attempt, payment, description: body.description });

    return res.status(200).json({
      success: true,
      duplicate,
      message: duplicate ? 'This payment was already recorded' : 'Card payment recorded',
      saleId,
      receiptUrl: payment.receipt_url || null,
      saleData: {
        amount: sale.amount,
        currency: 'AUD',
        applicationFee: Number(sale.applicationFee || 0).toFixed(2),
        squareFee: sale.squareFee !== undefined ? Number(sale.squareFee).toFixed(2) : null,
        netEarnings: Number(sale.netEarnings || 0).toFixed(2),
      },
    });
  } catch (error) {
    return sendError(res, error, 'Failed to record sale');
  }
}
