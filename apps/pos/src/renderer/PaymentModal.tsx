import { useEffect, useMemo, useRef, useState } from 'react';
import { closeOnBackdrop } from './backdrop';
import {
  DEFAULT_MEMBERSHIP_POLICY,
  ID_CARD_BRANDS,
  ID_EDC_BANKS,
  FREE_SALE_REASON_MAX,
  QRIS_REF_MAX,
  QRIS_REF_PATTERN,
  cleanQrisRef,
  ID_QRIS_MAX_AMOUNT,
  IdPaymentConfigSchema,
  KR_BANKS,
  KR_CARD_ISSUERS,
  KR_EASYPAY_WALLETS,
  KR_EXTERNAL_PREPAID_CHANNELS,
  KR_VAN_PROVIDERS,
  KrEasyPayConfigSchema,
  KrStorePaymentOptionsSchema,
  KrVanConfigSchema,
  calculateBill,
  calculatePaperVoucherChange,
  coreLabel,
  getCountryProfile,
  maskedCardFromLast4,
  idEdcBanksForPos,
  splitDutchShares,
  type BillBreakdown,
  type CalcLineInput,
  type MembershipPolicy,
  type OrderDiscountInput,
  type OrderServiceType,
  type TaxProfilePreset,
  type TenderKind,
  type UiLang,
} from '@poscraft-lite/core';
import { THIS_POS_NO, posApi, storeBaseLang, type MemberDto, type ReceiptDetailDto, type StoreSettingsDto } from './api';
import { t } from './i18n';
import { RemoteApprovalModal } from './RemoteApprovalModal';

interface AddedTender {
  id: string;
  label: string;
  tenderKind: TenderKind;
  amount: number;
  providerCode?: string | null;
  acquirerCode?: string | null;
  cashReceived?: number | null;
  cashReceiptType?: 'INCOME' | 'EXPENSE' | 'SELF' | null;
  cashReceiptNo?: string | null;
  approvalNo?: string | null;
  maskedCardNo?: string | null;
  voucherFaceTotal?: number | null;
}

interface Props {
  settings: StoreSettingsDto;
  taxPreset: TaxProfilePreset;
  lang?: UiLang;
  membershipPolicy?: MembershipPolicy;
  initialMember?: MemberDto | null;
  onMemberChanged?: (m: MemberDto | null) => void;
  canDiscount?: boolean;
  isAdmin?: boolean;
  tableLabel?: string | null;
  calcLines: CalcLineInput[];
  /** 골라서 먼저 결제할 품목 (null = 남은 품목 전부) */
  payLineIds?: string[] | null;
  /** 받을 금액을 허브에서 받는다 — 골라서 결제 · 먼저 결제한 뒤 남은 금액 (영수증마다 단수 처리해도 합계가 맞게 허브가 정한다) */
  serverQuote?: boolean;
  initialServiceType: OrderServiceType;
  ticketId: string | null;
  tableId: string | null;
  draftPayloadLines?: {
    productId: string;
    qty: number;
    optionExtraPrice?: number;
    optionsSummary?: string;
    lineDiscount?: number;
    isComplimentary?: boolean;
    memo?: string;
    approvalId?: string;
    takeout?: boolean;
  }[];
  cashierName: string;
  onSuccess: (receipt: ReceiptDetailDto) => void;
  onClose: () => void;
}

export function PaymentModal({
  settings,
  taxPreset,
  lang = 'ko',
  membershipPolicy = DEFAULT_MEMBERSHIP_POLICY,
  initialMember = null,
  onMemberChanged,
  canDiscount = true,
  isAdmin = true,
  tableLabel = null,
  calcLines,
  payLineIds = null,
  serverQuote = false,
  initialServiceType,
  ticketId,
  tableId,
  draftPayloadLines,
  cashierName,
  onSuccess,
  onClose,
}: Props) {
  const profile = getCountryProfile(settings.country);
  const isKr = settings.country === 'KR';
  // 영수증 · 승인 기록처럼 서버에 저장되어 다른 기기에서 보이는 문구는 매장 기준 언어로 쓴다
  const baseLang = storeBaseLang(settings.country);

  const discountPresets: {
    id: string;
    name: string;
    type: 'PERCENT' | 'AMOUNT';
    value: number;
    requireAdminPin?: boolean;
  }[] = useMemo(() => {
    try {
      return JSON.parse(settings.discountPresetsJson || '[]');
    } catch {
      return [];
    }
  }, [settings.discountPresetsJson]);

  const [serviceType, setServiceType] = useState<OrderServiceType>(initialServiceType);
  const [discountMode, setDiscountMode] = useState<'NONE' | 'PERCENT' | 'AMOUNT'>('NONE');
  const [discountInput, setDiscountInput] = useState<string>('0');
  const [selectedPresetRequireAdmin, setSelectedPresetRequireAdmin] = useState(false);
  const [remoteApprovedBy, setRemoteApprovedBy] = useState<string | null>(null);
  const [discountApprovalId, setDiscountApprovalId] = useState<string | null>(null);
  const [pendingApprovalPayload, setPendingApprovalPayload] = useState<{
    finalTenders: AddedTender[];
    discountAmount: number;
  } | null>(null);
  // 🔒 받을 돈이 0원인 주문: 사유(1~100자)를 넣고 FREE_SALE 승인(현장 관리자 PIN 또는 원격)을 받아 무료 영수증으로 끝낸다 (2026-12-10 사용자 결정)
  const [freeReason, setFreeReason] = useState('');
  const [freeApprovalOpen, setFreeApprovalOpen] = useState(false);
  // 결제 줄을 넣은 뒤 창을 닫으면 넣은 결제가 사라진다 — 닫기 전에 묻는다 (2026-12-10 사용자 결정, 줄이 없으면 바로 닫는다)
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // 더치페이 분할 도우미
  const [dutchCount, setDutchCount] = useState<number>(2);
  const [showDutch, setShowDutch] = useState(false);

  // 회원 조회 및 포인트 (memberEnabled 일 때만 노출)
  const [memberQuery, setMemberQuery] = useState('');
  const [memberList, setMemberList] = useState<MemberDto[]>([]);
  const [selectedMember, setSelectedMember] = useState<MemberDto | null>(initialMember);
  const [newMemberName, setNewMemberName] = useState('');
  const [consentChecked, setConsentChecked] = useState(true);
  const [pointUseInput, setPointUseInput] = useState('');

  const storePayCfg = useMemo(() => {
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(settings.paymentConfigJson || '{}') as Record<string, unknown>;
    } catch {
      raw = {};
    }
    return {
      krVan: KrVanConfigSchema.parse(raw.krVan ?? {}),
      krOpts: KrStorePaymentOptionsSchema.parse(raw.krOpts ?? {}),
      krEasyPay: KrEasyPayConfigSchema.parse(raw.krEasyPay ?? {}),
      idPay: IdPaymentConfigSchema.parse(raw.idPay ?? {}),
    };
  }, [settings.paymentConfigJson]);

  const availableEasyPayWallets = useMemo(() => {
    const enabled = storePayCfg.krEasyPay.enabledWallets;
    const filtered = KR_EASYPAY_WALLETS.filter((w) => enabled.includes(w.code));
    return filtered.length > 0 ? filtered : KR_EASYPAY_WALLETS;
  }, [storePayCfg.krEasyPay.enabledWallets]);

  const availableExternalChannels = useMemo(() => {
    const enabled = storePayCfg.krOpts.externalPrepaidChannels;
    const filtered = KR_EXTERNAL_PREPAID_CHANNELS.filter((c) => enabled.includes(c.code));
    return filtered.length > 0 ? filtered : KR_EXTERNAL_PREPAID_CHANNELS;
  }, [storePayCfg.krOpts.externalPrepaidChannels]);

  // 이 계산대가 쓰는 은행 EDC 와 첫 은행 (관리자 > 은행 EDC 의 "쓰는 계산대 · 기본 계산대", 원본 POS 와 같은 규칙).
  // 켠 은행이 없으면 빈 목록 — 모든 은행을 늘어놓지 않는다
  const idBankSetup = useMemo(() => {
    const { list, def } = idEdcBanksForPos(storePayCfg.idPay, THIS_POS_NO);
    const named = list.map((b) => ({ code: b.code, name: ID_EDC_BANKS.find((d) => d.code === b.code)?.name ?? b.code, requireApprovalNo: b.requireApprovalNo }));
    return { list: named, defCode: def?.code ?? null };
  }, [storePayCfg.idPay]);
  const availableIdBanks = idBankSetup.list;
  // 결제 테스트 모드(모의 승인)인가 — 실매장 모드는 승인번호 등을 단말기 영수증에서 직원이 넣는다
  const isTestMode = settings.paymentTestMode !== 'OFF';

  // 현재 입력 중인 결제 수단 상태
  const [activeTab, setActiveTab] = useState<TenderKind>('CARD');
  const [tenderAmountInput, setTenderAmountInput] = useState<string>('');
  const [cashReceivedInput, setCashReceivedInput] = useState<string>('');
  const [cashReceiptType, setCashReceiptType] = useState<'NONE' | 'INCOME' | 'EXPENSE' | 'SELF'>('NONE');
  const krVanCode = storePayCfg.krVan.provider || 'KR_MANUAL';
  const [krIssuerCode, setKrIssuerCode] = useState<string>(KR_CARD_ISSUERS[0]!.code);
  const [krWalletCode, setKrWalletCode] = useState<string>(() => availableEasyPayWallets[0]?.code ?? 'KAKAOPAY');
  const [krChannelCode, setKrChannelCode] = useState<string>(() => availableExternalChannels[0]?.code ?? 'NAVER_ORDER');
  const [voucherFaceInput, setVoucherFaceInput] = useState<string>('10000');
  const [idBankCode, setIdBankCode] = useState<string>(() => idBankSetup.defCode ?? '');
  // QRIS 는 지금 수기 확인(정적 QR · EDC 인쇄 QR)만 된다 — 동적 QRIS(PG 연동)는 준비 중
  const idQrisCode = 'QRIS_MANUAL';
  const [manualAuthNo, setManualAuthNo] = useState('');
  const [cardLast4, setCardLast4] = useState('');
  const [cardBrand, setCardBrand] = useState<string>('');
  const [cashReceiptNoInput, setCashReceiptNoInput] = useState('');
  const [qrisConfirmed, setQrisConfirmed] = useState(false);

  const [tenders, setTenders] = useState<AddedTender[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const orderDiscount: OrderDiscountInput | null = useMemo(() => {
    const num = Math.max(0, Math.trunc(Number(discountInput) || 0));
    if (discountMode === 'NONE' || num <= 0) return null;
    if (discountMode === 'PERCENT') return { type: 'PERCENT', value: Math.min(100, num) * 100 };
    return { type: 'AMOUNT', value: num };
  }, [discountMode, discountInput]);

  const krVatRoundingMode = useMemo(() => {
    try {
      const raw = JSON.parse(settings.paymentConfigJson || '{}') as { krOpts?: unknown };
      return KrStorePaymentOptionsSchema.parse(raw.krOpts ?? {}).vatRoundingMode;
    } catch {
      return 'FLOOR' as const;
    }
  }, [settings.paymentConfigJson]);

  const localBill = useMemo(
    () =>
      calculateBill(calcLines, taxPreset, {
        serviceType,
        orderDiscounts: orderDiscount ? [orderDiscount] : [],
        krVatRoundingMode,
        takeoutServiceCharge: Boolean(settings.takeoutServiceCharge),
      }),
    [calcLines, taxPreset, serviceType, orderDiscount, krVatRoundingMode, settings.takeoutServiceCharge],
  );
  // 골라서 결제 · 남은 금액 결제: 허브가 정한 금액 (할인 · 매장/포장을 바꾸면 다시 받는다)
  const [serverBill, setServerBill] = useState<BillBreakdown | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const payLineKey = payLineIds ? payLineIds.join(',') : '';
  // 결제창이 열린 동안 다른 기기가 주문을 바꾸면(추가 주문 · 취소) 금액을 다시 받는다. 결제가 거절돼도 다시 받는다
  const linesKey = calcLines.map((l) => `${l.lineId}:${l.qty}`).join(',');
  const [quoteNonce, setQuoteNonce] = useState(0);
  // 이 결제창의 요청 번호 (두 번 눌림 · 응답을 못 받은 뒤 재시도가 영수증 두 장이 되지 않게)
  const requestIdRef = useRef(`pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  useEffect(() => {
    if (!serverQuote || !ticketId) return;
    let alive = true;
    setServerBill(null);
    setQuoteError(null);
    posApi
      .quoteCheckout(ticketId, payLineKey ? payLineKey.split(',') : null, serviceType, orderDiscount)
      .then((q) => alive && setServerBill(q.bill))
      .catch((e: Error) => alive && setQuoteError(e.message));
    return () => {
      alive = false;
    };
  }, [serverQuote, ticketId, payLineKey, serviceType, orderDiscount, linesKey, quoteNonce]);
  const quoteReady = !serverQuote || serverBill !== null;
  const bill = serverQuote ? (serverBill ?? { ...localBill, total: 0 }) : localBill;

  const paidSoFar = tenders.reduce((acc, t) => acc + t.amount, 0);
  const remainingDue = Math.max(0, bill.total - paidSoFar);

  useEffect(() => {
    setTenderAmountInput(String(remainingDue));
    setCashReceivedInput(String(remainingDue));
  }, [remainingDue]);

  const dutchShares = useMemo(
    () => splitDutchShares(bill.total, dutchCount, taxPreset.rounding),
    [bill.total, dutchCount, taxPreset.rounding],
  );

  const handleSearchMember = async () => {
    try {
      const list = await posApi.searchMembers(memberQuery);
      setMemberList(list);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  };

  const handleQuickRegisterMember = async () => {
    if (!consentChecked) {
      setErrorMsg(t('pay.err.consent', lang));
      return;
    }
    try {
      const created = await posApi.registerMember(memberQuery, newMemberName, true);
      setSelectedMember(created);
      onMemberChanged?.(created);
      setMemberList([created]);
      setErrorMsg(null);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  };

  const applyMemberPoints = () => {
    if (!selectedMember) return;
    const rawPts = Math.max(0, Math.trunc(Number(pointUseInput) || 0));
    if (rawPts < membershipPolicy.point.useMin) {
      setErrorMsg(t('pay.err.pointMin', lang, { min: membershipPolicy.point.useMin.toLocaleString() }));
      return;
    }
    const unit = Math.max(1, membershipPolicy.point.useUnit || 1);
    const alignedPts = Math.floor(rawPts / unit) * unit;
    const pts = Math.min(selectedMember.points, remainingDue, alignedPts);
    if (pts <= 0) return;
    setTenders((prev) => [
      ...prev.filter((t) => t.tenderKind !== 'POINT'),
      { id: `TD-PT-${Date.now()}`, label: t('pay.label.point', lang, { name: selectedMember.name ?? selectedMember.phone }), tenderKind: 'POINT', amount: pts },
    ]);
    setPointUseInput('');
    setErrorMsg(null);
  };

  /**
   * 지금 탭의 입력으로 결제 줄 하나를 만든다. 입력이 모자라면 오류 문구를 돌려준다.
   * 실매장 모드에서는 승인번호 · 현금영수증 번호를 지어내지 않는다 — 단말기 영수증의 값을 직원이 넣어야 한다.
   */
  const buildCurrentTender = (amt: number): AddedTender | string => {
    const id = `TD-${Date.now()}`;
    const approval = manualAuthNo.trim() || null;
    if (!isKr && activeTab === 'QR' && amt > ID_QRIS_MAX_AMOUNT) {
      return t('pay.err.qrisLimitSplit', lang, { max: ID_QRIS_MAX_AMOUNT.toLocaleString() });
    }
    if (activeTab === 'VOUCHER') {
      const face = Math.max(0, Math.trunc(Number(voucherFaceInput) || 0));
      const minPct = storePayCfg.krOpts.onnuriPaperMinUsagePct || 60;
      const check = calculatePaperVoucherChange({ voucherFaceTotal: face, amountDue: amt, minUsagePct: minPct });
      if (!check.allowed) return t('pay.err.voucherMin', lang, { pct: minPct, min: check.minRequiredAmount.toLocaleString() });
      return {
        id,
        label: t('pay.label.voucher', lang, { face: face.toLocaleString(), change: check.cashChange.toLocaleString() }),
        tenderKind: 'VOUCHER',
        amount: amt,
        voucherFaceTotal: face,
      };
    }
    if (activeTab === 'CASH') {
      const recv = Math.max(amt, Math.trunc(Number(cashReceivedInput) || amt));
      const cr = isKr && cashReceiptType !== 'NONE' ? cashReceiptType : null;
      const crNo = cashReceiptNoInput.trim() || null;
      // 현금영수증은 단말기(또는 국세청 홈택스)에서 발행하고 그 승인번호를 넣는다 — 계산대가 번호를 만들지 않는다
      if (cr && !crNo && !isTestMode) return t('pay.err.crNoRequired', lang);
      return {
        id,
        label: `${t('pay.cash', lang)}${
          recv > amt ? ` (${t('pay.label.change', lang, { change: `${profile.currencySymbol}${(recv - amt).toLocaleString()}` })})` : ''
        }${cr ? ` · ${t('pay.label.cashReceipt', lang, { type: cr })}` : ''}`,
        tenderKind: 'CASH',
        amount: amt,
        cashReceived: recv,
        cashReceiptType: cr,
        cashReceiptNo: crNo,
      };
    }
    if (activeTab === 'CARD') {
      const bank = isKr ? null : (availableIdBanks.find((b) => b.code === idBankCode) ?? null);
      if (!isKr && !bank) return t('pay.err.noEdcBank', lang);
      // 한국: 결제 설정의 "카드 승인번호 필수"(기본 필수) · 인니: 은행별 설정 — 허브도 같은 규칙
      const approvalRequired = isKr ? storePayCfg.krVan.requireApprovalNo : (bank?.requireApprovalNo ?? true);
      if (approvalRequired && !approval && !isTestMode) return t('pay.err.approvalRequired', lang);
      // 인니 EDC 승인번호는 4자리 이상 (허브도 같은 규칙으로 막는다)
      if (!isKr && approvalRequired && !isTestMode && (approval ?? '').length < 4) return t('pay.err.approvalShort', lang);
      if (cardLast4.trim() && !/^\d{4}$/.test(cardLast4.trim())) return t('pay.err.last4', lang);
      const masked = cardLast4.trim() ? maskedCardFromLast4(cardLast4.trim(), isKr ? null : cardBrand || null) : null;
      return {
        id,
        label: isKr ? t('pay.label.card', lang, { van: krVanCode, issuer: krIssuerCode }) : `EDC (${idBankCode}${cardBrand ? ` · ${cardBrand}` : ''})`,
        tenderKind: 'CARD',
        amount: amt,
        providerCode: isKr ? krVanCode : idBankCode,
        acquirerCode: isKr ? krIssuerCode : idBankCode,
        approvalNo: approval,
        maskedCardNo: masked,
      };
    }
    if (activeTab === 'EASYPAY') {
      const wallet = KR_EASYPAY_WALLETS.find((w) => w.code === krWalletCode);
      return {
        id,
        label: wallet ? coreLabel(wallet.name, lang) : krWalletCode,
        tenderKind: 'EASYPAY',
        amount: amt,
        providerCode: krWalletCode,
        acquirerCode: krWalletCode,
        approvalNo: approval,
      };
    }
    if (activeTab === 'QR') {
      // 수기 QRIS: 손님이 보여 주는 화면 캡처는 증거가 아니다 — 가맹점 앱의 입금 알림을 확인했다는 체크가 있어야 한다
      if (!qrisConfirmed && !isTestMode) return t('pay.err.qrisConfirm', lang);
      // 관리자에서 "참조번호 필수"를 켰으면 입금 알림의 참조번호(RRN)가 있어야 한다 (허브도 같은 규칙)
      if (storePayCfg.idPay.qrisRequireRef && !approval && !isTestMode) return t('pay.err.qrisRefRequired', lang);
      // 참조번호는 영문 · 숫자 12자까지 (원본 POS 와 같다, 허브도 같은 규칙)
      if (approval && !QRIS_REF_PATTERN.test(approval)) return t('pay.err.qrisRefInvalid', lang, { max: QRIS_REF_MAX });
      return {
        id,
        label: 'QRIS',
        tenderKind: 'QR',
        amount: amt,
        providerCode: idQrisCode,
        acquirerCode: idQrisCode,
        approvalNo: approval,
      };
    }
    if (activeTab === 'TRANSFER') {
      return { id, label: t('pay.label.transfer', lang), tenderKind: 'TRANSFER', amount: amt };
    }
    const ch = KR_EXTERNAL_PREPAID_CHANNELS.find((c) => c.code === krChannelCode);
    return {
      id,
      label: ch ? coreLabel(ch.name, lang) : krChannelCode,
      tenderKind: 'CHANNEL_PREPAID',
      amount: amt,
      providerCode: krChannelCode,
      acquirerCode: krChannelCode,
    };
  };

  /** 한 줄을 넣은 뒤에는 단말기 영수증 입력칸을 비운다 (다음 카드에 같은 승인번호가 들어가지 않게) */
  const resetSlipInputs = () => {
    setManualAuthNo('');
    setCardLast4('');
    setCashReceiptNoInput('');
    setQrisConfirmed(false);
  };

  const addCurrentTender = (overrideAmount?: number) => {
    setErrorMsg(null);
    const amt = Math.min(remainingDue, Math.max(0, Math.trunc(overrideAmount ?? (Number(tenderAmountInput) || 0))));
    if (amt <= 0) {
      setErrorMsg(t('pay.err.amountZero', lang));
      return;
    }
    const built = buildCurrentTender(amt);
    if (typeof built === 'string') {
      setErrorMsg(built);
      return;
    }
    setTenders((prev) => [...prev, built]);
    resetSlipInputs();
  };

  const handleFinalizeCheckout = async () => {
    setErrorMsg(null);
    let finalTenders = [...tenders];
    // 아직 수단을 추가하지 않은 상태에서 바로 [결제 완료] 클릭 시 현재 탭으로 전액 자동 구성 (분할 추가와 같은 확인을 거친다)
    if (finalTenders.length === 0 && remainingDue > 0) {
      const built = buildCurrentTender(remainingDue);
      if (typeof built === 'string') {
        setErrorMsg(built);
        return;
      }
      finalTenders = [built];
    }

    const totalTendered = finalTenders.reduce((a, b) => a + b.amount, 0);
    if (totalTendered !== bill.total) {
      setErrorMsg(t('pay.err.assignRemaining', lang, { amount: `${profile.currencySymbol} ${(bill.total - totalTendered).toLocaleString()}` }));
      return;
    }

    const needsRemoteDiscountApproval =
      bill.discountTotal > 0 && (!canDiscount || (selectedPresetRequireAdmin && !isAdmin)) && !remoteApprovedBy;
    if (needsRemoteDiscountApproval) {
      setPendingApprovalPayload({
        finalTenders,
        discountAmount: bill.discountTotal,
      });
      return;
    }

    await submitCheckoutWithTenders(finalTenders, remoteApprovedBy, discountApprovalId);
  };

  const submitCheckoutWithTenders = async (
    finalTenders: AddedTender[],
    approvedByLabel?: string | null,
    approvalId?: string | null,
    freeSale?: { reason: string; approvalId: string },
  ) => {
    // 허브 금액을 아직 못 받았으면 결제하지 않는다 (계산대가 금액을 지어내지 않는다)
    if (!quoteReady) return;
    setSubmitting(true);
    try {
      const receipt = await posApi.checkout({
        ticketId,
        tableId,
        serviceType,
        draftLines: draftPayloadLines,
        orderDiscount,
        tenders: finalTenders.map((t) => ({
          tenderKind: t.tenderKind,
          amount: t.amount,
          providerCode: t.providerCode,
          acquirerCode: t.acquirerCode,
          cashReceived: t.cashReceived,
          cashReceiptType: t.cashReceiptType,
          cashReceiptNo: t.cashReceiptNo,
          approvalNo: t.approvalNo,
          maskedCardNo: t.maskedCardNo,
          voucherFaceTotal: t.voucherFaceTotal,
        })),
        memberId: settings.memberEnabled ? (selectedMember?.memberId ?? null) : null,
        cashierName: approvedByLabel ? `${cashierName} (${t('pay.approvedTag', baseLang, { by: approvedByLabel })})` : cashierName,
        discountApprovalId: approvalId ?? null,
        lineIds: payLineIds,
        requestId: requestIdRef.current,
        freeSale: freeSale ?? null,
      });
      onSuccess(receipt);
    } catch (e) {
      // 승인 건을 쓸 수 없게 됐으면(금액이 바뀌었거나 이미 씀) 다음 시도에서 승인을 다시 받게 한다
      const code = (e as { code?: string }).code;
      if (code === 'APPROVAL_INVALID' || code === 'APPROVAL_AMOUNT_EXCEEDED') {
        setRemoteApprovedBy(null);
        setDiscountApprovalId(null);
      }
      setErrorMsg((e as Error).message);
      // 금액이 맞지 않아 거절됐을 수 있다 — 허브 금액을 다시 받는다
      if (serverQuote) setQuoteNonce((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  const tenderTabs: { kind: TenderKind; label: string }[] = isKr
    ? [
        { kind: 'CARD', label: t('pay.tab.cardKr', lang) },
        { kind: 'CASH', label: t('pay.tab.cashKr', lang) },
        { kind: 'EASYPAY', label: t('pay.tab.easypay', lang) },
        { kind: 'VOUCHER', label: t('pay.tab.voucher', lang) },
        { kind: 'TRANSFER', label: t('pay.tab.transfer', lang) },
        { kind: 'CHANNEL_PREPAID', label: t('pay.tab.channel', lang) },
      ]
    : [
        { kind: 'QR', label: '📱 QRIS' },
        { kind: 'CARD', label: t('pay.tab.edc', lang) },
        { kind: 'CASH', label: t('pay.tab.cashId', lang) },
      ];

  /** 결제 줄이 있으면 버릴지 묻고, 없으면 바로 닫는다 (바깥 누르기 · [주문으로 돌아가기] 같은 길) */
  const requestClose = () => {
    if (submitting) return;
    if (tenders.length > 0) setConfirmDiscard(true);
    else onClose();
  };

  /** 0원 주문: 사유를 확인하고 승인 창을 연다 (권한이 있어도 승인을 받는다) */
  const startFreeSale = () => {
    setErrorMsg(null);
    const reason = freeReason.trim();
    if (reason.length < 1 || reason.length > FREE_SALE_REASON_MAX) {
      setErrorMsg(t('pay.free.reasonLength', lang, { max: FREE_SALE_REASON_MAX }));
      return;
    }
    setFreeApprovalOpen(true);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4" {...closeOnBackdrop(requestClose)}>
      <div className="w-full max-w-5xl rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl overflow-hidden text-slate-100 grid grid-cols-12 max-h-[92vh]">
        {/* 좌측: 금액 정산 요약 · 할인 · 회원 · 복합결제 내역 */}
        <div className="col-span-5 max-h-[92vh] bg-slate-950 p-6 border-r border-slate-800 flex flex-col justify-between overflow-y-auto space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold">{t('pay.summaryTitle', lang)}</h3>
                {payLineIds && <div className="text-xs font-bold text-amber-300">{t('pay.splitTitle', lang, { n: payLineIds.length })}</div>}
                {serverQuote && !serverBill && !quoteError && <div className="text-xs text-slate-400">{t('pay.quoteLoading', lang)}</div>}
                {quoteError && <div className="text-xs font-bold text-rose-300">{quoteError}</div>}
              </div>
              <div className="flex gap-1.5">
                {(['DINE_IN', 'TAKEOUT'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      setServiceType(st);
                      setTenders([]);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                      serviceType === st ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {t(st === 'DINE_IN' ? 'pay.dineIn' : 'pay.takeoutNoSc', lang)}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-slate-900 border border-slate-800 p-4 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-300">
                <span>{t('pay.subtotal', lang)}</span>
                <span>
                  {profile.currencySymbol} {bill.grossSubtotal.toLocaleString()}
                </span>
              </div>
              {bill.discountTotal > 0 && (
                <div className="flex justify-between text-rose-400 font-semibold">
                  <span>{t('pay.discountTotal', lang)}</span>
                  <span>
                    -{profile.currencySymbol} {bill.discountTotal.toLocaleString()}
                  </span>
                </div>
              )}
              {bill.serviceCharge > 0 && (
                <div className="flex justify-between text-slate-300">
                  <span>{t('pay.serviceCharge', lang)}</span>
                  <span>
                    {profile.currencySymbol} {bill.serviceCharge.toLocaleString()}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-slate-400">
                <span>{t(isKr ? 'pay.taxBase.kr' : 'pay.taxBase.id', lang)}</span>
                <span>
                  {profile.currencySymbol} {bill.taxableSupply.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>{t(isKr ? 'pay.tax.kr' : 'pay.tax.id', lang)}</span>
                <span>
                  {profile.currencySymbol} {bill.taxAmount.toLocaleString()}
                </span>
              </div>
              {bill.roundingDelta !== 0 && (
                <div className="flex justify-between text-amber-300">
                  <span>{t('pay.rounding', lang)}</span>
                  <span>
                    {bill.roundingDelta > 0 ? '+' : ''}
                    {bill.roundingDelta.toLocaleString()}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-xl font-extrabold text-emerald-400 pt-2 border-t border-slate-800">
                <span>{t('pay.totalDue', lang)}</span>
                <span>
                  {profile.currencySymbol} {bill.total.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between text-sm font-bold text-amber-300 pt-1">
                <span>{t('pay.remaining', lang)}</span>
                <span>
                  {profile.currencySymbol} {remainingDue.toLocaleString()}
                </span>
              </div>
            </div>

            {/* 전체 주문 할인 + 고정 할인 프리셋 (권한 미보유 시 사장님앱 60초 원격 승인 자동 연동) */}
            <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-300">{t('pay.orderDiscount', lang)}</span>
                  {(!canDiscount || (selectedPresetRequireAdmin && !isAdmin)) && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-extrabold">
                      {remoteApprovedBy ? `✓ ${remoteApprovedBy}` : t('pay.ownerApprovalNeeded', lang)}
                    </span>
                  )}
                </div>
                <div className="flex gap-1">
                  {(['NONE', 'PERCENT', 'AMOUNT'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setDiscountMode(m);
                        setSelectedPresetRequireAdmin(false);
                        setRemoteApprovedBy(null);
                        setTenders([]);
                      }}
                      className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        discountMode === m ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {t(m === 'NONE' ? 'pay.discount.none' : m === 'PERCENT' ? 'pay.discount.percent' : 'pay.discount.amount', lang)}
                    </button>
                  ))}
                </div>
              </div>
              {discountPresets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {discountPresets.map((dp) => (
                    <button
                      key={dp.id}
                      type="button"
                      onClick={() => {
                        setDiscountMode(dp.type);
                        setDiscountInput(dp.type === 'PERCENT' ? String(dp.value / 100) : String(dp.value));
                        setSelectedPresetRequireAdmin(Boolean(dp.requireAdminPin));
                        setRemoteApprovedBy(null);
                        setTenders([]);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-500/30 text-[11px] font-bold text-indigo-200"
                    >
                      🏷️ {dp.name}
                      {dp.requireAdminPin && !isAdmin ? ' 🔒' : ''}
                    </button>
                  ))}
                </div>
              )}
              {discountMode !== 'NONE' && (
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={discountInput}
                    onChange={(e) => {
                      setDiscountInput(e.target.value);
                      setRemoteApprovedBy(null);
                      setTenders([]);
                    }}
                    className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm"
                  />
                  {discountMode === 'PERCENT' &&
                    [5, 10, 20].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          setDiscountInput(String(pct));
                          setSelectedPresetRequireAdmin(false);
                          setRemoteApprovedBy(null);
                          setTenders([]);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs font-bold"
                      >
                        {pct}%
                      </button>
                    ))}
                </div>
              )}
            </div>

            {/* 회원 조회 · 즉석 신규등록 · 포인트 사용 (관리자에서 회원 기능을 켠 경우에만 노출) */}
            {settings.memberEnabled && (
              <div className="rounded-xl bg-slate-900/70 border border-emerald-500/30 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-300">
                    {t('pay.member.title', lang, { rate: (settings.memberPointRateBp / 100).toFixed(1) })}
                  </span>
                  {selectedMember && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMember(null);
                        onMemberChanged?.(null);
                      }}
                      className="text-[11px] text-rose-400 underline"
                    >
                      {t('pay.member.deselect', lang)}
                    </button>
                  )}
                </div>

                {!selectedMember ? (
                  <div className="space-y-2">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={memberQuery}
                        onChange={(e) => setMemberQuery(e.target.value)}
                        placeholder={t('pay.member.queryPh', lang)}
                        className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSearchMember()}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs font-bold"
                      >
                        {t('pay.member.search', lang)}
                      </button>
                    </div>
                    {memberList.length > 0 && (
                      <div className="max-h-24 overflow-y-auto space-y-1">
                        {memberList.map((m) => (
                          <button
                            key={m.memberId}
                            type="button"
                            onClick={() => {
                              setSelectedMember(m);
                              onMemberChanged?.(m);
                            }}
                            className="w-full flex justify-between px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs"
                          >
                            <span>
                              {m.name ?? t('pay.member.default', lang)} ({m.phone})
                            </span>
                            <span className="font-bold text-emerald-400">{m.points.toLocaleString()}P</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={newMemberName}
                          onChange={(e) => setNewMemberName(e.target.value)}
                          placeholder={t('pay.member.newNamePh', lang)}
                          className="w-28 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void handleQuickRegisterMember()}
                          className="flex-1 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 text-xs font-bold"
                        >
                          {t('pay.member.quickRegister', lang)}
                        </button>
                      </div>
                      <label className="flex items-start gap-1.5 text-[10px] text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={consentChecked}
                          onChange={(e) => setConsentChecked(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>{membershipPolicy.consentI18n[lang] || membershipPolicy.consentDefaultText}</span>
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="font-bold">{selectedMember.name ?? selectedMember.phone}</span>
                        {selectedMember.gradeId && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-bold">
                            {membershipPolicy.grades.find((g) => g.gradeId === selectedMember.gradeId)?.name ?? selectedMember.gradeId}
                          </span>
                        )}
                      </div>
                      <span className="text-emerald-400 font-bold">{t('pay.member.held', lang, { points: selectedMember.points.toLocaleString() })}</span>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        value={pointUseInput}
                        onChange={(e) => setPointUseInput(e.target.value)}
                        placeholder={t('pay.member.usePh', lang, { min: membershipPolicy.point.useMin })}
                        className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1"
                      />
                      <button
                        type="button"
                        onClick={applyMemberPoints}
                        className="px-3 py-1 rounded-lg bg-emerald-500 text-slate-950 font-bold"
                      >
                        {t('pay.member.deduct', lang)}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 배정된 복합결제 내역 */}
            {tenders.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-400">{t('pay.assigned', lang, { count: tenders.length })}</div>
                {tenders.map((td) => (
                  <div
                    key={td.id}
                    className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs"
                  >
                    <span className="truncate pr-2">{td.label}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-bold text-emerald-400">
                        {profile.currencySymbol} {td.amount.toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => setTenders((prev) => prev.filter((x) => x.id !== td.id))}
                        className="text-rose-400 font-bold"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sticky bottom-0 -mx-6 -mb-6 px-6 pb-6 pt-3 bg-slate-950">
            <button
              type="button"
              onClick={requestClose}
              className="w-full py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm font-bold"
            >
              {t('pay.backToOrder', lang)}
            </button>
          </div>
        </div>

        {/* 우측: 결제수단 선택 · 더치페이 · 결제 완료 */}
        <div className="col-span-7 max-h-[92vh] p-6 flex flex-col justify-between overflow-y-auto space-y-5">
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {tenderTabs.map((tab) => (
                <button
                  key={tab.kind}
                  type="button"
                  onClick={() => setActiveTab(tab.kind)}
                  className={`px-4 py-3 rounded-xl text-sm font-extrabold transition ${
                    activeTab === tab.kind
                      ? 'bg-emerald-500 text-slate-950 shadow'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setShowDutch(!showDutch)}
                className="px-4 py-3 rounded-xl text-sm font-extrabold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"
              >
                {t('pay.dutch', lang)}
              </button>
            </div>

            {showDutch && (
              <div className="rounded-xl bg-indigo-950/40 border border-indigo-500/30 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-indigo-200">{t('pay.dutchTitle', lang)}</span>
                  <div className="flex items-center gap-2">
                    {[2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setDutchCount(n)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                          dutchCount === n ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {t('pay.dutchPeople', lang, { n })}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {dutchShares.map((share, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => addCurrentTender(share)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
                    >
                      {t('pay.dutchShare', lang, { n: idx + 1, amount: `${profile.currencySymbol} ${share.toLocaleString()}` })}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 이번 결제 배정 금액 입력 */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.thisAmount', lang)}</label>
                <input
                  type="number"
                  value={tenderAmountInput}
                  onChange={(e) => setTenderAmountInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-2.5 text-base font-extrabold text-emerald-300"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => addCurrentTender()}
                  className="w-full py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sm font-bold"
                >
                  {t('pay.addSplit', lang)}
                </button>
              </div>
            </div>

            {/* 수단별 세부 옵션 패널 */}
            {activeTab === 'CASH' && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">{t('pay.cashReceived', lang)}</label>
                  <input
                    type="number"
                    value={cashReceivedInput}
                    onChange={(e) => setCashReceivedInput(e.target.value)}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-base font-bold"
                  />
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button
                      type="button"
                      onClick={() => setCashReceivedInput(String(Number(tenderAmountInput) || remainingDue))}
                      className="min-h-11 px-4 rounded-lg bg-slate-700 text-sm font-bold"
                    >
                      {t('pay.exact', lang)}
                    </button>
                    {profile.quickCashDenominations.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setCashReceivedInput(String((Number(cashReceivedInput) || 0) + d))}
                        className="min-h-11 px-4 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono"
                      >
                        +{profile.currencySymbol}
                        {d.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>

                {isKr && (
                  <div className="pt-2 border-t border-slate-700 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">{t('pay.crTitle', lang)}</span>
                    </div>
                    {cashReceiptType === 'NONE' && (Number(tenderAmountInput) || 0) >= (storePayCfg.krVan.cashReceiptMandatoryMinKrw || 100_000) && (
                      <p className="text-xs text-amber-300 leading-relaxed">
                        {t('pay.crSelfHint', lang, { min: (storePayCfg.krVan.cashReceiptMandatoryMinKrw || 100_000).toLocaleString() })}
                      </p>
                    )}
                    <div className="grid grid-cols-4 gap-2">
                      {(
                        [
                          ['NONE', t('pay.cr.none', lang)],
                          ['INCOME', t('pay.cr.income', lang)],
                          ['EXPENSE', t('pay.cr.expense', lang)],
                          ['SELF', t('pay.cr.self', lang)],
                        ] as const
                      ).map(([code, label]) => (
                        <button
                          key={code}
                          type="button"
                          onClick={() => setCashReceiptType(code)}
                          className={`py-3 rounded-lg text-sm font-bold ${
                            cashReceiptType === code ? 'bg-emerald-500 text-slate-950' : 'bg-slate-900 text-slate-300'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {cashReceiptType !== 'NONE' && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.crNoLabel', lang)}{isTestMode ? '' : ' *'}</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={cashReceiptNoInput}
                          onChange={(e) => setCashReceiptNoInput(e.target.value)}
                          className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'CARD' && isKr && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-3">
                <p className="text-xs text-slate-300">
                  {t('pay.vanFixed', lang, { van: coreLabel(KR_VAN_PROVIDERS.find((v) => v.code === krVanCode)?.name ?? krVanCode, lang) })}
                </p>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.approvalNoLabel', lang)}{isTestMode || !storePayCfg.krVan.requireApprovalNo ? '' : ' *'}</label>
                    <input type="text" inputMode="numeric" value={manualAuthNo} onChange={(e) => setManualAuthNo(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.issuer', lang)}</label>
                    <select value={krIssuerCode} onChange={(e) => setKrIssuerCode(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm">
                      {KR_CARD_ISSUERS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {coreLabel(c.name, lang)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.cardLast4', lang)}</label>
                    <input type="text" inputMode="numeric" maxLength={4} value={cardLast4} onChange={(e) => setCardLast4(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono" />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span>{t('pay.noSign', lang, { amount: storePayCfg.krVan.noSignLimitKrw.toLocaleString() })}</span>
                  {isTestMode && (
                    <button
                      type="button"
                      onClick={async () => {
                        setErrorMsg(null);
                        try {
                          const amt = Math.max(1, Math.trunc(Number(tenderAmountInput) || remainingDue));
                          const auth = await posApi.authorizeTerminal({ tenderKind: 'CARD', amount: amt, providerOverride: krVanCode });
                          if (auth.approvalNo) setManualAuthNo(auth.approvalNo);
                        } catch (e) {
                          setErrorMsg((e as Error).message);
                        }
                      }}
                      className="px-3 py-2 rounded-lg bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 font-extrabold text-xs shrink-0"
                    >
                      {t('pay.terminalAuth', lang)} {t('pay.testOnly', lang)}
                    </button>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'CARD' && !isKr && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-3">
                <label className="block text-xs font-semibold text-slate-300">{t('pay.pickEdc', lang)}</label>
                {availableIdBanks.length === 0 && (
                  <p className="text-xs font-bold text-amber-300">{t('pay.err.noEdcBank', lang)}</p>
                )}
                <div className="grid grid-cols-3 gap-2 max-h-40 overflow-y-auto">
                  {availableIdBanks.map((b) => (
                    <button
                      key={b.code}
                      type="button"
                      onClick={() => setIdBankCode(b.code)}
                      className={`py-3 px-3 rounded-lg text-sm font-bold text-left truncate ${
                        idBankCode === b.code ? 'bg-indigo-500 text-white' : 'bg-slate-900 text-slate-300'
                      }`}
                    >
                      {coreLabel(b.name, lang)}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">
                      {t('pay.approvalNoLabel', lang)}
                      {!isTestMode && (availableIdBanks.find((b) => b.code === idBankCode)?.requireApprovalNo ?? true) ? ' *' : ''}
                    </label>
                    <input type="text" value={manualAuthNo} onChange={(e) => setManualAuthNo(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.cardBrand', lang)}</label>
                    <select value={cardBrand} onChange={(e) => setCardBrand(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm">
                      <option value="">-</option>
                      {ID_CARD_BRANDS.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.cardLast4', lang)}</label>
                    <input type="text" inputMode="numeric" maxLength={4} value={cardLast4} onChange={(e) => setCardLast4(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono" />
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'QR' && !isKr && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold">{t('pay.qrisManualTitle', lang)}</span>
                  <span className="text-xs text-slate-400">{t('pay.qrisMax', lang, { max: ID_QRIS_MAX_AMOUNT.toLocaleString() })}</span>
                </div>
                <div className="rounded-xl bg-slate-950 border border-slate-700 p-4 text-center">
                  <div className="text-xs text-slate-400">{t('pay.qrisAmountToPay', lang)}</div>
                  <div className="text-3xl font-black text-emerald-300 mt-1">
                    {profile.currencySymbol} {Math.trunc(Number(tenderAmountInput) || remainingDue).toLocaleString()}
                  </div>
                  {storePayCfg.idPay.nmid && <div className="text-xs text-slate-400 mt-1 font-mono">NMID {storePayCfg.idPay.nmid}</div>}
                </div>
                <p className="text-xs text-amber-200 leading-relaxed">{t('pay.qrisNoCapture', lang)}</p>
                <label className="flex items-center gap-3 p-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-bold">
                  <input type="checkbox" checked={qrisConfirmed} onChange={(e) => setQrisConfirmed(e.target.checked)} className="h-5 w-5 accent-emerald-500" />
                  <span>{t('pay.qrisConfirmCheck', lang)}</span>
                </label>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">
                    {t(storePayCfg.idPay.qrisRequireRef ? 'pay.qrisRefLabelRequired' : 'pay.qrisRefLabel', lang)}
                  </label>
                  {/* 입금 알림의 참조번호(RRN): 영문 · 숫자 12자까지 — 다른 글자는 넣을 때 걸러 낸다 */}
                  <input
                    type="text"
                    value={manualAuthNo}
                    maxLength={QRIS_REF_MAX}
                    onChange={(e) => setManualAuthNo(cleanQrisRef(e.target.value))}
                    placeholder={t('pay.qrisRefPh', lang, { max: QRIS_REF_MAX })}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono"
                  />
                </div>
              </div>
            )}

            {activeTab === 'EASYPAY' && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-2">
                <div className="text-xs font-bold">{t('pay.easypayTitle', lang)}</div>
                <div className="grid grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                  {availableEasyPayWallets.map((w) => (
                    <button
                      key={w.code}
                      type="button"
                      onClick={() => setKrWalletCode(w.code)}
                      className={`p-2.5 rounded-lg text-left text-xs ${
                        krWalletCode === w.code ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-900 text-slate-300'
                      }`}
                    >
                      <div>{coreLabel(w.name, lang)}</div>
                      <div className="text-[10px] opacity-75 truncate">{coreLabel(w.note, lang)}</div>
                    </button>
                  ))}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">{t('pay.easypayApproval', lang)}</label>
                  <input type="text" value={manualAuthNo} onChange={(e) => setManualAuthNo(e.target.value)} className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm font-mono" />
                </div>
              </div>
            )}

            {activeTab === 'VOUCHER' && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-2">
                <label className="block text-xs font-bold">
                  {t('pay.voucherTitle', lang, { pct: storePayCfg.krOpts.onnuriPaperMinUsagePct || 60 })}
                </label>
                <input
                  type="number"
                  value={voucherFaceInput}
                  onChange={(e) => setVoucherFaceInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm font-bold"
                />
              </div>
            )}

            {activeTab === 'TRANSFER' && storePayCfg.krEasyPay.transferAccountNo && (
              <div className="rounded-xl bg-slate-800/50 border border-emerald-600/40 p-4 text-xs space-y-1">
                <div className="font-extrabold text-emerald-300">{t('pay.transferTitle', lang)}</div>
                <div className="font-mono text-sm font-bold">
                  {(() => {
                    const bankName = KR_BANKS.find((b) => b.code === storePayCfg.krEasyPay.transferBankCode)?.name;
                    return bankName ? coreLabel(bankName, lang) : storePayCfg.krEasyPay.transferBankCode;
                  })()}{' '}
                  {storePayCfg.krEasyPay.transferAccountNo} ({storePayCfg.krEasyPay.transferAccountHolder})
                </div>
              </div>
            )}

            {activeTab === 'CHANNEL_PREPAID' && (
              <div className="rounded-xl bg-slate-800/50 border border-slate-700 p-4 space-y-2">
                <div className="text-xs font-bold">{t('pay.channelTitle', lang)}</div>
                <div className="grid grid-cols-2 gap-2">
                  {availableExternalChannels.map((ch) => (
                    <button
                      key={ch.code}
                      type="button"
                      onClick={() => setKrChannelCode(ch.code)}
                      className={`p-2.5 rounded-lg text-xs font-bold ${
                        krChannelCode === ch.code ? 'bg-indigo-500 text-white' : 'bg-slate-900 text-slate-300'
                      }`}
                    >
                      {coreLabel(ch.name, lang)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="sticky bottom-0 -mx-6 -mb-6 px-6 pb-6 pt-3 bg-slate-900 space-y-3">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-semibold">
                ⚠️ {errorMsg}
              </div>
            )}

            {quoteReady && bill.total === 0 && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-3 space-y-2">
                <div className="text-xs font-bold text-amber-200">{t('pay.free.notice', lang)}</div>
                <input
                  type="text"
                  value={freeReason}
                  maxLength={FREE_SALE_REASON_MAX}
                  onChange={(e) => setFreeReason(e.target.value)}
                  placeholder={t('pay.free.reasonPh', lang, { max: FREE_SALE_REASON_MAX })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm"
                />
              </div>
            )}
            {quoteReady && bill.total === 0 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={startFreeSale}
                className="w-full py-4 rounded-2xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold text-base shadow-lg transition"
              >
                {submitting ? t('pay.processing', lang) : t('pay.free.complete', lang)}
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || bill.total <= 0}
                onClick={() => void handleFinalizeCheckout()}
                className="w-full py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-extrabold text-base shadow-lg transition"
              >
                {submitting
                  ? t('pay.processing', lang)
                  : t('pay.complete', lang, { amount: `${profile.currencySymbol} ${bill.total.toLocaleString()}` })}
              </button>
            )}
          </div>
        </div>
      </div>

      {pendingApprovalPayload && (
        <RemoteApprovalModal
          lang={lang}
          baseLang={baseLang}
          kind="DISCOUNT"
          requiredPerm="DISCOUNT"
          title={t('pay.approvalTitle', baseLang, { amount: `${profile.currencySymbol}${pendingApprovalPayload.discountAmount.toLocaleString()}` })}
          detail={t('pay.approvalDetail', baseLang, {
            gross: `${profile.currencySymbol}${bill.grossSubtotal.toLocaleString()}`,
            total: `${profile.currencySymbol}${bill.total.toLocaleString()}`,
          })}
          amount={pendingApprovalPayload.discountAmount}
          currencySymbol={profile.currencySymbol}
          requestedBy={cashierName}
          tableLabel={tableLabel ?? tableId}
          onCancel={() => setPendingApprovalPayload(null)}
          onApproved={(decidedBy, approvalId) => {
            const payload = pendingApprovalPayload;
            setRemoteApprovedBy(decidedBy);
            setDiscountApprovalId(approvalId);
            setPendingApprovalPayload(null);
            void submitCheckoutWithTenders(payload.finalTenders, decidedBy, approvalId);
          }}
        />
      )}

      {freeApprovalOpen && (
        <RemoteApprovalModal
          lang={lang}
          baseLang={baseLang}
          kind="FREE_SALE"
          requiredPerm="DISCOUNT"
          title={t('pay.free.approvalTitle', baseLang)}
          detail={t('pay.free.approvalDetail', baseLang, {
            gross: `${profile.currencySymbol}${bill.grossSubtotal.toLocaleString()}`,
            reason: freeReason.trim(),
          })}
          amount={bill.grossSubtotal}
          currencySymbol={profile.currencySymbol}
          requestedBy={cashierName}
          tableLabel={tableLabel ?? tableId}
          onCancel={() => setFreeApprovalOpen(false)}
          onApproved={(_decidedBy, approvalId) => {
            setFreeApprovalOpen(false);
            void submitCheckoutWithTenders([], null, null, { reason: freeReason.trim(), approvalId });
          }}
        />
      )}

      {confirmDiscard && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-700 p-5 space-y-4 text-slate-100">
            <div className="text-base font-extrabold">{t('pay.discard.title', lang, { n: tenders.length })}</div>
            <p className="text-xs text-slate-400 leading-relaxed">{t('pay.discard.body', lang)}</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-sm"
              >
                {t('pay.discard.keep', lang)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                className="flex-1 py-2.5 rounded-xl bg-rose-500/90 text-white font-extrabold text-sm"
              >
                {t('pay.discard.leave', lang)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
