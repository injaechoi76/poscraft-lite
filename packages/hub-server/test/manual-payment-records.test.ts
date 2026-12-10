import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

/**
 * 원본 POS 결제 변경 적용 묶음 2 (2026-12-10 사용자 결정 — 🔒 수기 결제만, 번호를 지어내지 않는다):
 * - A4 한국 현금영수증 사후 기록: 결제 뒤 단말기에서 발급한 현금영수증의 구분 + 승인번호를 그 현금 결제 행에만 남긴다.
 * - A5 QRIS 수기 참조번호: 영문 · 숫자 12자까지 (원본 POS 와 같다).
 * - A6 한국 카드 수기 승인번호 필수 여부: KrVanConfig.requireApprovalNo (기본 필수) — 끄면 빈칸은 null 로 저장.
 */
type Auth = Record<string, string>;
interface Pay {
  paymentId: string;
  tenderKind: string;
  amount: number;
  approvalNo: string | null;
  cashReceiptNo: string | null;
  cashReceiptType: string | null;
}
interface Detail {
  receipt: { receiptId: string; totalAmount: number };
  payments: Pay[];
}

describe.each(['KR', 'ID'] as const)('수기 결제 기록 — %s', (country) => {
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
  const openOrder = async () => {
    tableNo += 1;
    const r = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', {
      tableId: `T${String(tableNo).padStart(2, '0')}`,
      lines: [{ productId: products[0]!.productId, qty: 1 }],
    });
    expect(r.status).toBe(200);
    const q = await call<{ bill: { total: number } }>('POST', `/api/orders/${r.data.ticket.ticketId}/quote`, {});
    return { ticketId: r.data.ticket.ticketId, total: q.data.bill.total };
  };
  const pay = async (tenders: (total: number) => Record<string, unknown>[]) => {
    const { ticketId, total } = await openOrder();
    return call<Detail & { code?: string }>('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: tenders(total) });
  };
  const setPayConfig = (cfg: Record<string, unknown>) =>
    opened.sqlite.prepare('update store_settings set payment_config_json = ?').run(JSON.stringify(cfg));

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Manual Pay Store', country, seedSampleCatalog: true });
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

  // ------------------------------------------------------------------ A4

  const cashReceiptPath = (d: Detail, p: Pay) => `/api/receipts/${d.receipt.receiptId}/payments/${p.paymentId}/cash-receipt`;

  if (country === 'KR') {
    it('A4 현금 결제에 나중에 현금영수증 구분 + 승인번호를 남긴다 (그 결제 행만, 감사 기록)', async () => {
      const paid = await pay((total) => [{ tenderKind: 'CASH', amount: total }]);
      expect(paid.status).toBe(200);
      const cash = paid.data.payments[0]!;
      expect(cash.cashReceiptNo).toBeNull();
      const r = await call<Detail>('POST', cashReceiptPath(paid.data, cash), { cashReceiptType: 'INCOME', cashReceiptNo: ' 123456789 ' });
      expect(r.status).toBe(200);
      const saved = r.data.payments.find((p) => p.paymentId === cash.paymentId)!;
      expect(saved.cashReceiptNo).toBe('123456789');
      expect(saved.cashReceiptType).toBe('INCOME');
      const audit = opened.sqlite.prepare("select count(*) as n from audit_logs where action_code = 'CASH_RECEIPT_RECORD' and target_id = ?").get(paid.data.receipt.receiptId) as { n: number };
      expect(audit.n).toBe(1);
      // 이미 번호가 있으면 다시 쓰지 않는다
      expect((await call('POST', cashReceiptPath(paid.data, cash), { cashReceiptType: 'EXPENSE', cashReceiptNo: '999' })).status).toBe(409);
    });

    it('A4 승인번호가 비면 거절한다 (실매장 모드 — 번호를 지어내지 않는다), 현금이 아닌 결제는 거절한다', async () => {
      const paid = await pay((total) => [
        { tenderKind: 'CASH', amount: total - Math.floor(total / 2) },
        { tenderKind: 'CARD', amount: Math.floor(total / 2), approvalNo: '30001234' },
      ]);
      expect(paid.status).toBe(200);
      const cash = paid.data.payments.find((p) => p.tenderKind === 'CASH')!;
      const card = paid.data.payments.find((p) => p.tenderKind === 'CARD')!;
      const empty = await call<{ code: string }>('POST', cashReceiptPath(paid.data, cash), { cashReceiptType: 'INCOME', cashReceiptNo: '  ' });
      expect(empty.status).toBe(400);
      expect(empty.data.code).toBe('CASH_RECEIPT_NO_REQUIRED');
      expect((await call('POST', cashReceiptPath(paid.data, card), { cashReceiptType: 'INCOME', cashReceiptNo: '123' })).status).toBe(400);
      // 다른 영수증의 결제 번호로는 고칠 수 없다
      const other = await pay((total) => [{ tenderKind: 'CASH', amount: total }]);
      expect((await call('POST', `/api/receipts/${other.data.receipt.receiptId}/payments/${cash.paymentId}/cash-receipt`, { cashReceiptType: 'INCOME', cashReceiptNo: '123' })).status).toBe(404);
    });

    it('A4 로그인 없는 기기는 현금영수증을 기록할 수 없다', async () => {
      const paid = await pay((total) => [{ tenderKind: 'CASH', amount: total }]);
      expect((await call('POST', cashReceiptPath(paid.data, paid.data.payments[0]!), { cashReceiptType: 'INCOME', cashReceiptNo: '123' }, {})).status).toBe(401);
    });

    it('A6 카드 승인번호 필수 설정 — 기본은 필수, 끄면 빈칸을 null 로 저장 (지어내지 않음)', async () => {
      const bare = await pay((total) => [{ tenderKind: 'CARD', amount: total, providerCode: 'KR_MANUAL', acquirerCode: 'SHINHAN' }]);
      expect(bare.status).toBe(400);
      setPayConfig({ krVan: { provider: 'KR_MANUAL', connectionType: 'MANUAL', requireApprovalNo: false } });
      try {
        const ok = await pay((total) => [{ tenderKind: 'CARD', amount: total, providerCode: 'KR_MANUAL', acquirerCode: 'SHINHAN', approvalNo: '  ' }]);
        expect(ok.status).toBe(200);
        expect(ok.data.payments[0]!.approvalNo).toBeNull();
      } finally {
        setPayConfig({});
      }
    });
  } else {
    it('A4 인도네시아 매장은 현금영수증을 기록하지 않는다', async () => {
      const paid = await pay((total) => [{ tenderKind: 'CASH', amount: total }]);
      expect((await call('POST', cashReceiptPath(paid.data, paid.data.payments[0]!), { cashReceiptType: 'INCOME', cashReceiptNo: '123' })).status).toBe(400);
    });

    // ------------------------------------------------------------------ A5

    it('A5 QRIS 수기 참조번호는 영문 · 숫자 12자까지', async () => {
      const qr = (approvalNo: string) => (total: number) => [{ tenderKind: 'QR', amount: total, providerCode: 'QRIS_MANUAL', acquirerCode: 'QRIS_MANUAL', approvalNo }];
      const long = await pay(qr('ABCDEF1234567'));
      expect(long.status).toBe(400);
      expect(long.data.code).toBe('QRIS_REF_INVALID');
      expect((await pay(qr('RRN-1234'))).status).toBe(400);
      const ok = await pay(qr('AB12CD34EF56'));
      expect(ok.status).toBe(200);
      expect(ok.data.payments[0]!.approvalNo).toBe('AB12CD34EF56');
      // 비우면(참조번호 선택 매장) 그대로 null
      const none = await pay(qr(''));
      expect(none.status).toBe(200);
      expect(none.data.payments[0]!.approvalNo).toBeNull();
    });
  }
});
