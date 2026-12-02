// Lists listing-fee payments made through Stripe before the move to Square. Read only: it changes
// nothing. The records stay as payment history (payment_method 'stripe', transaction_id = the
// Stripe PaymentIntent, checkout_session_id); new ones are Square (payment_method 'square',
// transaction_id = the Square payment ID, order_id, checkout_id).
//
// The Cloud Functions can't refund a Stripe payment any more. Any listed as "refund by hand if
// rejected" is a paid listing still waiting for approval: if it is rejected, refund it in the
// Stripe Dashboard (search for the transaction ID) before the Stripe account is closed.
//
//   node scripts/list-stripe-listing-payments.mjs
import 'dotenv/config';
import { getFirebaseAdmin } from '../api/_shared/firebase-admin.js';

async function listStripeListingPayments() {
  const db = getFirebaseAdmin().firestore();

  const payments = (await db.collection('payments').where('payment_method', '==', 'stripe').get()).docs;
  const saleIds = [...new Set(payments.map((doc) => doc.data().garage_sale_id).filter(Boolean))];
  const sales = saleIds.length ? await db.getAll(...saleIds.map((id) => db.collection('garageSales').doc(id))) : [];
  const saleStatus = new Map(sales.map((s) => [s.id, s.exists ? s.data().status || 'no status' : 'deleted']));

  const rows = payments.map((doc) => {
    const p = doc.data();
    const listing = saleStatus.get(p.garage_sale_id) ?? 'deleted';
    return {
      id: doc.id,
      listing: p.garage_sale_id ?? null,
      listingStatus: listing,
      status: p.status ?? null,
      amount: p.amount ?? null,
      transactionId: p.transaction_id ?? null,
      refundByHandIfRejected: p.status === 'completed' && listing === 'pending_approval',
    };
  });

  console.log(JSON.stringify({
    project: process.env.FIREBASE_PROJECT_ID || 'urbangaragesale',
    stripePayments: rows.length,
    refundByHandIfRejected: rows.filter((r) => r.refundByHandIfRejected).length,
    refundDue: rows.filter((r) => r.status === 'refund_due').length,
    payments: rows,
  }, null, 2));
}

listStripeListingPayments().catch((error) => {
  console.error(error);
  process.exit(1);
});
