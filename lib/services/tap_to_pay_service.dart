// lib/services/tap_to_pay_service.dart

import 'dart:io';
import 'dart:math';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:square_mobile_payments_sdk/square_mobile_payments_sdk.dart';
import '../models/sale.dart';
import 'pending_card_sales.dart';
import 'urban_pay_service.dart';

/// A problem the seller can act on, with a message suitable for showing them.
class TapToPayException implements Exception {
  final String message;
  TapToPayException(this.message);

  @override
  String toString() => message;
}

/// A new ID for one attempt at a payment (the SDK makes its idempotency key from it, and refuses
/// an ID it has seen before). 32 random hex characters.
String newPaymentAttemptId([Random? random]) {
  final r = random ?? Random.secure();
  return List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
}

/// What to tell the seller when Square's payment screen ends without a payment.
String paymentErrorMessage(PaymentErrorCode code) {
  switch (code) {
    case PaymentErrorCode.canceled:
      return 'Payment cancelled.';
    case PaymentErrorCode.locationServicesDisabled:
    case PaymentErrorCode.locationPermissionNeeded:
      return 'Turn on location services for Urban Pay to take Tap to Pay payments.';
    case PaymentErrorCode.deviceClockSkewed:
    case PaymentErrorCode.deviceTimeDoesNotMatchServerTime:
      return 'Your phone\'s clock is wrong. Turn on automatic date and time, then try again.';
    case PaymentErrorCode.noNetwork:
    case PaymentErrorCode.timeout:
      return 'No internet connection. Tap to Pay needs the internet; check your connection and try again.';
    case PaymentErrorCode.notAuthorized:
      return 'Square signed this phone out. Try the payment again.';
    case PaymentErrorCode.paymentAlreadyInProgress:
      return 'A payment is already in progress.';
    case PaymentErrorCode.obsoleteSdk:
      return 'Update the Urban Pay app to keep taking card payments.';
    default:
      return 'The payment did not go through (${code.name}). No money was taken; please try again.';
  }
}

/// Takes Tap to Pay payments with Square's Mobile Payments SDK: the customer taps their card or
/// phone on the back of the seller's phone (iPhone XS or later on iOS 17.1+, or an NFC Android
/// phone on Android 9+). The money goes to the seller's own Square account.
///
/// Every payment is approved by the server first (limits, a live garage sale), taken for exactly
/// that amount, and then recorded by the server after it checks the payment with Square.
class TapToPayService {
  TapToPayService._();
  static final TapToPayService instance = TapToPayService._();

  final SquareMobilePaymentsSdk _sdk = SquareMobilePaymentsSdk();
  final UrbanPayService _api = UrbanPayService();
  final PendingCardSales _pending = PendingCardSales();

  String? _authorizedUid;
  String? _authorizedLocationId;
  DateTime? _authorizedUntil;

  /// True once signed in to Square's sandbox (test payments with a mock reader, no real money).
  bool sandbox = false;

  Future<void> _ensurePermissions() async {
    // Square checks where every payment is taken.
    final location = await Permission.locationWhenInUse.request();
    if (!location.isGranted) {
      throw TapToPayException('Allow location access for Urban Pay in your phone settings to take Tap to Pay payments.');
    }
    // Android: Square identifies the device it is talking to.
    if (Platform.isAndroid) await Permission.phone.request();
  }

  /// Signs the SDK in as the current seller. The phone's Square token lasts 24 hours, so it is
  /// renewed when it is close to running out, or when someone else signs in to the app.
  Future<void> _authorize(String garageSaleId, {bool force = false}) async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    final state = await _sdk.authManager.getAuthorizationState();
    final fresh = _authorizedUntil != null && _authorizedUntil!.isAfter(DateTime.now().add(const Duration(minutes: 10)));
    if (!force && state == AuthorizationState.authorized && uid == _authorizedUid && fresh) return;

    if (state == AuthorizationState.authorized) await _sdk.authManager.deauthorize();
    final auth = await _api.authorizeSquareDevice(garageSaleId);
    try {
      await _sdk.authManager.authorize(auth.accessToken, auth.locationId);
    } on AuthorizeError catch (e) {
      throw TapToPayException(switch (e.code) {
        AuthorizationErrorCode.noNetwork => 'No internet connection. Check your connection and try again.',
        AuthorizationErrorCode.locationNotActivatedForCardProcessing =>
          'Your Square account isn\'t set up to take card payments yet. Finish setting it up in Square.',
        AuthorizationErrorCode.unsupportedCountry => 'Square Tap to Pay only works in Australia for Urban Pay.',
        AuthorizationErrorCode.deviceTimeDoesNotMatchServerTime =>
          'Your phone\'s clock is wrong. Turn on automatic date and time, then try again.',
        _ => 'Square could not sign this phone in (${e.code.name}). Please try again.',
      });
    }
    _authorizedUid = uid;
    _authorizedLocationId = auth.locationId;
    _authorizedUntil = auth.expiresAt ?? DateTime.now().add(const Duration(hours: 23));
    sandbox = auth.sandbox;
    if (sandbox) {
      // Square's sandbox has no real Tap to Pay: a floating mock reader takes test payments.
      try {
        await _sdk.readerManager.showMockReaderUI();
      } catch (_) {}
    }
  }

  /// On iPhone, the seller accepts Apple's Tap to Pay terms once (linking their Apple ID to their
  /// Square account) before the first payment. Does nothing on Android.
  Future<void> _ensureIPhoneReady() async {
    if (!Platform.isIOS || sandbox) return;
    try {
      if (!await _sdk.tapToPaySettings.isDeviceCapable()) {
        throw TapToPayException('This iPhone can\'t take Tap to Pay payments. It needs an iPhone XS or later on iOS 17.1 or later.');
      }
      if (!await _sdk.tapToPaySettings.isAppleAccountLinked()) {
        await _sdk.tapToPaySettings.linkAppleAccount();
      }
    } on TapToPayError catch (e) {
      throw TapToPayException(switch (e.code) {
        TapToPayErrorCode.linkingCanceled => 'Accept Apple\'s Tap to Pay terms to take card payments on this iPhone.',
        TapToPayErrorCode.passcodeDisabled => 'Set a passcode on this iPhone to use Tap to Pay.',
        TapToPayErrorCode.unsupportedOSVersion => 'Update iOS to use Tap to Pay.',
        TapToPayErrorCode.unsupportedDeviceModel => 'This iPhone can\'t take Tap to Pay payments (it needs an iPhone XS or later).',
        _ => 'Tap to Pay could not be set up on this iPhone (${e.code.name}).',
      });
    }
  }

  /// Takes a card payment for [amount] dollars and records the sale. Returns the Square payment ID.
  Future<String> charge({
    required String garageSaleId,
    required double amount,
    required String description,
  }) async {
    await _ensurePermissions();
    await _authorize(garageSaleId);
    await _ensureIPhoneReady();

    final CardPaymentApproval approval =
        await _api.startCardPayment(amount: amount, description: description, garageSaleId: garageSaleId);
    // The seller connected a different Square account (or location) since this phone signed in:
    // sign in again so the payment goes to the account the server approved it for.
    if (approval.locationId != _authorizedLocationId) {
      await _authorize(garageSaleId, force: true);
      if (approval.locationId != _authorizedLocationId) {
        throw TapToPayException('Your Square account changed. Please try the payment again.');
      }
    }

    final Payment payment;
    try {
      payment = await _sdk.paymentManager.startPayment(
        PaymentParameters(
          amountMoney: Money(amount: approval.amountCents, currencyCode: CurrencyCode.aud),
          appFeeMoney: approval.appFeeCents > 0
              ? Money(amount: approval.appFeeCents, currencyCode: CurrencyCode.aud)
              : null,
          paymentAttemptId: newPaymentAttemptId(),
          referenceId: approval.referenceId,
          locationId: approval.locationId,
          note: approval.note,
          // Online only: Tap to Pay can't take offline payments, and the server must be able to
          // check each payment with Square straight away.
          processingMode: ProcessingMode.onlineOnly,
          autocomplete: true,
          allowCardSurcharge: false,
        ),
        const PromptParameters(mode: PromptMode.defaultMode, additionalPaymentMethods: []),
      );
    } on PaymentError catch (e) {
      throw TapToPayException(paymentErrorMessage(e.code));
    } on ArgumentError {
      throw TapToPayException('The payment did not go through. No money was taken; please try again.');
    }

    final paymentId = payment.id;
    if (payment is! OnlinePayment || payment.status != PaymentStatus.complete || paymentId == null) {
      throw TapToPayException('The payment did not complete. Check your Square Dashboard before trying again.');
    }

    // Kept on the phone until the server has recorded it, so the sale isn't lost.
    await _pending.add(PendingCardSale(
      uid: FirebaseAuth.instance.currentUser?.uid ?? '',
      paymentId: paymentId,
      referenceId: approval.referenceId,
      description: description,
    ));
    await _recordSale(paymentId, approval.referenceId, description);
    return paymentId;
  }

  /// Records card sales this phone took but couldn't record (no connection, or the app closed).
  /// Run when the dashboard opens. Sales the server refuses for good are dropped; others wait for
  /// the next try. Returns how many were recorded.
  Future<int> retryPendingSales() async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    if (uid == null) return 0;
    var recorded = 0;
    for (final sale in await _pending.all()) {
      if (sale.uid != uid) continue;
      try {
        await _api.recordCardSale(paymentId: sale.paymentId, referenceId: sale.referenceId, description: sale.description);
        await _pending.remove(sale.paymentId);
        recorded++;
      } on ApiException catch (e) {
        if (e.isFinal) await _pending.remove(sale.paymentId);
      } catch (_) {
        // Offline: try again next time.
      }
    }
    return recorded;
  }

  /// Stops waiting for the customer's card.
  Future<void> cancel() async {
    try {
      await _sdk.paymentManager.cancelPayment();
    } catch (_) {}
  }

  /// Signs Square out of this phone (when the seller signs out of the app).
  Future<void> signOut() async {
    _authorizedUid = null;
    _authorizedLocationId = null;
    _authorizedUntil = null;
    try {
      await _sdk.authManager.deauthorize();
    } catch (_) {}
  }

  // The customer has already paid at this point, so a failed save is retried before giving up.
  Future<void> _recordSale(String paymentId, String referenceId, String description) async {
    for (var attempt = 1; ; attempt++) {
      try {
        await _api.recordCardSale(paymentId: paymentId, referenceId: referenceId, description: description);
        await _pending.remove(paymentId);
        return;
      } catch (e) {
        if (attempt == 3) {
          throw TapToPayException(
            'The customer has paid, but the sale could not be saved to your records yet. '
            'Payment reference: $paymentId. It will be saved automatically when you are back online; '
            'the payment is safe in Square.',
          );
        }
        await Future<void>.delayed(Duration(seconds: attempt * 2));
      }
    }
  }
}
