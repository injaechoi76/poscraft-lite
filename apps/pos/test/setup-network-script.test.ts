import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 시작 메뉴 바로가기로 켜는 네트워크 스크립트(tools/setup-network.ps1)와 설치기 바로가기.
// 바로가기는 관리자 권한 없이 켜지므로, 스크립트가 스스로 관리자 권한으로 다시 켜지고 실패해도 오류를 보인 채 멈춰야 한다.
// PowerShell 을 실제로 돌리면 이 PC 의 네트워크를 바꿀 수 있어 소스에서 확인한다 — 동작은 TEMP 사본으로 따로 확인
const root = new URL('../../../', import.meta.url);
const ps1 = readFileSync(new URL('tools/setup-network.ps1', root), 'utf8').replace(/\r\n/g, '\n');
const iss = readFileSync(new URL('installer/poscraft-lite-setup.iss', root), 'utf8').replace(/\r\n/g, '\n');

/** `if (<조건>) {` 부터 같은 들여쓰기의 닫는 `}` 까지 */
const topBlock = (cond: string) => {
  const start = ps1.indexOf(`\nif (${cond}) {\n`);
  if (start < 0) return '';
  const end = ps1.indexOf('\n}\n', start + 1);
  return ps1.slice(start, end);
};

describe('공유기 교체 시 고정 IP 자동 재설정 (-RebindNewNetwork)', () => {
  const rebind = topBlock('$RebindNewNetwork');

  it('DryRun 뒤 네트워크를 바꾸기 전에 관리자 권한을 확인하고, 아니면 관리자 권한으로 다시 켠다', () => {
    expect(rebind).not.toBe('');
    const dryRun = rebind.indexOf('if (-not $Apply)');
    const check = rebind.indexOf('Test-PosCraftAdmin');
    const relaunch = rebind.indexOf('Restart-PosCraftElevated');
    const firstChange = rebind.indexOf('Remove-NetRoute');
    expect(dryRun).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(dryRun);
    expect(relaunch).toBeGreaterThan(check);
    expect(firstChange).toBeGreaterThan(relaunch);
  });

  it('다시 켤 때는 받은 인자를 그대로 넘겨 관리자 권한(RunAs)으로 켠다', () => {
    const fn = /function Restart-PosCraftElevated \{([\s\S]*?)\n\}/.exec(ps1)?.[1] ?? '';
    expect(fn).toMatch(/\$script:BoundParams/);
    expect(fn).toMatch(/Start-Process -FilePath 'powershell\.exe' -Verb RunAs -ArgumentList/);
    expect(ps1).toMatch(/\$script:BoundParams = \$PSBoundParameters/);
  });

  it('실패하면 오류를 보이고 (-Pause 면) Enter 를 기다린 뒤 exit 1 — 성공해도 -Pause 면 기다린다', () => {
    const trap = /\ntrap \{([\s\S]*?)\n\}/.exec(ps1)?.[1] ?? '';
    expect(trap).toMatch(/\$RebindNewNetwork/);
    expect(trap).toMatch(/\[실패\]/);
    expect(trap).toMatch(/Read-Host/);
    expect(trap).toMatch(/exit 1/);
    expect(trap).toMatch(/\bbreak\b/); // 다른 동작은 예전처럼 멈춘다
    expect(ps1.trimEnd()).toMatch(/if \(\$RebindNewNetwork -and \$Pause\) \{ \[void\]\(Read-Host[^\n]*\) \}$/);
  });

  it('설치기 바로가기는 -Pause 를 붙이고, 생기는 조건은 그대로(매장 서버 역할)', () => {
    expect(iss).toMatch(/setup-network\.ps1"" -RebindNewNetwork -Apply -Pause"; Check: IsStoreServerRole/);
  });
});

describe('매장 밖 관리자 PC 허용 (VPN) — 바뀌지 않음', () => {
  it('바로가기 · 권한 확인 · 실패 시 멈춤이 그대로다', () => {
    expect(iss).toMatch(/setup-network\.ps1"" -AllowVpn -Apply -Pause"; Check: IsTwoPcMainRole/);
    const vpn = topBlock('$AllowVpn -or $RemoveVpn');
    expect(vpn).toMatch(/Start-Process -FilePath 'powershell\.exe' -Verb RunAs -ArgumentList \$relaunch/);
    expect(vpn).toMatch(/\[실패\] 방화벽 규칙을 바꾸지 못했습니다/);
  });
});
