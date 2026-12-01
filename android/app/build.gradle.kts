import java.util.Base64
import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// The Play Store signing key is read from android/key.properties (not in git): storeFile,
// storePassword, keyAlias and keyPassword.
val keyPropertiesFile = rootProject.file("key.properties")

// Square's Mobile Payments SDK, also used directly by MainApplication to start it at launch.
// Keep in step with the version square_mobile_payments_sdk (pubspec.yaml) is built against.
val squareSdkVersion = "2.7.0"

// --dart-define values (Flutter passes them base64 encoded). The Square application ID is
// public, not a secret: SQUARE_APPLICATION_ID, the same value the Dart code reads.
val dartDefines: Map<String, String> = (project.findProperty("dart-defines") as String? ?: "")
    .split(",")
    .filter { it.isNotBlank() }
    .map { String(Base64.getDecoder().decode(it)) }
    .filter { it.contains("=") }
    .associate { it.substringBefore("=") to it.substringAfter("=") }
val keyProperties = Properties().apply {
    if (keyPropertiesFile.exists()) keyPropertiesFile.inputStream().use { load(it) }
}

android {
    namespace = "com.example.urbangarageSale"
    // permission_handler_android 14 is built against Android 37 and requires apps to match.
    compileSdk = maxOf(flutter.compileSdkVersion, 37)
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.example.urbangarageSale"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        // Square's Mobile Payments SDK (Tap to Pay on Android) needs Android 9 or later, and
        // supports target SDK 36 at most.
        minSdk = maxOf(flutter.minSdkVersion, 28)
        targetSdk = minOf(flutter.targetSdkVersion, 36)
        resValue("string", "square_application_id", dartDefines["SQUARE_APPLICATION_ID"] ?: "")
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (keyPropertiesFile.exists()) {
            create("release") {
                storeFile = file(keyProperties.getProperty("storeFile"))
                storePassword = keyProperties.getProperty("storePassword")
                keyAlias = keyProperties.getProperty("keyAlias")
                keyPassword = keyProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // Without key.properties, test APKs and `flutter run --release` use the debug keys.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            // Square's SDK doesn't support code shrinking (it can strip code the SDK needs).
            isMinifyEnabled = false
            isShrinkResources = false
        }
    }

    buildFeatures {
        // square_application_id (defaultConfig) is a generated string resource.
        resValues = true
    }

    packaging {
        resources {
            pickFirsts.add("META-INF/versions/9/OSGI-INF/MANIFEST.MF")
        }
    }
}

dependencies {
    implementation("com.squareup.sdk:mobile-payments-sdk:$squareSdkVersion")
}

// App bundles go to the Play Store, so they must never be signed with the public debug keys.
tasks.matching { it.name == "bundleRelease" }.configureEach {
    doFirst {
        if (!keyPropertiesFile.exists()) {
            throw GradleException("android/key.properties is missing: a store build needs the real signing key.")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
