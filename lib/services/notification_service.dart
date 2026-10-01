import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

class NotificationService {
  static final _messaging = FirebaseMessaging.instance;

  static Future<void> init() async {
    try {
      // 알림 권한 요청
      await _messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
      );

      // iOS: 앱이 포어그라운드일 때도 배너/소리 표시
      await _messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );

      // 로그인 상태가 바뀔 때마다 토큰 저장 (앱 시작 시 이미 로그인돼 있어도 발동,
      // 시작 후 로그인하는 경우에도 토큰이 누락되지 않도록)
      FirebaseAuth.instance.authStateChanges().listen((user) {
        if (user != null) _saveToken();
      });

      // 토큰 갱신 시 재저장
      _messaging.onTokenRefresh.listen(_storeToken);

      // 포어그라운드 메시지 수신 로그
      FirebaseMessaging.onMessage.listen(_handleForeground);
    } catch (e) {
      // 시뮬레이터 등 APNS 미지원 환경에서도 앱이 정상 실행되도록
      debugPrint('[FCM] 초기화 건너뜀: $e');
    }
  }

  static Future<void> _saveToken() async {
    try {
      final token = await _messaging.getToken();
      if (token != null) await _storeToken(token);
    } catch (e) {
      debugPrint('[FCM] 토큰 저장 실패: $e');
    }
  }

  static Future<void> _storeToken(String token) async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    if (uid == null) return;
    final locale = await _currentLocale();
    await FirebaseFirestore.instance
        .collection('users')
        .doc(uid)
        .collection('fcmTokens')
        .doc(token)
        .set({
      'token': token,
      'locale': locale,
      'updatedAt': FieldValue.serverTimestamp(),
    });
  }

  // 사용자가 앱에서 고른 언어(없으면 기기 기본, 그래도 없으면 es)
  static Future<String> _currentLocale() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString('locale');
      if (saved != null && saved.isNotEmpty) return saved;
    } catch (_) {}
    return WidgetsBinding.instance.platformDispatcher.locale.languageCode;
  }

  static void _handleForeground(RemoteMessage message) {
    debugPrint('[FCM] 포어그라운드 메시지: ${message.notification?.title}');
  }
}
