import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KTTEOK_CATEGORIES,
  KTTEOK_OPTION_GROUPS,
  KTTEOK_PRODUCTS,
  RESET_ATTENDANCE_TABLES,
  RESET_MEMBER_TABLES,
  RESET_TRANSACTION_TABLES,
  countSampleCatalog,
  hashPin,
  initializeStoreIfEmpty,
  openLiteDb,
  updateSyncState,
  type OpenedLiteDb,
} from '@poscraft-lite/db';
import { DEFAULT_ADS_CONFIG, getCountryProfile } from '@poscraft-lite/core';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-store-setup-test');
const OWNER = { empNo: '0001', pin: '000000' };
const MANAGER = { empNo: '1001', pin: '111111' };

type Auth = Record<string, string>;
interface Reply<T> {
  status: number;
  data: T;
}
interface SetupStatus {
  completedAt: string | null;
  autoOpen: boolean;
  country: string;
  mainPc: boolean;
  syncLinked: boolean;
  businessDayOpen: boolean;
  sample: { categories: number; optionGroups: number; products: number; ads: number; employees: number };
  transactions: Record<string, number>;
  tableCount: number;
}

const SAMPLE_ADS = DEFAULT_ADS_CONFIG.cdpSlides.length + DEFAULT_ADS_CONFIG.toIdleSlides.length + DEFAULT_ADS_CONFIG.menuBanners.length;
const ALL_RESET_TABLES = [...RESET_TRANSACTION_TABLES, ...RESET_MEMBER_TABLES, ...RESET_ATTENDANCE_TABLES];
const count = (db: OpenedLiteDb, sql: string) => Number((db.sqlite.prepare(sql).get() as { n: number }).n);
const rows = (db: OpenedLiteDb, table: string) => count(db, `select count(*) as n from ${table}`);

describe('개점 전 초기화 · 샘플 메뉴 지우기 · 처음 설정 (store-setup)', () => {
  const dbDir = path.join(WORK, 'sample-store');
  const dbFile = path.join(dbDir, 'poscraft-lite.sqlite');
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let admin: Auth;
  let staff: Auth;

  const call = async <T = Record<string, unknown>>(method: string, url: string, body?: unknown, auth: Auth = {}): Promise<Reply<T>> => {
    const res = await fetch(`${base}${url}`, {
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
  const status = async () => (await call<SetupStatus>('GET', '/api/store/setup/status', undefined, admin)).data;
  const reset = (body: Record<string, unknown>, auth: Auth = admin) => call<{ code?: string; deleted?: Record<string, number>; backupFile?: string | null }>('POST', '/api/store/setup/reset-transactions', body, auth);
  const clearSample = (body: Record<string, unknown>, auth: Auth = admin) =>
    call<{ code?: string; removed?: { products: number; optionGroups: number; categories: number; ads: number; employees: number } }>('POST', '/api/store/setup/clear-sample', body, auth);

  /** 하루 영업을 흉내 낸다: 개점 · 현금 결제 · 반품 · 주방 표 · 시재 · 승인 요청 · 회원 적립 · 근태 · 원격 전송 대기 */
  const runTestDay = async () => {
    expect((await call('POST', '/api/day/open', { openCash: 50_000 }, staff)).status).toBe(200);
    const boot = (await call<{ products: { productId: string; price: number; stationCode: string }[] }>('GET', '/api/store/bootstrap')).data;
    const hot = boot.products.find((p) => p.stationCode === 'HOT')!;
    const paid = await call<{ receipt: { receiptId: string } }>(
      'POST',
      '/api/checkout',
      { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: hot.productId, qty: 2 }], tenders: [{ tenderKind: 'CASH', amount: hot.price * 2, cashReceived: hot.price * 2 }] },
      staff,
    );
    expect(paid.status).toBe(200);
    expect((await call('POST', `/api/receipts/${paid.data.receipt.receiptId}/refund`, { reason: 'test' }, staff)).status).toBe(200);
    expect((await call('POST', '/api/orders/submit', { tableId: 'T01', lines: [{ productId: hot.productId, qty: 1 }] }, staff)).status).toBe(200);
    expect((await call('POST', '/api/cash-io', { ioType: 'IN', amount: 10_000, reason: 'test' }, staff)).status).toBe(200);
    expect((await call('POST', '/api/approvals/request', { kind: 'DISCOUNT', title: 'test', amount: 1000 }, staff)).status).toBe(200);
    const member = hub.domain.registerOrUpdateMember({ phone: '01012345678', name: 'Test' });
    hub.domain.adjustMemberBalance({ memberId: (member as { memberId: string }).memberId, kind: 'POINT', delta: 500, memo: 'test' });
    hub.domain.clockAttendance({ empNo: '0001', action: 'IN', bypassPin: true });
    opened.sqlite
      .prepare("insert into sync_outbox (event_id, target, event_type, payload_json, created_at) values ('EVT-TEST', 'REMOTE_VIEWER', 'SALE', '{}', ?)")
      .run(new Date().toISOString());
  };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(dbDir, { recursive: true });
    opened = openLiteDb(dbFile);
    initializeStoreIfEmpty(opened, { storeName: 'Sample Store', country: 'KR', seedSampleCatalog: true, memberEnabled: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', OWNER);
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('새 샘플 매장: 처음 설정이 아직이고 샘플 메뉴가 그대로 있다 (아무것도 자동으로 지우지 않는다)', async () => {
    const st = await status();
    expect(st.completedAt).toBeNull();
    expect(st.autoOpen).toBe(true);
    expect(st.mainPc).toBe(true);
    expect(st.sample).toEqual({ categories: KTTEOK_CATEGORIES.length, optionGroups: KTTEOK_OPTION_GROUPS.length, products: KTTEOK_PRODUCTS.length, ads: SAMPLE_ADS, employees: 2 });
    expect(st.tableCount).toBe(12);
    // 세션 없이는 상태도 못 본다
    expect((await call('GET', '/api/store/setup/status')).status).toBe(401);
  });

  it('거래가 있으면 샘플 메뉴를 지우지 않는다', async () => {
    await runTestDay();
    for (const t of ALL_RESET_TABLES) expect(rows(opened, t), t).toBeGreaterThan(0);
    const st = await status();
    expect(st.autoOpen).toBe(false); // 거래가 생긴 매장에는 저절로 띄우지 않는다
    const res = await clearSample(OWNER);
    expect(`${res.status} ${res.data.code}`).toBe('409 HAS_TRANSACTIONS');
    expect(rows(opened, 'products')).toBe(KTTEOK_PRODUCTS.length);
  });

  it('초기화는 세션 · [설정] 권한 · PIN 재확인 · 메인 PC · 영업 마감 상태를 모두 요구한다', async () => {
    expect((await reset(OWNER, {})).status).toBe(401);
    expect((await reset({ empNo: '0001', pin: '999999' })).status).toBe(401);
    // 매니저는 [설정] 메뉴 권한이 없다
    const mgr = await reset(MANAGER);
    expect(`${mgr.status} ${mgr.data.code}`).toBe('403 FORBIDDEN');
    // 같은 공유기의 다른 PC(태블릿 등)에서 온 요청
    const remote = await hub.app.inject({
      method: 'POST',
      url: '/api/store/setup/reset-transactions',
      payload: OWNER,
      headers: admin,
      remoteAddress: '192.168.0.77',
    });
    expect(`${remote.statusCode} ${(remote.json() as { code: string }).code}`).toBe('403 MAIN_PC_ONLY');
    const open = await reset(OWNER);
    expect(`${open.status} ${open.data.code}`).toBe('409 BUSINESS_DAY_OPEN');
    // 거절된 동안 아무것도 지워지지 않았다
    for (const t of ALL_RESET_TABLES) expect(rows(opened, t), t).toBeGreaterThan(0);
  });

  it('2-PC 로 연결되어 있으면 거절한다 (먼저 연결 해제)', async () => {
    updateSyncState(opened.sqlite, { linked: true, side: 'MAIN' });
    try {
      const r1 = await reset(OWNER);
      expect(`${r1.status} ${r1.data.code}`).toBe('409 SYNC_LINKED');
      const r2 = await clearSample(OWNER);
      expect(`${r2.status} ${r2.data.code}`).toBe('409 SYNC_LINKED');
      expect((await status()).autoOpen).toBe(false);
    } finally {
      updateSyncState(opened.sqlite, { linked: false, side: null });
    }
  });

  it('마감 뒤 초기화: 백업을 먼저 만들고 거래 테이블을 모두 비운다 — 리포트 · 마감 집계가 0, 메뉴 · 사원 · 설정 · 테이블은 남는다', async () => {
    expect((await call('DELETE', `/api/orders/${(opened.sqlite.prepare("select ticket_id from order_tickets where status = 'OPEN'").get() as { ticket_id: string }).ticket_id}`, undefined, staff)).status).toBe(200);
    expect((await call('POST', '/api/day/close', { closeCash: 0 }, staff)).status).toBe(200);
    const before = {
      products: rows(opened, 'products'),
      employees: rows(opened, 'employees'),
      tables: rows(opened, 'dining_tables'),
      stations: rows(opened, 'kitchen_stations'),
      printers: rows(opened, 'printers'),
      storeName: hub.domain.getSettings().storeName,
    };
    const saleDate = hub.domain.getCurrentSaleDate();

    const res = await reset(OWNER);
    expect(res.status).toBe(200);
    expect(res.data.backupFile).toBeTruthy();
    expect(path.dirname(res.data.backupFile!)).toBe(path.join(dbDir, 'backup'));
    expect(fs.existsSync(res.data.backupFile!)).toBe(true);
    // 백업에는 지우기 전 거래가 남아 있다
    const bak = openLiteDb(res.data.backupFile!);
    try {
      expect(rows(bak, 'sale_receipts')).toBeGreaterThan(0);
    } finally {
      bak.close();
    }

    for (const t of RESET_TRANSACTION_TABLES) expect(rows(opened, t), t).toBe(0);
    // 회원 · 근태는 고르지 않았으니 남는다
    expect(rows(opened, 'members')).toBe(1);
    expect(rows(opened, 'attendance_logs')).toBe(1);
    expect((await call<unknown[]>('GET', '/api/approvals', undefined, staff)).data).toEqual([]);

    const close = (await call<{ dayStatus: string; receiptCount: number; grossSales: number; netSales: number; refundTotal: number; cashInTotal: number; expectedDrawerCash: number }>(
      'GET',
      '/api/day/close-summary',
      undefined,
      staff,
    )).data;
    expect(close).toMatchObject({ dayStatus: 'UNOPENED', receiptCount: 0, grossSales: 0, netSales: 0, refundTotal: 0, cashInTotal: 0, expectedDrawerCash: 0 });
    const report = (await call<{ summary: { receiptCount: number; grossSales: number; netSales: number; refundTotal: number }; receipts: unknown[] }>(
      'GET',
      `/api/reports/sales?fromDate=${saleDate}&toDate=${saleDate}`,
      undefined,
      admin,
    )).data;
    expect(report.summary).toMatchObject({ receiptCount: 0, grossSales: 0, netSales: 0, refundTotal: 0 });
    expect(report.receipts).toEqual([]);

    expect({
      products: rows(opened, 'products'),
      employees: rows(opened, 'employees'),
      tables: rows(opened, 'dining_tables'),
      stations: rows(opened, 'kitchen_stations'),
      printers: rows(opened, 'printers'),
      storeName: hub.domain.getSettings().storeName,
    }).toEqual(before);
    const audit = opened.sqlite.prepare("select actor_name, summary from audit_logs where action_code = 'STORE_RESET_TRANSACTIONS'").all() as { actor_name: string; summary: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toContain(path.basename(res.data.backupFile!));

    // 다음 개점은 깨끗하게 새로 시작한다
    expect((await call('POST', '/api/day/open', { openCash: 0 }, staff)).status).toBe(200);
    expect((await call('POST', '/api/day/close', { closeCash: 0 }, staff)).status).toBe(200);
  });

  it('회원 · 근태를 고르면 함께 지운다', async () => {
    const res = await reset({ ...OWNER, includeMembers: true, includeAttendance: true });
    expect(res.status).toBe(200);
    for (const t of ALL_RESET_TABLES) expect(rows(opened, t), t).toBe(0);
  });

  it('거래가 없으면 샘플 메뉴를 지운다 — 점주가 만든 상품은 남기고 샘플 옵션 연결만 뗀다', async () => {
    const sampleCat = KTTEOK_CATEGORIES[0]!.categoryId;
    const sampleGroup = KTTEOK_OPTION_GROUPS[0]!.groupId;
    opened.sqlite
      .prepare("insert into products (product_id, code, category_id, name, price, option_group_ids_json) values ('PRD-MINE', 'M001', ?, 'Mine', 5000, ?)")
      .run(sampleCat, JSON.stringify([sampleGroup, 'GRP-MINE']));
    const versionBefore = hub.domain.getSettings().configVersion;
    // 캐셔 1002 는 PIN 을 바꿔 매장에서 쓰는 사원으로 만든다 → 남아야 한다. 매니저 1001 은 기본 PIN 그대로 → 지운다
    opened.sqlite.prepare("update employees set pin_hash = ? where emp_no = '1002'").run(hashPin('482915'));

    const res = await clearSample(OWNER);
    expect(res.status).toBe(200);
    expect(res.data.removed).toEqual({ products: KTTEOK_PRODUCTS.length, optionGroups: KTTEOK_OPTION_GROUPS.length, categories: KTTEOK_CATEGORIES.length - 1, ads: SAMPLE_ADS, employees: 1 });
    expect(countSampleCatalog(opened)).toEqual({ categories: 1, optionGroups: 0, products: 0, ads: 0, employees: 0 });
    expect(opened.sqlite.prepare('select emp_no from employees order by emp_no').all()).toEqual([{ emp_no: '0001' }, { emp_no: '1002' }]);
    const mine = opened.sqlite.prepare("select category_id, option_group_ids_json from products where product_id = 'PRD-MINE'").get() as { category_id: string; option_group_ids_json: string };
    expect(mine.category_id).toBe(sampleCat);
    expect(JSON.parse(mine.option_group_ids_json)).toEqual(['GRP-MINE']);
    expect(rows(opened, 'categories')).toBe(1);
    // 광고는 비고(샘플 기본값으로 되살아나지 않는다), 운영 설정은 남는다
    const ads = hub.domain.getAdsConfig();
    expect([ads.cdpSlides.length, ads.toIdleSlides.length, ads.menuBanners.length]).toEqual([0, 0, 0]);
    expect(rows(opened, 'kitchen_stations')).toBe(3);
    expect(rows(opened, 'dining_tables')).toBe(12);
    expect(hub.domain.getSettings().configVersion).toBeGreaterThan(versionBefore);
    // 두 번 해도 안전하다
    expect((await clearSample(OWNER)).data.removed).toEqual({ products: 0, optionGroups: 0, categories: 0, ads: 0, employees: 0 });
  });

  it('처음 설정 마침 표시는 DB 에 남고, 다시 열어도 그대로다', async () => {
    expect((await call('POST', '/api/store/setup/complete', {}, {})).status).toBe(401);
    const done = await call<{ completedAt: string }>('POST', '/api/store/setup/complete', { skipped: false }, admin);
    expect(done.status).toBe(200);
    const st = await status();
    expect(st.completedAt).toBe(done.data.completedAt);
    expect(st.autoOpen).toBe(false);
    expect(count(opened, "select count(*) as n from audit_logs where action_code = 'SETUP_WIZARD_DONE'")).toBe(1);

    const again = openLiteDb(dbFile);
    try {
      expect((again.sqlite.prepare("select setup_completed_at as v from store_settings where id = 'MAIN'").get() as { v: string }).v).toBe(done.data.completedAt);
    } finally {
      again.close();
    }
  });
});

describe('빈 매장으로 시작 (설치 파일 [빈 매장으로 시작] = cleanStart)', () => {
  for (const country of ['KR', 'ID'] as const) {
    it(`${country}: 샘플 메뉴 · 샘플 사원 · 가짜 연락처 · K-Tteok 광고/안내문 없이, 쓰는 데 필요한 것만 둔다`, () => {
      const db = openLiteDb(':memory:');
      try {
        initializeStoreIfEmpty(db, { storeName: 'My Store', country, seedSampleCatalog: false, cleanStart: true });
        const s = db.sqlite.prepare("select * from store_settings where id = 'MAIN'").get() as Record<string, string | number | null>;
        expect([s.biz_no, s.phone, s.address]).toEqual(['', '', '']);
        expect(s.tax_preset_id).toBe(getCountryProfile(country).defaultTaxPresetId);
        expect(s.setup_completed_at).toBeNull();
        expect(String(s.cdp_idle_message)).not.toContain('K-Tteok');
        const ads = JSON.parse(String(s.ads_config_json)) as { cdpSlides: unknown[]; toIdleSlides: unknown[]; menuBanners: unknown[] };
        expect([ads.cdpSlides, ads.toIdleSlides, ads.menuBanners]).toEqual([[], [], []]);
        const to = JSON.parse(String(s.table_order_config_json)) as { beforeOrderNoticeYn: boolean; beforeOrderNoticeBody: string };
        expect(to.beforeOrderNoticeYn).toBe(false);
        expect(to.beforeOrderNoticeBody).toBe('');
        expect(countSampleCatalog(db)).toEqual({ categories: 0, optionGroups: 0, products: 0, ads: 0, employees: 0 });
        expect(['categories', 'option_groups', 'products', 'dining_tables'].map((t) => rows(db, t))).toEqual([0, 0, 0, 0]);
        // 점주만 · 역할 3종 · 출력 양식 4종 · 기본 주방(HOT, 프린터 없이 KDS 로) · 영수증 프린터 1대(Windows 기본 프린터)
        expect(db.sqlite.prepare('select emp_no from employees').all()).toEqual([{ emp_no: '0001' }]);
        expect(rows(db, 'roles')).toBe(3);
        expect(rows(db, 'print_templates')).toBe(4);
        expect(db.sqlite.prepare('select station_code, is_default, printer_id from kitchen_stations').all()).toEqual([{ station_code: 'HOT', is_default: 1, printer_id: null }]);
        expect(db.sqlite.prepare('select kind, address from printers').all()).toEqual([{ kind: 'RECEIPT', address: '' }]);
        for (const t of ALL_RESET_TABLES.filter((x) => x !== 'sync_outbox')) expect(rows(db, t), t).toBe(0);
      } finally {
        db.close();
      }
    });
  }

  it('cleanStart 를 주지 않은 예전 시드(테스트 · 도구)는 그대로다', () => {
    const db = openLiteDb(':memory:');
    try {
      initializeStoreIfEmpty(db, { storeName: 'Legacy', country: 'KR', seedSampleCatalog: false });
      expect(rows(db, 'employees')).toBe(3);
      expect(rows(db, 'dining_tables')).toBe(12);
      expect(rows(db, 'kitchen_stations')).toBe(3);
      expect(rows(db, 'products')).toBe(0);
    } finally {
      db.close();
    }
  });

  it('빈 매장 허브: 마법사가 저절로 뜨고, 메모리 DB 에서는 백업 없이 초기화된다', async () => {
    const db = openLiteDb(':memory:');
    initializeStoreIfEmpty(db, { storeName: 'My Store', country: 'KR', seedSampleCatalog: false, cleanStart: true });
    const hub = await startLiteHubServer({ openedDb: db, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    try {
      const admin = await adminSessionHeaders(hub);
      const st = (await hub.app.inject({ method: 'GET', url: '/api/store/setup/status', headers: admin })).json() as SetupStatus;
      expect(st.autoOpen).toBe(true);
      expect(st.sample).toEqual({ categories: 0, optionGroups: 0, products: 0, ads: 0, employees: 0 });
      expect(st.tableCount).toBe(0);
      const res = await hub.app.inject({ method: 'POST', url: '/api/store/setup/reset-transactions', headers: admin, payload: OWNER });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { backupFile: string | null }).backupFile).toBeNull();
    } finally {
      await hub.close();
      db.close();
    }
  });
});

describe('예전 DB 열기', () => {
  it('처음 설정 열이 없던 DB 는 열을 더하고, 이미 쓰던 매장이라 마친 것으로 본다', () => {
    const dir = path.join(WORK, 'legacy-db');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'old.sqlite');
    const db = openLiteDb(file);
    initializeStoreIfEmpty(db, { storeName: 'Old Store', country: 'KR', seedSampleCatalog: true });
    db.sqlite.exec('ALTER TABLE store_settings DROP COLUMN setup_completed_at');
    const updatedAt = (db.sqlite.prepare("select updated_at as v from store_settings where id = 'MAIN'").get() as { v: string }).v;
    db.close();

    const reopened = openLiteDb(file);
    try {
      expect((reopened.sqlite.prepare("select setup_completed_at as v from store_settings where id = 'MAIN'").get() as { v: string }).v).toBe(updatedAt);
    } finally {
      reopened.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
