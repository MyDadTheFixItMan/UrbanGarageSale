import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:urban_garage_sale/services/pending_card_sales.dart';
import 'package:urban_garage_sale/services/urban_pay_service.dart';

PendingCardSale sale(String paymentId, {String uid = 'alice'}) =>
    PendingCardSale(uid: uid, paymentId: paymentId, referenceId: 'ugs$paymentId', description: 'Lamp');

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('paid card sales are kept until they are recorded', () async {
    final store = PendingCardSales();
    expect(await store.all(), isEmpty);
    await store.add(sale('P1'));
    await store.add(sale('P2', uid: 'bob'));
    await store.add(sale('P1')); // the same payment is kept once
    final kept = await store.all();
    expect(kept.map((s) => s.paymentId), ['P2', 'P1']);
    expect(kept.last.referenceId, 'ugsP1');
    expect(kept.first.uid, 'bob');

    await store.remove('P1');
    expect((await store.all()).map((s) => s.paymentId), ['P2']);
  });

  test('a damaged store is treated as empty rather than crashing the app', () async {
    SharedPreferences.setMockInitialValues({'urbanPay.pendingCardSales': 'not json'});
    expect(await PendingCardSales().all(), isEmpty);
    SharedPreferences.setMockInitialValues({'urbanPay.pendingCardSales': '[{"uid":"a"},{"uid":"a","paymentId":"P","referenceId":"R"}]'});
    final kept = await PendingCardSales().all();
    expect(kept.single.paymentId, 'P');
    expect(kept.single.description, '');
  });

  test('only refusals that can never succeed drop a pending sale', () {
    for (final status in [400, 404, 409]) {
      expect(ApiException(status, 'x').isFinal, isTrue, reason: '$status');
    }
    for (final status in [401, 403, 408, 429, 500, 503]) {
      expect(ApiException(status, 'x').isFinal, isFalse, reason: '$status');
    }
    // A payment that belongs to another account can never be recorded by this one.
    expect(ApiException(403, 'This payment does not belong to your account', 'payment_not_yours').isFinal, isTrue);
    expect(ApiException(403, 'Connect Square first', 'something_else').isFinal, isFalse);
    expect(ApiException(401, 'x', 'payment_not_yours').isFinal, isFalse);
    expect(ApiException(409, 'Amount does not match').toString(), 'Exception: Amount does not match');
  });
}
