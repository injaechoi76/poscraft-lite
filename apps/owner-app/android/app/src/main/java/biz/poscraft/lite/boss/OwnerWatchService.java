package biz.poscraft.lite.boss;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.webkit.CookieManager;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * 사장님앱 승인 요청 알림 서비스 (tools/android/owner 원본).
 *
 * 매장 계산대의 실시간 연결(매장 Wi-Fi 면 ws://<계산대>/ws, 밖이면 wss://<매장>.workers.dev/ws)을 붙잡고 있다가
 * "approval.requested" 가 오면 휴대폰 알림을 띄운다. 외부 주소는 앱(WebView)에 저장된 기기 등록 쿠키를 그대로 실어 보낸다.
 * 연결이 끊기면 3초 → 최대 30초 간격으로 다시 붙는다. 상단의 "매장 연결 중" 알림은 안드로이드가 서비스를 멈추지 않게 하는 표시다.
 */
public class OwnerWatchService extends Service {
    static final String EXTRA_WS_URL = "wsUrl";
    static final String EXTRA_COOKIE_URL = "cookieUrl";
    static final String EXTRA_USER_AGENT = "userAgent";
    static final String EXTRA_TEXTS = "texts";
    private static final String PREFS = "poscraft_owner_watch";
    private static final String CH_ONGOING = "owner_watch";
    private static final String CH_ALERT = "owner_alerts";
    private static final int ID_ONGOING = 1;
    private static final int ID_ALERT = 2;

    /** 앱 화면이 앞에 있는지 (PosCraftOwnerPlugin 이 바꾼다) */
    static volatile boolean appVisible = true;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private OkHttpClient client;
    private WebSocket socket;
    private boolean stopped;
    private long backoffMs = 3000;
    private String wsUrl;
    private String cookieUrl;
    private String userAgent;
    private JSONObject texts = new JSONObject();

    static void clearSaved(Context ctx) {
        ctx.getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().apply();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (intent != null && intent.getStringExtra(EXTRA_WS_URL) != null) {
            prefs.edit()
                .putString(EXTRA_WS_URL, intent.getStringExtra(EXTRA_WS_URL))
                .putString(EXTRA_COOKIE_URL, intent.getStringExtra(EXTRA_COOKIE_URL))
                .putString(EXTRA_USER_AGENT, intent.getStringExtra(EXTRA_USER_AGENT))
                .putString(EXTRA_TEXTS, intent.getStringExtra(EXTRA_TEXTS))
                .apply();
        }
        // 안드로이드가 서비스를 다시 살렸을 때(intent 없음)는 저장해 둔 설정으로 이어 간다
        wsUrl = prefs.getString(EXTRA_WS_URL, null);
        cookieUrl = prefs.getString(EXTRA_COOKIE_URL, null);
        userAgent = prefs.getString(EXTRA_USER_AGENT, null);
        try {
            texts = new JSONObject(prefs.getString(EXTRA_TEXTS, "{}"));
        } catch (Exception e) {
            texts = new JSONObject();
        }
        createChannels();
        Notification ongoing = new NotificationCompat.Builder(this, CH_ONGOING)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle(text("ongoingTitle", "POSCraft"))
            .setContentText(text("ongoingBody", ""))
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openAppIntent())
            .build();
        ServiceCompat.startForeground(this, ID_ONGOING, ongoing,
            Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING : 0);
        if (wsUrl == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        stopped = false;
        if (client == null) client = new OkHttpClient.Builder().pingInterval(25, TimeUnit.SECONDS).build();
        if (socket == null) connect();
        return START_STICKY;
    }

    private String text(String key, String fallback) {
        String v = texts.optString(key, "");
        return v.isEmpty() ? fallback : v;
    }

    private void connect() {
        if (stopped || wsUrl == null) return;
        Request.Builder req = new Request.Builder().url(wsUrl);
        if (userAgent != null) req.header("User-Agent", userAgent);
        if (cookieUrl != null) {
            String cookie = CookieManager.getInstance().getCookie(cookieUrl);
            if (cookie != null) req.header("Cookie", cookie);
        }
        socket = client.newWebSocket(req.build(), new WebSocketListener() {
            @Override
            public void onOpen(WebSocket ws, Response response) {
                backoffMs = 3000;
            }

            @Override
            public void onMessage(WebSocket ws, String message) {
                try {
                    if ("approval.requested".equals(new JSONObject(message).optString("type")) && !appVisible) showAlert();
                } catch (Exception ignored) {
                    // 다른 형식의 방송
                }
            }

            @Override
            public void onClosed(WebSocket ws, int code, String reason) {
                retryLater(ws);
            }

            @Override
            public void onFailure(WebSocket ws, Throwable t, Response response) {
                retryLater(ws);
            }
        });
    }

    private void retryLater(WebSocket dead) {
        handler.post(() -> {
            if (socket != dead) return;
            socket = null;
            if (stopped) return;
            long wait = backoffMs;
            backoffMs = Math.min(backoffMs * 2, 30_000);
            handler.postDelayed(() -> {
                if (socket == null) connect();
            }, wait);
        });
    }

    private void showAlert() {
        Notification n = new NotificationCompat.Builder(this, CH_ALERT)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(text("alertTitle", "POSCraft"))
            .setContentText(text("alertBody", ""))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(openAppIntent())
            .build();
        try {
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(ID_ALERT, n);
        } catch (SecurityException ignored) {
            // 알림 권한을 거절한 휴대폰
        }
    }

    private PendingIntent openAppIntent() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch == null) launch = new Intent();
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel(CH_ONGOING, text("channelOngoing", "Store connection"), NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel(CH_ALERT, text("channelAlert", "Approval requests"), NotificationManager.IMPORTANCE_HIGH));
    }

    @Override
    public void onDestroy() {
        stopped = true;
        handler.removeCallbacksAndMessages(null);
        if (socket != null) socket.close(1000, null);
        socket = null;
        super.onDestroy();
    }
}
