import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 사장님앱 매장 상태 기기 목록 · 태블릿 관리가 KDS 이름표(KDS (PREP))를 그대로 보이지 않는다 — 역할 이름으로.
// 화면(DOM) 시험 환경이 없어 소스에서 확인한다
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('사장님앱 기기 이름 표시', () => {
  it('매장 상태 기기 목록', () => {
    expect(src('main.tsx')).not.toMatch(/\{dv\.label\}/);
    expect(src('main.tsx')).toMatch(/deviceDisplayName\(dv, lang\)/);
  });
  it('태블릿 관리 (잠금 목록 · 찾은 태블릿)', () => {
    const s = src('TabletManager.tsx');
    expect(s).not.toMatch(/\{row\.label\}/);
    expect(s).toMatch(/deviceDisplayName\(row, lang\)/);
    expect(s).toMatch(/deviceDisplayName\(d, lang\)/);
  });
});
