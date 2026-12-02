import {
  DiscoveryBeaconSchema,
  KDS_ROLES,
  LITE_NETWORK_DEFAULTS,
  buildPinnedIdentityFromBeacon,
  canTransitionKdsState,
  diagnoseAndConnectHub,
  getLanguageOrderForCountry,
  loadBrowserPinnedHub,
  parsePairingQueryParams,
  saveBrowserPinnedHub,
  type HubConnectionFailureDiagnosis,
  type KdsRole,
  type KdsTicketState,
  type PinnedHubIdentity,
  type UiLang,
} from '@poscraft-lite/core';
import { discoverHubNative } from './native-hub';
import { KIOSK_WAKE_EVENT, heartbeatWithKiosk, type KioskHeartbeatReply } from './kiosk-remote';
import { t } from './i18n';

export interface KdsCardItemDto {
  lineId: string;
  productId: string;
  productName: string;
  kitchenName?: string;
  qty: number;
  optionsSummary: string;
  memo: string | null;
  /** 테이블 주문 안의 포장 품목 (서빙 · 주방 화면에 "포장" 표시) */
  takeout?: boolean;
}

export interface KdsBoardCardDto {
  kdsTicketId: string;
  ticketId: string;
  stationCode: string;
  stationName: string;
  cookYn?: boolean;
  warnMin: number;
  lateMin: number;
  roundNo: number;
  state: KdsTicketState;
  serviceType: 'DINE_IN' | 'TAKEOUT';
  channel: string;
  tableId: string | null;
  tableLabel: string | null;
  callNo: number | null;
  isPickupTarget: boolean;
  createdAt: string;
  updatedAt: string;
  items: KdsCardItemDto[];
}

export interface KdsProductDto {
  productId: string;
  name: string;
  nameI18nJson: string;
  stationCode: string;
  soldOutYn: boolean;
}

export interface KdsStationDto {
  stationCode: string;
  name: string;
  cookYn?: boolean;
  warnMin: number;
  lateMin: number;
}

export interface KdsBootstrapDto {
  storeName: string;
  country: string;
  langOrder: readonly UiLang[];
  stations: KdsStationDto[];
  products: KdsProductDto[];
  cards: KdsBoardCardDto[];
  hubUrl: string;
  connectedToHub: boolean;
  pinnedHub?: PinnedHubIdentity | null;
  recoveredFromNewIp?: boolean;
  connectionFailure?: HubConnectionFailureDiagnosis | null;
  /** 계산대 없이 연 미리보기라 견본 주문판을 보여 주는 중 (실제 매장 기기는 늘 false) */
  offlineDemo?: boolean;
}

const STORAGE_HUB_KEY = 'poscraft_lite_kds_hub_url';
const STORAGE_DEV_KEY = 'poscraft_lite_kds_device_id';

const initialPair = parsePairingQueryParams(window.location.search);

let activeHubUrl = (() => {
  if (initialPair.explicitUrl) return initialPair.explicitUrl;
  const pinned = loadBrowserPinnedHub();
  if (pinned?.fixedHubUrl) return pinned.fixedHubUrl;
  return window.localStorage.getItem(STORAGE_HUB_KEY) ?? `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
})();

let online = true;
let beaconPinnedOnce = false;
/** 마지막으로 계산대에서 받은 진짜 주문판 — 끊기면 이것을 그대로(바꿀 수 없게) 보여 준다 */
let lastGoodBoot: KdsBootstrapDto | null = null;
/** 지금 견본 주문판(미리보기)인지 — 견본일 때만 상태 변경을 화면 안에서 흉내 낸다 */
let offlineDemo = false;
/**
 * 실제 매장 기기인지 — APK 이거나, 계산대와 짝지은 적이 있거나(기억한 계산대), 주소를 받아 열었다.
 * 매장 기기는 계산대가 꺼져도 견본 주문 · 가짜 완료를 쓰지 않는다 (견본은 계산대 없이 브라우저로 연 미리보기에서만).
 */
const isStoreDevice = (): boolean =>
  Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) ||
  loadBrowserPinnedHub() !== null ||
  Boolean(initialPair.explicitUrl);

/** 계산대가 꺼져 있으면 바꾸지 않고 알린다 (미리보기 견본은 예외) */
const requireHub = () => {
  if (!offlineDemo) throw new Error(t('err.hubOffline', apiLang));
};
/** 마지막 하트비트의 역할 — 잠금 명령으로 깨울 때 같은 내용으로 보낸다 */
let lastHeartbeatRole: KdsRole | null = null;
const kdsDeviceId = (): string => {
  const devId = window.localStorage.getItem(STORAGE_DEV_KEY) ?? `KDS-${Math.random().toString(36).slice(2, 7)}`;
  window.localStorage.setItem(STORAGE_DEV_KEY, devId);
  return devId;
};

// i18n-ignore-start (단독 미리보기 데모용 견본 데이터 — 화면 문구가 아니라 가짜 주문·상품)
// 단독 미리보기 데모용 폴백 데이터
let demoCards: KdsBoardCardDto[] = [
  {
    kdsTicketId: 'KDS-DEMO-1',
    ticketId: 'TKT-1',
    stationCode: 'HOT',
    stationName: '메인주방',
    warnMin: 10,
    lateMin: 15,
    roundNo: 1,
    state: 'RECEIVED',
    serviceType: 'DINE_IN',
    channel: 'TABLE_ORDER',
    tableId: 'T01',
    tableLabel: '1',
    callNo: null,
    isPickupTarget: false,
    createdAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    items: [
      { lineId: 'L1', productId: 'PRD-01', productName: '로제 떡볶이', qty: 2, optionsSummary: '매운맛, 모짜렐라 치즈', memo: '덜 달게' },
      { lineId: 'L2', productId: 'PRD-03', productName: '참치마요 김밥', qty: 1, optionsSummary: '', memo: null },
    ],
  },
  {
    kdsTicketId: 'KDS-DEMO-2',
    ticketId: 'TKT-2',
    stationCode: 'DRINK',
    stationName: '음료·바',
    warnMin: 5,
    lateMin: 10,
    roundNo: 1,
    state: 'COOKING',
    serviceType: 'TAKEOUT',
    channel: 'MAIN_POS',
    tableId: null,
    tableLabel: null,
    callNo: 24,
    isPickupTarget: true,
    createdAt: new Date(Date.now() - 6 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    items: [{ lineId: 'L3', productId: 'PRD-05', productName: '아이스 아메리카노', qty: 2, optionsSummary: '', memo: null }],
  },
  {
    kdsTicketId: 'KDS-DEMO-3',
    ticketId: 'TKT-3',
    stationCode: 'HOT',
    stationName: '메인주방',
    warnMin: 10,
    lateMin: 15,
    roundNo: 1,
    state: 'DONE',
    serviceType: 'TAKEOUT',
    channel: 'MAIN_POS',
    tableId: null,
    tableLabel: null,
    callNo: 21,
    isPickupTarget: true,
    createdAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    items: [{ lineId: 'L4', productId: 'PRD-02', productName: '순살 크리스피 치킨', qty: 1, optionsSummary: '', memo: null }],
  },
];

let demoProducts: KdsProductDto[] = [
  { productId: 'PRD-01', name: '로제 떡볶이', nameI18nJson: '{}', stationCode: 'HOT', soldOutYn: false },
  { productId: 'PRD-02', name: '순살 크리스피 치킨', nameI18nJson: '{}', stationCode: 'HOT', soldOutYn: false },
  { productId: 'PRD-05', name: '아이스 아메리카노', nameI18nJson: '{}', stationCode: 'DRINK', soldOutYn: false },
];
// i18n-ignore-end

/** 허브 요청에 실어 보내는 현재 화면 언어 (서버가 오류 문구를 이 언어로 돌려준다) */
let apiLang: UiLang = 'ko';
export function setApiLang(lang: UiLang): void {
  apiLang = lang;
}

async function kdsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${activeHubUrl}${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'accept-language': apiLang,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const b = (await res.json()) as { message?: string };
      if (b.message) msg = b.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const kdsApi = {
  roles: KDS_ROLES,

  /**
   * 60초 주기로만 가볍게 호출되는 기기 상태 하트비트 (보드 새로고침과 완전 분리).
   * 키오스크 잠금 상태를 싣고, 관리자 웹 · 사장님앱이 내린 잠그기 · 풀기 명령을 응답으로 받아 실행한다.
   */
  sendHeartbeat(role: KdsRole): void {
    if (!online) return;
    lastHeartbeatRole = role;
    const devId = kdsDeviceId();
    void heartbeatWithKiosk((extra) =>
      kdsFetch<KioskHeartbeatReply>('/api/devices/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
          deviceId: devId,
          deviceKind: 'KDS_PC',
          label: `KDS (${role})`,
          kdsRole: role,
          ...extra,
        }),
      }),
    );
  },

  /** 주문·조리 상태 변경 시 티켓 카드 목록(~2KB)만 초고속 갱신 */
  async fetchBoardOnly(): Promise<KdsBoardCardDto[]> {
    if (!online) return offlineDemo ? [...demoCards] : [...(lastGoodBoot?.cards ?? [])];
    return kdsFetch<KdsBoardCardDto[]>('/api/kds/board');
  },

  async connectAndLoad(role: KdsRole): Promise<KdsBootstrapDto> {
    const fetchAll = async (recoveredFromNewIp = false) => {
      const [boot, rawBeacon] = await Promise.all([
        kdsFetch<{
          storeName: string;
          country: string;
          langOrder: readonly UiLang[];
          stations: KdsStationDto[];
          products: KdsProductDto[];
          cards: KdsBoardCardDto[];
        }>('/api/kds/bootstrap'),
        beaconPinnedOnce ? Promise.resolve(null) : kdsFetch<unknown>('/api/discover').catch(() => null),
      ]);

      let pinnedHub = loadBrowserPinnedHub();
      if (rawBeacon) {
        try {
          const beacon = DiscoveryBeaconSchema.parse(rawBeacon);
          pinnedHub = buildPinnedIdentityFromBeacon(activeHubUrl, beacon);
          saveBrowserPinnedHub(pinnedHub);
          window.localStorage.setItem(STORAGE_HUB_KEY, activeHubUrl);
          beaconPinnedOnce = true;
        } catch {
          // ignore
        }
      }

      online = true;
      offlineDemo = false;
      lastGoodBoot = {
        storeName: boot.storeName,
        country: boot.country,
        langOrder: boot.langOrder,
        stations: boot.stations,
        products: boot.products,
        cards: boot.cards,
        hubUrl: activeHubUrl,
        connectedToHub: true,
        pinnedHub,
        recoveredFromNewIp,
        connectionFailure: null,
        offlineDemo: false,
      };
      return lastGoodBoot;
    };

    try {
      const loaded = await fetchAll(false);
      this.sendHeartbeat(role);
      return loaded;
    } catch {
      const storedPin = loadBrowserPinnedHub();
      const mergedPin: Partial<PinnedHubIdentity> | null =
        storedPin || initialPair.hintedIdentity ? { ...storedPin, ...initialPair.hintedIdentity } : null;

      // APK 면 허브의 자동 찾기 신호(UDP)로 먼저 찾아본다 (브라우저면 아무 일도 하지 않는다)
      const nativeHub = await discoverHubNative();
      const diag = await diagnoseAndConnectHub({
        explicitUrl: new URLSearchParams(window.location.search).get('hub') ?? nativeHub.url,
        lastKnownUrl: window.localStorage.getItem(STORAGE_HUB_KEY),
        pinnedIdentity: mergedPin,
        currentHostname: nativeHub.deviceIp ?? window.location.hostname,
      });

      if (diag.ok) {
        activeHubUrl = diag.discovery.hubUrl;
        beaconPinnedOnce = false;
        saveBrowserPinnedHub(diag.discovery.updatedPin);
        window.localStorage.setItem(STORAGE_HUB_KEY, diag.discovery.hubUrl);
        const recovered = await fetchAll(diag.discovery.ipChangedFromPinned);
        this.sendHeartbeat(role);
        return recovered;
      }

      online = false;
      const forceShowFailure =
        Boolean(mergedPin) || new URLSearchParams(window.location.search).get('unreachable') === '1';

      // 실제 매장 기기: 마지막으로 받은 진짜 주문판을 그대로 두고 "연결 끊김"만 알린다 (견본 주문을 띄우지 않는다)
      if (lastGoodBoot || isStoreDevice()) {
        offlineDemo = false;
        return {
          storeName: lastGoodBoot?.storeName || mergedPin?.storeName || '',
          country: lastGoodBoot?.country ?? 'KR',
          langOrder: lastGoodBoot?.langOrder ?? getLanguageOrderForCountry('KR'),
          stations: lastGoodBoot?.stations ?? [],
          products: lastGoodBoot?.products ?? [],
          cards: lastGoodBoot?.cards ?? [],
          hubUrl: activeHubUrl,
          connectedToHub: false,
          pinnedHub: storedPin,
          recoveredFromNewIp: false,
          connectionFailure: forceShowFailure ? diag.diagnosis : null,
          offlineDemo: false,
        };
      }

      offlineDemo = true;
      return {
        offlineDemo: true,
        // 비어 있으면 화면이 현재 언어의 "연결 끊김" 이름을 보여 준다
        storeName: mergedPin?.storeName || '',
        country: 'KR',
        langOrder: getLanguageOrderForCountry('KR'),
        // i18n-ignore-start (오프라인 미리보기용 견본 코너 이름 — 데이터)
        stations: [
          { stationCode: 'HOT', name: '메인주방', cookYn: true, warnMin: 8, lateMin: 12 },
          { stationCode: 'GRILL', name: '직화 · 야외그릴', cookYn: true, warnMin: 10, lateMin: 15 },
          { stationCode: 'COLD', name: '콜드 · 배식', cookYn: false, warnMin: 6, lateMin: 10 },
        ],
        // i18n-ignore-end
        products: [...demoProducts],
        cards: [...demoCards],
        hubUrl: activeHubUrl,
        connectedToHub: false,
        pinnedHub: storedPin,
        recoveredFromNewIp: false,
        connectionFailure: forceShowFailure ? diag.diagnosis : null,
      };
    }
  },

  async manualConnectHub(rawInputUrl: string, role: KdsRole): Promise<KdsBootstrapDto> {
    const trimmed = rawInputUrl.trim().replace(/\/+$/, '');
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}${trimmed.includes(':') ? '' : `:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`}`;
    const found = await diagnoseAndConnectHub({ explicitUrl: normalized, enableFullSubnetScan: false });
    if (!found.ok) {
      throw new Error(t('err.hubNoResponse', apiLang, { url: normalized }));
    }
    activeHubUrl = found.discovery.hubUrl;
    beaconPinnedOnce = false;
    saveBrowserPinnedHub(found.discovery.updatedPin);
    window.localStorage.setItem(STORAGE_HUB_KEY, activeHubUrl);
    return this.connectAndLoad(role);
  },

  /** 주방 Wi-Fi 일시 끊김에도 자동 재연결되는 경량 WebSocket 구독기 */
  /**
   * 실시간 연결. 끊기면 2.5초마다 다시 붙고(그때의 계산대 주소로), 두 번 연속 못 붙으면 onLost — 화면이 계산대를 다시 찾는다
   * (공유기를 바꿔 계산대 주소가 바뀌었거나 계산대가 꺼진 경우).
   */
  subscribeWs(
    onEvent: (ev: { type: string; payload?: unknown }) => void,
    onReconnected?: () => void,
    onLost?: () => void,
  ): () => void {
    let ws: WebSocket | null = null;
    let closedByCaller = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let hadFirstOpen = false;
    let failsInRow = 0;

    const connect = () => {
      if (closedByCaller) return;
      try {
        ws = new WebSocket(activeHubUrl.replace(/^http/, 'ws') + '/ws');
        ws.onopen = () => {
          failsInRow = 0;
          if (hadFirstOpen) {
            onReconnected?.();
          }
          hadFirstOpen = true;
        };
        ws.onmessage = (e) => {
          try {
            const ev = JSON.parse(String(e.data)) as { type: string; payload?: unknown };
            // 관리자 웹 · 사장님앱이 이 기기에 잠금 명령을 냈다 — 하트비트를 바로 보내 명령을 받아 온다
            if (ev.type === KIOSK_WAKE_EVENT) {
              if ((ev.payload as { deviceId?: string } | undefined)?.deviceId === kdsDeviceId() && lastHeartbeatRole) kdsApi.sendHeartbeat(lastHeartbeatRole);
              return;
            }
            onEvent(ev);
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (closedByCaller) return;
          failsInRow += 1;
          if (failsInRow >= 2) {
            failsInRow = 0;
            onLost?.();
          }
          reconnectTimer = setTimeout(connect, 2500);
        };
      } catch {
        if (!closedByCaller) {
          reconnectTimer = setTimeout(connect, 3500);
        }
      }
    };

    connect();

    return () => {
      closedByCaller = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  },

  /** `fromState` = 이 화면이 보고 누른 상태. 계산대가 지금 상태와 다르면 거절한다 (옛 화면의 버튼이 다른 화면의 처리를 되돌리지 않게) */
  async transition(kdsTicketId: string, toState: KdsTicketState, actorRole: KdsRole, fromState?: KdsTicketState) {
    if (online) {
      return kdsFetch(`/api/kds/tickets/${kdsTicketId}/transition`, {
        method: 'POST',
        body: JSON.stringify({ toState, actorRole, fromState }),
      });
    }
    requireHub();
    const target = demoCards.find((c) => c.kdsTicketId === kdsTicketId);
    if (!target) throw new Error(t('err.ticketNotFound', apiLang));
    if (!canTransitionKdsState(target.state, toState, actorRole)) {
      throw new Error(t('err.transitionDenied', apiLang, { role: actorRole }));
    }
    target.state = toState;
    target.updatedAt = new Date().toISOString();
  },

  async toggleSoldOut(productId: string, soldOutYn: boolean) {
    if (online) {
      return kdsFetch(`/api/catalog/products/${productId}/sold-out`, {
        method: 'PATCH',
        body: JSON.stringify({ soldOutYn, source: 'KDS' }),
      });
    }
    requireHub();
    demoProducts = demoProducts.map((p) => (p.productId === productId ? { ...p, soldOutYn } : p));
  },
};
