import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, installSyncTriggers, dropSyncTriggers, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// 계산대 [프린터 설정] (2026-12-02 사용자 결정 — 출력센터를 프린터 설정만으로):
//   이 PC 의 Windows 프린터 목록 · 등록/고치기/삭제는 점주·매니저만 · 테스트 출력 · 실패한 주방 전표 다시 보내기 · 2-PC 메인은 고치기 막음
describe('계산대 프린터 설정', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let admin: Record<string, string> = {};
  let owner: Record<string, string> = {};
  let manager: Record<string, string> = {};
  let cashier: Record<string, string> = {};
  let printer: net.Server;
  let printerPort = 0;
  let slips: string[] = [];
  let hotProduct = { productId: '', price: 0 };
  let hotStationName = '';

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const call = async <T = Record<string, unknown>>(method: string, p: string, body?: unknown, auth: Record<string, string> = owner) => {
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
  const login = async (empNo: string, pin: string) => {
    const res = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo, pin }, {});
    expect(res.status).toBe(200);
    return { authorization: `Bearer ${res.data.sessionToken}` };
  };
  type Setup = {
    printers: { printerId: string; name: string; address: string; port: number; connType: string }[];
    usbPrinters: { name: string }[] | null;
    canEdit: boolean;
    readOnlyMain: boolean;
    kitchenFailures: { failId: string; stationName: string; tableLabel: string | null; callNo: number | null; error: string }[];
  };
  const setup = (auth = owner) => call<Setup>('GET', '/api/pos/printer-setup', undefined, auth);

  beforeAll(async () => {
    printer = net.createServer((sock) => {
      const chunks: Buffer[] = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('close', () => slips.push(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', () => undefined);
    });
    await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
    printerPort = (printer.address() as net.AddressInfo).port;

    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Printer Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      listUsbPrinters: async () => [{ name: 'EPSON TM-T82 Receipt' }, { name: 'Microsoft Print to PDF' }],
    });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    owner = await login('0001', '000000');
    manager = await login('1001', '111111');
    cashier = await login('1002', '222222');
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);

    const boot = (
      await call<{
        products: { productId: string; price: number; stationCode: string; soldOutYn: boolean; maxQtyPerOrder: number | null }[];
        printers: { printerId: string }[];
        stations: { stationCode: string; name: string }[];
      }>('GET', '/api/store/bootstrap', undefined, admin)
    ).data;
    for (const p of boot.printers) await call('DELETE', `/api/printers/${p.printerId}`, undefined, admin);
    const hot = boot.products.find((p) => p.stationCode === 'HOT' && !p.soldOutYn && p.price > 0 && !p.maxQtyPerOrder)!;
    hotProduct = { productId: hot.productId, price: hot.price };
    hotStationName = boot.stations.find((s) => s.stationCode === 'HOT')!.name;
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    await new Promise<void>((r) => printer.close(() => r()));
  });

  it('이 PC 의 Windows 프린터 목록을 주고, 점주·매니저만 고칠 수 있다고 알린다', async () => {
    const o = await setup(owner);
    expect(o.status).toBe(200);
    expect(o.data.usbPrinters?.map((p) => p.name)).toEqual(['EPSON TM-T82 Receipt', 'Microsoft Print to PDF']);
    expect(o.data.canEdit).toBe(true);
    expect(o.data.readOnlyMain).toBe(false);
    expect((await setup(manager)).data.canEdit).toBe(true);
    expect((await setup(cashier)).data.canEdit).toBe(false);
    // 로그인하지 않은 기기는 볼 수 없다
    expect((await setup({})).status).toBe(401);
  });

  it('Windows 프린터 등록 · 고치기 · 삭제는 점주·매니저만 (직원은 403)', async () => {
    const body = { name: '카운터 영수증', kind: 'RECEIPT', connType: 'USB', address: 'EPSON TM-T82 Receipt', paperWidth: 80, copies: 1, commandLang: 'ESCPOS', openDrawerYn: true };
    const denied = await call<{ code: string }>('POST', '/api/pos/printers', body, cashier);
    expect(denied.status).toBe(403);
    expect(denied.data.code).toBe('FORBIDDEN_POS_PERMISSION');

    const saved = await call<{ printerId: string; name: string; address: string }[]>('POST', '/api/pos/printers', body, manager);
    expect(saved.status).toBe(200);
    const made = saved.data.find((p) => p.name === '카운터 영수증')!;
    expect(made.address).toBe('EPSON TM-T82 Receipt');
    // 관리자 웹과 같은 표에 들어간다
    const boot = await call<{ printers: { printerId: string }[] }>('GET', '/api/store/bootstrap', undefined, admin);
    expect(boot.data.printers.some((p) => p.printerId === made.printerId)).toBe(true);

    const renamed = await call<{ printerId: string; name: string }[]>('POST', '/api/pos/printers', { ...body, printerId: made.printerId, name: '카운터 영수증 2' }, owner);
    expect(renamed.data.find((p) => p.printerId === made.printerId)!.name).toBe('카운터 영수증 2');

    expect((await call('DELETE', `/api/pos/printers/${made.printerId}`, undefined, cashier)).status).toBe(403);
    expect((await call('DELETE', `/api/pos/printers/${made.printerId}`, undefined, owner)).status).toBe(200);
    expect((await setup()).data.printers.some((p) => p.printerId === made.printerId)).toBe(false);
  });

  it('테스트 출력은 직원도 할 수 있다', async () => {
    const saved = await call<{ printerId: string; name: string }[]>('POST', '/api/pos/printers', {
      name: 'lan-test',
      kind: 'RECEIPT',
      connType: 'LAN',
      address: '127.0.0.1',
      port: printerPort,
      paperWidth: 80,
      copies: 1,
      commandLang: 'ESCPOS',
      openDrawerYn: false,
    });
    const id = saved.data.find((p) => p.name === 'lan-test')!.printerId;
    slips = [];
    const res = await call<{ ok: boolean }>('POST', `/api/pos/printers/${id}/test-print`, {}, cashier);
    expect(res.status).toBe(200);
    expect(res.data.ok).toBe(true);
    for (let i = 0; i < 40 && slips.length < 1; i++) await sleep(50);
    expect(slips.length).toBe(1);
    expect((await call('DELETE', `/api/pos/printers/${id}`)).status).toBe(200);
  });

  it('주방 전표가 안 나가면 목록에 남고, 프린터를 고친 뒤 다시 보내면 나가고 목록에서 빠진다', async () => {
    // 닫힌 포트를 가리키는 주방 프린터 → 전표 실패
    const saved = await call<{ printerId: string; name: string }[]>('POST', '/api/pos/printers', {
      name: 'kitchen-a',
      kind: 'KITCHEN',
      connType: 'LAN',
      address: '127.0.0.1',
      port: 1,
      paperWidth: 80,
      copies: 1,
      commandLang: 'ESCPOS',
      openDrawerYn: false,
    });
    const printerId = saved.data.find((p) => p.name === 'kitchen-a')!.printerId;
    expect((await call('POST', '/api/stations', { stationCode: 'HOT', name: hotStationName, outputType: 'PRINTER', printerId }, admin)).status).toBe(200);

    const paid = await call<{ receipt: { callNo: number | null } }>('POST', '/api/checkout', {
      tableId: null,
      serviceType: 'TAKEOUT',
      draftLines: [{ productId: hotProduct.productId, qty: 1 }],
      tenders: [{ tenderKind: 'CASH', amount: hotProduct.price, cashReceived: hotProduct.price }],
    });
    expect(paid.status).toBe(200);
    let failures: Setup['kitchenFailures'] = [];
    for (let i = 0; i < 60 && failures.length === 0; i++) {
      await sleep(50);
      failures = (await setup(cashier)).data.kitchenFailures;
    }
    expect(failures.length).toBe(1);
    expect(failures[0]!.stationName).toBe(hotStationName);
    expect(failures[0]!.error.length).toBeGreaterThan(0);
    // 전표 내용(slipText)은 화면에 보내지 않는다
    expect(JSON.stringify(failures[0])).not.toContain('slipText');

    // 아직 고치지 않았으면 다시 보내도 실패하고 목록에 남는다
    const stillBad = await call<{ ok: boolean }>('POST', `/api/pos/kitchen-failures/${failures[0]!.failId}/retry`, {}, cashier);
    expect(stillBad.status).toBe(200);
    expect(stillBad.data.ok).toBe(false);
    expect((await setup(cashier)).data.kitchenFailures.length).toBe(1);

    // 프린터 주소를 고친 뒤 다시 보내면 고친 프린터로 나간다
    await call('POST', '/api/pos/printers', {
      printerId,
      name: 'kitchen-a',
      kind: 'KITCHEN',
      connType: 'LAN',
      address: '127.0.0.1',
      port: printerPort,
      paperWidth: 80,
      copies: 1,
      commandLang: 'ESCPOS',
      openDrawerYn: false,
    });
    slips = [];
    const ok = await call<{ ok: boolean }>('POST', `/api/pos/kitchen-failures/${failures[0]!.failId}/retry`, {}, cashier);
    expect(ok.data.ok).toBe(true);
    for (let i = 0; i < 40 && slips.length < 1; i++) await sleep(50);
    expect(slips.length).toBe(1);
    expect((await setup(cashier)).data.kitchenFailures.length).toBe(0);
    // 이미 보낸 것은 다시 보낼 수 없다
    expect((await call('POST', `/api/pos/kitchen-failures/${failures[0]!.failId}/retry`, {}, cashier)).status).toBe(404);
  });

  it('[지우기]로 실패 목록에서 뺀다', async () => {
    await call('POST', '/api/pos/printers', {
      printerId: (await setup()).data.printers.find((p) => p.name === 'kitchen-a')!.printerId,
      name: 'kitchen-a',
      kind: 'KITCHEN',
      connType: 'LAN',
      address: '127.0.0.1',
      port: 1,
      paperWidth: 80,
      copies: 1,
      commandLang: 'ESCPOS',
      openDrawerYn: false,
    });
    await call('POST', '/api/checkout', {
      tableId: null,
      serviceType: 'TAKEOUT',
      draftLines: [{ productId: hotProduct.productId, qty: 1 }],
      tenders: [{ tenderKind: 'CASH', amount: hotProduct.price, cashReceived: hotProduct.price }],
    });
    let failures: Setup['kitchenFailures'] = [];
    for (let i = 0; i < 60 && failures.length === 0; i++) {
      await sleep(50);
      failures = (await setup(cashier)).data.kitchenFailures;
    }
    expect(failures.length).toBe(1);
    expect((await call('DELETE', `/api/pos/kitchen-failures/${failures[0]!.failId}`, undefined, cashier)).status).toBe(200);
    expect((await setup(cashier)).data.kitchenFailures.length).toBe(0);
  });

  it('2-PC 로 연결된 메인 계산대: 고치기는 막고(409) 테스트 출력 · 목록 보기는 된다', async () => {
    opened.sqlite.prepare("UPDATE sync_state SET side = 'MAIN', linked = 1 WHERE id = 'MAIN'").run();
    installSyncTriggers(opened.sqlite, 'MAIN');
    try {
      const st = await setup();
      expect(st.data.readOnlyMain).toBe(true);
      const blocked = await call<{ code: string }>('POST', '/api/pos/printers', {
        name: 'blocked',
        kind: 'RECEIPT',
        connType: 'USB',
        address: 'EPSON TM-T82 Receipt',
        paperWidth: 80,
        copies: 1,
        commandLang: 'ESCPOS',
        openDrawerYn: false,
      });
      expect(blocked.status).toBe(409);
      expect(blocked.data.code).toBe('SYNC_READONLY_MAIN');
      const kitchen = st.data.printers.find((p) => p.name === 'kitchen-a')!;
      expect((await call('POST', `/api/pos/printers/${kitchen.printerId}/test-print`, {}, cashier)).status).toBe(200);
    } finally {
      dropSyncTriggers(opened.sqlite);
      opened.sqlite.prepare("UPDATE sync_state SET side = NULL, linked = 0 WHERE id = 'MAIN'").run();
    }
  });
});
