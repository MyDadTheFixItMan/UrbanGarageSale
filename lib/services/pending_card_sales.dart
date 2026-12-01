// lib/services/pending_card_sales.dart

import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// A card payment Square has taken that the server hasn't recorded yet.
class PendingCardSale {
  final String uid;
  final String paymentId;
  final String referenceId;
  final String description;

  PendingCardSale({required this.uid, required this.paymentId, required this.referenceId, required this.description});

  Map<String, dynamic> toJson() => {
        'uid': uid,
        'paymentId': paymentId,
        'referenceId': referenceId,
        'description': description,
      };

  static PendingCardSale? fromJson(Object? json) {
    if (json is! Map) return null;
    final uid = json['uid'];
    final paymentId = json['paymentId'];
    final referenceId = json['referenceId'];
    if (uid is! String || paymentId is! String || referenceId is! String) return null;
    final description = json['description'];
    return PendingCardSale(
      uid: uid,
      paymentId: paymentId,
      referenceId: referenceId,
      description: description is String ? description : '',
    );
  }
}

/// Card sales waiting to be recorded, kept on the phone so a sale isn't lost if the app closes
/// or loses its connection after the customer has paid. Retried when the dashboard opens (the
/// server's daily job also finds any the phone never reports).
class PendingCardSales {
  static const _key = 'urbanPay.pendingCardSales';

  Future<List<PendingCardSale>> all() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_key);
    if (raw == null) return [];
    try {
      final list = jsonDecode(raw);
      if (list is! List) return [];
      return list.map(PendingCardSale.fromJson).whereType<PendingCardSale>().toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> _save(List<PendingCardSale> sales) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, jsonEncode(sales.map((s) => s.toJson()).toList()));
  }

  Future<void> add(PendingCardSale sale) async {
    final sales = (await all()).where((s) => s.paymentId != sale.paymentId).toList()..add(sale);
    await _save(sales);
  }

  Future<void> remove(String paymentId) async {
    await _save((await all()).where((s) => s.paymentId != paymentId).toList());
  }
}
