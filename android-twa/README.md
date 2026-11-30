# Urban Garage Sales – Android app (Google Play)

This is the Play Store app. It is a Trusted Web Activity: a thin Android shell that opens
https://www.urbangaragesales.com.au full-screen in Chrome. All features come from the website,
so a normal web deploy updates the app too. Only rebuild this when the app itself changes
(icon, name, colours, Android version requirements).

Generated with Bubblewrap (`@bubblewrap/core` 1.27), then moved to Gradle 9.5 and Android Gradle
Plugin 9.3.3 so it builds with Android Studio's bundled Java.

- Package name: `au.com.urbangaragesales.app` (can never change once published)
- Settings: [twa-manifest.json](twa-manifest.json) and [app/build.gradle](app/build.gradle)

## Signing key

This app uses the same upload key as the Urban Pay app. Neither is in this repo:

- `C:\Keys\urbangaragesale-upload.jks` (alias `upload`, SHA-256 `D7:1C:4B:07…4F:51:61`, valid to 2054)
- `android\key.properties` (git-ignored; the passwords). The build reads it automatically.

Keep a backup of the .jks file and its password somewhere safe (e.g. a password manager). With Play App Signing turned on,
a lost upload key can be reset through Play Console support, but it takes days.

## Website link (assetlinks.json)

[web-app/public/.well-known/assetlinks.json](../web-app/public/.well-known/assetlinks.json) proves the
site and the app belong together; without it the app shows a browser address bar. It must list:

1. the upload key fingerprint (already there, `D7:1C:4B:07…`), and
2. the **Play app signing key** fingerprint from Play Console → *Test and release → App integrity*
   (add it once the app is created in Play Console, then deploy the website).

## Building a new version

1. Bump `versionCode` (must go up by 1 every upload) and `versionName` in `app/build.gradle`,
   and `appVersionCode` / `appVersionName` in `twa-manifest.json`.
2. Build (PowerShell):

   ```powershell
   $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
   .\gradlew.bat bundleRelease
   ```

   From a git worktree (no `android\key.properties` there), add
   `"-PuploadKeyProperties=C:\Users\servi\OneDrive\Documents\UrbanGarageSale\android\key.properties"`.

3. Upload `app\build\outputs\bundle\release\app-release.aab` in Play Console.
