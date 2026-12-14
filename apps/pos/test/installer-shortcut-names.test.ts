import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 설치기(installer/poscraft-lite-setup.iss) 시작 메뉴 바로가기 이름은 매장 국가를 따른다 — KR 한국어 · ID 인도네시아어 · 그 밖 영어.
// 예전 한국어 고정 이름은 다시 설치(무인 포함) · 프로그램 지우기 때 남지 않아야 한다. Inno 를 돌리지 않고 소스로 확인한다(컴파일은 ISCC 로 따로).
const root = new URL('../../../', import.meta.url);
const iss = readFileSync(new URL('installer/poscraft-lite-setup.iss', root), 'utf8').replace(/\r\n/g, '\n');

/** `[섹션]` 다음 줄부터 다음 섹션 머리 전까지 (주석 줄 제외) */
const section = (name: string) => {
  const start = iss.indexOf(`\n[${name}]\n`);
  if (start < 0) return [];
  const rest = iss.slice(start + name.length + 4);
  const end = rest.search(/\n\[[A-Za-z]+\]\n/);
  return (end < 0 ? rest : rest.slice(0, end)).split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith(';'));
};

/** [Code] 안 Pascal 함수 본문 (function 이름 … 다음 줄의 `end;` 까지) */
const pascalFunction = (fn: string) => {
  const start = iss.indexOf(`function ${fn}(`);
  if (start < 0) return '';
  return iss.slice(start, iss.indexOf('\nend;', start) + 5);
};

const NAMES = {
  Rebind: { KR: '네트워크 공유기 교체 시 고정 IP 자동 재설정', ID: 'Atur ulang IP tetap saat ganti router', EN: 'Reset fixed IP after router change' },
  Vpn: { KR: '매장 밖 관리자 PC 허용(VPN)', ID: 'Izinkan PC admin di luar toko (VPN)', EN: 'Allow admin PC outside the shop (VPN)' },
} as const;

describe('시작 메뉴 바로가기 이름 — 매장 국가 따라', () => {
  const icons = section('Icons');

  it('공유기 교체 바로가기: 이름은 국가 함수, 대상 · 인자 · 조건은 그대로', () => {
    const line = icons.find((l) => l.includes('-RebindNewNetwork'));
    expect(line).toBe(
      'Name: "{group}\\{code:ShortcutName|Rebind}"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\\resources\\tools\\setup-network.ps1"" -RebindNewNetwork -Apply -Pause"; Check: IsStoreServerRole',
    );
  });

  it('매장 밖 관리자 PC(VPN) 바로가기: 이름은 국가 함수, 대상 · 인자 · 2-PC 메인 전용 조건은 그대로', () => {
    const line = icons.find((l) => l.includes('-AllowVpn'));
    expect(line).toBe(
      'Name: "{group}\\{code:ShortcutName|Vpn}"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\\resources\\tools\\setup-network.ps1"" -AllowVpn -Apply -Pause"; Check: IsTwoPcMainRole',
    );
  });

  it('[Icons] 에 한국어 고정 이름이 없다 (바탕화면 POSCraft Lite 는 그대로)', () => {
    for (const n of Object.values(NAMES)) expect(icons.join('\n')).not.toContain(n.KR);
    expect(icons[0]).toBe('Name: "{autodesktop}\\POSCraft Lite"; Filename: "{app}\\POSCraft-Lite.exe"');
  });

  it('ShortcutName: KR 한국어 · ID 인도네시아어 · 그 밖 영어', () => {
    const fn = pascalFunction('ShortcutName');
    expect(fn).not.toBe('');
    for (const [key, n] of Object.entries(NAMES)) {
      expect(fn).toContain(`'${key}'`);
      for (const text of Object.values(n)) expect(fn).toContain(`'${text}'`);
    }
    expect(fn).toMatch(/ShortcutCountry\(\)/);
    expect(fn).toMatch(/=\s*'KR'/);
    expect(fn).toMatch(/=\s*'ID'/);
  });

  it('ShortcutCountry: 무인 재설치(설정 보존)는 기존 국가, 아니면 설치 화면에서 고른 국가', () => {
    const fn = pascalFunction('ShortcutCountry');
    expect(fn).toMatch(/WizardSilent\(\)\s+and\s+\(ExistingRole\s*<>\s*''\)\s+and\s+\(ExistingCountry\s*<>\s*''\)/);
    expect(fn).toMatch(/Result\s*:=\s*ExistingCountry/);
    expect(fn).toMatch(/Result\s*:=\s*SelectedCountryCode\(\)/);
  });
});

describe('옛 이름 바로가기가 남지 않음', () => {
  const allNames = Object.values(NAMES).flatMap((n) => Object.values(n));

  it('[InstallDelete]: 다시 설치할 때 모든 언어 이름을 먼저 지운다(새 이름은 [Icons] 가 다시 만든다)', () => {
    const del = section('InstallDelete');
    for (const name of allNames) expect(del).toContain(`Type: files; Name: "{group}\\${name}.lnk"`);
  });

  it('[UninstallDelete]: 프로그램을 지울 때 모든 언어 이름을 지운다', () => {
    const del = section('UninstallDelete');
    for (const name of allNames) expect(del).toContain(`Type: files; Name: "{group}\\${name}.lnk"`);
  });
});

describe('무인 재설치 규칙은 그대로', () => {
  it('KeepConfig = WizardSilent() and (ExistingRole <> \'\')', () => {
    expect(iss).toContain("KeepConfig := WizardSilent() and (ExistingRole <> '');");
  });
});
