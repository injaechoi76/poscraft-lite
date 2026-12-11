import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPendingRestore, hasPendingRestore, initializeStoreIfEmpty, openLiteDb, updateSyncState, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, ownerAppLogin } from './admin-session.js';

// 관리자 웹 [복원] — 허브 라우트 (/api/backup/list · /api/backup/restore/preview · /api/backup/restore)
// 메인 PC · 점주 세션 · 점주 PIN · 영업 중 거절 · 2-PC 연결 중 거절 · 백업 폴더 안 파일만 · 손상 · 다른 매장 · 다른 국가 · 성공(준비 → 켜질 때 바꿈 → 감사)
const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261211-restore-test');
const OWNER = { empNo: '0001', pin: '000000' };
const MANAGER = { empNo: '1001', pin: '111111' };
type Auth = Record<string, string>;

async function startHub(dbPath: string, staged: string[]) {
  const opened = openLiteDb(dbPath);
  initializeStoreIfEmpty(opened, { storeName: 'Restore Store', country: 'KR', seedSampleCatalog: true });
  const hub = await startLiteHubServer({
    openedDb: opened,
    host: '127.0.0.1',
    port: 0,
    enableUdpBeacon: false,
    allowDefaultPins: true,
    onRestoreStaged: () => staged.push('staged'),
  });
  return { opened, hub, base: `http://127.0.0.1:${hub.port}` };
}

const callAt =
  (base: () => string) =>
  async <T = Record<string, unknown>>(method: string, url: string, body?: unknown, auth: Auth = {}): Promise<{ status: number; data: T }> => {
    const res = await fetch(`${base()}${url}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  };

/** 다른 매장(또는 다른 국가) DB 를 만들어 백업 폴더에 백업 이름으로 넣는다 */
function writeForeignBackup(backupDir: string, name: string, country: 'KR' | 'ID', hubUid: string) {
  const src = path.join(WORK, `foreign-${country}-${hubUid}.sqlite`);
  fs.rmSync(src, { force: true });
  const db = openLiteDb(src);
  initializeStoreIfEmpty(db, { storeName: 'Other Store', country });
  db.sqlite.prepare("UPDATE store_settings SET payment_config_json = ? WHERE id = 'MAIN'").run(JSON.stringify({ hubUid }));
  const out = path.join(backupDir, name);
  fs.rmSync(out, { force: true });
  db.sqlite.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
  db.close();
}

describe('백업에서 되돌리기 (backup-restore)', () => {
  const dbDir = path.join(WORK, 'store');
  const dbPath = path.join(dbDir, 'poscraft-lite.sqlite');
  const backupDir = path.join(dbDir, 'backup');
  const mediaDir = path.join(dbDir, 'media');
  const staged: string[] = [];
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let admin: Auth;
  let manager: Auth;
  let staff: Auth;
  let backup1 = '';
  const call = callAt(() => base);

  const sell = async () => {
    const products = (await call<{ products: { productId: string; price: number }[] }>('GET', '/api/store/bootstrap')).data.products.filter((p) => p.price > 0);
    const order = await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', { tableId: 'T01', lines: [{ productId: products[0]!.productId, qty: 1 }] }, staff);
    const ticketId = order.data.ticket.ticketId;
    const total = (await call<{ bill: { total: number } }>('POST', `/api/orders/${ticketId}/quote`, {}, staff)).data.bill.total;
    const paid = await call('POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [{ tenderKind: 'CASH', amount: total, cashReceived: total }] }, staff);
    expect(paid.status).toBe(200);
  };
  const restore = (body: Record<string, unknown>, auth: Auth = admin) => call<{ code?: string; ok?: boolean; beforeBackup?: string; lost?: { receipts: number }; mediaRestored?: number }>('POST', '/api/backup/restore', body, auth);

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(mediaDir, { recursive: true });
    ({ opened, hub, base } = await startHub(dbPath, staged));
    admin = await adminSessionHeaders(hub);
    const mgr = await ownerAppLogin(hub, '1001');
    const ml = await call<{ sessionToken: string }>('POST', '/api/admin/login', mgr);
    manager = { authorization: `Bearer ${ml.data.sessionToken}` };
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', OWNER);
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    // 판매 1 → (사진 1장) 백업 → 판매 2 — 영업은 아직 열려 있다
    expect((await call('POST', '/api/day/open', { openCash: 0 }, staff)).status).toBe(200);
    await sell();
    fs.writeFileSync(path.join(mediaDir, 'upload-1-aaaaa.jpg'), 'photo-1');
    const b = await call<{ backupFile: string; mediaCopied: number }>('POST', '/api/backup/run', {}, admin);
    expect(b.status).toBe(200);
    expect(b.data.mediaCopied).toBe(1);
    backup1 = path.basename(b.data.backupFile);
    await sell();
  }, 60_000);

  afterAll(async () => {
    await hub?.close();
    opened?.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('목록: 점주만 · 백업 파일만, 최근 것이 먼저', async () => {
    const list = await call<{ files: { name: string }[]; dayOpen: boolean }>('GET', '/api/backup/list', undefined, admin);
    expect(list.status).toBe(200);
    expect(list.data.files.map((f) => f.name)).toEqual([backup1]);
    expect(list.data.dayOpen).toBe(true);
    expect((await call<{ code: string }>('GET', '/api/backup/list', undefined, manager)).data.code).toBe('OWNER_ONLY');
  });

  it('미리 보기: 사라지는 판매 수 · 같은 영업일 영수증 번호 겹침 · 열린 영업일', async () => {
    const p = await call<{ lost: { receipts: number; refunds: number }; receiptReuse: { from: number; to: number } | null; openSaleDate: string | null }>(
      'POST',
      '/api/backup/restore/preview',
      { file: backup1 },
      admin,
    );
    expect(p.status).toBe(200);
    expect(p.data.lost).toEqual({ receipts: 1, refunds: 0 });
    expect(p.data.receiptReuse).toMatchObject({ from: 2, to: 2 });
    expect(p.data.openSaleDate).not.toBeNull();
  });

  it('거절: 영업 중', async () => {
    const r = await restore({ file: backup1, ...OWNER });
    expect([r.status, r.data.code]).toEqual([409, 'BUSINESS_DAY_OPEN']);
    expect(hasPendingRestore(dbPath)).toBe(false);
  });

  it('거절: 점주 세션이 아님 · 점주가 아닌 PIN · 틀린 PIN', async () => {
    expect((await call('POST', '/api/day/close', { closeCash: 0 }, staff)).status).toBe(200);
    const notOwner = await restore({ file: backup1, ...OWNER }, manager);
    expect([notOwner.status, notOwner.data.code]).toEqual([403, 'OWNER_ONLY']);
    const managerPin = await restore({ file: backup1, ...MANAGER });
    expect([managerPin.status, managerPin.data.code]).toEqual([403, 'OWNER_ONLY']);
    const wrongPin = await restore({ file: backup1, empNo: '0001', pin: '999999' });
    expect(wrongPin.status).toBeGreaterThanOrEqual(400);
    expect(wrongPin.data.ok).toBeUndefined();
    expect(hasPendingRestore(dbPath)).toBe(false);
  });

  it('거절: 2-PC 연결 중', async () => {
    updateSyncState(opened.sqlite, { linked: true });
    try {
      const r = await restore({ file: backup1, ...OWNER });
      expect([r.status, r.data.code]).toEqual([409, 'SYNC_LINKED']);
    } finally {
      updateSyncState(opened.sqlite, { linked: false });
    }
  });

  it('거절: 백업 폴더 밖 · 백업이 아닌 이름 · 없는 파일', async () => {
    expect((await restore({ file: '../poscraft-lite.sqlite', ...OWNER })).data.code).toBe('RESTORE_FILE_INVALID');
    expect((await restore({ file: 'poscraft-lite.sqlite', ...OWNER })).data.code).toBe('RESTORE_FILE_INVALID');
    expect((await restore({ file: 'poscraft-lite-backup-1999-01-01T00-00-00-000Z.sqlite', ...OWNER })).data.code).toBe('RESTORE_FILE_NOT_FOUND');
  });

  it('거절: 손상 파일 · 다른 매장 지문 · 다른 국가', async () => {
    fs.writeFileSync(path.join(backupDir, 'poscraft-lite-backup-2000-01-01T00-00-00-000Z.sqlite'), 'broken'.repeat(500));
    expect((await restore({ file: 'poscraft-lite-backup-2000-01-01T00-00-00-000Z.sqlite', ...OWNER })).data.code).toBe('RESTORE_BACKUP_DAMAGED');
    writeForeignBackup(backupDir, 'poscraft-lite-backup-2000-01-02T00-00-00-000Z.sqlite', 'KR', 'HUB-OTHERSTORE');
    expect((await restore({ file: 'poscraft-lite-backup-2000-01-02T00-00-00-000Z.sqlite', ...OWNER })).data.code).toBe('RESTORE_OTHER_STORE');
    writeForeignBackup(backupDir, 'poscraft-lite-backup-2000-01-03T00-00-00-000Z.sqlite', 'ID', 'HUB-OTHERSTORE');
    expect((await restore({ file: 'poscraft-lite-backup-2000-01-03T00-00-00-000Z.sqlite', ...OWNER })).data.code).toBe('RESTORE_COUNTRY_MISMATCH');
    expect(hasPendingRestore(dbPath)).toBe(false);
  });

  it('성공: 지금 DB 를 먼저 백업 → 사진 채움 → 준비 → 다시 켜기 → 켜질 때 바꿈 → 감사 기록 RESTORE', async () => {
    fs.rmSync(path.join(mediaDir, 'upload-1-aaaaa.jpg')); // 사진이 없어진 상태
    const r = await restore({ file: backup1, ...OWNER });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, lost: { receipts: 1, refunds: 0 }, mediaRestored: 1 });
    expect(fs.existsSync(path.join(backupDir, r.data.beforeBackup!))).toBe(true);
    expect(fs.readFileSync(path.join(mediaDir, 'upload-1-aaaaa.jpg'), 'utf8')).toBe('photo-1');
    expect(hasPendingRestore(dbPath)).toBe(true);
    const audit = opened.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'RESTORE_REQUESTED'").get() as { n: number };
    expect(audit.n).toBe(1);
    await new Promise((res) => setTimeout(res, 1700));
    expect(staged).toEqual(['staged']);

    // 계산대 프로그램이 다시 켜지는 것과 같은 순서: 허브 · DB 닫기 → applyPendingRestore → 열기 → 허브
    await hub.close();
    opened.close();
    expect(applyPendingRestore(dbPath)).toMatchObject({ applied: true });
    ({ opened, hub, base } = await startHub(dbPath, staged));
    const receipts = opened.sqlite.prepare('SELECT COUNT(*) AS n FROM sale_receipts').get() as { n: number };
    expect(receipts.n).toBe(1);
    const restored = opened.sqlite.prepare("SELECT summary FROM audit_logs WHERE action_code = 'RESTORE'").all() as { summary: string }[];
    expect(restored).toHaveLength(1);
    expect(restored[0]!.summary).toContain(backup1);
  }, 60_000);
});

describe('새로 설치한 PC 에는 다른 매장의 백업을 되돌릴 수 있다 (PC 교체)', () => {
  const dbPath = path.join(WORK, 'fresh', 'poscraft-lite.sqlite');
  const staged: string[] = [];
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  const call = callAt(() => base);

  beforeAll(async () => {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    ({ opened, hub, base } = await startHub(dbPath, staged));
  });
  afterAll(async () => {
    await hub?.close();
    opened?.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('거래가 하나도 없으면 다른 매장 지문의 백업도 미리 보기 · 준비가 된다', async () => {
    const admin = await adminSessionHeaders(hub);
    const backupDir = path.join(path.dirname(dbPath), 'backup');
    fs.mkdirSync(backupDir, { recursive: true });
    writeForeignBackup(backupDir, 'poscraft-lite-backup-2000-02-01T00-00-00-000Z.sqlite', 'KR', 'HUB-OLDPCSTORE');
    const p = await call<{ otherStoreFreshInstall: boolean }>('POST', '/api/backup/restore/preview', { file: 'poscraft-lite-backup-2000-02-01T00-00-00-000Z.sqlite' }, admin);
    expect(p.status).toBe(200);
    expect(p.data.otherStoreFreshInstall).toBe(true);
    const r = await call('POST', '/api/backup/restore', { file: 'poscraft-lite-backup-2000-02-01T00-00-00-000Z.sqlite', ...OWNER }, admin);
    expect(r.status).toBe(200);
    expect(hasPendingRestore(dbPath)).toBe(true);
  });
});

describe('영수증 번호 겹침 경고 — 백업에 그날 영수증이 없을 때도 (CONTROL F1)', () => {
  const dbPath = path.join(WORK, 'reuse', 'poscraft-lite.sqlite');
  const staged: string[] = [];
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  const call = callAt(() => base);

  beforeAll(async () => {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    ({ opened, hub, base } = await startHub(dbPath, staged));
  });
  afterAll(async () => {
    await hub?.close();
    opened?.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('영업 전 백업 → 판매(그날 #1) → 마감 → 미리 보기에 #1~#1 이 다시 쓰인다는 경고', async () => {
    const admin = await adminSessionHeaders(hub);
    const staff = { authorization: `Bearer ${(await call<{ sessionToken: string }>('POST', '/api/auth/login', OWNER)).data.sessionToken}` };
    const b = await call<{ backupFile: string }>('POST', '/api/backup/run', {}, admin); // 그날 영수증이 없는 백업
    expect((await call('POST', '/api/day/open', { openCash: 0 }, staff)).status).toBe(200);
    const products = (await call<{ products: { productId: string; price: number }[] }>('GET', '/api/store/bootstrap')).data.products.filter((p) => p.price > 0);
    const t = (await call<{ ticket: { ticketId: string } }>('POST', '/api/orders/submit', { tableId: 'T01', lines: [{ productId: products[0]!.productId, qty: 1 }] }, staff)).data.ticket.ticketId;
    const total = (await call<{ bill: { total: number } }>('POST', `/api/orders/${t}/quote`, {}, staff)).data.bill.total;
    expect((await call('POST', '/api/checkout', { ticketId: t, serviceType: 'DINE_IN', tenders: [{ tenderKind: 'CASH', amount: total, cashReceived: total }] }, staff)).status).toBe(200);
    expect((await call('POST', '/api/day/close', { closeCash: 0 }, staff)).status).toBe(200);
    const day = (opened.sqlite.prepare('SELECT MAX(sale_date) AS d FROM sale_receipts').get() as { d: string }).d;
    const p = await call<{ receiptReuse: { saleDate: string; from: number; to: number } | null }>('POST', '/api/backup/restore/preview', { file: path.basename(b.data.backupFile) }, admin);
    expect(p.status).toBe(200);
    expect(p.data.receiptReuse).toEqual({ saleDate: day, from: 1, to: 1 });
  });

  it('백업 폴더 안의 같은 이름 폴더는 고를 수 없다 (CONTROL N3)', async () => {
    const admin = await adminSessionHeaders(hub);
    const backupDir = path.join(path.dirname(dbPath), 'backup');
    const dirName = 'poscraft-lite-backup-2000-03-01T00-00-00-000Z.sqlite';
    fs.mkdirSync(path.join(backupDir, dirName), { recursive: true });
    const list = await call<{ files: { name: string }[] }>('GET', '/api/backup/list', undefined, admin);
    expect(list.data.files.map((f) => f.name)).not.toContain(dirName);
    expect((await call<{ code: string }>('POST', '/api/backup/restore', { file: dirName, ...OWNER }, admin)).data.code).toBe('RESTORE_FILE_INVALID');
  });

  it('백업 폴더 안의 심볼릭 링크는 고를 수 없다 (CONTROL N3 — Windows 는 권한이 없으면 링크를 만들 수 없어 건너뜀)', async (ctx) => {
    const admin = await adminSessionHeaders(hub);
    const backupDir = path.join(path.dirname(dbPath), 'backup');
    const list = await call<{ files: { name: string }[] }>('GET', '/api/backup/list', undefined, admin);
    const linkName = 'poscraft-lite-backup-2000-03-02T00-00-00-000Z.sqlite';
    const target = list.data.files[0] ? path.join(backupDir, list.data.files[0].name) : null;
    try {
      if (!target) throw new Error('no backup');
      fs.symlinkSync(target, path.join(backupDir, linkName), 'file');
    } catch {
      ctx.skip();
      return;
    }
    const list2 = await call<{ files: { name: string }[] }>('GET', '/api/backup/list', undefined, admin);
    expect(list2.data.files.map((f) => f.name)).not.toContain(linkName);
    expect((await call<{ code: string }>('POST', '/api/backup/restore/preview', { file: linkName }, admin)).data.code).toBe('RESTORE_FILE_INVALID');
  });
});
