// The Square client (lib/square.js) against a fake fetch: the right endpoints, headers and
// request bodies, Square's errors, and webhook signature checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
    SQUARE_VERSION, SquareError, squareConfig, environmentProblem, createSquareClient, paymentLinkRequest, verifyWebhookSignature, refundIdempotencyKey,
} = require('../lib/square');

const CONFIG = { baseUrl: 'https://connect.squareupsandbox.com', accessToken: 'test-token', locationId: 'LOC1' };

function fakeFetch(responses) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
        const next = responses.shift() ?? { status: 200, body: {} };
        return { ok: next.status < 400, status: next.status, json: async () => next.body };
    };
    fn.calls = calls;
    return fn;
}

test('squareConfig picks the sandbox or production address and needs every setting', () => {
    const env = { SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L', SQUARE_ENVIRONMENT: 'sandbox' };
    assert.equal(squareConfig(env).baseUrl, 'https://connect.squareupsandbox.com');
    assert.equal(squareConfig({ ...env, SQUARE_ENVIRONMENT: 'production' }).baseUrl, 'https://connect.squareup.com');
    // Nothing falls back to production (real money) when the environment is missing or misspelt.
    assert.equal(squareConfig({ ...env, SQUARE_ENVIRONMENT: undefined }), null);
    assert.equal(squareConfig({ ...env, SQUARE_ENVIRONMENT: 'Production' }), null);
    assert.equal(squareConfig({ ...env, SQUARE_ACCESS_TOKEN: '' }), null);
    assert.equal(squareConfig({ ...env, SQUARE_ACCESS_TOKEN: 'not-configured' }), null);
    assert.equal(squareConfig({ ...env, SQUARE_LOCATION_ID: undefined }), null);
});

test("squareConfig doesn't accept inherited object keys as an environment", () => {
    const env = { SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L' };
    for (const environment of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
        assert.equal(squareConfig({ ...env, SQUARE_ENVIRONMENT: environment }), null, environment);
    }
});

test('environmentProblem: the live project must use production, every other project the sandbox', () => {
    assert.equal(environmentProblem({ environment: 'production' }, 'urbangaragesale'), null);
    assert.equal(environmentProblem({ environment: 'sandbox' }, 'urbangaragesale-staging'), null);
    assert.equal(environmentProblem({ environment: 'sandbox' }, 'demo-urbangaragesale'), null);
    assert.match(environmentProblem({ environment: 'sandbox' }, 'urbangaragesale'), /must use "production"/);
    assert.match(environmentProblem({ environment: 'production' }, 'urbangaragesale-staging'), /must use "sandbox"/);
    assert.match(environmentProblem({ environment: 'production' }, undefined), /must use "sandbox"/);
});

test('requests go to the right endpoints with the token and Square-Version', async () => {
    const fetch = fakeFetch([
        { status: 200, body: { payment_link: { id: 'PL1', url: 'https://sandbox.square.link/u/x', order_id: 'O1' } } },
        { status: 200, body: { order: { id: 'O1' } } },
        { status: 200, body: { payment: { id: 'P1' } } },
        { status: 200, body: { refund: { id: 'R1', status: 'PENDING' } } },
        { status: 200, body: {} },
        { status: 200, body: { refund: { id: 'R1', status: 'COMPLETED' } } },
    ]);
    const square = createSquareClient(CONFIG, fetch);
    assert.equal((await square.createPaymentLink({ a: 1 })).payment_link.id, 'PL1');
    assert.deepEqual(await square.getOrder('O1'), { id: 'O1' });
    assert.deepEqual(await square.getPayment('P1'), { id: 'P1' });
    assert.deepEqual(await square.refundPayment({ payment_id: 'P1' }), { id: 'R1', status: 'PENDING' });
    await square.deletePaymentLink('PL1');
    assert.deepEqual(await square.getRefund('R1'), { id: 'R1', status: 'COMPLETED' });

    assert.deepEqual(fetch.calls.map((c) => `${c.init.method} ${c.url}`), [
        'POST https://connect.squareupsandbox.com/v2/online-checkout/payment-links',
        'GET https://connect.squareupsandbox.com/v2/orders/O1',
        'GET https://connect.squareupsandbox.com/v2/payments/P1',
        'POST https://connect.squareupsandbox.com/v2/refunds',
        'DELETE https://connect.squareupsandbox.com/v2/online-checkout/payment-links/PL1',
        'GET https://connect.squareupsandbox.com/v2/refunds/R1',
    ]);
    for (const { init } of fetch.calls) {
        assert.equal(init.headers.Authorization, 'Bearer test-token');
        assert.equal(init.headers['Square-Version'], SQUARE_VERSION);
    }
    assert.deepEqual(fetch.calls[0].body, { a: 1 });
    assert.equal(fetch.calls[1].init.body, undefined);
});

test('IDs are escaped in the path', async () => {
    const fetch = fakeFetch([{ status: 200, body: { payment: {} } }]);
    await createSquareClient(CONFIG, fetch).getPayment('../locations');
    assert.equal(fetch.calls[0].url, 'https://connect.squareupsandbox.com/v2/payments/..%2Flocations');
});

test("Square's errors become a SquareError with the status and codes", async () => {
    const fetch = fakeFetch([{ status: 400, body: { errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'INVALID_VALUE', detail: 'bad' }] } }]);
    await assert.rejects(createSquareClient(CONFIG, fetch).getOrder('O1'), (error) => {
        assert.ok(error instanceof SquareError);
        assert.equal(error.status, 400);
        assert.match(error.message, /400: INVALID_VALUE/);
        assert.equal(error.errors[0].code, 'INVALID_VALUE');
        return true;
    });
    const failing = async () => { throw new Error('network down'); };
    await assert.rejects(createSquareClient(CONFIG, failing).getOrder('O1'), /network down/);
});

test('paymentLinkRequest charges the fee in AUD for an order tied to the listing and seller', () => {
    const body = paymentLinkRequest({
        saleId: 'sale1', userId: 'alice', title: 'x'.repeat(200), email: 'alice@example.test',
        redirectUrl: 'https://www.example.test/Payment?id=sale1&paid=1', locationId: 'LOC1', amountCents: 1000, idempotencyKey: 'key-1',
    });
    assert.equal(body.idempotency_key, 'key-1');
    assert.equal(body.quick_pay, undefined);
    assert.equal(body.order.location_id, 'LOC1');
    assert.equal(body.order.reference_id, 'sale1');
    assert.deepEqual(body.order.metadata, { sale_id: 'sale1', user_id: 'alice' });
    assert.equal(body.order.line_items.length, 1);
    assert.equal(body.order.line_items[0].quantity, '1');
    assert.deepEqual(body.order.line_items[0].base_price_money, { amount: 1000, currency: 'AUD' });
    assert.ok(body.order.line_items[0].name.length <= 'Garage sale listing: '.length + 80);
    assert.equal(body.checkout_options.redirect_url, 'https://www.example.test/Payment?id=sale1&paid=1');
    assert.deepEqual(body.pre_populated_data, { buyer_email: 'alice@example.test' });
});

test('paymentLinkRequest leaves out the email when there is none', () => {
    const body = paymentLinkRequest({ saleId: 's', userId: 'u', redirectUrl: 'https://x.test', locationId: 'L', amountCents: 1000, idempotencyKey: 'k' });
    assert.equal(body.pre_populated_data, undefined);
    assert.match(body.order.line_items[0].name, /Untitled/);
});

// Square's own example (developer.squareup.com/docs/webhooks/step3validate): signature key
// asdf1234, notification URL https://example.com/webhook, body {"hello":"world"}.
const SQUARE_EXAMPLE = {
    signature: '2kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Og=',
    signatureKey: 'asdf1234',
    notificationUrl: 'https://example.com/webhook',
    rawBody: Buffer.from('{"hello":"world"}'),
};

test("verifyWebhookSignature accepts Square's documented example", () => {
    assert.equal(verifyWebhookSignature(SQUARE_EXAMPLE), true);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, rawBody: '{"hello":"world"}' }), true);
});

test('verifyWebhookSignature refuses a wrong signature, key, URL or changed body', () => {
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, signature: '3kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Og=' }), false);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, signatureKey: 'asdf12345' }), false);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, notificationUrl: 'https://example.com/webhook2' }), false);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, rawBody: Buffer.from('{"hello":"world" }') }), false);
    // A signature made over the body alone (without the URL) isn't Square's.
    const bodyOnly = crypto.createHmac('sha256', 'asdf1234').update('{"hello":"world"}').digest('base64');
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, signature: bodyOnly }), false);
});

test('verifyWebhookSignature refuses missing or malformed input', () => {
    for (const signature of [undefined, '', ['2kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Og='], 'not base64!', 'AAAA']) {
        assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, signature }), false, String(signature));
    }
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, signatureKey: '' }), false);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, notificationUrl: null }), false);
    assert.equal(verifyWebhookSignature({ ...SQUARE_EXAMPLE, rawBody: undefined }), false);
});

test('refund idempotency keys fit Square’s 45-character limit and stay the same for a payment', () => {
    const key = refundIdempotencyKey('R2B3Z8WMVt3EAmzYWLZvz7Y69EbZY');
    assert.ok(key.length <= 45);
    assert.equal(key, refundIdempotencyKey('R2B3Z8WMVt3EAmzYWLZvz7Y69EbZY'));
    assert.notEqual(key, refundIdempotencyKey('KkAkhdMsgzn59SM8A89WgKwekxLZY'));
});
