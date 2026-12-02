import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

interface Card {
  kdsTicketId: string;
  ticketId: string;
  stationCode: string;
  roundNo: number;
  state: string;
  items: { lineId: string; productName: string }[];
}
interface TicketView {
  ticket: { ticketId: string; status: string; tableId: string | null };
  lines: { lineId: string; status: string; roundNo: number; stationCode: string }[];
}
interface ReceiptDetail {
  receipt: { receiptId: string; ticketId: string; totalAmount: number };
}
interface Product {
  productId: string;
  price: number;
  stationCode: string;
  soldOutYn: boolean;
  maxQtyPerOrder: number | null;
}

/**
 * 25배속 500회 겹침 시험(2026-11-30)에서 찾은 결함의 재현 시험.
 * 프린터는 가짜 LAN 수신기(TCP)로 대신한다 — 실제 하드웨어 없이 "전표가 프린터까지 갔는가"만 본다.
 */
describe('겹침 시험에서 찾은 결함 (주방 전표 · 합석 · KDS 역행 · 재취소 · 중복 결제)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let staff: Record<string, string> = {};
  let admin: Record<string, string> = {};
  let hot: Product[] = [];
  let grill: Product[] = [];
  let printer: net.Server;
  let slips: string[] = [];

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
  /** 전표가 n장 도착할 때까지 (최대 2초) */
  const waitSlips = async (n: number) => {
    for (let i = 0; i < 40 && slips.length < n; i++) await sleep(50);
    return slips.length;
  };
  const board = async () => (await call<Card[]>('GET', '/api/kds/board')).data;
  const move = (kdsTicketId: string, toState: string, actorRole: string, fromState?: string) =>
    call<{ code?: string; state?: string }>('POST', `/api/kds/tickets/${kdsTicketId}/transition`, { toState, actorRole, ...(fromState ? { fromState } : {}) });
  const cash = (amount: number) => [{ tenderKind: 'CASH', amount, cashReceived: amount }];
  const totalOf = async (ticketId: string) => (await call<{ bill: { total: number } }>('GET', `/api/orders/${ticketId}`)).data.bill.total;

  beforeAll(async () => {
    printer = net.createServer((sock) => {
      const chunks: Buffer[] = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('close', () => slips.push(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', () => undefined);
    });
    await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
    const printerPort = (printer.address() as net.AddressInfo).port;

    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Race Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);

    const boot = (
      await call<{ products: Product[]; printers: { printerId: string }[]; stations: { stationCode: string; name: string }[] }>('GET', '/api/store/bootstrap', undefined, admin)
    ).data;
    const usable = boot.products.filter((p) => !p.soldOutYn && p.price > 0 && !p.maxQtyPerOrder);
    hot = usable.filter((p) => p.stationCode === 'HOT');
    grill = usable.filter((p) => p.stationCode === 'GRILL');
    expect(hot.length).toBeGreaterThan(1);
    expect(grill.length).toBeGreaterThan(0);
    // 시드 프린터(가짜 주소)를 지우고 가짜 수신기 하나만 둔다. HOT = 화면 + 전표, GRILL = 전표만
    for (const p of boot.printers) await call('DELETE', `/api/printers/${p.printerId}`, undefined, admin);
    const made = await call<{ printerId: string; name: string }[]>('POST', '/api/printers', { name: 'fake-kitchen', kind: 'KITCHEN', connType: 'LAN', address: '127.0.0.1', port: printerPort }, admin);
    const printerId = made.data.find((p) => p.name === 'fake-kitchen')!.printerId;
    const nameOf = (code: string) => boot.stations.find((s) => s.stationCode === code)!.name;
    expect((await call('POST', '/api/stations', { stationCode: 'HOT', name: nameOf('HOT'), outputType: 'BOTH', printerId }, admin)).status).toBe(200);
    expect((await call('POST', '/api/stations', { stationCode: 'GRILL', name: nameOf('GRILL'), outputType: 'PRINTER', printerId }, admin)).status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    await new Promise<void>((r) => printer.close(() => r()));
  });

  it('장바구니에서 바로 결제해도 주방 전표가 나간다', async () => {
    slips = [];
    const p = hot[0]!;
    const paid = await call<ReceiptDetail>('POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: p.productId, qty: 1 }], tenders: cash(p.price) });
    expect(paid.status).toBe(200);
    expect(await waitSlips(1)).toBe(1);
  });

  it('전표만 뽑는 스테이션(PRINTER)의 품목도 바로 결제하면 주방에 간다', async () => {
    slips = [];
    const p = grill[0]!;
    const paid = await call<ReceiptDetail>('POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: p.productId, qty: 1 }], tenders: cash(p.price) });
    expect(paid.status).toBe(200);
    expect(await waitSlips(1)).toBe(1);
  });

  it('보류 저장은 전표를 보내지 않고, 보류를 결제할 때 보낸다', async () => {
    slips = [];
    const p = hot[0]!;
    const held = await call<TicketView>('POST', '/api/orders/submit', { tableId: null, holdOnly: true, serviceType: 'TAKEOUT', lines: [{ productId: p.productId, qty: 1 }] });
    expect(held.status).toBe(200);
    await sleep(400);
    expect(slips.length).toBe(0);
    const paid = await call<ReceiptDetail>('POST', '/api/checkout', { ticketId: held.data.ticket.ticketId, serviceType: 'TAKEOUT', tenders: cash(p.price) });
    expect(paid.status).toBe(200);
    expect(await waitSlips(1)).toBe(1);
  });

  it('보류를 결제할 때 전표만 뽑는 스테이션에는 주방 화면 표를 만들지 않는다', async () => {
    slips = [];
    const p = grill[0]!;
    const held = await call<TicketView>('POST', '/api/orders/submit', { tableId: null, holdOnly: true, serviceType: 'TAKEOUT', lines: [{ productId: p.productId, qty: 1 }] });
    const ticketId = held.data.ticket.ticketId;
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'TAKEOUT', tenders: cash(p.price) })).status).toBe(200);
    expect(await waitSlips(1)).toBe(1);
    const n = (opened.sqlite.prepare('SELECT COUNT(*) AS n FROM kds_tickets WHERE ticket_id = ?').get(ticketId) as { n: number }).n;
    expect(n).toBe(0);
  });

  it('합석해도 품목은 주방 표 한 장에만 있고, 이미 나간 음식이 접수로 다시 뜨지 않는다', async () => {
    const [a, b] = hot as [Product, Product];
    const from = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T01', lines: [{ productId: a.productId, qty: 2 }] });
    const to = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T02', lines: [{ productId: b.productId, qty: 1 }] });
    const servedLine = from.data.lines[0]!.lineId;
    const waitingLine = to.data.lines[0]!.lineId;
    const servedCard = (await board()).find((c) => c.ticketId === from.data.ticket.ticketId)!;
    expect((await move(servedCard.kdsTicketId, 'DONE', 'PREP')).status).toBe(200);
    expect((await move(servedCard.kdsTicketId, 'PICKED', 'SERVE')).status).toBe(200);

    const merged = await call<{ action: string; ticketId: string }>('POST', '/api/tables/move-merge', { fromTableId: 'T01', toTableId: 'T02' });
    expect(merged.data.action).toBe('MERGED');

    const cards = (await board()).filter((c) => c.ticketId === merged.data.ticketId);
    const cardsWith = (lineId: string) => cards.filter((c) => c.items.some((i) => i.lineId === lineId));
    expect(cardsWith(servedLine).map((c) => c.state)).toEqual(['PICKED']);
    expect(cardsWith(waitingLine).map((c) => c.state)).toEqual(['RECEIVED']);

    // 합친 뒤의 추가 주문도 기존 회차와 겹치지 않는다
    const more = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T02', lines: [{ productId: a.productId, qty: 1 }] });
    const after = (await board()).filter((c) => c.ticketId === merged.data.ticketId);
    for (const line of more.data.lines.filter((l) => l.status === 'ACTIVE')) {
      expect(after.filter((c) => c.items.some((i) => i.lineId === line.lineId)).length).toBe(1);
    }
  });

  it('화면이 본 상태와 지금 상태가 다르면 조리 상태 변경을 거절한다 (옛 화면의 버튼)', async () => {
    const order = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T03', lines: [{ productId: hot[0]!.productId, qty: 1 }] });
    const card = (await board()).find((c) => c.ticketId === order.data.ticket.ticketId)!;
    // 주방 B 가 조리 완료, 서빙이 서빙 완료
    expect((await move(card.kdsTicketId, 'DONE', 'PREP', 'RECEIVED')).status).toBe(200);
    expect((await move(card.kdsTicketId, 'PICKED', 'SERVE', 'DONE')).status).toBe(200);
    // 아직 "접수"로 보이던 주방 A 가 조리 완료를 누른다
    const stale = await move(card.kdsTicketId, 'DONE', 'PREP', 'RECEIVED');
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe('KDS_STATE_CHANGED');
    expect((await board()).find((c) => c.kdsTicketId === card.kdsTicketId)!.state).toBe('PICKED');
    // 되돌리기(수령 완료 → 조리 완료)는 지금 상태를 본 화면에서 그대로 된다. 본 상태를 안 보내는 예전 앱도 그대로 동작한다
    expect((await move(card.kdsTicketId, 'DONE', 'SERVE', 'PICKED')).status).toBe(200);
    expect((await move(card.kdsTicketId, 'PICKED', 'SERVE')).status).toBe(200);
  });

  it('이미 취소한 품목을 다시 취소하면 거절하고 감사 기록을 또 남기지 않는다', async () => {
    const order = await call<TicketView>('POST', '/api/orders/submit', {
      tableId: 'T04',
      lines: [
        { productId: hot[0]!.productId, qty: 1 },
        { productId: hot[1]!.productId, qty: 1 },
      ],
    });
    const { ticketId } = order.data.ticket;
    const lineId = order.data.lines[0]!.lineId;
    expect((await call('POST', `/api/orders/${ticketId}/lines/${lineId}/void`, {})).status).toBe(200);
    const again = await call<{ code: string }>('POST', `/api/orders/${ticketId}/lines/${lineId}/void`, {});
    expect(again.status).toBe(409);
    const audits = (opened.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'LINE_VOID' AND target_id = ?").get(lineId) as { n: number }).n;
    expect(audits).toBe(1);
    expect((await call('POST', `/api/orders/${ticketId}/lines/LN-none/void`, {})).status).toBe(409);
  });

  it('같은 결제 요청이 두 번 와도 영수증은 한 장이다 (요청 번호가 같으면 첫 영수증을 돌려준다)', async () => {
    const p = hot[0]!;
    const count = () => (opened.sqlite.prepare('SELECT COUNT(*) AS n FROM sale_receipts').get() as { n: number }).n;
    const before = count();
    const body = { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: p.productId, qty: 1 }], tenders: cash(p.price), requestId: 'pay-req-0001-abcdef' };
    const [first, second] = await Promise.all([call<ReceiptDetail>('POST', '/api/checkout', body), call<ReceiptDetail>('POST', '/api/checkout', body)]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.data.receipt.receiptId).toBe(first.data.receipt.receiptId);
    const third = await call<ReceiptDetail>('POST', '/api/checkout', body);
    expect(third.data.receipt.receiptId).toBe(first.data.receipt.receiptId);
    expect(count()).toBe(before + 1);
    // 요청 번호가 다르면 새 결제다
    const other = await call<ReceiptDetail>('POST', '/api/checkout', { ...body, requestId: 'pay-req-0002-abcdef' });
    expect(other.data.receipt.receiptId).not.toBe(first.data.receipt.receiptId);
  });

  it('테이블을 옮긴 직후 옛 테이블 태블릿에서 주문이 오면 계산대에 알린다', async () => {
    const events: { type: string; payload?: Record<string, unknown> }[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws`);
    ws.on('message', (raw) => events.push(JSON.parse(String(raw)) as { type: string }));
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const p = hot[0]!;
    await call('POST', '/api/orders/submit', { tableId: 'T05', lines: [{ productId: p.productId, qty: 1 }] });
    expect((await call<{ action: string }>('POST', '/api/tables/move-merge', { fromTableId: 'T05', toTableId: 'T06' })).data.action).toBe('MOVED');
    const late = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T05', channel: 'TABLE_ORDER', lines: [{ productId: p.productId, qty: 1 }] }, {});
    expect(late.status).toBe(200);
    for (let i = 0; i < 20 && !events.some((e) => e.type === 'order.after_table_move'); i++) await sleep(50);
    const notice = events.find((e) => e.type === 'order.after_table_move');
    expect(notice?.payload).toMatchObject({ tableId: 'T05', movedToTableId: 'T06', ticketId: late.data.ticket.ticketId });
    // 계산대 직원이 그 테이블에 새 손님 주문을 넣는 것은 알리지 않는다
    const seen = events.filter((e) => e.type === 'order.after_table_move').length;
    await call('POST', '/api/orders/submit', { tableId: 'T07', lines: [{ productId: p.productId, qty: 1 }] });
    await call('POST', '/api/tables/move-merge', { fromTableId: 'T07', toTableId: 'T08' });
    await call('POST', '/api/orders/submit', { tableId: 'T07', lines: [{ productId: p.productId, qty: 1 }] });
    await sleep(200);
    expect(events.filter((e) => e.type === 'order.after_table_move').length).toBe(seen);
    ws.close();
  });

  it('주방 화면 응답에 담는 수령 완료 표는 최근 30장까지다', async () => {
    const p = hot[0]!;
    let last = '';
    for (let i = 0; i < 34; i++) {
      const order = await call<TicketView>('POST', '/api/orders/submit', { tableId: 'T09', lines: [{ productId: p.productId, qty: 1 }] });
      const card = (await board()).find((c) => c.ticketId === order.data.ticket.ticketId && c.state === 'RECEIVED')!;
      if (i === 33) await sleep(5);
      expect((await move(card.kdsTicketId, 'PICKED', 'SERVE')).status).toBe(200);
      last = card.kdsTicketId;
    }
    const picked = (await board()).filter((c) => c.state === 'PICKED');
    expect(picked.length).toBe(30);
    expect(picked.some((c) => c.kdsTicketId === last)).toBe(true);
    const ticketId = (await call<TicketView>('GET', '/api/orders/by-table/T09')).data.ticket.ticketId;
    expect((await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: cash(await totalOf(ticketId)) })).status).toBe(200);
  });
});

describe('결제 요청 번호는 영수증과 함께 DB 에 남는다', () => {
  it('결제 뒤 허브가 꺼졌다 켜지고 같은 요청 번호가 다시 와도 영수증은 한 장이다', async () => {
    const opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Restart Store', country: 'KR', seedSampleCatalog: true });
    const start = async () => {
      const hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
      const post = async <T>(p: string, body: unknown, headers: Record<string, string> = {}) => {
        const res = await fetch(`http://127.0.0.1:${hub.port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
        return { status: res.status, data: (await res.json()) as T };
      };
      const login = await post<{ sessionToken: string }>('/api/auth/login', { empNo: '0001', pin: '000000' });
      return { hub, post, staff: { authorization: `Bearer ${login.data.sessionToken}` } };
    };
    const count = () => (opened.sqlite.prepare('SELECT COUNT(*) AS n FROM sale_receipts').get() as { n: number }).n;

    const first = await start();
    expect((await first.post('/api/day/open', { openCash: 0 }, first.staff)).status).toBe(200);
    const boot = await first.hub.app.inject({ method: 'GET', url: '/api/store/bootstrap', headers: await adminSessionHeaders(first.hub) });
    const p = (boot.json() as { products: Product[] }).products.find((x) => !x.soldOutYn && x.price > 0 && !x.maxQtyPerOrder)!;
    const body = {
      tableId: null,
      serviceType: 'TAKEOUT',
      draftLines: [{ productId: p.productId, qty: 1 }],
      tenders: [{ tenderKind: 'CASH', amount: p.price, cashReceived: p.price }],
      requestId: 'pay-req-restart-0001',
    };
    const paid = await first.post<ReceiptDetail>('/api/checkout', body, first.staff);
    expect(paid.status).toBe(200);
    expect(count()).toBe(1);
    // 계산대는 응답을 못 받았고, 허브(계산대 프로그램)가 다시 켜졌다
    await first.hub.close();

    const second = await start();
    try {
      const again = await second.post<ReceiptDetail>('/api/checkout', body, second.staff);
      expect(again.status).toBe(200);
      expect(again.data.receipt.receiptId).toBe(paid.data.receipt.receiptId);
      expect(count()).toBe(1);
    } finally {
      await second.hub.close();
      opened.close();
    }
  });
});
