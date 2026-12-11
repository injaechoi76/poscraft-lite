import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LITE_NETWORK_DEFAULTS } from '@poscraft-lite/core';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { GATEWAY_MARKER_HEADER } from '../src/external-access.js';
import { isPrivateSourceAddress, shouldAnswerDiscovery } from '../src/network-guard.js';

/**
 * 공인 IP 에서 온 요청 거절 — 매장 밖 관리자 PC 는 VPN(100.64.0.0/10)만 지원하고, 공유기 포트포워딩으로 들어온 요청은 막는다.
 * (로그인 없이 되는 기기용 기능 · /ws 방송이 인터넷에 열리지 않게)
 */
const PUBLIC = '203.0.113.5';
const ALLOWED = ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.1.2.3', '172.16.0.9', '172.31.255.1', '192.168.0.20', '169.254.10.1', '100.64.0.1', '100.101.102.103', '100.127.255.254', '::ffff:192.168.1.50', '::ffff:100.80.1.2', 'fe80::1', 'fe80::1%12', 'fd12:3456::1', 'fc00::1'];
const BLOCKED = [PUBLIC, '8.8.8.8', '172.32.0.1', '172.15.255.255', '100.63.255.255', '100.128.0.1', '11.0.0.1', '192.169.0.1', '::ffff:203.0.113.5', '2001:db8::1', '2606:4700::1111', 'fec0::1', '', 'not-an-ip'];

describe('출발지 주소 구분 (사설 · loopback · 링크로컬 · CGNAT(VPN) 만 받는다)', () => {
  it.each(ALLOWED)('%s 는 받는다', (ip) => expect(isPrivateSourceAddress(ip)).toBe(true));
  it.each(BLOCKED)('%s 는 거절한다', (ip) => expect(isPrivateSourceAddress(ip)).toBe(false));
  it('주소가 없으면 거절한다', () => expect(isPrivateSourceAddress(undefined)).toBe(false));
});

describe('UDP 41234 찾기 — 공인 출발지는 답하지 않는다', () => {
  const magic = LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC;
  it('같은 공유기 · VPN 에서 온 찾기 신호에는 답한다', () => {
    expect(shouldAnswerDiscovery(magic, '192.168.0.31')).toBe(true);
    expect(shouldAnswerDiscovery(`${magic} kds`, '100.70.1.2')).toBe(true);
  });
  it('공인 IP 에서 온 찾기 신호 · 다른 패킷에는 답하지 않는다', () => {
    expect(shouldAnswerDiscovery(magic, PUBLIC)).toBe(false);
    expect(shouldAnswerDiscovery('hello', '192.168.0.31')).toBe(false);
  });
});

describe('UDP 41234 찾기 — 허브 배선', () => {
  // 출발지를 꾸민 UDP 는 보낼 수 없어, 허브의 비콘 응답 처리가 이 판단 함수를 쓰는지 소스에서 확인한다
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const handler = /udpSocket\.on\('message', \(msg, rinfo\) => \{([\s\S]*?)\r?\n {4}\}\);/.exec(src)?.[1] ?? '';
  it('비콘 응답은 shouldAnswerDiscovery(글, 보낸 주소) 를 통과할 때만 보낸다', () => {
    expect(handler).toMatch(/if \(shouldAnswerDiscovery\(text, rinfo\.address\)\) \{/);
    expect(handler).not.toMatch(/DISCOVERY_MAGIC/);
    expect(handler.indexOf('shouldAnswerDiscovery')).toBeLessThan(handler.indexOf('.send('));
  });
});

for (const role of ['MAIN_POS_ONLY', 'ADMIN_DB_ONLY', 'ALL_IN_ONE'] as const) {
  describe(`허브(${role}) — 공인 IP 요청 거절`, () => {
    let db: OpenedLiteDb;
    let hub: RunningHubServer;

    beforeAll(async () => {
      db = openLiteDb(':memory:');
      initializeStoreIfEmpty(db, { storeName: 'Guard Store', country: 'KR', seedSampleCatalog: false });
      hub = await startLiteHubServer({ openedDb: db, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, installRole: role });
    });
    afterAll(async () => {
      await hub.close();
      db.close();
    });

    it('공인 IP 에서 온 HTTP 요청은 403 PUBLIC_NETWORK_BLOCKED (로그인 없이 되는 기기용 기능 · 관리자 웹 · 동기화 모두)', async () => {
      for (const [method, url] of [
        ['GET', '/api/health'],
        ['GET', '/api/kds/board'],
        ['POST', '/api/orders/submit'],
        ['GET', '/api/device-admin/pin-info'],
        ['GET', '/admin/'],
        ['POST', '/api/sync/pair'],
        ['GET', '/api/sync/hello?nonce=nnnnnnnnnnnnnnnnnnnnnnnn'],
      ] as const) {
        const res = await hub.app.inject({ method, url, remoteAddress: PUBLIC, headers: { 'accept-language': 'ko' } });
        expect(res.statusCode, `${method} ${url}`).toBe(403);
        expect(res.json(), `${method} ${url}`).toMatchObject({ code: 'PUBLIC_NETWORK_BLOCKED' });
      }
      // IPv4-mapped 로 와도 같다
      const mapped = await hub.app.inject({ method: 'GET', url: '/api/health', remoteAddress: `::ffff:${PUBLIC}` });
      expect(mapped.statusCode).toBe(403);
      // 이유가 화면 언어로 보인다
      const en = await hub.app.inject({ method: 'GET', url: '/api/health', remoteAddress: PUBLIC, headers: { 'accept-language': 'en' } });
      expect(en.json().message).toMatch(/VPN/);
    });

    it('공인 IP 에서 온 CORS 사전 요청(OPTIONS)도 거절한다 — 허용 출처 헤더를 주지 않는다', async () => {
      const preflight = { 'access-control-request-method': 'POST', origin: 'https://evil.example' };
      const res = await hub.app.inject({ method: 'OPTIONS', url: '/api/orders/submit', remoteAddress: PUBLIC, headers: preflight });
      expect(res.statusCode).toBe(403);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.json()).toMatchObject({ code: 'PUBLIC_NETWORK_BLOCKED' });
      // 매장 안에서는 그대로 된다
      const lan = await hub.app.inject({ method: 'OPTIONS', url: '/api/orders/submit', remoteAddress: '192.168.0.40', headers: preflight });
      expect(lan.statusCode).toBe(204);
    });

    it('/ws 업그레이드도 공인 IP 면 거절하고, 매장 안 · VPN 에서는 열린다', async () => {
      await expect(hub.app.injectWS('/ws', { socket: { remoteAddress: PUBLIC } } as never)).rejects.toThrow(/403/);
      for (const ip of ['192.168.0.40', '100.64.3.4', '127.0.0.1']) {
        const ws = await hub.app.injectWS('/ws', { socket: { remoteAddress: ip } } as never);
        ws.terminate();
      }
    });

    it('매장 안(사설) · VPN(100.64/10) · loopback · 사장님앱 중계(inject, loopback + 게이트웨이 표식) 요청은 그대로 통과한다', async () => {
      for (const remoteAddress of ['192.168.0.40', '10.0.0.8', '172.20.1.1', '100.64.3.4', '169.254.2.2', '127.0.0.1']) {
        const res = await hub.app.inject({ method: 'GET', url: '/api/health', remoteAddress });
        expect(res.statusCode, remoteAddress).toBe(200);
      }
      const relayed = await hub.app.inject({ method: 'GET', url: '/api/health', headers: { [GATEWAY_MARKER_HEADER]: 'x' } });
      expect(relayed.statusCode).toBe(200);
    });
  });
}
