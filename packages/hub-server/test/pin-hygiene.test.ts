import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, ownerAppLogin } from './admin-session.js';

// 기본 PIN 잔가지: 관리자 웹 사원 저장의 PIN 규칙 · PIN 이 바뀌면 세션 종료 · PIN 출퇴근 · 테이블오더 테이블 바꾸기 확인
describe('PIN 규칙 잔가지 (실제 매장 허브 — 기본 PIN 허용 안 함)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let admin: { authorization: string };

  const call = async (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) => {
    const res = await hub.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    let data: { code?: string; sessionToken?: string; employeeId?: string; message?: string } = {};
    try {
      data = res.json();
    } catch {
      // 상태 코드만 본다
    }
    return { status: res.statusCode, data };
  };
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const employeeIdOf = (empNo: string) =>
    (opened.sqlite.prepare('SELECT employee_id AS id FROM employees WHERE emp_no = ?').get(empNo) as { id: string }).id;

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'PIN Hygiene Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false });
    admin = await adminSessionHeaders(hub);
    // 매니저(1001)는 메인 PC 에서 기본 PIN 을 바꿔 둔다
    expect((await call('POST', '/api/auth/change-pin', { empNo: '1001', currentPin: '111111', newPin: '583920' })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('관리자 웹 사원 저장: 새 사원은 PIN 필수, 약한 PIN 은 거절, 기존 사원은 PIN 없이 수정 가능', async () => {
    const base = { empNo: '3001', name: '새 직원', roleId: 'ROLE-STAFF' };
    expect((await call('POST', '/api/employees', base, admin)).data.code).toBe('PIN_REQUIRED');
    for (const pin of ['000000', '123456', '777777', '1234']) {
      const r = await call('POST', '/api/employees', { ...base, pin }, admin);
      expect(`${pin} ${r.status} ${r.data.code}`).toBe(`${pin} 400 WEAK_PIN`);
    }
    expect((await call('POST', '/api/employees', { ...base, pin: '640281' }, admin)).status).toBe(200);
    const id = employeeIdOf('3001');
    expect((await call('POST', '/api/employees', { ...base, employeeId: id, name: '새 직원(수정)' }, admin)).status).toBe(200);
    // 새로 만든 사원은 정한 PIN 으로 바로 로그인된다 (예전처럼 000000 이 들어가지 않는다)
    expect((await call('POST', '/api/auth/login', { empNo: '3001', pin: '640281' })).status).toBe(200);
    expect((await call('POST', '/api/auth/login', { empNo: '3001', pin: '000000' })).status).not.toBe(200);
  });

  it('관리자 웹에서 PIN 을 바꾸면 그 사원의 계산대·사장님앱 세션이 끝난다 (이름만 바꾸면 유지)', async () => {
    const pos = await call('POST', '/api/auth/login', { empNo: '1001', pin: '583920' });
    // 사장님앱은 웹 계정 ID + 비밀번호로 들어오지만, 세션은 같은 사원의 PIN 이 바뀌면 함께 끝난다
    const owner = await call('POST', '/api/owner/login', await ownerAppLogin(hub, '1001'));
    const tokens = [pos.data.sessionToken!, owner.data.sessionToken!];
    const id = employeeIdOf('1001');
    expect((await call('POST', '/api/employees', { employeeId: id, empNo: '1001', name: '매니저', roleId: 'ROLE-MANAGER' }, admin)).status).toBe(200);
    for (const tk of tokens) expect((await call('GET', '/api/auth/session', undefined, bearer(tk))).status).toBe(200);
    expect((await call('POST', '/api/employees', { employeeId: id, empNo: '1001', name: '매니저', roleId: 'ROLE-MANAGER', pin: '917364' }, admin)).status).toBe(200);
    for (const tk of tokens) {
      const r = await call('GET', '/api/auth/session', undefined, bearer(tk));
      expect(`${r.status} ${r.data.code}`).toBe('401 STAFF_LOGIN_REQUIRED');
    }
    expect((await call('POST', '/api/auth/login', { empNo: '1001', pin: '917364' })).status).toBe(200);
  });

  it('PIN 출퇴근도 기본 PIN 은 거절하고, 바꾼 PIN 으로는 된다', async () => {
    const def = await call('POST', '/api/attendance/clock', { empNo: '1002', pin: '222222', action: 'IN' });
    expect(`${def.status} ${def.data.code}`).toBe('403 PIN_CHANGE_REQUIRED');
    expect((await call('POST', '/api/attendance/clock', { empNo: '1001', pin: '000001', action: 'IN' })).status).toBe(401);
    expect((await call('POST', '/api/attendance/clock', { empNo: '1001', pin: '917364', action: 'IN' })).status).toBe(200);
  });

  it('PIN 출퇴근도 5번 틀리면 잠긴다 (계산대 로그인과 같은 잠금)', async () => {
    for (let i = 0; i < 5; i += 1) {
      await call('POST', '/api/attendance/clock', { empNo: '3001', pin: '999990', action: 'IN' });
    }
    const locked = await call('POST', '/api/attendance/clock', { empNo: '3001', pin: '640281', action: 'IN' });
    expect(locked.status).toBe(429);
  });
});
