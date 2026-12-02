import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

interface Line {
  lineId: string;
  productName: string;
  takeoutYn: boolean;
  paidReceiptId: string | null;
}
interface TicketView {
  ticket: { ticketId: string; status: string };
  lines: Line[];
  bill: { total: number; serviceCharge: number; netSubtotal: number };
  paidAmount: number;
  remainingAmount: number;
}
interface Quote {
  bill: { total: number; serviceCharge: number };
  lineIds: string[];
  isFinal: boolean;
  paidBefore: number;
}
interface ReceiptDetail {
  receipt: { receiptId: string; totalAmount: number; serviceCharge: number };
  lines: { lineId: string }[];
}

/**
 * 테이블 주문 안의 포장 품목 · 골라서 먼저 결제 (2026-11-30 사용자 결정)
 * - 포장 품목은 봉사료를 빼고(관리자 설정으로 포함 가능) 세금은 그대로
 * - 포장분만 먼저 결제해도 테이블 주문은 열린 채, 나갈 때 남은 금액 결제
 * - 영수증 합계의 합 = 한 번에 계산한 합계 = 마감 집계 (1루피아 무오차)
 */
describe('테이블 주문 포장 · 골라서 결제 (인도네시아 · 봉사료 · Rp100 단수)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let staff: Record<string, string> = {};
  let admin: Record<string, string> = {};
  let products: { productId: string; price: number }[] = [];

  const call = async <T = Record<string, unknown>>(method: string, p: string, body?: unknown, auth: Record<string, string> = staff) => {
    const res = await fetch(`${base}${p}`, {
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
  const ticketOf = async (ticketId: string) => (await call<TicketView>('GET', `/api/orders/${ticketId}`)).data;

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Split Store', country: 'ID', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    products = (await call<{ products: { productId: string; price: number; soldOutYn: boolean }[] }>('GET', '/api/store/bootstrap')).data.products.filter(
      (p) => !(p as { soldOutYn?: boolean }).soldOutYn && p.price > 0,
    );
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  let ticketId = '';
  let eatA: Line;
  let packB: Line;
  let eatC: Line;
  let fullTotal = 0;
  let firstReceipt = '';

  it('품목별 포장: 포장 품목은 봉사료에서 빠지고, 주방 화면에 "포장"으로 보이며 픽업 대상이 아니다', async () => {
    const [a, b, c] = products;
    const order = await call<TicketView>('POST', '/api/orders/submit', {
      tableId: 'T05',
      lines: [
        { productId: a!.productId, qty: 1 },
        { productId: b!.productId, qty: 2, takeout: true },
        { productId: c!.productId, qty: 1 },
      ],
    });
    expect(order.status).toBe(200);
    ticketId = order.data.ticket.ticketId;
    const view = await ticketOf(ticketId);
    [eatA, packB, eatC] = view.lines as [Line, Line, Line];
    expect(packB.takeoutYn).toBe(true);
    expect(eatA.takeoutYn).toBe(false);
    // 봉사료(5%)는 매장 식사 품목 금액에만
    const dineNet = a!.price + c!.price;
    expect(view.bill.serviceCharge).toBe(Math.floor((dineNet * 500) / 10_000));
    expect(view.paidAmount).toBe(0);
    expect(view.remainingAmount).toBe(view.bill.total);

    const board = (await call<{ cards: { ticketId: string; isPickupTarget: boolean; items: { lineId: string; takeout?: boolean }[] }[] }>('GET', '/api/kds/bootstrap')).data.cards;
    const cards = board.filter((cd) => cd.ticketId === ticketId);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((cd) => !cd.isPickupTarget)).toBe(true);
    expect(cards.flatMap((cd) => cd.items).find((it) => it.lineId === packB.lineId)?.takeout).toBe(true);
  });

  it('계산대에서 포장 표시를 바꾸면 봉사료가 다시 계산되고, 관리자 설정을 켜면 포장에도 봉사료가 붙는다', async () => {
    const before = await ticketOf(ticketId);
    expect((await call('POST', `/api/orders/${ticketId}/lines/${eatC.lineId}/takeout`, { takeout: true })).status).toBe(200);
    const toggled = await ticketOf(ticketId);
    expect(toggled.bill.serviceCharge).toBeLessThan(before.bill.serviceCharge);
    expect((await call('POST', `/api/orders/${ticketId}/lines/${eatC.lineId}/takeout`, { takeout: false })).status).toBe(200);
    expect((await ticketOf(ticketId)).bill.serviceCharge).toBe(before.bill.serviceCharge);

    expect((await call('PATCH', '/api/store/settings', { takeoutServiceCharge: true }, admin)).status).toBe(200);
    const withSc = await ticketOf(ticketId);
    expect(withSc.bill.serviceCharge).toBeGreaterThan(before.bill.serviceCharge);
    expect((await call('PATCH', '/api/store/settings', { takeoutServiceCharge: false }, admin)).status).toBe(200);
    fullTotal = (await ticketOf(ticketId)).bill.total;
    expect(fullTotal).toBe(before.bill.total);
  });

  it('포장분만 먼저 결제: 그 품목만 영수증 1장, 주문은 테이블에 열린 채 · 결제됨 · 남은 금액', async () => {
    const q = (await call<Quote>('POST', `/api/orders/${ticketId}/quote`, { lineIds: [packB.lineId] })).data;
    expect(q.isFinal).toBe(false);
    expect(q.bill.serviceCharge).toBe(0);
    expect(q.bill.total % 100).toBe(0);
    // 금액이 다르면 받지 않는다
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', lineIds: [packB.lineId], tenders: [{ tenderKind: 'CASH', amount: q.bill.total + 100 }] })).status).toBe(400);
    const paid = await call<ReceiptDetail>('POST', '/api/checkout', {
      ticketId,
      serviceType: 'DINE_IN',
      lineIds: [packB.lineId],
      tenders: [{ tenderKind: 'CASH', amount: q.bill.total, cashReceived: q.bill.total }],
    });
    expect(paid.status).toBe(200);
    firstReceipt = paid.data.receipt.receiptId;
    expect(paid.data.lines.map((l) => l.lineId)).toEqual([packB.lineId]);

    const view = await ticketOf(ticketId);
    expect(view.ticket.status).toBe('OPEN');
    expect(view.lines.find((l) => l.lineId === packB.lineId)?.paidReceiptId).toBe(firstReceipt);
    expect(view.bill.total).toBe(fullTotal);
    expect(view.paidAmount).toBe(q.bill.total);
    expect(view.remainingAmount).toBe(fullTotal - q.bill.total);

    // 결제한 품목은 취소 · 포장 변경 불가, 주문 통째 삭제 · 같은 품목 다시 결제도 불가
    expect((await call('POST', `/api/orders/${ticketId}/lines/${packB.lineId}/void`, {})).status).toBe(409);
    expect((await call('POST', `/api/orders/${ticketId}/lines/${packB.lineId}/takeout`, { takeout: false })).status).toBe(409);
    expect((await call('DELETE', `/api/orders/${ticketId}`)).status).toBe(409);
    expect((await call('POST', `/api/orders/${ticketId}/quote`, { lineIds: [packB.lineId] })).status).toBeGreaterThanOrEqual(400);
  });

  it('나갈 때 남은 금액 결제: 영수증 합계의 합 = 한 번에 계산한 합계 = 마감 집계, 영수증마다 자기 품목만', async () => {
    const q = (await call<Quote>('POST', `/api/orders/${ticketId}/quote`, {})).data;
    expect(q.isFinal).toBe(true);
    expect(q.paidBefore).toBeGreaterThan(0);
    expect(q.bill.total).toBe((await ticketOf(ticketId)).remainingAmount);
    const paid = await call<ReceiptDetail>('POST', '/api/checkout', {
      ticketId,
      serviceType: 'DINE_IN',
      tenders: [{ tenderKind: 'CARD', amount: q.bill.total, approvalNo: '777001' }],
    });
    expect(paid.status).toBe(200);
    expect(paid.data.lines.map((l) => l.lineId).sort()).toEqual([eatA.lineId, eatC.lineId].sort());
    expect((await ticketOf(ticketId)).ticket.status).toBe('PAID');

    const first = (await call<ReceiptDetail>('GET', `/api/receipts/${firstReceipt}`)).data;
    expect(first.lines.map((l) => l.lineId)).toEqual([packB.lineId]);
    expect(first.receipt.totalAmount + paid.data.receipt.totalAmount).toBe(fullTotal);
    const closeSum = (await call<{ grossSales: number; receiptCount: number }>('GET', '/api/day/close-summary')).data;
    expect(closeSum.grossSales).toBe(fullTotal);
    expect(closeSum.receiptCount).toBe(2);
    // 영수증 출력에 "나눠 결제" · "(포장)" 표시
    const printed = (await call<{ previewText: string }>('POST', `/api/receipts/${firstReceipt}/print`, {})).data.previewText;
    expect(printed).toContain('[Bayar terpisah]');
    expect(printed).toContain('(bungkus)');
  });

  it('먼저 결제한 영수증은 따로 반품할 수 있다', async () => {
    const r = await call<{ receipt: { status: string } }>('POST', `/api/receipts/${firstReceipt}/refund`, {});
    expect(r.status).toBe(200);
    const closeSum = (await call<{ grossSales: number; refundTotal: number; netSales: number }>('GET', '/api/day/close-summary')).data;
    expect(closeSum.netSales).toBe(closeSum.grossSales - closeSum.refundTotal);
  });
});
