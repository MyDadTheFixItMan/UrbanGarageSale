# Tap to Pay (Urban Pay mobile app)

Sellers take card payments with their own phone: the customer taps a card, phone or watch on the
back of it. No separate card reader is needed. Payments go straight into the seller's **own
Square account**; Square charges the seller its own fee. Urban Garage Sales takes no fee unless
`URBAN_PAY_APP_FEE_PERCENT` / `URBAN_PAY_APP_FEE_FIXED_CENTS` are set (`api/_shared/fees.js`).

## How it works

1. **Connect Square (website, Profile).** The seller connects their Square account through
   Square's OAuth page (`initiateSquareOAuth`). Square sends them back to the website's home
   page, which passes `?code&state` to the Profile page, which calls `handleSquareOAuthCallback`.
   The state is single use. The seller's tokens are stored AES-256-GCM encrypted in the
   server-only `squareConnections` collection, renewed at least every 7 days and by the daily
   job below. Disconnecting (`disconnectSquare`) or deleting the account ends Square's access.
2. **Open Tap to Pay (app).** The seller picks one of their live garage sales. The app calls
   `authorizeSquareDevice`, which returns a 24-hour, payments-only Square token and the seller's
   location for Square's **Mobile Payments SDK** (the app doesn't store it). On iPhone, the first
   use links the seller's Apple ID to Square.
3. **Each payment.** `startCardPayment` approves it first (2FA, a live sale, at most A$500, at most
   4 a minute) and saves the approval in `urbanPayAttempts`. The phone takes the payment online
   for exactly that amount. `recordCardSale` then fetches the payment from Square and records it
   only if it matches (captured, contactless, the right location, amount and reference, within an
   hour of approval). If the phone can't report it (no connection, app closed), it keeps the sale
   (`lib/services/pending_card_sales.dart`) and retries when the dashboard opens.
4. **Daily job** (`/api/urbanPayment/refreshSquareTokens`, Vercel cron, sent `CRON_SECRET`):
   renews tokens, records payments the phone never reported, and ends Square access for deleted
   accounts (`squareRevocations`).

Code: `api/_shared/square.js`, `api/_shared/squareAccounts.js`, `api/_shared/cardSales.js`,
`api/urbanPayment/*Square*.js`, `startCardPayment.js`, `recordCardSale.js`;
`lib/services/tap_to_pay_service.dart` (Square's official Flutter plugin
`square_mobile_payments_sdk`, pinned), `lib/screens/tap_to_pay_reader.dart`.

## Square developer app (one-time, once in Sandbox and once in Production)

In the Square Developer Console (developer.squareup.com):

1. Create the application. Note the **Application ID** (Sandbox IDs start `sandbox-`) and, under
   OAuth, the **Application secret**.
2. OAuth → **Redirect URL**: the website's home page, `https://urbangaragesales.com.au/` in
   Production; in Sandbox, the address you test from (e.g. the staging site). Permissions asked
   for: `MERCHANT_PROFILE_READ`, `PAYMENTS_READ`, `PAYMENTS_WRITE`, `PAYMENTS_WRITE_IN_PERSON`
   (plus `PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS` only if the platform fee is on).
3. Mobile Payments SDK → **Add Signature** (needed before taking real payments): Android package
   name and the SHA-256 of the release signing key; iPhone bundle ID and Apple team ID. A debug
   build that takes real payments needs its own signature.
4. API settings (Vercel project `urban-garage-sale`; Preview = Sandbox, Production = Production):
   `SQUARE_ENVIRONMENT` (`sandbox` or `production`), `SQUARE_APPLICATION_ID`,
   `SQUARE_APPLICATION_SECRET`, `SQUARE_TOKEN_ENCRYPTION_KEY` (32 random bytes, base64; never
   change it, or sellers must reconnect) and `CRON_SECRET`. See `.env.example`.

Listing fees use a separate Square set-up in Cloud Functions: see *Square listing fees* in
`DEPLOYMENT.md`.

## Requirements

| | Android | iPhone |
|---|---|---|
| Phone | NFC, Android 9+ (app minimum SDK 28), not rooted, Google Play services | iPhone XS or later; app minimum iOS 17.1 |
| Build | **Release build** for real cards | Built on a Mac with Xcode |
| Approval | Square application signature | Square application signature, and Apple's **Tap to Pay on iPhone entitlement** (below) |

The seller's Square account must be in Australia (AUD).

### Building the app

Every build needs the Square Application ID:

```bash
flutter build appbundle --dart-define=SQUARE_APPLICATION_ID=<application id> [--dart-define=API_BASE_URL=https://…/api]
```

Android passes it to `MainApplication`, which starts Square's SDK. On iPhone a scheme pre-action
writes only this value into `Flutter/SquareDefines.xcconfig` for `Info.plist`.

**Android protobuf workaround: check on a real device.** Square's SDK uses full protobuf and
Firestore uses protobuf-javalite, which clash (github.com/square/mobile-payments-sdk-flutter
issue 13, open). `android/build.gradle.kts` forces protobuf-java 4.36.1 for both. Before
release, on a real Android phone: sign in, load listings (Firestore) and take a Sandbox
payment. If either crashes, the workaround needs revisiting.

### iPhone entitlement (one-time)

1. In the Apple Developer account, request the *Tap to Pay on iPhone* entitlement for the app's
   bundle ID (Certificates, Identifiers & Profiles → the App ID → Capabilities → request).
2. Once Apple approves it, switch on the prepared entitlements file
   (`com.apple.developer.proximity-reader.payment.acceptance` = `YES`) and regenerate the
   provisioning profile. Don't add the entitlement before approval: signing will fail.

## Testing without a real card

Builds with a Sandbox Application ID use Square's Sandbox: no real money, and Square's **mock
reader** instead of Tap to Pay. Test against **staging** (see *Staging* in `DEPLOYMENT.md`): the
`urbangaragesale-staging` Firebase project and a Vercel Preview deployment of the API (with
`SQUARE_ENVIRONMENT=sandbox`). A staging build refuses to start with a Production Application ID
or the live API.

```bash
flutter run \
  --dart-define=FIREBASE_ENV=staging \
  --dart-define=SQUARE_APPLICATION_ID=sandbox-… \
  --dart-define=API_BASE_URL=https://<preview-deployment>.vercel.app/api \
  --dart-define=VERCEL_PROTECTION_BYPASS=<bypass secret>
```

The bypass secret is under Vercel → `urban-garage-sale` → Settings → Deployment Protection →
Protection Bypass for Automation. Never pass it, or `FIREBASE_ENV=staging`, to a release build.

The seller connects a Square **Sandbox** test account on the staging site's Profile page.

## Housekeeping

`urbanPayAttempts` (one per approved payment) is never deleted yet. To have Firestore delete old
ones automatically, add an `expiresAt` timestamp when `startCardPayment` saves an approval (keep
it well past the daily job's recovery window, e.g. 30 days) and turn on a TTL policy for
`urbanPayAttempts.expiresAt` in the Firebase console. A TTL policy does nothing without that field.

## Going live checklist

Do the Vercel and Square set-up items **before merging the PR** that switches Urban Pay to Square:
merging deploys the API straight to production (see *Switching from Stripe* in `DEPLOYMENT.md`).

- [ ] Android: release signing key and the real `applicationId` (currently `com.example…`); the
      Square application signature for that key.
- [ ] iPhone: entitlement approved and switched on; Square application signature; build on a Mac.
- [ ] Production Vercel settings above, the Production redirect URL, and `CRON_SECRET`.
- [ ] Protobuf workaround checked on a real Android phone.
- [ ] Take a real A$1 payment on an Android release build and an iPhone, check it shows in the
      seller's Square Dashboard and in Urban Pay, then refund it in the Square Dashboard.
