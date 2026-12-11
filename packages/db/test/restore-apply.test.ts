import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, runAutoBackupAndPrune } from '../src/client.js';
import {
  applyPendingRestore,
  consumeRestoreResult,
  countLostSinceBackup,
  hasPendingRestore,
  inspectBackupFile,
  restoreMarker,
  stageRestore,
  type RestorePendingMeta,
} from '../src/restore.js';

// 관리자 웹 [복원]의 DB 쪽: 백업 검사 · 준비(pending) · 계산대가 켜질 때 바꾸기 (openLiteDb 보다 먼저)
let dir = '';
const nowMs = Date.parse('2026-12-11T05:00:00Z');

const storeName = (dbPath: string) => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare("SELECT store_name AS n FROM store_settings WHERE id = 'MAIN'").get() as { n: string }).n;
  } finally {
    db.close();
  }
};
const rename = (dbPath: string, name: string) => {
  const db = new Database(dbPath);
  try {
    db.prepare("UPDATE store_settings SET store_name = ? WHERE id = 'MAIN'").run(name);
  } finally {
    db.close();
  }
};

/** 이름이 BEFORE 인 매장 DB 를 만들고 백업한 뒤 AFTER 로 바꾼다 → [지금 DB, 백업 파일] */
async function makeStore(dbName = 'poscraft-lite.sqlite') {
  const dbPath = path.join(dir, dbName);
  const opened = openLiteDb(dbPath);
  initializeStoreIfEmpty(opened, { storeName: 'BEFORE', country: 'KR' });
  const { backupFile } = await runAutoBackupAndPrune(opened, path.join(dir, 'backup'), 30, nowMs - 60_000);
  opened.close();
  rename(dbPath, 'AFTER');
  return { dbPath, backupFile };
}
const meta = (backupFile: string, marker: RestorePendingMeta['marker']): RestorePendingMeta => ({
  sourceFile: path.basename(backupFile),
  requestedAt: new Date(nowMs).toISOString(),
  requestedBy: 'Owner(0001)',
  marker,
  lost: { receipts: 0, refunds: 0 },
});

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pos-lite-restore-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('백업 후보 검사', () => {
  it('정상 백업: 매장 이름 · 국가 · 매장 지문 자리를 읽는다', async () => {
    const { backupFile } = await makeStore();
    const c = inspectBackupFile(backupFile);
    expect(c).toMatchObject({ ok: true, problem: null, storeName: 'BEFORE', country: 'KR' });
  });

  it('손상 파일(SQLite 가 아님)은 DAMAGED', () => {
    const bad = path.join(dir, 'poscraft-lite-backup-bad.sqlite');
    writeFileSync(bad, 'this is not a database'.repeat(200));
    expect(inspectBackupFile(bad)).toMatchObject({ ok: false, problem: 'DAMAGED' });
  });

  it('매장 표가 없는 SQLite 는 NOT_STORE_DB', () => {
    const other = path.join(dir, 'poscraft-lite-backup-other.sqlite');
    const db = new Database(other);
    db.exec('CREATE TABLE notes (id TEXT)');
    db.close();
    expect(inspectBackupFile(other)).toMatchObject({ ok: false, problem: 'NOT_STORE_DB' });
  });
});

describe('켜질 때 바꾸기 (applyPendingRestore)', () => {
  it('준비된 복원이 없으면 아무것도 하지 않는다', async () => {
    const { dbPath } = await makeStore();
    expect(applyPendingRestore(dbPath, nowMs)).toBeNull();
    expect(storeName(dbPath)).toBe('AFTER');
  });

  it('바꾼다: 지금 DB 와 -wal · -shm 을 before-restore 폴더로 옮기고, 정식 이름은 백업 내용, -wal · -shm 은 남지 않는다', async () => {
    const { dbPath, backupFile } = await makeStore();
    // 계산대가 깨끗이 꺼지지 않아 옛 -wal · -shm 이 남은 상태
    writeFileSync(`${dbPath}-wal`, 'old wal');
    writeFileSync(`${dbPath}-shm`, 'old shm');
    stageRestore({ dbPath, backupFile, meta: meta(backupFile, null) });
    expect(hasPendingRestore(dbPath)).toBe(true);
    expect(storeName(path.join(dir, 'poscraft-lite.sqlite'))).toBe('AFTER'); // 준비만으로는 바뀌지 않는다

    const r = applyPendingRestore(dbPath, nowMs);
    expect(r).toMatchObject({ applied: true, reason: null, sourceFile: path.basename(backupFile), requestedBy: 'Owner(0001)' });
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    expect(hasPendingRestore(dbPath)).toBe(false);
    expect(readdirSync(r!.keptAt!).sort()).toEqual(['poscraft-lite.sqlite', 'poscraft-lite.sqlite-shm', 'poscraft-lite.sqlite-wal']);
    expect(storeName(path.join(r!.keptAt!, 'poscraft-lite.sqlite'))).toBe('AFTER'); // 바꾸기 전 DB 는 보관
    const reopened = openLiteDb(dbPath);
    expect((reopened.sqlite.prepare("SELECT store_name AS n FROM store_settings WHERE id = 'MAIN'").get() as { n: string }).n).toBe('BEFORE');
    reopened.close();
    // 허브가 켜질 때 한 번 읽고 지운다
    expect(consumeRestoreResult(dbPath)).toMatchObject({ applied: true });
    expect(consumeRestoreResult(dbPath)).toBeNull();
  });

  it('다시 검사에서 실패하면(손상 pending) 바꾸지 않고 지금 DB 로 그대로 연다', async () => {
    const { dbPath } = await makeStore();
    const bad = path.join(dir, 'broken.sqlite');
    writeFileSync(bad, 'broken'.repeat(500));
    stageRestore({ dbPath, backupFile: bad, meta: meta(bad, null) });
    const r = applyPendingRestore(dbPath, nowMs);
    expect(r).toMatchObject({ applied: false, reason: 'DAMAGED' });
    expect(existsSync(r!.keptAt!)).toBe(true);
    expect(hasPendingRestore(dbPath)).toBe(false);
    expect(storeName(dbPath)).toBe('AFTER');
  });

  it('준비한 뒤 지금 DB 에 거래가 더 생겼으면 바꾸지 않는다 (다시 켜지지 않은 채 영업을 이어 간 경우)', async () => {
    const { dbPath, backupFile } = await makeStore();
    const cur = new Database(dbPath);
    const marker = restoreMarker(cur);
    cur.close();
    stageRestore({ dbPath, backupFile, meta: meta(backupFile, { ...marker, receipts: marker.receipts + 1 }) });
    const r = applyPendingRestore(dbPath, nowMs);
    expect(r).toMatchObject({ applied: false, reason: 'STALE' });
    expect(storeName(dbPath)).toBe('AFTER');
  });

  it('거래 수가 준비할 때와 같으면 바꾼다', async () => {
    const { dbPath, backupFile } = await makeStore();
    const cur = new Database(dbPath);
    const marker = restoreMarker(cur);
    cur.close();
    stageRestore({ dbPath, backupFile, meta: meta(backupFile, marker) });
    expect(applyPendingRestore(dbPath, nowMs)).toMatchObject({ applied: true });
    expect(storeName(dbPath)).toBe('BEFORE');
  });

  it('관리자+DB PC 의 DB 이름(poscraft-lite-admin.sqlite)도 같은 방식으로 바꾼다', async () => {
    mkdirSync(path.join(dir, 'admin'), { recursive: true });
    const { dbPath, backupFile } = await makeStore('poscraft-lite-admin.sqlite');
    stageRestore({ dbPath, backupFile, meta: meta(backupFile, null) });
    expect(applyPendingRestore(dbPath, nowMs)).toMatchObject({ applied: true });
    expect(storeName(dbPath)).toBe('BEFORE');
  });
});

describe('판매 수에 카드 차액 영수증은 넣지 않는다 (🔒 차액 영수증은 매출 · 영수증 건수 밖 — CONTROL N2)', () => {
  const addReceipt = (dbPath: string, id: string, no: number, origin: string | null) => {
    const db = new Database(dbPath);
    try {
      db.prepare(
        `INSERT INTO sale_receipts (receipt_id, sale_date, receipt_no, ticket_id, gross_subtotal, discount_total, service_charge, taxable_supply,
           tax_free_amount, tax_amount, rounding_delta, total_amount, paid_at, origin_receipt_id)
         VALUES (?, '20261211', ?, 'TKT-X', 1000, 0, 0, 909, 0, 91, 0, 1000, '2026-12-11T04:00:00Z', ?)`,
      ).run(id, no, origin);
    } finally {
      db.close();
    }
  };

  it('백업 안 판매 수 · 되돌리면 사라지는 판매 수 모두 origin_receipt_id 가 없는 것만 센다', async () => {
    const { dbPath, backupFile } = await makeStore();
    addReceipt(backupFile, 'RCP-1', 1, null);
    addReceipt(backupFile, 'RCP-1-DIFF', 2, 'RCP-1');
    expect(inspectBackupFile(backupFile).receipts).toBe(1);
    addReceipt(dbPath, 'RCP-1', 1, null);
    addReceipt(dbPath, 'RCP-2', 3, null);
    addReceipt(dbPath, 'RCP-2-DIFF', 4, 'RCP-2');
    const cur = new Database(dbPath);
    try {
      expect(countLostSinceBackup(cur, backupFile)).toEqual({ receipts: 1, refunds: 0 });
    } finally {
      cur.close();
    }
  });
});
