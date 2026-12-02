import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LITE_NETWORK_DEFAULTS, discoverMainPosHub } from '../src/index.js';

// 구형 Android 시스템 WebView(Chrome 83)에는 AbortSignal.timeout(103+)과 Promise.any(85+)가 없다.
// 태블릿 APK(KDS · 테이블오더)가 그 엔진에서도 메인 허브를 찾을 수 있어야 한다.
describe('허브 자동 찾기 — 구형 WebView(Chrome 83) 엔진 호환', () => {
  let server: http.Server;
  let port = 0;
  const savedTimeout = AbortSignal.timeout;
  const savedAny = Promise.any;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/api/discover') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            magic: LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC,
            hubUid: 'HUB-LEGACYTEST',
            macAddresses: ['AA:BB:CC:DD:EE:FF'],
            mdnsHostname: 'poscraft-legacy.local',
            storeCode: '0001-001',
            storeName: 'Legacy Engine Store',
            country: 'ID',
            mainPosUrl: `http://127.0.0.1:${port}`,
            adminUrl: null,
            version: '0.1.0',
            kdsRolesAvailable: ['PREP', 'SERVE', 'PICKUP', 'MONITOR'],
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    // 구형 엔진처럼 두 API 를 없앤다
    (AbortSignal as unknown as { timeout?: unknown }).timeout = undefined;
    (Promise as unknown as { any?: unknown }).any = undefined;
  });

  afterAll(async () => {
    (AbortSignal as unknown as { timeout: unknown }).timeout = savedTimeout;
    (Promise as unknown as { any: unknown }).any = savedAny;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('AbortSignal.timeout 이 없어도 QR(?hub=)로 받은 주소에 연결한다', async () => {
    const hit = await discoverMainPosHub({ explicitUrl: `http://127.0.0.1:${port}`, enableFullSubnetScan: false });
    expect(hit?.matchedStage).toBe('EXPLICIT');
    expect(hit?.beacon.storeName).toBe('Legacy Engine Store');
  });

  it('Promise.any 가 없어도 후보 주소들을 동시에 두드려 먼저 응답한 허브를 고른다', async () => {
    const hit = await discoverMainPosHub({ currentHostname: '127.0.0.1', port, enableFullSubnetScan: false, timeoutMs: 1500 });
    expect(hit?.matchedStage).toBe('STAGE2_MDNS_OR_CANDIDATE');
    expect(hit?.hubUrl).toBe(`http://127.0.0.1:${port}`);
  });

  it('응답 없는 주소는 정해진 시간 안에 포기한다 (시간 제한이 실제로 걸린다)', async () => {
    // 연결은 받지만 응답을 보내지 않는 서버
    const silent = http.createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const silentAddr = silent.address();
    const silentPort = typeof silentAddr === 'object' && silentAddr ? silentAddr.port : 0;
    const started = Date.now();
    // port 도 같은 "응답 없는 포트"로 지정한다 — 기본 포트(4110)를 쓰면 이 PC 에서 실제로 돌고 있는 허브를 찾아 버린다
    const hit = await discoverMainPosHub({
      lastKnownUrl: `http://127.0.0.1:${silentPort}`,
      port: silentPort,
      enableFullSubnetScan: false,
      timeoutMs: 400,
    });
    const elapsed = Date.now() - started;
    silent.closeAllConnections();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    expect(hit).toBeNull();
    expect(elapsed).toBeLessThan(3000);
  });
});
