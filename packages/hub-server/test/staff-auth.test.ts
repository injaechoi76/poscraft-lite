import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, ownerAppLogin } from './admin-session.js';

const OWNER_PIN = { empNo: '0001', pin: '000000' };
const MANAGER_PIN = { empNo: '1001', pin: '111111' };
const CASHIER_PIN = { empNo: '1002', pin: '222222' }; // ROLE-STAFF: POS 권한은 CASH_IO 뿐

type Auth = Record<string, string>;
interface Reply<T> {
  status: number;
  data: T;
}
interface ApprovalDto {
  approvalId: string;
  status: string;
  requestedBy: string;
  decidedBy: string | null;
}
interface ReceiptReply {
  receipt: { receiptId: string; totalAmount: number; discountTotal: number; cashierName: string; refundedAmount: number };
}

describe('계산대 로그인 보호 — 사원 세션 · 서버 권한 검사 · 1회용 승인 건', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let owner: Auth;
  let manager: Auth;
  let cashier: Auth;
  let cashierName = '';
  let tableIds: string[] = [];
  let product = { productId: '', price: 0 };

  /** 응답 본문을 항상 끝까지 읽는다 (읽지 않은 연결이 남으면 허브 종료가 늦어진다) */
  const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown, auth: Auth = {}): Promise<Reply<T>> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      // JSON 이 아닌 응답은 상태 코드만 본다
    }
    return { status: res.status, data: data as T };
  };

  const pinLogin = async (pin: { empNo: string; pin: string } | { loginId: string; password: string }, path = '/api/auth/login') => {
    const res = await call<{ sessionToken?: string; name?: string; owner?: { name: string } }>('POST', path, pin);
    expect(res.status).toBe(200);
    expect(res.data.sessionToken!.length).toBeGreaterThanOrEqual(40);
    return { auth: { authorization: `Bearer ${res.data.sessionToken}` }, name: res.data.name ?? res.data.owner?.name ?? '' };
  };

  /** 세션 없는 기기(테이블오더)가 테이블에 주문 1줄을 넣고 티켓과 받을 금액을 돌려준다 */
  const seedTicket = async (tableId: string, qty = 1) => {
    const sub = await call<{ ticket: { ticketId: string }; lines: { lineId: string }[] }>('POST', '/api/orders/submit', {
      tableId,
      channel: 'TABLE_ORDER',
      lines: [{ productId: product.productId, qty }],
    });
    expect(sub.status).toBe(200);
    const detail = await call<{ bill: { total: number } }>('GET', `/api/orders/${sub.data.ticket.ticketId}`, undefined, cashier);
    expect(detail.status).toBe(200);
    return { ticketId: sub.data.ticket.ticketId, lineId: sub.data.lines[0]!.lineId, total: detail.data.bill.total };
  };

  /** 캐셔가 승인을 요청하고, 매니저가 계산대에서 현장 PIN 으로 승인한다 */
  const approvedBy = async (requester: Auth, kind: string, amount: number, approver = MANAGER_PIN) => {
    const req = await call<ApprovalDto>('POST', '/api/approvals/request', { kind, title: `${kind} 요청`, amount }, requester);
    expect(req.status).toBe(200);
    const dec = await call<ApprovalDto>('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver });
    expect(dec.status).toBe(200);
    return req.data.approvalId;
  };

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Staff Auth Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    const boot = await call<{ tables: { tableId: string }[]; products: { productId: string; price: number; soldOutYn?: boolean }[] }>(
      'GET',
      '/api/store/bootstrap',
    );
    tableIds = boot.data.tables.map((t) => t.tableId);
    product = boot.data.products.find((p) => p.price >= 5_000 && !p.soldOutYn)!;
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('PIN 으로 로그인하면 세션 토큰을 받고, 토큰으로 내 정보를 다시 확인할 수 있다', async () => {
    expect((await call('POST', '/api/auth/login', { empNo: '1002', pin: '999999' })).status).toBe(401);
    ({ auth: owner } = await pinLogin(OWNER_PIN));
    ({ auth: manager } = await pinLogin(MANAGER_PIN));
    const c = await pinLogin(CASHIER_PIN);
    cashier = c.auth;
    cashierName = c.name;
    expect(cashierName.length).toBeGreaterThan(0);

    const me = await call<{ staff: { empNo: string; posPermissions: string[]; pinHash?: string } }>('GET', '/api/auth/session', undefined, cashier);
    expect(me.status).toBe(200);
    expect(me.data.staff.empNo).toBe('1002');
    expect(me.data.staff.posPermissions).toEqual(['CASH_IO']);
    expect(JSON.stringify(me.data)).not.toMatch(/pinHash/);
    expect((await call('GET', '/api/auth/session')).status).toBe(401);
    expect((await call('GET', '/api/auth/session', undefined, { authorization: 'Bearer not-a-real-token' })).status).toBe(401);
  });

  it('세션이 없으면 계산대·사장님앱 전용 API 는 401 로 거절한다', async () => {
    const guarded: [string, string, unknown?][] = [
      ['POST', '/api/day/open', { openCash: 0 }],
      ['GET', '/api/day/close-summary'],
      ['POST', '/api/day/close', { closeCash: 0 }],
      ['GET', '/api/cash-io'],
      ['POST', '/api/cash-io', { ioType: 'OUT', amount: 50_000, reason: '몰래 출금' }],
      ['GET', '/api/orders/open'],
      ['GET', '/api/orders/TKT-NONE'],
      ['POST', '/api/orders/TKT-NONE/lines/LINE-NONE/void', {}],
      ['DELETE', '/api/orders/TKT-NONE'],
      ['POST', '/api/tables/move-merge', { fromTableId: 'A', toTableId: 'B' }],
      ['POST', '/api/payments/terminal/authorize', { tenderKind: 'CARD', amount: 1_000 }],
      ['GET', '/api/receipts'],
      ['GET', '/api/receipts/RCP-NONE'],
      ['POST', '/api/receipts/RCP-NONE/print', {}],
      ['POST', '/api/receipts/RCP-NONE/refund', { reason: '몰래 반품' }],
      ['GET', '/api/members'],
      ['POST', '/api/members', { phone: '010-0000-0000', name: 'x', consentPrivacy: true }],
      ['GET', '/api/members/MBR-NONE/ledger'],
      ['POST', '/api/approvals/request', { kind: 'REFUND', title: 'x', amount: 1 }],
      ['GET', '/api/approvals'],
      ['GET', '/api/approvals/APR-NONE'],
      ['GET', '/api/owner/bootstrap'],
      ['PUT', '/api/owner/prefs', {}],
    ];
    for (const [method, path, body] of guarded) {
      const res = await call<{ code: string }>(method, path, body);
      expect(`${method} ${path} -> ${res.status} ${res.data?.code}`).toBe(`${method} ${path} -> 401 STAFF_LOGIN_REQUIRED`);
    }
    // 테이블오더·KDS 가 쓰는 것은 예전처럼 세션 없이 된다
    expect((await call('GET', '/api/store/bootstrap')).status).toBe(200);
    expect((await call('GET', '/api/kds/board')).status).toBe(200);
    expect((await call('GET', `/api/orders/by-table/${tableIds[0]}`)).status).toBe(200);
  });

  it('처리자 이름은 보낸 값이 아니라 세션의 사원 이름으로 기록한다', async () => {
    const day = await call<{ openedBy: string }>('POST', '/api/day/open', { openCash: 100_000, employeeName: '가짜 점주' }, cashier);
    expect(day.status).toBe(200);
    expect(day.data.openedBy).toBe(cashierName);

    const t = await seedTicket(tableIds[0]!);
    const paid = await call<ReceiptReply>(
      'POST',
      '/api/checkout',
      { ticketId: t.ticketId, cashierName: '가짜 캐셔', tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: t.total }] },
      cashier,
    );
    expect(paid.status).toBe(200);
    expect(paid.data.receipt.cashierName).toBe(cashierName);

    const req = await call<ApprovalDto>('POST', '/api/approvals/request', { kind: 'DISCOUNT', title: 'x', amount: 1, requestedBy: '가짜' }, cashier);
    expect(req.data.requestedBy).toBe(cashierName);
  });

  it('주방 전송 취소(LINE_VOID)는 권한 있는 사원만 할 수 있다', async () => {
    const t = await seedTicket(tableIds[1]!);
    const denied = await call<{ code: string }>('POST', `/api/orders/${t.ticketId}/lines/${t.lineId}/void`, {}, cashier);
    expect(denied.status).toBe(403);
    expect(denied.data.code).toBe('FORBIDDEN_POS_PERMISSION');
    expect((await call('POST', `/api/orders/${t.ticketId}/lines/${t.lineId}/void`, {}, manager)).status).toBe(200);
  });

  it('승인 결정은 권한 있는 사람만 한다 — 무세션·권한 없는 사원·권한 없는 현장 PIN 은 거절', async () => {
    const req = await call<ApprovalDto>('POST', '/api/approvals/request', { kind: 'REFUND', title: '반품 요청', amount: 5_000 }, cashier);
    const path = `/api/approvals/${req.data.approvalId}/decide`;
    expect((await call('POST', path, { decision: 'APPROVED', decidedBy: '점주(사장님앱)' })).status).toBe(401);
    expect((await call('POST', path, { decision: 'APPROVED' }, cashier)).status).toBe(403); // 자기 요청을 스스로 승인
    expect((await call('POST', path, { decision: 'APPROVED', approver: CASHIER_PIN })).status).toBe(403);
    expect((await call('POST', path, { decision: 'APPROVED', approver: { empNo: '1001', pin: '999999' } })).status).toBe(401);

    // 사장님앱에 로그인한 점주는 승인할 수 있고, 결정자 이름은 서버가 적는다
    const ownerApp = await pinLogin(await ownerAppLogin(hub), '/api/owner/login');
    const ok = await call<ApprovalDto>('POST', path, { decision: 'APPROVED', decidedBy: '가짜 결정자' }, ownerApp.auth);
    expect(ok.status).toBe(200);
    expect(ok.data.status).toBe('APPROVED');
    expect(ok.data.decidedBy).toContain(ownerApp.name);
    expect(ok.data.decidedBy).not.toContain('가짜');
    expect((await call('POST', path, { decision: 'REJECTED' }, ownerApp.auth)).status).toBe(409);
    // 판매원 계정은 사장님앱 세션을 받지 못하고, 계산대 세션으로는 사장님앱 화면 데이터를 볼 수 없다
    expect((await call('POST', '/api/owner/login', CASHIER_PIN)).status).toBe(400); // 사장님앱은 PIN 로그인을 받지 않는다
    expect((await call('GET', '/api/owner/bootstrap', undefined, cashier)).status).toBe(403);
    expect((await call('GET', '/api/owner/bootstrap', undefined, ownerApp.auth)).status).toBe(200);
  });

  it('무상 증정은 SERVICE_LINE 권한 또는 금액 이내의 1회용 승인 건이 있어야 한다', async () => {
    const line = { productId: product.productId, qty: 1, isComplimentary: true };
    const submit = (lines: unknown[], auth: Auth = cashier) => call<{ code: string }>('POST', '/api/orders/submit', { tableId: tableIds[2], lines }, auth);

    expect((await submit([line])).data.code).toBe('FORBIDDEN_POS_PERMISSION');
    expect((await submit([line], {})).status).toBe(401); // 세션 없는 기기는 무상 증정을 보낼 수 없다

    // 금액이 모자란 승인 건
    const small = await approvedBy(cashier, 'COMPLIMENTARY', product.price - 1);
    expect((await submit([{ ...line, approvalId: small }])).data.code).toBe('APPROVAL_AMOUNT_EXCEEDED');
    // 종류가 다른 승인 건
    const wrongKind = await approvedBy(cashier, 'DISCOUNT', product.price);
    expect((await submit([{ ...line, approvalId: wrongKind }])).data.code).toBe('APPROVAL_INVALID');
    // 다른 사원이 요청한 승인 건
    const others = await approvedBy(manager, 'COMPLIMENTARY', product.price);
    expect((await submit([{ ...line, approvalId: others }])).data.code).toBe('APPROVAL_INVALID');
    // 아직 승인되지 않은 요청
    const pending = await call<ApprovalDto>('POST', '/api/approvals/request', { kind: 'COMPLIMENTARY', title: 'x', amount: product.price }, cashier);
    expect((await submit([{ ...line, approvalId: pending.data.approvalId }])).data.code).toBe('APPROVAL_INVALID');

    // 맞는 승인 건: 한 번은 되고, 다시 쓰면 거절된다
    const good = await approvedBy(cashier, 'COMPLIMENTARY', product.price);
    expect((await submit([{ ...line, approvalId: good }])).status).toBe(200);
    expect((await submit([{ ...line, approvalId: good }])).data.code).toBe('APPROVAL_INVALID');
    // 실패한 시도는 승인 건을 쓰지 않는다 (금액 초과로 거절됐던 small 은 qty 를 줄일 수 없으니 여전히 초과)
    expect((await submit([{ ...line, approvalId: small }])).data.code).toBe('APPROVAL_AMOUNT_EXCEEDED');
    // 권한이 있는 매니저는 승인 건 없이 된다
    expect((await submit([line], manager)).status).toBe(200);
  });

  it('할인은 DISCOUNT 권한 또는 승인 금액 이내의 승인 건이 있어야 하고, 거절되면 아무것도 저장되지 않는다', async () => {
    const t = await seedTicket(tableIds[3]!);
    const pay = (extra: Record<string, unknown>, auth: Auth = cashier) =>
      call<ReceiptReply & { code: string }>(
        'POST',
        '/api/checkout',
        { ticketId: t.ticketId, orderDiscount: { type: 'AMOUNT', value: 1_000 }, tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: t.total - 1_000 }], ...extra },
        auth,
      );
    const receiptCount = async () => ((await call<unknown[]>('GET', '/api/receipts', undefined, cashier)).data ?? []).length;
    const before = await receiptCount();

    expect((await pay({})).data.code).toBe('FORBIDDEN_POS_PERMISSION');
    const small = await approvedBy(cashier, 'DISCOUNT', 999);
    expect((await pay({ discountApprovalId: small })).data.code).toBe('APPROVAL_AMOUNT_EXCEEDED');
    expect(await receiptCount()).toBe(before); // 되돌려져 영수증이 생기지 않았다

    const good = await approvedBy(cashier, 'DISCOUNT', 1_000);
    const paid = await pay({ discountApprovalId: good });
    expect(paid.status).toBe(200);
    expect(paid.data.receipt.discountTotal).toBe(1_000);
    expect(paid.data.receipt.totalAmount).toBe(t.total - 1_000);
    expect(await receiptCount()).toBe(before + 1);
  });

  it('반품은 RCPT_REFUND 권한 또는 반품 금액 이내의 승인 건이 있어야 한다', async () => {
    const t = await seedTicket(tableIds[4]!, 2);
    const paid = await call<ReceiptReply>('POST', '/api/checkout', { ticketId: t.ticketId, tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: t.total }] }, cashier);
    expect(paid.status).toBe(200);
    const refund = (body: Record<string, unknown>, auth: Auth = cashier) =>
      call<ReceiptReply & { code: string; refunds: { employeeName: string }[] }>('POST', `/api/receipts/${paid.data.receipt.receiptId}/refund`, body, auth);

    expect((await refund({ reason: '변심' })).data.code).toBe('FORBIDDEN_POS_PERMISSION');
    const small = await approvedBy(cashier, 'REFUND', t.total - 1);
    expect((await refund({ reason: '변심', approvalId: small })).data.code).toBe('APPROVAL_AMOUNT_EXCEEDED');
    const stillPaid = await call<ReceiptReply>('GET', `/api/receipts/${paid.data.receipt.receiptId}`, undefined, cashier);
    expect(stillPaid.data.receipt.refundedAmount).toBe(0);

    const good = await approvedBy(cashier, 'REFUND', t.total);
    const done = await refund({ reason: '변심', approvalId: good, employeeName: '가짜 처리자' });
    expect(done.status).toBe(200);
    expect(done.data.receipt.refundedAmount).toBe(t.total);
    expect(done.data.refunds[0]!.employeeName).toBe(cashierName);
  });

  it('세션 없는 기기(테이블오더)는 실매장 모드에서 결제할 수 없고, 테스트 모드에서도 주문과 카드·QR·간편결제만 할 수 있다', async () => {
    const lines = [{ productId: product.productId, qty: 1 }];
    const t = await seedTicket(tableIds[5]!);
    const pay = (extra: Record<string, unknown>) => call<ReceiptReply & { code: string }>('POST', '/api/checkout', { ticketId: t.ticketId, ...extra });
    const admin = await adminSessionHeaders(hub);

    // 실매장 모드: 테이블 결제 연동(PG · 리더기)이 없으므로 돈을 받지 않고 결제 완료가 되지 않게 막는다
    const live = await pay({ cashierName: '테이블오더 선결제', tenders: [{ tenderKind: 'CARD', amount: t.total }] });
    expect(live.status).toBe(403);
    expect(live.data.code).toBe('TABLE_PAY_NOT_READY');

    // 결제 테스트 모드(모의 승인)에서는 예전 규칙대로 시험할 수 있다
    expect((await call('PATCH', '/api/store/settings', { paymentTestMode: 'SIMULATED' }, admin)).status).toBe(200);

    expect((await pay({ orderDiscount: { type: 'AMOUNT', value: 1_000 }, tenders: [{ tenderKind: 'CARD', amount: t.total - 1_000 }] })).status).toBe(401);
    expect((await pay({ tenders: [{ tenderKind: 'CASH', amount: t.total, cashReceived: t.total }] })).status).toBe(401);
    expect((await pay({ memberId: 'MBR-ANY', tenders: [{ tenderKind: 'CARD', amount: t.total }] })).status).toBe(401);
    expect((await call('POST', '/api/orders/submit', { tableId: tableIds[5], lines: [{ ...lines[0], lineDiscount: 500 }] })).status).toBe(401);

    const ok = await pay({ cashierName: '테이블오더 선결제', tenders: [{ tenderKind: 'CARD', amount: t.total }] });
    expect(ok.status).toBe(200);
    expect(ok.data.receipt.cashierName).toBe('테이블오더 선결제');
    expect((await call('PATCH', '/api/store/settings', { paymentTestMode: 'OFF' }, admin)).status).toBe(200);
  });

  it('관리자 웹 세션으로도 계산대 조회 API 를 쓸 수 있고, PIN 없는 출퇴근 기록은 관리자 웹만 할 수 있다', async () => {
    const admin = await adminSessionHeaders(hub);
    expect((await call('GET', '/api/day/close-summary', undefined, admin)).status).toBe(200);
    expect((await call('GET', '/api/receipts', undefined, admin)).status).toBe(200);

    const clock = { empNo: '1002', action: 'IN', bypassPin: true };
    expect((await call('POST', '/api/attendance/clock', clock)).status).toBe(401);
    expect((await call('POST', '/api/attendance/clock', clock, cashier)).status).toBe(401);
    expect((await call('POST', '/api/attendance/clock', clock, admin)).status).toBe(200);
    expect((await call('POST', '/api/attendance/clock', { ...CASHIER_PIN, action: 'OUT' })).status).toBe(200); // PIN 이 있으면 누구나
  });

  it('부트스트랩은 로그인한 관리자 웹에만 사원·역할·기기 목록을 준다', async () => {
    type Boot = { employees: unknown[]; roles: unknown[]; devices: unknown[]; products: unknown[] };
    const anon = await call<Boot>('GET', '/api/store/bootstrap');
    expect(anon.data.employees).toEqual([]);
    expect(anon.data.roles).toEqual([]);
    expect(anon.data.devices).toEqual([]);
    expect(anon.data.products.length).toBeGreaterThan(0);
    expect((await call<Boot>('GET', '/api/store/bootstrap', undefined, cashier)).data.employees).toEqual([]);

    const full = await call<Boot>('GET', '/api/store/bootstrap', undefined, await adminSessionHeaders(hub));
    expect(full.data.employees.length).toBeGreaterThanOrEqual(3);
    expect(full.data.roles.length).toBeGreaterThanOrEqual(3);
  });

  it('로그아웃하거나 퇴사 처리되면 세션이 바로 끊긴다', async () => {
    const temp = await pinLogin(MANAGER_PIN);
    expect((await call('GET', '/api/receipts', undefined, temp.auth)).status).toBe(200);
    expect((await call('POST', '/api/auth/logout', {}, temp.auth)).status).toBe(200);
    expect((await call('GET', '/api/receipts', undefined, temp.auth)).status).toBe(401);

    const admin = await adminSessionHeaders(hub);
    const boot = await call<{ employees: { empNo: string; employeeId: string }[] }>('GET', '/api/store/bootstrap', undefined, admin);
    const cashierId = boot.data.employees.find((e) => e.empNo === '1002')!.employeeId;
    expect((await call('GET', '/api/receipts', undefined, cashier)).status).toBe(200);
    expect((await call('DELETE', `/api/employees/${cashierId}`, undefined, admin)).status).toBe(200);
    expect((await call('GET', '/api/receipts', undefined, cashier)).status).toBe(401);
    expect(owner.authorization).toBeTruthy();
  });
});
