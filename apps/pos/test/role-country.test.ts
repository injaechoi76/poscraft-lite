import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { syncRoleFileCountry } from '../src/main/role-country.js';

// 매장 DB 의 국가(관리자 웹에서 바꿀 수 있음)와 %APPDATA%\POSCraft-Lite\device-role.json 의 country 가 다르면,
// DB 를 가진 역할(통합 · 2-PC 메인 · 2-PC 관리자+DB)에서는 역할 파일의 country 만 DB 값으로 맞춘다.
// 설치기(바로가기 이름 · 다시 설치 때 국가 미리 고르기)와 빈 DB 만들기 · 복원 실패 창 언어가 역할 파일을 읽기 때문.
const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261214-role-country-test');
afterAll(() => fs.rmSync(WORK, { recursive: true, force: true }));
let n = 0;
const roleFile = (content: string) => {
  const dir = path.join(WORK, String(++n));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'device-role.json');
  fs.writeFileSync(file, content);
  return file;
};
const installerJson = (role: string, country: string) =>
  JSON.stringify({ role, country, seedSample: true, staticIpEnabled: false, fixedIp: '10.20.30.40', subnetMask: '255.255.255.0', gateway: '10.20.30.1', dnsServers: '8.8.8.8, 1.1.1.1' });

describe('역할 파일 국가를 매장 DB 국가로 맞추기', () => {
  it('다르면 country 만 DB 값으로 바꾸고 다른 칸은 그대로 둔다', () => {
    const file = roleFile(installerJson('ALL_IN_ONE', 'KR'));
    expect(syncRoleFileCountry(file, 'ID')).toBe('updated');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after).toEqual({ ...JSON.parse(installerJson('ALL_IN_ONE', 'KR')), country: 'ID' });
    expect(Object.keys(after)).toEqual(Object.keys(JSON.parse(installerJson('ALL_IN_ONE', 'KR'))));
    // 임시 파일을 남기지 않는다
    expect(fs.readdirSync(path.dirname(file))).toEqual(['device-role.json']);
  });

  it('2-PC 메인 · 2-PC 관리자+DB 도 맞춘다(관리자 PC 는 동기화로 메인과 같은 DB 국가)', () => {
    for (const role of ['MAIN_POS_ONLY', 'ADMIN_DB_ONLY']) {
      const file = roleFile(installerJson(role, 'ID'));
      expect(syncRoleFileCountry(file, 'KR'), role).toBe('updated');
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).country).toBe('KR');
    }
  });

  it('같으면 파일을 다시 쓰지 않는다', () => {
    const file = roleFile(installerJson('ALL_IN_ONE', 'ID'));
    const before = fs.statSync(file).mtimeMs;
    const raw = fs.readFileSync(file, 'utf8');
    expect(syncRoleFileCountry(file, 'ID')).toBe('same');
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    expect(fs.statSync(file).mtimeMs).toBe(before);
  });

  it('DB 없는 역할(보조 계산대 · KDS-PC) · 파일 없음 · 깨진 파일 · 이상한 국가 값은 건드리지 않는다', () => {
    for (const role of ['SUB_POS', 'KDS_PREP', 'KDS_MONITOR']) {
      const file = roleFile(JSON.stringify({ role }));
      expect(syncRoleFileCountry(file, 'ID'), role).toBe('skipped');
      expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify({ role }));
    }
    expect(syncRoleFileCountry(path.join(WORK, 'none', 'device-role.json'), 'ID')).toBe('skipped');
    const broken = roleFile('{not json');
    expect(syncRoleFileCountry(broken, 'ID')).toBe('skipped');
    expect(fs.readFileSync(broken, 'utf8')).toBe('{not json');
    const ok = roleFile(installerJson('ALL_IN_ONE', 'KR'));
    for (const bad of ['', 'id', 'KOR', null, undefined]) expect(syncRoleFileCountry(ok, bad as string), String(bad)).toBe('skipped');
  });

  it('쓰다 실패해도 던지지 않고(계산대 시작은 계속) 원래 파일을 그대로 둔다', () => {
    const file = roleFile(installerJson('ALL_IN_ONE', 'KR'));
    const raw = fs.readFileSync(file, 'utf8');
    const failing = { ...fs, renameSync: () => { throw new Error('disk full'); } } as unknown as typeof fs;
    let result = '';
    expect(() => (result = syncRoleFileCountry(file, 'ID', failing))).not.toThrow();
    expect(result).toBe('failed');
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['device-role.json']);
  });
});

describe('계산대 프로그램이 부르는 곳', () => {
  const main = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main/index.ts'), 'utf8');
  it('허브를 켠 뒤(DB 국가를 읽을 수 있을 때) 한 번, 모든 창이 닫혀 끝나기 전에 한 번 맞춘다 — DB 를 가진 역할만', () => {
    const start = main.indexOf('hub = await startLiteHubServer({');
    const call = main.indexOf('syncRoleCountryWithDb()', start);
    expect(start).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(start);
    const closeHandler = main.slice(main.indexOf("app.on('window-all-closed'"));
    expect(closeHandler.slice(0, closeHandler.indexOf('});') + 3)).toMatch(/syncRoleCountryWithDb\(\);\s*\n\s*quitAfterHubClosed\(hub,/);
    expect(main).toMatch(/syncRoleFileCountry\(path\.join\(app\.getPath\('userData'\), 'device-role\.json'\), hub\.domain\.getSettings\(\)\.country\)/);
  });
});
