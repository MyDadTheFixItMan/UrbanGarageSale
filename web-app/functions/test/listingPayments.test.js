// Listing fees through Square (lib/listingPayments.js), against an in-memory Firestore and a fake
// Square client: starting a checkout (reuse, closing older pages, the daily cap), recording a paid
// order exactly once (webhook, replays, the return page, split payments), refunds and their
// statuses, and the webhook request handling including signatures.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createDb, FieldValue } = require('./fakeFirestore');
const { createListingPayments, CheckoutLimitError, MAX_CHECKOUTS_PER_DAY } = require('../lib/listingPayments');

const FEE = 1000;
const quietLogger = { info() {}, warn() {}, error() {} };

function fakeSquare() {
    const square = {
        locationId: 'LOC1',
        payments: {},
        orders: {},
        refunds: {},
        refundStatus: 'PENDING',
        failRefunds: false,
        calls: { links: [], deleted: [], getPayment: [], getOrder: [], refunds: [], getRefund: [] },
        createPaymentLink: async (body) => {
            square.calls.links.push(body);
            const n = square.calls.links.length;
            return { payment_link: { id: `PL${n}`, url: `https://sandbox.square.link/u/${n}`, order_id: `ORDER${n}` } };
        },
        deletePaymentLink: async (id) => { square.calls.deleted.push(id); return {}; },
        getOrder: async (id) => { square.calls.getOrder.push(id); return square.orders[id] ?? { id }; },
        getPayment: async (id) => { square.calls.getPayment.push(id); return square.payments[id]; },
        getRefund: async (id) => { square.calls.getRefund.push(id); return square.refunds[id]; },
        refundPayment: async (body) => {
            if (square.failRefunds) throw new Error('Square is down');
            square.calls.refunds.push(body);
            const refund = { id: `REFUND${square.calls.refunds.length}`, status: square.refundStatus, payment_id: body.payment_id };
            square.refunds[refund.id] = refund;
            return refund;
        },
    };
    return square;
}

let db;
let square;
let fees;
let uuids;
let clock;
let adminEmails;
beforeEach(() => {
    db = createDb();
    square = fakeSquare();
    uuids = 0;
    clock = Date.parse('2026-12-02T00:00:00Z');
    adminEmails = [];
    fees = createListingPayments({
        db, FieldValue, getSquare: () => square, logger: quietLogger, feeCents: FEE,
        randomUUID: () => `uuid-${++uuids}`,
        now: () => clock,
        notifyAdmin: async (subject, lines) => { adminEmails.push({ subject, lines }); return true; },
    });
});

const WEB = 'https://www.example.test/Payment?id=sale1&paid=1';
const APP = 'https://www.example.test/app-payment-done?status=success';
const seedListing = (id, fields = {}) => db.collection('garageSales').doc(id).set({ user_id: 'alice', title: 'Big sale', status: 'pending_payment', payment_status: 'pending', ...fields });
const listingData = async (id) => (await db.collection('garageSales').doc(id).get()).data();
const recordData = async (orderId) => (await db.collection('payments').doc(`square_${orderId}`).get()).data();
const checkoutData = async (orderId) => (await db.collection('listingCheckouts').doc(orderId).get()).data();
const paymentDocs = () => [...db.docs.keys()].filter((k) => k.startsWith('payments/'));
const start = (redirectUrl = WEB, saleId = 'sale1', userId = 'alice') =>
    fees.startCheckout({ saleId, userId, title: 'Big sale', email: 'alice@example.test', redirectUrl });

const payment = (id, orderId, overrides = {}) => ({
    id, order_id: orderId, status: 'COMPLETED', location_id: 'LOC1',
    amount_money: { amount: FEE, currency: 'AUD' }, buyer_email_address: 'alice@example.test', ...overrides,
});
// Square's state for an order paid with the given payments.
function payOrder(orderId, payments, { state = 'COMPLETED', total = FEE, currency = 'AUD' } = {}) {
    square.orders[orderId] = {
        id: orderId, state, total_money: { amount: total, currency },
        tenders: payments.map((p) => ({ id: p.id, payment_id: p.id })),
    };
    for (const p of payments) square.payments[p.id] = p;
}

// ---------- Starting a checkout ----------

test('startCheckout creates an AUD checkout for the fee and records which listing it is for', async () => {
    await seedListing('sale1');
    assert.equal(await start(), 'https://sandbox.square.link/u/1');

    const [body] = square.calls.links;
    assert.equal(body.idempotency_key, 'uuid-1');
    assert.equal(body.order.location_id, 'LOC1');
    assert.deepEqual(body.order.line_items[0].base_price_money, { amount: FEE, currency: 'AUD' });
    assert.deepEqual(body.order.metadata, { sale_id: 'sale1', user_id: 'alice' });
    assert.equal(body.checkout_options.redirect_url, WEB);

    const checkout = await checkoutData('ORDER1');
    assert.equal(checkout.sale_id, 'sale1');
    assert.equal(checkout.user_id, 'alice');
    assert.equal(checkout.payment_link_id, 'PL1');
    assert.equal(checkout.closed, false);
    assert.equal(checkout.created_ms, clock);
});

test('the iPhone app return page is passed through as the redirect', async () => {
    await seedListing('sale1');
    await start(APP);
    assert.equal(square.calls.links[0].checkout_options.redirect_url, APP);
});

test('pressing Pay again within the hour reuses the open checkout page', async () => {
    await seedListing('sale1');
    await start();
    clock += 59 * 60 * 1000;
    assert.equal(await start(), 'https://sandbox.square.link/u/1');
    assert.equal(square.calls.links.length, 1);
    // A different return page (the app) or another person gets a new one.
    assert.equal(await start(APP), 'https://sandbox.square.link/u/2');
});

test('after an hour a new attempt has its own idempotency key and closes the older checkout page', async () => {
    await seedListing('sale1');
    await start();
    clock += 61 * 60 * 1000;
    await start();
    assert.deepEqual(square.calls.links.map((b) => b.idempotency_key), ['uuid-1', 'uuid-2']);
    assert.deepEqual(square.calls.deleted, ['PL1']);
    assert.equal((await checkoutData('ORDER1')).closed, true);
    assert.equal((await checkoutData('ORDER2')).closed, false);
});

test('a new checkout never closes one created after it (two tabs at once)', async () => {
    await seedListing('sale1');
    // Another attempt that started later has already saved its checkout.
    await db.collection('listingCheckouts').doc('LATER').set({
        sale_id: 'sale1', user_id: 'alice', order_id: 'LATER', payment_link_id: 'PL_LATER', url: 'https://sandbox.square.link/u/later',
        redirect_url: 'https://other.test', closed: false, created_ms: clock + 1000,
    });
    await start();
    assert.deepEqual(square.calls.deleted, []);
    assert.equal((await checkoutData('LATER')).closed, false);
});

test('only open checkouts are closed', async () => {
    await seedListing('sale1');
    await db.collection('listingCheckouts').doc('OLD').set({
        sale_id: 'sale1', user_id: 'alice', order_id: 'OLD', payment_link_id: 'PL_OLD', closed: true, created_ms: clock - 1000,
    });
    await start();
    assert.deepEqual(square.calls.deleted, []);
});

test(`a listing can start at most ${MAX_CHECKOUTS_PER_DAY} checkouts a day`, async () => {
    await seedListing('sale1');
    for (let i = 0; i < MAX_CHECKOUTS_PER_DAY; i++) {
        await start(`${WEB}&try=${i}`); // different return pages, so nothing is reused
    }
    await assert.rejects(start(`${WEB}&try=last`), CheckoutLimitError);
    clock += 24 * 60 * 60 * 1000 + 1;
    assert.match(await start(`${WEB}&try=tomorrow`), /square\.link/);
});

test("startCheckout fails if Square doesn't return a checkout page", async () => {
    square.createPaymentLink = async () => ({ payment_link: { id: 'PL1' } });
    await assert.rejects(start(), /did not return a checkout page/);
});

test('a checkout page that cannot be closed does not stop a new one', async () => {
    await seedListing('sale1');
    await start();
    clock += 2 * 60 * 60 * 1000;
    square.deletePaymentLink = async () => { throw new Error('gone'); };
    assert.equal(await start(), 'https://sandbox.square.link/u/2');
});

// ---------- Recording a paid order ----------

test('a paid order marks the listing paid and records it once, keyed by the order', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'completed');

    const listing = await listingData('sale1');
    assert.equal(listing.status, 'pending_approval');
    assert.equal(listing.payment_status, 'paid');

    assert.deepEqual(paymentDocs(), ['payments/square_ORDER1']);
    const record = await recordData('ORDER1');
    assert.equal(record.garage_sale_id, 'sale1');
    assert.equal(record.user_id, 'alice');
    assert.equal(record.user_email, 'alice@example.test');
    assert.equal(record.amount, 10);
    assert.equal(record.currency, 'AUD');
    assert.equal(record.status, 'completed');
    assert.equal(record.payment_method, 'square');
    assert.equal(record.transaction_id, 'PAY1');
    assert.equal(record.order_id, 'ORDER1');
    assert.equal(record.checkout_id, 'PL1');
    assert.deepEqual(record.square_payments, [{ id: 'PAY1', amount: FEE, currency: 'AUD' }]);
});

test('an order paid with a gift card and a card counts once it is paid in full', async () => {
    await seedListing('sale1');
    await start();
    const gift = payment('GIFT1', 'ORDER1', { amount_money: { amount: 400, currency: 'AUD' } });
    payOrder('ORDER1', [gift], { state: 'OPEN' });
    assert.equal(await fees.recordOrder('ORDER1'), null); // only part paid
    assert.equal((await listingData('sale1')).status, 'pending_payment');

    const card = payment('CARD1', 'ORDER1', { amount_money: { amount: 600, currency: 'AUD' } });
    payOrder('ORDER1', [gift, card], { state: 'OPEN' });
    assert.equal(await fees.recordOrder('ORDER1'), 'completed');
    const record = await recordData('ORDER1');
    assert.equal(record.amount, 10);
    assert.deepEqual(record.square_payments.map((p) => p.id), ['GIFT1', 'CARD1']);
    assert.equal(paymentDocs().length, 1);
});

test('an order still waiting on a payment is not recorded yet', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1', { status: 'APPROVED' })], { state: 'OPEN' });
    assert.equal(await fees.recordOrder('ORDER1'), null);
    payOrder('ORDER1', [payment('PAY1', 'ORDER1', { status: 'FAILED' })], { state: 'OPEN' });
    assert.equal(await fees.recordOrder('ORDER1'), null);
    assert.equal(paymentDocs().length, 0);
});

test('recording the same order again changes nothing', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    await fees.recordOrder('ORDER1');
    // The admin approves it; recording again (webhook retry or the return page) must not undo that.
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.recordOrder('ORDER1'), 'completed');
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(square.calls.refunds.length, 0);
    assert.equal(paymentDocs().length, 1);
});

test("orders that aren't listing fees, or that have no payments, are ignored", async () => {
    await seedListing('sale1');
    await start();
    payOrder('OTHER_ORDER', [payment('PAY1', 'OTHER_ORDER')]); // e.g. a sale on the same Square account
    assert.equal(await fees.recordOrder('OTHER_ORDER'), null);
    assert.equal(await fees.recordOrder('ORDER1'), null); // nothing paid yet
    assert.equal(await fees.recordOrder('../x'), null);
    assert.equal(await fees.recordOrder(undefined), null);
    assert.equal(paymentDocs().length, 0);
});

test('a tender whose payment belongs to another order is not counted', async () => {
    await seedListing('sale1');
    await start();
    square.orders.ORDER1 = { id: 'ORDER1', state: 'COMPLETED', total_money: { amount: FEE, currency: 'AUD' }, tenders: [{ id: 'PAY9', payment_id: 'PAY9' }] };
    square.payments.PAY9 = payment('PAY9', 'SOMEONE_ELSES_ORDER');
    assert.equal(await fees.recordOrder('ORDER1'), null);
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test('a paid order for a listing that is already live is refunded, not put back in the queue', async () => {
    await seedListing('sale1');
    await start();
    await db.collection('garageSales').doc('sale1').update({ status: 'active', payment_status: 'paid' });
    payOrder('ORDER1', [payment('PAY2', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');

    assert.equal((await listingData('sale1')).status, 'active');
    const [refund] = square.calls.refunds;
    assert.equal(refund.payment_id, 'PAY2');
    assert.deepEqual(refund.amount_money, { amount: FEE, currency: 'AUD' });
    assert.ok(refund.idempotency_key.length <= 45);
    const record = await recordData('ORDER1');
    assert.equal(record.status, 'refund_pending');
    assert.deepEqual(record.refunds, [{ payment_id: 'PAY2', refund_id: 'REFUND1', status: 'PENDING', amount: FEE, currency: 'AUD' }]);
    assert.equal(record.refunded_at, undefined);
});

test('a refund Square finishes straight away is marked refunded', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    square.refundStatus = 'COMPLETED';
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'refunded');
    assert.ok((await recordData('ORDER1')).refunded_at);
});

test('a refund Square refuses is marked refund_failed and the admin is emailed', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    square.refundStatus = 'REJECTED';
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_failed');
    assert.equal(adminEmails.length, 1);
    assert.match(adminEmails[0].lines.join(' '), /sale1/);
});

test('a payment for a deleted listing is refunded', async () => {
    await seedListing('sale1');
    await start();
    await db.collection('garageSales').doc('sale1').delete();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.equal(square.calls.refunds.length, 1);
});

test('an order of the wrong amount is refunded payment by payment, in its own currency', async () => {
    await seedListing('sale1');
    await start();
    const gift = payment('GIFT1', 'ORDER1', { amount_money: { amount: 300, currency: 'AUD' } });
    const card = payment('CARD1', 'ORDER1', { amount_money: { amount: 200, currency: 'AUD' } });
    payOrder('ORDER1', [gift, card], { total: 500 });
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.equal((await listingData('sale1')).status, 'pending_payment');
    assert.deepEqual(square.calls.refunds.map((r) => [r.payment_id, r.amount_money]), [
        ['GIFT1', { amount: 300, currency: 'AUD' }],
        ['CARD1', { amount: 200, currency: 'AUD' }],
    ]);
    assert.notEqual(square.calls.refunds[0].idempotency_key, square.calls.refunds[1].idempotency_key);
});

test('an order in another currency is refunded in that currency', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1', { amount_money: { amount: FEE, currency: 'NZD' } })], { currency: 'NZD' });
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.deepEqual(square.calls.refunds[0].amount_money, { amount: FEE, currency: 'NZD' });
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test('a refund that fails to start is finished when the order is recorded again, with the same key', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    square.failRefunds = true;
    await assert.rejects(fees.recordOrder('ORDER1'), /Square is down/);
    assert.equal((await recordData('ORDER1')).status, 'refund_due');

    square.failRefunds = false;
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.equal(square.calls.refunds.length, 1);
});

test('a record that is not this order\'s Square record is never treated as paid', async () => {
    await seedListing('sale1');
    await start();
    // Something else already sits at the order's record ID.
    await db.collection('payments').doc('square_ORDER1').set({ payment_method: 'free_period', status: 'completed', garage_sale_id: 'sale1', user_id: 'alice', amount: 0 });
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.recordOrder('ORDER1'), 'refund_pending');
    assert.equal((await listingData('sale1')).status, 'pending_payment');
    assert.equal(square.calls.refunds[0].payment_id, 'PAY1');
    assert.equal((await recordData('ORDER1')).payment_method, 'free_period'); // left alone
});

test('paying closes the listing’s other open checkout pages', async () => {
    await seedListing('sale1');
    await start(); // ORDER1
    await start(APP); // ORDER2, made at the same moment, so ORDER1 stays open
    assert.deepEqual(square.calls.deleted, []);
    payOrder('ORDER2', [payment('PAY2', 'ORDER2')]);
    await fees.recordOrder('ORDER2');
    assert.deepEqual(square.calls.deleted, ['PL1']);
});

// ---------- Refunds (admin rejection) ----------

test('refundRecord refunds every payment of the order and saves Square\'s status', async () => {
    await db.collection('payments').doc('square_ORDER1').set({
        status: 'completed', payment_method: 'square', order_id: 'ORDER1', transaction_id: 'GIFT1', amount: 10, currency: 'AUD',
        square_payments: [{ id: 'GIFT1', amount: 400, currency: 'AUD' }, { id: 'CARD1', amount: 600, currency: 'AUD' }],
    });
    const result = await fees.refundRecord('square_ORDER1', 'sale1');
    assert.equal(result.status, 'refund_pending');
    assert.deepEqual(square.calls.refunds.map((r) => [r.payment_id, r.amount_money.amount]), [['GIFT1', 400], ['CARD1', 600]]);
    assert.match(square.calls.refunds[0].reason, /sale1/);
    assert.equal((await recordData('ORDER1')).status, 'refund_pending');
});

test('refundRecord refuses anything that is not a Square record', async () => {
    await db.collection('payments').doc('p1').set({ status: 'completed', payment_method: 'stripe', transaction_id: 'pi_1', amount: 10 });
    await assert.rejects(fees.refundRecord('p1', 'sale1'), /not a Square payment/);
    assert.equal(square.calls.refunds.length, 0);
});

// ---------- Refund updates ----------

async function pendingRefund() {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    await fees.recordOrder('ORDER1');
}

test('a completed refund marks the record refunded, once', async () => {
    await pendingRefund();
    // Square gives a refund the ID of a new return order, not the listing fee's order.
    square.refunds.REFUND1 = { id: 'REFUND1', status: 'COMPLETED', payment_id: 'PAY1', order_id: 'RETURN_ORDER1' };
    assert.equal(await fees.updateRefund('REFUND1'), 'refunded');
    const record = await recordData('ORDER1');
    assert.equal(record.status, 'refunded');
    assert.equal(record.refunds[0].status, 'COMPLETED');
    assert.ok(record.refunded_at);
    assert.equal(await fees.updateRefund('REFUND1'), null); // replay: nothing changes
});

test('a failed refund marks the record refund_failed and emails the admin once', async () => {
    await pendingRefund();
    square.refunds.REFUND1 = { id: 'REFUND1', status: 'FAILED', payment_id: 'PAY1' }; // no order_id: found through the payment
    assert.equal(await fees.updateRefund('REFUND1'), 'refund_failed');
    assert.equal((await recordData('ORDER1')).status, 'refund_failed');
    assert.equal(adminEmails.length, 1);
    assert.equal(adminEmails[0].subject, 'Square refund failed');
    assert.equal(await fees.updateRefund('REFUND1'), null);
    assert.equal(adminEmails.length, 1);
});

test('a refund still pending changes nothing', async () => {
    await pendingRefund();
    assert.equal(await fees.updateRefund('REFUND1'), null);
    assert.equal((await recordData('ORDER1')).status, 'refund_pending');
});

test('refunds this code did not start are ignored', async () => {
    await pendingRefund();
    square.refunds.BY_HAND = { id: 'BY_HAND', status: 'COMPLETED', payment_id: 'PAY1', order_id: 'ORDER1' };
    assert.equal(await fees.updateRefund('BY_HAND'), null);
    square.refunds.OTHER = { id: 'OTHER', status: 'COMPLETED', order_id: 'NOT_OURS' };
    assert.equal(await fees.updateRefund('OTHER'), null);
    assert.equal(await fees.updateRefund('MISSING'), null);
    assert.equal((await recordData('ORDER1')).status, 'refund_pending');
});

// ---------- Coming back to the Payment page ----------

test('verifyReturn finds the paid order and records it', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: true });
    assert.equal((await listingData('sale1')).payment_status, 'paid');
    // Coming back again (a refresh) is fine.
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: true });
    assert.equal(square.calls.refunds.length, 0);
});

test('verifyReturn says to ask again when nothing is paid yet', async () => {
    await seedListing('sale1');
    await start();
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: false, pending: true, message: 'Payment not completed' });
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test("verifyReturn only looks at the seller's own checkouts", async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal((await fees.verifyReturn({ saleId: 'sale1', userId: 'mallory' })).success, false);
    assert.deepEqual(square.calls.getOrder, []);
});

test('verifyReturn tells the seller when a late payment is being refunded', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    const result = await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' });
    assert.equal(result.success, false);
    assert.equal(result.pending, undefined);
    assert.match(result.message, /being refunded/);
});

// ---------- Webhook notifications (signature already checked) ----------

const event = (object, type = 'payment.updated', eventId = 'evt-1') => ({
    merchant_id: 'M1', type, event_id: eventId, created_at: '2026-12-01T00:00:00Z',
    data: { type: type.split('.')[0], id: object.id, object: { [type.split('.')[0]]: object } },
});

test('a payment notification for a paid listing-fee order marks the listing paid', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.handleWebhookEvent(event(payment('PAY1', 'ORDER1'))), 'completed');
    assert.deepEqual(square.calls.getOrder, ['ORDER1']); // checked with Square, not the notification
    assert.equal((await listingData('sale1')).payment_status, 'paid');
});

test('a replayed notification changes nothing', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    const notification = event(payment('PAY1', 'ORDER1'));
    await fees.handleWebhookEvent(notification);
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.handleWebhookEvent(notification), 'completed');
    assert.equal(await fees.handleWebhookEvent(event(payment('PAY1', 'ORDER1'), 'payment.created', 'evt-2')), 'completed');
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(square.calls.refunds.length, 0);
    assert.equal(paymentDocs().length, 1);
});

test('the notification is not trusted over what Square says now', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1', { status: 'FAILED' })], { state: 'OPEN' });
    assert.equal(await fees.handleWebhookEvent(event(payment('PAY1', 'ORDER1'))), null);
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test('a refund.updated notification updates the refund', async () => {
    await pendingRefund();
    square.refunds.REFUND1 = { id: 'REFUND1', status: 'COMPLETED', payment_id: 'PAY1', order_id: 'ORDER1' };
    // The notification says FAILED, but Square now says COMPLETED: Square wins.
    assert.equal(await fees.handleWebhookEvent(event({ id: 'REFUND1', status: 'FAILED' }, 'refund.updated')), 'refunded');
    assert.deepEqual(square.calls.getRefund, ['REFUND1']);
});

test('unrelated notifications are ignored without asking Square', async () => {
    await seedListing('sale1');
    await start();
    for (const notification of [
        event(payment('PAY1', 'ORDER1'), 'order.updated'),
        event(payment('PAY1', 'ORDER1', { status: 'APPROVED' })),
        event(payment('PAY1', 'NOT_A_LISTING_ORDER')),
        event({ id: '../x' }, 'refund.updated'),
        { type: 'payment.updated' },
        { type: 'refund.updated' },
        {},
        null,
    ]) {
        assert.equal(await fees.handleWebhookEvent(notification), null);
    }
    assert.deepEqual(square.calls.getPayment, []);
    assert.deepEqual(square.calls.getOrder, []);
    assert.deepEqual(square.calls.getRefund, []);
});

// ---------- Webhook requests (signature check included) ----------

const KEY = 'test-signature-key';
const HOOK_URL = 'https://australia-southeast1-example.cloudfunctions.net/squareWebhook';
const sign = (body, key = KEY, url = HOOK_URL) => crypto.createHmac('sha256', key).update(url + body).digest('base64');
const request = (body, overrides = {}) => ({
    method: 'POST', rawBody: Buffer.from(body), signature: sign(body), signatureKey: KEY, notificationUrl: HOOK_URL, ...overrides,
});

test('a signed webhook request for a paid fee is recorded (200)', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    assert.equal(await fees.handleWebhookRequest(request(JSON.stringify(event(payment('PAY1', 'ORDER1'))))), 200);
    assert.equal((await listingData('sale1')).payment_status, 'paid');
});

test('a webhook request with a missing or wrong signature is refused (403) and changes nothing', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    const body = JSON.stringify(event(payment('PAY1', 'ORDER1')));
    for (const overrides of [
        { signature: undefined },
        { signature: '' },
        { signature: sign(body, 'wrong-key') },
        { signature: sign(body, KEY, 'https://attacker.example/hook') },
        { signature: sign(`${body} `) },
        { rawBody: Buffer.from(body.replace('PAY1', 'PAY2')) }, // body changed after signing
    ]) {
        assert.equal(await fees.handleWebhookRequest(request(body, overrides)), 403);
    }
    assert.equal((await listingData('sale1')).status, 'pending_payment');
    assert.deepEqual(square.calls.getOrder, []);
});

test('a replayed signed webhook request is accepted but records the order once', async () => {
    await seedListing('sale1');
    await start();
    payOrder('ORDER1', [payment('PAY1', 'ORDER1')]);
    const body = JSON.stringify(event(payment('PAY1', 'ORDER1')));
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(paymentDocs().length, 1);
});

test('webhook requests: not configured 503, wrong method 405, bad JSON 400, unrelated 200, failure 500', async () => {
    const body = JSON.stringify({ type: 'customer.created', data: {} });
    assert.equal(await fees.handleWebhookRequest(request(body, { signatureKey: undefined })), 503);
    assert.equal(await fees.handleWebhookRequest(request(body, { signatureKey: 'not-configured' })), 503);
    assert.equal(await fees.handleWebhookRequest(request(body, { notificationUrl: null })), 503);
    assert.equal(await fees.handleWebhookRequest(request(body, { method: 'GET' })), 405);
    assert.equal(await fees.handleWebhookRequest(request('not json', { signature: sign('not json') })), 400);
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);

    await seedListing('sale1');
    await start();
    square.getOrder = async () => { throw new Error('Square is down'); };
    assert.equal(await fees.handleWebhookRequest(request(JSON.stringify(event(payment('PAY1', 'ORDER1'))))), 500);
});
