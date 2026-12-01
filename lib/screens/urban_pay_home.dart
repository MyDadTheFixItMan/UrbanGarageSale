// lib/screens/urban_pay_home.dart

import 'package:flutter/material.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'urban_pay_dashboard.dart';
import 'tap_to_pay_reader.dart';
import '../models/sale.dart';

class UrbanPayHome extends StatefulWidget {
  const UrbanPayHome({super.key});

  @override
  State<UrbanPayHome> createState() => _UrbanPayHomeState();
}

class _UrbanPayHomeState extends State<UrbanPayHome> {
  int _selectedIndex = 0;
  bool _cardPaymentsReady = false;
  bool _loadingStatus = true;
  final _auth = FirebaseAuth.instance;
  final _firestore = FirebaseFirestore.instance;

  @override
  void initState() {
    super.initState();
    _checkCardPayments();
  }

  Future<void> _checkCardPayments() async {
    try {
      final userId = _auth.currentUser?.uid;
      if (userId == null) {
        setState(() => _loadingStatus = false);
        return;
      }

      // Card payments are ready once the seller has connected Square and Square accepts cards.
      final userDoc = await _firestore.collection('users').doc(userId).get();
      final cardPaymentsEnabled = cardPaymentsReadyFor(userDoc.data());

      setState(() {
        _cardPaymentsReady = cardPaymentsEnabled;
        _loadingStatus = false;
      });
    } catch (e) {
      setState(() => _loadingStatus = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final List<Widget> screens = [
      const UrbanPayDashboard(),
      const TapToPayReader(),
    ];

    return Scaffold(
      body: _loadingStatus
          ? const Center(child: CircularProgressIndicator())
          : screens[_selectedIndex],
      bottomNavigationBar: BottomNavigationBar(
        currentIndex: _selectedIndex,
        onTap: (index) {
          // Tap to Pay needs a connected Square account
          if (index == 1 && !_cardPaymentsReady) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Connect Square in your Profile on the website first'),
                duration: Duration(seconds: 2),
              ),
            );
            return;
          }
          setState(() => _selectedIndex = index);
        },
        items: [
          const BottomNavigationBarItem(
            icon: Icon(Icons.dashboard),
            label: 'Dashboard',
          ),
          BottomNavigationBarItem(
            icon: const Icon(Icons.tap_and_play),
            label: 'Tap to Pay',
            backgroundColor: _cardPaymentsReady ? null : Colors.grey,
          ),
        ],
        backgroundColor: const Color(0xFF1e3a5f),
        selectedItemColor: const Color(0xFFFF9500),
        unselectedItemColor: Colors.white70,
      ),
    );
  }
}
