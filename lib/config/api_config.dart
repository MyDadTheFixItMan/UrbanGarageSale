// lib/config/api_config.dart

/// Base URL of the Urban Pay API (the Vercel project "urban-garage-sale"), without a trailing
/// slash. Override per build, e.g. for a staging API:
///   flutter run --dart-define=API_BASE_URL=https://staging-api.example.com/api
const String apiBaseUrl = String.fromEnvironment(
  'API_BASE_URL',
  defaultValue: productionApiBaseUrl,
);

/// The live API, which test (staging) builds must never call.
const String productionApiBaseUrl = 'https://urban-garage-sale.vercel.app/api';

/// Vercel "Protection Bypass for Automation" secret, for test builds that call a preview
/// deployment (Vercel Authentication blocks the app otherwise). Never set it for release builds.
const String vercelProtectionBypass = String.fromEnvironment('VERCEL_PROTECTION_BYPASS');

/// The Square application ID (Square Developer Console > Credentials). Public, not a secret. The
/// native code reads the same --dart-define to start Square's Mobile Payments SDK at launch
/// (android/app/build.gradle.kts, ios/Runner/AppDelegate.swift). Sandbox IDs start "sandbox-".
const String squareApplicationId = String.fromEnvironment('SQUARE_APPLICATION_ID');

/// Test builds use Square's sandbox: no real money, and a mock card reader instead of Tap to Pay.
bool get squareSandbox => squareApplicationId.startsWith('sandbox-');
