import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminPinGate, AdminScreen, BrightnessCover, useAdminGesture } from './AdminMode';
import { loadBrightness, saveBrightness } from './brightness';
import { syncDevicePinInfo } from './device-pin';
import { findUpdate, installUpdate, useAppUpdate } from './app-update';
import { setRemoteUpdateHandler } from './kiosk-remote';
import { takeLaunchSetup } from './native-hub';
import { speakText, voiceAvailable } from './pickup-voice';
import { createRoot } from 'react-dom/client';
import {
  CREDIT_LINE,
  KDS_ROLES,
  UI_LANG_META,
  canTransitionKdsState,
  createLatestOnlyRunner,
  groupKdsOrders,
  pickLocalizedName,
  playStaffCallBell,
  tableDisplayName,
  tr,
  type KdsRole,
  type KdsTicketState,
  type UiLang,
  localizeText,
} from '@poscraft-lite/core';
import { kdsApi, setApiLang, type KdsBoardCardDto, type KdsBootstrapDto } from './api';
import { t } from './i18n';
import { LangSelectBox } from './LangSelectBox';
import './styles.css';

// 브라우저 AudioContext 인스턴스 제한(최대 6개) 누수를 방지하기 위해 단일 컨텍스트 재사용
let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playPickupChime() {
  const ctx = getSharedAudioContext();
  if (!ctx) return;
  try {
    const playTone = (freq: number, startSec: number, durSec: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + startSec);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startSec + durSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(ctx.currentTime + startSec);
      osc.stop(ctx.currentTime + startSec + durSec);
    };
    playTone(659.25, 0, 0.25); // E5
    playTone(523.25, 0.24, 0.4); // C5
  } catch {
    // ignore audio block
  }
}

/** 호출번호를 픽업 화면 언어로 읽는다(기기 음성 엔진 — pickup-voice.ts). 그 언어 음성이 기기에 없으면 false */
async function speakCallNumber(num: number, lang: UiLang): Promise<boolean> {
  return (await speakText(t('call.speak', lang, { n: num }), UI_LANG_META[lang].bcp47)) !== 'unavailable';
}

// KDS가 실제로 반응해야 하는 WebSocket 이벤트만 선별 (하트비트·근태·시재·광고 등 무관 이벤트 무시)
const KDS_BOARD_EVENTS = new Set(['orders.updated', 'kds.updated', 'sale.completed']);
const KDS_CONFIG_EVENTS = new Set([
  'store.settings_updated',
  'store.reset',
  'tables.updated',
  'stations.updated',
  'catalog.updated',
  'product.sold_out_changed',
]);

function resolveInitialRole(): KdsRole {
  const q = new URLSearchParams(window.location.search).get('role') as KdsRole | null;
  if (q && (KDS_ROLES as readonly string[]).includes(q)) return q;
  const saved = window.localStorage.getItem('poscraft_lite_kds_role') as KdsRole | null;
  if (saved && (KDS_ROLES as readonly string[]).includes(saved)) return saved;
  return 'PREP';
}

function KdsApp() {
  const [role, setRole] = useState<KdsRole>(resolveInitialRole);
  const [data, setData] = useState<KdsBootstrapDto | null>(null);
  const [lang, setLang] = useState<UiLang>('ko');
  const [stationFilter, setStationFilter] = useState<string>('ALL');
  const [showSoldOutDrawer, setShowSoldOutDrawer] = useState(false);
  const [showRecallList, setShowRecallList] = useState(false);
  const [showHubModal, setShowHubModal] = useState(false);
  const [dismissedDisconnect, setDismissedDisconnect] = useState(false);
  const [manualHubInput, setManualHubInput] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [nowMs, setNowMs] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);
  // 관리자 화면: KDS 배지 · 매장 이름을 5번 누르거나 3초 누르면 PIN 창 → 통과하면 관리자 화면 (한 번 눌러서는 아무 일도 없다)
  const [adminStage, setAdminStage] = useState<'closed' | 'pin' | 'open'>('closed');
  const adminGesture = useAdminGesture(() => setAdminStage((cur) => (cur === 'closed' ? 'pin' : cur)));
  // 화면 밝기 (관리자 화면, 이 태블릿만)
  const [brightness, setBrightness] = useState(loadBrightness);
  const announcedCallsRef = useRef<Set<string>>(new Set());
  // 화면 언어가 바뀌어도 WebSocket 구독을 다시 맺지 않도록, 알림 문구용 최신 언어는 ref 로 읽는다
  const langRef = useRef<UiLang>(lang);
  langRef.current = lang;
  useEffect(() => {
    setApiLang(lang);
  }, [lang]);
  // 브라우저는 화면을 한 번 누르기 전에는 소리를 막는다 (재부팅 · 새로고침 직후). 막혀 있으면 안내를 띄우고, 누르면 푼다
  const [audioLocked, setAudioLocked] = useState(false);
  useEffect(() => {
    const check = () => {
      const ctx = getSharedAudioContext();
      // resume() 은 비동기라 조금 뒤에 상태를 본다
      setTimeout(() => setAudioLocked(Boolean(ctx) && ctx!.state !== 'running'), 300);
    };
    check();
    window.addEventListener('pointerdown', check, { passive: true });
    return () => window.removeEventListener('pointerdown', check);
  }, []);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };
  /** 이 기기에 픽업 화면 언어의 음성이 없을 때 띄우는 안내 (언어마다 한 번 확인) */
  const [voiceMissing, setVoiceMissing] = useState(false);
  useEffect(() => {
    if (role !== 'PICKUP') return;
    let alive = true;
    void voiceAvailable(UI_LANG_META[lang].bcp47).then((ok) => alive && setVoiceMissing(!ok));
    return () => {
      alive = false;
    };
  }, [role, lang]);

  const refresh = useCallback(
    async (resetLang = false) => {
      const res = await kdsApi.connectAndLoad(role);
      setData(res);
      if (res.connectedToHub) void syncDevicePinInfo(res.hubUrl);
      if (res.recoveredFromNewIp) {
        notify(t('hub.recovered', langRef.current, { url: res.hubUrl }));
      }
      if (resetLang) {
        setLang(res.langOrder[0] ?? 'ko');
      } else {
        setLang((prev) => (res.langOrder.includes(prev) ? prev : (res.langOrder[0] ?? 'ko')));
      }
    },
    [role],
  );

  // 계산대를 다시 찾는 중에는 겹쳐 부르지 않는다 (찾기 한 번에 수 초 걸린다)
  const recoveringRef = useRef(false);
  const autoRecover = useCallback(async () => {
    if (recoveringRef.current) return;
    recoveringRef.current = true;
    try {
      await refresh(false);
    } finally {
      recoveringRef.current = false;
    }
  }, [refresh]);

  // 계산대와 연결이 끊긴 동안(계산대가 늦게 켜졌거나 공유기를 바꿔 주소가 바뀜) 5초마다 스스로 다시 찾는다 — [다시 시도]를 누르지 않아도 된다
  const offline = data !== null && !data.connectedToHub;
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(() => void autoRecover(), 5000);
    return () => clearInterval(timer);
  }, [offline, autoRecover]);

  // 앱 업데이트: 계산대에 새 APK 가 있으면 띠를 보이고, 잠긴 주방 태블릿은 2분 넘게 아무도 만지지 않으면 스스로 설치한다
  const updateHubUrl = data?.connectedToHub ? data.hubUrl : null;
  const appUpdate = useAppUpdate(updateHubUrl, () => true);
  // 관리자 웹 · 사장님앱의 [업데이트] 명령
  useEffect(() => {
    if (!updateHubUrl) return;
    setRemoteUpdateHandler(async () => {
      const u = await findUpdate(updateHubUrl);
      if (!u) throw new Error('NO_UPDATE');
      await installUpdate(updateHubUrl, u.latest);
    });
    return () => setRemoteUpdateHandler(null);
  }, [updateHubUrl]);

  // 방송이 몰려도 주문판 읽기는 한 번에 하나만 — 도는 중에 또 오면 끝난 뒤 한 번만 더 읽는다.
  // (방송마다 따로 읽으면 요청이 수백 건 쌓이고, 늦게 온 옛 응답이 새 화면을 덮어 화면이 옛 상태로 남았다)
  const boardTaskRef = useRef<() => Promise<void>>(async () => undefined);
  boardTaskRef.current = async () => {
    try {
      const cards = await kdsApi.fetchBoardOnly();
      setData((prev) => (prev ? { ...prev, cards } : prev));
    } catch {
      // 연결 이상 시 전체 복구 루틴 수행
      void refresh(false);
    }
  };
  const refreshBoardOnly = useMemo(() => createLatestOnlyRunner(() => boardTaskRef.current()), []);

  // 초기 부트스트랩 1회 로드 (역할 탭 전환 시 재요청하지 않고 하트비트 역할만 갱신)
  const initializedRef = useRef(false);
  useEffect(() => {
    window.localStorage.setItem('poscraft_lite_kds_role', role);
    if (!initializedRef.current) {
      initializedRef.current = true;
      void refresh(true);
    } else {
      kdsApi.sendHeartbeat(role);
    }
    const hbTimer = setInterval(() => kdsApi.sendHeartbeat(role), 60_000);
    return () => clearInterval(hbTimer);
  }, [role, refresh]);

  useEffect(() => {
    const unsub = kdsApi.subscribeWs(
      (ev) => {
        if (ev.type === 'table.staff_called') {
          if (role === 'SERVE') {
            const p = ev.payload as { tableLabel?: string; requestKind?: string } | undefined;
            // 직원 호출은 초인종 "띵~똥" (픽업 번호 호출음과 구별된다)
            playStaffCallBell(getSharedAudioContext());
            notify(
              t('staffCall.toast', langRef.current, {
                table: tableDisplayName(p?.tableLabel, langRef.current),
                kind: p?.requestKind ?? t('staffCall.default', langRef.current),
              }),
            );
          }
          return;
        }
        if (KDS_BOARD_EVENTS.has(ev.type)) {
          void refreshBoardOnly();
          return;
        }
        if (ev.type === 'product.sold_out_changed' && ev.payload) {
          const p = ev.payload as { productId?: string; soldOutYn?: boolean; clearAll?: boolean };
          if (p.clearAll) {
            setData((prev) =>
              prev ? { ...prev, products: prev.products.map((it) => ({ ...it, soldOutYn: false })) } : prev,
            );
            return;
          }
          if (p.productId && typeof p.soldOutYn === 'boolean') {
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    products: prev.products.map((it) =>
                      it.productId === p.productId ? { ...it, soldOutYn: Boolean(p.soldOutYn) } : it,
                    ),
                  }
                : prev,
            );
            return;
          }
        }
        if (KDS_CONFIG_EVENTS.has(ev.type) || ev.type === 'device.admin_pin_changed') {
          void refresh(false);
        }
      },
      () => {
        void refreshBoardOnly();
      },
      () => {
        void autoRecover();
      },
    );
    return unsub;
  }, [role, refresh, refreshBoardOnly, autoRecover]);

  // 경과 분 표시가 있는 역할(PREP / MONITOR)에서만 30초마다 시각 갱신 (PICKUP·SERVE는 불필요한 리렌더 생략)
  useEffect(() => {
    if (role !== 'PREP' && role !== 'MONITOR') return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [role]);

  // PICKUP 모니터에서 새로 CALLED/DONE 된 호출번호 음성·차임벨 자동 방송 (수령 완료된 키는 자동 정리하여 메모리 고정)
  useEffect(() => {
    if (role !== 'PICKUP' || !soundEnabled || !data) return;
    const activeKeys = new Set<string>();
    // 같은 주문번호가 여러 스테이션에 걸려 있으면 전부 끝났을 때만 부른다 (한 코너만 끝났다고 부르지 않는다)
    for (const g of groupKdsOrders(data.cards.filter((c) => c.isPickupTarget))) {
      activeKeys.add(`${g.key}-DONE`);
      activeKeys.add(`${g.key}-CALLED`);
      if (g.ready && g.head.callNo) {
        const key = `${g.key}-${g.called ? 'CALLED' : 'DONE'}`;
        if (!announcedCallsRef.current.has(key)) {
          announcedCallsRef.current.add(key);
          playPickupChime();
          void speakCallNumber(g.head.callNo, lang).then((ok) => !ok && setVoiceMissing(true));
        }
      }
    }
    if (announcedCallsRef.current.size > 200) {
      for (const k of announcedCallsRef.current) {
        if (!activeKeys.has(k)) announcedCallsRef.current.delete(k);
      }
    }
  }, [data, role, soundEnabled, lang]);

  const handleTransition = async (card: KdsBoardCardDto, toState: KdsTicketState) => {
    try {
      await kdsApi.transition(card.kdsTicketId, toState, role, card.state);
      await refreshBoardOnly();
    } catch (e) {
      notify((e as Error).message);
      // 다른 화면에서 이미 바뀐 표일 수 있다 — 화면을 지금 상태로 맞춘다
      void refreshBoardOnly();
    }
  };

  const elapsedMinutes = (iso: string) => Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000));

  const activeCards = useMemo(
    () => (data?.cards ?? []).filter((c) => c.state !== 'PICKED'),
    [data],
  );
  const recentPickedCards = useMemo(
    () => (data?.cards ?? []).filter((c) => c.state === 'PICKED'),
    [data],
  );
  // 픽업 대상(포장 · 호출번호)은 주문 단위로 본다: 모든 스테이션 몫이 끝나야 준비 완료, 아니면 준비 중
  const pickupGroups = useMemo(() => groupKdsOrders(activeCards.filter((c) => c.isPickupTarget)), [activeCards]);
  // 픽업 전광판은 손님이 스크롤할 수 없다 — 번호가 많아지면 열을 늘리고 글자를 줄여 한 화면에 모두 담는다
  const pickupReadyCount = pickupGroups.filter((g) => g.ready).length;
  const pickupPreparingCount = pickupGroups.length - pickupReadyCount;
  const pickupReadyGrid =
    pickupReadyCount <= 6
      ? { cols: 'grid-cols-2', item: 'py-8 text-6xl' }
      : pickupReadyCount <= 12
        ? { cols: 'grid-cols-3', item: 'py-6 text-5xl' }
        : { cols: 'grid-cols-4', item: 'py-4 text-4xl' };
  const pickupPreparingGrid =
    pickupPreparingCount <= 15
      ? { cols: 'grid-cols-3', item: 'py-6 text-4xl' }
      : pickupPreparingCount <= 28
        ? { cols: 'grid-cols-4', item: 'py-4 text-3xl' }
        : { cols: 'grid-cols-5', item: 'py-3 text-2xl' };

  /** 주문의 남은 몫 전체를 한 번에 넘긴다 (호출 · 픽업 수령완료는 번호 하나로 하는 일이다) */
  const handleGroupTransition = async (parts: KdsBoardCardDto[], toState: KdsTicketState) => {
    try {
      for (const part of parts) await kdsApi.transition(part.kdsTicketId, toState, role, part.state);
      await refreshBoardOnly();
    } catch (e) {
      notify((e as Error).message);
      void refreshBoardOnly();
    }
  };

  if (!data) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center text-sm font-bold">
        {t('boot.connecting', lang)}
      </div>
    );
  }

  const showUnreachableOverlay = Boolean(data.connectionFailure && !dismissedDisconnect) || showHubModal;

  const isReadOnlyRole = !canTransitionKdsState('RECEIVED', 'COOKING', role);

  const cardBadgeLabel = (c: KdsBoardCardDto) =>
    c.callNo
      ? t('badge.call', lang, { n: c.callNo })
      : c.tableLabel
        ? tableDisplayName(c.tableLabel, lang)
        : t('badge.takeout', lang);

  // 허브에 닿지 못해 이름이 비어 있으면 현재 언어의 "연결 끊김" 이름을 쓴다
  const displayStoreName = data.storeName || t('hdr.storeOffline', lang);

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-950 text-slate-100 select-none">
      {/* 상단 KDS 역할 전환 및 상태 바 */}
      <header className="px-5 py-3 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span {...adminGesture} className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black text-xs">
            KDS
          </span>
          <div>
            <div className="flex items-center gap-2">
              <span {...adminGesture} className="font-extrabold text-sm">
                {displayStoreName}
              </span>
              <button
                type="button"
                onClick={() => {
                  setManualHubInput(data.hubUrl);
                  setShowHubModal(true);
                }}
                className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold transition ${
                  data.connectedToHub
                    ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                    : 'bg-rose-500/25 text-rose-200 border border-rose-500/40'
                }`}
              >
                {data.connectedToHub ? t('hdr.hubOn', lang) : t('hdr.hubOff', lang)}
              </button>
            </div>
          </div>

          <div className="flex gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 ml-2">
            {KDS_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition ${
                  role === r ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                {tr(`kds.role.${r}`, lang)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {role === 'PREP' && (
            <>
              <button
                type="button"
                onClick={() => setShowSoldOutDrawer(!showSoldOutDrawer)}
                className="px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold"
              >
                {t('hdr.soldOut', lang)}
              </button>
              <button
                type="button"
                onClick={() => setShowRecallList(!showRecallList)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold"
              >
                {t('hdr.recall', lang, { n: recentPickedCards.length })}
              </button>
            </>
          )}

          {audioLocked && (role === 'SERVE' || role === 'PICKUP') && (
            <span className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-amber-500 text-slate-950 animate-pulse">
              🔇 {tr('kds.soundLocked', lang)}
            </span>
          )}
          {role === 'PICKUP' && (
            <button
              type="button"
              onClick={() => setSoundEnabled(!soundEnabled)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                soundEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {soundEnabled ? t('hdr.voiceOn', lang) : t('hdr.voiceOff', lang)}
            </button>
          )}
          {role === 'PICKUP' && voiceMissing && (
            <span className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-amber-500 text-slate-950">
              {t('voice.missingShort', lang)}
            </span>
          )}

          <LangSelectBox value={lang} langOrder={data.langOrder} onChange={setLang} theme="dark" />
        </div>
      </header>

      {/* 계산대가 꺼졌을 때(실제 매장 기기): 마지막 주문판을 흐리게 두고 바꿀 수 없다고 알린다 */}
      {!data.connectedToHub && !data.offlineDemo && (
        <div className="px-5 py-2.5 bg-rose-700 text-white text-sm font-extrabold text-center">
          <span>{t('offline.banner', lang)}</span>
        </div>
      )}


      {/* 앱 업데이트 — 계산대에 새 APK 가 있다 (잠긴 매장 태블릿은 아무도 만지지 않을 때 스스로 설치) */}
      {appUpdate.offer && (
        <div className="fixed bottom-4 right-4 z-40 max-w-sm rounded-2xl bg-indigo-600 text-white shadow-2xl p-3 space-y-1.5">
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
          {appUpdate.deviceOwner && !appUpdate.error && <div className="text-[11px] text-indigo-100">{t('upd.autoHint', lang)}</div>}
          {appUpdate.error && (
            <div className="text-[11px] font-bold text-amber-200">
              {appUpdate.error === 'NEED_PERMISSION' ? t('upd.needPermission', lang) : t('upd.failed', lang, { code: appUpdate.error })}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full bg-amber-400 text-slate-950 text-xs font-extrabold shadow-xl">
          {toast}
        </div>
      )}

      {showUnreachableOverlay && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-6">
          <div className="w-full max-w-lg rounded-3xl bg-slate-900 border border-slate-700 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-white">
                {data.connectedToHub ? t('hub.titleKnown', lang) : t('hub.titleFail', lang)}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setShowHubModal(false);
                  setDismissedDisconnect(true);
                }}
                className="text-xs text-slate-400 hover:text-white px-2 py-1"
              >
                {t('hub.close', lang)}
              </button>
            </div>

            {data.pinnedHub && (
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs space-y-1 font-mono text-slate-300">
                <div>{t('hub.row.store', lang)} : {data.pinnedHub.storeName || displayStoreName}</div>
                <div>{t('hub.row.ip', lang)} : {data.pinnedHub.fixedHubUrl}</div>
                <div>{t('hub.row.uid', lang)} : {data.pinnedHub.hubUid || '-'}</div>
                <div>{t('hub.row.mac', lang)} : {data.pinnedHub.macAddresses.join(', ') || '-'}</div>
                <div>{t('hub.row.mdns', lang)} : {data.pinnedHub.mdnsHostname || '-'}</div>
              </div>
            )}

            {data.connectionFailure && (
              <div className="p-3.5 rounded-2xl bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200 space-y-1.5">
                <div className="font-extrabold">{t('hub.diagTitle', lang)}</div>
                {data.connectionFailure.triedStageTexts.map((st, idx) => (
                  <div key={idx} className="text-[11px] text-rose-200/90">
                    • {localizeText(st, lang)}
                  </div>
                ))}
                <div className="pt-1 text-[11px] text-amber-300">
                  {t('hub.checkPower', lang)}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-400">
                {t('hub.manualLabel', lang)}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualHubInput}
                  onChange={(e) => setManualHubInput(e.target.value)}
                  placeholder={t('hub.manualPlaceholder', lang)}
                  className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={reconnecting}
                  onClick={async () => {
                    if (!manualHubInput.trim()) return;
                    setReconnecting(true);
                    try {
                      const next = await kdsApi.manualConnectHub(manualHubInput, role);
                      setData(next);
                      setShowHubModal(false);
                      setDismissedDisconnect(false);
                      notify(t('hub.connectedToast', lang, { url: next.hubUrl }));
                    } catch (e) {
                      notify((e as Error).message);
                    } finally {
                      setReconnecting(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold"
                >
                  {t('hub.connectManual', lang)}
                </button>
              </div>
            </div>

            <div className="flex justify-between pt-2">
              <button
                type="button"
                disabled={reconnecting}
                onClick={async () => {
                  setReconnecting(true);
                  await refresh(false);
                  setReconnecting(false);
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold"
              >
                {reconnecting ? t('hub.retrying', lang) : t('hub.retry', lang)}
              </button>
              {!data.connectedToHub && (
                <button
                  type="button"
                  onClick={() => setDismissedDisconnect(true)}
                  className="px-3 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold"
                >
                  {t('hub.openOffline', lang)}
                </button>
              )}
            </div>
            <p className="text-center text-[11px] text-slate-500">{CREDIT_LINE}</p>
          </div>
        </div>
      )}

      {/* 주방 품절 스위치 드로어 */}
      {showSoldOutDrawer && (
        <div className="bg-slate-900 border-b border-slate-800 px-6 py-4">
          <div className="text-xs font-bold text-slate-400 mb-2">{t('soldout.title', lang)}</div>
          <div className="flex flex-wrap gap-2">
            {data.products.map((p) => (
              <button
                key={p.productId}
                type="button"
                onClick={async () => {
                  const nextVal = !p.soldOutYn;
                  setData((prev) =>
                    prev
                      ? {
                          ...prev,
                          products: prev.products.map((it) =>
                            it.productId === p.productId ? { ...it, soldOutYn: nextVal } : it,
                          ),
                        }
                      : prev,
                  );
                  try {
                    await kdsApi.toggleSoldOut(p.productId, nextVal);
                  } catch (e) {
                    notify((e as Error).message);
                    void refresh(false);
                  }
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                  p.soldOutYn
                    ? 'bg-rose-600 border-rose-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-200'
                }`}
              >
                {pickLocalizedName(p.name, p.nameI18nJson, lang)} {p.soldOutYn ? t('soldout.mark', lang) : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 최근 완료 티켓 되돌리기(Recall) 바 */}
      {showRecallList && recentPickedCards.length > 0 && (
        <div className="bg-slate-900/90 border-b border-slate-800 px-6 py-3 flex items-center gap-2 overflow-x-auto">
          <span className="text-xs font-bold text-amber-300 shrink-0">{t('recall.label', lang)}</span>
          {recentPickedCards.map((c) => (
            <button
              key={c.kdsTicketId}
              type="button"
              onClick={() => void handleTransition(c, 'DONE')}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold shrink-0"
            >
              {t('recall.item', lang, { badge: cardBadgeLabel(c), station: c.stationName })}
            </button>
          ))}
        </div>
      )}

      {/* =====================================================================
          역할 1: PREP (주방 조리 모니터)
         ===================================================================== */}
      {role === 'PREP' && (
        <main className="flex-1 min-h-0 p-5 flex flex-col space-y-4 overflow-hidden">
          <div className="shrink-0 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setStationFilter('ALL')}
              className={`px-4 py-2.5 rounded-xl text-sm font-extrabold ${
                stationFilter === 'ALL' ? 'bg-slate-100 text-slate-950' : 'bg-slate-900 border border-slate-800 text-slate-300'
              }`}
            >
              {t('prep.allStations', lang)}
            </button>
            {data.stations.map((st) => (
              <button
                key={st.stationCode}
                type="button"
                onClick={() => setStationFilter(st.stationCode)}
                className={`px-4 py-2.5 rounded-xl text-sm font-extrabold ${
                  stationFilter === st.stationCode
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                [{st.stationCode}] {st.name} {st.cookYn === false ? '❄️' : '🔥'}{' '}
                {t('prep.stationWarn', lang, { warn: st.warnMin, late: st.lateMin })}
              </button>
            ))}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 content-start">
            {activeCards
              .filter((c) => (c.state === 'RECEIVED' || c.state === 'COOKING') && (stationFilter === 'ALL' || c.stationCode === stationFilter))
              .map((card) => {
                const mins = elapsedMinutes(card.createdAt);
                const isLate = mins >= card.lateMin;
                const isWarn = !isLate && mins >= card.warnMin;
                return (
                  <div
                    key={card.kdsTicketId}
                    className={`rounded-2xl border-2 p-4 flex flex-col justify-between bg-slate-900 ${
                      isLate
                        ? 'border-rose-500 shadow-lg shadow-rose-950/50'
                        : isWarn
                          ? 'border-amber-400'
                          : 'border-slate-700'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
                        <div>
                          <span className="text-xl font-black">{cardBadgeLabel(card)}</span>
                          <span className="ml-2 text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                            {card.stationName} · R{card.roundNo}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 whitespace-nowrap text-sm font-extrabold px-2.5 py-0.5 rounded-full ${
                            isLate
                              ? 'bg-rose-600 text-white'
                              : isWarn
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-slate-800 text-emerald-300'
                          }`}
                        >
                          {t('prep.elapsed', lang, { n: mins })}
                        </span>
                      </div>

                      <div className="py-3 space-y-2">
                        {card.items.map((it) => (
                          <div key={it.lineId} className="text-lg">
                            <div className="font-extrabold flex justify-between gap-2">
                              <span>
                                {it.productName}
                                {it.kitchenName && it.kitchenName !== it.productName && (
                                  <span className="ml-1.5 text-xs font-mono text-slate-400">({it.kitchenName})</span>
                                )}
                                {it.takeout && (
                                  <span className="ml-1.5 px-2 py-0.5 rounded-md bg-amber-500 text-slate-950 text-xs font-black">{t('item.takeout', lang)}</span>
                                )}
                              </span>
                              <span className="text-xl text-emerald-400 shrink-0">× {it.qty}</span>
                            </div>
                            {it.optionsSummary && <div className="text-sm text-slate-400">+ {it.optionsSummary}</div>}
                            {it.memo && <div className="text-sm text-amber-300 font-semibold">📝 {it.memo}</div>}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-3 border-t border-slate-800">
                      {card.state === 'RECEIVED' ? (
                        <button
                          type="button"
                          onClick={() => void handleTransition(card, 'COOKING')}
                          className="col-span-2 py-4 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-extrabold text-base"
                        >
                          {t('prep.start', lang)}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleTransition(card, 'RECEIVED')}
                            className="py-4 rounded-xl bg-slate-800 text-slate-300 font-bold text-base"
                          >
                            {t('prep.back', lang)}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTransition(card, 'DONE')}
                            className="py-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-base"
                          >
                            {t('prep.done', lang)}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </main>
      )}

      {/* =====================================================================
          역할 2: SERVE (서빙 모니터 — 기존 방식 그대로, EXPO 제외)
          좌측: 테이블 서빙 대기 / 우측: 포장·선불 호출번호 픽업 대기
         ===================================================================== */}
      {role === 'SERVE' && (
        <main className="flex-1 min-h-0 grid grid-cols-2 gap-6 p-6 overflow-y-auto">
          {/* 좌측: 홀 테이블 서빙 */}
          <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
            <h2 className="text-base font-extrabold text-emerald-400">
              {t('serve.hallTitle', lang, {
                n: activeCards.filter((c) => !c.isPickupTarget && c.state === 'DONE').length,
              })}
            </h2>
            <div className="space-y-3">
              {activeCards
                .filter((c) => !c.isPickupTarget && c.state === 'DONE')
                .map((card) => (
                  <div key={card.kdsTicketId} className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/40 flex items-center justify-between">
                    <div>
                      <div className="text-lg font-black">{cardBadgeLabel(card)}</div>
                      <div className="text-xs text-slate-400 mb-1">{t('serve.stationDone', lang, { station: card.stationName })}</div>
                      {card.items.map((it) => (
                        <div key={it.lineId} className="text-sm font-semibold">
                          • {it.productName} × {it.qty}
                          {it.takeout && <span className="ml-1.5 px-1.5 rounded bg-amber-500 text-slate-950 text-xs font-black">{t('item.takeout', lang)}</span>}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleTransition(card, 'PICKED')}
                      className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
                    >
                      {t('serve.tableServed', lang)}
                    </button>
                  </div>
                ))}
            </div>
          </section>

          {/* 우측: 포장·호출번호 픽업 호출 및 인계 */}
          <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
            <h2 className="text-base font-extrabold text-amber-300">
              {t('serve.pickupTitle', lang, {
                n: pickupGroups.filter((g) => g.active.some((p) => p.state === 'DONE' || p.state === 'CALLED')).length,
              })}
            </h2>
            <div className="space-y-3">
              {pickupGroups
                .filter((g) => g.active.some((p) => p.state === 'DONE' || p.state === 'CALLED'))
                .map((g) => (
                  <div
                    key={g.key}
                    className={`p-4 rounded-2xl bg-slate-950 border flex items-center justify-between gap-3 ${g.ready ? 'border-amber-500/40' : 'border-slate-700'}`}
                  >
                    <div className="min-w-0">
                      <div className="text-xl font-black text-amber-300">{cardBadgeLabel(g.head)}</div>
                      {g.active.flatMap((part) =>
                        part.items.map((it) => (
                          <div key={it.lineId} className={`text-sm ${part.state === 'DONE' || part.state === 'CALLED' ? '' : 'text-slate-500'}`}>
                            • {it.productName} × {it.qty}
                          </div>
                        )),
                      )}
                    </div>
                    {g.ready ? (
                      <div className="flex gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleGroupTransition(g.active, 'CALLED')}
                          className="px-4 py-3 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-extrabold text-xs"
                        >
                          {t('serve.recall', lang)}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleGroupTransition(g.active, 'PICKED')}
                          className="px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs"
                        >
                          {t('serve.pickedUp', lang)}
                        </button>
                      </div>
                    ) : (
                      // 일부 스테이션만 끝났다 — 번호 하나로 손님을 부르므로 전부 끝날 때까지 호출·수령 버튼을 내지 않는다
                      <div className="shrink-0 max-w-[45%] px-3 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 text-right">
                        ⏳{' '}
                        {tr('kds.pickup.waiting', lang, {
                          stations: [...new Set(g.active.filter((p) => p.state === 'RECEIVED' || p.state === 'COOKING').map((p) => p.stationName))].join(', '),
                        })}
                      </div>
                    )}
                  </div>
                ))}
            </div>
          </section>
        </main>
      )}

      {/* =====================================================================
          역할 3: PICKUP (픽업 모니터 — 손님용 대형 DID 2열 전광판)
         ===================================================================== */}
      {role === 'PICKUP' && (
        <main className="flex-1 min-h-0 grid grid-cols-2 gap-8 p-8 bg-slate-950 overflow-hidden">
          <section className="min-h-0 overflow-hidden rounded-3xl bg-slate-900 border border-slate-800 p-8">
            <h2 className="text-2xl font-black text-slate-300 mb-6">{t('pickup.preparing', lang)}</h2>
            <div className={`grid gap-4 ${pickupPreparingGrid.cols}`}>
              {pickupGroups
                .filter((g) => !g.ready)
                .map((g) => (
                  <div
                    key={g.key}
                    className={`rounded-2xl bg-slate-800 text-center font-black text-slate-200 ${pickupPreparingGrid.item}`}
                  >
                    {g.head.callNo ?? t('badge.takeout', lang)}
                  </div>
                ))}
            </div>
          </section>

          <section className="min-h-0 overflow-hidden rounded-3xl bg-emerald-950/40 border-2 border-emerald-500 p-8">
            <h2 className="text-2xl font-black text-emerald-400 mb-6">{t('pickup.ready', lang)}</h2>
            <div className={`grid gap-5 ${pickupReadyGrid.cols}`}>
              {pickupGroups
                .filter((g) => g.ready)
                .map((g) => (
                  <div
                    key={g.key}
                    className={`rounded-3xl bg-emerald-500 text-slate-950 text-center font-black shadow-2xl ${pickupReadyGrid.item}`}
                  >
                    {g.head.callNo ?? t('badge.takeout', lang)}
                  </div>
                ))}
            </div>
          </section>
        </main>
      )}

      {/* =====================================================================
          역할 4: MONITOR (전체 모니터 — 관리자용 완전 읽기 전용 현황판)
         ===================================================================== */}
      {role === 'MONITOR' && (
        <main className="flex-1 min-h-0 p-6 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between rounded-2xl bg-indigo-950/40 border border-indigo-500/30 px-5 py-3">
            <span className="text-xs font-extrabold text-indigo-200">
              {t('monitor.title', lang)} ({isReadOnlyRole ? t('monitor.readonly', lang) : ''})
            </span>
            <div className="flex gap-4 text-xs font-bold">
              <span>{t('monitor.stat.received', lang, { n: activeCards.filter((c) => c.state === 'RECEIVED').length })}</span>
              <span className="text-indigo-300">
                {t('monitor.stat.cooking', lang, { n: activeCards.filter((c) => c.state === 'COOKING').length })}
              </span>
              <span className="text-emerald-300">
                {t('monitor.stat.serving', lang, {
                  n: activeCards.filter((c) => c.state === 'DONE' || c.state === 'CALLED').length,
                })}
              </span>
              <span className="text-rose-400">
                {t('monitor.stat.late', lang, {
                  n: activeCards.filter((c) => elapsedMinutes(c.createdAt) >= c.lateMin).length,
                })}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-5">
            {(
              [
                [t('monitor.col.received', lang), ['RECEIVED']],
                [t('monitor.col.cooking', lang), ['COOKING']],
                [t('monitor.col.done', lang), ['DONE', 'CALLED']],
              ] as const
            ).map(([colTitle, states]) => (
              <div key={states.join('/')} className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3">
                <h3 className="text-sm font-extrabold text-slate-300">{colTitle}</h3>
                {activeCards
                  .filter((c) => (states as readonly string[]).includes(c.state))
                  .map((card) => (
                    <div key={card.kdsTicketId} className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1">
                      <div className="flex justify-between font-bold">
                        <span>
                          {cardBadgeLabel(card)} · {card.stationName}
                        </span>
                        <span className="text-slate-400">{t('monitor.minutes', lang, { n: elapsedMinutes(card.createdAt) })}</span>
                      </div>
                      {card.items.map((it) => (
                        <div key={it.lineId} className="text-slate-300">
                          • {it.productName} × {it.qty}
                          {it.takeout ? ` · ${t('item.takeout', lang)}` : ''}
                        </div>
                      ))}
                    </div>
                  ))}
              </div>
            ))}
          </div>
        </main>
      )}

      <BrightnessCover brightness={brightness} />

      {/* 관리자 화면 — KDS 배지 · 매장 이름을 5번 누르거나 3초 누른 뒤 태블릿 관리자 PIN 을 통과해야 열린다 */}
      {adminStage === 'pin' && <AdminPinGate lang={lang} onOk={() => setAdminStage('open')} onCancel={() => setAdminStage('closed')} />}
      {adminStage === 'open' && (
        <AdminScreen
          lang={lang}
          storeName={displayStoreName}
          hubUrl={data.hubUrl}
          connectedToHub={data.connectedToHub}
          role={role}
          brightness={brightness}
          onBrightness={(v) => setBrightness(saveBrightness(v))}
          onOpenConnection={() => {
            setAdminStage('closed');
            setManualHubInput(data.hubUrl);
            setShowHubModal(true);
          }}
          notify={notify}
          onClose={() => setAdminStage('closed')}
        />
      )}
    </div>
  );
}

// 관리자 웹 "태블릿 설치"가 정한 KDS 역할 · 계산대 주소를 먼저 저장하고 화면을 그린다
void takeLaunchSetup()
  .then((setup) => {
    if (setup.kdsRole && (KDS_ROLES as readonly string[]).includes(setup.kdsRole)) window.localStorage.setItem('poscraft_lite_kds_role', setup.kdsRole);
    if (setup.hub && /^https?:\/\/[\w.:-]+$/.test(setup.hub)) window.localStorage.setItem('poscraft_lite_kds_hub_url', setup.hub);
  })
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <KdsApp />
      </StrictMode>,
    );
  });
