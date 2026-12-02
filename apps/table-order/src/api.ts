import {
  DEFAULT_ADS_CONFIG,
  DiscoveryBeaconSchema,
  LITE_NETWORK_DEFAULTS,
  buildPinnedIdentityFromBeacon,
  calculateBill,
  diagnoseAndConnectHub,
  getCountryProfile,
  getLanguageOrderForCountry,
  loadBrowserPinnedHub,
  parsePairingQueryParams,
  parseTableOrderConfig,
  saveBrowserPinnedHub,
  type BillBreakdown,
  type HubConnectionFailureDiagnosis,
  type PaymentTestMode,
  type PinnedHubIdentity,
  type ProductTaxCategory,
  type StoreAdsConfig,
  type TableOrderConfig,
  type TaxProfilePreset,
  type TenderKind,
  type UiLang,
} from '@poscraft-lite/core';
import { discoverHubNative } from './native-hub';
import { KIOSK_WAKE_EVENT, heartbeatWithKiosk, type KioskHeartbeatReply } from './kiosk-remote';
import { t } from './i18n';

export interface TableCategoryDto {
  categoryId: string;
  code?: string;
  name: string;
  nameI18nJson: string;
}

export interface TableOptionItemDto {
  itemId: string;
  name: string;
  nameI18n?: Record<string, string>;
  extraPrice: number;
  soldOutYn?: boolean;
}

export interface TableOptionGroupDto {
  groupId: string;
  name: string;
  nameI18nJson?: string;
  requiredYn: boolean;
  multiSelectYn: boolean;
  minSelect?: number;
  maxSelect?: number;
  itemsJson: string;
}

export interface TableProductDto {
  productId: string;
  code?: string;
  categoryId: string;
  name: string;
  nameI18nJson: string;
  description?: string;
  descriptionI18nJson?: string;
  price: number;
  taxCategory: string;
  imageUrl?: string | null;
  imagesJson?: string;
  labelsJson?: string;
  channelVisibilityJson?: string;
  maxQtyPerOrder?: number | null;
  optionGroupIdsJson: string;
  soldOutYn: boolean;
}

export interface DiningTableInfoDto {
  tableId: string;
  zoneName: string;
  label: string;
  seats: number;
}

export interface TableOrderHistoryDto {
  ticket: { ticketId: string; tableId: string | null; guestCount: number };
  lines: {
    lineId: string;
    productName: string;
    unitPrice: number;
    optionExtraPrice: number;
    optionsSummary: string;
    qty: number;
    roundNo: number;
    status: string;
    /** 포장해 가는 품목 */
    takeoutYn?: boolean;
    /** 계산대에서 먼저 결제한 품목 */
    paidReceiptId?: string | null;
  }[];
  bill: BillBreakdown;
  /** 먼저 결제한 금액 · 남은 금액 (계산대에서 골라서 결제한 경우) */
  paidAmount?: number;
  remainingAmount?: number;
}

export interface TableOrderBootstrapDto {
  storeName: string;
  country: string;
  currencySymbol: string;
  langOrder: readonly UiLang[];
  activeTaxPreset: TaxProfilePreset;
  adsConfig: StoreAdsConfig;
  paymentTestMode: PaymentTestMode;
  paymentConfigJson: string;
  tableOrderConfig: TableOrderConfig;
  memoPresets: string[];
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙이는지 (관리자 웹 설정) */
  takeoutServiceCharge: boolean;
  categories: TableCategoryDto[];
  optionGroups: TableOptionGroupDto[];
  products: TableProductDto[];
  tables: DiningTableInfoDto[];
  hubUrl: string;
  connectedToHub: boolean;
  pinnedHub?: PinnedHubIdentity | null;
  recoveredFromNewIp?: boolean;
  connectionFailure?: HubConnectionFailureDiagnosis | null;
  /** 계산대 없이 연 미리보기라 견본으로 주문을 흉내 내는 중 (실제 매장 기기는 늘 false) */
  offlineDemo?: boolean;
}

const HUB_KEY = 'poscraft_lite_to_hub_url';
const DEV_KEY = 'poscraft_lite_to_device_id';

const initialPair = parsePairingQueryParams(window.location.search);

let hubUrl = (() => {
  if (initialPair.explicitUrl) return initialPair.explicitUrl;
  const pinned = loadBrowserPinnedHub();
  if (pinned?.fixedHubUrl) return pinned.fixedHubUrl;
  return window.localStorage.getItem(HUB_KEY) ?? `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
})();

export function resolveTableMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url;
  return `${hubUrl}${url.startsWith('/') ? '' : '/'}${url}`;
}

let online = true;
/** 마지막으로 계산대에서 받은 진짜 메뉴판 — 끊기면 이것을 보여 주되 주문은 막는다 */
let lastGoodBoot: TableOrderBootstrapDto | null = null;
/** 지금 견본(미리보기)인지 — 견본일 때만 주문 · 직원 호출을 화면 안에서 흉내 낸다 */
let offlineDemo = false;
/**
 * 실제 매장 기기인지 — APK 이거나, 계산대와 짝지은 적이 있거나(기억한 계산대), 주소를 받아 열었다.
 * 매장 기기는 계산대가 꺼져도 견본 주문 · 가짜 완료를 쓰지 않는다 (견본은 계산대 없이 브라우저로 연 미리보기에서만).
 */
const isStoreDevice = (): boolean =>
  Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) ||
  loadBrowserPinnedHub() !== null ||
  Boolean(initialPair.explicitUrl);

/** 계산대가 꺼져 있으면 "완료"라고 하지 않고 알린다 (미리보기 견본은 예외) */
const requireHub = (key: 'err.hubOfflineOrder' | 'err.hubOfflineCall') => {
  if (!offlineDemo) throw new Error(t(key, currentUiLang));
};
/** 마지막 하트비트 내용 (기기 · 이름 · 테이블) — 60초마다 · 잠금 명령으로 깨울 때 같은 내용으로 다시 보낸다 */
let lastHeartbeat: { deviceId: string; deviceKind: 'TABLE_ORDER_APK'; label: string; tableId: string } | null = null;

/** 기기 상태 하트비트 + 키오스크 잠금 상태 (관리자 웹 · 사장님앱이 내린 잠그기 · 풀기 명령을 응답으로 받아 실행) */
function sendTableHeartbeat(): void {
  const base = lastHeartbeat;
  if (!base || !online) return;
  void heartbeatWithKiosk((extra) =>
    toFetch<KioskHeartbeatReply>('/api/devices/heartbeat', { method: 'POST', body: JSON.stringify({ ...base, ...extra }) }),
  );
}
const previewRounds: TableOrderHistoryDto['lines'] = [];

// 현재 화면 언어 (허브가 오류 문구를 이 언어로 돌려주도록 모든 요청에 실어 보낸다)
let currentUiLang: UiLang = 'ko';
// 매장 기본 언어 — 서버에 저장돼 다른 기기(주방·계산대)에 보이는 문구는 이 언어로 쓴다
let storeBaseLang: UiLang = 'ko';

export function setApiUiLang(lang: UiLang): void {
  currentUiLang = lang;
}

export function getStoreBaseLang(): UiLang {
  return storeBaseLang;
}

async function toFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${hubUrl}${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      'accept-language': currentUiLang,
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

export const tableOrderApi = {
  async loadBootstrap(tableId: string, tableLabel: string): Promise<TableOrderBootstrapDto> {
    const loadRemote = async (recoveredFromNewIp = false): Promise<TableOrderBootstrapDto> => {
      const [boot, rawBeacon] = await Promise.all([
        toFetch<{
          settings: {
            storeName: string;
            country: string;
            paymentTestMode?: PaymentTestMode;
            paymentConfigJson?: string;
            tableOrderConfigJson?: string;
            takeoutServiceCharge?: boolean;
            memoPresetsJson?: string;
          };
          langOrder: readonly UiLang[];
          activeTaxPreset: TaxProfilePreset;
          adsConfig?: StoreAdsConfig;
          categories: TableCategoryDto[];
          optionGroups: TableOptionGroupDto[];
          products: TableProductDto[];
          tables: DiningTableInfoDto[];
        }>('/api/store/bootstrap'),
        toFetch<unknown>('/api/discover').catch(() => null),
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

      storeBaseLang = getLanguageOrderForCountry(boot.settings.country)[0] ?? 'ko';

      const devId = window.localStorage.getItem(DEV_KEY) ?? `TO-${Math.random().toString(36).slice(2, 7)}`;
      window.localStorage.setItem(DEV_KEY, devId);
      lastHeartbeat = { deviceId: devId, deviceKind: 'TABLE_ORDER_APK', label: t('api.deviceLabel', storeBaseLang, { table: tableLabel }), tableId };

      const profile = getCountryProfile(boot.settings.country);
      online = true;
      sendTableHeartbeat();
      const toCfg = parseTableOrderConfig(boot.settings.tableOrderConfigJson);
      let memos: string[] = [];
      try {
        memos = JSON.parse(boot.settings.memoPresetsJson || '[]') as string[];
      } catch {
        memos = [];
      }

      offlineDemo = false;
      lastGoodBoot = {
        storeName: boot.settings.storeName,
        country: boot.settings.country,
        currencySymbol: profile.currencySymbol,
        langOrder: boot.langOrder,
        activeTaxPreset: boot.activeTaxPreset,
        adsConfig: boot.adsConfig ?? DEFAULT_ADS_CONFIG,
        paymentTestMode: boot.settings.paymentTestMode ?? 'OFF',
        paymentConfigJson: boot.settings.paymentConfigJson ?? '{}',
        tableOrderConfig: toCfg,
        memoPresets: memos,
        takeoutServiceCharge: Boolean(boot.settings.takeoutServiceCharge),
        categories: boot.categories,
        optionGroups: boot.optionGroups,
        products: boot.products,
        tables: boot.tables,
        hubUrl,
        connectedToHub: true,
        pinnedHub,
        recoveredFromNewIp,
        connectionFailure: null,
        offlineDemo: false,
      };
      return lastGoodBoot;
    };

    try {
      return await loadRemote(false);
    } catch {
      const storedPin = loadBrowserPinnedHub();
      const mergedPin: Partial<PinnedHubIdentity> | null =
        storedPin || initialPair.hintedIdentity ? { ...storedPin, ...initialPair.hintedIdentity } : null;

      // APK 면 허브의 자동 찾기 신호(UDP)로 먼저 찾아본다 (브라우저면 아무 일도 하지 않는다)
      const nativeHub = await discoverHubNative();
      const diag = await diagnoseAndConnectHub({
        explicitUrl: new URLSearchParams(window.location.search).get('hub') ?? nativeHub.url,
        lastKnownUrl: window.localStorage.getItem(HUB_KEY),
        pinnedIdentity: mergedPin,
        currentHostname: nativeHub.deviceIp ?? window.location.hostname,
      });

      if (diag.ok) {
        hubUrl = diag.discovery.hubUrl;
        saveBrowserPinnedHub(diag.discovery.updatedPin);
        window.localStorage.setItem(HUB_KEY, diag.discovery.hubUrl);
        return await loadRemote(diag.discovery.ipChangedFromPinned);
      }

      online = false;
      const forceShowFailure =
        Boolean(mergedPin) || new URLSearchParams(window.location.search).get('unreachable') === '1';
      // 실제 매장 기기: 마지막 메뉴판을 그대로 보여 주고(주문은 막음) "연결 끊김"을 알린다
      if (lastGoodBoot) {
        offlineDemo = false;
        return {
          ...lastGoodBoot,
          hubUrl,
          connectedToHub: false,
          pinnedHub: storedPin,
          recoveredFromNewIp: false,
          connectionFailure: forceShowFailure ? diag.diagnosis : null,
          offlineDemo: false,
        };
      }
      offlineDemo = !isStoreDevice();
      const profile = getCountryProfile('KR');
      storeBaseLang = 'ko';
      // i18n-ignore-start (허브 없이 여는 데모 화면의 견본 매장명 · 메모 · 테이블 — 화면 문구가 아니라 데이터)
      return {
        storeName: mergedPin?.storeName || 'K-Tteok 스마랑 (연결 끊김)',
        country: 'KR',
        currencySymbol: profile.currencySymbol,
        langOrder: getLanguageOrderForCountry('KR'),
        activeTaxPreset: profile.taxPresets[0]!,
        adsConfig: DEFAULT_ADS_CONFIG,
        paymentTestMode: 'SIMULATED',
        paymentConfigJson: '{}',
        tableOrderConfig: parseTableOrderConfig('{}'),
        memoPresets: ['안 맵게', '파 빼고', '소스 따로'],
        takeoutServiceCharge: false,
        categories: [],
        optionGroups: [],
        products: [],
        tables: [
          { tableId: 'T01', zoneName: '메인홀', label: '1번', seats: 4 },
          { tableId: 'T02', zoneName: '메인홀', label: '2번', seats: 4 },
        ],
        hubUrl,
        connectedToHub: false,
        pinnedHub: storedPin,
        recoveredFromNewIp: false,
        connectionFailure: forceShowFailure ? diag.diagnosis : null,
        offlineDemo,
      };
      // i18n-ignore-end
    }
  },

  async manualConnectHub(rawInputUrl: string, tableId: string, tableLabel: string): Promise<TableOrderBootstrapDto> {
    const trimmed = rawInputUrl.trim().replace(/\/+$/, '');
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}${trimmed.includes(':') ? '' : `:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`}`;
    const found = await diagnoseAndConnectHub({ explicitUrl: normalized, enableFullSubnetScan: false });
    if (!found.ok) {
      throw new Error(t('err.hubNoResponse', currentUiLang, { url: normalized }));
    }
    hubUrl = found.discovery.hubUrl;
    saveBrowserPinnedHub(found.discovery.updatedPin);
    window.localStorage.setItem(HUB_KEY, hubUrl);
    return this.loadBootstrap(tableId, tableLabel);
  },

  /**
   * 실시간 연결. 끊기면 2.5초마다 다시 붙고(그때의 계산대 주소로), 두 번 연속 못 붙으면 onLost — 화면이 계산대를 다시 찾는다.
   */
  /** 60초마다 부르는 기기 상태 하트비트 (관리자 웹 기기 목록 · 원격 잠금) */
  sendHeartbeat(): void {
    sendTableHeartbeat();
  },

  subscribeWs(onRefresh: () => void, onLost?: () => void): () => void {
    // 주방 조리상태(kds.*), 타 테이블 주문/결제(orders.*, sale.completed), 출퇴근(attendance.*) 등
    // 메뉴판·설정과 무관한 이벤트에서는 135KB 부트스트랩 재요청을 생략하여 저사양 태블릿 부하를 원천 차단
    // 허브가 실제로 보내는 이름만 (매장 설정 = store.settings_updated — 테이블오더 설정·테이블 배치·언어가 여기로 온다)
    const RELEVANT_WS_TYPES = new Set([
      'store.settings_updated',
      'store.reset',
      'catalog.updated',
      'product.sold_out_changed',
      'tables.updated',
      'ads.updated',
      'day.updated',
      'device.admin_pin_changed',
    ]);
    let ws: WebSocket | null = null;
    let closedByCaller = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let failsInRow = 0;
    let hadFirstOpen = false;
    const connect = () => {
      if (closedByCaller) return;
      try {
        ws = new WebSocket(hubUrl.replace(/^http/, 'ws') + '/ws');
        ws.onopen = () => {
          failsInRow = 0;
          // 다시 붙었으면 끊긴 동안 바뀐 메뉴 · 품절을 읽는다
          if (hadFirstOpen) onRefresh();
          hadFirstOpen = true;
        };
        ws.onmessage = (ev) => {
          try {
            const parsed = JSON.parse(String(ev.data)) as { type?: string; payload?: { deviceId?: string } };
            // 관리자 웹 · 사장님앱이 이 기기에 잠금 명령을 냈다 — 하트비트를 바로 보내 명령을 받아 온다
            if (parsed.type === KIOSK_WAKE_EVENT) {
              if (parsed.payload?.deviceId === lastHeartbeat?.deviceId) sendTableHeartbeat();
              return;
            }
            if (!parsed.type || RELEVANT_WS_TYPES.has(parsed.type)) {
              onRefresh();
            }
          } catch {
            onRefresh();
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
        if (!closedByCaller) reconnectTimer = setTimeout(connect, 3500);
      }
    };
    connect();
    return () => {
      closedByCaller = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  },

  async submitGuestOrder(
    tableId: string,
    lines: {
      productId: string;
      productName: string;
      unitPrice: number;
      taxCategory: string;
      qty: number;
      optionExtraPrice: number;
      optionsSummary: string;
      memo: string;
      takeout?: boolean;
    }[],
  ) {
    if (online) {
      return toFetch('/api/orders/submit', {
        method: 'POST',
        body: JSON.stringify({
          tableId,
          serviceType: 'DINE_IN',
          channel: 'TABLE_ORDER',
          lines: lines.map((l) => ({
            productId: l.productId,
            qty: l.qty,
            optionExtraPrice: l.optionExtraPrice,
            optionsSummary: l.optionsSummary,
            memo: l.memo,
            takeout: Boolean(l.takeout),
          })),
        }),
      });
    }
    requireHub('err.hubOfflineOrder');
    const nextRound = (previewRounds[previewRounds.length - 1]?.roundNo ?? 0) + 1;
    lines.forEach((l, i) => {
      previewRounds.push({
        lineId: `PL-${Date.now()}-${i}`,
        productName: l.productName,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice,
        optionsSummary: l.optionsSummary,
        qty: l.qty,
        roundNo: nextRound,
        status: 'ACTIVE',
      });
    });
  },

  async payAndSubmitGuestOrder(
    tableId: string,
    lines: {
      productId: string;
      productName: string;
      unitPrice: number;
      taxCategory: string;
      qty: number;
      optionExtraPrice: number;
      optionsSummary: string;
      memo: string;
    }[],
    amount: number,
    method: 'QRIS' | 'QR' | 'CARD',
  ) {
    if (online) {
      const tenderKind: TenderKind = method === 'CARD' ? 'CARD' : method === 'QRIS' ? 'QR' : 'EASYPAY';
      return toFetch('/api/checkout', {
        method: 'POST',
        body: JSON.stringify({
          tableId,
          serviceType: 'DINE_IN',
          draftLines: lines.map((l) => ({
            productId: l.productId,
            qty: l.qty,
            optionExtraPrice: l.optionExtraPrice,
            optionsSummary: l.optionsSummary,
            memo: l.memo,
          })),
          tenders: [
            {
              tenderKind,
              amount,
              providerCode: method === 'QRIS' ? 'MIDTRANS' : method === 'QR' ? 'TOSS_PAYMENTS' : 'TABLE_READER',
            },
          ],
          cashierName: t('api.cashierPrepaid', storeBaseLang),
        }),
      });
    }
    requireHub('err.hubOfflineOrder');
    return { ok: true };
  },

  async getTableHistory(tableId: string, preset: TaxProfilePreset): Promise<TableOrderHistoryDto | null> {
    if (online) {
      return toFetch<TableOrderHistoryDto | null>(`/api/orders/by-table/${encodeURIComponent(tableId)}`);
    }
    if (previewRounds.length === 0) return null;
    const bill = calculateBill(
      previewRounds.map((l) => ({
        lineId: l.lineId,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice,
        qty: l.qty,
        taxCategory: 'TAXABLE' as ProductTaxCategory,
      })),
      preset,
      { serviceType: 'DINE_IN' },
    );
    return {
      ticket: { ticketId: 'PREVIEW-TKT', tableId, guestCount: 2 },
      lines: [...previewRounds],
      bill,
    };
  },

  async callStaff(tableId: string, tableLabel: string, requestKind: string) {
    if (online) {
      return toFetch('/api/table-order/call-staff', {
        method: 'POST',
        body: JSON.stringify({ tableId, tableLabel, requestKind }),
      });
    }
    requireHub('err.hubOfflineCall');
    return { ok: true };
  },

};
