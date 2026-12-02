// Square, the payment processor for listing fees. A small client over Square's REST API with
// plain fetch (Node 22 has it), so there is no SDK to keep up to date and the tests can swap in a
// fake fetch (functions/test/square.test.js). No Firebase here.
//
// Settings come from Secret Manager (declared by the functions that use them in index.js):
//   SQUARE_ACCESS_TOKEN            the Square app's access token (sandbox token on staging)
//   SQUARE_LOCATION_ID             the Square location that takes the payments (an Australian one, so AUD)
//   SQUARE_ENVIRONMENT             "sandbox" (staging) or "production" (the live site)
//   SQUARE_WEBHOOK_SIGNATURE_KEY   the webhook subscription's signature key
const crypto = require('node:crypto');

// The Square API version this code was written against (sent as the Square-Version header).
const SQUARE_VERSION = '2026-11-18';

const BASE_URLS = {
    sandbox: 'https://connect.squareupsandbox.com',
    production: 'https://connect.squareup.com',
};

class SquareError extends Error {
    /**
     * @param {string} message
     * @param {number} [status] the HTTP status, if Square answered
     * @param {any[]} [errors] Square's error list
     */
    constructor(message, status, errors = []) {
        super(message);
        this.name = 'SquareError';
        this.status = status;
        this.errors = errors;
    }
}

// The live Firebase project. Only it takes real money; every other project (staging, emulators)
// must use the Square sandbox.
const PRODUCTION_PROJECT = 'urbangaragesale';

// The Square settings from the environment, or null if any is missing. SQUARE_ENVIRONMENT must be
// exactly "sandbox" or "production": nothing defaults to taking real money.
function squareConfig(env = process.env) {
    const environment = env.SQUARE_ENVIRONMENT;
    if (typeof environment !== 'string' || !Object.hasOwn(BASE_URLS, environment)) return null;
    const accessToken = env.SQUARE_ACCESS_TOKEN;
    const locationId = env.SQUARE_LOCATION_ID;
    if (!accessToken || !locationId || accessToken === 'not-configured') return null;
    return { baseUrl: BASE_URLS[environment], accessToken, locationId, environment };
}

// Why these Square settings must not be used in this Firebase project, or null if they can: the
// live project must use production and every other project the sandbox.
/** @param {{ environment: string }} config @param {string | undefined} projectId */
function environmentProblem(config, projectId) {
    const expected = projectId === PRODUCTION_PROJECT ? 'production' : 'sandbox';
    if (config.environment === expected) return null;
    return `SQUARE_ENVIRONMENT is "${config.environment}" but project ${projectId || '(unknown)'} must use "${expected}"`;
}

/**
 * A client for the few Square endpoints listing fees use.
 * @param {{ baseUrl: string, accessToken: string, locationId: string }} config from squareConfig
 * @param {typeof fetch} [fetchImpl]
 */
function createSquareClient(config, fetchImpl = (...args) => fetch(...args)) {
    async function call(method, path, body) {
        let res;
        try {
            res = await fetchImpl(`${config.baseUrl}${path}`, {
                method,
                headers: {
                    'Square-Version': SQUARE_VERSION,
                    Authorization: `Bearer ${config.accessToken}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(20000),
            });
        } catch (error) {
            throw new SquareError(`Square ${method} ${path} failed: ${error.message}`);
        }
        let data = {};
        try {
            data = await res.json();
        } catch {
            // An empty or non-JSON answer: the status below says what happened.
        }
        if (!res.ok) {
            const errors = Array.isArray(data?.errors) ? data.errors : [];
            const detail = errors.map((e) => e.code || e.detail).filter(Boolean).join(', ');
            throw new SquareError(`Square ${method} ${path} returned ${res.status}${detail ? `: ${detail}` : ''}`, res.status, errors);
        }
        return data;
    }

    const id = (value) => encodeURIComponent(String(value));

    return {
        locationId: config.locationId,
        /** Creates a Square-hosted checkout page. Returns { payment_link, related_resources }. */
        createPaymentLink: (body) => call('POST', '/v2/online-checkout/payment-links', body),
        deletePaymentLink: (linkId) => call('DELETE', `/v2/online-checkout/payment-links/${id(linkId)}`),
        getOrder: async (orderId) => (await call('GET', `/v2/orders/${id(orderId)}`)).order,
        getPayment: async (paymentId) => (await call('GET', `/v2/payments/${id(paymentId)}`)).payment,
        getRefund: async (refundId) => (await call('GET', `/v2/refunds/${id(refundId)}`)).refund,
        /** Refunds (part of) a payment. Returns the refund ({ id, status, ... }). */
        refundPayment: async (body) => (await call('POST', '/v2/refunds', body)).refund,
    };
}

/**
 * The CreatePaymentLink request for one listing fee. The order carries the listing and seller
 * (reference_id and metadata), so a payment can always be traced back in the Square Dashboard.
 * @param {{ saleId: string, userId: string, title?: string, email?: string | null, redirectUrl: string,
 *   locationId: string, amountCents: number, idempotencyKey: string }} input
 */
function paymentLinkRequest({ saleId, userId, title, email, redirectUrl, locationId, amountCents, idempotencyKey }) {
    return {
        idempotency_key: idempotencyKey,
        description: `Listing fee for garage sale ${saleId}`,
        order: {
            location_id: locationId,
            reference_id: saleId,
            metadata: { sale_id: saleId, user_id: userId },
            line_items: [{
                name: `Garage sale listing: ${(title || 'Untitled').slice(0, 80)}`,
                note: 'Publish your garage sale on Urban Garage Sales. Price includes GST.',
                quantity: '1',
                base_price_money: { amount: amountCents, currency: 'AUD' },
            }],
        },
        checkout_options: {
            redirect_url: redirectUrl,
            ask_for_shipping_address: false,
        },
        ...(email ? { pre_populated_data: { buyer_email: email.slice(0, 256) } } : {}),
        payment_note: `Urban Garage Sales listing ${saleId}`,
    };
}

// Square's webhook signature: base64 HMAC-SHA256, keyed with the subscription's signature key,
// of the notification URL followed by the raw request body. Compared in constant time.
/**
 * @param {{ signature?: string | string[], signatureKey: string, notificationUrl: string, rawBody: Buffer | string }} input
 */
function verifyWebhookSignature({ signature, signatureKey, notificationUrl, rawBody }) {
    if (typeof signature !== 'string' || !signature || !signatureKey || !notificationUrl || rawBody == null) return false;
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    const expected = crypto.createHmac('sha256', signatureKey)
        .update(Buffer.concat([Buffer.from(notificationUrl, 'utf8'), body]))
        .digest();
    const given = Buffer.from(signature, 'base64');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// RefundPayment idempotency keys can be at most 45 characters, so the key is a hash of the
// payment ID: retrying a refund for the same payment never refunds it twice.
function refundIdempotencyKey(paymentId) {
    return `refund-${crypto.createHash('sha256').update(String(paymentId)).digest('hex').slice(0, 32)}`;
}

module.exports = {
    SQUARE_VERSION,
    BASE_URLS,
    SquareError,
    squareConfig,
    environmentProblem,
    createSquareClient,
    paymentLinkRequest,
    verifyWebhookSignature,
    refundIdempotencyKey,
};
