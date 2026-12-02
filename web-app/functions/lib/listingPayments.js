// Listing fees through Square: start a Square checkout, record a paid order (from the webhook or
// when the seller comes back to the Payment page), and refund one. index.js wraps these in Cloud
// Functions and does the sign-in, ownership and rate-limit checks; this module gets Firestore and
// a Square client passed in, so it is tested against fakes (functions/test/listingPayments.test.js).
//
// Firestore:
//   listingCheckouts/{orderId}  one per checkout started: which listing and seller a Square order
//                               is for. Written only here; clients have no access (firestore.rules).
//   payments/square_{orderId}   one per paid Square order, so recording the same order twice
//                               (webhook, replays, the return page) changes nothing. An order can be
//                               paid with more than one payment (a gift card and a card); they are
//                               listed in square_payments and refunded one by one.
//
// Payment record statuses: completed (the listing is paid), refund_due (it couldn't be paid for
// and a refund hasn't been started yet), refund_pending (Square is still refunding), refunded
// (Square finished the refund), refund_failed (Square couldn't refund it; the admin is emailed).
const crypto = require('node:crypto');
const { isDocId, isUnpaidListing } = require('./helpers');
const { paymentLinkRequest, refundIdempotencyKey, verifyWebhookSignature } = require('./square');

const CHECKOUTS = 'listingCheckouts';
// Square payment events that can finish paying an order, and refund events.
const PAYMENT_EVENTS = ['payment.created', 'payment.updated'];
const REFUND_EVENTS = ['refund.created', 'refund.updated'];
// How many of a listing's recent checkouts the return page checks with Square.
const MAX_CHECKOUTS_CHECKED = 5;
// A listing can start at most this many checkouts a day.
const MAX_CHECKOUTS_PER_DAY = 20;
// A seller pressing Pay again within this time gets the same checkout page back.
const REUSE_CHECKOUT_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const REFUND_STATUSES = ['refund_pending', 'refunded', 'refund_failed'];

class CheckoutLimitError extends Error {
    constructor() {
        super('Too many checkouts for this listing today');
        this.name = 'CheckoutLimitError';
    }
}

const recordIdFor = (orderId) => `square_${orderId}`;

// The record's status from the statuses Square gave its refunds.
function refundOutcome(statuses) {
    if (statuses.some((s) => s === 'FAILED' || s === 'REJECTED')) return 'refund_failed';
    if (statuses.length && statuses.every((s) => s === 'COMPLETED')) return 'refunded';
    return 'refund_pending';
}

const money = (payment) => ({ id: payment.id, amount: Number(payment.amount_money?.amount) || 0, currency: String(payment.amount_money?.currency || '') });

/**
 * @param {{
 *   db: any,
 *   FieldValue: any,
 *   getSquare: () => any,
 *   logger: { info: Function, warn: Function, error: Function },
 *   feeCents: number,
 *   randomUUID?: () => string,
 *   now?: () => number,
 *   notifyAdmin?: (subject: string, lines: string[]) => Promise<any>,
 * }} ctx
 */
function createListingPayments({ db, FieldValue, getSquare, logger, feeCents, randomUUID = crypto.randomUUID, now = Date.now, notifyAdmin = async () => false }) {
    const checkoutRef = (orderId) => db.collection(CHECKOUTS).doc(orderId);
    const recordRef = (orderId) => db.collection('payments').doc(recordIdFor(orderId));

    async function tellAdmin(subject, lines) {
        try {
            await notifyAdmin(subject, lines);
        } catch (error) {
            logger.error(`Admin email "${subject}" failed: ${error.message}`);
        }
    }

    // Deletes a listing's open Square checkout pages created before `before` (except `except`), so
    // an old tab can't take a second payment. Best effort: a payment through one anyway is refunded.
    async function closeOpenCheckouts(saleId, { before = Infinity, except = undefined } = {}) {
        const snap = await db.collection(CHECKOUTS).where('sale_id', '==', saleId).where('closed', '==', false).get();
        for (const doc of snap.docs) {
            const checkout = doc.data();
            if (doc.id === except || !checkout.payment_link_id || !((checkout.created_ms ?? 0) < before)) continue;
            try {
                await getSquare().deletePaymentLink(checkout.payment_link_id);
                await doc.ref.update({ closed: true });
            } catch (error) {
                logger.warn(`Square checkout ${checkout.payment_link_id} for listing ${saleId} not closed: ${error.message}`);
            }
        }
    }

    /**
     * Returns the address of a Square checkout page for one listing fee. Pressing Pay again within
     * an hour (same seller, same return page) gets the same page back; otherwise a new one is made
     * with its own idempotency key and the listing's older open ones are closed. Throws
     * CheckoutLimitError after MAX_CHECKOUTS_PER_DAY new checkouts for the listing in a day.
     * @param {{ saleId: string, userId: string, title?: string, email?: string | null, redirectUrl: string }} input
     */
    async function startCheckout({ saleId, userId, title, email, redirectUrl }) {
        const startedAt = now();
        const existing = (await db.collection(CHECKOUTS).where('sale_id', '==', saleId).get()).docs.map((doc) => doc.data());
        const reusable = existing
            .filter((c) => !c.closed && c.user_id === userId && c.redirect_url === redirectUrl && c.url &&
                startedAt - (c.created_ms ?? 0) < REUSE_CHECKOUT_MS)
            .sort((a, b) => (b.created_ms ?? 0) - (a.created_ms ?? 0))[0];
        if (reusable) return reusable.url;
        if (existing.filter((c) => startedAt - (c.created_ms ?? 0) < DAY_MS).length >= MAX_CHECKOUTS_PER_DAY) {
            throw new CheckoutLimitError();
        }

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
            url: link.url,
            redirect_url: redirectUrl,
            closed: false,
            created_ms: startedAt,
            created_at: FieldValue.serverTimestamp(),
        });
        await closeOpenCheckouts(saleId, { before: startedAt, except: link.order_id });
        return link.url;
    }

    // Starts Square refunds for the given payments (each for its own amount and currency). The
    // idempotency key comes from the payment ID, so retrying never refunds a payment twice.
    async function refundSquarePayments(payments, saleId) {
        const square = getSquare();
        const refunds = [];
        for (const payment of payments) {
            const refund = await square.refundPayment({
                idempotency_key: refundIdempotencyKey(payment.id),
                payment_id: payment.id,
                amount_money: { amount: payment.amount, currency: payment.currency },
                reason: `Garage sale listing ${saleId} not published`,
            });
            refunds.push({
                payment_id: payment.id,
                refund_id: refund?.id ?? null,
                status: refund?.status ?? 'PENDING',
                amount: payment.amount,
                currency: payment.currency,
            });
        }
        return refunds;
    }

    /**
     * Refunds a Square payment record in full and saves what Square said: refunded only once
     * Square has COMPLETED every refund, refund_pending until then, refund_failed (and the admin
     * is emailed) if Square couldn't. Returns { status, refunds }.
     * @param {string} recordId the payments document ID
     * @param {string} saleId
     */
    async function refundRecord(recordId, saleId) {
        const ref = db.collection('payments').doc(recordId);
        const record = (await ref.get()).data();
        if (!record || record.payment_method !== 'square') throw new Error(`Payment ${recordId} is not a Square payment`);
        const payments = Array.isArray(record.square_payments) && record.square_payments.length
            ? record.square_payments
            : [{ id: record.transaction_id, amount: Math.round((record.amount || 0) * 100), currency: record.currency || 'AUD' }];

        const refunds = await refundSquarePayments(payments, saleId);
        const status = refundOutcome(refunds.map((r) => r.status));
        await ref.update({
            status,
            refunds,
            refund_started_at: FieldValue.serverTimestamp(),
            ...(status === 'refunded' ? { refunded_at: FieldValue.serverTimestamp() } : {}),
        });
        if (status === 'refund_failed') {
            await tellAdmin('Square refund failed', [
                `Square couldn't refund the listing fee for listing ${saleId} (payment record ${recordId}).`,
                'Refund it by hand in the Square Dashboard and let the seller know.',
            ]);
        }
        return { status, refunds };
    }

    /**
     * Records a paid Square order for a listing fee, checked with Square at the order level so an
     * order paid in parts (a gift card and a card) counts once it is paid in full. Returns the
     * payment record's status ('completed', or a refund status if the listing couldn't be paid
     * for), or null if it isn't a fully paid listing-fee order yet (nothing changed).
     *
     * Idempotent: the record is keyed by the order. Only an unpaid listing can be paid for. A
     * checkout page left open can be paid after that has changed, and that must not put a live or
     * rejected listing back in the approval queue (where rejecting it would refund a sale that has
     * already run), so those payments are refunded instead, as are orders of the wrong amount.
     * refund_due lets a retry finish a refund that couldn't be started.
     * @param {string} orderId
     */
    async function recordOrder(orderId) {
        if (!isDocId(orderId)) return null;
        const checkout = await checkoutRef(orderId).get();
        if (!checkout.exists) return null; // Not a listing fee (another sale on the Square account).
        const { sale_id: saleId, user_id: userId, payment_link_id: linkId } = checkout.data();
        if (!isDocId(saleId) || !userId) return null;

        const square = getSquare();
        const order = await square.getOrder(orderId);
        const paymentIds = [...new Set((order?.tenders ?? []).map((t) => t.payment_id).filter(isDocId))];
        if (!paymentIds.length) return null;
        const fetched = await Promise.all(paymentIds.map((id) => square.getPayment(id)));
        const ours = fetched.filter((p) => p && p.order_id === orderId);
        if (ours.length !== fetched.length) {
            logger.error(`Square order ${orderId} has payments for another order`);
        }
        // Still being paid (e.g. a payment waiting for approval): wait for the next notification.
        if (ours.some((p) => p.status === 'APPROVED' || p.status === 'PENDING')) return null;
        const paid = ours.filter((p) => p.status === 'COMPLETED').map(money);
        if (!paid.length) return null;

        const total = order.total_money;
        const paidCents = paid.reduce((sum, p) => sum + p.amount, 0);
        const fullyPaid = order.state === 'COMPLETED' || (Number.isFinite(total?.amount) && paidCents >= total.amount);
        if (!fullyPaid) return null;
        const rightAmount = total?.amount === feeCents && total?.currency === 'AUD' && paidCents === feeCents &&
            paid.every((p) => p.currency === 'AUD');
        if (!rightAmount) {
            logger.error(`Square order ${orderId} for listing ${saleId} was ${paidCents} (order total ${total?.amount} ${total?.currency}), not ${feeCents} AUD`);
        }

        const ref = recordRef(orderId);
        const listingRef = db.collection('garageSales').doc(saleId);
        const status = await db.runTransaction(async (tx) => {
            const [existing, listing] = await Promise.all([tx.get(ref), tx.get(listingRef)]);
            if (existing.exists) {
                const data = existing.data();
                // Only a record this code wrote for this order counts as already recorded.
                return data.payment_method === 'square' && data.order_id === orderId ? data.status : 'conflict';
            }
            const payable = rightAmount && listing.exists && listing.data().user_id === userId && isUnpaidListing(listing.data());
            const newStatus = payable ? 'completed' : 'refund_due';
            tx.set(ref, {
                garage_sale_id: saleId,
                user_id: userId,
                user_email: ours.find((p) => p.buyer_email_address)?.buyer_email_address || null,
                amount: paidCents / 100,
                currency: (paid[0].currency || 'AUD').toUpperCase(),
                status: newStatus,
                payment_method: 'square',
                transaction_id: paid[0].id,
                order_id: orderId,
                square_payments: paid,
                checkout_id: linkId ?? null,
                created_at: FieldValue.serverTimestamp(),
            });
            if (payable) {
                tx.update(listingRef, { status: 'pending_approval', payment_status: 'paid' });
            }
            return newStatus;
        });

        if (status === 'conflict') {
            // Something else is stored under this order's record: never treat it as paid. Refund
            // the payments and leave the record alone.
            logger.error(`payments/${recordIdFor(orderId)} isn't this order's Square record; refunding order ${orderId}`);
            const refunds = await refundSquarePayments(paid, saleId);
            logger.warn(`Refunds for order ${orderId}: ${refunds.map((r) => `${r.refund_id} ${r.status}`).join(', ')}`);
            return refundOutcome(refunds.map((r) => r.status));
        }
        if (status === 'refund_due') {
            logger.warn(`Refunding Square order ${orderId}: listing ${saleId} can't be paid for`);
            return (await refundRecord(recordIdFor(orderId), saleId)).status;
        }
        if (status === 'completed') {
            try {
                await closeOpenCheckouts(saleId, { except: orderId });
            } catch (error) {
                logger.warn(`Other checkouts for listing ${saleId} not closed: ${error.message}`);
            }
        }
        return status;
    }

    /**
     * A refund changed at Square: fetch it again and update the payment record it belongs to.
     * Refunds this code didn't start (e.g. by hand in the Square Dashboard) are ignored.
     * Returns the record's new status, or null if nothing changed.
     * @param {string} refundId
     */
    async function updateRefund(refundId) {
        const square = getSquare();
        const refund = await square.getRefund(refundId);
        if (!refund?.id) return null;
        // The refund's own order_id is the return order Square makes for the refund, not the
        // listing fee's order, so find that through the refunded payment.
        if (!isDocId(refund.payment_id)) return null;
        const orderId = (await square.getPayment(refund.payment_id))?.order_id;
        if (!isDocId(orderId)) return null;

        const ref = recordRef(orderId);
        const result = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const record = snap.exists ? snap.data() : null;
            if (!record || record.payment_method !== 'square' || record.order_id !== orderId || !REFUND_STATUSES.includes(record.status)) return null;
            const refunds = Array.isArray(record.refunds) ? record.refunds : [];
            const index = refunds.findIndex((r) => r.refund_id === refund.id);
            if (index === -1 || refunds[index].status === refund.status) return null;

            const updated = refunds.map((r, i) => (i === index ? { ...r, status: refund.status } : r));
            const status = refundOutcome(updated.map((r) => r.status));
            tx.update(ref, {
                refunds: updated,
                status,
                ...(status === 'refunded' ? { refunded_at: FieldValue.serverTimestamp() } : {}),
            });
            return { status, before: record.status, saleId: record.garage_sale_id };
        });
        if (!result) return null;
        if (result.status === 'refund_failed' && result.before !== 'refund_failed') {
            await tellAdmin('Square refund failed', [
                `Square couldn't refund the listing fee for listing ${result.saleId} (payment record ${recordIdFor(orderId)}, refund ${refund.id}: ${refund.status}).`,
                'Refund it by hand in the Square Dashboard and let the seller know.',
            ]);
        }
        return result.status;
    }

    /**
     * When the seller comes back to the Payment page: asks Square about the listing's recent
     * checkouts by this seller and records a paid order. Nothing from the return URL is trusted;
     * only the listing ID is used, to find checkouts this server started. `pending` means nothing
     * paid was found yet (Square may not have finished), so the page can ask again.
     * @param {{ saleId: string, userId: string }} input
     * @returns {Promise<{ success: boolean, pending?: boolean, message?: string }>}
     */
    async function verifyReturn({ saleId, userId }) {
        const snap = await db.collection(CHECKOUTS).where('sale_id', '==', saleId).get();
        const checkouts = snap.docs
            .map((doc) => doc.data())
            .filter((c) => c.user_id === userId)
            .sort((a, b) => (b.created_ms ?? 0) - (a.created_ms ?? 0))
            .slice(0, MAX_CHECKOUTS_CHECKED);

        let refunded = false;
        for (const checkout of checkouts) {
            const status = await recordOrder(checkout.order_id);
            if (status === 'completed') return { success: true };
            if (status) refunded = true;
        }
        if (refunded) {
            return { success: false, message: "This listing can't be paid for any more, so your payment is being refunded." };
        }
        return { success: false, pending: true, message: 'Payment not completed' };
    }

    /**
     * Handles one Square webhook notification whose signature has already been checked. Payment
     * events for a listing fee's order record the order once it is paid in full; refund events
     * update the refund. Everything is fetched from Square again rather than taken from the
     * notification, so a replayed or out-of-date notification can't change anything.
     * @param {any} event the parsed notification body
     * @returns {Promise<string | null>} the payment record's status, or null if ignored
     */
    async function handleWebhookEvent(event) {
        if (PAYMENT_EVENTS.includes(event?.type)) {
            const payment = event.data?.object?.payment;
            if (payment?.status !== 'COMPLETED' || !isDocId(payment.order_id)) return null;
            // Skip payments that aren't listing fees before asking Square about them.
            if (!(await checkoutRef(payment.order_id).get()).exists) return null;
            return recordOrder(payment.order_id);
        }
        if (REFUND_EVENTS.includes(event?.type)) {
            const refund = event.data?.object?.refund;
            if (typeof refund?.id !== 'string' || !/^[A-Za-z0-9_-]{1,192}$/.test(refund.id)) return null;
            return updateRefund(refund.id);
        }
        return null;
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
            logger.error(`Square webhook ${event?.event_id} (${event?.type}) failed: ${error.message}`, { status: error.status });
            return 500;
        }
        return 200;
    }

    return { startCheckout, recordOrder, refundRecord, updateRefund, verifyReturn, handleWebhookEvent, handleWebhookRequest, closeOpenCheckouts };
}

module.exports = { createListingPayments, CheckoutLimitError, refundOutcome, recordIdFor, MAX_CHECKOUTS_PER_DAY, PAYMENT_EVENTS, REFUND_EVENTS };
