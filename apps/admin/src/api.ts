import {
  DEFAULT_ADS_CONFIG,
  DEFAULT_MEMBERSHIP_POLICY,
  KDS_ROLES,
  LITE_NETWORK_DEFAULTS,
  getCountryProfile,
  getLanguageOrderForCountry,
  tr,
  type MembershipPolicy,
  type PaymentTestMode,
  type PrintTemplateKind,
  type StoreAdsConfig,
  type TaxProfilePreset,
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
  membershipPolicyJson: string;
  cdpEnabled: boolean;
  cdpIdleMessage: string;
  adsConfigJson: string;
  tableOrderConfigJson: string;
  storeHoursJson: string;
  discountPresetsJson: string;
  customLabelsJson: string;
  memoPresetsJson: string;
  receiptFooterText: string;
  paymentTestMode: PaymentTestMode;
  paymentConfigJson: string;
  printerConfigJson: string;
  backupRetentionDays: number;
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙인다 */
  takeoutServiceCharge?: boolean;
  backupDir: string | null;
  remoteViewerEnabled: boolean;
  remoteViewerUrl: string | null;
  remoteViewerApiKey?: string | null;
  configVersion: number;
}

export interface CategoryDto {
  categoryId: string;
  code: string;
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
  nameI18nJson: string;
  requiredYn: boolean;
  multiSelectYn: boolean;
  minSelect: number;
  maxSelect: number;
  itemsJson: string;
}

export interface ProductImageDto {
  url: string;
  show: boolean;
  credit: string;
  title: string;
}

export interface ProductDto {
  productId: string;
  code: string;
  categoryId: string;
  name: string;
  kitchenName: string;
  nameI18nJson: string;
  description: string;
  descriptionI18nJson: string;
  price: number;
  costPrice: number;
  taxCategory: string;
  stationCode: string;
  tileColor: string;
  imageUrl: string | null;
  imagesJson: string;
  labelsJson: string;
  channelVisibilityJson: string;
  maxQtyPerOrder: number | null;
  optionGroupIdsJson: string;
  soldOutYn: boolean;
  soldOutInfoJson: string | null;
  sortOrder: number;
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

export interface PrinterDto {
  printerId: string;
  name: string;
  kind: 'RECEIPT' | 'KITCHEN' | 'LABEL';
  connType: 'LAN' | 'USB' | 'SIMULATED';
  address: string;
  port: number;
  paperWidth: 58 | 80;
  copies: number;
  flip: boolean;
  commandLang: 'ESCPOS' | 'ZPL';
  ownerPosNo: string;
  openDrawerYn: boolean;
}

export interface PrintTemplateDto {
  templateId: string;
  kind: PrintTemplateKind;
  name: string;
  paperWidth: 58 | 80;
  codeText: string;
  activeYn: boolean;
  isDefault: boolean;
}

export interface KitchenStationDto {
  stationCode: string;
  name: string;
  nameI18nJson: string;
  cookYn: boolean;
  isDefault: boolean;
  outputType: 'KDS' | 'PRINTER' | 'BOTH';
  printerId: string | null;
  fallbackPrinterId: string | null;
  warnMin: number;
  lateMin: number;
  sortOrder: number;
}

export interface RoleDto {
  roleId: string;
  name: string;
  posPermissionsJson: string;
  menuPermissionsJson: string;
}

export interface EmployeeDto {
  employeeId: string;
  empNo: string;
  name: string;
  title: string;
  roleId: string;
  isAdmin: boolean;
  email: string | null;
  hiredAt: string | null;
  status: 'ACTIVE' | 'LEFT';
  uiLang: string | null;
  lastLoginAt: string | null;
}

export interface AttendanceReportDto {
  fromDate: string;
  toDate: string;
  logs: {
    attendanceId: string;
    saleDate: string;
    employeeId: string;
    empNo: string;
    employeeName: string;
    clockIn: string;
    clockOut: string | null;
    workedMin: number | null;
    memo: string | null;
  }[];
  byEmployee: {
    employeeId: string;
    empNo: string;
    employeeName: string;
    shifts: number;
    totalWorkedMin: number;
  }[];
}

export interface AuditLogDto {
  auditId: string;
  category: string;
  actionCode: string;
  actorName: string;
  source: string;
  targetId: string | null;
  summary: string;
  beforeJson: string | null;
  afterJson: string | null;
  createdAt: string;
}

export interface MemberDto {
  memberId: string;
  phone: string;
  name: string | null;
  gradeId: string;
  birth: string | null;
  gender: string | null;
  points: number;
  stamps: number;
  totalSpent: number;
  consentPrivacy: boolean;
  consentMarketing: boolean;
  status: string;
  lastVisitAt: string | null;
  createdAt: string;
}

export interface MemberLedgerDto {
  member: MemberDto;
  logs: {
    logId: string;
    kind: 'POINT' | 'STAMP';
    type: string;
    amount: number;
    balanceAfter: number;
    receiptId: string | null;
    memo: string | null;
    createdAt: string;
  }[];
  recentReceipts: {
    receiptId: string;
    saleDate: string;
    receiptNo: number;
    totalAmount: number;
    earnedPoints: number;
    usedPoints: number;
    paidAt: string;
  }[];
}

export interface ConnectedDeviceDto {
  deviceId: string;
  deviceKind: string;
  label: string;
  kdsRole: string | null;
  ipAddress: string | null;
  lastSeenAt: string;
}

export interface CloseSummaryDto {
  saleDate: string;
  dayStatus: 'OPEN' | 'CLOSED' | 'UNOPENED';
  openCash: number;
  receiptCount: number;
  grossSales: number;
  refundCount: number;
  refundTotal: number;
  netSales: number;
  expectedDrawerCash: number;
  byTender: { tenderKind: string; count: number; amount: number }[];
  openTableCount: number;
  heldOrderCount: number;
}

export interface SalesReportDto {
  fromDate: string;
  toDate: string;
  country: string;
  currency: string;
  currencySymbol: string;
  summary: {
    receiptCount: number;
    grossSales: number;
    discountTotal: number;
    refundCount: number;
    refundTotal: number;
    netSales: number;
    taxNet: number;
    serviceChargeNet: number;
    complimentaryAmount: number;
    voidCount: number;
    voidAmount: number;
    averageTicket: number;
  };
  byDay: {
    saleDate: string;
    receiptCount: number;
    grossSales: number;
    discountTotal: number;
    refundTotal: number;
    netSales: number;
    taxAmount: number;
    serviceCharge: number;
  }[];
  byTender: { tenderKind: string; count: number; amount: number; refundAmount: number; netAmount: number }[];
  byAcquirer: { acquirerCode: string; tenderKind: string; count: number; amount: number }[];
  byProduct: {
    productId: string;
    code: string;
    categoryId: string;
    categoryName: string;
    productName: string;
    qty: number;
    refundedQty: number;
    netAmount: number;
    sharePct: number;
    cumSharePct: number;
    abcGrade: 'A' | 'B' | 'C';
  }[];
  unsoldProducts: { productId: string; code: string; productName: string; categoryName: string; price: number }[];
  byCategory: { categoryId: string; categoryName: string; qty: number; netAmount: number; sharePct: number }[];
  byHour: { hour: number; receiptCount: number; netSales: number }[];
  byWeekday: { dow: number; label: string; receiptCount: number; netSales: number }[];
  byServiceType: { key: string; receiptCount: number; grossSales: number; refundTotal: number; netSales: number }[];
  byChannel: { key: string; receiptCount: number; grossSales: number; refundTotal: number; netSales: number }[];
  byDiscount: { kind: string; label: string; count: number; amount: number }[];
  byEmployee: { key: string; receiptCount: number; grossSales: number; refundTotal: number; netSales: number }[];
  byPos: { key: string; receiptCount: number; grossSales: number; refundTotal: number; netSales: number }[];
  receipts: {
    receiptId: string;
    saleDate: string;
    posNo: string;
    receiptNo: number;
    tableLabel: string | null;
    callNo: number | null;
    serviceType: string;
    channel: string;
    cashierName: string;
    discountTotal: number;
    serviceCharge: number;
    taxAmount: number;
    totalAmount: number;
    refundedAmount: number;
    status: string;
    paidAt: string;
  }[];
  cancelAndRefunds: {
    refunds: {
      refundId: string;
      receiptId: string;
      receiptNo: number;
      saleDate: string;
      amount: number;
      cashRefundAmount: number;
      /** 반품 때 통째로 취소한 카드 · 대신 다시 결제한 카드 (카드 차액 영수증) */
      cardCancelAmount?: number;
      cardReapprovalAmount?: number;
      reason: string;
      employeeName: string;
      refundedAt: string;
    }[];
    voidLines: {
      lineId: string;
      ticketId: string;
      saleDate: string;
      productName: string;
      qty: number;
      amount: number;
      cancelReason: string;
    }[];
  };
  closingHistory: {
    saleDate: string;
    status: string;
    openCash: number;
    expectedCash: number | null;
    closeCash: number | null;
    overShort: number | null;
    closedBy: string | null;
    closedAt: string | null;
  }[];
  cashIoRows: {
    ioId: string;
    saleDate: string;
    ioType: 'IN' | 'OUT';
    accountName: string;
    reason: string;
    amount: number;
    createdAt: string;
  }[];
  taxReport: {
    yearMonth: string;
    receiptCount: number;
    taxableSupply: number;
    taxFreeAmount: number;
    serviceCharge: number;
    taxAmount: number;
    roundingDelta: number;
    totalAmount: number;
    refundedAmount: number;
    netAmount: number;
    cashReceiptCount: number;
    cashReceiptAmount: number;
    cardEasyPayAmount: number;
  }[];
}

export interface NetworkAdapterDto {
  interfaceName: string;
  ipAddress: string;
  macAddress?: string;
  subnetMask: string;
  prefixLength: number;
  suggestedGateway: string;
}

export type ExternalAccessMode = 'OFF' | 'RELAY';

/** 사장님앱 외부 접속 상태 — 연결 비밀·Cloudflare 토큰은 허브가 돌려주지 않는다 */
/** 2-PC 분리 연결 상태 (허브 GET /api/sync/status) */
export interface TwoPcSyncStatusDto {
  role: 'ALL_IN_ONE' | 'MAIN_POS_ONLY' | 'ADMIN_DB_ONLY';
  linked: boolean;
  side: 'MAIN' | 'ADMIN' | null;
  peerUrl: string | null;
  peerLabel: string | null;
  lastPeerAt: string | null;
  linkedAt: string | null;
  connected: boolean | null;
  lastError: string | null;
  pending: number;
}

export interface ExternalAccessStatusDto {
  localRelayConfirmed: boolean;
  canConfirmLocalRelay: boolean;
  mode: ExternalAccessMode;
  connectionState: 'STOPPED' | 'STARTING' | 'RUNNING' | 'ERROR';
  connectionMessage: string | null;
  /** 지금 연결되어 있을 때만 값이 있다 */
  publicUrl: string | null;
  /** 매장주 Cloudflare 계정에 만든 고정 주소 (없으면 아직 만들지 않음) */
  relayWorkerUrl: string | null;
  /** 그 주소의 매장 ID (Worker 이름) */
  relayWorkerName: string | null;
  /** 권한이 미리 채워진 Cloudflare 토큰 생성 화면 주소 */
  apiTokenTemplateUrl: string;
  devices: { deviceId: string; label: string; pairedBy: string; createdAt: string; lastSeenAt: string | null }[];
}

/** 백업에서 되돌리기 — 백업 폴더의 백업 파일 목록 */
export interface BackupListDto {
  backupDir: string;
  dayOpen: boolean;
  syncLinked: boolean;
  files: { name: string; size: number; modifiedAt: string }[];
}

/** 백업에서 되돌리기 — 고른 백업 미리 보기 (아무것도 바꾸지 않음) */
export interface RestorePreviewDto {
  file: string;
  storeName: string | null;
  country: string | null;
  otherStoreFreshInstall: boolean;
  receipts: number;
  refunds: number;
  lastPaidAt: string | null;
  openSaleDate: string | null;
  lost: { receipts: number; refunds: number };
  receiptReuse: { saleDate: string; from: number; to: number } | null;
  dayOpen: boolean;
  syncLinked: boolean;
}

export interface RestoreResultDto {
  ok: boolean;
  file: string;
  beforeBackup: string;
  lost: { receipts: number; refunds: number };
  mediaRestored: number;
  restarting: boolean;
}

export interface TabletScanRow {
  ip: string;
  label: string | null;
  kdsRole: string | null;
  tableId: string | null;
  lastSeenAt: string | null;
}

export interface TabletProbeDto {
  ip: string;
  model: string | null;
  android: string | null;
  sdk: number | null;
  accounts: number | null;
  deviceOwner: string | null;
  installed: string[];
  otherPosApps: string[];
}

export interface TabletSetupStepDto {
  key: 'connect' | 'install' | 'home' | 'deviceOwner' | 'launch';
  ok: boolean;
  detail: string;
}

export interface OwnerPinAuth {
  empNo: string;
  pin: string;
}

export type KioskActionDto = 'lock' | 'unlock' | 'releaseDeviceOwner' | 'update';

/** 계산대가 가진 태블릿 · 휴대폰 앱의 최신 버전 (앱 업데이트) */
export interface ApkLatestDto {
  file: string;
  packageName: string;
  versionCode: number;
  versionName: string;
}

/** 기기별 키오스크 잠금 상태 (허브 device-kiosk.ts 의 DeviceKioskRowDto) */
export interface DeviceKioskRow {
  deviceId: string;
  label: string;
  deviceKind: string;
  ipAddress: string | null;
  kdsRole: string | null;
  tableId: string | null;
  lastSeenAt: string;
  /** 기기가 알린 앱 버전 */
  appVersion?: string | null;
  kiosk: { available: boolean; isDeviceOwner: boolean; locked: boolean; wantsLock: boolean } | null;
  kioskReportedAt: string | null;
  pending: { commandId: string; action: KioskActionDto; issuedAt: string; by: string } | null;
  lastResult: { commandId: string; action: KioskActionDto; ok: boolean; error: string | null; at: string } | null;
}

export interface NetworkInfoDto {
  port: number;
  hubUid?: string;
  macAddresses?: string[];
  mdnsHostname?: string;
  lanIps: string[];
  adapters?: NetworkAdapterDto[];
  currentIp?: string;
  subnetMask?: string;
  prefixLength?: number;
  suggestedGateway?: string;
  dnsServers?: string[];
  suggestedMainPosIp: string;
  suggestedAdminDbIp: string;
  subnetChangedWarning?: string | null;
  installPageUrl: string;
}

export interface AdminAuthUser {
  employeeId: string;
  empNo: string;
  name: string;
  title: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  menuPermissions: string[];
  uiLang: string | null;
}

export interface AdminAuthStatusDto {
  /** 관리자 웹 계정이 하나도 없어 최초 설정이 필요한 상태 */
  setupRequired: boolean;
  /** 지금 이 PC(메인 계산대 PC)에서 최초 설정을 할 수 있는지 */
  canSetupHere: boolean;
}

export interface WebAccountDto {
  employeeId: string;
  loginId: string;
  updatedAt: string;
}

export interface AdminBootstrapPayload {
  settings: StoreSettingsDto;
  /** 공유기가 바뀐 지 24시간 안이면 순서 안내를 띄운다 */
  networkChange?: NetworkChangeNoticeDto | null;
  langOrder: readonly UiLang[];
  taxPresets: readonly TaxProfilePreset[];
  activeTaxPreset: TaxProfilePreset;
  membershipPolicy: MembershipPolicy;
  adsConfig: StoreAdsConfig;
  kdsRoles: readonly string[];
  categories: CategoryDto[];
  optionGroups: OptionGroupDto[];
  products: ProductDto[];
  tables: DiningTableDto[];
  stations: KitchenStationDto[];
  printers: PrinterDto[];
  printTemplates: PrintTemplateDto[];
  roles: RoleDto[];
  employees: EmployeeDto[];
  devices: ConnectedDeviceDto[];
  /** 마지막 백업 결과 (자동 = 마감 후 · 수동 = 지금 백업). 한 번도 안 했으면 null */
  lastBackup?: { kind: 'AUTO' | 'MANUAL'; ok: boolean; at: string; backupFile: string | null; error: string | null } | null;
  openTickets: { ticket: { ticketId: string; tableId: string | null; status: string }; bill: { total: number } }[];
  kdsTickets: { kdsTicketId: string; stationCode: string; state: string }[];
  connectedToHub: boolean;
}

function resolveHubUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const q = params.get('hub');
  if (q) return q.replace(/\/+$/, '');
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_HUB_URL;
  if (envUrl) return envUrl.replace(/\/+$/, '');
  return `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
}

export const HUB_BASE_URL = resolveHubUrl();

export function resolveMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url;
  return `${HUB_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
}

let hubOnline = true;
/**
 * 허브가 직접 연 관리자 웹(/admin)인지 — 실제 매장 화면이다. 허브가 꺼졌을 때 데모 로그인(아무 값이나 점주)을 열지 않는다.
 * 견본 데이터 미리보기는 허브 밖에서 연 개발 화면에서만.
 */
export const ADMIN_SERVED_BY_HUB = window.location.pathname.startsWith('/admin');

const ADMIN_SESSION_KEY = 'poscraft_lite_admin_session';
const ADMIN_TOKEN_KEY = 'poscraft_lite_admin_token';
/** 서버가 세션을 끝냈을 때(만료·회수·허브 재시작) 화면이 로그인으로 돌아가도록 알리는 이벤트 */
export const ADMIN_SESSION_ENDED_EVENT = 'poscraft-admin-session-ended';

function readAdminToken(): string | null {
  try {
    return window.sessionStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

/** 허브 요청에 실어 보낼 화면 언어 (main.tsx 가 언어가 바뀔 때마다 알려 준다) */
let currentLang: UiLang = 'ko';
export function setAdminApiLang(lang: UiLang): void {
  currentLang = lang;
}

async function hubFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = readAdminToken();
  const res = await fetch(`${HUB_BASE_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'accept-language': currentLang,
      // 관리자 기능은 허브가 로그인 세션을 확인한다
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code = '';
    try {
      const b = (await res.json()) as { message?: string; code?: string };
      if (b.message) msg = b.message;
      code = b.code ?? '';
    } catch {
      // ignore
    }
    if (res.status === 401 && code === 'ADMIN_LOGIN_REQUIRED' && token) {
      window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
      window.sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      window.dispatchEvent(new Event(ADMIN_SESSION_ENDED_EVENT));
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

async function compressImageFileForUpload(
  file: File,
  maxWidth = 1024,
  maxHeight = 800,
  quality = 0.82,
): Promise<{ filename: string; dataBase64: string }> {
  const readRaw = () =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(t('api.fileReadFail', currentLang)));
      reader.readAsDataURL(file);
    });

  // 애니메이션 GIF나 이미 충분히 작은 파일(150KB 이하 WebP/JPEG)은 원본 유지
  if (file.type === 'image/gif' || (file.size <= 150 * 1024 && (file.type === 'image/webp' || file.type === 'image/jpeg'))) {
    return { filename: file.name, dataBase64: await readRaw() };
  }

  try {
    const blobUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(t('api.imageDecodeFail', currentLang)));
        el.src = blobUrl;
      });

      let targetW = img.naturalWidth || img.width;
      let targetH = img.naturalHeight || img.height;
      if (targetW <= 0 || targetH <= 0) {
        return { filename: file.name, dataBase64: await readRaw() };
      }

      const ratio = Math.min(1, maxWidth / targetW, maxHeight / targetH);
      targetW = Math.max(1, Math.round(targetW * ratio));
      targetH = Math.max(1, Math.round(targetH * ratio));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return { filename: file.name, dataBase64: await readRaw() };
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);

      let outDataUrl = canvas.toDataURL('image/webp', quality);
      let outExt = '.webp';
      if (!outDataUrl.startsWith('data:image/webp')) {
        outDataUrl = canvas.toDataURL('image/jpeg', quality);
        outExt = '.jpg';
      }
      const stem = file.name.replace(/\.[^.]+$/, '') || 'photo';
      return {
        filename: `${stem}${outExt}`,
        dataBase64: outDataUrl,
      };
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    return { filename: file.name, dataBase64: await readRaw() };
  }
}

export const adminApi = {
  getSavedSession(): AdminAuthUser | null {
    try {
      const raw = window.sessionStorage.getItem(ADMIN_SESSION_KEY);
      return raw ? (JSON.parse(raw) as AdminAuthUser) : null;
    } catch {
      return null;
    }
  },

  /** 내 화면 언어를 관리자 웹 계정에 저장 (다음 로그인 때 그 언어로 연다). 저장한 세션 정보도 같이 맞춘다 */
  async saveMyLang(lang: UiLang): Promise<void> {
    await hubFetch('/api/admin/me/lang', { method: 'PUT', body: JSON.stringify({ lang }) });
    const saved = this.getSavedSession();
    if (saved) window.sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({ ...saved, uiLang: lang }));
  },

  saveSession(user: AdminAuthUser | null, token?: string | null) {
    if (!user) {
      window.sessionStorage.removeItem(ADMIN_SESSION_KEY);
      window.sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      return;
    }
    window.sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(user));
    if (token) window.sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  },

  async getAuthStatus(): Promise<AdminAuthStatusDto> {
    return hubFetch<AdminAuthStatusDto>('/api/admin/auth/status');
  },

  /** 최초 1회: 점주 사원번호 + PIN 을 확인하고 관리자 웹 계정을 만든다 (메인 계산대 PC 에서만) */
  async setupFirstAccount(body: { empNo: string; pin: string; loginId: string; password: string }): Promise<AdminAuthUser> {
    const res = await hubFetch<{ admin: AdminAuthUser; sessionToken: string }>('/api/admin/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    this.saveSession(res.admin, res.sessionToken);
    return res.admin;
  },

  /** 웹용 ID/비밀번호 로그인. 허브에 연결되지 않은 미리보기에서는 데모 데이터로 들어간다 */
  async login(loginId: string, password: string): Promise<AdminAuthUser> {
    if (!hubOnline && ADMIN_SERVED_BY_HUB) throw new Error(tr('adminAuth.hubDown', currentLang));
    if (!hubOnline) {
      // i18n-ignore-start (오프라인 미리보기 데모 계정 — 화면 문구가 아니라 견본 데이터)
      const u: AdminAuthUser = {
        employeeId: 'EMP-0001',
        empNo: '0001',
        name: '김점주',
        title: '대표/점주',
        roleId: 'ROLE-OWNER',
        roleName: '점주',
        isAdmin: true,
        menuPermissions: ['*'],
        uiLang: 'ko',
      };
      // i18n-ignore-end
      this.saveSession(u);
      return u;
    }
    const res = await hubFetch<{ admin: AdminAuthUser; sessionToken: string }>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ loginId, password }),
    });
    this.saveSession(res.admin, res.sessionToken);
    return res.admin;
  },

  async logout(): Promise<void> {
    if (hubOnline && readAdminToken()) {
      await hubFetch('/api/admin/logout', { method: 'POST' }).catch(() => undefined);
    }
    this.saveSession(null);
  },

  async changeMyPassword(body: { currentPassword: string; newPassword: string }): Promise<void> {
    await hubFetch('/api/admin/password', { method: 'POST', body: JSON.stringify(body) });
  },

  async listWebAccounts(): Promise<WebAccountDto[]> {
    return hubFetch<WebAccountDto[]>('/api/admin/web-accounts');
  },

  async putWebAccount(employeeId: string, body: { loginId: string; password: string }): Promise<WebAccountDto[]> {
    return hubFetch<WebAccountDto[]>(`/api/admin/web-accounts/${encodeURIComponent(employeeId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  async deleteWebAccount(employeeId: string): Promise<WebAccountDto[]> {
    return hubFetch<WebAccountDto[]>(`/api/admin/web-accounts/${encodeURIComponent(employeeId)}`, { method: 'DELETE' });
  },

  async bootstrap(): Promise<AdminBootstrapPayload> {
    try {
      const data = await hubFetch<Omit<AdminBootstrapPayload, 'connectedToHub'>>('/api/store/bootstrap');
      hubOnline = true;
      return { ...data, connectedToHub: true };
    } catch {
      hubOnline = false;
      // i18n-ignore-start (오프라인 미리보기 견본 데이터 — 화면 문구가 아니라 데이터)
      const profile = getCountryProfile('KR');
      return {
        settings: {
          id: 'MAIN',
          storeCode: '0001-001',
          // 실제 매장 화면(허브가 연 /admin)에서는 견본 매장 정보를 보여 주지 않는다
          storeName: ADMIN_SERVED_BY_HUB ? '' : 'K-Tteok 스마랑 (오프라인 미리보기)',
          bizNo: ADMIN_SERVED_BY_HUB ? '' : '123-45-67890',
          address: ADMIN_SERVED_BY_HUB ? '' : '서울특별시 마포구 월드컵북로',
          phone: ADMIN_SERVED_BY_HUB ? '' : '02-1234-5678',
          country: 'KR',
          currency: 'KRW',
          timezone: 'Asia/Seoul',
          taxPresetId: profile.defaultTaxPresetId,
          operationMode: 'POSTPAID',
          memberEnabled: true,
          memberPointRateBp: 300,
          membershipPolicyJson: JSON.stringify(DEFAULT_MEMBERSHIP_POLICY),
          cdpEnabled: true,
          cdpIdleMessage: '환영합니다!',
          adsConfigJson: JSON.stringify(DEFAULT_ADS_CONFIG),
          tableOrderConfigJson: '{}',
          storeHoursJson: '{}',
          discountPresetsJson: '[]',
          customLabelsJson: '[]',
          memoPresetsJson: '[]',
          receiptFooterText: '감사합니다!',
          paymentTestMode: 'OFF',
          paymentConfigJson: '{}',
          printerConfigJson: '{}',
          backupRetentionDays: 30,
          backupDir: './backup',
          remoteViewerEnabled: false,
          remoteViewerUrl: null,
          configVersion: 1,
        },
        langOrder: getLanguageOrderForCountry('KR'),
        taxPresets: profile.taxPresets,
        activeTaxPreset: profile.taxPresets[0]!,
        membershipPolicy: DEFAULT_MEMBERSHIP_POLICY,
        adsConfig: DEFAULT_ADS_CONFIG,
        kdsRoles: [...KDS_ROLES],
        categories: [],
        optionGroups: [],
        products: [],
        tables: [],
        stations: [
          { stationCode: 'HOT', name: '메인주방', nameI18nJson: '{}', cookYn: true, isDefault: true, outputType: 'BOTH', printerId: null, fallbackPrinterId: null, warnMin: 8, lateMin: 12, sortOrder: 1 },
          { stationCode: 'GRILL', name: '직화 · 야외그릴', nameI18nJson: '{}', cookYn: true, isDefault: false, outputType: 'BOTH', printerId: null, fallbackPrinterId: null, warnMin: 10, lateMin: 15, sortOrder: 2 },
          { stationCode: 'COLD', name: '콜드 · 배식', nameI18nJson: '{}', cookYn: false, isDefault: false, outputType: 'BOTH', printerId: null, fallbackPrinterId: null, warnMin: 6, lateMin: 10, sortOrder: 3 },
        ],
        printers: [],
        printTemplates: [],
        roles: [],
        employees: [],
        devices: [],
        openTickets: [],
        kdsTickets: [],
        connectedToHub: false,
      // i18n-ignore-end
      };
    }
  },

  subscribeRealtime(onEvent: () => void): () => void {
    // 끊기면 3초마다 다시 붙고, 다시 붙으면 끊긴 동안 바뀐 것을 읽는다
    let ws: WebSocket | null = null;
    let closedByCaller = false;
    let hadFirstOpen = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      if (closedByCaller) return;
      try {
        ws = new WebSocket(HUB_BASE_URL.replace(/^http/, 'ws') + '/ws');
        ws.onopen = () => {
          if (hadFirstOpen) onEvent();
          hadFirstOpen = true;
        };
        ws.onmessage = () => onEvent();
        ws.onclose = () => {
          if (!closedByCaller) timer = setTimeout(connect, 3000);
        };
      } catch {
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

  async getCloseSummary(): Promise<CloseSummaryDto> {
    return hubFetch<CloseSummaryDto>('/api/day/close-summary');
  },

  async getNetworkInfo(): Promise<NetworkInfoDto> {
    return hubFetch<NetworkInfoDto>('/api/network-info');
  },

  // ── 2-PC 분리 연결 (docs/03-two-pc-sync.md) ──
  async getSyncStatus(): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/status');
  },

  async discoverMainRegisters(): Promise<{ found: { url: string; hubUid: string; storeName: string }[] }> {
    return hubFetch('/api/sync/discover', { method: 'POST', body: '{}' });
  },

  async connectMainRegister(body: { mainUrl: string; empNo: string; pin: string }): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/connect', { method: 'POST', body: JSON.stringify(body) });
  },

  /** 연결된 관리자 PC: 메인 주소만 바꾼다 (다시 페어링 없이 — 새 주소의 계산대가 열쇠를 아는지 허브가 확인) */
  async changeMainUrl(mainUrl: string): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/peer-url', { method: 'POST', body: JSON.stringify({ mainUrl }) });
  },

  async disconnectMainRegister(): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/disconnect', { method: 'POST', body: '{}' });
  },

  async syncNow(): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/now', { method: 'POST', body: '{}' });
  },

  /** 메인 계산대 PC 에서: 관리자 PC 연결 해제 (점주 PIN) */
  async unlinkAdminPc(auth: OwnerPinAuth): Promise<TwoPcSyncStatusDto> {
    return hubFetch<TwoPcSyncStatusDto>('/api/sync/unlink', { method: 'POST', body: JSON.stringify(auth) });
  },

  async getExternalAccess(): Promise<ExternalAccessStatusDto> {
    return hubFetch<ExternalAccessStatusDto>('/api/external-access');
  },

  async confirmLocalRelay(workerUrl: string): Promise<ExternalAccessStatusDto> {
    return hubFetch<ExternalAccessStatusDto>('/api/external-access/confirm-local', { method: 'POST', body: JSON.stringify({ workerUrl, confirm: true }) });
  },

  async putExternalAccess(body: { auth?: OwnerPinAuth; mode: ExternalAccessMode }): Promise<ExternalAccessStatusDto> {
    return hubFetch<ExternalAccessStatusDto>('/api/external-access', { method: 'PUT', body: JSON.stringify(body) });
  },

  async deployExternalRelay(body: { auth?: OwnerPinAuth; apiToken: string; storeId: string }): Promise<ExternalAccessStatusDto> {
    return hubFetch<ExternalAccessStatusDto>('/api/external-access/relay/deploy', { method: 'POST', body: JSON.stringify(body) });
  },

  /** 토큰 방법: 붙여 넣은 토큰의 계정 ID(주소 둘째 칸)를 미리 읽는다 (아무것도 바꾸지 않음) */
  async inspectExternalRelayAccount(body: { apiToken: string; storeId?: string }): Promise<{ accountSubdomain: string; action: 'keep' | 'create' | 'rename' }> {
    return hubFetch('/api/external-access/relay/account', { method: 'POST', body: JSON.stringify(body) });
  },

  /** Cloudflare 공식 로그인 시작 — 동의 화면 주소 (메인 계산대 PC + 매장주 세션) */
  async startCloudflareLogin(body: { auth?: OwnerPinAuth; storeId: string }): Promise<{ authorizeUrl: string }> {
    return hubFetch('/api/external-access/oauth/start', { method: 'POST', body: JSON.stringify(body) });
  },

  /** Cloudflare 로그인을 쓸 수 있는지 · 마지막 로그인 창 결과 */
  async getCloudflareLoginResult(): Promise<{ ready: boolean; last: { ok: boolean; message: string; at: string } | null }> {
    return hubFetch('/api/external-access/oauth/result');
  },

  /** 기기별 키오스크 잠금 상태 */
  async listDeviceKiosk(): Promise<{ devices: DeviceKioskRow[] }> {
    return hubFetch('/api/devices/kiosk');
  },

  /** 계산대가 가진 앱 최신 버전 (설치본 resources/downloads/apk-versions.json) */
  async listApkLatest(): Promise<ApkLatestDto[]> {
    return (await hubFetch<{ apps: ApkLatestDto[] }>('/api/apk/latest')).apps;
  },

  /** 기기 하나에 잠그기 · 풀기 · 기기 소유자 해제 (풀기 · 해제는 설정 권한 PIN) */
  /** 기기 기록 지우기 (오래된 · 바뀐 기기 — 다시 연결하면 다시 생긴다) */
  /** 태블릿 관리자 PIN 이 아직 기본값(000000)인가 */
  async getDeviceAdminPinInfo(): Promise<{ isDefault: boolean }> {
    return hubFetch('/api/device-admin/pin-info');
  },

  /** 태블릿 관리자 PIN 을 새로 정한다 (매장주 세션만 — 모든 태블릿에 적용) */
  async setDeviceAdminPin(newPin: string): Promise<{ isDefault: boolean }> {
    return hubFetch('/api/device-admin/pin', { method: 'PUT', body: JSON.stringify({ newPin }) });
  },

  async deleteDevice(deviceId: string): Promise<{ ok: boolean }> {
    return hubFetch(`/api/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  },

  async sendKioskCommand(deviceId: string, action: KioskActionDto, auth?: OwnerPinAuth): Promise<{ ok: boolean; commandId: string }> {
    return hubFetch(`/api/devices/${encodeURIComponent(deviceId)}/kiosk`, { method: 'POST', body: JSON.stringify({ action, ...(auth ? { auth } : {}) }) });
  },

  /** 같은 공유기에서 ADB(5555)가 열린 태블릿 찾기 (메인 계산대 PC + 설정 권한 PIN) */
  async scanTablets(auth?: OwnerPinAuth): Promise<{ devices: TabletScanRow[] }> {
    return hubFetch('/api/tablets/scan', { method: 'POST', body: JSON.stringify({ auth }) });
  },

  /** 태블릿 정보 — 처음이면 태블릿 화면에 "USB 디버깅 허용" 창이 뜬다 */
  async probeTablet(auth: OwnerPinAuth | undefined, ip: string): Promise<TabletProbeDto> {
    return hubFetch('/api/tablets/probe', { method: 'POST', body: JSON.stringify({ auth, ip }) });
  },

  /** 설치 · 설정 (앱 설치 → 홈 앱 → 기기 소유자 → 역할 · 테이블을 넘겨 실행) */
  async setupTablet(body: {
    auth?: OwnerPinAuth;
    ip: string;
    app: 'kds' | 'table-order';
    kdsRole?: string;
    tableId?: string;
    setHome: boolean;
    deviceOwner: boolean;
  }): Promise<{ steps: TabletSetupStepDto[] }> {
    return hubFetch('/api/tablets/setup', { method: 'POST', body: JSON.stringify(body) });
  },

  async createExternalPairCode(body: { auth?: OwnerPinAuth; label?: string }): Promise<{ pairUrl: string; expiresAt: string }> {
    return hubFetch<{ pairUrl: string; expiresAt: string }>('/api/external-access/pair-codes', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async revokeExternalDevice(deviceId: string, auth?: OwnerPinAuth): Promise<ExternalAccessStatusDto> {
    return hubFetch<ExternalAccessStatusDto>(`/api/external-access/devices/${encodeURIComponent(deviceId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ auth }),
    });
  },

  async patchSettings(patch: Partial<StoreSettingsDto>): Promise<StoreSettingsDto> {
    return hubFetch<StoreSettingsDto>('/api/store/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  /** 이 PC 의 네트워크 구성만 저장 (PC 마다 따로인 값 — 2-PC 로 연결된 메인 PC 에서도 된다) */
  async saveNetworkConfig(customNet: unknown): Promise<StoreSettingsDto> {
    return hubFetch<StoreSettingsDto>('/api/store/network-config', {
      method: 'PUT',
      body: JSON.stringify({ customNet }),
    });
  },

  async uploadImageFile(file: File): Promise<{ url: string; filename: string }> {
    const compressed = await compressImageFileForUpload(file, 1024, 800, 0.82);
    return hubFetch<{ url: string; filename: string }>('/api/media/upload', {
      method: 'POST',
      body: JSON.stringify(compressed),
    });
  },

  /** 광고 동영상 — 줄이지 않고 그대로 올린다 (MP4 · WebM, 최대 50MB) */
  async uploadVideoFile(file: File): Promise<{ url: string; filename: string; bytes: number }> {
    return hubFetch<{ url: string; filename: string; bytes: number }>('/api/media/upload-video', {
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type === 'video/webm' ? 'video/webm' : 'video/mp4' },
    });
  },

  // 프린터 · 양식 · 스테이션 3종 · 광고
  async savePrinter(input: Partial<PrinterDto> & { name: string; kind: PrinterDto['kind']; connType: PrinterDto['connType'] }) {
    return hubFetch<PrinterDto[]>('/api/printers', { method: 'POST', body: JSON.stringify(input) });
  },
  async deletePrinter(id: string) {
    return hubFetch<PrinterDto[]>(`/api/printers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async testPrinter(id: string) {
    return hubFetch<{
      ok: boolean;
      mode: string;
      target: string;
      bytesSent: number;
      durationMs: number;
      error?: string;
    }>(`/api/printers/${encodeURIComponent(id)}/test-print`, { method: 'POST', body: '{}' });
  },
  async pingPaymentTerminal() {
    return hubFetch<{
      ok: boolean;
      mode: string;
      target: string;
      provider: string;
      durationMs: number;
      message: string;
    }>('/api/payments/terminal/ping', { method: 'POST', body: '{}' });
  },
  async savePrintTemplate(input: { templateId?: string; kind: PrintTemplateKind; name: string; paperWidth?: 58 | 80; codeText: string; activeYn?: boolean }) {
    return hubFetch<PrintTemplateDto[]>('/api/print-templates', { method: 'POST', body: JSON.stringify(input) });
  },
  async saveStation(input: {
    stationCode: string;
    name: string;
    cookYn?: boolean;
    isDefault?: boolean;
    outputType: 'KDS' | 'PRINTER' | 'BOTH';
    printerId?: string | null;
    fallbackPrinterId?: string | null;
    warnMin?: number;
    lateMin?: number;
    sortOrder?: number;
  }) {
    return hubFetch<KitchenStationDto[]>('/api/stations', { method: 'POST', body: JSON.stringify(input) });
  },
  async deleteStation(code: string) {
    return hubFetch<KitchenStationDto[]>(`/api/stations/${encodeURIComponent(code)}`, { method: 'DELETE' });
  },
  async assignStationProducts(code: string, productIds: string[]) {
    return hubFetch(`/api/stations/${encodeURIComponent(code)}/assign-products`, {
      method: 'POST',
      body: JSON.stringify({ productIds }),
    });
  },
  async saveAdsConfig(cfg: StoreAdsConfig) {
    return hubFetch<StoreAdsConfig>('/api/ads', { method: 'PUT', body: JSON.stringify(cfg) });
  },

  // 카탈로그 · 옵션 · 품절 · 테이블
  async upsertCategory(input: { categoryId?: string; code?: string; name: string; nameI18n?: Record<string, string>; sortOrder?: number }) {
    return hubFetch('/api/catalog/categories', { method: 'POST', body: JSON.stringify(input) });
  },
  async deleteCategory(id: string) {
    return hubFetch(`/api/catalog/categories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async upsertProduct(input: {
    productId?: string;
    code?: string;
    categoryId: string;
    name: string;
    kitchenName?: string;
    nameI18n?: Record<string, string>;
    description?: string;
    price: number;
    costPrice?: number;
    taxCategory?: string;
    stationCode?: string;
    tileColor?: string;
    imageUrl?: string | null;
    images?: { url: string; show?: boolean; credit?: string; title?: string }[];
    labels?: string[];
    channelVisibility?: string[];
    maxQtyPerOrder?: number | null;
    optionGroupIds?: string[];
  }) {
    return hubFetch('/api/catalog/products', { method: 'POST', body: JSON.stringify(input) });
  },
  async toggleSoldOut(productId: string, soldOutYn: boolean) {
    return hubFetch(`/api/catalog/products/${encodeURIComponent(productId)}/sold-out`, {
      method: 'PATCH',
      body: JSON.stringify({ soldOutYn, source: 'WEB' }),
    });
  },
  async clearAllSoldOut() {
    return hubFetch('/api/catalog/sold-out/clear-all', { method: 'POST', body: '{}' });
  },
  async toggleOptionItemSoldOut(groupId: string, itemId: string, soldOutYn: boolean) {
    return hubFetch(`/api/catalog/option-groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}/sold-out`, {
      method: 'PATCH',
      body: JSON.stringify({ soldOutYn }),
    });
  },
  async deleteProduct(id: string) {
    return hubFetch(`/api/catalog/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async upsertOptionGroup(input: {
    groupId?: string;
    name: string;
    nameI18n?: Record<string, string>;
    requiredYn: boolean;
    multiSelectYn: boolean;
    minSelect?: number;
    maxSelect?: number;
    items: OptionItemDto[];
  }) {
    return hubFetch('/api/catalog/option-groups', { method: 'POST', body: JSON.stringify(input) });
  },
  async deleteOptionGroup(id: string) {
    return hubFetch(`/api/catalog/option-groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async upsertTable(input: {
    tableId?: string;
    zoneName: string;
    tableNo: number;
    label: string;
    seats: number;
    shape?: 'RECT' | 'ROUND' | 'WIDE' | 'TALL';
    posX?: number;
    posY?: number;
  }) {
    return hubFetch('/api/tables', { method: 'POST', body: JSON.stringify(input) });
  },
  async saveTablesLayout(
    items: {
      tableId: string;
      posX: number;
      posY: number;
      shape?: 'RECT' | 'ROUND' | 'WIDE' | 'TALL';
      seats?: number;
      label?: string;
      zoneName?: string;
    }[],
  ) {
    return hubFetch('/api/tables/layout', { method: 'PUT', body: JSON.stringify({ items }) });
  },
  async bulkCreateTables(input: { zoneName: string; startNo: number; count: number; seats: number }) {
    return hubFetch('/api/tables/bulk', { method: 'POST', body: JSON.stringify(input) });
  },
  async deleteTable(id: string) {
    return hubFetch(`/api/tables/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // 회원 정책 · 등급 · 원장 · 조정 · 탈퇴
  async saveMembershipPolicy(policy: MembershipPolicy) {
    return hubFetch<MembershipPolicy>('/api/members/policy', { method: 'PUT', body: JSON.stringify(policy) });
  },
  async listMembers(q = '', gradeId = 'ALL'): Promise<MemberDto[]> {
    if (!hubOnline) return [];
    return hubFetch<MemberDto[]>(`/api/members?q=${encodeURIComponent(q)}&gradeId=${encodeURIComponent(gradeId)}`);
  },
  async upsertMember(input: {
    memberId?: string;
    phone: string;
    name?: string;
    gradeId?: string;
    birth?: string | null;
    gender?: string | null;
    consentPrivacy?: boolean;
    consentMarketing?: boolean;
    adjustPoints?: number;
    memo?: string;
  }): Promise<MemberDto> {
    return hubFetch<MemberDto>('/api/members', { method: 'POST', body: JSON.stringify(input) });
  },
  async getMemberLedger(memberId: string): Promise<MemberLedgerDto> {
    return hubFetch<MemberLedgerDto>(`/api/members/${encodeURIComponent(memberId)}/ledger`);
  },
  async adjustMemberBalance(memberId: string, kind: 'POINT' | 'STAMP', delta: number, memo: string): Promise<MemberDto> {
    return hubFetch<MemberDto>(`/api/members/${encodeURIComponent(memberId)}/adjust`, {
      method: 'POST',
      body: JSON.stringify({ kind, delta, memo }),
    });
  },
  async withdrawMember(memberId: string) {
    return hubFetch(`/api/members/${encodeURIComponent(memberId)}/withdraw`, { method: 'POST', body: '{}' });
  },

  // 사원 · 역할 · 근태 · 변경로그
  async upsertEmployee(input: {
    employeeId?: string;
    empNo: string;
    name: string;
    title?: string;
    roleId?: string;
    pin?: string;
    isAdmin?: boolean;
    hiredAt?: string | null;
    status?: 'ACTIVE' | 'LEFT';
  }) {
    return hubFetch('/api/employees', { method: 'POST', body: JSON.stringify(input) });
  },
  async deleteEmployee(id: string) {
    return hubFetch(`/api/employees/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async saveRole(input: { roleId?: string; name: string; posPermissions: string[]; menuPermissions: string[] }) {
    return hubFetch<RoleDto[]>('/api/roles', { method: 'POST', body: JSON.stringify(input) });
  },
  async getAttendance(fromDate: string, toDate: string): Promise<AttendanceReportDto> {
    return hubFetch<AttendanceReportDto>(`/api/attendance?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`);
  },
  async clockAttendanceAdmin(empNo: string, action: 'IN' | 'OUT', memo?: string) {
    return hubFetch('/api/attendance/clock', {
      method: 'POST',
      body: JSON.stringify({ empNo, action, memo, bypassPin: true }),
    });
  },
  async getAuditLogs(category = 'ALL', q = ''): Promise<AuditLogDto[]> {
    return hubFetch<AuditLogDto[]>(`/api/audit-logs?category=${encodeURIComponent(category)}&q=${encodeURIComponent(q)}`);
  },

  // 리포트 · 영수증 상세 · 백업 · 원격 전송
  async getSalesReport(fromDate: string, toDate: string): Promise<SalesReportDto> {
    return hubFetch<SalesReportDto>(
      `/api/reports/sales?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`,
    );
  },
  async getReceiptDetail(receiptId: string) {
    return hubFetch<{
      receipt: SalesReportDto['receipts'][number];
      lines: { lineId: string; productName: string; qty: number; refundedQty: number; unitPrice: number; optionExtraPrice: number; optionsSummary: string }[];
      payments: { paymentId: string; tenderKind: string; providerCode: string | null; acquirerCode: string | null; amount: number; approvalNo: string | null; cashReceiptNo: string | null }[];
    }>(`/api/receipts/${encodeURIComponent(receiptId)}`);
  },
  async runBackupNow(): Promise<{ backupFile: string; prunedFiles: string[] }> {
    return hubFetch('/api/backup/run', { method: 'POST', body: '{}' });
  },

  // 백업에서 되돌리기 (hub-server/src/backup-restore.ts) — 메인 계산대 PC · 점주 세션 · 점주 PIN
  async listBackups(): Promise<BackupListDto> {
    return hubFetch('/api/backup/list');
  },
  async previewRestore(file: string): Promise<RestorePreviewDto> {
    return hubFetch('/api/backup/restore/preview', { method: 'POST', body: JSON.stringify({ file }) });
  },
  async restoreBackup(body: { file: string; empNo: string; pin: string }): Promise<RestoreResultDto> {
    return hubFetch('/api/backup/restore', { method: 'POST', body: JSON.stringify(body) });
  },

  // 처음 설정 마법사 · 개점 전 초기화 · 샘플 메뉴 지우기 (hub-server/src/store-setup.ts)
  async getSetupStatus(): Promise<StoreSetupStatusDto | null> {
    // 허브 없이 여는 미리보기에서는 마법사를 띄우지 않는다
    if (!hubOnline) return null;
    return hubFetch<StoreSetupStatusDto>('/api/store/setup/status');
  },
  async completeSetup(skipped: boolean): Promise<{ completedAt: string }> {
    return hubFetch('/api/store/setup/complete', { method: 'POST', body: JSON.stringify({ skipped }) });
  },
  async resetTransactions(body: OwnerPinAuth & { includeMembers: boolean; includeAttendance: boolean }): Promise<{ deleted: Record<string, number>; backupFile: string | null }> {
    return hubFetch('/api/store/setup/reset-transactions', { method: 'POST', body: JSON.stringify(body) });
  },
  async clearSampleCatalog(body: OwnerPinAuth): Promise<{ removed: SampleCatalogCountsDto }> {
    return hubFetch('/api/store/setup/clear-sample', { method: 'POST', body: JSON.stringify(body) });
  },
};

export interface SampleCatalogCountsDto {
  categories: number;
  optionGroups: number;
  products: number;
  ads: number;
  /** 아직 쓰지 않은 샘플 사원 (매니저 1001 · 캐셔 1002) */
  employees: number;
}

export interface StoreSetupStatusDto {
  completedAt: string | null;
  /** 첫 로그인 때 마법사를 저절로 띄울지 */
  autoOpen: boolean;
  country: string;
  role: 'ALL_IN_ONE' | 'MAIN_POS_ONLY' | 'ADMIN_DB_ONLY';
  mainPc: boolean;
  syncLinked: boolean;
  syncSide: 'MAIN' | 'ADMIN' | null;
  businessDayOpen: boolean;
  sample: SampleCatalogCountsDto;
  /** 테이블별 남은 거래 행 수 (order_tickets · sale_receipts · cash_io_logs · business_days · members · attendance_logs …) */
  transactions: Record<string, number>;
  tableCount: number;
}
