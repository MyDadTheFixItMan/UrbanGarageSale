// lib/services/urban_pay_service.dart

import 'package:http/http.dart' as http;
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'dart:convert';
import '../models/sale.dart';
import '../config/api_config.dart' as config;

/// An error answer from the Urban Pay API, with its HTTP status.
class ApiException implements Exception {
  final int statusCode;
  final String message;

  /// The API's machine-readable reason, if it sent one (e.g. 'payment_not_yours').
  final String? code;
  ApiException(this.statusCode, this.message, [this.code]);

  /// The server checked the request and refused it for good (bad input, no such payment, it
  /// doesn't match, or the payment belongs to another account). Other sign-in or Square
  /// connection problems (401/403) can clear up, so aren't final.
  bool get isFinal =>
      statusCode == 400 || statusCode == 404 || statusCode == 409 || (statusCode == 403 && code == 'payment_not_yours');

  @override
  String toString() => 'Exception: $message';
}

class UrbanPayService {
  static const String apiBaseUrl = config.apiBaseUrl;

  final FirebaseAuth _auth = FirebaseAuth.instance;
  final FirebaseFirestore _db = FirebaseFirestore.instance;

  Future<String> _getAuthToken() async {
    final user = _auth.currentUser;
    if (user == null) throw Exception('User not authenticated');
    final token = await user.getIdToken();
    if (token == null) throw Exception('Failed to get auth token');
    return token;
  }

  Map<String, String> _headers(String token) => {
        'Authorization': 'Bearer $token',
        'Content-Type': 'application/json',
        // Lets test builds reach a Vercel preview deployment behind Deployment Protection.
        if (config.vercelProtectionBypass.isNotEmpty)
          'x-vercel-protection-bypass': config.vercelProtectionBypass,
      };

  String _errorFrom(http.Response response) {
    try {
      final data = jsonDecode(response.body);
      if (data is Map && data['error'] != null) return data['error'].toString();
    } catch (_) {}
    return 'Request failed (${response.statusCode})';
  }

  String? _codeFrom(http.Response response) {
    try {
      final data = jsonDecode(response.body);
      if (data is Map && data['code'] is String) return data['code'] as String;
    } catch (_) {}
    return null;
  }

  /// Record a cash sale.
  Future<Map<String, dynamic>> recordCashSale({
    required double amount,
    required String description,
    String? garageSaleId,
  }) async {
    final token = await _getAuthToken();
    final response = await http.post(
      Uri.parse('$apiBaseUrl/urbanPayment/recordSale'),
      headers: _headers(token),
      body: jsonEncode({
        'amount': amount,
        'description': description,
        'paymentMethod': 'cash',
        if (garageSaleId != null) 'garageSaleId': garageSaleId,
      }),
    );

    if (response.statusCode == 200) {
      return jsonDecode(response.body);
    }
    throw Exception(_errorFrom(response));
  }

  Future<Map<String, dynamic>> _post(String path, Map<String, dynamic> body) async {
    final token = await _getAuthToken();
    final response = await http.post(
      Uri.parse('$apiBaseUrl$path'),
      headers: _headers(token),
      body: jsonEncode(body),
    );
    if (response.statusCode == 200) {
      return jsonDecode(response.body) as Map<String, dynamic>;
    }
    throw ApiException(response.statusCode, _errorFrom(response), _codeFrom(response));
  }

  /// A 24-hour, payments-only Square token and location for Square's Mobile Payments SDK, for
  /// taking Tap to Pay payments at [garageSaleId]. The app doesn't store it (Square's SDK keeps
  /// its own sign-in).
  Future<SquareDeviceAuthorization> authorizeSquareDevice(String garageSaleId) async {
    final data = await _post('/urbanPayment/authorizeSquareDevice', {'garageSaleId': garageSaleId});
    return SquareDeviceAuthorization.fromJson(data);
  }

  /// Asks the server to approve a card payment (2FA, a live garage sale, A$500 a sale and
  /// 4 a minute). The phone then takes exactly the approved amount with Square.
  Future<CardPaymentApproval> startCardPayment({
    required double amount,
    required String description,
    required String garageSaleId,
  }) async {
    final data = await _post('/urbanPayment/startCardPayment', {
      'amount': amount,
      'description': description,
      'garageSaleId': garageSaleId,
    });
    return CardPaymentApproval.fromJson(data);
  }

  /// Records a completed card sale. The server reads the payment from Square and checks it
  /// matches the approved one before saving it.
  Future<Map<String, dynamic>> recordCardSale({
    required String paymentId,
    required String referenceId,
    required String description,
  }) {
    return _post('/urbanPayment/recordCardSale', {
      'paymentId': paymentId,
      'referenceId': referenceId,
      'description': description,
    });
  }

  /// The seller's live (approved) garage sales, which are the ones that can take card payments.
  Future<List<GarageSaleOption>> getActiveGarageSales(String sellerId) async {
    final snapshot = await _db
        .collection('garageSales')
        .where('user_id', isEqualTo: sellerId)
        .where('status', isEqualTo: 'active')
        .get();
    return snapshot.docs
        .map((doc) => GarageSaleOption.fromFirestore(doc.id, doc.data()))
        .toList();
  }

  /// Get seller's lifetime sales statistics.
  Future<SellerStats> getSellerStats(String sellerId) async {
    final doc = await _db.collection('sellerStats').doc(sellerId).get();
    return SellerStats.fromFirestore(sellerId, doc.data() ?? {});
  }

  /// Get seller's sales history, newest first.
  Future<List<Sale>> getSalesHistory(String sellerId) async {
    final snapshot = await _db
        .collection('sales')
        .where('sellerId', isEqualTo: sellerId)
        .get();
    final sales = snapshot.docs
        .map((doc) => Sale.fromFirestore(doc.id, doc.data()))
        .toList();
    sales.sort((a, b) => b.timestamp.compareTo(a.timestamp));
    return sales;
  }
}
