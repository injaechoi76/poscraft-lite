import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readInstallCountry } from '../src/main/device-role.js';

// 🔸 2026-12-14 사용자 결정: 시작 메뉴 바로가기 언어는 "설치 때 고른 국가" 기준이다 — 관리자 웹에서 매장 국가를 바꿔도 바로가기는 설치 국가 그대로.
// 그래서 계산대는 역할 파일(device-role.json)을 고치지 않고(예전 fadde38 의 국가 맞추기 제거), 읽은 설치 국가를 허브에 넘겨 공유기 교체 안내가 실제 바로가기 이름을 부르게 한다.
const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261214-install-country-test');
afterAll(() => fs.rmSync(WORK, { recursive: true, force: true }));
const roleFile = (name: string, body: string) => {
  const dir = path.join(WORK, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'device-role.json'), body);
  return path.join(dir, 'device-role.json');
};

describe('설치 국가 읽기 (readInstallCountry)', () => {
  it('설치 프로그램이 쓴 역할 파일의 country(KR · ID)를 읽는다', () => {
    expect(readInstallCountry(roleFile('kr', '{"role":"ALL_IN_ONE","country":"KR","seedSample":true}'))).toBe('KR');
    expect(readInstallCountry(roleFile('id', '﻿{"role":"MAIN_POS_ONLY","country":"ID"}'))).toBe('ID');
  });
  it('파일이 없거나 · 깨졌거나 · 국가가 없거나 모르는 값이면 undefined (허브가 매장 국가를 쓴다)', () => {
    expect(readInstallCountry(path.join(WORK, 'none', 'device-role.json'))).toBeUndefined();
    expect(readInstallCountry(roleFile('broken', '{"role":'))).toBeUndefined();
    expect(readInstallCountry(roleFile('no-country', '{"role":"ALL_IN_ONE"}'))).toBeUndefined();
    expect(readInstallCountry(roleFile('odd', '{"role":"ALL_IN_ONE","country":"kr"}'))).toBeUndefined();
  });
});

describe('계산대 프로그램', () => {
  const main = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main/index.ts'), 'utf8');
  it('역할 파일 국가를 DB 국가로 바꾸지 않는다 (국가 맞추기 없음)', () => {
    expect(fs.existsSync(path.resolve(import.meta.dirname, '../src/main/role-country.ts'))).toBe(false);
    expect(main).not.toMatch(/role-country|syncRoleFileCountry|syncRoleCountryWithDb/);
    expect(main).not.toMatch(/(writeFileSync|renameSync)\([^)]*device-role/);
    const closeHandler = main.slice(main.indexOf("app.on('window-all-closed'"));
    expect(closeHandler.slice(0, closeHandler.indexOf('});') + 3)).toMatch(/app\.on\('window-all-closed', \(\) => \{\s*\n\s*quitAfterHubClosed\(hub,/);
  });
  it('허브를 켤 때 역할 파일의 설치 국가를 넘긴다', () => {
    const start = main.slice(main.indexOf('hub = await startLiteHubServer({'));
    expect(start.slice(0, start.indexOf('});'))).toMatch(/installCountry/);
    expect(main).toMatch(/readInstallCountry\(path\.join\(userDataDir, 'device-role\.json'\)\)/);
  });
});
