import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it, vi } from 'vitest';

// 켜질 때 바꾸기가 중간에 멈추면(지금 DB 를 옮긴 뒤 pending 이름 바꾸기 실패 — 예: 바이러스 검사가 파일을 잠깐 잡음)
// 옮긴 파일을 원래대로 되돌리고 오류를 다시 던진다 — 새 빈 DB 가 만들어지지 않게 (CONTROL N1)
let failPendingRename = false;
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (failPendingRename && String(from).endsWith('.restore-pending')) throw Object.assign(new Error('EBUSY: file is locked'), { code: 'EBUSY' });
      return real.renameSync(from, to);
    },
  };
});

const { initializeStoreIfEmpty, openLiteDb, runAutoBackupAndPrune } = await import('../src/client.js');
const { applyPendingRestore, hasPendingRestore, stageRestore } = await import('../src/restore.js');
const dir = mkdtempSync(path.join(os.tmpdir(), 'pos-lite-restore-rollback-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const storeName = (dbPath: string) => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare("SELECT store_name AS n FROM store_settings WHERE id = 'MAIN'").get() as { n: string }).n;
  } finally {
    db.close();
  }
};

describe('켜질 때 바꾸기 — 중간 실패', () => {
  it('pending 이름 바꾸기가 실패하면 지금 DB 를 원래 자리로 되돌리고 오류를 던진다 (pending 은 남아 다음에 다시 시도)', async () => {
    const dbPath = path.join(dir, 'poscraft-lite.sqlite');
    const opened = openLiteDb(dbPath);
    initializeStoreIfEmpty(opened, { storeName: 'BEFORE', country: 'KR' });
    const { backupFile } = await runAutoBackupAndPrune(opened, path.join(dir, 'backup'), 30);
    opened.sqlite.prepare("UPDATE store_settings SET store_name = 'AFTER' WHERE id = 'MAIN'").run();
    opened.close();
    stageRestore({
      dbPath,
      backupFile,
      meta: { sourceFile: path.basename(backupFile), requestedAt: new Date().toISOString(), requestedBy: 'Owner(0001)', marker: null, lost: { receipts: 0, refunds: 0 } },
    });

    failPendingRename = true;
    expect(() => applyPendingRestore(dbPath)).toThrow(/EBUSY/);
    failPendingRename = false;

    expect(existsSync(dbPath)).toBe(true);
    expect(storeName(dbPath)).toBe('AFTER'); // 지금 DB 가 제자리에 그대로
    expect(hasPendingRestore(dbPath)).toBe(true); // 다음에 켤 때 다시 시도한다
    expect(readdirSync(dir).filter((n) => n.startsWith('before-restore-'))).toEqual([]); // 빈 보관 폴더도 남기지 않는다

    // 다음에 켜면 바뀐다
    expect(applyPendingRestore(dbPath)).toMatchObject({ applied: true });
    expect(storeName(dbPath)).toBe('BEFORE');
  });
});
