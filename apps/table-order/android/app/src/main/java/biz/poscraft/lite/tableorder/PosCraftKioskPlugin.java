package biz.poscraft.lite.tableorder;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.UserManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 매장 태블릿 키오스크 잠금 (tools/android/kiosk 원본 — KDS · 테이블오더 앱에만 들어간다).
 *
 * 원본 POS 에서 검증된 규칙을 새로 구현했다:
 *   - 기기 소유자(Device Owner)인 태블릿은 기본으로 잠근다. 관리 화면에서 풀면 저장해 두고, 다시 잠그기 전까지 풀린 채로 둔다.
 *   - 켜지거나 화면으로 돌아올 때마다(MainActivity.onResume) 다시 잠근다 — 재부팅 · 업데이트 뒤에도 잠긴다.
 *   - 잠금 = 이 앱만 고정(lock task, 상태 표시줄 · 홈 · 최근 앱 없음) + 고정 홈(.HomeAlias) + 사용자 제한
 *     (안전 모드 · 공장 초기화 · 사용자 추가 · 외부 저장장치).
 *   - 기기 소유자 해제를 꼭 둔다 — 해제하지 않으면 앱을 지우거나 바꿀 수 없다(공장 초기화밖에 길이 없다).
 * JS: Capacitor.Plugins.PosCraftKiosk.status() · lock() · unlock() · releaseDeviceOwner() · openSettings()
 * 권한 확인(설정 권한 사원 PIN)은 화면이 허브에 묻고 난 뒤에 부른다.
 */
@CapacitorPlugin(name = "PosCraftKiosk")
public class PosCraftKioskPlugin extends Plugin {
    private static final String PREFS = "poscraft_kiosk";
    private static final String KEY_WANTS_LOCK = "wants_lock";
    private static final String[] RESTRICTIONS = {
        UserManager.DISALLOW_SAFE_BOOT,
        UserManager.DISALLOW_FACTORY_RESET,
        UserManager.DISALLOW_ADD_USER,
        UserManager.DISALLOW_MOUNT_PHYSICAL_MEDIA,
    };

    private static DevicePolicyManager dpm(Context ctx) {
        return (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
    }

    private static ComponentName admin(Context ctx) {
        return new ComponentName(ctx, KioskAdminReceiver.class);
    }

    private static ComponentName home(Context ctx) {
        return new ComponentName(ctx.getPackageName(), ctx.getPackageName() + ".HomeAlias");
    }

    static boolean isDeviceOwner(Context ctx) {
        DevicePolicyManager d = dpm(ctx);
        return d != null && d.isDeviceOwnerApp(ctx.getPackageName());
    }

    private static boolean wantsLock(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_WANTS_LOCK, true);
    }

    private static void setWantsLock(Context ctx, boolean v) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_WANTS_LOCK, v).apply();
    }

    /** 켜지거나 돌아올 때마다: 기기 소유자이고 잠금을 원하면 잠근다 (MainActivity.onResume) */
    static void ensureLocked(Activity a) {
        if (!isDeviceOwner(a) || !wantsLock(a)) return;
        try {
            DevicePolicyManager d = dpm(a);
            ComponentName adm = admin(a);
            String pkg = a.getPackageName();
            d.setLockTaskPackages(adm, new String[] { pkg });
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) d.setLockTaskFeatures(adm, DevicePolicyManager.LOCK_TASK_FEATURE_NONE);
            for (String r : RESTRICTIONS) d.addUserRestriction(adm, r);
            d.clearPackagePersistentPreferredActivities(adm, pkg);
            IntentFilter f = new IntentFilter(Intent.ACTION_MAIN);
            f.addCategory(Intent.CATEGORY_HOME);
            f.addCategory(Intent.CATEGORY_DEFAULT);
            d.addPersistentPreferredActivity(adm, f, home(a));
            a.startLockTask();
        } catch (Exception ignored) {
            // 잠금에 실패해도 앱은 그대로 쓴다
        }
    }

    /** 잠금 풀기: 사용자 제한 해제 + 앱 고정 끝 (고정 홈은 그대로 — 켜면 이 앱이 뜬다) */
    private static void releaseLock(Activity a) {
        if (isDeviceOwner(a)) {
            DevicePolicyManager d = dpm(a);
            for (String r : RESTRICTIONS) d.clearUserRestriction(admin(a), r);
        }
        try {
            a.stopLockTask();
        } catch (Exception ignored) {
            // 잠겨 있지 않았다
        }
    }

    private boolean lockTaskActive() {
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        return am != null && am.getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE;
    }

    private JSObject statusObject() {
        JSObject o = new JSObject();
        o.put("available", true);
        o.put("isDeviceOwner", isDeviceOwner(getContext()));
        o.put("locked", lockTaskActive());
        o.put("wantsLock", wantsLock(getContext()));
        o.put("sdk", Build.VERSION.SDK_INT);
        return o;
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void lock(PluginCall call) {
        if (!isDeviceOwner(getContext())) {
            call.reject("NOT_DEVICE_OWNER", "NOT_DEVICE_OWNER");
            return;
        }
        setWantsLock(getContext(), true);
        getActivity().runOnUiThread(() -> {
            ensureLocked(getActivity());
            call.resolve(statusObject());
        });
    }

    @PluginMethod
    public void unlock(PluginCall call) {
        setWantsLock(getContext(), false);
        getActivity().runOnUiThread(() -> {
            releaseLock(getActivity());
            call.resolve(statusObject());
        });
    }

    /** 기기 소유자 해제 — 잠금 · 고정 홈 · 제한을 모두 거두고 소유자를 내려놓는다. 다시 걸려면 adb 로 다시 지정한다 */
    @PluginMethod
    public void releaseDeviceOwner(PluginCall call) {
        if (!isDeviceOwner(getContext())) {
            call.resolve(statusObject());
            return;
        }
        getActivity().runOnUiThread(() -> {
            Activity a = getActivity();
            releaseLock(a);
            DevicePolicyManager d = dpm(a);
            ComponentName adm = admin(a);
            try {
                d.clearPackagePersistentPreferredActivities(adm, a.getPackageName());
                d.setLockTaskPackages(adm, new String[0]);
                d.clearDeviceOwnerApp(a.getPackageName());
            } catch (Exception ignored) {
                // 상태는 아래에서 그대로 알려 준다
            }
            setWantsLock(a, true);
            call.resolve(statusObject());
        });
    }

    /** 안드로이드 설정 열기 (잠겨 있으면 열지 않는다 — 먼저 풀어야 한다) */
    @PluginMethod
    public void openSettings(PluginCall call) {
        if (lockTaskActive()) {
            call.reject("LOCKED", "LOCKED");
            return;
        }
        getContext().startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve(statusObject());
    }
}
