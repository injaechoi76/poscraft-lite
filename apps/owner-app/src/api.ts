import { PLAY, displayHub } from '../../../tools/android/owner/flavor';
import { clearCredentials, loginCredential, suspendCredential } from './owner-native';
import {
  DiscoveryBeaconSchema,
  LITE_NETWORK_DEFAULTS,
  buildPinnedIdentityFromBeacon,
  clearBrowserPinnedHub,
  diagnoseAndConnectHub,
  loadBrowserPinnedHub,
  parsePairingQueryParams,
  saveBrowserPinnedHub,
  type HubConnectionFailureDiagnosis,
  type OwnerApprovalKind,
  type OwnerApprovalRequestDto,
  type OwnerStorePrefs,
  type PinnedHubIdentity,
  type UiLang,
} from '@poscraft-lite/core';
import { discoverHubNative } from './native-hub';
import { probeRelay, takeLaunchLink } from './owner-native';
import { forgetRelay, isBundledApkPage, openExternal, parseExternalLink, savedRelayOrigin } from './remote-access';
import { t } from './i18n';

export interface PinAuth {
  empNo: string;
  pin: string;
}

export type KioskActionDto = 'lock' | 'unlock' | 'releaseDeviceOwner' | 'update';

/** 기기별 키오스크 잠금 상태 (허브 device-kiosk.ts 의 DeviceKioskRowDto) */
export interface DeviceKioskRow {
  deviceId: string;
  label: string;
  deviceKind: string;
  ipAddress: string | null;
  kdsRole: string | null;
  tableId: string | null;
  lastSeenAt: string;
  appVersion?: string | null;
  kiosk: { available: boolean; isDeviceOwner: boolean; locked: boolean; wantsLock: boolean } | null;
  pending: { action: KioskActionDto } | null;
  lastResult: { action: KioskActionDto; ok: boolean; error: string | null } | null;
}

export interface TabletScanRow {
  ip: string;
  label: string | null;
  kdsRole: string | null;
  tableId: string | null;
}

export interface TabletProbeDto {
  ip: string;
  model: string | null;
  android: string | null;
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

export interface OwnerAuthUser {
  employeeId: string;
  empNo: string;
  name: string;
  title: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  menuPermissions: string[];
  uiLang: string;
}

export interface OwnerAlertDto {
  id: string;
  code: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  title: string;
  body: string;
  actionTab: 'TODAY' | 'APPROVALS' | 'SOLDOUT' | 'SALES' | 'STORE';
  createdAt: string;
  /** 내용 표시(화면 언어와 무관) — 배지가 본 알림과 내용이 바뀐 알림을 가린다 */
  changeKey: string;
  /** 반품 알림의 세부 내용 (최근 것부터) */
  refunds?: { refundId: string; receiptNo: number; amount: number; reason: string; employeeName: string; refundedAt: string; items: { name: string; qty: number }[] }[];
  /** KDS 지연 알림의 세부 내용 */
  lateTickets?: { kdsTicketId: string; stationName: string; label: string | null; waitedMin: number; items: { name: string; qty: number }[] }[];
}

export interface OwnerBootstrapDto {
  storeCode: string;
  storeName: string;
  country: string;
  currency: string;
  currencySymbol: string;
  langOrder: readonly UiLang[];
  paymentTestMode: string;
  serverTime: string;
  today: {
    approvalPush?: boolean;
    saleDate: string;
    dayStatus: string;
    netSales: number;
    grossSales: number;
    discountTotal: number;
    refundCount: number;
    refundTotal: number;
    receiptCount: number;
    averageTicket: number;
    yesterdayNetSales: number;
    openTableCount: number;
    waitingKdsCount: number;
    lateKdsCount: number;
    expectedDrawerCash: number;
    byTender: { tenderKind: string; count: number; amount: number }[];
    byHour: { hour: number; receiptCount: number; netSales: number }[];
  };
  monthlyGoal: {
    targetAmount: number;
    achievedNetSales: number;
    progressPct: number;
    remainingDays: number;
    neededPerDay: number;
  };
  monthSalesSummary: {
    byProductTop: {
      productId: string;
      code: string;
      productName: string;
      categoryName: string;
      qty: number;
      netAmount: number;
      abcGrade: string;
      sharePct: number;
    }[];
    byTender: { tenderKind: string; count: number; amount: number; refundAmount: number; netAmount: number }[];
    taxReport: {
      yearMonth: string;
      receiptCount: number;
      taxableSupply: number;
      taxFreeAmount: number;
      serviceCharge: number;
      taxAmount: number;
      cashReceiptCount: number;
      cashReceiptAmount: number;
      netAmount: number;
    }[];
  };
  status: {
    devices: {
      deviceId: string;
      deviceKind: string;
      label: string;
      kdsRole: string | null;
      tableId: string | null;
      ipAddress: string | null;
      lastSeenAt: string;
      /** 지금 연결됨 (하트비트가 3분 안에 옴) */
      online: boolean;
    }[];
    workingNow: {
      attendanceId: string;
      empNo: string;
      employeeName: string;
      clockIn: string;
    }[];
    quality: {
      cancelRatePct: number;
      kdsDelayRatePct: number;
      refundCount: number;
    };
    prefs: OwnerStorePrefs;
  };
  alerts: OwnerAlertDto[];
  approvals: OwnerApprovalRequestDto[];
  catalog: {
    categories: { categoryId: string; name: string; nameI18nJson: string }[];
    products: {
      productId: string;
      code: string;
      categoryId: string;
      name: string;
      nameI18nJson: string;
      price: number;
      stationCode: string;
      soldOutYn: boolean;
    }[];
    optionGroups: {
      groupId: string;
      name: string;
      nameI18nJson: string;
      itemsJson: string;
    }[];
  };
  hubUrl: string;
  connectedToHub: boolean;
  pinnedHub?: PinnedHubIdentity | null;
  connectionFailure?: HubConnectionFailureDiagnosis | null;
}

const HUB_KEY = 'poscraft_lite_owner_hub_url';
const BIO_SAVED_USER_KEY = 'poscraft_lite_owner_bio_user';
const SESSION_KEY = 'poscraft_lite_owner_session';
/** 허브가 세션을 더는 받지 않을 때(허브 재시작 · 만료 · 퇴사 처리) 화면에 알리는 이벤트 */
export const OWNER_SESSION_ENDED_EVENT = 'poscraft-lite-owner-session-ended';
export const delivery = () => (window as unknown as {
  PlayDelivery?: { postMessage(s: string): void; onmessage: ((event: MessageEvent<string>) => void) | null };
}).PlayDelivery;

/** 사장님앱 PIN 로그인 세션 토큰. 빠른 재진입을 위해 이 기기에 보관하고, 유효한지는 허브가 요청마다 확인한다 */
let sessionToken: string | null = window.localStorage.getItem(SESSION_KEY);
const setSessionToken = (token: string | null) => {
  if (PLAY && token !== sessionToken) delivery()?.postMessage('reset');
  sessionToken = token;
  if (token) window.localStorage.setItem(SESSION_KEY, token);
  else window.localStorage.removeItem(SESSION_KEY);
};

const initialPair = parsePairingQueryParams(window.location.search);
export const remotePlay = PLAY && location.protocol === 'https:' && location.hostname.endsWith('.workers.dev');

let hubUrl = (() => {
  if (remotePlay) return location.origin;
  if (!PLAY && initialPair.explicitUrl) return initialPair.explicitUrl;
  // 외부 주소(https) 로 연 사장님 화면은 그 주소가 곧 허브다 — 등록 직후처럼 ?hub= 없이 열려도 같은 주소로 부른다
  if (window.location.protocol === 'https:' && window.location.hostname !== 'localhost') return window.location.origin;
  const pinned = loadBrowserPinnedHub();
  if (pinned?.fixedHubUrl) return pinned.fixedHubUrl;
  return window.localStorage.getItem(HUB_KEY) ?? `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
})();

/** 허브 요청에 실어 보내는 현재 화면 언어 (서버가 오류 문구를 이 언어로 돌려준다) */
let apiLang: UiLang = 'ko';
export function setApiLang(lang: UiLang): void {
  apiLang = lang;
}

function resetChangedLanHub(next: ReturnType<typeof buildPinnedIdentityFromBeacon>) {
  void clearCredentials().catch(() => {});
  // The old IP may already point to a different store. Never send a logout token there.
  setSessionToken(null);
  delivery()?.postMessage('reset');
  localStorage.removeItem(BIO_SAVED_USER_KEY);
  localStorage.removeItem('poscraft.owner.seenAlerts');
  forgetRelay();
  hubUrl = next.fixedHubUrl;
  saveBrowserPinnedHub(next);
  localStorage.setItem(HUB_KEY, hubUrl);
  window.dispatchEvent(new Event(OWNER_SESSION_ENDED_EVENT));
  window.location.replace(window.location.pathname + '?stay=1');
}

async function verifyPlayLan(url: string, requiresPinned = !!sessionToken) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  const response = await fetch(url + '/api/discover', {
    cache: 'no-store', redirect: 'error', credentials: 'omit', signal: controller.signal,
  }).finally(() => clearTimeout(timer));
  if (!response.ok) throw Error('OFFLINE');
  const beacon = DiscoveryBeaconSchema.parse(await response.json());
  const pin = loadBrowserPinnedHub();
  const next = buildPinnedIdentityFromBeacon(url, beacon);
  if ((pin && (pin.fixedHubUrl !== url || pin.hubUid !== next.hubUid || pin.storeCode !== next.storeCode))
      || (requiresPinned && (!pin || !next.hubUid || next.hubUid === 'HUB-DEFAULT'))) {
    resetChangedLanHub(next);
    throw Object.assign(Error('STAFF_LOGIN_REQUIRED'), { status: 401 });
  }
  saveBrowserPinnedHub(next);
}

async function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  if (remotePlay && hubUrl !== location.origin) throw Error('ORIGIN');
  const sentToken = sessionToken;
  const sentHub = hubUrl;
  if (PLAY && !remotePlay && (sentToken || path === '/api/owner/login')) {
    await verifyPlayLan(sentHub, !!sentToken);
    if (sentHub !== hubUrl || (path !== '/api/auth/logout' && sentToken !== sessionToken)) throw Object.assign(Error('SESSION_CHANGED'), { status: 401 });
  }
  const res = await fetch(`${hubUrl}${path}`, {
    ...(PLAY ? { redirect: 'error', cache: 'no-store' } as const : {}),
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'accept-language': apiLang,
      ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (PLAY && (sentHub !== hubUrl || sentToken !== sessionToken)) throw Object.assign(Error('SESSION_CHANGED'), { status: 401 });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code = '';
    try {
      const b = (await res.json()) as { message?: string; code?: string };
      if (b.message) msg = b.message;
      if (b.code) code = b.code;
    } catch {
      // ignore
    }
    if (res.status === 401 && code === 'STAFF_LOGIN_REQUIRED' && sentToken && sentToken === sessionToken) {
      setSessionToken(null);
      window.dispatchEvent(new Event(OWNER_SESSION_ENDED_EVENT));
    }
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = code;
    throw err;
  }
  return (await res.json()) as T;
}

export const ownerApi = {
  getHubUrl: () => hubUrl,

  getSavedBiometricUser(): OwnerAuthUser | null {
    try {
      const raw = window.localStorage.getItem(BIO_SAVED_USER_KEY);
      const saved = raw ? JSON.parse(raw) : null;
      return saved?.site === hubUrl && saved?.account ? saved.user as OwnerAuthUser : null;
    } catch {
      return null;
    }
  },

  saveBiometricUser(user: OwnerAuthUser | null, account?: string) {
    if (!user) {
      window.localStorage.removeItem(BIO_SAVED_USER_KEY);
      return;
    }
    window.localStorage.setItem(BIO_SAVED_USER_KEY, JSON.stringify({ user, site: hubUrl, account }));
  },

  /** 관리자 웹과 같은 계정 ID + 비밀번호로 로그인 (사장님앱 PIN 로그인은 없다) */
  async login(loginId: string, password: string): Promise<OwnerAuthUser> {
    const res = await ownerFetch<{ ok: boolean; owner: OwnerAuthUser; sessionToken?: string }>('/api/owner/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: loginId.trim(), password }),
    });
    setSessionToken(res.sessionToken ?? null);
    return res.owner;
  },
  async loginBiometric(title: string): Promise<OwnerAuthUser> {
    const site = hubUrl;
    const saved = JSON.parse(localStorage.getItem(BIO_SAVED_USER_KEY) ?? 'null');
    if (!saved?.account || saved.site !== site) throw Error('PASSWORD_LOGIN_REQUIRED');
    if (new URL(site).protocol === 'http:') await verifyPlayLan(site);
    const result = await loginCredential(site, saved.account, title);
    if (hubUrl !== site) throw Error('SESSION_CHANGED');
    setSessionToken(result.sessionToken);
    return result.owner as OwnerAuthUser;
  },
  async registerApprovalPush(grant: string) {
    const current = sessionToken;
    if (!current) return false;
    const result = await ownerFetch<{ok: boolean}>('/api/owner/prefs', {
      method: 'PUT', body: JSON.stringify({ approvalPush: grant }),
    });
    return result.ok && current === sessionToken;
  },

  // ── 태블릿 관리 (매장 와이파이 안에서만 — 외부 주소로 열면 허브가 LAN_ONLY 로 거절한다) ──
  /** 외부 접속 주소(https)로 열려 있는지 — 태블릿 관리는 같은 공유기에서만 된다 */
  isExternalHub: () => /^https:/i.test(hubUrl),

  /** 계산대가 가진 앱 최신 버전 (매장 공유기 안에서만 — 외부 접속에는 열려 있지 않다) */
  async listApkLatest(): Promise<{ file: string; versionName: string }[]> {
    if (PLAY) throw new Error('UNSUPPORTED');
    return (await ownerFetch<{ apps: { file: string; versionName: string }[] }>('/api/apk/latest')).apps;
  },

  async listDeviceKiosk(): Promise<DeviceKioskRow[]> {
    if (PLAY) throw new Error('UNSUPPORTED');
    return (await ownerFetch<{ devices: DeviceKioskRow[] }>('/api/owner/devices/kiosk')).devices;
  },

  /** 기기 하나에 잠그기 · 풀기 · 기기 소유자 해제 (풀기 · 해제는 설정 권한 PIN) */
  /** 기기 기록 지우기 (오래된 · 바뀐 기기) */
  async deleteDevice(deviceId: string): Promise<void> {
    if (PLAY) throw new Error('UNSUPPORTED');
    await ownerFetch(`/api/owner/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  },

  async sendKioskCommand(deviceId: string, action: KioskActionDto, auth?: PinAuth): Promise<void> {
    if (PLAY) throw new Error('UNSUPPORTED');
    await ownerFetch(`/api/owner/devices/${encodeURIComponent(deviceId)}/kiosk`, { method: 'POST', body: JSON.stringify({ action, ...(auth ? { auth } : {}) }) });
  },

  /** 같은 공유기에서 무선 디버깅(5555)이 열린 태블릿 찾기 — 찾기는 계산대(허브)가 한다 */
  async scanTablets(auth?: PinAuth): Promise<TabletScanRow[]> {
    if (PLAY) throw new Error('UNSUPPORTED');
    return (await ownerFetch<{ devices: TabletScanRow[] }>('/api/owner/tablets/scan', { method: 'POST', body: JSON.stringify({ auth }) })).devices;
  },

  async probeTablet(auth: PinAuth | undefined, ip: string): Promise<TabletProbeDto> {
    if (PLAY) throw new Error('UNSUPPORTED');
    return ownerFetch('/api/owner/tablets/probe', { method: 'POST', body: JSON.stringify({ auth, ip }) });
  },

  async setupTablet(body: {
    auth?: PinAuth;
    ip: string;
    app: 'kds' | 'table-order';
    kdsRole?: string;
    tableId?: string;
    setHome: boolean;
    deviceOwner: boolean;
  }): Promise<TabletSetupStepDto[]> {
    if (PLAY) throw new Error('UNSUPPORTED');
    return (await ownerFetch<{ steps: TabletSetupStepDto[] }>('/api/owner/tablets/setup', { method: 'POST', body: JSON.stringify(body) })).steps;
  },

  /** 테이블오더 태블릿에 지정할 테이블 목록 */
  async listTables(): Promise<{ tableId: string; label: string }[]> {
    if (PLAY) throw new Error('UNSUPPORTED');
    const boot = await ownerFetch<{ tables?: { tableId: string; label: string }[] }>('/api/store/bootstrap');
    return (boot.tables ?? []).map((tb) => ({ tableId: tb.tableId, label: tb.label }));
  },

  /** 이 기기에 보관한 로그인 세션을 허브가 아직 받아 주는지 (PIN 없는 빠른 재진입에 쓴다) */
  async hasLiveSession(): Promise<boolean> {
    if (!sessionToken) return false;
    return ownerFetch('/api/owner/bootstrap').then(
      () => true,
      () => false,
    );
  },

  /** 허브의 세션을 끝내고 이 기기에 보관한 토큰을 지운다 */
  async logout(): Promise<void> {
    void suspendCredential();
    if (PLAY) delivery()?.postMessage('reset');
    const pending = sessionToken ? ownerFetch('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {}) : Promise.resolve();
    setSessionToken(null);
    await pending;
  },

  async loadBootstrap(): Promise<OwnerBootstrapDto> {
    const fetchLive = async (): Promise<OwnerBootstrapDto> => {
      const [boot, rawBeacon] = await Promise.all([
        ownerFetch<Omit<OwnerBootstrapDto, 'hubUrl' | 'connectedToHub'>>('/api/owner/bootstrap'),
        PLAY && !remotePlay ? null : ownerFetch<unknown>('/api/discover').catch(() => null),
      ]);
      let pinnedHub = loadBrowserPinnedHub();
      if (rawBeacon) {
        try {
          const beacon = DiscoveryBeaconSchema.parse(rawBeacon);
          pinnedHub = buildPinnedIdentityFromBeacon(hubUrl, beacon);
          saveBrowserPinnedHub(pinnedHub);
          window.localStorage.setItem(HUB_KEY, hubUrl);
        } catch {
          // ignore
        }
      }
      return {
        ...boot,
        hubUrl,
        connectedToHub: true,
        pinnedHub,
        connectionFailure: null,
      };
    };

    try {
      return await fetchLive();
    } catch (e) {
      // 허브에는 닿았지만 로그인·권한 문제로 거절된 것이면 허브 찾기를 다시 하지 않는다
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403) throw e;
      if (PLAY && hubUrl.startsWith('https://')) throw e;
      const storedPin = loadBrowserPinnedHub();
      // APK 면 허브의 자동 찾기 신호(UDP)로 먼저 찾아본다 (브라우저면 아무 일도 하지 않는다)
      const nativeHub = await discoverHubNative();
      const diag = await diagnoseAndConnectHub({
        explicitUrl: PLAY ? nativeHub.url : new URLSearchParams(window.location.search).get('hub') ?? nativeHub.url,
        lastKnownUrl: window.localStorage.getItem(HUB_KEY),
        pinnedIdentity: storedPin,
        currentHostname: nativeHub.deviceIp ?? window.location.hostname,
      });
      if (diag.ok) {
        if (PLAY && (diag.discovery.hubUrl !== hubUrl ||
          (storedPin && (diag.discovery.updatedPin.hubUid !== storedPin.hubUid ||
            diag.discovery.updatedPin.storeCode !== storedPin.storeCode)))) {
          resetChangedLanHub(diag.discovery.updatedPin);
          throw Object.assign(Error('STAFF_LOGIN_REQUIRED'), { status: 401 });
        }
        hubUrl = diag.discovery.hubUrl;
        saveBrowserPinnedHub(diag.discovery.updatedPin);
        window.localStorage.setItem(HUB_KEY, diag.discovery.hubUrl);
        return await fetchLive();
      }
      throw Object.assign(new Error(t('err.hubUnreachable', apiLang)), { diagnosis: diag.diagnosis });
    }
  },

  /**
   * APK 를 켰을 때 한 번: 같은 공유기에서 계산대를 찾으면 직결하고, 못 찾으면 저장해 둔 외부 주소 화면으로 넘어간다.
   * 'REMOTE' 면 화면이 곧 바뀐다. 브라우저나 외부 주소 화면에서는 아무것도 하지 않는다('NONE').
   */
  async prepareApkConnection(): Promise<'LAN' | 'REMOTE' | 'NONE' | 'UNPAIRED' | 'OFFLINE' | 'STORE_OFFLINE'> {
    if (!isBundledApkPage()) return 'NONE';
    // 외부 주소 화면에서 휴대폰 [뒤로]로 돌아왔다(네이티브가 ?stay=1 로 연다) — 다시 넘기지 않고 로그인 화면에 머문다
    const params = new URLSearchParams(window.location.search);
    if (PLAY && params.get('reset') === '1') await this.disconnectPlay();
    if (params.get('stay') === '1') {
      window.history.replaceState(null, '', window.location.pathname);
      return 'NONE';
    }
    // 등록 QR 로 앱이 열렸으면 그 등록 링크부터 (🔗 서버 칸에 붙여 넣은 것과 같다)
    const launched = parseExternalLink((await takeLaunchLink()) ?? '');
    if (launched?.pairPath) {
      if (PLAY) await this.disconnectPlay();
      openExternal(launched);
      return 'REMOTE';
    }
    const nativeHub = PLAY && savedRelayOrigin() ? { url: null } : await discoverHubNative();
    if (PLAY && !savedRelayOrigin() && (nativeHub.url || sessionToken)) {
      try {
        await verifyPlayLan((nativeHub.url || hubUrl).replace(/\/+$/, ''));
      } catch {
        return 'OFFLINE';
      }
    }
    if (nativeHub.url) {
      hubUrl = nativeHub.url.replace(/\/+$/, '');
      window.localStorage.setItem(HUB_KEY, hubUrl);
      return 'LAN';
    }
    const relay = savedRelayOrigin();
    if (!relay) return 'NONE';
    // 등록이 안 된(또는 해제된) 휴대폰이 외부 주소로 넘어가면 "등록되지 않은 기기" 화면에서 돌아올 길이 없다 — 먼저 확인한다
    const status = await probeRelay(relay);
    if (status === 401 || status === 403) {
      forgetRelay();
      return 'UNPAIRED';
    }
    if (status === -1) return 'OFFLINE';
    // 503 = 매장 PC(계산대)가 꺼져 있거나 중계에 아직 붙지 않았다 — 외부 주소의 "매장 PC 꺼짐" 화면으로 넘기면
    // 앱으로 돌아올 길이 없으므로, 로그인 화면에 머물러 안내하고 [다시 연결]을 둔다
    if (status === 503) return 'STORE_OFFLINE';
    openExternal({ origin: relay, pairPath: null });
    return 'REMOTE';
  },

  /** 'REMOTE' 면 외부 주소(또는 1회용 등록 링크)로 화면을 넘겼다 */
  async setManualHubUrl(inputUrl: string): Promise<'LAN' | 'REMOTE'> {
    await clearCredentials();
    this.saveBiometricUser(null);
    if (PLAY) {
      await this.disconnectPlay();
      if (remotePlay) {
        delivery()?.postMessage('local');
        return 'REMOTE';
      }
    }
    const external = parseExternalLink(inputUrl);
    if (external) {
      openExternal(external);
      return 'REMOTE';
    }
    const trimmed = inputUrl.trim().replace(/\/+$/, '');
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}${trimmed.includes(':') ? '' : `:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`}`;
    if (PLAY && !/^http:\/\/[\w.:-]+$/i.test(normalized)) throw Error(t('err.hubNoResponse', apiLang, { url: displayHub(normalized) }));
    const check = await diagnoseAndConnectHub({ explicitUrl: normalized, enableFullSubnetScan: false });
    if (!check.ok) {
      throw new Error(t('err.hubNoResponse', apiLang, { url: displayHub(normalized) }));
    }
    hubUrl = check.discovery.hubUrl;
    saveBrowserPinnedHub(check.discovery.updatedPin);
    window.localStorage.setItem(HUB_KEY, hubUrl);
    if (PLAY) window.location.reload();
    return 'LAN';
  },
  async disconnectPlay() {
    if (!PLAY) return;
    await this.logout();
    this.saveBiometricUser(null);
    clearBrowserPinnedHub();
    forgetRelay();
    localStorage.removeItem(HUB_KEY);
    localStorage.removeItem('poscraft.owner.seenAlerts');
  },

  async toggleSoldOut(productId: string, soldOutYn: boolean, actorName: string): Promise<void> {
    await ownerFetch(`/api/catalog/products/${encodeURIComponent(productId)}/sold-out`, {
      method: 'PATCH',
      body: JSON.stringify({ soldOutYn, actorName, source: 'OWNER_APP' }),
    });
  },

  async decideApproval(approvalId: string, decision: 'APPROVED' | 'REJECTED', decidedBy: string): Promise<OwnerApprovalRequestDto> {
    return ownerFetch<OwnerApprovalRequestDto>(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, decidedBy }),
    });
  },

  async createSampleApprovalRequest(kind: OwnerApprovalKind, title: string, amount: number): Promise<OwnerApprovalRequestDto> {
    return ownerFetch<OwnerApprovalRequestDto>('/api/approvals/request', {
      method: 'POST',
      // i18n-ignore-start (테스트 요청으로 허브에 저장되는 견본 데이터 — 화면 문구가 아니다)
      body: JSON.stringify({
        kind,
        title,
        detail: '계산대에서 점주 원격 승인을 요청했습니다 (60초 제한)',
        amount,
        requestedBy: '박캐셔 (POS 01)',
        tableLabel: '1',
      }),
      // i18n-ignore-end
    });
  },

  async saveOwnerPrefs(prefs: OwnerStorePrefs): Promise<OwnerStorePrefs> {
    return ownerFetch<OwnerStorePrefs>('/api/owner/prefs', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
  },

  subscribeWs(onEvent: (ev: { type: string; payload?: unknown }) => void): () => void {
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(hubUrl.replace(/^http/, 'ws') + '/ws');
      ws.onmessage = (msg) => {
        try {
          onEvent(JSON.parse(String(msg.data)) as { type: string; payload?: unknown });
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
    return () => ws?.close();
  },
};
