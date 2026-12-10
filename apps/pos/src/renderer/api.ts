import {
  DEFAULT_ADS_CONFIG,
  DEFAULT_MEMBERSHIP_POLICY,
  DiscoveryBeaconSchema,
  KDS_ROLES,
  LITE_NETWORK_DEFAULTS,
  buildPinnedIdentityFromBeacon,
  calculateBill,
  diagnoseAndConnectHub,
  getCountryProfile,
  getLanguageOrderForCountry,
  loadBrowserPinnedHub,
  makePosTxnId,
  nextCallNumber,
  parsePairingQueryParams,
  planRefundTenders,
  quotePartialRefund,
  saveBrowserPinnedHub,
  type BillBreakdown,
  type HubConnectionFailureDiagnosis,
  type MembershipPolicy,
  type OrderDiscountInput,
  type OrderServiceType,
  type OwnerApprovalKind,
  type OwnerApprovalRequestDto,
  type PosPermissionCode,
  type PaymentTestMode,
  type PinnedHubIdentity,
  type ProductTaxCategory,
  type StoreAdsConfig,
  type TaxProfilePreset,
  type TenderKind,
  type UiLang,
  type NetworkChangeNoticeDto,
} from '@poscraft-lite/core';
import { t } from './i18n';

export interface StoreSettingsDto {
  id: string;
  storeCode: string;
  storeName: string;
  bizNo: string;
  address: string;
  phone: string;
  country: string;
  currency: string;
  timezone: string;
  taxPresetId: string;
  operationMode: 'POSTPAID' | 'PREPAID';
  memberEnabled: boolean;
  memberPointRateBp: number;
  cdpEnabled: boolean;
  cdpIdleMessage: string;
  tableOrderConfigJson?: string;
  discountPresetsJson?: string;
  memoPresetsJson?: string;
  receiptFooterText?: string;
  paymentTestMode: PaymentTestMode;
  paymentConfigJson: string;
  printerConfigJson: string;
  backupRetentionDays: number;
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙인다 (관리자 웹 설정) */
  takeoutServiceCharge?: boolean;
  backupDir: string | null;
  remoteViewerEnabled: boolean;
  remoteViewerUrl: string | null;
  configVersion: number;
}

export interface CategoryDto {
  categoryId: string;
  code?: string;
  name: string;
  nameI18nJson: string;
  sortOrder: number;
}

export interface OptionItemDto {
  itemId: string;
  name: string;
  nameI18n?: Record<string, string>;
  extraPrice: number;
  soldOutYn?: boolean;
}

export interface OptionGroupDto {
  groupId: string;
  name: string;
  nameI18nJson?: string;
  requiredYn: boolean;
  multiSelectYn: boolean;
  minSelect?: number;
  maxSelect?: number;
  itemsJson: string;
}

export interface ProductDto {
  productId: string;
  code?: string;
  categoryId: string;
  name: string;
  kitchenName?: string;
  nameI18nJson: string;
  price: number;
  taxCategory: string;
  stationCode: string;
  tileColor: string;
  imageUrl?: string | null;
  labelsJson?: string;
  channelVisibilityJson?: string;
  maxQtyPerOrder?: number | null;
  optionGroupIdsJson: string;
  soldOutYn: boolean;
}

export interface DiningTableDto {
  tableId: string;
  zoneName: string;
  tableNo: number;
  label: string;
  seats: number;
  shape?: string;
  posX?: number;
  posY?: number;
}

export interface BusinessDayDto {
  saleDate: string;
  status: 'OPEN' | 'CLOSED';
  openCash: number;
  closeCash: number | null;
  expectedCash: number | null;
  overShort: number | null;
  openedBy: string | null;
  openedAt: string;
  closedAt: string | null;
}

export interface OrderTicketDto {
  ticketId: string;
  saleDate: string;
  tableId: string | null;
  callNo: number | null;
  serviceType: OrderServiceType;
  status: 'OPEN' | 'PAID' | 'VOID' | 'HELD';
  guestCount: number;
  orderDiscountType: string | null;
  orderDiscountValue: number;
  isTest: boolean;
  createdAt: string;
}

export interface OrderLineDto {
  lineId: string;
  ticketId: string;
  productId: string;
  productName: string;
  unitPrice: number;
  optionExtraPrice: number;
  optionsSummary: string;
  qty: number;
  refundedQty: number;
  lineDiscount: number;
  complimentaryYn: boolean;
  lineNetAmount: number;
  taxCategory: string;
  stationCode: string;
  roundNo: number;
  status: 'ACTIVE' | 'VOID';
  memo: string | null;
  /** 테이블 주문 안에서 포장해 가는 품목 */
  takeoutYn?: boolean;
  /** 이 품목을 결제한 영수증 (골라서 먼저 결제한 품목) */
  paidReceiptId?: string | null;
}

export interface TicketWithBillDto {
  ticket: OrderTicketDto;
  lines: OrderLineDto[];
  /** 주문 전체(먼저 결제한 품목 포함)를 한 번에 계산한 합계 */
  bill: BillBreakdown;
  /** 골라서 먼저 결제한 금액 */
  paidAmount?: number;
  /** 아직 받을 금액 */
  remainingAmount?: number;
}

/** 결제할 금액 견적 (허브가 정한 금액 — 골라서 먼저 결제 · 마지막 결제) */
export interface CheckoutQuoteDto {
  bill: BillBreakdown;
  lineIds: string[];
  isFinal: boolean;
  paidBefore: number;
}

export interface MemberDto {
  memberId: string;
  phone: string;
  name: string | null;
  gradeId?: string;
  points: number;
  stamps: number;
}

export interface ReceiptDto {
  receiptId: string;
  saleDate: string;
  receiptNo: number;
  ticketId: string;
  tableLabel: string | null;
  callNo: number | null;
  serviceType: OrderServiceType;
  cashierName: string;
  memberId: string | null;
  earnedPoints: number;
  usedPoints: number;
  grossSubtotal: number;
  discountTotal: number;
  serviceCharge: number;
  taxableSupply: number;
  taxFreeAmount: number;
  taxAmount: number;
  roundingDelta: number;
  totalAmount: number;
  refundedAmount: number;
  status: 'PAID' | 'PARTIAL_REFUNDED' | 'REFUNDED';
  isTest: boolean;
  paidAt: string;
  /** 카드 차액 영수증이면 원 영수증 (반품 때 카드를 취소하고 다시 결제한 것) */
  originReceiptId?: string | null;
  /** 🔒 0원 무료 영수증의 사유 · 승인자 */
  freeSaleReason?: string | null;
  freeSaleApprovedBy?: string | null;
}

export interface PaymentDto {
  paymentId: string;
  receiptId: string;
  tenderKind: TenderKind;
  providerCode: string | null;
  acquirerCode: string | null;
  amount: number;
  cashReceived: number | null;
  cashChange: number | null;
  cashReceiptNo: string | null;
  cashReceiptType: string | null;
  approvalNo: string | null;
  maskedCardNo: string | null;
  posTxnId: string;
  isTest: boolean;
  createdAt: string;
  /** 반품 때 통째로 취소한 카드 결제면 그 반품 기록 */
  canceledRefundId?: string | null;
}

export interface RefundRecordDto {
  refundId: string;
  receiptId: string;
  saleDate: string;
  amount: number;
  cashRefundAmount: number;
  reason: string;
  refundedAt: string;
  /** 통째로 취소한 카드 금액 (예전 기록은 null) */
  cardCancelAmount?: number | null;
  cardReapprovalAmount?: number;
  reapprovalReceiptId?: string | null;
}

/** 계산대 [프린터 설정] — 허브 GET /api/pos/printer-setup */
export interface PosPrinterDto {
  printerId: string;
  name: string;
  kind: 'RECEIPT' | 'KITCHEN' | 'LABEL';
  connType: 'LAN' | 'USB' | 'SIMULATED';
  address: string;
  port: number;
  paperWidth: number;
  copies: number;
  flip: boolean;
  commandLang: string;
  ownerPosNo: string | null;
  openDrawerYn: boolean;
}
export interface PosKitchenFailureDto {
  failId: string;
  at: string;
  stationCode: string;
  stationName: string;
  printerName: string;
  error: string;
  tableLabel: string | null;
  callNo: number | null;
}
export interface PosPrinterSetupDto {
  printers: PosPrinterDto[];
  stations: { stationCode: string; name: string; outputType: string; printerId: string | null }[];
  usbPrinters: { name: string }[] | null;
  canEdit: boolean;
  readOnlyMain: boolean;
  kitchenFailures: PosKitchenFailureDto[];
}
export interface PosPrinterInput {
  printerId?: string;
  name: string;
  kind: 'RECEIPT' | 'KITCHEN' | 'LABEL';
  connType: 'LAN' | 'USB';
  address: string;
  port?: number;
  paperWidth: 58 | 80;
  copies: number;
  flip?: boolean;
  commandLang: 'ESCPOS' | 'ZPL';
  openDrawerYn: boolean;
}

export interface ReceiptDetailDto {
  receipt: ReceiptDto;
  lines: OrderLineDto[];
  payments: PaymentDto[];
  refunds: RefundRecordDto[];
  /** 이 영수증의 카드 차액 영수증과 그 카드 결제 (다음 반품은 이 카드까지 본다) */
  reapprovalReceipts?: { receiptId: string; receiptNo: number; totalAmount: number; paidAt: string }[];
  reapprovalPayments?: PaymentDto[];
  /** 카드 차액 영수증이면 원 영수증 번호 */
  originReceiptNo?: number | null;
}

export interface CashIoDto {
  ioId: string;
  saleDate: string;
  ioType: 'IN' | 'OUT';
  reason: string;
  amount: number;
  createdAt: string;
}

export interface CloseSummaryDto {
  saleDate: string;
  dayStatus: 'OPEN' | 'CLOSED' | 'UNOPENED';
  openCash: number;
  receiptCount: number;
  grossSubtotal: number;
  discountTotal: number;
  serviceChargeTotal: number;
  taxTotal: number;
  roundingTotal: number;
  grossSales: number;
  refundCount: number;
  refundTotal: number;
  cashRefundTotal: number;
  /** 반품 때 통째로 취소한 카드 · 대신 다시 결제한 카드 (카드 차액 영수증, byTender 카드에 들어 있음) */
  cardCancelTotal?: number;
  cardReapprovalTotal?: number;
  netSales: number;
  cashInTotal: number;
  cashOutTotal: number;
  cashSalesTotal: number;
  expectedDrawerCash: number;
  byTender: { tenderKind: string; count: number; amount: number }[];
  byAcquirer: { acquirerCode: string; count: number; amount: number }[];
  openTableCount: number;
  heldOrderCount: number;
}

export interface BootstrapPayload {
  settings: StoreSettingsDto;
  /** 공유기가 바뀐 지 24시간 안이면 순서 안내를 띄운다 */
  networkChange?: NetworkChangeNoticeDto | null;
  langOrder: readonly UiLang[];
  taxPresets: readonly TaxProfilePreset[];
  activeTaxPreset: TaxProfilePreset;
  membershipPolicy?: MembershipPolicy;
  adsConfig?: StoreAdsConfig;
  stations?: { stationCode: string; name: string; outputType: string; cookYn: boolean; warnMin: number; lateMin: number }[];
  printers?: { printerId: string; name: string; kind: string; connType: string; address: string; paperWidth: number }[];
  kdsRoles: readonly string[];
  currentDay: BusinessDayDto | null;
  categories: CategoryDto[];
  optionGroups: OptionGroupDto[];
  products: ProductDto[];
  tables: DiningTableDto[];
  openTickets: TicketWithBillDto[];
  connectedToHub: boolean;
  hubUrl?: string;
  pinnedHub?: PinnedHubIdentity | null;
  recoveredFromNewIp?: boolean;
  connectionFailure?: HubConnectionFailureDiagnosis | null;
  /** 허브 없이 연 미리보기(견본 매장)인지 — 실제 매장 계산대는 늘 false 이고, 허브가 없으면 쓸 수 없게 막는다 */
  offlinePreview?: boolean;
}

export interface DraftCartItem {
  draftId: string;
  productId: string;
  productName: string;
  unitPrice: number;
  optionExtraPrice: number;
  optionsSummary: string;
  qty: number;
  lineDiscount: number;
  isComplimentary: boolean;
  taxCategory: ProductTaxCategory;
  memo: string;
  /** 무상 증정 권한이 없는 사원이 이 줄에 받은 승인 건 (허브가 주문 전송·결제 때 확인한다) */
  approvalId?: string;
  /** 테이블 주문 안에서 포장해 가는 품목 */
  takeout?: boolean;
}

export interface AuthenticatedEmployee {
  employeeId: string;
  empNo: string;
  name: string;
  title?: string;
  roleId?: string;
  roleName?: string;
  posPermissions?: string[];
  isAdmin: boolean;
  uiLang: string | null;
}

function resolveDeviceMode(): 'MAIN_POS' | 'SUB_POS' {
  const params = new URLSearchParams(window.location.search);
  return params.get('device') === 'SUB_POS' ? 'SUB_POS' : 'MAIN_POS';
}

export const POS_DEVICE_MODE = resolveDeviceMode();
/** 이 계산대 번호 — 메인 01 · 보조 02 (허브 주문의 posNo 와 같은 규칙). 은행 EDC 의 "쓰는 계산대" 지정에 쓴다 */
export const THIS_POS_NO = POS_DEVICE_MODE === 'SUB_POS' ? '02' : '01';

const initialPosPair = parsePairingQueryParams(window.location.search);

function resolveInitialHubUrl(): string {
  if (initialPosPair.explicitUrl) return initialPosPair.explicitUrl;
  const pinned = loadBrowserPinnedHub();
  if (pinned?.fixedHubUrl && POS_DEVICE_MODE === 'SUB_POS') return pinned.fixedHubUrl;
  const saved = window.localStorage.getItem('poscraft_lite_hub_url');
  if (saved && POS_DEVICE_MODE === 'SUB_POS') return saved;
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_HUB_URL;
  if (envUrl) return envUrl.replace(/\/+$/, '');
  return `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
}

export let HUB_BASE_URL = resolveInitialHubUrl();

export function resolvePosMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url;
  return `${HUB_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
}

// ============================================================================
// 브라우저 단독 미리보기용 로컬 인메모리 폴백 (Hub 미실행 시에도 동일 코어 계산 엔진으로 작동)
// ============================================================================

// i18n-ignore-start (허브 없이 여는 오프라인 미리보기의 견본 매장·상품·직원 이름 — 번역 대상 문구가 아니라 데이터)
const previewState = (() => {
  const profile = getCountryProfile('KR');
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const settings: StoreSettingsDto = {
    id: 'MAIN',
    storeCode: 'S001',
    storeName: 'POSCraft Lite 서울본점',
    bizNo: '123-45-67890',
    address: '서울특별시 마포구 월드컵북로',
    phone: '02-1234-5678',
    country: 'KR',
    currency: 'KRW',
    timezone: 'Asia/Seoul',
    taxPresetId: profile.defaultTaxPresetId,
    operationMode: 'POSTPAID',
    memberEnabled: true,
    memberPointRateBp: 300,
    cdpEnabled: true,
    cdpIdleMessage: '환영합니다! 주문 내역이 이곳에 표시됩니다.',
    paymentTestMode: 'OFF',
    paymentConfigJson: '{}',
    printerConfigJson: '{}',
    backupRetentionDays: 30,
    backupDir: './backup',
    remoteViewerEnabled: false,
    remoteViewerUrl: null,
    configVersion: 1,
  };

  const categories: CategoryDto[] = [
    { categoryId: 'CAT-MAIN', name: '대표 요리', nameI18nJson: JSON.stringify({ ko: '대표 요리', id: 'Menu Utama', en: 'Signature Dishes', zh: '招牌主菜', ja: '看板料理' }), sortOrder: 1 },
    { categoryId: 'CAT-SIDE', name: '사이드 · 식사', nameI18nJson: JSON.stringify({ ko: '사이드 · 식사', id: 'Camilan', en: 'Sides & Rice', zh: '小吃与主食', ja: 'サイド・食事' }), sortOrder: 2 },
    { categoryId: 'CAT-DRINK', name: '음료 · 주류', nameI18nJson: JSON.stringify({ ko: '음료 · 주류', id: 'Minuman', en: 'Drinks', zh: '饮品', ja: 'ドリンク' }), sortOrder: 3 },
  ];

  const optionGroups: OptionGroupDto[] = [
    {
      groupId: 'OPT-SPICY',
      name: '맵기 선택',
      requiredYn: true,
      multiSelectYn: false,
      itemsJson: JSON.stringify([
        { itemId: 'SP1', name: '순한맛', extraPrice: 0 },
        { itemId: 'SP2', name: '기본맛', extraPrice: 0 },
        { itemId: 'SP3', name: '매운맛', extraPrice: 500 },
      ]),
    },
    {
      groupId: 'OPT-TOPPING',
      name: '토핑 추가',
      requiredYn: false,
      multiSelectYn: true,
      itemsJson: JSON.stringify([
        { itemId: 'TP1', name: '모짜렐라 치즈', extraPrice: 2000 },
        { itemId: 'TP2', name: '계란 추가', extraPrice: 1000 },
      ]),
    },
  ];

  const products: ProductDto[] = [
    { productId: 'PRD-01', categoryId: 'CAT-MAIN', name: '로제 떡볶이', nameI18nJson: JSON.stringify({ ko: '로제 떡볶이', id: 'Tteokbokki Spesial', en: 'Rose Tteokbokki', zh: '玫瑰炒年糕', ja: 'ロゼトッポッキ' }), price: 14000, taxCategory: 'TAXABLE', stationCode: 'HOT', tileColor: 'rose', optionGroupIdsJson: JSON.stringify(['OPT-SPICY', 'OPT-TOPPING']), soldOutYn: false },
    { productId: 'PRD-02', categoryId: 'CAT-MAIN', name: '순살 크리스피 치킨', nameI18nJson: JSON.stringify({ ko: '순살 크리스피 치킨', id: 'Ayam Goreng Korea', en: 'Crispy Chicken', zh: '无骨脆皮炸鸡', ja: '骨なしクリスピーチキン' }), price: 19000, taxCategory: 'TAXABLE', stationCode: 'HOT', tileColor: 'amber', optionGroupIdsJson: '[]', soldOutYn: false },
    { productId: 'PRD-03', categoryId: 'CAT-SIDE', name: '참치마요 김밥', nameI18nJson: JSON.stringify({ ko: '참치마요 김밥', id: 'Kimbap Tuna', en: 'Tuna Kimbap', zh: '金枪鱼紫菜包饭', ja: 'ツナマヨキンパ' }), price: 5500, taxCategory: 'TAXABLE', stationCode: 'HOT', tileColor: 'emerald', optionGroupIdsJson: '[]', soldOutYn: false },
    { productId: 'PRD-04', categoryId: 'CAT-SIDE', name: '수제 군만두 (6p)', nameI18nJson: JSON.stringify({ ko: '수제 군만두 (6p)', id: 'Mandu Goreng', en: 'Fried Dumplings', zh: '香煎饺子', ja: '焼き餃子' }), price: 6000, taxCategory: 'TAXABLE', stationCode: 'HOT', tileColor: 'sky', optionGroupIdsJson: '[]', soldOutYn: false },
    { productId: 'PRD-05', categoryId: 'CAT-DRINK', name: '아이스 아메리카노', nameI18nJson: JSON.stringify({ ko: '아이스 아메리카노', id: 'Es Americano', en: 'Iced Americano', zh: '冰美式咖啡', ja: 'アイスアメリカーノ' }), price: 4000, taxCategory: 'TAXABLE', stationCode: 'DRINK', tileColor: 'indigo', optionGroupIdsJson: '[]', soldOutYn: false },
    { productId: 'PRD-06', categoryId: 'CAT-DRINK', name: '수제 레몬에이드', nameI18nJson: JSON.stringify({ ko: '수제 레몬에이드', id: 'Ade Lemon', en: 'Fresh Lemonade', zh: '鲜榨柠檬汽水', ja: '自家製レモネード' }), price: 5500, taxCategory: 'TAXABLE', stationCode: 'DRINK', tileColor: 'violet', optionGroupIdsJson: '[]', soldOutYn: false },
  ];

  const tables: DiningTableDto[] = Array.from({ length: 12 }, (_, idx) => ({
    tableId: `T${String(idx + 1).padStart(2, '0')}`,
    zoneName: idx < 8 ? '메인홀' : '단체룸',
    tableNo: idx + 1,
    label: String(idx + 1),
    seats: idx < 8 ? 4 : 6,
  }));

  return {
    settings,
    categories,
    optionGroups,
    products,
    tables,
    currentDay: {
      saleDate: today,
      status: 'OPEN' as 'OPEN' | 'CLOSED',
      openCash: 100_000,
      closeCash: null as number | null,
      expectedCash: null as number | null,
      overShort: null as number | null,
      openedBy: '점주(관리자)',
      openedAt: new Date().toISOString(),
      closedAt: null as string | null,
    } as BusinessDayDto | null,
    tickets: [] as OrderTicketDto[],
    lines: [] as OrderLineDto[],
    receipts: [] as ReceiptDetailDto[],
    cashIo: [] as CashIoDto[],
    members: [
      { memberId: 'MEM-01', phone: '01012345678', name: '김단골', points: 4500, stamps: 7 },
    ] as MemberDto[],
  };
})();
// i18n-ignore-end

function getPreviewTaxPreset(): TaxProfilePreset {
  const p = getCountryProfile(previewState.settings.country);
  return p.taxPresets.find((t) => t.id === previewState.settings.taxPresetId) ?? p.taxPresets[0]!;
}

function buildPreviewTicketViews(): TicketWithBillDto[] {
  const preset = getPreviewTaxPreset();
  return previewState.tickets
    .filter((t) => t.status === 'OPEN' || t.status === 'HELD')
    .map((ticket) => {
      const tLines = previewState.lines.filter((l) => l.ticketId === ticket.ticketId);
      const active = tLines.filter((l) => l.status === 'ACTIVE');
      const bill = calculateBill(
        active.map((l) => ({
          lineId: l.lineId,
          unitPrice: l.unitPrice,
          optionExtraPrice: l.optionExtraPrice,
          qty: l.qty,
          lineDiscount: l.lineDiscount,
          isComplimentary: l.complimentaryYn,
          taxCategory: l.taxCategory as ProductTaxCategory,
        })),
        preset,
        { serviceType: ticket.serviceType },
      );
      return { ticket, lines: tLines, bill };
    });
}

let isHubOnline = true;
/** 지금 견본 매장 미리보기인지 — 미리보기일 때만 주문 · 결제 · 영수증을 이 화면 안에서 흉내 낸다 */
let offlinePreview = false;
/** 마지막으로 허브에서 받은 진짜 매장 정보 — 끊기면 화면 뒤에 그대로 두고(쓸 수 없게) 다시 붙기를 기다린다 */
let lastGoodBoot: BootstrapPayload | null = null;
/**
 * 실제 매장 계산대인지 — 설치한 계산대 프로그램(Electron)이거나, 허브와 짝지은 적이 있거나, 주소를 받아 열었다.
 * 실제 매장 계산대는 허브가 없을 때 견본 매장으로 주문 · 결제 · 영수증을 "성공"시키지 않는다 (가짜 승인번호 금지).
 */
const isStorePos = (): boolean =>
  Boolean((window as unknown as { posCraftBridge?: unknown }).posCraftBridge) ||
  loadBrowserPinnedHub() !== null ||
  Boolean(initialPosPair.explicitUrl);

/** 계산대 PIN 로그인 세션 토큰. 메모리에만 둔다 — 화면을 새로 열면 다시 로그인한다 */
let staffSessionToken: string | null = null;
/** 허브가 세션을 더는 받지 않을 때(허브 재시작 · 만료 · 퇴사 처리) 화면에 알리는 이벤트 */
export const POS_SESSION_ENDED_EVENT = 'poscraft-lite-pos-session-ended';

/** 지금 화면 언어 — 허브에 `accept-language` 로 알려 서버가 오류 문구를 그 언어로 돌려주게 한다 */
let currentUiLang: UiLang = 'ko';
export function setApiUiLang(lang: UiLang): void {
  currentUiLang = lang;
}

/** 매장 기준 언어 (국가의 첫 언어) — 서버에 저장되어 다른 기기에서 보이는 문구는 이 언어로 쓴다 */
export function storeBaseLang(country: string | null | undefined): UiLang {
  return getLanguageOrderForCountry(country || 'KR')[0] ?? 'ko';
}

async function hubFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const sentToken = staffSessionToken;
  const res = await fetch(`${HUB_BASE_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}),
      'accept-language': currentUiLang,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    let errCode = '';
    let canChangeHere: boolean | undefined;
    try {
      const body = (await res.json()) as { message?: string; code?: string; canChangeHere?: boolean };
      if (body.message) errMsg = body.message;
      if (body.code) errCode = body.code;
      canChangeHere = body.canChangeHere;
    } catch {
      // ignore
    }
    if (res.status === 401 && errCode === 'STAFF_LOGIN_REQUIRED' && sentToken && sentToken === staffSessionToken) {
      staffSessionToken = null;
      window.dispatchEvent(new Event(POS_SESSION_ENDED_EVENT));
    }
    // code: 허브의 오류 종류 (예: APPROVAL_INVALID · PIN_CHANGE_REQUIRED) — 화면이 종류에 따라 다르게 대응할 때 쓴다
    throw Object.assign(new Error(errMsg), { code: errCode, canChangeHere });
  }
  return (await res.json()) as T;
}

let lastSubPosHeartbeatMs = 0;

export const posApi = {
  async bootstrap(): Promise<BootstrapPayload> {
    const fetchConnected = async (recoveredFromNewIp = false): Promise<BootstrapPayload> => {
      const [data, rawBeacon] = await Promise.all([
        hubFetch<Omit<BootstrapPayload, 'connectedToHub'>>('/api/store/bootstrap'),
        hubFetch<unknown>('/api/discover').catch(() => null),
      ]);
      isHubOnline = true;
      let pinnedHub = loadBrowserPinnedHub();
      if (rawBeacon) {
        try {
          const beacon = DiscoveryBeaconSchema.parse(rawBeacon);
          pinnedHub = buildPinnedIdentityFromBeacon(HUB_BASE_URL, beacon);
          saveBrowserPinnedHub(pinnedHub);
          window.localStorage.setItem('poscraft_lite_hub_url', HUB_BASE_URL);
        } catch {
          // ignore
        }
      }
      if (POS_DEVICE_MODE === 'SUB_POS' && Date.now() - lastSubPosHeartbeatMs >= 60_000) {
        lastSubPosHeartbeatMs = Date.now();
        const subId = window.localStorage.getItem('poscraft_lite_subpos_id') ?? `SUB-${Math.random().toString(36).slice(2, 7)}`;
        window.localStorage.setItem('poscraft_lite_subpos_id', subId);
        void hubFetch('/api/devices/heartbeat', {
          method: 'POST',
          body: JSON.stringify({ deviceId: subId, deviceKind: 'SUB_POS', label: t('api.subPosLabel', storeBaseLang(data.settings.country)) }),
        }).catch(() => {});
      }
      offlinePreview = false;
      lastGoodBoot = {
        ...data,
        connectedToHub: true,
        hubUrl: HUB_BASE_URL,
        pinnedHub,
        recoveredFromNewIp,
        connectionFailure: null,
        offlinePreview: false,
      };
      return lastGoodBoot;
    };

    try {
      return await fetchConnected(false);
    } catch {
      const storedPin = loadBrowserPinnedHub();
      const mergedPin: Partial<PinnedHubIdentity> | null =
        storedPin || initialPosPair.hintedIdentity ? { ...storedPin, ...initialPosPair.hintedIdentity } : null;

      // 1단계(기억된 Fixed IP) -> 2단계(mDNS) -> 3단계(현재 서브넷 1~254 스캔 + hubUid/MAC 검증) 자동 복구 시도
      const diag = await diagnoseAndConnectHub({
        lastKnownUrl: window.localStorage.getItem('poscraft_lite_hub_url'),
        pinnedIdentity: mergedPin,
        currentHostname: window.location.hostname,
      });
      if (diag.ok) {
        HUB_BASE_URL = diag.discovery.hubUrl;
        saveBrowserPinnedHub(diag.discovery.updatedPin);
        window.localStorage.setItem('poscraft_lite_hub_url', diag.discovery.hubUrl);
        return await fetchConnected(diag.discovery.ipChangedFromPinned);
      }

      isHubOnline = false;
      const forceShowFailure =
        POS_DEVICE_MODE === 'SUB_POS' ||
        Boolean(mergedPin) ||
        new URLSearchParams(window.location.search).get('unreachable') === '1';
      const profile = getCountryProfile(previewState.settings.country);
      // 실제 매장 계산대: 견본 매장을 열지 않는다 — 연결 창만 띄우고(닫을 수 없음) 다시 붙기를 기다린다
      if (isStorePos()) {
        offlinePreview = false;
        if (lastGoodBoot) {
          return { ...lastGoodBoot, connectedToHub: false, hubUrl: HUB_BASE_URL, pinnedHub: storedPin, recoveredFromNewIp: false, connectionFailure: diag.diagnosis, offlinePreview: false };
        }
        return {
          settings: { ...previewState.settings, storeName: mergedPin?.storeName || '' },
          langOrder: getLanguageOrderForCountry(previewState.settings.country),
          taxPresets: profile.taxPresets,
          activeTaxPreset: getPreviewTaxPreset(),
          membershipPolicy: DEFAULT_MEMBERSHIP_POLICY,
          adsConfig: DEFAULT_ADS_CONFIG,
          kdsRoles: [...KDS_ROLES],
          currentDay: null,
          categories: [],
          optionGroups: [],
          products: [],
          tables: [],
          openTickets: [],
          connectedToHub: false,
          hubUrl: HUB_BASE_URL,
          pinnedHub: storedPin,
          recoveredFromNewIp: false,
          connectionFailure: diag.diagnosis,
          offlinePreview: false,
        };
      }
      offlinePreview = true;
      return {
        offlinePreview: true,
        settings: { ...previewState.settings },
        langOrder: getLanguageOrderForCountry(previewState.settings.country),
        taxPresets: profile.taxPresets,
        activeTaxPreset: getPreviewTaxPreset(),
        membershipPolicy: DEFAULT_MEMBERSHIP_POLICY,
        adsConfig: DEFAULT_ADS_CONFIG,
        kdsRoles: [...KDS_ROLES],
        currentDay: previewState.currentDay ? { ...previewState.currentDay } : null,
        categories: [...previewState.categories],
        optionGroups: [...previewState.optionGroups],
        products: [...previewState.products],
        tables: [...previewState.tables],
        openTickets: buildPreviewTicketViews(),
        connectedToHub: false,
        hubUrl: HUB_BASE_URL,
        pinnedHub: storedPin,
        recoveredFromNewIp: false,
        connectionFailure: forceShowFailure ? diag.diagnosis : null,
      };
    }
  },

  async manualConnectHub(rawInputUrl: string): Promise<BootstrapPayload> {
    const trimmed = rawInputUrl.trim().replace(/\/+$/, '');
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}${trimmed.includes(':') ? '' : `:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`}`;
    const found = await diagnoseAndConnectHub({ explicitUrl: normalized, enableFullSubnetScan: false });
    if (!found.ok) {
      throw new Error(t('api.hubNoResponse', currentUiLang, { url: normalized }));
    }
    HUB_BASE_URL = found.discovery.hubUrl;
    saveBrowserPinnedHub(found.discovery.updatedPin);
    window.localStorage.setItem('poscraft_lite_hub_url', HUB_BASE_URL);
    return this.bootstrap();
  },

  subscribeRealtime(onEvent: (ev: { type: string; payload?: unknown }) => void): () => void {
    // 끊기면 3초마다 다시 붙는다(그때의 허브 주소로). 다시 붙으면 끊긴 동안 바뀐 설정·메뉴를 읽도록 'ws.reconnected' 를 한 번 보낸다
    let ws: WebSocket | null = null;
    let closedByCaller = false;
    let hadFirstOpen = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      if (closedByCaller) return;
      try {
        ws = new WebSocket(HUB_BASE_URL.replace(/^http/, 'ws') + '/ws');
        ws.onopen = () => {
          if (hadFirstOpen) onEvent({ type: 'ws.reconnected' });
          hadFirstOpen = true;
        };
        ws.onmessage = (e) => {
          try {
            onEvent(JSON.parse(String(e.data)) as { type: string; payload?: unknown });
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!closedByCaller) timer = setTimeout(connect, 3000);
        };
      } catch {
        // 허브 없는 미리보기
        if (!closedByCaller) timer = setTimeout(connect, 5000);
      }
    };
    connect();
    return () => {
      closedByCaller = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  },

  /** 로그인한 사원의 화면 언어를 사원 계정에 저장 (다음 로그인 때 그 언어로 연다). 허브 없는 미리보기에서는 아무 일도 하지 않는다 */
  async saveMyLang(lang: UiLang): Promise<void> {
    if (!isHubOnline) return;
    await hubFetch('/api/auth/me/lang', { method: 'PUT', body: JSON.stringify({ lang }) });
  },

  async login(empNo: string, pin: string): Promise<AuthenticatedEmployee> {
    if (isHubOnline) {
      const { sessionToken, ...employee } = await hubFetch<AuthenticatedEmployee & { sessionToken?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ empNo, pin }),
      });
      staffSessionToken = sessionToken ?? null;
      return employee;
    }
    if (
      (empNo === '0001' && pin === '000000') ||
      (empNo === '1001' && pin === '111111') ||
      (empNo === '1002' && pin === '222222')
    ) {
      return {
        employeeId: `EMP-${empNo}`,
        empNo,
        name: empNo === '0001' ? t('api.demo.owner', currentUiLang) : empNo === '1001' ? t('api.demo.manager', currentUiLang) : t('api.demo.cashier', currentUiLang),
        isAdmin: empNo === '0001',
        posPermissions:
          empNo === '0001'
            ? ['*']
            : empNo === '1001'
              ? ['DISCOUNT', 'SERVICE_LINE', 'LINE_VOID', 'SALES_SUMMARY', 'RCPT_REFUND', 'CASH_IO', 'PRINTER_SETUP']
              : ['CASH_IO'],
        uiLang: null,
      };
    }
    throw new Error(t('api.loginFailed', currentUiLang));
  },

  /** 로그인 화면용: 기본 계정 빠른 입력을 보여도 되는 허브인지(미리보기), 첫 실행 안내가 필요한지 */
  async getAuthStatus(): Promise<{ defaultPinsAllowed: boolean; canChangeHere: boolean; initialPinPending: boolean } | null> {
    if (!isHubOnline) return null;
    return hubFetch<{ defaultPinsAllowed: boolean; canChangeHere: boolean; initialPinPending: boolean }>('/api/auth/status').catch(() => null);
  },

  /** 본인 PIN 변경. 기본 PIN 은 메인 계산대 PC 에서만 바꿀 수 있다 (허브가 확인) */
  async changePin(empNo: string, currentPin: string, newPin: string): Promise<void> {
    await hubFetch('/api/auth/change-pin', { method: 'POST', body: JSON.stringify({ empNo, currentPin, newPin }) });
  },

  /** 허브의 세션을 끝낸다 (계산대 로그아웃) */
  async logout(): Promise<void> {
    if (isHubOnline && staffSessionToken) {
      await hubFetch('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    }
    staffSessionToken = null;
  },

  async openDay(openCash: number, employeeName: string): Promise<BusinessDayDto> {
    if (isHubOnline) {
      return hubFetch<BusinessDayDto>('/api/day/open', {
        method: 'POST',
        body: JSON.stringify({ openCash, employeeName }),
      });
    }
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    previewState.currentDay = {
      saleDate: today,
      status: 'OPEN',
      openCash,
      closeCash: null,
      expectedCash: null,
      overShort: null,
      openedBy: employeeName,
      openedAt: new Date().toISOString(),
      closedAt: null,
    };
    return previewState.currentDay;
  },

  async toggleSoldOut(productId: string, soldOutYn: boolean) {
    if (isHubOnline) {
      return hubFetch(`/api/catalog/products/${productId}/sold-out`, {
        method: 'PATCH',
        body: JSON.stringify({ soldOutYn }),
      });
    }
    const target = previewState.products.find((p) => p.productId === productId);
    if (target) target.soldOutYn = soldOutYn;
    return target;
  },

  async submitOrder(input: {
    tableId: string | null;
    serviceType: OrderServiceType;
    holdOnly?: boolean;
    lines: {
      productId: string;
      qty: number;
      optionExtraPrice?: number;
      optionsSummary?: string;
      lineDiscount?: number;
      isComplimentary?: boolean;
      memo?: string;
      /** 무상 증정 권한이 없는 사원이 받은 승인 건 */
      approvalId?: string;
      /** 테이블 주문 안에서 포장해 가는 품목 */
      takeout?: boolean;
    }[];
  }): Promise<TicketWithBillDto> {
    if (isHubOnline) {
      return hubFetch<TicketWithBillDto>('/api/orders/submit', {
        method: 'POST',
        body: JSON.stringify({ ...input, channel: POS_DEVICE_MODE }),
      });
    }
    const today = previewState.currentDay?.saleDate ?? '20261127';
    let tkt =
      input.tableId && !input.holdOnly
        ? previewState.tickets.find((t) => t.tableId === input.tableId && t.status === 'OPEN')
        : undefined;
    let roundNo = 1;
    if (!tkt) {
      tkt = {
        ticketId: `TKT-${Math.random().toString(36).slice(2, 8)}`,
        saleDate: today,
        tableId: input.holdOnly ? null : input.tableId,
        callNo: null,
        serviceType: input.serviceType,
        status: input.holdOnly ? 'HELD' : 'OPEN',
        guestCount: 2,
        orderDiscountType: null,
        orderDiscountValue: 0,
        isTest: previewState.settings.paymentTestMode !== 'OFF',
        createdAt: new Date().toISOString(),
      };
      previewState.tickets.push(tkt);
    } else {
      const prev = previewState.lines.filter((l) => l.ticketId === tkt!.ticketId);
      roundNo = prev.reduce((m, l) => Math.max(m, l.roundNo), 0) + 1;
    }

    for (const d of input.lines) {
      const prod = previewState.products.find((p) => p.productId === d.productId);
      if (!prod) continue;
      previewState.lines.push({
        lineId: `LN-${Math.random().toString(36).slice(2, 8)}`,
        ticketId: tkt.ticketId,
        productId: prod.productId,
        productName: prod.name,
        unitPrice: prod.price,
        optionExtraPrice: d.optionExtraPrice ?? 0,
        optionsSummary: d.optionsSummary ?? '',
        qty: d.qty,
        refundedQty: 0,
        lineDiscount: d.lineDiscount ?? 0,
        complimentaryYn: Boolean(d.isComplimentary),
        lineNetAmount: 0,
        taxCategory: prod.taxCategory,
        stationCode: prod.stationCode,
        roundNo,
        status: 'ACTIVE',
        memo: d.memo ?? null,
      });
    }
    return buildPreviewTicketViews().find((v) => v.ticket.ticketId === tkt!.ticketId)!;
  },

  /** 아직 결제하지 않은 품목의 포장 여부 (테이블 주문 안에서 포장해 가는 품목) */
  async setLineTakeout(ticketId: string, lineId: string, takeout: boolean): Promise<TicketWithBillDto> {
    return hubFetch<TicketWithBillDto>(`/api/orders/${encodeURIComponent(ticketId)}/lines/${encodeURIComponent(lineId)}/takeout`, {
      method: 'POST',
      body: JSON.stringify({ takeout }),
    });
  },

  /** 결제할 금액 견적 — 골라서 먼저 결제 · 먼저 결제한 뒤 남은 금액은 허브가 정한 금액을 그대로 받는다 */
  async quoteCheckout(
    ticketId: string,
    lineIds: string[] | null,
    serviceType: OrderServiceType,
    orderDiscount: OrderDiscountInput | null,
  ): Promise<CheckoutQuoteDto> {
    return hubFetch<CheckoutQuoteDto>(`/api/orders/${encodeURIComponent(ticketId)}/quote`, {
      method: 'POST',
      body: JSON.stringify({ lineIds, serviceType, orderDiscount }),
    });
  },

  async voidLine(ticketId: string, lineId: string) {
    if (isHubOnline) {
      return hubFetch(`/api/orders/${ticketId}/lines/${lineId}/void`, { method: 'POST', body: '{}' });
    }
    const line = previewState.lines.find((l) => l.ticketId === ticketId && l.lineId === lineId);
    if (line) line.status = 'VOID';
    const rem = previewState.lines.filter((l) => l.ticketId === ticketId && l.status === 'ACTIVE');
    if (rem.length === 0) {
      const t = previewState.tickets.find((x) => x.ticketId === ticketId);
      if (t) t.status = 'VOID';
    }
  },

  async discardTicket(ticketId: string) {
    if (isHubOnline) {
      return hubFetch(`/api/orders/${ticketId}`, { method: 'DELETE' });
    }
    const t = previewState.tickets.find((x) => x.ticketId === ticketId);
    if (t) t.status = 'VOID';
  },

  async moveOrMergeTable(fromTableId: string, toTableId: string): Promise<{ action: 'MOVED' | 'MERGED'; ticketId: string }> {
    if (isHubOnline) {
      return hubFetch('/api/tables/move-merge', {
        method: 'POST',
        body: JSON.stringify({ fromTableId, toTableId }),
      });
    }
    const src = previewState.tickets.find((t) => t.tableId === fromTableId && t.status === 'OPEN');
    if (!src) throw new Error(t('api.noOpenOrderOnSource', currentUiLang));
    const dst = previewState.tickets.find((t) => t.tableId === toTableId && t.status === 'OPEN');
    if (!dst) {
      src.tableId = toTableId;
      return { action: 'MOVED', ticketId: src.ticketId };
    }
    for (const l of previewState.lines) {
      if (l.ticketId === src.ticketId) l.ticketId = dst.ticketId;
    }
    src.status = 'VOID';
    return { action: 'MERGED', ticketId: dst.ticketId };
  },

  async searchMembers(q: string): Promise<MemberDto[]> {
    if (isHubOnline) {
      return hubFetch<MemberDto[]>(`/api/members?q=${encodeURIComponent(q)}`);
    }
    if (!previewState.settings.memberEnabled) throw new Error(t('api.memberDisabled', currentUiLang));
    const clean = q.trim();
    if (!clean) return [...previewState.members];
    return previewState.members.filter((m) => m.phone.includes(clean) || (m.name ?? '').includes(clean));
  },

  async registerMember(phone: string, name: string, consentPrivacy = true): Promise<MemberDto> {
    if (isHubOnline) {
      return hubFetch<MemberDto>('/api/members', {
        method: 'POST',
        body: JSON.stringify({ phone, name, consentPrivacy, source: 'POS' }),
      });
    }
    const m: MemberDto = {
      memberId: `MEM-${Math.random().toString(36).slice(2, 6)}`,
      phone: phone.replace(/[^0-9]/g, ''),
      name: name.trim() || null,
      gradeId: 'GRD-NORMAL',
      points: 0,
      stamps: 0,
    };
    previewState.members.unshift(m);
    return m;
  },

  async clockAttendance(empNo: string, pin: string, action: 'IN' | 'OUT'): Promise<{ employeeName: string; clockIn: string; clockOut: string | null; workedMin: number | null }> {
    if (isHubOnline) {
      return hubFetch('/api/attendance/clock', {
        method: 'POST',
        body: JSON.stringify({ empNo, pin, action }),
      });
    }
    return { employeeName: empNo, clockIn: new Date().toISOString(), clockOut: action === 'OUT' ? new Date().toISOString() : null, workedMin: 1 };
  },

  async checkout(payload: {
    ticketId?: string | null;
    tableId?: string | null;
    serviceType: OrderServiceType;
    draftLines?: {
      productId: string;
      qty: number;
      optionExtraPrice?: number;
      optionsSummary?: string;
      lineDiscount?: number;
      isComplimentary?: boolean;
      memo?: string;
      /** 무상 증정 권한이 없는 사원이 받은 승인 건 */
      approvalId?: string;
      /** 테이블 주문 안에서 포장해 가는 품목 */
      takeout?: boolean;
    }[];
    orderDiscount?: OrderDiscountInput | null;
    tenders: {
      tenderKind: TenderKind;
      amount: number;
      providerCode?: string | null;
      acquirerCode?: string | null;
      cashReceived?: number | null;
      cashReceiptType?: 'INCOME' | 'EXPENSE' | 'SELF' | null;
      /** 현금영수증: 단말기에서 발행한 승인번호 */
      cashReceiptNo?: string | null;
      approvalNo?: string | null;
      /** 카드 끝 4자리로 만든 가린 번호 (전체 카드번호는 받지 않는다) */
      maskedCardNo?: string | null;
      voucherFaceTotal?: number | null;
    }[];
    memberId?: string | null;
    /** 결제창이 한 번 정한 요청 번호 — 같은 번호가 다시 가면 허브가 새로 결제하지 않고 첫 영수증을 돌려준다 */
    requestId?: string;
    cashierName?: string;
    /** 할인 권한이 없는 사원이 받은 승인 건 */
    discountApprovalId?: string | null;
    /** 골라서 먼저 결제: 이 품목만 결제한다 */
    lineIds?: string[] | null;
    /** 🔒 받을 돈이 0원인 주문: 사유 1~100자 + FREE_SALE 승인 건 (권한이 있어도 승인 건이 필요하다) */
    freeSale?: { reason: string; approvalId: string } | null;
  }): Promise<ReceiptDetailDto> {
    if (isHubOnline) {
      return hubFetch<ReceiptDetailDto>('/api/checkout', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    }

    let tktId = payload.ticketId ?? null;
    if (payload.draftLines && payload.draftLines.length > 0) {
      const sub = await this.submitOrder({
        tableId: payload.tableId ?? null,
        serviceType: payload.serviceType,
        lines: payload.draftLines,
      });
      tktId = sub.ticket.ticketId;
    }
    const tkt = previewState.tickets.find((t) => t.ticketId === tktId);
    if (!tkt) throw new Error(t('api.noOrderToPay', currentUiLang));
    const activeLines = previewState.lines.filter((l) => l.ticketId === tkt.ticketId && l.status === 'ACTIVE');
    const preset = getPreviewTaxPreset();
    const bill = calculateBill(
      activeLines.map((l) => ({
        lineId: l.lineId,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice,
        qty: l.qty,
        lineDiscount: l.lineDiscount,
        isComplimentary: l.complimentaryYn,
        taxCategory: l.taxCategory as ProductTaxCategory,
      })),
      preset,
      {
        serviceType: payload.serviceType,
        orderDiscounts: payload.orderDiscount ? [payload.orderDiscount] : [],
      },
    );
    activeLines.forEach((l) => {
      l.lineNetAmount = bill.lineNetAmounts[l.lineId] ?? 0;
    });

    tkt.status = 'PAID';
    const isTest = previewState.settings.paymentTestMode !== 'OFF';
    const usedCallNos = new Set(previewState.receipts.map((r) => r.receipt.callNo).filter((n): n is number => n !== null));
    const callNo =
      previewState.settings.operationMode === 'PREPAID' || payload.serviceType === 'TAKEOUT'
        ? nextCallNumber({ lastCallNo: previewState.receipts[0]?.receipt.callNo ?? null, lastIssuedAtMs: Date.now(), nowMs: Date.now(), usedToday: usedCallNos })
        : null;

    const usedPoints = payload.tenders.filter((t) => t.tenderKind === 'POINT').reduce((a, b) => a + b.amount, 0);
    const earnedPoints =
      !isTest && previewState.settings.memberEnabled && payload.memberId
        ? Math.floor(((bill.total - usedPoints) * previewState.settings.memberPointRateBp) / 10_000)
        : 0;
    if (!isTest && payload.memberId) {
      const m = previewState.members.find((x) => x.memberId === payload.memberId);
      if (m) m.points = Math.max(0, m.points - usedPoints + earnedPoints);
    }

    const rcpNo = previewState.receipts.length + 1;
    const receiptId = `RCP-${String(rcpNo).padStart(4, '0')}`;
    const paidAt = new Date().toISOString();
    const tableRow = tkt.tableId ? previewState.tables.find((tb) => tb.tableId === tkt.tableId) : null;

    const detail: ReceiptDetailDto = {
      receipt: {
        receiptId,
        saleDate: previewState.currentDay?.saleDate ?? '20261127',
        receiptNo: rcpNo,
        ticketId: tkt.ticketId,
        tableLabel: tableRow?.label ?? tkt.tableId,
        callNo,
        serviceType: payload.serviceType,
        cashierName: payload.cashierName ?? 'Admin',
        memberId: payload.memberId ?? null,
        earnedPoints,
        usedPoints,
        grossSubtotal: bill.grossSubtotal,
        discountTotal: bill.discountTotal,
        serviceCharge: bill.serviceCharge,
        taxableSupply: bill.taxableSupply,
        taxFreeAmount: bill.taxFreeAmount,
        taxAmount: bill.taxAmount,
        roundingDelta: bill.roundingDelta,
        totalAmount: bill.total,
        refundedAmount: 0,
        status: 'PAID',
        isTest,
        paidAt,
      },
      lines: activeLines,
      payments: payload.tenders.map((td, idx) => ({
        paymentId: `PAY-${rcpNo}-${idx}`,
        receiptId,
        tenderKind: td.tenderKind,
        providerCode: td.providerCode ?? null,
        acquirerCode: td.acquirerCode ?? null,
        amount: td.amount,
        cashReceived: td.cashReceived ?? null,
        cashChange: td.cashReceived ? Math.max(0, td.cashReceived - td.amount) : null,
        cashReceiptNo: td.cashReceiptType ? (td.cashReceiptNo ?? 'T-CR-0001') : null,
        cashReceiptType: td.cashReceiptType ?? null,
        approvalNo: td.approvalNo ?? (td.tenderKind === 'CASH' ? null : 'T0000001'),
        maskedCardNo: td.maskedCardNo ?? null,
        posTxnId: makePosTxnId({ storeCode: 'S001', posNo: '01', testMode: previewState.settings.paymentTestMode }),
        isTest,
        createdAt: paidAt,
      })),
      refunds: [],
    };
    previewState.receipts.unshift(detail);
    return detail;
  },

  async listReceipts(): Promise<ReceiptDto[]> {
    if (isHubOnline) {
      return hubFetch<ReceiptDto[]>('/api/receipts');
    }
    return previewState.receipts.map((r) => r.receipt);
  },

  async getReceiptDetail(receiptId: string): Promise<ReceiptDetailDto> {
    if (isHubOnline) {
      return hubFetch<ReceiptDetailDto>(`/api/receipts/${receiptId}`);
    }
    const found = previewState.receipts.find((r) => r.receipt.receiptId === receiptId);
    if (!found) throw new Error(t('api.receiptNotFound', currentUiLang));
    return found;
  },

  /** 한국 현금영수증 사후 기록 — 단말기에서 발급한 구분 + 승인번호를 그 현금 결제 행에만 남긴다 (번호를 만들지 않는다) */
  async recordCashReceipt(receiptId: string, paymentId: string, cashReceiptType: 'INCOME' | 'EXPENSE', cashReceiptNo: string): Promise<ReceiptDetailDto> {
    if (isHubOnline) {
      return hubFetch<ReceiptDetailDto>(`/api/receipts/${receiptId}/payments/${paymentId}/cash-receipt`, {
        method: 'POST',
        body: JSON.stringify({ cashReceiptType, cashReceiptNo }),
      });
    }
    // 허브 없는 미리보기: 화면 확인용으로만 그 결제 행에 적는다
    const found = previewState.receipts.find((r) => r.receipt.receiptId === receiptId);
    if (!found) throw new Error(t('api.receiptNotFound', currentUiLang));
    found.payments = found.payments.map((p) => (p.paymentId === paymentId ? { ...p, cashReceiptNo: cashReceiptNo.trim(), cashReceiptType } : p));
    return found;
  },

  async refundReceipt(
    receiptId: string,
    reason: string,
    selectedQtyByLine?: Record<string, number>,
    /** 반품 권한이 없는 사원이 받은 승인 건 */
    approvalId?: string | null,
    /** 카드를 취소하고 다시 결제한 승인번호 (planRefundTenders 의 reapprovals 순서) */
    reapprovals?: { approvalNo?: string | null }[],
    /** 반품 창이 한 번 정한 요청 번호 — 같은 번호가 다시 가면 허브가 새로 반품하지 않고 첫 결과를 돌려준다 */
    requestId?: string,
  ): Promise<ReceiptDetailDto> {
    if (isHubOnline) {
      return hubFetch<ReceiptDetailDto>(`/api/receipts/${receiptId}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason, selectedQtyByLine, approvalId, reapprovals, requestId }),
      });
    }
    const found = previewState.receipts.find((r) => r.receipt.receiptId === receiptId);
    if (!found) throw new Error(t('api.receiptNotFound', currentUiLang));
    const preset = getPreviewTaxPreset();
    const qtyMap =
      selectedQtyByLine ??
      Object.fromEntries(found.lines.map((l) => [l.lineId, Math.max(0, l.qty - l.refundedQty)]));
    const refundAmt = quotePartialRefund({
      receiptTotal: found.receipt.totalAmount,
      alreadyRefundedTotal: found.receipt.refundedAmount,
      lines: found.lines.map((l) => ({
        lineId: l.lineId,
        totalQty: l.qty,
        refundedQty: l.refundedQty,
        lineNetAmount: l.lineNetAmount,
      })),
      selectedQtyByLine: qtyMap,
      rounding: preset.rounding,
    });
    found.lines.forEach((l) => {
      l.refundedQty += qtyMap[l.lineId] ?? 0;
    });
    found.receipt.refundedAmount += refundAmt;
    found.receipt.status = found.receipt.refundedAmount >= found.receipt.totalAmount ? 'REFUNDED' : 'PARTIAL_REFUNDED';
    const cashPaid = found.payments.filter((p) => p.tenderKind === 'CASH').reduce((a, b) => a + b.amount, 0);
    const prevCashRef = found.refunds.reduce((a, b) => a + b.cashRefundAmount, 0);
    // 허브와 같은 규칙: 카드가 있으면 카드를 통째로 취소하고 차액을 다시 결제 (미리보기는 차액 영수증을 따로 만들지 않는다)
    const plan = planRefundTenders({
      refundAmount: refundAmt,
      returnedPoints: 0,
      cashAvailable: Math.max(0, cashPaid - prevCashRef),
      cards: found.payments.filter((p) => p.tenderKind === 'CARD' && !p.canceledRefundId).map((p) => ({ paymentId: p.paymentId, amount: p.amount })),
    });
    const refundId = `RFD-${Date.now()}`;
    for (const c of plan.cardCancels) {
      const p = found.payments.find((x) => x.paymentId === c.paymentId);
      if (p) p.canceledRefundId = refundId;
    }
    found.refunds.unshift({
      refundId,
      receiptId,
      saleDate: found.receipt.saleDate,
      amount: refundAmt,
      cashRefundAmount: plan.cashRefund,
      reason,
      refundedAt: new Date().toISOString(),
      cardCancelAmount: plan.cardCancelTotal,
      cardReapprovalAmount: plan.reapprovalTotal,
      reapprovalReceiptId: null,
    });
    return { ...found };
  },

  async listCashIo(): Promise<CashIoDto[]> {
    if (isHubOnline) {
      return hubFetch<CashIoDto[]>('/api/cash-io');
    }
    return [...previewState.cashIo];
  },

  async recordCashIo(ioType: 'IN' | 'OUT', amount: number, reason: string): Promise<CashIoDto> {
    if (isHubOnline) {
      return hubFetch<CashIoDto>('/api/cash-io', {
        method: 'POST',
        body: JSON.stringify({ ioType, amount, reason }),
      });
    }
    const row: CashIoDto = {
      ioId: `IO-${Date.now()}`,
      saleDate: previewState.currentDay?.saleDate ?? '20261127',
      ioType,
      reason: reason || t(ioType === 'IN' ? 'api.cashIn' : 'api.cashOut', storeBaseLang(previewState.settings.country)),
      amount,
      createdAt: new Date().toISOString(),
    };
    previewState.cashIo.unshift(row);
    return row;
  },

  async getCloseSummary(): Promise<CloseSummaryDto> {
    if (isHubOnline) {
      return hubFetch<CloseSummaryDto>('/api/day/close-summary');
    }
    const all = previewState.receipts;
    const grossSales = all.reduce((a, r) => a + r.receipt.totalAmount, 0);
    const refundTotal = all.flatMap((r) => r.refunds).reduce((a, x) => a + x.amount, 0);
    const cashRefundTotal = all.flatMap((r) => r.refunds).reduce((a, x) => a + x.cashRefundAmount, 0);
    const cashSalesTotal = all
      .flatMap((r) => r.payments)
      .filter((p) => p.tenderKind === 'CASH')
      .reduce((a, p) => a + p.amount, 0);
    const cashInTotal = previewState.cashIo.filter((i) => i.ioType === 'IN').reduce((a, i) => a + i.amount, 0);
    const cashOutTotal = previewState.cashIo.filter((i) => i.ioType === 'OUT').reduce((a, i) => a + i.amount, 0);
    const openCash = previewState.currentDay?.openCash ?? 0;
    return {
      saleDate: previewState.currentDay?.saleDate ?? '20261127',
      dayStatus: previewState.currentDay?.status ?? 'UNOPENED',
      openCash,
      receiptCount: all.length,
      grossSubtotal: all.reduce((a, r) => a + r.receipt.grossSubtotal, 0),
      discountTotal: all.reduce((a, r) => a + r.receipt.discountTotal, 0),
      serviceChargeTotal: all.reduce((a, r) => a + r.receipt.serviceCharge, 0),
      taxTotal: all.reduce((a, r) => a + r.receipt.taxAmount, 0),
      roundingTotal: all.reduce((a, r) => a + r.receipt.roundingDelta, 0),
      grossSales,
      refundCount: all.flatMap((r) => r.refunds).length,
      refundTotal,
      cashRefundTotal,
      netSales: grossSales - refundTotal,
      cashInTotal,
      cashOutTotal,
      cashSalesTotal,
      expectedDrawerCash: openCash + cashSalesTotal - cashRefundTotal + cashInTotal - cashOutTotal,
      byTender: [],
      byAcquirer: [],
      openTableCount: previewState.tickets.filter((t) => t.status === 'OPEN').length,
      heldOrderCount: previewState.tickets.filter((t) => t.status === 'HELD').length,
    };
  },

  async closeDay(closeCash: number, employeeName: string) {
    if (isHubOnline) {
      return hubFetch('/api/day/close', {
        method: 'POST',
        body: JSON.stringify({ closeCash, employeeName }),
      });
    }
    const sum = await this.getCloseSummary();
    if (sum.openTableCount > 0) throw new Error(t('api.openTablesRemain', currentUiLang, { count: sum.openTableCount }));
    if (previewState.currentDay) {
      previewState.currentDay.status = 'CLOSED';
      previewState.currentDay.closeCash = closeCash;
      previewState.currentDay.expectedCash = sum.expectedDrawerCash;
      previewState.currentDay.overShort = closeCash - sum.expectedDrawerCash;
      previewState.currentDay.closedAt = new Date().toISOString();
    }
    return sum;
  },

  async requestRemoteApproval(input: {
    kind: OwnerApprovalKind;
    title: string;
    detail: string;
    amount: number;
    requestedBy: string;
    tableLabel?: string | null;
  }): Promise<OwnerApprovalRequestDto> {
    if (isHubOnline) {
      return hubFetch<OwnerApprovalRequestDto>('/api/approvals/request', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    }
    const now = Date.now();
    return {
      approvalId: `APR-LOCAL-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      kind: input.kind,
      status: 'PENDING',
      title: input.title,
      detail: input.detail,
      amount: input.amount,
      requestedBy: input.requestedBy,
      tableLabel: input.tableLabel ?? null,
      decidedBy: null,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      decidedAt: null,
    };
  },

  async getRemoteApprovalStatus(approvalId: string): Promise<OwnerApprovalRequestDto> {
    return hubFetch<OwnerApprovalRequestDto>(`/api/approvals/${encodeURIComponent(approvalId)}`);
  },

  /**
   * 계산대에서 점주·매니저가 직접 사번과 PIN 을 넣어 승인한다. 권한 확인은 허브가 한다.
   * 돌려준 승인 건의 approvalId 를 실제 반품·할인·무상 증정 요청에 붙여야 허브가 받는다.
   */
  async approveOnSite(
    request: OwnerApprovalRequestDto,
    requiredPerm: PosPermissionCode,
    approver: { empNo: string; pin: string },
  ): Promise<OwnerApprovalRequestDto> {
    if (isHubOnline) {
      return hubFetch<OwnerApprovalRequestDto>(`/api/approvals/${encodeURIComponent(request.approvalId)}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'APPROVED', approver }),
      });
    }
    // 허브 없는 미리보기: 내장 계정으로 흉내만 낸다
    const auth = await this.login(approver.empNo, approver.pin);
    const perms = auth.posPermissions ?? [];
    if (!(auth.isAdmin || perms.includes('*') || perms.includes(requiredPerm))) {
      throw new Error(t('api.noApprovalPermission', currentUiLang, { name: auth.name, perm: requiredPerm }));
    }
    return { ...request, status: 'APPROVED', decidedBy: `${auth.name}(${t('api.onsitePin', storeBaseLang(previewState.settings.country))})`, decidedAt: new Date().toISOString() };
  },

  // ---- 계산대 [프린터 설정] (허브가 있을 때만 — 미리보기에서는 빈 목록)
  async getPrinterSetup(): Promise<PosPrinterSetupDto> {
    if (!isHubOnline) {
      return { printers: [], stations: [], usbPrinters: null, canEdit: false, readOnlyMain: false, kitchenFailures: [] };
    }
    return hubFetch<PosPrinterSetupDto>('/api/pos/printer-setup');
  },
  async savePrinter(input: PosPrinterInput): Promise<PosPrinterDto[]> {
    return hubFetch<PosPrinterDto[]>('/api/pos/printers', { method: 'POST', body: JSON.stringify(input) });
  },
  async deletePrinter(printerId: string): Promise<PosPrinterDto[]> {
    return hubFetch<PosPrinterDto[]>(`/api/pos/printers/${encodeURIComponent(printerId)}`, { method: 'DELETE' });
  },
  async testPrinter(printerId: string): Promise<{ ok: boolean; error?: string }> {
    return hubFetch(`/api/pos/printers/${encodeURIComponent(printerId)}/test-print`, { method: 'POST', body: '{}' });
  },
  async retryKitchenFailure(failId: string): Promise<{ ok: boolean; printerName: string; error?: string }> {
    return hubFetch(`/api/pos/kitchen-failures/${encodeURIComponent(failId)}/retry`, { method: 'POST', body: '{}' });
  },
  async dismissKitchenFailure(failId: string): Promise<{ ok: boolean }> {
    return hubFetch(`/api/pos/kitchen-failures/${encodeURIComponent(failId)}`, { method: 'DELETE' });
  },

  async printReceipt(
    receiptId: string,
    openDrawer = false,
  ): Promise<{ ok: boolean; mode: string; target: string; bytesSent: number; error?: string }> {
    if (!isHubOnline) {
      return { ok: true, mode: 'SIMULATED', target: 'PREVIEW', bytesSent: 0 };
    }
    return hubFetch(`/api/receipts/${encodeURIComponent(receiptId)}/print`, {
      method: 'POST',
      body: JSON.stringify({ openDrawer }),
    });
  },

  async authorizeTerminal(input: {
    tenderKind: TenderKind;
    amount: number;
    providerOverride?: string | null;
  }): Promise<{
    ok: boolean;
    mode: string;
    provider: string;
    /** 모의 승인만 값이 있다 (실매장 수기 모드는 null — 직원이 단말기 영수증을 보고 넣는다) */
    approvalNo: string | null;
    maskedCardNo: string | null;
    acquirerCode: string | null;
    message: string;
  }> {
    if (!isHubOnline) {
      return {
        ok: true,
        mode: 'SIMULATED',
        provider: input.providerOverride || 'SIMULATED',
        approvalNo: `T${String(Math.floor(1000000 + Math.random() * 8999999))}`,
        maskedCardNo: null,
        acquirerCode: null,
        message: t('api.simTerminalApproved', currentUiLang),
      };
    }
    return hubFetch('/api/payments/terminal/authorize', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};

/**
 * 허브 없이도 부를 수 있는 것(연결 · 다시 찾기 · 실시간 구독 · 언어 저장/로그인 상태처럼 허브 없으면 스스로 아무 일도 안 하는 것).
 * 그 밖의 계산대 기능은 실제 매장 계산대에서 허브가 없으면 "완료"라고 하지 않고 오류를 낸다 (견본 미리보기만 흉내 낸다).
 */
const OFFLINE_SAFE_METHODS = new Set<string>(['bootstrap', 'manualConnectHub', 'subscribeRealtime', 'saveMyLang', 'getAuthStatus', 'logout']);
for (const key of Object.keys(posApi)) {
  const original = (posApi as unknown as Record<string, unknown>)[key];
  if (typeof original !== 'function' || OFFLINE_SAFE_METHODS.has(key)) continue;
  (posApi as unknown as Record<string, unknown>)[key] = (...args: unknown[]) => {
    if (!isHubOnline && !offlinePreview) return Promise.reject(new Error(t('api.hubOffline', currentUiLang)));
    return (original as (...a: unknown[]) => unknown).apply(posApi, args);
  };
}
