package __PACKAGE__;

import android.Manifest;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import androidx.activity.OnBackPressedCallback;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * POSCraft Lite 사장님앱 전용 기능 (tools/android/owner 원본 — tools/build-android.mjs 가 사장님앱에만 복사한다).
 *
 * - 지문 잠금: androidx.biometric(Apache-2.0)으로 지문 · 얼굴 · 기기 잠금(PIN/패턴) 확인.
 * - 승인 요청 알림: 로그인하면 OwnerWatchService(포그라운드 서비스)가 매장 계산대의 실시간 연결(/ws)을 유지하다가
 *   승인 요청이 오면 휴대폰 알림을 띄운다. Firebase 같은 외부 계정은 쓰지 않는다. 알림 문구는 화면 언어로 JS 가 넘긴다.
 *
 * JS: Capacitor.Plugins.PosCraftOwner
 *   biometricAvailable() → { available }
 *   biometricVerify({ title, subtitle }) → { ok, error? }
 *   startWatch({ wsUrl, cookieUrl?, userAgent, texts: {...} }) / stopWatch()
 */
@CapacitorPlugin(
    name = "PosCraftOwner",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class PosCraftOwnerPlugin extends Plugin {
    @PluginMethod public void credentialEnroll(PluginCall call) { OwnerCredentialVault.run(this,call,true); }
    @PluginMethod public void credentialLogin(PluginCall call) { OwnerCredentialVault.run(this,call,false); }
    @PluginMethod public void credentialSuspend(PluginCall call) { OwnerCredentialVault.generation++; call.resolve(); }
    @PluginMethod public void credentialClear(PluginCall call) {
        try {
            OwnerCredentialVault.clear(getContext());
            call.resolve();
        } catch(Exception e){call.reject("VAULT_CLEAR_FAILED");}
    }

    /**
     * 휴대폰 [뒤로] (2026-11-30 사용자 결정: 로그인 뒤 뒤로를 눌러도 로그인 화면으로 돌아가거나 앱이 닫히지 않는다):
     *  1. 사장님앱 화면(앱 안 · 외부 주소 모두 같은 화면)이 먼저 처리한다 — 열린 창을 닫거나 첫 탭(오늘)으로 간다 (window.__poscraftBack).
     *  2. 더 갈 곳이 없으면 앱을 닫지 않고 뒤로 보낸다(홈 버튼처럼 — 로그인이 그대로 남는다).
     *  3. 사장님앱 화면이 아닌 외부 주소 화면("매장 PC 꺼짐" 안내 등)이면 예전처럼 앱 안 로그인 화면(?stay=1)으로 돌아온다.
     */
    @Override
    public void load() {
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final android.webkit.WebView web = getBridge().getWebView();
                final String local = getBridge().getLocalUrl();
                final String url = web.getUrl();
                web.evaluateJavascript(
                    "(function(){try{if(!window.__poscraftBack)return 'none';return window.__poscraftBack()?'handled':'root';}catch(e){return 'none';}})()",
                    (value) -> {
                        String v = value == null ? "" : value.replace("\"", "");
                        if ("handled".equals(v)) return;
                        if ("none".equals(v) && url != null && !url.startsWith(local)) {
                            backFromForeignPage(web, local, url);
                            return;
                        }
                        // 앱을 닫지 않고 뒤로 보낸다 — 다시 열면 로그인한 화면 그대로
                        getActivity().moveTaskToBack(true);
                    }
                );
            }
        });
    }

    /** 사장님앱 화면이 아닌 외부 주소 화면에서 [뒤로]: 같은 주소 안 앞 화면 → 없으면 앱 안 로그인 화면 */
    private void backFromForeignPage(android.webkit.WebView web, String local, String url) {
        android.webkit.WebBackForwardList history = web.copyBackForwardList();
        int i = history.getCurrentIndex();
        String prev = i > 0 ? history.getItemAtIndex(i - 1).getUrl() : null;
        Uri cur = Uri.parse(url);
        if (prev != null && !prev.startsWith(local) && cur.getHost() != null && cur.getHost().equals(Uri.parse(prev).getHost())) {
            web.goBack();
        } else {
            web.loadUrl(local + "/?stay=1");
        }
    }

    // ------------------------------------------------------------------ 지문 잠금
    private int authenticators() {
        return Build.VERSION.SDK_INT >= 30
            ? BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL
            : BiometricManager.Authenticators.BIOMETRIC_WEAK;
    }

    @PluginMethod
    public void biometricAvailable(PluginCall call) {
        Context ctx = getContext();
        boolean ok = BiometricManager.from(ctx).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
        JSObject ret = new JSObject();
        ret.put("available", ok);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void biometricVerify(PluginCall call) {
        final String title = call.getString("title", "POSCraft");
        final String subtitle = call.getString("subtitle", "");
        getActivity().runOnUiThread(() -> {
            FragmentActivity activity = (FragmentActivity) getActivity();
            BiometricPrompt.PromptInfo.Builder info = new BiometricPrompt.PromptInfo.Builder().setTitle(title).setSubtitle(subtitle);
            if (Build.VERSION.SDK_INT >= 30) info.setAllowedAuthenticators(authenticators());
            else info.setDeviceCredentialAllowed(true);
            BiometricPrompt prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    call.resolve(ret);
                }

                @Override
                public void onAuthenticationError(int errorCode, CharSequence errString) {
                    JSObject ret = new JSObject();
                    ret.put("ok", false);
                    ret.put("error", String.valueOf(errString));
                    call.resolve(ret);
                }
                // onAuthenticationFailed: 지문이 안 맞은 한 번 — 창이 그대로 남아 다시 시도한다
            });
            try {
                prompt.authenticate(info.build());
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", String.valueOf(e.getMessage()));
                call.resolve(ret);
            }
        });
    }

    // ------------------------------------------------------------------ 외부 주소 확인
    /**
     * 외부 주소(workers.dev)로 화면을 넘기기 전에, 이 휴대폰이 그 주소에 등록돼 있는지 확인한다 (앱에 저장된 기기 등록 쿠키로).
     * 등록이 안 된 채로 넘어가면 "등록되지 않은 기기" 화면에서 앱으로 돌아올 길이 없기 때문이다.
     * → { status }: 200 등록됨 · 401 미등록 · 503 계산대 꺼짐 · -1 인터넷 안 됨
     */
    @PluginMethod
    public void probeRelay(PluginCall call) {
        final String url = call.getString("url");
        final String userAgent = call.getString("userAgent");
        new Thread(() -> {
            int status = -1;
            try {
                java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Accept", "application/json");
                if (userAgent != null) conn.setRequestProperty("User-Agent", userAgent);
                String cookie = android.webkit.CookieManager.getInstance().getCookie(url);
                if (cookie != null) conn.setRequestProperty("Cookie", cookie);
                status = conn.getResponseCode();
                conn.disconnect();
            } catch (Exception ignored) {
                // 인터넷 안 됨 · 주소 틀림
            }
            JSObject ret = new JSObject();
            ret.put("status", status);
            call.resolve(ret);
        }).start();
    }

    // ------------------------------------------------------------------ 승인 요청 알림 (백그라운드 연결)
    @PluginMethod
    public void startWatch(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "watchPermissionDone");
            return;
        }
        launchWatch(call);
    }

    @PermissionCallback
    private void watchPermissionDone(PluginCall call) {
        // 알림을 거절해도 서비스는 띄운다 (설정에서 나중에 켜면 바로 보인다)
        launchWatch(call);
    }

    private void launchWatch(PluginCall call) {
        JSObject texts = call.getObject("texts", new JSObject());
        Intent intent = new Intent(getContext(), OwnerWatchService.class);
        intent.putExtra(OwnerWatchService.EXTRA_WS_URL, call.getString("wsUrl"));
        intent.putExtra(OwnerWatchService.EXTRA_COOKIE_URL, call.getString("cookieUrl"));
        intent.putExtra(OwnerWatchService.EXTRA_USER_AGENT, call.getString("userAgent"));
        intent.putExtra(OwnerWatchService.EXTRA_TEXTS, texts.toString());
        ContextCompat.startForegroundService(getContext(), intent);
        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("notifications", Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopWatch(PluginCall call) {
        OwnerWatchService.clearSaved(getContext());
        getContext().stopService(new Intent(getContext(), OwnerWatchService.class));
        call.resolve();
    }

    // ------------------------------------------------------------------ 등록 링크로 앱 열기
    // 관리자 웹의 등록 QR(https://<매장 외부 주소>/p/<코드>)을 휴대폰 카메라로 찍으면 먼저 브라우저가 열리고,
    // 그 등록 화면이 이 앱을 지정한 intent 링크로 넘긴다. 받은 링크는 🔗 서버 칸에 붙여 넣은 것과 같이 처리한다.
    // 매장 외부 주소는 늘 workers.dev 라 https 형식으로 온다.

    private static boolean isPairLink(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        String path = uri.getPath();
        if (host == null || path == null || !path.matches("^/p/[A-Za-z0-9_-]+$")) return false;
        return "https".equals(uri.getScheme()) && host.endsWith(".workers.dev");
    }

    /** 화면에 넘길 때는 늘 https 주소로 */
    private static String pairLinkUrl(Uri uri) {
        return "https://" + uri.getHost().toLowerCase(java.util.Locale.ROOT) + uri.getPath();
    }

    /** 앱을 처음 켤 때 받은 등록 링크 (한 번만 돌려준다) */
    @PluginMethod
    public void takeLaunchLink(PluginCall call) {
        JSObject ret = new JSObject();
        Intent intent = getActivity().getIntent();
        Uri uri = intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
        if (isPairLink(uri)) {
            try { OwnerCredentialVault.clear(getContext()); } catch(Exception e) { call.reject("VAULT_CLEAR_FAILED");return; }
            ret.put("url", pairLinkUrl(uri));
            intent.setData(null);
        }
        call.resolve(ret);
    }

    /** 앱이 켜져 있는 동안 등록 링크가 오면, 지금 화면(외부 주소 화면일 수도 있다)과 상관없이 앱 안 첫 화면으로 넘겨 처리한다 */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (!isPairLink(uri)) return;
        try { OwnerCredentialVault.clear(getContext()); } catch(Exception e) { return; }
        String target = getBridge().getLocalUrl() + "/?pairLink=" + Uri.encode(pairLinkUrl(uri));
        getActivity().runOnUiThread(() -> getBridge().getWebView().loadUrl(target));
    }

    // 앱 화면이 앞에 있으면 화면이 소리·안내를 직접 띄우므로 휴대폰 알림은 내지 않는다
    @Override
    protected void handleOnResume() {
        OwnerWatchService.appVisible = true;
    }

    @Override
    protected void handleOnPause() {
        OwnerWatchService.appVisible = false;
    }
}
