// End-to-end tests for the Urban Pay Square endpoints, with Firebase replaced by an in-memory
// stand-in and Square's API by canned responses (support/fakeFirebase.js).
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { setFirebaseAdminForTests } from '../../api/_shared/firebase-admin.js';
import { encryptToken, decryptToken } from '../../api/_shared/square.js';
import { createFakeFirebase, fakeReq, fakeRes, mockSquareFetch } from './support/fakeFirebase.js';

import initiateSquareOAuth from '../../api/urbanPayment/initiateSquareOAuth.js';
import handleSquareOAuthCallback from '../../api/urbanPayment/handleSquareOAuthCallback.js';
import verifySquareConnectStatus from '../../api/urbanPayment/verifySquareConnectStatus.js';
import disconnectSquare from '../../api/urbanPayment/disconnectSquare.js';
import authorizeSquareDevice from '../../api/urbanPayment/authorizeSquareDevice.js';
import startCardPayment from '../../api/urbanPayment/startCardPayment.js';
import recordCardSale from '../../api/urbanPayment/recordCardSale.js';
import refreshSquareTokens from '../../api/urbanPayment/refreshSquareTokens.js';

const DAY = 24 * 60 * 60 * 1000;
const ENV = {
  SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_APPLICATION_ID: 'sandbox-sq0idb-app',
  SQUARE_APPLICATION_SECRET: 'app-secret',
  SQUARE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
  CRON_SECRET: 'cron-secret',
};
const CARD = ['CREDIT_CARD_PROCESSING'];
const AU_LOCATION = { id: 'LOC1', name: 'Garage', status: 'ACTIVE', country: 'AU', currency: 'AUD', capabilities: CARD };

let fb;
let square;
const savedEnv = {};

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) { savedEnv[k] = process.env[k]; process.env[k] = v; }
  for (const k of ['APP_CHECK_ENFORCE', 'URBAN_PAY_APP_FEE_PERCENT', 'URBAN_PAY_APP_FEE_FIXED_CENTS']) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  fb = createFakeFirebase({ users: { alice: {}, bob: {}, nofa: { two_fa_enabled: false } } });
  setFirebaseAdminForTests(fb);
});

afterEach(() => {
  square?.restore();
  square = null;
  setFirebaseAdminForTests(null);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const call = async (handler, options) => {
  const res = fakeRes();
  await handler(fakeReq(options), res);
  return res;
};
const doc = (path) => fb.store.get(path);
const seed = (path, data) => fb.store.set(path, data);

// A seller with a live garage sale and a connected Square account.
function seedConnectedSeller(uid = 'alice', { refreshedAgoMs = DAY, cardPaymentsEnabled = true } = {}) {
  seed(`garageSales/sale-${uid}`, { user_id: uid, status: 'active', title: 'Spring clear-out' });
  seed(`users/${uid}`, { cardPaymentsEnabled, squareStatus: 'active' });
  seed(`squareConnections/${uid}`, {
    accessToken: encryptToken(`access-${uid}`),
    refreshToken: encryptToken(`refresh-${uid}`),
    expiresAt: fb.Timestamp.fromMillis(Date.now() + 29 * DAY),
    refreshedAt: fb.Timestamp.fromMillis(Date.now() - refreshedAgoMs),
    lastRefreshAttemptAt: fb.Timestamp.fromMillis(Date.now() - refreshedAgoMs),
    merchantId: `M-${uid}`,
    locationId: 'LOC1',
    locationName: 'Garage',
    businessName: 'Alice Sales',
    environment: 'sandbox',
  });
}

// ---------- Connecting Square ----------

test('starting the connection needs a 2FA session and stores a single-use state for the seller', async () => {
  assert.equal((await call(initiateSquareOAuth, { uid: 'nofa' })).statusCode, 403);
  assert.equal((await call(initiateSquareOAuth, {})).statusCode, 401);

  const res = await call(initiateSquareOAuth, { uid: 'alice' });
  assert.equal(res.statusCode, 200);
  const url = new URL(res.body.oauthUrl);
  assert.equal(url.origin, 'https://connect.squareupsandbox.com');
  const state = url.searchParams.get('state');
  assert.match(state, /^[a-f0-9]{64}$/);
  const stored = doc(`oauth_states/${state}`);
  assert.equal(stored.userId, 'alice');
  assert.equal(stored.provider, 'square');
  assert.ok(stored.expiresAt.toMillis() > Date.now());
});

function squareConnectRoutes({ country = 'AU', locations = [AU_LOCATION] } = {}) {
  return {
    'POST /oauth2/token': ({ body }) => (body.code === 'good-code'
      ? { access_token: 'EAAA-new-access', refresh_token: 'EQAA-new-refresh', expires_at: new Date(Date.now() + 30 * DAY).toISOString(), merchant_id: 'M-alice' }
      : [400, { message: 'expired', type: 'bad_request' }]),
    'GET /v2/merchants/me': () => ({ merchant: { id: 'M-alice', business_name: 'Alice Sales', country, main_location_id: 'LOC1' } }),
    'GET /v2/locations': () => ({ locations }),
    'POST /oauth2/revoke': () => ({ success: true }),
  };
}

async function startState(uid = 'alice') {
  const res = await call(initiateSquareOAuth, { uid });
  return new URL(res.body.oauthUrl).searchParams.get('state');
}

test('the callback stores the tokens encrypted, server-side only, and turns card payments on', async () => {
  const state = await startState();
  square = mockSquareFetch(squareConnectRoutes());
  const res = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.cardPaymentsEnabled, true);
  assert.ok(!JSON.stringify(res.body).includes('EAAA'), 'tokens never go back to the browser');

  const tokenCall = square.calls.find((c) => c.key === 'POST /oauth2/token');
  assert.equal(tokenCall.body.client_secret, 'app-secret');
  assert.equal(tokenCall.body.grant_type, 'authorization_code');

  const connection = doc('squareConnections/alice');
  assert.ok(!JSON.stringify(connection).includes('EAAA-new-access'));
  assert.ok(!JSON.stringify(connection).includes('EQAA-new-refresh'));
  assert.equal(decryptToken(connection.accessToken), 'EAAA-new-access');
  assert.equal(decryptToken(connection.refreshToken), 'EQAA-new-refresh');
  assert.equal(connection.locationId, 'LOC1');

  const user = doc('users/alice');
  assert.equal(user.cardPaymentsEnabled, true);
  assert.equal(user.squareStatus, 'active');
  assert.ok(!JSON.stringify(user).includes('EAAA'), 'the profile (readable by the seller) holds no tokens');
  assert.equal(doc(`oauth_states/${state}`), undefined, 'the state is used up');
});

test('a state can only be used once, by the seller who started it, before it expires', async () => {
  square = mockSquareFetch(squareConnectRoutes());

  const bobsState = await startState('bob');
  const stolen = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state: bobsState } });
  assert.equal(stolen.statusCode, 401);
  assert.equal(doc('squareConnections/alice'), undefined);

  const state = await startState();
  assert.equal((await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } })).statusCode, 200);
  assert.equal((await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } })).statusCode, 401);

  const old = 'a'.repeat(64);
  seed(`oauth_states/${old}`, { userId: 'alice', provider: 'square', expiresAt: fb.Timestamp.fromMillis(Date.now() - 1) });
  assert.equal((await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state: old } })).statusCode, 401);

  const stripeEra = 'b'.repeat(64);
  seed(`oauth_states/${stripeEra}`, { userId: 'alice', expiresAt: fb.Timestamp.fromMillis(Date.now() + DAY) });
  assert.equal((await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state: stripeEra } })).statusCode, 401);
});

test('the callback rejects malformed input before touching Square', async () => {
  square = mockSquareFetch({});
  for (const body of [{ code: 'good-code', state: 'short' }, { code: 'bad code!', state: 'c'.repeat(64) }, {}]) {
    assert.equal((await call(handleSquareOAuthCallback, { uid: 'alice', body })).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(square.calls.length, 0);
});

test('an expired code asks the seller to try again', async () => {
  const state = await startState();
  square = mockSquareFetch(squareConnectRoutes());
  const res = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'old-code', state } });
  assert.equal(res.statusCode, 400);
  assert.equal(doc('squareConnections/alice'), undefined);
});

test('a Square account outside Australia, or without a card-taking location, is refused and its access ended', async () => {
  for (const routes of [squareConnectRoutes({ country: 'US' }), squareConnectRoutes({ locations: [{ ...AU_LOCATION, capabilities: [] }] })]) {
    const state = await startState();
    square = mockSquareFetch(routes);
    const res = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } });
    assert.equal(res.statusCode, 409);
    assert.ok(square.calls.some((c) => c.key === 'POST /oauth2/revoke'));
    assert.equal(doc('squareConnections/alice'), undefined);
    square.restore();
  }
  square = null;
});

// ---------- Status and disconnecting ----------

test('status says not connected without a connection', async () => {
  square = mockSquareFetch({});
  const res = await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.deepEqual([res.statusCode, res.body.connected, res.body.cardPaymentsEnabled], [200, false, false]);
});

test('status checks the location with Square and keeps the profile in step', async () => {
  seedConnectedSeller();
  square = mockSquareFetch({ 'GET /v2/locations/LOC1': ({ headers }) => {
    assert.equal(headers.Authorization, 'Bearer access-alice');
    return { location: { ...AU_LOCATION, status: 'INACTIVE' } };
  } });
  const res = await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.equal(res.body.cardPaymentsEnabled, false);
  assert.equal(res.body.status, 'location_unavailable');
  assert.equal(doc('users/alice').cardPaymentsEnabled, false);
});

test('when Square has revoked the tokens, status says reconnect and card payments stop', async () => {
  seedConnectedSeller();
  square = mockSquareFetch({
    'GET /v2/locations/LOC1': () => [401, { errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }] }],
    'POST /oauth2/token': () => [401, { message: 'revoked', type: 'service.not_authorized' }],
  });
  const res = await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'needs_reconnect');
  assert.equal(doc('users/alice').cardPaymentsEnabled, false);
  assert.equal(doc('users/alice').squareStatus, 'needs_reconnect');
});

test('disconnecting revokes access with Square and deletes the stored tokens', async () => {
  seedConnectedSeller();
  square = mockSquareFetch({ 'POST /oauth2/revoke': ({ headers, body }) => {
    assert.equal(headers.Authorization, 'Client app-secret');
    // By merchant, so it works even if the stored token has expired.
    assert.deepEqual(body, { client_id: 'sandbox-sq0idb-app', merchant_id: 'M-alice' });
    return { success: true };
  } });
  assert.equal((await call(disconnectSquare, { uid: 'nofa' })).statusCode, 403);
  const res = await call(disconnectSquare, { uid: 'alice' });
  assert.equal(res.statusCode, 200);
  assert.equal(doc('squareConnections/alice'), undefined);
  assert.equal(doc('users/alice').cardPaymentsEnabled, false);
  assert.equal(doc('users/alice').squareStatus, 'disconnected');
  for (const field of ['squareMerchantId', 'squareBusinessName', 'squareLocationName', 'squareConnectedAt']) {
    assert.equal(doc('users/alice')[field], undefined, field);
  }
});

// ---------- Taking a payment ----------

test('the phone gets a 24-hour payments-only token, never the stored tokens', async () => {
  seedConnectedSeller();
  square = mockSquareFetch({ 'POST /oauth2/token': ({ body }) => {
    assert.equal(body.grant_type, 'refresh_token');
    assert.equal(body.refresh_token, 'refresh-alice');
    assert.equal(body.short_lived, true);
    assert.ok(!body.scopes.includes('PAYMENTS_READ'));
    assert.ok(!body.scopes.includes('PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS'), 'no fee configured');
    return { access_token: 'EAAA-device', refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + DAY).toISOString(), short_lived: true };
  } });
  const res = await call(authorizeSquareDevice, { uid: 'alice', body: { garageSaleId: 'sale-alice' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.accessToken, 'EAAA-device');
  assert.equal(res.body.locationId, 'LOC1');
  assert.equal(res.body.environment, 'sandbox');
  assert.ok(!JSON.stringify(res.body).includes('refresh-alice'));
  assert.ok(!JSON.stringify(res.body).includes('access-alice'));
});

test('Tap to Pay needs 2FA, a connection and the seller\'s own live garage sale', async () => {
  seedConnectedSeller();
  seed('garageSales/draft', { user_id: 'alice', status: 'draft' });
  seed('garageSales/bobs', { user_id: 'bob', status: 'active' });
  square = mockSquareFetch({});
  assert.equal((await call(authorizeSquareDevice, { uid: 'nofa', body: { garageSaleId: 'sale-alice' } })).statusCode, 403);
  assert.equal((await call(authorizeSquareDevice, { uid: 'alice', body: { garageSaleId: 'draft' } })).statusCode, 409);
  assert.equal((await call(authorizeSquareDevice, { uid: 'alice', body: { garageSaleId: 'bobs' } })).statusCode, 403);
  assert.equal((await call(authorizeSquareDevice, { uid: 'alice', body: { garageSaleId: '../x' } })).statusCode, 400);
  seed('garageSales/sale-bob', { user_id: 'bob', status: 'active' });
  assert.equal((await call(authorizeSquareDevice, { uid: 'bob', body: { garageSaleId: 'sale-bob' } })).statusCode, 403); // not connected
  assert.equal(square.calls.length, 0);
});

test('a card payment is approved within the limits and saved under a reference', async () => {
  seedConnectedSeller();
  const res = await call(startCardPayment, { uid: 'alice', body: { amount: 20, description: 'Lamp', garageSaleId: 'sale-alice' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.amountCents, 2000);
  assert.equal(res.body.appFeeCents, 0);
  assert.equal(res.body.locationId, 'LOC1');
  assert.ok(res.body.referenceId.length <= 40);
  const attempt = doc(`urbanPayAttempts/${res.body.referenceId}`);
  assert.deepEqual([attempt.sellerId, attempt.amountCents, attempt.garageSaleId], ['alice', 2000, 'sale-alice']);

  // A$500 a sale at most.
  assert.equal((await call(startCardPayment, { uid: 'alice', body: { amount: 500.01, description: 'x', garageSaleId: 'sale-alice' } })).statusCode, 400);
});

test('card payments are limited to 4 a minute per seller', async () => {
  seedConnectedSeller();
  const body = { amount: 5, description: 'Book', garageSaleId: 'sale-alice' };
  for (let i = 0; i < 4; i++) {
    assert.equal((await call(startCardPayment, { uid: 'alice', body })).statusCode, 200);
  }
  assert.equal((await call(startCardPayment, { uid: 'alice', body })).statusCode, 429);
});

test('a configured platform fee is approved with the payment', async () => {
  seedConnectedSeller();
  process.env.URBAN_PAY_APP_FEE_PERCENT = '1';
  process.env.URBAN_PAY_APP_FEE_FIXED_CENTS = '10';
  const res = await call(startCardPayment, { uid: 'alice', body: { amount: 100, description: 'Desk', garageSaleId: 'sale-alice' } });
  assert.equal(res.body.appFeeCents, 110);
});

test('card payments are refused without Square, or when Square needs reconnecting', async () => {
  seed('garageSales/sale-bob', { user_id: 'bob', status: 'active' });
  assert.equal((await call(startCardPayment, { uid: 'bob', body: { amount: 5, garageSaleId: 'sale-bob' } })).statusCode, 403);
  seedConnectedSeller('alice', { cardPaymentsEnabled: false });
  assert.equal((await call(startCardPayment, { uid: 'alice', body: { amount: 5, garageSaleId: 'sale-alice' } })).statusCode, 403);
});

// ---------- Recording the sale ----------

async function approvedPayment(amount = 20) {
  const res = await call(startCardPayment, { uid: 'alice', body: { amount, description: 'Lamp', garageSaleId: 'sale-alice' } });
  return res.body.referenceId;
}

const squarePayment = (referenceId, overrides = {}) => ({
  id: 'PAYMENT123456789',
  reference_id: referenceId,
  location_id: 'LOC1',
  status: 'COMPLETED',
  amount_money: { amount: 2000, currency: 'AUD' },
  processing_fee: [{ amount_money: { amount: -32, currency: 'AUD' } }],
  source_type: 'CARD',
  card_details: { status: 'CAPTURED', entry_method: 'CONTACTLESS' },
  created_at: new Date().toISOString(),
  receipt_url: 'https://squareup.com/receipt/preview/PAYMENT123456789',
  ...overrides,
});

test('a completed Square payment is recorded with the amount Square reports, once', async () => {
  seedConnectedSeller();
  const referenceId = await approvedPayment();
  square = mockSquareFetch({ 'GET /v2/payments/PAYMENT123456789': ({ headers }) => {
    assert.equal(headers.Authorization, 'Bearer access-alice');
    return { payment: squarePayment(referenceId) };
  } });

  const body = { paymentId: 'PAYMENT123456789', referenceId, description: 'Lamp' };
  const res = await call(recordCardSale, { uid: 'alice', body });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.duplicate, false);
  const sale = doc('sales/sq_PAYMENT123456789');
  assert.deepEqual([sale.amount, sale.paymentMethod, sale.squareFee, sale.netEarnings, sale.applicationFee], [20, 'tap_to_pay', 0.32, 19.68, 0]);
  assert.equal(doc('sellerStats/alice').totalSales, 1);
  assert.equal(doc(`urbanPayAttempts/${referenceId}`).paymentId, 'PAYMENT123456789');

  const again = await call(recordCardSale, { uid: 'alice', body });
  assert.equal(again.body.duplicate, true);
  assert.equal(doc('sellerStats/alice').totalSales, 1);
});

test('a payment that does not match what was approved is not recorded', async () => {
  seedConnectedSeller();
  const referenceId = await approvedPayment();
  const cases = [
    [{ amount_money: { amount: 50000, currency: 'AUD' } }, 409],
    [{ status: 'APPROVED' }, 409],
    [{ reference_id: 'ugs-some-other-sale' }, 403],
    [{ location_id: 'LOC-OTHER' }, 403],
  ];
  for (const [overrides, status] of cases) {
    square = mockSquareFetch({ 'GET /v2/payments/PAYMENT123456789': () => ({ payment: squarePayment(referenceId, overrides) }) });
    const res = await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT123456789', referenceId } });
    assert.equal(res.statusCode, status, JSON.stringify(overrides));
    square.restore();
  }
  square = null;
  assert.equal(doc('sales/sq_PAYMENT123456789'), undefined);
  assert.equal(doc('sellerStats/alice'), undefined);
});

test('a seller cannot record someone else\'s approved payment, or reuse one for a second payment', async () => {
  seedConnectedSeller();
  seedConnectedSeller('bob');
  const referenceId = await approvedPayment();
  square = mockSquareFetch({
    'GET /v2/payments/PAYMENT123456789': () => ({ payment: squarePayment(referenceId) }),
    'GET /v2/payments/PAYMENT999999999': () => ({ payment: squarePayment(referenceId, { id: 'PAYMENT999999999' }) }),
  });
  const notYours = await call(recordCardSale, { uid: 'bob', body: { paymentId: 'PAYMENT123456789', referenceId } });
  assert.equal(notYours.statusCode, 403);
  // The app drops a pending sale on this code instead of retrying it forever.
  assert.equal(notYours.body.code, 'payment_not_yours');
  assert.equal((await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT123456789', referenceId } })).statusCode, 200);
  assert.equal((await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT999999999', referenceId } })).statusCode, 409);
  assert.equal((await call(recordCardSale, { uid: 'alice', body: { paymentId: '../../v2/refunds', referenceId } })).statusCode, 400);
});

test('a stored token older than 7 days is renewed before Square is asked about the payment', async () => {
  seedConnectedSeller('alice', { refreshedAgoMs: 8 * DAY });
  const referenceId = await approvedPayment();
  square = mockSquareFetch({
    'POST /oauth2/token': ({ body }) => {
      assert.equal(body.refresh_token, 'refresh-alice');
      assert.equal(body.short_lived, undefined);
      return { access_token: 'access-renewed', refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + 30 * DAY).toISOString() };
    },
    'GET /v2/payments/PAYMENT123456789': ({ headers }) => {
      assert.equal(headers.Authorization, 'Bearer access-renewed');
      return { payment: squarePayment(referenceId) };
    },
  });
  assert.equal((await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT123456789', referenceId } })).statusCode, 200);
  assert.equal(decryptToken(doc('squareConnections/alice').accessToken), 'access-renewed');
});

// ---------- Daily renewal ----------

test('the renewal job only runs for Vercel Cron and renews tokens that are due', async () => {
  seedConnectedSeller('alice', { refreshedAgoMs: 7 * DAY });
  seedConnectedSeller('bob', { refreshedAgoMs: DAY });
  seedConnectedSeller('carol', { refreshedAgoMs: 9 * DAY });
  seed('squareConnections/carol', { ...doc('squareConnections/carol'), needsReconnect: true });
  square = mockSquareFetch({ 'POST /oauth2/token': ({ body }) => {
    assert.equal(body.refresh_token, 'refresh-alice');
    return { access_token: 'access-renewed', refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + 30 * DAY).toISOString() };
  } });
  assert.equal((await call(refreshSquareTokens, { method: 'GET' })).statusCode, 401);
  assert.equal((await call(refreshSquareTokens, { method: 'GET', headers: { authorization: 'Bearer wrong' } })).statusCode, 401);

  const res = await call(refreshSquareTokens, { method: 'GET', headers: { authorization: 'Bearer cron-secret' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.checked, res.body.refreshed], [1, 1]);
  assert.equal(decryptToken(doc('squareConnections/alice').accessToken), 'access-renewed');
  assert.equal(decryptToken(doc('squareConnections/bob').accessToken), 'access-bob');
});

// ---------- Fix round: review and security findings ----------

test('rejecting the Square account that is already connected does not end that connection', async () => {
  seedConnectedSeller('alice');
  const state = await startState();
  square = mockSquareFetch({
    ...squareConnectRoutes({ locations: [{ ...AU_LOCATION, status: 'INACTIVE' }] }),
    'POST /oauth2/revoke': () => { throw new Error('must not revoke the connected account'); },
  });
  const res = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } });
  assert.equal(res.statusCode, 409);
  assert.equal(decryptToken(doc('squareConnections/alice').accessToken), 'access-alice');
});

test('an approval more than an hour old cannot be matched to a new payment', async () => {
  seedConnectedSeller();
  seed('urbanPayAttempts/ugsold', {
    sellerId: 'alice', garageSaleId: 'sale-alice', amountCents: 2000, appFeeCents: 0, locationId: 'LOC1',
    createdAt: fb.Timestamp.fromMillis(Date.now() - 2 * 60 * 60 * 1000),
  });
  square = mockSquareFetch({ 'GET /v2/payments/PAYMENT123456789': () => ({ payment: squarePayment('ugsold') }) });
  const res = await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT123456789', referenceId: 'ugsold' } });
  assert.equal(res.statusCode, 409);
  assert.equal(doc('sales/sq_PAYMENT123456789'), undefined);
});

test('a cash or keyed payment carrying the reference is not recorded as Tap to Pay', async () => {
  seedConnectedSeller();
  const referenceId = await approvedPayment();
  for (const overrides of [{ source_type: 'CASH', card_details: undefined }, { card_details: { status: 'CAPTURED', entry_method: 'KEYED' } }]) {
    square = mockSquareFetch({ 'GET /v2/payments/PAYMENT123456789': () => ({ payment: squarePayment(referenceId, overrides) }) });
    assert.equal((await call(recordCardSale, { uid: 'alice', body: { paymentId: 'PAYMENT123456789', referenceId } })).statusCode, 409);
    square.restore();
  }
  square = null;
});

test('a renewed token switches card payments back on only after a token failure', async () => {
  const renew = { 'POST /oauth2/token': () => ({ access_token: 'access-renewed', refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + 30 * DAY).toISOString() }) };

  seedConnectedSeller('alice', { refreshedAgoMs: 8 * DAY, cardPaymentsEnabled: false });
  seed('users/alice', { cardPaymentsEnabled: false, squareStatus: 'location_unavailable', squareMerchantId: 'M-alice' });
  square = mockSquareFetch({ ...renew, 'GET /v2/locations/LOC1': () => ({ location: { ...AU_LOCATION, status: 'INACTIVE' } }) });
  await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.equal(doc('users/alice').cardPaymentsEnabled, false);
  assert.equal(doc('users/alice').squareStatus, 'location_unavailable');
  square.restore();

  seedConnectedSeller('alice', { refreshedAgoMs: 8 * DAY, cardPaymentsEnabled: false });
  seed('users/alice', { cardPaymentsEnabled: false, squareStatus: 'needs_reconnect', squareMerchantId: 'M-alice' });
  square = mockSquareFetch({ ...renew, 'GET /v2/locations/LOC1': () => ({ location: AU_LOCATION }) });
  const res = await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.equal(res.body.cardPaymentsEnabled, true);
  assert.equal(doc('users/alice').squareStatus, 'active');
});

test('a Square location that no longer exists shows as unavailable, and status needs a 2FA session', async () => {
  seedConnectedSeller();
  square = mockSquareFetch({ 'GET /v2/locations/LOC1': () => [404, { errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }] });
  const res = await call(verifySquareConnectStatus, { uid: 'alice' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'location_unavailable');
  assert.equal(doc('users/alice').cardPaymentsEnabled, false);
  assert.equal((await call(verifySquareConnectStatus, { uid: 'nofa' })).statusCode, 403);
});

test('the phone token is reused while it has over an hour left, and new ones are limited per hour', async () => {
  seedConnectedSeller();
  let minted = 0;
  square = mockSquareFetch({ 'POST /oauth2/token': () => {
    minted += 1;
    return { access_token: `EAAA-device-${minted}`, refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + DAY).toISOString(), short_lived: true };
  } });
  const body = { garageSaleId: 'sale-alice' };
  const first = await call(authorizeSquareDevice, { uid: 'alice', body });
  const second = await call(authorizeSquareDevice, { uid: 'alice', body });
  assert.equal(second.body.accessToken, first.body.accessToken);
  assert.equal(minted, 1);
  assert.ok(!JSON.stringify(doc('squareConnections/alice')).includes('EAAA-device'), 'stored encrypted');

  // Turning a fee on needs a token that may send it, so a new one is minted.
  process.env.URBAN_PAY_APP_FEE_PERCENT = '1';
  square.restore();
  square = mockSquareFetch({ 'POST /oauth2/token': ({ body: sent }) => {
    assert.ok(sent.scopes.includes('PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS'));
    minted += 1;
    return { access_token: `EAAA-device-${minted}`, refresh_token: 'refresh-alice', expires_at: new Date(Date.now() + 2 * 60 * 1000).toISOString() };
  } });
  // These expire within the hour, so each call mints one; the 7th in the hour is refused.
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await call(authorizeSquareDevice, { uid: 'alice', body })).statusCode);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('the daily job records payments the app never reported, through the same checks', async () => {
  seedConnectedSeller();
  const referenceId = 'ugslost';
  seed(`urbanPayAttempts/${referenceId}`, {
    sellerId: 'alice', garageSaleId: 'sale-alice', amountCents: 2000, appFeeCents: 0, locationId: 'LOC1', description: 'Lamp',
    createdAt: fb.Timestamp.fromMillis(Date.now() - 30 * 60 * 1000),
  });
  seed('urbanPayAttempts/ugsnopay', {
    sellerId: 'alice', garageSaleId: 'sale-alice', amountCents: 500, appFeeCents: 0, locationId: 'LOC1',
    createdAt: fb.Timestamp.fromMillis(Date.now() - 30 * 60 * 1000),
  });
  square = mockSquareFetch({ 'GET /v2/payments': ({ url }) => {
    assert.equal(url.searchParams.get('location_id'), 'LOC1');
    return { payments: [{ ...squarePayment(referenceId), created_at: new Date(Date.now() - 29 * 60 * 1000).toISOString() }] };
  } });
  const cron = { method: 'GET', headers: { authorization: 'Bearer cron-secret' } };
  const res = await call(refreshSquareTokens, cron);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.reconciled, 1);
  assert.equal(doc('sales/sq_PAYMENT123456789').amount, 20);
  assert.equal(doc(`urbanPayAttempts/${referenceId}`).paymentId, 'PAYMENT123456789');
  assert.equal(doc('sellerStats/alice').totalSales, 1);

  // Run again: nothing new to record.
  const again = await call(refreshSquareTokens, cron);
  assert.equal(again.body.reconciled, 0);
  assert.equal(doc('sellerStats/alice').totalSales, 1);
});

test('the daily job ends access to the Square accounts of deleted accounts', async () => {
  seed('squareRevocations/M-gone', { merchantId: 'M-gone', environment: 'sandbox' });
  seed('squareRevocations/M-prod', { merchantId: 'M-prod', environment: 'production' });
  const revoked = [];
  square = mockSquareFetch({ 'POST /oauth2/revoke': ({ body }) => { revoked.push(body.merchant_id); return { success: true }; } });
  const res = await call(refreshSquareTokens, { method: 'GET', headers: { authorization: 'Bearer cron-secret' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(revoked, ['M-gone']);
  assert.equal(doc('squareRevocations/M-gone'), undefined);
  assert.ok(doc('squareRevocations/M-prod'), 'a revocation for the other environment is left alone');
});

test("the daily job doesn't end access to a Square account that has been connected again", async () => {
  seedConnectedSeller('alice'); // connected to M-alice
  seed('squareRevocations/M-alice', { merchantId: 'M-alice', environment: 'sandbox' });
  const revoked = [];
  square = mockSquareFetch({
    'POST /oauth2/revoke': ({ body }) => { revoked.push(body.merchant_id); return { success: true }; },
    'POST /oauth2/token': () => ({ access_token: 'EAAA-r', refresh_token: 'EQAA-r', expires_at: new Date(Date.now() + 30 * DAY).toISOString(), merchant_id: 'M-alice' }),
    'GET /v2/payments': () => ({ payments: [] }),
  });
  const res = await call(refreshSquareTokens, { method: 'GET', headers: { authorization: 'Bearer cron-secret' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(revoked, []);
  assert.equal(doc('squareRevocations/M-alice'), undefined, 'the stale revocation is cleared');
  assert.ok(doc('squareConnections/alice'));
});

test('connecting a Square account cancels a pending revocation for it', async () => {
  seed('squareRevocations/M-alice', { merchantId: 'M-alice', environment: 'sandbox' });
  seed('squareRevocations/M-other', { merchantId: 'M-other', environment: 'sandbox' });
  const state = await startState();
  square = mockSquareFetch(squareConnectRoutes());
  const res = await call(handleSquareOAuthCallback, { uid: 'alice', body: { code: 'good-code', state } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(doc('squareRevocations/M-alice'), undefined);
  assert.ok(doc('squareRevocations/M-other'), "other accounts' revocations stay");
});
