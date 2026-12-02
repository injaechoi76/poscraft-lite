import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CREDIT_LINE,
  FIXTURE_ICON_MAP,
  KrStorePaymentOptionsSchema,
  PRODUCT_TILE_COLORS,
  calculateBill,
  createLatestOnlyRunner,
  getCountryProfile,
  parseTableOrderConfig,
  pickLocalizedName,
  playStaffCallBell,
  resolveFloorGridLayout,
  resolveProductLabel,
  tableDisplayName,
  tr,
  type CalcLineInput,
  type OrderServiceType,
  type ProductTaxCategory,
  type UiLang,
  localizeText,
  UI_LANG_CODES,
} from '@poscraft-lite/core';
import {
  POS_DEVICE_MODE,
  POS_SESSION_ENDED_EVENT,
  posApi,
  resolvePosMediaUrl,
  setApiUiLang,
  storeBaseLang,
  type AuthenticatedEmployee,
  type BootstrapPayload,
  type DraftCartItem,
  type MemberDto,
  type ProductDto,
  type ReceiptDetailDto,
} from './api';
import { closeOnBackdrop } from './backdrop';
import { LangSelectBox } from './LangSelectBox';
import { LogoutIcon } from './LogoutIcon';
import { t } from './i18n';
import { OptionPickerModal } from './OptionPickerModal';
import { PaymentModal } from './PaymentModal';
import { PinKeypad, applyPinKey, type PinKey } from './PinKeypad';
import { NetworkChangeBanner } from './NetworkChangeBanner';
import { ReceiptsRefundView } from './ReceiptsRefundView';
import { PrinterSetupModal } from './PrinterSetupModal';
import { CashAndClosingView } from './CashAndClosingView';
import { CustomerDisplayScreen, CustomerDisplaySync } from './CustomerDisplayScreen';
import { cdpBridge, isCustomerDisplayWindow } from './cdp-bridge';
import { RemoteApprovalModal } from './RemoteApprovalModal';
import './styles.css';

type MainTab = 'TABLES' | 'ORDER' | 'RECEIPTS' | 'CLOSING';

// 알림음용 오디오 장치 (하나만 만들어 계속 쓴다). 브라우저는 화면을 한 번 누르기 전에는 소리를 막으므로,
// 누를 때마다 막힌 상태를 풀어 둔다 — 계산대는 로그인할 때 이미 눌리므로 실제로는 항상 켜져 있다.
let alertAudioCtx: AudioContext | null = null;
function getAlertAudioContext(): AudioContext | null {
  try {
    if (!alertAudioCtx || alertAudioCtx.state === 'closed') alertAudioCtx = new AudioContext();
    if (alertAudioCtx.state === 'suspended') void alertAudioCtx.resume().catch(() => {});
    return alertAudioCtx;
  } catch {
    return null;
  }
}
window.addEventListener('pointerdown', () => void getAlertAudioContext(), { passive: true });

function PosCounterApp() {
  const [boot, setBoot] = useState<BootstrapPayload | null>(null);
  const [lang, setLang] = useState<UiLang>('ko');
  // 오래 사는 콜백(실시간 수신 · 부트스트랩)이 쓰는 최신 화면 언어
  const langRef = useRef<UiLang>('ko');
  langRef.current = lang;
  // 허브 요청에 `accept-language` 로 실어 서버 오류 문구가 화면 언어로 돌아오게 한다
  useEffect(() => {
    setApiUiLang(lang);
  }, [lang]);
  const [cashier, setCashier] = useState<AuthenticatedEmployee | null>(null);
  const [empNoInput, setEmpNoInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  // 기본 PIN 변경 강제: 허브가 기본 PIN 로그인을 거절하면 새 PIN 을 정하는 화면으로 바꾼다
  const [authStatus, setAuthStatus] = useState<Awaited<ReturnType<typeof posApi.getAuthStatus>>>(null);
  // voluntary: 기본 PIN 강제 변경이 아니라 본인이 [내 PIN 바꾸기]로 연 경우
  // 주방에 보낸 줄 취소 확인 대기 (4초 뒤 자동 해제)
  const [confirmVoidLineId, setConfirmVoidLineId] = useState<string | null>(null);
  /** 골라서 결제: 고르는 중인지 · 고른 품목 · 결제창에 넘길 품목 (null = 남은 품목 전부) */
  const [splitMode, setSplitMode] = useState(false);
  const [splitSel, setSplitSel] = useState<string[]>([]);
  const [payLineIds, setPayLineIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (!confirmVoidLineId) return;
    const timer = setTimeout(() => setConfirmVoidLineId(null), 4000);
    return () => clearTimeout(timer);
  }, [confirmVoidLineId]);
  const [pinChange, setPinChange] = useState<{ empNo: string; currentPin: string; voluntary?: boolean } | null>(null);
  const [newPinInput, setNewPinInput] = useState('');
  const [newPinConfirm, setNewPinConfirm] = useState('');
  /** 화면 키패드가 넣을 칸 (로그인: 사원번호 · PIN, PIN 바꾸기: 새 PIN · 확인) */
  const [loginField, setLoginField] = useState<'emp' | 'pin' | 'new' | 'confirm'>('emp');
  const pinInputRef = useRef<HTMLInputElement>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [openCashInput, setOpenCashInput] = useState('100000');

  const [activeTab, setActiveTab] = useState<MainTab>('TABLES');
  const [selectedZone, setSelectedZone] = useState<string>('');
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [activeHeldTicketId, setActiveHeldTicketId] = useState<string | null>(null);
  const [serviceType, setServiceType] = useState<OrderServiceType>('DINE_IN');
  const [moveSourceTableId, setMoveSourceTableId] = useState<string | null>(null);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [soldOutEditMode, setSoldOutEditMode] = useState(false);

  const [draftCart, setDraftCart] = useState<DraftCartItem[]>([]);
  const [optionTargetProduct, setOptionTargetProduct] = useState<ProductDto | null>(null);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [lastPaidReceipt, setLastPaidReceipt] = useState<ReceiptDetailDto | null>(null);
  const [showPrinterSetup, setShowPrinterSetup] = useState(false);
  const [showHubModal, setShowHubModal] = useState(false);
  const [dismissedDisconnect, setDismissedDisconnect] = useState(false);
  const [manualHubInput, setManualHubInput] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [cdpSelectedMember, setCdpSelectedMember] = useState<MemberDto | null>(null);
  // 보조 모니터의 고객 화면 창 (Electron 설치본에서만 있다) — 열려 있으면 계산대 창 안의 미리보기는 숨긴다
  const [pendingServiceDraft, setPendingServiceDraft] = useState<DraftCartItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  /** 방금 끝난 결제 알림 — 결제 뒤에는 영수증 탭으로 가지 않고(반품 버튼을 잘못 누르지 않게) 여기서 다시 출력만 한다 */
  const [paidNotice, setPaidNotice] = useState<{ receiptId: string; text: string } | null>(null);
  /** 자동 출력(주방 전표 · 영수증)이 실패한 것 — 직원이 [확인]을 누를 때까지 남겨 둔다 */
  const [printFailures, setPrintFailures] = useState<{ kind: 'KITCHEN' | 'RECEIPT'; printerName: string; error: string; ref: string; at: string }[]>([]);
  /** 주문을 다른 테이블로 옮긴 직후 옛 테이블 태블릿에서 열린 새 주문 — 직원이 [확인]을 누를 때까지 남겨 둔다 */
  const [moveNotices, setMoveNotices] = useState<{ tableLabel: string; movedToLabel: string; ticketId: string; at: string }[]>([]);

  const hasPerm = (code: string) => {
    if (!cashier) return false;
    if (cashier.isAdmin) return true;
    const perms = cashier.posPermissions ?? ['*'];
    return perms.includes('*') || perms.includes(code);
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((cur) => (cur === msg ? null : cur)), 3200);
  };
  const showPaidNotice = (receiptId: string, text: string) => {
    setPaidNotice({ receiptId, text });
    setTimeout(() => setPaidNotice((cur) => (cur?.receiptId === receiptId ? null : cur)), 8000);
  };

  const refreshBootstrap = useCallback(async (preserveLang = true) => {
    const data = await posApi.bootstrap();
    setBoot(data);
    if (data.recoveredFromNewIp && data.hubUrl) {
      showToast(t('main.ipRecovered', langRef.current, { url: data.hubUrl }));
    }
    if (!preserveLang) {
      setLang(data.langOrder[0] ?? 'ko');
    } else {
      setLang((prev) => (data.langOrder.includes(prev) ? prev : (data.langOrder[0] ?? 'ko')));
    }
    if (data.settings.operationMode === 'PREPAID') {
      setActiveTab((cur) => (cur === 'TABLES' ? 'ORDER' : cur));
    }
  }, []);

  // 방송이 몰려도 전체 다시 읽기는 한 번에 하나만 — 도는 중에 또 오면 끝난 뒤 한 번만 더 읽는다
  const refreshFromEvents = useMemo(() => createLatestOnlyRunner(() => refreshBootstrap(true)), [refreshBootstrap]);

  useEffect(() => {
    void refreshBootstrap(false);
    const unsub = posApi.subscribeRealtime((ev) => {
      // 조리 상태 변경(주방 화면 버튼)은 계산대 화면에 없는 정보다 — 방송의 절반이 넘는 이것마다 전체를 다시 읽지 않는다.
      // (주문 내용이 바뀌는 일은 orders.updated 가 따로 온다)
      if (ev.type === 'kds.updated') return;
      if (ev.type === 'print.failed' && ev.payload) {
        const p = ev.payload as { kind: 'KITCHEN' | 'RECEIPT'; printerName: string; error: string; ref: string; at: string };
        setPrintFailures((prev) => [p, ...prev].slice(0, 5));
        playStaffCallBell(getAlertAudioContext());
      }
      if (ev.type === 'table.staff_called') {
        const p = ev.payload as { tableLabel?: string; tableId?: string; requestKind?: string } | undefined;
        // 초인종 "띵~똥" — 계산대에서 화면을 보고 있지 않아도 알 수 있게
        playStaffCallBell(getAlertAudioContext());
        showToast(t('main.tableCall', langRef.current, { table: tableDisplayName(p?.tableLabel, langRef.current) || (p?.tableId ?? ''), kind: p?.requestKind ?? t('main.staffCall', langRef.current) }));
      }
      if (ev.type === 'order.after_table_move' && ev.payload) {
        const p = ev.payload as { tableLabel: string; movedToLabel: string; ticketId: string; at: string };
        setMoveNotices((prev) => [p, ...prev].slice(0, 5));
        playStaffCallBell(getAlertAudioContext());
      }
      void refreshFromEvents();
    });
    return unsub;
  }, [refreshBootstrap, refreshFromEvents]);

  // 실제 매장 계산대가 허브에 못 붙은 동안 5초마다 스스로 다시 붙어 본다 (붙으면 연결 창이 저절로 닫힌다)
  const hubBlockedNow = boot ? !boot.connectedToHub && !boot.offlinePreview : false;
  useEffect(() => {
    if (!hubBlockedNow) return;
    const timer = setInterval(() => void refreshBootstrap(true), 5000);
    return () => clearInterval(timer);
  }, [hubBlockedNow, refreshBootstrap]);

  // 허브가 세션을 더는 받지 않으면(허브 재시작 · 만료 · 퇴사 처리) 로그인 화면으로 돌아간다
  useEffect(() => {
    const onSessionEnded = () => {
      setCashier(null);
      setLoginError(tr('adminAuth.sessionEnded', lang));
    };
    window.addEventListener(POS_SESSION_ENDED_EVENT, onSessionEnded);
    return () => window.removeEventListener(POS_SESSION_ENDED_EVENT, onSessionEnded);
  }, [lang]);

  // 로그인 화면이 보일 때마다 허브의 기본 PIN 상태를 읽는다 (미리보기 허브인지 · 첫 실행 안내가 필요한지)
  const hubConnected = boot?.connectedToHub ?? false;
  useEffect(() => {
    if (cashier || !hubConnected) return;
    void posApi.getAuthStatus().then(setAuthStatus);
  }, [cashier, hubConnected]);

  const enterPos = (auth: AuthenticatedEmployee) => {
    setCashier(auth);
    // 이 사원이 지난번에 고른 언어로 연다. 아직 고른 적이 없으면 로그인 화면에서 고른 언어를 이 사원에게 남긴다
    const savedLang = UI_LANG_CODES.find((c) => c === auth.uiLang);
    if (savedLang && boot?.langOrder.includes(savedLang)) setLang(savedLang);
    else void posApi.saveMyLang(lang).catch(() => undefined);
    setPinInput('');
    if (boot?.settings.operationMode === 'PREPAID') {
      setActiveTab('ORDER');
    } else {
      setActiveTab('TABLES');
    }
  };

  // ---- 고객 화면 창 연결: 매장 설정에 따라 켜고 끄기 · 손님이 누른 회원 동작 처리
  const cdpWanted = Boolean(boot?.connectedToHub && boot.settings.cdpEnabled);
  useEffect(() => {
    cdpBridge?.configure({ enabled: cdpWanted });
  }, [cdpWanted]);
  useEffect(() => {
    if (!cdpBridge) return;
    const bridge = cdpBridge;
    // 고객 화면 창에는 로그인 세션이 없다 — 회원 조회·가입은 이 창이 계산원의 세션으로 대신 한다
    return bridge.onMemberAction((id, action) => {
      void (async () => {
        try {
          if (action.type === 'CLEAR') {
            setCdpSelectedMember(null);
            bridge.replyMemberAction(id, { ok: true, member: null });
          } else if (action.type === 'LOOKUP') {
            const hits = await posApi.searchMembers(action.phone);
            const exact = hits.find((h) => h.phone.endsWith(action.phone) || h.phone === action.phone) ?? hits[0] ?? null;
            if (exact) setCdpSelectedMember(exact);
            bridge.replyMemberAction(id, { ok: true, member: exact });
          } else {
            const created = await posApi.registerMember(action.phone, action.name, true);
            setCdpSelectedMember(created);
            bridge.replyMemberAction(id, { ok: true, member: created });
          }
        } catch (e) {
          bridge.replyMemberAction(id, { ok: false, message: (e as Error).message });
        }
      })();
    });
  }, []);
  // 로그인 전(또는 로그아웃 뒤)에는 고객 화면에 대기 화면을 보낸다
  useEffect(() => {
    if (!cdpBridge || !boot || cashier) return;
    cdpBridge.update({
      storeName: boot.settings.storeName,
      idleMessage: boot.settings.cdpIdleMessage,
      currencySymbol: getCountryProfile(boot.settings.country).currencySymbol,
      lang,
      memberEnabled: boot.settings.memberEnabled,
      membershipPolicy: boot.membershipPolicy,
      adsConfig: boot.adsConfig,
      items: [],
      total: 0,
      selectedMember: null,
    });
  }, [boot, cashier, lang]);

  const handleLogin = async () => {
    setLoginError(null);
    try {
      enterPos(await posApi.login(empNoInput.trim(), pinInput));
    } catch (e) {
      const err = e as Error & { code?: string; canChangeHere?: boolean };
      if (err.code === 'PIN_CHANGE_REQUIRED') {
        // 기본 PIN 은 메인 계산대 PC 에서만 바꿀 수 있다 — 다른 기기에서는 안내만 한다
        if (err.canChangeHere) {
          setNewPinInput('');
          setNewPinConfirm('');
          setLoginField('new');
          setPinChange({ empNo: empNoInput.trim(), currentPin: pinInput });
        } else {
          setLoginError(tr('pinChange.mainPcOnly', lang));
        }
        return;
      }
      setLoginError(err.message);
    }
  };

  // 본인 PIN 바꾸기 — 지금 PIN 은 허브가 [PIN 바꾸고 로그인] 때 확인한다 (기본 PIN 이면 메인 PC 에서만 된다)
  const openVoluntaryPinChange = () => {
    if (!empNoInput.trim() || !pinInput) {
      setLoginError(tr('pinChange.enterCurrent', lang));
      return;
    }
    setLoginError(null);
    setNewPinInput('');
    setNewPinConfirm('');
    setLoginField('new');
    setPinChange({ empNo: empNoInput.trim(), currentPin: pinInput, voluntary: true });
  };

  const pressLoginKey = (key: PinKey) => {
    setLoginError(null);
    if (pinChange) {
      if (loginField === 'confirm') setNewPinConfirm((v) => applyPinKey(v, key, 6));
      else setNewPinInput((v) => applyPinKey(v, key, 6));
    } else if (loginField === 'pin') {
      setPinInput((v) => applyPinKey(v, key, 8));
    } else {
      setEmpNoInput((v) => applyPinKey(v, key, 10));
    }
  };
  const loginFieldClass = (field: typeof loginField) =>
    `w-full rounded-xl bg-slate-950 border-2 px-4 py-2.5 text-lg font-bold outline-none ${
      loginField === field ? 'border-emerald-500' : 'border-slate-700'
    }`;

  const handleChangePin = async () => {
    if (!pinChange) return;
    setLoginError(null);
    if (newPinInput !== newPinConfirm) {
      setLoginError(tr('pinChange.mismatch', lang));
      return;
    }
    try {
      await posApi.changePin(pinChange.empNo, pinChange.currentPin, newPinInput);
      const auth = await posApi.login(pinChange.empNo, newPinInput);
      setPinChange(null);
      setNewPinInput('');
      setNewPinConfirm('');
      enterPos(auth);
    } catch (e) {
      setLoginError((e as Error).message);
    }
  };

  const handleOpenDayPrompt = async () => {
    if (!cashier) return;
    try {
      await posApi.openDay(Math.trunc(Number(openCashInput) || 0), cashier.name);
      await refreshBootstrap(true);
      showToast(t('common.dayOpened', lang));
    } catch (e) {
      showToast((e as Error).message);
    }
  };

  const currentTableTicket = useMemo(() => {
    if (!boot) return null;
    if (activeHeldTicketId) {
      return boot.openTickets.find((t) => t.ticket.ticketId === activeHeldTicketId) ?? null;
    }
    if (selectedTableId) {
      return boot.openTickets.find((t) => t.ticket.tableId === selectedTableId && t.ticket.status === 'OPEN') ?? null;
    }
    return null;
  }, [boot, selectedTableId, activeHeldTicketId]);

  const heldTickets = useMemo(
    () => (boot?.openTickets ?? []).filter((t) => t.ticket.status === 'HELD'),
    [boot],
  );

  // 다른 테이블 · 주문으로 가면 골라서 결제 고르기를 끝낸다
  useEffect(() => {
    setSplitMode(false);
    setSplitSel([]);
  }, [selectedTableId, activeHeldTicketId]);

  // 후불 매장에서 테이블 없이 연 주문은 포장뿐이다 (매장식사는 테이블을 골라 주방으로 보낸다)
  const dineInLocked = boot?.settings.operationMode === 'POSTPAID' && !selectedTableId;
  useEffect(() => {
    if (dineInLocked && serviceType === 'DINE_IN') setServiceType('TAKEOUT');
  }, [dineInLocked, serviceType]);

  const combinedCalcLines: CalcLineInput[] = useMemo(() => {
    const existing: CalcLineInput[] = (currentTableTicket?.lines ?? [])
      .filter((l) => l.status === 'ACTIVE')
      .map((l) => ({
        lineId: l.lineId,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice,
        qty: l.qty,
        lineDiscount: l.lineDiscount,
        isComplimentary: l.complimentaryYn,
        taxCategory: l.taxCategory as ProductTaxCategory,
        takeout: Boolean(l.takeoutYn),
      }));
    const drafts: CalcLineInput[] = draftCart.map((d) => ({
      lineId: d.draftId,
      unitPrice: d.unitPrice,
      optionExtraPrice: d.optionExtraPrice,
      qty: d.qty,
      lineDiscount: d.lineDiscount,
      isComplimentary: d.isComplimentary,
      taxCategory: d.taxCategory,
      takeout: Boolean(d.takeout),
    }));
    return [...existing, ...drafts];
  }, [currentTableTicket, draftCart]);

  const liveBill = useMemo(() => {
    if (!boot) return null;
    let krVatRoundingMode: 'FLOOR' | 'ROUND_HALF_UP' = 'FLOOR';
    try {
      const raw = JSON.parse(boot.settings.paymentConfigJson || '{}') as { krOpts?: unknown };
      krVatRoundingMode = KrStorePaymentOptionsSchema.parse(raw.krOpts ?? {}).vatRoundingMode;
    } catch {
      krVatRoundingMode = 'FLOOR';
    }
    return calculateBill(combinedCalcLines, boot.activeTaxPreset, {
      serviceType,
      krVatRoundingMode,
      takeoutServiceCharge: Boolean(boot.settings.takeoutServiceCharge),
    });
  }, [boot, combinedCalcLines, serviceType]);

  if (!boot) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center text-sm font-semibold">
        {t('main.initializing', lang)}
      </div>
    );
  }

  const profile = getCountryProfile(boot.settings.country);
  // 서버에 저장되어 다른 기기(사장님앱 등)에서 보이는 문구는 매장 기준 언어로 쓴다
  const baseLang = storeBaseLang(boot.settings.country);
  const zoneNames = [...new Set(boot.tables.map((t) => t.zoneName))];
  const zones = [...zoneNames, 'ALL'];
  const effectiveSelectedZone =
    selectedZone === 'ALL' ? 'ALL' : zoneNames.includes(selectedZone) ? selectedZone : (zoneNames[0] ?? 'ALL');

  // 실제 매장 계산대가 허브에 못 붙었다 — 견본으로 열지 않고 연결 창을 닫을 수 없게 둔다
  const hubBlocked = !boot.connectedToHub && !boot.offlinePreview;
  const hubModalOverlay =
    ((boot.connectionFailure && !dismissedDisconnect) || showHubModal || hubBlocked) && (
      <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-xs flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-3xl bg-slate-900 border border-slate-700 p-6 shadow-2xl space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-extrabold text-white">
              {t(boot.connectedToHub ? 'main.hub.remembered' : 'main.hub.cannotConnect', lang)}
            </h2>
            {!hubBlocked && (
              <button
                type="button"
                onClick={() => {
                  setShowHubModal(false);
                  setDismissedDisconnect(true);
                }}
                className="text-xs text-slate-400 hover:text-white px-2 py-1"
              >
                {t('main.hub.close', lang)}
              </button>
            )}
          </div>
          {hubBlocked && <p className="text-sm font-bold text-amber-200 leading-relaxed">{t('main.hub.blocked', lang)}</p>}

          {boot.pinnedHub && (
            <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs space-y-1 font-mono text-slate-300">
              <div>{t('main.hub.ip', lang)} : {boot.pinnedHub.fixedHubUrl}</div>
              <div>{t('main.hub.uid', lang)} : {boot.pinnedHub.hubUid || '-'}</div>
              <div>{t('main.hub.mac', lang)} : {boot.pinnedHub.macAddresses.join(', ') || '-'}</div>
              <div>{t('main.hub.mdns', lang)} : {boot.pinnedHub.mdnsHostname || '-'}</div>
            </div>
          )}

          {boot.connectionFailure && (
            <div className="p-3.5 rounded-2xl bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200 space-y-1.5">
              <div className="font-extrabold">{t('main.hub.stages', lang)}</div>
              {boot.connectionFailure.triedStageTexts.map((st, idx) => (
                <div key={idx} className="text-[11px]">
                  • {localizeText(st, lang)}
                </div>
              ))}
              <div className="pt-1 text-[11px] text-amber-300">
                {t('main.hub.checkPower', lang)}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-400">
              {t('main.hub.manualLabel', lang)}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualHubInput}
                onChange={(e) => setManualHubInput(e.target.value)}
                placeholder={t('main.hub.manualPh', lang)}
                className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
              />
              <button
                type="button"
                disabled={reconnecting}
                onClick={async () => {
                  if (!manualHubInput.trim()) return;
                  setReconnecting(true);
                  try {
                    const next = await posApi.manualConnectHub(manualHubInput);
                    setBoot(next);
                    setShowHubModal(false);
                    setDismissedDisconnect(false);
                    showToast(t('main.hub.connected', lang, { url: next.hubUrl ?? '' }));
                  } catch (e) {
                    setLoginError((e as Error).message);
                  } finally {
                    setReconnecting(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-extrabold"
              >
                {t('main.hub.connect', lang)}
              </button>
            </div>
          </div>

          <div className="flex justify-between pt-2">
            <button
              type="button"
              disabled={reconnecting}
              onClick={async () => {
                setReconnecting(true);
                await refreshBootstrap(true);
                setReconnecting(false);
              }}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold"
            >
              {t(reconnecting ? 'main.hub.tracking' : 'main.hub.retry', lang)}
            </button>
            {!boot.connectedToHub && boot.offlinePreview && (
              <button
                type="button"
                onClick={() => setDismissedDisconnect(true)}
                className="px-3 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold"
              >
                {t('main.hub.offlinePreview', lang)}
              </button>
            )}
          </div>
        </div>
      </div>
    );

  // 1. 사원 PIN 로그인 게이트
  if (!cashier) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center gap-4 p-6">
        {hubModalOverlay}
        {boot.networkChange && (
          <div className="w-full max-w-3xl">
            <NetworkChangeBanner notice={boot.networkChange} lang={lang} />
          </div>
        )}
        <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-7 shadow-2xl space-y-4">
          {/* 위 줄: 제품 표시 · 언어 · 연결 상태, 아래 줄: 매장 이름(길어도 한 줄을 다 쓴다) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-emerald-400 tracking-wider">POSCRAFT LITE</span>
              <div className="flex items-center gap-2 shrink-0">
                <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={setLang} theme="dark" />
                <button
                  type="button"
                  onClick={() => {
                    setManualHubInput(boot.hubUrl ?? '');
                    setShowHubModal(true);
                  }}
                  className={`text-[11px] px-2.5 py-1 rounded-full font-bold whitespace-nowrap ${
                    boot.connectedToHub ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/25 text-rose-200'
                  }`}
                >
                  {t(boot.connectedToHub ? 'main.login.connected' : 'main.login.disconnected', lang)}
                </button>
              </div>
            </div>
            <div>
              <h1 className="text-2xl font-extrabold break-words">{boot.settings.storeName}</h1>
              <p className="text-xs text-slate-400 mt-0.5">{tr('pos.login', lang)}</p>
            </div>
          </div>

          {pinChange ? (
            <div className="space-y-3">
              <div>
                <h2 className="text-base font-extrabold text-amber-300">🔑 {tr('pinChange.title', lang)} — {pinChange.empNo}</h2>
                <p className="text-xs text-slate-300 leading-relaxed mt-1">{tr(pinChange.voluntary ? 'pinChange.voluntaryDesc' : 'pinChange.desc', lang)}</p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('pinChange.newPin', lang)}</label>
                <input
                  type="password"
                  inputMode="none"
                  maxLength={6}
                  autoComplete="new-password"
                  value={newPinInput}
                  onFocus={() => setLoginField('new')}
                  onChange={(e) => setNewPinInput(e.target.value)}
                  className={`${loginFieldClass('new')} tracking-widest`}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('pinChange.confirm', lang)}</label>
                <input
                  type="password"
                  inputMode="none"
                  maxLength={6}
                  autoComplete="new-password"
                  value={newPinConfirm}
                  onFocus={() => setLoginField('confirm')}
                  onChange={(e) => setNewPinConfirm(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleChangePin()}
                  className={`${loginFieldClass('confirm')} tracking-widest`}
                />
                <p className="text-[11px] text-slate-500 mt-1">{tr('pinChange.rule', lang)}</p>
              </div>
            </div>
          ) : (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">{t('main.login.empNo', lang)}</label>
              {/* inputMode="none": 화면 키패드를 쓰므로 운영체제 터치 키보드는 띄우지 않는다 (실제 키보드 입력은 그대로) */}
              <input
                type="text"
                inputMode="none"
                autoFocus
                value={empNoInput}
                onFocus={() => setLoginField('emp')}
                onChange={(e) => setEmpNoInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && pinInputRef.current?.focus()}
                className={loginFieldClass('emp')}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">{t('main.login.pin', lang)}</label>
              <input
                ref={pinInputRef}
                type="password"
                inputMode="none"
                value={pinInput}
                onFocus={() => setLoginField('pin')}
                onChange={(e) => setPinInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleLogin()}
                className={`${loginFieldClass('pin')} tracking-widest`}
              />
            </div>
            {authStatus?.initialPinPending && (
              <p className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] text-amber-100 leading-relaxed">
                {tr('pinChange.firstRunHint', lang)}
              </p>
            )}
            {/* 기본 계정 빠른 입력은 허브 없는 데모와 미리보기 허브에서만 보인다 */}
            {(!boot.connectedToHub || authStatus?.defaultPinsAllowed) && (
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setEmpNoInput('0001');
                  setPinInput('000000');
                }}
                className="py-1.5 rounded-lg bg-slate-800 text-[11px] font-bold text-slate-300"
              >
                {t('main.login.quickOwner', lang)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmpNoInput('1001');
                  setPinInput('111111');
                }}
                className="py-1.5 rounded-lg bg-slate-800 text-[11px] font-bold text-slate-300"
              >
                {t('main.login.quickManager', lang)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmpNoInput('1002');
                  setPinInput('222222');
                }}
                className="py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/30 text-[11px] font-bold text-amber-200"
              >
                {t('main.login.quickCashier', lang)}
              </button>
            </div>
            )}
          </div>
          )}

          <PinKeypad onKey={pressLoginKey} />

          {loginError && (
            <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 font-semibold">
              {loginError}
            </div>
          )}

          <button
            type="button"
            onClick={() => void (pinChange ? handleChangePin() : handleLogin())}
            className="w-full py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-base"
          >
            {tr(pinChange ? 'pinChange.submit' : 'pos.login', lang)}
          </button>
          {!pinChange && boot.connectedToHub && (
            <button
              type="button"
              onClick={openVoluntaryPinChange}
              className="w-full py-1.5 text-xs font-bold text-slate-400 hover:text-slate-200 underline underline-offset-4"
            >
              {tr('pinChange.voluntaryLink', lang)}
            </button>
          )}
          {pinChange && (
            <button
              type="button"
              onClick={() => {
                setPinChange(null);
                setLoginError(null);
                setLoginField('pin');
              }}
              className="w-full py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-sm"
            >
              {tr('pinChange.cancel', lang)}
            </button>
          )}
          <p className="text-center text-[11px] text-slate-500 pt-1">{CREDIT_LINE}</p>
        </div>
      </div>
    );
  }

  // 상품 클릭 처리 (품절 편집 모드 vs 옵션 팝업 vs 즉시 장바구니 추가)
  const handleProductTileClick = async (prod: ProductDto) => {
    if (soldOutEditMode) {
      await posApi.toggleSoldOut(prod.productId, !prod.soldOutYn);
      await refreshBootstrap(true);
      showToast(`${prod.name}: ${t(!prod.soldOutYn ? 'main.soldOutSet' : 'main.soldOutCleared', lang)}`);
      return;
    }
    if (prod.soldOutYn) {
      showToast(t('main.soldOutNow', lang));
      return;
    }
    let groupIds: string[] = [];
    try {
      groupIds = JSON.parse(prod.optionGroupIdsJson) as string[];
    } catch {
      groupIds = [];
    }
    const linkedGroups = boot.optionGroups.filter((g) => groupIds.includes(g.groupId));
    if (linkedGroups.length > 0) {
      setOptionTargetProduct(prod);
      return;
    }

    setDraftCart((prev) => {
      const hit = prev.find((d) => d.productId === prod.productId && !d.optionsSummary && !d.memo);
      if (hit) {
        return prev.map((d) => (d.draftId === hit.draftId ? { ...d, qty: d.qty + 1 } : d));
      }
      return [
        ...prev,
        {
          draftId: `DR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          productId: prod.productId,
          productName: pickLocalizedName(prod.name, prod.nameI18nJson, lang),
          unitPrice: prod.price,
          optionExtraPrice: 0,
          optionsSummary: '',
          qty: 1,
          lineDiscount: 0,
          isComplimentary: false,
          taxCategory: prod.taxCategory as ProductTaxCategory,
          memo: '',
        },
      ];
    });
  };

  const handleSendToKitchenOrHold = async (holdOnly = false) => {
    if (draftCart.length === 0) return;
    try {
      await posApi.submitOrder({
        tableId: holdOnly ? null : selectedTableId,
        serviceType,
        holdOnly,
        lines: draftCart.map((d) => ({
          productId: d.productId,
          qty: d.qty,
          optionExtraPrice: d.optionExtraPrice,
          optionsSummary: d.optionsSummary,
          lineDiscount: d.lineDiscount,
          isComplimentary: d.isComplimentary,
          memo: d.memo,
          approvalId: d.isComplimentary ? d.approvalId : undefined,
          takeout: Boolean(d.takeout),
        })),
      });
      setDraftCart([]);
      await refreshBootstrap(true);
      showToast(t(holdOnly ? 'main.heldSaved' : 'main.sentKitchen', lang));
      if (!holdOnly && boot.settings.operationMode === 'POSTPAID') {
        setActiveTab('TABLES');
      }
    } catch (e) {
      showToast(t('common.errorPrefix', lang, { msg: (e as Error).message }));
    }
  };

  const handleTableCardClick = async (tableId: string) => {
    if (moveSourceTableId) {
      try {
        const res = await posApi.moveOrMergeTable(moveSourceTableId, tableId);
        setMoveSourceTableId(null);
        await refreshBootstrap(true);
        showToast(t(res.action === 'MOVED' ? 'main.tableMoved' : 'main.tableMerged', lang));
      } catch (e) {
        setMoveSourceTableId(null);
        showToast((e as Error).message);
      }
      return;
    }
    setSelectedTableId(tableId);
    setActiveHeldTicketId(null);
    setServiceType('DINE_IN');
    setDraftCart([]);
    setActiveTab('ORDER');
  };

  const visibleProducts = boot.products.filter((p) => {
    if (p.channelVisibilityJson) {
      try {
        const chs = JSON.parse(p.channelVisibilityJson) as string[];
        if (chs.length > 0 && !chs.includes('POS')) return false;
      } catch {
        // ignore
      }
    }
    if (selectedCategoryId !== 'ALL' && p.categoryId !== selectedCategoryId) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      (p.code ?? '').toLowerCase().includes(q) ||
      pickLocalizedName(p.name, p.nameI18nJson, lang).toLowerCase().includes(q)
    );
  });

  const cdpItems = [
    ...(currentTableTicket?.lines ?? [])
      .filter((l) => l.status === 'ACTIVE')
      .map((l) => ({ name: l.productName, qty: l.qty, amount: (l.unitPrice + l.optionExtraPrice) * l.qty })),
    ...draftCart.map((d) => ({ name: d.productName, qty: d.qty, amount: (d.unitPrice + d.optionExtraPrice) * d.qty })),
  ];

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-950 text-slate-100 select-none">
      {/* 결제 테스트 모드 고정 경고 배너 */}
      {boot.settings.paymentTestMode !== 'OFF' && (
        <div className="bg-amber-500 text-slate-950 text-center text-xs font-extrabold py-1.5 tracking-wide">
          ⚠️ {tr('payment.testBanner', lang)} ({boot.settings.paymentTestMode})
        </div>
      )}

      {/* 상단 네비게이션 헤더 */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 bg-slate-900 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 font-black text-sm">
            PL
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold">{boot.settings.storeName}</h1>
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800 text-emerald-300 font-bold">
                {boot.settings.operationMode === 'POSTPAID' ? tr('mode.postpaid', lang) : tr('mode.prepaid', lang)}
              </span>
              {POS_DEVICE_MODE === 'SUB_POS' && (
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-sky-500/20 text-sky-300 border border-sky-500/40 font-bold">
                  {t('main.subPosBadge', lang)}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {t('main.staffLine', lang, {
                name: cashier.name,
                role: cashier.roleName ?? t(cashier.isAdmin ? 'main.roleOwner' : 'main.roleStaff', lang),
                date: boot.currentDay?.saleDate ?? t('main.notOpened', lang),
                status: t(boot.currentDay?.status === 'OPEN' ? 'main.dayOpen' : 'main.notOpened', lang),
              })}
            </p>
          </div>
        </div>

        {/* 메인 탭 전환 */}
        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
          {boot.settings.operationMode === 'POSTPAID' && (
            <button
              type="button"
              onClick={() => setActiveTab('TABLES')}
              className={`px-4 py-2.5 rounded-lg text-sm font-extrabold ${
                activeTab === 'TABLES' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              🪑 {tr('pos.tables', lang)} ({boot.openTickets.filter((t) => t.ticket.status === 'OPEN').length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('ORDER')}
            className={`px-4 py-2.5 rounded-lg text-sm font-extrabold ${
              activeTab === 'ORDER' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            🍽️ {tr('pos.order', lang)}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('RECEIPTS')}
            className={`px-4 py-2.5 rounded-lg text-sm font-extrabold ${
              activeTab === 'RECEIPTS' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            🧾 {tr('pos.receipts', lang)}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('CLOSING')}
            className={`px-4 py-2.5 rounded-lg text-sm font-extrabold ${
              activeTab === 'CLOSING' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            💰 {tr('pos.closing', lang)}
          </button>
        </div>

        {/* 프린터 설정 + 국기+언어 선택박스 + 로그아웃 */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowPrinterSetup(true)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200"
          >
            {t('main.printerSetup', lang)}
          </button>
          <LangSelectBox
            value={lang}
            langOrder={boot.langOrder}
            onChange={(next) => {
              setLang(next);
              // 로그인한 사원이 언어를 바꾸면 그 사원 계정에 남긴다
              void posApi.saveMyLang(next).catch(() => undefined);
            }}
            theme="dark"
          />
          <button
            type="button"
            onClick={() => {
              void posApi.logout();
              setCashier(null);
            }}
            className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-rose-500/30 text-xs font-bold text-slate-300"
            title={t('hdr.logout', lang)}
            aria-label={t('hdr.logout', lang)}
          >
            <LogoutIcon />
          </button>
        </div>
      </header>

      {boot.networkChange && (
        <div className="px-5 pt-3">
          <NetworkChangeBanner notice={boot.networkChange} lang={lang} />
        </div>
      )}

      {/* 미개점 상태일 때 상단 즉시 개점 바 */}
      {(!boot.currentDay || boot.currentDay.status !== 'OPEN') && (
        <div className="bg-indigo-950/80 border-b border-indigo-500/40 px-6 py-2.5 flex items-center justify-between">
          <span className="text-xs font-bold text-indigo-200">
            {t('main.openDayBar', lang)}
          </span>
          <div className="flex items-center gap-2">
            <input
              type="number"
              value={openCashInput}
              onChange={(e) => setOpenCashInput(e.target.value)}
              className="w-36 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1 text-xs font-bold"
            />
            <button
              type="button"
              onClick={() => void handleOpenDayPrompt()}
              className="px-4 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-extrabold"
            >
              {tr('pos.openDay', lang)}
            </button>
          </div>
        </div>
      )}

      {/* 자동 출력 실패 — 전표 · 영수증이 안 나갔다는 것을 [확인] 전까지 보여 준다 */}
      {printFailures.length > 0 && (
        <div className="fixed top-16 right-4 z-50 w-96 rounded-2xl bg-rose-700 text-white shadow-2xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-black">{t('main.printFailedTitle', lang)}</span>
            <button type="button" onClick={() => setPrintFailures([])} className="px-3 py-1 rounded-lg bg-white/20 text-xs font-extrabold">
              {t('main.printFailedOk', lang)}
            </button>
          </div>
          {printFailures.map((f) => (
            <div key={`${f.at}-${f.ref}`} className="text-xs font-bold leading-snug">
              {t(f.kind === 'KITCHEN' ? 'main.printFailedKitchen' : 'main.printFailedReceipt', lang, { printer: f.printerName, ref: f.ref, error: f.error })}
            </div>
          ))}
        </div>
      )}

      {/* 옮긴 직후 옛 테이블에서 열린 새 주문 — 옮기기와 겹친 추가 주문일 수 있다 */}
      {moveNotices.length > 0 && (
        <div className="fixed top-16 left-4 z-50 w-96 rounded-2xl bg-amber-500 text-slate-950 shadow-2xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-black">{t('main.afterMoveTitle', lang)}</span>
            <button type="button" onClick={() => setMoveNotices([])} className="px-3 py-1 rounded-lg bg-black/20 text-xs font-extrabold">
              {t('main.printFailedOk', lang)}
            </button>
          </div>
          {moveNotices.map((n) => (
            <div key={`${n.at}-${n.ticketId}`} className="text-xs font-bold leading-snug">
              {t('main.afterMoveBody', lang, { from: tableDisplayName(n.tableLabel, lang), to: tableDisplayName(n.movedToLabel, lang) })}
            </div>
          ))}
        </div>
      )}

      {/* 토스트 알림 */}
      {paidNotice && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 pl-5 pr-2 py-2 rounded-full bg-emerald-500 text-slate-950 text-xs font-extrabold shadow-xl">
          <span>{paidNotice.text}</span>
          <button
            type="button"
            onClick={() => {
              const { receiptId } = paidNotice;
              setPaidNotice(null);
              void posApi
                .printReceipt(receiptId, false)
                .then((res) =>
                  showToast(
                    res.ok
                      ? t('refund.printSent', lang, { mode: res.mode, target: res.target ?? '' })
                      : t('refund.printError', lang, { msg: res.error ?? t('refund.checkConnection', lang) }),
                  ),
                )
                .catch((e: Error) => showToast(`⚠️ ${e.message}`));
            }}
            className="px-3 py-1.5 rounded-full bg-slate-950/85 text-emerald-300 hover:bg-slate-950"
          >
            {t('refund.reprint', lang)}
          </button>
        </div>
      )}
      {toastMsg && (
        <div className={`fixed ${paidNotice ? 'top-28' : 'top-16'} left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full bg-emerald-500 text-slate-950 text-xs font-extrabold shadow-xl`}>
          {toastMsg}
        </div>
      )}

      {/* 탭 1: 후불형 매장 테이블 홀 화면 */}
      {activeTab === 'TABLES' && (
        <main className="flex-1 min-h-0 p-6 flex flex-col justify-between space-y-5 overflow-y-auto">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {zones.map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setSelectedZone(z)}
                    className={`px-4 py-2 rounded-xl text-xs font-extrabold ${
                      effectiveSelectedZone === z
                        ? 'bg-slate-100 text-slate-950'
                        : 'bg-slate-900 border border-slate-800 text-slate-300'
                    }`}
                  >
                    {z === 'ALL' ? t('tables.listAll', lang) : t('tables.floorPlan', lang, { zone: z })}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                {moveSourceTableId ? (
                  <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-extrabold">
                    <span>{t('tables.moveTarget', lang, { source: moveSourceTableId })}</span>
                    <button type="button" onClick={() => setMoveSourceTableId(null)} className="underline ml-2">
                      {t('common.cancel', lang)}
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-slate-400">{t('tables.moveHint', lang)}</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTableId(null);
                    setActiveHeldTicketId(null);
                    setServiceType('TAKEOUT');
                    setDraftCart([]);
                    setActiveTab('ORDER');
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold"
                >
                  {t('tables.takeoutShortcut', lang, { takeout: tr('pos.takeout', lang) })}
                </button>
              </div>
            </div>

            {(() => {
              const floorCfg = parseTableOrderConfig(boot.settings.tableOrderConfigJson);

              // 구역 평면도 모드: 관리자에서 설정한 2D 바둑판 좌표(빈 복도 + 구조물 아이콘 포함 · 좌표 충돌/누락 0건 보장)
              if (effectiveSelectedZone !== 'ALL') {
                const rawZoneTables = boot.tables.filter((tb) => tb.zoneName === effectiveSelectedZone);
                const rawZoneFixtures = floorCfg.floorFixtures.filter((f) => f.zoneName === effectiveSelectedZone);
                const resolved = resolveFloorGridLayout(
                  rawZoneTables,
                  rawZoneFixtures,
                  floorCfg.gridCols,
                  floorCfg.gridRows,
                );

                return (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: `repeat(${resolved.cols}, minmax(130px, 1fr))`,
                      gap: '12px',
                    }}
                  >
                    {Array.from({ length: resolved.rows }).map((_, rIdx) =>
                      Array.from({ length: resolved.cols }).map((__, cIdx) => {
                        const tb = resolved.placedTables.find((t) => t.gridX === cIdx && t.gridY === rIdx);
                        const fx = resolved.placedFixtures.find((f) => f.gridX === cIdx && f.gridY === rIdx);

                        if (!tb && !fx) {
                          return <div key={`empty-${cIdx}-${rIdx}`} className="min-h-32 rounded-2xl border border-dashed border-slate-900/60" />;
                        }
                        if (!tb && fx) {
                          return (
                            <div
                              key={fx.id}
                              className="min-h-32 rounded-2xl border border-dashed border-slate-700 bg-slate-900/50 flex flex-col items-center justify-center text-slate-300 text-xs font-bold gap-1"
                            >
                              <span className="text-lg">{FIXTURE_ICON_MAP[fx.kind] ?? '📍'}</span>
                              <span>{fx.label}</span>
                            </div>
                          );
                        }
                        const openTkt = boot.openTickets.find(
                          (t) => t.ticket.tableId === tb!.tableId && t.ticket.status === 'OPEN',
                        );
                        const activeLines = (openTkt?.lines ?? []).filter((l) => l.status === 'ACTIVE');
                        const elapsedMin = openTkt
                          ? Math.max(1, Math.floor((Date.now() - Date.parse(openTkt.ticket.createdAt)) / 60_000))
                          : 0;

                        return (
                          <div
                            key={tb!.tableId}
                            onClick={() => void handleTableCardClick(tb!.tableId)}
                            className={`p-3.5 border transition cursor-pointer flex flex-col justify-between min-h-32 ${
                              tb!.shape === 'ROUND' ? 'rounded-3xl' : 'rounded-2xl'
                            } ${
                              openTkt
                                ? 'bg-emerald-950/45 border-emerald-500/70 hover:border-emerald-400'
                                : tb!.shape === 'WIDE'
                                  ? 'bg-amber-950/20 border-amber-500/40 hover:border-amber-400'
                                  : 'bg-slate-900/85 border-slate-800 hover:border-slate-600'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between">
                                <span className="text-base font-extrabold">{tableDisplayName(tb!.label, lang)}</span>
                                <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                                  {t('tables.seats', lang, { n: tb!.seats })}
                                </span>
                              </div>
                              {openTkt ? (
                                <div className="mt-1.5 space-y-0.5 text-xs text-slate-300">
                                  {activeLines.slice(0, 2).map((l) => (
                                    <div key={l.lineId} className="truncate">
                                      • {l.productName} × {l.qty}
                                    </div>
                                  ))}
                                  {activeLines.length > 2 && (
                                    <div className="text-[11px] text-slate-400">{t('tables.more', lang, { n: activeLines.length - 2 })}</div>
                                  )}
                                </div>
                              ) : (
                                <p className="text-xs text-slate-500 mt-3">{t('tables.empty', lang)}</p>
                              )}
                            </div>
                            {openTkt && (
                              <div className="pt-2 mt-2 border-t border-emerald-500/20 flex items-center justify-between">
                                <span className="text-sm font-extrabold text-emerald-400">
                                  {profile.currencySymbol} {openTkt.bill.total.toLocaleString()}
                                </span>
                                <div className="flex items-center gap-1">
                                  <span className="text-xs text-slate-400">{t('tables.minutes', lang, { n: elapsedMin })}</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setMoveSourceTableId(tb!.tableId);
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-xs font-bold whitespace-nowrap"
                                  >
                                    {t('tables.moveMerge', lang)}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      }),
                    )}
                  </div>
                );
              }

              return (
                <div className="grid grid-cols-4 gap-4">
                  {boot.tables.map((tb) => {
                    const openTkt = boot.openTickets.find((t) => t.ticket.tableId === tb.tableId && t.ticket.status === 'OPEN');
                    const activeLines = (openTkt?.lines ?? []).filter((l) => l.status === 'ACTIVE');
                    const elapsedMin = openTkt
                      ? Math.max(1, Math.floor((Date.now() - Date.parse(openTkt.ticket.createdAt)) / 60_000))
                      : 0;

                    return (
                      <div
                        key={tb.tableId}
                        onClick={() => void handleTableCardClick(tb.tableId)}
                        className={`rounded-2xl p-4 border transition cursor-pointer flex flex-col justify-between min-h-36 ${
                          openTkt
                            ? 'bg-emerald-950/40 border-emerald-500/60 hover:border-emerald-400'
                            : 'bg-slate-900/80 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between">
                            <span className="text-base font-extrabold">{tableDisplayName(tb.label, lang)}</span>
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                              {tb.zoneName} · {t('tables.seats', lang, { n: tb.seats })}
                            </span>
                          </div>
                          {openTkt ? (
                            <div className="mt-2 space-y-1 text-xs text-slate-300">
                              {activeLines.slice(0, 2).map((l) => (
                                <div key={l.lineId} className="truncate">
                                  • {l.productName} × {l.qty}
                                </div>
                              ))}
                              {activeLines.length > 2 && (
                                <div className="text-[11px] text-slate-400">{t('tables.more', lang, { n: activeLines.length - 2 })}</div>
                              )}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-500 mt-4">{t('tables.empty', lang)}</p>
                          )}
                        </div>

                        {openTkt && (
                          <div className="pt-2 mt-2 border-t border-emerald-500/20 flex items-center justify-between">
                            <span className="text-sm font-extrabold text-emerald-400">
                              {profile.currencySymbol} {openTkt.bill.total.toLocaleString()}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs text-slate-400">{t('tables.minutes', lang, { n: elapsedMin })}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMoveSourceTableId(tb.tableId);
                                }}
                                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-xs font-bold whitespace-nowrap"
                              >
                                {t('tables.moveMerge', lang)}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </main>
      )}

      {/* 탭 2: 주문 · 카탈로그 · 장바구니 워크스페이스 */}
      {activeTab === 'ORDER' && (
        <main className="flex-1 min-h-0 grid grid-cols-12 grid-rows-[minmax(0,1fr)] gap-5 p-5 overflow-hidden">
          {/* 좌측 8컬럼: 카테고리 + 검색 + 품절토글 + 상품 타일 그리드 */}
          <section className="col-span-8 min-h-0 rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col overflow-hidden space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId('ALL')}
                  className={`px-4 py-2.5 rounded-xl text-sm font-extrabold ${
                    selectedCategoryId === 'ALL' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {t('order.allMenu', lang)}
                </button>
                {boot.categories.map((cat) => (
                  <button
                    key={cat.categoryId}
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.categoryId)}
                    className={`px-4 py-2.5 rounded-xl text-sm font-extrabold ${
                      selectedCategoryId === cat.categoryId
                        ? 'bg-emerald-500 text-slate-950'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {pickLocalizedName(cat.name, cat.nameI18nJson, lang)}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('order.searchPh', lang)}
                  className="w-40 rounded-xl bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setSoldOutEditMode(!soldOutEditMode)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    soldOutEditMode ? 'bg-rose-500 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {t(soldOutEditMode ? 'order.soldOutModeOn' : 'order.soldOutManage', lang)}
                </button>
              </div>
            </div>

            {/* 선불 보류(Hold) 주문 복원 바 */}
            {heldTickets.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto py-1">
                <span className="text-xs font-bold text-amber-300 shrink-0">{t('order.heldOrders', lang, { n: heldTickets.length })}</span>
                {heldTickets.map((ht, i) => (
                  <button
                    key={ht.ticket.ticketId}
                    type="button"
                    onClick={() => {
                      setSelectedTableId(null);
                      setActiveHeldTicketId(ht.ticket.ticketId);
                      setDraftCart([]);
                    }}
                    className={`px-3 py-1 rounded-lg text-xs font-bold shrink-0 ${
                      activeHeldTicketId === ht.ticket.ticketId
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-slate-800 text-amber-200'
                    }`}
                  >
                    {t('order.heldItem', lang, { n: i + 1, amount: `${profile.currencySymbol}${ht.bill.total.toLocaleString()}` })}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-3 gap-3 content-start">
              {visibleProducts.map((prod) => {
                const thumb = resolvePosMediaUrl(prod.imageUrl);
                let labels: string[] = [];
                try {
                  labels = prod.labelsJson ? (JSON.parse(prod.labelsJson) as string[]) : [];
                } catch {
                  labels = [];
                }
                const tileHex =
                  PRODUCT_TILE_COLORS.find((tc) => tc.code === prod.tileColor)?.hex ?? '#334155';
                return (
                  <button
                    key={prod.productId}
                    type="button"
                    onClick={() => void handleProductTileClick(prod)}
                    style={!prod.soldOutYn && prod.tileColor && prod.tileColor !== 'slate' ? { borderTopColor: tileHex, borderTopWidth: '3px' } : undefined}
                    className={`rounded-2xl p-3 border text-left transition flex flex-col justify-between min-h-32 ${
                      prod.soldOutYn
                        ? 'bg-slate-950/40 border-rose-500/40 opacity-60'
                        : 'bg-slate-800/70 border-slate-700 hover:border-emerald-400 active:scale-[0.99]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {thumb && (
                        <img
                          src={thumb}
                          alt=""
                          loading="lazy"
                          className="h-14 w-14 rounded-xl object-cover border border-slate-700 shrink-0"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-1">
                          <span className="text-base font-extrabold leading-snug line-clamp-2">
                            {pickLocalizedName(prod.name, prod.nameI18nJson, lang)}
                          </span>
                          {prod.soldOutYn && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500 text-white text-[10px] font-extrabold shrink-0">
                              {tr('pos.soldOut', lang)}
                            </span>
                          )}
                        </div>
                        {labels.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {labels.slice(0, 2).map((lb) => {
                              const r = resolveProductLabel(lb, lang);
                              return (
                                <span
                                  key={lb}
                                  style={{ backgroundColor: r.color }}
                                  className="px-1.5 py-0.5 rounded text-[11px] font-bold text-white"
                                >
                                  {r.text}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between">
                      <span className="text-lg font-extrabold text-emerald-400">
                        {profile.currencySymbol} {prod.price.toLocaleString()}
                      </span>
                      {soldOutEditMode && (
                        <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-900 text-slate-400">
                          {prod.stationCode}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 우측 4컬럼: 현재 테이블/호출 주문 내역 및 합계 액션 */}
          <aside className="col-span-4 min-h-0 rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col overflow-hidden">
            <div className="shrink-0 flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h2 className="text-base font-extrabold">
                  {selectedTableId
                    ? tableDisplayName(boot.tables.find((tb) => tb.tableId === selectedTableId)?.label, lang) ||
                      t('order.tableTitle', lang, { table: selectedTableId })
                    : activeHeldTicketId
                      ? t('order.heldLoaded', lang)
                      : boot.settings.operationMode === 'PREPAID'
                        ? t('order.prepaidCounter', lang)
                        : tr('pos.takeout', lang)}
                </h2>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  disabled={dineInLocked}
                  title={dineInLocked ? t('order.dineInNeedsTable', lang) : undefined}
                  onClick={() => setServiceType('DINE_IN')}
                  className={`px-3.5 py-2 rounded-lg text-sm font-bold disabled:opacity-30 disabled:cursor-not-allowed ${
                    serviceType === 'DINE_IN' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {tr('pos.dineIn', lang)}
                </button>
                <button
                  type="button"
                  onClick={() => setServiceType('TAKEOUT')}
                  className={`px-3.5 py-2 rounded-lg text-sm font-bold ${
                    serviceType === 'TAKEOUT' ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {tr('pos.takeout', lang)}
                </button>
              </div>
            </div>

            {/* 주문 라인 스크롤 영역 */}
            <div className="flex-1 min-h-0 overflow-y-auto py-3 space-y-2">
              {/* 이미 주방 전송된 기존 라인 */}
              {(currentTableTicket?.lines ?? [])
                .filter((l) => l.status === 'ACTIVE')
                .map((l) => {
                  const paid = Boolean(l.paidReceiptId);
                  const picked = splitSel.includes(l.lineId);
                  return (
                  <div
                    key={l.lineId}
                    onClick={() => {
                      if (!splitMode || paid) return;
                      setSplitSel((prev) => (prev.includes(l.lineId) ? prev.filter((x) => x !== l.lineId) : [...prev, l.lineId]));
                    }}
                    className={`p-3 rounded-xl border text-sm ${
                      paid
                        ? 'bg-slate-950/40 border-slate-800 opacity-60'
                        : splitMode && picked
                          ? 'bg-emerald-950/60 border-emerald-500 cursor-pointer'
                          : splitMode
                            ? 'bg-slate-950/80 border-slate-700 cursor-pointer'
                            : 'bg-slate-950/80 border-slate-800'
                    }`}
                  >
                    <div className="flex justify-between items-center gap-2">
                      <span className="min-w-0 font-bold text-slate-200">
                        {splitMode && !paid && <span className="mr-1.5">{picked ? '☑' : '☐'}</span>}
                        {t('order.sentLine', lang, { round: l.roundNo })} {l.productName} × {l.qty}
                        {l.takeoutYn && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-500/25 text-indigo-200 text-[10px] font-extrabold">{t('order.takeoutTag', lang)}</span>
                        )}
                        {paid && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-200 text-[10px] font-extrabold">{t('order.paidTag', lang)}</span>
                        )}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-bold whitespace-nowrap">
                          {profile.currencySymbol} {((l.unitPrice + l.optionExtraPrice) * l.qty).toLocaleString()}
                        </span>
                        {/* 테이블 주문 안에서 포장해 가는 품목 표시 (결제 전 품목만) */}
                        {!paid && !splitMode && currentTableTicket?.ticket.tableId && currentTableTicket.ticket.serviceType === 'DINE_IN' && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await posApi.setLineTakeout(l.ticketId, l.lineId, !l.takeoutYn);
                                await refreshBootstrap(true);
                              } catch (e) {
                                showToast((e as Error).message);
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-indigo-200 text-xs font-bold whitespace-nowrap"
                          >
                            {l.takeoutYn ? t('order.makeDineIn', lang) : t('order.makeTakeout', lang)}
                          </button>
                        )}
                        {!paid && !splitMode && hasPerm('LINE_VOID') && (
                          <button
                            type="button"
                            onClick={async () => {
                              if (confirmVoidLineId !== l.lineId) {
                                setConfirmVoidLineId(l.lineId);
                                return;
                              }
                              setConfirmVoidLineId(null);
                              await posApi.voidLine(l.ticketId, l.lineId);
                              await refreshBootstrap(true);
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap ${
                              confirmVoidLineId === l.lineId ? 'bg-rose-600 text-white animate-pulse' : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {confirmVoidLineId === l.lineId ? t('order.voidConfirm', lang) : t('common.cancel', lang)}
                          </button>
                        )}
                      </div>
                    </div>
                    {l.optionsSummary && <div className="text-xs text-slate-400 mt-0.5">+ {l.optionsSummary}</div>}
                  </div>
                  );
                })}

              {/* 새로 담은 장바구니 라인 */}
              {draftCart.map((d) => (
                <div key={d.draftId} className="p-3 rounded-xl bg-slate-800/80 border border-emerald-500/30 text-xs space-y-1.5">
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="font-bold text-base">{d.productName}</span>
                      {d.isComplimentary && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                          {t('order.complimentary', lang)}
                        </span>
                      )}
                      {d.optionsSummary && <div className="text-xs text-slate-300">+ {d.optionsSummary}</div>}
                      {d.memo && <div className="text-xs text-amber-300">{t('order.memo', lang, { memo: d.memo })}</div>}
                    </div>
                    <span className="font-extrabold text-base text-emerald-300 shrink-0">
                      {profile.currencySymbol}{' '}
                      {(d.isComplimentary ? 0 : (d.unitPrice + d.optionExtraPrice) * d.qty).toLocaleString()}
                    </span>
                  </div>
                  {selectedTableId && serviceType === 'DINE_IN' && (
                    <button
                      type="button"
                      onClick={() => setDraftCart((prev) => prev.map((x) => (x.draftId === d.draftId ? { ...x, takeout: !x.takeout } : x)))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-extrabold ${d.takeout ? 'bg-indigo-500 text-white' : 'bg-slate-900 text-indigo-200'}`}
                    >
                      {d.takeout ? `✓ ${t('order.takeoutTag', lang)}` : t('order.makeTakeout', lang)}
                    </button>
                  )}
                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (!d.isComplimentary && !hasPerm('SERVICE_LINE')) {
                          setPendingServiceDraft(d);
                          return;
                        }
                        setDraftCart((prev) =>
                          prev.map((x) => (x.draftId === d.draftId ? { ...x, isComplimentary: !x.isComplimentary, approvalId: undefined } : x)),
                        );
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 text-xs text-slate-300"
                    >
                      {d.isComplimentary ? t('order.toRegular', lang) : `${t('order.makeComplimentary', lang)}${!hasPerm('SERVICE_LINE') ? ' 📱' : ''}`}
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftCart((prev) =>
                            prev
                              .map((x) => (x.draftId === d.draftId ? { ...x, qty: x.qty - 1 } : x))
                              .filter((x) => x.qty > 0),
                          )
                        }
                        className="h-9 w-9 rounded-lg bg-slate-900 text-lg font-bold"
                      >
                        -
                      </button>
                      <span className="font-extrabold text-base w-7 text-center">{d.qty}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftCart((prev) => prev.map((x) => (x.draftId === d.draftId ? { ...x, qty: x.qty + 1 } : x)))
                        }
                        className="h-9 w-9 rounded-lg bg-slate-900 text-lg font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {combinedCalcLines.length === 0 && (
                <div className="text-xs text-slate-500 text-center py-14">{t('order.emptyHint', lang)}</div>
              )}
            </div>

            {/* 실시간 세금·합계 대사 박스 및 하단 액션 버튼 */}
            <div className="shrink-0 space-y-3 pt-3 border-t border-slate-800">
              {liveBill && (
                <div className="rounded-xl bg-slate-950 p-3.5 border border-slate-800 text-xs space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>{t('order.subtotal', lang)}</span>
                    <span>
                      {profile.currencySymbol} {liveBill.netSubtotal.toLocaleString()}
                    </span>
                  </div>
                  {liveBill.serviceCharge > 0 && (
                    <div className="flex justify-between text-slate-400">
                      <span>{t('order.serviceCharge', lang)}</span>
                      <span>
                        {profile.currencySymbol} {liveBill.serviceCharge.toLocaleString()}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-400">
                    <span>{t('order.tax', lang, { code: boot.activeTaxPreset.rules[0]?.code ?? 'NONE' })}</span>
                    <span>
                      {profile.currencySymbol} {liveBill.taxAmount.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between text-lg font-extrabold text-emerald-400 pt-1.5 border-t border-slate-800">
                    <span>{t('order.total', lang)}</span>
                    <span>
                      {profile.currencySymbol} {liveBill.total.toLocaleString()}
                    </span>
                  </div>
                  {/* 골라서 먼저 결제한 테이블: 전체 합계 · 먼저 결제함 · 남은 금액 */}
                  {(currentTableTicket?.paidAmount ?? 0) > 0 && draftCart.length === 0 && (
                    <>
                      <div className="flex justify-between text-slate-300">
                        <span>{t('order.paidAmount', lang)}</span>
                        <span>
                          − {profile.currencySymbol} {(currentTableTicket?.paidAmount ?? 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between text-base font-extrabold text-amber-300">
                        <span>{t('order.remaining', lang)}</span>
                        <span>
                          {profile.currencySymbol} {(currentTableTicket?.remainingAmount ?? 0).toLocaleString()}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* 골라서 결제 (테이블의 열린 주문 · 새로 담은 메뉴가 없을 때) */}
              {currentTableTicket?.ticket.tableId && currentTableTicket.ticket.status === 'OPEN' && (
                draftCart.length > 0 ? null : !splitMode ? (
                  <button
                    type="button"
                    disabled={currentTableTicket.lines.filter((l) => l.status === 'ACTIVE' && !l.paidReceiptId).length < 2}
                    onClick={() => {
                      setSplitMode(true);
                      setSplitSel([]);
                    }}
                    className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-200 font-extrabold text-xs"
                  >
                    ✂️ {t('order.splitStart', lang)}
                  </button>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSplitMode(false);
                        setSplitSel([]);
                      }}
                      className="py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs"
                    >
                      {t('order.splitCancel', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSplitSel(currentTableTicket.lines.filter((l) => l.status === 'ACTIVE' && !l.paidReceiptId && l.takeoutYn).map((l) => l.lineId))
                      }
                      className="py-2.5 rounded-xl bg-indigo-500/25 text-indigo-100 font-extrabold text-xs"
                    >
                      {t('order.splitPickTakeout', lang)}
                    </button>
                    <button
                      type="button"
                      disabled={splitSel.length === 0}
                      onClick={() => {
                        setPayLineIds(splitSel);
                        setShowPaymentModal(true);
                      }}
                      className="py-2.5 rounded-xl bg-emerald-500 disabled:opacity-40 text-slate-950 font-extrabold text-xs"
                    >
                      {t('order.splitPay', lang, { n: splitSel.length })}
                    </button>
                  </div>
                )
              )}

              <div className="grid grid-cols-2 gap-2">
                {boot.settings.operationMode === 'POSTPAID' && selectedTableId ? (
                  <button
                    type="button"
                    disabled={draftCart.length === 0}
                    onClick={() => void handleSendToKitchenOrHold(false)}
                    className="py-3 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white font-extrabold text-xs"
                  >
                    🍳 {tr('pos.sendKitchen', lang)}
                  </button>
                ) : boot.settings.operationMode === 'POSTPAID' ? null : (
                  // 보류는 선불 매장에만 (후불 매장의 테이블 없는 포장 주문은 바로 결제 — 원본 POS 와 같다)
                  <button
                    type="button"
                    disabled={draftCart.length === 0}
                    onClick={() => void handleSendToKitchenOrHold(true)}
                    className="py-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-300 font-extrabold text-xs"
                  >
                    ⏸️ {tr('pos.hold', lang)}
                  </button>
                )}

                <button
                  type="button"
                  disabled={combinedCalcLines.length === 0 || splitMode}
                  onClick={() => {
                    setPayLineIds(null);
                    setShowPaymentModal(true);
                  }}
                  className={`py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-extrabold text-sm ${
                    dineInLocked ? 'col-span-2' : ''
                  }`}
                >
                  💳 {tr('pos.pay', lang)}
                </button>
              </div>
            </div>
          </aside>
        </main>
      )}

      {/* 탭 3: 영수증 조회 및 전액·부분 반품 */}
      {activeTab === 'RECEIPTS' && (
        <ReceiptsRefundView
          lang={lang}
          settings={boot.settings}
          taxPreset={boot.activeTaxPreset}
          initialReceipt={lastPaidReceipt}
          canRefund={hasPerm('RCPT_REFUND')}
          cashierName={cashier.name}
          onDataChanged={() => void refreshBootstrap(true)}
        />
      )}

      {/* 탭 4: 시재 입출금 및 영업 마감 정산 */}
      {activeTab === 'CLOSING' && (
        <CashAndClosingView
          lang={lang}
          settings={boot.settings}
          cashierName={cashier.name}
          onDayChanged={() => void refreshBootstrap(true)}
        />
      )}

      {/* 옵션 선택 팝업 */}
      {optionTargetProduct && (
        <OptionPickerModal
          product={optionTargetProduct}
          optionGroups={boot.optionGroups.filter((g) => {
            try {
              return (JSON.parse(optionTargetProduct.optionGroupIdsJson) as string[]).includes(g.groupId);
            } catch {
              return false;
            }
          })}
          memoPresets={(() => {
            try {
              return JSON.parse(boot.settings.memoPresetsJson || '[]') as string[];
            } catch {
              return [];
            }
          })()}
          currencySymbol={profile.currencySymbol}
          lang={lang}
          onClose={() => setOptionTargetProduct(null)}
          onConfirm={({ qty, optionExtraPrice, optionsSummary, memo }) => {
            setDraftCart((prev) => [
              ...prev,
              {
                draftId: `DR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                productId: optionTargetProduct.productId,
                productName: pickLocalizedName(optionTargetProduct.name, optionTargetProduct.nameI18nJson, lang),
                unitPrice: optionTargetProduct.price,
                optionExtraPrice,
                optionsSummary,
                qty,
                lineDiscount: 0,
                isComplimentary: false,
                taxCategory: optionTargetProduct.taxCategory as ProductTaxCategory,
                memo,
              },
            ]);
            setOptionTargetProduct(null);
          }}
        />
      )}

      {/* 결제 창 모달 */}
      {showPaymentModal && (
        <PaymentModal
          settings={boot.settings}
          taxPreset={boot.activeTaxPreset}
          lang={lang}
          membershipPolicy={boot.membershipPolicy}
          initialMember={cdpSelectedMember}
          onMemberChanged={setCdpSelectedMember}
          canDiscount={hasPerm('DISCOUNT')}
          isAdmin={cashier.isAdmin}
          tableLabel={
            selectedTableId
              ? (boot.tables.find((tb) => tb.tableId === selectedTableId)?.label ?? selectedTableId)
              : null
          }
          calcLines={combinedCalcLines}
          payLineIds={payLineIds}
          serverQuote={Boolean(currentTableTicket && draftCart.length === 0 && (payLineIds !== null || (currentTableTicket.paidAmount ?? 0) > 0))}
          initialServiceType={serviceType}
          ticketId={currentTableTicket?.ticket.ticketId ?? null}
          tableId={selectedTableId}
          draftPayloadLines={
            draftCart.length > 0
              ? draftCart.map((d) => ({
                  productId: d.productId,
                  qty: d.qty,
                  optionExtraPrice: d.optionExtraPrice,
                  optionsSummary: d.optionsSummary,
                  lineDiscount: d.lineDiscount,
                  isComplimentary: d.isComplimentary,
                  memo: d.memo,
                  approvalId: d.isComplimentary ? d.approvalId : undefined,
                  takeout: Boolean(d.takeout),
                }))
              : undefined
          }
          cashierName={cashier.name}
          onClose={() => setShowPaymentModal(false)}
          onSuccess={(rcp) => {
            setShowPaymentModal(false);
            if (payLineIds !== null) {
              // 골라서 먼저 결제 — 테이블은 그대로 두고 남은 품목은 나갈 때 결제
              setPayLineIds(null);
              setSplitMode(false);
              setSplitSel([]);
              setLastPaidReceipt(rcp);
              void refreshBootstrap(true);
              showPaidNotice(rcp.receipt.receiptId, t('order.splitPaidDone', lang, { no: String(rcp.receipt.receiptNo).padStart(4, '0') }));
              return;
            }
            setDraftCart([]);
            setCdpSelectedMember(null);
            setActiveHeldTicketId(null);
            setSelectedTableId(null);
            setLastPaidReceipt(rcp);
            void refreshBootstrap(true);
            const callLabel = rcp.receipt.callNo ? ` (${t('order.callNoLabel', lang, { no: rcp.receipt.callNo })})` : '';
            showPaidNotice(rcp.receipt.receiptId, `${t('order.paidDone', lang)} #${String(rcp.receipt.receiptNo).padStart(4, '0')}${callLabel}`);
            // 영수증 탭으로 가지 않는다 — 방금 결제한 영수증의 반품 버튼을 잘못 누르는 일을 막는다(원본 POS 와 같음)
            setActiveTab(boot.settings.operationMode === 'PREPAID' ? 'ORDER' : 'TABLES');
          }}
        />
      )}

      {/* 계산대 [프린터 설정] — 이 PC 의 Windows 프린터 등록 · 테스트 출력 · 실패한 주방 전표 다시 보내기 */}
      {showPrinterSetup && <PrinterSetupModal lang={lang} onClose={() => setShowPrinterSetup(false)} />}

      {/* 서비스 증정(무상) 60초 원격 승인 모달 */}
      {pendingServiceDraft && (
        <RemoteApprovalModal
          lang={lang}
          baseLang={baseLang}
          kind="COMPLIMENTARY"
          requiredPerm="SERVICE_LINE"
          title={t('approval.complimentaryTitle', baseLang, { name: pendingServiceDraft.productName, qty: pendingServiceDraft.qty })}
          detail={t('approval.complimentaryDetail', baseLang, { amount: `${profile.currencySymbol}${((pendingServiceDraft.unitPrice + pendingServiceDraft.optionExtraPrice) * pendingServiceDraft.qty).toLocaleString()}` })}
          amount={(pendingServiceDraft.unitPrice + pendingServiceDraft.optionExtraPrice) * pendingServiceDraft.qty}
          currencySymbol={profile.currencySymbol}
          requestedBy={cashier.name}
          tableLabel={
            selectedTableId
              ? (boot.tables.find((tb) => tb.tableId === selectedTableId)?.label ?? selectedTableId)
              : null
          }
          onCancel={() => setPendingServiceDraft(null)}
          onApproved={(decidedBy, approvalId) => {
            const targetId = pendingServiceDraft.draftId;
            setPendingServiceDraft(null);
            setDraftCart((prev) =>
              prev.map((x) => (x.draftId === targetId ? { ...x, isComplimentary: true, approvalId } : x)),
            );
            showToast(t('approval.complimentaryApplied', lang, { by: decidedBy }));
          }}
        />
      )}

      {/* 보조 모니터의 고객 화면 창에 현재 주문 내용을 보낸다 (Electron 설치본) */}
      {cdpBridge && liveBill && (
        <CustomerDisplaySync
          view={{
            storeName: boot.settings.storeName,
            idleMessage: boot.settings.cdpIdleMessage,
            currencySymbol: profile.currencySymbol,
            lang,
            memberEnabled: boot.settings.memberEnabled,
            membershipPolicy: boot.membershipPolicy,
            adsConfig: boot.adsConfig,
            items: cdpItems,
            total: liveBill.total,
            selectedMember: cdpSelectedMember,
          }}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isCustomerDisplayWindow ? <CustomerDisplayScreen /> : <PosCounterApp />}
  </StrictMode>,
);
