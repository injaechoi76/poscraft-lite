package biz.poscraft.lite.tableorder;

import android.app.admin.DeviceAdminReceiver;

/**
 * 매장 태블릿(KDS · 테이블오더) 기기 관리자 수신기 (tools/android/kiosk 원본 — build-android.mjs 가 키오스크 앱에만 복사한다).
 * `adb shell dpm set-device-owner <패키지>/.KioskAdminReceiver` 로 기기 소유자가 되면 PosCraftKioskPlugin 이 키오스크 잠금을 건다.
 * 정책은 res/xml/poscraft_device_admin.xml (최소 정책 — 잠금 · 사용자 제한은 기기 소유자 권한으로 한다).
 */
public class KioskAdminReceiver extends DeviceAdminReceiver {
}
