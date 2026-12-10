import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, installSyncTriggers, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

/**
 * 원본 POS 결제 변경 적용 묶음 1 (2026-12-10 사용자 결정):
 * - A1 반품 요청 번호: 같은 번호의 반품이 다시 오면(두 번 눌림 · 응답을 못 받고 재전송) 새로 반품하지 않고 첫 결과를 돌려준다.
 * - D2 🔒 0원 주문: 관리자 PIN(또는 원격) 승인 + 사유 1~100자를 받아 무료 영수증으로 끝낸다. 승인·사유 없는 0원 영수증은 허브가 거절한다.
 */
type Auth = Record<string, string>;
interface Pay {
  paymentId: string;
  tenderKind: string;
  amount: number;
  canceledRefundId?: string | null;
}
interface Detail {
  receipt: {
    receiptId: string;
    totalAmount: number;
    refundedAmount: number;
    status: string;
    freeSaleReason?: string | null;
    freeSaleApprovedBy?: string | null;
  };
  lines: { lineId: string; qty: number; refundedQty: number }[];
  payments: Pay[];
  refunds: { refundId: string; amount: number; reapprovalReceiptId: string | null }[];
  reapprovalReceipts: { receiptId: string }[];
}

describe.each(['KR', 'ID'] as const)('반품 요청 번호 · 0원 무료 영수증 — %s', (country) => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let owner: Auth;
  let products: { productId: string; price: number }[] = [];
  const approval = (n: number) => `${country === 'ID' ? '88' : '30'}${String(n).padStart(6, '0')}`;

  const call = async <T>(method: string, path: string, body?: unknown, auth: Auth = owner): Promise<{ status: number; data: T }> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  };
  let tableNo = 0;
  const order = async (lines: { productId: string; qty: number; isComplimentary?: boolean }[]) => {
    tableNo += 1;
    const r = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', { tableId: `T${String(tableNo).padStart(2, '0')}`, lines });
    expect(r.status).toBe(200);
    return r.data.ticket.ticketId;
  };
  const payWith = async (kinds: ('CASH' | 'CARD')[], qty = 2) => {
    const ticketId = await order([
      { productId: products[0]!.productId, qty },
      { productId: products[1]!.productId, qty: 1 },
    ]);
    const q = await call<{ bill: { total: number } }>('POST', `/api/orders/${ticketId}/quote`, {});
    const total = q.data.bill.total;
    const unit = country === 'ID' ? 100 : 10;
    const each = Math.floor(total / kinds.length / unit) * unit;
    const tenders = kinds.map((k, i) => ({
      tenderKind: k,
      amount: i === kinds.length - 1 ? total - each * (kinds.length - 1) : each,
      ...(k === 'CARD' ? { approvalNo: approval(i + 1) } : {}),
    }));
    const paid = await call<Detail>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders });
    expect(paid.status).toBe(200);
    return paid.data;
  };
  const refund = (receiptId: string, body: Record<string, unknown>) => call<Detail>('POST', `/api/receipts/${receiptId}/refund`, { reason: 'test', ...body });
  /** FREE_SALE 승인: 금액은 계산대와 같게 주문 금액(grossSubtotal — 할인 · 0원으로 사라지는 금액) */
  const freeApproval = async (amount: number, auth: Auth = owner) => {
    const req = await call<{ approvalId: string }>('POST', '/api/approvals/request', { kind: 'FREE_SALE', title: '무료 영수증', amount }, auth);
    expect(req.status).toBe(200);
    const ok = await call('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver: { empNo: '0001', pin: '000000' } }, {});
    expect(ok.status).toBe(200);
    return req.data.approvalId;
  };
  /** 계산대 결제창이 FREE_SALE 승인에 싣는 금액 = 허브 견적의 grossSubtotal (무상 증정 줄은 0 으로 센다) */
  const grossOf = async (ticketId: string) => (await call<{ bill: { grossSubtotal: number } }>('POST', `/api/orders/${ticketId}/quote`, {})).data.bill.grossSubtotal;
  const complimentaryOrder = () => order([{ productId: products[0]!.productId, qty: 1, isComplimentary: true }]);

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Batch1 Store', country, seedSampleCatalog: true, memberEnabled: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    expect(login.status).toBe(200);
    owner = { authorization: `Bearer ${login.data.sessionToken}` };
    products = (await call<{ products: typeof products }>('GET', '/api/store/bootstrap')).data.products.filter((p) => p.price > 0);
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  // ------------------------------------------------------------------ A1

  it('A1 같은 번호로 부분 반품을 두 번 보내면 반품은 한 번만 된다 (현금)', async () => {
    const d = await payWith(['CASH']);
    const line = d.lines[0]!;
    const body = { selectedQtyByLine: { [line.lineId]: 1 }, requestId: 'rfd-test-cash-0001' };
    const first = await refund(d.receipt.receiptId, body);
    expect(first.status).toBe(200);
    const again = await refund(d.receipt.receiptId, body);
    expect(again.status).toBe(200);
    expect(again.data.refunds.length).toBe(1);
    expect(again.data.refunds[0]!.refundId).toBe(first.data.refunds[0]!.refundId);
    expect(again.data.lines.find((l) => l.lineId === line.lineId)!.refundedQty).toBe(1);
    expect(again.data.receipt.refundedAmount).toBe(first.data.receipt.refundedAmount);
    // 다른 번호면 새 반품이다 (남은 수량 1개)
    const next = await refund(d.receipt.receiptId, { ...body, requestId: 'rfd-test-cash-0002' });
    expect(next.status).toBe(200);
    expect(next.data.refunds.length).toBe(2);
  });

  it('A1 카드 단계 [반품 저장]을 동시에 두 번 눌러도 카드 차액 영수증은 한 장이다', async () => {
    const d = await payWith(['CASH', 'CARD']);
    const line = d.lines[0]!;
    const body = { selectedQtyByLine: { [line.lineId]: 1 }, reapprovals: [{ approvalNo: approval(77) }], requestId: 'rfd-test-card-0001' };
    const [a, b] = await Promise.all([refund(d.receipt.receiptId, body), refund(d.receipt.receiptId, body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const after = await call<Detail>('GET', `/api/receipts/${d.receipt.receiptId}`);
    expect(after.data.refunds.length).toBe(1);
    expect(after.data.reapprovalReceipts.length).toBe(1);
    expect(after.data.lines.find((l) => l.lineId === line.lineId)!.refundedQty).toBe(1);
    const reapprovals = opened.sqlite.prepare('select count(*) as n from sale_receipts where origin_receipt_id = ?').get(d.receipt.receiptId) as { n: number };
    expect(reapprovals.n).toBe(1);
  });

  it('A1 다른 영수증에 이미 쓴 번호는 거절한다', async () => {
    const d1 = await payWith(['CASH']);
    const d2 = await payWith(['CASH']);
    const id = 'rfd-test-reuse-0001';
    expect((await refund(d1.receipt.receiptId, { selectedQtyByLine: { [d1.lines[0]!.lineId]: 1 }, requestId: id })).status).toBe(200);
    const other = await refund(d2.receipt.receiptId, { selectedQtyByLine: { [d2.lines[0]!.lineId]: 1 }, requestId: id });
    expect(other.status).toBe(409);
    expect((await call<Detail>('GET', `/api/receipts/${d2.receipt.receiptId}`)).data.refunds.length).toBe(0);
  });

  it('A1 요청 번호는 반품 기록에 남고 2-PC 동기화 트리거 열 목록에 들어간다', async () => {
    const rows = opened.sqlite.prepare("select request_id from refund_records where request_id = 'rfd-test-cash-0001'").all();
    expect(rows.length).toBe(1);
    const side = openLiteDb(':memory:');
    try {
      installSyncTriggers(side.sqlite, 'MAIN');
      const trig = side.sqlite.prepare("select sql from sqlite_master where type = 'trigger' and name = 'sync_t_refund_records_u'").get() as { sql: string };
      expect(trig.sql).toContain('request_id');
    } finally {
      side.close();
    }
  });

  // ------------------------------------------------------------------ D2

  it('D2 승인·사유 없이 0원 주문을 결제하면 거절한다', async () => {
    const ticketId = await complimentaryOrder();
    const r = await call<{ code: string }>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [] });
    expect(r.status).toBe(400);
    expect(r.data.code).toBe('FREE_SALE_APPROVAL_REQUIRED');
  });

  it('D2 할인 권한이 있는 점주도 승인 건 없이는 무료 영수증을 만들 수 없다', async () => {
    const ticketId = await complimentaryOrder();
    const r = await call<{ code: string }>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '서비스', approvalId: 'APR-NONE' } });
    expect(r.status).toBe(403);
  });

  it('D2 사유는 1~100자다', async () => {
    const ticketId = await complimentaryOrder();
    const id = await freeApproval(await grossOf(ticketId));
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '  ', approvalId: id } })).status).toBe(400);
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: 'x'.repeat(101), approvalId: id } })).status).toBe(400);
  });

  it('D2 승인 + 사유가 있으면 결제 행 없이 무료 영수증으로 끝나고, 사유·승인자·감사 기록이 남는다 (승인 건은 한 번만)', async () => {
    const ticketId = await complimentaryOrder();
    const id = await freeApproval(await grossOf(ticketId));
    const r = await call<Detail>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '개업 기념 서비스', approvalId: id } });
    expect(r.status).toBe(200);
    expect(r.data.receipt.totalAmount).toBe(0);
    expect(r.data.payments).toEqual([]);
    expect(r.data.receipt.freeSaleReason).toBe('개업 기념 서비스');
    expect(r.data.receipt.freeSaleApprovedBy).toBeTruthy();
    const audit = opened.sqlite.prepare("select count(*) as n from audit_logs where action_code = 'FREE_SALE' and target_id = ?").get(r.data.receipt.receiptId) as { n: number };
    expect(audit.n).toBe(1);
    // 같은 승인 건으로 다른 0원 주문을 닫을 수 없다
    const ticket2 = await complimentaryOrder();
    expect((await call('POST', '/api/checkout', { ticketId: ticket2, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '또', approvalId: id } })).status).toBe(403);
  });

  it('D2 받을 돈이 있는 주문에는 무료 영수증 정보를 붙일 수 없다', async () => {
    const ticketId = await order([{ productId: products[0]!.productId, qty: 1 }]);
    const id = await freeApproval(await grossOf(ticketId));
    const r = await call<{ code: string }>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '서비스', approvalId: id } });
    expect(r.status).toBe(400);
    expect(r.data.code).toBe('FREE_SALE_NOT_ZERO');
  });

  it('D2 할인으로 0원이 된 주문: FREE_SALE 승인 금액이 주문 금액보다 작으면 403, 영수증 없음, 승인 건은 남는다 (할인 권한 없는 사원)', async () => {
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '1002', pin: '222222' }, {});
    expect(login.status).toBe(200);
    const cashier = { authorization: `Bearer ${login.data.sessionToken}` };
    const ticketId = await order([{ productId: products[0]!.productId, qty: 2 }]);
    const gross = await grossOf(ticketId);
    expect(gross).toBeGreaterThan(1);
    const all = { type: 'PERCENT', value: 10_000 };
    // 금액 1 짜리 승인으로 큰 주문을 100% 할인해 무료로 만들려 한다
    const small = await freeApproval(1, cashier);
    const bad = await call<{ code: string }>(
      'POST',
      '/api/checkout',
      { ticketId, serviceType: 'DINE_IN', orderDiscount: all, tenders: [], freeSale: { reason: '할인 무료', approvalId: small } },
      cashier,
    );
    expect(bad.status).toBe(403);
    expect(bad.data.code).toBe('APPROVAL_AMOUNT_EXCEEDED');
    const still = await call<{ ticket: { status: string } }>('GET', `/api/orders/${ticketId}`);
    expect(still.data.ticket.status).not.toBe('PAID');
    expect((opened.sqlite.prepare('select count(*) as n from sale_receipts where ticket_id = ?').get(ticketId) as { n: number }).n).toBe(0);
    // 소비되지 않았으므로 금액 0 인 무료 주문(무상 증정만)에는 같은 승인 건을 쓸 수 있다
    const owned = await call<{ ticket: { ticketId: string } }>(
      'POST',
      '/api/orders/submit',
      { tableId: `T${String(++tableNo).padStart(2, '0')}`, lines: [{ productId: products[0]!.productId, qty: 1, isComplimentary: true }] },
    );
    expect(owned.status).toBe(200);
    const reuse = await call(
      'POST',
      '/api/checkout',
      { ticketId: owned.data.ticket.ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '서비스', approvalId: small } },
      cashier,
    );
    expect(reuse.status).toBe(200);
    // 주문 금액만큼 받은 승인은 통과한다 (할인 승인을 따로 받지 않아도 된다)
    const enough = await freeApproval(gross, cashier);
    const ok = await call<Detail>(
      'POST',
      '/api/checkout',
      { ticketId, serviceType: 'DINE_IN', orderDiscount: all, tenders: [], freeSale: { reason: '할인 무료', approvalId: enough } },
      cashier,
    );
    expect(ok.status).toBe(200);
    expect(ok.data.receipt.totalAmount).toBe(0);
    expect(ok.data.payments).toEqual([]);
  });
});
