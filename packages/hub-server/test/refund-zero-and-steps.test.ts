import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { refundSteps } from '../../../apps/pos/src/renderer/refund-steps.js';

/**
 * 묶음 2 후속 (2026-12-10):
 * - 0원(무료) 영수증은 반품할 것이 없다 — 허브는 권한과 상관없이 맞는 문구 · 코드로 거절하고(승인 요청도 필요 없음), 반품 기록 · 줄 수량은 그대로.
 * - A3 반품 단계 창이 보이는 값(계산대 refundSteps)과 허브가 실제로 저장한 값이 같다.
 */
type Auth = Record<string, string>;
interface Pay {
  paymentId: string;
  tenderKind: string;
  amount: number;
  approvalNo: string | null;
  cashReceiptNo: string | null;
  canceledRefundId?: string | null;
}
interface Detail {
  receipt: { receiptId: string; totalAmount: number; refundedAmount: number; usedPoints: number };
  lines: { lineId: string; qty: number; refundedQty: number; lineNetAmount: number }[];
  payments: Pay[];
  refunds: { refundId: string; amount: number; cashRefundAmount: number; cardCancelAmount: number | null; cardReapprovalAmount: number }[];
  reapprovalPayments: Pay[];
}

describe.each(['KR', 'ID'] as const)('0원 영수증 반품 · 반품 단계 대조 — %s', (country) => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let owner: Auth;
  let cashier: Auth;
  let products: { productId: string; price: number }[] = [];
  const unit = country === 'ID' ? 100 : 1;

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

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Zero Store', country, seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    const login = async (empNo: string, pin: string) => {
      const r = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo, pin }, {});
      expect(r.status).toBe(200);
      return { authorization: `Bearer ${r.data.sessionToken}` };
    };
    owner = await login('0001', '000000');
    cashier = await login('1002', '222222');
    products = (await call<{ products: typeof products }>('GET', '/api/store/bootstrap')).data.products.filter((p) => p.price > 0);
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('무료(0원) 영수증 반품은 권한과 상관없이 REFUND_NOTHING_LEFT 로 거절하고 아무것도 바꾸지 않는다', async () => {
    const ticketId = await order([{ productId: products[0]!.productId, qty: 1, isComplimentary: true }]);
    const req = await call<{ approvalId: string }>('POST', '/api/approvals/request', { kind: 'FREE_SALE', title: '무료', amount: 0 });
    expect((await call('POST', `/api/approvals/${req.data.approvalId}/decide`, { decision: 'APPROVED', approver: { empNo: '0001', pin: '000000' } }, {})).status).toBe(200);
    const free = await call<Detail>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [], freeSale: { reason: '서비스', approvalId: req.data.approvalId } });
    expect(free.status).toBe(200);
    const id = free.data.receipt.receiptId;
    const lineId = free.data.lines[0]!.lineId;
    for (const auth of [owner, cashier]) {
      const r = await call<{ code: string }>('POST', `/api/receipts/${id}/refund`, { reason: 'x', selectedQtyByLine: { [lineId]: 1 } }, auth);
      expect(r.status).toBe(409);
      expect(r.data.code).toBe('REFUND_NOTHING_LEFT');
    }
    const after = await call<Detail>('GET', `/api/receipts/${id}`);
    expect(after.data.refunds).toEqual([]);
    expect(after.data.lines[0]!.refundedQty).toBe(0);
  });

  it('A3 반품 단계 창의 값 = 허브가 저장한 값 (현금 · 카드 · 직접 돌려주기)', async () => {
    const ticketId = await order([
      { productId: products[0]!.productId, qty: 2 },
      { productId: products[1]!.productId, qty: 1 },
    ]);
    const total = (await call<{ bill: { total: number } }>('POST', `/api/orders/${ticketId}/quote`, {})).data.bill.total;
    const cash = Math.floor(total / 3 / unit) * unit;
    const other = country === 'ID' ? { tenderKind: 'QR', providerCode: 'QRIS_MANUAL', acquirerCode: 'QRIS_MANUAL', approvalNo: 'AB12CD' } : { tenderKind: 'EASYPAY', providerCode: 'KAKAOPAY', acquirerCode: 'KAKAOPAY', approvalNo: '77001234' };
    const card = Math.floor(total / 3 / unit) * unit;
    const paid = await call<Detail>('POST', '/api/checkout', {
      ticketId,
      serviceType: 'DINE_IN',
      tenders: [
        { tenderKind: 'CASH', amount: cash },
        { ...other, amount: total - cash - card },
        { tenderKind: 'CARD', amount: card, approvalNo: '30001234', acquirerCode: country === 'ID' ? 'BCA' : 'SHINHAN', providerCode: country === 'ID' ? 'BCA' : 'KR_MANUAL' },
      ],
    });
    expect(paid.status).toBe(200);
    let d = paid.data;
    // 두 번 나눠 반품: 부분(첫 줄 1개) → 나머지 전액
    for (const qty of [{ [d.lines[0]!.lineId]: 1 }, undefined]) {
      const before = d;
      const remaining = before.receipt.totalAmount - before.receipt.refundedAmount;
      const r = await call<Detail>('POST', `/api/receipts/${d.receipt.receiptId}/refund`, { reason: 'x', selectedQtyByLine: qty, reapprovals: [{ approvalNo: '30009999' }] });
      expect(r.status).toBe(200);
      d = r.data;
      const rec = d.refunds[0]!;
      if (!qty) expect(rec.amount).toBe(remaining);
      // 계산대 반품 단계 창이 같은 반품액 · 같은 영수증 상태로 보여 주는 값
      const steps = refundSteps({
        country,
        refundAmount: rec.amount,
        receipt: before.receipt,
        roundingUnit: unit,
        payments: before.payments,
        reapprovalPayments: before.reapprovalPayments ?? [],
        priorRefunds: before.refunds,
      });
      expect(rec.cashRefundAmount).toBe(steps.cashRefund);
      expect(rec.cardCancelAmount ?? 0).toBe(steps.cardCancels.reduce((a, c) => a + c.amount, 0));
      expect(rec.cardReapprovalAmount).toBe(steps.reapprovals.reduce((a, x) => a + x.amount, 0));
      expect(steps.returnedPoints + steps.cashRefund + steps.cardCancels.reduce((a, c) => a + c.absorbed, 0) + steps.direct).toBe(rec.amount);
    }
  });
});
