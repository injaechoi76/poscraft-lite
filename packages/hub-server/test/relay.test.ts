import http from 'node:http';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { TEST_ADMIN, adminSessionHeaders, posSessionHeaders } from './admin-session.js';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { startWorkerHarness, type WorkerHarness } from './relay-harness.js';

let approvedRelay: string | null = null;
const relayApproval = {
  matches: (value: string) => approvedRelay === value,
  approve: (value: string) => { approvedRelay = value; },
};


/** 사장님앱 로그인 — 관리자 웹과 같은 계정 ID + 비밀번호 */
const OWNER_APP = TEST_ADMIN;
const GOOD_TOKEN = 'cf-good-token-0123456789abcdef';

async function waitFor<T>(probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > until) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

function wsUpgrade(url: string, headers: Record<string, string>): Promise<{ status: number; socket?: import('node:net').Socket }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: '/ws',
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': Buffer.from('poscraft-lite-16').toString('base64'),
        'sec-websocket-version': '13',
        ...headers,
      },
    });
    req.on('upgrade', (res, socket) => resolve({ status: res.statusCode ?? 0, socket }));
    req.on('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('사장님앱 외부 접속 — 매장주 Cloudflare 계정의 중계 Worker (workers.dev 고정 주소)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let cfApi: FastifyInstance;
  let cfApiBase: string;
  let harness: WorkerHarness | null = null;
  const previousHarnesses: WorkerHarness[] = [];
  let cookie = '';
  /** 기기 쿠키 + 사장님앱 PIN 로그인 세션 */
  let ownerSession: Record<string, string> = {};
  /** 메인 계산대 PC 의 관리자 웹 점주 세션 · 캐셔(1002) 계산대 PIN 세션 — 기기 설정은 점주 세션만 (2026-11-30: PIN 재확인 없음) */
  let owner: Record<string, string> = {};
  let cashier: Record<string, string> = {};

  // ---- 가짜 Cloudflare API: 업로드된 스크립트 원문과 비밀로 "Worker" 를 실제로 띄운다
  const cf = {
    accountSubdomain: null as string | null,
    /** Cloudflare 계정 이름 — 보통 "<이메일>'s Account" (계정 ID 를 여기서 만든다) */
    accountName: 'Store Owner',
    scripts: new Map<string, { tags: string[]; metadata: Record<string, unknown> }>(),
    failedUploads: 0,
    uploads: [] as { name: string; metadata: Record<string, unknown>; script: string }[],
    subdomainEnabled: new Set<string>(),
  };
  const ok = (result: unknown) => ({ success: true, errors: [], result });

  const status = async () =>
    (await (await fetch(`${base}/api/external-access`)).json()) as {
      mode: string;
      connectionState: string;
      connectionMessage: string | null;
      publicUrl: string | null;
      relayWorkerUrl: string | null;
      apiTokenTemplateUrl: string;
      devices: { deviceId: string }[];
    };
  const post = (path: string, body: unknown, as: Record<string, string>, method = 'POST') =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...as }, body: JSON.stringify(body) });
  const deploy = (body: Record<string, unknown>, as = owner) => post('/api/external-access/relay/deploy', body, as);
  /** "403 OWNER_ONLY" 처럼 상태 코드와 거절 코드를 함께 본다 */
  const refusal = async (r: Promise<Response>) => {
    const res = await r;
    return `${res.status} ${((await res.json()) as { code?: string }).code}`;
  };
  const running = () => waitFor(async () => ((await status()).connectionState === 'RUNNING' ? true : null));

  beforeAll(async () => {
    cfApi = Fastify({ logger: false });
    cfApi.removeAllContentTypeParsers();
    cfApi.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    cfApi.addHook('onRequest', async (req, reply) => {
      if (req.headers.authorization !== `Bearer ${GOOD_TOKEN}`) {
        return reply.code(403).send({ success: false, errors: [{ code: 9109, message: 'Invalid access token' }], result: null });
      }
    });
    cfApi.get('/accounts', async () => ok([{ id: 'acc-1', name: cf.accountName }]));
    cfApi.get('/accounts/acc-1/workers/subdomain', async (_req, reply) =>
      cf.accountSubdomain
        ? ok({ subdomain: cf.accountSubdomain })
        : reply.code(404).send({ success: false, errors: [{ code: 10007, message: 'workers.dev subdomain not found' }], result: null }),
    );
    // 실제 Cloudflare 처럼: 이미 이름이 있으면 덮어쓰지 않는다(409 · 10036) — 지우고(DELETE) 다시 만들어야 한다
    cfApi.put('/accounts/acc-1/workers/subdomain', async (req, reply) => {
      if (cf.accountSubdomain) {
        return reply.code(409).send({ success: false, errors: [{ code: 10036, message: 'Account already has an associated subdomain.' }], result: null });
      }
      cf.accountSubdomain = (JSON.parse((req.body as Buffer).toString('utf8')) as { subdomain: string }).subdomain;
      return ok({ subdomain: cf.accountSubdomain });
    });
    // 실제 Cloudflare 처럼 본문 없이 204 로 답한다
    cfApi.delete('/accounts/acc-1/workers/subdomain', async (_req, reply) => {
      cf.accountSubdomain = null;
      return reply.code(204).send();
    });
    cfApi.get('/accounts/acc-1/workers/scripts', async () => ok([...cf.scripts].map(([id, s]) => ({ id, tags: s.tags }))));
    cfApi.get('/accounts/acc-1/workers/scripts/:name/settings', async (req, reply) => {
      const name = (req.params as { name: string }).name;
      return cf.scripts.has(name) ? ok({}) : reply.code(404).send({ success: false, errors: [{ code: 10007, message: 'Worker not found' }], result: null });
    });
    cfApi.put('/accounts/acc-1/workers/scripts/:name', async (req, reply) => {
      const { name } = req.params as { name: string };
      if (name === 'migration-clash') {
        cf.failedUploads++;
        return reply.code(400).send({ success: false, errors: [{ code: 10079, message: 'migration conflict' }], result: null });
      }
      const raw = (req.body as Buffer).toString('utf8');
      const part = (field: string) => new RegExp(`name="${field}"[^\\r\\n]*\\r\\n(?:[^\\r\\n]+\\r\\n)*\\r\\n([\\s\\S]*?)\\r\\n--`).exec(raw)?.[1] ?? '';
      const metadata = JSON.parse(part('metadata')) as Record<string, unknown>;
      const script = part('relay\\.js');
      const existed = cf.scripts.has(name);
      // 실제 Cloudflare 처럼: 이미 적용된 마이그레이션 태그를 다시 보내면 거절
      if (existed && metadata.migrations) {
        return reply.code(400).send({ success: false, errors: [{ code: 10079, message: 'migration tag precondition failed' }], result: null });
      }
      cf.uploads.push({ name, metadata, script });
      cf.scripts.set(name, { tags: (metadata.tags as string[]) ?? [], metadata });
      const secret = (metadata.bindings as { type: string; name: string; text?: string }[]).find((b) => b.name === 'RELAY_SECRET')!.text!;
      if (harness) previousHarnesses.push(harness); // 신규 주소 생성은 기존 Worker 를 종료하지 않는다.
      harness = await startWorkerHarness(script, secret);
      return ok({ id: name });
    });
    cfApi.delete('/accounts/acc-1/workers/scripts/:name', async (req) => {
      cf.scripts.delete((req.params as { name: string }).name);
      return ok(null);
    });
    cfApi.post('/accounts/acc-1/workers/scripts/:name/subdomain', async (req) => {
      cf.subdomainEnabled.add((req.params as { name: string }).name);
      return ok({ enabled: true });
    });
    await cfApi.listen({ host: '127.0.0.1', port: 0 });
    const addr = cfApi.server.address();
    cfApiBase = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Relay Test Store', country: 'ID', seedSampleCatalog: true });
    hub = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval,
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
      cloudflareApi: { apiBase: cfApiBase, workerUrlFor: () => harness!.url },
    });
    base = `http://127.0.0.1:${hub.port}`;
    owner = await adminSessionHeaders(hub); // 점주의 웹 계정 (사장님앱도 이 계정으로 들어온다)
    cashier = await posSessionHeaders(hub, '1002', '222222');
  });

  afterAll(async () => {
    await Promise.all([harness?.close(), ...previousHarnesses.map(previous => previous.close())]);
    hub.app.server.closeAllConnections();
    await hub.close();
    cfApi.server.closeAllConnections();
    await cfApi.close();
  });

  it('토큰 생성 화면 딥링크를 주고(Workers 스크립트 편집 권한), 배포 전에는 꺼져 있다', async () => {
    const s = await status();
    expect(s.mode).toBe('OFF');
    expect(s.relayWorkerUrl).toBeNull();
    const link = new URL(s.apiTokenTemplateUrl);
    expect(link.origin + link.pathname).toBe('https://dash.cloudflare.com/profile/api-tokens');
    // workers.dev 주소 만들기에 필요한 Workers 스크립트 편집 권한만 (내 도메인용 권한은 없앰, 2026-12-02)
    expect(JSON.parse(link.searchParams.get('permissionGroupKeys')!)).toEqual([{ key: 'workers_scripts', type: 'edit' }]);
    expect(link.searchParams.has('zoneId')).toBe(false);
  });

  it('주소 만들기는 매장주(점주) 세션 · 올바른 매장 ID · 유효한 Cloudflare 토큰이 모두 있어야 한다', async () => {
    expect(await refusal(deploy({ apiToken: GOOD_TOKEN, storeId: 'ktteok-smg' }, {}))).toBe('403 OWNER_ONLY');
    expect(await refusal(deploy({ apiToken: GOOD_TOKEN, storeId: 'ktteok-smg' }, cashier))).toBe('403 OWNER_ONLY');
    for (const bad of ['ab', '-ktteok', 'ktteok-', 'K TTEOK', 'a'.repeat(31), 'kt_teok']) {
      expect((await deploy({ apiToken: GOOD_TOKEN, storeId: bad })).status, bad).toBe(400);
    }
    const wrongToken = await deploy({ apiToken: 'cf-wrong-token-0123456789abcdef', storeId: 'ktteok-smg' });
    expect(wrongToken.status).toBe(400);
    expect(((await wrongToken.json()) as { message: string }).message).toContain('Cloudflare');
    expect(cf.uploads).toHaveLength(0);
    expect((await status()).mode).toBe('OFF');
    // 주소를 만들기 전에는 RELAY 모드를 켤 수 없다
    expect((await post('/api/external-access', { mode: 'RELAY' }, owner, 'PUT')).status).toBe(400);
  });

  it('주소를 만들면 Worker 가 올라가고(무료 플랜용 SQLite Durable Object + 연결 비밀), 허브가 먼저 연결을 건다', async () => {
    const res = await deploy({ apiToken: GOOD_TOKEN, storeId: 'KTteok-SMG' });
    expect(res.status).toBe(200);
    await running();
    const s = await status();
    expect(s.mode).toBe('RELAY');
    expect(s.publicUrl).toBe(harness!.url);
    expect(s.relayWorkerUrl).toBe(harness!.url);
    expect(harness!.hubConnections()).toBe(1);

    expect(cf.accountSubdomain).toBe('ktteok-smg');
    expect(cf.subdomainEnabled.has('ktteok-smg')).toBe(true);
    const up = cf.uploads[0]!;
    expect(up.name).toBe('ktteok-smg');
    expect(up.metadata.main_module).toBe('relay.js');
    // POSCraft 표시 + 이 매장 표시(허브 지문) — 매장 ID 를 바꿔 다시 만들 때 이 매장의 옛 Worker 만 골라 지운다
    expect(up.metadata.tags).toEqual(['poscraft-lite', expect.stringMatching(/^poscraft-store-hub-[a-z0-9]+$/)]);
    expect(up.metadata.migrations).toEqual({ new_tag: 'v1', new_sqlite_classes: ['HubRelay'] });
    const bindings = up.metadata.bindings as { type: string; name: string; class_name?: string; text?: string }[];
    expect(bindings.find((b) => b.name === 'RELAY')).toMatchObject({ type: 'durable_object_namespace', class_name: 'HubRelay' });
    expect(bindings.find((b) => b.name === 'RELAY_SECRET')!.text!.length).toBeGreaterThanOrEqual(40);
    expect(up.script).toContain('export class HubRelay');

    // Cloudflare API 토큰은 어디에도 저장하지 않는다
    expect(JSON.stringify(s)).not.toContain(GOOD_TOKEN);
    const dump = JSON.stringify([
      opened.sqlite.prepare('select * from external_relay_config').all(),
      opened.sqlite.prepare('select * from external_access_config').all(),
    ]);
    expect(dump).not.toContain(GOOD_TOKEN);
    expect(dump).toContain(harness!.url);
  });

  it('Worker 주소로 들어온 요청은 게이트웨이 규칙을 그대로 따른다 — 미등록 401, 등록 후 사장님앱 경로만', async () => {
    const w = harness!.url;
    expect((await fetch(`${w}/api/owner/bootstrap`)).status).toBe(401);
    expect((await fetch(`${w}/owner/`, { headers: { accept: 'text/html' }, redirect: 'manual' })).status).toBe(401);
    // 허브 전용 통로는 비밀 없이는 열리지 않고, 그 밖의 내부 경로는 없다
    expect((await fetch(`${w}/__hub`)).status).toBe(403);
    expect((await fetch(`${w}/__hub`, { headers: { authorization: 'Bearer guess' } })).status).toBe(403);
    expect((await fetch(`${w}/__ws-auth`)).status).toBe(404);

    const created = await post('/api/external-access/pair-codes', { label: '사장님 폰' }, owner);
    expect(created.status).toBe(200);
    const { pairUrl } = (await created.json()) as { pairUrl: string };
    expect(pairUrl.startsWith(`${w}/p/`)).toBe(true);

    const preview = await fetch(pairUrl, { headers: { 'accept-language': 'id' } });
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain('<form method="post"');
    const paired = await fetch(pairUrl, { method: 'POST', redirect: 'manual' });
    expect(paired.status).toBe(303);
    expect(paired.headers.get('location')).toBe('/owner/');
    cookie = paired.headers.getSetCookie()[0]!.split(';')[0]!;
    expect(cookie.startsWith('__Host-pclite_dev=')).toBe(true);

    const h = { cookie };
    // 기기 등록 + 사장님앱 로그인 세션(Authorization)이 Worker 와 게이트웨이를 거쳐 허브까지 전달된다
    expect((await fetch(`${w}/api/owner/bootstrap`, { headers: h })).status).toBe(401);
    const login = await fetch(`${w}/api/owner/login`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(OWNER_APP) });
    expect(login.status).toBe(200);
    ownerSession = { cookie, authorization: `Bearer ${((await login.json()) as { sessionToken: string }).sessionToken}` };
    const boot = await fetch(`${w}/api/owner/bootstrap`, { headers: ownerSession });
    expect(boot.status).toBe(200);
    expect(boot.headers.get('cache-control')).toBe('no-store');
    expect(((await boot.json()) as { storeName: string }).storeName).toBe('Relay Test Store');
    const photo = await fetch(`${w}/media/010100_1.jpg`, { headers: h });
    expect(photo.status).toBe(200);
    expect(photo.headers.get('content-type')).toContain('image/jpeg');
    expect((await photo.arrayBuffer()).byteLength).toBeGreaterThan(10_000);

    for (const [method, p] of [['GET', '/api/store/bootstrap'], ['PATCH', '/api/store/settings'], ['GET', '/admin/'], ['GET', '/pos/'], ['POST', '/api/checkout']] as const) {
      const res = await fetch(`${w}${p}`, { method, headers: { ...h, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) });
      expect(res.status, `${method} ${p}`).toBe(404);
    }
    const foreign = await fetch(`${w}/api/owner/login`, {
      method: 'POST',
      headers: { ...h, 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify(OWNER_APP),
    });
    expect(foreign.status).toBe(403);
  });

  it('실시간 알림도 Worker 를 거쳐 등록 기기에만, 종류만 전달된다', async () => {
    const w = harness!.url;
    expect((await wsUpgrade(w, {})).status).toBe(401);
    const live = await wsUpgrade(w, { cookie });
    expect(live.status).toBe(101);
    let received = '';
    live.socket!.on('data', (d: Buffer) => (received += d.toString('utf8')));
    hub.broadcast({ type: 'store.settings_updated', payload: { settings: { paymentConfigJson: '{"apiServerKey":"SECRET-KEY-123"}' } } });
    hub.broadcast({ type: 'approval.requested', payload: { probe: 'relay-payload' } });
    await waitFor(() => received.includes('approval.requested'));
    expect(received).toContain('store.settings_updated');
    expect(received).not.toContain('SECRET-KEY-123');
    expect(received).not.toContain('relay-payload');
    live.socket!.destroy();
  });

  it('인터넷이 잠깐 끊겨도 허브가 다시 연결해 같은 주소로 계속 동작한다', async () => {
    harness!.dropHub();
    await waitFor(async () => ((await status()).connectionState !== 'RUNNING' ? true : null));
    await running();
    expect(harness!.hubConnections()).toBe(1);
    expect((await fetch(`${harness!.url}/api/owner/bootstrap`, { headers: ownerSession })).status).toBe(200);
  });

  it('기기 등록을 해제하면 Worker 에 붙어 있던 실시간 연결도 끊기고 401 이 된다', async () => {
    const w = harness!.url;
    const live = await wsUpgrade(w, { cookie });
    expect(live.status).toBe(101);
    // Worker 가 그 기기의 연결에 종료 프레임(0x88, 코드 4001)을 보낸다
    const closeCode = new Promise<number>((resolve) => {
      live.socket!.on('data', (d: Buffer) => {
        if (d[0] === 0x88 && d.length >= 4) resolve(d.readUInt16BE(2));
      });
    });
    const deviceId = (await status()).devices[0]!.deviceId;
    expect((await post(`/api/external-access/devices/${deviceId}/revoke`, {}, owner)).status).toBe(200);
    expect(await Promise.race([closeCode, new Promise<number>((r) => setTimeout(() => r(-1), 3000))])).toBe(4001);
    live.socket!.destroy();
    expect((await fetch(`${w}/api/owner/bootstrap`, { headers: { cookie } })).status).toBe(401);
  });

  it('껐다가 토큰 없이 다시 켤 수 있고, 꺼져 있는 동안 Worker 는 "매장 PC 꺼짐" 안내를 준다', async () => {
    const w = harness!.url;
    expect((await post('/api/external-access', { mode: 'OFF' }, owner, 'PUT')).status).toBe(200);
    await waitFor(() => harness!.hubConnections() === 0);
    const offline = await fetch(`${w}/owner/`);
    expect(offline.status).toBe(503);
    expect(await offline.text()).toContain('매장 PC');
    expect((await post('/api/external-access', { mode: 'RELAY' }, owner, 'PUT')).status).toBe(200);
    await running();
    expect((await status()).publicUrl).toBe(w);
  });

  it('기존 주소는 같은 지문·이전 이름·POSCraft 태그가 있어도 덮어쓰지 않는다', async () => {
    cf.scripts.set('my-blog', { tags: [], metadata: {} });
    const before = cf.uploads.length;
    for (const storeId of ['my-blog', 'ktteok-smg']) {
      expect((await deploy({ apiToken: GOOD_TOKEN, storeId })).status).toBe(409);
    }
    expect(cf.uploads.length).toBe(before);
    await running();
    expect(harness!.hubConnections()).toBe(1);
  });

  it('새 주소를 만들어도 이전 Worker 와 계정 하위 도메인을 보존한다', async () => {
    cf.accountName = "store-owner@example.com's Account";
    cf.scripts.set('other-store', { tags: ['poscraft-lite', 'poscraft-store-hub-other'], metadata: {} });
    const peek = await post('/api/external-access/relay/account', { apiToken: GOOD_TOKEN, storeId: 'ktteok-smg2' }, owner);
    expect(peek.status).toBe(200);
    expect(await peek.json()).toEqual({ accountSubdomain: 'ktteok-smg', action: 'keep' });
    const oldTags = [...cf.scripts.get('ktteok-smg')!.tags];
    expect((await deploy({ apiToken: GOOD_TOKEN, storeId: 'ktteok-smg2' })).status).toBe(200);
    expect(cf.accountSubdomain).toBe('ktteok-smg');
    expect(cf.scripts.has('ktteok-smg')).toBe(true);
    expect(cf.scripts.has('my-blog')).toBe(true);
    expect(cf.scripts.has('other-store')).toBe(true);
    const tags = cf.uploads.at(-1)!.metadata.tags as string[];
    expect(tags.some(t => t.startsWith('poscraft-store-hub-'))).toBe(true);
    expect(tags).not.toEqual(oldTags);
    await running();
    cf.accountName = 'Store Owner';
  });

  it('예전 DB 에 내 도메인 값이 남아 있어도 외부 주소 · 등록 QR 은 늘 workers.dev 주소다 (내 도메인 기능 없앰, 2026-12-02)', async () => {
    opened.sqlite.prepare("update external_relay_config set custom_hostname = 'pos.ktteok.com'").run();
    const s = await status();
    expect(s.publicUrl).toBe(harness!.url);
    expect(s).not.toHaveProperty('customHostname');
    const pair = (await (await post('/api/external-access/pair-codes', {}, owner)).json()) as { pairUrl: string };
    expect(pair.pairUrl.startsWith(`${harness!.url}/p/`)).toBe(true);
    // 내 도메인 API 는 없다
    expect((await post('/api/external-access/relay/zones', { apiToken: GOOD_TOKEN }, owner)).status).toBe(404);
    expect((await post('/api/external-access/relay/custom-domain/clear', {}, owner)).status).toBe(404);
  });
  it('신규 배포의 migration 충돌은 PUT 재시도 없이 중단한다', async () => {
    const before = opened.sqlite.prepare("SELECT * FROM external_relay_config").get();
    expect((await deploy({ apiToken: GOOD_TOKEN, storeId: 'migration-clash' })).status).toBe(400);
    expect(cf.failedUploads).toBe(1);
    expect(opened.sqlite.prepare("SELECT * FROM external_relay_config").get()).toEqual(before);
    expect(cf.scripts.has('migration-clash')).toBe(false);
  });

  it('정상 설치 재시작은 같은 주소·키·등록을 유지하고 자동 재연결한다', async () => {
    const before = opened.sqlite.prepare("SELECT * FROM external_relay_config").get();
    const devices = opened.sqlite.prepare("SELECT * FROM external_devices").all();
    const uploads = cf.uploads.length;
    await hub.close();
    hub = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval, openedDb: opened,
      host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true,
      cloudflareApi: { apiBase: cfApiBase, workerUrlFor: () => harness!.url } });
    base = `http://127.0.0.1:${hub.port}`;
    await running();
    expect(opened.sqlite.prepare("SELECT * FROM external_relay_config").get()).toEqual(before);
    expect(opened.sqlite.prepare("SELECT * FROM external_devices").all()).toEqual(devices);
    expect(cf.uploads.length).toBe(uploads);
  });

});
