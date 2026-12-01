# Deployment guide

Everything below runs from the project root unless stated. Log in once with
`npx firebase-tools login` and `npx vercel login`.

Preferred: deploy from CI (see [Deploying from CI](#deploying-from-ci)), which runs every test
first. The manual steps below are the same steps, for emergencies and first-time setup.

Deploy in this order, so new code never runs against old rules or missing functions:
**4. rules and indexes → 3. Cloud Functions → 2. API → 1. website.**

## 1. Website (Vercel project `web-app`)

```bash
cd web-app
npm run lint && npm run typecheck && npm test
npx vercel deploy --prod
```

Production settings come from Vercel (Project → Settings → Environment Variables), which
override `web-app/.env.production` at build time:

| Variable | Notes |
|---|---|
| `VITE_FIREBASE_API_KEY` | Firebase web key (public). |
| `VITE_GOOGLE_PLACES_API_KEY` | Maps/Places browser key (public). Restrict it to your domains in Google Cloud. |
| `VITE_APPCHECK_SITE_KEY` | reCAPTCHA Enterprise site key for App Check (public). |
| `VITE_BUSINESS_ABN` | Optional. Shown in the footer and Terms when set. |
| other `VITE_FIREBASE_*`, `VITE_API_BASE_URL` | From `web-app/.env.production` — see `web-app/.env.example` |

### Link previews for shared listings

Facebook, WhatsApp, iMessage and other apps show a photo and details under a shared link by
reading the page's Open Graph tags, but their preview bots don't run JavaScript, so they can't
read the website's listing pages. `web-app/vercel.json` rewrites `/ListingDetails?id=…` requests
from those bots (matched by user agent) to the API's `/api/listingPreview`, which returns the
tags for that sale. People, and search engines, still get the website. The rewrite points at the
production API, so deploy the API first (the order above already does). Other pages use the
site-wide tags in `web-app/index.html` and `web-app/public/og-image.jpg`.

To check a listing's preview after deploying, paste its link into Facebook's
[Sharing Debugger](https://developers.facebook.com/tools/debug/); "Scrape Again" refreshes
Facebook's copy after a change.

## 2. API (Vercel project `urban-garage-sale`)

```bash
npm test
npx vercel deploy --prod
```

Vercel's Hobby plan allows at most **12 functions** and is licensed for non-commercial use only;
the site takes payments, so both projects must be on **Pro** (audit CMP-1). Every file in `api/`
(outside `_shared/`) counts as a function, so put shared code in `api/_shared/`.

| Variable (Production) | Type |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Secret — key of the least-privilege `urban-pay-api` service account (see [Service accounts](#service-accounts)) |
| `SQUARE_ENVIRONMENT` | `production` (Urban Pay card payments; see `docs/TAP_TO_PAY_SETUP.md`) |
| `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET` | Square Developer Console → the app (Production) → Credentials / OAuth; the secret is Secret |
| `SQUARE_TOKEN_ENCRYPTION_KEY` | Secret — 32 random bytes, base64; encrypts sellers' Square tokens. Never change it (sellers would have to reconnect) |
| `CRON_SECRET` | Secret — Vercel sends it to the daily Square job (`/api/urbanPayment/refreshSquareTokens`) |
| `URBAN_PAY_APP_FEE_PERCENT`, `URBAN_PAY_APP_FEE_FIXED_CENTS` | Optional platform fee on card sales; leave empty (no fee). If set, update the Terms first |
| `ALLOWED_ORIGINS` | `https://urbangaragesales.com.au,https://www.urbangaragesales.com.au` |
| `FRONTEND_URL`, `APP_URL` | `https://urbangaragesales.com.au` |
| `APP_CHECK_ENFORCE` | `true` once App Check is enforced (see [App Check](#app-check)) |
| `NODE_ENV` | `production` |

Changing a variable takes effect only after the next deploy.

## 3. Cloud Functions (Firebase, 2nd gen, `australia-southeast1`)

```bash
cd web-app/functions && npm ci && npm test && cd ..
npx firebase-tools deploy --only functions --project urbangaragesale
```

- Functions run in Sydney (`australia-southeast1`), next to the database in Melbourne. The
  website calls them there (`FUNCTIONS_REGION` in `web-app/src/api/firebase/app.js`).
- Non-secret settings: `web-app/functions/.env` (`APP_URL`, `SENDGRID_FROM_EMAIL`,
  optionally `ENFORCE_APP_CHECK=true`) — see `web-app/functions/.env.example`.
- Secrets live in Google Secret Manager. To change one, run the command, **wait for the
  prompt**, then paste the value once:

  ```bash
  npx firebase-tools functions:secrets:set SQUARE_ACCESS_TOKEN --project urbangaragesale
  npx firebase-tools functions:secrets:set SQUARE_LOCATION_ID --project urbangaragesale
  npx firebase-tools functions:secrets:set SQUARE_ENVIRONMENT --project urbangaragesale
  npx firebase-tools functions:secrets:set SQUARE_WEBHOOK_SIGNATURE_KEY --project urbangaragesale
  npx firebase-tools functions:secrets:set SENDGRID_API_KEY --project urbangaragesale
  npx firebase-tools functions:secrets:set ANTHROPIC_API_KEY --project urbangaragesale
  npx firebase-tools functions:secrets:set META_PAGE_ACCESS_TOKEN --project urbangaragesale   # "not-configured" until Facebook is connected
  ```

  Redeploy the functions afterwards.
- Automatic listing check: `reviewNewListing` and `reviewListingEdit` run in Melbourne
  (`australia-southeast2`, next to the database, as Firestore triggers must) and ask Claude to
  check each listing waiting for approval against the listing rules (`functions/lib/listingReview.js`,
  shown to sellers on the Terms page). `CLAUDE_REVIEW_MODE` in `functions/.env` sets what happens:
  `off`, `advise` (Claude's verdict on every listing is emailed to `ADMIN_REVIEW_EMAIL`; the admin
  still approves) or `auto` (listings Claude passes go live and the seller gets the approval email;
  the rest are emailed to `ADMIN_REVIEW_EMAIL`). Claude never rejects. The functions need the
  `ANTHROPIC_API_KEY` secret to deploy, even when the mode is `off`; set it to `not-configured`
  until there is a key (an Anthropic API key from console.anthropic.com). Each check is stored in
  the server-only `listingReviews` collection.
- Listing fees are taken through Square: see [Square listing fees](#square-listing-fees) below.
- Scheduled jobs (Melbourne time): `healthCheck` every 10 minutes, `expireListings` 00:15,
  `cleanupExpiredDrafts` 01:00.

### Square listing fees

Sellers pay the listing fee on a Square checkout page (`web-app/functions/lib/square.js` and
`lib/listingPayments.js`). The functions are `createListingCheckout` (makes the checkout page),
`verifyListingPayment` (the Payment page asks it when the seller comes back) and `squareWebhook`
(Square tells it about payments and refunds, including ones the seller never came back from, and
every payment made in the iPhone app). Rejecting a listing refunds the fee through Square.

**Secrets** (one set per Firebase project; all four must exist before the functions deploy):

| Secret | Staging (`urbangaragesale-staging`) | Production (`urbangaragesale`) |
|---|---|---|
| `SQUARE_ENVIRONMENT` | `sandbox` | `production` |
| `SQUARE_ACCESS_TOKEN` | the Square **sandbox** access token | the Square **production** access token |
| `SQUARE_LOCATION_ID` | the sandbox test account's Australian location | the live Australian location (AUD) |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | the sandbox webhook subscription's signature key | the production subscription's signature key |

The functions refuse to take payments if `SQUARE_ENVIRONMENT` doesn't match the project
(production only on `urbangaragesale`, the sandbox everywhere else). The location must be in
Australia, because the checkout charges AUD and Square needs the location's currency.

**Access token.** The token only needs `ORDERS_READ`, `ORDERS_WRITE`, `PAYMENTS_READ` and
`PAYMENTS_WRITE` (refunds are `PAYMENTS_WRITE`). Square's personal access token (Developer
Console → the app → Credentials) can do anything on the account; a token limited to those
permissions comes only through Square's OAuth flow, and OAuth tokens expire and must be refreshed,
which these functions don't do yet. Until they do, use the personal access token of an
application made just for this site, keep it only in Secret Manager (never in a file, chat or
email), and if it is ever exposed, replace it in the Developer Console straight away, set the new
one with `functions:secrets:set` and redeploy the functions.

**Webhook subscription** (Square Developer Console → the app → Webhooks → Subscriptions; one in
Sandbox, one in Production):

- URL: `https://australia-southeast1-<project>.cloudfunctions.net/squareWebhook`
  (`<project>` = `urbangaragesale-staging` or `urbangaragesale`). Square signs each notification
  with this exact URL. If the subscription uses a different address for the function (e.g. its
  `run.app` address), put that address in `SQUARE_WEBHOOK_URL` in the project's `functions/.env`.
- Events: `payment.created`, `payment.updated` and `refund.updated`.
- Copy the subscription's **signature key** into `SQUARE_WEBHOOK_SIGNATURE_KEY`.

**Switching from Stripe (once; the owner approves each production step).** The switch covers
listing fees (Cloud Functions) and Urban Pay (the API on Vercel). Merging the PR auto-deploys the
API to production, which removes the Stripe Urban Pay endpoints the live website still calls, so
everything is set up and tested first, and the deploys after the merge happen together.

*Before merging the PR:*

1. **Vercel Preview (staging API):** set `SQUARE_ENVIRONMENT=sandbox`, `SQUARE_APPLICATION_ID`,
   `SQUARE_APPLICATION_SECRET` (Sandbox values), `SQUARE_TOKEN_ENCRYPTION_KEY` (its own key) and
   `CRON_SECRET`. Deploy the branch as a Preview and test Urban Pay on staging (connect a Sandbox
   Square account, take a mock-reader payment, run the daily job by hand; see the staging table).
2. **Staging functions:** set the four `SQUARE_*` secrets on `urbangaragesale-staging` (Sandbox
   values; `SQUARE_WEBHOOK_SIGNATURE_KEY` can be `not-configured` until step 3), create the Sandbox
   webhook subscription above and copy its signature key into `SQUARE_WEBHOOK_SIGNATURE_KEY`, then
   deploy the functions, rules and website to staging and test a listing payment, a rejection
   refund and the iPhone app.
3. **Vercel Production:** set the Production `SQUARE_ENVIRONMENT=production`,
   `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_TOKEN_ENCRYPTION_KEY` and
   `CRON_SECRET` now. A variable change only takes effect on the next deploy, which is the merge.
4. **Production functions secrets:** the four `SQUARE_*` secrets on `urbangaragesale`, and the
   Production webhook subscription with its signature key.
5. Expire any Stripe Checkout sessions that are still open, so nobody can pay through Stripe after
   the switch (Stripe API `POST /v1/checkout/sessions/{id}/expire`, run from the Stripe
   Dashboard's Workbench). Open sessions also expire on their own 24 hours after they were made.

*Then, promptly and in this order:*

6. **Merge the PR.** Vercel deploys the API (Square Urban Pay) to production.
7. **Deploy the functions by hand from the CLI**, not with the GitHub *Deploy* workflow: that
   workflow uses `--force`, which would delete the old Stripe functions without asking. From
   `web-app`:

   ```bash
   npx firebase-tools deploy --only functions --project urbangaragesale
   ```

   When asked whether to delete `createStripeCheckout`, `verifyStripePayment` and
   `stripeWebhook`, answer **No** for now, so a late Stripe webhook is still recorded.
8. Deploy the rules (`npx firebase-tools deploy --only firestore:rules --project urbangaragesale`),
   then the website.
9. Run `node scripts/list-stripe-listing-payments.mjs` (read only) to see the listing fees paid
   through Stripe. Any marked `refundByHandIfRejected` need a refund in the Stripe Dashboard if
   that listing is rejected (rejecting it emails the admin to do so).
10. After at least 24 hours, with the owner's approval: delete the old functions
    (`npx firebase-tools functions:delete createStripeCheckout verifyStripePayment stripeWebhook
    --region australia-southeast1 --project urbangaragesale`), delete the Stripe webhook endpoint
    in the Stripe Dashboard, delete the `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` secrets
    (`npx firebase-tools functions:secrets:destroy <name> --project urbangaragesale`) and any
    `STRIPE_*` variables in the Vercel project. Then (owner's decision) close the Stripe account
    after the last Stripe refunds are done. Only after that can the GitHub *Deploy* workflow be
    used for functions again.

**Daily Urban Pay job.** Vercel runs `/api/urbanPayment/refreshSquareTokens` daily on
Production only. It must get through the *Pre-launch lockdown* firewall rule: check that rule
doesn't block Vercel's cron request (look for 403s on that path in the Vercel logs the day after
the merge), and allow it if it does.

Refunds: rejecting a listing starts a Square refund. The payment record says `refund_pending`
until Square finishes it (`refunded`); if Square can't refund it (`refund_failed`) the admin is
emailed to refund it by hand in the Square Dashboard.

### One-time move from 1st gen `us-central1` (October 2026)

Historical: this was done in October 2026, when listing fees still went through Stripe. Kept for
the record; the Stripe steps no longer apply.

Firebase can't convert a function in place, so the new functions are created alongside the old
ones and the old ones are deleted last:

1. Deploy rules (section 4) — admins need the `admin` claim first (see below).
2. `npx firebase-tools deploy --only functions --project urbangaragesale` — answer **No** when
   asked to delete the `us-central1` functions, so the live website keeps working.
3. In Stripe (Developers → Webhooks), change the endpoint URL to the one above and copy its
   signing secret into `STRIPE_WEBHOOK_SECRET` if it changed (then redeploy functions).
4. Deploy the API (section 2) and the website (section 1); both now point at the new region.
5. Delete the old functions:
   `npx firebase-tools functions:delete createStripeCheckout verifyStripePayment stripeWebhook sendApprovalEmail sendContactResponseEmail deleteUser reportClientError healthCheck expireListings adminTopPostcodes --region us-central1 --project urbangaragesale`

## 4. Security rules and indexes (Firebase)

```bash
cd tests/rules && npm ci && npm test && cd ../..     # needs Java 21
npx firebase-tools deploy --only firestore:rules,firestore:indexes,storage --project urbangaragesale
```

Radius search needs the `garageSales` (status, geohash) index in `firestore.indexes.json`; a new
index takes a few minutes to build after deploying. Deploy indexes before the web app and
functions that use them.

**Admin access is a custom claim.** `isAdmin()` in the rules checks the `admin` claim (set only
server-side) plus a 2FA session. Before deploying rules that use it for the first time, give
existing admins the claim, then have them sign out and in again:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/sync-admin-claims.mjs          # dry run
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/sync-admin-claims.mjs --apply
```

After that, change roles from the admin dashboard (Users → Change role); it calls
`setUserRole`, which sets the claim and writes `auditLog`.

## 5. Firebase Authentication settings

- Identity Platform enabled, **SMS multi-factor authentication** on.
- SMS region policy: allow **Australia** only.
- Authorized domains include `urbangaragesales.com.au` and `www.urbangaragesales.com.au`.
- Password policy (12+ characters with a number) and **email enumeration protection**: apply
  with `scripts/set-auth-settings.mjs --apply` (see Admin scripts).

## Deploying from CI

`.github/workflows/deploy.yml` (Actions → Deploy → Run workflow) runs the whole test suite
(lint, typecheck, unit, accessibility, API, functions and security-rules tests), then deploys
rules → functions → API → website in that order.

One-time setup in GitHub (Settings → Environments), for `staging` and `production`:

- **Secrets:** `VERCEL_TOKEN`, `VERCEL_ORG_ID` (`team_zTdwXRmdLmyXkpeIFlfKp9Ft`),
  `VERCEL_WEB_PROJECT_ID`, `VERCEL_API_PROJECT_ID`, `FIREBASE_DEPLOY_SA_KEY`.
- **Variables:** `FIREBASE_PROJECT`, `APP_URL`, `SENDGRID_FROM_EMAIL`.
- On `production`, add yourself as a **required reviewer** so every production deploy is approved.
- Protect `main` (Settings → Branches): require a pull request and the "Test Suite" and
  "Security Scan" checks to pass.

## Staging

A separate Firebase project, **`urbangaragesale-staging`** (set up October 2026), with the Square
**Sandbox**, so tests never touch live payments or real users' data. The Vercel **Preview**
deployments of `urban-garage-sale` are the staging API.

| Part | Staging setup |
|---|---|
| Firebase | Blaze; Firestore `australia-southeast2`; Auth like production (email/password, SMS MFA, SMS region allowlist set to AU, 12+ character password policy, enumeration protection); Storage. Same rules and indexes: `npx firebase-tools deploy --only firestore,storage --project urbangaragesale-staging`. |
| Cloud Functions | `npx firebase-tools deploy --only functions --project urbangaragesale-staging` (from `web-app`). `web-app/functions/.env.urbangaragesale-staging` overrides `.env`. Secrets: the four `SQUARE_*` secrets with the Square **sandbox** values (see [Square listing fees](#square-listing-fees)); `SENDGRID_API_KEY`, `ANTHROPIC_API_KEY` and `META_PAGE_ACCESS_TOKEN` = `not-configured` until needed. |
| API (Vercel Preview env) | `FIREBASE_PROJECT_ID=urbangaragesale-staging`; `FIREBASE_SERVICE_ACCOUNT_JSON` = key of `urban-pay-api@urbangaragesale-staging` (`datastore.user`, `firebaseauth.admin`); `SQUARE_ENVIRONMENT=sandbox` with the Square **Sandbox** application ID, secret and its own `SQUARE_TOKEN_ENCRYPTION_KEY`; `CRON_SECRET`. Vercel crons run on Production only, so on staging run the daily Square job by hand: `curl -H "Authorization: Bearer <CRON_SECRET>" -H "x-vercel-protection-bypass: <bypass secret>" https://<preview-deployment>.vercel.app/api/urbanPayment/refreshSquareTokens`; `FRONTEND_URL`, `ALLOWED_ORIGINS` = `http://localhost:5173`. |
| Vercel Authentication | Stays on for previews. Test builds of the mobile app send a *Protection Bypass for Automation* secret (Project → Settings → Deployment Protection) via `--dart-define=VERCEL_PROTECTION_BYPASS=…`. |
| Website (local) | `cd web-app && npm run dev:staging`, then open http://localhost:5173. Settings are in `web-app/.env.staging`; put `VERCEL_PROTECTION_BYPASS=…` in `web-app/.env.staging.local` (not committed). The dev server forwards `/api` to `STAGING_API_URL` and adds the bypass, so the secret never reaches the browser. For the SMS step use the test number **0491 570 156**, code **123456** (Auth → Phone numbers for testing). |
| Mobile app | `--dart-define=FIREBASE_ENV=staging` plus a Square Sandbox `SQUARE_APPLICATION_ID` (`sandbox-…`) and the preview `API_BASE_URL`; the app refuses to start with staging Firebase and a Production Square ID or the live API. See `docs/TAP_TO_PAY_SETUP.md`. |

Run the checks in `docs/TEST_PLAN.md` against staging before deploying to production.

## Rollback

| Part | How to roll back |
|---|---|
| Website, API | Vercel → project → Deployments → previous deployment → **Promote to Production** (instant). |
| Firestore / Storage rules | `git checkout <good-commit> -- firestore.rules storage.rules`, then deploy rules (section 4). The Firebase console (Firestore → Rules) also keeps rule history. |
| Cloud Functions | `git checkout <good-commit> -- web-app/functions`, then deploy functions (section 3). |
| Data | Point-in-time recovery (7 days) or a daily backup (14 days): Firebase console → Firestore → Disaster recovery, or `npx firebase-tools firestore:databases:restore`. Restore into a **new** database first and check it before switching. |

Test a restore every quarter into a scratch database.

## Backups and monitoring

- Firestore: point-in-time recovery (7 days), daily backups kept 14 days, delete protection.
- Errors from the website, the API and Cloud Functions go to Google Cloud **Error Reporting**
  (through the `reportClientError` function). Turn on its email notifications in the Google
  Cloud console.
- `healthCheck` runs every 10 minutes and reports an error if the website or API is down.
- Billing: create a budget alert (Google Cloud → Billing → Budgets & alerts), e.g. A$50/month
  with emails at 50%, 90% and 100%, so SMS toll fraud or a runaway query is noticed early.
- Uptime: an UptimeRobot (free) monitor emails within minutes if the site is down. Set it up once
  the firewall lockdown is lifted (until then every check gets 403):
  1. Sign up at uptimerobot.com with the admin@ address and confirm the email.
  2. **New monitor** → HTTP(s) → `https://www.urbangaragesales.com.au/`, every 5 minutes,
     alert contact admin@.
  3. A **Keyword** monitor on `https://www.urbangaragesales.com.au/sitemap.xml`, alert when the
     keyword `/sale/` is *not* found. The home page is a plain file, so it loads even if the
     server functions or their Firestore reads are broken; the sitemap only lists sale pages when
     those work. (While there are no live sales it has no `/sale/` addresses and will alert; use
     `<urlset` as the keyword until there are.) Sale pages themselves come and go, so they make a
     poor fixed monitor.
  4. Optional: a monitor on `https://urban-garage-sale.vercel.app/api/urbanPayment` (the API).
  The `healthCheck` function already checks the home page and API every 10 minutes, but it only
  writes to Error Reporting, so it emails only if Error Reporting notifications are on.

## Search engines

- Google reads `/sitemap.xml` (built on each request from `publicListings`, `api/sitemap.js`).
  At launch, add the site in Google Search Console and Bing Webmaster Tools and submit the sitemap.
- **IndexNow** (Bing, DuckDuckGo, Yandex and others): the `notifySearchEngines` function sends a
  listing's sale page and suburb page to IndexNow whenever its public copy appears, changes or
  goes away. The key file is `web-app/public/<key>.txt` (key in `functions/lib/indexNow.js`; change
  both together). It only runs on the production project with `INDEXNOW_ENABLED=true` in
  `functions/.env`. **Turn on at launch:** lift the firewall lockdown, check
  `https://www.urbangaragesales.com.au/<key>.txt` shows the key, set `INDEXNOW_ENABLED=true`,
  then redeploy functions (`npx firebase-tools deploy --only functions:notifySearchEngines --project urbangaragesale`).
  Failures are logged and emailed to `ADMIN_REVIEW_EMAIL`; Bing Webmaster Tools → IndexNow shows
  what arrived.

## App Check

The website sends App Check tokens (reCAPTCHA Enterprise) once `VITE_APPCHECK_SITE_KEY` is set.
To enforce:

1. Watch Firebase console → App Check → Metrics for a week; verified requests should be ~100%
   for the web app.
2. Enforce for Firestore and Storage in the console (App Check → APIs).
3. Set `ENFORCE_APP_CHECK=true` in `web-app/functions/.env` and redeploy functions.
4. Set `APP_CHECK_ENFORCE=true` on the API **only after** the mobile app sends App Check tokens.

## Service accounts

The API should not use the all-powerful `firebase-adminsdk` account. Create a least-privilege
one and rotate its key every 90 days:

```bash
gcloud iam service-accounts create urban-pay-api --project urbangaragesale
# Firestore read/write, and Auth (verify sessions, set the 2FA claim). Nothing else.
for role in roles/datastore.user roles/firebaseauth.admin; do
  gcloud projects add-iam-policy-binding urbangaragesale \
    --member serviceAccount:urban-pay-api@urbangaragesale.iam.gserviceaccount.com --role $role
done
gcloud iam service-accounts keys create /secure/place/urban-pay-api.json \
  --iam-account urban-pay-api@urbangaragesale.iam.gserviceaccount.com
```

App Check tokens are verified with Google's public keys, so no role is needed for them. Store the key in Vercel with
`vercel env add FIREBASE_SERVICE_ACCOUNT_JSON production --sensitive` (paste at the prompt),
redeploy the API, check it works, then delete the old key in IAM and every local copy.

## Admin scripts

Run with a service account key stored **outside** the project folder:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/sync-2fa-claims.mjs          # dry run
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/sync-2fa-claims.mjs --apply
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/sync-admin-claims.mjs --apply
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/set-auth-settings.mjs          # show settings
GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json node scripts/set-auth-settings.mjs --apply  # apply them
```

### If the only admin is locked out (lost phone)

1. Remove the lost phone: `node scripts/sync-admin-claims.mjs --apply --reset-2fa you@example.com`
2. Sign in with your password, verify your email if asked, and enrol the new mobile number on
   the Profile page.
3. If the account had lost admin access: `node scripts/sync-admin-claims.mjs --apply --grant you@example.com`,
   then sign out and in again.

Keep a **second admin account** (a different person or phone) so this is rarely needed.

`scripts/cleanup-past-listings.js` and `scripts/cleanup-orphaned-saved-listings.js` read the
same credentials from `.env` (`FIREBASE_SERVICE_ACCOUNT_JSON`).

## Mobile app (Flutter)

The Android app bundle needs the real signing key in `android/key.properties` (not in git: `storeFile`,
`storePassword`, `keyAlias`, `keyPassword`), and refuses to build without it. Test APKs still use the debug keys.

Build with the Square Production application ID (and, for a non-production API, its address):
`flutter build appbundle --dart-define=SQUARE_APPLICATION_ID=<application id> [--dart-define=API_BASE_URL=https://…/api]`
(Android) or `flutter build ipa --dart-define=…` (iOS). Needs Flutter 3.44 or later. Tap to Pay setup, testing and the iPhone entitlement:
`docs/TAP_TO_PAY_SETUP.md`.

Process documents in this folder (testing strategy, risk assessment, compliance checklist and
so on) predate the October 2026 security changes; check details against this guide.
