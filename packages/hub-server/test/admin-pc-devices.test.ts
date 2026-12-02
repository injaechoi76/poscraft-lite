import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

/** 2-PC 관리자+DB PC 허브는 관리자 웹 전용 — 기기(계산대 · KDS · 테이블오더 · 사장님앱)는 메인 계산대에만 붙는다 */
describe('관리자+DB PC 허브(ADMIN_DB_ONLY)는 기기 화면·기기용 API 를 받지 않는다', () => {
  let adminDb: OpenedLiteDb;
  let mainDb: OpenedLiteDb;
  let admin: RunningHubServer;
  let main: RunningHubServer;

  const req = async (hub: RunningHubServer, method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${hub.port}${path}`, {
      method,
      redirect: 'manual',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, code: (() => { try { return (JSON.parse(text) as { code?: string }).code; } catch { return undefined; } })() };
  };

  beforeAll(async () => {
    adminDb = openLiteDb(':memory:');
    mainDb = openLiteDb(':memory:');
    for (const db of [adminDb, mainDb]) initializeStoreIfEmpty(db, { storeName: 'Two PC', country: 'KR', seedSampleCatalog: true });
    // 연결(페어링) 전 상태 — DB 쓰기 막기 트리거가 아직 없어도 역할만으로 막아야 한다
    admin = await startLiteHubServer({ openedDb: adminDb, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, installRole: 'ADMIN_DB_ONLY' });
    main = await startLiteHubServer({ openedDb: mainDb, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, installRole: 'MAIN_POS_ONLY' });
  });

  afterAll(async () => {
    await admin.close();
    await main.close();
    adminDb.close();
    mainDb.close();
  });

  it('계산대·KDS·테이블오더·사장님앱 화면과 설치 페이지는 안내 화면(409)만 준다', async () => {
    for (const p of ['/pos/', '/kds/', '/table-order/', '/owner/', '/install', '/downloads/x.apk']) {
      const r = await req(admin, 'GET', p);
      expect(`${p} ${r.status}`).toBe(`${p} 409`);
      expect(r.text).toContain('메인 계산대');
    }
  });

  it('주문·결제·주방·테이블오더·계산대 로그인·사장님앱 API 는 409 ADMIN_PC_NO_DEVICES', async () => {
    const blocked: [string, string, unknown?][] = [
      ['POST', '/api/orders/submit', { tableId: null, lines: [] }],
      ['GET', '/api/orders/open'],
      ['POST', '/api/checkout', {}],
      ['GET', '/api/kds/board'],
      ['POST', '/api/table-order/call-staff', {}],
      ['POST', '/api/auth/login', { empNo: '0001', pin: '000000' }],
      ['POST', '/api/owner/login', {}],
      ['POST', '/api/approvals/request', {}],
      ['POST', '/api/day/open', {}],
      ['POST', '/api/cash-io', {}],
      ['POST', '/api/tables/move-merge', {}],
      ['POST', '/api/payments/terminal/authorize', {}],
      ['POST', '/api/receipts/R1/refund', {}],
      ['POST', '/api/devices/heartbeat', {}],
    ];
    for (const [m, p, b] of blocked) {
      const r = await req(admin, m, p, b);
      expect(`${m} ${p} ${r.status} ${r.code}`).toBe(`${m} ${p} 409 ADMIN_PC_NO_DEVICES`);
    }
  });

  it('관리자 웹이 쓰는 화면·API 는 그대로 된다', async () => {
    expect((await req(admin, 'GET', '/admin/')).status).not.toBe(409);
    expect((await req(admin, 'GET', '/api/store/bootstrap')).status).toBe(200);
    expect((await req(admin, 'GET', '/api/admin/auth/status')).status).toBe(200);
    expect((await req(admin, 'GET', '/api/sync/status')).status).not.toBe(409);
    expect((await req(admin, 'GET', '/api/day/close-summary')).status).not.toBe(409);
  });

  it('메인 계산대 허브는 막지 않는다', async () => {
    expect((await req(main, 'GET', '/api/kds/board')).code).not.toBe('ADMIN_PC_NO_DEVICES');
    expect((await req(main, 'POST', '/api/auth/login', { empNo: '0001', pin: '000000' })).status).toBe(200);
  });
});
