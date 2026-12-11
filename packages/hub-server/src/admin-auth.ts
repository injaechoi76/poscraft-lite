// 관리자 웹 로그인 · 서버 세션 · 관리자 기능 보호
//
//   - 관리자 웹은 "웹용 ID/비밀번호"로만 들어온다. 6자리 PIN 은 계산대·사장님앱 전용이다.
//   - 로그인하면 서버가 세션 토큰을 만들고, 관리자 기능(설정·메뉴·사원·테이블·프린터 등을 바꾸는 API)은
//     유효한 세션 + 그 사원 역할의 메뉴 권한이 있어야만 받는다. 화면에서 메뉴를 숨기는 것과 별개로 서버가 막는다.
//   - 계산대·사장님앱이 쓰는 기능은 staff-auth.ts 가 PIN 로그인 세션으로 보호한다. KDS·테이블오더는 로그인 없이 동작한다.
//   - 웹 계정은 점주가 준다. 최초 계정은 메인 계산대 PC 에서 점주 PIN 을 확인하고 만든다.
//   - 비밀번호·PIN 을 여러 번 틀리면 잠시 잠근다(무차별 대입 방지).
//   - 설치 직후의 기본 PIN(누구나 아는 값)으로는 로그인·승인·외부 접속 설정을 받지 않는다. 기본 PIN 은 메인 계산대 PC 에서만
//     새 PIN 으로 바꿀 수 있다 — 매장 Wi-Fi 에서 먼저 접속한 기기가 점주 PIN 을 가져가지 못하게.
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LocalizedError, UiLangSchema, canAccessAdminNav, isEmployeeAllowedInAdminWeb, serverText, type ServerTextKey } from '@poscraft-lite/core';
import {
  SEED_DEFAULT_PINS,
  adminWebAccounts,
  employees,
  hashPin,
  roles,
  verifyPinHash,
  type OpenedLiteDb,
  type StoreDomainService,
} from '@poscraft-lite/db';
import { reqText } from './request-lang.js';

export interface AdminAuthContext {
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  /** 5번 틀렸을 때의 첫 잠금 시간 (기본 30초, 계속 틀리면 두 배씩 최대 15분) */
  lockBaseMs?: number;
  /** 이 시간 동안 쓰지 않은 세션은 만료 (기본 12시간) */
  sessionIdleMs?: number;
  /** 미리보기·테스트 전용: 시드 기본 PIN 으로의 로그인을 받는다 (실제 매장 허브에서는 켜지 않는다) */
  allowDefaultPins?: boolean;
  /** 메인 계산대 PC 에서 직접 온 요청인지 (loopback 이고 외부 접속 게이트웨이를 거치지 않음) */
  isMainPcRequest(req: FastifyRequest): boolean;
  /** 사원의 PIN 이 바뀐 뒤 — 그 사원의 계산대·사장님앱 세션을 끝내는 데 쓴다 */
  onPinChanged?(employeeId: string): void;
  /**
   * 2-PC 메인 계산대: 관리자 PC 가 넘긴 요청(동기화 열쇠 + 요청한 사원)이면 그 사원.
   * 넘길 수 있는 라우트(회원 · 품절 · 근태)에서만 값을 준다 — two-pc-sync.ts 의 FORWARD_TO_MAIN_ROUTES
   */
  peerUser?(req: FastifyRequest): AdminUser | null;
}

export interface AdminAuthController {
  /**
   * 계산대·사장님앱의 사원번호 + PIN 확인 (실패 잠금 포함). 실패하면 예외를 던진다.
   * PIN 이 맞아도 시드 기본 PIN 이면 PinChangeRequiredError 를 던진다 (`allowDefaultPin` 을 주면 통과).
   */
  authenticatePin(
    empNo: string,
    pin: string,
    options?: { allowDefaultPin?: boolean },
  ): ReturnType<StoreDomainService['authenticateEmployee']>;
  /**
   * 관리자 웹 계정 ID + 비밀번호 확인 (실패 잠금은 관리자 웹 로그인과 같은 열쇠를 쓴다). 틀리면 INVALID_CREDENTIALS 예외.
   * 사장님앱 로그인이 쓴다 — 사장님앱도 관리자 웹과 같은 계정으로 들어온다 (2026-11-29 사용자 결정, PIN 로그인 없음)
   */
  authenticatePassword(loginId: string, password: string): AdminUser;
  /** 재직 중인 사원과 그 역할 권한 (요청마다 DB 에서 다시 읽는다). 퇴사·비활성이면 null */
  loadEmployee(employeeId: string): AdminUser | null;
  /** 지금 DB 에 저장된 그 사원의 PIN 해시 — 세션이 로그인 뒤 PIN 이 바뀌었는지 비교하는 데 쓴다 */
  currentPinHash(employeeId: string): string | null;
  /** 요청에 유효한 관리자 웹 세션이 있으면 그 사원 */
  resolveAdminUser(req: FastifyRequest): AdminUser | null;
}

/** 로그인 시도가 잠겨 있을 때 던진다 → HTTP 429 */
export class TooManyAttemptsError extends LocalizedError {
  constructor(readonly retryAfterSec: number) {
    super('auth.tooManyAttempts', { sec: retryAfterSec }, { prefix: 'TOO_MANY_ATTEMPTS' });
    this.name = 'TooManyAttemptsError';
  }
}

/** PIN 은 맞지만 설치 직후의 기본 PIN 이라 받지 않을 때 던진다 → HTTP 403 */
export class PinChangeRequiredError extends LocalizedError {
  constructor() {
    super('auth.pinChangeRequired', undefined, { prefix: 'PIN_CHANGE_REQUIRED' });
    this.name = 'PinChangeRequiredError';
  }
}

const isSeedDefaultPin = (empNo: string, pin: string) => SEED_DEFAULT_PINS[empNo.trim()] === pin;

/** 새 PIN 으로 쓸 수 없는 이유의 문구 키 (쓸 수 있으면 null) — 본인 변경과 관리자 웹 사원 저장이 같은 규칙을 쓴다 */
export function describeWeakPin(pin: string): ServerTextKey | null {
  if (!/^[0-9]{6}$/.test(pin)) return 'auth.pinNot6Digits';
  if (Object.values(SEED_DEFAULT_PINS).includes(pin)) return 'auth.pinIsDefault';
  if (/^([0-9])\1{5}$/.test(pin)) return 'auth.pinRepeated';
  const steps = [...pin].slice(1).map((ch, i) => Number(ch) - Number(pin[i]));
  if (steps.every((d) => d === 1) || steps.every((d) => d === -1)) return 'auth.pinSequential';
  return null;
}

const MAX_FAILS_BEFORE_LOCK = 5;
const MAX_LOCK_MS = 15 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;

/** 계정(또는 사원번호)별 연속 실패 횟수와 잠금 */
class LoginThrottle {
  private readonly entries = new Map<string, { fails: number; lockedUntil: number }>();

  constructor(private readonly baseMs: number) {}

  assertNotLocked(key: string): void {
    const entry = this.entries.get(key);
    if (entry && entry.lockedUntil > Date.now()) {
      throw new TooManyAttemptsError(Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 1000)));
    }
  }

  recordFailure(key: string): void {
    const entry = this.entries.get(key) ?? { fails: 0, lockedUntil: 0 };
    entry.fails += 1;
    if (entry.fails >= MAX_FAILS_BEFORE_LOCK) {
      const extra = entry.fails - MAX_FAILS_BEFORE_LOCK;
      entry.lockedUntil = Date.now() + Math.min(this.baseMs * 2 ** extra, MAX_LOCK_MS);
    }
    this.entries.set(key, entry);
  }

  recordSuccess(key: string): void {
    this.entries.delete(key);
  }
}

const LOGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{3,31}$/;
const LoginIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(LOGIN_ID_PATTERN, 'auth.loginIdFormat' satisfies ServerTextKey);
// 검사 메시지는 서버 문구 키 — 허브 오류 처리기가 요청 언어로 바꾼다
const PasswordSchema = z.string().min(8, 'auth.passwordMin' satisfies ServerTextKey).max(128);

/**
 * 관리자 세션이 필요한 라우트. 키는 "메서드 라우트패턴"(Fastify 가 매칭한 패턴 그대로).
 * 값이 'ANY' 면 로그인만 돼 있으면 되고, 메뉴 이름이면 그 메뉴 권한이 있어야 한다(배열은 그중 하나).
 * 계산대·KDS·테이블오더·사장님앱이 쓰는 라우트는 여기에 넣지 않는다.
 */
const PROTECTED_ROUTES: Record<string, 'ANY' | string | string[]> = {
  // 장비 · 결제 · 매장설정
  'PATCH /api/store/settings': 'settings',
  'PUT /api/store/network-config': 'settings',
  'GET /api/network-info': 'ANY',
  'POST /api/payments/terminal/ping': 'settings',
  'POST /api/backup/run': 'ANY',
  // 백업에서 되돌리기 — 로그인만 여기서 보고, 메인 PC · 점주(매장주) 세션 · 점주 PIN 은 backup-restore.ts 가 확인한다 (점주만 되므로 [설정] 권한보다 좁다)
  'GET /api/backup/list': 'ANY',
  'POST /api/backup/restore/preview': 'ANY',
  'POST /api/backup/restore': 'ANY',
  // 2-PC 연결 (관리자 PC 쪽 — 메인 쪽 페어링·해제는 PIN 으로 확인한다)
  'POST /api/sync/discover': 'settings',
  'POST /api/sync/connect': 'settings',
  'POST /api/sync/disconnect': 'settings',
  'POST /api/sync/peer-url': 'settings',
  'POST /api/sync/now': 'ANY',
  // 처음 설정 마법사 · 개점 전 초기화 · 샘플 메뉴 지우기 (지우는 두 개는 PIN 재확인 · 메인 PC 만 — store-setup.ts)
  'GET /api/store/setup/status': 'ANY',
  'POST /api/store/setup/complete': 'settings',
  'POST /api/store/setup/reset-transactions': 'settings',
  'POST /api/store/setup/clear-sample': 'settings',
  // 영수증 · 프린터 · 양식
  'POST /api/printers': 'printers',
  'DELETE /api/printers/:id': 'printers',
  'POST /api/printers/:id/test-print': 'printers',
  'POST /api/print-templates': 'printers',
  'POST /api/stations': 'printers',
  'DELETE /api/stations/:code': 'printers',
  'POST /api/stations/:code/assign-products': 'printers',
  // 고객화면 · 광고 · 배너
  'PUT /api/ads': 'ads',
  'POST /api/media/upload': ['ads', 'catalog'],
  'POST /api/media/upload-video': 'ads',
  // 상품 · 옵션 · 품절 (개별 품절 토글은 계산대·KDS·사장님앱도 쓰므로 보호하지 않는다)
  'POST /api/catalog/categories': 'catalog',
  'DELETE /api/catalog/categories/:id': 'catalog',
  'POST /api/catalog/products': 'catalog',
  'DELETE /api/catalog/products/:id': 'catalog',
  'POST /api/catalog/option-groups': 'catalog',
  'DELETE /api/catalog/option-groups/:id': 'catalog',
  'POST /api/catalog/sold-out/clear-all': 'catalog',
  // 테이블 배치
  'POST /api/tables': 'tables',
  'PUT /api/tables/layout': 'tables',
  'POST /api/tables/bulk': 'tables',
  'DELETE /api/tables/:id': 'tables',
  // 매출 · 리포트
  'GET /api/reports/sales': 'ANY',
  // 회원 정책 · 원장 조정 (조회·등록은 계산대도 쓴다)
  'PUT /api/members/policy': 'members',
  'POST /api/members/:id/adjust': 'members',
  'POST /api/members/:id/withdraw': 'members',
  // 사원 · 역할 · 근태 · 변경로그
  'GET /api/employees': 'ANY',
  'POST /api/employees': 'staff',
  'DELETE /api/employees/:id': 'staff',
  'GET /api/roles': 'ANY',
  'POST /api/roles': 'staff',
  'GET /api/audit-logs': 'ANY',
  'GET /api/attendance': 'ANY',
  // 웹 계정 · 세션
  'GET /api/admin/session': 'ANY',
  // 내 화면 언어 저장 (관리자 웹 계정마다 — 다음 로그인 때 그 언어로 연다)
  'PUT /api/admin/me/lang': 'ANY',
  // 태블릿 설치 · 잠금 (메인 계산대 PC + 매장주 세션은 tablet-setup.ts 가 따로 확인)
  'POST /api/tablets/scan': 'settings',
  // 기기별 키오스크 잠금 (명령은 처리부에서 매장주 세션인지 본다)
  'GET /api/devices/kiosk': 'settings',
  'POST /api/devices/:deviceId/kiosk': 'settings',
  'PUT /api/device-admin/pin': 'settings',
  'DELETE /api/devices/:deviceId': 'settings',
  'POST /api/tablets/probe': 'settings',
  'POST /api/tablets/setup': 'settings',
  'POST /api/admin/logout': 'ANY',
  'POST /api/admin/password': 'ANY',
  'GET /api/admin/web-accounts': 'ANY',
  'PUT /api/admin/web-accounts/:employeeId': 'ANY',
  'DELETE /api/admin/web-accounts/:employeeId': 'ANY',
};

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const isLoopback = (ip: string | undefined) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export interface AdminUser {
  employeeId: string;
  empNo: string;
  name: string;
  title: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  posPermissions: string[];
  menuPermissions: string[];
  uiLang: string | null;
}

export function registerAdminAuth(app: FastifyInstance, ctx: AdminAuthContext): AdminAuthController {
  const { db } = ctx.openedDb;
  const sessionIdleMs = ctx.sessionIdleMs ?? 12 * 60 * 60 * 1000;
  const throttle = new LoginThrottle(ctx.lockBaseMs ?? 30_000);

  const sessions = new Map<string, { employeeId: string; createdAt: number; lastUsedAt: number }>();
  const currentUser = new WeakMap<FastifyRequest, AdminUser>();

  /** 재직 중인 사원 (권한은 요청마다 다시 읽어 변경이 바로 반영된다) */
  const loadEmployee = (employeeId: string): AdminUser | null => {
    const emp = db.select().from(employees).where(eq(employees.employeeId, employeeId)).get();
    if (!emp || !emp.activeYn || emp.status === 'LEFT') return null;
    const role = db.select().from(roles).where(eq(roles.roleId, emp.roleId)).get();
    let posPermissions: string[] = emp.isAdmin ? ['*'] : [];
    let menuPermissions: string[] = emp.isAdmin ? ['*'] : [];
    if (role) {
      try {
        posPermissions = JSON.parse(role.posPermissionsJson) as string[];
        menuPermissions = JSON.parse(role.menuPermissionsJson) as string[];
      } catch {
        // 깨진 권한 JSON 은 기본값 유지
      }
    }
    const user: AdminUser = {
      employeeId: emp.employeeId,
      empNo: emp.empNo,
      name: emp.name,
      title: emp.title,
      roleId: emp.roleId,
      roleName: role?.name ?? serverText(emp.isAdmin ? 'data.owner' : 'data.staff', ctx.domain.dataLang()),
      isAdmin: emp.isAdmin,
      posPermissions,
      menuPermissions,
      uiLang: emp.uiLang,
    };
    return user;
  };

  /** 재직 중이고 관리자 웹에 들어올 수 있는 역할인 사원만 돌려준다 */
  const loadAdminUser = (employeeId: string): AdminUser | null => {
    const user = loadEmployee(employeeId);
    return user && isEmployeeAllowedInAdminWeb(user) ? user : null;
  };

  const createSession = (employeeId: string): string => {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    sessions.set(sha256(token), { employeeId, createdAt: now, lastUsedAt: now });
    return token;
  };

  const dropSessionsOf = (employeeId: string) => {
    for (const [key, s] of sessions) {
      if (s.employeeId === employeeId) sessions.delete(key);
    }
  };

  const resolveSession = (req: FastifyRequest): AdminUser | null => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!bearer) return ctx.peerUser?.(req) ?? null;
    const key = sha256(bearer[1]!.trim());
    const session = sessions.get(key);
    if (!session) return null;
    const now = Date.now();
    if (now - session.lastUsedAt > sessionIdleMs || now - session.createdAt > SESSION_ABSOLUTE_MS) {
      sessions.delete(key);
      return null;
    }
    const user = loadAdminUser(session.employeeId);
    if (!user) {
      sessions.delete(key);
      return null;
    }
    session.lastUsedAt = now;
    return user;
  };

  // ---------------------------------------------------------------- 관리자 기능 보호 (모든 요청에 대해 라우트 패턴으로 판정)
  app.addHook('onRequest', async (req, reply) => {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const need = PROTECTED_ROUTES[`${method} ${req.routeOptions.url ?? ''}`];
    if (!need) return;
    const user = resolveSession(req);
    if (!user) {
      return reply.code(401).send({ code: 'ADMIN_LOGIN_REQUIRED', message: reqText(req, 'auth.adminLoginRequired') });
    }
    if (need !== 'ANY' && !(Array.isArray(need) ? need : [need]).some((nav) => canAccessAdminNav(user, nav))) {
      return reply.code(403).send({ code: 'FORBIDDEN_ADMIN_MENU', message: reqText(req, 'auth.forbiddenAdminMenu') });
    }
    currentUser.set(req, user);
  });

  const loginResponse = (user: AdminUser) => ({ ok: true, admin: user, sessionToken: createSession(user.employeeId) });

  // ---------------------------------------------------------------- PIN 확인 (계산대 · 사장님앱 · 최초 설정) + 실패 잠금
  const authenticatePin: AdminAuthController['authenticatePin'] = (empNo, pin, options) => {
    const key = `pin:${empNo.trim()}`;
    throttle.assertNotLocked(key);
    let auth: ReturnType<StoreDomainService['authenticateEmployee']>;
    try {
      auth = ctx.domain.authenticateEmployee(empNo, pin);
      throttle.recordSuccess(key);
    } catch (err) {
      throttle.recordFailure(key);
      throw err;
    }
    // PIN 이 맞은 뒤에만 알려 준다 — 틀린 시도에는 기본 PIN 인지 여부를 흘리지 않는다
    if (!ctx.allowDefaultPins && !options?.allowDefaultPin && isSeedDefaultPin(empNo, pin)) throw new PinChangeRequiredError();
    return auth;
  };

  // ---------------------------------------------------------------- 기본 PIN 상태 · PIN 변경
  app.get('/api/auth/status', async (req) => {
    const mainPc = ctx.isMainPcRequest(req);
    // 점주 계정에 기본 PIN 이 남아 있는지는 메인 계산대 PC 에만 알려 준다 (첫 실행 안내용)
    const owner = mainPc && !ctx.allowDefaultPins ? db.select().from(employees).where(eq(employees.empNo, '0001')).get() : undefined;
    return {
      defaultPinsAllowed: ctx.allowDefaultPins === true,
      canChangeHere: mainPc,
      initialPinPending: Boolean(owner && owner.activeYn && verifyPinHash(SEED_DEFAULT_PINS['0001']!, owner.pinHash)),
    };
  });

  app.post('/api/auth/change-pin', async (req, reply) => {
    const body = z
      .object({ empNo: z.string().min(1), currentPin: z.string().min(4).max(12), newPin: z.string().min(1).max(32) })
      .parse(req.body);
    const emp = authenticatePin(body.empNo, body.currentPin, { allowDefaultPin: true });
    // 기본 PIN 은 누구나 안다 — 그것을 새 PIN 으로 바꾸는 일은 메인 계산대 PC 앞에 있는 사람만 할 수 있다
    if (isSeedDefaultPin(body.empNo, body.currentPin) && !ctx.isMainPcRequest(req)) {
      return reply.code(403).send({ code: 'MAIN_PC_ONLY', message: reqText(req, 'auth.defaultPinMainPcOnly') });
    }
    const problem = body.newPin === body.currentPin ? 'auth.pinSameAsCurrent' : describeWeakPin(body.newPin);
    if (problem) return reply.code(400).send({ code: 'WEAK_PIN', message: reqText(req, problem) });
    db.update(employees).set({ pinHash: hashPin(body.newPin) }).where(eq(employees.employeeId, emp.employeeId)).run();
    ctx.domain.recordAudit({
      category: 'PEOPLE',
      actionCode: 'PIN_CHANGED',
      actorName: emp.name,
      source: 'POS',
      targetId: emp.employeeId,
      summary: serverText('audit.pinChanged', ctx.domain.dataLang(), { name: emp.name, empNo: emp.empNo }),
    });
    ctx.onPinChanged?.(emp.employeeId);
    return { ok: true };
  });

  const accountCount = () => db.select({ id: adminWebAccounts.employeeId }).from(adminWebAccounts).all().length;

  // ---------------------------------------------------------------- 최초 설정
  app.get('/api/admin/auth/status', async (req) => ({
    setupRequired: accountCount() === 0,
    canSetupHere: isLoopback(req.ip),
  }));

  app.post('/api/admin/auth/setup', async (req, reply) => {
    const body = z
      .object({ empNo: z.string().min(1), pin: z.string().min(4).max(12), loginId: LoginIdSchema, password: PasswordSchema })
      .parse(req.body);
    if (accountCount() > 0) {
      return reply.code(409).send({ code: 'ALREADY_SET_UP', message: reqText(req, 'auth.alreadySetUp') });
    }
    // 기본 PIN 을 아는 매장 Wi-Fi 의 다른 기기가 먼저 계정을 만들어 버리지 못하게, 최초 계정은 메인 PC 에서만 만든다
    if (!isLoopback(req.ip)) {
      return reply.code(403).send({ code: 'MAIN_PC_ONLY', message: reqText(req, 'auth.setupMainPcOnly') });
    }
    // 메인 PC 에서만 되는 일이고 웹 계정은 따로 비밀번호를 정하므로, 여기서는 기본 PIN 도 받는다
    const emp = authenticatePin(body.empNo, body.pin, { allowDefaultPin: true });
    if (!emp.isAdmin) {
      return reply.code(403).send({ code: 'FORBIDDEN', message: reqText(req, 'auth.setupOwnerOnly') });
    }
    const now = new Date().toISOString();
    db.insert(adminWebAccounts)
      .values({ employeeId: emp.employeeId, loginId: body.loginId, passwordHash: hashPin(body.password), createdAt: now, updatedAt: now })
      .run();
    return loginResponse(loadAdminUser(emp.employeeId)!);
  });

  // ---------------------------------------------------------------- 로그인 · 로그아웃 · 세션
  app.post('/api/admin/login', async (req, reply) => {
    const body = z.object({ loginId: z.string().trim().toLowerCase().min(1).max(64), password: z.string().min(1).max(128) }).parse(req.body);
    const key = `web:${body.loginId}`;
    throttle.assertNotLocked(key);
    const account = db.select().from(adminWebAccounts).where(eq(adminWebAccounts.loginId, body.loginId)).get();
    // 없는 ID 여도 같은 시간·같은 응답을 준다 (어떤 ID 가 있는지 알려 주지 않는다)
    const passwordOk = verifyPinHash(body.password, account?.passwordHash ?? 'scrypt$00$00');
    const user = account && passwordOk ? loadAdminUser(account.employeeId) : null;
    if (!user) {
      throttle.recordFailure(key);
      return reply.code(401).send({ code: 'INVALID_CREDENTIALS', message: reqText(req, 'auth.webLoginInvalid') });
    }
    throttle.recordSuccess(key);
    db.update(employees).set({ lastLoginAt: new Date().toISOString() }).where(eq(employees.employeeId, user.employeeId)).run();
    return loginResponse(user);
  });

  app.get('/api/admin/session', async (req) => ({ ok: true, admin: currentUser.get(req)! }));

  // 로그인한 사원이 고른 화면 언어를 사원 계정에 남긴다 (employees.ui_lang — PC 마다 따로 두는 값이라 2-PC 동기화와 부딪히지 않는다)
  app.put('/api/admin/me/lang', async (req) => {
    const body = z.object({ lang: UiLangSchema }).parse(req.body);
    const me = currentUser.get(req)!;
    db.update(employees).set({ uiLang: body.lang }).where(eq(employees.employeeId, me.employeeId)).run();
    return { ok: true, uiLang: body.lang };
  });

  app.post('/api/admin/logout', async (req) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (bearer) sessions.delete(sha256(bearer[1]!.trim()));
    return { ok: true };
  });

  app.post('/api/admin/password', async (req, reply) => {
    const body = z.object({ currentPassword: z.string().min(1).max(128), newPassword: PasswordSchema }).parse(req.body);
    const me = currentUser.get(req)!;
    const account = db.select().from(adminWebAccounts).where(eq(adminWebAccounts.employeeId, me.employeeId)).get();
    const key = `web:${account?.loginId ?? me.employeeId}`;
    throttle.assertNotLocked(key);
    if (!account || !verifyPinHash(body.currentPassword, account.passwordHash)) {
      throttle.recordFailure(key);
      return reply.code(401).send({ code: 'INVALID_CREDENTIALS', message: reqText(req, 'auth.currentPasswordInvalid') });
    }
    throttle.recordSuccess(key);
    db.update(adminWebAccounts)
      .set({ passwordHash: hashPin(body.newPassword), updatedAt: new Date().toISOString() })
      .where(eq(adminWebAccounts.employeeId, me.employeeId))
      .run();
    return { ok: true };
  });

  // ---------------------------------------------------------------- 웹 계정 관리 (주고 뺏는 것은 점주만)
  const listAccounts = () =>
    db
      .select({ employeeId: adminWebAccounts.employeeId, loginId: adminWebAccounts.loginId, updatedAt: adminWebAccounts.updatedAt })
      .from(adminWebAccounts)
      .all();

  const requireOwner = (req: FastifyRequest, reply: FastifyReply): AdminUser | null => {
    const me = currentUser.get(req)!;
    if (!me.isAdmin) {
      void reply.code(403).send({ code: 'FORBIDDEN', message: reqText(req, 'auth.webAccountOwnerOnly') });
      return null;
    }
    return me;
  };

  app.get('/api/admin/web-accounts', async () => listAccounts());

  app.put('/api/admin/web-accounts/:employeeId', async (req, reply) => {
    if (!requireOwner(req, reply)) return reply;
    const body = z.object({ loginId: LoginIdSchema, password: PasswordSchema }).parse(req.body);
    const { employeeId } = req.params as { employeeId: string };
    if (!loadAdminUser(employeeId)) {
      return reply.code(400).send({
        code: 'NOT_ELIGIBLE',
        message: reqText(req, 'auth.notEligible'),
      });
    }
    const taken = db.select().from(adminWebAccounts).where(eq(adminWebAccounts.loginId, body.loginId)).get();
    if (taken && taken.employeeId !== employeeId) {
      return reply.code(409).send({ code: 'LOGIN_ID_TAKEN', message: reqText(req, 'auth.loginIdTaken') });
    }
    const now = new Date().toISOString();
    const values = { loginId: body.loginId, passwordHash: hashPin(body.password), updatedAt: now };
    db.insert(adminWebAccounts)
      .values({ employeeId, ...values, createdAt: now })
      .onConflictDoUpdate({ target: adminWebAccounts.employeeId, set: values })
      .run();
    // 비밀번호를 다시 정해 준 것이므로 그 사람의 기존 세션은 끝낸다 (본인 것은 유지)
    if (employeeId !== currentUser.get(req)!.employeeId) dropSessionsOf(employeeId);
    return listAccounts();
  });

  app.delete('/api/admin/web-accounts/:employeeId', async (req, reply) => {
    const me = requireOwner(req, reply);
    if (!me) return reply;
    const { employeeId } = req.params as { employeeId: string };
    if (employeeId === me.employeeId) {
      return reply.code(409).send({ code: 'CANNOT_REMOVE_SELF', message: reqText(req, 'auth.cannotRemoveSelf') });
    }
    db.delete(adminWebAccounts).where(eq(adminWebAccounts.employeeId, employeeId)).run();
    dropSessionsOf(employeeId);
    return listAccounts();
  });

  const currentPinHash: AdminAuthController['currentPinHash'] = (employeeId) =>
    db.select({ pinHash: employees.pinHash }).from(employees).where(eq(employees.employeeId, employeeId)).get()?.pinHash ?? null;

  const authenticatePassword = (loginIdRaw: string, password: string): AdminUser => {
    const loginId = loginIdRaw.trim().toLowerCase();
    const key = `web:${loginId}`;
    throttle.assertNotLocked(key);
    const account = db.select().from(adminWebAccounts).where(eq(adminWebAccounts.loginId, loginId)).get();
    // 없는 ID 여도 같은 시간·같은 응답 (어떤 ID 가 있는지 알려 주지 않는다)
    const passwordOk = verifyPinHash(password, account?.passwordHash ?? 'scrypt$00$00');
    const user = account && passwordOk ? loadEmployee(account.employeeId) : null;
    if (!user) {
      throttle.recordFailure(key);
      throw new LocalizedError('auth.webLoginInvalid', undefined, { prefix: 'INVALID_CREDENTIALS' });
    }
    throttle.recordSuccess(key);
    db.update(employees).set({ lastLoginAt: new Date().toISOString() }).where(eq(employees.employeeId, user.employeeId)).run();
    return user;
  };

  return { authenticatePin, authenticatePassword, loadEmployee, currentPinHash, resolveAdminUser: resolveSession };
}
