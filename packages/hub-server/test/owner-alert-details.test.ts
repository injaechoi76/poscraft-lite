import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

interface Product {
  productId: string;
  name: string;
  price: number;
  soldOutYn: boolean;
  maxQtyPerOrder: number | null;
}
interface ReceiptDetail {
  receipt: { receiptId: string; receiptNo: number; totalAmount: number };
}
interface OwnerAlert {
  code: string;
  changeKey: string;
  refunds?: {
    refundId: string;
    receiptNo: number;
    amount: number;
    reason: string;
    employeeName: string;
    refundedAt: string;
    items: { name: string; qty: number }[];
  }[];
  lateTickets?: {
    kdsTicketId: string;
    stationName: string;
    label: string | null;
    waitedMin: number;
    items: { name: string; qty: number }[];
  }[];
}

/**
 * 사장님앱 알림은 건수만이 아니라 세부 내용을 함께 보낸다 (2026-12-01 사용자 결정 "세부내용을 알 수 있으면 보여줘야").
 * 반품: 언제 · 얼마 · 왜 · 누가 · 어느 영수증 · 무엇을 / KDS 지연: 어느 스테이션 · 어느 주문 · 몇 분째 · 무엇을
 */
describe('사장님앱 알림 세부 내용', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let staff: Record<string, string> = {};
  let admin: Record<string, string> = {};
  let product: Product;
  let paid: ReceiptDetail;

  const post = async <T>(p: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${hub.port}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...staff },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json()) as T };
  };
  const alerts = async () => {
    const res = await hub.app.inject({ method: 'GET', url: '/api/owner/bootstrap', headers: admin });
    return (res.json() as { alerts: OwnerAlert[] }).alerts;
  };

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Alert Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    const login = await post<{ sessionToken: string }>('/api/auth/login', { empNo: '0001', pin: '000000' });
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    admin = await adminSessionHeaders(hub);
    expect((await post('/api/day/open', { openCash: 0 })).status).toBe(200);
    const boot = await hub.app.inject({ method: 'GET', url: '/api/store/bootstrap', headers: admin });
    product = (boot.json() as { products: Product[] }).products.find((x) => !x.soldOutYn && x.price > 0 && !x.maxQtyPerOrder)!;
    const res = await post<ReceiptDetail>('/api/checkout', {
      tableId: null,
      serviceType: 'TAKEOUT',
      draftLines: [{ productId: product.productId, qty: 2 }],
      tenders: [{ tenderKind: 'CASH', amount: product.price * 2, cashReceived: product.price * 2 }],
      requestId: 'alert-detail-0001',
    });
    expect(res.status).toBe(200);
    paid = res.data;
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('KDS 지연 알림에 지연된 표마다 스테이션 · 주문 표시 · 기다린 분 · 품목이 들어 있다', async () => {
    // 주방 표가 40분 전에 들어온 것으로 만든다 (지연 기준은 스테이션마다 15분 안팎)
    const fortyMinAgo = new Date(Date.now() - 40 * 60_000).toISOString();
    const changed = opened.sqlite.prepare('UPDATE kds_tickets SET created_at = ?').run(fortyMinAgo).changes;
    expect(changed).toBeGreaterThan(0);

    const late = (await alerts()).find((a) => a.code === 'KDS_DELAYED');
    expect(late?.lateTickets?.length).toBe(changed);
    const first = late!.lateTickets![0]!;
    expect(first.stationName.length).toBeGreaterThan(0);
    expect(first.waitedMin).toBeGreaterThanOrEqual(40);
    expect(first.items).toEqual([{ name: product.name, qty: 2 }]);
    // 포장 주문은 테이블이 없으므로 호출 번호 표시(또는 표시 없음)다 — 테이블 이름을 지어내지 않는다
    expect(first.label === null || typeof first.label === 'string').toBe(true);
  });

  it('반품 알림에 반품마다 시각 · 금액 · 사유 · 처리 직원 · 영수증 번호 · 품목이 들어 있다', async () => {
    const refund = await post('/api/receipts/' + paid.receipt.receiptId + '/refund', { reason: '음식이 식어서 나옴' });
    expect(refund.status).toBe(200);

    const alert = (await alerts()).find((a) => a.code === 'REFUND_OCCURRED');
    expect(alert?.refunds?.length).toBe(1);
    const r = alert!.refunds![0]!;
    expect(r.receiptNo).toBe(paid.receipt.receiptNo);
    expect(r.amount).toBe(paid.receipt.totalAmount);
    expect(r.reason).toBe('음식이 식어서 나옴');
    expect(r.employeeName.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(r.refundedAt))).toBe(false);
    expect(r.items).toEqual([{ name: product.name, qty: 2 }]);
    // 배지가 "새 알림"을 알아보는 표시 — 반품 번호가 들어 있어 반품이 늘면 달라진다
    expect(alert!.changeKey).toContain(r.refundId);
  });
});
