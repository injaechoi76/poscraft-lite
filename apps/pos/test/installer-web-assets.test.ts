import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 웹 화면 번들(resources\web\<앱>\assets\index-<해시>.js/css)은 빌드마다 이름이 바뀐다. Inno 는 이름이 다른 예전 파일을 덮어쓰지도 지우지도 않아
// 다시 설치할 때마다 쌓였다(v0.1.0~v0.1.7 238개). 설치 전에 각 앱의 assets 만 비우고, 같은 설치가 새 번들을 다시 넣는다.
const root = new URL('../../../', import.meta.url);
const iss = readFileSync(new URL('installer/poscraft-lite-setup.iss', root), 'utf8').replace(/\r\n/g, '\n');
const pack = readFileSync(new URL('tools/package-desktop.mjs', root), 'utf8');

const section = (name: string) => {
  const start = iss.indexOf(`\n[${name}]\n`);
  if (start < 0) return [];
  const rest = iss.slice(start + name.length + 4);
  const end = rest.search(/\n\[[A-Za-z]+\]\n/);
  return (end < 0 ? rest : rest.slice(0, end)).split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith(';'));
};

/** package-desktop 이 resources\web 아래에 넣는 앱 폴더 (copyDir(..., path.join(RES, 'web/<앱>'))) */
const webApps = [...pack.matchAll(/path\.join\(RES, 'web\/([a-z-]+)'\)/g)].map((m) => m[1]);

describe('설치 전에 예전 웹 번들 지우기', () => {
  it('package-desktop 이 넣는 웹 앱은 5개(계산대 · 관리자 · KDS · 테이블오더 · 사장님앱)', () => {
    expect(webApps.sort()).toEqual(['admin', 'kds', 'owner', 'pos', 'table-order']);
  });

  it('[InstallDelete] 가 앱마다 assets 안의 파일만 지운다(와일드카드는 마지막 경로에만 — 앱 폴더를 하나씩)', () => {
    const del = section('InstallDelete');
    for (const app of webApps) expect(del, app).toContain(`Type: files; Name: "{app}\\resources\\web\\${app}\\assets\\*"`);
  });

  it('설치 폴더에서 지우는 것은 web\\<앱>\\assets\\* 뿐 — downloads · tools · approval-sender.txt · app.asar · native · index.html · 아이콘은 건드리지 않는다', () => {
    const appDeletes = section('InstallDelete').filter((l) => l.includes('{app}'));
    expect(appDeletes).toHaveLength(webApps.length);
    for (const l of appDeletes) expect(l).toMatch(/^Type: files; Name: "\{app\}\\resources\\web\\[a-z-]+\\assets\\\*"$/);
  });

  it('시작 메뉴 바로가기 지우기 항목은 그대로 있다', () => {
    expect(section('InstallDelete').filter((l) => l.includes('{group}')).length).toBe(6);
  });
});
