package biz.poscraft.lite.tableorder;

import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

/**
 * POSCraft Lite 앱 시작 화면 (tools/android 원본 — tools/build-android.mjs 가 앱마다 복사한다).
 * - 매장 허브 자동 찾기 네이티브 기능(PosCraftNative)을 등록한다.
 * - 매장에 세워 두는 기기(KDS · 테이블오더)는 화면이 꺼지지 않고, 상태 표시줄 · 내비게이션 바를 숨긴 전체 화면으로 띄운다.
 *   인앱 업데이트 뒤 다시 켜질 때(UpdateRelaunchReceiver)는 화면이 포커스 없이 떠서 시스템 바가 보인 채 남았다(2026-12-02 실기기) —
 *   켜질 때 · 돌아올 때 · 포커스를 얻을 때 · 뜬 직후 조금 뒤에 다시 숨긴다.
 */
public class MainActivity extends BridgeActivity {
    /** 매장에 세워 두는 기기인지 (사장님 휴대폰 앱은 false) */
    private static final boolean KIOSK = true;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PosCraftNativePlugin.class);
        registerPlugin(PosCraftKioskPlugin.class);
        super.onCreate(savedInstanceState);
        
        if (KIOSK) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            hideSystemBars();
            View decor = getWindow().getDecorView();
            decor.post(this::hideSystemBars);
            decor.postDelayed(this::hideSystemBars, 1500);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        PosCraftKioskPlugin.ensureLocked(this);
        if (KIOSK) hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // 알림창을 내렸다 올리면 시스템 바가 다시 보이므로, 화면으로 돌아올 때마다 다시 숨긴다
        if (KIOSK && hasFocus) hideSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsetsCompat.Type.systemBars());
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN);
    }
}
