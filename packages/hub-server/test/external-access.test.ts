import { relayConfigFingerprint } from '../src/external-access.js';
import { createHash } from 'node:crypto';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { TEST_ADMIN, adminSessionHeaders, grantManagerSettings, posSessionHeaders, webSessionHeaders } from './admin-session.js';

let approvedRelay: string | null = null;
const relayApproval = {
  matches: (value: string) => approvedRelay === value,
  approve: (value: string) => { approvedRelay = value; },
};


// 게이트웨이 보안 규칙 검증.
// 진짜 중계 Worker 대신 "가짜 중계 서버"가 허브의 연결을 받아, 중계 프로토콜 메시지를 임의로 만들어 보낸다.
// (Worker 가 뚫리거나 잘못 동작해 이상한 경로·헤더를 넘기더라도 게이트웨이가 막는지 보는 것이 목적)

const PUBLIC_HOST = 'test-store.owner-acct.workers.dev';
/** 예전 PIN 재확인 바디 — 이제는 무시된다 (세션 없이 보내면 거절되는지 보는 데만 쓴다) */
const OWNER_PIN = { empNo: '0001', pin: '000000' };
/** 사장님앱 로그인 — 관리자 웹과 같은 계정 ID + 비밀번호 (PIN 로그인 없음) */
const OWNER_APP = TEST_ADMIN;
const RELAY_SECRET = 'test-relay-secret-0123456789';

type Session = Record<string, string>;

interface GwReply {
  status: number;
  headers: Record<string, string>;
  body: string;
  deviceId?: string;
}

async function waitFor<T>(probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 6000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > until) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe('사장님앱 외부 접속 — 게이트웨이 보안 규칙 (허용 목록 · 기기 등록 · 권한)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let fakeRelay: FastifyInstance;
  let fakeRelayUrl = '';
  let cookie = '';
  /** 기기 쿠키 + 사장님앱 PIN 로그인 세션 */
  let ownerSession: Record<string, string> = {};
  /** 메인 계산대 PC 의 관리자 웹 점주 세션 · 계산대 PIN 세션(매니저 1001 · 캐셔 1002) */
  let owner: Session = {};
  let manager: Session = {};
  let cashier: Session = {};

  // ---- 가짜 중계 서버 상태
  let hubSocket: { send(data: string): void } | null = null;
  let hubUpgradeHeaders: Record<string, string | string[] | undefined> = {};
  const fromHub: Record<string, unknown>[] = [];
  const waiting = new Map<string, (reply: Record<string, unknown>) => void>();
  let seq = 0;

  const ask = (message: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      if (!hubSocket) return reject(new Error('hub not connected'));
      const id = `t${++seq}`;
      waiting.set(id, resolve);
      hubSocket.send(JSON.stringify({ id, ...message }));
      setTimeout(() => reject(new Error(`no reply for ${String(message.kind)} ${String(message.path)}`)), 4000);
    });

  /** 휴대폰이 Worker 주소로 보낸 HTTP 요청 한 건을 흉내 낸다 */
  const gw = async (method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown } = {}): Promise<GwReply> => {
    const payload = opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body)).toString('base64');
    const reply = await ask({
      kind: 'http',
      method,
      path,
      headers: { host: PUBLIC_HOST, ...(payload ? { 'content-type': 'application/json' } : {}), ...(opts.headers ?? {}) },
      body: payload,
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of (reply.headers as [string, string][] | undefined) ?? []) headers[name] = value;
    return {
      status: reply.status as number,
      headers,
      body: reply.body ? Buffer.from(reply.body as string, 'base64').toString('utf8') : '',
    };
  };
  const wsAuth = async (headers: Record<string, string>) =>
    (await ask({ kind: 'ws-auth', path: '/ws', headers: { host: PUBLIC_HOST, ...headers } })) as unknown as GwReply;

  const status = async () =>
    (await (await fetch(`${base}/api/external-access`)).json()) as {
      mode: string;
      connectionState: string;
      publicUrl: string | null;
      relayWorkerUrl: string | null;
      devices: { deviceId: string; label: string }[];
    };
  /** 기기 설정 요청은 누가(어떤 세션으로) 보냈는지가 권한이다 — 점주 세션만 된다 (2026-11-30: 사번 · PIN 재확인 없음) */
  const post = (path: string, body: unknown, as: Session, method = 'POST') =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...as }, body: JSON.stringify(body) });
  const put = (as: Session, body: unknown) => post('/api/external-access', body, as, 'PUT');
  const pairCode = (as: Session, label?: string) => post('/api/external-access/pair-codes', label ? { label } : {}, as);
  /** "403 OWNER_ONLY" 처럼 상태 코드와 거절 코드를 함께 본다 */
  const refusal = async (r: Promise<Response>) => {
    const res = await r;
    return `${res.status} ${((await res.json()) as { code?: string }).code}`;
  };

  beforeAll(async () => {
    fakeRelay = Fastify({ logger: false });
    await fakeRelay.register(websocket);
    fakeRelay.get('/__hub', { websocket: true }, (socket, req) => {
      hubSocket = socket;
      hubUpgradeHeaders = req.headers;
      socket.on('message', (data: Buffer) => {
        const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        if (msg.kind === 'res' && typeof msg.id === 'string' && waiting.has(msg.id)) {
          waiting.get(msg.id)!(msg);
          waiting.delete(msg.id);
        } else {
          fromHub.push(msg);
        }
      });
      socket.on('close', () => {
        if (hubSocket === socket) hubSocket = null;
      });
    });
    await fakeRelay.listen({ host: '127.0.0.1', port: 0 });
    const addr = fakeRelay.server.address();
    fakeRelayUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'External Test Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval, openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    owner = await adminSessionHeaders(hub); // 점주의 웹 계정 (사장님앱도 이 계정으로 들어온다)
    manager = await posSessionHeaders(hub, '1001', '111111');
    cashier = await posSessionHeaders(hub, '1002', '222222');
  });

  afterAll(async () => {
    await hub.close();
    await fakeRelay.close();
  });

  it('기본값은 꺼짐(OFF)이고, 주소를 만들기 전에는 켤 수 없다', async () => {
    const s = await status();
    expect(s.mode).toBe('OFF');
    expect(s.connectionState).toBe('STOPPED');
    expect(s.publicUrl).toBeNull();
    expect(s.relayWorkerUrl).toBeNull();
    expect(s.devices).toEqual([]);
    expect((await put(owner, { mode: 'RELAY' })).status).toBe(400);
  });

  it('외부 접속을 켜는 것은 매장주(점주) 세션만 된다 (세션 없음 · 깨진 세션 · PIN 만 · 캐셔 · 기본 매니저 403 OWNER_ONLY)', async () => {
    // 주소가 만들어진 상태를 DB 에 직접 만든다 (실제 배포 흐름은 relay.test.ts 에서 검증)
    opened.sqlite
      .prepare(
        "insert into external_relay_config (id, worker_url, relay_secret, account_id, worker_name, updated_at, host_binding) values ('MAIN', ?, ?, 'acc-1', 'test-store', ?, ?)",
      )
      .run(fakeRelayUrl, RELAY_SECRET, new Date().toISOString(), createHash('sha256').update('qa-installation').digest('hex'));
    relayApproval.approve(relayConfigFingerprint({ workerUrl: fakeRelayUrl, relaySecret: RELAY_SECRET, accountId: 'acc-1', workerName: 'test-store' }));

    expect(await refusal(put({}, { mode: 'RELAY' }))).toBe('403 OWNER_ONLY');
    expect(await refusal(put({ authorization: 'Bearer nope' }, { mode: 'RELAY' }))).toBe('403 OWNER_ONLY');
    // 예전처럼 점주 PIN 을 바디에 넣어도 세션이 없으면 안 된다 (PIN 은 더 받지 않는다)
    expect(await refusal(put({}, { auth: OWNER_PIN, mode: 'RELAY' }))).toBe('403 OWNER_ONLY');
    expect(await refusal(put(cashier, { mode: 'RELAY' }))).toBe('403 OWNER_ONLY');
    expect(await refusal(put(manager, { mode: 'RELAY' }))).toBe('403 OWNER_ONLY');
    expect((await put(owner, { mode: 'QUICK' })).status).toBe(400); // 없어진 모드
    expect((await status()).mode).toBe('OFF');
    expect(hubSocket).toBeNull();
  });

  it('켜면 허브가 중계 서버로 먼저 연결을 건다 — 연결 비밀과 브라우저형 User-Agent 를 붙여서', async () => {
    expect((await put(owner, { mode: 'RELAY' })).status).toBe(200);
    await waitFor(async () => ((await status()).connectionState === 'RUNNING' ? true : null));
    const s = await status();
    expect(s.mode).toBe('RELAY');
    expect(s.publicUrl).toBe(fakeRelayUrl);
    expect(hubUpgradeHeaders.authorization).toBe(`Bearer ${RELAY_SECRET}`);
    expect(String(hubUpgradeHeaders['user-agent'])).toContain('Mozilla/5.0');
    // 상태 조회에는 연결 비밀이 없다
    expect(JSON.stringify(s)).not.toContain(RELAY_SECRET);
  });

  it('등록하지 않은 기기는 아무것도 받지 못한다 (API 401 · 화면은 요청 언어의 401 안내)', async () => {
    for (const p of ['/api/owner/bootstrap', '/api/store/bootstrap', '/api/discover', '/media/010100_1.jpg', '/owner/assets/x.js', '/admin/']) {
      expect((await gw('GET', p)).status, p).toBe(401);
    }
    const page = await gw('GET', '/owner/', { headers: { accept: 'text/html', 'accept-language': 'ja-JP,ja;q=0.9' } });
    expect(page.status).toBe(401);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('<html lang="ja">');
    expect((await gw('POST', '/api/owner/login', { body: OWNER_APP })).status).toBe(401);
    expect((await gw('GET', '/api/owner/bootstrap', { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    // 깨진 쿠키 값은 500 이 아니라 401
    expect((await gw('GET', '/api/owner/bootstrap', { headers: { cookie: '__Host-pclite_dev=%' } })).status).toBe(401);
  });

  it('등록 코드는 매장주(점주)만 만들고, 열어 보는 것(GET·HEAD)으로는 쓰이지 않으며, 버튼(POST) 한 번에 기기 쿠키가 심어진다', async () => {
    expect(await refusal(pairCode({}))).toBe('403 OWNER_ONLY');
    expect(await refusal(pairCode(cashier))).toBe('403 OWNER_ONLY');
    const created = await pairCode(owner, '사장님 폰');
    expect(created.status).toBe(200);
    const { pairUrl, expiresAt } = (await created.json()) as { pairUrl: string; expiresAt: string };
    expect(pairUrl.startsWith(`${fakeRelayUrl}/p/`)).toBe(true);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const pairPath = new URL(pairUrl).pathname;

    // 틀린 코드를 아무리 두드려도 정상 등록을 막지 못한다 (코드가 96비트라 횟수 제한이 필요 없다)
    for (let i = 0; i < 40; i++) {
      expect((await gw('GET', `/p/wrong-code-${i}`)).status).toBe(410);
    }
    for (const method of ['GET', 'HEAD', 'GET']) {
      const preview = await gw(method, pairPath, { headers: { 'accept-language': 'id-ID,id;q=0.9' } });
      expect(preview.status, method).toBe(200);
      expect(preview.headers['set-cookie'], method).toBeUndefined();
      expect(preview.headers['cache-control'], method).toBe('no-store');
      if (method === 'GET') {
        expect(preview.body).toContain('<form method="post"');
        expect(preview.body).toContain('<html lang="id">');
        // 버튼은 한 번만 눌린다: 누르면 잠기고 "등록하는 중"으로 바뀐다 (느린 외부 접속에서 멈춘 것처럼 보여 두세 번 누르던 것)
        expect(preview.body).toContain('onsubmit=');
        expect(preview.body).toContain('data-working="Sedang mendaftarkan');
      }
    }
    expect((await status()).devices).toHaveLength(0);

    // 휴대폰 브라우저(카메라 QR)로 열면 사장님앱을 지정한 intent 링크로 넘기고(앱이 없으면 ?web=1 로 돌아옴), 앱 안 WebView 에서는 넘기지 않는다
    const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-F971B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
    const ANDROID_WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; SM-F971B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36';
    const phone = await gw('GET', pairPath, { headers: { 'user-agent': ANDROID_CHROME } });
    expect(phone.body).toContain(`intent://${PUBLIC_HOST}${pairPath}#Intent;scheme=https;package=biz.poscraft.lite.boss;`);
    expect(phone.body).toContain(encodeURIComponent(`https://${PUBLIC_HOST}${pairPath}?web=1`));
    expect(phone.body).toContain('location.href=');
    expect(phone.body).toContain('<form method="post"');
    const back = await gw('GET', `${pairPath}?web=1`, { headers: { 'user-agent': ANDROID_CHROME } });
    expect(back.body).toContain('intent://');
    expect(back.body).not.toContain('location.href=');
    const inApp = await gw('GET', pairPath, { headers: { 'user-agent': ANDROID_WEBVIEW } });
    expect(inApp.body).not.toContain('intent://');
    expect(inApp.body).toContain('POSCraft Lite · © 2026 IJ Choi · MIT License');
    expect((await status()).devices).toHaveLength(0);

    const paired = await gw('POST', pairPath);
    expect(paired.status).toBe(303);
    expect(paired.headers.location).toBe('/owner/');
    const setCookie = paired.headers['set-cookie']!;
    expect(setCookie).toMatch(/^__Host-pclite_dev=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
    cookie = setCookie.split(';')[0]!;

    expect((await gw('POST', pairPath)).status).toBe(410);
    expect((await gw('GET', pairPath)).status).toBe(410);
    // 버튼을 두 번 누른 휴대폰(첫 응답으로 이미 등록됨)은 "만료" 화면이 아니라 사장님 화면으로 간다 — 새 기기 쿠키는 주지 않고 등록도 1대 그대로
    for (const method of ['POST', 'GET']) {
      const again = await gw(method, pairPath, { headers: { cookie } });
      expect(again.status, method).toBe(303);
      expect(again.headers.location, method).toBe('/owner/');
      expect(again.headers['set-cookie'], method).toBeUndefined();
    }
    const s = await status();
    expect(s.devices).toHaveLength(1);
    expect(s.devices[0]!.label).toBe('사장님 폰');
    // 기기 토큰은 DB 에 해시로만 남는다
    const token = cookie.split('=')[1]!;
    expect(JSON.stringify(opened.sqlite.prepare('select * from external_devices').all())).not.toContain(token);
  });

  it('등록된 기기는 사장님앱이 쓰는 경로만 통과한다', async () => {
    const h = { cookie };
    // 기기 등록만으로는 매출·승인 화면 데이터를 받지 못한다 — 사장님앱 PIN 로그인 세션이 더 있어야 한다
    expect((await gw('GET', '/api/owner/bootstrap', { headers: h })).status).toBe(401);
    expect((await gw('GET', '/api/approvals', { headers: h })).status).toBe(401);
    const login = await gw('POST', '/api/owner/login', { headers: h, body: OWNER_APP });
    expect(login.status).toBe(200);
    ownerSession = { cookie, authorization: `Bearer ${(JSON.parse(login.body) as { sessionToken: string }).sessionToken}` };
    const boot = await gw('GET', '/api/owner/bootstrap', { headers: ownerSession });
    expect(boot.status).toBe(200);
    expect(JSON.parse(boot.body)).toHaveProperty('storeName', 'External Test Store');
    expect((await gw('GET', '/api/discover', { headers: h })).status).toBe(200);
    expect((await gw('GET', '/api/approvals', { headers: ownerSession })).status).toBe(200);
    expect((await gw('GET', '/media/010100_1.jpg', { headers: h })).status).toBe(200);
    const soldOut = await gw('PATCH', '/api/catalog/products/PRD-010100/sold-out', {
      headers: h,
      body: { soldOutYn: true, actorName: '테스트(사장님앱)', source: 'OWNER_APP' },
    });
    expect(soldOut.status).toBe(200);
    // 기기별 잠금 목록은 매장 밖에서도 본다 (사장님앱 세션 필요)
    expect((await gw('GET', '/api/owner/devices/kiosk', { headers: h })).status).toBe(401);
    expect((await gw('GET', '/api/owner/devices/kiosk', { headers: ownerSession })).status).toBe(200);
    // 쿠키 대신 Bearer 토큰(추후 APK 용)도 같은 기기 토큰으로 통과
    const token = cookie.split('=')[1]!;
    expect((await gw('GET', '/api/discover', { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it('등록된 기기라도 계산대·관리자·설정·결제 등 그 밖의 경로는 전부 404 다 (점주의 사장님앱 세션을 붙여도)', async () => {
    const h = ownerSession;
    const blocked: [string, string][] = [
      ['GET', '/api/store/bootstrap'],
      ['PATCH', '/api/store/settings'],
      ['GET', '/api/external-access'],
      ['PUT', '/api/external-access'],
      ['POST', '/api/external-access/pair-codes'],
      ['POST', '/api/external-access/relay/deploy'],
      ['POST', '/api/checkout'],
      ['POST', '/api/approvals/request'],
      ['GET', '/api/employees'],
      ['POST', '/api/employees'],
      ['GET', '/api/reports/sales'],
      ['POST', '/api/backup/run'],
      ['DELETE', '/api/catalog/products/PRD-010100'],
      ['GET', '/admin/'],
      ['GET', '/pos/'],
      ['GET', '/kds/'],
      ['GET', '/install'],
      ['GET', '/downloads/x.apk'],
      ['GET', '/ws'],
      // 태블릿 설치(ADB)는 매장 공유기 안에서만
      ['POST', '/api/owner/tablets/scan'],
      ['POST', '/api/owner/tablets/setup'],
    ];
    for (const [method, p] of blocked) {
      const res = await gw(method, p, { headers: h, ...(method === 'GET' ? {} : { body: { mode: 'OFF' } }) });
      expect(res.status, `${method} ${p}`).toBe(404);
    }
    expect((await status()).mode).toBe('RELAY');
    // 중계 프로토콜의 내부 경로(/__…)는 게이트웨이까지 가지도 않는다
    expect((await gw('GET', '/__hub', { headers: h })).status).toBe(404);
  });

  it('경로 표기 장난으로 허용 목록을 비껴갈 수 없다', async () => {
    const h = { cookie };
    const approvalsBefore = (JSON.parse((await gw('GET', '/api/approvals', { headers: ownerSession })).body) as unknown[]).length;
    const tricks: [string, string][] = [
      ['GET', '/owner/../api/store/bootstrap'],
      ['GET', '/owner/%2e%2e/api/store/bootstrap'],
      ['GET', '/owner/..%2fapi%2fstore%2fbootstrap'],
      ['GET', '/owner/..%5capi'],
      ['GET', '/owner/./../api/employees'],
      ['GET', '//api/store/bootstrap'],
      ['POST', '/api/approvals/request#/decide'],
      ['POST', '/api/approvals/request%23/decide'],
    ];
    for (const [method, p] of tricks) {
      const res = await gw(method, p, { headers: h, ...(method === 'POST' ? { body: { kind: 'DISCOUNT', title: 'x', amount: 1 } } : {}) });
      expect([400, 404], `${method} ${p}`).toContain(res.status);
      expect(res.body, p).not.toContain('paymentConfigJson');
      expect(res.body, p).not.toContain('pinHash');
    }
    const approvalsAfter = (JSON.parse((await gw('GET', '/api/approvals', { headers: ownerSession })).body) as unknown[]).length;
    expect(approvalsAfter).toBe(approvalsBefore);
  });

  it('다른 사이트에서 온 변경 요청(Origin 불일치)은 403, 응답에 CORS 허용이 없고 보안 헤더가 붙는다', async () => {
    const h = { cookie };
    const csrf = await gw('POST', '/api/owner/login', { headers: { ...h, origin: 'https://evil.example' }, body: OWNER_APP });
    expect(csrf.status).toBe(403);
    expect((await gw('POST', '/api/owner/login', { headers: { ...h, origin: 'null' }, body: OWNER_APP })).status).toBe(403);
    const sameOrigin = await gw('POST', '/api/owner/login', { headers: { ...h, origin: `https://${PUBLIC_HOST}` }, body: OWNER_APP });
    expect(sameOrigin.status).toBe(200);
    expect(sameOrigin.headers['access-control-allow-origin']).toBeUndefined();
    expect(sameOrigin.headers['cache-control']).toBe('no-store');
    expect(sameOrigin.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(sameOrigin.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(sameOrigin.headers['x-content-type-options']).toBe('nosniff');
  });

  it('외부 주소로 연 사장님앱 화면은 hub=https://<공개 주소> 로 한 번만 교정되고 루프가 없다', async () => {
    const h = { cookie, accept: 'text/html' };
    const first = await gw('GET', '/owner/', { headers: h });
    // 테스트 환경에는 사장님앱 빌드가 없을 수 있다 — 그 경우 404(APP_NOT_BUILT), 있으면 302 교정
    if (first.status === 302) {
      const loc = new URL(first.headers.location!, `https://${PUBLIC_HOST}`);
      expect(loc.searchParams.get('hub')).toBe(`https://${PUBLIC_HOST}`);
      const second = await gw('GET', `${loc.pathname}${loc.search}`, { headers: h });
      expect(second.status).toBe(200);
      expect(String(second.headers['cache-control'])).not.toContain('public');
    } else {
      expect(first.status).toBe(404);
      expect(first.body).toContain('APP_NOT_BUILT');
    }
  });

  it('실시간 알림 연결은 등록 기기만 허용하고, 매장 방송은 종류만 내보낸다', async () => {
    expect((await wsAuth({})).status).toBe(401);
    expect((await wsAuth({ cookie, origin: 'https://evil.example' })).status).toBe(403);
    const ok = await wsAuth({ cookie, origin: `https://${PUBLIC_HOST}` });
    expect(ok.status).toBe(200);
    expect(ok.deviceId).toBe((await status()).devices[0]!.deviceId);

    fromHub.length = 0;
    // 매장 설정 방송에는 결제 연동 키가 들어 있다 — 외부로는 "무슨 일이 있었다"는 종류만 나가야 한다
    hub.broadcast({ type: 'store.settings_updated', payload: { settings: { paymentConfigJson: '{"apiServerKey":"SECRET-KEY-123"}' } } });
    hub.broadcast({ type: 'approval.requested', payload: { probe: 'ext-payload' } });
    await waitFor(() => fromHub.filter((m) => m.kind === 'broadcast').length >= 2);
    const sent = fromHub.filter((m) => m.kind === 'broadcast').map((m) => String(m.data));
    expect(sent).toEqual(['{"type":"store.settings_updated"}', '{"type":"approval.requested"}']);
    expect(JSON.stringify(fromHub)).not.toContain('SECRET-KEY-123');
  });

  it('외부 접속 설정은 매장주(점주)만 — 점주가 매니저 역할에 [설정] 메뉴 권한을 줘도 매니저는 403 OWNER_ONLY', async () => {
    expect(await refusal(pairCode(manager))).toBe('403 OWNER_ONLY');
    await grantManagerSettings(hub);
    // 매니저의 관리자 웹 세션은 [설정] 메뉴(예: 기기 잠금 목록)를 쓸 수 있게 됐다 — 그래도 기기 설정은 점주만
    const managerWeb = await webSessionHeaders(hub, '1001');
    expect((await fetch(`${base}/api/devices/kiosk`, { headers: managerWeb })).status).toBe(200);
    expect(await refusal(pairCode(manager))).toBe('403 OWNER_ONLY');
    expect(await refusal(pairCode(managerWeb))).toBe('403 OWNER_ONLY');
    expect(await refusal(put(managerWeb, { mode: 'OFF' }))).toBe('403 OWNER_ONLY');
    expect(await refusal(pairCode(cashier))).toBe('403 OWNER_ONLY');
    expect((await pairCode(owner)).status).toBe(200);
    expect((await status()).mode).toBe('RELAY');
  });

  it('외부 접속 설정·주소 만들기·등록·해제는 메인 계산대 PC(loopback)에서만 — 매장 Wi-Fi 의 다른 기기는 점주 세션이어도 403 MAIN_PC_ONLY', async () => {
    const lan = { remoteAddress: '192.168.1.50', headers: owner };
    const tries = [
      await hub.app.inject({ method: 'PUT', url: '/api/external-access', payload: { mode: 'OFF' }, ...lan }),
      await hub.app.inject({ method: 'POST', url: '/api/external-access/pair-codes', payload: {}, ...lan }),
      await hub.app.inject({ method: 'POST', url: '/api/external-access/devices/EXT-X/revoke', payload: {}, ...lan }),
      await hub.app.inject({
        method: 'POST',
        url: '/api/external-access/relay/deploy',
        payload: { apiToken: 'cf-token-0123456789abcdef0123', storeId: 'my-store' },
        ...lan,
      }),
    ];
    expect(tries.map((r) => `${r.statusCode} ${(r.json() as { code?: string }).code}`)).toEqual(Array(4).fill('403 MAIN_PC_ONLY'));
    expect((await status()).mode).toBe('RELAY');
  });

  it('외부(Cloudflare)를 거쳐 온 요청이 메인 포트에 직접 닿으면 메인 허브가 거절한다', async () => {
    expect((await fetch(`${base}/api/health`, { headers: { 'cf-ray': '8f00-SIN' } })).status).toBe(403);
    expect((await fetch(`${base}/api/store/bootstrap`, { headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(403);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it('매장 안(LAN) 메인 포트는 기기 등록 없이 응답한다 (사장님앱 데이터는 LAN 에서도 로그인 세션이 필요하다)', async () => {
    expect((await fetch(`${base}/api/owner/bootstrap`)).status).toBe(401);
    expect((await fetch(`${base}/api/owner/bootstrap`, { headers: { authorization: ownerSession.authorization! } })).status).toBe(200);
    expect((await fetch(`${base}/api/store/bootstrap`)).status).toBe(200);
    // 게이트웨이 표식 헤더를 흉내 내도 내부 전달로 취급되지 않는다 (LAN 은 계속 http:// 로 교정)
    const spoof = await fetch(`${base}/owner`, { redirect: 'manual', headers: { 'x-poscraft-gateway': 'guess' } });
    if (spoof.status === 302) {
      expect(new URL(spoof.headers.get('location')!, base).searchParams.get('hub')).toBe(base);
    } else {
      expect(spoof.status).toBe(404);
    }
  });

  it('기기 등록을 해제하면 즉시 401 이 되고, 중계 서버에 그 기기의 실시간 연결을 끊으라고 알린다', async () => {
    const deviceId = (await status()).devices[0]!.deviceId;
    fromHub.length = 0;
    const revoke = (as: Session) => post(`/api/external-access/devices/${deviceId}/revoke`, {}, as);
    expect(await refusal(revoke({}))).toBe('403 OWNER_ONLY');
    expect(await refusal(revoke(cashier))).toBe('403 OWNER_ONLY');
    expect((await status()).devices).toHaveLength(1);
    expect((await revoke(owner)).status).toBe(200);
    expect((await status()).devices).toEqual([]);
    expect((await gw('GET', '/api/owner/bootstrap', { headers: { cookie } })).status).toBe(401);
    expect((await wsAuth({ cookie })).status).toBe(401);
    await waitFor(() => fromHub.some((m) => m.kind === 'kick'));
    expect(fromHub.find((m) => m.kind === 'kick')).toMatchObject({ kind: 'kick', deviceId });
  });

  it('끄면(OFF) 허브가 중계 서버와의 연결을 끊는다', async () => {
    expect((await put(owner, { mode: 'OFF' })).status).toBe(200);
    await waitFor(() => hubSocket === null);
    const s = await status();
    expect(s.mode).toBe('OFF');
    expect(s.connectionState).toBe('STOPPED');
    expect(s.publicUrl).toBeNull();
    expect(s.relayWorkerUrl).toBe(fakeRelayUrl); // 만든 주소는 남아 있어 토큰 없이 다시 켤 수 있다
  });
});


describe('복제 중계 설정 연결 차단', () => {
  it.each([null, 'another-pc', createHash('sha256').update('qa-installation').digest('hex')])('소유 증거 %s이면 시작 및 점주 ON 요청을 차단한다', async binding => {
    approvedRelay = '0'.repeat(64); // 로컬에는 현재 주소가 승인됐지만 과거 DB 는 다른 중계 설정을 가진다.
    const db = openLiteDb(':memory:');
    initializeStoreIfEmpty(db, { storeName: 'Clone QA', country: 'KR', seedSampleCatalog: false });
    db.sqlite.prepare("INSERT INTO external_relay_config (id,worker_url,relay_secret,account_id,worker_name,updated_at,host_binding) VALUES ('MAIN','http://127.0.0.1:9','synthetic','qa','cloned',?,?)").run(new Date().toISOString(), binding);
    db.sqlite.prepare("INSERT INTO external_access_config(id,mode,updated_at) VALUES('MAIN','RELAY',?)").run(new Date().toISOString());
    const server = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval, openedDb: db, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    try {
      const status = (await server.app.inject({ method: 'GET', url: '/api/external-access' })).json();
      expect(status.connectionState).toBe('ERROR');
      expect(status.publicUrl).toBeNull();
      const owner = await adminSessionHeaders(server);
      const on = await server.app.inject({ method: 'PUT', url: '/api/external-access', payload: { mode: 'RELAY' }, headers: owner, remoteAddress: '127.0.0.1' });
      expect(on.statusCode).toBe(409);
      expect(on.json().code).toBe('RELAY_HOST_MISMATCH');
      const off = await server.app.inject({ method: 'PUT', url: '/api/external-access', payload: { mode: 'OFF' }, headers: owner, remoteAddress: '127.0.0.1' });
      expect(off.statusCode).toBe(200);
      const confirm = (headers: Record<string, string>, workerUrl = 'http://127.0.0.1:9') => server.app.inject({ method: 'POST', url: '/api/external-access/confirm-local', payload: { workerUrl, confirm: true }, headers, remoteAddress: '127.0.0.1' });
      expect((await confirm({})).statusCode).toBe(403);
      expect((await confirm(owner, 'https://wrong.invalid')).statusCode).toBe(409);
      db.sqlite.prepare("INSERT INTO external_devices(device_id,token_hash,label,paired_by,created_at) VALUES ('legacy-device','synthetic-hash','QA','QA',?)").run(new Date().toISOString());
      const devices = db.sqlite.prepare("SELECT * FROM external_devices").all();
      if (binding === 'another-pc') {
        expect((await confirm(owner)).statusCode).toBe(409);
        expect(db.sqlite.prepare("SELECT host_binding FROM external_relay_config").pluck().get()).toBe(binding);
        expect(db.sqlite.prepare("SELECT * FROM external_devices").all()).toEqual(devices);
        return;
      }
      expect((await confirm(owner)).statusCode).toBe(200);
      expect(db.sqlite.prepare("SELECT * FROM external_devices").all()).toEqual(devices);
      expect(db.sqlite.prepare("SELECT host_binding FROM external_relay_config").pluck().get()).toBe(createHash('sha256').update('qa-installation').digest('hex'));
      const saved = db.sqlite.prepare("SELECT relay_secret,worker_url FROM external_relay_config").get();
      expect(saved).toEqual({ relay_secret: 'synthetic', worker_url: 'http://127.0.0.1:9' });
      expect((await server.app.inject({ method: 'PUT', url: '/api/external-access', payload: { mode: 'RELAY' }, headers: owner, remoteAddress: '127.0.0.1' })).statusCode).toBe(200);
      expect((await confirm(owner)).statusCode).toBe(409); // ON 상태에서는 소유 이전 불가


    } finally { await server.close(); db.close(); }
  });
});
