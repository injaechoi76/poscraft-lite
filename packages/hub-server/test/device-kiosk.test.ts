import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders, grantManagerSettings, ownerAppLogin } from './admin-session.js';

/** 예전 PIN 재확인 바디 — 이제는 무시된다 (기기 명령은 점주 세션만, 2026-11-30) */
const OWNER_PIN = { empNo: '0001', pin: '000000' };
const LOCKED = { available: true, isDeviceOwner: true, locked: true, wantsLock: true };
const UNLOCKED = { available: true, isDeviceOwner: true, locked: false, wantsLock: false };

/** 키오스크 3단계 — 관리자 웹 · 사장님앱이 기기 하나를 골라 잠그기 · 풀기 · 기기 소유자 해제 (명령은 하트비트 응답으로) */
describe('기기별 키오스크 원격 제어', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let admin: Record<string, string>;
  const PHONE = { remoteAddress: '192.168.1.70' };

  const heartbeat = async (deviceId: string, extra: Record<string, unknown> = {}) =>
    (
      await hub.app.inject({
        method: 'POST',
        url: '/api/devices/heartbeat',
        payload: { deviceId, deviceKind: 'KDS_PC', label: `KDS ${deviceId}`, kdsRole: 'PREP', ...extra },
        remoteAddress: '192.168.1.80',
      })
    ).json() as { ok: boolean; kioskCommand?: { commandId: string; action: string } };
  const list = async (headers = admin) =>
    ((await hub.app.inject({ method: 'GET', url: '/api/devices/kiosk', headers })).json() as {
      devices: { deviceId: string; kiosk: unknown; pending: { action: string } | null; lastResult: { ok: boolean; action: string; error: string | null } | null }[];
    }).devices;
  const command = (deviceId: string, body: unknown, headers = admin) =>
    hub.app.inject({ method: 'POST', url: `/api/devices/${deviceId}/kiosk`, headers, payload: body });

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Kiosk Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    admin = await adminSessionHeaders(hub);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('관리자 로그인 없이는 목록 · 명령 모두 안 된다', async () => {
    await heartbeat('TAB-1', { kiosk: UNLOCKED });
    expect((await hub.app.inject({ method: 'GET', url: '/api/devices/kiosk' })).statusCode).toBe(401);
    expect((await command('TAB-1', { action: 'lock' }, {})).statusCode).toBe(401);
  });

  it('하트비트로 알린 잠금 상태가 목록에 보이고, 잠그기는 PIN 없이 명령이 쌓여 그 기기 하트비트 응답으로 간다', async () => {
    expect((await list()).find((d) => d.deviceId === 'TAB-1')?.kiosk).toEqual(UNLOCKED);
    const res = await command('TAB-1', { action: 'lock' });
    expect(res.statusCode).toBe(200);
    expect((await list()).find((d) => d.deviceId === 'TAB-1')?.pending).toMatchObject({ action: 'lock' });
    // 다른 기기에는 가지 않는다
    expect((await heartbeat('TAB-2', { kiosk: UNLOCKED })).kioskCommand).toBeUndefined();
    const hb = await heartbeat('TAB-1', { kiosk: UNLOCKED });
    expect(hb.kioskCommand).toMatchObject({ action: 'lock' });
    // 기기가 실행하고 결과를 돌려주면 명령이 지워지고 결과 · 새 상태가 남는다
    const after = await heartbeat('TAB-1', { kiosk: LOCKED, kioskAck: { commandId: hb.kioskCommand!.commandId, ok: true } });
    expect(after.kioskCommand).toBeUndefined();
    const row = (await list()).find((d) => d.deviceId === 'TAB-1')!;
    expect(row.pending).toBeNull();
    expect(row.kiosk).toEqual(LOCKED);
    expect(row.lastResult).toMatchObject({ action: 'lock', ok: true });
  });

  it('풀기 · 기기 소유자 해제는 매장주(점주) 세션만 — [설정] 권한을 받은 매니저(관리자 웹 · 사장님앱)도 403 OWNER_ONLY', async () => {
    await grantManagerSettings(hub);
    // 매니저 웹 계정 하나로 관리자 웹 · 사장님앱 세션을 각각 받는다 (계정을 다시 만들면 앞 세션이 끝나므로 한 번만)
    const account = await ownerAppLogin(hub, '1001');
    const bearer = async (url: string, from = {}) => {
      const res = await hub.app.inject({ method: 'POST', url, payload: account, ...from });
      expect(res.statusCode, url).toBe(200);
      return { authorization: `Bearer ${(res.json() as { sessionToken: string }).sessionToken}` };
    };
    const managerWeb = await bearer('/api/admin/login');
    const managerApp = await bearer('/api/owner/login', PHONE);
    // [설정] 권한이 있어 목록은 본다
    expect((await list(managerWeb)).find((d) => d.deviceId === 'TAB-1')?.kiosk).toEqual(LOCKED);
    const outcome = (res: { statusCode: number; json(): unknown }) => `${res.statusCode} ${(res.json() as { code?: string }).code}`;
    for (const action of ['unlock', 'releaseDeviceOwner']) {
      expect(outcome(await command('TAB-1', { action }, managerWeb)), action).toBe('403 OWNER_ONLY');
      // 예전 PIN 재확인 바디를 넣어도 점주 세션이 아니면 안 된다
      expect(outcome(await command('TAB-1', { action, auth: OWNER_PIN }, managerWeb)), action).toBe('403 OWNER_ONLY');
      const viaApp = await hub.app.inject({ method: 'POST', url: '/api/owner/devices/TAB-1/kiosk', headers: managerApp, payload: { action }, ...PHONE });
      expect(outcome(viaApp), action).toBe('403 OWNER_ONLY');
    }
    // 거절된 명령은 쌓이지 않는다
    expect((await list()).find((d) => d.deviceId === 'TAB-1')?.pending).toBeNull();
    expect((await command('TAB-1', { action: 'unlock' })).statusCode).toBe(200);
    const hb = await heartbeat('TAB-1', { kiosk: LOCKED });
    expect(hb.kioskCommand).toMatchObject({ action: 'unlock' });
    // 실패 결과도 그대로 보인다
    await heartbeat('TAB-1', { kiosk: LOCKED, kioskAck: { commandId: hb.kioskCommand!.commandId, ok: false, error: 'NOT_DEVICE_OWNER' } });
    expect((await list()).find((d) => d.deviceId === 'TAB-1')?.lastResult).toMatchObject({ action: 'unlock', ok: false, error: 'NOT_DEVICE_OWNER' });
  });

  it('잠금 기능을 알리지 않은 기기(예전 앱 · 브라우저)와 모르는 기기는 거절한다', async () => {
    await heartbeat('OLD-1');
    expect((await command('OLD-1', { action: 'lock' })).statusCode).toBe(409);
    await heartbeat('WEB-1', { kiosk: { available: false, isDeviceOwner: false, locked: false, wantsLock: false } });
    expect((await command('WEB-1', { action: 'lock' })).statusCode).toBe(409);
    expect((await command('NOPE', { action: 'lock' })).statusCode).toBe(404);
  });

  it('앱 업데이트 명령은 PIN 없이, 앱 버전은 목록에 보인다', async () => {
    await heartbeat('TAB-3', { kiosk: UNLOCKED, appVersion: '0.1.0+20261130.0100' });
    const row = (await hub.app.inject({ method: 'GET', url: '/api/devices/kiosk', headers: admin })).json() as { devices: { deviceId: string; appVersion?: string }[] };
    expect(row.devices.find((d) => d.deviceId === 'TAB-3')?.appVersion).toBe('0.1.0+20261130.0100');
    expect((await command('TAB-3', { action: 'update' })).statusCode).toBe(200);
    expect((await heartbeat('TAB-3', { kiosk: UNLOCKED })).kioskCommand).toMatchObject({ action: 'update' });
  });

  it('같은 기기 고유번호(앱을 다시 깔아 이름이 바뀜)면 옛 줄을 지우고 최신 한 줄만 남긴다 · 기록 지우기는 매장주만', async () => {
    await heartbeat('OLD-NAME', { kiosk: UNLOCKED, hardwareId: 'aid-123' });
    await heartbeat('NEW-NAME', { kiosk: UNLOCKED, hardwareId: 'aid-123' });
    const ids = (await list()).map((d) => d.deviceId);
    expect(ids).toContain('NEW-NAME');
    expect(ids).not.toContain('OLD-NAME');
    // 다른 기기는 그대로
    await heartbeat('OTHER', { kiosk: UNLOCKED, hardwareId: 'aid-999' });
    expect((await list()).map((d) => d.deviceId)).toEqual(expect.arrayContaining(['NEW-NAME', 'OTHER']));

    expect((await hub.app.inject({ method: 'DELETE', url: '/api/devices/OTHER' })).statusCode).toBe(401);
    const del = await hub.app.inject({ method: 'DELETE', url: '/api/devices/OTHER', headers: admin });
    expect(del.statusCode).toBe(200);
    expect((await list()).map((d) => d.deviceId)).not.toContain('OTHER');
  });

  it('24시간 넘게 신호가 없는 옛 기록(공유기 바꾸기 전 · 다시 깔기 전)은 모든 목록에서 빠진다 — 다시 켜면 다시 생긴다', async () => {
    await heartbeat('STALE-1', { kiosk: UNLOCKED });
    opened.sqlite.prepare("UPDATE connected_devices SET last_seen_at = ? WHERE device_id = 'STALE-1'").run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
    // 기기 잠금 목록 · 관리자 웹 처음 데이터 · 사장님앱 매장 상태가 모두 같은 목록
    expect((await list()).map((d) => d.deviceId)).not.toContain('STALE-1');
    const boot = (await hub.app.inject({ method: 'GET', url: '/api/store/bootstrap', headers: admin })).json() as { devices: { deviceId: string }[] };
    expect(boot.devices.map((d) => d.deviceId)).not.toContain('STALE-1');
    expect(opened.sqlite.prepare("SELECT count(*) n FROM connected_devices WHERE device_id = 'STALE-1'").get()).toEqual({ n: 0 });
    // 같은 기기를 다시 켜면 다음 하트비트에 다시 보인다
    await heartbeat('STALE-1', { kiosk: UNLOCKED });
    expect((await list()).map((d) => d.deviceId)).toContain('STALE-1');
  });

  it('사장님앱: 사장님앱 세션 + 설정 권한 (외부 접속으로도 된다)', async () => {
    const login = await hub.app.inject({ method: 'POST', url: '/api/owner/login', payload: await ownerAppLogin(hub), ...PHONE });
    const ownerApp = { authorization: `Bearer ${(login.json() as { sessionToken: string }).sessionToken}` };
    expect((await hub.app.inject({ method: 'GET', url: '/api/owner/devices/kiosk', ...PHONE })).statusCode).toBe(401);
    const got = await hub.app.inject({ method: 'GET', url: '/api/owner/devices/kiosk', headers: ownerApp, ...PHONE });
    expect(got.statusCode).toBe(200);
    expect((got.json() as { devices: { deviceId: string }[] }).devices.map((d) => d.deviceId)).toContain('TAB-1');
    const lock = await hub.app.inject({ method: 'POST', url: '/api/owner/devices/TAB-1/kiosk', headers: ownerApp, payload: { action: 'lock' }, ...PHONE });
    expect(lock.statusCode).toBe(200);
    expect((await heartbeat('TAB-1', { kiosk: UNLOCKED })).kioskCommand).toMatchObject({ action: 'lock' });
    const viaGateway = await hub.app.inject({ method: 'GET', url: '/api/owner/devices/kiosk', headers: { ...ownerApp, 'x-poscraft-gateway': 'x' } });
    expect(viaGateway.statusCode).toBe(200);
    // 캐셔는 사장님앱에 못 들어온다 — 설정 권한 확인은 세션 훅 + 처리부
  });
});
