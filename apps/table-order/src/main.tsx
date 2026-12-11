import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminPinGate, AdminScreen, BrightnessCover, useAdminGesture } from './AdminMode';
import { loadBrightness, saveBrightness } from './brightness';
import { syncDevicePinInfo } from './device-pin';
import { effectiveOrientation, loadOrientationOverride, saveOrientationOverride, type OrientationOverride } from './orientation';
import { findUpdate, installUpdate, useAppUpdate } from './app-update';
import { setRemoteUpdateHandler } from './kiosk-remote';
import { closeOnBackdrop } from './backdrop';
import { applyScreenOrientation, takeLaunchSetup } from './native-hub';
import { createRoot } from 'react-dom/client';
import {
  CREDIT_LINE,
  KrStorePaymentOptionsSchema,
  calculateBill,
  coreLabel,
  evaluateTablePaymentModules,
  getLanguageOrderForCountry,
  pickLocalizedName,
  resolveProductLabel,
  splitDutchShares,
  tableDisplayName,
  tr,
  type ProductTaxCategory,
  type UiLang,
  localizeText,
} from '@poscraft-lite/core';
import {
  resolveTableMediaUrl,
  getStoreBaseLang,
  setApiUiLang,
  tableOrderApi,
  type TableOptionItemDto,
  type TableOrderBootstrapDto,
  type TableOrderHistoryDto,
  type TableProductDto,
} from './api';
import { LangSelectBox } from './LangSelectBox';
import { localizeMemoPreset, t } from './i18n';
import './styles.css';

interface CartLine {
  id: string;
  productId: string;
  productName: string;
  unitPrice: number;
  optionExtraPrice: number;
  optionsSummary: string;
  /** 서버로 보내는 옵션 요약 (매장 기본 언어 · 주방/계산대용) */
  optionsSummaryBase: string;
  /** 고른 옵션 (화면 언어를 바꾸면 이름을 그 언어로 다시 그리기 위해 보관 · 서버로는 보내지 않는다) */
  optionPicks: { groupId: string; itemId: string }[];
  qty: number;
  taxCategory: string;
  memo: string;
  /** 포장해 가는 품목 (손님이 장바구니에서 고른다) */
  takeout?: boolean;
}

function resolveInitialTableId(): string {
  const q = new URLSearchParams(window.location.search).get('table');
  if (q) return q;
  return window.localStorage.getItem('poscraft_lite_table_id') ?? 'T01';
}

function TableOrderApp() {
  const [tableId, setTableId] = useState<string>(resolveInitialTableId);
  const [boot, setBoot] = useState<TableOrderBootstrapDto | null>(null);
  const [lang, setLang] = useState<UiLang>('ko');
  const langRef = useRef<UiLang>(lang);
  langRef.current = lang;
  const [selectedCatId, setSelectedCatId] = useState<string>('ALL');
  const [cart, setCart] = useState<CartLine[]>([]);

  // 화면 회전 자동 감지 및 미리보기 전환
  const [windowPortrait, setWindowPortrait] = useState<boolean>(() => window.innerHeight > window.innerWidth);
  const [previewPortraitOverride, setPreviewPortraitOverride] = useState<boolean | null>(null);

  // 대기화면 광고(Idle Screensaver) & 상단 메뉴 홍보 배너 캐러셀 상태
  // (터치 시마다 전체 상품 카드가 리렌더링되지 않도록 마지막 터치 시각은 useRef로 관리)
  const [isIdleScreen, setIsIdleScreen] = useState(false);
  const [idleSlideIdx, setIdleSlideIdx] = useState(0);
  // 동영상 장은 끝까지 틀고 넘긴다. 못 튼 동영상(파일 없음 · 형식 미지원)은 사진처럼 시간으로 넘긴다
  const [brokenIdleVideoId, setBrokenIdleVideoId] = useState<string | null>(null);
  const [bannerIdx, setBannerIdx] = useState(0);
  const lastTouchMsRef = useRef<number>(Date.now());
  const [noticeAccepted, setNoticeAccepted] = useState(false);
  const [showBeforeOrderModal, setShowBeforeOrderModal] = useState(false);
  const [showCartDrawer, setShowCartDrawer] = useState(false);
  const [showTablePayModal, setShowTablePayModal] = useState(false);

  // 상품 상세 · 다중 사진 · 옵션 모달 상태
  const [optProduct, setOptProduct] = useState<TableProductDto | null>(null);
  const [optPhotoIdx, setOptPhotoIdx] = useState(0);
  const [optSelections, setOptSelections] = useState<Record<string, string[]>>({});
  const [optQty, setOptQty] = useState(1);
  const [optMemo, setOptMemo] = useState('');

  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historyData, setHistoryData] = useState<TableOrderHistoryDto | null>(null);
  const [dutchPeople, setDutchPeople] = useState(2);
  const [showCallModal, setShowCallModal] = useState(false);
  // 직원 호출을 보내는 중에는 다시 보내지 않는다 (두 번 누르면 계산대에 호출이 두 번 갔다 — 원본 POS 5d781ff6)
  const callSendingRef = useRef(false);
  const [callSending, setCallSending] = useState(false);
  // 관리자 화면: 테이블 칩을 5번 누르거나 3초 누르면 PIN 창 → 통과하면 관리자 화면 (한 번 눌러서는 아무 일도 없다)
  const [adminStage, setAdminStage] = useState<'closed' | 'pin' | 'open'>('closed');
  const adminGesture = useAdminGesture(() => setAdminStage((cur) => (cur === 'closed' ? 'pin' : cur)));
  // 이 태블릿에서 고른 화면 방향 (관리자 화면) — 매장 설정보다 우선한다
  const [orientationOverride, setOrientationOverride] = useState<OrientationOverride | null>(loadOrientationOverride);
  // 화면 밝기 (관리자 화면, 이 태블릿만)
  const [brightness, setBrightness] = useState(loadBrightness);
  const [showHubModal, setShowHubModal] = useState(false);
  const [dismissedDisconnect, setDismissedDisconnect] = useState(false);
  const [manualHubInput, setManualHubInput] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((c) => (c === msg ? null : c)), 3500);
  };

  useEffect(() => {
    setApiUiLang(lang);
  }, [lang]);

  // 화면 방향: 관리자 웹의 방향 설정이 모든 태블릿에 적용되고, 이 태블릿의 관리자 화면에서 고른 값이 있으면 그것이 우선한다.
  // 고른 뒤에 관리자 웹에서 방향 설정을 다른 값으로 바꿔 적용하면 다시 매장 설정을 따른다 (orientation.ts)
  const storeOrientation = boot?.tableOrderConfig.orientationMode;
  const orientation = storeOrientation ? effectiveOrientation(storeOrientation, orientationOverride) : null;
  const orientationMode = orientation?.mode;
  const overrideEnded = orientation !== null && orientationOverride !== null && orientation.override === null;
  useEffect(() => {
    if (orientationMode) applyScreenOrientation(orientationMode);
  }, [orientationMode]);
  useEffect(() => {
    if (!overrideEnded) return;
    saveOrientationOverride(null);
    setOrientationOverride(null);
  }, [overrideEnded]);

  useEffect(() => {
    const onResize = () => setWindowPortrait(window.innerHeight > window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const currentTableLabel = useMemo(
    () => boot?.tables.find((t) => t.tableId === tableId)?.label ?? tableId,
    [boot, tableId],
  );
  // 테이블은 번호만 갖는다 — 화면에는 손님이 고른 언어로 "[테이블] [번호]"
  const currentTableName = tableDisplayName(currentTableLabel, lang);

  const refresh = useCallback(
    async (resetLang = false) => {
      const data = await tableOrderApi.loadBootstrap(tableId, tableId);
      setBoot(data);
      if (data.connectedToHub) void syncDevicePinInfo(data.hubUrl);
      // 끊긴 동안 오는 견본 테이블(1·2번)로 이 태블릿의 테이블 지정을 바꾸지 않는다 — 계산대에 붙었을 때만 맞춘다
      if (data.connectedToHub && data.tables.length > 0 && !data.tables.some((t) => t.tableId === tableId)) {
        setTableId(data.tables[0]!.tableId);
      }
      if (data.recoveredFromNewIp) {
        notify(t('app.reconnectNotice', langRef.current, { url: data.hubUrl }));
      }
      if (resetLang) {
        setLang(data.langOrder[0] ?? 'ko');
      } else {
        setLang((prev) => (data.langOrder.includes(prev) ? prev : (data.langOrder[0] ?? 'ko')));
      }
    },
    [tableId],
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

  useEffect(() => {
    window.localStorage.setItem('poscraft_lite_table_id', tableId);
    void refresh(true);
    const unsub = tableOrderApi.subscribeWs(
      () => {
        void refresh(false);
      },
      () => {
        void autoRecover();
      },
    );
    return unsub;
  }, [tableId, refresh, autoRecover]);

  // 기기 상태 하트비트 60초마다 (관리자 웹 기기 목록 · 원격 잠금 상태)
  useEffect(() => {
    const timer = setInterval(() => tableOrderApi.sendHeartbeat(), 60_000);
    return () => clearInterval(timer);
  }, []);

  // 계산대와 연결이 끊긴 동안(계산대가 늦게 켜졌거나 공유기를 바꿔 주소가 바뀜) 5초마다 스스로 다시 찾는다
  const offline = boot !== null && !boot.connectedToHub;
  // 앱 업데이트: 손님이 쓰지 않을 때(장바구니 비었음 · 2분 넘게 아무도 만지지 않음)만 잠긴 테이블 태블릿이 스스로 설치한다
  const updateHubUrl = boot?.connectedToHub ? boot.hubUrl : null;
  const appUpdate = useAppUpdate(updateHubUrl, () => cart.length === 0 && !optProduct);
  useEffect(() => {
    if (!updateHubUrl) return;
    setRemoteUpdateHandler(async () => {
      const u = await findUpdate(updateHubUrl);
      if (!u) throw new Error('NO_UPDATE');
      await installUpdate(updateHubUrl, u.latest);
    });
    return () => setRemoteUpdateHandler(null);
  }, [updateHubUrl]);
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(() => void autoRecover(), 5000);
    return () => clearInterval(timer);
  }, [offline, autoRecover]);

  useEffect(() => {
    if (!boot?.adsConfig.toIdleEnabled || boot.adsConfig.toIdleSlides.length === 0) return;
    const timeoutMs = Math.max(15, boot.adsConfig.toIdleTimeoutSec || 60) * 1000;
    const checker = setInterval(() => {
      if (!isIdleScreen && cart.length === 0 && !optProduct && Date.now() - lastTouchMsRef.current >= timeoutMs) {
        setIsIdleScreen(true);
      }
    }, 3000);
    return () => clearInterval(checker);
  }, [boot, isIdleScreen, cart.length, optProduct]);

  const idleSlidesNow = boot?.adsConfig.toIdleSlides ?? [];
  const idleSlideNow = idleSlidesNow.length > 0 ? idleSlidesNow[idleSlideIdx % idleSlidesNow.length] : undefined;
  const idleVideoPlaying = Boolean(idleSlideNow?.type === 'video' && idleSlideNow.videoUrl && brokenIdleVideoId !== idleSlideNow.id);
  useEffect(() => {
    if (!isIdleScreen || !boot) return;
    const slides = boot.adsConfig.toIdleSlides;
    if (slides.length <= 1 || idleVideoPlaying) return;
    const iv = setInterval(() => {
      setIdleSlideIdx((i) => (i + 1) % slides.length);
    }, Math.max(3, boot.adsConfig.toIdleIntervalSec || 6) * 1000);
    return () => clearInterval(iv);
  }, [isIdleScreen, boot, idleVideoPlaying]);

  useEffect(() => {
    if (!boot?.adsConfig.menuBannerEnabled || boot.adsConfig.menuBanners.length <= 1) return;
    const iv = setInterval(() => {
      setBannerIdx((i) => (i + 1) % boot.adsConfig.menuBanners.length);
    }, Math.max(4, boot.adsConfig.menuBannerIntervalSec || 8) * 1000);
    return () => clearInterval(iv);
  }, [boot]);

  const cartBill = useMemo(() => {
    if (!boot) return null;
    let krVatRoundingMode: 'FLOOR' | 'ROUND_HALF_UP' = 'FLOOR';
    try {
      const raw = JSON.parse(boot.paymentConfigJson || '{}') as { krOpts?: unknown };
      krVatRoundingMode = KrStorePaymentOptionsSchema.parse(raw.krOpts ?? {}).vatRoundingMode;
    } catch {
      krVatRoundingMode = 'FLOOR';
    }
    return calculateBill(
      cart.map((c) => ({
        lineId: c.id,
        unitPrice: c.unitPrice,
        optionExtraPrice: c.optionExtraPrice,
        qty: c.qty,
        taxCategory: c.taxCategory as ProductTaxCategory,
        takeout: Boolean(c.takeout),
      })),
      boot.activeTaxPreset,
      { serviceType: 'DINE_IN', krVatRoundingMode, takeoutServiceCharge: boot.takeoutServiceCharge },
    );
  }, [boot, cart]);

  // 장바구니 줄 이름·옵션을 지금 화면 언어로 다시 그리기 위한 찾아보기 표 (상품 id · 그룹id:옵션id)
  const cartLookup = useMemo(() => {
    const products = new Map<string, TableProductDto>();
    const optionItems = new Map<string, TableOptionItemDto>();
    for (const p of boot?.products ?? []) products.set(p.productId, p);
    for (const g of boot?.optionGroups ?? []) {
      try {
        for (const it of JSON.parse(g.itemsJson || '[]') as TableOptionItemDto[]) {
          optionItems.set(`${g.groupId}:${it.itemId}`, it);
        }
      } catch {
        // ignore
      }
    }
    return { products, optionItems };
  }, [boot]);

  const cartLineName = (c: CartLine): string => {
    const p = cartLookup.products.get(c.productId);
    return p ? pickLocalizedName(p.name, p.nameI18nJson, lang) : c.productName;
  };

  const cartLineOptions = (c: CartLine): string => {
    const names: string[] = [];
    for (const pick of c.optionPicks) {
      const it = cartLookup.optionItems.get(`${pick.groupId}:${pick.itemId}`);
      if (!it) return c.optionsSummary; // 메뉴가 바뀌어 옵션을 못 찾으면 담을 때 문구 그대로
      names.push(pickLocalizedName(it.name, it.nameI18n, lang));
    }
    return names.join(', ');
  };

  const optPhotos: { url: string; credit: string }[] = useMemo(() => {
    if (!optProduct) return [];
    try {
      const arr = JSON.parse(optProduct.imagesJson || '[]') as { url: string; show?: boolean; credit?: string }[];
      const shown = arr.filter((x) => x.show !== false);
      if (shown.length > 0) return shown.map((x) => ({ url: x.url, credit: x.credit ?? '' }));
    } catch {
      // ignore
    }
    return optProduct.imageUrl ? [{ url: optProduct.imageUrl, credit: '' }] : [];
  }, [optProduct]);

  const enabledTablePayments = useMemo(() => {
    if (!boot) return [];
    const caps = evaluateTablePaymentModules(boot.country, boot.paymentConfigJson);
    const cfg = boot.tableOrderConfig;
    const list: { method: 'QRIS' | 'QR' | 'CARD'; label: string; sub: string }[] = [];
    if (cfg.allowTablePayQris && caps.qris.ready) {
      list.push({ method: 'QRIS', label: t('pay.qris', lang), sub: coreLabel(caps.qris.moduleLabel, lang) });
    }
    if (cfg.allowTablePayQr && caps.qr.ready) {
      list.push({ method: 'QR', label: t('pay.qr', lang), sub: coreLabel(caps.qr.moduleLabel, lang) });
    }
    if (cfg.allowTablePayCard && caps.card.ready) {
      list.push({ method: 'CARD', label: t('pay.card', lang), sub: coreLabel(caps.card.moduleLabel, lang) });
    }
    return list;
  }, [boot, lang]);

  if (!boot) {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-200 flex items-center justify-center text-sm font-bold">
        {t('app.connecting', lang)}
      </div>
    );
  }

  const toCfg = boot.tableOrderConfig;
  // 매장 태블릿(APK)에서는 손님 화면이라 배치 미리보기 도구를 숨긴다 (브라우저로 열어 배치를 볼 때만 보인다)
  const showLayoutTools = !(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
  const layoutOrientation = orientationMode ?? toCfg.orientationMode;
  const isPortrait = layoutOrientation === 'PORTRAIT' ? true : layoutOrientation === 'LANDSCAPE' ? false : (previewPortraitOverride ?? windowPortrait);

  const activeLayoutCode = isPortrait ? toCfg.layoutPortrait : toCfg.layoutLandscape;
  const totalCartQty = cart.reduce((a, c) => a + c.qty, 0);

  const openProduct = (p: TableProductDto) => {
    lastTouchMsRef.current = Date.now();
    if (p.soldOutYn) {
      notify(tr('pos.soldOut', lang));
      return;
    }
    let gIds: string[] = [];
    try {
      gIds = JSON.parse(p.optionGroupIdsJson || '[]') as string[];
    } catch {
      gIds = [];
    }
    const groups = boot.optionGroups.filter((g) => gIds.includes(g.groupId));
    const initSel: Record<string, string[]> = {};
    for (const g of groups) {
      try {
        const items = (JSON.parse(g.itemsJson || '[]') as TableOptionItemDto[]).filter((x) => !x.soldOutYn);
        initSel[g.groupId] = g.requiredYn && items[0] ? [items[0].itemId] : [];
      } catch {
        initSel[g.groupId] = [];
      }
    }
    setOptSelections(initSel);
    setOptPhotoIdx(0);
    setOptQty(1);
    setOptMemo('');
    setOptProduct(p);
  };

  const confirmOptionAdd = () => {
    if (!optProduct) return;
    let gIds: string[] = [];
    try {
      gIds = JSON.parse(optProduct.optionGroupIdsJson || '[]') as string[];
    } catch {
      gIds = [];
    }
    const groups = boot.optionGroups.filter((g) => gIds.includes(g.groupId));
    let extra = 0;
    const summaryParts: string[] = [];
    const summaryPartsBase: string[] = [];
    const picks: { groupId: string; itemId: string }[] = [];
    for (const g of groups) {
      const chosen = optSelections[g.groupId] ?? [];
      const minReq = g.minSelect ?? (g.requiredYn ? 1 : 0);
      if (chosen.length < minReq) {
        notify(t('opt.requiredPick', lang, { name: pickLocalizedName(g.name, g.nameI18nJson, lang) }));
        return;
      }
      const items = (JSON.parse(g.itemsJson || '[]') as TableOptionItemDto[]) ?? [];
      for (const it of items) {
        if (chosen.includes(it.itemId)) {
          extra += it.extraPrice;
          summaryParts.push(pickLocalizedName(it.name, it.nameI18n, lang));
          summaryPartsBase.push(it.name);
          picks.push({ groupId: g.groupId, itemId: it.itemId });
        }
      }
    }

    setCart((prev) => [
      ...prev,
      {
        id: `C-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        productId: optProduct.productId,
        productName: pickLocalizedName(optProduct.name, optProduct.nameI18nJson, lang),
        unitPrice: optProduct.price,
        optionExtraPrice: extra,
        optionsSummary: summaryParts.join(', '),
        optionsSummaryBase: summaryPartsBase.join(', '),
        optionPicks: picks,
        qty: optQty,
        taxCategory: optProduct.taxCategory,
        memo: optMemo.trim(),
      },
    ]);
    setOptProduct(null);
  };

  // 서버(주방·계산대)로 나가는 줄은 옵션 요약을 매장 기본 언어로 보낸다
  const toServerLines = () => cart.map((c) => ({ ...c, optionsSummary: c.optionsSummaryBase }));

  const executeOrderPostpaid = async () => {
    if (cart.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await tableOrderApi.submitGuestOrder(tableId, toServerLines());
      setCart([]);
      setShowCartDrawer(false);
      setShowTablePayModal(false);
      setShowBeforeOrderModal(false);
      notify(t('order.postpaidDone', lang));
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const executeOrderPrepaid = async (method: 'QRIS' | 'QR' | 'CARD') => {
    if (cart.length === 0 || !cartBill || submitting) return;
    setSubmitting(true);
    try {
      await tableOrderApi.payAndSubmitGuestOrder(tableId, toServerLines(), cartBill.total, method);
      setCart([]);
      setShowCartDrawer(false);
      setShowTablePayModal(false);
      setShowBeforeOrderModal(false);
      notify(t('order.prepaidDone', lang, { method }));
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const proceedAfterNotice = () => {
    if (enabledTablePayments.length > 0) {
      setShowTablePayModal(true);
      return;
    }
    void executeOrderPostpaid();
  };

  const handlePlaceOrder = () => {
    if (cart.length === 0 || submitting) return;
    if (toCfg.acceptingOrders === false) {
      notify(t('order.paused', lang));
      return;
    }
    if (toCfg.beforeOrderNoticeYn && !noticeAccepted) {
      setShowBeforeOrderModal(true);
      return;
    }
    proceedAfterNotice();
  };

  const handleOpenHistory = async () => {
    const h = await tableOrderApi.getTableHistory(tableId, boot.activeTaxPreset);
    setHistoryData(h);
    setShowHistoryModal(true);
  };

  const tableChannelProducts = boot.products.filter((p) => {
    if (!p.channelVisibilityJson) return true;
    try {
      const chs = JSON.parse(p.channelVisibilityJson) as string[];
      return chs.length === 0 || chs.includes('TABLE_ORDER');
    } catch {
      return true;
    }
  });

  const visibleCategories = boot.categories.filter((c) =>
    tableChannelProducts.some((p) => p.categoryId === c.categoryId),
  );
  const visibleProducts = tableChannelProducts.filter(
    (p) => selectedCatId === 'ALL' || p.categoryId === selectedCatId,
  );

  const activeIdleSlide =
    boot.adsConfig.toIdleSlides.length > 0
      ? boot.adsConfig.toIdleSlides[idleSlideIdx % boot.adsConfig.toIdleSlides.length]
      : null;

  const activeBanner =
    boot.adsConfig.menuBannerEnabled && boot.adsConfig.menuBanners.length > 0
      ? boot.adsConfig.menuBanners[bannerIdx % boot.adsConfig.menuBanners.length]
      : null;

  const isBigPhotoLayout = activeLayoutCode === 'L3' || activeLayoutCode === 'P2';
  const gridColsClass =
    activeLayoutCode === 'L1'
      ? 'grid-cols-4'
      : activeLayoutCode === 'L3'
        ? 'grid-cols-3'
        : activeLayoutCode === 'P1'
          ? 'grid-cols-3'
          : 'grid-cols-2';

  const bannerBlock = activeBanner && (
    <div
      onClick={() => {
        const targetId = activeBanner.linkedProductIds[0];
        const found = tableChannelProducts.find((p) => p.productId === targetId);
        if (found) openProduct(found);
      }}
      style={{ backgroundColor: activeBanner.bg || '#9f1239' }}
      className="relative rounded-3xl overflow-hidden p-5 cursor-pointer flex items-center justify-between min-h-26 shadow-lg border border-white/10"
    >
      {activeBanner.imageUrl && (
        <img
          src={resolveTableMediaUrl(activeBanner.imageUrl) ?? ''}
          alt=""
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
      )}
      <div className="relative z-10 space-y-1 max-w-lg pr-3">
        <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-400 text-stone-950 text-[10px] font-black">
          {activeBanner.kind === 'PAIRING' ? t('banner.pairing', lang) : t('banner.season', lang)}
        </span>
        <div className="text-base font-black text-white drop-shadow leading-snug">
          {activeBanner.titleI18n[lang] || activeBanner.titleI18n.ko || activeBanner.titleI18n.id || t('banner.fallbackTitle', lang)}
        </div>
        <div className="text-xs text-amber-200 font-semibold">
          {activeBanner.subtitleI18n[lang] || activeBanner.subtitleI18n.ko || ''}
        </div>
      </div>
      <span className="relative z-10 px-3.5 py-2 rounded-2xl bg-white/95 text-stone-950 text-xs font-black shrink-0 shadow">
        {t('banner.view', lang)}
      </span>
    </div>
  );

  const productGridBlock = (
    <div className={`grid ${gridColsClass} gap-3.5 content-start`}>
      {visibleProducts.map((p) => {
        const imgUrl = resolveTableMediaUrl(p.imageUrl);
        let labels: string[] = [];
        try {
          labels = p.labelsJson ? (JSON.parse(p.labelsJson) as string[]) : [];
        } catch {
          labels = [];
        }
        return (
          <button
            key={p.productId}
            type="button"
            onClick={() => openProduct(p)}
            className={`rounded-3xl overflow-hidden border text-left flex flex-col justify-between transition ${
              p.soldOutYn
                ? 'bg-stone-900/30 border-rose-500/30 opacity-55'
                : 'bg-stone-900 border-stone-800 hover:border-amber-500/70 active:scale-[0.99]'
            }`}
          >
            <div className={`relative w-full bg-stone-950 overflow-hidden ${isBigPhotoLayout ? 'h-44' : 'h-32'}`}>
              {imgUrl ? (
                <img src={imgUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-stone-600">
                  <span className="text-2xl">🍲</span>
                                  </div>
              )}
              {/* 라벨은 화면 글자 크기(125%)를 따라 키우지 않는다 — 키우면 좁은 카드에서 두 줄로 넘어간다. 그래서 rem 이 아니라 px 로 적는다.
                  글자는 예전 그대로 12px 이고, 카드가 좁아진 만큼 안쪽 여백 · 간격을 줄였다 (4열 배치 224px 카드에서 긴 라벨 두 개가 한 줄) */}
              {labels.length > 0 && (
                <div className="absolute top-[8px] left-[6px] flex flex-wrap gap-[3px]">
                  {labels.slice(0, 2).map((lb) => {
                    const r = resolveProductLabel(lb, lang);
                    return (
                      <span
                        key={lb}
                        className="px-[7px] py-[2px] rounded-full text-[12px] leading-[16px] font-black text-white bg-black/65 backdrop-blur-xs"
                      >
                        {r.text}
                      </span>
                    );
                  })}
                </div>
              )}
              {p.soldOutYn && (
                <div className="absolute inset-0 bg-black/65 flex items-center justify-center">
                  <span className="px-4 py-1.5 rounded-full bg-rose-600 text-white text-xs font-black">
                    {tr('pos.soldOut', lang)}
                  </span>
                </div>
              )}
            </div>

            <div className="p-3.5 flex-1 flex flex-col justify-between">
              <h3 className="text-lg font-extrabold leading-snug line-clamp-2">
                {pickLocalizedName(p.name, p.nameI18nJson, lang)}
              </h3>
              {/* 좁은 칸(L1 4열 · P1 3열)에서 긴 언어면 담기 버튼이 가격 아래 줄로 내려간다 */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-lg font-black text-amber-400 whitespace-nowrap">
                  {boot.currencySymbol} {p.price.toLocaleString()}
                </span>
                {!p.soldOutYn && (
                  <span className="px-3 py-1.5 rounded-xl bg-stone-800 text-sm font-bold text-stone-200 shrink-0 whitespace-nowrap">{t('menu.add', lang)}</span>
                )}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );

  const bottomFloatingCartBar = (
    <div className="px-5 py-3 bg-stone-900 border-t border-stone-800 flex items-center justify-between gap-3 shrink-0">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void handleOpenHistory()}
          className="px-3.5 py-2.5 rounded-2xl bg-stone-800 hover:bg-stone-700 text-xs font-extrabold text-stone-200"
        >
          {t('btn.history', lang)}
        </button>
        <button
          type="button"
          onClick={() => setShowCallModal(true)}
          className="px-3.5 py-2.5 rounded-2xl bg-stone-800 hover:bg-stone-700 text-xs font-extrabold text-amber-300"
        >
          {t('btn.call', lang)}
        </button>
      </div>

      <button
        type="button"
        onClick={() => (cart.length > 0 ? setShowCartDrawer(true) : notify(t('cart.addFirst', lang)))}
        className="flex-1 max-w-md py-3 px-5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-stone-950 font-black text-sm flex items-center justify-between shadow-lg"
      >
        <span>{t('cart.title', lang, { count: totalCartQty })}</span>
        <span>
          {boot.currencySymbol} {(cartBill?.total ?? 0).toLocaleString()} · {t('cart.orderArrow', lang)}
        </span>
      </button>
    </div>
  );

  return (
    <div
      onPointerDown={() => {
        lastTouchMsRef.current = Date.now();
      }}
      className="h-screen flex flex-col bg-stone-950 text-stone-100 select-none overflow-hidden"
    >
      {/* 무조작 전체화면 대기 광고 슬라이드 */}
      {isIdleScreen && activeIdleSlide && (
        <div
          onClick={() => {
            setIsIdleScreen(false);
            lastTouchMsRef.current = Date.now();
          }}
          style={{ backgroundColor: activeIdleSlide.bg || '#1c1917' }}
          className="fixed inset-0 z-50 cursor-pointer flex flex-col justify-end p-12"
        >
          {activeIdleSlide.type === 'image' && activeIdleSlide.imageUrl && (
            <img
              src={resolveTableMediaUrl(activeIdleSlide.imageUrl) ?? ''}
              alt=""
              className="absolute inset-0 w-full h-full object-cover opacity-65"
            />
          )}
          {idleVideoPlaying && activeIdleSlide.videoUrl && (
            <video
              key={activeIdleSlide.id}
              src={resolveTableMediaUrl(activeIdleSlide.videoUrl) ?? ''}
              autoPlay
              muted
              playsInline
              loop={boot.adsConfig.toIdleSlides.length <= 1}
              onEnded={() => setIdleSlideIdx((i) => (i + 1) % Math.max(1, boot.adsConfig.toIdleSlides.length))}
              onError={() => setBrokenIdleVideoId(activeIdleSlide.id)}
              className="absolute inset-0 w-full h-full object-cover"
            />
          )}
          <div className="absolute top-8 left-10 right-10 flex items-center justify-between z-10">
            <span className="px-4 py-2 rounded-full bg-black/55 backdrop-blur-xs text-amber-400 font-black text-sm">
              🪑 {currentTableName} · {boot.storeName}
            </span>
            {/* 깜빡이지 않는다: 끝없이 도는 애니메이션은 대기 화면 전체를 매 프레임 다시 그려 태블릿 CPU 를 계속 쓴다 (test/idle-animation.test.ts) */}
            <span className="px-5 py-2.5 rounded-full bg-amber-500 text-stone-950 font-black text-sm shadow-xl">
              {t('idle.touch', lang)}
            </span>
          </div>
          {(activeIdleSlide.text || activeIdleSlide.caption) && (
            <div className="relative z-10 max-w-3xl rounded-3xl bg-black/60 backdrop-blur-md p-8 space-y-3 border border-white/10">
              <h2 className="text-4xl font-black leading-tight whitespace-pre-line break-keep">{activeIdleSlide.text}</h2>
              {activeIdleSlide.caption && (
                <p className="text-lg font-bold text-amber-300">{activeIdleSlide.caption}</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* 계산대가 꺼졌을 때(실제 매장 기기): 마지막 메뉴는 보이되 주문할 수 없다고 늘 알린다 */}
      {!boot.connectedToHub && !boot.offlineDemo && (
        <div className="fixed top-0 inset-x-0 z-40 px-4 py-2 bg-rose-700 text-white text-sm font-extrabold text-center shadow-lg">
          <span>{t('offline.banner', lang)}</span>
        </div>
      )}

      {/* 서버 연결 상태 / 4단계 연결 불가 진단 모달 */}
      {((boot.connectionFailure && !dismissedDisconnect) || showHubModal) && (
        <div className="fixed inset-0 z-50 bg-stone-950/90 backdrop-blur-xs flex items-center justify-center p-6">
          <div className="w-full max-w-lg rounded-3xl bg-stone-900 border border-stone-700 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-white">
                {boot.connectedToHub ? t('hub.titleKnown', lang) : t('hub.titleFail', lang)}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setShowHubModal(false);
                  setDismissedDisconnect(true);
                }}
                className="text-xs text-stone-400 hover:text-white px-2 py-1"
              >
                {t('hub.closeX', lang)}
              </button>
            </div>

            {boot.pinnedHub && (
              <div className="p-3.5 rounded-2xl bg-stone-950 border border-stone-800 text-xs space-y-1 font-mono text-stone-300">
                <div>{t('hub.ip', lang)} : {boot.pinnedHub.fixedHubUrl}</div>
                <div>{t('hub.uid', lang)} : {boot.pinnedHub.hubUid || '-'}</div>
                <div>{t('hub.mac', lang)} : {boot.pinnedHub.macAddresses.join(', ') || '-'}</div>
              </div>
            )}

            {boot.connectionFailure && (
              <div className="p-3.5 rounded-2xl bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200 space-y-1.5">
                <div className="font-extrabold">{t('hub.stages', lang)}</div>
                {boot.connectionFailure.triedStageTexts.map((st, idx) => (
                  <div key={idx} className="text-[11px]">
                    • {localizeText(st, lang)}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-bold text-stone-400">{t('hub.manualLabel', lang)}</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualHubInput}
                  onChange={(e) => setManualHubInput(e.target.value)}
                  placeholder={t('hub.placeholder', lang)}
                  className="flex-1 rounded-xl bg-stone-950 border border-stone-700 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={reconnecting}
                  onClick={async () => {
                    if (!manualHubInput.trim()) return;
                    setReconnecting(true);
                    try {
                      const next = await tableOrderApi.manualConnectHub(manualHubInput, tableId, currentTableLabel);
                      setBoot(next);
                      setShowHubModal(false);
                      setDismissedDisconnect(false);
                      notify(t('hub.connected', lang, { url: next.hubUrl }));
                    } catch (e) {
                      notify((e as Error).message);
                    } finally {
                      setReconnecting(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-500 text-stone-950 text-xs font-extrabold"
                >
                  {t('hub.connect', lang)}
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
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-extrabold"
              >
                {reconnecting ? t('hub.tracking', lang) : t('hub.retry', lang)}
              </button>
            </div>
            <p className="text-center text-[11px] text-stone-500">{CREDIT_LINE}</p>
          </div>
        </div>
      )}

      {toCfg.urgentBannerText && (
        <div className="bg-amber-500 text-stone-950 text-center text-xs font-black py-1.5 px-4 shrink-0">
          📢 {toCfg.urgentBannerText}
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
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[70] px-6 py-3 rounded-full bg-amber-400 text-stone-950 text-sm font-black shadow-2xl">
          {toast}
        </div>
      )}

      {/* =====================================================================
          배치 L1 (분류 띠 — 왼쪽 어두운 세로 띠 + 4열 그리드 + 하단 바)
         ===================================================================== */}
      {!isPortrait && activeLayoutCode === 'L1' && (
        <div className="flex-1 flex overflow-hidden">
          <aside className="w-56 bg-stone-900 border-r border-stone-800 p-4 flex flex-col justify-between shrink-0">
            <div className="space-y-3 overflow-y-auto">
              <div className="font-extrabold text-sm truncate">{boot.storeName}</div>
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  {...adminGesture}
                  className="px-3.5 py-2 rounded-xl bg-stone-800 border border-amber-500/70 text-amber-400 select-none font-black text-base min-w-0 truncate"
                >
                  🪑 {currentTableName}
                </button>
                {showLayoutTools && toCfg.orientationMode === 'AUTO' && (
                  <button
                    type="button"
                    onClick={() => setPreviewPortraitOverride(true)}
                    className="text-[10px] px-2 py-0.5 rounded bg-stone-800 text-stone-300 font-bold shrink-0"
                  >
                    {t('view.portrait', lang)}
                  </button>
                )}
              </div>

              <div className="space-y-1 pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedCatId('ALL')}
                  className={`w-full text-left px-3.5 py-3 rounded-xl text-sm font-extrabold ${
                    selectedCatId === 'ALL' ? 'bg-amber-500 text-stone-950' : 'text-stone-300 hover:bg-stone-800'
                  }`}
                >
                  {t('menu.all', lang, { count: tableChannelProducts.length })}
                </button>
                {visibleCategories.map((c) => (
                  <button
                    key={c.categoryId}
                    type="button"
                    onClick={() => setSelectedCatId(c.categoryId)}
                    className={`w-full text-left px-3.5 py-3 rounded-xl text-sm font-extrabold ${
                      selectedCatId === c.categoryId ? 'bg-amber-500 text-stone-950' : 'text-stone-300 hover:bg-stone-800'
                    }`}
                  >
                    {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-3 border-t border-stone-800 space-y-2">
              <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={setLang} theme="warm" dropUp />
            </div>
          </aside>

          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="flex-1 p-5 overflow-y-auto space-y-4">
              {bannerBlock}
              {productGridBlock}
            </div>
            {bottomFloatingCartBar}
          </div>
        </div>
      )}

      {/* =====================================================================
          배치 L2 (장바구니 늘 보이기 — 기본 가로형)
         ===================================================================== */}
      {!isPortrait && activeLayoutCode === 'L2' && (
        <>
          <header className="px-6 py-3 bg-stone-900 border-b border-stone-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-3">
              <div>
                <h1 className="font-extrabold text-base">{boot.storeName}</h1>
                <button
                  type="button"
                  className="text-[11px] text-stone-400 text-left cursor-default"
                >
                  {boot.connectedToHub ? t('hub.live', lang, { url: boot.hubUrl }) : t('hub.offline', lang)}
                </button>
              </div>
              <button
                type="button"
                {...adminGesture}
                className="px-4 py-2 rounded-xl bg-stone-800 border border-amber-500/70 text-amber-400 select-none font-black text-base"
              >
                🪑 {currentTableName}
              </button>
            </div>

            <div className="flex items-center gap-2">
              {showLayoutTools && toCfg.orientationMode === 'AUTO' && (
                <button
                  type="button"
                  onClick={() => setPreviewPortraitOverride(true)}
                  className="px-3 py-2 rounded-xl bg-stone-800 border border-stone-700 text-xs font-bold text-stone-300"
                >
                  {t('view.portraitWith', lang, { layout: toCfg.layoutPortrait })}
                </button>
              )}
              {boot.adsConfig.toIdleEnabled && boot.adsConfig.toIdleSlides.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsIdleScreen(true)}
                  className="px-3 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 border border-stone-700 text-xs font-bold text-stone-300"
                >
                  {t('idle.btn', lang)}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCallModal(true)}
                className="px-3.5 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 border border-stone-700 text-xs font-extrabold text-amber-300"
              >
                {t('btn.call', lang)}
              </button>
              <button
                type="button"
                onClick={() => void handleOpenHistory()}
                className="px-3.5 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 border border-stone-700 text-xs font-extrabold text-stone-200"
              >
                {t('btn.historySplit', lang)}
              </button>
              <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={setLang} theme="warm" />
            </div>
          </header>

          <main className="flex-1 grid grid-cols-12 overflow-hidden">
            <nav className="col-span-2 bg-stone-900/70 border-r border-stone-800 p-3.5 space-y-1.5 overflow-y-auto">
              <button
                type="button"
                onClick={() => setSelectedCatId('ALL')}
                className={`w-full text-left px-3.5 py-3 rounded-2xl text-sm font-extrabold transition ${
                  selectedCatId === 'ALL' ? 'bg-amber-500 text-stone-950 shadow' : 'text-stone-300 hover:bg-stone-800'
                }`}
              >
                {t('menu.all', lang, { count: tableChannelProducts.length })}
              </button>
              {visibleCategories.map((c) => (
                <button
                  key={c.categoryId}
                  type="button"
                  onClick={() => setSelectedCatId(c.categoryId)}
                  className={`w-full text-left px-3.5 py-3 rounded-2xl text-sm font-extrabold transition ${
                    selectedCatId === c.categoryId ? 'bg-amber-500 text-stone-950 shadow' : 'text-stone-300 hover:bg-stone-800'
                  }`}
                >
                  {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                </button>
              ))}
            </nav>

            <section className="col-span-7 p-5 overflow-y-auto space-y-4">
              {bannerBlock}
              {productGridBlock}
            </section>

            <aside className="col-span-3 bg-stone-900 border-l border-stone-800 p-5 flex flex-col justify-between overflow-hidden">
              <h2 className="text-base font-extrabold pb-3 border-b border-stone-800 shrink-0">
                {t('cart.titleShort', lang, { count: totalCartQty })}
              </h2>

              <div className="flex-1 min-h-0 overflow-y-auto py-3 space-y-2.5">
                {cart.length === 0 ? (
                  <div className="text-xs text-stone-500 text-center py-16">{t('cart.empty', lang)}</div>
                ) : (
                  cart.map((c) => (
                    <div key={c.id} className="p-3 rounded-2xl bg-stone-950 border border-stone-800 text-xs space-y-1.5">
                      <div className="flex justify-between gap-2 font-bold text-sm">
                        <span className="min-w-0 line-clamp-2">{cartLineName(c)}</span>
                        <span className="text-amber-400 shrink-0">
                          {boot.currencySymbol} {((c.unitPrice + c.optionExtraPrice) * c.qty).toLocaleString()}
                        </span>
                      </div>
                      {cartLineOptions(c) && <div className="text-stone-400">+ {cartLineOptions(c)}</div>}
                      {c.memo && <div className="text-amber-300">📝 {c.memo}</div>}
                      <div className="flex justify-between items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.map((x) => (x.id === c.id ? { ...x, takeout: !x.takeout } : x)))}
                          className={`px-3 h-10 rounded-xl text-xs font-extrabold whitespace-nowrap ${c.takeout ? 'bg-amber-500 text-stone-950' : 'bg-stone-800 text-stone-200'}`}
                        >
                          <span>{c.takeout ? `✓ ${t('cart.takeoutOn', lang)}` : t('cart.takeoutOff', lang)}</span>
                        </button>
                        <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x)).filter((x) => x.qty > 0),
                            )
                          }
                          className="h-10 w-10 rounded-xl bg-stone-800 text-lg font-bold"
                        >
                          -
                        </button>
                        <span className="w-7 text-center text-base font-extrabold">{c.qty}</span>
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty + 1 } : x)))}
                          className="h-10 w-10 rounded-xl bg-stone-800 text-lg font-bold"
                        >
                          +
                        </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="pt-3 border-t border-stone-800 space-y-3 shrink-0">
                {cartBill && (
                  <div className="flex justify-between items-baseline">
                    <span className="text-xs text-stone-400">{t('cart.total', lang)}</span>
                    <span className="text-xl font-black text-amber-400">
                      {boot.currencySymbol} {cartBill.total.toLocaleString()}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={cart.length === 0 || submitting}
                  onClick={handlePlaceOrder}
                  className="w-full py-4 rounded-2xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-stone-950 font-black text-base shadow-lg"
                >
                  {submitting
                    ? t('order.processing', lang)
                    : enabledTablePayments.length > 0
                      ? t('order.payNow', lang)
                      : t('order.submit', lang)}
                </button>
              </div>
            </aside>
          </main>
        </>
      )}

      {/* =====================================================================
          배치 L3 (큰 사진 가로형 — 상단 분류 탭 바 + 대형 사진 3열 + 하단 바)
         ===================================================================== */}
      {!isPortrait && activeLayoutCode === 'L3' && (
        <>
          <header className="px-6 py-3 bg-stone-900 border-b border-stone-800 space-y-2.5 shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="font-extrabold text-base">{boot.storeName}</span>
                <button
                  type="button"
                  {...adminGesture}
                  className="px-4 py-2 rounded-xl bg-stone-800 border border-amber-500/70 text-amber-400 select-none font-black text-base"
                >
                  🪑 {currentTableName}
                </button>
                {showLayoutTools && <span className="text-[11px] text-stone-400">{t('layout.bigPhoto', lang)}</span>}
              </div>
              <div className="flex items-center gap-2">
                {showLayoutTools && toCfg.orientationMode === 'AUTO' && (
                  <button
                    type="button"
                    onClick={() => setPreviewPortraitOverride(true)}
                    className="px-2.5 py-1.5 rounded-lg bg-stone-800 text-xs font-bold text-stone-300"
                  >
                    {t('view.portrait', lang)}
                  </button>
                )}
                <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={setLang} theme="warm" />
              </div>
            </div>

            <div className="flex gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedCatId('ALL')}
                className={`px-5 py-2.5 rounded-full text-sm font-extrabold shrink-0 ${
                  selectedCatId === 'ALL' ? 'bg-white text-stone-950' : 'bg-stone-800 text-stone-300'
                }`}
              >
                {t('menu.allShort', lang)}
              </button>
              {visibleCategories.map((c) => (
                <button
                  key={c.categoryId}
                  type="button"
                  onClick={() => setSelectedCatId(c.categoryId)}
                  className={`px-5 py-2.5 rounded-full text-sm font-extrabold shrink-0 ${
                    selectedCatId === c.categoryId ? 'bg-white text-stone-950' : 'bg-stone-800 text-stone-300'
                  }`}
                >
                  {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                </button>
              ))}
            </div>
          </header>

          <div className="flex-1 p-5 overflow-y-auto space-y-4">
            {bannerBlock}
            {productGridBlock}
          </div>
          {bottomFloatingCartBar}
        </>
      )}

      {/* =====================================================================
          세로 배치 P1 (아래 한 줄) & P2 (큰 사진) — 세로형 태블릿 뷰
         ===================================================================== */}
      {isPortrait && (
        <div className="flex-1 flex justify-center bg-stone-950 overflow-hidden">
          {/* 세로 태블릿은 폭을 다 쓴다 (넓은 PC 화면 미리보기에서만 max-w-5xl 로 멈춘다) */}
          <div className="w-full max-w-5xl flex flex-col bg-stone-950 overflow-hidden">
            <header className="px-5 py-3 bg-stone-900 border-b border-stone-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-extrabold text-base truncate min-w-0">{boot.storeName}</span>
                <button
                  type="button"
                  {...adminGesture}
                  className="px-3.5 py-2 rounded-xl bg-stone-800 border border-amber-500/70 text-amber-400 select-none font-black text-base shrink-0"
                >
                  🪑 {currentTableName}
                </button>
                {showLayoutTools && <span className="text-[10px] text-stone-400">({activeLayoutCode})</span>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {showLayoutTools && toCfg.orientationMode === 'AUTO' && (
                  <button
                    type="button"
                    onClick={() => setPreviewPortraitOverride(false)}
                    className="px-2.5 py-1 rounded-lg bg-stone-800 text-[11px] font-bold text-stone-300"
                  >
                    {t('view.landscape', lang)}
                  </button>
                )}
                <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={setLang} theme="warm" />
              </div>
            </header>

            <div className="flex-1 p-5 overflow-y-auto space-y-3.5">
              {bannerBlock}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCatId('ALL')}
                  className={`px-5 py-2.5 rounded-full text-sm font-extrabold ${
                    selectedCatId === 'ALL' ? 'bg-amber-500 text-stone-950' : 'bg-stone-800 text-stone-300'
                  }`}
                >
                  {t('menu.allCount', lang, { count: tableChannelProducts.length })}
                </button>
                {visibleCategories.map((c) => (
                  <button
                    key={c.categoryId}
                    type="button"
                    onClick={() => setSelectedCatId(c.categoryId)}
                    className={`px-5 py-2.5 rounded-full text-sm font-extrabold ${
                      selectedCatId === c.categoryId ? 'bg-amber-500 text-stone-950' : 'bg-stone-800 text-stone-300'
                    }`}
                  >
                    {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                  </button>
                ))}
              </div>

              {productGridBlock}
            </div>

            {bottomFloatingCartBar}
          </div>
        </div>
      )}

      {/* L1 / L3 / P1 / P2 용 장바구니 드로어 모달 */}
      {showCartDrawer && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-4" {...closeOnBackdrop(() => setShowCartDrawer(false))}>
          <div className="w-full max-w-lg rounded-3xl bg-stone-900 border border-stone-700 p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold">{t('cart.title', lang, { count: totalCartQty })}</h3>
              <button
                type="button"
                onClick={() => setShowCartDrawer(false)}
                className="min-h-11 px-4 rounded-xl bg-stone-800 text-sm font-bold"
              >
                {t('common.close', lang)}
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
              {cart.length === 0 && <div className="text-sm text-stone-500 text-center py-16">{t('cart.empty', lang)}</div>}
              {cart.map((c) => (
                <div key={c.id} className="p-3 rounded-2xl bg-stone-950 border border-stone-800 flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-base line-clamp-2">{cartLineName(c)}</div>
                    {cartLineOptions(c) && <div className="text-stone-400">+ {cartLineOptions(c)}</div>}
                    {c.memo && <div className="text-amber-300">📝 {c.memo}</div>}
                    <div className="text-amber-400 text-base font-bold mt-0.5">
                      {boot.currencySymbol} {((c.unitPrice + c.optionExtraPrice) * c.qty).toLocaleString()}
                    </div>
                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.map((x) => (x.id === c.id ? { ...x, takeout: !x.takeout } : x)))}
                      className={`mt-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold ${c.takeout ? 'bg-amber-500 text-stone-950' : 'bg-stone-800 text-stone-200'}`}
                    >
                      {c.takeout ? `✓ ${t('cart.takeoutOn', lang)}` : t('cart.takeoutOff', lang)}
                    </button>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setCart((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x)).filter((x) => x.qty > 0),
                        )
                      }
                      className="h-10 w-10 rounded-xl bg-stone-800 text-lg font-bold"
                    >
                      -
                    </button>
                    <span className="w-7 text-center text-base font-extrabold">{c.qty}</span>
                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty + 1 } : x)))}
                      className="h-10 w-10 rounded-xl bg-stone-800 text-lg font-bold"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-stone-800 space-y-3">
              <div className="flex justify-between text-lg font-black text-amber-400">
                <span>{t('cart.payTotal', lang)}</span>
                <span>
                  {boot.currencySymbol} {(cartBill?.total ?? 0).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                disabled={cart.length === 0 || submitting}
                onClick={handlePlaceOrder}
                className="w-full py-3.5 rounded-2xl bg-amber-500 text-stone-950 font-black text-base"
              >
                {enabledTablePayments.length > 0 ? t('order.choosePay', lang) : t('order.confirm', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 테이블 직접 결제 수단 선택 모달 (허용 및 모듈 준비된 수단만 표시) */}
      {showTablePayModal && cartBill && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" {...closeOnBackdrop(() => setShowTablePayModal(false))}>
          <div className="w-full max-w-md rounded-3xl bg-stone-900 border border-stone-700 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold">{t('pay.modalTitle', lang)}</h3>
              <button
                type="button"
                onClick={() => setShowTablePayModal(false)}
                className="min-h-11 px-4 rounded-xl bg-stone-800 text-sm font-bold"
              >
                {t('common.close', lang)}
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-stone-950 border border-stone-800 flex justify-between items-center">
              <span className="text-xs text-stone-400">{t('pay.totalAmount', lang)}</span>
              <span className="text-xl font-black text-amber-400">
                {boot.currencySymbol} {cartBill.total.toLocaleString()}
              </span>
            </div>

            <div className="space-y-2">
              {enabledTablePayments.map((pm) => (
                <button
                  key={pm.method}
                  type="button"
                  disabled={submitting}
                  onClick={() => void executeOrderPrepaid(pm.method)}
                  className="w-full p-4 rounded-2xl bg-stone-800 border border-amber-500/60 hover:bg-amber-500 hover:text-stone-950 text-stone-100 text-left flex items-center justify-between shadow"
                >
                  <div>
                    <div className="text-sm font-black">{pm.label}</div>
                    <div className="text-xs opacity-75 mt-0.5">{pm.sub}</div>
                  </div>
                  <span className="text-xs font-extrabold">{t('pay.payNow', lang)}</span>
                </button>
              ))}

              {toCfg.allowPayAtCounter && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void executeOrderPostpaid()}
                  className="w-full p-3.5 rounded-2xl bg-stone-800 hover:bg-stone-700 border border-stone-700 text-stone-200 text-xs font-extrabold"
                >
                  {t('pay.atCounter', lang)}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 상품 상세 + 다중 사진 갤러리 + 옵션 선택 모달 */}
      {optProduct && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" {...closeOnBackdrop(() => setOptProduct(null))}>
          <div className="w-full max-w-xl rounded-3xl bg-stone-900 border border-stone-700 overflow-hidden max-h-[90vh] flex flex-col">
            {optPhotos.length > 0 && (
              <div className="relative h-52 bg-stone-950 shrink-0">
                <img
                  src={resolveTableMediaUrl(optPhotos[optPhotoIdx % optPhotos.length]?.url) ?? ''}
                  alt=""
                  className="w-full h-full object-cover"
                />
                {optPhotos.length > 1 && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-1.5 bg-black/50 px-3 py-1 rounded-full">
                    {optPhotos.map((_, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setOptPhotoIdx(i)}
                        className={`h-2 rounded-full transition-all ${
                          i === optPhotoIdx % optPhotos.length ? 'w-6 bg-amber-400' : 'w-2 bg-white/60'
                        }`}
                      />
                    ))}
                  </div>
                )}
                {optPhotos[optPhotoIdx % optPhotos.length]?.credit && (
                  <div className="absolute bottom-1.5 right-2.5 text-[9px] text-white/70 bg-black/40 px-1.5 py-0.5 rounded">
                    {optPhotos[optPhotoIdx % optPhotos.length]?.credit}
                  </div>
                )}
              </div>
            )}

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div className="flex justify-between items-start">
                <div>
                  <h3 className="text-lg font-extrabold">{pickLocalizedName(optProduct.name, optProduct.nameI18nJson, lang)}</h3>
                  <p className="text-xs text-stone-400 mt-0.5">
                    {pickLocalizedName(optProduct.description ?? '', optProduct.descriptionI18nJson, lang)}
                  </p>
                </div>
                <button type="button" onClick={() => setOptProduct(null)} className="min-h-11 px-4 rounded-xl bg-stone-800 text-sm font-bold">
                  {t('common.close', lang)}
                </button>
              </div>

              {boot.optionGroups
                .filter((g) => (JSON.parse(optProduct.optionGroupIdsJson || '[]') as string[]).includes(g.groupId))
                .map((g) => {
                  const items = (JSON.parse(g.itemsJson || '[]') as TableOptionItemDto[]) ?? [];
                  return (
                    <div key={g.groupId} className="space-y-2">
                      <div className="text-xs font-bold text-amber-300">
                        {pickLocalizedName(g.name, g.nameI18nJson, lang)} ({g.requiredYn ? t('opt.required', lang) : t('opt.optional', lang)})
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {items.map((it) => {
                          const sel = (optSelections[g.groupId] ?? []).includes(it.itemId);
                          return (
                            <button
                              key={it.itemId}
                              type="button"
                              disabled={Boolean(it.soldOutYn)}
                              onClick={() =>
                                setOptSelections((prev) => {
                                  const cur = prev[g.groupId] ?? [];
                                  if (!g.multiSelectYn && (g.maxSelect ?? 1) <= 1) {
                                    return { ...prev, [g.groupId]: [it.itemId] };
                                  }
                                  if (cur.includes(it.itemId)) {
                                    return { ...prev, [g.groupId]: cur.filter((x) => x !== it.itemId) };
                                  }
                                  if (g.maxSelect && cur.length >= g.maxSelect) return prev;
                                  return { ...prev, [g.groupId]: [...cur, it.itemId] };
                                })
                              }
                              className={`p-3.5 rounded-xl border text-left text-sm font-bold ${
                                it.soldOutYn
                                  ? 'opacity-40 line-through border-rose-500/30'
                                  : sel
                                    ? 'bg-amber-500 text-stone-950 border-amber-400'
                                    : 'bg-stone-950 border-stone-800'
                              }`}
                            >
                              {pickLocalizedName(it.name, it.nameI18n, lang)}
                              {it.extraPrice > 0 ? ` (+${boot.currencySymbol}${it.extraPrice.toLocaleString()})` : ''}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

              {boot.memoPresets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {boot.memoPresets.map((mp) => (
                    <button
                      key={mp}
                      type="button"
                      onClick={() => setOptMemo((prev) => (prev ? `${prev}, ${mp}` : mp))}
                      className="px-2.5 py-1 rounded-lg bg-stone-800 text-xs font-semibold text-amber-300"
                    >
                      + {localizeMemoPreset(mp, lang)}
                    </button>
                  ))}
                </div>
              )}

              <input
                type="text"
                value={optMemo}
                onChange={(e) => setOptMemo(e.target.value)}
                placeholder={t('opt.memoPlaceholder', lang)}
                className="w-full rounded-xl bg-stone-950 border border-stone-700 px-3 py-2 text-xs"
              />
            </div>

            <div className="px-6 py-4 bg-stone-950 border-t border-stone-800 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <button type="button" onClick={() => setOptQty((q) => Math.max(1, q - 1))} className="h-9 w-9 rounded-xl bg-stone-800 font-bold">
                  -
                </button>
                <span className="font-black text-lg">{optQty}</span>
                <button
                  type="button"
                  onClick={() =>
                    setOptQty((q) => {
                      const max = optProduct.maxQtyPerOrder;
                      if (max && q >= max) {
                        notify(t('opt.maxQty', lang, { max }));
                        return q;
                      }
                      return q + 1;
                    })
                  }
                  className="h-9 w-9 rounded-xl bg-stone-800 font-bold"
                >
                  +
                </button>
              </div>
              <button
                type="button"
                onClick={confirmOptionAdd}
                className="px-6 py-3 rounded-2xl bg-amber-500 text-stone-950 font-black text-sm"
              >
                {t('opt.addToCart', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 주문 전 필수 확인 안내 모달 */}
      {showBeforeOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" {...closeOnBackdrop(() => setShowBeforeOrderModal(false))}>
          <div className="w-full max-w-lg rounded-3xl bg-stone-900 border border-amber-500/50 p-6 space-y-4">
            <h3 className="text-lg font-black text-amber-400">
              ⚠️ {toCfg.beforeOrderNoticeTitle || t('notice.title', lang)}
            </h3>
            <p className="text-base text-stone-200 whitespace-pre-line leading-relaxed max-h-60 overflow-y-auto">
              {toCfg.beforeOrderNoticeBody}
            </p>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowBeforeOrderModal(false)}
                className="flex-1 py-4 rounded-xl bg-stone-800 text-base font-bold"
              >
                {t('common.cancel', lang)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setNoticeAccepted(true);
                  setShowBeforeOrderModal(false);
                  proceedAfterNotice();
                }}
                className="flex-1 py-4 rounded-xl bg-amber-500 text-stone-950 text-base font-black"
              >
                {t('notice.proceed', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 주문 내역 및 손님용 1/N 더치페이 계산 모달 */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" {...closeOnBackdrop(() => setShowHistoryModal(false))}>
          <div className="w-full max-w-lg rounded-3xl bg-stone-900 border border-stone-700 p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-extrabold">{t('history.title', lang, { table: currentTableName })}</h3>
              <button type="button" onClick={() => setShowHistoryModal(false)} className="min-h-11 px-4 rounded-xl bg-stone-800 text-sm font-bold">
                {t('common.close', lang)}
              </button>
            </div>
            {!historyData ? (
              <p className="text-xs text-stone-400 py-8 text-center">{t('history.empty', lang)}</p>
            ) : (
              <>
                <div className="space-y-2 max-h-52 overflow-y-auto">
                  {historyData.lines
                    .filter((l) => l.status === 'ACTIVE')
                    .map((l) => (
                      <div key={l.lineId} className={`flex justify-between text-sm p-2.5 rounded-xl bg-stone-950 ${l.paidReceiptId ? 'opacity-60' : ''}`}>
                        <span>
                          {t('history.round', lang, { n: l.roundNo })} {l.productName} × {l.qty}
                          {l.takeoutYn ? ` · ${t('cart.takeoutOn', lang)}` : ''}
                          {l.paidReceiptId ? ` · ${t('history.paidTag', lang)}` : ''}
                        </span>
                        <span className="font-bold">
                          {boot.currencySymbol} {((l.unitPrice + l.optionExtraPrice) * l.qty).toLocaleString()}
                        </span>
                      </div>
                    ))}
                </div>
                <div className="p-4 rounded-2xl bg-stone-950 border border-stone-800 space-y-2">
                  <div className="flex justify-between text-lg font-black text-amber-400">
                    <span>{t('history.total', lang)}</span>
                    <span>
                      {boot.currencySymbol} {historyData.bill.total.toLocaleString()}
                    </span>
                  </div>
                  {(historyData.paidAmount ?? 0) > 0 && (
                    <>
                      <div className="flex justify-between text-sm text-stone-300">
                        <span>{t('history.paidAmount', lang)}</span>
                        <span>
                          − {boot.currencySymbol} {(historyData.paidAmount ?? 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between text-base font-black text-amber-300">
                        <span>{t('history.remaining', lang)}</span>
                        <span>
                          {boot.currencySymbol} {(historyData.remainingAmount ?? 0).toLocaleString()}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="pt-2 border-t border-stone-800 flex items-center justify-between text-xs">
                    <span>{t('dutch.label', lang)}</span>
                    <div className="flex gap-1.5">
                      {[2, 3, 4].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setDutchPeople(n)}
                          className={`px-2.5 py-1 rounded-lg font-bold ${
                            dutchPeople === n ? 'bg-amber-500 text-stone-950' : 'bg-stone-800'
                          }`}
                        >
                          {t('dutch.people', lang, { count: n })}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="text-xs text-stone-300 font-semibold">
                    {t('dutch.perPerson', lang, {
                      amount: `${boot.currencySymbol} ${(splitDutchShares(historyData.bill.total, dutchPeople, boot.activeTaxPreset.rounding)[0] ?? 0).toLocaleString()}`,
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 직원 호출 모달 */}
      {showCallModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" {...closeOnBackdrop(() => setShowCallModal(false))}>
          <div className="w-full max-w-md rounded-3xl bg-stone-900 border border-stone-700 p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-extrabold">{t('call.title', lang)}</h3>
              <button type="button" onClick={() => setShowCallModal(false)} className="min-h-11 px-4 rounded-xl bg-stone-800 text-sm font-bold">
                {t('common.close', lang)}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {(['call.water', 'call.plates', 'call.napkin', 'call.bill', 'call.staff'] as const).map(
                (key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={callSending}
                    onClick={async () => {
                      if (callSendingRef.current) return;
                      callSendingRef.current = true;
                      setCallSending(true);
                      try {
                        // 화면에는 손님 언어로, 서버(직원 화면)로는 매장 기본 언어로 보낸다
                        const baseLang = getLanguageOrderForCountry(boot.country)[0] ?? getStoreBaseLang();
                        await tableOrderApi.callStaff(tableId, currentTableLabel, t(key, baseLang));
                        setShowCallModal(false);
                        notify(t('call.sent', lang, { item: t(key, lang) }));
                      } catch (e) {
                        // 실패를 성공처럼 두지 않는다 — 끊김(네트워크 오류 · 허브 없음)이면 끊김 안내, 그 밖에는 계산대가 보낸 이유
                        notify(e instanceof TypeError ? t('err.hubOfflineCall', lang) : (e as Error).message);
                      } finally {
                        callSendingRef.current = false;
                        setCallSending(false);
                      }
                    }}
                    className={`p-5 rounded-2xl bg-stone-950 hover:bg-amber-500 hover:text-stone-950 border border-stone-800 text-base font-extrabold transition disabled:opacity-50 ${
                      key === 'call.staff' ? 'col-span-2' : ''
                    }`}
                  >
                    {t(key, lang)}
                  </button>
                ),
              )}
            </div>
          </div>
        </div>
      )}

      <BrightnessCover brightness={brightness} />

      {/* 관리자 화면 — 테이블 칩을 5번 누르거나 3초 누른 뒤 태블릿 관리자 PIN 을 통과해야 열린다 */}
      {adminStage === 'pin' && <AdminPinGate lang={lang} onOk={() => setAdminStage('open')} onCancel={() => setAdminStage('closed')} />}
      {adminStage === 'open' && (
        <AdminScreen
          lang={lang}
          storeName={boot.storeName}
          hubUrl={boot.hubUrl}
          connectedToHub={boot.connectedToHub}
          tables={boot.tables}
          tableId={tableId}
          cartCount={totalCartQty}
          storeOrientation={toCfg.orientationMode}
          orientationOverride={orientation?.override ?? null}
          brightness={brightness}
          onBrightness={(v) => setBrightness(saveBrightness(v))}
          onPickTable={setTableId}
          onOrientation={(mode) => {
            const next = mode ? { mode, storeMode: toCfg.orientationMode } : null;
            saveOrientationOverride(next);
            setOrientationOverride(next);
          }}
          onOpenConnection={() => {
            setAdminStage('closed');
            setManualHubInput(boot.hubUrl);
            setShowHubModal(true);
          }}
          onReloadMenu={() => refresh(false)}
          notify={notify}
          onClose={() => setAdminStage('closed')}
        />
      )}
    </div>
  );
}

// 관리자 웹 "태블릿 설치"가 정한 테이블 · 계산대 주소를 먼저 저장하고 화면을 그린다
void takeLaunchSetup()
  .then((setup) => {
    if (setup.tableId && /^[A-Za-z0-9_-]{1,32}$/.test(setup.tableId)) window.localStorage.setItem('poscraft_lite_table_id', setup.tableId);
    if (setup.hub && /^https?:\/\/[\w.:-]+$/.test(setup.hub)) window.localStorage.setItem('poscraft_lite_to_hub_url', setup.hub);
  })
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <TableOrderApp />
      </StrictMode>,
    );
  });
