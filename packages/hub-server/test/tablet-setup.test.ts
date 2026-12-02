import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { loadOrCreateAdbKey } from '../src/adb-client.js';
import { adminSessionHeaders, grantManagerSettings, ownerAppLogin, webSessionHeaders } from './admin-session.js';
import { startFakeAdbd } from './fake-adbd.js';

/** 관리자 웹 "태블릿 설치 · 잠금" — 가짜 태블릿(adbd)으로 정보 · 설치 · 홈 앱 · 기기 소유자 · 실행까지 */
describe('태블릿 설치 · 잠금 API (/api/tablets/*)', () => {
  const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-tablet-setup-test');
  const keyPath = path.join(WORK, 'adb-key.pem');
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let admin: Record<string, string> = {};
  let accounts = 0;
  let owner = '';
  const apk = randomBytes(30_000);
  let fake: ReturnType<typeof startFakeAdbd>;
  /** 예전 PIN 재확인 바디 — 이제는 무시된다 (태블릿 설치는 점주 세션만, 2026-11-30) */
  const OWNER_PIN = { empNo: '0001', pin: '000000' };

  const post = async (p: string, body: unknown, as: Record<string, string> = admin) => {
    const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...as }, body: JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(path.join(WORK, 'downloads'), { recursive: true });
    fs.writeFileSync(path.join(WORK, 'downloads', 'POSCraft-Lite-KDS.apk'), apk);
    const pem = loadOrCreateAdbKey(keyPath);
    const publicPem = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'pem' }).toString();
    fake = startFakeAdbd({
      approve: true,
      publicPem,
      respond: (cmd) => {
        if (cmd === 'getprop ro.build.version.release') return '11\n';
        if (cmd === 'getprop ro.build.version.sdk') return '30\n';
        if (cmd.startsWith('dumpsys account')) return `${accounts}\n`;
        if (cmd.startsWith('dumpsys device_policy')) return owner ? `  Device Owner: \n    admin=ComponentInfo{${owner}/x.Receiver}\n` : '';
        if (cmd === 'pm list packages') return 'package:com.android.settings\npackage:kr.pos.kds\npackage:biz.poscraft.lite.kds\n';
        if (cmd.startsWith('cmd package set-home-activity')) return 'Success\n';
        if (cmd.startsWith('dpm set-device-owner')) return 'Success: Device owner set to package ComponentInfo{biz.poscraft.lite.kds/.KioskAdminReceiver}\n';
        if (cmd.startsWith('am start')) return 'Starting: Intent { cmp=biz.poscraft.lite.kds/.MainActivity }\n';
        return '';
      },
    });
    const adbPort = await fake.listen();
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Tablet Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      downloadsDir: path.join(WORK, 'downloads'),
      tabletAdbPort: adbPort,
      tabletAdbKeyPath: keyPath,
    });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    fake.server.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('관리자 웹 로그인 + 매장주(점주) 세션이어야 한다 — [설정] 권한을 받은 매니저도 403 OWNER_ONLY', async () => {
    const res = await fetch(`${base}/api/tablets/probe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ auth: OWNER_PIN, ip: '127.0.0.1' }) });
    expect(res.status).toBe(401);
    await grantManagerSettings(hub);
    const managerWeb = await webSessionHeaders(hub, '1001');
    for (const p of ['/api/tablets/probe', '/api/tablets/setup']) {
      const r = await post(p, { ip: '127.0.0.1', app: 'kds' }, managerWeb);
      expect(`${r.status} ${String(r.data.code)}`, p).toBe('403 OWNER_ONLY');
    }
    // 예전 PIN 재확인 바디를 넣어도 점주 세션이 아니면 안 된다
    expect((await post('/api/tablets/probe', { auth: OWNER_PIN, ip: '127.0.0.1' }, managerWeb)).data.code).toBe('OWNER_ONLY');
    expect(fake.commands).toHaveLength(0);
    expect((await post('/api/tablets/probe', { ip: 'not-an-ip' })).status).toBe(400);
  });

  it('기기 정보: 모델 · 안드로이드 · 계정 수 · 기기 소유자 · 설치된 앱 · 다른 POS 앱', async () => {
    owner = 'kr.pos.kds';
    const r = await post('/api/tablets/probe', { ip: '127.0.0.1' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ model: 'FakeTab', android: '11', sdk: 30, accounts: 0, deviceOwner: 'kr.pos.kds', installed: ['biz.poscraft.lite.kds'], otherPosApps: ['kr.pos.kds'] });
  });

  it('다른 앱이 기기 소유자면 설치 · 홈 앱까지 하고 기기 소유자 단계에서 멈춘다', async () => {
    owner = 'kr.pos.kds';
    const r = await post('/api/tablets/setup', { ip: '127.0.0.1', app: 'kds', kdsRole: 'PREP', deviceOwner: true });
    const steps = r.data.steps as { key: string; ok: boolean }[];
    expect(steps.map((s) => `${s.key}:${s.ok}`)).toEqual(['connect:true', 'install:true', 'home:true', 'deviceOwner:false']);
    expect(fake.installed()?.equals(apk)).toBe(true);
  });

  it('계정이 있으면 기기 소유자를 지정하지 않는다', async () => {
    owner = '';
    accounts = 1;
    const r = await post('/api/tablets/setup', { ip: '127.0.0.1', app: 'kds', deviceOwner: true });
    expect((r.data.steps as { key: string; ok: boolean }[]).at(-1)).toMatchObject({ key: 'deviceOwner', ok: false });
  });

  it('설치 → 홈 앱 → 기기 소유자 → 역할을 넘겨 새로 실행', async () => {
    owner = '';
    accounts = 0;
    fake.commands.length = 0;
    const r = await post('/api/tablets/setup', { ip: '127.0.0.1', app: 'kds', kdsRole: 'SERVE', deviceOwner: true });
    const steps = r.data.steps as { key: string; ok: boolean }[];
    expect(steps.map((s) => `${s.key}:${s.ok}`)).toEqual(['connect:true', 'install:true', 'home:true', 'deviceOwner:true', 'launch:true']);
    expect(fake.commands).toContain('cmd package set-home-activity biz.poscraft.lite.kds/.HomeAlias');
    expect(fake.commands).toContain('dpm set-device-owner biz.poscraft.lite.kds/.KioskAdminReceiver');
    expect(fake.commands.find((c) => c.startsWith('am start'))).toMatch(/^am start -S -n biz\.poscraft\.lite\.kds\/\.MainActivity --es poscraft_kds_role SERVE/);
    // 세워 두는 태블릿은 자동 회전 · 회전 제안을 끈다 — 켜 두면 가속도 센서가 계속 돌아 rk3566 기종은 CPU 코어 하나를 늘 쓴다 (둘 다 꺼야 멎는다). 앱을 켜기 전에 끈다
    const rotationOff = ['settings put system accelerometer_rotation 0', 'settings put secure show_rotation_suggestions 0'].map((c) => fake.commands.indexOf(c));
    expect(rotationOff.every((i) => i >= 0)).toBe(true);
    expect(Math.max(...rotationOff)).toBeLessThan(fake.commands.findIndex((c) => c.startsWith('am start')));
  });

  it('사장님앱(/api/owner/tablets/*): 매장주(점주)의 사장님앱 세션, 매장 공유기 안에서만 (외부 접속 중계 X)', async () => {
    const login = await hub.app.inject({ method: 'POST', url: '/api/owner/login', payload: await ownerAppLogin(hub), remoteAddress: '192.168.1.60' });
    const ownerApp = { authorization: `Bearer ${(login.json() as { sessionToken: string }).sessionToken}` };
    const call = (headers: Record<string, string>, remoteAddress = '192.168.1.60') =>
      hub.app.inject({ method: 'POST', url: '/api/owner/tablets/probe', headers, payload: { ip: '127.0.0.1' }, remoteAddress });
    expect((await call({})).statusCode).toBe(401);
    // [설정] 권한을 받은 매니저의 사장님앱 세션도 점주가 아니면 403
    const mgrLogin = await hub.app.inject({ method: 'POST', url: '/api/owner/login', payload: await ownerAppLogin(hub, '1001'), remoteAddress: '192.168.1.60' });
    expect(mgrLogin.statusCode).toBe(200);
    const managerApp = { authorization: `Bearer ${(mgrLogin.json() as { sessionToken: string }).sessionToken}` };
    const refused = await call(managerApp);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'OWNER_ONLY' });
    // 휴대폰(같은 공유기)에서 — 메인 PC 가 아니어도 된다
    owner = '';
    const ok = await call(ownerApp);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ model: 'FakeTab' });
    // 외부 접속 중계로 들어온 요청은 거절
    const viaGateway = await call({ ...ownerApp, 'x-poscraft-gateway': 'x' }, '127.0.0.1');
    expect(viaGateway.statusCode).toBe(403);
    expect(viaGateway.json()).toMatchObject({ code: 'LAN_ONLY' });
    // 관리자 웹 경로는 그대로 메인 PC 에서만
    const adminFromLan = await hub.app.inject({ method: 'POST', url: '/api/tablets/probe', headers: admin, payload: { ip: '127.0.0.1' }, remoteAddress: '192.168.1.60' });
    expect(adminFromLan.statusCode).toBe(403);
    expect(adminFromLan.json()).toMatchObject({ code: 'MAIN_PC_ONLY' });
  });

  it('APK 파일이 없으면 404, 2-PC 관리자 PC 허브는 받지 않는다(라우트 막기)', async () => {
    expect((await post('/api/tablets/setup', { ip: '127.0.0.1', app: 'table-order', tableId: 'T01' })).status).toBe(404);
  });
});
