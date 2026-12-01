// Listing fees through Square: start a Square checkout, record a completed payment (from the
// webhook or when the seller comes back to the Payment page), and refund one. index.js wraps these
// in Cloud Functions and does the sign-in, ownership and rate-limit checks; this module gets
// Firestore and a Square client passed in, so it is tested against fakes
// (functions/test/listingPayments.test.js).
//
// Firestore:
//   listingCheckouts/{orderId}  one per checkout started: which listing and seller a Square order
//                               is for. Written only here; clients have no access (firestore.rules).
//   payments/{paymentId}        one per Square payment, keyed by Square's payment ID, so recording
//                               the same payment twice (webhook and return page) changes nothing.
const crypto = require('node:crypto');
const { isDocId, isUnpaidListing } = require('./helpers');
const { paymentLinkRequest, refundIdempotencyKey, verifyWebhookSignature } = require('./square');

const CHECKOUTS = 'listingCheckouts';
// Square payment events that can carry a completed payment.
const PAYMENT_EVENTS = ['payment.created', 'payment.updated'];
// How many of a listing's recent checkouts the return page checks with Square.
const MAX_CHECKOUTS_CHECKED = 5;

/**
 * @param {{
 *   db: any,
 *   FieldValue: any,
 *   getSquare: () => ReturnType<typeof import('./square').createSquareClient>,
 *   logger: { info: Function, warn: Function, error: Function },
 *   feeCents: number,
 *   randomUUID?: () => string,
 * }} ctx
 */
function createListingPayments({ db, FieldValue, getSquare, logger, feeCents, randomUUID = crypto.randomUUID }) {
    const checkoutRef = (orderId) => db.collection(CHECKOUTS).doc(orderId);

    // Deletes a listing's other Square checkout pages, so an old tab can't take a second payment.
    // Best effort: a payment through one anyway is refunded by recordPayment.
    async function closeOtherCheckouts(saleId, keepOrderId) {
        const snap = await db.collection(CHECKOUTS).where('sale_id', '==', saleId).get();
        for (const doc of snap.docs) {
            const checkout = doc.data();
            if (doc.id === keepOrderId || checkout.closed || !checkout.payment_link_id) continue;
            try {
                await getSquare().deletePaymentLink(checkout.payment_link_id);
                await doc.ref.update({ closed: true });
            } catch (error) {
                logger.warn(`Square checkout ${checkout.payment_link_id} for listing ${saleId} not closed: ${error.message}`);
            }
        }
    }

    /**
     * Creates a Square checkout page for one listing fee and returns its URL. Each call is a new
     * attempt with its own idempotency key; earlier checkout pages for the listing are closed.
     * @param {{ saleId: string, userId: string, title?: string, email?: string | null, redirectUrl: string }} input
     */
    async function startCheckout({ saleId, userId, title, email, redirectUrl }) {
        const square = getSquare();
        const { payment_link: link } = await square.createPaymentLink(paymentLinkRequest({
            saleId, userId, title, email, redirectUrl,
            locationId: square.locationId,
            amountCents: feeCents,
            idempotencyKey: randomUUID(),
        }));
        if (!link?.url || !isDocId(link.order_id)) {
            throw new Error('Square did not return a checkout page');
        }
        await checkoutRef(link.order_id).set({
            sale_id: saleId,
            user_id: userId,
            order_id: link.order_id,
            payment_link_id: link.id ?? null,
            created_at: FieldValue.serverTimestamp(),
        });
        await closeOtherCheckouts(saleId, link.order_id);
        return link.url;
    }

    /**
     * Refunds one listing-fee payment in full and marks its payments record refunded. The
     * idempotency key comes from the payment ID, so retrying is safe.
     * @param {string} recordId the payments document ID
     * @param {string} squarePaymentId
     * @param {number} amountCents
     * @param {string} saleId
     */
    async function refundPayment(recordId, squarePaymentId, amountCents, saleId) {
        const refund = await getSquare().refundPayment({
            idempotency_key: refundIdempotencyKey(squarePaymentId),
            payment_id: squarePaymentId,
            amount_money: { amount: amountCents, currency: 'AUD' },
            reason: `Garage sale listing ${saleId} not published`,
        });
        await db.collection('payments').doc(recordId).update({
            status: 'refunded',
            refund_id: refund?.id ?? null,
            refund_status: refund?.status ?? null,
            refunded_at: FieldValue.serverTimestamp(),
        });
        return refund;
    }

    /**
     * Records a Square payment for a listing fee, and returns the payment record's status:
     * 'completed' (the listing is now paid and waiting for approval), 'refunded' or 'refund_due'
     * (it couldn't be paid for), or null (not a completed listing-fee payment; nothing changed).
     *
     * Idempotent: the record is keyed by Square's payment ID, so a second call returns the
     * status already stored. Only an unpaid listing can be paid for. A checkout page left open
     * can be paid after that has changed, and that must not put a live or rejected listing back
     * in the approval queue (where rejecting it would refund a sale that has already run), so
     * those payments are refunded instead. refund_due lets a webhook retry finish a refund that
     * failed.
     * @param {any} payment a Square Payment, as fetched from Square
     */
    async function recordPayment(payment) {
        if (payment?.status !== 'COMPLETED' || !isDocId(payment.id) || !isDocId(payment.order_id)) return null;

        const checkout = await checkoutRef(payment.order_id).get();
        if (!checkout.exists) return null; // Not a listing fee (another payment on the account).
        const { sale_id: saleId, user_id: userId } = checkout.data();
        if (!isDocId(saleId) || !userId) return null;

        const amountCents = payment.amount_money?.amount;
        const currency = payment.amount_money?.currency;
        const rightAmount = amountCents === feeCents && currency === 'AUD';
        if (!rightAmount) {
            logger.error(`Square payment ${payment.id} for listing ${saleId} was ${amountCents} ${currency}, not ${feeCents} AUD`);
        }

        const paymentRef = db.collection('payments').doc(payment.id);
        const listingRef = db.collection('garageSales').doc(saleId);

        const status = await db.runTransaction(async (tx) => {
            const [existing, listing] = await Promise.all([tx.get(paymentRef), tx.get(listingRef)]);
            if (existing.exists) return existing.data().status;

            const payable = rightAmount && listing.exists && listing.data().user_id === userId && isUnpaidListing(listing.data());
            const newStatus = payable ? 'completed' : 'refund_due';
            tx.set(paymentRef, {
                garage_sale_id: saleId,
                user_id: userId,
                user_email: payment.buyer_email_address || null,
                amount: (Number(amountCents) || 0) / 100,
                currency: String(currency || 'AUD').toUpperCase(),
                status: newStatus,
                payment_method: 'square',
                transaction_id: payment.id,
                order_id: payment.order_id,
                checkout_id: checkout.data().payment_link_id ?? null,
                created_at: FieldValue.serverTimestamp(),
            });
            if (payable) {
                tx.update(listingRef, { status: 'pending_approval', payment_status: 'paid' });
            }
            return newStatus;
        });

        if (status === 'refund_due') {
            logger.warn(`Refunding Square payment ${payment.id}: listing ${saleId} can't be paid for`);
            await refundPayment(payment.id, payment.id, Number(amountCents) || 0, saleId);
            return 'refunded';
        }
        if (status === 'completed') {
            try {
                await closeOtherCheckouts(saleId, payment.order_id);
            } catch (error) {
                logger.warn(`Other checkouts for listing ${saleId} not closed: ${error.message}`);
            }
        }
        return status;
    }

    /**
     * When the seller comes back to the Payment page: asks Square about the listing's recent
     * checkouts by this seller and records a completed payment. Nothing from the return URL is
     * trusted; only the listing ID is used, to find checkouts this server started.
     * @param {{ saleId: string, userId: string }} input
     * @returns {Promise<{ success: boolean, message?: string }>}
     */
    async function verifyReturn({ saleId, userId }) {
        const snap = await db.collection(CHECKOUTS).where('sale_id', '==', saleId).get();
        const checkouts = snap.docs
            .map((doc) => doc.data())
            .filter((c) => c.user_id === userId)
            .sort((a, b) => (b.created_at?.toMillis?.() ?? 0) - (a.created_at?.toMillis?.() ?? 0))
            .slice(0, MAX_CHECKOUTS_CHECKED);

        const square = getSquare();
        let refunded = false;
        for (const checkout of checkouts) {
            const order = await square.getOrder(checkout.order_id);
            for (const tender of order?.tenders ?? []) {
                if (!tender.payment_id) continue;
                const status = await recordPayment(await square.getPayment(tender.payment_id));
                if (status === 'completed') return { success: true };
                if (status === 'refunded' || status === 'refund_due') refunded = true;
            }
        }
        if (refunded) {
            return { success: false, message: "This listing can't be paid for any more, so your payment has been refunded." };
        }
        return { success: false, message: 'Payment not completed' };
    }

    /**
     * Handles one Square webhook notification whose signature has already been checked.
     * Completed listing-fee payments are recorded; every other event is ignored. The payment is
     * fetched from Square again rather than taken from the notification, so a replayed or
     * out-of-date notification can't change anything.
     * @param {any} event the parsed notification body
     * @returns {Promise<string | null>} what recordPayment returned, or null if ignored
     */
    async function handleWebhookEvent(event) {
        if (!PAYMENT_EVENTS.includes(event?.type)) return null;
        const payment = event.data?.object?.payment;
        if (payment?.status !== 'COMPLETED' || !isDocId(payment.id) || !isDocId(payment.order_id)) return null;
        // Skip payments that aren't listing fees before asking Square about them.
        if (!(await checkoutRef(payment.order_id).get()).exists) return null;
        return recordPayment(await getSquare().getPayment(payment.id));
    }

    /**
     * One webhook request from Square. Returns the HTTP status to answer with: 403 without a
     * valid signature, 500 if recording failed (Square sends the notification again later), and
     * 200 otherwise, including for events that aren't listing fees.
     * @param {{ method?: string, rawBody?: Buffer, signature?: string | string[], signatureKey?: string, notificationUrl?: string | null }} req
     * @returns {Promise<number>}
     */
    async function handleWebhookRequest({ method, rawBody, signature, signatureKey, notificationUrl }) {
        if (!signatureKey || signatureKey === 'not-configured' || !notificationUrl) return 503;
        if (method !== 'POST') return 405;
        if (!verifyWebhookSignature({ signature, signatureKey, notificationUrl, rawBody })) return 403;

        let event;
        try {
            event = JSON.parse(rawBody.toString('utf8'));
        } catch {
            return 400;
        }
        try {
            await handleWebhookEvent(event);
        } catch (error) {
            logger.error(`Square webhook ${event?.event_id} (${event?.type}) failed: ${error.message}`);
            return 500;
        }
        return 200;
    }

    return { startCheckout, recordPayment, refundPayment, verifyReturn, handleWebhookEvent, handleWebhookRequest, closeOtherCheckouts };
}

module.exports = { createListingPayments, PAYMENT_EVENTS };
