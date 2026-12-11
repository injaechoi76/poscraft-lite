import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 태블릿 설치의 KDS 역할 칸은 코드(PREP · SERVE · PICKUP · MONITOR)가 아니라 역할 이름을 보인다.
// 화면(DOM) 시험 환경이 없어 소스에서 <option> 글자를 확인한다 — 실제 화면은 검증 허브 브라우저로 확인
describe('사장님앱 태블릿 관리 — KDS 역할 칸', () => {
  it('TabletManager: 역할 칸 글자는 kds.role 이름이다', () => {
    const src = readFileSync(new URL('../src/TabletManager.tsx', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('KDS_ROLES.map'), src.indexOf('</select>', src.indexOf('KDS_ROLES.map')));
    expect(block).toMatch(/kds\.role\.\$\{r\}/);
    expect(block).not.toMatch(/>\s*\{r\}\s*</);
  });
});
