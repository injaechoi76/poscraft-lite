import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer } from '../src/index.js';

// 승인 알림 발신 주소: 허브는 core normalizeApprovalSender 하나로 판단하고, 맞지 않으면 알림 기능만 끈다(허브는 그대로 뜬다)
const bootWith = async (approvalSender: string) => {
  const opened = openLiteDb(':memory:');
  initializeStoreIfEmpty(opened, { storeName: 'Sender', country: 'KR', seedSampleCatalog: false });
  const hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, approvalSender });
  const base = `http://127.0.0.1:${hub.port}`;
  const post = (url: string, body: unknown) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const health = await fetch(`${base}/api/health`);
    expect((await post('/api/admin/auth/setup', { empNo: '0001', pin: '000000', loginId: 'sender-owner', password: 'sender pass 42' })).status).toBe(200);
    const login = (await (await post('/api/owner/login', { loginId: 'sender-owner', password: 'sender pass 42' })).json()) as { sessionToken: string };
    const boot = (await (await fetch(`${base}/api/owner/bootstrap`, { headers: { authorization: `Bearer ${login.sessionToken}` } })).json()) as { today: { approvalPush?: boolean } };
    return { healthStatus: health.status, approvalPush: boot.today.approvalPush === true };
  } finally {
    await hub.close();
    opened.close();
  }
};

describe('승인 알림 발신 주소 — 허브', () => {
  it('원하는 도메인(https://push.poscraft.biz)으로 알림을 켠다', async () => {
    expect(await bootWith('https://push.poscraft.biz')).toEqual({ healthStatus: 200, approvalPush: true });
  });
  it('예전 workers.dev 주소(v0.1.6~0.1.9 설치본)도 그대로 켠다', async () => {
    expect(await bootWith('https://lite-approval-0a1b2c.example-acct.workers.dev')).toEqual({ healthStatus: 200, approvalPush: true });
  });
  it('규칙에 맞지 않으면 알림만 꺼지고 허브는 정상이다', async () => {
    for (const bad of ['http://push.poscraft.biz', 'https://203.0.113.7', 'https://push.poscraft.biz/send']) {
      expect(await bootWith(bad), bad).toEqual({ healthStatus: 200, approvalPush: false });
    }
  });
  it('허브와 설치 파일 만들기가 같은 검사 함수를 쓴다 (각자 정규식을 두지 않는다)', () => {
    const hubSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/index.ts'), 'utf8');
    const pack = fs.readFileSync(path.resolve(import.meta.dirname, '../../../tools/package-desktop.mjs'), 'utf8');
    expect(hubSrc).toMatch(/const pushOrigin = normalizeApprovalSender\(sender\);/);
    expect(pack).toMatch(/normalizeApprovalSender\(sender\)/);
    for (const src of [hubSrc, pack]) expect(src).not.toMatch(/lite-approval-\[a-f0-9\]/);
  });
});
