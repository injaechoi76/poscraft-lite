import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, StoreDomainService, type OpenedLiteDb } from '@poscraft-lite/db';
import { planRefundTenders, refundPointShare } from '@poscraft-lite/core';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

/**
 * 🔒 카드가 들어간 영수증의 반품 (2026-12-06 사용자 결정 "결제한 카드 취소 후, 해당 상품 제외한 금액만큼 다시 결제 — 변함이 없어야"):
 * 반품 몫이 걸린 카드는 통째로 취소하고 (카드 금액 − 걸린 몫)을 카드 차액 영수증으로 다시 결제한다.
 * 카드가 여러 장이면 마지막 카드부터, 카드로 모자라면 현금. 카드만 낸 영수증도 같다.
 */
type Auth = Record<string, string>;
interface Pay {
  paymentId: string;
  receiptId: string;
  tenderKind: string;
  amount: number;
  approvalNo: string | null;
  canceledRefundId?: string | null;
}
interface Detail {
  receipt: { receiptId: string; receiptNo: number; totalAmount: number; refundedAmount: number; status: string; originReceiptId?: string | null };
  lines: { lineId: string; qty: number; refundedQty: number; lineNetAmount: number }[];
  payments: Pay[];
  refunds: { refundId: string; amount: number; cashRefundAmount: number; cardCancelAmount: number | null; cardReapprovalAmount: number; reapprovalReceiptId: string | null }[];
  reapprovalReceipts: { receiptId: string; receiptNo: number; totalAmount: number }[];
  reapprovalPayments: Pay[];
  originReceiptNo: number | null;
}
interface Close {
  saleDate: string;
  receiptCount: number;
  grossSales: number;
  refundTotal: number;
  cashRefundTotal: number;
  cardCancelTotal: number;
  cardReapprovalTotal: number;
  cashSalesTotal: number;
  expectedDrawerCash: number;
  netSales: number;
  byTender: { tenderKind: string; amount: number }[];
}

describe('core planRefundTenders', () => {
  it('마지막 카드부터 통째로 취소하고 차액을 다시 결제, 카드로 모자라면 현금', () => {
    const cards = [
      { paymentId: 'A', amount: 10_000 },
      { paymentId: 'B', amount: 8_000 },
    ];
    expect(planRefundTenders({ refundAmount: 3_000, returnedPoints: 0, cashAvailable: 5_000, cards })).toEqual({
      cardCancels: [{ paymentId: 'B', amount: 8_000, absorbed: 3_000 }],
      reapprovals: [{ fromPaymentId: 'B', amount: 5_000 }],
      cardCancelTotal: 8_000,
      reapprovalTotal: 5_000,
      cashRefund: 0,
    });
    const big = planRefundTenders({ refundAmount: 12_000, returnedPoints: 0, cashAvailable: 5_000, cards });
    expect(big.cardCancels.map((c) => [c.paymentId, c.absorbed])).toEqual([
      ['B', 8_000],
      ['A', 4_000],
    ]);
    expect(big.reapprovals).toEqual([{ fromPaymentId: 'A', amount: 6_000 }]);
    expect(big.cashRefund).toBe(0);
    const all = planRefundTenders({ refundAmount: 21_000, returnedPoints: 1_000, cashAvailable: 5_000, cards });
    expect(all.reapprovals).toEqual([]);
    expect(all.cardCancelTotal).toBe(18_000);
    expect(all.cashRefund).toBe(2_000);
    // 카드가 없으면 예전처럼 현금 먼저
    expect(planRefundTenders({ refundAmount: 3_000, returnedPoints: 0, cashAvailable: 5_000, cards: [] }).cashRefund).toBe(3_000);
  });
});

describe('core refundPointShare (2026-12-06 사용자 결정 "돈은 반올림")', () => {
  it('돈 몫을 단수 단위로 반올림하고 차이는 포인트로 — 전액이면 쓴 포인트 전부', () => {
    // 포인트 37,000 + 현금 254,500 영수증에서 46,200 반품: 예전에는 포인트 5,864 · 현금 40,336
    const p = refundPointShare({ usedPoints: 37_000, refundedTotal: 46_200, receiptTotal: 291_500, roundingUnit: 100 });
    expect(p).toBe(5_900);
    expect(46_200 - p).toBe(40_300);
    // 반올림이 위로 가는 경우: 돈 몫 40,350 → 40,400, 포인트는 그만큼 줄어든다
    expect(refundPointShare({ usedPoints: 1_000, refundedTotal: 41_000, receiptTotal: 63_100, roundingUnit: 100 })).toBe(600);
    expect(refundPointShare({ usedPoints: 37_000, refundedTotal: 291_500, receiptTotal: 291_500, roundingUnit: 100 })).toBe(37_000);
    expect(refundPointShare({ usedPoints: 0, refundedTotal: 46_200, receiptTotal: 291_500, roundingUnit: 100 })).toBe(0);
    // 단위 1(한국)은 예전처럼 비율대로 내림
    expect(refundPointShare({ usedPoints: 2_000, refundedTotal: 7_000, receiptTotal: 30_000, roundingUnit: 1 })).toBe(466);
    // 포인트 몫은 쓴 포인트를 넘지 않고, 누계는 줄어들지 않는다
    let prev = 0;
    for (let r = 0; r <= 63_100; r += 100) {
      const cur = refundPointShare({ usedPoints: 150, refundedTotal: r, receiptTotal: 63_100, roundingUnit: 100 });
      expect(cur).toBeGreaterThanOrEqual(prev);
      expect(cur).toBeLessThanOrEqual(150);
      prev = cur;
    }
  });
});

describe.each(['KR', 'ID'] as const)('카드 취소 후 재결제 반품 — %s', (country) => {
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
  const quote = async (productIds: string[]) => {
    tableNo += 1;
    const order = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', {
      tableId: `T${String(tableNo).padStart(2, '0')}`,
      lines: productIds.map((productId) => ({ productId, qty: 1 })),
    });
    expect(order.status).toBe(200);
    const q = await call<{ bill: { total: number } }>('POST', `/api/orders/${order.data.ticket.ticketId}/quote`, {});
    expect(q.status).toBe(200);
    return { ticketId: order.data.ticket.ticketId, total: q.data.bill.total };
  };
  /** 상품 셋을 주문해 tenders 비율대로 결제 (마지막 수단이 나머지) */
  const pay = async (kinds: string[], productIds: string[]) => {
    const { ticketId, total } = await quote(productIds);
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
  const refund = (receiptId: string, qty: Record<string, number> | undefined, reapprovals?: { approvalNo: string }[]) =>
    call<Detail>('POST', `/api/receipts/${receiptId}/refund`, { reason: 'test', selectedQtyByLine: qty, reapprovals });

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Card Store', country, seedSampleCatalog: true, memberEnabled: true });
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

  it('현금 + 카드: 상품 하나를 반품하면 카드를 통째로 취소하고 차액을 다시 결제한다 (현금은 그대로)', async () => {
    const d = await pay(['CASH', 'CARD'], [products[0]!.productId, products[1]!.productId, products[2]!.productId]);
    const cash = d.payments.find((p) => p.tenderKind === 'CASH')!;
    const card = d.payments.find((p) => p.tenderKind === 'CARD')!;
    const line = d.lines[0]!;

    const r1 = await refund(d.receipt.receiptId, { [line.lineId]: 1 }, [{ approvalNo: approval(77) }]);
    expect(r1.status).toBe(200);
    const rec = r1.data.refunds[0]!;
    const x = rec.amount;
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThanOrEqual(card.amount);
    expect(rec.cashRefundAmount).toBe(0);
    expect(rec.cardCancelAmount).toBe(card.amount);
    expect(rec.cardReapprovalAmount).toBe(card.amount - x);
    expect(r1.data.payments.find((p) => p.paymentId === card.paymentId)!.canceledRefundId).toBe(rec.refundId);
    expect(r1.data.payments.find((p) => p.paymentId === cash.paymentId)!.canceledRefundId ?? null).toBeNull();

    // 카드 차액 영수증: 상품 없이 카드 하나, 새 승인번호
    const ra = await call<Detail>('GET', `/api/receipts/${rec.reapprovalReceiptId}`);
    expect(ra.data.receipt.originReceiptId).toBe(d.receipt.receiptId);
    expect(ra.data.receipt.totalAmount).toBe(card.amount - x);
    expect(ra.data.lines).toEqual([]);
    expect(ra.data.payments.map((p) => [p.tenderKind, p.amount, p.approvalNo])).toEqual([['CARD', card.amount - x, approval(77)]]);
    expect(ra.data.originReceiptNo).toBe(d.receipt.receiptNo);
    // 차액 영수증은 따로 반품하지 않는다
    expect((await refund(ra.data.receipt.receiptId, undefined)).status).toBe(409);

    // 두 번째 부분 반품: 이번에는 차액 영수증의 카드가 걸린다
    const line2 = d.lines[1]!;
    const r2 = await refund(d.receipt.receiptId, { [line2.lineId]: 1 }, [{ approvalNo: approval(78) }]);
    expect(r2.status).toBe(200);
    const rec2 = r2.data.refunds[0]!;
    expect(rec2.cardCancelAmount).toBe(card.amount - x);
    const firstRa = await call<Detail>('GET', `/api/receipts/${rec.reapprovalReceiptId}`);
    expect(firstRa.data.payments[0]!.canceledRefundId).toBe(rec2.refundId);
    expect(firstRa.data.receipt.status).toBe('REFUNDED');

    // 나머지 전부: 남은 카드를 취소하고 다시 결제하지 않는다. 카드 순액 0, 현금은 받은 그대로 돌려준다
    const r3 = await refund(d.receipt.receiptId, undefined);
    expect(r3.status).toBe(200);
    expect(r3.data.receipt.status).toBe('REFUNDED');
    const recs = r3.data.refunds;
    expect(recs[0]!.cardReapprovalAmount).toBe(0);
    expect(recs.reduce((a, r) => a + r.cashRefundAmount, 0)).toBe(cash.amount);
    const cardNet = card.amount - recs.reduce((a, r) => a + (r.cardCancelAmount ?? 0), 0) + recs.reduce((a, r) => a + r.cardReapprovalAmount, 0);
    expect(cardNet).toBe(0);
    expect(recs.reduce((a, r) => a + r.amount, 0)).toBe(d.receipt.totalAmount);
  });

  it('카드만 낸 영수증의 부분 반품도 카드를 통째로 취소하고 다시 결제한다', async () => {
    const d = await pay(['CARD'], [products[3]!.productId, products[4]!.productId]);
    const r = await refund(d.receipt.receiptId, { [d.lines[0]!.lineId]: 1 }, [{ approvalNo: approval(90) }]);
    expect(r.status).toBe(200);
    const rec = r.data.refunds[0]!;
    expect(rec.cardCancelAmount).toBe(d.receipt.totalAmount);
    expect(rec.cardReapprovalAmount).toBe(d.receipt.totalAmount - rec.amount);
    expect(rec.cashRefundAmount).toBe(0);
  });

  it('더치페이 카드 → 현금 → 카드: 마지막 카드부터, 건드리지 않은 카드는 그대로', async () => {
    const d = await pay(['CARD', 'CASH', 'CARD'], [products[0]!.productId, products[1]!.productId, products[2]!.productId, products[3]!.productId]);
    const [c1, , c3] = d.payments;
    const small = d.lines.reduce((m, l) => (l.lineNetAmount < m.lineNetAmount ? l : m), d.lines[0]!);
    const r = await refund(d.receipt.receiptId, { [small.lineId]: 1 }, [{ approvalNo: approval(91) }]);
    expect(r.status).toBe(200);
    const rec = r.data.refunds[0]!;
    const plan = planRefundTenders({
      refundAmount: rec.amount,
      returnedPoints: 0,
      cashAvailable: d.payments[1]!.amount,
      cards: [c1!, c3!].map((p) => ({ paymentId: p.paymentId, amount: p.amount })),
    });
    expect(plan.cardCancels[0]!.paymentId).toBe(c3!.paymentId);
    expect(rec.cardCancelAmount).toBe(plan.cardCancelTotal);
    expect(rec.cardReapprovalAmount).toBe(plan.reapprovalTotal);
    expect(rec.cashRefundAmount).toBe(plan.cashRefund);
    const after = r.data.payments;
    expect(after.find((p) => p.paymentId === c3!.paymentId)!.canceledRefundId).toBe(rec.refundId);
    if (rec.amount <= c3!.amount) expect(after.find((p) => p.paymentId === c1!.paymentId)!.canceledRefundId ?? null).toBeNull();
  });

  it('승인번호를 넣지 않으면 지어내지 않는다 (실매장 모드)', async () => {
    const d = await pay(['CARD'], [products[1]!.productId, products[2]!.productId]);
    const r = await refund(d.receipt.receiptId, { [d.lines[0]!.lineId]: 1 });
    expect(r.status).toBe(200);
    const ra = await call<Detail>('GET', `/api/receipts/${r.data.refunds[0]!.reapprovalReceiptId}`);
    expect(ra.data.payments[0]!.approvalNo).toBeNull();
  });

  it('이 기능 전에 카드 정보 없이 기록된 반품이 있는 영수증은 예전 규칙(현금 먼저)을 쓴다', async () => {
    const d = await pay(['CASH', 'CARD'], [products[0]!.productId, products[1]!.productId, products[2]!.productId]);
    const cash = d.payments.find((p) => p.tenderKind === 'CASH')!;
    const r1 = await refund(d.receipt.receiptId, { [d.lines[0]!.lineId]: 1 }, [{ approvalNo: approval(92) }]);
    expect(r1.status).toBe(200);
    // 예전 기록처럼 만든다: 카드 정보 지우기 · 취소 표시 · 차액 영수증 없애기
    const rec = r1.data.refunds[0]!;
    opened.sqlite.prepare('update refund_records set card_cancel_amount = null, card_reapproval_amount = 0, reapproval_receipt_id = null where refund_id = ?').run(rec.refundId);
    opened.sqlite.prepare('update payments set canceled_refund_id = null where canceled_refund_id = ?').run(rec.refundId);
    opened.sqlite.prepare('delete from payments where receipt_id = ?').run(rec.reapprovalReceiptId);
    opened.sqlite.prepare('delete from sale_receipts where receipt_id = ?').run(rec.reapprovalReceiptId);
    const r2 = await refund(d.receipt.receiptId, { [d.lines[1]!.lineId]: 1 });
    expect(r2.status).toBe(200);
    const rec2 = r2.data.refunds[0]!;
    expect(rec2.cardCancelAmount).toBeNull();
    expect(rec2.reapprovalReceiptId).toBeNull();
    expect(rec2.cashRefundAmount).toBe(Math.min(cash.amount, rec2.amount));
  });

  it('포인트 + 현금 영수증의 부분 반품: 돌려줄 현금이 단수 단위에 맞는다 · 전액이면 쓴 포인트와 현금이 정확히 돌아간다', async () => {
    const unit = country === 'ID' ? 100 : 1;
    const m = await call<{ memberId: string }>('POST', '/api/members', { phone: '081234560001', name: 'Point', consentPrivacy: true, adjustPoints: 50_000 });
    expect(m.status).toBe(200);
    const { ticketId, total } = await quote([products[0]!.productId, products[1]!.productId, products[2]!.productId]);
    const usedPoints = 3_700;
    const cash = total - usedPoints;
    const paid = await call<Detail & { receipt: { usedPoints: number } }>('POST', '/api/checkout', {
      ticketId,
      serviceType: 'DINE_IN',
      memberId: m.data.memberId,
      tenders: [{ tenderKind: 'POINT', amount: usedPoints }, { tenderKind: 'CASH', amount: cash, cashReceived: cash }],
    });
    expect(paid.status).toBe(200);
    let refunded = 0;
    for (const line of paid.data.lines.slice(0, 2)) {
      const r = await refund(paid.data.receipt.receiptId, { [line.lineId]: 1 });
      expect(r.status).toBe(200);
      const rec = r.data.refunds[0]!;
      const points = refundPointShare({ usedPoints, refundedTotal: refunded + rec.amount, receiptTotal: total, roundingUnit: unit }) -
        refundPointShare({ usedPoints, refundedTotal: refunded, receiptTotal: total, roundingUnit: unit });
      expect(rec.cashRefundAmount).toBe(rec.amount - points);
      expect(rec.cashRefundAmount % unit).toBe(0);
      refunded += rec.amount;
    }
    const last = await refund(paid.data.receipt.receiptId, undefined);
    expect(last.status).toBe(200);
    expect(last.data.refunds.reduce((a, r) => a + r.cashRefundAmount, 0)).toBe(cash);
  });

  it('마감 · 매출 리포트: 차액 영수증은 매출이 아니고 카드 승인에만 들어간다 (1단위 대사)', async () => {
    const close = (await call<Close>('GET', '/api/day/close-summary')).data;
    const rows = opened.sqlite.prepare('select receipt_id, total_amount, origin_receipt_id from sale_receipts').all() as {
      receipt_id: string;
      total_amount: number;
      origin_receipt_id: string | null;
    }[];
    const sales = rows.filter((r) => !r.origin_receipt_id);
    const reappr = rows.filter((r) => r.origin_receipt_id);
    expect(reappr.length).toBeGreaterThan(0);
    expect(close.receiptCount).toBe(sales.length);
    expect(close.grossSales).toBe(sales.reduce((a, r) => a + r.total_amount, 0));
    expect(close.cardReapprovalTotal).toBe(reappr.reduce((a, r) => a + r.total_amount, 0));
    const sumTender = close.byTender.reduce((a, t) => a + t.amount, 0);
    expect(sumTender).toBe(close.grossSales + close.cardReapprovalTotal);
    const dbCardCancel = (opened.sqlite.prepare('select coalesce(sum(card_cancel_amount),0) v from refund_records').get() as { v: number }).v;
    expect(close.cardCancelTotal).toBe(dbCardCancel);
    expect(close.expectedDrawerCash).toBe(close.cashSalesTotal - close.cashRefundTotal);

    // 매출 리포트 결제수단 탭: 수단별 순액 합 = 순매출
    const rep = new StoreDomainService(opened).getSalesReport({ fromDate: close.saleDate, toDate: close.saleDate });
    expect(rep.summary.grossSales).toBe(close.grossSales);
    expect(rep.summary.netSales).toBe(close.netSales);
    expect(rep.byTender.reduce((a, t) => a + t.netAmount, 0)).toBe(close.netSales);
  });
});
