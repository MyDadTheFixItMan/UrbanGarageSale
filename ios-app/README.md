# Urban Garage Sales – iPhone app (App Store)

The iPhone app for shoppers. It's a [Capacitor](https://capacitorjs.com) app: a native iPhone shell
that opens https://www.urbangaragesales.com.au full-screen, plus a few native phone features the
website switches on when it's running inside the app:

| Feature | How |
|---|---|
| Share a sale (link or flyer image) | The iPhone share sheet (`@capacitor/share` for links; the flyer image uses the web view's own share sheet, which iPhones support from iOS 15) |
| Paying for a listing | The Square checkout opens in a Safari sheet over the app (`@capacitor/browser`), so 3-D Secure, bank pages and Apple Pay work. Closing it takes the seller to My Listings |
| "Sales near me" | The app's own location permission (`@capacitor/geolocation`), so iPhones don't ask twice |
| Directions | Opens Apple Maps (one sale), or Apple/Google Maps for a route with several stops |
| Sign in with Google | Native Google sign-in (`@capacitor-firebase/authentication`). Google blocks its sign-in page inside apps, so the website's popup can't be used |
| Sign in with Apple | Same way. Hidden until it's set up (see below) |
| Notifications | Ready in the app (`@capacitor/push-notifications`) but **not used yet**: nothing asks for permission, and there's no server to send them |

The website code for all of this is in [web-app/src/lib/nativeApp.js](../web-app/src/lib/nativeApp.js).
In a normal browser none of it runs, so the website works exactly as before.

`@capacitor/core` is pinned to the same exact version in `web-app/package.json` and
`ios-app/package.json`. Update them together, never one alone (Dependabot PRs for either should
be closed and done by hand).

- Bundle ID: `au.com.urbangaragesales.app` (same as the Android app; can't change once published)
- Name under the icon: **Urban Sales** (same as Android)
- iPhone only (no iPad layout), portrait only, iOS 15 or later
- Settings: [capacitor.config.json](capacitor.config.json); the Xcode project is in `ios/App`

This folder has nothing to do with the `ios/`, `android/` and `lib/` folders at the top of the repo.
Those are the separate Urban Pay (Flutter) app.

## Why it loads the live website

The app opens the live site (`server.url`) instead of carrying a copy of the website inside it:

- **Sign-in security checks only work on the real domain.** reCAPTCHA (SMS codes and 2FA), App
  Check and the Google Maps key are all locked to `www.urbangaragesales.com.au`. A copy inside the
  app would run from `capacitor://localhost` and all three would fail.
- **The website isn't only static files.** `/api`, the sale pages Google indexes (`/sale/...`,
  `/garage-sales/...`) and the checkout return pages are served by Vercel.
- **Website updates reach the app straight away**, without a new App Store review each time.

The cost: the app needs an internet connection (it shows a "You're offline" page without one), and
Apple looks harder at apps that load a website (guideline 4.2), which is why the native features
above matter.

Only pages on `www.urbangaragesales.com.au` and `urbangaragesales.com.au` open inside the app.
Every other link (Facebook, WhatsApp, maps, email) opens in its own app or in Safari, and the Square
checkout opens in a Safari sheet.

Security: the native features only answer the website's own pages.
[App/AppBridgeViewController.swift](ios/App/App/AppBridgeViewController.swift) (the app's only
screen, from `Main.storyboard`) refuses any call that doesn't come from the main page of
`https://www.urbangaragesales.com.au` (or the bare domain), so frames inside a page (reCAPTCHA,
ads) and other sites can't use them. It checks both ways Capacitor takes calls: plugin messages
and `prompt()` (Capacitor's synchronous calls, such as its cookie handling). If a Capacitor update
stops these checks installing, the app stops at launch, so test every Capacitor update on
TestFlight before release. Release builds have no web inspector and no Capacitor logging (both
Capacitor defaults); Debug builds have both.

## What you need

- An **Apple Developer Program** membership (A$149 a year), enrolled as the business if you want
  "Urban Garage Sales" shown as the seller.
- **Either** a Mac with Xcode 16.3 or later (free from the Mac App Store), **or** a cloud build
  service such as [Codemagic](https://codemagic.io) (free tier is enough to start). A Windows PC
  can't build iPhone apps.
- Node.js 22 or later on the machine doing the build.
- An iPhone for testing (through TestFlight).

## One-off set-up

### 1. Apple Developer: the App ID and App Store Connect record

1. [developer.apple.com](https://developer.apple.com/account) → Certificates, IDs & Profiles →
   Identifiers → **+** → App IDs → App. Description "Urban Garage Sales", Bundle ID **Explicit**
   `au.com.urbangaragesales.app`. Tick **Sign in with Apple** and **Push Notifications**. Register.
   (With automatic signing Xcode can also do this for you the first time you build.)
2. [App Store Connect](https://appstoreconnect.apple.com) → Apps → **+** → New App: platform iOS,
   name "Urban Garage Sales" (the store name can be longer than "Urban Sales" under the icon),
   language English (Australia), bundle ID `au.com.urbangaragesales.app`, SKU e.g. `ugs-ios-1`.

### 2. Firebase: register the iPhone app (production project `urbangaragesale`)

1. Firebase console → project **urbangaragesale** → Project settings → General → Your apps →
   **Add app** → iOS. Bundle ID `au.com.urbangaragesales.app`, nickname "Urban Sales iOS".
   App Store ID can be added later.
2. Make sure **Google** is turned on under Authentication → Sign-in method *before* downloading
   the settings file, so the file includes the Google sign-in client ID.
3. Download **GoogleService-Info.plist** and put it here:

   ```
   ios-app/ios/App/App/GoogleService-Info.plist
   ```

   The Xcode project already expects it there (it shows in red until the file exists). It's
   git-ignored: **never commit it**, the repo is public. Keep a copy in your password manager.
   Without it the app closes as soon as it opens.
4. Copy `ios-app/ios/App/Secrets.example.xcconfig` to `ios-app/ios/App/Secrets.xcconfig` (same
   folder; git-ignored). Open GoogleService-Info.plist, copy the value of **REVERSED_CLIENT_ID**
   (looks like `com.googleusercontent.apps.1234-abcd`) and put it after
   `GOOGLE_REVERSED_CLIENT_ID = ` in Secrets.xcconfig. Debug and Release builds both read it
   (through `ios/shared.xcconfig`). Without it the app builds, but Google sign-in fails.
5. App Check: if App Check is ever **enforced** for Firestore, Storage or Functions, nothing changes
   for the app, because the app runs the website's own App Check (reCAPTCHA Enterprise) on the
   website's domain.

### 3. Sign in with Apple (needed before App Store review)

Apple requires an equivalent privacy-friendly sign-in option (Sign in with Apple) in any app that
offers Google sign-in (guideline 4.8). The button is built but hidden until this is done:

1. Apple Developer → Identifiers → the App ID → make sure **Sign in with Apple** is ticked
   (Enable as a primary App ID).
2. Firebase console → Authentication → Sign-in method → **Apple** → Enable. For an iPhone-only
   sign-in nothing else is needed there (the Services ID, team ID and key fields are only for Apple
   sign-in on the website or Android). Save.
3. In [web-app/src/lib/nativeApp.js](../web-app/src/lib/nativeApp.js) set
   `SHOW_APPLE_SIGN_IN_IN_APP = true`, then deploy the website. "Continue with Apple" then shows in
   the app only. The website still shows Google only (`ENABLED_PROVIDERS` in
   `web-app/src/pages/login/OAuthButtons.jsx`).
4. If someone chooses "Hide my email", Apple gives a private relay address. For emails from the
   site to reach them, register the sending domain in Apple Developer → Services → **Sign in with
   Apple for Email Communication** (add `urbangaragesales.com.au` and the address the site sends from).

### 4. Google sign-in

Nothing extra beyond step 2: the Firebase iOS app creates the Google iOS client automatically.
If sign-in says the app is missing a URL scheme, step 2.4 wasn't done (or Xcode needs a Clean
Build Folder after adding Secrets.xcconfig).

## Building and uploading to TestFlight (on a Mac)

```bash
cd ios-app
npm ci              # installs Capacitor and the plugins
npx cap sync ios    # links the plugins into the Xcode project (run after every npm change)
npx cap open ios    # opens Xcode
```

Then in Xcode:

1. Check `App/App/GoogleService-Info.plist` and `App/Secrets.xcconfig` are there (step 2).
2. Click the **App** project → **App** target → **Signing & Capabilities** → Team: your Apple
   Developer team, leave "Automatically manage signing" ticked. The Sign in with Apple and Push
   Notifications capabilities are already listed (from `App/App.entitlements`).
3. First time: plug in your iPhone, pick it at the top, press **Run** (▶) to try the app.
4. For each upload, raise **Build** (General tab; e.g. 1 → 2). Change **Version** (1.0 → 1.1) for
   a new public release.
5. Pick **Any iOS Device (arm64)** at the top → menu **Product → Archive**.
6. In the Organizer window that opens → **Distribute App** → **App Store Connect** → **Upload**.
7. About 10–30 minutes later the build shows in App Store Connect → your app → **TestFlight**.
   Add yourself as an internal tester and install it with the TestFlight app on your iPhone.

## Building with Codemagic (no Mac)

1. Sign up at codemagic.io with the GitHub account and add this repository.
2. Teams → Integrations → **Developer Portal**: add an App Store Connect API key (App Store
   Connect → Users and Access → Integrations → Keys → **+**, role App Manager; download the .p8
   once). Then Teams → Code signing identities → iOS certificates → **Generate** an Apple
   Distribution certificate, and under iOS provisioning profiles **Fetch** the App Store profile
   for `au.com.urbangaragesales.app`.
3. Environment variables (group `ios_app`, mark as **Secure**): `GOOGLE_SERVICE_INFO_PLIST` =
   the contents of GoogleService-Info.plist encoded as base64 (`base64 -i GoogleService-Info.plist`
   on a Mac, or `[Convert]::ToBase64String([IO.File]::ReadAllBytes("GoogleService-Info.plist"))` in
   PowerShell), and `GOOGLE_REVERSED_CLIENT_ID` = the REVERSED_CLIENT_ID value from that file.
4. Add a `codemagic.yaml` at the top of the repo (not added yet, so nothing builds by accident):

   ```yaml
   workflows:
     ios-app:
       name: iPhone app (TestFlight)
       instance_type: mac_mini_m2
       integrations:
         app_store_connect: <name of the API key from step 2>
       environment:
         groups: [ios_app]
         xcode: latest
         node: 22
         ios_signing:
           distribution_type: app_store
           bundle_identifier: au.com.urbangaragesales.app
       scripts:
         - name: Install and sync
           script: |
             cd ios-app
             npm ci
             echo "$GOOGLE_SERVICE_INFO_PLIST" | base64 --decode > ios/App/App/GoogleService-Info.plist
             echo "GOOGLE_REVERSED_CLIENT_ID = $GOOGLE_REVERSED_CLIENT_ID" > ios/App/Secrets.xcconfig
             npx cap sync ios
         - name: Set build number
           script: |
             cd ios-app/ios/App
             agvtool new-version -all $(($(app-store-connect get-latest-testflight-build-number "$APP_STORE_APPLE_ID") + 1))
         - name: Build
           script: |
             xcode-project use-profiles
             xcode-project build-ipa --project ios-app/ios/App/App.xcodeproj --scheme App
       artifacts:
         - build/ios/ipa/*.ipa
       publishing:
         app_store_connect:
           auth: integration
           submit_to_testflight: false
   ```

   `APP_STORE_APPLE_ID` is the number in the App Store Connect app page address.

## Before sending it for App Store review

- **Turn off the pre-launch lock.** While the Vercel Firewall "Pre-launch lockdown" rule is on,
  the app shows the 403 page to everyone except you on your home internet, including TestFlight
  testers and Apple's reviewers. Apple will reject an app that doesn't load.
- **Sign in with Apple** turned on (section 3).
- **A demo account for Apple's reviewer** (App Store Connect → App Review Information). Creating a
  listing needs an SMS code, which the reviewer can't receive, so either give an account that only
  browses and saves favourites, or add a Firebase test phone number for it (Authentication →
  Sign-in method → Phone → Phone numbers for testing) and put the number and code in the review notes.
- **Decide how paid listings work in the app** (below).
- App Store Connect → **App Privacy**: answer the questions to match
  [App/PrivacyInfo.xcprivacy](ios/App/App/PrivacyInfo.xcprivacy) (email, name, phone, user ID,
  sale address, photos, purchase history; none used for tracking). Privacy policy URL:
  https://www.urbangaragesales.com.au/Privacy. Support URL: https://www.urbangaragesales.com.au/Contact.
- Screenshots: 6.9" iPhone (1320 × 2868) at least.
- Delete the test listings on production.

## Paid listings on iPhone

Undecided. Selling listing fees through Square (or any card processor) inside an iPhone app can break Apple's rule that
digital purchases go through Apple's in-app purchase (guideline 3.1.1). Today the app works like
the website: the Square checkout opens in a Safari sheet over the app. The seller isn't signed in
inside that sheet (it has Safari's cookies, not the app's), so for app payments Square returns to
a public page, `/app-payment-done`, that just says "Payment received" and "Tap Done to return to
the app". The Square webhook (`squareWebhook`) records the payment; tapping Done refreshes My
Listings. The app asks for this by sending `app: true` to the `createListingCheckout` function, so
it needs that function deployed as well as the website.

The switch `HIDE_PAID_LISTINGS_IN_IOS_APP` in
[web-app/src/lib/nativeApp.js](../web-app/src/lib/nativeApp.js) (off now) hides buying a listing in
the iPhone app only: the price (the "drafts are kept for 2 days" note stays), the Publish button
for paid listings, and the Payment page's pay button. "Pay" on My Listings becomes "Use a code",
which opens the free listing code screen. Drafts, free periods and free listing codes keep working.
It's a website setting, so turning it on or off needs a website deploy, not an app update.

## Notifications (not live)

The app can receive notifications, but nothing uses them yet. To use them you'd still need:

1. An APNs key: Apple Developer → Keys → **+** → Apple Push Notifications service. Upload it to
   Firebase (Project settings → Cloud Messaging → Apple app configuration) if sending through
   Firebase Cloud Messaging, or keep it for sending straight to Apple.
2. A way for people to turn them on in the app (e.g. "Tell me about new sales near me"), which
   calls `enablePushNotifications()` from `web-app/src/lib/nativeApp.js`, then saves the returned
   token against their account (a new Firestore field, with rules so only they can write it).
3. Server code (a Cloud Function) that decides who to notify and sends to those tokens, and removes
   tokens Apple reports as no longer valid.
4. If sending through Firebase Cloud Messaging, the `@capacitor-firebase/messaging` plugin instead
   of (or as well as) `@capacitor/push-notifications`, because FCM needs its own token.
5. Update the App Privacy answers.

## Updating the app

- Website changes: just deploy the website. The app picks them up next time it opens.
- Plugin or Capacitor updates, icon, name or permission text: change here, `npx cap sync ios`,
  raise the Build number, archive and upload again.
- Icon and launch screen: [resources/make_icons.py](resources/make_icons.py) makes them from the
  2026 logo. The App Store icon is 1024 × 1024 with no transparency.
