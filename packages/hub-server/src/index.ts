import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { asc, desc, eq } from 'drizzle-orm';
import { ZodError, z } from 'zod';
import {
  CREDIT_LINE,
  ClientDeviceKindSchema,
  IdPaymentConfigSchema,
  CustomNetworkConfigSchema,
  DEFAULT_PRINT_TEMPLATES,
  KDS_ROLES,
  KdsRoleSchema,
  KdsTicketStateSchema,
  LITE_NETWORK_DEFAULTS,
  OwnerApprovalKindSchema,
  OwnerStorePrefsSchema,
  TenderKindSchema,
  UI_LANG_META,
  LocalizedError,
  buildStoreMdnsHostname,
  extractSubnetPrefix3,
  UiLangSchema,
  formatReceiptText,
  getCountryProfile,
  getLanguageOrderForCountry,
  canAccessAdminNav,
  isEmployeeAllowedInOwnerApp,
  isServerTextKey,
  isValidIpv4,
  localizeError,
  normalizeMacAddress,
  parseOwnerStorePrefs,
  renderTemplateSamplePreview,
  serverText,
  storeBaseLang,
  subnetMaskToPrefixLength,
  suggestStaticIp,
  type DiscoveryBeacon,
  type MembershipPolicy,
  type OwnerApprovalRequestDto,
  type PrintTemplateKind,
  type StoreAdsConfig,
  type UiLang,
  isValidDeviceAdminPin,
  normalizeApprovalSender,
  pinLockAfterFailure,
  readPinLock,
  verifyDeviceAdminPin,
} from '@poscraft-lite/core';
import { dispatchToPrinter, type PrintDispatchResult, type UsbPrintHandler } from '@poscraft-lite/print';
import {
  authorizePaymentHardware,
  pingPaymentTerminalHardware,
} from './payment-hardware.js';
import {
  StoreDomainService,
  attendanceLogs,
  categories,
  connectedDevices,
  diningTables,
  kitchenStations,
  optionGroups,
  products,
  readSyncState,
  receiptStoreInfo,
  runAutoBackupAndPrune,
  consumeRestoreResult,
  storeSettings,
  syncKTteokCatalogForCountry,
  writePerPcPaymentKey,
  type OpenedLiteDb,
} from '@poscraft-lite/db';

import { PinChangeRequiredError, TooManyAttemptsError, describeWeakPin, registerAdminAuth } from './admin-auth.js';
import { APPROVAL_PERMISSION, StaffAuthError, registerStaffAuth, type ApprovalUse, type StaffUser } from './staff-auth.js';
import { GATEWAY_MARKER_HEADER, registerExternalAccess, type CloudflareApiOverrides } from './external-access.js';
import { registerTabletSetup } from './tablet-setup.js';
import { DeviceKioskStatusSchema, KioskAckSchema, registerDeviceKiosk } from './device-kiosk.js';
import { registerTwoPcSync, type InstallRole, type TwoPcSyncContext } from './two-pc-sync.js';
import { registerStoreSetup } from './store-setup.js';
import { registerBackupRestore } from './backup-restore.js';
import { isPrivateSourceAddress, logPublicBlocked, shouldAnswerDiscovery } from './network-guard.js';
import { installRequestLanguage, reqText } from './request-lang.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 이 허브 프로그램의 버전 — 허브 package.json (src · dist 모두 한 단계 위). 실행기가 버전을 넘기지 않으면 이 값을 알린다 */
export const HUB_PACKAGE_VERSION: string = (JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
const BUILTIN_KTTEOK_PHOTOS_DIR = path.resolve(__dirname, '../../../assets/k-tteok-photos');

/** 메인 허브(:4110)가 별도 웹 서버 없이 직접 서빙하는 웹 앱 마운트 경로 (LAN 태블릿·관리자 PC·스마트폰 공용) */
export const HUB_WEB_APP_MOUNTS = ['pos', 'admin', 'kds', 'table-order', 'owner'] as const;
export type HubWebAppMount = (typeof HUB_WEB_APP_MOUNTS)[number];

/** 기본값은 모노레포 빌드 산출물 위치. 설치본은 HubServerOptions.webAppDirs 로 덮어쓴다 */
const DEFAULT_WEB_APP_DIRS: Record<HubWebAppMount, string> = {
  pos: path.resolve(__dirname, '../../../apps/pos/dist/renderer'),
  admin: path.resolve(__dirname, '../../../apps/admin/dist'),
  kds: path.resolve(__dirname, '../../../apps/kds/dist'),
  'table-order': path.resolve(__dirname, '../../../apps/table-order/dist'),
  owner: path.resolve(__dirname, '../../../apps/owner-app/dist'),
};

/** 결제 설정 JSON 에서 비밀 값(PG 시크릿 · 사인키 · 취소 비밀번호 · 서버 키)의 이름 */
const PAYMENT_SECRET_KEY = /^(primaryKey|secondaryKey|cancelPass|webhookSecret|apiServerKey|apiClientKey)$|secret|password|serverKey|privateKey|token/i;
/** 관리자 웹이 아닌 기기(계산대 · 테이블오더 · KDS)에 줄 결제 설정: 비밀 값은 "설정됨" 표시만 남긴다 */
export const PAYMENT_SECRET_MASK = '********';
export function redactPaymentConfigJson(json: string | null | undefined): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json || '{}');
  } catch {
    return '{}';
  }
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, val]) => [
          k,
          PAYMENT_SECRET_KEY.test(k) && typeof val === 'string' ? (val ? PAYMENT_SECRET_MASK : '') : walk(val),
        ]),
      );
    }
    return v;
  };
  return JSON.stringify(walk(parsed));
}

const SettingsPatchSchema = z.object({
  storeName: z.string().min(1).max(100).optional(),
  bizNo: z.string().max(50).optional(),
  address: z.string().max(200).optional(),
  phone: z.string().max(50).optional(),
  country: z.string().min(2).max(10).optional(),
  taxPresetId: z.string().min(1).max(80).optional(),
  operationMode: z.enum(['POSTPAID', 'PREPAID']).optional(),
  memberEnabled: z.boolean().optional(),
  memberPointRateBp: z.number().int().min(0).max(5000).optional(),
  membershipPolicyJson: z.string().optional(),
  cdpEnabled: z.boolean().optional(),
  cdpIdleMessage: z.string().max(200).optional(),
  adsConfigJson: z.string().optional(),
  tableOrderConfigJson: z.string().optional(),
  storeHoursJson: z.string().optional(),
  discountPresetsJson: z.string().optional(),
  customLabelsJson: z.string().optional(),
  memoPresetsJson: z.string().optional(),
  receiptFooterText: z.string().max(200).optional(),
  paymentTestMode: z.enum(['OFF', 'SIMULATED', 'SANDBOX']).optional(),
  paymentConfigJson: z.string().optional(),
  printerConfigJson: z.string().optional(),
  backupRetentionDays: z.union([z.literal(15), z.literal(30)]).optional(),
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙인다 */
  takeoutServiceCharge: z.boolean().optional(),
  backupDir: z.string().nullable().optional(),
  remoteViewerEnabled: z.boolean().optional(),
  remoteViewerUrl: z.string().nullable().optional(),
  remoteViewerApiKey: z.string().nullable().optional(),
});

const LoginSchema = z.object({
  empNo: z.string().min(1),
  pin: z.string().min(4).max(12),
});

const DayOpenSchema = z.object({
  openCash: z.number().int().min(0),
  employeeName: z.string().optional(),
});

const DayCloseSchema = z.object({
  closeCash: z.number().int().min(0),
  employeeName: z.string().optional(),
});

const CashIoSchema = z.object({
  ioType: z.enum(['IN', 'OUT']),
  amount: z.number().int().positive(),
  accountName: z.string().optional(),
  reason: z.string().default(''),
  employeeId: z.string().nullable().optional(),
});

const DraftLineSchema = z.object({
  productId: z.string().min(1),
  qty: z.number().int().positive(),
  optionExtraPrice: z.number().int().min(0).optional(),
  optionsSummary: z.string().optional(),
  lineDiscount: z.number().int().min(0).optional(),
  isComplimentary: z.boolean().optional(),
  memo: z.string().optional(),
  /** 매장 식사(테이블) 주문 안에서 포장해 가는 품목 */
  takeout: z.boolean().optional(),
  /** 무상 증정 권한이 없는 사원이 이 줄에 쓰는 승인 건 */
  approvalId: z.string().optional(),
});

const SubmitOrderSchema = z.object({
  tableId: z.string().nullable().default(null),
  serviceType: z.enum(['DINE_IN', 'TAKEOUT']).optional(),
  channel: z.enum(['MAIN_POS', 'SUB_POS', 'TABLE_ORDER']).optional(),
  posNo: z.string().optional(),
  guestCount: z.number().int().min(1).max(100).optional(),
  holdOnly: z.boolean().optional(),
  lines: z.array(DraftLineSchema).min(1),
});

const MoveMergeSchema = z.object({
  fromTableId: z.string().min(1),
  toTableId: z.string().min(1),
});

const CheckoutSchema = z.object({
  ticketId: z.string().nullable().optional(),
  tableId: z.string().nullable().optional(),
  serviceType: z.enum(['DINE_IN', 'TAKEOUT']).default('DINE_IN'),
  draftLines: z.array(DraftLineSchema).optional(),
  orderDiscount: z
    .object({
      type: z.enum(['AMOUNT', 'PERCENT']),
      value: z.number().int().min(0),
    })
    .nullable()
    .optional(),
  tenders: z
    .array(
      z.object({
        tenderKind: TenderKindSchema,
        amount: z.number().int().positive(),
        providerCode: z.string().nullable().optional(),
        acquirerCode: z.string().nullable().optional(),
        cashReceived: z.number().int().min(0).nullable().optional(),
        cashReceiptType: z.enum(['INCOME', 'EXPENSE', 'SELF']).nullable().optional(),
        cashReceiptIdNo: z.string().nullable().optional(),
        approvalNo: z.string().nullable().optional(),
        maskedCardNo: z.string().nullable().optional(),
        /** 현금영수증: 단말기에서 발행한 승인번호 (계산대가 지어내지 않는다) */
        cashReceiptNo: z.string().max(40).nullable().optional(),
        voucherFaceTotal: z.number().int().min(0).nullable().optional(),
      }),
    )
    .max(20),
  memberId: z.string().nullable().optional(),
  cashierName: z.string().optional(),
  posNo: z.string().optional(),
  /** 할인 권한이 없는 사원이 이 결제의 할인에 쓰는 승인 건 */
  discountApprovalId: z.string().nullable().optional(),
  /** 골라서 먼저 결제: 이 품목만 결제한다 (테이블의 열린 주문) */
  lineIds: z.array(z.string().min(1)).max(200).nullable().optional(),
  /** 결제창이 한 번 정해 보내는 요청 번호 — 같은 번호가 다시 오면(두 번 눌림 · 응답을 못 받고 재시도) 새로 결제하지 않고 첫 영수증을 돌려준다 */
  requestId: z.string().min(8).max(80).optional(),
  /**
   * 🔒 받을 돈이 0원인 주문의 무료 영수증 (2026-12-10 사용자 결정 — 원본 POS BUG-0052): 사유와 FREE_SALE 승인 건.
   * 사유 길이(1~100자)는 도메인이 확인한다. 권한이 있는 사원도 승인 건을 받아야 한다.
   */
  freeSale: z
    .object({
      reason: z.string().max(200),
      approvalId: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const RefundSchema = z.object({
  // 비어 있으면 도메인이 매장 기본 언어의 기본 사유("고객 요청 반품")를 넣는다
  reason: z.string().default(''),
  selectedQtyByLine: z.record(z.string(), z.number().int().min(0)).optional(),
  employeeName: z.string().optional(),
  /** 반품 권한이 없는 사원이 쓰는 승인 건 */
  approvalId: z.string().nullable().optional(),
  /** 카드를 취소하고 다시 결제한 승인번호 · 카드번호 (core planRefundTenders 의 reapprovals 순서, 직원이 단말기에서 받은 값) */
  reapprovals: z
    .array(z.object({ approvalNo: z.string().max(40).nullable().optional(), maskedCardNo: z.string().max(40).nullable().optional() }))
    .max(20)
    .optional(),
  /** 반품 창이 한 번 정해 보내는 요청 번호 — 같은 번호가 다시 오면(두 번 눌림 · 응답을 못 받고 재시도) 새로 반품하지 않고 첫 결과를 돌려준다 */
  requestId: z.string().min(8).max(80).optional(),
});

const CategoryUpsertSchema = z.object({
  categoryId: z.string().optional(),
  code: z.string().optional(),
  name: z.string().min(1).max(80),
  nameI18n: z.record(z.string(), z.string()).optional(),
  sortOrder: z.number().int().optional(),
});

const ProductUpsertSchema = z.object({
  productId: z.string().optional(),
  code: z.string().optional(),
  categoryId: z.string().min(1),
  name: z.string().min(1).max(120),
  kitchenName: z.string().max(80).optional(),
  nameI18n: z.record(z.string(), z.string()).optional(),
  description: z.string().max(400).optional(),
  descriptionI18n: z.record(z.string(), z.string()).optional(),
  price: z.number().int().min(0),
  costPrice: z.number().int().min(0).optional(),
  taxCategory: z.string().optional(),
  stationCode: z.string().optional(),
  tileColor: z.string().optional(),
  imageUrl: z.string().nullable().optional(),
  images: z
    .array(
      z.object({
        url: z.string(),
        show: z.boolean().optional(),
        credit: z.string().optional(),
        title: z.string().optional(),
      }),
    )
    .optional(),
  labels: z.array(z.string()).optional(),
  channelVisibility: z.array(z.string()).optional(),
  maxQtyPerOrder: z.number().int().positive().nullable().optional(),
  optionGroupIds: z.array(z.string()).optional(),
  soldOutYn: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

const OptionGroupUpsertSchema = z.object({
  groupId: z.string().optional(),
  name: z.string().min(1).max(80),
  nameI18n: z.record(z.string(), z.string()).optional(),
  requiredYn: z.boolean().default(false),
  multiSelectYn: z.boolean().default(false),
  minSelect: z.number().int().min(0).optional(),
  maxSelect: z.number().int().min(1).optional(),
  items: z.array(
    z.object({
      itemId: z.string().min(1),
      name: z.string().min(1),
      nameI18n: z.record(z.string(), z.string()).optional(),
      extraPrice: z.number().int().min(0),
      soldOutYn: z.boolean().optional(),
    }),
  ),
});

const TableUpsertSchema = z.object({
  tableId: z.string().optional(),
  zoneName: z.string().min(1).max(60),
  tableNo: z.number().int().min(1),
  label: z.string().min(1).max(40),
  seats: z.number().int().min(1).max(40),
  shape: z.enum(['RECT', 'ROUND', 'WIDE', 'TALL']).optional(),
  posX: z.number().int().min(0).max(15).optional(),
  posY: z.number().int().min(0).max(15).optional(),
});

const EmployeeUpsertSchema = z.object({
  employeeId: z.string().optional(),
  empNo: z.string().min(1).max(20),
  name: z.string().min(1).max(60),
  title: z.string().max(40).optional(),
  roleId: z.string().optional(),
  pin: z.string().min(4).max(12).optional(),
  isAdmin: z.boolean().optional(),
  email: z.string().nullable().optional(),
  hiredAt: z.string().nullable().optional(),
  status: z.enum(['ACTIVE', 'LEFT']).optional(),
});

const MemberUpsertSchema = z.object({
  memberId: z.string().optional(),
  phone: z.string().min(4).max(30),
  name: z.string().nullable().optional(),
  gradeId: z.string().optional(),
  birth: z.string().nullable().optional(),
  gender: z.string().nullable().optional(),
  consentPrivacy: z.boolean().optional(),
  consentMarketing: z.boolean().optional(),
  adjustPoints: z.number().int().optional(),
  memo: z.string().optional(),
  source: z.enum(['WEB', 'POS']).optional(),
});

export interface HubServerOptions {
  approvalSender?: string;
  /** 설치 때 고른 국가(계산대가 역할 파일 country 를 넘긴다). 시작 메뉴 바로가기 이름이 이 국가로 정해져, 공유기 교체 안내가 그 이름을 부른다. 없으면 매장 국가 */
  installCountry?: string;
  openedDb: OpenedLiteDb;
  host?: string;
  port?: number;
  mediaDir?: string;
  /** 설치 파일에 들어 있는 기본(견본 메뉴) 사진 폴더. 없으면 모노레포의 assets/k-tteok-photos */
  builtinMediaDir?: string;
  /** 허브가 `/pos` · `/admin` · `/kds` · `/table-order` · `/owner` 로 서빙할 각 웹 앱 빌드(dist) 폴더 */
  webAppDirs?: Partial<Record<HubWebAppMount, string>>;
  /** `/downloads/:filename` 으로 내려줄 Android APK 폴더 (기본: DB 파일 옆 `downloads`) */
  downloadsDir?: string;
  /** 비밀번호·PIN 을 5번 틀렸을 때의 첫 잠금 시간 (기본 30초) */
  loginLockBaseMs?: number;
  /** 이 시간 동안 쓰지 않은 관리자 웹 세션은 만료 (기본 12시간) */
  adminSessionIdleMs?: number;
  /**
   * 미리보기·테스트 전용: 시드 기본 PIN(0001/000000 등)으로의 로그인을 받는다.
   * 실제 매장 허브에서는 켜지 않는다 — 기본 PIN 은 메인 계산대 PC 에서 새 PIN 으로 바꿔야 로그인된다.
   */
  allowDefaultPins?: boolean;
  /** 테스트용: Cloudflare API 주소와 배포된 Worker 주소를 가짜로 바꾼다 */
  cloudflareApi?: CloudflareApiOverrides;
  relayInstallationId?: string | null;
  relayApproval?: { matches: (fingerprint: string) => boolean; approve: (fingerprint: string) => void };
  /** 설치 역할 — 2-PC 분리(MAIN_POS_ONLY · ADMIN_DB_ONLY)면 동기화가 켜진다 (기본 ALL_IN_ONE) */
  installRole?: InstallRole;
  /** 테스트용: 태블릿 설치의 ADB 포트(기본 5555) · ADB 열쇠 파일(기본 DB 옆 adb-key.pem, null = 메모리) */
  tabletAdbPort?: number;
  tabletAdbKeyPath?: string | null;
  /** 테스트용: 동기화 주기 · fetch · 메인 찾기를 바꾼다 */
  syncTestHooks?: Pick<TwoPcSyncContext, 'fetchImpl' | 'syncIntervalMs' | 'discoverMains' | 'forwardTimeoutMs'>;
  advertisedMainUrl?: string;
  advertisedAdminUrl?: string | null;
  enableUdpBeacon?: boolean;
  udpPort?: number;
  version?: string;
  usbPrintHandler?: UsbPrintHandler;
  /** 이 PC(허브를 띄운 계산대)에 설치된 Windows 프린터 이름 — Electron 설치본만 준다. 없으면 계산대 프린터 설정에서 이름을 직접 적는다 */
  listUsbPrinters?: () => Promise<{ name: string }[]>;
  /** 관리자 웹 [복원]이 백업을 준비한 뒤 부른다 — Electron 설치본은 계산대 프로그램을 다시 켠다(켜질 때 바꾼다) */
  onRestoreStaged?: () => void;
}

export interface RunningHubServer {
  app: FastifyInstance;
  port: number;
  domain: StoreDomainService;
  broadcast(event: { type: string; payload?: unknown }): void;
  /** 이 PC 의 LAN IPv4 주소들 — 실제 공유기 어댑터가 VPN·가상 어댑터보다 앞에 온다 */
  listLanIps(): string[];
  /** UDP 자동 찾기 비콘이 실제로 켜졌는지 (enableUdpBeacon 을 껐거나, 포트를 다른 프로그램이 쓰고 있으면 false) */
  udpBeaconActive: boolean;
  /** 2-PC 관리자 PC: 지금 한 번 메인과 주고받기 (테스트용 · 연결 안 됐으면 아무 일도 안 함) */
  syncNow(): Promise<void>;
  close(): Promise<void>;
}

interface DetectedLanAdapter {
  interfaceName: string;
  ipAddress: string;
  macAddress: string;
  subnetMask: string;
  prefixLength: number;
  suggestedGateway: string;
}

function scoreLanAdapterPriority(ifName: string, ip: string, mac: string): number {
  const lower = ifName.toLowerCase();
  // 가상 VPN / 하이퍼바이저 어댑터(Tailscale, ZeroTier, VirtualBox 192.168.56.*, WSL, vEthernet 등)는 후순위로 배치
  if (
    lower.includes('tailscale') ||
    lower.includes('zerotier') ||
    lower.includes('vethernet') ||
    lower.includes('vmware') ||
    lower.includes('vbox') ||
    lower.includes('virtualbox') ||
    ip.startsWith('192.168.56.') ||
    ip.startsWith('100.')
  ) {
    return 50;
  }
  // 실제 하드웨어 MAC이 있는 사설망 유선/무선 어댑터 최우선
  if (mac && (ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip))) {
    return 1;
  }
  return 10;
}

function detectLanAdapters(): DetectedLanAdapter[] {
  const nets = os.networkInterfaces();
  const out: DetectedLanAdapter[] = [];
  for (const [ifName, entries] of Object.entries(nets)) {
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        const subnetMask = net.netmask || '255.255.255.0';
        const prefixLength = subnetMaskToPrefixLength(subnetMask);
        const suggestedGateway = suggestStaticIp(net.address, 'MAIN_POS_ONLY').suggestedGateway;
        const macAddress = normalizeMacAddress(net.mac || '');
        out.push({
          interfaceName: ifName,
          ipAddress: net.address,
          macAddress,
          subnetMask,
          prefixLength,
          suggestedGateway,
        });
      }
    }
  }
  out.sort(
    (a, b) =>
      scoreLanAdapterPriority(a.interfaceName, a.ipAddress, a.macAddress) -
      scoreLanAdapterPriority(b.interfaceName, b.ipAddress, b.macAddress),
  );
  return out;
}

function detectAllHardwareMacs(): string[] {
  const nets = os.networkInterfaces();
  const macs = new Set<string>();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (!net.internal && net.mac) {
        const norm = normalizeMacAddress(net.mac);
        if (norm) macs.add(norm);
      }
    }
  }
  return [...macs];
}

function detectLanIpv4List(): string[] {
  return detectLanAdapters().map((a) => a.ipAddress);
}

const ipv4ToInt = (ip: string): number | null => {
  const parts = ip.split('.').map((v) => Number(v));
  if (parts.length !== 4 || parts.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
};

/**
 * 상대 기기(태블릿 · 보조 계산대)와 같은 대역에 있는 이 PC 의 주소. PC 에 네트워크가 여러 개일 때(유선 · Wi-Fi · 가상 어댑터)
 * 태블릿에 "닿지 않는 대역의 주소"를 알려 주지 않기 위해 쓴다. 같은 대역이 없으면 null.
 */
function lanIpForPeer(peerIp: string): string | null {
  const peer = ipv4ToInt(peerIp.replace(/^::ffff:/, ''));
  if (peer === null) return null;
  for (const a of detectLanAdapters()) {
    const ip = ipv4ToInt(a.ipAddress);
    const mask = ipv4ToInt(a.subnetMask) ?? 0xffffff00;
    if (ip !== null && ((ip & mask) >>> 0) === ((peer & mask) >>> 0)) return a.ipAddress;
  }
  return null;
}

/** 매장 공유기 대역으로 보이는 어댑터 (VPN · 가상 어댑터 제외) */
function detectStoreLanAdapters(): DetectedLanAdapter[] {
  return detectLanAdapters().filter((a) => scoreLanAdapterPriority(a.interfaceName, a.ipAddress, a.macAddress) < 50);
}

/** 공유기 교체 알림을 보여 주는 시간 (감지 뒤 24시간) */
const NETWORK_CHANGE_NOTICE_MS = 24 * 60 * 60 * 1000;
/** 연결 기기: 하트비트가 1분마다 오므로 3분 넘게 없으면 끊긴 것으로 본다 (관리자 웹 · 사장님앱 표시와 같은 기준) */
const DEVICE_ONLINE_MS = 3 * 60 * 1000;

export interface NetworkChangeNotice {
  /** 예전 대역 (예: 192.168.1) · 지금 대역 */
  from: string[];
  to: string[];
  detectedAt: string;
  /** 지금 기기가 붙을 계산대 주소 (대역마다) */
  hubUrls: string[];
  /** 설치 때 고른 국가 (모르면 매장 국가) — 안내 ④ 의 바로가기 이름용 */
  installCountry: string;
}

const MEDIA_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  // 광고 동영상 (고객화면 · 테이블오더 대기화면)
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** 광고 동영상 한 개의 최대 크기 — 2-PC 전달(base64 JSON)까지 감당하는 선 */
export const AD_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const AD_VIDEO_MIME: Record<string, '.mp4' | '.webm'> = { 'video/mp4': '.mp4', 'video/webm': '.webm' };

const WEB_APP_MIME: Record<string, string> = {
  ...MEDIA_MIME,
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 관리자+DB PC 허브(ADMIN_DB_ONLY)가 받지 않는 기기 전용 화면 · API ("메서드 경로"로 맞춘다).
 * 관리자 웹이 쓰는 것(설정 · 메뉴 · 사원 · 테이블 · 매출 조회 · 영수증 조회 · 회원 · 근태 · 단말기 연결 확인 · 2-PC 연결)은 막지 않는다.
 */
export const ADMIN_PC_DEVICE_ONLY_PATHS: readonly RegExp[] = [
  // 기기 화면 · 설치 페이지 · APK
  /^[A-Z]+ \/(pos|kds|table-order|owner|install)(\/|$)/,
  /^[A-Z]+ \/downloads\//,
  /^GET \/api\/apk\/latest$/,
  // 주문 · 결제 · 주방 · 테이블오더 · 승인 · 계산대/사장님앱 로그인 · 기기 신호 · 시재
  /^[A-Z]+ \/api\/(orders|checkout|kds|table-order|approvals|auth|owner|devices|cash-io)(\/|$)/,
  /^POST \/api\/day\/(open|close)$/,
  /^POST \/api\/tables\/move-merge$/,
  /^POST \/api\/payments\/terminal\/authorize$/,
  /^POST \/api\/receipts\/[^/]+\/(refund|print)$/,
  // 태블릿 설치 · 잠금은 기기가 붙는 메인 계산대 PC 에서
  /^[A-Z]+ \/api\/tablets\//,
];

const APK_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.apk$/i;
const SAFE_HOST_HEADER_PATTERN = /^[A-Za-z0-9._\-:[\]]+$/;

export async function startLiteHubServer(opts: HubServerOptions): Promise<RunningHubServer> {
  const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });
  // 공인 IP 에서 온 요청은 받지 않는다 — 매장 공유기 안(사설 대역) · VPN(100.64.0.0/10) · loopback(사장님앱 중계 포함)만.
  // onRequest 라 /ws 업그레이드에도 걸린다. CORS 보다 먼저 등록해야 공인 IP 의 사전 요청(OPTIONS)에도 허용 헤더를 주지 않는다 (network-guard.ts)
  app.addHook('onRequest', async (req, reply) => {
    if (isPrivateSourceAddress(req.ip)) return;
    logPublicBlocked(req.ip, `${req.method} ${req.url.split('?')[0] ?? ''}`);
    return reply.code(403).send({ code: 'PUBLIC_NETWORK_BLOCKED', message: reqText(req, 'hub.publicNetworkBlocked') });
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(websocket);

  // 빈 바디 DELETE/GET 요청에 Content-Type: application/json 헤더가 붙어 와도 Fastify FST_ERR_CTP_EMPTY_JSON_BODY 400 방지
  app.addHook('onRequest', async (req) => {
    if ((req.method === 'DELETE' || req.method === 'GET' || req.method === 'HEAD') && (!req.headers['content-length'] || req.headers['content-length'] === '0')) {
      delete req.headers['content-type'];
    }
  });

  // 외부(Cloudflare)에서 온 요청은 중계 줄 → 게이트웨이로만 들어와야 한다. 누군가 터널·프록시를 이 메인 포트에
  // 직접 물려도 매장 전체가 인터넷에 열리지 않도록, Cloudflare 가 붙이는 헤더가 보이면 여기서는 전부 거절한다.
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['cf-ray'] !== undefined || req.headers['cf-connecting-ip'] !== undefined) {
      return reply.code(403).send({ code: 'EXTERNAL_NOT_ALLOWED', message: reqText(req, 'hub.externalPortOnly') });
    }
  });

  const domain = new StoreDomainService(opts.openedDb);
  // 요청 언어(req.uiLang): Accept-Language 첫 태그, 없으면 매장 기본 언어
  installRequestLanguage(app, () => {
    try {
      return domain.dataLang();
    } catch {
      return 'ko';
    }
  });

  // 2-PC 관리자+DB PC 허브는 관리자 웹 전용이다 — 모든 기기(계산대 · KDS · 테이블오더 · 사장님앱)는 메인 계산대에만 붙는다.
  // 연결 전·해제 뒤에도 주문이 관리자 PC DB 로 들어가지 않게, 기기 화면과 기기용 API 를 역할만 보고 막는다.
  if (opts.installRole === 'ADMIN_DB_ONLY') {
    app.addHook('onRequest', async (req, reply) => {
      const pathOnly = req.url.split('?')[0] ?? '';
      if (!ADMIN_PC_DEVICE_ONLY_PATHS.some((re) => re.test(`${req.method} ${pathOnly}`))) return;
      const message = reqText(req, 'hub.adminPcNoDevices');
      if (!pathOnly.startsWith('/api/')) {
        return reply
          .code(409)
          .type('text/html; charset=utf-8')
          .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>POSCraft Lite</title><body style="font-family:sans-serif;padding:32px;line-height:1.6"><h2>POSCraft Lite</h2><p>${escapeHtml(message)}</p></body>`);
      }
      return reply.code(409).send({ code: 'ADMIN_PC_NO_DEVICES', message });
    });
  }
  // 외부 접속 게이트웨이가 메인 허브로 요청을 넘길 때만 붙이는 표식 (기동할 때마다 새 난수)
  const gatewaySecret = randomUUID();
  /** 메인 계산대 PC 에서 직접 온 요청인지: loopback 이고, 외부 접속 게이트웨이가 넘긴 요청(내부 inject 라 loopback 으로 보인다)이 아니다 */
  const isMainPcRequest = (req: FastifyRequest) =>
    (req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1') && req.headers[GATEWAY_MARKER_HEADER] === undefined;
  const userMediaDir =
    opts.mediaDir ??
    (opts.openedDb.dbPath !== ':memory:'
      ? path.join(path.dirname(path.resolve(opts.openedDb.dbPath)), 'media')
      : path.resolve(__dirname, '../../../TEMP/inmem-media'));

  // 오류 응답의 code · HTTP 상태는 예전 그대로, message 만 요청 언어로 바꾼다 (LocalizedError · Zod 메시지의 사전 키)
  app.setErrorHandler((err: Error, req, reply) => {
    const lang = req.uiLang;
    if (err instanceof ZodError) {
      return reply.code(400).send({
        code: 'VALIDATION_ERROR',
        message: err.issues
          .map((i) => `${i.path.join('.')}: ${isServerTextKey(i.message) ? serverText(i.message, lang) : i.message}`)
          .join(', '),
      });
    }
    if (err instanceof TooManyAttemptsError) {
      return reply
        .code(429)
        .header('retry-after', err.retryAfterSec)
        .send({ code: 'TOO_MANY_ATTEMPTS', message: err.localize(lang), retryAfterSec: err.retryAfterSec });
    }
    if (err instanceof PinChangeRequiredError) {
      return reply.code(403).send({ code: 'PIN_CHANGE_REQUIRED', message: err.localize(lang), canChangeHere: isMainPcRequest(req) });
    }
    if (err instanceof StaffAuthError) {
      return reply.code(err.status).send({ code: err.code, message: err.localize(lang) });
    }
    if (err instanceof LocalizedError && err.httpStatus) {
      return reply.code(err.httpStatus).send({ code: err.errorCode ?? 'DOMAIN_ERROR', message: err.localize(lang) });
    }
    // 분류는 한국어 원문(+표식)으로, 보내는 글은 요청 언어로 — 기계용 표식("APPROVAL_NO_REQUIRED: …")은 화면 문구에서 떼고 code 로 보낸다
    const msg = err.message || serverText('hub.requestFailed', 'ko');
    const tag = /^([A-Z][A-Z0-9_]{2,}):\s*/.exec(msg)?.[1];
    const text = (err.message ? localizeError(err, lang) : serverText('hub.requestFailed', lang)).replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '');
    if (
      msg.includes('MEMBER_FEATURE_DISABLED') ||
      msg.startsWith('FORBIDDEN_KDS_TRANSITION') ||
      msg.startsWith('FORBIDDEN_OWNER_APP')
    ) {
      return reply.code(403).send({ code: 'FORBIDDEN', message: text });
    }
    if (msg.startsWith('INVALID_CREDENTIALS')) {
      return reply.code(401).send({ code: 'INVALID_CREDENTIALS', message: text });
    }
    if (msg.startsWith('ORDER_CLOSED')) {
      return reply.code(409).send({ code: 'ORDER_CLOSED', message: text });
    }
    // 2-PC: 상대 PC 가 원본인 자료에 쓰려다 DB 트리거가 막았다 (docs/03-two-pc-sync.md)
    if (msg.includes('SYNC_READONLY_MAIN') || msg.includes('SYNC_READONLY_ADMIN')) {
      const main = msg.includes('SYNC_READONLY_MAIN');
      return reply
        .code(409)
        .send({ code: main ? 'SYNC_READONLY_MAIN' : 'SYNC_READONLY_ADMIN', message: serverText(main ? 'sync.readonlyMain' : 'sync.readonlyAdmin', lang) });
    }
    return reply.code(400).send({ code: tag ?? 'DOMAIN_ERROR', message: text });
  });

  // 관리자 웹 로그인 · 세션 · 관리자 기능 보호 (PIN 실패 잠금도 여기서 맡는다)
  const adminAuth = registerAdminAuth(app, {
    openedDb: opts.openedDb,
    domain,
    lockBaseMs: opts.loginLockBaseMs,
    sessionIdleMs: opts.adminSessionIdleMs,
    allowDefaultPins: opts.allowDefaultPins,
    isMainPcRequest,
    onPinChanged: (employeeId) => staffAuth.dropSessionsOf(employeeId),
    peerUser: (req) => twoPcSync.peerUser(req),
  });

  // 계산대 · 사장님앱 PIN 로그인 세션과 계산대 기능 보호 (승인 큐는 아래 2-B 절에 있다)
  const staffAuth = registerStaffAuth(app, { adminAuth, getApproval: (approvalId) => approvalQueue.get(approvalId) });

  /**
   * 테이블오더처럼 로그인하지 않는 기기도 쓰는 라우트에서 사원을 확인한다.
   * 로그인 표시(Authorization)를 붙여 왔는데 세션이 끝났으면 401 — 끊긴 계산대가 "로그인 없는 기기"로 결제·주문하지 않게.
   */
  const staffOrSessionless = (req: FastifyRequest): StaffUser | null => {
    const staff = staffAuth.resolveStaff(req);
    if (!staff && req.headers.authorization) {
      throw new StaffAuthError(401, 'STAFF_LOGIN_REQUIRED', 'auth.staffLoginRequired');
    }
    return staff;
  };

  /** 세션 없는 기기(테이블오더)가 결제에 쓸 수 있는 수단 */
  const SESSIONLESS_TENDERS: ReadonlySet<string> = new Set(['CARD', 'QR', 'EASYPAY']);
  const sessionlessNotAllowed = () =>
    new StaffAuthError(401, 'STAFF_LOGIN_REQUIRED', 'auth.sessionlessNotAllowed');
  const withoutApprovalId = <T extends { approvalId?: string }>(line: T): Omit<T, 'approvalId'> => {
    const { approvalId, ...rest } = line;
    void approvalId;
    return rest;
  };

  /**
   * 주문 줄의 무상 증정을 그 사원이 넣을 수 있는지 확인한다 (SERVICE_LINE 권한, 또는 줄마다 금액 이내의 승인 건).
   * 돌려주는 승인 건들은 주문 저장이 성공한 뒤에 써 버린다.
   */
  const authorizeComplimentaryLines = (staff: StaffUser, lines: z.infer<typeof DraftLineSchema>[]): ApprovalUse[] => {
    const uses: ApprovalUse[] = [];
    const claimed = new Set<string>();
    for (const line of lines) {
      if (!line.isComplimentary) continue;
      const use = staffAuth.authorize(staff, 'COMPLIMENTARY', line.approvalId, claimed);
      if (!use) continue;
      const unitPrice =
        opts.openedDb.db.select({ price: products.price }).from(products).where(eq(products.productId, line.productId)).get()?.price ?? 0;
      use.assertWithin((unitPrice + (line.optionExtraPrice ?? 0)) * line.qty);
      claimed.add(line.approvalId!);
      uses.push(use);
    }
    return uses;
  };

  const wsClients = new Set<{ send(data: string): void; readyState: number }>();
  const broadcast = (event: { type: string; payload?: unknown }) => {
    const msg = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.readyState === 1) {
        client.send(msg);
      }
    }
  };

  // 메인 서버 고유 지문(hubUid): 공유기·IP·랜카드가 바뀌어도 우리 매장 메인 서버임을 증명하도록 DB에 1회 생성 후 영구 보존
  const ensurePersistentHubUid = (): string => {
    const cur = domain.getSettings();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(cur.paymentConfigJson || '{}') as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    if (typeof parsed.hubUid === 'string' && parsed.hubUid.startsWith('HUB-')) {
      return parsed.hubUid;
    }
    const generated = `HUB-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
    parsed.hubUid = generated;
    opts.openedDb.db
      .update(storeSettings)
      .set({ paymentConfigJson: JSON.stringify(parsed) })
      .where(eq(storeSettings.id, 'MAIN'))
      .run();
    return generated;
  };

  const persistentHubUid = ensurePersistentHubUid();

  // 관리자 웹 [복원]: 계산대 프로그램이 켜질 때 바꾼 결과(바꿈 · 바꾸지 않음)를 감사 기록으로 남긴다 (@poscraft-lite/db applyPendingRestore)
  if (opts.openedDb.dbPath !== ':memory:') {
    const restored = consumeRestoreResult(opts.openedDb.dbPath);
    if (restored) {
      const lang = domain.dataLang();
      const vars = {
        file: restored.sourceFile ?? '-',
        actor: restored.requestedBy ?? '-',
        receipts: String(restored.lost?.receipts ?? 0),
        refunds: String(restored.lost?.refunds ?? 0),
      };
      domain.recordAudit({
        category: 'SETTINGS',
        actionCode: restored.applied ? 'RESTORE' : 'RESTORE_SKIPPED',
        source: 'SYSTEM',
        targetId: restored.sourceFile,
        summary: serverText(
          restored.applied ? 'audit.restoreApplied' : restored.reason === 'STALE' ? 'audit.restoreSkippedStale' : 'audit.restoreSkippedDamaged',
          lang,
          vars,
        ),
        after: restored,
      });
    }
  }

  // 백업 폴더: 비어 있거나 상대 경로(기본값 './backup' 포함)면 실행 위치(cwd)가 아니라 DB 파일 옆을 기준으로 한다.
  // 설치본의 cwd 는 쓰기 권한이 없는 설치 폴더일 수 있고, 개발 중에는 저장소 루트에 backup/ 이 생겼다.
  const resolveBackupDir = (): string | null => {
    if (opts.openedDb.dbPath === ':memory:') return null;
    const dbDir = path.dirname(path.resolve(opts.openedDb.dbPath));
    return path.resolve(dbDir, domain.getSettings().backupDir || 'backup');
  };

  // 2-PC 분리 동기화 (메인 계산대 ↔ 관리자+DB) — docs/03-two-pc-sync.md. 1-PC 올인원에서는 아무 일도 하지 않는다
  const twoPcSync = registerTwoPcSync(app, {
    openedDb: opts.openedDb,
    domain,
    role: opts.installRole ?? 'ALL_IN_ONE',
    authenticatePin: (empNo, pin) => adminAuth.authenticatePin(empNo, pin),
    loadEmployee: (employeeId) => adminAuth.loadEmployee(employeeId),
    resolveActor: (req) => staffAuth.resolveStaff(req),
    isMainPcRequest,
    hubUid: () => persistentHubUid,
    onAdminChangesApplied: () => {
      // 관리자 PC 의 설정·메뉴·사원·테이블 변경을 받았다 — 설정 버전을 올려 계산대·태블릿·KDS 가 새로 읽게 한다
      opts.openedDb.sqlite
        .prepare("UPDATE store_settings SET config_version = config_version + 1, updated_at = ? WHERE id = 'MAIN'")
        .run(new Date().toISOString());
      const s = domain.getSettings();
      broadcast({
        type: 'store.settings_updated',
        payload: { configVersion: s.configVersion, settings: { ...s, paymentConfigJson: redactPaymentConfigJson(s.paymentConfigJson) } },
      });
      broadcast({ type: 'catalog.updated', payload: { kind: 'sync' } });
    },
    onMainChangesApplied: (tables) => broadcast({ type: 'sync.applied', payload: { tables } }),
    mediaDir: () => userMediaDir,
    backupDir: resolveBackupDir,
    ...(opts.syncTestHooks ?? {}),
  });

  const resolveCustomConfiguredIp = (rawPaymentJson: string): string | null => {
    try {
      const parsed = JSON.parse(rawPaymentJson || '{}') as { customNet?: unknown };
      const customNet = CustomNetworkConfigSchema.parse(parsed.customNet ?? {});
      if (customNet.ipAddress && isValidIpv4(customNet.ipAddress)) {
        return customNet.ipAddress.trim();
      }
    } catch {
      // ignore
    }
    return null;
  };

  /** forIp: 받는 쪽 대역에 있는 이 PC 의 주소 (대역마다 보내는 신호 · 찾기 요청 답장) — 없으면 대표 주소 */
  const buildBeacon = (actualPort: number, forIp?: string | null): DiscoveryBeacon => {
    const s = domain.getSettings();
    const lanIps = detectLanIpv4List();
    const customIp = resolveCustomConfiguredIp(s.paymentConfigJson);
    // 실제 어댑터의 대역이 이전에 저장된 customIp 대역과 달라졌다면(공유기 교체 등) 현재 살아있는 실제 어댑터 IP를 우선 광고
    const liveIp = lanIps[0] ?? null;
    const useLiveOverStaleCustom =
      Boolean(liveIp && customIp && extractSubnetPrefix3(liveIp) !== extractSubnetPrefix3(customIp));
    const advertisedIp = forIp ?? (useLiveOverStaleCustom ? liveIp : customIp ?? liveIp) ?? '127.0.0.1';
    const mdnsHostname = buildStoreMdnsHostname(s.storeCode);

    return {
      magic: LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC,
      hubUid: persistentHubUid,
      macAddresses: detectAllHardwareMacs(),
      mdnsHostname,
      storeCode: s.storeCode,
      storeName: s.storeName,
      country: s.country,
      mainPosUrl: opts.advertisedMainUrl ?? `http://${advertisedIp}:${actualPort}`,
      adminUrl: opts.advertisedAdminUrl ?? null,
      version: opts.version ?? HUB_PACKAGE_VERSION,
      kdsRolesAvailable: [...KDS_ROLES],
      timestamp: new Date().toISOString(),
    };
  };

  // 공유기(네트워크) 교체 감지: 매장 대역이 지난번과 하나도 겹치지 않으면 "바뀜"으로 기록하고 24시간 알린다.
  // 고정 IP 를 쓰지 않는 기본 설치는 허브가 새 주소로 그대로 뜨고 태블릿이 찾아오므로, 사람이 할 일은 순서 안내뿐이다.
  const networkStatePath = opts.openedDb.dbPath !== ':memory:' ? path.join(path.dirname(path.resolve(opts.openedDb.dbPath)), 'network-state.json') : null;
  let networkState: { subnets: string[]; change: { from: string[]; to: string[]; detectedAt: string } | null } = { subnets: [], change: null };
  if (networkStatePath) {
    try {
      const raw = JSON.parse(readFileSync(networkStatePath, 'utf8')) as Partial<typeof networkState>;
      networkState = { subnets: Array.isArray(raw.subnets) ? raw.subnets.map(String) : [], change: raw.change ?? null };
    } catch {
      // 처음 켜는 PC
    }
  }
  const checkNetworkChange = () => {
    const current = [...new Set(detectStoreLanAdapters().map((a) => extractSubnetPrefix3(a.ipAddress)).filter((v): v is string => Boolean(v)))];
    if (current.length === 0) return; // 공유기에 아직 안 붙었다 — 판단하지 않는다
    const prev = networkState.subnets;
    const changed = prev.length > 0 && !prev.some((p) => current.includes(p));
    const same = prev.length === current.length && prev.every((p) => current.includes(p));
    if (same && !changed) return;
    networkState = {
      subnets: current,
      change: changed ? { from: prev, to: current, detectedAt: new Date().toISOString() } : networkState.change,
    };
    if (networkStatePath) {
      try {
        writeFileSync(networkStatePath, JSON.stringify(networkState, null, 2));
      } catch {
        // 기록 실패해도 동작에는 영향 없음
      }
    }
  };
  checkNetworkChange();
  const networkWatchTimer = setInterval(checkNetworkChange, 30_000);
  networkWatchTimer.unref?.();
  /** 화면(계산대 · 관리자 웹)에 보일 공유기 교체 알림 — 감지 뒤 24시간만. 관리자+DB PC 에는 띄우지 않는다(태블릿을 붙이는 PC 가 아니고, 노트북이면 오갈 때마다 바뀐다) */
  const networkChangeNotice = (port: number): NetworkChangeNotice | null => {
    if (opts.installRole === 'ADMIN_DB_ONLY') return null;
    const c = networkState.change;
    if (!c || Date.now() - Date.parse(c.detectedAt) > NETWORK_CHANGE_NOTICE_MS) return null;
    return {
      ...c,
      hubUrls: detectStoreLanAdapters().map((a) => `http://${a.ipAddress}:${port}`),
      installCountry: opts.installCountry ?? domain.getSettings().country,
    };
  };

  // ============================================================================
  // 0. 미디어 서빙 (K-Tteok Semarang 270장 상품 사진 + 사용자 업로드 배너/상품 이미지)
  // ============================================================================

  app.get('/media/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    const safeName = path.basename(filename);
    if (!safeName || safeName !== filename) {
      return reply.code(400).send({ code: 'INVALID_FILE', message: reqText(req, 'hub.invalidFilePath') });
    }
    const userFile = path.join(userMediaDir, safeName);
    const builtinFile = path.join(opts.builtinMediaDir ?? BUILTIN_KTTEOK_PHOTOS_DIR, safeName);
    // 2-PC 관리자 PC: 메인에서 올린 사진은 이 PC 에 없다 — 메인에서 받아 와 둔다
    const target = existsSync(userFile)
      ? userFile
      : existsSync(builtinFile)
        ? builtinFile
        : await twoPcSync.fetchMissingMedia(safeName);
    if (!target) {
      return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.imageNotFound') });
    }
    const info = await stat(target);
    const etag = `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
    reply.header('etag', etag);
    reply.header('cache-control', 'public, max-age=86400');
    if (req.headers['if-none-match'] === etag) {
      return reply.code(304).send();
    }
    const ext = path.extname(safeName).toLowerCase();
    const mime = MEDIA_MIME[ext] ?? 'application/octet-stream';
    if (mime.startsWith('video/')) {
      reply.header('accept-ranges', 'bytes').type(mime);
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '').trim());
      let start = 0;
      let end = info.size - 1;
      if (range && (range[1] || range[2])) {
        if (range[1]) {
          start = Number(range[1]);
          if (range[2]) end = Math.min(end, Number(range[2]));
        } else {
          start = Math.max(0, info.size - Number(range[2]));
        }
        if (start > end || start >= info.size) {
          return reply.code(416).header('content-range', `bytes */${info.size}`).send();
        }
        reply.code(206).header('content-range', `bytes ${start}-${end}/${info.size}`);
      }
      reply.header('content-length', end - start + 1);
      const handle = await open(target, 'r');
      return reply.send(handle.createReadStream({ start, end }));
    }
    const buf = await readFile(target);
    return reply.type(mime).send(buf);
  });

  app.post('/api/media/upload', async (req) => {
    const body = z
      .object({
        filename: z.string().min(1).max(120),
        dataBase64: z.string().min(8),
      })
      .parse(req.body);
    mkdirSync(userMediaDir, { recursive: true });
    const ext = path.extname(body.filename).toLowerCase();
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext) ? ext : '.jpg';
    const outName = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${safeExt}`;
    const cleanB64 = body.dataBase64.replace(/^data:[^;]+;base64,/, '');
    writeFileSync(path.join(userMediaDir, outName), Buffer.from(cleanB64, 'base64'));
    // 2-PC 관리자 PC 면 메인으로도 보낸다 (메인 · 태블릿 · 고객화면에 보이게)
    twoPcSync.onMediaSaved(outName);
    return { url: `/media/${outName}`, filename: outName };
  });

  // 광고 동영상 — 파일 그대로(content-type: video/mp4 · video/webm) 받는다. 사진처럼 줄이지 않으므로 크기만 막는다
  app.addContentTypeParser(Object.keys(AD_VIDEO_MIME), { parseAs: 'buffer', bodyLimit: AD_VIDEO_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );
  app.post('/api/media/upload-video', { bodyLimit: AD_VIDEO_MAX_BYTES }, async (req, reply) => {
    const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const ext = AD_VIDEO_MIME[mime];
    if (!ext || !Buffer.isBuffer(req.body) || req.body.length < 16) {
      return reply.code(400).send({ code: 'VIDEO_ONLY', message: reqText(req, 'hub.videoOnly') });
    }
    mkdirSync(userMediaDir, { recursive: true });
    const outName = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`;
    writeFileSync(path.join(userMediaDir, outName), req.body);
    twoPcSync.onMediaSaved(outName);
    return { url: `/media/${outName}`, filename: outName, bytes: req.body.length };
  });

  // ============================================================================
  // 0-A. 올인원 정적 웹 앱 서빙 (/pos · /admin · /kds · /table-order · /owner) + APK 다운로드 (/downloads/*)
  //      메인 허브 하나만 켜도 같은 공유기의 모든 기기가 별도 웹 서버 없이 접속한다.
  // ============================================================================

  const userDownloadsDir = path.resolve(
    opts.downloadsDir ??
      (opts.openedDb.dbPath !== ':memory:'
        ? path.join(path.dirname(path.resolve(opts.openedDb.dbPath)), 'downloads')
        : path.resolve(__dirname, '../../../TEMP/inmem-downloads')),
  );

  for (const mount of HUB_WEB_APP_MOUNTS) {
    const distDir = path.resolve(opts.webAppDirs?.[mount] ?? DEFAULT_WEB_APP_DIRS[mount]);
    const indexFile = path.join(distDir, 'index.html');

    const serveWebApp = async (req: FastifyRequest, reply: FastifyReply) => {
      const rel = (req.params as { '*'?: string })['*'] ?? '';
      // Windows 는 드라이브 문자(D:x) · 대체 데이터 스트림(x::$DATA) · 역슬래시 · 끝의 슬래시/점/공백 표기를
      // 같은 파일로 풀어 주므로, 이런 모호한 표기는 받지 않는다.
      if (/[:\\]/.test(rel) || /[/. ]$/.test(rel)) {
        return reply.code(400).send({ code: 'INVALID_FILE', message: reqText(req, 'hub.invalidFilePath') });
      }
      const resolved = path.resolve(distDir, rel);
      if (resolved !== distDir && !resolved.startsWith(distDir + path.sep)) {
        return reply.code(400).send({ code: 'INVALID_FILE', message: reqText(req, 'hub.invalidFilePath') });
      }
      // 요청 문자열이 아니라 "실제로 가리키는 파일" 기준으로 index/assets 를 판정한다 (INDEX.HTML, assets/../index.html 등)
      const relNorm = path.relative(distDir, resolved).split(path.sep).join('/').toLowerCase();
      const isIndexRequest = relNorm === '' || relNorm === 'index.html';
      const target = isIndexRequest ? indexFile : resolved;

      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) {
        return isIndexRequest
          ? reply.code(404).send({
              code: 'APP_NOT_BUILT',
              message: reqText(req, 'hub.appNotBuilt', { mount }),
            })
          : reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.fileNotFound') });
      }

      if (isIndexRequest) {
        // 웹 앱은 ?hub= 로 허브 주소를 받는다. 없으면 "지금 접속에 성공한 주소"와 서버 지문(hubUid/MAC/mDNS)을
        // 붙여 되돌려 보내, 태블릿·스마트폰이 주소 입력 없이 연결되고 공유기 교체 후에도 자동 추적하게 한다.
        // 다른 주소를 가리키는 hub 값(옛 IP 북마크, 다른 PC 에서 복사한 localhost 주소 등)도 같은 방식으로 교정한다.
        const queryStart = req.url.indexOf('?');
        const query = new URLSearchParams(queryStart >= 0 ? req.url.slice(queryStart + 1) : '');
        const addr = app.server.address();
        const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
        const beacon = buildBeacon(port);
        const hostHeader = req.headers.host ?? '';
        // 외부 접속(게이트웨이) 경유 요청은 공개 주소가 https 이다
        const scheme = req.headers[GATEWAY_MARKER_HEADER] === gatewaySecret ? 'https' : 'http';
        const thisHubUrl = SAFE_HOST_HEADER_PATTERN.test(hostHeader) ? `${scheme}://${hostHeader}` : beacon.mainPosUrl;
        const pointsToThisHub = (query.get('hub') ?? '').replace(/\/+$/, '') === thisHubUrl;
        if (!pointsToThisHub || !req.url.startsWith(`/${mount}/`)) {
          if (!pointsToThisHub) {
            query.set('hub', thisHubUrl);
            query.set('hubUid', beacon.hubUid);
            if (beacon.macAddresses.length > 0) query.set('mac', beacon.macAddresses.join(','));
            query.set('mdns', beacon.mdnsHostname);
          }
          return reply.redirect(`/${mount}/?${query.toString()}`);
        }
      }

      const etag = `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
      const notModified = req.headers['if-none-match'] === etag;
      let body: Buffer | null = null;
      if (!notModified) {
        try {
          body = await readFile(target);
        } catch {
          // stat 과 읽기 사이에 파일이 사라지거나 잠긴 경우(재빌드 중 등) — 내부 경로를 노출하지 않는다
          return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.fileNotFound') });
        }
      }
      reply.header('etag', etag);
      // index.html 은 재빌드 즉시 반영, Vite 해시 파일(assets/*)은 영구 캐시
      reply.header(
        'cache-control',
        isIndexRequest
          ? 'no-cache'
          : relNorm.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600',
      );
      if (notModified) {
        return reply.code(304).send();
      }
      const ext = path.extname(target).toLowerCase();
      return reply.type(WEB_APP_MIME[ext] ?? 'application/octet-stream').send(body);
    };

    app.get(`/${mount}`, serveWebApp);
    app.get(`/${mount}/*`, serveWebApp);
  }

  // 앱 업데이트: 이 계산대가 가진 태블릿 · 휴대폰 앱의 최신 버전 (tools/build-android.mjs 가 만든 apk-versions.json, 설치본 resources/downloads)
  // 기기는 자기 버전과 비교해 새것이면 /downloads/<파일> 을 받아 SHA-256 을 확인하고 설치한다. 파일이 바뀌어 크기가 다르면 알리지 않는다.
  app.get('/api/apk/latest', async () => {
    const file = path.join(userDownloadsDir, 'apk-versions.json');
    let versions: Record<string, { packageName: string; versionCode: number; versionName: string; sha256: string; size: number }> = {};
    try {
      versions = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as typeof versions) : {};
    } catch {
      versions = {};
    }
    const apps = [];
    for (const [apkFile, v] of Object.entries(versions)) {
      if (!APK_FILENAME_PATTERN.test(apkFile)) continue;
      const info = await stat(path.join(userDownloadsDir, apkFile)).catch(() => null);
      if (!info?.isFile() || info.size !== v.size) continue;
      apps.push({ file: apkFile, url: `/downloads/${encodeURIComponent(apkFile)}`, packageName: v.packageName, versionCode: v.versionCode, versionName: v.versionName, sha256: v.sha256, size: v.size });
    }
    return { apps };
  });

  app.get('/downloads/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    if (path.basename(filename) !== filename || !APK_FILENAME_PATTERN.test(filename)) {
      return reply.code(400).send({ code: 'INVALID_FILE', message: reqText(req, 'hub.apkOnly') });
    }
    const target = path.join(userDownloadsDir, filename);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.installerNotFound') });
    }
    // HEAD 는 파일을 열지 않고 헤더만 보낸다 (빈 스트림이어야 Fastify 가 content-length 를 0 으로 덮지 않는다)
    const handle = req.method === 'HEAD' ? null : await open(target, 'r').catch(() => undefined);
    if (handle === undefined) {
      // 복사 중이라 잠겼거나 그 사이 지워진 경우 — 내부 경로를 노출하지 않는다
      return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.installerNotFound') });
    }
    reply
      .header('content-length', info.size)
      .header('content-disposition', `attachment; filename="${filename}"`)
      .type('application/vnd.android.package-archive');
    return reply.send(handle ? handle.createReadStream() : Readable.from([]));
  });

  // ============================================================================
  // 0-B. 헬스체크 · 무설정 자동 찾기 · 로컬 APK QR 설치 안내 · 부트스트랩
  // ============================================================================

  app.get('/api/health', async () => ({
    status: 'ok',
    product: 'POSCraft Lite',
    version: opts.version ?? HUB_PACKAGE_VERSION,
  }));

  app.get('/api/discover', async () => {
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
    return buildBeacon(port);
  });

  app.get('/api/network-info', async (req) => {
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
    const s = domain.getSettings();
    const adapters = detectLanAdapters();
    const macAddresses = detectAllHardwareMacs();
    const lanIps = adapters.map((a) => a.ipAddress);
    const primary = adapters[0];
    const currentIp = primary?.ipAddress ?? '192.168.0.10';
    const customIp = resolveCustomConfiguredIp(s.paymentConfigJson);
    const mdnsHostname = buildStoreMdnsHostname(s.storeCode);

    // 공유기/통신사 교체로 현재 어댑터 대역과 이전 설정 고정 IP 대역이 달라졌는지 자동 감지
    const subnetChangedWarning =
      customIp && primary?.ipAddress && extractSubnetPrefix3(customIp) !== extractSubnetPrefix3(primary.ipAddress)
        ? reqText(req, 'hub.subnetChanged', { customIp, currentIp: primary.ipAddress })
        : null;

    const mainSuggest = suggestStaticIp(currentIp, 'MAIN_POS_ONLY', { preserveCurrentHost: true });
    const adminSuggest = suggestStaticIp(currentIp, 'ADMIN_DB_ONLY');
    const activeHost = subnetChangedWarning ? currentIp : (customIp ?? currentIp);
    const pairParams = new URLSearchParams({
      hub: `http://${activeHost}:${port}`,
      hubUid: persistentHubUid,
      mac: macAddresses.join(','),
      mdns: mdnsHostname,
    });

    return {
      port,
      hubUid: persistentHubUid,
      networkChange: networkChangeNotice(port),
      macAddresses,
      mdnsHostname,
      lanIps,
      adapters,
      currentIp,
      subnetMask: primary?.subnetMask ?? '255.255.255.0',
      prefixLength: primary?.prefixLength ?? 24,
      suggestedGateway: primary?.suggestedGateway ?? mainSuggest.suggestedGateway,
      dnsServers: ['8.8.8.8', '1.1.1.1'],
      suggestedMainPosIp: mainSuggest.suggestedIp,
      suggestedAdminDbIp: adminSuggest.suggestedIp,
      subnetChangedWarning,
      installPageUrl: `http://${activeHost}:${port}/install?${pairParams.toString()}`,
    };
  });

  app.get('/install', async (req, reply) => {
    const lang = req.uiLang;
    const t = (key: Parameters<typeof serverText>[0], vars?: Parameters<typeof serverText>[2]) => serverText(key, lang, vars);
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
    const beacon = buildBeacon(port);
    // APK 는 이 허브의 /downloads 에서 바로 받는다 (인터넷 · 스토어 불필요). 설치한 앱은 처음 열 때 이 매장 허브를 자동으로 찾는다
    const apkLink = (file: string) =>
      existsSync(path.join(userDownloadsDir, file))
        ? `<a class="btn" href="/downloads/${encodeURIComponent(file)}" download>${escapeHtml(t('install.apkButton', { file }))}</a><p>${escapeHtml(t('install.apkAfter'))}</p>`
        : `<p class="meta">${escapeHtml(t('install.apkMissing', { file }))}</p>`;

    const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(t('install.title'))}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 24px; }
    .card { max-width: 520px; margin: 0 auto 16px; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 20px; }
    .badge { display: inline-block; background: #10b981; color: #022c22; font-weight: 800; font-size: 12px; padding: 4px 10px; border-radius: 999px; }
    h1 { font-size: 19px; margin: 12px 0 6px; }
    p { font-size: 13px; color: #cbd5e1; line-height: 1.55; margin: 6px 0; }
    .meta { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 10px 12px; font-family: monospace; font-size: 12px; color: #6ee7b7; margin-top: 10px; line-height: 1.6; }
    .btn { display: block; text-align: center; background: #10b981; color: #022c22; font-weight: 800; text-decoration: none; padding: 12px; border-radius: 12px; margin-top: 12px; font-size: 13px; }
    .btn-sub { display: block; text-align: center; background: #334155; color: #f8fafc; font-weight: 700; text-decoration: none; padding: 10px; border-radius: 10px; margin-top: 8px; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">POSCraft Lite Local Auto-Pairing</span>
    <h1>${t('install.heading', { store: escapeHtml(beacon.storeName) })}</h1>
    <p>${t('install.intro')}</p>
    <div class="meta">
      Fixed Hub : ${beacon.mainPosUrl}<br/>
      mDNS Host : http://${beacon.mdnsHostname}:${port}<br/>
      Server UID: ${beacon.hubUid}<br/>
      Server MAC: ${beacon.macAddresses.join(', ') || t('install.detecting')}
    </div>
  </div>
  <div class="card">
    <h1>${t('install.kds.title')}</h1>
    <p>${t('install.kds.body')}</p>
    ${apkLink('POSCraft-Lite-KDS.apk')}
  </div>
  <div class="card">
    <h1>${t('install.to.title')}</h1>
    <p>${t('install.to.body')}</p>
    ${apkLink('POSCraft-Lite-TableOrder.apk')}
  </div>
  <div class="card">
    <h1>${t('install.owner.title')}</h1>
    <p>${t('install.owner.body')}</p>
    ${apkLink('POSCraft-Lite-Owner.apk')}
  </div>
  <p style="text-align:center;font-size:11px;color:#64748b;margin-top:18px">${escapeHtml(CREDIT_LINE)}</p>
</body>
</html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/api/store/bootstrap', async (req) => {
    const s = domain.getSettings();
    const profile = getCountryProfile(s.country);
    // 사원(이메일 포함)·역할·기기 목록은 관리자 웹만 쓴다 — 로그인한 관리자 웹에만 주고, 그 밖에는 빈 목록을 준다
    const forAdminWeb = adminAuth.resolveAdminUser(req) !== null;
    const bootAddr = app.server.address();
    const bootPort = typeof bootAddr === 'object' && bootAddr ? bootAddr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
    return {
      /** 공유기(네트워크)가 바뀐 지 24시간 안이면 계산대 · 관리자 웹이 순서 안내를 띄운다 */
      networkChange: networkChangeNotice(bootPort),
      // 결제 연동 비밀 값은 관리자 웹에만 준다 — 매장 Wi-Fi 를 손님에게도 열어 두는 경우가 많다
      settings: forAdminWeb ? s : { ...s, paymentConfigJson: redactPaymentConfigJson(s.paymentConfigJson) },
      langOrder: getLanguageOrderForCountry(s.country),
      taxPresets: profile.taxPresets,
      activeTaxPreset: domain.getActiveTaxPreset(),
      membershipPolicy: domain.getMembershipPolicy(),
      adsConfig: domain.getAdsConfig(),
      kdsRoles: [...KDS_ROLES],
      currentDay: domain.getCurrentBusinessDay(),
      categories: opts.openedDb.db
        .select()
        .from(categories)
        .where(eq(categories.activeYn, true))
        .orderBy(asc(categories.sortOrder))
        .all(),
      optionGroups: opts.openedDb.db
        .select()
        .from(optionGroups)
        .where(eq(optionGroups.activeYn, true))
        .all(),
      products: opts.openedDb.db
        .select()
        .from(products)
        .where(eq(products.activeYn, true))
        .orderBy(asc(products.sortOrder))
        .all(),
      tables: opts.openedDb.db
        .select()
        .from(diningTables)
        .where(eq(diningTables.activeYn, true))
        .orderBy(asc(diningTables.tableNo))
        .all(),
      stations: opts.openedDb.db.select().from(kitchenStations).orderBy(asc(kitchenStations.sortOrder)).all(),
      printers: domain.listPrinters(),
      printTemplates: domain.listPrintTemplates(),
      roles: forAdminWeb ? domain.listRoles() : [],
      // 연결 기기는 어느 화면이든 같은 목록 (24시간 넘은 옛 기록 정리 · 같은 태블릿 한 줄)
      devices: forAdminWeb ? domain.listLiveDevices() : [],
      lastBackup: forAdminWeb ? lastBackup : null,
      employees: forAdminWeb ? domain.listEmployees(true) : [],
      openTickets: domain.listOpenTableTickets(),
      kdsTickets: domain.listActiveKdsTickets(),
    };
  });

  app.patch('/api/store/settings', async (req) => {
    const patch = SettingsPatchSchema.parse(req.body);
    const cur = domain.getSettings();
    const nextVersion = cur.configVersion + 1;
    const nowIso = new Date().toISOString();

    const nextCountry = patch.country ? patch.country.trim().toUpperCase() : cur.country;
    const profile = getCountryProfile(nextCountry);
    const countryChanged = nextCountry !== cur.country;
    const resolvedTaxPresetId =
      patch.taxPresetId ??
      (countryChanged
        ? profile.code === 'ID'
          ? 'ID_SMG_PBJT10_SC5_EXCL'
          : profile.defaultTaxPresetId
        : cur.taxPresetId);

    const normalizedRemoteUrl = patch.remoteViewerUrl === '' ? null : patch.remoteViewerUrl;
    // 관리자 웹은 결제 설정을 화면 값으로 통째로 보낸다 — 이 허브의 식별값(hubUid)은 화면에 없으므로 지금 값을 이어 붙인다
    // (빠지면 다시 켤 때 새 식별값이 생겨 태블릿 · KDS 가 기억한 매장 지문과 어긋난다)
    const nextPaymentConfigJson = (() => {
      if (patch.paymentConfigJson === undefined) return undefined;
      try {
        const next = JSON.parse(patch.paymentConfigJson || '{}') as Record<string, unknown>;
        const prev = JSON.parse(cur.paymentConfigJson || '{}') as Record<string, unknown>;
        if (next && typeof next === 'object' && !Array.isArray(next) && next.hubUid === undefined && typeof prev.hubUid === 'string') {
          return JSON.stringify({ ...next, hubUid: prev.hubUid });
        }
      } catch {
        // 형식이 깨진 값은 받은 그대로 둔다
      }
      return patch.paymentConfigJson;
    })();

    opts.openedDb.db
      .update(storeSettings)
      .set({
        ...(patch.storeName !== undefined ? { storeName: patch.storeName } : {}),
        ...(patch.bizNo !== undefined ? { bizNo: patch.bizNo } : {}),
        ...(patch.address !== undefined ? { address: patch.address } : {}),
        ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
        ...(patch.country !== undefined
          ? {
              country: profile.code,
              currency: profile.currency,
              timezone: profile.defaultTimezone,
            }
          : {}),
        // 바뀔 때만 쓴다 (2-PC 메인에서 PC 별 값인 백업 폴더만 바꿀 때 막히지 않게)
        ...(patch.taxPresetId !== undefined || countryChanged ? { taxPresetId: resolvedTaxPresetId } : {}),
        ...(patch.operationMode !== undefined ? { operationMode: patch.operationMode } : {}),
        ...(patch.memberEnabled !== undefined ? { memberEnabled: patch.memberEnabled } : {}),
        ...(patch.memberPointRateBp !== undefined ? { memberPointRateBp: patch.memberPointRateBp } : {}),
        ...(patch.membershipPolicyJson !== undefined ? { membershipPolicyJson: patch.membershipPolicyJson } : {}),
        ...(patch.cdpEnabled !== undefined ? { cdpEnabled: patch.cdpEnabled } : {}),
        ...(patch.cdpIdleMessage !== undefined ? { cdpIdleMessage: patch.cdpIdleMessage } : {}),
        ...(patch.adsConfigJson !== undefined ? { adsConfigJson: patch.adsConfigJson } : {}),
        ...(patch.tableOrderConfigJson !== undefined ? { tableOrderConfigJson: patch.tableOrderConfigJson } : {}),
        ...(patch.storeHoursJson !== undefined ? { storeHoursJson: patch.storeHoursJson } : {}),
        ...(patch.discountPresetsJson !== undefined ? { discountPresetsJson: patch.discountPresetsJson } : {}),
        ...(patch.customLabelsJson !== undefined ? { customLabelsJson: patch.customLabelsJson } : {}),
        ...(patch.memoPresetsJson !== undefined ? { memoPresetsJson: patch.memoPresetsJson } : {}),
        ...(patch.receiptFooterText !== undefined ? { receiptFooterText: patch.receiptFooterText } : {}),
        ...(patch.paymentTestMode !== undefined ? { paymentTestMode: patch.paymentTestMode } : {}),
        ...(nextPaymentConfigJson !== undefined ? { paymentConfigJson: nextPaymentConfigJson } : {}),
        ...(patch.printerConfigJson !== undefined ? { printerConfigJson: patch.printerConfigJson } : {}),
        ...(patch.backupRetentionDays !== undefined ? { backupRetentionDays: patch.backupRetentionDays } : {}),
        ...(patch.takeoutServiceCharge !== undefined ? { takeoutServiceCharge: patch.takeoutServiceCharge } : {}),
        ...(patch.backupDir !== undefined ? { backupDir: patch.backupDir } : {}),
        ...(patch.remoteViewerEnabled !== undefined ? { remoteViewerEnabled: patch.remoteViewerEnabled } : {}),
        ...(normalizedRemoteUrl !== undefined ? { remoteViewerUrl: normalizedRemoteUrl } : {}),
        ...(patch.remoteViewerApiKey !== undefined ? { remoteViewerApiKey: patch.remoteViewerApiKey } : {}),
        configVersion: nextVersion,
        updatedAt: nowIso,
      })
      .where(eq(storeSettings.id, 'MAIN'))
      .run();

    if (countryChanged) {
      syncKTteokCatalogForCountry(opts.openedDb, profile.code);
    }

    domain.recordAudit({
      category: 'SETTINGS',
      actionCode: 'SETTINGS_PATCH',
      targetId: 'MAIN',
      summary: serverText('audit.settingsPatch', domain.dataLang(), { keys: Object.keys(patch).join(', ') }),
    });

    const updated = domain.getSettings();
    broadcast({
      type: 'store.settings_updated',
      payload: { configVersion: nextVersion, settings: { ...updated, paymentConfigJson: redactPaymentConfigJson(updated.paymentConfigJson) } },
    });
    return updated;
  });

  // 이 PC 의 네트워크 구성(고정 IP 등)만 저장 — PC 마다 따로인 값이라 2-PC 로 연결된 메인 PC 에서도 바꿀 수 있다
  app.put('/api/store/network-config', async (req) => {
    const body = z.object({ customNet: CustomNetworkConfigSchema }).parse(req.body);
    writePerPcPaymentKey(opts.openedDb.sqlite, 'customNet', body.customNet);
    const updated = domain.getSettings();
    broadcast({
      type: 'store.settings_updated',
      payload: { configVersion: updated.configVersion, settings: { ...updated, paymentConfigJson: redactPaymentConfigJson(updated.paymentConfigJson) } },
    });
    return updated;
  });

  // ============================================================================
  // 1. 사원 로그인 · 출퇴근 근태 · 개점 · 시재 입출금 · 마감 정산
  // ============================================================================

  app.post('/api/auth/login', async (req) => {
    const body = LoginSchema.parse(req.body);
    const auth = adminAuth.authenticatePin(body.empNo, body.pin);
    return { ...auth, sessionToken: staffAuth.createSession(auth.employeeId, 'POS') };
  });

  app.get('/api/auth/session', async (req) => ({ ok: true, staff: staffAuth.staffOf(req) }));

  // 계산대 사원이 고른 화면 언어를 사원 계정에 남긴다 (employees.ui_lang — PC 마다 따로 두는 값, 다음 로그인 때 그 언어로 연다)
  app.put('/api/auth/me/lang', async (req) => {
    const body = z.object({ lang: UiLangSchema }).parse(req.body);
    opts.openedDb.sqlite.prepare('UPDATE employees SET ui_lang = ? WHERE employee_id = ?').run(body.lang, staffAuth.staffOf(req).employeeId);
    return { ok: true, uiLang: body.lang };
  });

  app.post('/api/auth/logout', async (req) => {
    staffAuth.dropSession(req);
    return { ok: true };
  });

  app.get('/api/attendance', async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string };
    return domain.listAttendanceLogs(q);
  });

  app.post('/api/attendance/clock', async (req) => {
    const body = z
      .object({
        empNo: z.string().min(1),
        pin: z.string().optional(),
        action: z.enum(['IN', 'OUT']),
        memo: z.string().optional(),
        bypassPin: z.boolean().optional(),
      })
      .parse(req.body);
    // PIN 없이 남의 출퇴근을 기록하는 것은 관리자 웹(사원 메뉴 권한)만 할 수 있다
    if (body.bypassPin) {
      const adminUser = adminAuth.resolveAdminUser(req);
      if (!adminUser) throw new StaffAuthError(401, 'ADMIN_LOGIN_REQUIRED', 'auth.adminLoginRequired');
      if (!canAccessAdminNav(adminUser, 'staff')) {
        throw new StaffAuthError(403, 'FORBIDDEN_POS_PERMISSION', 'hub.attendanceMenuForbidden');
      }
    }
    // PIN 출퇴근도 계산대 로그인과 같은 확인을 거친다 — 실패 잠금 · 기본 PIN 거절 (PIN_CHANGE_REQUIRED)
    if (!body.bypassPin) adminAuth.authenticatePin(body.empNo, body.pin ?? '');
    const res = domain.clockAttendance(body);
    broadcast({ type: 'attendance.updated', payload: res });
    return res;
  });

  app.post('/api/day/open', async (req) => {
    const body = DayOpenSchema.parse(req.body);
    const day = domain.openBusinessDay(body.openCash, staffAuth.staffOf(req).name);
    broadcast({ type: 'day.updated', payload: day });
    return day;
  });

  app.get('/api/day/close-summary', async (req) => {
    const q = req.query as { saleDate?: string };
    return domain.getCloseSummary(q.saleDate);
  });

  // ---------------------------------------------------------------- 마지막 백업 결과 (자동 · 수동 — 실패해도 조용히 넘어가지 않는다)
  interface LastBackupStatus {
    kind: 'AUTO' | 'MANUAL';
    ok: boolean;
    at: string;
    backupFile: string | null;
    error: string | null;
  }
  const backupStatusFile = opts.openedDb.dbPath !== ':memory:' ? path.join(path.dirname(path.resolve(opts.openedDb.dbPath)), 'backup-status.json') : null;
  let lastBackup: LastBackupStatus | null = (() => {
    try {
      return backupStatusFile && existsSync(backupStatusFile) ? (JSON.parse(readFileSync(backupStatusFile, 'utf8')) as LastBackupStatus) : null;
    } catch {
      return null;
    }
  })();
  const recordBackup = (kind: LastBackupStatus['kind'], result: { backupFile: string } | null, error: unknown) => {
    lastBackup = {
      kind,
      ok: result !== null,
      at: new Date().toISOString(),
      backupFile: result?.backupFile ?? null,
      error: result ? null : String((error as Error)?.message ?? error).slice(0, 300),
    };
    try {
      if (backupStatusFile) {
        // 임시 이름에 다 쓴 뒤 바꿔 붙인다 — 쓰는 중에 꺼져도 예전 기록이 깨지지 않는다
        writeFileSync(`${backupStatusFile}.pending`, JSON.stringify(lastBackup, null, 2));
        renameSync(`${backupStatusFile}.pending`, backupStatusFile);
      }
    } catch {
      // 상태 파일을 못 써도 화면 알림은 보낸다
    }
    broadcast({ type: 'backup.status', payload: lastBackup });
  };

  app.post('/api/day/close', async (req) => {
    const body = DayCloseSchema.parse(req.body);
    const closed = domain.closeBusinessDay(body.closeCash, staffAuth.staffOf(req).name);
    broadcast({ type: 'day.updated', payload: closed });
    // 영업 마감 완료 시 설정된 보관 주기(15일/30일)에 맞춰 자동 무중단 백업 및 오래된 파일 정리 실행
    const targetDir = resolveBackupDir();
    if (opts.openedDb.dbPath && targetDir) {
      const s = domain.getSettings();
      const retention = s.backupRetentionDays === 15 ? 15 : 30;
      void runAutoBackupAndPrune(opts.openedDb, targetDir, retention, Date.now(), userMediaDir).then(
        (r) => recordBackup('AUTO', r, null),
        (err) => recordBackup('AUTO', null, err),
      );
    }
    return closed;
  });

  app.get('/api/cash-io', async (req) => {
    const q = req.query as { saleDate?: string };
    return domain.listCashIo(q.saleDate);
  });

  app.post('/api/cash-io', async (req) => {
    const body = CashIoSchema.parse(req.body);
    const row = domain.recordCashIo({ ...body, employeeId: staffAuth.staffOf(req).employeeId });
    broadcast({ type: 'cash_io.recorded', payload: row });
    return row;
  });

  // ============================================================================
  // 2. 주문 · 주방 전송 · 테이블 이동/합석 · 선불 보류 · KDS 4종
  // ============================================================================

  app.get('/api/orders/open', async () => domain.listOpenTableTickets());

  app.get('/api/orders/:ticketId', async (req, reply) => {
    const { ticketId } = req.params as { ticketId: string };
    const found = domain.getTicketDetail(ticketId);
    if (!found) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'db.orderNotFound') });
    return found;
  });

  app.post('/api/orders/submit', async (req) => {
    const body = SubmitOrderSchema.parse(req.body);
    // 테이블오더도 쓰는 라우트라 세션 없이 받되, 무상 증정·줄 할인은 로그인한 사원(권한 또는 승인 건)만 넣을 수 있다
    const staff = staffOrSessionless(req);
    const hasLineDiscount = body.lines.some((l) => (l.lineDiscount ?? 0) > 0);
    let approvalUses: ApprovalUse[] = [];
    if (hasLineDiscount || body.lines.some((l) => l.isComplimentary)) {
      if (!staff) throw sessionlessNotAllowed();
      if (hasLineDiscount) staffAuth.requirePermission(staff, 'DISCOUNT');
      approvalUses = authorizeComplimentaryLines(staff, body.lines);
    }
    // 방금 다른 테이블로 옮긴(합친) 자리의 태블릿에서 새 주문이 열리는가 — 옮기기와 겹친 추가 주문일 수 있다
    const movedAway = body.tableId && !body.holdOnly ? recentTableMoves.get(body.tableId) : undefined;
    const opensNewOrder = movedAway !== undefined && !domain.getOpenTicketByTable(body.tableId!);
    // 계산대 직원이 그 자리에 넣는 새 손님 주문은 알리지 않는다
    const opensAfterMove = opensNewOrder && body.channel === 'TABLE_ORDER' && Date.now() - movedAway!.at <= TABLE_MOVE_NOTICE_MS;
    const res = domain.submitOrderLines({ ...body, lines: body.lines.map(withoutApprovalId) });
    approvalUses.forEach((use) => use.consume());
    broadcast({ type: 'orders.updated', payload: { ticketId: res.ticket.ticketId } });
    // 그 자리에 새 주문이 열렸으면 "방금 옮긴 자리" 기록은 끝 — 뒤이어 앉는 손님마다 알리지 않는다
    if (opensNewOrder && body.tableId) recentTableMoves.delete(body.tableId);
    if (opensAfterMove && movedAway && body.tableId) {
      broadcast({
        type: 'order.after_table_move',
        payload: {
          tableId: body.tableId,
          tableLabel: tableLabelOf(body.tableId),
          movedToTableId: movedAway.toTableId,
          movedToLabel: tableLabelOf(movedAway.toTableId),
          ticketId: res.ticket.ticketId,
          at: new Date().toISOString(),
        },
      });
    }
    // 보류 저장은 주방에 보내지 않는다 (주방 화면 표도 결제할 때 만든다) — 전표는 보류를 결제할 때 나간다
    if (!body.holdOnly) sendKitchenSlips(res.ticket, res.lines, req.uiLang);
    return res;
  });

  app.post('/api/orders/:ticketId/lines/:lineId/void', async (req) => {
    const { ticketId, lineId } = req.params as { ticketId: string; lineId: string };
    const body = z.object({ reason: z.string().optional() }).optional().parse(req.body ?? {});
    staffAuth.requirePermission(staffAuth.staffOf(req), 'LINE_VOID');
    const res = domain.voidOrderLine(ticketId, lineId, body?.reason);
    broadcast({ type: 'orders.updated', payload: { ticketId } });
    return res;
  });

  // 아직 결제하지 않은 품목의 포장 여부 (테이블 주문 안에서 포장해 가는 품목) — 주방 화면에도 바로 보인다
  app.post('/api/orders/:ticketId/lines/:lineId/takeout', async (req) => {
    const { ticketId, lineId } = req.params as { ticketId: string; lineId: string };
    const body = z.object({ takeout: z.boolean() }).parse(req.body);
    const res = domain.setLineTakeout(ticketId, lineId, body.takeout);
    broadcast({ type: 'orders.updated', payload: { ticketId } });
    broadcast({ type: 'kds.updated', payload: { ticketId } });
    return res;
  });

  // 결제창이 받을 금액 (골라서 먼저 결제 · 마지막 결제) — 계산대는 이 금액을 그대로 받는다
  app.post('/api/orders/:ticketId/quote', async (req) => {
    const { ticketId } = req.params as { ticketId: string };
    const body = z
      .object({
        lineIds: z.array(z.string().min(1)).max(200).nullable().optional(),
        serviceType: z.enum(['DINE_IN', 'TAKEOUT']).optional(),
        orderDiscount: z.object({ type: z.enum(['AMOUNT', 'PERCENT']), value: z.number().int().min(0) }).nullable().optional(),
      })
      .parse(req.body ?? {});
    return domain.quoteCheckout(ticketId, body.lineIds ?? null, body.serviceType, body.orderDiscount ?? null);
  });

  app.delete('/api/orders/:ticketId', async (req) => {
    const { ticketId } = req.params as { ticketId: string };
    domain.discardTicket(ticketId);
    broadcast({ type: 'orders.updated', payload: { ticketId } });
    return { ok: true };
  });

  app.post('/api/tables/move-merge', async (req) => {
    const body = MoveMergeSchema.parse(req.body);
    const res = domain.moveOrMergeTable(body.fromTableId, body.toTableId);
    recentTableMoves.set(body.fromTableId, { toTableId: body.toTableId, at: Date.now() });
    recentTableMoves.delete(body.toTableId);
    broadcast({ type: 'orders.updated', payload: res });
    return res;
  });

  app.get('/api/orders/by-table/:tableId', async (req) => {
    const { tableId } = req.params as { tableId: string };
    return domain.getOpenTicketByTable(tableId);
  });

  app.post('/api/table-order/call-staff', async (req) => {
    const body = z
      .object({
        tableId: z.string().min(1),
        tableLabel: z.string().optional(),
        requestKind: z.string().min(1).max(60),
      })
      .parse(req.body);
    const eventPayload = {
      ...body,
      calledAt: new Date().toISOString(),
    };
    broadcast({ type: 'table.staff_called', payload: eventPayload });
    return { ok: true, ...eventPayload };
  });

  app.get('/api/kds/board', async () => domain.getKdsBoard(true));

  /**
   * KDS 전용 초경량 부트스트랩 (기존 121KB 전체 /api/store/bootstrap 대신 주방에 꼭 필요한 ~12KB 필드만 단일 응답으로 제공)
   */
  app.get('/api/kds/bootstrap', async () => {
    const s = domain.getSettings();
    const stRows = opts.openedDb.db
      .select({
        stationCode: kitchenStations.stationCode,
        name: kitchenStations.name,
        cookYn: kitchenStations.cookYn,
        warnMin: kitchenStations.warnMin,
        lateMin: kitchenStations.lateMin,
      })
      .from(kitchenStations)
      .orderBy(asc(kitchenStations.sortOrder))
      .all();
    const prodRows = opts.openedDb.db
      .select({
        productId: products.productId,
        name: products.name,
        nameI18nJson: products.nameI18nJson,
        stationCode: products.stationCode,
        soldOutYn: products.soldOutYn,
      })
      .from(products)
      .where(eq(products.activeYn, true))
      .orderBy(asc(products.sortOrder))
      .all();

    return {
      storeName: s.storeName,
      country: s.country,
      langOrder: getLanguageOrderForCountry(s.country),
      stations: stRows,
      products: prodRows,
      cards: domain.getKdsBoard(true),
    };
  });

  app.post('/api/kds/tickets/:kdsTicketId/transition', async (req) => {
    const { kdsTicketId } = req.params as { kdsTicketId: string };
    const body = z
      .object({
        toState: KdsTicketStateSchema,
        actorRole: KdsRoleSchema,
        /** 화면이 보고 누른 상태 (새 앱만 보낸다) — 지금 상태와 다르면 409 KDS_STATE_CHANGED */
        fromState: KdsTicketStateSchema.optional(),
      })
      .parse(req.body);
    const updated = domain.transitionKdsTicket({
      kdsTicketId,
      toState: body.toState,
      actorRole: body.actorRole,
      fromState: body.fromState,
    });
    broadcast({
      type: 'kds.updated',
      payload: { kdsTicketId, state: updated.state, actorRole: body.actorRole },
    });
    return updated;
  });

  // ---------------------------------------------------------------- 태블릿 관리자 PIN (2026-12-01 사용자 결정)
  // 매장 태블릿(테이블오더 · KDS)의 관리자 화면을 여는 6자리 PIN. 기본 000000, 바꾸면 계산대가 저장하고 모든 태블릿이 받아 기억한다.
  // 태블릿은 로그인이 없으므로 확인용 값(소금 · 해시)을 그냥 받는다 — 같은 공유기 안에서만(외부 접속 허용 목록에 없다).
  app.get('/api/device-admin/pin-info', async () => domain.getDeviceAdminPinInfo());

  // 태블릿 관리자 화면에서 바꾸기: 지금 PIN 을 알아야 한다. 5번 틀린 곳(주소)은 1분 동안 받지 않는다
  const devicePinFails = new Map<string, { fails: number; until: number }>();
  app.post('/api/device-admin/pin', async (req, reply) => {
    const body = z.object({ currentPin: z.string().max(16), newPin: z.string().max(16) }).parse(req.body);
    const now = Date.now();
    const locked = () => reply.code(429).send({ code: 'DEVICE_PIN_LOCKED', message: reqText(req, 'devicePin.locked') });
    if (readPinLock(devicePinFails.get(req.ip), now).state.locked) return locked();
    if (!verifyDeviceAdminPin(body.currentPin, domain.getDeviceAdminPinInfo())) {
      const next = pinLockAfterFailure(devicePinFails.get(req.ip), now);
      devicePinFails.set(req.ip, next.save);
      return next.state.locked ? locked() : reply.code(403).send({ code: 'DEVICE_PIN_WRONG', message: reqText(req, 'devicePin.wrong') });
    }
    if (!isValidDeviceAdminPin(body.newPin)) return reply.code(400).send({ code: 'DEVICE_PIN_INVALID', message: reqText(req, 'devicePin.invalid') });
    devicePinFails.delete(req.ip);
    const info = domain.setDeviceAdminPin(body.newPin, 'Tablet');
    broadcast({ type: 'device.admin_pin_changed' });
    return info;
  });

  // PIN 을 잊었을 때: 매장주가 관리자 웹에서 새로 정한다 (PROTECTED_ROUTES 'settings' + 매장주 세션)
  app.put('/api/device-admin/pin', async (req, reply) => {
    const actor = staffAuth.resolveStaff(req);
    if (!actor?.isAdmin) return reply.code(403).send({ code: 'OWNER_ONLY', message: reqText(req, 'auth.deviceOwnerOnly') });
    const body = z.object({ newPin: z.string().max(16) }).parse(req.body);
    if (!isValidDeviceAdminPin(body.newPin)) return reply.code(400).send({ code: 'DEVICE_PIN_INVALID', message: reqText(req, 'devicePin.invalid') });
    const info = domain.setDeviceAdminPin(body.newPin, actor.name);
    broadcast({ type: 'device.admin_pin_changed' });
    return info;
  });

  // 기기별 키오스크 잠금 원격 제어 (관리자 웹 · 사장님앱 → 하트비트 응답으로 그 기기에 명령)
  const deviceKiosk = registerDeviceKiosk(app, {
    broadcast,
    listDevices: () =>
      domain.listLiveDevices().map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        deviceKind: d.deviceKind,
        ipAddress: d.ipAddress,
        kdsRole: d.kdsRole,
        tableId: d.tableId,
        lastSeenAt: d.lastSeenAt,
        appVersion: d.appVersion,
      })),
    authenticatePin: adminAuth.authenticatePin,
    loadEmployee: (employeeId) => adminAuth.loadEmployee(employeeId),
    actorOf: (req) => staffAuth.resolveStaff(req),
    deleteDevice: (deviceId) => domain.deleteConnectedDevice(deviceId),
  });

  app.post('/api/devices/heartbeat', async (req) => {
    const body = z
      .object({
        deviceId: z.string().min(1).max(80),
        deviceKind: ClientDeviceKindSchema,
        label: z.string().min(1).max(80),
        kdsRole: z.string().nullable().optional(),
        tableId: z.string().nullable().optional(),
        appVersion: z.string().optional(),
        /** 안드로이드 기기 고유값 (같은 태블릿을 다시 깔아도 한 줄로) */
        hardwareId: z.string().trim().max(64).optional(),
        // 태블릿 앱(KDS · 테이블오더)이 알리는 키오스크 잠금 상태와, 받은 명령의 결과
        kiosk: DeviceKioskStatusSchema.optional(),
        kioskAck: KioskAckSchema.optional(),
      })
      .parse(req.body);
    const prev = opts.openedDb.db
      .select()
      .from(connectedDevices)
      .where(eq(connectedDevices.deviceId, body.deviceId))
      .get();
    const devices = domain.registerDeviceHeartbeat({
      deviceId: body.deviceId,
      deviceKind: body.deviceKind,
      label: body.label,
      kdsRole: body.kdsRole,
      tableId: body.tableId,
      appVersion: body.appVersion,
      hardwareId: body.hardwareId,
      ipAddress: req.ip,
    });
    const metaChanged =
      !prev ||
      prev.label !== body.label ||
      (prev.kdsRole ?? null) !== (body.kdsRole ?? null) ||
      (prev.tableId ?? null) !== (body.tableId ?? null) ||
      (prev.ipAddress ?? null) !== req.ip;
    if (metaChanged) {
      broadcast({ type: 'devices.updated', payload: { count: devices.length } });
    }
    const kioskCommand = deviceKiosk.onHeartbeat(body.deviceId, body.kiosk, body.kioskAck);
    return { ok: true, devices, ...(kioskCommand ? { kioskCommand } : {}) };
  });

  // ============================================================================
  // 2-B. 사장님앱 (Owner App: OWN-01 ~ OWN-11) & 60초 원격 승인 큐
  // ============================================================================
  const approvalQueue = new Map<string, OwnerApprovalRequestDto>();

  const refreshExpiredApprovals = () => {
    const now = Date.now();
    for (const item of approvalQueue.values()) {
      if (item.status === 'PENDING' && Date.parse(item.expiresAt) <= now) {
        item.status = 'EXPIRED';
      }
    }
  };

  const loadOwnerPrefsFromSettings = () => {
    const s = domain.getSettings();
    return parseOwnerStorePrefs(s.remoteViewerUrl);
  };

  const saveOwnerPrefsToSettings = (prefs: unknown) => {
    const validated = OwnerStorePrefsSchema.parse(prefs);
    opts.openedDb.db
      .update(storeSettings)
      .set({
        remoteViewerUrl: JSON.stringify(validated),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(storeSettings.id, 'MAIN'))
      .run();
    return validated;
  };

  // 사장님앱 로그인: 관리자 웹과 같은 계정 ID + 비밀번호 (2026-11-29 사용자 결정 — 사장님앱 PIN 로그인은 없앴다)
  app.post('/api/owner/login', async (req) => {
    const body = z.object({ loginId: z.string().trim().min(1).max(64), password: z.string().min(1).max(128) }).parse(req.body);
    const auth = adminAuth.authenticatePassword(body.loginId, body.password);
    if (!isEmployeeAllowedInOwnerApp(auth)) {
      throw new LocalizedError('hub.ownerAppRoleForbidden', undefined, { prefix: 'FORBIDDEN_OWNER_APP' });
    }
    return {
      ok: true,
      owner: auth,
      sessionToken: staffAuth.createSession(auth.employeeId, 'OWNER_APP'),
    };
  });

  const sender = opts.approvalSender ?? process.env.POS_LITE_APPROVAL_SENDER;
  // 발신 주소 규칙은 설치 파일 만들기와 같은 함수 하나 — 맞지 않으면 알림 기능만 끈다
  const pushOrigin = normalizeApprovalSender(sender);
  app.get('/api/owner/bootstrap', async (req) => {
    const lang = req.uiLang;
    refreshExpiredApprovals();
    const s = domain.getSettings();
    const profile = getCountryProfile(s.country);
    const todaySaleDate = domain.getCurrentSaleDate();
    const closeSummary = domain.getCloseSummary(todaySaleDate);
    const prefs = loadOwnerPrefsFromSettings();

    // 어제 매출 (비교용)
    const todayDateObj = new Date(
      Number(todaySaleDate.slice(0, 4)),
      Number(todaySaleDate.slice(4, 6)) - 1,
      Number(todaySaleDate.slice(6, 8)),
    );
    const yestObj = new Date(todayDateObj.getTime() - 86_400_000);
    const yestStr = `${yestObj.getFullYear()}${String(yestObj.getMonth() + 1).padStart(2, '0')}${String(yestObj.getDate()).padStart(2, '0')}`;
    const yestSummary = domain.getCloseSummary(yestStr);

    // 이번 달 누적 매출 및 목표 달성 계산 (OWN-02 3차)
    const monthStart = `${todaySaleDate.slice(0, 6)}01`;
    const monthReport = domain.getSalesReport({ fromDate: monthStart, toDate: todaySaleDate, lang });
    const todayReport = domain.getSalesReport({ fromDate: todaySaleDate, toDate: todaySaleDate, lang });

    const daysInMonth = new Date(todayDateObj.getFullYear(), todayDateObj.getMonth() + 1, 0).getDate();
    const remainingDays = Math.max(1, daysInMonth - todayDateObj.getDate());
    const remainTarget = Math.max(0, prefs.monthlySalesTarget - monthReport.summary.netSales);
    const neededPerDay = Math.ceil(remainTarget / remainingDays);
    const targetProgressPct =
      prefs.monthlySalesTarget > 0
        ? Math.min(999, Math.round((monthReport.summary.netSales / prefs.monthlySalesTarget) * 1000) / 10)
        : 0;

    // 현재 일하고 있는 직원 (오늘 출근 타각 후 퇴근 안 한 사원: OWN-08)
    const allAttToday = opts.openedDb.db
      .select()
      .from(attendanceLogs)
      .where(eq(attendanceLogs.saleDate, todaySaleDate))
      .orderBy(desc(attendanceLogs.clockIn))
      .all();
    const workingNow = allAttToday.filter((a) => !a.clockOut);

    // KDS 주방 지연 및 기기 현황 (OWN-05 · OWN-09)
    const kdsBoard = domain.getKdsBoard(false);
    const activeKds = kdsBoard.filter((k) => k.state !== 'PICKED');
    const nowMs = Date.now();
    const lateKds = activeKds.filter((k) => Math.floor((nowMs - Date.parse(k.createdAt)) / 60_000) >= k.lateMin);
    // 연결 기기: 다른 화면과 같은 목록 + 지금 연결됨(하트비트 1분마다 → 3분 넘게 없으면 끊김)
    const devices = domain.listLiveDevices(nowMs).map((d) => ({ ...d, online: nowMs - Date.parse(d.lastSeenAt) <= DEVICE_ONLINE_MS }));
    const allProds = opts.openedDb.db.select().from(products).where(eq(products.activeYn, true)).orderBy(asc(products.sortOrder)).all();
    const allCats = opts.openedDb.db.select().from(categories).where(eq(categories.activeYn, true)).orderBy(asc(categories.sortOrder)).all();
    const allOpts = opts.openedDb.db.select().from(optionGroups).where(eq(optionGroups.activeYn, true)).all();

    // 이상 징후 알림 엔진 (OWN-03)
    const alerts: {
      id: string;
      code: string;
      severity: 'CRITICAL' | 'WARNING' | 'INFO';
      title: string;
      body: string;
      actionTab: 'TODAY' | 'APPROVALS' | 'SOLDOUT' | 'SALES' | 'STORE';
      createdAt: string;
      /** 내용 표시(화면 언어와 무관) — 사장님앱 배지가 "본 알림"과 "내용이 바뀐 알림"을 가린다 */
      changeKey: string;
      /** 세부 내용: 알림 카드를 누르면 그 자리에서 펼쳐 보인다 */
      refunds?: ReturnType<typeof domain.listRefundDetails>;
      lateTickets?: { kdsTicketId: string; stationName: string; label: string | null; waitedMin: number; items: { name: string; qty: number }[] }[];
    }[] = [];

    const approvalsList = [...approvalQueue.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const pendingApprovals = approvalsList.filter((a) => a.status === 'PENDING');

    if (pendingApprovals.length > 0) {
      alerts.push({
        id: 'ALT-APPROVAL',
        code: 'APPROVAL_PENDING',
        severity: 'CRITICAL',
        title: serverText('alert.approvalPending.title', lang, { count: pendingApprovals.length }),
        body: serverText('alert.approvalPending.body', lang, {
          title: pendingApprovals[0]!.title,
          amount: `${profile.currencySymbol}${pendingApprovals[0]!.amount.toLocaleString()}`,
        }),
        actionTab: 'APPROVALS',
        createdAt: pendingApprovals[0]!.createdAt,
        changeKey: pendingApprovals.map((a) => a.approvalId).join(','),
      });
    }
    if (lateKds.length > 0) {
      alerts.push({
        id: 'ALT-KDS-LATE',
        code: 'KDS_DELAYED',
        severity: 'CRITICAL',
        title: serverText('alert.kdsDelayed.title', lang, { count: lateKds.length }),
        body: serverText('alert.kdsDelayed.body', lang, { station: lateKds[0]!.stationName, min: lateKds[0]!.lateMin }),
        actionTab: 'STORE',
        createdAt: new Date().toISOString(),
        changeKey: lateKds.map((k) => k.kdsTicketId).join(','),
        lateTickets: lateKds.map((k) => ({
          kdsTicketId: k.kdsTicketId,
          stationName: k.stationName,
          // 테이블 주문은 테이블 이름, 테이블 없는 주문은 호출 번호 (둘 다 없으면 비운다)
          label: k.tableLabel ?? (k.callNo != null ? `#${k.callNo}` : null),
          waitedMin: Math.floor((nowMs - Date.parse(k.createdAt)) / 60_000),
          items: k.items.map((it) => ({ name: it.productName, qty: it.qty })),
        })),
      });
    }
    if (s.paymentTestMode !== 'OFF') {
      alerts.push({
        id: 'ALT-TEST-MODE',
        code: 'TEST_MODE_LEFT_ON',
        severity: 'WARNING',
        title: serverText('alert.testMode.title', lang, { mode: s.paymentTestMode }),
        body: serverText('alert.testMode.body', lang),
        actionTab: 'STORE',
        createdAt: s.updatedAt,
        changeKey: s.paymentTestMode,
      });
    }
    if (closeSummary.refundCount > 0) {
      const refunds = domain.listRefundDetails(todaySaleDate);
      alerts.push({
        id: 'ALT-REFUND',
        code: 'REFUND_OCCURRED',
        severity: 'WARNING',
        title: serverText('alert.refund.title', lang, {
          count: closeSummary.refundCount,
          amount: `${profile.currencySymbol}${closeSummary.refundTotal.toLocaleString()}`,
        }),
        body: serverText('alert.refund.body', lang),
        actionTab: 'SALES',
        createdAt: new Date().toISOString(),
        changeKey: refunds.map((r) => r.refundId).join(','),
        refunds,
      });
    }
    const soldOutCount = allProds.filter((p) => p.soldOutYn).length;
    if (soldOutCount > 0) {
      alerts.push({
        id: 'ALT-SOLDOUT',
        code: 'ITEMS_SOLD_OUT',
        severity: 'INFO',
        title: serverText('alert.soldOut.title', lang, { count: soldOutCount }),
        body: serverText('alert.soldOut.body', lang),
        actionTab: 'SOLDOUT',
        createdAt: new Date().toISOString(),
        changeKey: allProds.filter((p) => p.soldOutYn).map((p) => p.productId).join(','),
      });
    }

    const totalOrdersToday = Math.max(1, closeSummary.receiptCount + todayReport.summary.voidCount);
    const cancelRatePct = Math.round((todayReport.summary.voidCount / totalOrdersToday) * 1000) / 10;
    const kdsDelayRatePct = activeKds.length > 0 ? Math.round((lateKds.length / activeKds.length) * 1000) / 10 : 0;

    return {
      storeCode: s.storeCode,
      storeName: s.storeName,
      country: s.country,
      currency: s.currency,
      currencySymbol: profile.currencySymbol,
      langOrder: getLanguageOrderForCountry(s.country),
      paymentTestMode: s.paymentTestMode,
      serverTime: new Date().toISOString(),
      today: {
        ...(pushOrigin ? { approvalPush: true } : {}),
        saleDate: todaySaleDate,
        dayStatus: closeSummary.dayStatus,
        netSales: closeSummary.netSales,
        grossSales: closeSummary.grossSales,
        discountTotal: closeSummary.discountTotal,
        refundCount: closeSummary.refundCount,
        refundTotal: closeSummary.refundTotal,
        receiptCount: closeSummary.receiptCount,
        averageTicket: closeSummary.receiptCount > 0 ? Math.round(closeSummary.netSales / closeSummary.receiptCount) : 0,
        yesterdayNetSales: yestSummary.netSales,
        openTableCount: closeSummary.openTableCount,
        waitingKdsCount: activeKds.length,
        lateKdsCount: lateKds.length,
        expectedDrawerCash: closeSummary.expectedDrawerCash,
        byTender: closeSummary.byTender,
        byHour: todayReport.byHour,
      },
      monthlyGoal: {
        targetAmount: prefs.monthlySalesTarget,
        achievedNetSales: monthReport.summary.netSales,
        progressPct: targetProgressPct,
        remainingDays,
        neededPerDay,
      },
      monthSalesSummary: {
        byProductTop: monthReport.byProduct.slice(0, 12),
        byTender: monthReport.byTender,
        taxReport: monthReport.taxReport,
      },
      status: {
        devices,
        workingNow,
        allAttendanceToday: allAttToday,
        quality: {
          cancelRatePct,
          kdsDelayRatePct,
          refundCount: closeSummary.refundCount,
        },
        prefs,
      },
      alerts,
      approvals: approvalsList.slice(0, 30),
      catalog: {
        categories: allCats,
        products: allProds,
        optionGroups: allOpts,
      },
    };
  });

  app.put('/api/owner/prefs', async (req, reply) => {
    if (req.body && typeof req.body === 'object' && 'approvalPush' in req.body) {
      const input = z.object({ approvalPush: z.string().regex(/^[\w-]{16}\.[\w-]{128,1800}$/).nullable() }).strict().parse(req.body);
      const id = req.headers[GATEWAY_MARKER_HEADER] === gatewaySecret ? req.headers['x-lite-paired-device'] : null;
      if (!pushOrigin || !staffAuth.setApprovalPush(req, input.approvalPush, typeof id === 'string' ? id : null)) {
        return reply.code(403).send({ ok: false });
      }
      return { ok: true };
    }
    const saved = saveOwnerPrefsToSettings(req.body);
    broadcast({ type: 'owner.updated', payload: saved });
    return saved;
  });

  app.post('/api/approvals/request', async (req) => {
    refreshExpiredApprovals();
    const body = z
      .object({
        kind: OwnerApprovalKindSchema,
        title: z.string().min(1).max(120),
        detail: z.string().max(300).default(''),
        amount: z.number().int().nonnegative(),
        tableLabel: z.string().nullable().optional(),
      })
      .parse(req.body);
    // 요청자는 보낸 이름이 아니라 로그인한 사원이다 — 승인 건은 이 사원만 쓸 수 있다
    const requester = staffAuth.staffOf(req);

    const nowMs = Date.now();
    const item: OwnerApprovalRequestDto = {
      approvalId: `APR-${randomUUID().slice(0, 8).toUpperCase()}`,
      kind: body.kind,
      status: 'PENDING',
      title: body.title,
      detail: body.detail,
      amount: body.amount,
      requestedBy: requester.name,
      tableLabel: body.tableLabel ?? null,
      decidedBy: null,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      decidedAt: null,
    };
    approvalQueue.set(item.approvalId, item);
    staffAuth.trackApproval(item.approvalId, requester);
    broadcast({ type: 'approval.requested', payload: item });
    if (pushOrigin) {
      const eventId = randomUUID().replaceAll('-', '');
      staffAuth.notifyApproval(item.kind,
        id => !!opts.openedDb.sqlite.prepare("SELECT 1 FROM external_devices WHERE device_id=? AND EXISTS (SELECT 1 FROM external_access_config WHERE id='MAIN' AND mode='RELAY')").get(id),
        async grant => {
          const res = await fetch(pushOrigin + '/send', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ grant, eventId, expires: Date.parse(item.expiresAt) }),
          });
          return res.status !== 410;
        });
    }
    return item;
  });

  app.get('/api/approvals', async () => {
    refreshExpiredApprovals();
    return [...approvalQueue.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });

  app.get('/api/approvals/:id', async (req, reply) => {
    refreshExpiredApprovals();
    const { id } = req.params as { id: string };
    const found = approvalQueue.get(id);
    if (!found) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.approvalNotFound') });
    return found;
  });

  app.post('/api/approvals/:id/decide', async (req, reply) => {
    refreshExpiredApprovals();
    const { id } = req.params as { id: string };
    const body = z
      .object({
        decision: z.enum(['APPROVED', 'REJECTED']),
        /** 계산대에서 점주·매니저가 직접 넣는 현장 PIN (없으면 로그인 세션의 사원이 결정한다) */
        approver: LoginSchema.optional(),
      })
      .parse(req.body);

    const found = approvalQueue.get(id);
    if (!found) {
      return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.approvalNotFound') });
    }
    // 결정은 그 일을 직접 할 권한이 있는 사람만 한다. 결정자 이름은 보낸 값이 아니라 확인된 사원 이름으로 적는다
    let decidedBy: string;
    let decider: { isAdmin: boolean; posPermissions: string[] };
    if (body.approver) {
      const emp = adminAuth.authenticatePin(body.approver.empNo, body.approver.pin);
      decider = emp;
      decidedBy = serverText('hub.onSitePin', domain.dataLang(), { name: emp.name });
    } else {
      const staff = staffAuth.resolveStaff(req);
      if (!staff) throw new StaffAuthError(401, 'STAFF_LOGIN_REQUIRED', 'auth.staffLoginRequired');
      decider = staff;
      decidedBy = staff.client === 'OWNER_APP' ? serverText('hub.viaOwnerApp', domain.dataLang(), { name: staff.name }) : staff.name;
    }
    if (!staffAuth.hasPermission(decider, APPROVAL_PERMISSION[found.kind])) {
      throw new StaffAuthError(403, 'FORBIDDEN_POS_PERMISSION', 'hub.noDecidePermission', { perm: APPROVAL_PERMISSION[found.kind] });
    }
    if (found.status !== 'PENDING') {
      return reply.code(409).send({
        code: 'ALREADY_DECIDED',
        message: reqText(req, 'hub.alreadyDecided', { status: found.status, by: found.decidedBy ? ` · ${found.decidedBy}` : '' }),
        item: found,
      });
    }

    found.status = body.decision;
    found.decidedBy = decidedBy;
    found.decidedAt = new Date().toISOString();
    domain.recordAudit({
      category: 'POS',
      actionCode: body.decision === 'APPROVED' ? 'OWNER_REMOTE_APPROVE' : 'OWNER_REMOTE_REJECT',
      actorName: decidedBy,
      source: 'WEB',
      targetId: found.approvalId,
      summary: serverText(body.decision === 'APPROVED' ? 'audit.ownerRemoteApprove' : 'audit.ownerRemoteReject', domain.dataLang(), {
        title: found.title,
        amount: found.amount.toLocaleString(),
      }),
    });
    broadcast({ type: 'approval.decided', payload: found });
    return found;
  });

  // ============================================================================
  // 3. 결제 확정 · 영수증 조회 · 전액/부분 반품 · 프린터/결제 단말 하드웨어 브릿지
  // ============================================================================

  /**
   * 영수증의 회원 줄: 가린 이름(없으면 휴대폰 끝 4자리) · 이번 적립 · 지금 잔여 포인트(회원 표의 실제 잔액).
   * 회원을 찾지 못하면 회원 줄을 찍지 않는다 — 모르는 값을 지어내지 않는다.
   */
  const receiptMemberSummary = (memberId: string | null, earnedPoints: number, memberEnabled: boolean) => {
    if (!memberId || !memberEnabled) return null;
    const m = opts.openedDb.sqlite.prepare('SELECT name, phone, points FROM members WHERE member_id = ?').get(memberId) as
      | { name: string | null; phone: string; points: number }
      | undefined;
    if (!m) return null;
    const name = (m.name ?? '').trim();
    const chars = [...name];
    const maskedName =
      chars.length >= 3
        ? chars[0] + '*'.repeat(chars.length - 2) + chars[chars.length - 1]
        : chars.length === 2
          ? chars[0] + '*'
          : `***${m.phone.replace(/\D/g, '').slice(-4)}`;
    return { maskedName, earnedPoints, remainingPoints: m.points };
  };

  /** 자동 출력(주방 전표 · 결제 영수증)이 실패하면 계산대에 알린다 — 조용히 넘어가면 전표가 안 나온 줄 아무도 모른다 */
  const notifyPrintFailure = (kind: 'KITCHEN' | 'RECEIPT', printerName: string, error: string, ref: string) => {
    broadcast({ type: 'print.failed', payload: { kind, printerName, error, ref, at: new Date().toISOString() } });
  };

  /** 같은 주문을 영수증 여러 장으로 나눠 결제했는지 */
  const isSplitReceipt = (ticketId: string, receiptId: string): boolean =>
    (
      opts.openedDb.sqlite
        .prepare("SELECT COUNT(*) AS n FROM order_lines WHERE ticket_id = ? AND status = 'ACTIVE' AND (paid_receipt_id IS NULL OR paid_receipt_id <> ?)")
        .get(ticketId, receiptId) as { n: number }
    ).n > 0 &&
    (opts.openedDb.sqlite.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE ticket_id = ? AND paid_receipt_id IS NOT NULL').get(ticketId) as { n: number }).n > 0;

  /** 영수증은 매장 기본 언어로 인쇄한다 (결제 줄 이름은 결제 수단 코드로 사전에서 만든다) */
  const buildReceiptTextForDetail = (detail: NonNullable<ReturnType<typeof domain.getReceiptDetail>>): string => {
    const s = domain.getSettings();
    const r = detail.receipt;
    return formatReceiptText({
      country: s.country,
      currency: s.currency,
      lang: storeBaseLang(s.country),
      storeName: s.storeName,
      // 샘플 매장 견본 값(가짜 사업자번호 등)은 찍지 않는다
      ...receiptStoreInfo(s),
      footerText: s.receiptFooterText,
      receiptNo: r.receiptNo,
      saleDate: r.saleDate,
      cashierName: r.cashierName,
      isTest: r.isTest,
      callNo: r.callNo,
      tableLabel: r.tableLabel,
      items: detail.lines.map((l) => ({
        name: l.productName,
        qty: l.qty,
        amount: l.lineNetAmount || (l.unitPrice + l.optionExtraPrice) * l.qty,
        optionsSummary: l.optionsSummary,
        takeout: l.takeoutYn,
      })),
      // 테이블 주문을 나눠 결제한 영수증이면 "이 영수증의 품목만"이라고 찍는다
      splitPart: !r.originReceiptId && isSplitReceipt(detail.receipt.ticketId, detail.receipt.receiptId),
      reapprovalOfReceiptNo: detail.originReceiptNo,
      bill: {
        grossSubtotal: r.grossSubtotal,
        discountTotal: r.discountTotal,
        netSubtotal: r.grossSubtotal - r.discountTotal,
        serviceCharge: r.serviceCharge,
        taxableSupply: r.taxableSupply,
        taxFreeAmount: r.taxFreeAmount,
        taxAmount: r.taxAmount,
        taxLines: [],
        roundingDelta: r.roundingDelta,
        total: r.totalAmount,
        lineNetAmounts: {},
      },
      tenders: detail.payments.map((p) => ({
        tenderKind: p.tenderKind,
        providerCode: p.providerCode,
        amount: p.amount,
        approvalNo: p.approvalNo,
        maskedCardNo: p.maskedCardNo,
        cashReceiptNo: p.cashReceiptNo,
        cashReceived: p.cashReceived,
        cashChange: p.cashChange,
        canceled: !!p.canceledRefundId,
      })),
      qrisNmid: (() => {
        try {
          return IdPaymentConfigSchema.parse((JSON.parse(s.paymentConfigJson || '{}') as { idPay?: unknown }).idPay ?? {}).nmid || null;
        } catch {
          return null;
        }
      })(),
      memberSummary: receiptMemberSummary(r.memberId, r.earnedPoints, s.memberEnabled),
    });
  };

  /**
   * 주방 주문서: 매장 기본 언어로 인쇄한다 (주방 직원이 읽는 종이). 시각은 그 언어의 표기로,
   * 테이블은 내부 ID 가 아니라 테이블 이름(label)으로. `resultLang` 은 실패 문구(error)의 언어.
   */
  /** 실패한 주방 전표 — 계산대 프린터 설정 화면에서 다시 보낸다. 메모리에만 두고(허브를 다시 켜면 비워진다) 최근 30장까지 */
  type KitchenSlipFailure = {
    failId: string;
    at: string;
    stationCode: string;
    stationName: string;
    printerName: string;
    error: string;
    tableLabel: string | null;
    callNo: number | null;
    slipText: string;
  };
  const kitchenSlipFailures: KitchenSlipFailure[] = [];
  const KITCHEN_SLIP_FAILURE_LIMIT = 30;

  /** 스테이션의 지금 프린터로 보낸다. 주 프린터가 실패하면 대체 프린터(fallbackPrinterId)로 바로 우회한다 */
  const printToStation = async (
    station: ReturnType<typeof domain.listStations>[number],
    slipText: string,
    lang: UiLang,
  ): Promise<PrintDispatchResult> => {
    const printers = domain.listPrinters();
    const primary = station.printerId ? printers.find((p) => p.printerId === station.printerId) : undefined;
    if (!primary) {
      // 스테이션이 지운 프린터를 가리킨다 — 전표가 나가지 않았으니 실패로 남긴다
      return {
        ok: false,
        printerId: station.printerId ?? '-',
        printerName: station.name,
        mode: 'LAN_TCP',
        target: '-',
        bytesSent: 0,
        durationMs: 0,
        error: serverText('slip.printerMissing', domain.dataLang(), { station: station.name }),
        previewText: '',
      };
    }
    let res = await dispatchToPrinter(primary, slipText, { timeoutMs: 1200, usbPrintHandler: opts.usbPrintHandler, lang });
    if (!res.ok && station.fallbackPrinterId && station.fallbackPrinterId !== primary.printerId) {
      const fb = printers.find((p) => p.printerId === station.fallbackPrinterId);
      if (fb) {
        const fbText = `${serverText('slip.fallback', domain.dataLang(), { printer: primary.name })}\n${slipText}`;
        const fbRes = await dispatchToPrinter(fb, fbText, { timeoutMs: 1200, usbPrintHandler: opts.usbPrintHandler, lang });
        res = { ...fbRes, fallbackUsed: true };
      }
    }
    return res;
  };

  const dispatchKitchenOrderSlips = async (
    ticket: { ticketId: string; tableId: string | null; callNo: number | null; serviceType: string },
    lines: {
      productName: string;
      qty: number;
      optionsSummary: string;
      memo: string | null;
      stationCode: string;
      roundNo: number;
      status: string;
      takeoutYn?: boolean;
    }[],
    resultLang?: UiLang,
  ): Promise<(PrintDispatchResult & { stationCode: string; stationName: string; slipText: string; tableLabel: string | null })[]> => {
    const slipLang = domain.dataLang();
    const st = (key: Parameters<typeof serverText>[0], vars?: Parameters<typeof serverText>[2]) => serverText(key, slipLang, vars);
    const tableLabel = ticket.tableId
      ? (opts.openedDb.db.select({ label: diningTables.label }).from(diningTables).where(eq(diningTables.tableId, ticket.tableId)).get()?.label ??
        ticket.tableId)
      : null;
    const serviceLabel =
      ticket.serviceType === 'DINE_IN' || ticket.serviceType === 'TAKEOUT' ? st(`slip.service.${ticket.serviceType}`) : ticket.serviceType;
    const stations = domain.listStations();
    const activeLines = lines.filter((l) => l.status === 'ACTIVE');
    const maxRound = activeLines.reduce((m, l) => Math.max(m, l.roundNo), 1);
    const roundLines = activeLines.filter((l) => l.roundNo === maxRound);
    const out: (PrintDispatchResult & { stationCode: string; stationName: string; slipText: string; tableLabel: string | null })[] = [];

    for (const station of stations) {
      if (station.outputType !== 'PRINTER' && station.outputType !== 'BOTH') continue;
      if (!station.printerId) continue;
      const stLines = roundLines.filter((l) => l.stationCode === station.stationCode);
      if (stLines.length === 0) continue;

      const kindLabel = tableLabel
        ? st('slip.table', { label: tableLabel })
        : ticket.callNo
          ? st('slip.callNo', { no: ticket.callNo })
          : serviceLabel;
      const slipText = [
        st('slip.header', { station: station.name, round: maxRound }),
        '========================================',
        st('slip.kind', { value: kindLabel }),
        st('slip.time', { time: new Date().toLocaleTimeString(UI_LANG_META[slipLang].bcp47) }),
        '----------------------------------------',
        ...stLines.map((l) => {
          const opt = l.optionsSummary ? `\n  + ${l.optionsSummary}` : '';
          const memo = l.memo ? `\n  ${st('slip.memo', { memo: l.memo })}` : '';
          const pack = l.takeoutYn ? `  ${st('slip.takeoutLine')}` : '';
          return `${l.productName}  x${l.qty}${pack}${opt}${memo}`;
        }),
        '========================================',
      ].join('\n');

      const res = await printToStation(station, slipText, resultLang ?? slipLang);
      out.push({ ...res, stationCode: station.stationCode, stationName: station.name, slipText, tableLabel });
    }
    return out;
  };

  /** 주방 전표를 보내고(응답은 기다리지 않는다), 안 나간 것은 계산대에 알린다 */
  const sendKitchenSlips = (
    ticket: Parameters<typeof dispatchKitchenOrderSlips>[0],
    lines: Parameters<typeof dispatchKitchenOrderSlips>[1],
    lang?: UiLang,
  ): void => {
    const ref = String(ticket.tableId ?? ticket.callNo ?? ticket.ticketId);
    void dispatchKitchenOrderSlips(ticket, lines, lang).then(
      (results) =>
        results
          .filter((r) => !r.ok)
          .forEach((r) => {
            // 계산대 [프린터 설정]에서 다시 보낼 수 있게 남긴다
            kitchenSlipFailures.unshift({
              failId: randomUUID(),
              at: new Date().toISOString(),
              stationCode: r.stationCode,
              stationName: r.stationName,
              printerName: r.printerName,
              error: r.error ?? '',
              tableLabel: r.tableLabel,
              callNo: ticket.callNo,
              slipText: r.slipText,
            });
            kitchenSlipFailures.splice(KITCHEN_SLIP_FAILURE_LIMIT);
            notifyPrintFailure('KITCHEN', r.printerName, r.error ?? '', ref);
          }),
      (err: Error) => notifyPrintFailure('KITCHEN', '-', err.message, ref),
    );
  };

  const tableLabelOf = (tableId: string): string =>
    opts.openedDb.db.select({ label: diningTables.label }).from(diningTables).where(eq(diningTables.tableId, tableId)).get()?.label ?? tableId;

  /** 방금 주문을 다른 테이블로 옮긴(합친) 자리 → 옮겨 간 곳. 그 직후 옛 자리 태블릿에서 주문이 열리면 계산대에 알린다 */
  const recentTableMoves = new Map<string, { toTableId: string; at: number }>();
  // 겹침은 길어야 몇 초다 — 길게 잡으면 그 자리에 새로 앉은 손님의 첫 주문까지 알리게 된다
  const TABLE_MOVE_NOTICE_MS = 10_000;

  app.post('/api/checkout', async (req) => {
    const { discountApprovalId, requestId, freeSale, ...body } = CheckoutSchema.parse(req.body);
    // 테이블오더도 쓰는 라우트라 세션 없이 받되, 세션 없는 기기는 카드·QR·간편결제로 정가 결제만 할 수 있다
    const staff = staffOrSessionless(req);
    if (!staff && domain.getSettings().paymentTestMode === 'OFF') {
      throw new StaffAuthError(403, 'TABLE_PAY_NOT_READY', 'hub.tablePayNotReady');
    }
    // 이 아래는 응답까지 기다림(await) 없이 한 번에 돈다 — 같은 요청 번호 둘이 동시에 와도 뒤의 것은 여기서 첫 영수증을 본다
    // 요청 번호는 영수증에 남아 있어 허브를 다시 켠 뒤에 온 재전송도 첫 영수증을 받는다
    const replay = requestId ? domain.findReceiptByRequestId(requestId) : null;
    if (replay) return replay;
    const draftLines = body.draftLines ?? [];
    // 보류 주문은 결제할 때 주방에 간다 (보류 저장 때는 전표도 주방 화면 표도 없다)
    const wasHeld = draftLines.length === 0 && body.ticketId ? domain.getTicketDetail(body.ticketId)?.ticket.status === 'HELD' : false;
    const wantsDiscount = (body.orderDiscount?.value ?? 0) > 0 || draftLines.some((l) => (l.lineDiscount ?? 0) > 0);
    if (
      !staff &&
      (wantsDiscount ||
        draftLines.some((l) => l.isComplimentary) ||
        body.memberId ||
        freeSale ||
        body.tenders.some((t) => !SESSIONLESS_TENDERS.has(t.tenderKind)))
    ) {
      throw sessionlessNotAllowed();
    }
    const complimentaryUses = staff ? authorizeComplimentaryLines(staff, draftLines) : [];
    // 🔒 0원 무료 영수증: 권한이 있어도 FREE_SALE 승인 건이 있어야 한다. 승인자는 할인 권한이 있는 사람이라
    // 이 승인 건이 그 주문의 할인 승인도 겸한다(같은 결제에 승인 창을 두 번 띄우지 않는다)
    const freeUse = staff && freeSale ? staffAuth.authorize(staff, 'FREE_SALE', freeSale.approvalId, undefined, { always: true }) : null;
    const freeApproval = freeUse && freeSale ? approvalQueue.get(freeSale.approvalId) : undefined;
    const discountUse = staff && wantsDiscount && !freeUse ? staffAuth.authorize(staff, 'DISCOUNT', discountApprovalId) : null;
    // 영수증의 계산원 이름은 로그인한 사원이고, 할인을 승인받았으면 승인자를 함께 남긴다
    const discountApproval = discountApprovalId ? approvalQueue.get(discountApprovalId) : undefined;
    const approvedDiscountLabel =
      wantsDiscount && discountApproval?.kind === 'DISCOUNT' && discountApproval.status === 'APPROVED'
        ? ` ${serverText('hub.approvedBy', domain.dataLang(), { by: discountApproval.decidedBy })}`
        : '';
    // 실제 할인 금액은 계산이 끝나야 알 수 있다 — 승인 금액을 넘으면 예외로 결제 전체를 되돌린다
    const receiptDetail = opts.openedDb.sqlite.transaction(() => {
      const detail = domain.checkout({
        ...body,
        draftLines: body.draftLines?.map(withoutApprovalId),
        cashierName: staff ? `${staff.name}${approvedDiscountLabel}` : body.cashierName,
        requestId,
        freeSale: freeSale && freeApproval ? { reason: freeSale.reason, approvedBy: freeApproval.decidedBy ?? '' } : null,
      });
      discountUse?.assertWithin(detail.receipt.discountTotal);
      // 🔒 FREE_SALE 승인도 "금액 이내"(CLAUDE.md 9절): 기준은 주문 금액(grossSubtotal — 무상 증정 줄은 0) — 할인 · 0원으로 사라지는 돈 전부를 덮는다.
      // 할인액(discountTotal)보다 엄격하고, 계산대가 승인을 요청할 때 싣는 금액도 같은 grossSubtotal 이라 화면 흐름은 그대로다.
      // 넘으면 예외로 영수증 저장 전체를 되돌리고 승인 건은 소비하지 않는다
      freeUse?.assertWithin(detail.receipt.grossSubtotal);
      return detail;
    })();
    [...complimentaryUses, discountUse, freeUse].forEach((use) => use?.consume());
    broadcast({ type: 'sale.completed', payload: { receiptId: receiptDetail.receipt.receiptId } });

    // 주문 전송을 거치지 않고 여기서 처음 주방에 가는 품목(장바구니에서 바로 결제 · 보류 결제)의 주방 전표
    if (draftLines.length > 0 || wasHeld) {
      const sent = domain.getTicketDetail(receiptDetail.receipt.ticketId);
      if (sent) sendKitchenSlips(sent.ticket, sent.lines, req.uiLang);
    }

    const rcpPrinter = domain.listPrinters().find((p) => p.kind === 'RECEIPT');
    if (rcpPrinter) {
      const hasCash = receiptDetail.payments.some((p) => p.tenderKind === 'CASH' && p.amount > 0);
      const text = buildReceiptTextForDetail(receiptDetail);
      const receiptNo = receiptDetail.receipt.receiptNo;
      void dispatchToPrinter(rcpPrinter, text, {
        openDrawer: hasCash,
        timeoutMs: 1200,
        usbPrintHandler: opts.usbPrintHandler,
        lang: req.uiLang,
      }).then(
        (r) => {
          if (!r.ok) notifyPrintFailure('RECEIPT', r.printerName, r.error ?? '', String(receiptNo));
        },
        (err: Error) => notifyPrintFailure('RECEIPT', rcpPrinter.name, err.message, String(receiptNo)),
      );
    }

    return receiptDetail;
  });

  app.post('/api/receipts/:receiptId/print', async (req, reply) => {
    const { receiptId } = req.params as { receiptId: string };
    const body = z
      .object({
        printerId: z.string().optional(),
        openDrawer: z.boolean().optional(),
      })
      .optional()
      .parse(req.body ?? {});

    const detail = domain.getReceiptDetail(receiptId);
    if (!detail) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'db.receiptNotFound') });

    const printers = domain.listPrinters();
    const target =
      (body?.printerId ? printers.find((p) => p.printerId === body.printerId) : null) ??
      printers.find((p) => p.kind === 'RECEIPT') ??
      printers[0];
    const text = buildReceiptTextForDetail(detail);

    if (!target) {
      return {
        ok: false,
        printerId: 'NONE',
        printerName: reqText(req, 'hub.previewPrinterName'),
        mode: 'SIMULATED',
        target: 'NO_PRINTER_CONFIGURED',
        bytesSent: 0,
        durationMs: 0,
        error: reqText(req, 'hub.noPrinter'),
        previewText: text,
      };
    }

    return dispatchToPrinter(target, text, {
      lang: req.uiLang,
      openDrawer: Boolean(body?.openDrawer),
      timeoutMs: 1800,
      usbPrintHandler: opts.usbPrintHandler,
    });
  });

  app.post('/api/payments/terminal/ping', async (req) => {
    const s = domain.getSettings();
    return pingPaymentTerminalHardware({
      country: s.country,
      paymentTestMode: s.paymentTestMode,
      paymentConfigJson: s.paymentConfigJson,
      lang: req.uiLang,
    });
  });

  app.post('/api/payments/terminal/authorize', async (req) => {
    const body = z
      .object({
        tenderKind: TenderKindSchema,
        amount: z.number().int().positive(),
        taxAmount: z.number().int().nonnegative().optional(),
        installmentMonths: z.number().int().min(0).max(36).optional(),
        cashReceiptType: z.enum(['INCOME', 'EXPENSE', 'SELF']).nullable().optional(),
        cashReceiptIdNo: z.string().nullable().optional(),
        providerOverride: z.string().nullable().optional(),
      })
      .parse(req.body);
    const s = domain.getSettings();
    return authorizePaymentHardware({
      country: s.country,
      paymentTestMode: s.paymentTestMode,
      paymentConfigJson: s.paymentConfigJson,
      ...body,
      lang: req.uiLang,
    });
  });

  app.get('/api/receipts', async (req) => {
    const q = req.query as { saleDate?: string };
    return domain.listReceipts(q.saleDate);
  });

  app.get('/api/receipts/:receiptId', async (req, reply) => {
    const { receiptId } = req.params as { receiptId: string };
    const detail = domain.getReceiptDetail(receiptId);
    if (!detail) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'db.receiptNotFound') });
    return detail;
  });

  app.post('/api/receipts/:receiptId/refund', async (req) => {
    const { receiptId } = req.params as { receiptId: string };
    const body = RefundSchema.parse(req.body);
    const staff = staffAuth.staffOf(req);
    // 같은 요청 번호의 반품은 이미 끝났다 — 승인 건(이미 썼다)을 다시 보지 않고 첫 결과를 돌려준다.
    // 이 아래는 응답까지 기다림(await) 없이 한 번에 돈다 — 같은 번호 둘이 동시에 와도 뒤의 것은 여기서 첫 반품을 본다
    const replay = body.requestId ? domain.findRefundReplay(body.requestId, receiptId) : null;
    if (replay) return replay;
    // 돌려줄 것이 없는 영수증(0원 무료 영수증 · 전액 반품)은 승인 건을 보기 전에 거절한다 — 쓸모없는 반품 승인 요청이 생기지 않게
    domain.assertRefundable(receiptId);
    const approvalUse = staffAuth.authorize(staff, 'REFUND', body.approvalId);
    const refundedBefore = domain.getReceiptDetail(receiptId)?.receipt.refundedAmount ?? 0;
    // 실제 반품 금액이 승인 금액을 넘으면 예외로 반품 전체를 되돌린다
    const res = opts.openedDb.sqlite.transaction(() => {
      const updated = domain.refundReceipt({
        receiptId,
        reason: body.reason,
        selectedQtyByLine: body.selectedQtyByLine,
        employeeName: staff.name,
        reapprovals: body.reapprovals,
        requestId: body.requestId ?? null,
      });
      approvalUse?.assertWithin(updated.receipt.refundedAmount - refundedBefore);
      return updated;
    })();
    approvalUse?.consume();
    broadcast({ type: 'sale.refunded', payload: { receiptId } });
    return res;
  });

  // 한국 현금영수증 사후 기록: 결제 뒤 단말기에서 발급한 현금영수증의 구분 + 승인번호를 그 현금 결제 행에만 남긴다 (2026-12-10)
  app.post('/api/receipts/:receiptId/payments/:paymentId/cash-receipt', async (req) => {
    const { receiptId, paymentId } = req.params as { receiptId: string; paymentId: string };
    const body = z
      .object({
        cashReceiptType: z.enum(['INCOME', 'EXPENSE']),
        cashReceiptNo: z.string().max(40),
      })
      .parse(req.body);
    const staff = staffAuth.staffOf(req);
    const res = domain.recordCashReceipt({ receiptId, paymentId, cashReceiptType: body.cashReceiptType, cashReceiptNo: body.cashReceiptNo, actorName: staff.name });
    broadcast({ type: 'sale.updated', payload: { receiptId } });
    return res;
  });

  // ============================================================================
  // 4. 프린터 · 양식 · 스테이션 3종 · 광고/배너 · 카탈로그 · 회원 · 사원/역할/감사로그
  // ============================================================================

  app.get('/api/printers', async () => domain.listPrinters());

  const PrinterUpsertSchema = z.object({
    printerId: z.string().optional(),
    name: z.string().min(1).max(80),
    kind: z.enum(['RECEIPT', 'KITCHEN', 'LABEL']),
    connType: z.enum(['LAN', 'USB', 'SIMULATED']),
    address: z.string().max(120).default(''),
    port: z.number().int().min(1).max(65535).optional(),
    paperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
    copies: z.number().int().min(1).max(5).optional(),
    flip: z.boolean().optional(),
    commandLang: z.enum(['ESCPOS', 'ZPL']).optional(),
    ownerPosNo: z.string().max(10).optional(),
    openDrawerYn: z.boolean().optional(),
  });

  app.post('/api/printers', async (req) => {
    const body = PrinterUpsertSchema.parse(req.body);
    const list = domain.upsertPrinter(body);
    broadcast({ type: 'printers.updated' });
    return list;
  });

  app.delete('/api/printers/:id', async (req) => {
    const { id } = req.params as { id: string };
    const list = domain.deletePrinter(id);
    broadcast({ type: 'printers.updated' });
    return list;
  });

  app.post('/api/printers/:id/test-print', async (req, reply) => testPrintPrinter(req, reply));

  // ---- 계산대 [프린터 설정] (사원 세션 — STAFF_ROUTES). 등록·고치기·삭제는 점주·매니저만, 테스트 출력·주방 전표 다시 보내기는 누구나.
  //      2-PC 로 연결된 메인 계산대에서는 프린터 원본이 관리자 PC 라 DB 트리거가 고치기를 막는다(409 SYNC_READONLY_MAIN).
  const requirePrinterManager = (req: FastifyRequest) => {
    const staff = staffAuth.staffOf(req);
    if (!isEmployeeAllowedInOwnerApp(staff)) {
      throw new StaffAuthError(403, 'FORBIDDEN_POS_PERMISSION', 'auth.printerManagerOnly');
    }
  };

  app.get('/api/pos/printer-setup', async (req) => {
    const staff = staffAuth.staffOf(req);
    const sync = readSyncState(opts.openedDb.sqlite);
    let usbPrinters: { name: string }[] | null = null;
    if (opts.listUsbPrinters) {
      try {
        usbPrinters = await opts.listUsbPrinters();
      } catch {
        usbPrinters = [];
      }
    }
    return {
      printers: domain.listPrinters(),
      stations: domain.listStations().map((st) => ({
        stationCode: st.stationCode,
        name: st.name,
        outputType: st.outputType,
        printerId: st.printerId,
      })),
      /** 이 계산대(허브 PC)의 Windows 프린터 — null 이면 목록을 못 읽는다(브라우저 미리보기 등) */
      usbPrinters,
      canEdit: isEmployeeAllowedInOwnerApp(staff),
      /** 2-PC 연결 중인 메인 계산대 — 프린터는 관리자 PC 에서 고친다 */
      readOnlyMain: sync.linked && sync.side === 'MAIN',
      kitchenFailures: kitchenSlipFailures.map(({ slipText: _t, ...rest }) => rest),
    };
  });

  app.post('/api/pos/printers', async (req) => {
    requirePrinterManager(req);
    const body = PrinterUpsertSchema.parse(req.body);
    const list = domain.upsertPrinter(body);
    broadcast({ type: 'printers.updated' });
    return list;
  });

  app.delete('/api/pos/printers/:id', async (req) => {
    requirePrinterManager(req);
    const { id } = req.params as { id: string };
    const list = domain.deletePrinter(id);
    broadcast({ type: 'printers.updated' });
    return list;
  });

  app.post('/api/pos/printers/:id/test-print', async (req, reply) => testPrintPrinter(req, reply));

  app.post('/api/pos/kitchen-failures/:id/retry', async (req, reply) => {
    const { id } = req.params as { id: string };
    const idx = kitchenSlipFailures.findIndex((x) => x.failId === id);
    if (idx < 0) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.kitchenFailureNotFound') });
    const item = kitchenSlipFailures[idx]!;
    const station = domain.listStations().find((st) => st.stationCode === item.stationCode);
    if (!station) return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.kitchenFailureNotFound') });
    // 지금 스테이션에 지정된 프린터로 보낸다 — 프린터를 고친 뒤 다시 보내면 고친 프린터로 나간다
    const res = await printToStation(station, `${serverText('slip.reprint', domain.dataLang())}\n${item.slipText}`, req.uiLang);
    const at = kitchenSlipFailures.findIndex((x) => x.failId === id);
    if (res.ok) {
      if (at >= 0) kitchenSlipFailures.splice(at, 1);
    } else if (at >= 0) {
      kitchenSlipFailures[at] = { ...kitchenSlipFailures[at]!, printerName: res.printerName, error: res.error ?? '', at: new Date().toISOString() };
    }
    return { ok: res.ok, printerName: res.printerName, error: res.error };
  });

  app.delete('/api/pos/kitchen-failures/:id', async (req) => {
    const { id } = req.params as { id: string };
    const at = kitchenSlipFailures.findIndex((x) => x.failId === id);
    if (at >= 0) kitchenSlipFailures.splice(at, 1);
    return { ok: true };
  });

  async function testPrintPrinter(req: FastifyRequest, reply: FastifyReply) {
    const { id } = req.params as { id: string };
    const target = domain.listPrinters().find((p) => p.printerId === id);
    if (!target) {
      return reply.code(404).send({ code: 'NOT_FOUND', message: reqText(req, 'hub.printerNotFound') });
    }
    const s = domain.getSettings();
    const tplKind: PrintTemplateKind = target.kind === 'KITCHEN' ? 'KITCHEN_SLIP' : 'RECEIPT';
    const activeTpl =
      domain.listPrintTemplates().find((t) => t.kind === tplKind && t.activeYn) ?? DEFAULT_PRINT_TEMPLATES[tplKind];
    const sampleText = renderTemplateSamplePreview({
      codeText: activeTpl.codeText,
      paperWidth: target.paperWidth === 58 ? 58 : 80,
      country: s.country === 'ID' ? 'ID' : 'KR',
      storeName: s.storeName,
      // 샘플 매장 견본 값(가짜 사업자번호 등)은 찍지 않는다
      ...receiptStoreInfo(s),
      footerText: `${serverText('hub.testPrintFooter', storeBaseLang(s.country), { printer: target.name })} ${s.receiptFooterText || ''}`.trim(),
    });
    return dispatchToPrinter(target, sampleText, {
      lang: req.uiLang,
      openDrawer: false,
      timeoutMs: 1800,
      usbPrintHandler: opts.usbPrintHandler,
    });
  }

  app.get('/api/print-templates', async () => domain.listPrintTemplates());

  app.post('/api/print-templates', async (req) => {
    const body = z
      .object({
        templateId: z.string().optional(),
        kind: z.enum(['RECEIPT', 'KITCHEN_SLIP', 'INTERIM_BILL', 'CLOSE_REPORT']),
        name: z.string().min(1).max(80),
        paperWidth: z.union([z.literal(58), z.literal(80)]).optional(),
        codeText: z.string().min(1),
        activeYn: z.boolean().optional(),
      })
      .parse(req.body);
    const list = domain.upsertPrintTemplate(body as { templateId?: string; kind: PrintTemplateKind; name: string; paperWidth?: 58 | 80; codeText: string; activeYn?: boolean });
    broadcast({ type: 'templates.updated' });
    return list;
  });

  app.get('/api/stations', async () => domain.listStations());

  app.post('/api/stations', async (req) => {
    const body = z
      .object({
        stationCode: z.string().min(1).max(20),
        name: z.string().min(1).max(60),
        nameI18n: z.record(z.string(), z.string()).optional(),
        cookYn: z.boolean().optional(),
        isDefault: z.boolean().optional(),
        outputType: z.enum(['KDS', 'PRINTER', 'BOTH']),
        printerId: z.string().nullable().optional(),
        fallbackPrinterId: z.string().nullable().optional(),
        warnMin: z.number().int().min(1).max(120).optional(),
        lateMin: z.number().int().min(1).max(180).optional(),
        sortOrder: z.number().int().optional(),
      })
      .parse(req.body);
    const list = domain.upsertStation(body);
    broadcast({ type: 'stations.updated' });
    return list;
  });

  app.delete('/api/stations/:code', async (req) => {
    const { code } = req.params as { code: string };
    const list = domain.deleteStation(code);
    broadcast({ type: 'stations.updated' });
    return list;
  });

  app.post('/api/stations/:code/assign-products', async (req) => {
    const { code } = req.params as { code: string };
    const body = z.object({ productIds: z.array(z.string()) }).parse(req.body);
    const prods = domain.assignStationProducts(code, body.productIds);
    broadcast({ type: 'catalog.updated', payload: { kind: 'stationAssign', code } });
    return prods;
  });

  app.get('/api/ads', async () => domain.getAdsConfig());

  app.put('/api/ads', async (req) => {
    const saved = domain.saveAdsConfig(req.body as StoreAdsConfig);
    broadcast({ type: 'ads.updated', payload: saved });
    return saved;
  });

  app.post('/api/catalog/categories', async (req) => {
    const body = CategoryUpsertSchema.parse(req.body);
    const row = domain.upsertCategory(body);
    broadcast({ type: 'catalog.updated', payload: { kind: 'category', id: row.categoryId } });
    return row;
  });

  app.delete('/api/catalog/categories/:id', async (req) => {
    const { id } = req.params as { id: string };
    domain.deleteCategory(id);
    broadcast({ type: 'catalog.updated', payload: { kind: 'category', id } });
    return { ok: true };
  });

  app.post('/api/catalog/products', async (req, reply) => {
    const body = ProductUpsertSchema.parse(req.body);
    // 2-PC 관리자 PC: 품절은 메인이 원본이라 여기 DB 에 쓰면 무시된다 — 상품 내용만 저장하고, 품절이 바뀌었으면 메인의 품절 경로로 넘긴다
    if (body.soldOutYn !== undefined && twoPcSync.isLinkedAdmin()) {
      const { soldOutYn, ...rest } = body;
      const row = domain.upsertProduct(rest);
      broadcast({ type: 'catalog.updated', payload: { kind: 'product', id: row.productId } });
      if (soldOutYn === Boolean(row.soldOutYn)) return row;
      // 넘기기가 실패해도 상품 내용은 이미 저장됐고 다음 동기화로 메인에 간다 — 실패 이유(메인 꺼짐 등)는 그대로 알려 준다
      return twoPcSync.forwardAfterPush(req, reply, 'PATCH', `/api/catalog/products/${encodeURIComponent(row.productId)}/sold-out`, {
        soldOutYn,
        source: 'WEB',
      });
    }
    const row = domain.upsertProduct(body);
    broadcast({ type: 'catalog.updated', payload: { kind: 'product', id: row.productId } });
    return row;
  });

  app.patch('/api/catalog/products/:id/sold-out', async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        soldOutYn: z.boolean(),
        actorName: z.string().optional(),
        source: z.enum(['WEB', 'POS', 'KDS', 'OWNER_APP']).optional(),
      })
      .parse(req.body);
    const row = domain.toggleProductSoldOut(id, body.soldOutYn, body.actorName, body.source);
    broadcast({ type: 'product.sold_out_changed', payload: { productId: id, soldOutYn: body.soldOutYn } });
    return row;
  });

  app.post('/api/catalog/sold-out/clear-all', async (req) => {
    const body = z.object({ actorName: z.string().optional() }).optional().parse(req.body ?? {});
    domain.clearAllSoldOut(body?.actorName);
    broadcast({ type: 'product.sold_out_changed', payload: { clearAll: true } });
    return { ok: true };
  });

  app.patch('/api/catalog/option-groups/:groupId/items/:itemId/sold-out', async (req) => {
    const { groupId, itemId } = req.params as { groupId: string; itemId: string };
    const body = z.object({ soldOutYn: z.boolean() }).parse(req.body);
    const row = domain.toggleOptionItemSoldOut(groupId, itemId, body.soldOutYn);
    broadcast({ type: 'catalog.updated', payload: { kind: 'optionGroup', id: groupId } });
    return row;
  });

  app.delete('/api/catalog/products/:id', async (req) => {
    const { id } = req.params as { id: string };
    domain.deleteProduct(id);
    broadcast({ type: 'catalog.updated', payload: { kind: 'product', id } });
    return { ok: true };
  });

  app.post('/api/catalog/option-groups', async (req) => {
    const body = OptionGroupUpsertSchema.parse(req.body);
    const row = domain.upsertOptionGroup(body);
    broadcast({ type: 'catalog.updated', payload: { kind: 'optionGroup', id: row.groupId } });
    return row;
  });

  app.delete('/api/catalog/option-groups/:id', async (req) => {
    const { id } = req.params as { id: string };
    domain.deleteOptionGroup(id);
    broadcast({ type: 'catalog.updated', payload: { kind: 'optionGroup', id } });
    return { ok: true };
  });

  app.post('/api/tables', async (req) => {
    const body = TableUpsertSchema.parse(req.body);
    const row = domain.upsertTable(body);
    broadcast({ type: 'tables.updated', payload: { tableId: row.tableId } });
    return row;
  });

  app.put('/api/tables/layout', async (req) => {
    const body = z
      .object({
        items: z.array(
          z.object({
            tableId: z.string().min(1),
            posX: z.number().int().min(0).max(15),
            posY: z.number().int().min(0).max(15),
            shape: z.enum(['RECT', 'ROUND', 'WIDE', 'TALL']).optional(),
            seats: z.number().int().min(1).max(40).optional(),
            label: z.string().min(1).max(40).optional(),
            zoneName: z.string().min(1).max(60).optional(),
          }),
        ),
      })
      .parse(req.body);
    const rows = domain.saveTablesGridLayout(body.items);
    broadcast({ type: 'tables.updated' });
    return rows;
  });

  app.post('/api/tables/bulk', async (req) => {
    const body = z
      .object({
        // 비어 있으면 도메인이 매장 기본 언어의 기본 구역 이름("메인홀")을 넣는다
        zoneName: z.string().default(''),
        startNo: z.number().int().min(1),
        count: z.number().int().min(1).max(40),
        seats: z.number().int().min(1).max(20).default(4),
      })
      .parse(req.body);
    const rows = domain.bulkCreateTables(body);
    broadcast({ type: 'tables.updated' });
    return rows;
  });

  app.delete('/api/tables/:id', async (req) => {
    const { id } = req.params as { id: string };
    domain.deleteTable(id);
    broadcast({ type: 'tables.updated', payload: { tableId: id } });
    return { ok: true };
  });

  app.get('/api/roles', async () => domain.listRoles());

  app.post('/api/roles', async (req) => {
    const body = z
      .object({
        roleId: z.string().optional(),
        name: z.string().min(1).max(60),
        posPermissions: z.array(z.string()),
        menuPermissions: z.array(z.string()),
      })
      .parse(req.body);
    const roles = domain.upsertRole(body);
    broadcast({ type: 'roles.updated' });
    return roles;
  });

  app.get('/api/employees', async (req) => {
    const q = req.query as { includeLeft?: string };
    return domain.listEmployees(q.includeLeft === 'true');
  });

  app.post('/api/employees', async (req, reply) => {
    const body = EmployeeUpsertSchema.parse(req.body);
    // 새 PIN 은 본인 변경과 같은 규칙(숫자 6자리 · 기본 PIN · 반복 · 연속 불가). 새 사원은 PIN 이 꼭 있어야 한다
    // (예전에는 비우면 000000 이 들어가 누구나 그 사원으로 로그인할 수 있었다)
    const isNew = !body.employeeId || !domain.listEmployees(true).some((e) => e.employeeId === body.employeeId);
    if (isNew && !body.pin) return reply.code(400).send({ code: 'PIN_REQUIRED', message: reqText(req, 'auth.pinRequiredForNew') });
    const weak = body.pin ? describeWeakPin(body.pin) : null;
    if (weak) return reply.code(400).send({ code: 'WEAK_PIN', message: reqText(req, weak) });
    // PIN 이 바뀌면 그 사원의 계산대·사장님앱 세션은 다음 요청에서 끝난다 (staff-auth 의 PIN 해시 비교)
    const list = domain.upsertEmployee(body);
    broadcast({ type: 'employees.updated' });
    return list;
  });

  app.delete('/api/employees/:id', async (req) => {
    const { id } = req.params as { id: string };
    domain.deleteEmployee(id);
    broadcast({ type: 'employees.updated' });
    return domain.listEmployees(true);
  });

  app.get('/api/audit-logs', async (req) => {
    const q = req.query as { category?: string; q?: string };
    return domain.listAuditLogs({ category: q.category, q: q.q });
  });

  // 회원 정책 · 등급 · 원장 · 조정 · 탈퇴 API (memberEnabled = false 일 때 조회/등록 차단)
  app.get('/api/members/policy', async () => domain.getMembershipPolicy());

  app.put('/api/members/policy', async (req) => {
    const saved = domain.saveMembershipPolicy(req.body as MembershipPolicy);
    broadcast({ type: 'members.policy_updated', payload: saved });
    return saved;
  });

  app.get('/api/members', async (req) => {
    const q = req.query as { q?: string; gradeId?: string; includeWithdrawn?: string };
    return domain.searchMembers(q.q, {
      gradeId: q.gradeId,
      includeWithdrawn: q.includeWithdrawn === 'true',
    });
  });

  app.post('/api/members', async (req) => {
    const body = MemberUpsertSchema.parse(req.body);
    const member = domain.registerOrUpdateMember(body);
    broadcast({ type: 'members.updated', payload: { memberId: member.memberId } });
    return member;
  });

  app.get('/api/members/:id/ledger', async (req) => {
    const { id } = req.params as { id: string };
    return domain.getMemberLedger(id);
  });

  app.post('/api/members/:id/adjust', async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        kind: z.enum(['POINT', 'STAMP']),
        delta: z.number().int(),
        memo: z.string().min(1).max(160),
      })
      .parse(req.body);
    const updated = domain.adjustMemberBalance({ memberId: id, ...body });
    broadcast({ type: 'members.updated', payload: { memberId: id } });
    return updated;
  });

  app.post('/api/members/:id/withdraw', async (req) => {
    const { id } = req.params as { id: string };
    domain.withdrawMember(id);
    broadcast({ type: 'members.updated', payload: { memberId: id } });
    return { ok: true };
  });

  app.get('/api/reports/sales', async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string };
    const today = domain.getCurrentSaleDate();
    return domain.getSalesReport({
      fromDate: q.fromDate || today,
      toDate: q.toDate || today,
      lang: req.uiLang,
    });
  });

  app.post('/api/backup/run', async (req, reply) => {
    const s = domain.getSettings();
    const targetDir = resolveBackupDir();
    // 메모리 DB(테스트·미리보기)는 백업할 파일이 없다 — 예전에는 실행 위치에 backup/ 을 만들었다
    if (!targetDir) return reply.code(409).send({ code: 'BACKUP_NEEDS_FILE_DB', message: reqText(req, 'hub.backupNeedsFileDb') });
    const retention = s.backupRetentionDays === 15 ? 15 : 30;
    try {
      const r = await runAutoBackupAndPrune(opts.openedDb, targetDir, retention, Date.now(), userMediaDir);
      recordBackup('MANUAL', r, null);
      return r;
    } catch (err) {
      recordBackup('MANUAL', null, err);
      throw err;
    }
  });

  app.get('/ws', { websocket: true }, (socket) => {
    wsClients.add(socket);
    socket.on('close', () => wsClients.delete(socket));
  });

  // 매장 처음 설정 마법사 · 개점 전 초기화 · 샘플 메뉴 지우기 (store-setup.ts)
  registerStoreSetup(app, {
    openedDb: opts.openedDb,
    domain,
    role: opts.installRole ?? 'ALL_IN_ONE',
    authenticatePin: (empNo, pin) => adminAuth.authenticatePin(empNo, pin),
    resolveAdminUser: (req) => adminAuth.resolveAdminUser(req),
    isMainPcRequest,
    backupDir: resolveBackupDir,
    mediaDir: () => userMediaDir,
    broadcast,
    notifySettingsChanged: () => {
      const s = domain.getSettings();
      broadcast({
        type: 'store.settings_updated',
        payload: { configVersion: s.configVersion, settings: { ...s, paymentConfigJson: redactPaymentConfigJson(s.paymentConfigJson) } },
      });
    },
    clearApprovals: () => approvalQueue.clear(),
  });

  registerBackupRestore(app, {
    openedDb: opts.openedDb,
    domain,
    authenticatePin: (empNo, pin) => adminAuth.authenticatePin(empNo, pin),
    resolveAdminUser: (req) => adminAuth.resolveAdminUser(req),
    isMainPcRequest,
    backupDir: resolveBackupDir,
    mediaDir: () => userMediaDir,
    hubUid: () => persistentHubUid,
    ...(opts.onRestoreStaged ? { onRestoreStaged: opts.onRestoreStaged } : {}),
  });

  const externalAccess = registerExternalAccess(app, {
    relayInstallationId: opts.relayInstallationId,
    relayApproval: opts.relayApproval,
    clearExternalPush: staffAuth.clearExternalPush,
    openedDb: opts.openedDb,
    domain,
    authenticatePin: adminAuth.authenticatePin,
    ownerOf: (req) => {
      const u = staffAuth.resolveStaff(req);
      return u?.isAdmin ? { name: u.name, empNo: u.empNo } : null;
    },
    wsClients,
    gatewaySecret,
    hubUid: () => persistentHubUid,
    cloudflareApi: opts.cloudflareApi,
  });

  // 관리자 웹 "태블릿 설치 · 잠금": 같은 공유기 태블릿에 ADB 로 앱 설치 · 홈 앱 · 기기 소유자 · 역할 지정 (메인 계산대 PC + 매장주 세션)
  registerTabletSetup(app, {
    openedDb: opts.openedDb,
    domain,
    authenticatePin: adminAuth.authenticatePin,
    loadEmployee: (employeeId) => adminAuth.loadEmployee(employeeId),
    isMainPcRequest,
    isGatewayRequest: (req) => req.headers[GATEWAY_MARKER_HEADER] !== undefined,
    isOwner: (req) => Boolean(staffAuth.resolveStaff(req)?.isAdmin),
    downloadsDir: userDownloadsDir,
    storeLanIps: () => detectStoreLanAdapters().map((a) => ({ ipAddress: a.ipAddress, subnetMask: a.subnetMask })),
    hubUrlForPeer: (peerIp) => {
      const ip = lanIpForPeer(peerIp);
      const addr = app.server.address();
      const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);
      return ip ? `http://${ip}:${port}` : null;
    },
    adbPort: opts.tabletAdbPort,
    adbKeyPath: opts.tabletAdbKeyPath,
  });

  await app.listen({
    host: opts.host ?? '127.0.0.1',
    port: opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT,
  });

  const addr = app.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : (opts.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT);

  let udpSocket: dgram.Socket | null = null;
  let beaconTimer: ReturnType<typeof setInterval> | null = null;
  let udpBeaconActive = false;
  if (opts.enableUdpBeacon) {
    const udpPort = opts.udpPort ?? LITE_NETWORK_DEFAULTS.DISCOVERY_UDP_PORT;
    udpSocket = dgram.createSocket('udp4');
    udpSocket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8').trim();
      // 공인 IP 에서 온 찾기 신호에는 답하지 않는다 (매장 공유기 안 · VPN 만)
      if (shouldAnswerDiscovery(text, rinfo.address)) {
        const resBuf = Buffer.from(JSON.stringify(buildBeacon(actualPort, lanIpForPeer(rinfo.address))), 'utf8');
        udpSocket?.send(resBuf, rinfo.port, rinfo.address);
      }
    });
    // 비콘 포트를 다른 프로그램이 쓰고 있어도(EADDRINUSE/EACCES) 계산대 허브는 죽지 않고 비콘만 끈다
    udpBeaconActive = await new Promise<boolean>((resolve) => {
      udpSocket!.once('error', () => resolve(false));
      udpSocket!.bind(udpPort, () => {
        try {
          udpSocket!.setBroadcast(true);
        } catch {
          // ignore if OS restricts broadcast flag
        }
        resolve(true);
      });
    });
    // 기동 후의 소켓 오류(어댑터 교체 등)가 처리되지 않은 예외로 프로세스를 내리지 않게 한다
    udpSocket.on('error', () => {});

    if (!udpBeaconActive) {
      try {
        udpSocket.close();
      } catch {
        // bind 에 실패한 소켓은 이미 닫혀 있을 수 있다
      }
      udpSocket = null;
    } else {
      // 공유기 교체 후 대기 중인 보조PC/KDS가 즉시 새 IP + hubUid + MAC을 수신하도록 주기적 브로드캐스트 송출
      beaconTimer = setInterval(() => {
        if (!udpSocket) return;
        try {
          const buf = Buffer.from(JSON.stringify(buildBeacon(actualPort)), 'utf8');
          udpSocket.send(buf, udpPort, '255.255.255.255');
          // PC 에 네트워크가 여러 개면(유선 · Wi-Fi) 대역마다 그 대역에서 닿는 주소를 실어 보낸다
          for (const ip of detectLanIpv4List()) {
            const p3 = extractSubnetPrefix3(ip);
            if (p3) udpSocket.send(Buffer.from(JSON.stringify(buildBeacon(actualPort, ip)), 'utf8'), udpPort, `${p3}.255`);
          }
        } catch {
          // ignore transient network down during router swap
        }
      }, 3000);
      beaconTimer.unref?.();
    }
  }

  // 저장된 설정이 켜져 있으면 외부 접속(중계 연결)을 올린다 (실패해도 매장 안 동작에는 영향 없음)
  await externalAccess.start().catch(() => {});
  // 2-PC 로 연결된 채 다시 켜졌으면 주고받기를 이어 간다
  twoPcSync.start();

  return {
    app,
    port: actualPort,
    domain,
    broadcast,
    listLanIps: detectLanIpv4List,
    udpBeaconActive,
    syncNow: () => twoPcSync.syncNow(),
    async close() {
      twoPcSync.close();
      await externalAccess.close();
      if (beaconTimer) clearInterval(beaconTimer);
      clearInterval(networkWatchTimer);
      if (udpSocket) {
        await new Promise<void>((resolve) => udpSocket!.close(() => resolve()));
      }
      await app.close();
    },
  };
}
