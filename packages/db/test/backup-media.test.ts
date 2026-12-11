import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, restoreBackupMedia, runAutoBackupAndPrune, type OpenedLiteDb } from '../src/client.js';

// 사진 · 광고 파일(DB 옆 media)도 백업한다 (원본 POS backup.mjs 와 같은 방식):
// 백업 폴더의 media 에 아직 없는 파일만 복사한다. 올린 파일 이름은 upload-<시각>-<무작위> 라 같은 이름 = 같은 내용이다.
let dir = '';
let opened: OpenedLiteDb;
let mediaDir = '';
let backupDir = '';
const nowMs = Date.parse('2026-12-11T05:00:00Z');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'pos-lite-backup-media-'));
  mediaDir = path.join(dir, 'media');
  backupDir = path.join(dir, 'backup');
  mkdirSync(mediaDir, { recursive: true });
  opened = openLiteDb(path.join(dir, 'poscraft-lite.sqlite'));
  initializeStoreIfEmpty(opened, { storeName: 'Media Store', country: 'ID' });
});
afterEach(() => {
  opened.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('백업에 사진 · 광고 파일', () => {
  it('백업 폴더의 media 에 새 파일만 복사하고 임시 파일을 남기지 않는다', async () => {
    writeFileSync(path.join(mediaDir, 'upload-1-aaaaa.jpg'), 'photo-1');
    const r1 = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs, mediaDir);
    expect(r1.mediaCopied).toBe(1);
    writeFileSync(path.join(mediaDir, 'upload-2-bbbbb.mp4'), 'video-2');
    const r2 = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs + 1000, mediaDir);
    expect(r2.mediaCopied).toBe(1); // 이미 있는 파일은 다시 복사하지 않는다
    expect(readdirSync(path.join(backupDir, 'media')).sort()).toEqual(['upload-1-aaaaa.jpg', 'upload-2-bbbbb.mp4']);
    expect(readFileSync(path.join(backupDir, 'media', 'upload-2-bbbbb.mp4'), 'utf8')).toBe('video-2');
  });

  it('media 폴더가 없어도 백업은 된다', async () => {
    rmSync(mediaDir, { recursive: true, force: true });
    const r = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs, mediaDir);
    expect(r.mediaCopied).toBe(0);
    expect(existsSync(r.backupFile)).toBe(true);
  });

  it('되돌릴 때는 지금 media 에 없는 파일만 채운다 (지금 있는 파일은 지우지도 덮지도 않는다)', async () => {
    writeFileSync(path.join(mediaDir, 'upload-1-aaaaa.jpg'), 'photo-1');
    await runAutoBackupAndPrune(opened, backupDir, 30, nowMs, mediaDir);
    // 새 PC: media 가 비었다 + 그 뒤에 올린 파일 하나
    rmSync(mediaDir, { recursive: true, force: true });
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(path.join(mediaDir, 'upload-9-zzzzz.png'), 'later');
    expect(restoreBackupMedia(backupDir, mediaDir)).toBe(1);
    expect(readdirSync(mediaDir).sort()).toEqual(['upload-1-aaaaa.jpg', 'upload-9-zzzzz.png']);
    expect(restoreBackupMedia(backupDir, mediaDir)).toBe(0);
  });
});
