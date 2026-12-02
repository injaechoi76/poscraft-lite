import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

const OWNER_DEFAULT = { empNo: '0001', pin: '000000' };
const MANAGER_DEFAULT = { empNo: '1001', pin: '111111' };
const CASHIER_DEFAULT = { empNo: '1002', pin: '222222' };
const OWNER_NEW_PIN = '482915';
const LAN = { remoteAddress: '192.168.1.50' };

interface Reply<T> {
  status: number;
  data: T;
}

describe('기본 PIN 변경 강제 — 설치 직후의 기본 PIN 으로는 로그인·승인·외부 접속 설정을 할 수 없다', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;

  /** 메인 계산대 PC(loopback) 또는 매장 Wi-Fi 의 다른 기기(LAN)에서 보낸 요청을 흉내 낸다 */
  const call = async <T = { code?: string; canChangeHere?: boolean; sessionToken?: string }>(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: unknown,
    from: { remoteAddress?: string; headers?: Record<string, string> } = {},
  ): Promise<Reply<T>> => {
    const res = await hub.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), ...from });
    let data: unknown = null;
    try {
      data = res.json();
    } catch {
      // JSON 이 아닌 응답은 상태 코드만 본다
    }
    return { status: res.statusCode, data: data as T };
  };
  const changePin = (empNo: string, currentPin: string, newPin: string, from = {}) =>
    call('POST', '/api/auth/change-pin', { empNo, currentPin, newPin }, from);

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Default PIN Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false });
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('기본 PIN 으로는 계산대 세션을 받지 못한다 (맞는 PIN 이어도 403 PIN_CHANGE_REQUIRED) — 사장님앱은 PIN 이 아니라 웹 계정으로 들어온다', async () => {
    for (const path of ['/api/auth/login']) {
      const main = await call('POST', path, OWNER_DEFAULT);
      expect(`${path} ${main.status} ${main.data.code}`).toBe(`${path} 403 PIN_CHANGE_REQUIRED`);
      expect(main.data.canChangeHere).toBe(true);
      expect(main.data.sessionToken).toBeUndefined();
      // 매장 Wi-Fi 의 다른 기기에는 "여기서는 못 바꾼다"고 알려 준다
      const lan = await call('POST', path, OWNER_DEFAULT, LAN);
      expect(lan.status).toBe(403);
      expect(lan.data.canChangeHere).toBe(false);
    }
    expect((await call('POST', '/api/auth/login', MANAGER_DEFAULT)).data.code).toBe('PIN_CHANGE_REQUIRED');
    expect((await call('POST', '/api/auth/login', CASHIER_DEFAULT)).data.code).toBe('PIN_CHANGE_REQUIRED');
    // 틀린 PIN 은 여전히 401 이다 (기본 PIN 인지 여부를 흘리지 않는다)
    expect((await call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' })).status).toBe(401);
  });

  it('로그인 화면용 상태: 기본 PIN 이 남아 있는지는 메인 계산대 PC 에만 알려 준다', async () => {
    type Status = { defaultPinsAllowed: boolean; canChangeHere: boolean; initialPinPending: boolean };
    expect((await call<Status>('GET', '/api/auth/status')).data).toEqual({ defaultPinsAllowed: false, canChangeHere: true, initialPinPending: true });
    expect((await call<Status>('GET', '/api/auth/status', undefined, LAN)).data).toEqual({
      defaultPinsAllowed: false,
      canChangeHere: false,
      initialPinPending: false,
    });
  });

  it('기본 PIN 은 메인 계산대 PC 에서만 바꿀 수 있다 — 매장 Wi-Fi 에서 먼저 접속한 기기가 점주 PIN 을 가져가지 못한다', async () => {
    const lan = await changePin('0001', '000000', OWNER_NEW_PIN, LAN);
    expect(lan.status).toBe(403);
    expect(lan.data.code).toBe('MAIN_PC_ONLY');
    // 바뀌지 않았다
    expect((await call('POST', '/api/auth/login', OWNER_DEFAULT)).data.code).toBe('PIN_CHANGE_REQUIRED');
  });

  it('새 PIN 은 숫자 6자리여야 하고, 기본 PIN·같은 숫자 반복·연속 숫자·현재 PIN 은 안 된다', async () => {
    for (const weak of ['000000', '111111', '222222', '777777', '123456', '654321', '012345', '12345', '1234567', 'abcdef', '48291a']) {
      const res = await changePin('0001', '000000', weak);
      expect(`${weak} ${res.status} ${res.data.code}`).toBe(`${weak} 400 WEAK_PIN`);
    }
    expect((await changePin('0001', '999999', OWNER_NEW_PIN)).status).toBe(401); // 현재 PIN 을 모르면 못 바꾼다
  });

  it('메인 계산대 PC 에서 새 PIN 을 정하면 그 PIN 으로 로그인되고, 예전 기본 PIN 은 더는 통하지 않는다', async () => {
    const changed = await changePin('0001', '000000', OWNER_NEW_PIN);
    expect(changed.status).toBe(200);
    expect(JSON.stringify(changed.data)).not.toMatch(/pinHash/);

    const login = await call('POST', '/api/auth/login', { empNo: '0001', pin: OWNER_NEW_PIN });
    expect(login.status).toBe(200);
    expect(login.data.sessionToken!.length).toBeGreaterThanOrEqual(40);
    // 사장님앱은 PIN 로그인을 받지 않는다 (관리자 웹 계정 ID + 비밀번호)
    expect((await call('POST', '/api/owner/login', { empNo: '0001', pin: OWNER_NEW_PIN }, LAN)).status).toBe(400);
    expect((await call('POST', '/api/auth/login', OWNER_DEFAULT)).status).toBe(401);
    expect((await call<{ initialPinPending: boolean }>('GET', '/api/auth/status')).data.initialPinPending).toBe(false);

    // 변경 기록이 남는다 (PIN 값 자체는 남기지 않는다)
    const audit = JSON.stringify(opened.sqlite.prepare("select * from audit_logs where action_code = 'PIN_CHANGED'").all());
    expect(audit).toContain('EMP-0001');
    expect(audit).not.toContain(OWNER_NEW_PIN);
  });

  it('기본 PIN 이 아닌 PIN 은 현재 PIN 을 아는 본인이 어디서든 바꿀 수 있고, 바꾸면 그 사원의 기존 세션이 끝난다', async () => {
    const before = await call('POST', '/api/auth/login', { empNo: '0001', pin: OWNER_NEW_PIN });
    const auth = { headers: { authorization: `Bearer ${before.data.sessionToken}` } };
    expect((await call('GET', '/api/auth/session', undefined, auth)).status).toBe(200);

    const next = '730618';
    expect((await changePin('0001', OWNER_NEW_PIN, next, LAN)).status).toBe(200);
    expect((await call('GET', '/api/auth/session', undefined, auth)).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { empNo: '0001', pin: next })).status).toBe(200);
    // 뒤 테스트를 위해 되돌린다
    expect((await changePin('0001', next, OWNER_NEW_PIN)).status).toBe(200);
  });

  it('기본 PIN 인 계정은 현장 승인도, 외부 접속 설정도 할 수 없다', async () => {
    const owner = await call('POST', '/api/auth/login', { empNo: '0001', pin: OWNER_NEW_PIN });
    const auth = { headers: { authorization: `Bearer ${owner.data.sessionToken}` } };
    const req = await call<{ approvalId: string }>('POST', '/api/approvals/request', { kind: 'REFUND', title: '반품 요청', amount: 1_000 }, auth);
    expect(req.status).toBe(200);
    // 매니저(1001)는 아직 기본 PIN — 반품 권한이 있어도 현장 PIN 승인을 할 수 없다
    const decide = await call('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver: MANAGER_DEFAULT });
    expect(`${decide.status} ${decide.data.code}`).toBe('403 PIN_CHANGE_REQUIRED');

    expect((await changePin('1001', '111111', '905173')).status).toBe(200);
    const decided = await call('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver: { empNo: '1001', pin: '905173' } });
    expect(decided.status).toBe(200);
  });

  it('외부 접속 설정은 PIN 재확인 대신 매장주(점주) 세션으로 한다 — 기본 PIN 을 보내도 세션 없이는 403 OWNER_ONLY', async () => {
    const db2 = openLiteDb(':memory:');
    initializeStoreIfEmpty(db2, { storeName: 'Fresh Store', country: 'KR', seedSampleCatalog: false });
    const fresh = await startLiteHubServer({ openedDb: db2, host: '127.0.0.1', port: 0, enableUdpBeacon: false });
    const outcome = (res: { statusCode: number; json(): unknown }) => `${res.statusCode} ${(res.json() as { code?: string }).code}`;
    try {
      const res = await fresh.app.inject({ method: 'PUT', url: '/api/external-access', payload: { auth: OWNER_DEFAULT, mode: 'OFF' } });
      expect(outcome(res)).toBe('403 OWNER_ONLY');
      // 관리자 웹 최초 계정은 메인 PC 에서 기본 PIN 으로도 만들 수 있다 (웹 계정은 따로 비밀번호를 정한다)
      const setup = await fresh.app.inject({
        method: 'POST',
        url: '/api/admin/auth/setup',
        payload: { ...OWNER_DEFAULT, loginId: 'owner-web', password: 'correct horse 42' },
      });
      expect(setup.statusCode).toBe(200);
      const owner = { authorization: `Bearer ${(setup.json() as { sessionToken: string }).sessionToken}` };
      // 점주 웹 세션이면 메인 계산대 PC 에서 된다 — 매장 Wi-Fi 의 다른 기기에서는 점주 세션이어도 안 된다
      expect((await fresh.app.inject({ method: 'PUT', url: '/api/external-access', headers: owner, payload: { mode: 'OFF' } })).statusCode).toBe(200);
      expect(outcome(await fresh.app.inject({ method: 'PUT', url: '/api/external-access', headers: owner, payload: { mode: 'OFF' }, ...LAN }))).toBe(
        '403 MAIN_PC_ONLY',
      );
    } finally {
      await fresh.close();
      db2.close();
    }
  });

  it('설치할 때 점주 PIN 을 정했으면 처음부터 강제 변경 없이 로그인된다', async () => {
    const db3 = openLiteDb(':memory:');
    initializeStoreIfEmpty(db3, { storeName: 'Installer Store', country: 'ID', adminPin: '358206', seedSampleCatalog: false });
    const custom = await startLiteHubServer({ openedDb: db3, host: '127.0.0.1', port: 0, enableUdpBeacon: false });
    try {
      expect((await custom.app.inject({ method: 'POST', url: '/api/auth/login', payload: { empNo: '0001', pin: '358206' } })).statusCode).toBe(200);
      const status = (await custom.app.inject({ method: 'GET', url: '/api/auth/status' })).json() as { initialPinPending: boolean };
      expect(status.initialPinPending).toBe(false);
    } finally {
      await custom.close();
      db3.close();
    }
  });

  it('미리보기·테스트용 옵션(allowDefaultPins)을 켠 허브만 기본 PIN 로그인을 받는다', async () => {
    const db4 = openLiteDb(':memory:');
    initializeStoreIfEmpty(db4, { storeName: 'Preview Store', country: 'KR', seedSampleCatalog: false });
    const preview = await startLiteHubServer({ openedDb: db4, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    try {
      expect((await preview.app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER_DEFAULT })).statusCode).toBe(200);
      const status = (await preview.app.inject({ method: 'GET', url: '/api/auth/status' })).json() as Record<string, boolean>;
      expect(status).toEqual({ defaultPinsAllowed: true, canChangeHere: true, initialPinPending: false });
    } finally {
      await preview.close();
      db4.close();
    }
  });
});
