import { PLAY, displayHub } from '../../../tools/android/owner/flavor';
import { delivery, remotePlay } from './api';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CREDIT_LINE, UI_LANG_CODES, deviceDisplayName, pickLocalizedName, tableDisplayName, tr, type UiLang } from '@poscraft-lite/core';
import { LangSelectBox } from './LangSelectBox';
import { LogoutIcon } from './LogoutIcon';
import { QrScanner } from './QrScanner';
import { TabletManager } from './TabletManager';
import { alertKey, clockTime, loadSeenAlerts, pruneSeenAlerts, saveSeenAlerts, shortDateTime, unseenAlertCount } from './alerts';
import { useAppUpdate } from './app-update';
import { createBootstrapRefresher, targetInputAfterRefresh } from './refresh';
import { OWNER_SESSION_ENDED_EVENT, ownerApi, setApiLang, type OwnerAuthUser, type OwnerBootstrapDto } from './api';
import { t } from './i18n';
import { biometricAvailable, startApprovalWatch, stopApprovalWatch, enrollCredential, clearCredentials, type WatchTexts } from './owner-native';
import './styles.css';

/** 지문 잠금을 켠 상태에서 앱을 이만큼 넘게 뒤로 보내 두면 다시 잠근다 (원본 사장님앱과 같은 3분) */
const RELOCK_AFTER_MS = 3 * 60 * 1000;

const watchTexts = (lang: UiLang): WatchTexts => ({
  ongoingTitle: t('watch.ongoingTitle', lang),
  ongoingBody: t('watch.ongoingBody', lang),
  alertTitle: t('watch.alertTitle', lang),
  alertBody: t('watch.alertBody', lang),
  channelOngoing: t('watch.channelOngoing', lang),
  channelAlert: t('watch.channelAlert', lang),
});

type OwnerTab = 'TODAY' | 'APPROVALS' | 'SOLDOUT' | 'SALES' | 'STORE';

function playOwnerPushAlert() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.46);
  } catch {
    // ignore autoplay restriction
  }
}

function OwnerApp() {
  const [user, setUser] = useState<OwnerAuthUser | null>(null);
  const [savedBioUser, setSavedBioUser] = useState<OwnerAuthUser | null>(() => ownerApi.getSavedBiometricUser());
  const [loginIdInput, setLoginIdInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [enableBiometric, setEnableBiometric] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [boot, setBoot] = useState<OwnerBootstrapDto | null>(null);
  const [offlineLastSync, setOfflineLastSync] = useState<string | null>(null);
  const [hubInput, setHubInput] = useState(() => ownerApi.getHubUrl());
  const [showQr, setShowQr] = useState(false);
  const [showHubSheet, setShowHubSheet] = useState(false);
  // APK: 켤 때 같은 공유기의 계산대를 먼저 찾고, 없으면 저장된 외부 주소 화면으로 넘어간다
  const [findingHub, setFindingHub] = useState(true);
  /** 매장 PC 가 꺼져 있어 외부 주소로 넘어가지 않았다 — [다시 연결]을 보인다 */
  const [storeOffline, setStoreOffline] = useState(false);
  const connectOnStart = useCallback(() => {
    setFindingHub(true);
    setStoreOffline(false);
    void ownerApi.prepareApkConnection().then((how) => {
      if (how === 'REMOTE') return; // 곧 외부 주소 화면으로 바뀐다
      setHubInput(PLAY ? '' : ownerApi.getHubUrl());
      setFindingHub(false);
      if (how === 'UNPAIRED') {
        setAuthError(t('login.relayUnpaired', langRef.current));
        setShowHubSheet(true);
      } else if (how === 'OFFLINE') {
        setAuthError(t('login.relayOffline', langRef.current));
      } else if (how === 'STORE_OFFLINE') {
        setAuthError(t('login.storeOffline', langRef.current));
        setStoreOffline(true);
      }
    });
  }, []);
  useEffect(() => {
    connectOnStart();
  }, [connectOnStart]);

  const [tab, setTab] = useState<OwnerTab>('TODAY');
  // 앱 업데이트: 매장 공유기(계산대 직결)일 때만 계산대의 새 사장님앱 APK 를 받는다 — 휴대폰이라 늘 확인 후 설치(자동 설치 없음)
  // 새 버전 확인은 로그인 화면이 뜰 때 한 번, 로그인(잠금 해제)해 홈에 들어올 때 한 번 (매장 주소로 붙었을 때만 — APK 는 매장 공유기 안에서만 내려준다)
  const appUpdate = useAppUpdate(/^http:/i.test(ownerApi.getHubUrl()) ? ownerApi.getHubUrl() : null, () => false, user ? 'home' : 'login');
  /** 태블릿 관리(설치 · 잠금) 화면 — 매장주(점주)에게만 보인다 */
  const [showTablets, setShowTablets] = useState(false);
  const [pushReady, setPushReady] = useState(false);
  const [lang, setLang] = useState<UiLang>('ko');
  const [soldOutSearch, setSoldOutSearch] = useState('');
  const [soldOutCat, setSoldOutCat] = useState('ALL');
  const [targetInput, setTargetInput] = useState('30000000');
  const [overrideDate, setOverrideDate] = useState(() => new Date().toISOString().slice(0, 10).replace(/-/g, ''));
  const [overrideClosed, setOverrideClosed] = useState(false);
  // null 이면 현재 언어의 기본 사유를 보여 준다 (직접 고치면 그 글자를 쓴다)
  const [overrideNote, setOverrideNote] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [toast, setToast] = useState<string | null>(null);

  // 휴대폰 [뒤로] (네이티브가 먼저 묻는다): 열린 창을 닫거나 첫 탭으로 간다. 더 갈 곳이 없으면 false → 앱을 닫지 않고 뒤로 보낸다.
  // 로그인 뒤에는 뒤로를 눌러도 로그인 화면으로 돌아가지 않는다 (2026-11-30 사용자 결정)
  const backStateRef = useRef({ showTablets, showQr, showHubSheet, tab });
  backStateRef.current = { showTablets, showQr, showHubSheet, tab };
  useEffect(() => {
    const w = window as unknown as { __poscraftBack?: () => boolean };
    w.__poscraftBack = () => {
      const st = backStateRef.current;
      if (st.showTablets) {
        setShowTablets(false);
        return true;
      }
      if (st.showQr) {
        setShowQr(false);
        return true;
      }
      if (st.showHubSheet) {
        setShowHubSheet(false);
        return true;
      }
      if (st.tab !== 'TODAY') {
        setTab('TODAY');
        return true;
      }
      return false;
    };
    return () => {
      delete w.__poscraftBack;
    };
  }, []);

  // 화면 언어가 바뀌어도 WebSocket 구독을 다시 맺지 않도록, 알림 문구용 최신 언어는 ref 로 읽는다
  const langRef = useRef<UiLang>(lang);
  langRef.current = lang;
  useEffect(() => {
    setApiLang(lang);
  }, [lang]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  // 월 목표를 고치는 중이면 다시 읽어도 입력을 지우지 않는다 (저장하면 다시 허브 값을 따른다)
  const targetEditingRef = useRef(false);
  const goalSaveLock = useRef(false);
  const [savingGoal, setSavingGoal] = useState(false);

  // 허브 방송마다 다시 읽되 한 번에 하나만 — 늦게 온 옛 응답이 새 값을 덮지 않는다 (원본 POS 436c1459 · 97da60ff)
  const refreshData = useMemo(
    () =>
      createBootstrapRefresher(
        () => ownerApi.loadBootstrap(),
        (data) => {
          setBoot(data);
          setTargetInput((cur) => targetInputAfterRefresh(cur, data.status.prefs.monthlySalesTarget, targetEditingRef.current));
          setOfflineLastSync(null);
        },
        // docs/18 §5 원칙 5: 오프라인이면 거짓 0 대신 마지막 수신 값 + 시각 유지
        () => setOfflineLastSync(clockTime(new Date())),
      ),
    [],
  );

  useEffect(() => {
    if (!user) return;
    void refreshData();
    const unsub = ownerApi.subscribeWs((ev) => {
      if (ev.type === 'approval.requested') {
        playOwnerPushAlert();
        notify(t('approval.toastNew', langRef.current));
        setTab('APPROVALS');
      }
      void refreshData();
    });
    return unsub;
  }, [user, refreshData]);

  useEffect(() => {
    if (!PLAY || !user) return;
    const link = delivery();
    const supported = !!boot?.today.approvalPush && !!link;
    let stopped = false;
    let next = 0;
    const check = () => {
      if (supported && !document.hidden && Date.now() >= next) link?.postMessage('bind');
    };
    if (link) link.onmessage = async ({ data }) => {
      if (stopped || !supported) return;
      const valid = /^[\w-]{16}\.[\w-]{128,1800}$/.test(data);
      const ready = valid && await ownerApi.registerApprovalPush(data).catch(() => false);
      if (!stopped) {
        setPushReady(ready);
        next = Date.now() + (ready ? 600000 : 2500);
      }
    };
    const resume = () => {
      if (document.hidden) return;
      void refreshData();
      next = 0;
      check();
    };
    setPushReady(false);
    check();
    const timer = setInterval(check, 3000);
    document.addEventListener('visibilitychange', resume);
    return () => {
      stopped = true;
      if (link) link.onmessage = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [user, boot?.today.approvalPush, refreshData]);

  // 승인 요청 60초 카운트다운 표시용 1초 타이머 (승인 탭이 열려 있거나 대기 건이 있을 때만 가볍게 동작)
  const pendingApprovalCount = useMemo(
    () => (boot?.approvals ?? []).filter((a) => a.status === 'PENDING' && Date.parse(a.expiresAt) > nowTick).length,
    [boot, nowTick],
  );

  useEffect(() => {
    if (tab !== 'APPROVALS' && pendingApprovalCount === 0) return;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [tab, pendingApprovalCount]);

  // 알림 배지 = 아직 안 본 알림 수. 매장·알림 탭을 열면 떠 있는 알림을 본 것으로 치고, 내용이 바뀌면 다시 센다
  const [seenAlertKeys, setSeenAlertKeys] = useState<string[]>(loadSeenAlerts);
  const [openAlertId, setOpenAlertId] = useState<string | null>(null);
  useEffect(() => {
    if (!boot) return;
    const muted = new Set(boot.status.prefs.mutedAlertCodes);
    const current = boot.alerts.filter((a) => !muted.has(a.code));
    setSeenAlertKeys((prev) => {
      const next = tab === 'STORE' ? current.map(alertKey) : pruneSeenAlerts(prev, current);
      if (next.length === prev.length && next.every((k, i) => k === prev[i])) return prev;
      saveSeenAlerts(next);
      return next;
    });
  }, [boot, tab]);

  // 지문 잠금은 이 휴대폰에서 실제로 지문(또는 기기 잠금) 확인을 할 수 있을 때만 쓴다 (브라우저에서는 없음)
  const [bioReady, setBioReady] = useState(false);
  useEffect(() => {
    void biometricAvailable().then(setBioReady);
  }, []);

  // 로그인해 있는 동안 백그라운드에서 승인 요청을 받아 휴대폰 알림으로 띄운다 (APK 만)
  useEffect(() => {
    if (!PLAY && user) void startApprovalWatch(ownerApi.getHubUrl(), watchTexts(langRef.current));
  }, [user]);

  const handleLogin = async () => {
    setAuthError(null);
    try {
      const logged = await ownerApi.login(loginIdInput, passwordInput);
      setLoginIdInput('');
      setPasswordInput('');
      if (enableBiometric && bioReady) {
        try {
          await clearCredentials();
          await enrollCredential(ownerApi.getHubUrl(), loginIdInput.trim(), passwordInput, t('bio.promptTitle', lang));
          ownerApi.saveBiometricUser(logged, loginIdInput.trim());
          setSavedBioUser(logged);
        } catch {
          ownerApi.saveBiometricUser(null);
          setSavedBioUser(null);
        }
      } else {
        await clearCredentials().catch(() => {});
        ownerApi.saveBiometricUser(null);
        setSavedBioUser(null);
      }
      setUser(logged);
    } catch (e) {
      const err = e as Error & { status?: number; code?: string };
      if (err.status === 400 || err.status === 401 || err.status === 403) {
        ownerApi.saveBiometricUser(null);
        setSavedBioUser(null);
      }
      setAuthError(err.message);
    }
  };

  // 허브가 세션을 더는 받지 않으면(허브 재시작 · 만료 · 퇴사 처리) 로그인 화면으로 돌아간다
  useEffect(() => {
    const onSessionEnded = () => {
      setUser(null);
      setLoginIdInput('');
      setPasswordInput('');
      if (PLAY) {
        ownerApi.saveBiometricUser(null);
        setSavedBioUser(null);
        setBoot(null);
        setPushReady(false);
        setSeenAlertKeys([]);
        setTab('TODAY');
      }
      if (!PLAY) void stopApprovalWatch();
      setAuthError(tr('adminAuth.sessionEnded', lang));
    };
    window.addEventListener(OWNER_SESSION_ENDED_EVENT, onSessionEnded);
    return () => window.removeEventListener(OWNER_SESSION_ENDED_EVENT, onSessionEnded);
  }, [lang]);

  const handleBiometricQuickUnlock = async () => {
    if (!savedBioUser || !bioReady) return;
    setAuthError(null);
    try {
      const logged = await ownerApi.loginBiometric(t('bio.promptTitle', lang));
      setUser(logged);
    } catch {
      setAuthError(t('bio.failed', lang));
      return;
    }
    notify(t('bio.welcome', lang, { name: savedBioUser.name, role: savedBioUser.roleName }));
  };

  // 지문 잠금을 켰으면, 3분 넘게 뒤로 가 있다 돌아올 때 다시 잠그고 지문을 묻는다
  useEffect(() => {
    if (!user || !savedBioUser || !bioReady) return;
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null && Date.now() - hiddenAt > RELOCK_AFTER_MS) {
        void ownerApi.logout();
        if (!PLAY) void stopApprovalWatch();
        setUser(null);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [user, savedBioUser, bioReady]);

  // 언어 선택: 로그인 화면은 국기 + 언어 이름, 로그인 뒤 상단 바는 국기만 (로그인 전에는 서버의 언어 순서를 몰라 다섯 언어 전부)
  const langOrderForSelect = boot?.langOrder ?? UI_LANG_CODES;
  const langSelect = (
    <LangSelectBox value={lang} langOrder={langOrderForSelect} onChange={setLang} ariaLabel={t('hdr.langSelect', lang)} />
  );
  const langSelectCompact = (
    <LangSelectBox value={lang} langOrder={langOrderForSelect} onChange={setLang} ariaLabel={t('hdr.langSelect', lang)} compact />
  );

  // 새 버전 띠 — 로그인 화면과 홈 둘 다에 보인다 (2026-12-01 사용자 결정: 로그인 때 한 번, 홈에 들어올 때 한 번 확인)
  const updateBanner = !PLAY && appUpdate.offer && (
    <div className="rounded-2xl bg-indigo-600 text-white p-3 space-y-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-extrabold">{t('upd.available', lang, { v: appUpdate.offer.versionName })}</span>
        <button
          type="button"
          disabled={appUpdate.busy}
          onClick={() => void appUpdate.install().catch(() => {})}
          className="shrink-0 px-3 py-1.5 rounded-xl bg-white text-indigo-700 text-xs font-black disabled:opacity-60"
        >
          {appUpdate.busy ? t('upd.installing', lang) : t('upd.install', lang)}
        </button>
      </div>
      {appUpdate.error && (
        <div className="text-[11px] font-bold text-amber-200">
          {appUpdate.error === 'NEED_PERMISSION' ? t('upd.needPermission', lang) : t('upd.failed', lang, { code: appUpdate.error })}
        </div>
      )}
    </div>
  );

  // ===========================================================================
  // OWN-01: 로그인 & 생체인증 2초 진입 화면
  // ===========================================================================
  if (!user) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-3xl bg-slate-900 border border-slate-800 p-6 shadow-2xl space-y-5">
          {updateBanner}
          {/* 휴대폰 폭에서 한 줄에 다 넣으면 두 줄로 깨진다 — 로고 · 언어 · 서버는 윗줄, 제목은 아랫줄 */}
          <div className="flex items-center justify-between">
            <div className="h-11 w-11 shrink-0 rounded-2xl bg-emerald-500 text-slate-950 font-black text-sm flex items-center justify-center shadow-lg">
              BOSS
            </div>
            <div className="flex items-center gap-2">
              {langSelect}
              <button
                type="button"
                onClick={() => {
                  if (remotePlay) {
                    void ownerApi.disconnectPlay().then(() => delivery()?.postMessage('local'));
                  } else setShowHubSheet(!showHubSheet);
                }}
                className="h-10 px-3 whitespace-nowrap rounded-xl bg-slate-800 border border-slate-700 text-xs text-slate-200 font-bold"
              >
                {t('login.server', lang)}
              </button>
            </div>
          </div>
          <div>
            <h1 className="text-xl font-black tracking-tight">{t('login.title', lang)}</h1>
            <p className="text-xs text-slate-400 mt-0.5">{t('login.subtitle', lang)}</p>
          </div>

          {showHubSheet && (
            <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2 text-xs">
              <div className="font-bold text-slate-300">{t('login.hubLabel', lang)}</div>
              <div className="flex gap-1.5">
                <input
                  type={PLAY ? 'password' : 'text'}
                  autoComplete="off"
                  value={hubInput}
                  onChange={(e) => setHubInput(e.target.value)}
                  className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      if (PLAY) setHubInput('');
                      if ((await ownerApi.setManualHubUrl(hubInput)) === 'REMOTE') return; // 외부 주소 화면으로 넘어간다
                      setShowHubSheet(false);
                      setAuthError(null);
                      notify(t('login.hubSaved', lang));
                    } catch (e) {
                      setAuthError((e as Error).message);
                    }
                  }}
                  className="px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 font-extrabold"
                >
                  {t('login.connect', lang)}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">{t('login.hubHint', lang)}</p>
            </div>
          )}

          {findingHub && <p className="text-[11px] text-slate-400 text-center">{t('login.findingHub', lang)}</p>}
          {storeOffline && !findingHub && (
            <button
              type="button"
              onClick={connectOnStart}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
            >
              {t('login.retryConnect', lang)}
            </button>
          )}

          {/* 관리자 웹의 등록 QR(또는 계산대 주소 QR)을 카메라로 찍어 서버 칸에 넣은 것처럼 처리한다 */}
          <button
            type="button"
            onClick={() => setShowQr(true)}
            className="w-full py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-100 font-extrabold text-sm"
          >
            {t('qr.scan', lang)}
          </button>
          {showQr && (
            <QrScanner
              lang={lang}
              onClose={() => setShowQr(false)}
              onResult={(text) => {
                setShowQr(false);
                setHubInput(PLAY ? '' : text);
                void ownerApi
                  .setManualHubUrl(text)
                  .then((how) => {
                    if (how === 'REMOTE') return; // 등록 화면(외부 주소)으로 넘어간다
                    setAuthError(null);
                    notify(t('login.hubSaved', lang));
                  })
                  .catch((e: Error) => setAuthError(e.message));
              }}
            />
          )}

          {savedBioUser && bioReady && (
            <button
              type="button"
              onClick={() => void handleBiometricQuickUnlock()}
              className="w-full py-4 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg transition active:scale-[0.99]"
            >
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M5.5 9.5a6.5 6.5 0 0 1 13 0" />
                <path d="M8 12V9.5a4 4 0 0 1 8 0V13" />
                <path d="M12 9.5V15" />
                <path d="M5.5 13v-1" />
                <path d="M18.5 12.5V15a6.5 6.5 0 0 1-2.2 4.9" />
                <path d="M8 15a4 4 0 0 0 1.4 3" />
                <path d="M12 18.5v2" />
              </svg>
              <span>{t('login.bio', lang, { name: savedBioUser.name })}</span>
            </button>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1">{t('login.id', lang)}</label>
              <input
                type="text"
                autoCapitalize="none"
                autoComplete="username"
                value={loginIdInput}
                onChange={(e) => setLoginIdInput(e.target.value)}
                placeholder={t('login.idPh', lang)}
                className="w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 text-sm font-mono font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1">{t('login.password', lang)}</label>
              <input
                type="password"
                autoComplete="current-password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleLogin()}
                placeholder="••••••••"
                className="w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 text-sm font-mono font-bold"
              />
            </div>
            {bioReady && (
              <label className="flex items-center gap-2 text-xs text-slate-300 font-semibold">
                <input
                  type="checkbox"
                  checked={enableBiometric}
                  onChange={(e) => setEnableBiometric(e.target.checked)}
                  className="h-5 w-5 accent-emerald-500"
                />
                {/* 글자를 요소로 감싼다: 구형 WebView(Chrome 83)용 간격 대체 규칙은 맨 글자에는 닿지 않는다 */}
                <span>{t('login.bioEnable', lang)}</span>
              </label>
            )}
          </div>

          {authError && (
            <div className="p-3 rounded-2xl bg-rose-950/60 border border-rose-700/60 text-xs text-rose-200 font-semibold leading-relaxed">
              ⚠️ {authError}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleLogin()}
            className="w-full py-3.5 rounded-2xl bg-slate-100 hover:bg-white text-slate-950 font-black text-sm"
          >
            {t('login.submit', lang)}
          </button>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            {t('login.notice', lang)
              .split('**')
              .map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part))}
          </p>
          <p className="text-[10px] text-slate-600 text-center">{CREDIT_LINE}</p>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center text-sm font-bold">
        {t('boot.loading', lang)}
      </div>
    );
  }

  const sym = boot.currencySymbol;
  const mutedSet = new Set(boot.status.prefs.mutedAlertCodes);
  const visibleAlerts = boot.alerts.filter((a) => !mutedSet.has(a.code));
  const diffYesterday = boot.today.netSales - boot.today.yesterdayNetSales;
  const maxHourSales = Math.max(1, ...boot.today.byHour.map((h) => h.netSales));

  const filteredCatalog = boot.catalog.products.filter((p) => {
    if (soldOutCat !== 'ALL' && p.categoryId !== soldOutCat) return false;
    if (!soldOutSearch.trim()) return true;
    const kw = soldOutSearch.trim().toLowerCase();
    return (
      p.name.toLowerCase().includes(kw) ||
      p.code.toLowerCase().includes(kw) ||
      pickLocalizedName(p.name, p.nameI18nJson, lang).toLowerCase().includes(kw)
    );
  });

  return (
    <div className="min-h-screen bg-slate-950 flex justify-center">
      {/* 스마트폰 최적화 컨테이너 (PC에서 열어도 깔끔한 모바일 앱 규격으로 표시) */}
      <div className="w-full max-w-md min-h-screen bg-slate-900 border-x border-slate-800 flex flex-col justify-between relative pb-20">
        {/* 상단 앱 바 */}
        <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur-md border-b border-slate-800 px-4 py-3 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500 text-slate-950 text-[10px] font-black">BOSS</span>
              <h1 className="text-sm font-extrabold truncate max-w-48">{boot.storeName}</h1>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1.5">
              <span>{boot.today.dayStatus === 'OPEN' ? t('hdr.open', lang) : t('hdr.closed', lang)}</span>
              <span>·</span>
              <span>
                {offlineLastSync ? t('hdr.offline', lang, { time: offlineLastSync }) : t('hdr.live', lang)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {langSelectCompact}
            <button
              type="button"
              onClick={() => void refreshData()}
              className="h-10 w-10 flex items-center justify-center rounded-xl bg-slate-800 text-base font-bold"
              title={t('hdr.refresh', lang)}
            >
              ↻
            </button>
            <button
              type="button"
              onClick={() => {
                void ownerApi.logout();
                setLoginIdInput('');
                setPasswordInput('');
                setEnableBiometric(false);
                setBoot(null);
                setSeenAlertKeys([]);
                setTab('TODAY');
                if (!PLAY) void stopApprovalWatch();
                setUser(null);
              }}
              className="h-10 w-10 flex items-center justify-center rounded-xl bg-slate-800 text-base font-bold text-slate-400"
              title={t('hdr.logout', lang)}
              aria-label={t('hdr.logout', lang)}
            >
              <LogoutIcon size={20} />
            </button>
          </div>
        </header>

        {/* 앱 업데이트 — 매장 계산대에 새 사장님앱이 있다 */}
        {updateBanner && <div className="mx-4 mt-3">{updateBanner}</div>}
        {toast && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl bg-amber-400 text-slate-950 text-xs font-black shadow-2xl max-w-xs text-center">
            {toast}
          </div>
        )}

        {/* 본문 영역 */}
        <main className="flex-1 p-4 space-y-4 overflow-y-auto">
          {/* 긴급 승인 배너: 어느 탭에 있든 대기 중 승인이 있으면 최상단 빨간 배너 표시 */}
          {pendingApprovalCount > 0 && tab !== 'APPROVALS' && (
            <button
              type="button"
              onClick={() => setTab('APPROVALS')}
              className="w-full p-3.5 rounded-2xl bg-rose-600 text-white text-left flex items-center justify-between shadow-lg animate-pulse"
            >
              <div>
                <div className="text-xs font-black">{t('approval.banner', lang, { n: pendingApprovalCount })}</div>
                <div className="text-[11px] text-rose-100">{t('approval.bannerSub', lang)}</div>
              </div>
              <span className="px-3 py-1 rounded-xl bg-white text-rose-700 text-xs font-black">{t('approval.goto', lang)}</span>
            </button>
          )}

          {/* ===============================================================
              탭 1: 오늘 (OWN-02 — 2초 안에 보는 큰 숫자 하나 + 목표 + 시간대 막대)
             =============================================================== */}
          {tab === 'TODAY' && (
            <>
              <section className="rounded-3xl bg-gradient-to-br from-emerald-950 via-slate-950 to-slate-950 border border-emerald-500/40 p-5 space-y-3 shadow-lg">
                <div className="flex items-center justify-between text-xs text-emerald-300 font-bold">
                  <span>{t('today.netSales', lang, { date: boot.today.saleDate })}</span>
                  <span>{t('today.receipts', lang, { n: boot.today.receiptCount })}</span>
                </div>
                <div className="text-4xl font-black tracking-tight text-white">
                  {sym} {boot.today.netSales.toLocaleString()}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                  <span className="text-slate-300">
                    {t('today.avgTicket', lang)} <b>{sym}{boot.today.averageTicket.toLocaleString()}</b>
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-extrabold ${
                      diffYesterday >= 0 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {t('today.vsYesterday', lang)} {diffYesterday >= 0 ? '+' : ''}
                    {sym}
                    {diffYesterday.toLocaleString()}
                  </span>
                </div>
              </section>

              {/* 실시간 홀 · 주방 요약 2열 카드 */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4">
                  <div className="text-[11px] text-slate-400 font-semibold">{t('today.openTables', lang)}</div>
                  <div className="text-2xl font-black text-indigo-400 mt-1">{t('today.teams', lang, { n: boot.today.openTableCount })}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {t('today.expectedCash', lang, { amount: `${sym}${boot.today.expectedDrawerCash.toLocaleString()}` })}
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4">
                  <div className="text-[11px] text-slate-400 font-semibold">{t('today.kds', lang)}</div>
                  <div className="text-2xl font-black mt-1">
                    <span className="text-emerald-400">{t('today.kdsCount', lang, { n: boot.today.waitingKdsCount })}</span>
                    {boot.today.lateKdsCount > 0 && (
                      <span className="text-sm text-rose-400 ml-1.5">{t('today.kdsLate', lang, { n: boot.today.lateKdsCount })}</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {t('today.working', lang, { n: boot.status.workingNow.length })}
                  </div>
                </div>
              </div>

              {/* 이번 달 매출 목표 달성률 (OWN-02 3차: "남은 N일 · 하루 얼마씩") */}
              <section className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-extrabold text-slate-200">{t('goal.title', lang)}</span>
                  <span className="font-black text-emerald-400">{boot.monthlyGoal.progressPct}%</span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    style={{ width: `${Math.min(100, boot.monthlyGoal.progressPct)}%` }}
                    className="h-full bg-emerald-500 rounded-full transition-all"
                  />
                </div>
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>
                    {t('goal.progress', lang, {
                      achieved: `${sym}${boot.monthlyGoal.achievedNetSales.toLocaleString()}`,
                      target: `${sym}${boot.monthlyGoal.targetAmount.toLocaleString()}`,
                    })}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-900 text-xs font-bold text-amber-300">
                  {t('goal.remaining', lang, {
                    days: boot.monthlyGoal.remainingDays,
                    amount: `${sym}${boot.monthlyGoal.neededPerDay.toLocaleString()}`,
                  })}
                </div>
              </section>

              {/* 시간대별 매출 막대 그래프 */}
              <section className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-3">
                <h2 className="text-xs font-extrabold text-slate-300">{t('hourly.title', lang)}</h2>
                <div className="flex items-end gap-1.5 h-28 pt-2">
                  {boot.today.byHour.slice(9, 23).map((h) => {
                    const pct = h.netSales > 0 ? Math.max(12, Math.round((h.netSales / maxHourSales) * 100)) : 4;
                    return (
                      <div key={h.hour} className="flex-1 flex flex-col items-center gap-1">
                        <div className="w-full h-20 flex items-end">
                          <div
                            style={{ height: `${pct}%` }}
                            className={`w-full rounded-t-md ${h.netSales > 0 ? 'bg-emerald-500' : 'bg-slate-800'}`}
                            title={t('hourly.tip', lang, { hour: h.hour, amount: `${sym}${h.netSales.toLocaleString()}` })}
                          />
                        </div>
                        <span className="text-[10px] font-mono text-slate-500">{h.hour % 2 === 0 ? h.hour : '\u00a0'}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {/* ===============================================================
              탭 2: 원격 승인 (OWN-07 — 할인 · 무료제공 · 반품 60초 승인)
             =============================================================== */}
          {tab === 'APPROVALS' && (
            <section className="space-y-4">
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-extrabold">{t('appr.title', lang)}</h2>
                  {/* 견본 승인 요청은 결제 시험 모드에서만 — 실매장에서는 진짜 요청과 섞여 잘못 승인할 수 있다 */}
                  {boot.paymentTestMode !== 'OFF' && (
                  <button
                    type="button"
                    onClick={async () => {
                      // i18n-ignore-start (테스트 요청으로 허브에 저장되는 견본 데이터)
                      await ownerApi.createSampleApprovalRequest('DISCOUNT', '홀 1번 테이블 지인 20% 할인 승인 요청', 12_800);
                      // i18n-ignore-end
                      await refreshData();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 text-[11px] font-extrabold text-white"
                  >
                    {t('appr.sample', lang)}
                  </button>
                  )}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {t('appr.desc', lang)}
                </p>
              </div>

              {boot.approvals.length === 0 ? (
                <div className="py-16 text-center text-xs text-slate-500">{t('appr.empty', lang)}</div>
              ) : (
                boot.approvals.map((ap) => {
                  const remainSec = Math.max(0, Math.ceil((Date.parse(ap.expiresAt) - nowTick) / 1000));
                  const isLivePending = ap.status === 'PENDING' && remainSec > 0;
                  return (
                    <div
                      key={ap.approvalId}
                      className={`rounded-3xl border p-4 space-y-3 ${
                        isLivePending
                          ? 'bg-rose-950/35 border-rose-500 shadow-lg'
                          : 'bg-slate-950 border-slate-800 opacity-85'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-800 font-extrabold text-amber-300">
                          {t(
                            ap.kind === 'DISCOUNT'
                              ? 'appr.kind.DISCOUNT'
                              : ap.kind === 'COMPLIMENTARY'
                                ? 'appr.kind.COMPLIMENTARY'
                                : ap.kind === 'FREE_SALE'
                                  ? 'appr.kind.FREE_SALE'
                                  : 'appr.kind.REFUND',
                            lang,
                          )}
                        </span>
                        {isLivePending ? (
                          <span className="font-mono font-black text-rose-400">{t('appr.remain', lang, { n: remainSec })}</span>
                        ) : (
                          <span
                            className={`font-extrabold ${
                              ap.status === 'APPROVED'
                                ? 'text-emerald-400'
                                : ap.status === 'REJECTED'
                                  ? 'text-rose-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {ap.status === 'APPROVED'
                              ? t('appr.approved', lang, { by: ap.decidedBy ?? '' })
                              : ap.status === 'REJECTED'
                                ? t('appr.rejected', lang, { by: ap.decidedBy ?? '' })
                                : t('appr.expired', lang)}
                          </span>
                        )}
                      </div>

                      <div>
                        <div className="text-sm font-extrabold">{ap.title}</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {t('appr.requestedBy', lang, { name: ap.requestedBy })} {ap.tableLabel ? `· ${tableDisplayName(ap.tableLabel, lang)}` : ''}
                        </div>
                        <div className="text-xl font-black text-amber-300 mt-1.5">
                          {sym} {ap.amount.toLocaleString()}
                        </div>
                      </div>

                      {isLivePending && (
                        <div className="grid grid-cols-2 gap-2.5 pt-1">
                          <button
                            type="button"
                            onClick={async () => {
                              await ownerApi.decideApproval(ap.approvalId, 'REJECTED', `${user.name}(사장님앱)`); // i18n-ignore (서버가 무시하는 감사용 이름표 — 화면에 보이지 않는다)
                              notify(t('appr.rejectedToast', lang));
                              await refreshData();
                            }}
                            className="py-3.5 rounded-2xl bg-slate-800 hover:bg-rose-600 text-white font-black text-sm"
                          >
                            {t('appr.reject', lang)}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await ownerApi.decideApproval(ap.approvalId, 'APPROVED', `${user.name}(사장님앱)`); // i18n-ignore (서버가 무시하는 감사용 이름표 — 화면에 보이지 않는다)
                              notify(t('appr.approvedToast', lang));
                              await refreshData();
                            }}
                            className="py-3.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm shadow-lg"
                          >
                            {t('appr.approve', lang)}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          )}

          {/* ===============================================================
              탭 3: 원격 품절 전환 (OWN-06 — 터치 즉시 계산대·테이블오더 반영)
             =============================================================== */}
          {tab === 'SOLDOUT' && (
            <section className="space-y-3">
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-3.5 space-y-2.5">
                <input
                  type="text"
                  value={soldOutSearch}
                  onChange={(e) => setSoldOutSearch(e.target.value)}
                  placeholder={t('sold.search', lang)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3.5 py-2.5 text-xs font-bold"
                />
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setSoldOutCat('ALL')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 ${
                      soldOutCat === 'ALL' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300'
                    }`}
                  >
                    {t('sold.all', lang, { n: boot.catalog.products.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoldOutCat('ONLY_SOLDOUT')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 ${
                      soldOutCat === 'ONLY_SOLDOUT' ? 'bg-rose-600 text-white' : 'bg-slate-900 text-rose-300'
                    }`}
                  >
                    {t('sold.onlySold', lang, { n: boot.catalog.products.filter((p) => p.soldOutYn).length })}
                  </button>
                  {boot.catalog.categories.map((c) => (
                    <button
                      key={c.categoryId}
                      type="button"
                      onClick={() => setSoldOutCat(c.categoryId)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 ${
                        soldOutCat === c.categoryId ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300'
                      }`}
                    >
                      {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                {(soldOutCat === 'ONLY_SOLDOUT'
                  ? boot.catalog.products.filter((p) => p.soldOutYn)
                  : filteredCatalog
                ).map((p) => (
                  <div
                    key={p.productId}
                    className="rounded-2xl bg-slate-950 border border-slate-800 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold truncate">
                        {pickLocalizedName(p.name, p.nameI18nJson, lang)}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {sym}{p.price.toLocaleString()} · <span className="font-mono">{p.stationCode}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await ownerApi.toggleSoldOut(p.productId, !p.soldOutYn, `${user.name}(사장님앱)`); // i18n-ignore (서버가 무시하는 감사용 이름표 — 화면에 보이지 않는다)
                        notify(t(!p.soldOutYn ? 'sold.toastOn' : 'sold.toastOff', lang, { name: p.name }));
                        await refreshData();
                      }}
                      className={`px-4 py-2.5 rounded-xl text-xs font-black shrink-0 min-h-11 ${
                        p.soldOutYn
                          ? 'bg-rose-600 text-white shadow'
                          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40'
                      }`}
                    >
                      {p.soldOutYn ? t('sold.btnSold', lang) : t('sold.btnOn', lang)}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ===============================================================
              탭 4: 매출 · 인기메뉴 ABC · 세무 요약 (OWN-04 · OWN-11)
             =============================================================== */}
          {tab === 'SALES' && (
            <section className="space-y-4">
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold text-slate-300">{t('sales.byTender', lang)}</h2>
                {boot.monthSalesSummary.byTender.map((td) => (
                  <div key={td.tenderKind} className="flex justify-between items-center text-xs py-1.5 border-b border-slate-900 last:border-0">
                    <span className="font-bold">{td.tenderKind} ({t('unit.count', lang, { n: td.count })})</span>
                    <span className="font-extrabold text-emerald-400">{sym} {td.netAmount.toLocaleString()}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold text-slate-300">{t('sales.topMenu', lang)}</h2>
                {boot.monthSalesSummary.byProductTop.map((p, idx) => (
                  <div key={p.productId} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-900 last:border-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-5 text-center font-mono font-black text-amber-400">{idx + 1}</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-black">{p.abcGrade}</span>
                      <span className="font-bold truncate">{p.productName}</span>
                    </div>
                    <span className="font-extrabold shrink-0">
                      {t('sales.qtyAmount', lang, { qty: p.qty, amount: `${sym}${p.netAmount.toLocaleString()}` })}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold text-slate-300">
                  {t('tax.title', lang, { scope: boot.country === 'ID' ? t('tax.scopeID', lang) : t('tax.scopeKR', lang) })}
                </h2>
                {boot.monthSalesSummary.taxReport.map((tx) => (
                  <div key={tx.yearMonth} className="p-3 rounded-xl bg-slate-900 text-xs space-y-1">
                    <div className="flex justify-between font-extrabold">
                      <span className="font-mono">{tx.yearMonth} ({t('unit.count', lang, { n: tx.receiptCount })})</span>
                      <span className="text-emerald-400">{t('tax.net', lang, { amount: `${sym}${tx.netAmount.toLocaleString()}` })}</span>
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>{t('tax.base', lang, { amount: `${sym}${tx.taxableSupply.toLocaleString()}` })}</span>
                      <span>
                        {boot.country === 'ID' ? 'PBJT' : 'VAT'} {sym}{tx.taxAmount.toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ===============================================================
              탭 5: 매장 상태 · 푸시 알림 · 근무 직원 · 품질 지표 (OWN-03·05·08·09)
             =============================================================== */}
          {tab === 'STORE' && (
            <section className="space-y-4">
              {!PLAY && user?.isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowTablets(true)}
                  className="w-full rounded-2xl bg-slate-950 border border-slate-800 p-4 text-left text-sm font-extrabold text-slate-100"
                >
                  📱 {tr('kio.owner.title', lang)} <span className="text-[11px] font-bold text-slate-400">· {tr('kio.tab.setup', lang)} · {tr('kio.tab.lock', lang)}</span>
                </button>
              )}
              {/* 이상 징후 푸시 알림함 */}
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold text-slate-300">{t('store.alerts', lang, { n: visibleAlerts.length })}</h2>
                {visibleAlerts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">{t('store.noAlerts', lang)}</p>
                ) : (
                  visibleAlerts.map((al) => {
                    // 세부 내용이 있는 알림(반품 · KDS 지연)은 누르면 그 자리에서 펼치고, 나머지는 해당 탭으로 간다
                    const hasDetail = (al.refunds?.length ?? 0) > 0 || (al.lateTickets?.length ?? 0) > 0;
                    const open = hasDetail && openAlertId === al.id;
                    return (
                      <div
                        key={al.id}
                        onClick={() => (hasDetail ? setOpenAlertId(open ? null : al.id) : setTab(al.actionTab))}
                        className={`p-3 rounded-xl border text-xs cursor-pointer ${
                          al.severity === 'CRITICAL'
                            ? 'bg-rose-950/40 border-rose-500/60 text-rose-100'
                            : al.severity === 'WARNING'
                              ? 'bg-amber-950/35 border-amber-500/50 text-amber-100'
                              : 'bg-slate-900 border-slate-800 text-slate-200'
                        }`}
                      >
                        <div className="flex justify-between font-extrabold">
                          <span>{al.title}</span>
                          {hasDetail && <span className="pl-2">{open ? '▴' : '▾'}</span>}
                        </div>
                        <div className="text-[11px] opacity-80 mt-0.5">{al.body}</div>
                        {open && (
                          <div className="mt-2 space-y-1.5 text-[11px]">
                            {al.refunds?.map((r) => (
                              <div key={r.refundId} className="p-2 rounded-lg bg-slate-950/60">
                                <div className="flex justify-between font-bold font-mono">
                                  <span>{shortDateTime(r.refundedAt)} · #{r.receiptNo}</span>
                                  <span className="pl-2">-{sym}{r.amount.toLocaleString()}</span>
                                </div>
                                <div className="opacity-80 mt-0.5">{r.reason} · {r.employeeName}</div>
                                <div className="opacity-80">{r.items.map((it) => `${it.name} ×${it.qty}`).join(', ')}</div>
                              </div>
                            ))}
                            {al.lateTickets?.map((k) => (
                              <div key={k.kdsTicketId} className="p-2 rounded-lg bg-slate-950/60">
                                <div className="flex justify-between font-bold">
                                  <span>{k.label ? `${k.stationName} · ${tableDisplayName(k.label, lang)}` : k.stationName}</span>
                                  <span className="pl-2 font-mono">{t('store.alertWaited', lang, { min: k.waitedMin })}</span>
                                </div>
                                <div className="opacity-80 mt-0.5">{k.items.map((it) => `${it.name} ×${it.qty}`).join(', ')}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* 지금 일하는 사람 (OWN-08) */}
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold text-slate-300">
                  {t('store.working', lang, { n: boot.status.workingNow.length })}
                </h2>
                {boot.status.workingNow.length === 0 ? (
                  <p className="text-xs text-slate-500">{t('store.noWorking', lang)}</p>
                ) : (
                  boot.status.workingNow.map((w) => (
                    <div key={w.attendanceId} className="flex justify-between items-center p-2.5 rounded-xl bg-slate-900 text-xs">
                      <span className="font-bold">
                        🟢 {w.employeeName} <span className="text-slate-500 font-mono">({w.empNo})</span>
                      </span>
                      <span className="text-slate-400 font-mono">{t('store.clockIn', lang, { time: clockTime(w.clockIn) })}</span>
                    </div>
                  ))
                )}
              </div>

              {/* 기기 상태 & 운영 품질 지표 (OWN-05 · OWN-09) */}
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-3">
                <h2 className="text-xs font-extrabold text-slate-300">{t('store.quality', lang)}</h2>
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="p-2.5 rounded-xl bg-slate-900">
                    <div className="text-[10px] text-slate-400">{t('store.cancelRate', lang)}</div>
                    <div className="font-black text-sm mt-0.5">{boot.status.quality.cancelRatePct}%</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-900">
                    <div className="text-[10px] text-slate-400">{t('store.kdsDelayRate', lang)}</div>
                    <div className="font-black text-sm mt-0.5">{boot.status.quality.kdsDelayRatePct}%</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-900">
                    <div className="text-[10px] text-slate-400">{t('store.devices', lang)}</div>
                    <div className="font-black text-sm text-emerald-400 mt-0.5">{t('store.deviceCount', lang, { n: boot.status.devices.filter((dv) => dv.online).length + 1 })}</div>
                  </div>
                </div>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between p-2 rounded-lg bg-slate-900">
                    <span className="font-bold">{t('store.hub', lang)}</span>
                    <span className="text-emerald-400 font-bold">{t('store.hubOk', lang, { url: displayHub(boot.hubUrl) })}</span>
                  </div>
                  {PLAY && <div className={pushReady ? 'text-emerald-400' : 'text-amber-300'}>
                    {t(pushReady ? 'push.active' : 'push.inactive', lang)}
                  </div>}
                  {boot.status.devices.map((dv) => (
                    <div key={dv.deviceId} className="flex justify-between p-2 rounded-lg bg-slate-900">
                      <span className="font-semibold">{deviceDisplayName(dv, lang)}</span>
                      <span className={`font-mono text-[11px] ${dv.online ? 'text-slate-400' : 'text-rose-400 font-bold'}`}>
                        {dv.online ? clockTime(dv.lastSeenAt) : t('store.deviceOffline', lang, { time: shortDateTime(dv.lastSeenAt) })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* 월 목표 매출 & 임시 영업시간/휴무 설정 */}
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-3 text-xs">
                <h2 className="font-extrabold text-slate-300">{t('store.goalTitle', lang)}</h2>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={targetInput}
                    onChange={(e) => {
                      targetEditingRef.current = true;
                      setTargetInput(e.target.value);
                    }}
                    className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={savingGoal}
                    onClick={async () => {
                      // 저장 중 다시 누름 무시 · 실패하면 허브가 보낸 이유를 알린다 (예전에는 실패해도 알림이 없었다)
                      if (goalSaveLock.current) return;
                      goalSaveLock.current = true;
                      setSavingGoal(true);
                      try {
                        await ownerApi.saveOwnerPrefs({
                          ...boot.status.prefs,
                          monthlySalesTarget: Math.max(0, Math.trunc(Number(targetInput) || 0)),
                        });
                        targetEditingRef.current = false;
                        notify(t('store.goalSaved', lang));
                        await refreshData();
                      } catch (e) {
                        notify((e as Error).message);
                      } finally {
                        goalSaveLock.current = false;
                        setSavingGoal(false);
                      }
                    }}
                    className="min-h-11 px-4 rounded-xl bg-emerald-500 text-slate-950 font-extrabold disabled:opacity-50"
                  >
                    {t('store.saveGoal', lang)}
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-800 space-y-2">
                  <div className="text-[11px] text-slate-400 font-semibold">{t('store.overrideTitle', lang)}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {/* 날짜는 YYYYMMDD 로 저장하고, 고르기는 달력(type=date, 구형 WebView 에서도 동작)으로 */}
                    <input
                      type="date"
                      value={/^\d{8}$/.test(overrideDate) ? `${overrideDate.slice(0, 4)}-${overrideDate.slice(4, 6)}-${overrideDate.slice(6, 8)}` : ''}
                      onChange={(e) => setOverrideDate(e.target.value.replace(/-/g, ''))}
                      className="w-40 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-3 text-sm font-mono"
                    />
                    <input
                      type="text"
                      value={overrideNote ?? t('store.defaultNote', lang)}
                      onChange={(e) => setOverrideNote(e.target.value)}
                      placeholder={t('store.reasonPh', lang)}
                      className="flex-1 min-w-[8rem] rounded-xl bg-slate-900 border border-slate-700 px-3 py-3 text-sm"
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-1.5 font-bold">
                      <input
                        type="checkbox"
                        checked={overrideClosed}
                        onChange={(e) => setOverrideClosed(e.target.checked)}
                        className="h-5 w-5 accent-emerald-500"
                      />
                      <span>{t('store.allDayClosed', lang)}</span>
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextList = [
                          ...boot.status.prefs.hoursOverrides.filter((x) => x.date !== overrideDate),
                          {
                            date: overrideDate,
                            closedYn: overrideClosed,
                            openTime: '10:00',
                            closeTime: '21:00',
                            note: overrideNote ?? t('store.defaultNote', lang),
                          },
                        ];
                        await ownerApi.saveOwnerPrefs({
                          ...boot.status.prefs,
                          hoursOverrides: nextList,
                        });
                        notify(t('store.overrideSaved', lang, { date: overrideDate }));
                        await refreshData();
                      }}
                      className="min-h-11 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 font-extrabold"
                    >
                      {t('store.addOverride', lang)}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}
        </main>

        {!PLAY && showTablets && <TabletManager lang={lang} onClose={() => setShowTablets(false)} onToast={notify} />}

        {/* 하단 한 손 네비게이션 탭 바 */}
        <nav className="fixed bottom-0 w-full max-w-md bg-slate-900/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-5 py-1.5 px-1 z-40">
          {(
            [
              { id: 'TODAY', icon: '📊', label: t('nav.today', lang) },
              { id: 'APPROVALS', icon: '🛡️', label: t('nav.approvals', lang), badge: pendingApprovalCount },
              { id: 'SOLDOUT', icon: '🚫', label: t('nav.soldout', lang) },
              { id: 'SALES', icon: '💹', label: t('nav.sales', lang) },
              { id: 'STORE', icon: '🏪', label: t('nav.store', lang), badge: unseenAlertCount(visibleAlerts, seenAlertKeys) },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`relative min-h-12 flex flex-col items-center justify-center py-1.5 rounded-xl transition ${
                tab === item.id ? 'text-emerald-400 font-black' : 'text-slate-400 font-semibold'
              }`}
            >
              <span className="text-base">{item.icon}</span>
              <span className="text-[11px] mt-0.5">{item.label}</span>
              {'badge' in item && item.badge > 0 && (
                <span className="absolute top-0.5 right-3 min-w-4 h-4 px-1 flex items-center justify-center rounded-full bg-rose-600 text-white text-[10px] font-black">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OwnerApp />
  </StrictMode>,
);
