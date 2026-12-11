import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, runAutoBackupAndPrune, type OpenedLiteDb } from '../src/client.js';

// 백업은 임시 이름(.pending)에 끝까지 쓴 뒤에만 정식 이름(poscraft-lite-backup-*.sqlite)을 붙인다 (원본 POS 79ca4d4d).
// 그래야 USB 를 뽑거나 전원이 나가도 반쯤 쓴 파일이 정상 백업과 같은 이름으로 남지 않는다.
const DAY = 24 * 60 * 60 * 1000;
const nowMs = Date.parse('2026-12-11T03:00:00Z');
const stampOf = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');

let tempDir = '';
let backupDir = '';
let opened: OpenedLiteDb;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), 'pos-lite-backup-atomic-'));
  backupDir = path.join(tempDir, 'backup');
  mkdirSync(backupDir, { recursive: true });
  opened = openLiteDb(path.join(tempDir, 'store.sqlite'));
  initializeStoreIfEmpty(opened, { storeName: 'Backup Atomic Store', country: 'KR' });
});

afterEach(() => {
  opened.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('백업 원자적 쓰기', () => {
  it('정상: 정식 이름 백업 하나만 남고 .pending 은 없으며, 그 파일은 SQLite 로 열린다', async () => {
    const r = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs);
    expect(path.basename(r.backupFile)).toBe(`poscraft-lite-backup-${stampOf(nowMs)}.sqlite`);
    expect(readdirSync(backupDir)).toEqual([path.basename(r.backupFile)]);
    const copy = new Database(r.backupFile, { readonly: true });
    try {
      expect(copy.prepare("SELECT store_name FROM store_settings WHERE id = 'MAIN'").get()).toEqual({ store_name: 'Backup Atomic Store' });
    } finally {
      copy.close();
    }
  });

  it('실패: 임시 파일을 쓰지 못하면 정식 이름 파일이 생기지 않고 .pending 도 남지 않는다', async () => {
    const finalName = `poscraft-lite-backup-${stampOf(nowMs)}.sqlite`;
    // 임시 이름 자리에 폴더를 미리 만들어 쓰기가 중간에 실패하게 한다 (USB 를 뽑은 것과 같은 결과)
    mkdirSync(path.join(backupDir, `${finalName}.pending`));
    await expect(runAutoBackupAndPrune(opened, backupDir, 30, nowMs)).rejects.toThrow();
    expect(existsSync(path.join(backupDir, finalName))).toBe(false);
    rmSync(path.join(backupDir, `${finalName}.pending`), { recursive: true, force: true });
    expect(readdirSync(backupDir)).toEqual([]);
  });

  it('정리: 하루 넘은 .pending 은 지우고, 막 생긴 .pending 과 보관 기간 안의 백업은 그대로 둔다 (정상 백업 정리 목록에는 넣지 않음)', async () => {
    const stale = path.join(backupDir, 'poscraft-lite-backup-2026-12-09T03-00-00-000Z.sqlite.pending');
    const fresh = path.join(backupDir, 'poscraft-lite-backup-2026-12-11T02-30-00-000Z.sqlite.pending');
    const kept = path.join(backupDir, 'poscraft-lite-backup-2026-12-01T03-00-00-000Z.sqlite');
    writeFileSync(stale, 'half');
    writeFileSync(fresh, 'half');
    writeFileSync(kept, 'ok');
    utimesSync(stale, new Date(nowMs - 2 * DAY), new Date(nowMs - 2 * DAY));
    utimesSync(fresh, new Date(nowMs - 30 * 60 * 1000), new Date(nowMs - 30 * 60 * 1000));
    utimesSync(kept, new Date(nowMs - 10 * DAY), new Date(nowMs - 10 * DAY));

    const r = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs);
    expect(r.prunedFiles).toEqual([]);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(r.backupFile)).toBe(true);
  });
});
