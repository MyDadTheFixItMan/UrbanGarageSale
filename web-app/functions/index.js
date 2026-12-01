// Cloud Functions (2nd gen) in australia-southeast1 (Sydney), next to the Firestore database in
// Melbourne. Callables take (request) with request.data and request.auth.
const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const { Anthropic } = require('@anthropic-ai/sdk');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue, FieldPath, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const sgMail = require('@sendgrid/mail');
const {
    isDocId, recentlySignedIn, isRole, emailText, approvalEmailHtml, rejectionEmailHtml, editRefusedEmailHtml, contactResponseEmailHtml, listingPhotoPaths, unusedPhotoPaths, melbourneDate, completedPhotoCutoff, COMPLETED_PHOTO_DAYS, UNPAID_STATUSES, DRAFT_LIFETIME_MS,
    isUnpaidListing, isExpiredDraft, refundablePayments, legacyStripePayments, storagePathFromUrl, SUPPORT_EMAIL, checkoutRedirectUrl,
    adminNoticeEmailHtml,
} = require('./lib/helpers');
const square = require('./lib/square');
const { createListingPayments, CheckoutLimitError } = require('./lib/listingPayments');
const listingReview = require('./lib/listingReview');
const { publicListing, listingAddress } = require('./lib/publicListing');
const freeCodes = require('./lib/freeListingCodes');
const indexNow = require('./lib/indexNow');
const weekly = require('./lib/weeklyEmail');

const REGION = 'australia-southeast1';
const TIME_ZONE = 'Australia/Melbourne';
setGlobalOptions({ region: REGION, maxInstances: 10 });

initializeApp();
const db = getFirestore();
const auth = getAuth();

// Secrets live in Google Secret Manager (firebase functions:secrets:set NAME) and are only
// exposed to the functions that declare them.
//
// App Check: callables refuse requests without a valid App Check token when
// ENFORCE_APP_CHECK=true in functions/.env (read at deploy time). Turn on only after the
// website (and the mobile app, if it calls these) sends tokens.
const ENFORCE_APP_CHECK = process.env.ENFORCE_APP_CHECK === 'true';
const callable = (secrets, handler) => onCall({ secrets, enforceAppCheck: ENFORCE_APP_CHECK }, handler);

// Square takes the listing fees (lib/square.js). Functions that talk to Square declare these.
const SQUARE_SECRETS = ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID', 'SQUARE_ENVIRONMENT'];
let squareClient = null;

// This Firebase project's ID (set by the Functions runtime).
function firebaseProjectId() {
    if (process.env.GCLOUD_PROJECT) return process.env.GCLOUD_PROJECT;
    try {
        return JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
    } catch {
        return undefined;
    }
}

// The Square client. Fails closed: the live project must use Square production and every other
// project the sandbox (lib/square.js environmentProblem), so staging can never take real money.
function getSquare() {
    if (!squareClient) {
        const config = square.squareConfig();
        if (!config) {
            throw new HttpsError('failed-precondition', 'Payments are not configured');
        }
        const problem = square.environmentProblem(config, firebaseProjectId());
        if (problem) {
            logger.error(`Square not used: ${problem}`);
            throw new HttpsError('failed-precondition', 'Payments are not configured');
        }
        squareClient = square.createSquareClient(config);
    }
    return squareClient;
}

// Logs a failed Square call without the request or response details (only the message and status).
function logSquareError(what, error) {
    logger.error(`${what}: ${error?.message}`, { status: error?.status ?? null });
}

// Emails the admin about something that needs doing by hand.
async function emailAdmin(subject, lines) {
    const sent = await sendEmail({ to: ADMIN_REVIEW_EMAIL, subject, html: adminNoticeEmailHtml({ heading: subject, lines, siteUrl: APP_URL }) });
    if (!sent) logger.warn(`Email not sent (SendGrid not configured). Admin notice: ${subject}`);
    return sent;
}

// Returns false (and sends nothing) when SendGrid isn't configured. Secret Manager can't hold an
// empty value, so projects without email (e.g. staging) set the secret to "not-configured".
// Every email goes out from "Urban Garage Sales", replies go to SUPPORT_EMAIL, and a plain-text copy is
// made from the HTML (lib/helpers.js emailLayout gives every email the same look).
async function sendEmail(message) {
    const key = process.env.SENDGRID_API_KEY;
    if (!key || key === 'not-configured') return false;
    sgMail.setApiKey(key);
    await sgMail.send({
        from: { email: FROM_EMAIL, name: 'Urban Garage Sales' },
        replyTo: SUPPORT_EMAIL,
        text: emailText(message.html),
        ...message,
    });
    return true;
}

// Listing fee in cents (AUD). Must match LISTING_FEE_AUD in web-app/src/lib/pricing.js.
const LISTING_FEE_CENTS = 1000;
// Public URL of the web app, used for the checkout's return address and email links (e.g. https://urbangaragesales.com.au).
const APP_URL = process.env.APP_URL;
const FROM_EMAIL = process.env.SENDGRID_FROM_EMAIL || 'notification@urbangaragesales.com.au';

// Automatic listing check by Claude, set by CLAUDE_REVIEW_MODE in functions/.env:
//   off    - no check; the admin approves every listing as before
//   advise - Claude checks every listing and emails its verdict to the admin, who still approves
//   auto   - listings Claude passes go live; the rest are emailed to the admin for review
// Claude never rejects a listing: rejecting refunds the fee, so a person decides that.
const REVIEW_MODE = ['off', 'advise', 'auto'].includes(process.env.CLAUDE_REVIEW_MODE) ? process.env.CLAUDE_REVIEW_MODE : 'off';
const REVIEW_MODEL = process.env.CLAUDE_REVIEW_MODEL || 'claude-opus-5-5';
const ADMIN_REVIEW_EMAIL = process.env.ADMIN_REVIEW_EMAIL || 'admin@urbangaragesales.com.au';
// Firestore triggers run next to the database (Melbourne), not in REGION.
const DATABASE_REGION = 'australia-southeast2';

// Per-user rate limit (fixed one-minute window counted in Firestore, so it holds across
// instances). Counters expire through the TTL policy on rateLimits.expiresAt.
async function rateLimit(uid, action, perMinute) {
    const windowId = Math.floor(Date.now() / 60000);
    const ref = db.collection('rateLimits').doc(`${action}_${uid}_${windowId}`);
    const count = await db.runTransaction(async (tx) => {
        const n = ((await tx.get(ref)).data()?.n ?? 0) + 1;
        tx.set(ref, { n, expiresAt: Timestamp.fromMillis(Date.now() + 120000) });
        return n;
    });
    if (count > perMinute) {
        throw new HttpsError('resource-exhausted', 'Too many requests. Please wait a minute and try again.');
    }
}

function requireAuth(request) {
    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'User must be authenticated');
    }
    return request.auth;
}

// Admin actions need the `admin` custom claim (set only by setUserRole or
// scripts/sync-admin-claims.mjs) and a session that passed the SMS second factor.
function requireAdmin(request) {
    const { uid, token } = requireAuth(request);
    if (!token?.firebase?.sign_in_second_factor) {
        throw new HttpsError('permission-denied', 'Sign in with two-factor authentication to use admin features');
    }
    if (token.admin !== true) {
        throw new HttpsError('permission-denied', 'Admin access required');
    }
    return uid;
}

function requireDocId(value, name) {
    if (!isDocId(value)) {
        throw new HttpsError('invalid-argument', `A valid ${name} is required`);
    }
    return value;
}

// Append-only record of admin actions. Clients can't read or write auditLog (firestore.rules).
function audit(action, by, details) {
    return db.collection('auditLog').add({ action, by, ...details, at: FieldValue.serverTimestamp() });
}

async function getOwnedListing(saleId, uid) {
    requireDocId(saleId, 'sale ID');
    const snap = await db.collection('garageSales').doc(saleId).get();
    if (!snap.exists || snap.data().user_id !== uid) {
        throw new HttpsError('permission-denied', 'Listing not found');
    }
    return snap;
}

// Deletes Storage files, ignoring ones that are already gone.
async function deleteStorageFiles(paths) {
    const bucket = getStorage().bucket();
    await Promise.all(paths.map((path) => bucket.file(path).delete({ ignoreNotFound: true })));
}

// Listing fees through Square (lib/listingPayments.js).
const listingPayments = createListingPayments({ db, FieldValue, getSquare, logger, feeCents: LISTING_FEE_CENTS, notifyAdmin: emailAdmin });

// ---------------------------------------------------------------------------
// Listing fees
// ---------------------------------------------------------------------------

// Start a Square checkout for the listing fee and return its address. The website and the iPhone
// app both open it with openCheckout (web-app/src/lib/nativeApp.js).
exports.createListingCheckout = callable(SQUARE_SECRETS, async (request) => {
    const { uid } = requireAuth(request);
    await rateLimit(uid, 'createListingCheckout', 10);
    // True when the checkout was started from the iPhone app (web-app/src/lib/nativeApp.js).
    const fromApp = request.data?.app;
    if (fromApp !== undefined && typeof fromApp !== 'boolean') {
        throw new HttpsError('invalid-argument', 'app must be true or false');
    }
    const listing = await getOwnedListing(request.data?.saleId, uid);
    const listingData = listing.data();

    if (!APP_URL) {
        throw new HttpsError('failed-precondition', 'APP_URL is not configured');
    }
    if (!isUnpaidListing(listingData)) {
        throw new HttpsError('failed-precondition', 'This listing has already been paid for or has ended');
    }
    getSquare(); // Says "Payments are not configured" before anything changes.

    // Restart the unpaid clock, so cleanupExpiredDrafts can't delete the listing mid-payment.
    await listing.ref.update({ draft_expires_at: new Date(Date.now() + DRAFT_LIFETIME_MS).toISOString() });

    try {
        const user = await auth.getUser(uid);
        const url = await listingPayments.startCheckout({
            saleId: listing.id,
            userId: uid,
            title: listingData.title,
            email: user.email,
            redirectUrl: checkoutRedirectUrl(APP_URL, listing.id, fromApp === true),
        });
        return { url };
    } catch (error) {
        if (error instanceof CheckoutLimitError) {
            throw new HttpsError('resource-exhausted', "You've started a lot of payments for this listing today. Please try again tomorrow, or contact us if you need help.");
        }
        logSquareError('Square checkout error', error);
        throw new HttpsError('internal', 'Failed to create checkout');
    }
});

// When the seller comes back to the Payment page from the Square checkout: check with Square
// whether they paid, and record it. Only the listing ID comes from the browser.
exports.verifyListingPayment = callable([...SQUARE_SECRETS, 'SENDGRID_API_KEY'], async (request) => {
    const { uid } = requireAuth(request);
    await rateLimit(uid, 'verifyListingPayment', 20);
    const listing = await getOwnedListing(request.data?.saleId, uid);
    getSquare();

    try {
        return await listingPayments.verifyReturn({ saleId: listing.id, userId: uid });
    } catch (error) {
        logSquareError(`Square payment check failed for listing ${listing.id}`, error);
        throw new HttpsError('unavailable', "We couldn't check your payment just now. Please refresh the page to try again.");
    }
});

// The address Square sends webhooks to, which is part of what it signs. SQUARE_WEBHOOK_URL in
// functions/.env overrides it if the subscription uses a different address for this function.
function squareWebhookUrl() {
    if (process.env.SQUARE_WEBHOOK_URL) return process.env.SQUARE_WEBHOOK_URL;
    const projectId = firebaseProjectId();
    return projectId ? `https://${REGION}-${projectId}.cloudfunctions.net/squareWebhook` : null;
}

// Square webhook: records listing payments even if the seller closes the browser before coming
// back to the site (always, in the iPhone app). Subscribe it in the Square Developer Console to
// payment.created, payment.updated and refund.updated. Notifications without a valid signature
// are refused.
exports.squareWebhook = onRequest({ secrets: [...SQUARE_SECRETS, 'SQUARE_WEBHOOK_SIGNATURE_KEY', 'SENDGRID_API_KEY'] }, async (req, res) => {
    const status = await listingPayments.handleWebhookRequest({
        method: req.method,
        rawBody: req.rawBody,
        signature: req.headers['x-square-hmacsha256-signature'],
        signatureKey: process.env.SQUARE_WEBHOOK_SIGNATURE_KEY,
        notificationUrl: squareWebhookUrl(),
    });
    res.status(status).send(status === 200 ? 'OK' : 'Not processed');
});

// ---------------------------------------------------------------------------
// Free listing codes
// ---------------------------------------------------------------------------
// One-use codes an admin sends a person so they can publish one listing without paying
// (lib/freeListingCodes.js). freeListingCodes/{code} is written only by these functions; admins
// can read it (firestore.rules), so the Settings tab lists who was sent a code and whether it
// was used.

const freeCodeRef = (code) => db.collection('freeListingCodes').doc(code);

// Firestore's ALREADY_EXISTS error code, which create() throws if the document is there.
const ALREADY_EXISTS = 6;

// Saves a new code under a fresh random value. A clash with an existing code is very unlikely,
// and create() refuses one rather than overwrite it, so another value is tried.
async function saveNewFreeCode(fields) {
    for (let attempt = 1; ; attempt++) {
        const code = freeCodes.newFreeListingCode();
        try {
            await freeCodeRef(code).create({ code, ...fields });
            return code;
        } catch (error) {
            if (error.code !== ALREADY_EXISTS || attempt >= 5) throw error;
        }
    }
}

// Make a code, and email it to the person when an address is given (admin only). The code is
// returned either way, so the admin can also copy it or text it.
exports.createFreeListingCode = callable(['SENDGRID_API_KEY'], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'createFreeListingCode', 20);
    const input = freeCodes.freeListingCodeRequest(request.data, melbourneDate());
    if (input.error) {
        throw new HttpsError('invalid-argument', input.error);
    }

    const code = await saveNewFreeCode({
        status: 'unused',
        recipient_name: input.name,
        recipient_email: input.email,
        note: input.note,
        expires_on: input.expiresOn,
        created_by: adminUid,
        created_at: FieldValue.serverTimestamp(),
    });
    // The person's details stay on the code only, where deleteUser can remove them.
    await audit('createFreeListingCode', adminUid, { code });

    // The code exists whether or not the email goes out, so a failed send isn't an error.
    let emailed = false;
    if (input.email) {
        try {
            emailed = await sendEmail({
                to: input.email,
                subject: 'Your free garage sale listing code',
                html: freeCodes.freeListingCodeEmailHtml({ code, name: input.name, note: input.note, expiresOn: input.expiresOn, siteUrl: APP_URL }),
            });
            if (emailed) await freeCodeRef(code).update({ emailed_at: FieldValue.serverTimestamp() });
            else logger.warn(`Free listing code ${code} not emailed (SendGrid not configured)`);
        } catch (error) {
            logger.error(`Free listing code email failed for ${code}: ${error.message}`);
        }
    }
    return { code, emailed, expiresOn: input.expiresOn };
});

// Stop an unused code from working (admin only).
exports.cancelFreeListingCode = callable([], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'cancelFreeListingCode', 30);
    const code = freeCodes.normaliseFreeListingCode(request.data?.code);
    if (!code) {
        throw new HttpsError('invalid-argument', 'A valid code is required');
    }

    await db.runTransaction(async (tx) => {
        const snap = await tx.get(freeCodeRef(code));
        if (!snap.exists) {
            throw new HttpsError('not-found', 'Code not found');
        }
        if (snap.data().status !== 'unused') {
            throw new HttpsError('failed-precondition', 'Only a code that has not been used can be cancelled');
        }
        tx.update(snap.ref, { status: 'cancelled', cancelled_by: adminUid, cancelled_at: FieldValue.serverTimestamp() });
    });
    await audit('cancelFreeListingCode', adminUid, { code });
    return { success: true };
});

// Checks and redeeming share one per-user limit, so codes can't be guessed by trying many.
const FREE_CODE_TRIES_PER_MINUTE = 10;

// Whether a code can be used, so the listing form can say so before the listing is saved. Doesn't
// use the code up.
exports.checkFreeListingCode = callable([], async (request) => {
    const { uid } = requireAuth(request);
    await rateLimit(uid, 'freeListingCode', FREE_CODE_TRIES_PER_MINUTE);
    const code = freeCodes.normaliseFreeListingCode(request.data?.code);
    const snap = code ? await freeCodeRef(code).get() : null;
    const problem = freeCodes.freeListingCodeProblem(snap?.exists ? snap.data() : null, melbourneDate());
    if (problem) {
        throw new HttpsError('failed-precondition', problem);
    }
    return { code, expiresOn: snap.data().expires_on ?? null };
});

// Publish one of the seller's unpaid listings with a code: the listing joins the approval queue
// just as a paid one does, a $0 payment records the code, and the code can't be used again. All
// three happen in one transaction, so one code can never publish two listings.
exports.redeemFreeListingCode = callable([], async (request) => {
    const { uid, token } = requireAuth(request);
    // Publishing needs 2FA and a session that passed it, as creating a listing does (firestore.rules).
    if (!token?.firebase?.sign_in_second_factor || token.two_fa_enabled !== true) {
        throw new HttpsError('permission-denied', 'Sign in with two-factor authentication to publish a listing');
    }
    await rateLimit(uid, 'freeListingCode', FREE_CODE_TRIES_PER_MINUTE);
    const saleId = requireDocId(request.data?.saleId, 'sale ID');
    const code = freeCodes.normaliseFreeListingCode(request.data?.code);
    if (!code) {
        throw new HttpsError('failed-precondition', freeCodes.freeListingCodeProblem(null, melbourneDate()));
    }

    const listingRef = db.collection('garageSales').doc(saleId);
    const paymentRef = db.collection('payments').doc();
    await db.runTransaction(async (tx) => {
        const [codeSnap, listing] = await Promise.all([tx.get(freeCodeRef(code)), tx.get(listingRef)]);
        const problem = freeCodes.freeListingCodeProblem(codeSnap.exists ? codeSnap.data() : null, melbourneDate());
        if (problem) {
            throw new HttpsError('failed-precondition', problem);
        }
        if (!listing.exists || listing.data().user_id !== uid) {
            throw new HttpsError('permission-denied', 'Listing not found');
        }
        if (!isUnpaidListing(listing.data())) {
            throw new HttpsError('failed-precondition', 'This listing has already been paid for or has ended');
        }
        // The nightly job ends a sale by its end date, so a listing without dates can't go live.
        if (!listing.data().start_date || !listing.data().end_date) {
            throw new HttpsError('failed-precondition', 'Please add your sale dates before publishing');
        }

        tx.update(codeSnap.ref, { status: 'used', used_by: uid, used_for: saleId, used_at: FieldValue.serverTimestamp() });
        tx.update(listingRef, { status: 'pending_approval', payment_status: 'completed', draft_expires_at: null });
        tx.set(paymentRef, {
            garage_sale_id: saleId,
            user_id: uid,
            user_email: token.email || null,
            amount: 0,
            currency: 'AUD',
            status: 'completed',
            payment_method: 'free_code',
            free_listing_code: code,
            created_at: FieldValue.serverTimestamp(),
        });
    });
    return { success: true };
});

// Makes the code a rejected listing used good for another listing, as rejecting a paid listing
// refunds its fee. Returns the code, or null if the listing didn't use one (or it was already
// given back).
async function returnFreeCode(payment, saleId) {
    const code = payment.free_listing_code;
    if (payment.payment_method !== 'free_code' || payment.status !== 'completed' || typeof code !== 'string' || !isDocId(code)) {
        return null;
    }
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(freeCodeRef(code));
        if (!snap.exists || snap.data().status !== 'used' || snap.data().used_for !== saleId) return null;
        tx.update(snap.ref, {
            status: 'unused',
            used_by: FieldValue.delete(),
            used_for: FieldValue.delete(),
            used_at: FieldValue.delete(),
            returned_at: FieldValue.serverTimestamp(),
        });
        tx.update(db.collection('payments').doc(payment.id), { status: 'refunded', refunded_at: FieldValue.serverTimestamp() });
        return code;
    });
}

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------

// Listings don't store the seller's email (they are public); look it up from their account.
async function sellerEmail(sellerId) {
    return (await auth.getUser(sellerId).catch(() => null))?.email;
}

// Tells the seller their listing (or their changes to it) went live. Returns whether it was sent.
async function emailApproval(saleId, listing) {
    const to = await sellerEmail(listing.user_id);
    if (!to) {
        throw new HttpsError('not-found', 'Seller has no email address');
    }
    const sent = await sendEmail({
        to,
        subject: 'Your garage sale is live!',
        html: approvalEmailHtml({ title: listing.title, saleId, siteUrl: APP_URL }),
    });
    if (!sent) logger.warn(`Email not sent (SendGrid not configured). Approval for listing ${saleId}`);
    return sent;
}

// Send listing-approved email (admin only)
exports.sendApprovalEmail = callable(['SENDGRID_API_KEY'], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'sendApprovalEmail', 60);

    const saleId = requireDocId(request.data?.saleId, 'sale ID');
    const listing = await db.collection('garageSales').doc(saleId).get();
    if (!listing.exists || !listing.data().user_id) {
        throw new HttpsError('not-found', 'Listing not found');
    }
    const sent = await emailApproval(saleId, listing.data());
    if (!sent) {
        return { success: true, message: 'Email service not configured' };
    }
    return { success: true, message: 'Approval notification sent' };
});

// Tells the seller why their listing was rejected. Returns whether the email went out. Never
// throws: the rejection and any refund have already happened, and the reason is on their profile.
// `freeCode` is the free listing code the listing used, which the rejection gave back.
// `refundState` is how far the refund got (rejectionEmailHtml).
async function emailRejection(saleId, listing, reason, refunded, freeCode, refundState) {
    try {
        const to = listing.user_id ? await sellerEmail(listing.user_id) : null;
        if (!to) {
            logger.warn(`Rejection email not sent: no seller email for listing ${saleId}`);
            return false;
        }
        const sent = await sendEmail({
            to,
            subject: "Your garage sale listing wasn't approved",
            html: rejectionEmailHtml({ title: listing.title, reason, refunded, refundState, freeCode, siteUrl: APP_URL }),
        });
        if (!sent) logger.warn(`Email not sent (SendGrid not configured). Rejection of listing ${saleId}`);
        return sent;
    } catch (error) {
        logger.error(`Rejection email failed for listing ${saleId}: ${error.message}`);
        return false;
    }
}

// Reject a listing, refund its listing fee and tell the seller why (admin only). The Terms promise
// a refund when a listing is rejected.
exports.rejectListing = callable([...SQUARE_SECRETS, 'SENDGRID_API_KEY'], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'rejectListing', 30);

    const saleId = requireDocId(request.data?.saleId, 'sale ID');
    const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 1000) : '';
    if (!reason) {
        throw new HttpsError('invalid-argument', 'A reason is required');
    }

    const listingRef = db.collection('garageSales').doc(saleId);
    const listing = await listingRef.get();
    if (!listing.exists) {
        throw new HttpsError('not-found', 'Listing not found');
    }
    if (listing.data().status !== 'pending_approval') {
        throw new HttpsError('failed-precondition', 'Only listings awaiting approval can be rejected');
    }

    const paymentSnap = await db.collection('payments').where('garage_sale_id', '==', saleId).get();
    const payments = paymentSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const refunds = [];
    for (const payment of refundablePayments(payments)) {
        const result = await listingPayments.refundRecord(payment.id, saleId);
        refunds.push({ paymentId: payment.id, status: result.status, refundIds: result.refunds.map((r) => r.refund_id), amount: payment.amount });
    }
    // Fees paid through Stripe before the move to Square need a refund by hand.
    const stripePayments = legacyStripePayments(payments);
    const manualRefunds = stripePayments.map((payment) => payment.id);
    if (manualRefunds.length) {
        logger.warn(`Listing ${saleId} rejected: refund Stripe payments ${manualRefunds.join(', ')} by hand`);
        try {
            await emailAdmin('Stripe refund needed by hand', [
                `Listing ${saleId} was rejected, and its listing fee was paid through Stripe before the move to Square.`,
                ...stripePayments.map((p) => `Payment ${p.id}: A$${Number(p.amount || 0).toFixed(2)}, Stripe transaction ${p.transaction_id || 'unknown'}.`),
                'Refund it in the Stripe Dashboard (search for the transaction ID). The seller has been told their refund is being arranged.',
            ]);
        } catch (error) {
            logger.error(`Stripe refund email failed for listing ${saleId}: ${error.message}`);
        }
    }
    // How far the refund got, for the seller's email: by hand if anything needs doing by hand.
    let refundState = 'started';
    if (manualRefunds.length || refunds.some((r) => r.status === 'refund_failed')) refundState = 'arranged';
    else if (refunds.length && refunds.every((r) => r.status === 'refunded')) refundState = 'completed';
    // A listing published with a free listing code gets the code back instead.
    const returnedCodes = (await Promise.all(payments.map((payment) => returnFreeCode(payment, saleId)))).filter(Boolean);

    await listingRef.update({
        status: 'rejected',
        rejection_reason: reason,
        ...(refunds.length || returnedCodes.length || manualRefunds.length ? { payment_status: 'refunded' } : {}),
    });
    await audit('rejectListing', adminUid, { saleId, reason, refunds, returnedCodes, manualRefunds });

    const refunded = refunds.reduce((total, r) => total + (r.amount || 0), 0);
    const emailed = await emailRejection(saleId, listing.data(), reason, refunded, returnedCodes[0], refundState);
    return { success: true, refunded, refundState, manualRefunds: manualRefunds.length, returnedCodes, emailed };
});

// Refuse a seller's changes to their live listing and tell them why (admin only). The listing
// stays live as it was approved, so no refund is due.
// The fields an edit replaces on its live listing.
function editChanges(edit, listing) {
    return {
        title: edit.title,
        description: edit.description ?? '',
        sale_type: edit.sale_type ?? listing.sale_type ?? 'garage_sale',
        photos: edit.photos ?? [],
        thumbnails: edit.thumbnails ?? [],
    };
}

// Puts a seller's changes live on their listing, then deletes the photos the change left unused.
// `accept`, if given, sees the listing as it would be after the edit and can decline (returns
// false); the edit then stays waiting and this returns false.
async function applyListingEdit(saleId, accept) {
    const editRef = db.collection('listingEdits').doc(saleId);
    const listingRef = db.collection('garageSales').doc(saleId);

    const result = await db.runTransaction(async (tx) => {
        const [edit, listing] = await Promise.all([tx.get(editRef), tx.get(listingRef)]);
        if (!edit.exists || edit.data().status !== 'pending') {
            throw new HttpsError('failed-precondition', 'Only changes awaiting approval can be approved');
        }
        if (!listing.exists || listing.data().status !== 'active') {
            throw new HttpsError('failed-precondition', 'The listing is no longer live');
        }
        const changes = editChanges(edit.data(), listing.data());
        const after = { ...listing.data(), ...changes };
        if (accept && !accept(after)) return null;
        tx.update(listingRef, changes);
        tx.delete(editRef);
        return { before: listing.data(), after };
    });
    if (!result) return false;

    // The changes are live either way; a photo that can't be deleted only wastes space.
    try {
        await deleteStorageFiles(unusedPhotoPaths(result.before, result.after));
    } catch (error) {
        logger.warn(`Unused photos not deleted for listing ${saleId}: ${error.message}`);
    }
    return true;
}

// Put a seller's changes live on their listing (admin only). The admin's browser can't delete a
// seller's photos (storage.rules), so this runs here.
exports.approveListingEdit = callable([], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'approveListingEdit', 60);

    const saleId = requireDocId(request.data?.saleId, 'sale ID');
    await applyListingEdit(saleId);
    await audit('approveListingEdit', adminUid, { saleId });
    return { success: true };
});

exports.refuseListingEdit = callable(['SENDGRID_API_KEY'], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'refuseListingEdit', 30);

    const saleId = requireDocId(request.data?.saleId, 'sale ID');
    const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 1000) : '';
    if (!reason) {
        throw new HttpsError('invalid-argument', 'A reason is required');
    }

    const editRef = db.collection('listingEdits').doc(saleId);
    const edit = await editRef.get();
    if (!edit.exists || edit.data().status !== 'pending') {
        throw new HttpsError('failed-precondition', 'Only changes awaiting approval can be refused');
    }

    await editRef.update({ status: 'refused', refusal_reason: reason });
    await audit('refuseListingEdit', adminUid, { saleId, reason });

    let emailed = false;
    try {
        const listing = await db.collection('garageSales').doc(saleId).get();
        const to = await sellerEmail(edit.data().user_id);
        if (to) {
            emailed = await sendEmail({
                to,
                subject: "Your listing changes weren't approved",
                html: editRefusedEmailHtml({ title: listing.data()?.title, reason, siteUrl: APP_URL }),
            });
        }
        if (!emailed) logger.warn(`Refusal email not sent for listing ${saleId}`);
    } catch (error) {
        logger.error(`Refusal email failed for listing ${saleId}: ${error.message}`);
    }
    return { success: true, emailed };
});

// ---------------------------------------------------------------------------
// Automatic listing check (Claude)
// ---------------------------------------------------------------------------

let anthropic = null;
function getAnthropic() {
    if (!anthropic) {
        anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 240 * 1000 });
    }
    return anthropic;
}

const REVIEW_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
// Under the API's 5 MB per-image limit once base64 encoded. Photos are compressed to well under
// this when uploaded.
const MAX_REVIEW_PHOTO_BYTES = 3.5 * 1024 * 1024;

// The listing's photos, then its thumbnails, as image blocks for Claude, read from the seller's
// own folder in the site's own Storage bucket (photo URLs are written by the seller, so nothing
// else is fetched, and a URL into another bucket would show buyers a different file from the one
// checked). Throws if one can't be read.
async function reviewPhotoBlocks(listing) {
    const bucket = getStorage().bucket();
    const ownFolder = `listings/${listing.user_id}/`;
    const urls = [...(listing.photos || []), ...(listing.thumbnails || []).filter(Boolean)];
    return Promise.all(urls.map(async (url) => {
        const path = storagePathFromUrl(url, bucket.name);
        if (!path?.startsWith(ownFolder)) throw new Error("a photo isn't stored in the seller's folder");
        const file = bucket.file(path);
        const [metadata] = await file.getMetadata();
        if (!REVIEW_PHOTO_TYPES.includes(metadata.contentType)) throw new Error(`a photo is ${metadata.contentType}`);
        if (Number(metadata.size) > MAX_REVIEW_PHOTO_BYTES) throw new Error('a photo is too large to check');
        const [data] = await file.download();
        return { type: 'image', source: { type: 'base64', media_type: metadata.contentType, data: data.toString('base64') } };
    }));
}

// Claude's verdict on a listing: { decision: 'approve' | 'review', problems: [{ rule, reason }] }.
// Never throws; anything that goes wrong sends the listing to a person.
async function checkListing(saleId, listing) {
    const problems = listingReview.basicProblems(listing);
    if (problems.length) return { decision: 'review', problems };
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key || key === 'not-configured') {
        return { decision: 'review', problems: [{ rule: 'other', reason: 'The automatic check is not set up (no Claude API key).' }] };
    }
    try {
        const photos = await reviewPhotoBlocks(listing);
        const message = await getAnthropic().messages.create({
            model: REVIEW_MODEL,
            max_tokens: 16000,
            system: listingReview.SYSTEM_PROMPT,
            output_config: {
                effort: 'medium',
                format: { type: 'json_schema', schema: listingReview.VERDICT_SCHEMA },
            },
            messages: [{
                role: 'user',
                content: [{
                    type: 'text',
                    text: listingReview.listingText(listing, (listing.photos || []).length, (listing.thumbnails || []).filter(Boolean).length),
                }, ...photos],
            }],
        });
        return listingReview.readVerdict(message);
    } catch (error) {
        logger.error(`Automatic check failed for listing ${saleId}: ${error.message}`);
        return { decision: 'review', problems: [{ rule: 'other', reason: `The automatic check failed: ${error.message}` }] };
    }
}

// Records that this exact version of a listing or edit is being checked. Returns false if it
// already was, so a repeated trigger, or the write that approves it, never checks it twice.
// listingReviews is server-only: firestore.rules has no rule for it, so clients can't read it.
async function claimReview(reviewId, fingerprint, userId) {
    const ref = db.collection('listingReviews').doc(reviewId);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists && snap.data().fingerprint === fingerprint) return false;
        tx.set(ref, { fingerprint, user_id: userId, state: 'checking', started_at: FieldValue.serverTimestamp() });
        return true;
    });
}

// Saves the outcome, then emails the admin unless the listing went live (or changed while being
// checked, in which case the new version gets its own check).
async function finishReview({ reviewId, kind, saleId, listing, verdict, outcome }) {
    await db.collection('listingReviews').doc(reviewId).update({
        state: outcome,
        decision: verdict.decision,
        problems: verdict.problems,
        model: REVIEW_MODEL,
        mode: REVIEW_MODE,
        finished_at: FieldValue.serverTimestamp(),
    });
    if (outcome === 'approved') {
        await audit(kind === 'edit' ? 'claudeApproveListingEdit' : 'claudeApproveListing', 'claude', { saleId });
        try {
            await emailApproval(saleId, listing);
        } catch (error) {
            logger.error(`Approval email failed for listing ${saleId}: ${error.message}`);
        }
        return;
    }
    if (outcome !== 'waiting') return;
    try {
        const sent = await sendEmail({
            to: ADMIN_REVIEW_EMAIL,
            subject: `${kind === 'edit' ? 'Listing changes' : 'Listing'} to review: ${String(listing.title || 'untitled').replace(/\s+/g, ' ').slice(0, 80)}`,
            html: listingReview.adminReviewEmailHtml({
                kind,
                listing,
                verdict,
                adminUrl: `${APP_URL}/AdminDashboard`,
                siteUrl: APP_URL,
            }),
        });
        if (!sent) logger.warn(`Review email not sent (SendGrid not configured) for listing ${saleId}`);
    } catch (error) {
        logger.error(`Review email failed for listing ${saleId}: ${error.message}`);
    }
}

const reviewTrigger = (document, handler) => onDocumentWritten({
    document,
    region: DATABASE_REGION,
    secrets: ['ANTHROPIC_API_KEY', 'SENDGRID_API_KEY'],
    timeoutSeconds: 300,
    memory: '512MiB',
}, handler);

// Keeps publicListings, the copy of live listings without the street address that everyone but
// the seller reads, and listingAddresses, the street address signed-in users may read from 5am on
// the sale's first day (lib/publicListing.js), in step with garageSales. It copies the listing as
// it is now rather than as this event saw it, so retried or out-of-order events can't leave an
// old copy behind. scripts/sync-public-listings.mjs rebuilds both collections.
exports.syncPublicListing = onDocumentWritten({ document: 'garageSales/{saleId}', region: DATABASE_REGION }, async (event) => {
    const { saleId } = event.params;
    const listing = (await db.collection('garageSales').doc(saleId).get()).data();
    const copies = [
        [db.collection('publicListings').doc(saleId), publicListing(listing)],
        [db.collection('listingAddresses').doc(saleId), listingAddress(listing)],
    ];
    await Promise.all(copies.map(([ref, copy]) => (copy ? ref.set(copy) : ref.delete())));
});

// Tells Bing and DuckDuckGo (IndexNow, lib/indexNow.js) when a sale page appears, changes in a
// way visitors would see, or goes away, so new sales show up in their results within hours
// rather than at the next sitemap read. Off unless INDEXNOW_ENABLED=true in functions/.env, and
// only ever from the production project: until launch the firewall blocks the key file, and
// staging listings mustn't be announced. A failure is logged and emailed to the admin, not
// retried (the sitemap still covers the page, and retries would repeat the email).
const INDEXNOW_ENABLED = process.env.INDEXNOW_ENABLED === 'true';
const PRODUCTION_PROJECT = 'urbangaragesale';
exports.notifySearchEngines = onDocumentWritten({ document: 'garageSales/{saleId}', region: DATABASE_REGION, secrets: ['SENDGRID_API_KEY'] }, async (event) => {
    if (!INDEXNOW_ENABLED || process.env.GCLOUD_PROJECT !== PRODUCTION_PROJECT) return;
    const { saleId } = event.params;
    const urls = indexNow.changedPages(
        publicListing(event.data?.before?.data()),
        publicListing(event.data?.after?.data()),
        saleId,
    );
    if (!urls.length) return;
    try {
        const status = await indexNow.submitToIndexNow(urls);
        logger.info(`IndexNow accepted ${urls.length} page(s) for listing ${saleId} (HTTP ${status})`);
    } catch (error) {
        logger.error(`IndexNow submission failed for listing ${saleId}: ${error.message}`, { urls });
        try {
            const sent = await sendEmail({
                to: ADMIN_REVIEW_EMAIL,
                subject: 'IndexNow submission failed',
                html: indexNow.indexNowFailureEmailHtml({ saleId, urls, error: error.message }),
            });
            if (!sent) logger.warn('IndexNow failure email not sent (SendGrid not configured)');
        } catch (emailError) {
            logger.error(`IndexNow failure email failed: ${emailError.message}`);
        }
    }
});

// Photos are write-once and sellers can't delete them (storage.rules), so a seller can't swap
// the picture behind an approved listing. They are deleted here instead, once a listing or edit
// stops using them (photos removed, listing deleted, edit replaced or withdrawn), and only if
// none of the seller's other listings or edits still uses them.
async function deletePhotosNoLongerUsed(before, after) {
    const sellerId = before?.user_id;
    const dropped = unusedPhotoPaths(before, ...(after ? [after] : []));
    if (!sellerId || !dropped.length) return;
    const [sales, edits] = await Promise.all(['garageSales', 'listingEdits'].map((name) =>
        db.collection(name).where('user_id', '==', sellerId).select('user_id', 'photos', 'thumbnails').get()));
    const stillUsed = new Set([...sales.docs, ...edits.docs].flatMap((doc) => listingPhotoPaths(doc.data())));
    await deleteStorageFiles(dropped.filter((path) => !stillUsed.has(path)));
}

const photoCleanupTrigger = (document) => onDocumentWritten({ document, region: DATABASE_REGION, retry: true }, (event) =>
    deletePhotosNoLongerUsed(event.data?.before?.data(), event.data?.after?.data()));

exports.cleanUpListingPhotos = photoCleanupTrigger('garageSales/{saleId}');
exports.cleanUpListingEditPhotos = photoCleanupTrigger('listingEdits/{saleId}');

// Removes buyers' favourites of a listing once it stops being live: ended (by the seller or by
// expireListings), unpublished by an admin, or deleted. Only live listings can be saved, so a
// listing that was never live has none. Deleting is safe to repeat, so failed runs are retried.
// scripts/cleanup-orphaned-saved-listings.js clears ones left from before this existed.
exports.removeEndedFavourites = onDocumentWritten({ document: 'garageSales/{saleId}', region: DATABASE_REGION, retry: true }, async (event) => {
    const wasLive = event.data?.before?.data()?.status === 'active';
    const isLive = event.data?.after?.data()?.status === 'active';
    if (!wasLive || isLive) return;
    const removed = await deleteQueryInBatches(db.collection('savedListings').where('garage_sale_id', '==', event.params.saleId));
    if (removed) logger.info(`Removed ${removed} favourite(s) of ended listing ${event.params.saleId}`);
});

// Checks a listing each time it reaches, or is edited while awaiting, approval.
exports.reviewNewListing = reviewTrigger('garageSales/{saleId}', async (event) => {
    if (REVIEW_MODE === 'off') return;
    const listing = event.data?.after?.data();
    if (listing?.status !== 'pending_approval') return;
    const { saleId } = event.params;
    const reviewId = `listing_${saleId}`;
    const fingerprint = listingReview.reviewFingerprint(listing);
    if (!(await claimReview(reviewId, fingerprint, listing.user_id))) return;

    const verdict = await checkListing(saleId, listing);
    let outcome = 'waiting';
    if (REVIEW_MODE === 'auto' && verdict.decision === 'approve') {
        const listingRef = db.collection('garageSales').doc(saleId);
        outcome = await db.runTransaction(async (tx) => {
            const now = (await tx.get(listingRef)).data();
            if (now?.status !== 'pending_approval') return 'superseded';
            if (listingReview.reviewFingerprint(now) !== fingerprint) return 'superseded';
            tx.update(listingRef, { status: 'active' });
            return 'approved';
        });
    }
    await finishReview({ reviewId, kind: 'listing', saleId, listing, verdict, outcome });
});

// Checks a seller's changes to their live listing, as the listing would look with them.
exports.reviewListingEdit = reviewTrigger('listingEdits/{saleId}', async (event) => {
    if (REVIEW_MODE === 'off') return;
    const edit = event.data?.after?.data();
    if (edit?.status !== 'pending') return;
    const { saleId } = event.params;
    const live = (await db.collection('garageSales').doc(saleId).get()).data();
    if (live?.status !== 'active') return;
    const listing = { ...live, ...editChanges(edit, live) };
    const reviewId = `edit_${saleId}`;
    const fingerprint = listingReview.reviewFingerprint(listing);
    // The same changes sent again after a refusal are a new submission, so they're checked again.
    const submitted = edit.submitted_at?.toMillis?.() ?? '';
    if (!(await claimReview(reviewId, `${fingerprint}:${submitted}`, live.user_id))) return;

    const verdict = await checkListing(saleId, listing);
    let outcome = 'waiting';
    if (REVIEW_MODE === 'auto' && verdict.decision === 'approve') {
        try {
            const applied = await applyListingEdit(saleId, (after) => listingReview.reviewFingerprint(after) === fingerprint);
            outcome = applied ? 'approved' : 'superseded';
        } catch (error) {
            // Refused, withdrawn or no longer live while being checked.
            logger.info(`Checked edit to listing ${saleId} no longer applies: ${error.message}`);
            outcome = 'superseded';
        }
    }
    await finishReview({ reviewId, kind: 'edit', saleId, listing, verdict, outcome });
});

// Make a user an admin or a regular user (admin only). The role is a custom claim, which
// firestore.rules and requireAdmin() check without reading Firestore; users/{uid}.role mirrors
// it for display. Demoting revokes the user's sessions so they sign in again without the claim
// (an ID token already issued keeps working in Firestore rules until it expires, within an hour).
exports.setUserRole = callable([], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'setUserRole', 20);

    const userId = requireDocId(request.data?.userId, 'user ID');
    const role = request.data?.role;
    if (!isRole(role)) {
        throw new HttpsError('invalid-argument', 'Role must be "user" or "admin"');
    }
    if (userId === adminUid && role !== 'admin') {
        throw new HttpsError('failed-precondition', 'You cannot remove your own admin access');
    }

    let user;
    try {
        user = await auth.getUser(userId);
    } catch {
        throw new HttpsError('not-found', 'User not found');
    }
    await auth.setCustomUserClaims(userId, { ...(user.customClaims || {}), admin: role === 'admin' });
    if (role !== 'admin') {
        await auth.revokeRefreshTokens(userId);
    }
    await db.collection('users').doc(userId).set({ role }, { merge: true });
    await audit('setUserRole', adminUid, { userId, role });
    return { success: true };
});

// Email a reply to a contact-form message (admin only)
exports.sendContactResponseEmail = callable(['SENDGRID_API_KEY'], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'sendContactResponseEmail', 30);

    const { userEmail, userName, originalMessage, responseMessage } = request.data || {};
    if (typeof userEmail !== 'string' || !userEmail.includes('@') || typeof responseMessage !== 'string' || !responseMessage.trim()) {
        throw new HttpsError('invalid-argument', 'userEmail and responseMessage are required');
    }

    const sent = await sendEmail({
        to: userEmail,
        subject: 'Re: Your Urban Garage Sales enquiry',
        html: contactResponseEmailHtml({ userName, originalMessage, responseMessage, siteUrl: APP_URL }),
    });
    return { success: true, message: sent ? 'Response email sent' : 'Email service not configured' };
});

async function deleteQueryInBatches(query) {
    let deleted = 0;
    for (;;) {
        const snap = await query.limit(400).get();
        if (snap.empty) return deleted;
        const batch = db.batch();
        snap.docs.forEach((doc) => batch.delete(doc.ref));
        await batch.commit();
        deleted += snap.size;
    }
}

// Deletes a user's sign-in account and personal information, including their listing photos.
// Payment records are kept for tax record-keeping but de-identified (APP 11.2 allows retention
// where required by law). The publicListings copies and other people's favourites of the deleted
// listings are removed by the syncPublicListing and removeEndedFavourites triggers.
async function deleteAccountData(userId) {
    let email = null;
    try {
        email = (await auth.getUser(userId)).email || null;
        await auth.deleteUser(userId);
    } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
    }

    const profile = await db.collection('users').doc(userId).get();
    email = email || profile.data()?.email || null;

    await deleteQueryInBatches(db.collection('garageSales').where('user_id', '==', userId));
    await deleteQueryInBatches(db.collection('listingEdits').where('user_id', '==', userId));
    await deleteQueryInBatches(db.collection('listingReviews').where('user_id', '==', userId));
    await deleteQueryInBatches(db.collection('savedListings').where('user_id', '==', userId));
    await deleteQueryInBatches(db.collection('sales').where('sellerId', '==', userId));
    await deleteQueryInBatches(db.collection('saleStats').where('sellerId', '==', userId));
    await deleteQueryInBatches(db.collection('contactMessages').where('user_id', '==', userId));
    await deleteQueryInBatches(db.collection('terminalLocations').where('sellerId', '==', userId));
    // Urban Pay's Square connection: the encrypted tokens and card payment approvals go, and the
    // API's daily job ends our access to their Square account (it has the Square app secret).
    const squareConnection = (await db.collection('squareConnections').doc(userId).get()).data();
    if (squareConnection?.merchantId) {
        await db.collection('squareRevocations').doc(String(squareConnection.merchantId)).set({
            merchantId: squareConnection.merchantId,
            environment: squareConnection.environment || null,
            requestedAt: new Date(),
        });
    }
    await db.collection('squareConnections').doc(userId).delete();
    await deleteQueryInBatches(db.collection('urbanPayAttempts').where('sellerId', '==', userId));
    if (email) {
        await deleteQueryInBatches(db.collection('contactMessages').where('email', '==', email));
    }
    // Listing photos live under listings/<uid>/ (storage.rules).
    await getStorage().bucket().deleteFiles({ prefix: `listings/${userId}/` });
    // Which link first brought them to the site (marketing department).
    await marketing.deleteAttribution(userId);

    const payments = await db.collection('payments').where('user_id', '==', userId).get();
    const batch = db.batch();
    payments.docs.forEach((doc) => batch.update(doc.ref, { user_id: 'deleted-user', user_email: null }));
    // Their Square checkouts too. Kept, not deleted, so a late payment through one is still refunded.
    const checkouts = await db.collection('listingCheckouts').where('user_id', '==', userId).get();
    checkouts.docs.forEach((doc) => batch.update(doc.ref, { user_id: 'deleted-user' }));

    // Free listing codes they used or were sent keep their history, but not who it was.
    const codeSnaps = await Promise.all([
        db.collection('freeListingCodes').where('used_by', '==', userId).get(),
        ...(email ? [db.collection('freeListingCodes').where('recipient_email', '==', email).get()] : []),
    ]);
    const codes = new Map(codeSnaps.flatMap((snap) => snap.docs).map((doc) => [doc.id, doc]));
    codes.forEach((doc) => batch.update(doc.ref, {
        recipient_name: null,
        recipient_email: null,
        ...(doc.get('used_by') === userId ? { used_by: 'deleted-user' } : {}),
    }));
    batch.delete(db.collection('sellerStats').doc(userId));
    batch.delete(db.collection('contactRateLimits').doc(userId));
    batch.delete(db.collection('users').doc(userId));
    await batch.commit();
}

// Delete a user and their personal information (admin only).
exports.deleteUser = callable([], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'deleteUser', 10);
    const userId = requireDocId(request.data?.userId, 'user ID');

    if (userId === adminUid) {
        throw new HttpsError('failed-precondition', 'You cannot delete your own account here');
    }

    await deleteAccountData(userId);
    await audit('deleteUser', adminUid, { userId });
    logger.info(`User ${userId} and personal data deleted by admin ${adminUid}`);
    return { success: true, message: 'User deleted successfully' };
});

// How recently someone must have signed in to delete their own account, so a phone or computer
// left signed in can't be used to delete it.
const DELETE_ACCOUNT_SIGN_IN_WINDOW_S = 10 * 60;

// Delete your own account and personal information (Profile > Delete account). Admins are refused,
// so the site can't lose its last admin by accident; remove the admin role first.
exports.deleteMyAccount = callable([], async (request) => {
    const { uid, token } = requireAuth(request);
    await rateLimit(uid, 'deleteMyAccount', 3);
    if (!recentlySignedIn(token, DELETE_ACCOUNT_SIGN_IN_WINDOW_S)) {
        throw new HttpsError('failed-precondition', 'For your security, please sign out and sign in again, then delete your account within 10 minutes.', { reason: 'recent-login-required' });
    }
    if (token.admin === true) {
        throw new HttpsError('failed-precondition', "Admin accounts can't be deleted here. Ask another admin to remove your admin role first.");
    }

    await deleteAccountData(uid);
    await audit('deleteMyAccount', uid, { userId: uid });
    logger.info(`User ${uid} deleted their own account`);
    return { success: true };
});

// ---------------------------------------------------------------------------
// Monitoring
// Errors are written in Google Cloud Error Reporting's format, so they are grouped there and
// (with notifications on) emailed to the project owners when a new kind of error appears.
// ---------------------------------------------------------------------------

const ERROR_EVENT_TYPE = 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent';
const REPORT_SOURCES = ['web-app', 'urban-pay-api'];
const REPORT_ORIGINS = ['https://urbangaragesales.com.au', 'https://www.urbangaragesales.com.au'];

function logReportedError(service, message, context = {}) {
    logger.write({
        severity: 'ERROR',
        '@type': ERROR_EVENT_TYPE,
        serviceContext: { service },
        message,
        context,
    });
}

// The API sends the site's Origin too. Anyone can post here, and a forged report must not be able
// to send an alert email, so reports from elsewhere are only logged as warnings. A script can fake
// the header, so this stops casual abuse rather than a determined attacker.
const isSiteOrigin = (origin) => REPORT_ORIGINS.includes(origin);

// Crude per-instance flood guard: a public endpoint must not be usable to fill the logs.
let reportWindowStart = 0;
let reportsInWindow = 0;
function reportAllowed() {
    const now = Date.now();
    if (now - reportWindowStart > 60000) {
        reportWindowStart = now;
        reportsInWindow = 0;
    }
    reportsInWindow++;
    return reportsInWindow <= 60;
}

// Receives error reports from the website (browser) and the Urban Pay API (server).
exports.reportClientError = onRequest({ maxInstances: 3 }, (req, res) => {
    const origin = req.get('origin');
    if (isSiteOrigin(origin)) {
        res.set('Access-Control-Allow-Origin', origin);
        res.set('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
        res.set('Access-Control-Allow-Methods', 'POST');
        res.set('Access-Control-Allow-Headers', 'Content-Type');
        res.status(204).send('');
        return;
    }
    if (req.method !== 'POST' || (req.rawBody && req.rawBody.length > 16384) || !reportAllowed()) {
        res.status(400).send('');
        return;
    }

    const text = (value, max) => String(value ?? '').slice(0, max);

    // Content-Security-Policy violation reports (report-uri and report-to). Logged as warnings,
    // not errors: browser extensions trigger many of these, so they must not send alert emails.
    const contentType = req.get('content-type') || '';
    if (contentType.includes('csp-report') || contentType.includes('reports+json')) {
        let reports = [];
        try { reports = [].concat(JSON.parse(req.rawBody.toString('utf8'))); } catch { /* malformed */ }
        for (const entry of reports.slice(0, 10)) {
            const r = entry?.['csp-report'] || entry?.body || {};
            logger.warn('CSP violation', {
                directive: text(r['effective-directive'] || r.effectiveDirective || r['violated-directive'], 100),
                blocked: text(r['blocked-uri'] || r.blockedURL, 300),
                page: text(r['document-uri'] || r.documentURL, 300),
                source: text(r['source-file'] || r.sourceFile, 300),
            });
        }
        res.status(204).send('');
        return;
    }

    let body = req.body;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
    }
    const source = REPORT_SOURCES.includes(body?.source) ? body.source : 'unknown';
    const message = text(body?.stack, 4000) || text(body?.message, 500) || 'Unknown error';

    if (!isSiteOrigin(origin)) {
        logger.warn('Error report from outside the site', { source, message: message.slice(0, 500) });
        res.status(204).send('');
        return;
    }

    // Error Reporting needs a stack trace in `message`; an empty reportLocation makes it drop
    // the entry, so the React component trail is appended to the message instead.
    const componentStack = text(body?.componentStack, 2000);
    logReportedError(source, componentStack ? `${message}\n\nReact component stack:${componentStack}` : message, {
        httpRequest: { url: text(body?.url, 300), userAgent: text(body?.userAgent, 300) },
    });
    res.status(204).send('');
});

// Uptime check every 10 minutes: the website loads, the API answers, and the API still refuses
// requests without a login. A failure is logged as an error, which Error Reporting emails out.
exports.healthCheck = onSchedule({ schedule: 'every 10 minutes', timeZone: TIME_ZONE }, async () => {
    const checks = [
        { name: 'Website home page', url: 'https://www.urbangaragesales.com.au/', method: 'GET', expect: 200 },
        { name: 'Urban Pay API health', url: 'https://urban-garage-sale.vercel.app/api/urbanPayment', method: 'GET', expect: 200 },
        { name: 'Urban Pay API refuses anonymous sales', url: 'https://urban-garage-sale.vercel.app/api/urbanPayment/recordSale', method: 'POST', expect: 401 },
    ];

    const failures = [];
    for (const check of checks) {
        try {
            const res = await fetch(check.url, {
                method: check.method,
                headers: { 'Content-Type': 'application/json' },
                body: check.method === 'POST' ? '{}' : undefined,
                signal: AbortSignal.timeout(15000),
            });
            if (res.status !== check.expect) failures.push(`${check.name}: HTTP ${res.status}, expected ${check.expect}`);
        } catch (error) {
            failures.push(`${check.name}: ${error.message}`);
        }
    }

    if (failures.length) {
        const error = new Error(`Health check failed - ${failures.join('; ')}`);
        logReportedError('health-check', error.stack);
    }
});

// ---------------------------------------------------------------------------
// Weekly "sales near you" email
// ---------------------------------------------------------------------------

// The address of weeklyEmailUnsubscribe below, for this project.
function unsubscribeUrl(uid, token) {
    const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
    return `https://${REGION}-${project}.cloudfunctions.net/weeklyEmailUnsubscribe?u=${encodeURIComponent(uid)}&t=${encodeURIComponent(token)}`;
}

// Every Friday at 12am Melbourne time, each user gets an email of the live sales on from Friday
// to the next Thursday within 25 km of their area (lib/weeklyEmail.js). It goes only to verified
// email addresses, not to users who turned it off (weekly_email: false), and not when no sales
// are near them. last_weekly_email stops a re-run on the same day emailing anyone twice.
// Locations come from the public copies of listings, which are moved to a grid about 2 km across.
exports.sendWeeklySalesEmail = onSchedule({
    schedule: '0 0 * * 5', timeZone: TIME_ZONE, secrets: ['SENDGRID_API_KEY'], timeoutSeconds: 540, memory: '512MiB',
}, async () => {
    const today = melbourneDate();
    const listingSnap = await db.collection('publicListings').where('end_date', '>=', today).get();
    const thisWeek = weekly.salesThisWeek(listingSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })), today);
    if (!thisWeek.length) {
        logger.info('Weekly sales email: no sales this week, nothing sent');
        return;
    }

    const counts = { sent: 0, noSales: 0, failed: 0 };
    let last = null;
    for (;;) {
        let query = db.collection('users').orderBy(FieldPath.documentId())
            .select('full_name', 'suburb', 'area_lat', 'area_lng', 'weekly_email', 'unsubscribe_token', 'last_weekly_email')
            .limit(100);
        if (last) query = query.startAfter(last);
        const page = await query.get();
        if (page.empty) break;
        last = page.docs[page.docs.length - 1];

        const due = page.docs.filter((doc) => weekly.wantsWeeklyEmail(doc.data()) && weekly.userArea(doc.data()) &&
            doc.get('last_weekly_email') !== today);
        if (!due.length) continue;
        const { users } = await auth.getUsers(due.map((doc) => ({ uid: doc.id })));
        const accounts = new Map(users.map((user) => [user.uid, user]));

        for (const doc of due) {
            const account = accounts.get(doc.id);
            if (!account?.email || !account.emailVerified || account.disabled) continue;
            const profile = doc.data();
            const sales = weekly.salesNear(thisWeek, weekly.userArea(profile));
            if (!sales.length) {
                counts.noSales += 1;
                continue;
            }
            const token = weekly.looksLikeToken(profile.unsubscribe_token) ? profile.unsubscribe_token : weekly.newUnsubscribeToken();
            const unsubscribe = unsubscribeUrl(doc.id, token);
            try {
                if (token !== profile.unsubscribe_token) await doc.ref.update({ unsubscribe_token: token });
                const sent = await sendEmail({
                    to: account.email,
                    subject: `${sales.length} garage ${sales.length === 1 ? 'sale' : 'sales'} near ${profile.suburb || 'you'} this week`,
                    html: weekly.weeklySalesEmailHtml({ fullName: profile.full_name, suburb: profile.suburb, sales, siteUrl: APP_URL, unsubscribeUrl: unsubscribe }),
                    // The unsubscribe button Gmail, Outlook and Apple Mail show next to the sender.
                    headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
                    categories: ['weekly-sales'],
                });
                if (!sent) {
                    logger.warn('Weekly sales email: SendGrid is not configured, nothing sent');
                    return;
                }
                await doc.ref.update({ last_weekly_email: today });
                counts.sent += 1;
            } catch (error) {
                counts.failed += 1;
                logger.warn(`Weekly sales email to ${doc.id} failed: ${error.message}`);
            }
        }
    }
    logger.info(`Weekly sales email: ${thisWeek.length} sale(s) this week; sent ${counts.sent}, ${counts.noSales} with no sales nearby, ${counts.failed} failed`);
});

// The unsubscribe link in the weekly email (?u=<uid>&t=<token>). Opening it shows a button;
// posting turns the email off. Mail apps' one-click unsubscribe posts straight here (RFC 8058).
// A GET alone changes nothing, because mail scanners open links in emails to check them.
exports.weeklyEmailUnsubscribe = onRequest({ maxInstances: 3 }, async (req, res) => {
    res.set({
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src https://www.urbangaragesales.com.au; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
    });
    const page = (status, state, actionUrl) => res.status(status).type('html').send(weekly.unsubscribePageHtml({ state, actionUrl, siteUrl: APP_URL }));

    if (req.method !== 'GET' && req.method !== 'POST') {
        res.set('Allow', 'GET, POST').status(405).send('');
        return;
    }
    const uid = req.query.u;
    const token = req.query.t;
    if (!isDocId(uid) || !weekly.looksLikeToken(token)) {
        page(400, 'invalid');
        return;
    }
    try {
        const ref = db.collection('users').doc(uid);
        const profile = await ref.get();
        if (!profile.exists || !weekly.tokenMatches(profile.get('unsubscribe_token'), token)) {
            page(404, 'invalid');
            return;
        }
        if (req.method === 'GET') {
            page(200, 'confirm', unsubscribeUrl(uid, token));
            return;
        }
        await ref.update({ weekly_email: false });
        logger.info(`Weekly sales email turned off by ${uid}`);
        page(200, 'done');
    } catch (error) {
        logger.error(`Weekly email unsubscribe failed: ${error.message}`);
        res.status(500).type('text').send('Something went wrong. Please try again, or turn the email off on your profile.');
    }
});

// ---------------------------------------------------------------------------
// Listings housekeeping and admin analytics
// ---------------------------------------------------------------------------

// Once a sale's end date has passed it is marked completed, so it drops out of public search
// and admin counts. Runs just after midnight Melbourne time (end_date is a YYYY-MM-DD string).
// Unpaid listings are left to cleanupExpiredDrafts.
exports.expireListings = onSchedule({ schedule: 'every day 00:15', timeZone: TIME_ZONE }, async () => {
    const query = db.collection('garageSales')
        .where('status', 'in', ['active', 'pending_approval'])
        .where('end_date', '<', melbourneDate());

    // Updated listings leave the query, so each pass reads the next batch.
    let expired = 0;
    for (;;) {
        const snap = await query.limit(200).get();
        if (snap.empty) break;
        const edits = await db.getAll(...snap.docs.map((doc) => db.collection('listingEdits').doc(doc.id)));
        const batch = db.batch();
        snap.docs.forEach((doc) => {
            batch.update(doc.ref, { status: 'completed' });
            // Changes that were still waiting no longer apply once the sale is over.
            batch.delete(db.collection('listingEdits').doc(doc.id));
        });
        await batch.commit();
        expired += snap.size;

        // Photos only a dropped edit used are no longer needed.
        const unused = edits.filter((edit) => edit.exists).flatMap((edit) =>
            unusedPhotoPaths(edit.data(), snap.docs.find((doc) => doc.id === edit.id).data()));
        await deleteStorageFiles(unused).catch((error) => logger.warn(`Unused edit photos not deleted: ${error.message}`));
    }
    logger.info(`Marked ${expired} ended listing(s) completed`);
});

// Photos of completed listings are kept for a week after the sale ends (the seller's Past tab shows
// them), then deleted from Storage and removed from the listing (APP 11.2). Photos another of the
// seller's listings or waiting edits still uses are kept. Listings are done one at a time so two
// old listings sharing a photo can't both keep it.
exports.deleteCompletedListingPhotos = onSchedule({ schedule: 'every day 00:30', timeZone: TIME_ZONE }, async () => {
    const snap = await db.collection('garageSales')
        .where('status', '==', 'completed')
        .where('end_date', '<', completedPhotoCutoff())
        .select('user_id', 'photos', 'thumbnails')
        .get();

    let cleared = 0;
    for (const doc of snap.docs) {
        const listing = doc.data();
        if (!listing.photos?.length && !listing.thumbnails?.length) continue;
        try {
            const others = await Promise.all(['garageSales', 'listingEdits'].map((name) =>
                db.collection(name).where('user_id', '==', listing.user_id).get()));
            const stillUsed = others.flatMap((other) => other.docs).filter((other) => other.id !== doc.id).map((other) => other.data());
            await deleteStorageFiles(unusedPhotoPaths(listing, ...stillUsed));
            await doc.ref.update({ photos: [], thumbnails: [] });
            cleared += 1;
        } catch (error) {
            logger.warn(`Photos of completed listing ${doc.id} not deleted: ${error.message}`);
        }
    }
    logger.info(`Deleted the photos of ${cleared} listing(s) completed over ${COMPLETED_PHOTO_DAYS} days ago`);
});

// Unpaid listings are kept for two days, as the listing form tells sellers (APP 11.2: don't keep
// personal information longer than needed). Deletes expired ones and their photos.
exports.cleanupExpiredDrafts = onSchedule({ schedule: 'every day 01:00', timeZone: TIME_ZONE }, async () => {
    const now = Date.now();
    const snap = await db.collection('garageSales').where('status', 'in', UNPAID_STATUSES).get();
    const expired = snap.docs.filter((doc) => isExpiredDraft(doc.data(), now));

    for (const doc of expired) {
        await deleteStorageFiles(listingPhotoPaths(doc.data()));
        await doc.ref.delete();
    }
    logger.info(`Deleted ${expired.length} expired unpaid listing(s)`);
});

// Top 10 postcodes by number of listings (optionally within one state) for the admin
// dashboard. Only the postcode field is read, and only counts are returned.
exports.adminTopPostcodes = callable([], async (request) => {
    const adminUid = requireAdmin(request);
    await rateLimit(adminUid, 'adminTopPostcodes', 20);
    const state = typeof request.data?.state === 'string' && request.data.state ? request.data.state : null;

    let query = db.collection('garageSales');
    if (state) query = query.where('state', '==', state);
    const snap = await query.select('postcode').get();

    const counts = {};
    snap.docs.forEach((doc) => {
        const postcode = doc.get('postcode') || 'Unknown';
        counts[postcode] = (counts[postcode] || 0) + 1;
    });
    const postcodes = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name, count]) => ({ name, count }));
    return { postcodes };
});

// ---------------------------------------------------------------------------
// AI marketing department (lib/marketing/, docs/AI_MARKETING.md)
// ---------------------------------------------------------------------------
// Switches in functions/.env: MARKETING_SCHEDULE=on runs the daily/weekly/monthly cycles,
// MARKETING_PUBLISH_ENABLED=true lets approved posts go out. Both default to off. Nothing is ever
// published without the owner's approval of that exact content (lib/marketing/posts.js).
const { createMarketing } = require('./lib/marketing/service');

const marketing = createMarketing({
    db,
    FieldValue,
    Timestamp,
    bucket: () => getStorage().bucket(),
    logger,
    getAnthropic,
    sendEmail,
    audit,
    appUrl: APP_URL,
    adminEmail: ADMIN_REVIEW_EMAIL,
});

// META_PAGE_ACCESS_TOKEN must exist in Secret Manager before deploying (set it to
// "not-configured" until the Facebook Page is connected).
const MARKETING_SECRETS = ['ANTHROPIC_API_KEY', 'SENDGRID_API_KEY', 'META_PAGE_ACCESS_TOKEN'];
const marketingSchedule = (schedule, cadence) => onSchedule({
    schedule,
    timeZone: TIME_ZONE,
    secrets: MARKETING_SECRETS,
    timeoutSeconds: 1800,
    memory: '1GiB',
    retryCount: 0,
}, async () => {
    if (!marketing.settings.schedule) {
        logger.info(`Marketing ${cadence} run skipped: MARKETING_SCHEDULE is off`);
        return;
    }
    const result = await marketing.runCycle(cadence, 'schedule');
    logger.info(`Marketing ${cadence} run`, result);
});

exports.marketingDailyRun = marketingSchedule('every day 06:00', 'daily');
exports.marketingWeeklyRun = marketingSchedule('every monday 07:00', 'weekly');
exports.marketingMonthlyRun = marketingSchedule('1 of month 08:00', 'monthly');

// Approved posts whose time has come. Does nothing unless MARKETING_PUBLISH_ENABLED=true.
exports.marketingPublishDue = onSchedule({
    schedule: 'every 15 minutes',
    timeZone: TIME_ZONE,
    secrets: ['SENDGRID_API_KEY', 'META_PAGE_ACCESS_TOKEN'],
    timeoutSeconds: 300,
    retryCount: 0,
}, async () => {
    const result = await marketing.publishDue();
    if (result.results?.length) logger.info('Marketing publish', result);
});

const marketingResult = (result) => {
    if (result?.error) throw new HttpsError(result.error, result.message);
    return result;
};

// "Run now" on the Marketing tab. Runs even while the schedule is off (the owner chose to).
exports.marketingRunNow = onCall({ secrets: MARKETING_SECRETS, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 1800, memory: '1GiB' }, async (request) => {
    const uid = requireAdmin(request);
    await rateLimit(uid, 'marketingRunNow', 2);
    const cadence = ['daily', 'weekly', 'monthly'].includes(request.data?.cadence) ? request.data.cadence : 'daily';
    return marketing.runCycle(cadence, uid);
});

// The owner's approve / reject / request changes / posted-by-hand on a social post.
exports.marketingReviewPost = callable([], async (request) => {
    const uid = requireAdmin(request);
    await rateLimit(uid, 'marketingReviewPost', 30);
    return marketingResult(await marketing.reviewPost({ uid, email: request.auth.token.email }, request.data));
});

exports.marketingSaveSettings = callable([], async (request) => {
    const uid = requireAdmin(request);
    await rateLimit(uid, 'marketingSaveSettings', 10);
    return marketingResult(await marketing.saveSettings(uid, request.data));
});

// Which switches are on and what is connected (no secret values), for the Marketing tab.
exports.marketingStatus = callable(['ANTHROPIC_API_KEY', 'META_PAGE_ACCESS_TOKEN'], async (request) => {
    requireAdmin(request);
    return marketing.status();
});

// Called once by the website after sign-up with the UTM tags of the link that first brought the
// person to the site, so registrations and listings can be traced to campaigns.
exports.marketingRecordSignup = callable([], async (request) => {
    const { uid } = requireAuth(request);
    await rateLimit(uid, 'marketingRecordSignup', 5);
    // Only new accounts: an existing member arriving from a post later is not a new registration.
    const created = Date.parse((await auth.getUser(uid)).metadata.creationTime);
    if (!(Date.now() - created < 24 * 60 * 60 * 1000)) return { recorded: false };
    return marketing.recordSignup(uid, request.data);
});
