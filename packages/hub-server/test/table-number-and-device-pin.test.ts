import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_ADMIN_DEFAULT_PIN, verifyDeviceAdminPin, type DeviceAdminPinInfo } from '@poscraft-lite/core';
import { initializeStoreIfEmpty, normalizeLegacyTableLabels, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, webSessionHeaders } from './admin-session.js';

interface TableRow {
  tableId: string;
  tableNo: number;
  label: string;
  zoneName: string;
  seats: number;
}

/**
 * 2026-12-01 사용자 결정 두 가지.
 *  1) 테이블은 번호만 갖는다 — 관리자 웹은 숫자만 받고, 화면이 보는 사람의 언어로 "[테이블] [번호]"를 붙인다.
 *  2) 태블릿 관리자 PIN — 기본 000000, 태블릿 관리자 화면에서 바꾸면 계산대가 저장해 모든 태블릿이 같은 PIN 을 쓴다.
 */
describe('테이블 번호 이름 · 태블릿 관리자 PIN', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let owner: Record<string, string> = {};
  let manager: Record<string, string> = {};

  const call = async <T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${hub.port}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  };
  const tables = () => opened.sqlite.prepare('select table_id as tableId, table_no as tableNo, label, zone_name as zoneName, seats from dining_tables where active_yn = 1 order by table_no').all() as TableRow[];

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Number Store', country: 'ID', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    owner = await adminSessionHeaders(hub);
    manager = await webSessionHeaders(hub, '1001');
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  describe('테이블은 번호만', () => {
    it('샘플 매장의 테이블 이름은 국가와 상관없이 번호만이다', () => {
      const rows = tables();
      expect(rows.length).toBeGreaterThan(0);
      for (const t of rows) expect(t.label).toBe(String(t.tableNo));
    });

    it('한꺼번에 만든 테이블도 번호만이다', async () => {
      const r = await call<TableRow[]>('POST', '/api/tables/bulk', { zoneName: 'Teras', startNo: 31, count: 2, seats: 2 }, owner);
      expect(r.status).toBe(200);
      expect(tables().filter((t) => t.tableNo >= 31).map((t) => t.label)).toEqual(['31', '32']);
    });

    it('숫자가 아닌 이름과 이미 있는 번호는 받지 않는다', async () => {
      const base = { zoneName: 'Teras', seats: 4 };
      const bad = await call<{ code: string }>('POST', '/api/tables', { ...base, tableNo: 40, label: 'A1' }, owner);
      expect(`${bad.status} ${bad.data.code}`).toBe('400 TABLE_LABEL_NOT_NUMBER');
      const dup = await call<{ code: string }>('POST', '/api/tables', { ...base, tableNo: 31, label: '31' }, owner);
      expect(`${dup.status} ${dup.data.code}`).toBe('409 TABLE_LABEL_DUPLICATE');
      const ok = await call<TableRow>('POST', '/api/tables', { ...base, tableNo: 40, label: '40' }, owner);
      expect(ok.status).toBe(200);
      expect(ok.data.label).toBe('40');
      // 자기 자신을 다시 저장하는 것은 중복이 아니다
      expect((await call('POST', '/api/tables', { ...base, tableId: ok.data.tableId, tableNo: 40, label: '40', seats: 6 }, owner)).status).toBe(200);
    });

    it('배치 저장에서 번호를 바꿀 때도 같다 — 두 테이블의 번호를 맞바꾸는 것은 되고, 겹치게는 못 한다', async () => {
      const [a, b] = tables();
      const item = (t: TableRow, label: string) => ({ tableId: t.tableId, posX: 0, posY: 0, label });
      const swap = await call('PUT', '/api/tables/layout', { items: [item(a!, b!.label), item(b!, a!.label)] }, owner);
      expect(swap.status).toBe(200);
      const after = tables();
      expect(after.find((t) => t.tableId === a!.tableId)!.label).toBe(b!.label);
      const clash = await call<{ code: string }>('PUT', '/api/tables/layout', { items: [item(a!, a!.label), item(b!, a!.label)] }, owner);
      expect(`${clash.status} ${clash.data.code}`).toBe('409 TABLE_LABEL_DUPLICATE');
      const notNumber = await call<{ code: string }>('PUT', '/api/tables/layout', { items: [item(a!, 'Meja 1')] }, owner);
      expect(`${notNumber.status} ${notNumber.data.code}`).toBe('400 TABLE_LABEL_NOT_NUMBER');
      // 거절된 저장은 아무것도 바꾸지 않는다
      expect(tables().map((t) => `${t.tableId}:${t.label}`)).toEqual(after.map((t) => `${t.tableId}:${t.label}`));
    });

    it('예전에 프로그램이 만든 이름("1번" · "Meja 2")은 DB 를 열 때 번호로 바뀌고, 사람이 지은 이름은 그대로 둔다', () => {
      const old = openLiteDb(':memory:');
      try {
        initializeStoreIfEmpty(old, { storeName: 'Old Store', country: 'KR', seedSampleCatalog: true });
        const ids = (old.sqlite.prepare('select table_id as id from dining_tables order by table_no limit 4').all() as { id: string }[]).map((r) => r.id);
        const set = old.sqlite.prepare('update dining_tables set label = ? where table_id = ?');
        set.run('1번', ids[0]);
        set.run('Meja 2', ids[1]);
        set.run('테라스 A', ids[2]);
        // 번호로 바꾸면 다른 테이블과 겹치는 이름은 건드리지 않는다 (ids[3] 의 번호는 4 인데 이름이 "1번")
        set.run('1번', ids[3]);
        normalizeLegacyTableLabels(old);
        const label = (id: string) => (old.sqlite.prepare('select label from dining_tables where table_id = ?').get(id) as { label: string }).label;
        expect(label(ids[0]!)).toBe('1');
        expect(label(ids[1]!)).toBe('2');
        expect(label(ids[2]!)).toBe('테라스 A');
        expect(label(ids[3]!)).toBe('1번');
      } finally {
        old.close();
      }
    });
  });

  it('지운(쓰지 않는) 테이블이 같은 번호를 갖고 있어도 쓰는 테이블의 옛 이름은 번호로 바뀐다', () => {
    const old = openLiteDb(':memory:');
    try {
      initializeStoreIfEmpty(old, { storeName: 'Old Store 2', country: 'KR', seedSampleCatalog: true });
      const idOf = (no: number) => (old.sqlite.prepare('select table_id as id from dining_tables where table_no = ?').get(no) as { id: string }).id;
      // 실제 매장 DB 에서 본 모양: 지운 테이블이 "9" 를 갖고 있고, 쓰는 9번 테이블은 아직 "9번"
      old.sqlite.prepare('update dining_tables set label = ?, active_yn = 0 where table_id = ?').run('9', idOf(1));
      old.sqlite.prepare('update dining_tables set label = ? where table_id = ?').run('9번', idOf(9));
      normalizeLegacyTableLabels(old);
      expect((old.sqlite.prepare('select label from dining_tables where table_id = ?').get(idOf(9)) as { label: string }).label).toBe('9');
    } finally {
      old.close();
    }
  });

  describe('태블릿 관리자 PIN', () => {
    const info = async () => (await call<DeviceAdminPinInfo>('GET', '/api/device-admin/pin-info')).data;

    it('처음에는 기본 PIN(000000)이고, 태블릿은 로그인 없이 확인용 값을 받는다', async () => {
      const i = await info();
      expect(i.isDefault).toBe(true);
      expect(verifyDeviceAdminPin(DEVICE_ADMIN_DEFAULT_PIN, i)).toBe(true);
      expect(verifyDeviceAdminPin('111111', i)).toBe(false);
    });

    it('태블릿에서 지금 PIN 을 알면 바꿀 수 있고, 바꾼 값을 모든 태블릿이 받는다', async () => {
      const wrong = await call<{ code: string }>('POST', '/api/device-admin/pin', { currentPin: '999999', newPin: '135790' });
      expect(`${wrong.status} ${wrong.data.code}`).toBe('403 DEVICE_PIN_WRONG');
      const invalid = await call<{ code: string }>('POST', '/api/device-admin/pin', { currentPin: DEVICE_ADMIN_DEFAULT_PIN, newPin: '12345' });
      expect(`${invalid.status} ${invalid.data.code}`).toBe('400 DEVICE_PIN_INVALID');
      const ok = await call<DeviceAdminPinInfo>('POST', '/api/device-admin/pin', { currentPin: DEVICE_ADMIN_DEFAULT_PIN, newPin: '135790' });
      expect(ok.status).toBe(200);
      const i = await info();
      expect(i.isDefault).toBe(false);
      expect(verifyDeviceAdminPin('135790', i)).toBe(true);
      expect(verifyDeviceAdminPin(DEVICE_ADMIN_DEFAULT_PIN, i)).toBe(false);
      // PIN 자체는 DB 에 남지 않는다
      expect(JSON.stringify(opened.sqlite.prepare('select * from store_settings').all())).not.toContain('135790');
    });

    it('PIN 을 잊었으면 매장주가 관리자 웹에서 새로 정한다 (매장주 세션만)', async () => {
      expect((await call('PUT', '/api/device-admin/pin', { newPin: '246810' })).status).toBe(401);
      // 매니저는 [설정] 메뉴 권한이 없어 그 단계에서 거절된다 (권한을 받은 매니저여도 매장주가 아니면 OWNER_ONLY 로 거절)
      expect((await call('PUT', '/api/device-admin/pin', { newPin: '246810' }, manager)).status).toBe(403);
      const ok = await call('PUT', '/api/device-admin/pin', { newPin: '246810' }, owner);
      expect(ok.status).toBe(200);
      expect(verifyDeviceAdminPin('246810', await info())).toBe(true);
    });

    it('지금 PIN 을 5번 틀리면 1분 동안 바꾸기를 받지 않는다 (맞는 PIN 이어도)', async () => {
      for (let i = 0; i < 5; i++) {
        expect((await call('POST', '/api/device-admin/pin', { currentPin: '000001', newPin: '111111' })).status).toBe(i < 4 ? 403 : 429);
      }
      const locked = await call<{ code: string }>('POST', '/api/device-admin/pin', { currentPin: '246810', newPin: '111111' });
      expect(`${locked.status} ${locked.data.code}`).toBe('429 DEVICE_PIN_LOCKED');
      expect(verifyDeviceAdminPin('246810', await info())).toBe(true);
    });
  });
});
