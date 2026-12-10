import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { backfillRefundTaxParts, initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

/**
 * A2 반품 세금 다시 계산 (2026-12-10 사용자 결정 "세금 몫만 다시 계산" · "반품한 달 (원본과 같게)"):
 * - 반품마다 세금 · 봉사료 · 과세 공급가 · 면세 몫을 판매 때 규칙(영수증 세금 스냅샷)으로 다시 계산해 반품 기록에 저장한다.
 * - 반품 금액(quotePartialRefund) · 🔒 카드 취소 후 재결제 · 포인트 몫은 그대로.
 * - 세무 리포트 · 매출 요약은 저장값을 쓰고, 반품 세금은 반품한 날의 달에 넣는다.
 */
type Auth = Record<string, string>;
interface Refund {
  refundId: string;
  amount: number;
  taxAmount: number | null;
  serviceCharge: number | null;
  taxableSupply: number | null;
  taxFreeAmount: number | null;
  roundingDelta: number | null;
}
interface Detail {
  receipt: {
    receiptId: string;
    saleDate: string;
    totalAmount: number;
    refundedAmount: number;
    taxAmount: number;
    serviceCharge: number;
    taxableSupply: number;
    taxFreeAmount: number;
    roundingDelta: number;
    taxSnapshotJson: string | null;
  };
  lines: { lineId: string; qty: number; productName: string; takeoutYn: boolean }[];
  refunds: Refund[];
}
interface TaxRow {
  yearMonth: string;
  taxableSupply: number;
  taxFreeAmount: number;
  serviceCharge: number;
  taxAmount: number;
  roundingDelta: number;
  totalAmount: number;
  refundedAmount: number;
  netAmount: number;
}

const sumRefunds = (rs: Refund[]) =>
  rs.reduce(
    (a, r) => ({
      taxAmount: a.taxAmount + (r.taxAmount ?? 0),
      serviceCharge: a.serviceCharge + (r.serviceCharge ?? 0),
      taxableSupply: a.taxableSupply + (r.taxableSupply ?? 0),
      taxFreeAmount: a.taxFreeAmount + (r.taxFreeAmount ?? 0),
      roundingDelta: a.roundingDelta + (r.roundingDelta ?? 0),
    }),
    { taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 0, roundingDelta: 0 },
  );
const partsOf = (r: Detail['receipt']) => ({
  taxAmount: r.taxAmount,
  serviceCharge: r.serviceCharge,
  taxableSupply: r.taxableSupply,
  taxFreeAmount: r.taxFreeAmount,
  roundingDelta: r.roundingDelta,
});

describe.each(['KR', 'ID'] as const)('반품 세금 다시 계산 — %s', (country) => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let owner: Auth;
  let products: { productId: string; price: number }[] = [];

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
  const sell = async (lines: { productId: string; qty: number; takeout?: boolean }[], serviceType: 'DINE_IN' | 'TAKEOUT' = 'DINE_IN', orderDiscount?: { type: 'PERCENT' | 'AMOUNT'; value: number }) => {
    tableNo += 1;
    const order = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', {
      tableId: `T${String(tableNo).padStart(2, '0')}`,
      lines,
    });
    expect(order.status).toBe(200);
    const ticketId = order.data.ticket.ticketId;
    const q = await call<{ bill: { total: number } }>('POST', `/api/orders/${ticketId}/quote`, { serviceType, ...(orderDiscount ? { orderDiscount } : {}) });
    expect(q.status).toBe(200);
    const paid = await call<Detail>('POST', '/api/checkout', { ticketId, serviceType, orderDiscount, tenders: [{ tenderKind: 'CASH', amount: q.data.bill.total }] });
    expect(paid.status).toBe(200);
    return paid.data;
  };
  const refund = async (d: Detail, qty?: Record<string, number>) => {
    const r = await call<Detail>('POST', `/api/receipts/${d.receipt.receiptId}/refund`, { reason: 'test', selectedQtyByLine: qty });
    expect(r.status).toBe(200);
    return r.data;
  };
  const setTaxCategory = (productId: string, cat: string) => opened.sqlite.prepare('update products set tax_category = ? where product_id = ?').run(cat, productId);

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, {
      storeName: 'Refund Tax Store',
      country,
      seedSampleCatalog: true,
      taxPresetId: country === 'ID' ? 'ID_PBJT10_SC5_EXCL' : 'KR_VAT10_INCL',
    });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    owner = { authorization: `Bearer ${login.data.sessionToken}` };
    products = (await call<{ products: typeof products }>('GET', '/api/store/bootstrap')).data.products.filter((p) => p.price > 0);
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('영수증에 판매 때 세금 스냅샷이 남는다', async () => {
    const d = await sell([{ productId: products[0]!.productId, qty: 1 }]);
    const snap = JSON.parse(d.receipt.taxSnapshotJson ?? 'null') as { presetId: string } | null;
    expect(snap?.presetId).toBe(country === 'ID' ? 'ID_PBJT10_SC5_EXCL' : 'KR_VAT10_INCL');
  });

  if (country === 'KR') {
    it('KR 복합과세: 면세 상품만 반품하면 부가세 몫은 0, 면세 몫만 돌려준다', async () => {
      setTaxCategory(products[1]!.productId, 'EXEMPT');
      try {
        const d = await sell([
          { productId: products[0]!.productId, qty: 1 },
          { productId: products[1]!.productId, qty: 1 },
        ]);
        const exemptLine = d.lines.find((l) => l.productName === d.lines[1]!.productName)!;
        const r = await refund(d, { [exemptLine.lineId]: 1 });
        const rec = r.refunds[0]!;
        expect(rec.taxAmount).toBe(0);
        expect(rec.taxableSupply).toBe(0);
        expect(rec.taxFreeAmount).toBe(rec.amount);
        // 나머지 전액 → 칸별 합 = 원 판매
        const all = await refund(r);
        expect(sumRefunds(all.refunds)).toEqual(partsOf(all.receipt));
      } finally {
        setTaxCategory(products[1]!.productId, 'TAXABLE');
      }
    });
  } else {
    it('ID 테이블 주문 안의 포장 품목을 반품하면 봉사료 몫은 0', async () => {
      const d = await sell([
        { productId: products[0]!.productId, qty: 1 },
        { productId: products[1]!.productId, qty: 1, takeout: true },
      ]);
      expect(d.receipt.serviceCharge).toBeGreaterThan(0);
      const takeoutLine = d.lines.find((l) => l.takeoutYn)!;
      const r = await refund(d, { [takeoutLine.lineId]: 1 });
      expect(r.refunds[0]!.serviceCharge).toBe(0);
      expect(r.refunds[0]!.taxAmount).toBeGreaterThan(0);
      const all = await refund(r);
      expect(sumRefunds(all.refunds)).toEqual(partsOf(all.receipt));
    });
  }

  it('3번 나눠 반품(전체 할인 포함): 칸별 합 = 원 판매, 반품 금액 합 = 영수증 합계', async () => {
    const d = await sell(
      [
        { productId: products[0]!.productId, qty: 1 },
        { productId: products[1]!.productId, qty: 1 },
        { productId: products[2]!.productId, qty: 1 },
      ],
      'DINE_IN',
      { type: 'PERCENT', value: 1000 },
    );
    let cur = d;
    for (const l of d.lines) cur = await refund(cur, { [l.lineId]: 1 });
    expect(cur.receipt.refundedAmount).toBe(cur.receipt.totalAmount);
    expect(cur.refunds.reduce((a, r) => a + r.amount, 0)).toBe(cur.receipt.totalAmount);
    expect(sumRefunds(cur.refunds)).toEqual(partsOf(cur.receipt));
  });

  it('판매 뒤 세금 설정이 바뀌어도 반품은 판매 때 규칙으로 — 스냅샷이 이상하면 매장 프리셋으로 대신', async () => {
    const d = await sell([
      { productId: products[0]!.productId, qty: 1 },
      { productId: products[1]!.productId, qty: 1 },
    ]);
    const changed = country === 'ID' ? 'ID_PBJT10_SC0_EXCL' : 'KR_EXEMPT';
    const before = (opened.sqlite.prepare('select tax_preset_id as id from store_settings').get() as { id: string }).id;
    opened.sqlite.prepare('update store_settings set tax_preset_id = ?').run(changed);
    try {
      const r = await refund(d, { [d.lines[0]!.lineId]: 1 });
      expect(r.refunds[0]!.taxAmount).toBeGreaterThan(0); // 판매 때 규칙(세금 있음)
      // 스냅샷을 망가뜨리면 지금 매장 프리셋(KR 면세 / ID 봉사료 0%)으로 계산한다
      const d2 = await sell([
        { productId: products[0]!.productId, qty: 1 },
        { productId: products[1]!.productId, qty: 1 },
      ]);
      opened.sqlite.prepare("update sale_receipts set tax_snapshot_json = '{\"v\":1,\"broken\":true}' where receipt_id = ?").run(d2.receipt.receiptId);
      const r2 = await refund(d2, { [d2.lines[0]!.lineId]: 1 });
      if (country === 'KR') expect(r2.refunds[0]!.taxAmount).toBe(0);
      else expect(r2.refunds[0]!.serviceCharge).toBe(0);
    } finally {
      opened.sqlite.prepare('update store_settings set tax_preset_id = ?').run(before);
    }
  });

  it('스냅샷 없는 예전 영수증은 누적 비율 · 예전 반품 기록은 열을 채운다 (칸별 합 = 원 판매)', async () => {
    const d = await sell([
      { productId: products[0]!.productId, qty: 1 },
      { productId: products[1]!.productId, qty: 1 },
    ]);
    opened.sqlite.prepare('update sale_receipts set tax_snapshot_json = null where receipt_id = ?').run(d.receipt.receiptId);
    const r = await refund(d, { [d.lines[0]!.lineId]: 1 });
    const rec = r.refunds[0]!;
    expect(rec.taxAmount).toBe(Math.floor((d.receipt.taxAmount * rec.amount) / d.receipt.totalAmount));
    // 예전 반품 기록(열이 비어 있음)을 흉내 내 채우기를 돌린다
    opened.sqlite.prepare('update refund_records set tax_amount = null, service_charge = null, taxable_supply = null, tax_free_amount = null, rounding_delta = null where receipt_id = ?').run(d.receipt.receiptId);
    backfillRefundTaxParts(opened.sqlite);
    const filled = await call<Detail>('GET', `/api/receipts/${d.receipt.receiptId}`);
    expect(filled.data.refunds[0]!.taxAmount).toBe(rec.taxAmount);
    const all = await refund(filled.data);
    expect(sumRefunds(all.refunds)).toEqual(partsOf(all.receipt));
  });

  it('반품 세금은 반품한 날의 달에 넣는다 (11월 판매 · 12월 반품) — 매출 요약도 저장값', async () => {
    const d = await sell([
      { productId: products[0]!.productId, qty: 2 },
      { productId: products[1]!.productId, qty: 1 },
    ]);
    const saleDay = d.receipt.saleDate;
    const prevMonth = (() => {
      const y = Number(saleDay.slice(0, 4));
      const m = Number(saleDay.slice(4, 6));
      return m === 1 ? `${y - 1}1230` : `${y}${String(m - 1).padStart(2, '0')}28`;
    })();
    opened.sqlite.prepare('update sale_receipts set sale_date = ? where receipt_id = ?').run(prevMonth, d.receipt.receiptId);
    const r = await refund(d, { [d.lines[0]!.lineId]: 1 });
    const rec = r.refunds[0]!;
    const report = (from: string, to: string) => hub.domain.getSalesReport({ fromDate: from, toDate: to }) as unknown as { taxReport: TaxRow[]; summary: { taxNet: number; serviceChargeNet: number; refundTotal: number } };
    // 판매한 달: 반품 몫을 빼지 않는다
    const nov = report(prevMonth, prevMonth).taxReport.find((x) => x.yearMonth === prevMonth.slice(0, 6))!;
    expect(nov.taxAmount).toBe(d.receipt.taxAmount);
    expect(nov.refundedAmount).toBe(0);
    // 반품한 달: 반품 몫이 빠진다(다른 판매가 없으면 음수)
    const decRows = report(saleDay, saleDay);
    const dec = decRows.taxReport.find((x) => x.yearMonth === saleDay.slice(0, 6))!;
    const decSales = (opened.sqlite.prepare("select coalesce(sum(tax_amount),0) as t from sale_receipts where sale_date = ? and origin_receipt_id is null").get(saleDay) as { t: number }).t;
    const decRefundTax = (opened.sqlite.prepare('select coalesce(sum(tax_amount),0) as t from refund_records where sale_date = ?').get(saleDay) as { t: number }).t;
    expect(dec.taxAmount).toBe(decSales - decRefundTax);
    expect(dec.refundedAmount).toBe((opened.sqlite.prepare('select coalesce(sum(amount),0) as t from refund_records where sale_date = ?').get(saleDay) as { t: number }).t);
    expect(decRows.summary.taxNet).toBe(decSales - decRefundTax);
    expect(decRefundTax).toBeGreaterThanOrEqual(rec.taxAmount ?? 0);
  });
});
