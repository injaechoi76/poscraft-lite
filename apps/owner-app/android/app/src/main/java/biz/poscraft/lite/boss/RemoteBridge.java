package biz.poscraft.lite.boss;

import android.util.Log;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.Bridge;

import java.lang.reflect.Method;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * 매장 외부 주소 화면에도 앱 기능(지문 잠금 · 승인 요청 알림)을 붙인다 (tools/android/owner 원본).
 *
 * Capacitor 는 최신 WebView 에서 앱 기능 연결 스크립트를 앱 출처(http://localhost)에만 넣는다. 사장님앱은 매장 밖에서
 * 계산대가 Cloudflare 중계로 내주는 사장님 화면을 앱 안에서 열기 때문에, 같은 스크립트를 그 주소에도 넣는다.
 *   - workers.dev 만 허용한다 (capacitor.config.json 의 allowNavigation). 매장주 본인 도메인은 받지 않는다(내 도메인 기능 없앰, 2026-12-02).
 * Capacitor 내부 메서드를 쓰므로 버전이 바뀌어 실패하면 경고만 남긴다 — 그때 외부 화면은 지문 · 알림 없이 동작한다.
 */
final class RemoteBridge {
    /** 하위 도메인 깊이와 상관없이 workers.dev 의 https 주소 (WebView 출처 규칙) */
    private static final String WORKERS_DEV_RULE = "https://*.workers.dev";

    private RemoteBridge() {}

    static void install(Bridge bridge) {
        try {
            if (bridge == null || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
            Method build = Bridge.class.getDeclaredMethod("getJSInjector");
            build.setAccessible(true);
            Object injector = build.invoke(bridge);
            if (injector == null) return;
            Method script = injector.getClass().getDeclaredMethod("getScriptString");
            script.setAccessible(true);
            Set<String> rules = new LinkedHashSet<>();
            rules.add(WORKERS_DEV_RULE);
            WebViewCompat.addDocumentStartJavaScript(bridge.getWebView(), (String) script.invoke(injector), rules);
        } catch (Throwable t) {
            Log.w("PosCraftOwner", "외부 주소 화면에 앱 기능을 붙이지 못했습니다", t);
        }
    }
}
