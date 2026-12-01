// lib/models/sale.dart

import 'package:cloud_firestore/cloud_firestore.dart';

DateTime? _toDateTime(dynamic value) {
  if (value is Timestamp) return value.toDate();
  if (value is DateTime) return value;
  if (value is String) return DateTime.tryParse(value);
  return null;
}

class Sale {
  final String id;
  final String sellerId;
  final double amount;
  final String description;
  final String paymentMethod; // 'tap_to_pay', 'card' or 'cash'
  final DateTime timestamp;
  final String status; // 'completed' or 'recorded'
  final String? paymentId;

  Sale({
    required this.id,
    required this.sellerId,
    required this.amount,
    required this.description,
    required this.paymentMethod,
    required this.timestamp,
    required this.status,
    this.paymentId,
  });

  factory Sale.fromJson(Map<String, dynamic> json) {
    return Sale(
      id: json['id'] as String,
      sellerId: json['sellerId'] as String,
      amount: (json['amount'] as num).toDouble(),
      description: json['description'] as String,
      paymentMethod: json['paymentMethod'] as String,
      timestamp: DateTime.parse(json['timestamp'] as String),
      status: json['status'] as String,
      paymentId: json['paymentId'] as String?,
    );
  }

  /// Builds a Sale from a document in the `sales` collection.
  factory Sale.fromFirestore(String id, Map<String, dynamic> data) {
    return Sale(
      id: id,
      sellerId: data['sellerId'] as String? ?? '',
      amount: (data['amount'] as num?)?.toDouble() ?? 0.0,
      description: data['description'] as String? ?? '',
      paymentMethod: data['paymentMethod'] as String? ?? 'cash',
      timestamp: _toDateTime(data['createdAt'] ?? data['timestamp']) ??
          DateTime.fromMillisecondsSinceEpoch(0),
      status: data['status'] as String? ?? 'completed',
      // Square payment ID; Stripe-era sales stored a paymentIntentId.
      paymentId: (data['squarePaymentId'] ?? data['paymentIntentId']) as String?,
    );
  }

  /// Taken by card (Tap to Pay), as opposed to recorded cash.
  bool get isCard => paymentMethod != 'cash';

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'sellerId': sellerId,
      'amount': amount,
      'description': description,
      'paymentMethod': paymentMethod,
      'timestamp': timestamp.toIso8601String(),
      'status': status,
      'paymentId': paymentId,
    };
  }
}

class SellerStats {
  final String sellerId;
  final double totalSales;
  final int transactionCount;
  final DateTime? firstSaleTime;
  final DateTime? lastSaleTime;

  SellerStats({
    required this.sellerId,
    required this.totalSales,
    required this.transactionCount,
    this.firstSaleTime,
    this.lastSaleTime,
  });

  factory SellerStats.fromJson(Map<String, dynamic> json) {
    return SellerStats(
      sellerId: json['sellerId'] as String,
      totalSales: (json['totalSales'] as num).toDouble(),
      transactionCount: json['transactionCount'] as int,
      firstSaleTime: json['firstSaleTime'] != null
          ? DateTime.parse(json['firstSaleTime'] as String)
          : null,
      lastSaleTime: json['lastSaleTime'] != null
          ? DateTime.parse(json['lastSaleTime'] as String)
          : null,
    );
  }

  /// Builds stats from a `sellerStats/{sellerId}` document.
  /// [totalSales] is the dollar total; [transactionCount] is the number of sales.
  factory SellerStats.fromFirestore(String sellerId, Map<String, dynamic> data) {
    return SellerStats(
      sellerId: sellerId,
      totalSales: (data['totalEarnings'] as num?)?.toDouble() ?? 0.0,
      transactionCount: (data['totalSales'] as num?)?.toInt() ?? 0,
      lastSaleTime: _toDateTime(data['lastSaleDate']),
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'sellerId': sellerId,
      'totalSales': totalSales,
      'transactionCount': transactionCount,
      'firstSaleTime': firstSaleTime?.toIso8601String(),
      'lastSaleTime': lastSaleTime?.toIso8601String(),
    };
  }
}

/// Whether a seller's profile (users/{uid}) can take card payments: they have connected Square
/// and the API last found their Square location able to take cards.
bool cardPaymentsReadyFor(Map<String, dynamic>? user) =>
    user?['cardPaymentsEnabled'] == true && user?['squareMerchantId'] != null;

/// What the phone needs to sign in to Square's Mobile Payments SDK as the seller
/// (api/urbanPayment/authorizeSquareDevice): a 24-hour, payments-only access token and the
/// seller's Square location.
class SquareDeviceAuthorization {
  final String accessToken;
  final String locationId;
  final DateTime? expiresAt;
  final bool sandbox;
  final String merchantDisplayName;

  SquareDeviceAuthorization({
    required this.accessToken,
    required this.locationId,
    required this.expiresAt,
    required this.sandbox,
    required this.merchantDisplayName,
  });

  factory SquareDeviceAuthorization.fromJson(Map<String, dynamic> json) {
    return SquareDeviceAuthorization(
      accessToken: json['accessToken'] as String,
      locationId: json['locationId'] as String,
      expiresAt: DateTime.tryParse(json['expiresAt'] as String? ?? ''),
      sandbox: json['environment'] != 'production',
      merchantDisplayName: json['merchantDisplayName'] as String? ?? 'Garage sale',
    );
  }
}

/// A card payment the server has approved (api/urbanPayment/startCardPayment). The phone takes
/// exactly this amount and fee with Square, tagged with [referenceId].
class CardPaymentApproval {
  final String referenceId;
  final int amountCents;
  final int appFeeCents;
  final String locationId;
  final String note;

  CardPaymentApproval({
    required this.referenceId,
    required this.amountCents,
    required this.appFeeCents,
    required this.locationId,
    required this.note,
  });

  factory CardPaymentApproval.fromJson(Map<String, dynamic> json) {
    return CardPaymentApproval(
      referenceId: json['referenceId'] as String,
      amountCents: (json['amountCents'] as num).toInt(),
      appFeeCents: (json['appFeeCents'] as num?)?.toInt() ?? 0,
      locationId: json['locationId'] as String,
      note: json['note'] as String? ?? '',
    );
  }
}

/// One of the seller's garage sales, as shown in the garage sale picker.
class GarageSaleOption {
  final String id;
  final String title;
  final String suburb;

  GarageSaleOption({required this.id, required this.title, required this.suburb});

  factory GarageSaleOption.fromFirestore(String id, Map<String, dynamic> data) {
    return GarageSaleOption(
      id: id,
      title: data['title'] as String? ?? 'Garage sale',
      suburb: data['suburb'] as String? ?? '',
    );
  }

  String get label => suburb.isEmpty ? title : '$title ($suburb)';
}
