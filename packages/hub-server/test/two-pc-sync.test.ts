import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChanges, initializeStoreIfEmpty, installSyncTriggers, openLiteDb, readChanges, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

type Auth = Record<string, string>;
interface Reply<T> {
  status: number;
  data: T;
}

/** 2-PC 분리 동기화 (docs/03-two-pc-sync.md): 메인 계산대 허브 ↔ 관리자+DB 허브, 각자 DB */
describe('2-PC 분리 동기화 — 메인 계산대 ↔ 관리자 PC', () => {
  let mainDb: OpenedLiteDb;
  let adminDb: OpenedLiteDb;
  let main: RunningHubServer;
  let admin: RunningHubServer;
  let mainPort = 0;
  let mainAdminWeb: Auth;
  let adminWeb: Auth;
  let mainOwner: Auth;
  // 두 PC 의 사진 폴더 (메모리 DB 면 기본 폴더를 같이 쓰게 되므로 따로 준다)
  const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-two-pc-test');
  const MAIN_MEDIA = path.join(WORK, 'main-media');
  const ADMIN_MEDIA = path.join(WORK, 'admin-media');
  /** 관리자 PC 가 메인을 다시 찾을 때 보이는 계산대들 (가짜 계산대 시험용) */
  let fakeMains: { url: string; hubUid: string; storeName: string }[] = [];
  /** 메인으로 넘긴 요청의 응답을 이 횟수만큼 버리고 시간 초과처럼 만든다 (메인은 처리했지만 관리자 PC 가 못 받은 상황) */
  let dropForwardResponses = 0;
  let forwardAttempts: string[] = [];
  const lossyFetch: typeof fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const forwardId = headers['x-poscraft-forward-id'];
    const res = await fetch(input, init);
    if (forwardId) {
      forwardAttempts.push(forwardId);
      if (dropForwardResponses > 0) {
        dropForwardResponses -= 1;
        await res.text();
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      }
    }
    return res;
  };

  const startMain = async (port = 0) =>
    startLiteHubServer({
      openedDb: mainDb,
      host: '127.0.0.1',
      port,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      installRole: 'MAIN_POS_ONLY',
      mediaDir: MAIN_MEDIA,
    });
  const startAdmin = async () =>
    startLiteHubServer({
      openedDb: adminDb,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      installRole: 'ADMIN_DB_ONLY',
      mediaDir: ADMIN_MEDIA,
      // 주고받기는 테스트가 직접 부른다 (hub.syncNow)
      syncTestHooks: { syncIntervalMs: 60 * 60 * 1000, discoverMains: async () => fakeMains, fetchImpl: lossyFetch },
    });

  const call = async <T = Record<string, unknown>>(hub: RunningHubServer, method: string, path: string, body?: unknown, auth: Auth = {}): Promise<Reply<T>> => {
    const res = await fetch(`http://127.0.0.1:${hub.port}${path}`, {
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
  const login = async (hub: RunningHubServer, empNo: string, pin: string): Promise<Auth> => {
    const r = await call<{ sessionToken: string }>(hub, 'POST', '/api/auth/login', { empNo, pin });
    expect(r.status).toBe(200);
    return { authorization: `Bearer ${r.data.sessionToken}` };
  };
  const one = <T>(db: OpenedLiteDb, sql: string, ...args: unknown[]) => db.sqlite.prepare(sql).get(...args) as T;
  /** 결제 설정 안의 이 허브 식별값 — PC 마다 따로다 */
  const hubUidOf = (db: OpenedLiteDb) => (JSON.parse(one<{ j: string }>(db, 'select payment_config_json as j from store_settings').j) as { hubUid?: string }).hubUid;
  const count = (db: OpenedLiteDb, table: string) => one<{ n: number }>(db, `select count(*) as n from ${table}`).n;
  const product = (db: OpenedLiteDb, id: string) =>
    one<{ product_id: string; category_id: string; name: string; price: number; sold_out_yn: number }>(db, 'select * from products where product_id = ?', id);
  const sale = async (hub: RunningHubServer, auth: Auth, productId: string, price: number) => {
    const r = await call<{ receipt: { receiptId: string; totalAmount: number } }>(
      hub,
      'POST',
      '/api/checkout',
      { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId, qty: 1 }], tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: price }] },
      auth,
    );
    expect(r.status).toBe(200);
    return r.data.receipt;
  };
  let p1: { product_id: string; price: number };
  let p2: { product_id: string; price: number };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    mainDb = openLiteDb(':memory:');
    initializeStoreIfEmpty(mainDb, { storeName: 'Main Store', country: 'KR', seedSampleCatalog: true, memberEnabled: true });
    adminDb = openLiteDb(':memory:');
    initializeStoreIfEmpty(adminDb, { storeName: 'Fresh Admin PC', country: 'KR', seedSampleCatalog: false });
    main = await startMain();
    mainPort = main.port;
    admin = await startAdmin();
    mainAdminWeb = await adminSessionHeaders(main);
    adminWeb = await adminSessionHeaders(admin);
    mainOwner = await login(main, '0001', '000000');
    const rows = mainDb.sqlite.prepare("select product_id, price from products where active_yn = 1 and price > 0 order by product_id limit 2").all() as typeof p1[];
    [p1, p2] = [rows[0]!, rows[1]!];
    // 연결하기 전부터 메인에서 영업하던 매장
    expect((await call(main, 'POST', '/api/day/open', { openCash: 100_000 }, mainOwner)).status).toBe(200);
    await sale(main, mainOwner, p1.product_id, p1.price);
  });

  afterAll(async () => {
    await admin.close();
    await main.close();
    adminDb.close();
    mainDb.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('연결 전: 상태는 "연결 안 됨", 메인의 동기화 자료는 열쇠 없이 못 가져간다', async () => {
    const st = await call<{ role: string; linked: boolean }>(admin, 'GET', '/api/sync/status');
    expect(st.data).toMatchObject({ role: 'ADMIN_DB_ONLY', linked: false });
    expect((await call(main, 'GET', '/api/sync/snapshot')).status).toBe(401);
    expect((await call(main, 'GET', '/api/sync/changes?after=0', undefined, { 'x-poscraft-sync-token': 'guess' })).status).toBe(401);
    // 역할이 다른 PC 에서는 쓰지 않는다
    expect((await call(main, 'POST', '/api/sync/connect', { mainUrl: 'x', empNo: '0001', pin: '000000' }, mainAdminWeb)).status).toBe(409);
  });

  it('통합 설치(계산대+관리자+DB) PC 에는 관리자 PC 를 붙일 수 없다 — 무엇을 해야 하는지 알려 주고 양쪽 다 그대로 둔다', async () => {
    const soloDb = openLiteDb(':memory:');
    initializeStoreIfEmpty(soloDb, { storeName: 'All In One Store', country: 'KR', seedSampleCatalog: true });
    const solo = await startLiteHubServer({ openedDb: soloDb, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, installRole: 'ALL_IN_ONE' });
    try {
      const soloUrl = `http://127.0.0.1:${solo.port}`;
      const adminProductsBefore = count(adminDb, 'products');
      // 맞는 PIN 이어도 연결되지 않는다
      const r = await call<{ code: string; message: string }>(admin, 'POST', '/api/sync/connect', { mainUrl: soloUrl, empNo: '0001', pin: '000000' }, adminWeb);
      expect(r.status).toBe(409);
      expect(r.data.code).toBe('SYNC_TARGET_NOT_MAIN');
      // "어느 PC 가 왜 안 되고, 어떻게 하면 되는지"를 말한다
      expect(r.data.message).toContain(soloUrl);
      expect(r.data.message).toContain('2-PC 메인 계산대');
      expect((await call<{ linked: boolean }>(admin, 'GET', '/api/sync/status')).data.linked).toBe(false);
      expect(count(adminDb, 'products')).toBe(adminProductsBefore);
      expect((await call<{ linked: boolean }>(solo, 'GET', '/api/sync/status')).data.linked).toBe(false);
    } finally {
      await solo.close();
      soloDb.close();
    }
  });

  it('관리자 PC 연결: 틀린 PIN 은 거절, 맞는 PIN 이면 메인의 자료(메뉴·매출 이력)로 채워진다', async () => {
    const mainUrl = `http://127.0.0.1:${main.port}`;
    const adminUid = hubUidOf(adminDb);
    const wrong = await call<{ code: string }>(admin, 'POST', '/api/sync/connect', { mainUrl, empNo: '0001', pin: '999999' }, adminWeb);
    expect(wrong.status).toBe(401);
    expect((await call<{ linked: boolean }>(admin, 'GET', '/api/sync/status')).data.linked).toBe(false);
    // 관리자 웹 로그인이 없으면 연결할 수 없다
    expect((await call(admin, 'POST', '/api/sync/connect', { mainUrl, empNo: '0001', pin: '000000' })).status).toBe(401);

    const ok = await call<{ linked: boolean; side: string; peerUrl: string }>(admin, 'POST', '/api/sync/connect', { mainUrl, empNo: '0001', pin: '000000' }, adminWeb);
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ linked: true, side: 'ADMIN', peerUrl: mainUrl });
    expect(one<{ store_name: string }>(adminDb, 'select store_name from store_settings').store_name).toBe('Main Store');
    expect(count(adminDb, 'products')).toBe(count(mainDb, 'products'));
    expect(count(adminDb, 'sale_receipts')).toBe(1);
    // 결제 설정은 메인 것을 받지만, 그 안의 허브 식별값은 각 PC 것이 남는다 (기기들이 관리자 PC 를 메인으로 착각하지 않게)
    expect(hubUidOf(adminDb)).toBe(adminUid);
    expect(hubUidOf(adminDb)).not.toBe(hubUidOf(mainDb));
    expect((await call<{ linked: boolean; side: string }>(main, 'GET', '/api/sync/status')).data).toMatchObject({ linked: true, side: 'MAIN' });
    // 관리자 웹 계정은 각 PC 따로 — 연결한 사람의 관리자 PC 로그인은 그대로다
    expect((await call(admin, 'GET', '/api/admin/session', undefined, adminWeb)).status).toBe(200);
  });

  it('연결된 동안 메인에서는 설정·메뉴·사원·테이블을 고칠 수 없다 (관리자 PC 에서 수정)', async () => {
    const s = await call<{ code: string; message: string }>(main, 'PATCH', '/api/store/settings', { storeName: 'Edited On Main' }, mainAdminWeb);
    expect(s.status).toBe(409);
    expect(s.data.code).toBe('SYNC_READONLY_MAIN');
    const cur = product(mainDb, p1.product_id);
    const prod = await call<{ code: string }>(main, 'POST', '/api/catalog/products', { productId: cur.product_id, categoryId: cur.category_id, name: cur.name, price: 1 }, mainAdminWeb);
    expect(prod.data.code).toBe('SYNC_READONLY_MAIN');
    expect(product(mainDb, p1.product_id).price).toBe(p1.price);
    expect((await call(main, 'DELETE', '/api/tables/T01', undefined, mainAdminWeb)).status).toBe(409);
    // 백업 폴더는 PC 마다 다르다 — 연결된 메인에서도 자기 백업 폴더는 바꿀 수 있다
    expect((await call(main, 'PATCH', '/api/store/settings', { backupDir: 'D:/main-pc-backup' }, mainAdminWeb)).status).toBe(200);
    expect(one<{ active_yn: number }>(mainDb, "select active_yn from dining_tables where table_id = 'T01'").active_yn).toBe(1);
  });

  it('관리자 PC 의 설정·메뉴 변경이 메인으로 가고, 메인의 기기들이 새로 읽도록 설정 버전이 오른다', async () => {
    const versionBefore = one<{ v: number }>(mainDb, 'select config_version as v from store_settings').v;
    const mainUid = hubUidOf(mainDb);
    expect((await call(admin, 'PATCH', '/api/store/settings', { storeName: 'Store From Admin' }, adminWeb)).status).toBe(200);
    const cur = product(adminDb, p1.product_id);
    expect((await call(admin, 'POST', '/api/catalog/products', { productId: cur.product_id, categoryId: cur.category_id, name: cur.name, price: cur.price + 500 }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    expect(one<{ store_name: string }>(mainDb, 'select store_name from store_settings').store_name).toBe('Store From Admin');
    expect(product(mainDb, p1.product_id).price).toBe(p1.price + 500);
    expect(one<{ v: number }>(mainDb, 'select config_version as v from store_settings').v).toBeGreaterThan(versionBefore);
    expect(hubUidOf(mainDb)).toBe(mainUid);
    expect(one<{ d: string }>(mainDb, 'select backup_dir as d from store_settings').d).toBe('D:/main-pc-backup');
    // 변경로그는 양쪽에 합쳐진다
    expect(one<{ n: number }>(mainDb, "select count(*) as n from audit_logs where summary like '%Store From Admin%' or action_code = 'PRODUCT_UPSERT' or action_code like 'PRODUCT%'").n).toBeGreaterThan(0);
    p1 = { ...p1, price: p1.price + 500 };
  });

  it('메인의 매출 · 품절이 관리자 PC 로 오고, 같은 상품을 양쪽에서 동시에 바꿔도 가격(관리자)과 품절(메인)이 함께 남는다', async () => {
    await sale(main, mainOwner, p2.product_id, p2.price);
    // 메인에서 품절, 그사이 관리자 PC 에서 같은 상품의 가격 수정 (아직 주고받기 전)
    expect((await call(main, 'PATCH', `/api/catalog/products/${p2.product_id}/sold-out`, { soldOutYn: true, actorName: 'POS', source: 'POS' })).status).toBe(200);
    const cur = product(adminDb, p2.product_id);
    expect((await call(admin, 'POST', '/api/catalog/products', { productId: cur.product_id, categoryId: cur.category_id, name: cur.name, price: cur.price + 100 }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    for (const db of [mainDb, adminDb]) {
      expect(product(db, p2.product_id)).toMatchObject({ price: p2.price + 100, sold_out_yn: 1 });
    }
    expect(count(adminDb, 'sale_receipts')).toBe(count(mainDb, 'sale_receipts'));
    expect(count(adminDb, 'payments')).toBe(count(mainDb, 'payments'));
  });

  it('옵션 항목 품절(메인)과 옵션 그룹 수정(관리자 PC)이 함께 남는다', async () => {
    const og = one<{ group_id: string; name: string; items_json: string }>(mainDb, "select group_id, name, items_json from option_groups where items_json like '%itemId%' limit 1");
    const items = JSON.parse(og.items_json) as { itemId: string; name: string; extraPrice: number }[];
    const target = items[0]!;
    expect((await call(main, 'PATCH', `/api/catalog/option-groups/${og.group_id}/items/${target.itemId}/sold-out`, { soldOutYn: true })).status).toBe(200);
    const edited = await call(
      admin,
      'POST',
      '/api/catalog/option-groups',
      { groupId: og.group_id, name: `${og.name} (2PC)`, items: items.map(({ itemId, name, extraPrice }) => ({ itemId, name, extraPrice })) },
      adminWeb,
    );
    expect(edited.status).toBe(200);
    await admin.syncNow();
    for (const db of [mainDb, adminDb]) {
      const row = one<{ name: string; items_json: string }>(db, 'select name, items_json from option_groups where group_id = ?', og.group_id);
      expect(row.name).toBe(`${og.name} (2PC)`);
      expect((JSON.parse(row.items_json) as { itemId: string; soldOutYn?: boolean }[]).find((i) => i.itemId === target.itemId)?.soldOutYn).toBe(true);
    }
  });

  it('PIN: 메인 PC 에서 바꾼 PIN 과 관리자 PC 에서 바꾼 PIN 이 서로 전해진다 (나중에 바꾼 쪽이 이긴다)', async () => {
    expect((await call(main, 'POST', '/api/auth/change-pin', { empNo: '1002', currentPin: '222222', newPin: '730618' })).status).toBe(200);
    const emp1001 = one<{ employee_id: string; name: string; role_id: string }>(adminDb, "select employee_id, name, role_id from employees where emp_no = '1001'");
    expect((await call(admin, 'POST', '/api/employees', { employeeId: emp1001.employee_id, empNo: '1001', name: emp1001.name, roleId: emp1001.role_id, pin: '905173' }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    const pin = (db: OpenedLiteDb, empNo: string) => one<{ pin_hash: string }>(db, 'select pin_hash from employees where emp_no = ?', empNo).pin_hash;
    expect(pin(adminDb, '1002')).toBe(pin(mainDb, '1002'));
    expect(pin(mainDb, '1001')).toBe(pin(adminDb, '1001'));
    await login(main, '1001', '905173');
    // 관리자 PC 는 계산대 로그인을 받지 않는다 — 1002 의 새 PIN 은 위에서 해시로 맞춰 봤다
  });

  it('관리자 PC 에서는 주문·결제를 받지 않고, 회원 등록 · 품절은 메인으로 넘겨 처리한다', async () => {
    // 관리자 PC 허브는 계산대 로그인 · 주문 API 자체를 받지 않는다 (기기는 메인 계산대에만 붙는다)
    const order = await call<{ code: string }>(admin, 'POST', '/api/orders/submit', { tableId: 'T03', lines: [{ productId: p1.product_id, qty: 1 }] });
    expect(order.status).toBe(409);
    expect(order.data.code).toBe('ADMIN_PC_NO_DEVICES');

    const member = await call<{ memberId: string }>(admin, 'POST', '/api/members', { phone: '010-5555-0101', name: 'Two PC', consentPrivacy: true }, adminWeb);
    expect(member.status).toBe(200);
    expect(one<{ n: number }>(mainDb, "select count(*) as n from members where phone like '%5555%0101%'").n).toBe(1);
    expect(one<{ n: number }>(adminDb, "select count(*) as n from members where phone like '%5555%0101%'").n).toBe(1);

    expect((await call(admin, 'PATCH', `/api/catalog/products/${p1.product_id}/sold-out`, { soldOutYn: true, actorName: 'Admin web', source: 'WEB' }, adminWeb)).status).toBe(200);
    expect(product(mainDb, p1.product_id).sold_out_yn).toBe(1);
    expect(product(adminDb, p1.product_id).sold_out_yn).toBe(1);
    // 사장님앱 외부 접속은 메인 계산대 PC 에서
    expect((await call<{ code: string }>(admin, 'PUT', '/api/external-access', { auth: { empNo: '0001', pin: '000000' }, mode: 'OFF' })).data.code).toBe('SYNC_MAIN_PC_ONLY');
  });

  it('넘긴 요청의 응답을 못 받으면 같은 번호로 다시 보내고, 메인은 한 번만 처리한다 (회원 포인트가 두 번 들어가지 않는다)', async () => {
    const m = one<{ member_id: string; points: number }>(mainDb, "select member_id, points from members where phone like '%5555%0101%'");
    dropForwardResponses = 2;
    forwardAttempts = [];
    const r = await call(admin, 'POST', `/api/members/${m.member_id}/adjust`, { kind: 'POINT', delta: 300, memo: 'two-pc retry' }, adminWeb);
    expect(r.status).toBe(200);
    // 세 번 보냈고(앞의 두 번은 응답을 잃음) 모두 같은 번호다
    expect(forwardAttempts.length).toBe(3);
    expect(new Set(forwardAttempts).size).toBe(1);
    expect(one<{ points: number }>(mainDb, 'select points from members where member_id = ?', m.member_id).points).toBe(m.points + 300);
    // 따로 누른 두 번째 조정은 새 번호라 그대로 처리된다
    expect((await call(admin, 'POST', `/api/members/${m.member_id}/adjust`, { kind: 'POINT', delta: 50, memo: 'second' }, adminWeb)).status).toBe(200);
    expect(one<{ points: number }>(mainDb, 'select points from members where member_id = ?', m.member_id).points).toBe(m.points + 350);
  });

  it('끝까지 응답을 못 받으면 "꺼져 있음"이 아니라 "처리됐는지 확인 필요"로 알린다', async () => {
    const m = one<{ member_id: string; points: number }>(mainDb, "select member_id, points from members where phone like '%5555%0101%'");
    dropForwardResponses = 3;
    const r = await call<{ code: string }>(admin, 'POST', `/api/members/${m.member_id}/adjust`, { kind: 'POINT', delta: 10, memo: 'lost' }, adminWeb);
    expect(r.status).toBe(504);
    expect(r.data.code).toBe('SYNC_FORWARD_UNCERTAIN');
    // 메인은 첫 번에 처리했고, 같은 번호의 재전송은 다시 처리하지 않았다
    expect(one<{ points: number }>(mainDb, 'select points from members where member_id = ?', m.member_id).points).toBe(m.points + 10);
    dropForwardResponses = 0;
  });

  it('관리자 PC 의 상품 저장에 품절 값이 있으면 메인의 품절로 넘긴다 (새 상품도 먼저 보낸 뒤)', async () => {
    const cur = product(adminDb, p2.product_id);
    const before = product(mainDb, p2.product_id).sold_out_yn;
    const target = before === 1 ? 0 : 1;
    const r = await call(admin, 'POST', '/api/catalog/products', { productId: cur.product_id, categoryId: cur.category_id, name: cur.name, price: cur.price, soldOutYn: target === 1 }, adminWeb);
    expect(r.status).toBe(200);
    expect(product(mainDb, p2.product_id).sold_out_yn).toBe(target);
    expect(product(adminDb, p2.product_id).sold_out_yn).toBe(target);
    const created = await call(admin, 'POST', '/api/catalog/products', { categoryId: cur.category_id, name: 'Two PC New Sold Out', price: 3000, soldOutYn: true }, adminWeb);
    expect(created.status).toBe(200);
    const newId = one<{ id: string }>(adminDb, "select product_id as id from products where name = 'Two PC New Sold Out'").id;
    expect(product(mainDb, newId).sold_out_yn).toBe(1);
    // 되돌려 둔다
    expect((await call(admin, 'PATCH', `/api/catalog/products/${p2.product_id}/sold-out`, { soldOutYn: before === 1, source: 'WEB' }, adminWeb)).status).toBe(200);
  });

  it('연결된 메인 PC 에서도 이 PC 의 네트워크 구성은 저장되고, 관리자 PC 와는 서로 섞이지 않는다', async () => {
    const netOf = (db: OpenedLiteDb) =>
      (JSON.parse(one<{ j: string }>(db, 'select payment_config_json as j from store_settings').j) as { customNet?: { ipAddress?: string } }).customNet?.ipAddress;
    const adminNet = netOf(adminDb);
    const saved = await call(main, 'PUT', '/api/store/network-config', { customNet: { role: 'MAIN_POS_ONLY', ipAddress: '192.168.1.10', gateway: '192.168.1.1' } }, mainAdminWeb);
    expect(saved.status).toBe(200);
    expect(netOf(mainDb)).toBe('192.168.1.10');
    // 관리자 PC 로 가지 않고, 관리자 PC 가 매장 설정을 바꿔 보내도 메인의 네트워크 값은 남는다
    expect((await call(admin, 'PATCH', '/api/store/settings', { storeName: 'Main Store Net' }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    expect(one<{ store_name: string }>(mainDb, 'select store_name from store_settings').store_name).toBe('Main Store Net');
    expect(netOf(mainDb)).toBe('192.168.1.10');
    expect(netOf(adminDb)).toBe(adminNet);
    // 로그인 없이는 못 바꾼다
    expect((await call(main, 'PUT', '/api/store/network-config', { customNet: { ipAddress: '10.0.0.9' } })).status).toBe(401);
  });

  it('메인이 꺼져 있어도 관리자 PC 는 계속 수정하고, 메인이 다시 켜지면 밀린 것을 보낸다', async () => {
    await main.close();
    expect((await call(admin, 'PATCH', '/api/store/settings', { receiptFooterText: 'Offline edit' }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    const down = await call<{ connected: boolean; pending: number }>(admin, 'GET', '/api/sync/status');
    expect(down.data.connected).toBe(false);
    expect(down.data.pending).toBeGreaterThan(0);
    // 메인 원본을 바꾸는 요청은 지금은 안 된다고 알린다
    expect((await call<{ code: string }>(admin, 'POST', '/api/members', { phone: '010-5555-0202', consentPrivacy: true }, adminWeb)).data.code).toBe('SYNC_MAIN_OFFLINE');

    main = await startMain(mainPort);
    mainOwner = await login(main, '0001', '000000');
    await admin.syncNow();
    const up = await call<{ connected: boolean; pending: number }>(admin, 'GET', '/api/sync/status');
    expect(up.data).toMatchObject({ connected: true, pending: 0 });
    expect(one<{ t: string }>(mainDb, 'select receipt_footer_text as t from store_settings').t).toBe('Offline edit');
  });

  it('관리자 PC 가 꺼져 있는 동안의 매출도 다시 켜지면 빠짐없이 받고, 두 PC 의 매출 리포트가 1원까지 같다', async () => {
    await admin.close();
    const fresh = mainDb.sqlite.prepare("select product_id, price from products where active_yn = 1 and price > 0 and sold_out_yn = 0 order by product_id limit 2 offset 3").all() as (typeof p1)[];
    for (const f of fresh) await sale(main, mainOwner, f.product_id, f.price);
    expect((await call(main, 'POST', '/api/cash-io', { ioType: 'IN', amount: 5000, reason: 'change' }, mainOwner)).status).toBe(200);
    expect((await call(main, 'GET', '/api/sync/status')).data).toMatchObject({ pending: expect.any(Number) });

    admin = await startAdmin();
    adminWeb = await adminSessionHeaders(admin);
    await admin.syncNow();
    for (const t of ['sale_receipts', 'payments', 'order_lines', 'cash_io_logs', 'kds_tickets', 'members']) {
      expect(count(adminDb, t), t).toBe(count(mainDb, t));
    }
    const strip = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(strip)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !/generatedAt|serverTime/i.test(k)).map(([k, x]) => [k, strip(x)]))
          : v;
    const mainReport = await call(main, 'GET', '/api/reports/sales', undefined, await adminSessionHeaders(main));
    const adminReport = await call(admin, 'GET', '/api/reports/sales', undefined, adminWeb);
    expect(mainReport.status).toBe(200);
    expect(strip(adminReport.data)).toEqual(strip(mainReport.data));
    const total = one<{ s: number }>(adminDb, 'select sum(total_amount) as s from sale_receipts').s;
    expect(total).toBe(one<{ s: number }>(mainDb, 'select sum(total_amount) as s from sale_receipts').s);
    expect((await call<{ pending: number }>(main, 'GET', '/api/sync/status')).data.pending).toBe(0);
  });

  it('사진: 관리자 PC 에서 올린 사진은 메인으로 가고, 메인에서 올린 사진은 관리자 PC 가 필요할 때 받아 온다', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await call<{ filename: string }>(admin, 'POST', '/api/media/upload', { filename: 'menu.png', dataBase64: png }, adminWeb);
    expect(up.status).toBe(200);
    await admin.syncNow();
    expect(fs.existsSync(path.join(MAIN_MEDIA, up.data.filename))).toBe(true);
    expect((await fetch(`http://127.0.0.1:${main.port}/media/${up.data.filename}`)).status).toBe(200);

    const fromMain = await call<{ filename: string }>(main, 'POST', '/api/media/upload', { filename: 'ad.png', dataBase64: png }, await adminSessionHeaders(main));
    expect(fromMain.status).toBe(200);
    expect(fs.existsSync(path.join(ADMIN_MEDIA, fromMain.data.filename))).toBe(false);
    expect((await fetch(`http://127.0.0.1:${admin.port}/media/${fromMain.data.filename}`)).status).toBe(200);
    expect(fs.existsSync(path.join(ADMIN_MEDIA, fromMain.data.filename))).toBe(true);
  });

  it('번호 바꾸기와 그 옛 번호를 쓰는 새 행이 겹쳐도(UNIQUE) 차례대로 반영되어 멈추지 않는다', () => {
    const src = openLiteDb(':memory:');
    const dst = openLiteDb(':memory:');
    for (const db of [src, dst]) initializeStoreIfEmpty(db, { storeName: 'Order Store', country: 'KR', seedSampleCatalog: false });
    installSyncTriggers(src.sqlite, 'ADMIN');
    const a = src.sqlite.prepare("select * from employees where emp_no = '1001'").get() as Record<string, unknown>;
    // A 의 사번을 9001 로 → 새 사원 B 가 1001 을 씀 → A 를 한 번 더 고침 (같은 행이 두 번 → 한 번으로 합쳐진다)
    src.sqlite.prepare("update employees set emp_no = '9001' where employee_id = ?").run(a.employee_id);
    const cols = Object.keys(a);
    const b = { ...a, employee_id: 'EMP-B', name: 'B' };
    src.sqlite.prepare(`insert into employees (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => b[c]));
    src.sqlite.prepare("update employees set name = 'A2' where employee_id = ?").run(a.employee_id);
    const page = readChanges(src.sqlite, 0, 500);
    const r = applyChanges(dst.sqlite, 'ADMIN', page.changes);
    expect(r.failed).toEqual([]);
    expect(dst.sqlite.prepare("select emp_no, name from employees where emp_no in ('1001', '9001') order by emp_no").all()).toEqual([
      { emp_no: '1001', name: 'B' },
      { emp_no: '9001', name: 'A2' },
    ]);
    src.close();
    dst.close();
  });

  it('반영할 수 없는 한 건이 있어도 나머지는 반영하고, 그 건을 알려 준다', () => {
    const db = openLiteDb(':memory:');
    initializeStoreIfEmpty(db, { storeName: 'Apply Store', country: 'KR', seedSampleCatalog: false });
    const emp = db.sqlite.prepare("select * from employees where emp_no = '1001'").get() as Record<string, unknown>;
    const clash = { ...emp, employee_id: 'EMP-CLASH' }; // 같은 사번(1001) — UNIQUE 충돌
    const fresh = { ...emp, employee_id: 'EMP-NEW', emp_no: '3001', name: 'Fresh' };
    const r = applyChanges(db.sqlite, 'ADMIN', [
      { seq: 1, tbl: 'employees', pk: 'EMP-CLASH', op: 'U', row: clash },
      { seq: 2, tbl: 'employees', pk: 'EMP-NEW', op: 'U', row: fresh },
    ]);
    expect(r.failed.map((f) => f.pk)).toEqual(['EMP-CLASH']);
    expect(db.sqlite.prepare("select name from employees where employee_id = 'EMP-NEW'").get()).toEqual({ name: 'Fresh' });
    db.close();
  });

  it('DB 를 예전 백업으로 되돌려 순번이 맞지 않으면, 관리자 PC 가 전체를 다시 받아 맞춘다 (양쪽 모두)', async () => {
    // 메인 DB 복원 흉내: 관리자 PC 가 기억한 순번이 메인의 마지막 순번보다 크다
    adminDb.sqlite.prepare("update sync_state set cursor = 99999999 where id = 'MAIN'").run();
    const onSale = mainDb.sqlite.prepare('select product_id, price from products where active_yn = 1 and price > 0 and sold_out_yn = 0 order by product_id limit 1').get() as typeof p1;
    await sale(main, mainOwner, onSale.product_id, onSale.price);
    await admin.syncNow();
    expect(count(adminDb, 'sale_receipts')).toBe(count(mainDb, 'sale_receipts'));
    expect((await call<{ connected: boolean }>(admin, 'GET', '/api/sync/status')).data.connected).toBe(true);
    // 관리자 PC DB 복원 흉내: 메인이 기억한 "반영한 순번"이 관리자 PC 의 마지막 순번보다 크다
    mainDb.sqlite.prepare("update sync_state set peer_applied_seq = 99999999 where id = 'MAIN'").run();
    expect((await call(admin, 'PATCH', '/api/store/settings', { receiptFooterText: 'After restore' }, adminWeb)).status).toBe(200);
    await admin.syncNow();
    expect(one<{ t: string }>(mainDb, 'select receipt_footer_text as t from store_settings').t).toBe('After restore');
  });

  it('메인이 안 보일 때 같은 매장 ID 를 내세우는 다른 기기가 나타나도, 열쇠를 보내지 않고 주소도 바꾸지 않는다', async () => {
    const seen: string[] = [];
    const fake = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url} token=${req.headers['x-poscraft-sync-token'] ?? ''}`);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ proof: 'f'.repeat(64) }));
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
    const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
    const st = one<{ peer_url: string; peer_hub_uid: string; token: string }>(adminDb, "select peer_url, peer_hub_uid, token from sync_state where id = 'MAIN'");
    fakeMains = [{ url: fakeUrl, hubUid: st.peer_hub_uid, storeName: 'Fake' }];
    // 진짜 메인은 열쇠로 서명한 답을 낸다
    const nonce = 'n'.repeat(24);
    const hello = await call<{ proof: string }>(main, 'GET', `/api/sync/hello?nonce=${nonce}`);
    expect(hello.data.proof).toBe(createHmac('sha256', createHash('sha256').update(st.token).digest('hex')).update(nonce).digest('hex'));

    await main.close();
    for (let i = 0; i < 3; i++) await admin.syncNow();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((l) => l.endsWith('token='))).toBe(true);
    expect(one<{ peer_url: string }>(adminDb, "select peer_url from sync_state where id = 'MAIN'").peer_url).toBe(st.peer_url);
    fakeMains = [];
    await new Promise<void>((r) => fake.close(() => r()));
    main = await startMain(mainPort);
    mainOwner = await login(main, '0001', '000000');
    await admin.syncNow();
    expect((await call<{ connected: boolean }>(admin, 'GET', '/api/sync/status')).data.connected).toBe(true);
  });

  it('메인 주소 바꾸기(VPN 주소 등): 새 주소의 계산대가 열쇠를 아는지 확인한 뒤 주소만 바꾸고, 못 보낸 변경은 그대로 보낸다', async () => {
    const oldUrl = one<{ peer_url: string }>(adminDb, "select peer_url from sync_state where id = 'MAIN'").peer_url;
    // 로그인 없이는 못 바꾼다 · 메인 계산대 역할에서는 쓰지 않는다
    expect((await call(admin, 'POST', '/api/sync/peer-url', { mainUrl: '127.0.0.1:1' })).status).toBe(401);
    expect((await call<{ code: string }>(main, 'POST', '/api/sync/peer-url', { mainUrl: '127.0.0.1:1' }, await adminSessionHeaders(main))).data.code).toBe('SYNC_NOT_ADMIN');

    // 메인이 꺼져 있는 동안 관리자 PC 에서 고친 것 (아직 못 보냄)
    expect((await call(admin, 'PATCH', '/api/store/settings', { receiptFooterText: 'Kept across address change' }, adminWeb)).status).toBe(200);
    const pendingBefore = (await call<{ pending: number }>(admin, 'GET', '/api/sync/status')).data.pending;
    expect(pendingBefore).toBeGreaterThan(0);

    // 닿지 않는 주소 · 열쇠를 모르는 계산대 → 거절, 주소 · 못 보낸 변경 그대로, 열쇠는 보내지 않는다
    const seen: string[] = [];
    const fake = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url} token=${req.headers['x-poscraft-sync-token'] ?? ''}`);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ proof: 'f'.repeat(64) }));
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
    const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
    for (const bad of ['127.0.0.1:1', fakeUrl]) {
      const r = await call<{ code: string }>(admin, 'POST', '/api/sync/peer-url', { mainUrl: bad }, adminWeb);
      expect(r.status, bad).toBe(502);
      expect(r.data.code, bad).toBe('SYNC_PEER_CHECK_FAILED');
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((l) => l.startsWith('GET /api/sync/hello') && l.endsWith('token='))).toBe(true);
    await new Promise<void>((r) => fake.close(() => r()));
    expect(one<{ peer_url: string }>(adminDb, "select peer_url from sync_state where id = 'MAIN'").peer_url).toBe(oldUrl);
    expect((await call<{ pending: number }>(admin, 'GET', '/api/sync/status')).data.pending).toBe(pendingBefore);

    // 같은 메인을 다른 주소로 (VPN 주소 흉내 — 메인으로 그대로 넘기는 중계 포트) → 다시 페어링 없이 주소만 바뀌고, 밀린 변경이 메인에 간다
    const relay = http.createServer((req, res) => {
      const up = http.request({ host: '127.0.0.1', port: main.port, method: req.method, path: req.url, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on('error', () => res.destroy());
      req.pipe(up);
    });
    await new Promise<void>((r) => relay.listen(0, '127.0.0.1', () => r()));
    const relayHostPort = `127.0.0.1:${(relay.address() as { port: number }).port}`;
    const tokenBefore = one<{ token: string }>(adminDb, "select token from sync_state where id = 'MAIN'").token;
    const ok = await call<{ peerUrl: string; connected: boolean; pending: number }>(admin, 'POST', '/api/sync/peer-url', { mainUrl: ` ${relayHostPort}/ ` }, adminWeb);
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ peerUrl: `http://${relayHostPort}`, connected: true, pending: 0 });
    expect(one<{ token: string }>(adminDb, "select token from sync_state where id = 'MAIN'").token).toBe(tokenBefore);
    expect(one<{ t: string }>(mainDb, 'select receipt_footer_text as t from store_settings').t).toBe('Kept across address change');

    // 원래 주소로 되돌린다 (다음 시험용)
    expect((await call(admin, 'POST', '/api/sync/peer-url', { mainUrl: oldUrl }, adminWeb)).status).toBe(200);
    await new Promise<void>((r) => relay.close(() => r()));
    expect(one<{ peer_url: string }>(adminDb, "select peer_url from sync_state where id = 'MAIN'").peer_url).toBe(oldUrl);
  });

  it('메인 PC 에서 점주 PIN 으로 연결을 해제하면 다시 1-PC 처럼 모두 고칠 수 있고, 옛 관리자 PC 열쇠는 더 이상 통하지 않는다', async () => {
    const mainWeb = await adminSessionHeaders(main);
    expect((await call(main, 'POST', '/api/sync/unlink', { empNo: '1002', pin: '730618' })).status).toBe(403);
    const un = await call<{ linked: boolean }>(main, 'POST', '/api/sync/unlink', { empNo: '0001', pin: '000000' });
    expect(un.status).toBe(200);
    expect(un.data.linked).toBe(false);
    expect((await call(main, 'PATCH', '/api/store/settings', { storeName: 'Standalone Again' }, mainWeb)).status).toBe(200);
    await admin.syncNow();
    expect((await call<{ connected: boolean }>(admin, 'GET', '/api/sync/status')).data.connected).toBe(false);
  });
});
