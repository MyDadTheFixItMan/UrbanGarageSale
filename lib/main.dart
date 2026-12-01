import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';
import 'screens/sign_in_screen.dart';
import 'screens/urban_pay_home.dart';
import 'services/tap_to_pay_service.dart';
import 'firebase_options.dart';
import 'config/api_config.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Australian date and number formats throughout the app
  Intl.defaultLocale = 'en_AU';
  await initializeDateFormatting('en_AU');

  // Square's Mobile Payments SDK is started natively at launch with this ID.
  if (squareApplicationId.isEmpty) {
    throw StateError('Missing SQUARE_APPLICATION_ID (set via --dart-define).');
  }
  // A staging build must use Square's sandbox and a non-live API, so test data never mixes with live.
  if (firebaseEnv == 'staging' && (!squareSandbox || apiBaseUrl == productionApiBaseUrl)) {
    throw StateError('FIREBASE_ENV=staging needs a sandbox SQUARE_APPLICATION_ID and a non-production API_BASE_URL.');
  }

  // Initialize Firebase
  await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);

  // Sign Square out of the phone when the seller signs out, so the next person can't take
  // payments into their account. Square is signed in when they first take a Tap to Pay payment.
  FirebaseAuth.instance.authStateChanges().listen((user) {
    if (user == null) TapToPayService.instance.signOut();
  });

  runApp(const MyApp());
}

class MyApp extends StatelessWidget {
  const MyApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Urban Garage Sale',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF001F3F),
          brightness: Brightness.light,
        ),
        useMaterial3: true,
        fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, Roboto',
      ),
      home: StreamBuilder<User?>(
        stream: FirebaseAuth.instance.authStateChanges(),
        builder: (context, snapshot) {
          // Show Urban Pay home with Tap to Pay if authenticated
          if (snapshot.hasData && snapshot.data != null) {
            return const UrbanPayHome();
          }
          // Sign in (password, then SMS code for accounts with 2FA)
          return const SignInScreen();
        },
      ),
    );
  }
}
