import type { RunningHubServer } from '../src/index.js';

export const TEST_ADMIN = { loginId: 'owner-web', password: 'correct horse 42' };

/**
 * 테스트용 관리자 웹 세션: 시드 점주(0001)로 최초 웹 계정을 만들고(이미 있으면 로그인) 인증 헤더를 돌려준다.
 * 관리자 전용 API(설정·메뉴·사원·테이블 등)를 부르는 테스트는 이 헤더를 붙여야 한다.
 */
export async function adminSessionHeaders(hub: RunningHubServer): Promise<{ authorization: string }> {
  const setup = await hub.app.inject({
    method: 'POST',
    url: '/api/admin/auth/setup',
    payload: { empNo: '0001', pin: '000000', ...TEST_ADMIN },
  });
  const res =
    setup.statusCode === 200
      ? setup
      : await hub.app.inject({ method: 'POST', url: '/api/admin/login', payload: TEST_ADMIN });
  if (res.statusCode !== 200) throw new Error(`admin session failed: ${res.statusCode} ${res.body}`);
  return { authorization: `Bearer ${(res.json() as { sessionToken: string }).sessionToken}` };
}

/**
 * 사장님앱 로그인 바디 — 사장님앱은 관리자 웹과 같은 계정(ID + 비밀번호)으로 들어온다(PIN 로그인 없음).
 * empNo 를 주면 그 사원의 웹 계정을 (점주 세션으로) 만들어 쓰고, 없으면 시드 점주(0001)의 웹 계정을 쓴다.
 */
export async function ownerAppLogin(
  hub: RunningHubServer,
  empNo?: string,
  account: { loginId: string; password: string } = empNo ? { loginId: `web-${empNo}`, password: 'manager pass 77' } : TEST_ADMIN,
): Promise<{ loginId: string; password: string }> {
  const admin = await adminSessionHeaders(hub);
  if (!empNo || empNo === '0001') return TEST_ADMIN;
  const list = await hub.app.inject({ method: 'GET', url: '/api/employees', headers: admin });
  const emp = (list.json() as { employeeId: string; empNo: string }[]).find((e) => e.empNo === empNo);
  if (!emp) throw new Error(`employee ${empNo} not found`);
  await hub.app.inject({ method: 'PUT', url: `/api/admin/web-accounts/${emp.employeeId}`, headers: admin, payload: account });
  return account;
}

/** 사원 empNo 의 관리자 웹 세션 헤더 (점주 세션으로 그 사원의 웹 계정을 만들고 로그인) — 점주가 아닌 웹 세션이 필요한 테스트용 */
export async function webSessionHeaders(hub: RunningHubServer, empNo: string): Promise<{ authorization: string }> {
  const account = await ownerAppLogin(hub, empNo);
  const res = await hub.app.inject({ method: 'POST', url: '/api/admin/login', payload: account });
  if (res.statusCode !== 200) throw new Error(`web session ${empNo} failed: ${res.statusCode} ${res.body}`);
  return { authorization: `Bearer ${(res.json() as { sessionToken: string }).sessionToken}` };
}

/** 계산대 PIN 로그인 세션 헤더 (시드 기본 PIN 은 allowDefaultPins 허브에서만 된다) */
export async function posSessionHeaders(hub: RunningHubServer, empNo: string, pin: string): Promise<{ authorization: string }> {
  const res = await hub.app.inject({ method: 'POST', url: '/api/auth/login', payload: { empNo, pin } });
  if (res.statusCode !== 200) throw new Error(`pos session ${empNo} failed: ${res.statusCode} ${res.body}`);
  return { authorization: `Bearer ${(res.json() as { sessionToken: string }).sessionToken}` };
}

/** 점주 세션으로 매니저 역할(ROLE-MANAGER)에 [설정] 메뉴 권한을 더한다 */
export async function grantManagerSettings(hub: RunningHubServer): Promise<void> {
  const admin = await adminSessionHeaders(hub);
  const roles = (await hub.app.inject({ method: 'GET', url: '/api/roles', headers: admin })).json() as Record<string, unknown>[];
  const mgr = roles.find((r) => r.roleId === 'ROLE-MANAGER')!;
  const read = (v: unknown, j: unknown) => (Array.isArray(v) ? (v as string[]) : (JSON.parse(String(j ?? '[]')) as string[]));
  const res = await hub.app.inject({
    method: 'POST',
    url: '/api/roles',
    headers: admin,
    payload: {
      roleId: 'ROLE-MANAGER',
      name: String(mgr.name),
      posPermissions: read(mgr.posPermissions, mgr.posPermissionsJson),
      menuPermissions: [...new Set([...read(mgr.menuPermissions, mgr.menuPermissionsJson), 'settings'])],
    },
  });
  if (res.statusCode !== 200) throw new Error(`grant settings failed: ${res.statusCode} ${res.body}`);
}
