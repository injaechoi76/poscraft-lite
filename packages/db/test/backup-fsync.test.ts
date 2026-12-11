import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// .pending 에 다 쓴 백업은 디스크에 내린(fsync) 뒤에 정식 이름을 붙인다 (원본 POS backup.mjs 와 같은 순서)
const calls: string[] = [];
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    fsyncSync: (fd: number) => {
      calls.push('fsync');
      return real.fsyncSync(fd);
    },
    renameSync: (from: string, to: string) => {
      calls.push(`rename ${path.basename(String(from))} -> ${path.basename(String(to))}`);
      return real.renameSync(from, to);
    },
  };
});

const { initializeStoreIfEmpty, openLiteDb, runAutoBackupAndPrune } = await import('../src/client.js');
const dir = mkdtempSync(path.join(os.tmpdir(), 'pos-lite-backup-fsync-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('백업 fsync 순서', () => {
  it('정식 이름으로 바꾸기 바로 앞에 fsync 가 있다', async () => {
    const opened = openLiteDb(path.join(dir, 'poscraft-lite.sqlite'));
    initializeStoreIfEmpty(opened, { storeName: 'Fsync Store', country: 'KR' });
    calls.length = 0;
    const { backupFile } = await runAutoBackupAndPrune(opened, path.join(dir, 'backup'), 30, Date.parse('2026-12-11T05:00:00Z'));
    opened.close();
    const i = calls.indexOf(`rename ${path.basename(backupFile)}.pending -> ${path.basename(backupFile)}`);
    expect(i).toBeGreaterThan(0);
    expect(calls[i - 1]).toBe('fsync');
  });
});
