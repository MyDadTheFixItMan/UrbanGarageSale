// Listing fees through Square (lib/listingPayments.js), against an in-memory Firestore and a fake
// Square client: starting a checkout, recording a payment exactly once (webhook, replays and the
// return page), refunding payments that can't be accepted, and the return-page check.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createDb, FieldValue } = require('./fakeFirestore');
const { createListingPayments } = require('../lib/listingPayments');

const FEE = 1000;
const quietLogger = { info() {}, warn() {}, error() {} };

function fakeSquare() {
    const square = {
        locationId: 'LOC1',
        payments: {},
        orders: {},
        failRefunds: false,
        calls: { links: [], deleted: [], getPayment: [], getOrder: [], refunds: [] },
        createPaymentLink: async (body) => {
            square.calls.links.push(body);
            const n = square.calls.links.length;
            return { payment_link: { id: `PL${n}`, url: `https://sandbox.square.link/u/${n}`, order_id: `ORDER${n}` } };
        },
        deletePaymentLink: async (id) => { square.calls.deleted.push(id); return {}; },
        getOrder: async (id) => { square.calls.getOrder.push(id); return square.orders[id] ?? { id }; },
        getPayment: async (id) => { square.calls.getPayment.push(id); return square.payments[id]; },
        refundPayment: async (body) => {
            if (square.failRefunds) throw new Error('Square is down');
            square.calls.refunds.push(body);
            return { id: `REFUND${square.calls.refunds.length}`, status: 'PENDING' };
        },
    };
    return square;
}

let db;
let square;
let fees;
let uuids;
beforeEach(() => {
    db = createDb();
    square = fakeSquare();
    uuids = 0;
    fees = createListingPayments({
        db, FieldValue, getSquare: () => square, logger: quietLogger, feeCents: FEE, randomUUID: () => `uuid-${++uuids}`,
    });
});

const seedListing = (id, fields = {}) => db.collection('garageSales').doc(id).set({ user_id: 'alice', title: 'Big sale', status: 'pending_payment', payment_status: 'pending', ...fields });
const listingData = async (id) => (await db.collection('garageSales').doc(id).get()).data();
const paymentData = async (id) => (await db.collection('payments').doc(id).get()).data();
const completed = (id, orderId, overrides = {}) => ({
    id, order_id: orderId, status: 'COMPLETED', location_id: 'LOC1',
    amount_money: { amount: FEE, currency: 'AUD' }, buyer_email_address: 'alice@example.test', ...overrides,
});
const start = (saleId = 'sale1', redirectUrl = 'https://www.example.test/Payment?id=sale1&paid=1') =>
    fees.startCheckout({ saleId, userId: 'alice', title: 'Big sale', email: 'alice@example.test', redirectUrl });

// ---------- Starting a checkout ----------

test('startCheckout creates an AUD checkout for the fee and records which listing it is for', async () => {
    await seedListing('sale1');
    const url = await start();
    assert.equal(url, 'https://sandbox.square.link/u/1');

    const [body] = square.calls.links;
    assert.equal(body.idempotency_key, 'uuid-1');
    assert.equal(body.order.location_id, 'LOC1');
    assert.deepEqual(body.order.line_items[0].base_price_money, { amount: FEE, currency: 'AUD' });
    assert.deepEqual(body.order.metadata, { sale_id: 'sale1', user_id: 'alice' });
    assert.equal(body.checkout_options.redirect_url, 'https://www.example.test/Payment?id=sale1&paid=1');

    const checkout = (await db.collection('listingCheckouts').doc('ORDER1').get()).data();
    assert.equal(checkout.sale_id, 'sale1');
    assert.equal(checkout.user_id, 'alice');
    assert.equal(checkout.payment_link_id, 'PL1');
});

test('the iPhone app return page is passed through as the redirect', async () => {
    await seedListing('sale1');
    await start('sale1', 'https://www.example.test/app-payment-done?status=success');
    assert.equal(square.calls.links[0].checkout_options.redirect_url, 'https://www.example.test/app-payment-done?status=success');
});

test('each attempt has its own idempotency key and closes the earlier checkout page', async () => {
    await seedListing('sale1');
    await start();
    await start();
    assert.deepEqual(square.calls.links.map((b) => b.idempotency_key), ['uuid-1', 'uuid-2']);
    assert.deepEqual(square.calls.deleted, ['PL1']);
    assert.equal((await db.collection('listingCheckouts').doc('ORDER1').get()).data().closed, true);
    assert.equal((await db.collection('listingCheckouts').doc('ORDER2').get()).data().closed, undefined);
});

test("startCheckout fails if Square doesn't return a checkout page", async () => {
    square.createPaymentLink = async () => ({ payment_link: { id: 'PL1' } });
    await assert.rejects(start(), /did not return a checkout page/);
});

test('a checkout page that cannot be closed does not stop a new one', async () => {
    await seedListing('sale1');
    await start();
    square.deletePaymentLink = async () => { throw new Error('gone'); };
    assert.equal(await start(), 'https://sandbox.square.link/u/2');
});

// ---------- Recording a payment ----------

test('a completed payment marks the listing paid and records the payment', async () => {
    await seedListing('sale1');
    await start();
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1')), 'completed');

    const listing = await listingData('sale1');
    assert.equal(listing.status, 'pending_approval');
    assert.equal(listing.payment_status, 'paid');

    const payment = await paymentData('PAY1');
    assert.equal(payment.garage_sale_id, 'sale1');
    assert.equal(payment.user_id, 'alice');
    assert.equal(payment.user_email, 'alice@example.test');
    assert.equal(payment.amount, 10);
    assert.equal(payment.currency, 'AUD');
    assert.equal(payment.status, 'completed');
    assert.equal(payment.payment_method, 'square');
    assert.equal(payment.transaction_id, 'PAY1');
    assert.equal(payment.order_id, 'ORDER1');
    assert.equal(payment.checkout_id, 'PL1');
});

test('recording the same payment again changes nothing', async () => {
    await seedListing('sale1');
    await start();
    await fees.recordPayment(completed('PAY1', 'ORDER1'));
    // The admin approves it; a second record (webhook retry or the return page) must not undo that.
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1')), 'completed');
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(square.calls.refunds.length, 0);
    assert.equal([...db.docs.keys()].filter((k) => k.startsWith('payments/')).length, 1);
});

test("payments that aren't completed listing fees are ignored", async () => {
    await seedListing('sale1');
    await start();
    for (const payment of [
        completed('PAY1', 'ORDER1', { status: 'APPROVED' }),
        completed('PAY1', 'ORDER1', { status: 'FAILED' }),
        completed('PAY1', 'OTHER_ORDER'), // e.g. a sale on the same Square account
        completed('PAY1', undefined),
        completed('../x', 'ORDER1'),
        null,
    ]) {
        assert.equal(await fees.recordPayment(payment), null);
    }
    assert.equal((await listingData('sale1')).status, 'pending_payment');
    assert.equal(await paymentData('PAY1'), undefined);
});

test('a payment for a listing that is already live is refunded, not put back in the queue', async () => {
    await seedListing('sale1');
    await start();
    await db.collection('garageSales').doc('sale1').update({ status: 'active', payment_status: 'paid' });
    assert.equal(await fees.recordPayment(completed('PAY2', 'ORDER1')), 'refunded');

    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(square.calls.refunds.length, 1);
    const [refund] = square.calls.refunds;
    assert.equal(refund.payment_id, 'PAY2');
    assert.deepEqual(refund.amount_money, { amount: FEE, currency: 'AUD' });
    assert.ok(refund.idempotency_key.length <= 45);
    const payment = await paymentData('PAY2');
    assert.equal(payment.status, 'refunded');
    assert.equal(payment.refund_id, 'REFUND1');
    assert.equal(payment.refund_status, 'PENDING');
});

test('a payment for a deleted listing is refunded', async () => {
    await seedListing('sale1');
    await start();
    await db.collection('garageSales').doc('sale1').delete();
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1')), 'refunded');
    assert.equal(square.calls.refunds.length, 1);
});

test('a payment of the wrong amount is refunded and does not pay for the listing', async () => {
    await seedListing('sale1');
    await start();
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1', { amount_money: { amount: 100, currency: 'AUD' } })), 'refunded');
    assert.equal((await listingData('sale1')).status, 'pending_payment');
    assert.deepEqual(square.calls.refunds[0].amount_money, { amount: 100, currency: 'AUD' });
});

test('a refund that fails is finished when the payment is recorded again, with the same key', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    square.failRefunds = true;
    await assert.rejects(fees.recordPayment(completed('PAY1', 'ORDER1')), /Square is down/);
    assert.equal((await paymentData('PAY1')).status, 'refund_due');

    square.failRefunds = false;
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1')), 'refunded');
    assert.equal((await paymentData('PAY1')).status, 'refunded');
    assert.equal(await fees.recordPayment(completed('PAY1', 'ORDER1')), 'refunded');
    assert.equal(square.calls.refunds.length, 1);
});

test('paying closes the listing’s other checkout pages', async () => {
    await seedListing('sale1');
    await start();
    await db.collection('listingCheckouts').doc('ORDER1').update({ closed: false });
    square.calls.deleted = [];
    await start(); // closes PL1
    await db.collection('listingCheckouts').doc('ORDER1').update({ closed: false }); // pretend it failed
    square.calls.deleted = [];
    await fees.recordPayment(completed('PAY2', 'ORDER2'));
    assert.deepEqual(square.calls.deleted, ['PL1']);
});

// ---------- Refunds (admin rejection) ----------

test('refundPayment refunds the whole fee in AUD and marks the record refunded', async () => {
    await db.collection('payments').doc('PAY1').set({ status: 'completed', payment_method: 'square', transaction_id: 'PAY1', amount: 10 });
    const refund = await fees.refundPayment('PAY1', 'PAY1', 1000, 'sale1');
    assert.equal(refund.id, 'REFUND1');
    assert.equal(square.calls.refunds[0].payment_id, 'PAY1');
    assert.deepEqual(square.calls.refunds[0].amount_money, { amount: 1000, currency: 'AUD' });
    assert.match(square.calls.refunds[0].reason, /sale1/);
    assert.equal((await paymentData('PAY1')).status, 'refunded');
});

// ---------- Coming back to the Payment page ----------

test('verifyReturn finds the payment through the order and records it', async () => {
    await seedListing('sale1');
    await start();
    square.orders.ORDER1 = { id: 'ORDER1', tenders: [{ id: 'PAY1', payment_id: 'PAY1' }] };
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: true });
    assert.equal((await listingData('sale1')).payment_status, 'paid');
    // Coming back again (a refresh) is fine.
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: true });
    assert.equal(square.calls.refunds.length, 0);
});

test('verifyReturn says so when nothing has been paid yet', async () => {
    await seedListing('sale1');
    await start();
    square.orders.ORDER1 = { id: 'ORDER1' };
    assert.deepEqual(await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' }), { success: false, message: 'Payment not completed' });
    square.orders.ORDER1 = { id: 'ORDER1', tenders: [{ id: 'PAY1', payment_id: 'PAY1' }] };
    square.payments.PAY1 = completed('PAY1', 'ORDER1', { status: 'FAILED' });
    assert.equal((await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' })).success, false);
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test("verifyReturn only looks at the seller's own checkouts", async () => {
    await seedListing('sale1');
    await start();
    square.orders.ORDER1 = { id: 'ORDER1', tenders: [{ id: 'PAY1', payment_id: 'PAY1' }] };
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    assert.equal((await fees.verifyReturn({ saleId: 'sale1', userId: 'mallory' })).success, false);
    assert.deepEqual(square.calls.getOrder, []);
});

test("verifyReturn ignores a tender whose payment belongs to a different order", async () => {
    await seedListing('sale1');
    await start();
    square.orders.ORDER1 = { id: 'ORDER1', tenders: [{ id: 'PAY9', payment_id: 'PAY9' }] };
    square.payments.PAY9 = completed('PAY9', 'SOMEONE_ELSES_ORDER');
    assert.equal((await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' })).success, false);
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test('verifyReturn tells the seller when a late payment was refunded', async () => {
    await seedListing('sale1', { status: 'rejected' });
    await start();
    square.orders.ORDER1 = { id: 'ORDER1', tenders: [{ id: 'PAY1', payment_id: 'PAY1' }] };
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    const result = await fees.verifyReturn({ saleId: 'sale1', userId: 'alice' });
    assert.equal(result.success, false);
    assert.match(result.message, /refunded/);
});

// ---------- Webhook notifications (signature already checked) ----------

const event = (payment, type = 'payment.updated', eventId = 'evt-1') => ({
    merchant_id: 'M1', type, event_id: eventId, created_at: '2026-12-01T00:00:00Z',
    data: { type: 'payment', id: payment.id, object: { payment } },
});

test('a payment.updated notification for a completed listing fee marks the listing paid', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    assert.equal(await fees.handleWebhookEvent(event(completed('PAY1', 'ORDER1'))), 'completed');
    assert.deepEqual(square.calls.getPayment, ['PAY1']); // fetched fresh from Square
    assert.equal((await listingData('sale1')).payment_status, 'paid');
});

test('a replayed notification changes nothing', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    const notification = event(completed('PAY1', 'ORDER1'));
    await fees.handleWebhookEvent(notification);
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.handleWebhookEvent(notification), 'completed');
    assert.equal(await fees.handleWebhookEvent(event(completed('PAY1', 'ORDER1'), 'payment.created', 'evt-2')), 'completed');
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal(square.calls.refunds.length, 0);
    assert.equal([...db.docs.keys()].filter((k) => k.startsWith('payments/')).length, 1);
});

test('the notification is not trusted over what Square says now', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1', { status: 'FAILED' });
    assert.equal(await fees.handleWebhookEvent(event(completed('PAY1', 'ORDER1'))), null);
    assert.equal((await listingData('sale1')).status, 'pending_payment');
});

test('unrelated notifications are ignored without asking Square', async () => {
    await seedListing('sale1');
    await start();
    for (const notification of [
        event(completed('PAY1', 'ORDER1'), 'refund.updated'),
        event(completed('PAY1', 'ORDER1'), 'order.updated'),
        event(completed('PAY1', 'ORDER1', { status: 'APPROVED' })),
        event(completed('PAY1', 'NOT_A_LISTING_ORDER')),
        { type: 'payment.updated' },
        {},
        null,
    ]) {
        assert.equal(await fees.handleWebhookEvent(notification), null);
    }
    assert.deepEqual(square.calls.getPayment, []);
});

// ---------- Webhook requests (signature check included) ----------

const crypto = require('node:crypto');
const KEY = 'test-signature-key';
const HOOK_URL = 'https://australia-southeast1-example.cloudfunctions.net/squareWebhook';
const sign = (body, key = KEY, url = HOOK_URL) => crypto.createHmac('sha256', key).update(url + body).digest('base64');
const request = (body, overrides = {}) => ({
    method: 'POST', rawBody: Buffer.from(body), signature: sign(body), signatureKey: KEY, notificationUrl: HOOK_URL, ...overrides,
});

test('a signed webhook request for a completed fee is recorded (200)', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    const body = JSON.stringify(event(completed('PAY1', 'ORDER1')));
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);
    assert.equal((await listingData('sale1')).payment_status, 'paid');
});

test('a webhook request with a missing or wrong signature is refused (403) and changes nothing', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    const body = JSON.stringify(event(completed('PAY1', 'ORDER1')));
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
    assert.deepEqual(square.calls.getPayment, []);
});

test('a replayed signed webhook request is accepted but records the payment once', async () => {
    await seedListing('sale1');
    await start();
    square.payments.PAY1 = completed('PAY1', 'ORDER1');
    const body = JSON.stringify(event(completed('PAY1', 'ORDER1')));
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);
    await db.collection('garageSales').doc('sale1').update({ status: 'active' });
    assert.equal(await fees.handleWebhookRequest(request(body)), 200);
    assert.equal((await listingData('sale1')).status, 'active');
    assert.equal([...db.docs.keys()].filter((k) => k.startsWith('payments/')).length, 1);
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
    square.getPayment = async () => { throw new Error('Square is down'); };
    const paid = JSON.stringify(event(completed('PAY1', 'ORDER1')));
    assert.equal(await fees.handleWebhookRequest(request(paid)), 500);
});
