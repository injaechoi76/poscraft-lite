import { z } from 'zod';
import { KdsRoleSchema } from './kds.js';
import { localizeText, ltext, type LocalizedText } from './server-text.js';

/**
 * 원본 POS(포트 3000, 8080, 8090, 8443)와 겹치지 않는 POSCraft Lite 전용 포트 기본값
 */
export const LITE_NETWORK_DEFAULTS = {
  /** 메인 계산대 로컬 허브 HTTP/WebSocket 포트 */
  MAIN_POS_PORT: 4110,
  /** 2-PC 분리형 관리자+DB HTTP/WebSocket 포트 */
  ADMIN_SERVER_PORT: 4120,
  /** 같은 네트워크 기기 무설정 자동 찾기용 UDP 브로드캐스트 포트 */
  DISCOVERY_UDP_PORT: 41234,
  /** 보조/폴백 후보용 기본 끝자리 (실제 설치 시에는 현재 할당된 내 IP를 우선 사용) */
  MAIN_POS_HOST_OCTET: 10,
  /** 분리형 관리자+DB 폴백 후보용 끝자리 */
  ADMIN_DB_HOST_OCTET: 20,
  /** 탐색 프로토콜 매직 문자열 */
  DISCOVERY_MAGIC: 'POSCRAFT_LITE_DISCOVER_V1',
  /** 브라우저/웹뷰/APK 공통 영구 고정 허브 신원 저장 키 */
  PINNED_HUB_STORAGE_KEY: 'poscraft_lite_pinned_hub_v1',
} as const;

export const InstallTopologyModeSchema = z.enum([
  'ALL_IN_ONE', // 한 PC에 계산대 + 관리자 + DB 통합 설치 (현재 내 IP 자동 입력 후 고정 IP 처리)
  'MAIN_POS_ONLY', // 2-PC 분리 중 메인 계산대만 설치 (현재 내 IP 자동 입력 후 고정 IP 처리)
  'ADMIN_DB_ONLY', // 2-PC 분리 중 관리자+DB만 설치 (현재 내 IP 자동 입력 후 고정 IP 처리)
]);
export type InstallTopologyMode = z.infer<typeof InstallTopologyModeSchema>;

/** 설치자/관리자가 전 대역(192.168.* / 10.* / 172.16~31.* / 사내망 등) 직접 수정 가능한 네트워크 설정 스키마 */
export const CustomNetworkConfigSchema = z.object({
  role: InstallTopologyModeSchema.default('ALL_IN_ONE'),
  ipAddress: z.string().default(''),
  subnetMask: z.string().default('255.255.255.0'),
  prefixLength: z.number().int().min(8).max(30).default(24),
  gateway: z.string().default(''),
  dnsPrimary: z.string().default('8.8.8.8'),
  dnsSecondary: z.string().default('1.1.1.1'),
  interfaceAlias: z.string().default(''),
});
export type CustomNetworkConfig = z.infer<typeof CustomNetworkConfigSchema>;

export const ClientDeviceKindSchema = z.enum([
  'MAIN_POS',
  'SUB_POS',
  'KDS_PC',
  'KDS_APK',
  'TABLE_ORDER_APK',
]);
export type ClientDeviceKind = z.infer<typeof ClientDeviceKindSchema>;

/** MAC 주소를 대문자 콜론 표기(예: 'A8:A1:59:12:34:56')로 정규화 */
export function normalizeMacAddress(mac: string): string {
  const hex = mac.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12 || hex === '000000000000') return '';
  return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}:${hex.slice(6, 8)}:${hex.slice(8, 10)}:${hex.slice(10, 12)}`;
}

/** 매장 코드 기반 로컬 mDNS(.local) 호스트명 생성 */
export function buildStoreMdnsHostname(storeCode: string): string {
  const clean = storeCode
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `poscraft-${clean || 'main'}.local`;
}

export const DiscoveryBeaconSchema = z.object({
  magic: z.literal(LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC),
  /** 공유기·랜카드가 바뀌어도 변하지 않는 매장 메인 허브 고유 식별자 */
  hubUid: z.string().default('HUB-DEFAULT'),
  /** 메인 계산대 PC의 유·무선 네트워크 어댑터 하드웨어 MAC 주소 목록 */
  macAddresses: z.array(z.string()).default([]),
  /** 로컬 네트워크 mDNS 호스트명 (예: poscraft-0001-001.local) */
  mdnsHostname: z.string().default('poscraft-main.local'),
  storeCode: z.string(),
  storeName: z.string(),
  country: z.string(),
  mainPosUrl: z.string().url(),
  adminUrl: z.string().url().nullable(),
  version: z.string(),
  kdsRolesAvailable: z.array(KdsRoleSchema),
  timestamp: z.string(),
});
export type DiscoveryBeacon = z.infer<typeof DiscoveryBeaconSchema>;

/**
 * 보조계산대 · KDS · 테이블오더가 최초 연결 시 영구 기억(Pinning)하는 메인 허브 3종 신분증 세트:
 * 1) fixedHubUrl: 평상시 0초 직행 접속용 고정 IP URL
 * 2) hubUid + macAddresses: 공유기 교체로 IP가 바뀌었을 때 우리 매장 서버를 찾아내는 고유 지문
 * 3) mdnsHostname: IP 무관 로컬 도메인명 (.local)
 */
export const PinnedHubIdentitySchema = z.object({
  fixedHubUrl: z.string().url(),
  hubUid: z.string().default(''),
  macAddresses: z.array(z.string()).default([]),
  mdnsHostname: z.string().default(''),
  storeCode: z.string().default(''),
  storeName: z.string().default(''),
  lastVerifiedAt: z.string().default(''),
});
export type PinnedHubIdentity = z.infer<typeof PinnedHubIdentitySchema>;

export type DiscoveryMatchedStage =
  | 'EXPLICIT'
  | 'STAGE1_FIXED_IP'
  | 'STAGE2_MDNS_OR_CANDIDATE'
  | 'STAGE3_SUBNET_IDENTITY_SCAN';

export interface HubDiscoverySuccess {
  hubUrl: string;
  beacon: DiscoveryBeacon;
  matchedStage: DiscoveryMatchedStage;
  ipChangedFromPinned: boolean;
  previousFixedUrl: string | null;
  updatedPin: PinnedHubIdentity;
}

export interface HubConnectionFailureDiagnosis {
  pinnedHubUrl: string | null;
  pinnedStoreName: string | null;
  pinnedHubUid: string | null;
  pinnedMacAddresses: string[];
  clientHostnameOrIp: string | null;
  subnetChangedLikely: boolean;
  /** 시도한 단계별 실패 원인 (한국어 — 예전 화면 호환용) */
  triedStages: string[];
  /** 같은 내용을 번역 가능한 문구로 — 화면은 `localizeText(st, lang)` 으로 보여 준다 */
  triedStageTexts: LocalizedText[];
}

/** IPv4 형식 유효성 검사 (192.168 외 10.x, 172.x 등 모든 유효 IPv4 허용) */
export function isValidIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  return [m[1], m[2], m[3], m[4]].every((oct) => {
    const n = Number(oct);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

export function extractIpv4FromUrl(urlStr: string | null | undefined): string | null {
  if (!urlStr) return null;
  try {
    const u = new URL(urlStr);
    return isValidIpv4(u.hostname) ? u.hostname : null;
  } catch {
    return null;
  }
}

/** 공유기(네트워크) 교체 알림 — 허브가 매장 대역이 바뀐 것을 알아채면 24시간 동안 계산대 · 관리자 웹에 준다 */
export interface NetworkChangeNoticeDto {
  /** 예전 대역 · 지금 대역 (앞 세 자리, 예: 192.168.1) */
  from: string[];
  to: string[];
  detectedAt: string;
  /** 지금 기기가 붙을 계산대 주소 (대역마다) */
  hubUrls: string[];
  /** 설치 때 고른 국가(역할 파일 country, 모르면 매장 국가) — 안내가 부르는 시작 메뉴 바로가기 이름이 이 국가로 정해진다 */
  installCountry: string;
}

export function extractSubnetPrefix3(ip: string | null | undefined): string | null {
  if (!ip || !isValidIpv4(ip)) return null;
  const parts = ip.trim().split('.');
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

/** 서브넷 마스크(예: 255.255.255.0, 255.255.0.0) 또는 숫자 문자열('24')을 CIDR 프리픽스 길이(8~30)로 변환 */
export function subnetMaskToPrefixLength(maskOrPrefix: string): number {
  const trimmed = maskOrPrefix.trim().replace(/^\//, '');
  if (/^\d{1,2}$/.test(trimmed)) {
    const p = Number(trimmed);
    return Math.max(8, Math.min(30, p));
  }
  if (!isValidIpv4(trimmed)) return 24;
  const bits = trimmed
    .split('.')
    .map((o) => Number(o).toString(2).padStart(8, '0'))
    .join('');
  const ones = bits.replace(/0+$/, '');
  if (ones.includes('0')) return 24;
  return Math.max(8, Math.min(30, ones.length));
}

/** CIDR 프리픽스 길이(예: 24, 16)를 점 표기 서브넷 마스크(예: 255.255.255.0)로 변환 */
export function prefixLengthToSubnetMask(prefixLength: number): string {
  const p = Math.max(0, Math.min(32, Math.trunc(prefixLength)));
  const mask = p === 0 ? 0 : (~0 << (32 - p)) >>> 0;
  return [(mask >>> 24) & 255, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join('.');
}

/**
 * 현재 PC의 IPv4 주소에서 대역/게이트웨이를 추출하고 기본 IP를 제안한다.
 * - preserveCurrentHost = true 이면 `.10`으로 강제 변경하지 않고 현재 할당된 내 IP 그대로 반환 (충돌 확률 0%)
 * - preserveCurrentHost = false 이면 역할별 기본 끝자리(`.10` / `.20`) 반환
 */
export function suggestStaticIp(
  currentIpv4: string,
  mode: InstallTopologyMode,
  options: { preserveCurrentHost?: boolean } = {},
): { suggestedIp: string; currentIp: string; subnetPrefix: string; suggestedGateway: string } {
  const clean = currentIpv4.trim();
  const valid = isValidIpv4(clean);
  const match = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})$/.exec(clean);
  const prefix = match && valid ? match[1]! : '192.168.0';
  const lastOctet =
    mode === 'ADMIN_DB_ONLY'
      ? LITE_NETWORK_DEFAULTS.ADMIN_DB_HOST_OCTET
      : LITE_NETWORK_DEFAULTS.MAIN_POS_HOST_OCTET;
  const roleIp = `${prefix}.${lastOctet}`;
  const currentIp = valid ? clean : roleIp;
  return {
    subnetPrefix: prefix,
    currentIp,
    suggestedIp: options.preserveCurrentHost ? currentIp : roleIp,
    suggestedGateway: `${prefix}.1`,
  };
}

/** 비콘 응답이 클라이언트가 기억한 메인 서버 신분증(hubUid 또는 하드웨어 MAC 주소)과 일치하는지 검증 */
export function doesBeaconMatchPinnedIdentity(
  beacon: DiscoveryBeacon,
  pinned?: Partial<PinnedHubIdentity> | null,
): boolean {
  if (!pinned) return true;
  const wantUid = (pinned.hubUid ?? '').trim();
  const wantMacs = (pinned.macAddresses ?? []).map(normalizeMacAddress).filter(Boolean);
  const beaconMacs = (beacon.macAddresses ?? []).map(normalizeMacAddress).filter(Boolean);

  // 아직 신분증(UID/MAC)이 기록되지 않은 초기 연결이면 허용 후 즉시 각인
  if (!wantUid && wantMacs.length === 0) return true;

  // 1순위: DB 영구 고유 ID(hubUid) 일치 (유선 <-> 무선 전환이나 랜카드 교체 시에도 통과!)
  if (wantUid && beacon.hubUid && beacon.hubUid !== 'HUB-DEFAULT' && beacon.hubUid === wantUid) {
    return true;
  }

  // 2순위: 메인 PC 하드웨어 MAC 주소 일치 (DB 초기화 후에도 동일 메인 PC 하드웨어면 통과!)
  if (wantMacs.length > 0 && beaconMacs.some((m) => wantMacs.includes(m))) {
    return true;
  }

  return false;
}

export function buildPinnedIdentityFromBeacon(hubUrl: string, beacon: DiscoveryBeacon): PinnedHubIdentity {
  return {
    fixedHubUrl: hubUrl.replace(/\/+$/, ''),
    hubUid: beacon.hubUid ?? '',
    macAddresses: (beacon.macAddresses ?? []).map(normalizeMacAddress).filter(Boolean),
    mdnsHostname: beacon.mdnsHostname || buildStoreMdnsHostname(beacon.storeCode),
    storeCode: beacon.storeCode,
    storeName: beacon.storeName,
    lastVerifiedAt: new Date().toISOString(),
  };
}

/** 브라우저 / APK WebView 로컬스토리지에서 영구 기억된 허브 신분증 읽기 */
export function loadBrowserPinnedHub(
  storageKey: string = LITE_NETWORK_DEFAULTS.PINNED_HUB_STORAGE_KEY,
): PinnedHubIdentity | null {
  try {
    const g = globalThis as unknown as { localStorage?: { getItem(k: string): string | null } };
    const raw = g.localStorage?.getItem(storageKey);
    if (!raw) return null;
    return PinnedHubIdentitySchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 브라우저 / APK WebView 로컬스토리지에 허브 신분증(Fixed IP + hubUid + MAC + mDNS) 영구 저장 */
export function saveBrowserPinnedHub(
  pin: PinnedHubIdentity,
  storageKey: string = LITE_NETWORK_DEFAULTS.PINNED_HUB_STORAGE_KEY,
): void {
  try {
    const g = globalThis as unknown as { localStorage?: { setItem(k: string, v: string): void } };
    g.localStorage?.setItem(storageKey, JSON.stringify(pin));
  } catch {
    // ignore storage quota errors
  }
}

export function clearBrowserPinnedHub(
  storageKey: string = LITE_NETWORK_DEFAULTS.PINNED_HUB_STORAGE_KEY,
): void {
  try {
    const g = globalThis as unknown as { localStorage?: { removeItem(k: string): void } };
    g.localStorage?.removeItem(storageKey);
  } catch {
    // ignore
  }
}

/** URL 쿼리(?hub=...&hubUid=...&mac=...)에 담긴 QR 페어링 정보를 파싱 */
export function parsePairingQueryParams(searchStr: string): {
  explicitUrl: string | null;
  hintedIdentity: Partial<PinnedHubIdentity> | null;
} {
  const params = new URLSearchParams(searchStr);
  const rawHub = params.get('hub');
  const explicitUrl = rawHub ? rawHub.replace(/\/+$/, '') : null;
  const hubUid = params.get('hubUid') ?? '';
  const macRaw = params.get('mac') ?? '';
  const mdns = params.get('mdns') ?? '';
  const macAddresses = macRaw
    .split(',')
    .map(normalizeMacAddress)
    .filter(Boolean);

  if (!explicitUrl && !hubUid && macAddresses.length === 0 && !mdns) {
    return { explicitUrl: null, hintedIdentity: null };
  }
  return {
    explicitUrl,
    hintedIdentity: {
      ...(explicitUrl ? { fixedHubUrl: explicitUrl } : {}),
      ...(hubUid ? { hubUid } : {}),
      ...(macAddresses.length > 0 ? { macAddresses } : {}),
      ...(mdns ? { mdnsHostname: mdns } : {}),
    },
  };
}

/**
 * 빠른 2단계 후보 URL 목록 생성 (mDNS 도메인 + 로컬호스트 + 대표 사설 대역)
 */
export function buildPrimaryDiscoveryCandidates(
  myIpv4: string | null,
  port: number = LITE_NETWORK_DEFAULTS.MAIN_POS_PORT,
  lastKnownUrl?: string | null,
  mdnsHostname?: string | null,
): string[] {
  const out: string[] = [];
  if (lastKnownUrl) out.push(lastKnownUrl.replace(/\/+$/, ''));
  if (mdnsHostname) out.push(`http://${mdnsHostname.replace(/^https?:\/\//, '').replace(/\/+$/, '')}:${port}`);
  out.push(`http://poscraft-main.local:${port}`);
  if (myIpv4 && isValidIpv4(myIpv4)) {
    out.push(`http://${myIpv4.trim()}:${port}`);
    const { suggestedIp } = suggestStaticIp(myIpv4, 'MAIN_POS_ONLY');
    out.push(`http://${suggestedIp}:${port}`);
  }
  out.push(`http://127.0.0.1:${port}`);
  for (const sub of [
    '192.168.0',
    '192.168.1',
    '192.168.219',
    '172.30.1',
    '10.0.0',
    '10.0.1',
    '172.16.0',
    '192.168.2',
    '192.168.100',
  ]) {
    out.push(`http://${sub}.${LITE_NETWORK_DEFAULTS.MAIN_POS_HOST_OCTET}:${port}`);
  }
  return [...new Set(out)];
}

/**
 * 3단계: 공유기 교체로 IP 끝자리까지 완전히 바뀌었을 때 해당 /24 대역 전체(1~254)를 스캔할 URL 배열 생성
 * (자주 쓰이는 번호대를 앞쪽에 배치하여 체감 탐색 시간을 단축)
 */
export function buildSubnetScanUrls(
  subnetPrefix3: string,
  port: number = LITE_NETWORK_DEFAULTS.MAIN_POS_PORT,
): string[] {
  const priorityOctets = [10, 20, 100, 200, 50, 2, 3, 4, 5, 101, 150, 250];
  const seen = new Set<number>();
  const urls: string[] = [];

  for (const oct of priorityOctets) {
    seen.add(oct);
    urls.push(`http://${subnetPrefix3}.${oct}:${port}`);
  }
  for (let oct = 1; oct <= 254; oct++) {
    if (!seen.has(oct)) {
      urls.push(`http://${subnetPrefix3}.${oct}:${port}`);
    }
  }
  return urls;
}

/**
 * 지정한 시간 뒤 중단되는 AbortSignal.
 * AbortSignal.timeout() 은 Chrome 103+ 라서 구형 Android 시스템 WebView(Chrome 83)에 없다.
 */
function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  // Node(허브·테스트)에서는 이 타이머가 프로세스 종료를 붙잡지 않게 한다
  (timer as unknown as { unref?: () => void }).unref?.();
  return controller.signal;
}

/**
 * 가장 먼저 성공한 결과를 돌려주고, 전부 실패하면 거절한다.
 * Promise.any() 는 Chrome 85+ 라서 구형 Android 시스템 WebView(Chrome 83)에 없다.
 */
function firstFulfilled<T>(promises: readonly Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = promises.length;
    if (pending === 0) {
      reject(new Error('NO_CANDIDATES'));
      return;
    }
    for (const p of promises) {
      p.then(resolve, () => {
        pending -= 1;
        if (pending === 0) reject(new Error('ALL_CANDIDATES_FAILED'));
      });
    }
  });
}

/**
 * 4단계 자동 복구(Self-Healing) 탐색 엔진:
 * - [0순위] 명시적 지정 주소(?hub= 또는 수동 입력)
 * - [1단계] 기억된 Fixed IP 직행 접속 (0.8초) -> 평상시 즉시 통과
 * - [2단계] mDNS(.local) 로컬 도메인 + 기본 후보군 병렬 확인 (hubUid / MAC 검증)
 * - [3단계] 현재 기기 대역(/24 전체 1~254) 병렬 고속 스캔 + 서버 고유 지문(hubUid 또는 MAC) 일치 검증 -> 새 IP로 자동 갱신!
 * - [4단계] 모두 실패 시 null 반환 (상위 diagnoseAndConnectHub 에서 원인 진단 리포트 생성)
 */
export async function discoverMainPosHub(options: {
  explicitUrl?: string | null;
  lastKnownUrl?: string | null;
  pinnedIdentity?: Partial<PinnedHubIdentity> | null;
  currentHostname?: string | null;
  clientLanIps?: readonly string[];
  port?: number;
  timeoutMs?: number;
  enableFullSubnetScan?: boolean;
} = {}): Promise<HubDiscoverySuccess | null> {
  const port = options.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT;
  const timeoutMs = options.timeoutMs ?? 900;
  const pinned = options.pinnedIdentity ?? null;
  const previousFixedUrl = pinned?.fixedHubUrl ?? options.lastKnownUrl ?? null;

  const probeUrl = async (
    baseUrl: string,
    ms: number,
    enforceIdentity: boolean,
  ): Promise<{ hubUrl: string; beacon: DiscoveryBeacon }> => {
    const clean = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${clean}/api/discover`, { signal: timeoutSignal(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const beacon = DiscoveryBeaconSchema.parse(await res.json());
    if (enforceIdentity && !doesBeaconMatchPinnedIdentity(beacon, pinned)) {
      throw new Error('IDENTITY_MISMATCH');
    }
    return { hubUrl: clean, beacon };
  };

  const toSuccess = (
    hit: { hubUrl: string; beacon: DiscoveryBeacon },
    stage: DiscoveryMatchedStage,
  ): HubDiscoverySuccess => {
    const cleanPrev = previousFixedUrl ? previousFixedUrl.replace(/\/+$/, '') : null;
    return {
      hubUrl: hit.hubUrl,
      beacon: hit.beacon,
      matchedStage: stage,
      ipChangedFromPinned: Boolean(cleanPrev && cleanPrev !== hit.hubUrl),
      previousFixedUrl: cleanPrev,
      updatedPin: buildPinnedIdentityFromBeacon(hit.hubUrl, hit.beacon),
    };
  };

  // [0순위] QR 스캔(?hub=) 또는 사용자가 직접 입력한 새 IP 주소 (명시적 변경이므로 신원 강제 없이 새 서버로 각인)
  if (options.explicitUrl) {
    try {
      const hit = await probeUrl(options.explicitUrl, Math.max(timeoutMs, 1200), false);
      return toSuccess(hit, 'EXPLICIT');
    } catch {
      // 명시적 주소도 죽어 있으면 아래 자동 복구 단계로 진입
    }
  }

  // [1단계] 영구 기억된 Fixed IP 직행 접속 (평상시 0.1초 이내 완료)
  const stage1Target = pinned?.fixedHubUrl ?? options.lastKnownUrl ?? null;
  if (stage1Target) {
    try {
      const hit = await probeUrl(stage1Target, Math.min(timeoutMs, 850), true);
      return toSuccess(hit, 'STAGE1_FIXED_IP');
    } catch {
      // Fixed IP 응답 없음 -> 네트워크/공유기 변경 의심, 2단계 진입
    }
  }

  // [2단계] mDNS(.local) 로컬 도메인 + 현재 호스트 후보 병렬 프로브
  const hostIpHint =
    options.currentHostname && isValidIpv4(options.currentHostname) ? options.currentHostname : null;
  const primaryIpHint = options.clientLanIps?.find(isValidIpv4) ?? hostIpHint;
  const stage2Candidates = buildPrimaryDiscoveryCandidates(
    primaryIpHint,
    port,
    null,
    pinned?.mdnsHostname ?? null,
  ).filter((u) => u !== stage1Target?.replace(/\/+$/, ''));

  try {
    const hit = await firstFulfilled(stage2Candidates.map((u) => probeUrl(u, timeoutMs, true)));
    return toSuccess(hit, 'STAGE2_MDNS_OR_CANDIDATE');
  } catch {
    // 2단계 실패 -> 3단계 서브넷 전체 스캔 진입
  }

  // [3단계] 현재 기기 서브넷(/24: 1~254) 고속 배치 스캔 + 서버 고유 ID(hubUid) / 하드웨어 MAC 대조
  if (options.enableFullSubnetScan !== false) {
    const prefixesToScan = new Set<string>();
    for (const ip of options.clientLanIps ?? []) {
      const p = extractSubnetPrefix3(ip);
      if (p) prefixesToScan.add(p);
    }
    const hostPrefix = extractSubnetPrefix3(hostIpHint);
    if (hostPrefix) prefixesToScan.add(hostPrefix);
    const oldPinnedPrefix = extractSubnetPrefix3(extractIpv4FromUrl(previousFixedUrl));
    if (oldPinnedPrefix) prefixesToScan.add(oldPinnedPrefix);

    const batchSize = 36;
    for (const prefix3 of prefixesToScan) {
      const allUrls = buildSubnetScanUrls(prefix3, port).filter(
        (u) => !stage2Candidates.includes(u) && u !== stage1Target?.replace(/\/+$/, ''),
      );
      for (let i = 0; i < allUrls.length; i += batchSize) {
        const chunk = allUrls.slice(i, i + batchSize);
        try {
          const hit = await firstFulfilled(chunk.map((u) => probeUrl(u, 600, true)));
          return toSuccess(hit, 'STAGE3_SUBNET_IDENTITY_SCAN');
        } catch {
          // 다음 36개 묶음 진행
        }
      }
    }
  }

  return null;
}

/**
 * 1~3단계 자동 추적을 수행하고, 모두 실패한 경우 4단계 연결 불가 화면에 표시할 상세 원인 진단 리포트를 반환
 */
export async function diagnoseAndConnectHub(options: {
  explicitUrl?: string | null;
  lastKnownUrl?: string | null;
  pinnedIdentity?: Partial<PinnedHubIdentity> | null;
  currentHostname?: string | null;
  clientLanIps?: readonly string[];
  port?: number;
  timeoutMs?: number;
  enableFullSubnetScan?: boolean;
} = {}): Promise<
  | { ok: true; discovery: HubDiscoverySuccess }
  | { ok: false; diagnosis: HubConnectionFailureDiagnosis }
> {
  const found = await discoverMainPosHub(options);
  if (found) {
    return { ok: true, discovery: found };
  }

  const pinned = options.pinnedIdentity ?? null;
  const pinnedUrl = pinned?.fixedHubUrl ?? options.lastKnownUrl ?? null;
  const pinnedIp = extractIpv4FromUrl(pinnedUrl);
  const clientIp =
    options.clientLanIps?.find(isValidIpv4) ??
    (options.currentHostname && isValidIpv4(options.currentHostname) ? options.currentHostname : null);

  const pinnedPrefix = extractSubnetPrefix3(pinnedIp);
  const clientPrefix = extractSubnetPrefix3(clientIp);
  const subnetChangedLikely = Boolean(pinnedPrefix && clientPrefix && pinnedPrefix !== clientPrefix);

  const triedStageTexts: LocalizedText[] = [];
  if (pinnedUrl) {
    triedStageTexts.push(ltext('net.stage1Failed', { url: pinnedUrl }));
  }
  triedStageTexts.push(ltext('net.stage2Failed', { host: pinned?.mdnsHostname || 'poscraft-main.local' }));
  const identity =
    pinned?.hubUid || (pinned?.macAddresses && pinned.macAddresses.length > 0)
      ? ltext('net.identityUid', { uid: pinned?.hubUid || '-', macs: (pinned?.macAddresses ?? []).join(', ') || '-' })
      : ltext('net.identityBeacon');
  triedStageTexts.push(ltext('net.stage3Failed', { identity }));

  return {
    ok: false,
    diagnosis: {
      pinnedHubUrl: pinnedUrl,
      pinnedStoreName: pinned?.storeName || null,
      pinnedHubUid: pinned?.hubUid || null,
      pinnedMacAddresses: (pinned?.macAddresses ?? []).filter(Boolean),
      clientHostnameOrIp: clientIp ?? options.currentHostname ?? null,
      subnetChangedLikely,
      triedStages: triedStageTexts.map((st) => localizeText(st, 'ko')),
      triedStageTexts,
    },
  };
}
