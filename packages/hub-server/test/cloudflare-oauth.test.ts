import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, posSessionHeaders } from './admin-session.js';

let approvedRelay: string | null = null;
const relayApproval = {
  matches: (value: string) => approvedRelay === value,
  approve: (value: string) => { approvedRelay = value; },
};



/** Cloudflare 공식 로그인(OAuth · PKCE): 시작은 메인 PC + 매장주(점주) 세션, 돌아오기는 같은 PC · 1회용 state · PKCE 비밀로 토큰 교환 */
describe('Cloudflare 로그인 (OAuth · PKCE)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let notReady: RunningHubServer;
  const tokenCalls: URLSearchParams[] = [];
  /** 관리자 웹 점주 세션(두 허브 각각) · 캐셔(1002) 계산대 PIN 세션 */
  let owner: Record<string, string> = {};
  let ownerNotReady: Record<string, string> = {};
  let cashier: Record<string, string> = {};

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'OAuth Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval,
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      cloudflareApi: {
        // 배포 단계는 닿지 않는 주소 — 이 시험은 로그인 · 토큰 교환까지만 본다
        apiBase: 'http://127.0.0.1:9',
        oauth: {
          clientId: 'test-client',
          authorizeUrl: 'https://dash.cloudflare.com/oauth2/auth',
          tokenUrl: 'https://dash.cloudflare.com/oauth2/token',
          redirectUri: 'https://deploy.poscraft.biz/callback',
          scopes: ['workers-platform.write'],
        },
        oauthFetch: (async (_url: string, init?: RequestInit) => {
          tokenCalls.push(new URLSearchParams(String(init?.body ?? '')));
          return new Response(JSON.stringify({ access_token: 'cf-oauth-token-0123456789', token_type: 'bearer' }), { status: 200 });
        }) as unknown as typeof fetch,
      },
    });
    const opened2 = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened2, { storeName: 'No OAuth', country: 'KR', seedSampleCatalog: false });
    notReady = await startLiteHubServer({ relayInstallationId: 'qa-installation', relayApproval,
      openedDb: opened2,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      cloudflareApi: { oauth: { clientId: '', authorizeUrl: 'https://x', tokenUrl: 'https://x', redirectUri: 'https://x', scopes: [] } },
    });
    owner = await adminSessionHeaders(hub);
    ownerNotReady = await adminSessionHeaders(notReady);
    cashier = await posSessionHeaders(hub, '1002', '222222');
  });

  afterAll(async () => {
    await hub.close();
    await notReady.close();
  });

  const start = (h: RunningHubServer, body: unknown, headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
    h.app.inject({ method: 'POST', url: '/api/external-access/oauth/start', payload: body, headers, remoteAddress });
  const outcome = (res: { statusCode: number; json(): unknown }) => `${res.statusCode} ${(res.json() as { code?: string }).code}`;

  it('클라이언트 ID 가 없으면 로그인 버튼을 쓸 수 없고(토큰 붙여넣기만), 시작은 메인 PC + 매장주(점주) 세션', async () => {
    expect((await start(notReady, { storeId: 'my-store' }, ownerNotReady)).statusCode).toBe(409);
    expect((await notReady.app.inject({ method: 'GET', url: '/api/external-access/oauth/result' })).json()).toMatchObject({ ready: false });
    expect(outcome(await start(hub, { storeId: 'my-store' }, owner, '192.168.1.40'))).toBe('403 MAIN_PC_ONLY');
    expect(outcome(await start(hub, { storeId: 'my-store' }, {}))).toBe('403 OWNER_ONLY');
    expect(outcome(await start(hub, { storeId: 'my-store' }, cashier))).toBe('403 OWNER_ONLY');
    expect((await start(hub, { storeId: 'X' }, owner)).statusCode).toBe(400);
  });

  it('동의 화면 주소: 정거장 돌려보내기 · state(난수.포트) · S256 PKCE, 돌아오면 같은 비밀로 교환하고 state 는 한 번만', async () => {
    const res = await start(hub, { storeId: 'my-store' }, owner);
    expect(res.statusCode).toBe(200);
    const url = new URL((res.json() as { authorizeUrl: string }).authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://dash.cloudflare.com/oauth2/auth');
    expect(url.searchParams.get('client_id')).toBe('test-client');
    expect(url.searchParams.get('redirect_uri')).toBe('https://deploy.poscraft.biz/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const state = url.searchParams.get('state')!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{16,128}\.\d{4,5}$/);
    const challenge = url.searchParams.get('code_challenge')!;

    // 다른 기기(LAN)에서 온 돌아오기는 거절
    const lan = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=c1&state=${state}`, remoteAddress: '192.168.1.40' });
    expect(lan.statusCode).toBe(403);

    const cb = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=c1&state=${state}`, remoteAddress: '127.0.0.1' });
    expect(cb.headers['content-type']).toContain('text/html');
    // 토큰 교환은 PKCE 비밀로 — 그 비밀의 S256 이 동의 화면에 보낸 값과 같다
    const call = tokenCalls.at(-1)!;
    expect(call.get('grant_type')).toBe('authorization_code');
    expect(call.get('code')).toBe('c1');
    expect(call.get('client_id')).toBe('test-client');
    expect(createHash('sha256').update(call.get('code_verifier')!).digest('base64url')).toBe(challenge);
    // 배포 단계(가짜 주소)에서 실패한 결과가 창에 나오고, 토큰은 화면에 나오지 않는다
    expect(cb.body).not.toContain('cf-oauth-token');
    expect((await hub.app.inject({ method: 'GET', url: '/api/external-access/oauth/result' })).json()).toMatchObject({ ready: true, last: { ok: false } });

    // 같은 state 를 다시 쓰면 만료로 거절
    const again = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=c2&state=${state}`, remoteAddress: '127.0.0.1' });
    expect(again.statusCode).toBe(400);
  });

  it('설치본 기본값: 배포자 공개 앱 (정거장 돌려보내기 · 필요한 권한)', async () => {
    const { CLOUDFLARE_OAUTH } = await import('../src/cloudflare-oauth.js');
    expect(CLOUDFLARE_OAUTH.clientId).toMatch(/^[0-9a-f]{32}$/);
    expect(CLOUDFLARE_OAUTH.redirectUri).toBe('https://deploy.poscraft.biz/callback');
    // workers.dev 주소 만들기에 필요한 두 가지만 — 내 도메인용(경로 편집 · 도메인 읽기)은 요청하지 않는다 (2026-12-02)
    expect(CLOUDFLARE_OAUTH.scopes).toEqual(['workers-scripts.admin', 'account-settings.read']);
  });

  it('로그인을 다시 시작하면 가장 최근 요청만 쓸 수 있다 — 남아 있는 예전 로그인 창에서 끝내도 주소를 또 만들지 않는다', async () => {
    const stateOf = async () => new URL(((await start(hub, { storeId: 'my-store' }, owner)).json() as { authorizeUrl: string }).authorizeUrl).searchParams.get('state')!;
    const older = await stateOf();
    const newer = await stateOf();
    const before = tokenCalls.length;
    const stale = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=old&state=${older}`, remoteAddress: '127.0.0.1' });
    expect(stale.statusCode).toBe(400);
    expect(tokenCalls.length).toBe(before);
    const fresh = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=new&state=${newer}`, remoteAddress: '127.0.0.1' });
    expect(fresh.statusCode).not.toBe(400);
    expect(tokenCalls.length).toBe(before + 1);
    expect(tokenCalls.at(-1)!.get('code')).toBe('new');
  });

  it('지금 요청과 이어지지 않는 콜백(예전 · 모르는 state, 다른 기기)은 결과를 바꾸지 않는다 — 관리자 웹 기다림이 잘못 끝나지 않게', async () => {
    const result = async () => ((await hub.app.inject({ method: 'GET', url: '/api/external-access/oauth/result' })).json() as { last: { ok: boolean; at: string } | null }).last;
    const stateOf = async () => new URL(((await start(hub, { storeId: 'my-store' }, owner)).json() as { authorizeUrl: string }).authorizeUrl).searchParams.get('state')!;
    const older = await stateOf();
    const newer = await stateOf();
    expect(await result()).toBeNull();
    // 예전 창(대체된 요청) · 모르는 state · LAN 기기: 끝 페이지는 실패 안내지만 결과는 그대로, 관리자 웹에 알리지도 · 스스로 닫지도 않는다
    const stale = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=old&state=${older}`, remoteAddress: '127.0.0.1' });
    expect(stale.statusCode).toBe(400);
    expect(stale.body).not.toContain('BroadcastChannel');
    expect(stale.body).not.toContain('window.close');
    const unknown = await hub.app.inject({ method: 'GET', url: '/api/external-access/oauth/callback?code=x&state=AAAAAAAAAAAAAAAAAAAAAAAA.4110', remoteAddress: '127.0.0.1' });
    expect(unknown.statusCode).toBe(400);
    const lan = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=x&state=${newer}`, remoteAddress: '192.168.1.40' });
    expect(lan.statusCode).toBe(403);
    expect(await result()).toBeNull();
    // LAN 기기가 부른 것도 지금 요청을 쓰지 않는다 — 같은 PC 의 새 창 콜백은 그대로 처리 · 기록
    const fresh = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=new&state=${newer}`, remoteAddress: '127.0.0.1' });
    expect(fresh.statusCode).not.toBe(400);
    expect(fresh.body).toContain('BroadcastChannel');
    const last = await result();
    expect(last).not.toBeNull();
    expect(tokenCalls.at(-1)!.get('code')).toBe('new');
    // 이미 쓴 요청을 다시 부르면 결과는 그대로(앞의 기록 유지)
    await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?code=again&state=${newer}`, remoteAddress: '127.0.0.1' });
    expect(await result()).toEqual(last);
  });

  it('동의를 취소하면 그 사실을 보여 준다', async () => {
    const res = await start(hub, { storeId: 'my-store' }, owner);
    const state = new URL((res.json() as { authorizeUrl: string }).authorizeUrl).searchParams.get('state')!;
    const cb = await hub.app.inject({ method: 'GET', url: `/api/external-access/oauth/callback?error=access_denied&state=${state}`, remoteAddress: '127.0.0.1' });
    expect(cb.statusCode).toBe(400);
    expect(cb.body).toContain('access_denied');
    // 끝 페이지는 관리자 웹에 끝난 것만 알리고(실패 — 닫지 않음), state 는 스크립트에 넣지 않는다
    const script = cb.body.slice(cb.body.indexOf('<script>'), cb.body.indexOf('</script>'));
    expect(script).toContain('poscraft-cf-login');
    expect(script).toContain('"ok":false');
    expect(script).not.toContain(state);
    expect(cb.body).not.toContain('window.close');
  });
});
