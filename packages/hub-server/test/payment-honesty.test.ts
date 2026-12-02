import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// 결제 기록에 지어낸 값을 남기지 않는다 (원본 POS 세션 검토 A-1 · 사용자 지시 "가짜는 안돼")
// - 실매장 모드: 승인번호 · 카드번호 · 현금영수증 번호는 단말기에서 받은 값을 직원이 넣은 것만 저장, 없으면 빈 칸
// - 결제 테스트 모드: T 로 시작하는 시험 값 + 테스트 결제 표시
describe('결제 기록 — 실매장 모드에서는 값을 지어내지 않는다', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let admin: Record<string, string>;
  let staff: Record<string, string>;
  let productId = '';
  let price = 0;

  const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
  };
  type Pay = { tenderKind: string; approvalNo: string | null; maskedCardNo: string | null; cashReceiptType: string | null; cashReceiptNo: string | null; isTest: boolean };
  const checkout = (tenders: Record<string, unknown>[]) =>
    call<{ payments: Pay[] }>('POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId, qty: 1 }], tenders }, staff);

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Honest Pay Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' });
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    const row = opened.sqlite.prepare("SELECT product_id AS id, price FROM products WHERE active_yn = 1 AND price > 0 AND sold_out_yn = 0 ORDER BY price DESC LIMIT 1").get() as { id: string; price: number };
    productId = row.id;
    price = row.price;
    expect((await call('POST', '/api/day/open', { openCash: 0 }, staff)).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('카드 승인번호가 없으면 허브도 결제를 받지 않는다 (결제 창을 거치지 않은 요청 포함)', async () => {
    const r = await checkout([{ tenderKind: 'CARD', amount: price }]);
    expect(r.status).toBe(400);
    // 기계용 표식은 code 로만 오고, 화면에 띄우는 message 에는 붙지 않는다
    const err = r.data as unknown as { code: string; message: string };
    expect(err.code).toBe('APPROVAL_NO_REQUIRED');
    expect(err.message).not.toMatch(/^[A-Z_]+:/);
    const blank = await checkout([{ tenderKind: 'CARD', amount: price, approvalNo: '   ' }]);
    expect(blank.status).toBe(400);
  });

  it('카드 끝 4자리를 넣지 않으면 카드번호는 빈 칸으로 남는다 (고정 가짜 카드번호를 만들지 않는다)', async () => {
    const r = await checkout([{ tenderKind: 'CARD', amount: price, approvalNo: '30010001' }]);
    expect(r.status).toBe(200);
    const pay = r.data.payments[0]!;
    expect(pay.approvalNo).toBe('30010001');
    expect(pay.maskedCardNo).toBeNull();
    expect(pay.isTest).toBe(false);
  });

  it('직원이 넣은 승인번호 · 끝 4자리 · 현금영수증 번호는 그대로 저장된다', async () => {
    const card = await checkout([{ tenderKind: 'CARD', amount: price, approvalNo: '30012345', maskedCardNo: '****-****-****-4321', acquirerCode: 'SHINHAN' }]);
    expect(card.data.payments[0]).toMatchObject({ approvalNo: '30012345', maskedCardNo: '****-****-****-4321' });

    const cash = await checkout([{ tenderKind: 'CASH', amount: price, cashReceived: price, cashReceiptType: 'INCOME', cashReceiptNo: '123456789' }]);
    expect(cash.data.payments[0]).toMatchObject({ cashReceiptType: 'INCOME', cashReceiptNo: '123456789' });
  });

  it('현금영수증 종류만 고르고 번호가 없으면 거절하고, 큰 현금이라고 자진발급으로 표시하지도 않는다', async () => {
    const noNo = await checkout([{ tenderKind: 'CASH', amount: price, cashReceived: price, cashReceiptType: 'SELF' }]);
    expect(noNo.status).toBe(400);
    expect(JSON.stringify(noNo.data)).toContain('CASH_RECEIPT_NO_REQUIRED');
    const none = await checkout([{ tenderKind: 'CASH', amount: price, cashReceived: price }]);
    expect(none.data.payments[0]).toMatchObject({ cashReceiptType: null, cashReceiptNo: null });
  });

  it('결제 테스트 모드에서는 T 로 시작하는 시험 값과 테스트 표시가 붙는다', async () => {
    expect((await call('PATCH', '/api/store/settings', { paymentTestMode: 'SIMULATED' }, admin)).status).toBe(200);
    const r = await checkout([{ tenderKind: 'CARD', amount: price }]);
    expect(r.data.payments[0]!.approvalNo).toMatch(/^T/);
    expect(r.data.payments[0]!.maskedCardNo).toMatch(/^TEST /);
    expect(r.data.payments[0]!.isTest).toBe(true);
    expect((await call('PATCH', '/api/store/settings', { paymentTestMode: 'OFF' }, admin)).status).toBe(200);
  });

  it('기본 결제 설정은 수기(단말기 단독승인 · 수기 QRIS)이고, 연동형 설정은 승인을 거절한다', async () => {
    const manual = await call<{ mode: string; approvalNo: string | null }>('POST', '/api/payments/terminal/authorize', { tenderKind: 'CARD', amount: 1000 }, staff);
    expect(manual.data).toMatchObject({ mode: 'MANUAL', approvalNo: null });
    expect((await call('PATCH', '/api/store/settings', { paymentConfigJson: JSON.stringify({ krVan: { provider: 'NICE', connectionType: 'CAT_LAN' } }) }, admin)).status).toBe(200);
    expect((await call('POST', '/api/payments/terminal/authorize', { tenderKind: 'CARD', amount: 1000 }, staff)).status).toBe(400);
  });

  it('인도네시아: 은행별 "승인번호 필수" 설정을 따른다 (끈 은행은 승인번호 없이 받는다)', async () => {
    expect(
      (
        await call('PATCH', '/api/store/settings', {
          country: 'ID',
          paymentConfigJson: JSON.stringify({ idPay: { edcBanks: [{ code: 'BCA', requireApprovalNo: false }, { code: 'MANDIRI' }] } }),
        }, admin)
      ).status,
    ).toBe(200);
    // 국가가 바뀌면 세금·단수가 달라지므로, 주문을 먼저 넣고 허브가 계산한 받을 금액으로 결제한다
    const hold = async () => {
      const r = await call<{ ticket: { ticketId: string }; bill: { total: number } }>(
        'POST', '/api/orders/submit', { tableId: null, serviceType: 'TAKEOUT', holdOnly: true, lines: [{ productId, qty: 1 }] }, staff,
      );
      expect(r.status).toBe(200);
      return { ticketId: r.data.ticket.ticketId, due: r.data.bill.total };
    };
    const payCard = (o: { ticketId: string; due: number }, acquirerCode: string) =>
      call<{ payments: Pay[] }>('POST', '/api/checkout', { ticketId: o.ticketId, serviceType: 'TAKEOUT', tenders: [{ tenderKind: 'CARD', amount: o.due, acquirerCode }] }, staff);

    const bca = await payCard(await hold(), 'BCA');
    expect(bca.status).toBe(200);
    expect(bca.data.payments[0]).toMatchObject({ approvalNo: null });
    const mandiri = await payCard(await hold(), 'MANDIRI');
    expect(mandiri.status).toBe(400);
    expect(JSON.stringify(mandiri.data)).toContain('APPROVAL_NO_REQUIRED');

    // 승인번호가 필수인 은행은 4자리 이상 (원본 POS 수기 EDC 와 같은 규칙)
    const payCardNo = (o: { ticketId: string; due: number }, approvalNo: string) =>
      call<{ payments: Pay[] }>('POST', '/api/checkout', { ticketId: o.ticketId, serviceType: 'TAKEOUT', tenders: [{ tenderKind: 'CARD', amount: o.due, acquirerCode: 'MANDIRI', approvalNo }] }, staff);
    const short = await payCardNo(await hold(), '123');
    expect(`${short.status} ${(short.data as unknown as { code: string }).code}`).toBe('400 APPROVAL_NO_SHORT');
    expect((await payCardNo(await hold(), '1234')).status).toBe(200);

    // 수기 QRIS: "참조번호 필수"를 켜면 참조번호 없이 받지 않는다 (끄면 받는다)
    const payQris = (o: { ticketId: string; due: number }, approvalNo?: string) =>
      call<{ payments: Pay[] }>('POST', '/api/checkout', { ticketId: o.ticketId, serviceType: 'TAKEOUT', tenders: [{ tenderKind: 'QR', amount: o.due, providerCode: 'QRIS_MANUAL', ...(approvalNo ? { approvalNo } : {}) }] }, staff);
    expect((await payQris(await hold())).status).toBe(200);
    expect(
      (await call('PATCH', '/api/store/settings', { paymentConfigJson: JSON.stringify({ idPay: { qrisRequireRef: true, edcBanks: [{ code: 'MANDIRI' }] } }) }, admin)).status,
    ).toBe(200);
    const noRef = await payQris(await hold());
    expect(`${noRef.status} ${(noRef.data as unknown as { code: string }).code}`).toBe('400 QRIS_REF_REQUIRED');
    expect((await payQris(await hold(), 'RRN778899')).status).toBe(200);
  });
});
