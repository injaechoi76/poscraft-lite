import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-backup-dir-test');
const DB_DIR = path.join(WORK, 'store-data');

// 백업 폴더가 비어 있거나 상대 경로이면 프로그램을 실행한 위치(cwd)가 아니라 DB 파일 옆을 기준으로 한다.
// (설치본은 cwd 가 설치 폴더라 쓰기 권한이 없고, 개발 중에는 저장소 루트에 backup/ 이 생겼다)
describe('백업 폴더 위치', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let admin: Record<string, string>;

  const runBackup = async (): Promise<string> => {
    const res = await fetch(`${base}/api/backup/run`, { method: 'POST', headers: admin });
    expect(res.status).toBe(200);
    return ((await res.json()) as { backupFile: string }).backupFile;
  };
  const setBackupDir = async (backupDir: string | null) => {
    const res = await fetch(`${base}/api/store/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...admin },
      body: JSON.stringify({ backupDir }),
    });
    expect(res.status).toBe(200);
  };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(DB_DIR, { recursive: true });
    opened = openLiteDb(path.join(DB_DIR, 'poscraft-lite.sqlite'));
    initializeStoreIfEmpty(opened, { storeName: 'Backup Dir Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('비어 있으면 DB 파일 옆 backup 폴더에 쓴다', async () => {
    await setBackupDir(null);
    expect(path.dirname(await runBackup())).toBe(path.join(DB_DIR, 'backup'));
  });

  it('상대 경로(./backup 등)는 DB 폴더 기준으로 푼다', async () => {
    await setBackupDir('./backup');
    expect(path.dirname(await runBackup())).toBe(path.join(DB_DIR, 'backup'));
    await setBackupDir('daily');
    expect(path.dirname(await runBackup())).toBe(path.join(DB_DIR, 'daily'));
  });

  it('절대 경로는 그대로 쓴다', async () => {
    const abs = path.join(WORK, 'usb-drive');
    await setBackupDir(abs);
    expect(path.dirname(await runBackup())).toBe(abs);
  });

  it('메모리 DB 허브는 백업을 거절하고 실행 위치에 폴더를 만들지 않는다', async () => {
    const mem = openLiteDb(':memory:');
    initializeStoreIfEmpty(mem, { storeName: 'Memory Store', country: 'KR', seedSampleCatalog: false });
    const memHub = await startLiteHubServer({ openedDb: mem, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    try {
      const res = await fetch(`http://127.0.0.1:${memHub.port}/api/backup/run`, { method: 'POST', headers: await adminSessionHeaders(memHub) });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe('BACKUP_NEEDS_FILE_DB');
      expect(fs.existsSync(path.join(process.cwd(), 'backup'))).toBe(false);
    } finally {
      await memHub.close();
      mem.close();
    }
  });
});
