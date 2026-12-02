import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

const OWNER_PIN = { empNo: '0001', pin: '000000' };
const MANAGER_PIN = { empNo: '1001', pin: '111111' };
const CASHIER_PIN = { empNo: '1002', pin: '222222' };
const OWNER_WEB = { loginId: 'owner-web', password: 'correct horse 42' };
const MANAGER_WEB = { loginId: 'manager.sari', password: 'manager pass 77' };
const LAN = { remoteAddress: '192.168.1.50' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('관리자 웹 로그인 — 웹용 ID/비밀번호 · 서버 세션 · 메뉴 권한 · 실패 잠금', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let ownerAuth: { authorization: string };
  let managerAuth: { authorization: string };
  let managerEmployeeId = '';
  let cashierEmployeeId = '';

  const json = (body: unknown, headers: Record<string, string> = {}, method = 'POST') => ({
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const login = (body: unknown) => fetch(`${base}/api/admin/login`, json(body));
  /** 상태 코드만 볼 때도 본문을 끝까지 읽는다 — 큰 응답을 읽지 않고 두면 연결이 열린 채 남아 허브 종료가 지연된다 */
  const statusOf = async (path: string, init?: RequestInit): Promise<number> => {
    const res = await fetch(`${base}${path}`, init);
    await res.arrayBuffer();
    return res.status;
  };

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Admin Auth Store', country: 'KR', seedSampleCatalog: true });
    // 잠금 시간을 짧게 해 "풀린 뒤 다시 된다"까지 확인한다
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, loginLockBaseMs: 400 });
    base = `http://127.0.0.1:${hub.port}`;
  });

  afterAll(async () => {
    await hub.close();
  });

  it('처음에는 웹 계정이 없다 — 최초 설정은 메인 계산대 PC 에서만 할 수 있다', async () => {
    const here = (await (await fetch(`${base}/api/admin/auth/status`)).json()) as { setupRequired: boolean; canSetupHere: boolean };
    expect(here).toEqual({ setupRequired: true, canSetupHere: true });
    const fromLan = (await hub.app.inject({ method: 'GET', url: '/api/admin/auth/status', ...LAN })).json() as { canSetupHere: boolean };
    expect(fromLan.canSetupHere).toBe(false);
    const lanSetup = await hub.app.inject({ method: 'POST', url: '/api/admin/auth/setup', payload: { ...OWNER_PIN, ...OWNER_WEB }, ...LAN });
    expect(lanSetup.statusCode).toBe(403);
  });

  it('최초 설정은 점주 PIN 확인 + 규칙에 맞는 ID/비밀번호가 필요하고, 한 번만 된다', async () => {
    const setup = (body: unknown) => fetch(`${base}/api/admin/auth/setup`, json(body));
    expect((await setup({ empNo: '0001', pin: '999999', ...OWNER_WEB })).status).toBe(401);
    expect((await setup({ ...CASHIER_PIN, ...OWNER_WEB })).status).toBe(403);
    expect((await setup({ ...MANAGER_PIN, ...OWNER_WEB })).status).toBe(403); // 최초 계정은 점주만
    expect((await setup({ ...OWNER_PIN, loginId: 'owner-web', password: 'short' })).status).toBe(400);
    expect((await setup({ ...OWNER_PIN, loginId: 'Bad ID!', password: OWNER_WEB.password })).status).toBe(400);

    const ok = await setup({ ...OWNER_PIN, ...OWNER_WEB });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { sessionToken: string; admin: { empNo: string; isAdmin: boolean; pinHash?: string } };
    expect(body.admin.empNo).toBe('0001');
    expect(body.admin.isAdmin).toBe(true);
    expect(body.sessionToken.length).toBeGreaterThanOrEqual(40);
    expect(JSON.stringify(body)).not.toMatch(/pinHash|passwordHash/);
    ownerAuth = { authorization: `Bearer ${body.sessionToken}` };

    expect((await setup({ ...OWNER_PIN, loginId: 'second', password: 'another pass 99' })).status).toBe(409);
    const st = (await (await fetch(`${base}/api/admin/auth/status`)).json()) as { setupRequired: boolean };
    expect(st.setupRequired).toBe(false);
    // 비밀번호는 DB 에 해시로만 남는다
    expect(JSON.stringify(opened.sqlite.prepare('select * from admin_web_accounts').all())).not.toContain(OWNER_WEB.password);
  });

  it('로그인은 웹용 ID/비밀번호로만 된다 — 사원번호 + PIN 으로는 관리자 웹에 들어올 수 없다', async () => {
    expect((await login(OWNER_PIN)).status).toBe(400);
    expect((await login({ loginId: '0001', password: '000000' })).status).toBe(401);
    expect((await login({ loginId: OWNER_WEB.loginId, password: 'wrong password' })).status).toBe(401);
    const ok = await login({ loginId: 'OWNER-WEB', password: OWNER_WEB.password }); // ID 는 대소문자 무시
    expect(ok.status).toBe(200);
    const me = await fetch(`${base}/api/admin/session`, { headers: ownerAuth });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { admin: { name: string } }).admin.name).toBeTruthy();
  });

  it('관리자 기능은 로그인 없이는 서버가 받지 않는다 (매장 Wi-Fi 의 아무 기기가 사원·설정·메뉴를 바꾸지 못한다)', async () => {
    const guarded: [string, string, unknown?][] = [
      ['PATCH', '/api/store/settings', { storeName: 'HACKED' }],
      ['POST', '/api/employees', { empNo: '9999', name: 'x', pin: '123456', isAdmin: true }],
      ['DELETE', '/api/employees/EMP-0001'],
      ['POST', '/api/roles', { name: 'x', posPermissions: ['*'], menuPermissions: ['*'] }],
      ['POST', '/api/catalog/categories', { name: 'x' }],
      ['POST', '/api/catalog/products', { name: 'x', price: 1 }],
      ['DELETE', '/api/catalog/products/PRD-010100'],
      ['POST', '/api/catalog/sold-out/clear-all', {}],
      ['POST', '/api/tables', { name: 'x' }],
      ['PUT', '/api/tables/layout', {}],
      ['DELETE', '/api/tables/T01'],
      ['POST', '/api/printers', {}],
      ['POST', '/api/stations', {}],
      ['PUT', '/api/ads', {}],
      ['POST', '/api/media/upload', { filename: 'a.jpg', dataBase64: 'AAAAAAAAAAAA' }],
      ['PUT', '/api/members/policy', {}],
      ['POST', '/api/backup/run', {}],
      ['GET', '/api/employees'],
      ['GET', '/api/roles'],
      ['GET', '/api/audit-logs'],
      ['GET', '/api/attendance'],
      ['GET', '/api/reports/sales?fromDate=20260101&toDate=20260101'],
      ['GET', '/api/network-info'],
      ['GET', '/api/admin/web-accounts'],
    ];
    for (const [method, path, body] of guarded) {
      const noAuth = await fetch(`${base}${path}`, body === undefined ? { method } : json(body, {}, method));
      expect(noAuth.status, `${method} ${path} (세션 없음)`).toBe(401);
      const badToken = await fetch(`${base}${path}`, body === undefined ? { method, headers: { authorization: 'Bearer nope' } } : json(body, { authorization: 'Bearer nope' }, method));
      expect(badToken.status, `${method} ${path} (가짜 토큰)`).toBe(401);
    }
    // 아무것도 바뀌지 않았다
    // 사원 목록은 로그인한 관리자 웹에만 준다
    const boot = (await (await fetch(`${base}/api/store/bootstrap`, { headers: ownerAuth })).json()) as {
      settings: { storeName: string };
      employees: { empNo: string }[];
    };
    expect(boot.settings.storeName).toBe('Admin Auth Store');
    expect(boot.employees.some((e) => e.empNo === '9999')).toBe(false);
    managerEmployeeId = (boot.employees as { empNo: string; employeeId: string }[]).find((e) => e.empNo === '1001')!.employeeId;
    cashierEmployeeId = (boot.employees as { empNo: string; employeeId: string }[]).find((e) => e.empNo === '1002')!.employeeId;
  });

  it('KDS · 테이블오더가 쓰는 기능은 로그인 없이 동작하고, 계산대 기능은 PIN 로그인 세션으로 쓴다', async () => {
    expect(await statusOf('/api/store/bootstrap')).toBe(200);
    expect(await statusOf('/api/discover')).toBe(200);
    expect(await statusOf('/api/kds/board')).toBe(200);
    expect(await statusOf('/api/kds/bootstrap')).toBe(200);
    // 계산대·사장님앱 전용 기능은 관리자 웹 계정이 아니라 PIN 로그인 세션으로 쓴다 (자세한 규칙은 staff-auth.test.ts)
    expect(await statusOf('/api/receipts')).toBe(401);
    expect(await statusOf('/api/owner/bootstrap')).toBe(401);
    const pinRes = await fetch(`${base}/api/auth/login`, json(CASHIER_PIN));
    expect(pinRes.status).toBe(200);
    const cashierPos = { authorization: `Bearer ${((await pinRes.json()) as { sessionToken: string }).sessionToken}` };
    expect(await statusOf('/api/receipts', { headers: cashierPos })).toBe(200);
    expect((await fetch(`${base}/api/day/open`, json({ openCash: 100000 }, cashierPos))).status).toBe(200);
    const order = await fetch(`${base}/api/orders/submit`, json({ tableId: 'T01', serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: [{ productId: 'PRD-010100', qty: 1 }] }));
    expect(order.status).toBe(200);
    const soldOut = await fetch(`${base}/api/catalog/products/PRD-010100/sold-out`, json({ soldOutYn: false, source: 'KDS' }, {}, 'PATCH'));
    expect(soldOut.status).toBe(200);
  });

  it('런처가 쓰는 IP 목록은 보호된 API 가 아니라 허브 객체에서 바로 받는다 (기동 직후에는 세션이 없다)', () => {
    const ips = hub.listLanIps();
    expect(Array.isArray(ips)).toBe(true);
    for (const ip of ips) expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  it('점주 세션은 모든 관리자 기능을 쓸 수 있다', async () => {
    const patch = await fetch(`${base}/api/store/settings`, json({ storeName: 'Admin Auth Store 2' }, ownerAuth, 'PATCH'));
    expect(patch.status).toBe(200);
    expect(await statusOf('/api/employees', { headers: ownerAuth })).toBe(200);
    expect(await statusOf('/api/audit-logs', { headers: ownerAuth })).toBe(200);
    expect(await statusOf('/api/network-info', { headers: ownerAuth })).toBe(200);
  });

  it('점주가 매니저에게 웹 계정을 주면, 매니저는 역할에 허용된 메뉴의 기능만 쓸 수 있다', async () => {
    const put = (employeeId: string, body: unknown, auth: Record<string, string>) =>
      fetch(`${base}/api/admin/web-accounts/${employeeId}`, json(body, auth, 'PUT'));
    // 캐셔(관리자 웹 권한이 없는 역할)에게는 줄 수 없다
    expect((await put(cashierEmployeeId, { loginId: 'cashier', password: 'cashier pass 11' }, ownerAuth)).status).toBe(400);
    // 이미 쓰는 ID 는 안 된다
    expect((await put(managerEmployeeId, { loginId: OWNER_WEB.loginId, password: MANAGER_WEB.password }, ownerAuth)).status).toBe(409);
    expect((await put(managerEmployeeId, MANAGER_WEB, ownerAuth)).status).toBe(200);

    const res = await login(MANAGER_WEB);
    expect(res.status).toBe(200);
    managerAuth = { authorization: `Bearer ${((await res.json()) as { sessionToken: string }).sessionToken}` };

    // 매니저 기본 역할: 메뉴(catalog) 는 되고, 설정(settings) · 사원(staff) 은 안 된다
    expect((await fetch(`${base}/api/catalog/sold-out/clear-all`, json({}, managerAuth))).status).toBe(200);
    expect((await fetch(`${base}/api/store/settings`, json({ storeName: 'By Manager' }, managerAuth, 'PATCH'))).status).toBe(403);
    expect((await fetch(`${base}/api/employees`, json({ empNo: '9998', name: 'x', pin: '123456', isAdmin: true }, managerAuth))).status).toBe(403);
    expect((await fetch(`${base}/api/roles`, json({ roleId: 'ROLE-MANAGER', name: 'x', posPermissions: ['*'], menuPermissions: ['*'] }, managerAuth))).status).toBe(403);
    // 조회는 로그인만 돼 있으면 된다
    expect(await statusOf('/api/employees', { headers: managerAuth })).toBe(200);
    // 웹 계정을 만들거나 없애는 것은 점주만
    expect((await put(managerEmployeeId, { loginId: 'manager2', password: 'manager pass 78' }, managerAuth)).status).toBe(403);
    expect((await fetch(`${base}/api/admin/web-accounts/${managerEmployeeId}`, { method: 'DELETE', headers: managerAuth })).status).toBe(403);

    const list = (await (await fetch(`${base}/api/admin/web-accounts`, { headers: ownerAuth })).json()) as { employeeId: string; loginId: string }[];
    expect(list.map((a) => a.loginId).sort()).toEqual([MANAGER_WEB.loginId, OWNER_WEB.loginId].sort());
    expect(JSON.stringify(list)).not.toMatch(/passwordHash|password_hash/);
  });

  it('점주가 역할 권한을 바꾸면 이미 로그인한 매니저에게도 바로 적용된다', async () => {
    const roles = (await (await fetch(`${base}/api/roles`, { headers: ownerAuth })).json()) as Record<string, unknown>[];
    const mgr = roles.find((r) => r.roleId === 'ROLE-MANAGER')!;
    const read = (v: unknown, j: unknown) => (Array.isArray(v) ? (v as string[]) : (JSON.parse(String(j ?? '[]')) as string[]));
    const grant = await fetch(
      `${base}/api/roles`,
      json(
        {
          roleId: 'ROLE-MANAGER',
          name: String(mgr.name),
          posPermissions: read(mgr.posPermissions, mgr.posPermissionsJson),
          menuPermissions: [...read(mgr.menuPermissions, mgr.menuPermissionsJson), 'settings'],
        },
        ownerAuth,
      ),
    );
    expect(grant.status).toBe(200);
    expect((await fetch(`${base}/api/store/settings`, json({ storeName: 'By Manager' }, managerAuth, 'PATCH'))).status).toBe(200);
  });

  it('자기 비밀번호는 현재 비밀번호를 알아야 바꿀 수 있고, 바꾸면 옛 비밀번호는 안 된다', async () => {
    const change = (body: unknown) => fetch(`${base}/api/admin/password`, json(body, managerAuth));
    expect((await change({ currentPassword: 'wrong', newPassword: 'new manager pass 1' })).status).toBe(401);
    expect((await change({ currentPassword: MANAGER_WEB.password, newPassword: 'short' })).status).toBe(400);
    expect((await change({ currentPassword: MANAGER_WEB.password, newPassword: 'new manager pass 1' })).status).toBe(200);
    expect((await login(MANAGER_WEB)).status).toBe(401);
    expect((await login({ loginId: MANAGER_WEB.loginId, password: 'new manager pass 1' })).status).toBe(200);
  });

  it('비밀번호를 5번 틀리면 잠기고(맞는 비밀번호도 거절), 시간이 지나면 풀린다', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login({ loginId: OWNER_WEB.loginId, password: `wrong-${i}` })).status).toBe(401);
    }
    const locked = await login(OWNER_WEB);
    expect(locked.status).toBe(429);
    expect(((await locked.json()) as { code: string; retryAfterSec: number }).retryAfterSec).toBeGreaterThan(0);
    // 다른 계정은 영향이 없다
    expect((await login({ loginId: MANAGER_WEB.loginId, password: 'new manager pass 1' })).status).toBe(200);
    await sleep(600);
    expect((await login(OWNER_WEB)).status).toBe(200);
  });

  it('PIN 로그인(계산대)도 5번 틀리면 잠긴다', async () => {
    const pinLogin = (body: unknown) => fetch(`${base}/api/auth/login`, json(body));
    for (let i = 0; i < 5; i++) {
      expect((await pinLogin({ empNo: '1001', pin: `90000${i}` })).status).toBe(401);
    }
    expect((await pinLogin(MANAGER_PIN)).status).toBe(429);
    expect((await pinLogin(CASHIER_PIN)).status).toBe(200); // 다른 사원은 영향이 없다
    await sleep(600);
    expect((await pinLogin(MANAGER_PIN)).status).toBe(200);
  });

  it('로그아웃하면 그 세션은 끝나고, 웹 계정을 회수하면 그 사람의 세션도 모두 끝난다', async () => {
    const fresh = await login({ loginId: MANAGER_WEB.loginId, password: 'new manager pass 1' });
    const freshAuth = { authorization: `Bearer ${((await fresh.json()) as { sessionToken: string }).sessionToken}` };
    expect((await fetch(`${base}/api/admin/session`, { headers: freshAuth })).status).toBe(200);
    expect((await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: freshAuth })).status).toBe(200);
    expect((await fetch(`${base}/api/admin/session`, { headers: freshAuth })).status).toBe(401);

    // 점주는 자기 계정을 없앨 수 없다 (아무도 못 들어오는 상태 방지)
    const ownerId = ((await (await fetch(`${base}/api/admin/session`, { headers: ownerAuth })).json()) as { admin: { employeeId: string } }).admin.employeeId;
    expect((await fetch(`${base}/api/admin/web-accounts/${ownerId}`, { method: 'DELETE', headers: ownerAuth })).status).toBe(409);

    expect((await fetch(`${base}/api/admin/session`, { headers: managerAuth })).status).toBe(200);
    expect((await fetch(`${base}/api/admin/web-accounts/${managerEmployeeId}`, { method: 'DELETE', headers: ownerAuth })).status).toBe(200);
    expect((await fetch(`${base}/api/admin/session`, { headers: managerAuth })).status).toBe(401);
    expect((await login({ loginId: MANAGER_WEB.loginId, password: 'new manager pass 1' })).status).toBe(401);
  });

  it('퇴사 처리된 사원의 세션은 즉시 끝난다', async () => {
    expect((await fetch(`${base}/api/admin/web-accounts/${managerEmployeeId}`, json(MANAGER_WEB, ownerAuth, 'PUT'))).status).toBe(200);
    const res = await login(MANAGER_WEB);
    const auth = { authorization: `Bearer ${((await res.json()) as { sessionToken: string }).sessionToken}` };
    expect((await fetch(`${base}/api/admin/session`, { headers: auth })).status).toBe(200);
    opened.sqlite.prepare("update employees set status = 'LEFT' where employee_id = ?").run(managerEmployeeId);
    expect((await fetch(`${base}/api/admin/session`, { headers: auth })).status).toBe(401);
    expect((await login(MANAGER_WEB)).status).toBe(401);
  });

  it('오래 쓰지 않은 세션은 만료된다', async () => {
    const db2 = openLiteDb(':memory:');
    initializeStoreIfEmpty(db2, { storeName: 'Idle Store', country: 'KR', seedSampleCatalog: false });
    const hub2 = await startLiteHubServer({ openedDb: db2, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, adminSessionIdleMs: 200 });
    try {
      const setup = await hub2.app.inject({ method: 'POST', url: '/api/admin/auth/setup', payload: { ...OWNER_PIN, ...OWNER_WEB } });
      const auth = { authorization: `Bearer ${(setup.json() as { sessionToken: string }).sessionToken}` };
      expect((await hub2.app.inject({ method: 'GET', url: '/api/admin/session', headers: auth })).statusCode).toBe(200);
      await sleep(350);
      expect((await hub2.app.inject({ method: 'GET', url: '/api/admin/session', headers: auth })).statusCode).toBe(401);
    } finally {
      await hub2.close();
    }
  });
});
