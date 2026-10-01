const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

// 알림 문구 (리뷰 작성 언어가 아니라 수신자의 locale 기준)
const STRINGS = {
  es: { title: "Nueva reseña 📝", body: (a) => `Alguien publicó una reseña sobre ${a}` },
  en: { title: "New review 📝", body: (a) => `Someone posted a review about ${a}` },
  ko: { title: "새 리뷰 📝", body: (a) => `${a}에 새 리뷰가 올라왔어요` },
  ja: { title: "新しいレビュー 📝", body: (a) => `${a} に新しいレビューが投稿されました` },
  zh: { title: "新评价 📝", body: (a) => `有人发布了关于 ${a} 的评价` },
};

function localized(locale, address) {
  const s = STRINGS[locale] || STRINGS.es;
  const shortAddr = address.length > 60 ? `${address.slice(0, 57)}...` : address;
  return { title: s.title, body: s.body(shortAddr) };
}

/**
 * 새 리뷰가 생성되면, 그 주소를 팔로우한 사용자들에게 푸시 알림을 보낸다.
 * - 리뷰 작성자 본인은 제외
 * - 전송 실패(만료/무효 토큰)한 토큰은 Firestore에서 정리
 */
exports.notifyFollowersOnNewReview = onDocumentCreated(
  "reviews/{reviewId}",
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const review = snap.data();
    const address = review.address;
    const authorId = review.userId;
    if (!address) {
      logger.info("주소 없음 — 스킵", { reviewId: event.params.reviewId });
      return;
    }

    // 1) 해당 주소를 팔로우한 사용자 조회 (collection group)
    const followSnap = await db
      .collectionGroup("follows")
      .where("address", "==", address)
      .get();

    if (followSnap.empty) {
      logger.info("팔로워 없음", { address });
      return;
    }

    const followerUids = new Set();
    for (const d of followSnap.docs) {
      const parent = d.ref.parent.parent; // users/{uid}
      const uid = parent && parent.id;
      if (uid && uid !== authorId) followerUids.add(uid);
    }
    if (followerUids.size === 0) {
      logger.info("작성자 본인만 팔로우 — 스킵", { address });
      return;
    }

    // 2) 팔로워별 FCM 토큰 수집
    const messages = [];
    const tokenRefs = []; // messages와 1:1 대응 (실패 시 정리용)

    await Promise.all(
      [...followerUids].map(async (uid) => {
        const tokSnap = await db
          .collection("users")
          .doc(uid)
          .collection("fcmTokens")
          .get();

        tokSnap.forEach((t) => {
          const data = t.data() || {};
          const token = data.token || t.id;
          const locale = data.locale || "es";
          const { title, body } = localized(locale, address);
          messages.push({
            token,
            notification: { title, body },
            data: {
              type: "new_review",
              reviewId: event.params.reviewId,
              address: String(address),
            },
            apns: { payload: { aps: { sound: "default" } } },
            android: {
              priority: "high",
              notification: { sound: "default" },
            },
          });
          tokenRefs.push(t.ref);
        });
      })
    );

    if (messages.length === 0) {
      logger.info("토큰 없음", { followers: followerUids.size });
      return;
    }

    // 3) 전송 (최대 500개씩) + 무효 토큰 정리
    let success = 0;
    let failure = 0;
    for (let i = 0; i < messages.length; i += 500) {
      const chunk = messages.slice(i, i + 500);
      const refs = tokenRefs.slice(i, i + 500);
      const resp = await messaging.sendEach(chunk);
      success += resp.successCount;
      failure += resp.failureCount;

      resp.responses.forEach((r, idx) => {
        if (r.success) return;
        const code = r.error && r.error.code;
        if (
          code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token" ||
          code === "messaging/invalid-argument"
        ) {
          refs[idx].delete().catch(() => {});
        }
      });
    }

    logger.info("알림 전송 완료", {
      address,
      followers: followerUids.size,
      tokens: messages.length,
      success,
      failure,
    });
  }
);
