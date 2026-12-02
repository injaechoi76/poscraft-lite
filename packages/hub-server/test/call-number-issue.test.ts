import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// 손님 호출번호는 테이블 없이 바로 결제한 주문(포장 · 카운터 주문)에만 붙는다 — 원본 POS 와 같음 (2026-12-02 사용자 결정).
// 테이블 주문에 번호를 붙이면 주방 화면이 픽업 주문으로 보고 손님 픽업 보드에 띄운다.
describe('호출번호를 붙이는 주문', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let staff: Record<string, string> = {};
  let admin: Record<string, string> = {};
  let product = { productId: '', price: 0 };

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
  type Paid = { receipt: { callNo: number | null; receiptId: string } };
  const cash = () => [{ tenderKind: 'CASH', amount: product.price, cashReceived: product.price }];

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Call No Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    const boot = await call<{ products: { productId: string; price: number; soldOutYn: boolean; maxQtyPerOrder: number | null }[] }>('GET', '/api/store/bootstrap');
    const p = boot.data.products.find((x) => !x.soldOutYn && x.price > 0 && !x.maxQtyPerOrder)!;
    product = { productId: p.productId, price: p.price };
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('후불 매장: 테이블 없는 포장 주문은 두 자리 번호부터, 테이블 주문은 번호가 없다', async () => {
    const takeout = await call<Paid>('POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: product.productId, qty: 1 }], tenders: cash() });
    expect(takeout.status).toBe(200);
    const first = takeout.data.receipt.callNo!;
    expect(first).toBeGreaterThanOrEqual(10);
    expect(first).toBeLessThanOrEqual(99);

    const order = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', { tableId: 'T01', lines: [{ productId: product.productId, qty: 1 }] });
    expect(order.status).toBe(200);
    const table = await call<Paid>('POST', '/api/checkout', { ticketId: order.data.ticket.ticketId, tableId: 'T01', serviceType: 'DINE_IN', tenders: cash() });
    expect(table.status).toBe(200);
    expect(table.data.receipt.callNo).toBeNull();

    // 바로 이어진 다음 포장 주문은 1~3 커진다
    const next = await call<Paid>('POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: product.productId, qty: 1 }], tenders: cash() });
    expect(next.data.receipt.callNo! - first).toBeGreaterThanOrEqual(1);
    expect(next.data.receipt.callNo! - first).toBeLessThanOrEqual(3);
  });

  it('선불 매장: 카운터 주문은 번호가 붙고, 테이블을 골라 바로 결제한 주문은 번호가 없다', async () => {
    expect((await call('PATCH', '/api/store/settings', { operationMode: 'PREPAID' }, admin)).status).toBe(200);
    const counter = await call<Paid>('POST', '/api/checkout', { tableId: null, serviceType: 'DINE_IN', draftLines: [{ productId: product.productId, qty: 1 }], tenders: cash() });
    expect(counter.status).toBe(200);
    expect(counter.data.receipt.callNo).not.toBeNull();
    const atTable = await call<Paid>('POST', '/api/checkout', { tableId: 'T02', serviceType: 'DINE_IN', draftLines: [{ productId: product.productId, qty: 1 }], tenders: cash() });
    expect(atTable.status).toBe(200);
    expect(atTable.data.receipt.callNo).toBeNull();
  });
});
