import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';

const HANGUL = /[가-힣]/;

interface Reply {
  status: number;
  data: { code?: string; message?: string } & Record<string, unknown>;
}

/** 허브 하나 (국가별) + 출력물 가로채기 (주방 프린터·영수증 프린터를 USB 로 바꿔 usbPrintHandler 로 받는다) */
async function startStore(country: 'KR' | 'ID') {
  const printed: string[] = [];
  const opened: OpenedLiteDb = openLiteDb(':memory:');
  initializeStoreIfEmpty(opened, { storeName: `I18N ${country}`, country, seedSampleCatalog: true });
  opened.sqlite.prepare("update printers set conn_type = 'USB'").run();
  opened.sqlite.prepare("update kitchen_stations set output_type = 'PRINTER', printer_id = 'PRT-KIT-01'").run();
  const hub: RunningHubServer = await startLiteHubServer({
    openedDb: opened,
    host: '127.0.0.1',
    port: 0,
    enableUdpBeacon: false,
    allowDefaultPins: true,
    usbPrintHandler: async ({ textContent }) => {
      printed.push(textContent);
      return { ok: true };
    },
  });
  const base = `http://127.0.0.1:${hub.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: Reply['data'] = {};
    try {
      data = JSON.parse(text) as Reply['data'];
    } catch {
      data = { text };
    }
    return { status: res.status, data };
  };
  return { opened, hub, call, printed };
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const until = Date.now() + ms;
  while (!cond() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  return cond();
};

describe('서버 문구 다국어 — 요청 언어(Accept-Language) · 매장 기본 언어 · 영수증 · 주방 주문서', () => {
  let kr: Awaited<ReturnType<typeof startStore>>;
  let id: Awaited<ReturnType<typeof startStore>>;

  beforeAll(async () => {
    kr = await startStore('KR');
    id = await startStore('ID');
  });

  afterAll(async () => {
    for (const s of [kr, id]) {
      await s.hub.close();
      s.opened.close();
    }
  });

  it('Accept-Language: en → 영어, id → 인도네시아어 (code · HTTP 상태는 그대로)', async () => {
    const en = await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' }, { 'accept-language': 'en-US,en;q=0.9' });
    expect(en.status).toBe(401);
    expect(en.data.code).toBe('INVALID_CREDENTIALS');
    expect(en.data.message).toBe('Employee number or PIN does not match.');

    const ind = await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' }, { 'accept-language': 'id' });
    expect(ind.status).toBe(401);
    expect(ind.data.message).toBe('Nomor karyawan atau PIN tidak cocok.');

    // 세션 없음(staff-auth 훅) · 404(라우트가 직접 만드는 message) · StaffAuthError
    const noSession = await kr.call('GET', '/api/orders/open', undefined, { 'accept-language': 'ja' });
    expect(noSession.status).toBe(401);
    expect(noSession.data.code).toBe('STAFF_LOGIN_REQUIRED');
    expect(noSession.data.message).toBe('ログインが必要です。社員番号とPINで再度ログインしてください。');
    const img = await kr.call('GET', '/media/nope-not-here.jpg', undefined, { 'accept-language': 'zh-CN' });
    expect(img.status).toBe(404);
    expect(img.data.message).toBe('找不到图片。');
  });

  it('헤더가 없거나 모르는 언어면 매장 기본 언어 (KR → 한국어, ID → 인도네시아어)', async () => {
    const krNone = await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' });
    expect(krNone.data.message).toBe('사원번호 또는 PIN이 일치하지 않습니다.');
    const krFr = await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' }, { 'accept-language': 'fr-FR' });
    expect(krFr.data.message).toBe('사원번호 또는 PIN이 일치하지 않습니다.');
    const idNone = await id.call('POST', '/api/auth/login', { empNo: '0001', pin: '999999' });
    expect(idNone.data.message).toBe('Nomor karyawan atau PIN tidak cocok.');
  });

  it('도메인 오류(개점 전 주문) · ORDER_CLOSED 409 표식 처리도 요청 언어로', async () => {
    const auth = { authorization: `Bearer ${((await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '000000' })).data as { sessionToken: string }).sessionToken}` };
    const products = (await kr.call('GET', '/api/store/bootstrap')).data.products as { productId: string; price: number }[];
    const p = products.find((x) => x.price > 0)!;
    const notOpen = await kr.call('POST', '/api/orders/submit', { tableId: null, lines: [{ productId: p.productId, qty: 1 }] }, { ...auth, 'accept-language': 'en' });
    expect(notOpen.status).toBe(400);
    expect(notOpen.data.code).toBe('DOMAIN_ERROR');
    expect(notOpen.data.message).toBe('Please open the business day first.');

    expect((await kr.call('POST', '/api/day/open', { openCash: 0 }, auth)).status).toBe(200);
    const paid = await kr.call(
      'POST',
      '/api/checkout',
      { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: p.productId, qty: 1 }], tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: p.price }] },
      auth,
    );
    expect(paid.status).toBe(200);
    const ticketId = (paid.data.receipt as { ticketId: string }).ticketId;
    const closed = await kr.call('DELETE', `/api/orders/${ticketId}`, undefined, { ...auth, 'accept-language': 'id' });
    expect(closed.status).toBe(409);
    expect(closed.data.code).toBe('ORDER_CLOSED');
    expect(closed.data.message).toBe('Pesanan ini sudah dibayar. Silakan proses melalui retur struk.');
    const closedKo = await kr.call('DELETE', `/api/orders/${ticketId}`, undefined, auth);
    expect(closedKo.data.message).toBe('이미 결제된 주문입니다. 영수증 반품으로 처리해 주세요.');
  });

  it('Zod 검사 메시지에 넣은 사전 키도 요청 언어로 바뀐다 (관리자 웹 비밀번호 8자)', async () => {
    const r = await kr.call(
      'POST',
      '/api/admin/auth/setup',
      { empNo: '0001', pin: '000000', loginId: 'owner-web', password: 'short' },
      { 'accept-language': 'en' },
    );
    expect(r.status).toBe(400);
    expect(r.data.code).toBe('VALIDATION_ERROR');
    expect(r.data.message).toBe('password: The password must be at least 8 characters.');
  });

  it('ID 매장: 영수증 · 주방 주문서는 매장 기본 언어(인도네시아어), 테이블은 이름(label), 결제 줄은 결제 수단으로', async () => {
    const login = await id.call('POST', '/api/auth/login', { empNo: '0001', pin: '000000' });
    const auth = { authorization: `Bearer ${(login.data as { sessionToken: string }).sessionToken}` };
    expect((await id.call('POST', '/api/day/open', { openCash: 0 }, auth)).status).toBe(200);
    const boot = (await id.call('GET', '/api/store/bootstrap')).data as {
      products: { productId: string; price: number; stationCode: string }[];
      tables: { tableId: string; label: string }[];
    };
    const p = boot.products.find((x) => x.price > 0)!;
    const table = boot.tables[0]!;
    expect(table.label).not.toBe(table.tableId);

    // 직원 화면이 한국어로 보내도 종이(주방 주문서)는 매장 기본 언어로 나온다
    const before = id.printed.length;
    const order = await id.call(
      'POST',
      '/api/orders/submit',
      { tableId: table.tableId, lines: [{ productId: p.productId, qty: 2, memo: 'tanpa es' }] },
      { ...auth, 'accept-language': 'ko' },
    );
    expect(order.status).toBe(200);
    expect(await waitFor(() => id.printed.length > before)).toBe(true);
    const slip = id.printed.slice(before).join('\n');
    expect(slip).toContain('[PESANAN DAPUR · ');
    expect(slip).toContain(`Jenis: Meja ${table.label}`);
    expect(slip).toContain('Waktu: ');
    expect(slip).toContain('* Catatan: tanpa es');
    expect(slip.match(/.*[가-힣].*/g)).toBeNull();

    const total = (order.data.bill as { total: number }).total;
    const ticketId = (order.data.ticket as { ticketId: string }).ticketId;
    const beforeReceipt = id.printed.length;
    const paid = await id.call(
      'POST',
      '/api/checkout',
      { ticketId, tableId: table.tableId, tenders: [{ tenderKind: 'CASH', amount: total, cashReceived: total + 5_000 }] },
      { ...auth, 'accept-language': 'ko' },
    );
    expect(paid.status).toBe(200);
    expect(await waitFor(() => id.printed.length > beforeReceipt)).toBe(true);
    const receipt = id.printed.slice(beforeReceipt).join('\n');
    expect(receipt).toContain('TOTAL: Rp ');
    expect(receipt).toContain('Tunai: ');
    expect(receipt).toContain('Tunai Diterima: Rp ');
    expect(receipt).toContain(`Meja: ${table.label}`);
    expect(receipt).not.toContain('PPN');
    expect(receipt.match(/.*[가-힣].*/g)).toBeNull();
  });

  it('KR 매장: 주방 주문서는 한국어, 테이블 이름으로', async () => {
    const login = await kr.call('POST', '/api/auth/login', { empNo: '0001', pin: '000000' });
    const auth = { authorization: `Bearer ${(login.data as { sessionToken: string }).sessionToken}` };
    const boot = (await kr.call('GET', '/api/store/bootstrap')).data as {
      products: { productId: string; price: number }[];
      tables: { tableId: string; label: string }[];
    };
    const p = boot.products.find((x) => x.price > 0)!;
    const table = boot.tables[1]!;
    const before = kr.printed.length;
    const order = await kr.call('POST', '/api/orders/submit', { tableId: table.tableId, lines: [{ productId: p.productId, qty: 1 }] }, { ...auth, 'accept-language': 'en' });
    expect(order.status).toBe(200);
    expect(await waitFor(() => kr.printed.length > before)).toBe(true);
    const slip = kr.printed.slice(before).join('\n');
    expect(slip).toContain('[주방 주문서 · ');
    expect(slip).toContain(`구분: 테이블 ${table.label}`);
    expect(slip).toContain('시각: ');
  });
});
