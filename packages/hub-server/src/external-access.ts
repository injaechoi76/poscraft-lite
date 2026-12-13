// 사장님앱 외부 접속 (매장주 Cloudflare 계정의 중계 Worker)
//
// 매장 밖(LTE/5G)의 사장님 휴대폰이 매장 허브에 닿게 하되, 허브 전체를 인터넷에 내놓지 않는다.
//   - 매장주 본인의 Cloudflare 계정에 중계 Worker 를 올려 고정 주소(https://<매장ID>.<계정이름>.workers.dev)를 만든다.
//   - 허브가 그 Worker 로 먼저(아웃바운드) 연결을 건다. 매장 공유기에 포트를 열지 않고, 별도 프로그램도 필요 없다.
//   - 들어온 요청은 "게이트웨이"가 받는다. 사장님앱이 쓰는 경로만 통과시키고(허용 목록), 그 밖은 전부 404 다.
//   - 설정 권한자 PIN 으로 만든 1회용 등록 코드(QR)로 등록한 기기만 통과한다. 미등록 기기는 로그인 화면도 못 본다.
//   - 외부 접속을 켜고·끄고·기기를 등록/해제하는 일은 메인 계산대 PC(loopback)에서만 할 수 있다.
// 매장 안(LAN)의 메인 포트 동작은 바뀌지 않는다.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { WebSocket as WsClient } from 'ws';
import { z } from 'zod';
import {
  CREDIT_LINE,
  UI_LANG_CODES,
  errorDetail,
  getLanguageOrderForCountry,
  localizeText,
  ltext,
  serverText,
  tr,
  type CoreDictKey,
  type LocalizedText,
  type UiLang,
} from '@poscraft-lite/core';
import {
  externalAccessConfig,
  externalDevices,
  externalRelayConfig,
  type OpenedLiteDb,
  type StoreDomainService,
} from '@poscraft-lite/db';
import {
  CloudflareApiError,
  STORE_ID_PATTERN,
  buildApiTokenTemplateUrl,
  deployRelayWorker,
  inspectRelayAccount,
} from './cloudflare-deploy.js';
import { CLOUDFLARE_OAUTH, buildAuthorizeUrl, createOAuthState, createPkcePair, exchangeOAuthCode, isCloudflareOAuthReady, type CloudflareOAuthConfig } from './cloudflare-oauth.js';
import { relayLookup } from './relay-dns.js';
import { reqText } from './request-lang.js';

export const relayConfigFingerprint = (rc: { workerUrl: string; workerName: string; accountId: string; relaySecret: string }): string =>
  sha256(JSON.stringify([rc.workerUrl, rc.workerName, rc.accountId, sha256(rc.relaySecret)]));

export type ExternalAccessMode = 'OFF' | 'RELAY';
export type ExternalConnectionState = 'STOPPED' | 'STARTING' | 'RUNNING' | 'ERROR';

type BroadcastClient = { send(data: string): void; readyState: number };

/** 테스트에서 Cloudflare API 와 배포된 Worker 주소를 가짜로 바꾸기 위한 지점 */
export interface CloudflareApiOverrides {
  apiBase?: string;
  workerUrlFor?: (workerName: string, accountSubdomain: string) => string;
  /** 테스트용: Cloudflare 로그인(OAuth) 설정 · 토큰 교환 */
  oauth?: CloudflareOAuthConfig;
  oauthFetch?: typeof fetch;
}

export interface ExternalAccessContext {
  clearExternalPush?: () => void;
  relayInstallationId?: string | null;
  relayApproval?: { matches: (fingerprint: string) => boolean; approve: (fingerprint: string) => void };
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  /** 사원번호 + PIN 확인 (실패 잠금 포함) */
  authenticatePin: (empNo: string, pin: string) => ReturnType<StoreDomainService['authenticateEmployee']>;
  /** 요청한 사람이 매장주(점주)로 로그인한 세션이면 그 사원 (관리자 웹 · 사장님앱). 아니면 null */
  ownerOf: (req: FastifyRequest) => { name: string; empNo: string } | null;
  /** 메인 허브의 실시간 방송 대상 집합 — 외부의 사장님앱에도 (내용을 뺀 채) 같은 방송을 전달한다 */
  wsClients: Set<BroadcastClient>;
  /** 게이트웨이 → 메인 허브 내부 전달 표식. 프로세스마다 새로 만드는 난수라 LAN 기기가 흉내 낼 수 없다 */
  gatewaySecret: string;
  /** 이 매장 메인 서버의 고유 지문 — 중계 Worker 에 매장 표시 태그로 붙인다 (옛 Worker 정리용) */
  hubUid?: () => string;
  cloudflareApi?: CloudflareApiOverrides;
}

export interface ExternalAccessController {
  /** 저장된 설정대로 게이트웨이·중계 연결을 올린다 (허브 기동 직후 1회) */
  start(): Promise<void>;
  close(): Promise<void>;
}

export const GATEWAY_MARKER_HEADER = 'x-poscraft-gateway';
/** `__Host-` 접두사: Secure · Path=/ · Domain 없음이 강제되어 같은 도메인의 다른 서브도메인이 덮어쓸 수 없다 */
const DEVICE_COOKIE = '__Host-pclite_dev';
const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;

/** 게이트웨이를 통과할 수 있는 경로 — 사장님앱(apps/owner-app)이 실제로 호출하는 것만 */
const GATEWAY_ALLOWLIST: { method: string; pattern: RegExp }[] = [
  { method: 'GET', pattern: /^\/owner(\/.*)?$/ },
  { method: 'GET', pattern: /^\/media\/[^/]+$/ },
  { method: 'GET', pattern: /^\/api\/discover$/ },
  { method: 'POST', pattern: /^\/api\/owner\/login$/ },
  { method: 'POST', pattern: /^\/api\/auth\/logout$/ },
  { method: 'GET', pattern: /^\/api\/owner\/bootstrap$/ },
  { method: 'PUT', pattern: /^\/api\/owner\/prefs$/ },
  { method: 'GET', pattern: /^\/api\/approvals(\/[^/]+)?$/ },
  { method: 'POST', pattern: /^\/api\/approvals\/[^/]+\/decide$/ },
  { method: 'PATCH', pattern: /^\/api\/catalog\/products\/[^/]+\/sold-out$/ },
  // 기기별 잠금 (태블릿 설치 /api/owner/tablets/* 는 ADB 라 매장 공유기 안에서만 — 넣지 않는다)
  { method: 'GET', pattern: /^\/api\/owner\/devices\/kiosk$/ },
  { method: 'POST', pattern: /^\/api\/owner\/devices\/[^/]+\/kiosk$/ },
  { method: 'DELETE', pattern: /^\/api\/owner\/devices\/[^/]+$/ },
];

// authorization = 사장님앱 PIN 로그인 세션 (허용 목록의 라우트 중 일부는 이 세션이 있어야 한다)
const FORWARDED_REQUEST_HEADERS = ['content-type', 'accept', 'accept-language', 'if-none-match', 'user-agent', 'authorization'];
const DROPPED_RESPONSE_HEADERS = new Set(['content-length', 'connection', 'keep-alive', 'transfer-encoding', 'date']);

const AuthSchema = z.object({ empNo: z.string().min(1), pin: z.string().min(4).max(12) });

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const isLoopback = (ip: string | undefined) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

/** 사장님앱 APK 패키지 이름 — 휴대폰 브라우저의 등록 화면이 이 앱을 지정해 연다 */
const OWNER_APP_PACKAGE = 'biz.poscraft.lite.boss';

/**
 * 등록 링크를 사장님앱으로 여는 intent 링크 (안드로이드 Chrome · 삼성 인터넷).
 * 매장 주소는 소유 확인(assetlinks)을 앱에 미리 넣을 수 없어 카메라가 바로 앱을 열지 못하므로, 브라우저가 앱을 지정해 넘긴다.
 * 매장 외부 주소는 늘 workers.dev 라 https 형식으로 넘긴다.
 * 앱이 없으면 같은 화면(?web=1 — 다시 넘기지 않음)으로 돌아온다.
 */
function ownerAppIntentUrl(host: string, pathname: string): string {
  const fallback = encodeURIComponent(`https://${host}${pathname}?web=1`);
  return `intent://${host}${pathname}#Intent;scheme=https;package=${OWNER_APP_PACKAGE};S.browser_fallback_url=${fallback};end`;
}

function htmlPage(
  lang: UiLang,
  titleKey: CoreDictKey,
  bodyKey: CoreDictKey,
  buttonKey?: CoreDictKey,
  app?: { intentUrl: string; autoOpen: boolean },
): string {
  const title = tr(titleKey, lang);
  const form = buttonKey
    ? `<form method="post" data-working="${tr('ext.page.confirm.working', lang)}" onsubmit="var b=this.querySelector('button');if(b.disabled)return false;b.disabled=true;b.textContent=this.getAttribute('data-working')"><button type="submit"${app ? ' class="sub"' : ''}>${tr(app ? 'ext.page.confirm.browserButton' : buttonKey, lang)}</button></form>`
    : '';
  const appBlock = app
    ? `<a class="app" href="${app.intentUrl}">${tr('ext.page.confirm.openApp', lang)}</a><p class="hint">${tr('ext.page.confirm.appHint', lang)}</p>`
    : '';
  // 카메라 QR 로 처음 열렸을 때는 바로 앱으로 넘겨 본다 (브라우저가 막으면 위 버튼을 누르면 된다)
  const auto = app?.autoOpen ? `<script>setTimeout(function(){location.href=${JSON.stringify(app.intentUrl)}},150)</script>` : '';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>POSCraft — ${title}</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;margin:0;padding:32px 20px}div{max-width:420px;margin:0 auto;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:22px}h1{font-size:18px;margin:0 0 12px}p{font-size:14px;color:#cbd5e1;line-height:1.6;margin:8px 0}p.hint{font-size:12px;color:#94a3b8}button,a.app{display:block;box-sizing:border-box;width:100%;margin-top:14px;padding:14px;border:0;border-radius:12px;background:#10b981;color:#022c22;font-size:15px;font-weight:800;text-align:center;text-decoration:none}button.sub{background:#334155;color:#e2e8f0}button:disabled{opacity:.6}</style></head><body><div><h1>${title}</h1><p>${tr(bodyKey, lang)}</p>${appBlock}${form}<p class="hint" style="text-align:center;margin-top:16px">${CREDIT_LINE}</p></div>${auto}</body></html>`;
}

interface RelayRequest {
  id: string;
  kind: string;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | null;
}

type RelayReply = { status: number; headers?: [string, string][]; body?: string | null; deviceId?: string };

/** workers.dev 의 봇 차단(Browser Integrity Check)이 라이브러리 기본 User-Agent 를 막으므로 직접 지정한다 */
const HUB_USER_AGENT = 'Mozilla/5.0 (compatible; POSCraft-Lite-Hub/1.0)';

/**
 * 매장주 Cloudflare 계정의 중계 Worker 로 허브가 먼저 거는(아웃바운드) WebSocket 한 줄.
 * 사장님 휴대폰의 요청이 이 줄을 타고 들어와 게이트웨이로 넘어간다. 끊기면 다시 건다.
 */
class RelayLink {
  state: ExternalConnectionState = 'STOPPED';
  /** 연결 문제 안내 (상태를 보는 사람의 언어로 바꿔 보여 준다) */
  message: LocalizedText | null = null;

  private ws: WsClient | null = null;
  private wanted: { url: string; secret: string } | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryDelayMs = 2000;

  constructor(
    private readonly handlers: {
      http(msg: RelayRequest): Promise<RelayReply>;
      wsAuth(msg: RelayRequest): RelayReply;
    },
  ) {}

  start(spec: { url: string; secret: string }): void {
    this.stop();
    this.wanted = spec;
    this.retryDelayMs = 2000;
    this.connect();
  }

  stop(): void {
    this.wanted = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.retryTimer = null;
    this.pingTimer = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
    this.state = 'STOPPED';
    this.message = null;
  }

  send(message: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  private connect(): void {
    const spec = this.wanted;
    if (!spec) return;
    this.state = 'STARTING';
    let ws: WsClient;
    try {
      // ws 를 쓰는 까닭: 헤더를 넣고, 막 만든 주소를 시스템 DNS 가 아직 모르면 공용 DNS(HTTPS)로 찾게(lookup) 하려고
      ws = new WsClient(`${spec.url.replace(/^http/, 'ws')}/__hub`, {
        headers: { authorization: `Bearer ${spec.secret}`, 'user-agent': HUB_USER_AGENT },
        lookup: relayLookup as never,
      });
    } catch (err) {
      this.retryLater(ltext('ext.relayUrlInvalid', { detail: errorDetail(err) }));
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.state = 'RUNNING';
      this.message = null;
      this.retryDelayMs = 2000;
      // 조용한 연결이 중간 장비에서 끊기지 않게 가끔 한 줄 보낸다 (Worker 는 모르는 종류를 무시한다)
      this.pingTimer = setInterval(() => this.send({ kind: 'ping' }), 30_000);
      this.pingTimer.unref?.();
    };
    ws.onmessage = (ev) => void this.onMessage(ws, String(ev.data));
    const gone = (why: LocalizedText) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.wanted) this.retryLater(why);
    };
    ws.onclose = (ev) => gone(ltext('ext.relayClosed', { code: ev.code }));
    ws.onerror = () => gone(ltext('ext.relayUnreachable'));
  }

  private retryLater(why: LocalizedText): void {
    this.state = 'ERROR';
    this.message = why;
    this.retryTimer = setTimeout(() => this.connect(), this.retryDelayMs);
    this.retryTimer.unref?.();
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, 30_000);
  }

  private async onMessage(ws: WsClient, raw: string): Promise<void> {
    let msg: RelayRequest;
    try {
      msg = JSON.parse(raw) as RelayRequest;
    } catch {
      return;
    }
    if (typeof msg.id !== 'string') return;
    let reply: RelayReply;
    try {
      reply = msg.kind === 'http' ? await this.handlers.http(msg) : msg.kind === 'ws-auth' ? this.handlers.wsAuth(msg) : { status: 400 };
    } catch {
      reply = { status: 500, headers: [], body: null };
    }
    if (ws.readyState === 1) ws.send(JSON.stringify({ id: msg.id, kind: 'res', ...reply }));
  }
}

export function registerExternalAccess(mainApp: FastifyInstance, ctx: ExternalAccessContext): ExternalAccessController {
  const { db } = ctx.openedDb;

  // ---------------------------------------------------------------- 설정 · 기기 저장소

  const loadMode = (): ExternalAccessMode => {
    const row = db.select().from(externalAccessConfig).where(eq(externalAccessConfig.id, 'MAIN')).get();
    return row?.mode === 'RELAY' ? 'RELAY' : 'OFF';
  };

  const saveMode = (mode: ExternalAccessMode) => {
    if (mode === 'OFF') ctx.clearExternalPush?.();
    const updatedAt = new Date().toISOString();
    db.insert(externalAccessConfig)
      .values({ id: 'MAIN', mode, updatedAt })
      .onConflictDoUpdate({ target: externalAccessConfig.id, set: { mode, updatedAt } })
      .run();
  };

  const hostBinding = ctx.relayInstallationId ? sha256(ctx.relayInstallationId) : null;
  const ownsRelay = (rc: ReturnType<typeof loadRelayConfig>) => Boolean(hostBinding && rc?.hostBinding === hostBinding && ctx.relayApproval?.matches(relayConfigFingerprint(rc)));
  const loadRelayConfig = () => db.select().from(externalRelayConfig).where(eq(externalRelayConfig.id, 'MAIN')).get() ?? null;

  // external_relay_config.custom_hostname 열은 DB 에 남아 있지만 읽지도 쓰지도 않는다 (내 도메인 기능 없앰, 2026-12-02)
  const saveRelayConfig = (next: { workerUrl: string; relaySecret: string; accountId: string; workerName: string }) => {
    const updatedAt = new Date().toISOString();
    const bound = { ...next, hostBinding };
    db.insert(externalRelayConfig)
      .values({ id: 'MAIN', ...bound, updatedAt })
      .onConflictDoUpdate({ target: externalRelayConfig.id, set: { ...bound, updatedAt } })
      .run();
  };

  const pairCodes = new Map<string, { expiresAt: number; label: string; pairedBy: string }>();
  const lastSeenWrites = new Map<string, number>();

  const verifyDeviceToken = (token: string | null): string | null => {
    if (!token) return null;
    const row = db.select().from(externalDevices).where(eq(externalDevices.tokenHash, sha256(token))).get();
    if (!row) return null;
    const now = Date.now();
    if (now - (lastSeenWrites.get(row.deviceId) ?? 0) > 60_000) {
      lastSeenWrites.set(row.deviceId, now);
      db.update(externalDevices).set({ lastSeenAt: new Date(now).toISOString() }).where(eq(externalDevices.deviceId, row.deviceId)).run();
    }
    return row.deviceId;
  };

  const isPairCodeLive = (code: string): boolean => {
    const entry = pairCodes.get(sha256(code));
    return Boolean(entry && entry.expiresAt >= Date.now());
  };

  const redeemPairCode = (code: string): string | null => {
    const key = sha256(code);
    const entry = pairCodes.get(key);
    pairCodes.delete(key);
    if (!entry || entry.expiresAt < Date.now()) return null;
    const token = randomBytes(32).toString('base64url');
    db.insert(externalDevices)
      .values({
        deviceId: `EXT-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
        tokenHash: sha256(token),
        label: entry.label,
        pairedBy: entry.pairedBy,
        createdAt: new Date().toISOString(),
        lastSeenAt: null,
      })
      .run();
    return token;
  };

  // ---------------------------------------------------------------- 게이트웨이 (포트를 열지 않는다 — 중계 줄로 들어온 요청만 받는다)

  type HeaderBag = { authorization?: string; cookie?: string; origin?: string; host?: string };

  /**
   * 요청이 등록된 기기에서 왔으면 그 기기 ID. 기기 토큰은 쿠키(브라우저)로 오거나 Bearer(추후 APK 용)로 온다.
   * 쿠키를 먼저 본다 — 브라우저의 Authorization 헤더는 사장님앱 PIN 로그인 세션이 쓰기 때문이다.
   */
  const deviceIdFromHeaders = (headers: HeaderBag): string | null => {
    // 토큰은 base64url 이라 디코딩이 필요 없다 (깨진 % 값으로 예외가 나지 않게 그대로 비교)
    for (const part of (headers.cookie ?? '').split(';')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0 && part.slice(0, eqIdx).trim() === DEVICE_COOKIE) {
        const deviceId = verifyDeviceToken(part.slice(eqIdx + 1).trim());
        if (deviceId) return deviceId;
      }
    }
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? '');
    return bearer ? verifyDeviceToken(bearer[1]!.trim()) : null;
  };

  /** 다른 사이트의 페이지가 등록된 휴대폰의 쿠키를 빌려 요청을 보내는 것(CSRF)을 막는다 */
  const foreignOrigin = (headers: HeaderBag): boolean =>
    Boolean(headers.origin) && headers.origin !== `https://${headers.host ?? ''}`;

  const pickLang = (req: FastifyRequest): UiLang => {
    for (const part of (req.headers['accept-language'] ?? '').split(',')) {
      const primary = part.trim().slice(0, 2).toLowerCase();
      const hit = UI_LANG_CODES.find((code) => code === primary);
      if (hit) return hit;
    }
    return getLanguageOrderForCountry(ctx.domain.getSettings().country)[0] ?? 'en';
  };

  const sendUnauthorized = (req: FastifyRequest, reply: FastifyReply) =>
    (req.headers.accept ?? '').includes('text/html')
      ? reply
          .code(401)
          .type('text/html; charset=utf-8')
          .send(htmlPage(pickLang(req), 'ext.page.notPaired.title', 'ext.page.notPaired.body'))
      : reply.code(401).send({ code: 'DEVICE_NOT_PAIRED', message: serverText('ext.deviceNotPaired', pickLang(req)) });

  const sendPairExpired = (req: FastifyRequest, reply: FastifyReply) =>
    reply
      .code(410)
      .type('text/html; charset=utf-8')
      .send(htmlPage(pickLang(req), 'ext.page.expired.title', 'ext.page.expired.body'));

  /**
   * 쓸 수 없는 등록 코드로 왔을 때: 이미 등록된 휴대폰이면 사장님 화면으로 보낸다 — 등록 버튼을 두 번 누르면 첫 번째에 등록이 끝났는데
   * 두 번째가 "만료" 화면을 띄웠다. 등록되지 않은 기기에는 그대로 만료 화면이다 (코드는 여전히 한 번만 쓰인다).
   */
  const sendPairGone = (req: FastifyRequest, reply: FastifyReply) =>
    deviceIdFromHeaders(req.headers) ? reply.redirect('/owner/', 303) : sendPairExpired(req, reply);

  const buildGateway = async (): Promise<FastifyInstance> => {
    const gw = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
    gw.removeAllContentTypeParsers();
    gw.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    // 본문을 읽기 전에 경로 표기와 기기 등록부터 확인한다 (예외: 1회용 등록 링크 /p/<코드>)
    gw.addHook('onRequest', async (req, reply) => {
      const rawUrl = req.raw.url ?? '/';
      const pathname = rawUrl.split('?')[0]!;
      if (pathname.startsWith('/p/')) return;
      // 허용 목록 판정과 메인 허브의 실제 라우팅이 어긋나는 표기는 받지 않는다:
      // .. · 역슬래시 · 인코딩된 점/슬래시 · '#' · 그 밖에 URL 정규화로 경로가 달라지는 것
      let normalized: string | null = null;
      try {
        normalized = new URL(rawUrl, 'http://gateway.invalid').pathname;
      } catch {
        normalized = null;
      }
      if (rawUrl.includes('#') || /\.\.|\\|%2e|%2f|%5c/i.test(pathname) || normalized !== pathname) {
        return reply.code(400).send({ code: 'INVALID_PATH', message: serverText('ext.invalidPath', pickLang(req)) });
      }
      if (!deviceIdFromHeaders(req.headers)) return sendUnauthorized(req, reply);
    });

    gw.addHook('onSend', async (_req, reply) => {
      reply.header('x-content-type-options', 'nosniff');
      reply.header('referrer-policy', 'no-referrer');
      reply.header('content-security-policy', "frame-ancestors 'none'");
      reply.header('strict-transport-security', 'max-age=31536000');
    });

    // 등록 링크: GET(·HEAD)은 안내 화면만 보여 주고 코드를 쓰지 않는다 — 메신저의 링크 미리보기 봇이
    // 코드를 먼저 써 버리는 일을 막는다. 화면의 버튼(POST)을 눌러야 그 기기가 등록된다.
    gw.get('/p/:code', async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const code = (req.params as { code: string }).code;
      if (!isPairCodeLive(code)) return sendPairGone(req, reply);
      // 안드로이드 휴대폰 브라우저(앱 안 WebView 제외)면 사장님앱으로 여는 버튼을 앞에 둔다
      const ua = String(req.headers['user-agent'] ?? '');
      const host = String(req.headers.host ?? '').toLowerCase();
      const storeHost = /^[a-z0-9.-]+\.workers\.dev$/.test(host);
      const phoneBrowser = /Android/i.test(ua) && !/;\s*wv\)/.test(ua) && storeHost;
      const app = phoneBrowser
        ? { intentUrl: ownerAppIntentUrl(host, `/p/${encodeURIComponent(code)}`), autoOpen: !String(req.raw.url ?? '').includes('web=1') }
        : undefined;
      return reply
        .type('text/html; charset=utf-8')
        .send(htmlPage(pickLang(req), 'ext.page.confirm.title', 'ext.page.confirm.body', 'ext.page.confirm.button', app));
    });

    gw.post('/p/:code', async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const token = redeemPairCode((req.params as { code: string }).code);
      if (!token) return sendPairGone(req, reply);
      return reply
        .header(
          'set-cookie',
          `${DEVICE_COOKIE}=${token}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}; HttpOnly; Secure; SameSite=Lax`,
        )
        .redirect('/owner/', 303);
    });

    gw.all('/*', async (req, reply) => {
      const rawUrl = req.raw.url ?? '/';
      const pathname = rawUrl.split('?')[0]!;
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      if (!GATEWAY_ALLOWLIST.some((rule) => rule.method === method && rule.pattern.test(pathname))) {
        return reply.code(404).send({ code: 'NOT_FOUND', message: serverText('ext.pathNotAllowed', pickLang(req)) });
      }
      if (method !== 'GET' && foreignOrigin(req.headers)) {
        return reply.code(403).send({ code: 'FOREIGN_ORIGIN', message: serverText('ext.foreignOrigin', pickLang(req)) });
      }

      const headers: Record<string, string> = {
        host: req.headers.host ?? '',
        [GATEWAY_MARKER_HEADER]: ctx.gatewaySecret,
      };
      if (method === 'PUT' && pathname === '/api/owner/prefs') {
        const id = deviceIdFromHeaders(req.headers);
        if (!id) return sendUnauthorized(req, reply);
        headers['x-lite-paired-device'] = id;
      }
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = req.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      const res = await mainApp.inject({
        method: req.method as 'GET',
        url: rawUrl,
        headers,
        ...(Buffer.isBuffer(req.body) && req.body.length > 0 ? { payload: req.body } : {}),
      });

      reply.code(res.statusCode);
      for (const [name, value] of Object.entries(res.headers)) {
        if (value === undefined || DROPPED_RESPONSE_HEADERS.has(name) || name.startsWith('access-control-')) continue;
        reply.header(name, value);
      }
      // Cloudflare 엣지가 응답을 캐시해 인증 없이 내주지 않도록, 공개(public) 캐시는 내보내지 않는다
      const upstreamCache = typeof res.headers['cache-control'] === 'string' ? res.headers['cache-control'] : '';
      reply.header(
        'cache-control',
        pathname.startsWith('/api/') ? 'no-store' : upstreamCache ? upstreamCache.replace(/\bpublic\b/g, 'private') : 'private, no-cache',
      );
      return reply.send(res.rawPayload);
    });

    await gw.ready();
    return gw;
  };

  let gateway: FastifyInstance | null = null;
  let configError: LocalizedText | null = null;

  const relay = new RelayLink({
    async http(msg) {
      const gw = gateway;
      const reqPath = String(msg.path ?? '/');
      if (!gw || reqPath.startsWith('/__')) return { status: 404, headers: [], body: null };
      const res = await gw.inject({
        method: (msg.method ?? 'GET') as 'GET',
        url: reqPath,
        headers: msg.headers ?? {},
        ...(msg.body ? { payload: Buffer.from(msg.body, 'base64') } : {}),
      });
      const headers: [string, string][] = [];
      for (const [name, value] of Object.entries(res.headers)) {
        if (value === undefined || DROPPED_RESPONSE_HEADERS.has(name)) continue;
        for (const one of Array.isArray(value) ? value : [String(value)]) headers.push([name, one]);
      }
      return { status: res.statusCode, headers, body: res.rawPayload.length > 0 ? res.rawPayload.toString('base64') : null };
    },
    // 사장님앱 실시간 알림 연결: Worker 가 받기 전에 허브에 기기 등록 여부를 물어본다
    wsAuth(msg) {
      const headers = msg.headers ?? {};
      if (foreignOrigin(headers)) return { status: 403 };
      const deviceId = deviceIdFromHeaders(headers);
      return deviceId ? { status: 200, deviceId } : { status: 401 };
    },
  });

  // 매장 방송에는 설정 전체(결제 연동 키 포함)·시재·근태 같은 내용이 실려 있다.
  // 외부로는 "무슨 종류의 일이 있었다"만 알리고, 사장님앱은 그 신호로 허용된 API 를 다시 읽는다.
  const relayBroadcastClient: BroadcastClient = {
    get readyState() {
      return relay.state === 'RUNNING' ? 1 : 0;
    },
    send(data: string) {
      try {
        const type = (JSON.parse(data) as { type?: unknown }).type;
        if (typeof type === 'string') relay.send({ kind: 'broadcast', data: JSON.stringify({ type }) });
      } catch {
        // 형식이 다른 방송은 외부로 내보내지 않는다
      }
    },
  };
  ctx.wsClients.add(relayBroadcastClient);

  const stopGateway = async () => {
    const gw = gateway;
    gateway = null;
    await gw?.close();
  };

  const applyNow = async () => {
    relay.stop();
    configError = null;
    if (loadMode() === 'OFF') {
      await stopGateway();
      return;
    }
    const rc = loadRelayConfig();
    if (!rc) {
      configError = ltext('ext.workerMissing');
      return;
    }
    if (!ownsRelay(rc)) {
      configError = ltext('ext.relayHostMismatch');
      return;
    }
    if (!gateway) gateway = await buildGateway();
    relay.start({ url: rc.workerUrl, secret: rc.relaySecret });
  };

  // 설정 적용은 한 번에 하나씩 — 두 요청이 겹쳐 "끄기"가 무시되는 일을 막는다
  let applyChain: Promise<void> = Promise.resolve();
  const apply = (): Promise<void> => {
    applyChain = applyChain.then(applyNow, applyNow);
    return applyChain;
  };

  // ---------------------------------------------------------------- 관리자용 API (메인 포트)

  const statusPayload = (lang: UiLang) => {
    const rc = loadRelayConfig();
    const problem = configError ?? relay.message;
    return {
      mode: loadMode(),
      connectionState: configError ? ('ERROR' as const) : relay.state,
      connectionMessage: problem ? localizeText(problem, lang) : null,
      /** 지금 연결되어 있을 때만 값이 있다 (휴대폰 등록 QR 을 만들 수 있는 상태) — 늘 workers.dev 주소 */
      publicUrl: relay.state === 'RUNNING' && rc ? rc.workerUrl : null,
      relayWorkerUrl: rc?.workerUrl ?? null,
      relayWorkerName: rc?.workerName ?? null,
      localRelayConfirmed: ownsRelay(rc),
      canConfirmLocalRelay: Boolean(hostBinding && ctx.relayApproval && rc && (!rc.hostBinding || rc.hostBinding === hostBinding)),
      apiTokenTemplateUrl: buildApiTokenTemplateUrl(),
      devices: db
        .select()
        .from(externalDevices)
        .all()
        .map((d) => ({
          deviceId: d.deviceId,
          label: d.label,
          pairedBy: d.pairedBy,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
        })),
    };
  };

  /**
   * 매장을 인터넷에 여는 설정이므로 두 가지를 모두 요구한다 (2026-11-30 사용자 결정: 사번 · PIN 을 다시 받지 않는다).
   *   1. 메인 계산대 PC 에서 온 요청일 것 — 매장 Wi-Fi 의 다른 기기가 LAN API 로 외부 접속을 켜지 못하게 한다.
   *   2. 매장주(점주)로 로그인한 세션일 것 — 그 밖의 사람에게는 장비 설정이 비활성이다.
   */
  const requireSettingsAuthority = (req: FastifyRequest, reply: FastifyReply): string | null => {
    if (!isLoopback(req.ip)) {
      void reply.code(403).send({ code: 'MAIN_PC_ONLY', message: reqText(req, 'ext.mainPcOnly') });
      return null;
    }
    const owner = ctx.ownerOf(req);
    if (!owner) {
      void reply.code(403).send({ code: 'OWNER_ONLY', message: reqText(req, 'auth.deviceOwnerOnly') });
      return null;
    }
    return `${owner.name}(${owner.empNo})`;
  };

  mainApp.get('/api/external-access', async (req) => statusPayload(req.uiLang));

  // 점주가 표시 주소를 직접 대조한 뒤 기존 설정을 이 설치에 귀속한다. Cloudflare 는 변경하지 않는다.
  mainApp.post('/api/external-access/confirm-local', async (req, reply) => {
    const body = z.object({ workerUrl: z.string(), confirm: z.literal(true) }).parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    const rc = loadRelayConfig();
    if (!hostBinding || !ctx.relayApproval || loadMode() !== 'OFF' || !rc || body.workerUrl !== rc.workerUrl || (rc.hostBinding && rc.hostBinding !== hostBinding)) {
      return reply.code(409).send({ code: 'RELAY_CONFIRM_FAILED', message: reqText(req, 'ext.relayHostMismatch') });
    }
    ctx.relayApproval.approve(relayConfigFingerprint(rc));
    db.update(externalRelayConfig).set({ hostBinding }).where(eq(externalRelayConfig.id, 'MAIN')).run();
    return statusPayload(req.uiLang);
  });

  mainApp.put('/api/external-access', async (req, reply) => {
    const body = z.object({ auth: AuthSchema.optional(), mode: z.enum(['OFF', 'RELAY']) }).parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    if (body.mode === 'RELAY' && !loadRelayConfig()) {
      return reply.code(400).send({ code: 'VALIDATION_ERROR', message: reqText(req, 'ext.connectFirst') });
    }
    if (body.mode === 'RELAY' && !ownsRelay(loadRelayConfig())) {
      return reply.code(409).send({ code: 'RELAY_HOST_MISMATCH', message: reqText(req, 'ext.relayHostMismatch') });
    }
    saveMode(body.mode);
    await apply();
    return statusPayload(req.uiLang);
  });

  // 허브 지문은 DB 와 함께 복제된다. 새 배포는 독립적인 태그를 발급한다.
  const storeTag = (): string => `poscraft-store-hub-${randomBytes(12).toString('hex')}`;

  /**
   * 매장주 Cloudflare 계정에 중계 Worker 를 올리고 고정 주소를 만든다 (토큰 붙여넣기 · Cloudflare 로그인 공통).
   * 토큰은 이 호출 동안만 쓰고 저장하지 않는다. 실패하면 { status, code, message }.
   */
  const deployRelayWithToken = async (
    apiToken: string,
    storeId: string,
    lang: UiLang,
  ): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> => {
    if (!hostBinding || !ctx.relayApproval) return { ok: false, status: 409, code: 'RELAY_HOST_MISMATCH', message: serverText('ext.relayHostMismatch', lang) };
    const previous = loadRelayConfig();
    if (previous && (!ownsRelay(previous) || previous.workerName !== storeId) && db.select().from(externalDevices).all().length) {
      return { ok: false, status: 409, code: 'RELAY_DEVICES_PRESENT', message: serverText('ext.relayDevicesPresent', lang) };
    }
    const relaySecret = randomBytes(32).toString('base64url');
    let deployed;
    try {
      // 주소 = 매장ID.계정ID.workers.dev (계정 ID 는 로그인한 Cloudflare 계정에서 자동)
      deployed = await deployRelayWorker({
        apiToken,
        workerName: storeId,
        relaySecret,
        previousWorkerName: previous?.workerName ?? null,
        previousAccountId: previous?.accountId ?? null,
        storeTag: storeTag(),
        apiBase: ctx.cloudflareApi?.apiBase,
      });
    } catch (err) {
      if (err instanceof CloudflareApiError) {
        const status = err.status === 409 ? 409 : err.status >= 400 && err.status < 500 ? 400 : 502;
        return { ok: false, status, code: 'CLOUDFLARE_ERROR', message: err.localize(lang) };
      }
      return { ok: false, status: 502, code: 'CLOUDFLARE_ERROR', message: serverText('ext.cloudflareUnreachable', lang, { detail: errorDetail(err) }) };
    }
    const workerUrl =
      ctx.cloudflareApi?.workerUrlFor?.(deployed.workerName, deployed.accountSubdomain) ??
      `https://${deployed.workerName}.${deployed.accountSubdomain}.workers.dev`;
    const savedRelay = { workerUrl, relaySecret, accountId: deployed.accountId, workerName: deployed.workerName };
    saveRelayConfig(savedRelay);
    ctx.relayApproval.approve(relayConfigFingerprint(savedRelay));
    saveMode('RELAY');
    await apply();
    return { ok: true };
  };

  // 토큰 붙여넣기로 연결 (Cloudflare 로그인을 못 쓸 때의 예비 방법)
  mainApp.post('/api/external-access/relay/deploy', async (req, reply) => {
    const body = z
      .object({
        auth: AuthSchema.optional(),
        apiToken: z.string().trim().min(20).max(400),
        storeId: z.string().trim().toLowerCase().max(40),
      })
      .parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    if (!STORE_ID_PATTERN.test(body.storeId)) return reply.code(400).send({ code: 'VALIDATION_ERROR', message: reqText(req, 'ext.storeIdFormat') });
    const r = await deployRelayWithToken(body.apiToken, body.storeId, req.uiLang);
    if (!r.ok) return reply.code(r.status).send({ code: r.code, message: r.message });
    return statusPayload(req.uiLang);
  });

  // 토큰 방법: 붙여 넣은 토큰의 계정 ID(주소 둘째 칸)를 미리 읽는다 — 아무것도 바꾸지 않는다. 토큰은 저장하지 않는다.
  mainApp.post('/api/external-access/relay/account', async (req, reply) => {
    const body = z
      .object({ auth: AuthSchema.optional(), apiToken: z.string().trim().min(20).max(400), storeId: z.string().trim().toLowerCase().max(40).optional() })
      .parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    try {
      return await inspectRelayAccount(body.apiToken, body.storeId || 'store-id', ctx.cloudflareApi?.apiBase, storeTag());
    } catch (err) {
      const message = err instanceof CloudflareApiError ? err.localize(req.uiLang) : serverText('ext.cloudflareUnreachable', req.uiLang, { detail: errorDetail(err) });
      return reply.code(err instanceof CloudflareApiError && err.status < 500 ? 400 : 502).send({ code: 'CLOUDFLARE_ERROR', message });
    }
  });

  // ---------------------------------------------------------------- Cloudflare 공식 로그인 (OAuth · PKCE)
  // 1) start: 메인 계산대 PC + [설정] 권한 PIN → 동의 화면 주소. PKCE 비밀은 이 허브 메모리에만 (10분)
  // 2) Cloudflare → 배포자 정거장(deploy.poscraft.biz/callback) → 같은 PC 의 이 허브 /oauth/callback 으로 1회용 코드
  // 3) callback: 코드를 토큰으로 바꿔 위와 같은 배포를 하고, 결과를 브라우저 창에 보여 준다. 토큰은 저장하지 않는다
  const oauthCfg = (): CloudflareOAuthConfig => ctx.cloudflareApi?.oauth ?? CLOUDFLARE_OAUTH;
  const oauthPending = new Map<
    string,
    {
      verifier: string;
      storeId: string;
      createdAt: number;
      lang: UiLang;
    }
  >();
  const OAUTH_TTL_MS = 10 * 60 * 1000;
  let oauthLast: { ok: boolean; message: string; at: string } | null = null;

  mainApp.post('/api/external-access/oauth/start', async (req, reply) => {
    const body = z
      .object({
        auth: AuthSchema.optional(),
        storeId: z.string().trim().toLowerCase().max(40),
      })
      .parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    const cfg = oauthCfg();
    if (!isCloudflareOAuthReady(cfg)) return reply.code(409).send({ code: 'OAUTH_NOT_READY', message: reqText(req, 'ext.oauthNotReady') });
    if (!STORE_ID_PATTERN.test(body.storeId)) return reply.code(400).send({ code: 'VALIDATION_ERROR', message: reqText(req, 'ext.storeIdFormat') });
    for (const [k, v] of oauthPending) if (Date.now() - v.createdAt > OAUTH_TTL_MS) oauthPending.delete(k);
    const { verifier, challenge } = createPkcePair();
    const { nonce, state } = createOAuthState(req.socket.localPort ?? 4110);
    oauthPending.set(nonce, {
      verifier,
      storeId: body.storeId,
      createdAt: Date.now(),
      lang: req.uiLang,
    });
    oauthLast = null;
    return { authorizeUrl: buildAuthorizeUrl(cfg, state, challenge) };
  });

  const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const oauthPage = (lang: UiLang, ok: boolean, message: string) =>
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>POSCraft Lite</title>` +
    `<body style="font-family:sans-serif;max-width:560px;margin:48px auto;padding:0 20px;line-height:1.6">` +
    `<h2>${ok ? '✅' : '⚠️'} POSCraft Lite</h2><p>${escapeHtml(message)}</p><p style="color:#64748b">${escapeHtml(serverText('ext.oauthCloseWindow', lang))}</p></body>`;

  // 정거장이 넘겨준 1회용 코드 (같은 PC 의 브라우저가 열므로 loopback 만 받는다 — 세션 없이 state 난수 · PKCE 로 확인)
  mainApp.get('/api/external-access/oauth/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    const nonce = /^([A-Za-z0-9_-]{16,128})\.\d{4,5}$/.exec(q.state ?? '')?.[1] ?? '';
    const pending = nonce ? oauthPending.get(nonce) : undefined;
    const lang = pending?.lang ?? req.uiLang;
    const send = (status: number, ok: boolean, message: string) => {
      oauthLast = { ok, message, at: new Date().toISOString() };
      return reply.code(status).type('text/html; charset=utf-8').send(oauthPage(lang, ok, message));
    };
    if (!isLoopback(req.ip)) return send(403, false, serverText('ext.mainPcOnly', lang));
    if (!pending || Date.now() - pending.createdAt > OAUTH_TTL_MS) return send(400, false, serverText('ext.oauthExpired', lang));
    oauthPending.delete(nonce);
    if (q.error || !q.code) return send(400, false, serverText('ext.oauthDenied', lang, { detail: q.error_description || q.error || '' }));
    let token: string;
    try {
      token = await exchangeOAuthCode(oauthCfg(), q.code, pending.verifier, ctx.cloudflareApi?.oauthFetch);
    } catch (err) {
      return send(502, false, serverText('ext.oauthFailed', lang, { detail: errorDetail(err) }));
    }
    const r = await deployRelayWithToken(token, pending.storeId, lang);
    if (!r.ok) return send(r.status, false, r.message);
    return send(200, true, serverText('ext.oauthDone', lang));
  });

  // 관리자 화면이 로그인 창 결과를 알 수 있게 (마지막 결과 한 건)
  mainApp.get('/api/external-access/oauth/result', async () => ({ ready: isCloudflareOAuthReady(oauthCfg()), last: oauthLast }));

  mainApp.post('/api/external-access/pair-codes', async (req, reply) => {
    const body = z.object({ auth: AuthSchema.optional(), label: z.string().trim().min(1).max(40).optional() }).parse(req.body);
    const pairedBy = requireSettingsAuthority(req, reply);
    if (!pairedBy) return reply;
    const active = statusPayload(req.uiLang);
    if (active.connectionState !== 'RUNNING' || !active.publicUrl) {
      return reply.code(409).send({ code: 'NOT_CONNECTED', message: reqText(req, 'ext.notConnected') });
    }
    const now = Date.now();
    for (const [key, entry] of pairCodes) {
      if (entry.expiresAt < now) pairCodes.delete(key);
    }
    // 12바이트(96비트) 난수 · 1회용 · 10분 — 추측이 불가능해 시도 횟수 제한이 필요 없다
    const code = randomBytes(12).toString('base64url');
    const expiresAt = now + PAIR_CODE_TTL_MS;
    pairCodes.set(sha256(code), { expiresAt, label: body.label ?? serverText('data.ownerPhone', ctx.domain.dataLang()), pairedBy });
    return { pairUrl: `${active.publicUrl}/p/${code}`, expiresAt: new Date(expiresAt).toISOString() };
  });

  mainApp.post('/api/external-access/devices/:deviceId/revoke', async (req, reply) => {
    const body = z.object({ auth: AuthSchema.optional() }).parse(req.body);
    if (!requireSettingsAuthority(req, reply)) return reply;
    const { deviceId } = req.params as { deviceId: string };
    db.delete(externalDevices).where(eq(externalDevices.deviceId, deviceId)).run();
    // 이미 열려 있는 실시간 연결도 끊는다 (분실 휴대폰 대응) — Worker 가 그 기기의 연결을 닫는다
    relay.send({ kind: 'kick', deviceId });
    return statusPayload(req.uiLang);
  });

  return {
    async start() {
      await apply();
    },
    async close() {
      relay.stop();
      ctx.wsClients.delete(relayBroadcastClient);
      await stopGateway();
    },
  };
}
