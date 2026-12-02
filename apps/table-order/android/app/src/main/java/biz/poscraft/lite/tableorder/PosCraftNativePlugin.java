package biz.poscraft.lite.tableorder;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import android.app.PendingIntent;
import android.app.admin.DevicePolicyManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * POSCraft Lite 매장 허브 자동 찾기 (tools/android 원본 — tools/build-android.mjs 가 앱마다 복사한다).
 *
 * 화면(웹)은 APK 안에서 localhost 로 열려 자기 IP 를 모른다. 그래서 여기서 허브의 자동 찾기 신호(UDP 41234)에
 * "POSCRAFT_LITE_DISCOVER_V1" 을 보내 답으로 오는 허브 주소(mainPosUrl)와, 이 기기의 공유기 IP 를 돌려준다.
 * JS: Capacitor.Plugins.PosCraftNative.discoverHub({ timeoutMs }) → { url, hubUid, deviceIp }
 */
@CapacitorPlugin(name = "PosCraftNative")
public class PosCraftNativePlugin extends Plugin {
    private static final int DISCOVERY_PORT = 41234;
    private static final String MAGIC = "POSCRAFT_LITE_DISCOVER_V1";
    private static final String UPDATE_ACTION = "biz.poscraft.lite.tableorder.APP_UPDATE_STATUS";
    private BroadcastReceiver updateReceiver;

    // ---- 픽업 호출 안내 음성 (2026-12-02 사용자 결정: 기기 음성 엔진) — 안드로이드 WebView 에는 speechSynthesis 가 없다
    private TextToSpeech tts;
    /** 0 = 아직 준비 중 · 1 = 준비됨 · -1 = 엔진 없음/실패 */
    private int ttsState = 0;
    private final List<Runnable> ttsWaiting = new ArrayList<>();

    /** 엔진이 준비되면 할 일을 부른다 (처음 한 번만 엔진을 붙인다 — 메인 스레드에서) */
    private void withTts(Runnable job) {
        new Handler(Looper.getMainLooper()).post(() -> {
            if (ttsState == 1) { job.run(); return; }
            ttsWaiting.add(job);
            if (ttsState == -1 || tts != null) {
                if (ttsState == -1) flushTts();
                return;
            }
            tts = new TextToSpeech(getContext().getApplicationContext(), status -> {
                ttsState = status == TextToSpeech.SUCCESS ? 1 : -1;
                flushTts();
            });
        });
    }

    private void flushTts() {
        List<Runnable> jobs = new ArrayList<>(ttsWaiting);
        ttsWaiting.clear();
        for (Runnable r : jobs) r.run();
    }

    /** 그 언어를 읽을 수 있는지: 엔진 이름 · 읽을 수 있음(음성 데이터 있음) */
    private JSObject ttsInfo(String lang) {
        JSObject ret = new JSObject();
        ret.put("engine", ttsState == 1 && tts != null ? tts.getDefaultEngine() : null);
        boolean ok = false;
        if (ttsState == 1 && tts != null) {
            int r = tts.isLanguageAvailable(Locale.forLanguageTag(lang));
            ok = r >= TextToSpeech.LANG_AVAILABLE;
        }
        ret.put("available", ok);
        return ret;
    }

    /** 이 기기에서 그 언어(BCP-47, 예: id-ID)를 읽을 수 있는지 */
    @PluginMethod
    public void ttsStatus(PluginCall call) {
        final String lang = call.getString("lang", "en-US");
        withTts(() -> call.resolve(ttsInfo(lang)));
    }

    /** 글을 그 언어로 읽는다(앞 안내 뒤에 이어서). 그 언어 음성이 없으면 LANG_UNAVAILABLE, 엔진이 없으면 NO_ENGINE */
    @PluginMethod
    public void speak(PluginCall call) {
        final String text = call.getString("text", "");
        final String lang = call.getString("lang", "en-US");
        if (text == null || text.isEmpty() || text.length() > 400) {
            call.reject("BAD_TEXT", "BAD_TEXT");
            return;
        }
        withTts(() -> {
            if (ttsState != 1 || tts == null) {
                call.reject("NO_ENGINE", "NO_ENGINE");
                return;
            }
            int r = tts.setLanguage(Locale.forLanguageTag(lang));
            if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                call.reject("LANG_UNAVAILABLE", "LANG_UNAVAILABLE");
                return;
            }
            tts.speak(text, TextToSpeech.QUEUE_ADD, null, "poscraft-" + System.nanoTime());
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        super.handleOnDestroy();
    }

    /**
     * 앱 업데이트 설치 결과를 받는다. 기기 소유자가 아니면 안드로이드가 "설치할까요?" 확인을 요구한다(PENDING_USER_ACTION) — 그 창을 띄운다.
     * 성공하면 이 앱이 새 버전으로 바뀌며 다시 켜진다(홈 앱이면 안드로이드가 다시 띄운다).
     */
    @Override
    public void load() {
        updateReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(confirm);
                    }
                    return;
                }
                JSObject ev = new JSObject();
                ev.put("status", status);
                ev.put("ok", status == PackageInstaller.STATUS_SUCCESS);
                ev.put("message", intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                notifyListeners("updateStatus", ev);
            }
        };
        IntentFilter filter = new IntentFilter(UPDATE_ACTION);
        if (Build.VERSION.SDK_INT >= 33) getContext().registerReceiver(updateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else getContext().registerReceiver(updateReceiver, filter);
    }

    private boolean isDeviceOwnerApp() {
        DevicePolicyManager d = (DevicePolicyManager) getContext().getSystemService(Context.DEVICE_POLICY_SERVICE);
        return d != null && d.isDeviceOwnerApp(getContext().getPackageName());
    }

    /** 이 앱의 패키지 · 버전 번호 · 기기 소유자 여부 (계산대의 최신 APK 와 비교한다) */
    @PluginMethod
    public void appInfo(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            ret.put("packageName", pi.packageName);
            ret.put("versionCode", code);
            ret.put("versionName", pi.versionName);
        } catch (Exception e) {
            ret.put("packageName", getContext().getPackageName());
            ret.put("versionCode", 0);
        }
        ret.put("deviceOwner", isDeviceOwnerApp());
        ret.put("canRequestInstall", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        // 기기 고유값 (안드로이드 8+ 는 서명 키 · 사용자 · 기기마다 — 같은 배포용 키면 앱을 다시 깔아도 같다)
        try {
            String aid = Settings.Secure.getString(getContext().getContentResolver(), Settings.Secure.ANDROID_ID);
            if (aid != null) ret.put("androidId", aid);
        } catch (Exception ignored) {
            // 없으면 기기 이름만 쓴다
        }
        call.resolve(ret);
    }

    /**
     * 메인 계산대에서 새 APK 를 받아 설치한다 (같은 공유기의 /downloads — 인터넷 · 스토어 없음).
     * 받은 파일의 SHA-256 · 패키지 이름 · 버전이 맞아야 설치한다. 기기 소유자면 확인 없이, 아니면 안드로이드 확인 창을 거친다.
     * 실패 코드: BAD_URL · HTTP_xxx · CHECKSUM · WRONG_PACKAGE · NOT_NEWER · NEED_PERMISSION · FAILED
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        final String url = call.getString("url");
        final String sha = call.getString("sha256", "");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
            call.reject("BAD_URL", "BAD_URL");
            return;
        }
        new Thread(() -> {
            Context ctx = getContext();
            String pkg = ctx.getPackageName();
            PackageManager pm = ctx.getPackageManager();
            File file = new File(ctx.getCacheDir(), "poscraft-update.apk");
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(30000);
                if (c.getResponseCode() != 200) throw new Exception("HTTP_" + c.getResponseCode());
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        md.update(buf, 0, n);
                    }
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(hex.toString())) throw new Exception("CHECKSUM");

                PackageInfo apk = pm.getPackageArchiveInfo(file.getPath(), 0);
                if (apk == null || !pkg.equals(apk.packageName)) throw new Exception("WRONG_PACKAGE");
                PackageInfo mine = pm.getPackageInfo(pkg, 0);
                long apkCode = Build.VERSION.SDK_INT >= 28 ? apk.getLongVersionCode() : apk.versionCode;
                long myCode = Build.VERSION.SDK_INT >= 28 ? mine.getLongVersionCode() : mine.versionCode;
                if (apkCode <= myCode) throw new Exception("NOT_NEWER");

                boolean owner = isDeviceOwnerApp();
                if (!owner && Build.VERSION.SDK_INT >= 26 && !pm.canRequestPackageInstalls()) {
                    // "출처를 알 수 없는 앱 설치" 허용 화면을 연다 — 허용한 뒤 다시 [업데이트]
                    Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + pkg));
                    perm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(perm);
                    throw new Exception("NEED_PERMISSION");
                }

                PackageInstaller installer = pm.getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(pkg);
                int sessionId = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    try (OutputStream out = session.openWrite("poscraft-update.apk", 0, file.length()); InputStream in = new FileInputStream(file)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                        session.fsync(out);
                    }
                    Intent cb = new Intent(UPDATE_ACTION).setPackage(pkg);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent pending = PendingIntent.getBroadcast(ctx, sessionId, cb, flags);
                    session.commit(pending.getIntentSender());
                }
                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("deviceOwner", owner);
                call.resolve(ret);
            } catch (Exception e) {
                String code = e.getMessage() != null ? e.getMessage() : "FAILED";
                call.reject(code, code);
            }
        }).start();
    }

    /**
     * 관리자 웹 "태블릿 설치"가 앱을 켤 때(am start --es …) 넘긴 값 — KDS 역할 · 테이블 · 계산대 주소. 한 번만 돌려준다.
     * 값은 화면(JS)이 모양을 다시 확인한 뒤에만 저장한다.
     */
    @PluginMethod
    public void takeLaunchSetup(PluginCall call) {
        JSObject ret = new JSObject();
        android.content.Intent intent = getActivity() != null ? getActivity().getIntent() : null;
        if (intent != null) {
            for (String key : new String[] { "poscraft_kds_role", "poscraft_table_id", "poscraft_hub" }) {
                String v = intent.getStringExtra(key);
                if (v != null) ret.put(key, v);
                intent.removeExtra(key);
            }
        }
        call.resolve(ret);
    }

    /**
     * 화면 방향을 정한다 — 테이블오더가 관리자 웹의 방향 설정을 따른다: LANDSCAPE(가로) · PORTRAIT(세로) · 그 밖(자동 = 기기 설정대로).
     * 태블릿 설치 때 자동 회전을 꺼 두므로, 세로로 세워 쓰는 매장은 관리자 웹에서 [세로]를 골라야 한다.
     */
    @PluginMethod
    public void setOrientation(PluginCall call) {
        String mode = call.getString("mode", "AUTO");
        final int want = "PORTRAIT".equals(mode)
            ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            : "LANDSCAPE".equals(mode)
                ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                : android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        final android.app.Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(() -> activity.setRequestedOrientation(want));
        call.resolve();
    }

    @PluginMethod
    public void discoverHub(PluginCall call) {
        final int timeoutMs = Math.max(300, Math.min(5000, call.getInt("timeoutMs", 1500)));
        new Thread(() -> {
            JSObject ret = new JSObject();
            String deviceIp = findLanIpv4();
            ret.put("deviceIp", deviceIp);
            try (DatagramSocket sock = new DatagramSocket()) {
                sock.setBroadcast(true);
                sock.setSoTimeout(timeoutMs);
                byte[] probe = MAGIC.getBytes(StandardCharsets.UTF_8);
                for (InetAddress target : broadcastTargets()) {
                    try {
                        sock.send(new DatagramPacket(probe, probe.length, target, DISCOVERY_PORT));
                    } catch (Exception ignored) {
                        // 그 대역으로는 못 보내도 다른 대역으로 계속
                    }
                }
                byte[] buf = new byte[16384];
                long until = System.currentTimeMillis() + timeoutMs;
                while (System.currentTimeMillis() < until) {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    try {
                        sock.receive(pkt);
                    } catch (SocketTimeoutException e) {
                        break;
                    }
                    String text = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                    try {
                        JSONObject beacon = new JSONObject(text);
                        if (MAGIC.equals(beacon.optString("magic")) && beacon.has("mainPosUrl")) {
                            ret.put("url", beacon.getString("mainPosUrl"));
                            ret.put("hubUid", beacon.optString("hubUid"));
                            break;
                        }
                    } catch (Exception ignored) {
                        // 다른 프로그램의 패킷
                    }
                }
            } catch (Exception e) {
                ret.put("error", String.valueOf(e.getMessage()));
            }
            call.resolve(ret);
        }).start();
    }

    /** 공유기 대역의 IPv4 (Wi-Fi 우선) */
    private static String findLanIpv4() {
        String fallback = null;
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    InetAddress addr = ia.getAddress();
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                        if (nif.getName().startsWith("wlan")) return addr.getHostAddress();
                        if (fallback == null) fallback = addr.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {
            // 권한 · 기기 문제면 IP 없이 돌려준다
        }
        return fallback;
    }

    /** 255.255.255.255 와 각 대역의 브로드캐스트 주소 */
    private static List<InetAddress> broadcastTargets() {
        List<InetAddress> out = new ArrayList<>();
        try {
            out.add(InetAddress.getByName("255.255.255.255"));
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    if (ia.getBroadcast() != null && !out.contains(ia.getBroadcast())) out.add(ia.getBroadcast());
                }
            }
        } catch (Exception ignored) {
            // 가능한 대상만
        }
        return out;
    }
}
