// Square for Urban Pay: each seller connects their own Square account with Square OAuth (code
// flow), and card payments are taken in the Urban Pay app with Square's Mobile Payments SDK
// (Tap to Pay on iPhone and Android). Money goes straight to the seller's Square account.
//
// Square docs: https://developer.squareup.com/docs/oauth-api/overview and
// https://developer.squareup.com/docs/mobile-payments-sdk
import crypto from 'crypto';
import { HttpError } from './http.js';

// The Square API version every request asks for (developer.squareup.com/docs/changelog/connect).
export const SQUARE_VERSION = '2026-11-18';

// What the seller is asked to allow. The Mobile Payments SDK needs MERCHANT_PROFILE_READ,
// PAYMENTS_WRITE and PAYMENTS_WRITE_IN_PERSON; PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS lets the
// platform take an application fee; PAYMENTS_READ lets the server check each card sale.
export const SELLER_SCOPES = [
  'MERCHANT_PROFILE_READ',
  'PAYMENTS_READ',
  'PAYMENTS_WRITE',
  'PAYMENTS_WRITE_IN_PERSON',
  'PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS',
];

// The phone only ever gets a 24-hour token limited to taking payments, never the seller's
// stored 30-day token or the refresh token. Such a token can still charge cards into the seller's
// own Square account directly; what Urban Pay controls is what it approves and records (A$500 a
// sale, 4 a minute, a live garage sale), not what Square will process for the seller.
// PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS (needed to send an application fee) only when a fee is on.
export function deviceScopes(withAppFee) {
  return [
    'MERCHANT_PROFILE_READ',
    'PAYMENTS_WRITE',
    'PAYMENTS_WRITE_IN_PERSON',
    ...(withAppFee ? ['PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS'] : []),
  ];
}

// Square recommends renewing access tokens every 7 days or less (they last 30).
export const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function squareConfig(env = process.env) {
  // Exactly one of the two, so a typo can't quietly send production sellers to the sandbox.
  const environment = env.SQUARE_ENVIRONMENT;
  if (environment !== 'sandbox' && environment !== 'production') {
    throw new Error('SQUARE_ENVIRONMENT must be "sandbox" or "production"');
  }
  const applicationId = env.SQUARE_APPLICATION_ID;
  const applicationSecret = env.SQUARE_APPLICATION_SECRET;
  if (!applicationId || !applicationSecret) {
    throw new Error('SQUARE_APPLICATION_ID / SQUARE_APPLICATION_SECRET not configured');
  }
  return {
    environment,
    applicationId,
    applicationSecret,
    baseUrl: environment === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com',
  };
}

// The Square page where the seller signs in (or signs up) and allows Urban Garage Sales to take
// payments for them. Square sends them back to the redirect URL registered in the Developer
// Console with ?code&state (or ?error&state).
export function buildAuthorizeUrl(state, config = squareConfig()) {
  const url = new URL('/oauth2/authorize', config.baseUrl);
  url.searchParams.set('client_id', config.applicationId);
  url.searchParams.set('scope', SELLER_SCOPES.join(' '));
  // Production must use session=false so sellers with several Square accounts pick the right one.
  url.searchParams.set('session', 'false');
  url.searchParams.set('state', state);
  return url.toString();
}

// ---------- Token encryption ----------
// Square requires stored OAuth tokens to be encrypted. AES-256-GCM with a key that only the API
// has (SQUARE_TOKEN_ENCRYPTION_KEY: 32 random bytes, base64).

function encryptionKey(env = process.env) {
  const key = Buffer.from(env.SQUARE_TOKEN_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) {
    throw new Error('SQUARE_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  return key;
}

export function encryptToken(plain, env = process.env) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(env), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function decryptToken(sealed, env = process.env) {
  const [version, iv, tag, data] = String(sealed || '').split('.');
  if (version !== 'v1' || !iv || !tag || !data) {
    throw new Error('Stored Square token is unreadable');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(env), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// ---------- Calls to Square ----------

export class SquareApiError extends Error {
  constructor(status, errors) {
    const first = errors?.[0];
    super(`Square API ${status}: ${first?.code || 'ERROR'} ${first?.detail || ''}`.trim());
    this.status = status;
    this.errors = errors || [];
  }

  // The token was revoked, expired or lacks a permission.
  get isAuthError() {
    return this.status === 401 || this.errors.some((e) => e.category === 'AUTHENTICATION_ERROR');
  }
}

// One Square request. `auth` is a Bearer access token, or { client: secret } for RevokeToken.
export async function squareRequest(path, { method = 'GET', auth, body, config = squareConfig(), fetchImpl = fetch } = {}) {
  const headers = { 'Square-Version': SQUARE_VERSION, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (typeof auth === 'string') headers.Authorization = `Bearer ${auth}`;
  else if (auth?.client) headers.Authorization = `Client ${auth.client}`;

  const response = await fetchImpl(new URL(path, config.baseUrl), {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // OAuth endpoints answer { message, type } instead of { errors: [...] }.
    const errors = data.errors || [{ code: data.type || 'ERROR', detail: data.message, category: response.status === 401 ? 'AUTHENTICATION_ERROR' : undefined }];
    throw new SquareApiError(response.status, errors);
  }
  return data;
}

// Exchanges the code Square sent back for the seller's access and refresh tokens.
export function obtainTokenFromCode(code, options = {}) {
  const config = options.config || squareConfig();
  return squareRequest('/oauth2/token', {
    ...options,
    config,
    method: 'POST',
    body: { client_id: config.applicationId, client_secret: config.applicationSecret, code, grant_type: 'authorization_code' },
  });
}

// A new access token from the seller's refresh token (code flow refresh tokens are reusable).
// `scopes` and `shortLived` make a limited 24-hour token for the phone.
export function refreshAccessToken(refreshToken, { scopes, shortLived, ...options } = {}) {
  const config = options.config || squareConfig();
  return squareRequest('/oauth2/token', {
    ...options,
    config,
    method: 'POST',
    body: {
      client_id: config.applicationId,
      client_secret: config.applicationSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...(scopes ? { scopes } : {}),
      ...(shortLived ? { short_lived: true } : {}),
    },
  });
}

// Ends Urban Garage Sales' access to a Square account (every token for it). By merchant ID, so it
// works even when the stored access token has expired or can't be read.
export function revokeAuthorization(merchantId, options = {}) {
  const config = options.config || squareConfig();
  return squareRequest('/oauth2/revoke', {
    ...options,
    config,
    method: 'POST',
    auth: { client: config.applicationSecret },
    body: { client_id: config.applicationId, merchant_id: merchantId },
  });
}

// ---------- Rules about the seller's Square account ----------

// The Square location card payments are taken at: an active Australian location that can process
// cards, preferring the merchant's main location. Null if there isn't one.
export function pickPaymentLocation(locations, mainLocationId) {
  const usable = (locations || []).filter((l) => l.status === 'ACTIVE' &&
    l.country === 'AU' && l.currency === 'AUD' &&
    (l.capabilities || []).includes('CREDIT_CARD_PROCESSING'));
  return usable.find((l) => l.id === mainLocationId) || usable[0] || null;
}

// True when the stored token should be renewed now: older than 7 days, or within 7 days of expiry.
export function needsRefresh({ refreshedAtMs, expiresAtMs }, now = Date.now()) {
  if (!Number.isFinite(refreshedAtMs) || now - refreshedAtMs >= REFRESH_AFTER_MS) return true;
  return !Number.isFinite(expiresAtMs) || expiresAtMs - now <= REFRESH_AFTER_MS;
}

// How long after approval a payment can be taken, and the clock difference allowed between our
// server and Square's.
export const ATTEMPT_LIFETIME_MS = 60 * 60 * 1000;
const CLOCK_SKEW_MS = 2 * 60 * 1000;

// Square payment IDs: letters, digits, _ and - (used in a Firestore document ID and a URL path).
const PAYMENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function isSquarePaymentId(value) {
  return typeof value === 'string' && PAYMENT_ID.test(value);
}

/**
 * Checks a payment, as Square reports it, against the attempt the server approved before the
 * phone took it. Throws an HttpError explaining the first mismatch.
 * @param {any} payment Square Payment object (GET /v2/payments/{id})
 * @param {{ referenceId: string, locationId: string, amountCents: number, appFeeCents: number, createdAtMs: number }} attempt
 */
export function assertPaymentMatchesAttempt(payment, attempt) {
  if (!payment) {
    throw new HttpError(404, 'Square has no record of this payment');
  }
  if (payment.reference_id !== attempt.referenceId) {
    throw new HttpError(403, 'This payment was not started for this sale');
  }
  if (payment.location_id !== attempt.locationId) {
    throw new HttpError(403, 'This payment was taken at a different Square location');
  }
  if (payment.status !== 'COMPLETED') {
    throw new HttpError(409, `Payment has not completed (status: ${payment.status || 'unknown'})`);
  }
  // A card tapped on the phone, really captured: not a cash or "other" payment recorded in Square,
  // a keyed-in card, or a card authorisation that was never taken.
  if (payment.source_type !== 'CARD' || payment.card_details?.status !== 'CAPTURED' ||
      payment.card_details?.entry_method !== 'CONTACTLESS') {
    throw new HttpError(409, 'Only Tap to Pay card payments can be recorded here');
  }
  if ((payment.refunded_money?.amount || 0) > 0) {
    throw new HttpError(409, 'This payment has been refunded');
  }
  // Taken after the sale was approved, and within the hour, so an old approval can't be paired
  // with an unrelated payment.
  const createdMs = Date.parse(payment.created_at);
  if (!Number.isFinite(createdMs) || !Number.isFinite(attempt.createdAtMs) ||
      createdMs < attempt.createdAtMs - CLOCK_SKEW_MS || createdMs > attempt.createdAtMs + ATTEMPT_LIFETIME_MS) {
    throw new HttpError(409, 'This payment was not taken for this sale');
  }
  if (payment.amount_money?.currency !== 'AUD' || payment.amount_money?.amount !== attempt.amountCents) {
    throw new HttpError(409, 'The amount paid does not match the sale');
  }
  const feeCents = payment.app_fee_money?.amount ?? 0;
  if (feeCents !== attempt.appFeeCents) {
    throw new HttpError(409, 'The card fee on this payment does not match the sale');
  }
}

// Square's processing fee on a payment in cents (positive), or null while Square hasn't added it.
export function processingFeeCents(payment) {
  const fees = payment?.processing_fee;
  if (!Array.isArray(fees) || fees.length === 0) return null;
  return Math.abs(fees.reduce((sum, fee) => sum + (fee.amount_money?.amount || 0), 0));
}
