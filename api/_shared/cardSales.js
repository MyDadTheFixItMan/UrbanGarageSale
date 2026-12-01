// Recording Tap to Pay sales taken with Square. Used by recordCardSale (the app reports the
// payment) and by the daily reconcile job (finds payments the app never reported), so both go
// through exactly the same checks.
import { getFirebaseAdmin } from './firebase-admin.js';
import { HttpError, cleanText } from './http.js';
import { assertOwnsGarageSale } from './sales.js';
import { assertPaymentMatchesAttempt, processingFeeCents, squareRequest, ATTEMPT_LIFETIME_MS } from './square.js';
import { withSellerToken } from './squareAccounts.js';

// Card payments the server approved before the phone took them (startCardPayment), keyed by the
// reference ID passed to Square. Server-only (firestore.rules).
export const ATTEMPTS = 'urbanPayAttempts';

const cents = (n) => Math.round(n) / 100;
const toMillis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : NaN);

/**
 * Checks a Square payment against its approved attempt and records the sale. In one transaction
 * the attempt is claimed for this payment (an attempt records one payment only) and the sale and
 * stats are written; recording the same payment again returns the existing sale.
 * @returns {{ saleId: string, duplicate: boolean, sale: object }}
 */
export async function recordVerifiedCardSale({ uid, referenceId, attempt, payment, description }) {
  assertPaymentMatchesAttempt(payment, { ...attempt, referenceId, createdAtMs: toMillis(attempt.createdAt) });
  await assertOwnsGarageSale(uid, attempt.garageSaleId);

  const amountCents = payment.amount_money.amount;
  const feeCents = payment.app_fee_money?.amount || 0;
  const squareFeeCents = processingFeeCents(payment);
  const amount = cents(amountCents);
  const applicationFee = cents(feeCents);
  const netEarnings = cents(amountCents - feeCents - (squareFeeCents || 0));
  const sale = {
    sellerId: uid,
    garageSaleId: attempt.garageSaleId,
    amount,
    currency: 'AUD',
    description: cleanText(description, 100, attempt.description || 'Card Payment'),
    paymentMethod: 'tap_to_pay',
    squarePaymentId: payment.id,
    squareReferenceId: referenceId,
    ...(payment.receipt_url ? { receiptUrl: String(payment.receipt_url).slice(0, 500) } : {}),
    status: 'completed',
    applicationFee,
    ...(squareFeeCents !== null ? { squareFee: cents(squareFeeCents) } : {}),
    netEarnings,
  };

  const admin = getFirebaseAdmin();
  const db = admin.firestore();
  const { FieldValue, Timestamp } = admin.firestore;
  const saleRef = db.collection('sales').doc(`sq_${payment.id}`);
  const attemptRef = db.collection(ATTEMPTS).doc(referenceId);
  const sellerStatsRef = db.collection('sellerStats').doc(uid);
  const saleStatsRef = attempt.garageSaleId ? db.collection('saleStats').doc(attempt.garageSaleId) : null;

  return db.runTransaction(async (tx) => {
    const [existing, current] = [await tx.get(saleRef), await tx.get(attemptRef)];
    if (existing.exists) {
      return { saleId: saleRef.id, duplicate: true, sale: existing.data() };
    }
    const claimed = current.data()?.paymentId;
    if (!current.exists || current.data().sellerId !== uid) {
      throw new HttpError(403, 'This payment does not belong to your account', 'payment_not_yours');
    }
    if (claimed && claimed !== payment.id) {
      throw new HttpError(409, 'This sale has already been recorded with a different payment');
    }

    const now = Timestamp.now();
    const record = { ...sale, createdAt: now };
    tx.set(saleRef, record);
    tx.set(attemptRef, { paymentId: payment.id, recordedAt: now }, { merge: true });
    const increments = {
      sellerId: uid,
      totalEarnings: FieldValue.increment(amount),
      completedEarnings: FieldValue.increment(amount),
      totalSales: FieldValue.increment(1),
      completedSales: FieldValue.increment(1),
      lastSaleDate: now,
    };
    tx.set(sellerStatsRef, increments, { merge: true });
    if (saleStatsRef) tx.set(saleStatsRef, { ...increments, garageSaleId: attempt.garageSaleId }, { merge: true });
    return { saleId: saleRef.id, duplicate: false, sale: record };
  });
}

// How long the phone has to report a payment itself before the daily job looks for it, and how
// far back the job looks.
const RECONCILE_AFTER_MS = 15 * 60 * 1000;
const RECONCILE_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * Finds card payments that were taken but never recorded (the app closed or lost its connection
 * before reporting them): for each recent approved attempt with no payment, asks Square for the
 * seller's payments at that location around that time and records the one carrying its
 * reference ID. Returns counts.
 */
export async function reconcileUnrecordedSales({ now = Date.now(), limit = 200 } = {}) {
  const db = getFirebaseAdmin().firestore();
  const { Timestamp } = getFirebaseAdmin().firestore;
  const snap = await db.collection(ATTEMPTS)
    .where('createdAt', '>=', Timestamp.fromMillis(now - RECONCILE_WINDOW_MS))
    .limit(limit)
    .get();
  const result = { reconciled: 0, reconcileFailed: 0 };

  for (const doc of snap.docs) {
    const attempt = doc.data();
    const createdMs = toMillis(attempt.createdAt);
    if (attempt.paymentId || !(createdMs <= now - RECONCILE_AFTER_MS)) continue;
    try {
      const params = new URLSearchParams({
        location_id: attempt.locationId,
        begin_time: new Date(createdMs - 2 * 60 * 1000).toISOString(),
        end_time: new Date(createdMs + ATTEMPT_LIFETIME_MS).toISOString(),
      });
      const { payments = [] } = await withSellerToken(attempt.sellerId, (token) => squareRequest(`/v2/payments?${params}`, { auth: token }));
      const payment = payments.find((p) => p.reference_id === doc.id && p.status === 'COMPLETED');
      if (!payment) continue;
      const { duplicate } = await recordVerifiedCardSale({ uid: attempt.sellerId, referenceId: doc.id, attempt, payment, description: attempt.description });
      if (!duplicate) result.reconciled += 1;
    } catch (error) {
      result.reconcileFailed += 1;
      console.error(`Reconciling Urban Pay attempt ${doc.id} failed:`, error.message);
    }
  }
  return result;
}
