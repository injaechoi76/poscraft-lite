package biz.poscraft.lite.tableorder;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 앱 업데이트(계산대에서 받은 새 APK)가 끝나면 앱을 다시 켠다 (tools/android 원본 — tools/build-android.mjs 가 앱마다 복사한다).
 * 설치하는 몇 초 동안 앱이 없어져 안드로이드가 기본 홈으로 넘어가므로, 새 버전이 깔리면(MY_PACKAGE_REPLACED) 화면을 다시 띄운다.
 * 잠긴 매장 태블릿(기기 소유자)은 다시 켜지면서 MainActivity.onResume 이 잠금을 다시 건다.
 */
public class UpdateRelaunchReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (intent == null || !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        Intent launch = new Intent(ctx, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try {
            ctx.startActivity(launch);
        } catch (Exception ignored) {
            // 백그라운드 화면 띄우기가 막힌 기기(기기 소유자가 아닌 휴대폰)는 사용자가 직접 연다
        }
    }
}
