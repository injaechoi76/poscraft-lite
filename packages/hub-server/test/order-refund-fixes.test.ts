import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

type Auth = Record<string, string>;
interface Reply<T> {
  status: number;
  data: T;
}
interface ReceiptDetail {
  receipt: { receiptId: string; ticketId: string; totalAmount: number; refundedAmount: number; status: string; usedPoints: number; earnedPoints: number };
  lines: { lineId: string; qty: number; refundedQty: number }[];
  payments: { tenderKind: string; amount: number }[];
  refunds: { amount: number; cashRefundAmount: number }[];
}
interface MemberDto {
  memberId: string;
  phone: string;
  points: number;
  stamps: number;
  totalSpent: number;
}

describe('시뮬레이션에서 찾은 버그 — 주문 삭제 · 주방 표 정리 · 0원 결제 · 끊긴 세션 · 반품 시 포인트/스탬프 · 회원 검색', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let owner: Auth;
  let cashier: Auth;
  let products: { productId: string; price: number; stationCode: string }[] = [];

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
      // 상태 코드만 본다
    }
    return { status: res.status, data: data as T };
  };
  const login = async (empNo: string, pin: string) => {
    const r = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo, pin });
    expect(r.status).toBe(200);
    return { authorization: `Bearer ${r.data.sessionToken}` };
  };
  const product = (station?: string, minPrice = 0) => products.find((p) => (!station || p.stationCode === station) && p.price >= minPrice)!;
  const kdsOf = (ticketId: string) =>
    opened.sqlite.prepare('select station_code as station, state from kds_tickets where ticket_id = ? order by station_code').all(ticketId) as { station: string; state: string }[];
  const member = async (phone: string) => ((await call<MemberDto[]>('GET', `/api/members?q=${phone}`, undefined, owner)).data ?? [])[0]!;

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Fix Store', country: 'KR', seedSampleCatalog: true, memberEnabled: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    owner = await login('0001', '000000');
    cashier = await login('1002', '222222');
    products = (await call<{ products: typeof products }>('GET', '/api/store/bootstrap')).data.products;
    expect((await call('POST', '/api/day/open', { openCash: 100_000 }, owner)).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('결제가 끝난 주문은 "주문 삭제"로 지울 수 없다 (영수증과 주문이 어긋나지 않는다)', async () => {
    const p = product('HOT');
    const paid = await call<ReceiptDetail>(
      'POST',
      '/api/checkout',
      { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: p.productId, qty: 1 }], tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: p.price }] },
      owner,
    );
    expect(paid.status).toBe(200);
    const del = await call<{ code: string }>('DELETE', `/api/orders/${paid.data.receipt.ticketId}`, undefined, owner);
    expect(del.status).toBe(409);
    const st = opened.sqlite.prepare('select status from order_tickets where ticket_id = ?').get(paid.data.receipt.ticketId) as { status: string };
    expect(st.status).toBe('PAID');
    // 결제된 주문의 줄 취소도 막는다
    const line = paid.data.lines[0]!;
    expect((await call('POST', `/api/orders/${paid.data.receipt.ticketId}/lines/${line.lineId}/void`, {}, owner)).status).toBe(409);
  });

  it('주문을 통째로 취소하면 그 주문의 주방 표가 모두 취소 상태가 된다', async () => {
    const order = await call<{ ticket: { ticketId: string } }>(
      'POST',
      '/api/orders/submit',
      { tableId: 'T05', lines: [{ productId: product('HOT').productId, qty: 1 }, { productId: product('COLD').productId, qty: 1 }] },
      owner,
    );
    expect(order.status).toBe(200);
    const ticketId = order.data.ticket.ticketId;
    expect(kdsOf(ticketId).map((k) => k.state)).toEqual(['RECEIVED', 'RECEIVED']);
    expect((await call('DELETE', `/api/orders/${ticketId}`, undefined, owner)).status).toBe(200);
    expect(kdsOf(ticketId).map((k) => k.state)).toEqual(['CANCELLED', 'CANCELLED']);
    const board = (await call<{ ticketId: string }[]>('GET', '/api/kds/board')).data;
    expect(board.some((t) => t.ticketId === ticketId)).toBe(false);
  });

  it('줄 취소로 한 코너의 품목이 모두 없어지면 그 코너의 주방 표만 취소 상태가 된다', async () => {
    const order = await call<{ ticket: { ticketId: string }; lines: { lineId: string; stationCode: string }[] }>(
      'POST',
      '/api/orders/submit',
      { tableId: 'T06', lines: [{ productId: product('HOT').productId, qty: 1 }, { productId: product('COLD').productId, qty: 1 }] },
      owner,
    );
    const ticketId = order.data.ticket.ticketId;
    const hotLine = order.data.lines.find((l) => l.stationCode === 'HOT')!;
    expect((await call('POST', `/api/orders/${ticketId}/lines/${hotLine.lineId}/void`, {}, owner)).status).toBe(200);
    expect(kdsOf(ticketId)).toEqual([
      { station: 'COLD', state: 'RECEIVED' },
      { station: 'HOT', state: 'CANCELLED' },
    ]);
  });

  it('전부 무상 증정이라 받을 돈이 0원인 주문은 결제 수단 없이 끝내되, 🔒 승인 + 사유를 받아 무료 영수증으로 (2026-12-10)', async () => {
    const order = await call<{ ticket: { ticketId: string } }>(
      'POST',
      '/api/orders/submit',
      { tableId: 'T07', lines: [{ productId: product('HOT').productId, qty: 1, isComplimentary: true }] },
      owner,
    );
    const ticketId = order.data.ticket.ticketId;
    // 승인 · 사유 없는 0원 영수증은 거절한다
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [] }, owner)).status).toBe(400);
    // 승인 금액은 계산대 결제창과 같게 주문 금액(grossSubtotal — 무상 증정 줄은 0)
    const gross = (await call<{ bill: { grossSubtotal: number } }>('POST', `/api/orders/${ticketId}/quote`, {}, owner)).data.bill.grossSubtotal;
    const req = await call<{ approvalId: string }>('POST', '/api/approvals/request', { kind: 'FREE_SALE', title: '무료 영수증', amount: gross }, owner);
    expect((await call('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver: { empNo: '0001', pin: '000000' } })).status).toBe(200);
    const paid = await call<ReceiptDetail>(
      'POST',
      '/api/checkout',
      { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '서비스', approvalId: req.data.approvalId } },
      owner,
    );
    expect(paid.status).toBe(200);
    expect(paid.data.receipt.totalAmount).toBe(0);
    expect(paid.data.payments).toEqual([]);
    expect((await call('GET', '/api/orders/by-table/T07')).data).toBeNull();
    // 받을 돈이 있는데 결제 수단이 없으면 거절한다
    const another = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', { tableId: 'T08', lines: [{ productId: product('HOT').productId, qty: 1 }] }, owner);
    expect((await call('POST', '/api/checkout', { ticketId: another.data.ticket.ticketId, serviceType: 'DINE_IN', tenders: [] }, owner)).status).toBe(400);
  });

  it('로그인이 끊긴 계산대가 보낸 결제·주문은 "로그인 없는 기기"로 받지 않고 다시 로그인하게 한다', async () => {
    const temp = await login('1002', '222222');
    expect((await call('POST', '/api/auth/logout', {}, temp)).status).toBe(200);
    const p = product('HOT');
    const pay = await call<{ code: string }>(
      'POST',
      '/api/checkout',
      { tableId: null, serviceType: 'TAKEOUT', cashierName: '아무 이름', draftLines: [{ productId: p.productId, qty: 1 }], tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: p.price }] },
      temp,
    );
    expect(`${pay.status} ${pay.data.code}`).toBe('401 STAFF_LOGIN_REQUIRED');
    const order = await call<{ code: string }>('POST', '/api/orders/submit', { tableId: 'T09', lines: [{ productId: p.productId, qty: 1 }] }, temp);
    expect(`${order.status} ${order.data.code}`).toBe('401 STAFF_LOGIN_REQUIRED');
    // 로그인 표시가 아예 없는 기기(테이블오더)는 예전처럼 된다
    expect((await call('POST', '/api/orders/submit', { tableId: 'T09', channel: 'TABLE_ORDER', lines: [{ productId: p.productId, qty: 1 }] })).status).toBe(200);
  });

  it('회원 검색은 전화번호를 하이픈과 함께 넣어도 찾는다', async () => {
    const created = await call<MemberDto>('POST', '/api/members', { phone: '010-4321-8765', name: '검색손님', consentPrivacy: true }, owner);
    expect(created.status).toBe(200);
    for (const q of ['010-4321-8765', '01043218765', '8765', '4321-8765']) {
      const hits = (await call<MemberDto[]>('GET', `/api/members?q=${encodeURIComponent(q)}`, undefined, owner)).data;
      expect(hits.map((m) => m.memberId), q).toContain(created.data.memberId);
    }
  });

  it('부분 반품을 하면 포인트 사용분은 비율만큼 포인트로 돌려주고, 적립 포인트·스탬프는 비율만큼 회수한다 — 전액이 되면 결제 전으로 정확히 돌아간다', async () => {
    const phone = '01055556666';
    const m0 = await call<MemberDto>('POST', '/api/members', { phone, name: '반품손님', consentPrivacy: true, adjustPoints: 5_000 }, owner);
    expect(m0.status).toBe(200);
    const before = await member(phone);
    expect(before.points).toBe(5_000);

    // 같은 상품 4개(줄 하나) + 다른 상품 2개 → 스탬프 6개 적립
    const a = product('HOT', 2_000);
    const b = products.find((x) => x.productId !== a.productId && x.price >= 1_000)!;
    const order = await call<{ ticket: { ticketId: string } }>(
      'POST',
      '/api/orders/submit',
      { tableId: 'T10', lines: [{ productId: a.productId, qty: 4 }, { productId: b.productId, qty: 2 }] },
      owner,
    );
    const ticketId = order.data.ticket.ticketId;
    const total = (await call<{ bill: { total: number } }>('GET', `/api/orders/${ticketId}`, undefined, owner)).data.bill.total;
    const usedPoints = 2_000;
    const cash = total - usedPoints;
    const paid = await call<ReceiptDetail>(
      'POST',
      '/api/checkout',
      { ticketId, serviceType: 'DINE_IN', memberId: m0.data.memberId, tenders: [{ tenderKind: 'POINT', amount: usedPoints }, { tenderKind: 'CASH', amount: cash, cashReceived: cash }] },
      owner,
    );
    expect(paid.status).toBe(200);
    const earned = paid.data.receipt.earnedPoints;
    expect(earned).toBeGreaterThan(0);
    const afterSale = await member(phone);
    expect(afterSale.points).toBe(before.points - usedPoints + earned);
    expect(afterSale.stamps).toBe(before.stamps + 6);
    expect(afterSale.totalSpent).toBe(before.totalSpent + total);

    // 1) 상품 a 를 1개 반품
    const lineA = paid.data.lines.find((l) => l.qty === 4)!;
    const r1 = await call<ReceiptDetail>('POST', `/api/receipts/${paid.data.receipt.receiptId}/refund`, { reason: '부분', selectedQtyByLine: { [lineA.lineId]: 1 } }, owner);
    expect(r1.status).toBe(200);
    const refunded1 = r1.data.receipt.refundedAmount;
    const ratio1 = refunded1 / total;
    const m1 = await member(phone);
    const returnedUsed1 = Math.floor(usedPoints * ratio1);
    const revokedEarned1 = Math.floor(earned * ratio1);
    expect(m1.points).toBe(afterSale.points + returnedUsed1 - revokedEarned1);
    expect(m1.stamps).toBe(afterSale.stamps - 1); // 스탬프는 상품 1개당 1개
    expect(m1.totalSpent).toBe(afterSale.totalSpent - refunded1);
    // 포인트로 돌려준 몫은 현금으로 돌려주지 않는다
    expect(r1.data.refunds[0]!.cashRefundAmount).toBe(refunded1 - returnedUsed1);

    // 2) 나머지 전부 반품 → 결제 전과 정확히 같아진다
    const r2 = await call<ReceiptDetail>('POST', `/api/receipts/${paid.data.receipt.receiptId}/refund`, { reason: '나머지' }, owner);
    expect(r2.status).toBe(200);
    expect(r2.data.receipt.status).toBe('REFUNDED');
    const m2 = await member(phone);
    expect(m2.points).toBe(before.points);
    expect(m2.stamps).toBe(before.stamps);
    expect(m2.totalSpent).toBe(before.totalSpent);
    // 현금 환불 합계 = 현금으로 받은 금액, 포인트 반환 합계 = 사용 포인트
    const cashRefunded = r2.data.refunds.reduce((acc, r) => acc + r.cashRefundAmount, 0);
    expect(cashRefunded).toBe(cash);

    // 원장 기록: 반품마다 포인트·스탬프 조정이 남는다
    const logs = opened.sqlite
      .prepare("select kind, type, amount from member_point_logs where receipt_id = ? and type = 'ADJUST' order by created_at")
      .all(paid.data.receipt.receiptId) as { kind: string; amount: number }[];
    expect(logs.filter((l) => l.kind === 'POINT').reduce((acc, l) => acc + l.amount, 0)).toBe(usedPoints - earned);
    expect(logs.filter((l) => l.kind === 'STAMP').reduce((acc, l) => acc + l.amount, 0)).toBe(-6);
  });

  it('마감 요약의 예상 시재는 포인트로 돌려준 몫을 현금 환불에 넣지 않는다', async () => {
    const close = (await call<{ expectedDrawerCash: number; cashSalesTotal: number }>('GET', '/api/day/close-summary', undefined, owner)).data;
    const cashRefunds = (opened.sqlite.prepare('select coalesce(sum(cash_refund_amount),0) as v from refund_records').get() as { v: number }).v;
    const cashIo = 0;
    expect(close.expectedDrawerCash).toBe(100_000 + close.cashSalesTotal - cashRefunds + cashIo);
    void cashier;
  });
});
