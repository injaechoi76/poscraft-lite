// 계산대 · 사장님앱 로그인(PIN) 세션과 계산대 기능 보호
//
//   - 사원번호 + PIN 으로 로그인하면 서버가 세션 토큰을 만든다. 계산대 전용 기능(개점·마감·시재·영수증·반품·
//     주문 취소·테이블 이동·단말기 승인·회원·원격 승인)은 유효한 세션이 있어야만 받는다.
//     화면에서 버튼을 숨기는 것과 별개로 서버가 막는다. 관리자 웹 세션도 같은 사원으로 인정한다.
//   - 주방 전송 취소·반품·할인·무상 증정은 그 사원의 POS 권한을 서버가 확인한다. 권한이 없으면
//     "승인된 승인 건"이 있어야 하고, 승인 건은 요청한 사원 본인이 · 같은 종류로 · 승인 금액 이내에서 · 한 번만 쓴다.
//   - 테이블오더·KDS 는 직원이 없는 기기라 세션 없이 동작한다 (주문·카드/QR 결제·조리 상태). 기기 등록은 아직 없다.
//   - 세션은 메모리에만 있다. 허브를 재시작하면 계산대·사장님앱은 다시 로그인해야 한다.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  LocalizedError,
  isEmployeeAllowedInOwnerApp,
  type ServerTextKey,
  type TextVars,
  type OwnerApprovalKind,
  type OwnerApprovalRequestDto,
  type PosPermissionCode,
} from '@poscraft-lite/core';
import type { AdminAuthController, AdminUser } from './admin-auth.js';
import { reqText } from './request-lang.js';

/** 세션이 만들어진 곳 (관리자 웹 세션으로 계산대 API 를 부르면 ADMIN_WEB) */
export type StaffClient = 'POS' | 'OWNER_APP' | 'ADMIN_WEB';
export type StaffUser = AdminUser & { client: StaffClient };

/** 로그인·권한·승인 건 문제로 거절할 때 던진다 → HTTP 401 / 403 (문구는 허브 오류 처리기가 요청 언어로 바꾼다) */
export class StaffAuthError extends LocalizedError {
  constructor(
    readonly status: 401 | 403,
    readonly code:
      | 'STAFF_LOGIN_REQUIRED'
      | 'ADMIN_LOGIN_REQUIRED'
      | 'FORBIDDEN_POS_PERMISSION'
      | 'FORBIDDEN_OWNER_APP'
      | 'APPROVAL_INVALID'
      | 'APPROVAL_AMOUNT_EXCEEDED'
      | 'TABLE_PAY_NOT_READY',
    messageKey: ServerTextKey,
    vars?: TextVars,
  ) {
    super(messageKey, vars);
    this.name = 'StaffAuthError';
  }
}

/** 원격 승인 종류 → 그 일을 직접 할 수 있는(= 승인해 줄 수 있는) POS 권한 */
export const APPROVAL_PERMISSION: Record<OwnerApprovalKind, PosPermissionCode> = {
  DISCOUNT: 'DISCOUNT',
  COMPLIMENTARY: 'SERVICE_LINE',
  REFUND: 'RCPT_REFUND',
  // 0원 무료 영수증은 할인 권한이 있는 사람(점주 · 매니저)이 승인한다 — 요청한 사원에게 권한이 있어도 승인 건을 받는다(authorize 의 always)
  FREE_SALE: 'DISCOUNT',
};

/**
 * 사원 세션이 필요한 라우트. 키는 "메서드 라우트패턴"(Fastify 가 매칭한 패턴 그대로).
 * 'OWNER_APP' 은 사장님앱을 쓸 수 있는 역할(점주·매니저)이어야 한다.
 * 테이블오더·KDS 가 쓰는 라우트는 여기에 넣지 않는다 — 넣으면 그 기기가 멈춘다.
 * (/api/orders/submit · /api/checkout 은 세션 없이도 받되, 처리부에서 세션 없는 요청을 제한한다)
 */
const STAFF_ROUTES: Record<string, 'STAFF' | 'OWNER_APP'> = {
  'GET /api/auth/session': 'STAFF',
  // 내 화면 언어 저장 (계산대 사원마다 — 다음 로그인 때 그 언어로 연다)
  'PUT /api/auth/me/lang': 'STAFF',
  // 개점 · 마감 · 시재
  'POST /api/day/open': 'STAFF',
  'GET /api/day/close-summary': 'STAFF',
  'POST /api/day/close': 'STAFF',
  'GET /api/cash-io': 'STAFF',
  'POST /api/cash-io': 'STAFF',
  // 주문 조회 · 취소 · 테이블 이동
  'GET /api/orders/open': 'STAFF',
  'GET /api/orders/:ticketId': 'STAFF',
  'POST /api/orders/:ticketId/lines/:lineId/void': 'STAFF',
  // 테이블 주문 안의 포장 표시 · 골라서 결제 금액 견적
  'POST /api/orders/:ticketId/lines/:lineId/takeout': 'STAFF',
  'POST /api/orders/:ticketId/quote': 'STAFF',
  'DELETE /api/orders/:ticketId': 'STAFF',
  'POST /api/tables/move-merge': 'STAFF',
  // 결제 단말 · 영수증 · 반품
  'POST /api/payments/terminal/authorize': 'STAFF',
  'GET /api/receipts': 'STAFF',
  'GET /api/receipts/:receiptId': 'STAFF',
  'POST /api/receipts/:receiptId/print': 'STAFF',
  'POST /api/receipts/:receiptId/refund': 'STAFF',
  // 한국 현금영수증 사후 기록 (단말기에서 발급한 승인번호만 — 2026-12-10)
  'POST /api/receipts/:receiptId/payments/:paymentId/cash-receipt': 'STAFF',
  // 계산대 [프린터 설정] (등록·고치기·삭제는 처리부에서 점주·매니저만) · 실패한 주방 전표 다시 보내기
  'GET /api/pos/printer-setup': 'STAFF',
  'POST /api/pos/printers': 'STAFF',
  'DELETE /api/pos/printers/:id': 'STAFF',
  'POST /api/pos/printers/:id/test-print': 'STAFF',
  'POST /api/pos/kitchen-failures/:id/retry': 'STAFF',
  'DELETE /api/pos/kitchen-failures/:id': 'STAFF',
  // 회원 (개인정보)
  'GET /api/members': 'STAFF',
  'POST /api/members': 'STAFF',
  'GET /api/members/:id/ledger': 'STAFF',
  // 원격 승인 (결정 라우트는 현장 PIN 도 받으므로 처리부에서 확인한다)
  'POST /api/approvals/request': 'STAFF',
  'GET /api/approvals': 'STAFF',
  'GET /api/approvals/:id': 'STAFF',
  // 사장님앱
  'GET /api/owner/bootstrap': 'OWNER_APP',
  'PUT /api/owner/prefs': 'OWNER_APP',
  // 사장님앱 태블릿 관리 ([설정] 권한 — 처리부에서 확인). 기기 잠금은 외부 접속도 되고, 설치(ADB)는 매장 공유기 안에서만
  'GET /api/owner/devices/kiosk': 'OWNER_APP',
  'POST /api/owner/devices/:deviceId/kiosk': 'OWNER_APP',
  'DELETE /api/owner/devices/:deviceId': 'OWNER_APP',
  'POST /api/owner/tablets/scan': 'OWNER_APP',
  'POST /api/owner/tablets/probe': 'OWNER_APP',
  'POST /api/owner/tablets/setup': 'OWNER_APP',
};

const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
/** 승인된 승인 건을 쓸 수 있는 시간 (승인받고 주문 전송·결제까지 걸리는 시간을 넉넉히 잡는다) */
const APPROVAL_USABLE_MS = 2 * 60 * 60 * 1000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const bearerOf = (req: FastifyRequest) => /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim() ?? null;

export interface StaffAuthContext {
  adminAuth: AdminAuthController;
  getApproval(approvalId: string): OwnerApprovalRequestDto | undefined;
}

/** 검증을 통과한 승인 건: 실제 금액을 확인하고, 처리가 성공한 뒤에 써 버린다 */
export interface ApprovalUse {
  /** 실제 처리 금액이 승인받은 금액을 넘으면 예외 */
  assertWithin(amount: number): void;
  /** 다시 쓸 수 없게 표시한다 — 처리가 성공한 뒤에만 부른다 */
  consume(): void;
}

export interface StaffAuthController {
  setApprovalPush(req: FastifyRequest, grant: string | null, deviceId: string | null): boolean;
  clearExternalPush(): void;
  notifyApproval(kind: OwnerApprovalKind, paired: (id: string) => boolean, send: (grant: string) => Promise<boolean>): void;
  createSession(employeeId: string, client: 'POS' | 'OWNER_APP'): string;
  dropSession(req: FastifyRequest): void;
  /** 그 사원의 세션을 모두 끝낸다 (PIN 이 바뀌었을 때) */
  dropSessionsOf(employeeId: string): void;
  /** 유효한 사원 세션(계산대·사장님앱) 또는 관리자 웹 세션의 사원. 없으면 null */
  resolveStaff(req: FastifyRequest): StaffUser | null;
  /** STAFF_ROUTES 라우트에서 훅이 확인해 둔 사원 */
  staffOf(req: FastifyRequest): StaffUser;
  hasPermission(user: { isAdmin: boolean; posPermissions: readonly string[] }, code: PosPermissionCode): boolean;
  /** 권한이 없으면 403 예외 */
  requirePermission(user: StaffUser, code: PosPermissionCode): void;
  /** 승인 요청을 누가 냈는지 기억한다 (요청한 본인만 쓸 수 있게) */
  trackApproval(approvalId: string, requester: StaffUser): void;
  /**
   * 권한이 있으면 null. 없으면 승인 건을 검증해 돌려주고, 승인 건이 없거나 맞지 않으면 403 예외.
   * `alreadyClaimed` 는 같은 요청 안에서 이미 다른 줄에 쓴 승인 건 ID.
   * `opts.always` 면 권한이 있어도 승인 건을 요구한다(0원 무료 영수증).
   */
  authorize(
    user: StaffUser,
    kind: OwnerApprovalKind,
    approvalId: string | null | undefined,
    alreadyClaimed?: ReadonlySet<string>,
    opts?: { always?: boolean },
  ): ApprovalUse | null;
}

export function registerStaffAuth(app: FastifyInstance, ctx: StaffAuthContext): StaffAuthController {
  // pinHash: 로그인할 때의 PIN 해시. 그 뒤 PIN 이 바뀌면(본인 변경 · 관리자 웹 저장 · 2-PC 동기화 어느 길이든) 세션을 끝낸다
  const sessions = new Map<
    string,
    { employeeId: string; client: 'POS' | 'OWNER_APP'; pinHash: string | null; createdAt: number; lastUsedAt: number;
      push?: { grant: string; deviceId: string | null } }
  >();
  const currentStaff = new WeakMap<FastifyRequest, StaffUser>();
  const approvalMeta = new Map<string, { requesterId: string; consumed: boolean }>();

  const isExpired = (s: { createdAt: number; lastUsedAt: number }, now: number) =>
    now - s.lastUsedAt > SESSION_IDLE_MS || now - s.createdAt > SESSION_ABSOLUTE_MS;

  const createSession: StaffAuthController['createSession'] = (employeeId, client) => {
    const now = Date.now();
    for (const [key, s] of sessions) {
      if (isExpired(s, now)) sessions.delete(key);
    }
    const token = randomBytes(32).toString('base64url');
    sessions.set(sha256(token), { employeeId, client, pinHash: ctx.adminAuth.currentPinHash(employeeId), createdAt: now, lastUsedAt: now });
    return token;
  };

  const dropSession: StaffAuthController['dropSession'] = (req) => {
    const token = bearerOf(req);
    if (token) sessions.delete(sha256(token));
  };

  const resolveStaff: StaffAuthController['resolveStaff'] = (req) => {
    const token = bearerOf(req);
    if (!token) {
      // 2-PC: 관리자 PC 가 넘긴 요청(세션 대신 동기화 열쇠)
      const peer = ctx.adminAuth.resolveAdminUser(req);
      return peer ? { ...peer, client: 'ADMIN_WEB' } : null;
    }
    const key = sha256(token);
    const session = sessions.get(key);
    if (session) {
      const now = Date.now();
      const pinChanged = ctx.adminAuth.currentPinHash(session.employeeId) !== session.pinHash;
      const user = isExpired(session, now) || pinChanged ? null : ctx.adminAuth.loadEmployee(session.employeeId);
      if (!user) {
        sessions.delete(key);
        return null;
      }
      session.lastUsedAt = now;
      return { ...user, client: session.client };
    }
    const admin = ctx.adminAuth.resolveAdminUser(req);
    return admin ? { ...admin, client: 'ADMIN_WEB' } : null;
  };

  // ---------------------------------------------------------------- 계산대 · 사장님앱 기능 보호 (라우트 패턴으로 판정)
  app.addHook('onRequest', async (req, reply) => {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const need = STAFF_ROUTES[`${method} ${req.routeOptions.url ?? ''}`];
    if (!need) return;
    const staff = resolveStaff(req);
    if (!staff) {
      return reply.code(401).send({ code: 'STAFF_LOGIN_REQUIRED', message: reqText(req, 'auth.staffLoginRequired') });
    }
    if (need === 'OWNER_APP' && !isEmployeeAllowedInOwnerApp(staff)) {
      return reply.code(403).send({ code: 'FORBIDDEN_OWNER_APP', message: reqText(req, 'auth.ownerAppOnly') });
    }
    currentStaff.set(req, staff);
  });

  const hasPermission: StaffAuthController['hasPermission'] = (user, code) =>
    user.isAdmin || user.posPermissions.includes('*') || user.posPermissions.includes(code);

  const requirePermission: StaffAuthController['requirePermission'] = (user, code) => {
    if (!hasPermission(user, code)) {
      throw new StaffAuthError(403, 'FORBIDDEN_POS_PERMISSION', 'auth.noPermission', { name: user.name, code });
    }
  };

  const authorize: StaffAuthController['authorize'] = (user, kind, approvalId, alreadyClaimed, opts) => {
    const code = APPROVAL_PERMISSION[kind];
    if (!opts?.always && hasPermission(user, code)) return null;
    if (!approvalId) {
      throw new StaffAuthError(403, 'FORBIDDEN_POS_PERMISSION', 'auth.noPermissionAskApproval', { name: user.name, code });
    }
    const approval = ctx.getApproval(approvalId);
    const meta = approvalMeta.get(approvalId);
    const usable =
      approval &&
      meta &&
      approval.kind === kind &&
      approval.status === 'APPROVED' &&
      !meta.consumed &&
      !alreadyClaimed?.has(approvalId) &&
      meta.requesterId === user.employeeId &&
      Date.now() - Date.parse(approval.decidedAt ?? '') <= APPROVAL_USABLE_MS;
    if (!usable) {
      throw new StaffAuthError(403, 'APPROVAL_INVALID', 'auth.approvalInvalid');
    }
    return {
      assertWithin(amount) {
        if (amount > approval.amount) {
          throw new StaffAuthError(403, 'APPROVAL_AMOUNT_EXCEEDED', 'auth.approvalExceeded', {
            approved: approval.amount.toLocaleString(),
            actual: amount.toLocaleString(),
          });
        }
      },
      consume() {
        meta.consumed = true;
      },
    };
  };

  return {
    createSession,
    clearExternalPush() {
      for (const s of sessions.values()) if (s.push?.deviceId) delete s.push;
    },
    setApprovalPush(req, grant, deviceId) {
      const token = bearerOf(req);
      const session = token && sessions.get(sha256(token));
      if (!session || session.client !== 'OWNER_APP') return false;
      if (!grant) delete session.push;
      else session.push = { grant, deviceId };
      return true;
    },
    notifyApproval(kind, paired, send) {
      // Never refresh a session by sending a notification.
      const seen = new Set<string>();
      for (const session of sessions.values()) {
        const saved = session.push;
        if (!saved) continue;
        const owner = isExpired(session, Date.now()) || ctx.adminAuth.currentPinHash(session.employeeId) !== session.pinHash
          ? null : ctx.adminAuth.loadEmployee(session.employeeId);
        if (!owner || !isEmployeeAllowedInOwnerApp(owner) || (saved.deviceId && !paired(saved.deviceId))) {
          delete session.push;
          continue;
        }
        if (seen.has(saved.grant) || !hasPermission(owner, APPROVAL_PERMISSION[kind])) continue;
        seen.add(saved.grant);
        void send(saved.grant).then(valid => {
          if (!valid && saved === session.push) delete session.push;
        }).catch(() => {});
      }
    },
    dropSession,
    dropSessionsOf: (employeeId) => {
      for (const [key, s] of sessions) {
        if (s.employeeId === employeeId) sessions.delete(key);
      }
    },
    resolveStaff,
    staffOf: (req) => currentStaff.get(req)!,
    hasPermission,
    requirePermission,
    trackApproval: (approvalId, requester) => {
      approvalMeta.set(approvalId, { requesterId: requester.employeeId, consumed: false });
    },
    authorize,
  };
}
