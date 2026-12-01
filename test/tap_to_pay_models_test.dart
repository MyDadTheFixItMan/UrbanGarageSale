import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:square_mobile_payments_sdk/square_mobile_payments_sdk.dart';
import 'package:urban_garage_sale/models/sale.dart';
import 'package:urban_garage_sale/services/tap_to_pay_service.dart';

void main() {
  test('SquareDeviceAuthorization reads the API response', () {
    final auth = SquareDeviceAuthorization.fromJson({
      'success': true,
      'accessToken': 'EAAA-device',
      'locationId': 'LOC1',
      'expiresAt': '2026-12-02T10:00:00Z',
      'environment': 'production',
      'merchantDisplayName': 'Spring clear-out',
    });
    expect(auth.accessToken, 'EAAA-device');
    expect(auth.locationId, 'LOC1');
    expect(auth.expiresAt, DateTime.utc(2026, 12, 2, 10));
    expect(auth.sandbox, isFalse);
    expect(auth.merchantDisplayName, 'Spring clear-out');
  });

  test('SquareDeviceAuthorization treats anything but production as the sandbox', () {
    final auth = SquareDeviceAuthorization.fromJson({'accessToken': 't', 'locationId': 'L', 'environment': 'sandbox'});
    expect(auth.sandbox, isTrue);
    expect(auth.expiresAt, isNull);
    expect(auth.merchantDisplayName, 'Garage sale');
  });

  test('CardPaymentApproval reads the approved amount, fee and reference', () {
    final approval = CardPaymentApproval.fromJson({
      'referenceId': 'ugsabc',
      'amountCents': 2000,
      'appFeeCents': 0,
      'locationId': 'LOC1',
      'note': 'Lamp',
    });
    expect(approval.referenceId, 'ugsabc');
    expect(approval.amountCents, 2000);
    expect(approval.appFeeCents, 0);
    expect(approval.note, 'Lamp');
  });

  test('card payments are ready only with a Square connection that is turned on', () {
    expect(cardPaymentsReadyFor({'cardPaymentsEnabled': true, 'squareMerchantId': 'M1'}), isTrue);
    expect(cardPaymentsReadyFor({'cardPaymentsEnabled': false, 'squareMerchantId': 'M1'}), isFalse);
    // An old Stripe-era flag on its own doesn't count.
    expect(cardPaymentsReadyFor({'cardPaymentsEnabled': true, 'stripeConnectId': 'acct_1'}), isFalse);
    expect(cardPaymentsReadyFor(null), isFalse);
  });

  test('Square and Stripe-era card sales count as card sales', () {
    final square = Sale.fromFirestore('sq_1', {'paymentMethod': 'tap_to_pay', 'squarePaymentId': 'P1'});
    expect(square.isCard, isTrue);
    expect(square.paymentId, 'P1');
    expect(Sale.fromFirestore('pi_1', {'paymentMethod': 'card', 'paymentIntentId': 'pi_1'}).paymentId, 'pi_1');
    expect(Sale.fromFirestore('c', {'paymentMethod': 'cash'}).isCard, isFalse);
  });

  test('each payment attempt gets a new 32-character ID', () {
    final a = newPaymentAttemptId(Random(1));
    final b = newPaymentAttemptId(Random(2));
    expect(a, matches(RegExp(r'^[0-9a-f]{32}$')));
    expect(a, isNot(b));
  });

  test('payment errors are explained in plain words', () {
    expect(paymentErrorMessage(PaymentErrorCode.canceled), 'Payment cancelled.');
    expect(paymentErrorMessage(PaymentErrorCode.locationServicesDisabled), contains('location'));
    expect(paymentErrorMessage(PaymentErrorCode.unexpected), contains('No money was taken'));
  });

  test('GarageSaleOption labels include the suburb when known', () {
    expect(GarageSaleOption.fromFirestore('a', {'title': 'Moving sale', 'suburb': 'Richmond'}).label,
        'Moving sale (Richmond)');
    expect(GarageSaleOption.fromFirestore('b', {'title': 'Moving sale'}).label, 'Moving sale');
    expect(GarageSaleOption.fromFirestore('c', {}).label, 'Garage sale');
  });
}
