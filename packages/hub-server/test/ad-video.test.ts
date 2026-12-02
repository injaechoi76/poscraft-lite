import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// 광고 동영상: 관리자 웹이 파일 그대로 올리고, 태블릿·고객화면의 <video> 가 Range(부분 전송)로 끊어 읽는다
describe('광고 동영상 — 업로드 · 부분 전송', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let admin: { authorization: string };
  let mediaDir: string;
  // 내용이 위치마다 다른 가짜 MP4 (부분 전송 바이트 확인용)
  const video = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

  beforeAll(async () => {
    mediaDir = path.resolve(import.meta.dirname, '../../../TEMP/20261129-ad-video-test');
    rmSync(mediaDir, { recursive: true, force: true });
    mkdirSync(mediaDir, { recursive: true });
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Ad Video Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, mediaDir });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
  });

  afterAll(async () => {
    await hub.close();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  const upload = (body: Buffer, contentType: string, headers: Record<string, string> = admin) =>
    fetch(`${base}/api/media/upload-video`, { method: 'POST', headers: { 'content-type': contentType, ...headers }, body });

  it('관리자 로그인 없이는 올릴 수 없고, 동영상이 아닌 형식은 거절한다', async () => {
    const anon = await upload(video, 'video/mp4', {});
    await anon.arrayBuffer();
    expect(anon.status).toBe(401);
    const wrong = await upload(video, 'application/octet-stream');
    await wrong.arrayBuffer();
    expect([400, 415]).toContain(wrong.status);
  });

  it('MP4 를 그대로 저장하고, 전체 · 앞부분 · 뒷부분 · 범위 밖 요청에 맞게 답한다', async () => {
    const res = await upload(video, 'video/mp4');
    expect(res.status).toBe(200);
    const up = (await res.json()) as { url: string; bytes: number };
    expect(up.url).toMatch(/^\/media\/upload-.+\.mp4$/);
    expect(up.bytes).toBe(video.length);

    const full = await fetch(`${base}${up.url}`);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('video/mp4');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await full.arrayBuffer()).equals(video)).toBe(true);

    const head = await fetch(`${base}${up.url}`, { headers: { range: 'bytes=100-199' } });
    expect(head.status).toBe(206);
    expect(head.headers.get('content-range')).toBe(`bytes 100-199/${video.length}`);
    expect(Buffer.from(await head.arrayBuffer()).equals(video.subarray(100, 200))).toBe(true);

    const open = await fetch(`${base}${up.url}`, { headers: { range: 'bytes=4000-' } });
    expect(open.status).toBe(206);
    expect(Buffer.from(await open.arrayBuffer()).equals(video.subarray(4000))).toBe(true);

    const tail = await fetch(`${base}${up.url}`, { headers: { range: 'bytes=-96' } });
    expect(tail.status).toBe(206);
    expect(tail.headers.get('content-range')).toBe(`bytes 4000-4095/${video.length}`);
    expect(Buffer.from(await tail.arrayBuffer()).equals(video.subarray(4000))).toBe(true);

    const beyond = await fetch(`${base}${up.url}`, { headers: { range: 'bytes=5000-6000' } });
    await beyond.arrayBuffer();
    expect(beyond.status).toBe(416);
  });

  it('WebM 도 받고, 동영상 광고 장을 저장하면 그대로 돌려준다', async () => {
    const res = await upload(video, 'video/webm');
    const up = (await res.json()) as { url: string };
    expect(up.url).toMatch(/\.webm$/);
    const cfg = (await (await fetch(`${base}/api/ads`)).json()) as Record<string, unknown>;
    const saved = await fetch(`${base}/api/ads`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...admin },
      body: JSON.stringify({ ...cfg, cdpSlides: [{ id: 'V1', type: 'video', videoUrl: up.url, text: '' }] }),
    });
    expect(saved.status).toBe(200);
    const back = (await saved.json()) as { cdpSlides: { type: string; videoUrl?: string }[] };
    expect(back.cdpSlides[0]).toMatchObject({ type: 'video', videoUrl: up.url });
  });
});
