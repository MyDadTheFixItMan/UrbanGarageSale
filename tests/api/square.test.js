// Unit tests for the Square helpers: OAuth URL, token encryption, location choice, token
// renewal timing and the checks on a payment before it is recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { HttpError } from '../../api/_shared/http.js';
import {
  squareConfig, buildAuthorizeUrl, encryptToken, decryptToken, pickPaymentLocation, needsRefresh,
  assertPaymentMatchesAttempt, processingFeeCents, isSquarePaymentId, SELLER_SCOPES, deviceScopes, REFRESH_AFTER_MS,
} from '../../api/_shared/square.js';

const env = {
  SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_APPLICATION_ID: 'sandbox-sq0idb-app',
  SQUARE_APPLICATION_SECRET: 'secret',
  SQUARE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
};
const refusal = (status) => (error) => error instanceof HttpError && error.status === status;

test('the Square environment must be exactly sandbox or production', () => {
  assert.equal(squareConfig(env).baseUrl, 'https://connect.squareupsandbox.com');
  assert.equal(squareConfig({ ...env, SQUARE_ENVIRONMENT: 'production' }).baseUrl, 'https://connect.squareup.com');
  for (const bad of ['prod', 'Production', '', undefined]) {
    assert.throws(() => squareConfig({ ...env, SQUARE_ENVIRONMENT: bad }), /SQUARE_ENVIRONMENT/, String(bad));
  }
  assert.throws(() => squareConfig({ SQUARE_ENVIRONMENT: 'sandbox', SQUARE_APPLICATION_ID: 'x' }), /not configured/);
});

test('the authorisation URL asks for the payment permissions, with the state and session=false', () => {
  const url = new URL(buildAuthorizeUrl('abc123', squareConfig({ ...env, SQUARE_ENVIRONMENT: 'production' })));
  assert.equal(url.origin + url.pathname, 'https://connect.squareup.com/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), 'sandbox-sq0idb-app');
  assert.equal(url.searchParams.get('state'), 'abc123');
  assert.equal(url.searchParams.get('session'), 'false');
  assert.deepEqual(url.searchParams.get('scope').split(' '), SELLER_SCOPES);
  for (const scope of ['MERCHANT_PROFILE_READ', 'PAYMENTS_WRITE', 'PAYMENTS_WRITE_IN_PERSON', 'PAYMENTS_READ', 'PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS']) {
    assert.ok(SELLER_SCOPES.includes(scope), scope);
  }
});

test('the phone token can take payments but not read them, and can send a fee only when one is on', () => {
  for (const withFee of [false, true]) {
    const scopes = deviceScopes(withFee);
    assert.ok(scopes.includes('PAYMENTS_WRITE_IN_PERSON'));
    assert.ok(!scopes.includes('PAYMENTS_READ'));
    assert.ok(scopes.every((scope) => SELLER_SCOPES.includes(scope)));
    assert.equal(scopes.includes('PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS'), withFee);
  }
});

test('tokens are stored encrypted and read back only with the same key', () => {
  const sealed = encryptToken('EAAAsecret-token', env);
  assert.ok(!sealed.includes('EAAAsecret-token'));
  assert.notEqual(sealed, encryptToken('EAAAsecret-token', env)); // fresh IV each time
  assert.equal(decryptToken(sealed, env), 'EAAAsecret-token');

  const otherKey = { SQUARE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64') };
  assert.throws(() => decryptToken(sealed, otherKey));
  const [v, iv, tag, data] = sealed.split('.');
  const flipped = Buffer.from(data, 'base64');
  flipped[0] ^= 1;
  assert.throws(() => decryptToken([v, iv, tag, flipped.toString('base64')].join('.'), env));
  assert.throws(() => decryptToken('plain-text', env), /unreadable/);
});

test('encryption refuses a missing or short key', () => {
  assert.throws(() => encryptToken('x', {}), /32 bytes/);
  assert.throws(() => encryptToken('x', { SQUARE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') }), /32 bytes/);
});

test('payments go to an active Australian location that takes cards, the main one first', () => {
  const card = ['CREDIT_CARD_PROCESSING'];
  const locations = [
    { id: 'L1', status: 'INACTIVE', country: 'AU', currency: 'AUD', capabilities: card },
    { id: 'L2', status: 'ACTIVE', country: 'AU', currency: 'AUD', capabilities: card },
    { id: 'L3', status: 'ACTIVE', country: 'AU', currency: 'AUD', capabilities: card },
    { id: 'L4', status: 'ACTIVE', country: 'NZ', currency: 'NZD', capabilities: card },
  ];
  assert.equal(pickPaymentLocation(locations, 'L3').id, 'L3');
  assert.equal(pickPaymentLocation(locations, 'L1').id, 'L2');
  assert.equal(pickPaymentLocation([locations[3]], 'L4'), null);
  assert.equal(pickPaymentLocation([{ id: 'L5', status: 'ACTIVE', country: 'AU', currency: 'AUD' }]), null);
  assert.equal(pickPaymentLocation(undefined), null);
});

test('tokens are renewed every 7 days, or sooner when they are close to expiring', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  assert.equal(needsRefresh({ refreshedAtMs: now - day, expiresAtMs: now + 29 * day }, now), false);
  assert.equal(needsRefresh({ refreshedAtMs: now - REFRESH_AFTER_MS, expiresAtMs: now + 23 * day }, now), true);
  assert.equal(needsRefresh({ refreshedAtMs: now - day, expiresAtMs: now + 6 * day }, now), true);
  assert.equal(needsRefresh({ refreshedAtMs: NaN, expiresAtMs: now + 29 * day }, now), true);
  assert.equal(needsRefresh({ refreshedAtMs: now, expiresAtMs: NaN }, now), true);
});

test('a payment is recorded only if it matches the approved sale', () => {
  const approvedAt = Date.parse('2026-12-01T01:00:00Z');
  const attempt = { referenceId: 'ugsref', locationId: 'LOC', amountCents: 2000, appFeeCents: 0, createdAtMs: approvedAt };
  const good = {
    reference_id: 'ugsref', location_id: 'LOC', status: 'COMPLETED', amount_money: { amount: 2000, currency: 'AUD' },
    source_type: 'CARD', card_details: { status: 'CAPTURED', entry_method: 'CONTACTLESS' }, created_at: '2026-12-01T01:01:00Z',
  };
  assert.doesNotThrow(() => assertPaymentMatchesAttempt(good, attempt));
  assert.doesNotThrow(() => assertPaymentMatchesAttempt({ ...good, app_fee_money: { amount: 30, currency: 'AUD' } }, { ...attempt, appFeeCents: 30 }));

  assert.throws(() => assertPaymentMatchesAttempt(null, attempt), refusal(404));
  assert.throws(() => assertPaymentMatchesAttempt({ ...good, reference_id: 'other' }, attempt), refusal(403));
  assert.throws(() => assertPaymentMatchesAttempt({ ...good, location_id: 'ELSEWHERE' }, attempt), refusal(403));
  for (const status of ['APPROVED', 'PENDING', 'CANCELED', 'FAILED', undefined]) {
    assert.throws(() => assertPaymentMatchesAttempt({ ...good, status }, attempt), refusal(409), String(status));
  }
  assert.throws(() => assertPaymentMatchesAttempt({ ...good, amount_money: { amount: 1999, currency: 'AUD' } }, attempt), refusal(409));
  assert.throws(() => assertPaymentMatchesAttempt({ ...good, amount_money: { amount: 2000, currency: 'USD' } }, attempt), refusal(409));
  // The fee approved must be the fee taken (a changed app can't drop it).
  assert.throws(() => assertPaymentMatchesAttempt(good, { ...attempt, appFeeCents: 30 }), refusal(409));

  // Only a real tapped card: not cash or "other" payments recorded in Square, keyed cards,
  // uncaptured authorisations or refunded payments.
  for (const overrides of [
    { source_type: 'CASH' },
    { source_type: 'EXTERNAL' },
    { card_details: { status: 'AUTHORIZED', entry_method: 'CONTACTLESS' } },
    { card_details: { status: 'CAPTURED', entry_method: 'KEYED' } },
    { card_details: undefined },
    { refunded_money: { amount: 1, currency: 'AUD' } },
  ]) {
    assert.throws(() => assertPaymentMatchesAttempt({ ...good, ...overrides }, attempt), refusal(409), JSON.stringify(overrides));
  }
  assert.doesNotThrow(() => assertPaymentMatchesAttempt({ ...good, refunded_money: { amount: 0, currency: 'AUD' } }, attempt));

  // Taken after approval (a little clock difference allowed) and within the hour.
  assert.doesNotThrow(() => assertPaymentMatchesAttempt({ ...good, created_at: '2026-12-01T00:59:00Z' }, attempt));
  for (const created_at of ['2026-12-01T00:50:00Z', '2026-12-01T02:00:01Z', 'not a date', undefined]) {
    assert.throws(() => assertPaymentMatchesAttempt({ ...good, created_at }, attempt), refusal(409), String(created_at));
  }
  assert.throws(() => assertPaymentMatchesAttempt(good, { ...attempt, createdAtMs: undefined }), refusal(409));
});

test("Square's processing fee is read once Square has added it", () => {
  assert.equal(processingFeeCents({}), null);
  assert.equal(processingFeeCents({ processing_fee: [] }), null);
  assert.equal(processingFeeCents({ processing_fee: [{ amount_money: { amount: -32 } }, { amount_money: { amount: -5 } }] }), 37);
});

test('Square payment IDs are checked before they reach a URL or document ID', () => {
  assert.ok(isSquarePaymentId('KkAkhdMsgzn59SM8A89WgKwekxLZY'));
  for (const bad of ['', 'short', '../../v2/refunds', 'a/b/cdefghij', 'x'.repeat(65), null, 42]) {
    assert.equal(isSquarePaymentId(bad), false, String(bad));
  }
});
